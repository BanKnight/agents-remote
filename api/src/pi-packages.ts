import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { piSpawnEnv } from "./pi-agent-runtime";
import type {
  InstallPiPackageRequest,
  InstallPiPackageResponse,
  ListPiPackagesResponse,
  PiPackageInfo,
  RemovePiPackageResponse,
} from "@agents-remote/shared";
import { jsonError } from "./http-auth";

// ── pi 扩展包管理（M5）──────────────────────────────────────────────────────────
//
// 走 pi SDK 的 DefaultPackageManager + SettingsManager（**不拼 shell argv**，供应链/注入
// 面交给 SDK）：packages 数组写用户级 settings（~/.pi/agent/settings.json），npm 包装进
// `npm root -g`（pi 自身语义，与终端 `pi` 共享）。首期范围按计划收紧：
// - **只接受 `npm:` 来源**（来源形态收敛：拒绝 git/本地路径/hosted——不是「npm 不跑脚本」，
//   npm 包同样执行 lifecycle scripts，SDK 的 install 不带 `--ignore-scripts`（code review
//   P3）。脚本执行面的真实防线是 worker 子进程 + env 白名单，见 pi-packages-worker.ts）；
// - **只操作 user scope**（list 结果过滤 scope==="user"；project-local 安装拒绝）。
//
// 生效时机：pi 在**会话启动时**加载扩展——安装/卸载对新生效，运行中的 RPC 子进程不变
//（UI 文案如实说明「新会话生效」）。

/** `npm:<package>[@version]`：package 可带 scope；version 允许 semver 范围字符。 */
const NPM_SOURCE_PATTERN =
  /^npm:(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)(@[a-z0-9._^~*<>=|-]+)?$/i;

/** pi 共享 agent 目录（与 RPC/终端形态同口径；测试隔离 seam 优先）。 */
const piAgentDir = (): string =>
  process.env.AGENTS_REMOTE_PI_AGENT_DIR ??
  process.env.PI_CODING_AGENT_DIR ??
  join(homedir(), ".pi", "agent");

/** 只操作 pi 自己的 agent 目录（global settings 单源）——manager 的 cwd 同取该目录，
 *  任何 project 落盘路径都不碰真实项目 `.pi`；每次请求重读 env（测试隔离 seam 可在
 *  用例内切换 AGENTS_REMOTE_PI_AGENT_DIR）。 */
const createManager = () => {
  const agentDir = piAgentDir();
  const settingsManager = SettingsManager.create(agentDir, agentDir);
  return new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager });
};

// ── 安装/卸载走独立子进程（security review P1）────────────────────────────────
//
// SDK 的 DefaultPackageManager 以 `process.env` 原样 spawn `npm install`（且 npm 执行包的
// lifecycle 脚本）——在主进程内调用 = 第三方包可读 APP_PASSWORD/provider key。改为：
// 父进程只做**配置读写**（列表/删除判定），真正跑 npm 的 install/remove 派给
// pi-packages-worker.ts，env 走 piSpawnEnv() 白名单（与 pi CLI 子进程同一纪律）。
// 父进程仍有单锁串行化（settings.json 写竞态）。

/** worker 结果行 marker（见 pi-packages-worker.ts 协议注释）。 */
const PI_PKG_RESULT_MARKER = "__PI_PKG_RESULT__";
const PI_PACKAGE_OPERATION_TIMEOUT_MS = 120_000;
const PI_PACKAGE_WORKER_PATH = fileURLToPath(new URL("./pi-packages-worker.ts", import.meta.url));

/** 子进程输出（ReadableStream → text；Bun.Subprocess 的 pipe 流不带 .text()）。 */
const readPipe = async (stream: ReadableStream<Uint8Array>): Promise<string> =>
  new Response(stream).text();

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const runWorker = async (kind: "install" | "remove", source: string): Promise<boolean> => {
  const agentDir = piAgentDir();
  const proc = Bun.spawn([process.execPath, PI_PACKAGE_WORKER_PATH, kind, source], {
    cwd: agentDir,
    env: { ...piSpawnEnv(), PI_CODING_AGENT_DIR: agentDir },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill(), PI_PACKAGE_OPERATION_TIMEOUT_MS);
  try {
    const [stdout, stderr, code] = await Promise.all([
      readPipe(proc.stdout),
      readPipe(proc.stderr),
      proc.exited,
    ]);
    const resultLine = stdout
      .split("\n")
      .filter((line) => line.startsWith(PI_PKG_RESULT_MARKER))
      .pop();
    if (code !== 0 || !resultLine) {
      throw new Error(
        `pi package ${kind} failed (exit ${code}): ${(stderr || stdout).slice(0, 800)}`,
      );
    }
    const parsed = JSON.parse(resultLine.slice(PI_PKG_RESULT_MARKER.length).trim() || "{}") as {
      ok?: boolean;
    };
    return parsed.ok !== false;
  } finally {
    clearTimeout(timer);
  }
};

/** 用户级包列表（scope 过滤在投影层，project 条目不出现在响应里）。 */
const listUserPackages = (manager: DefaultPackageManager): PiPackageInfo[] =>
  manager
    .listConfiguredPackages()
    .filter((pkg) => pkg.scope === "user")
    .map((pkg) => ({
      source: pkg.source,
      scope: "user" as const,
      filtered: pkg.filtered,
      // 不暴露 installedPath 绝对路径（服务端内部信息，security review P3）。
    }));

// 安装/卸载串行化：SDK 的 settings 写队列是**实例级**的，而我们每次请求新建 manager；
// 并发安装两个包会竞态写 settings.json（后写覆盖先写）。单锁是这里唯一需要的协调。
let operationTail: Promise<unknown> = Promise.resolve();
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = operationTail.then(operation, operation);
  operationTail = run.catch(() => undefined);
  return run;
};

/**
 * `/api/pi/packages`：GET 列表；POST 安装；DELETE ?source= 卸载。
 * 返回 undefined = 非本路由（交给后续 handler）。
 */
export const handlePiPackageRoutes = async (
  request: Request,
  url: URL,
): Promise<Response | undefined> => {
  if (url.pathname !== "/api/pi/packages") return undefined;

  if (request.method === "GET") {
    try {
      const manager = createManager();
      const response: ListPiPackagesResponse = { packages: listUserPackages(manager) };
      return Response.json(response);
    } catch (error) {
      return jsonError("PI_PACKAGE_LIST_FAILED", errorMessage(error), 500);
    }
  }

  if (request.method === "POST") {
    const body = await request.json().catch(() => ({}) as InstallPiPackageRequest);
    const source = typeof body.source === "string" ? body.source.trim() : "";
    // 白名单 = 首期安全边界：只 `npm:`，拒绝 git/hosted/本地路径（400 而不是静默忽略）。
    if (!NPM_SOURCE_PATTERN.test(source)) {
      return jsonError(
        "PI_PACKAGE_SOURCE_INVALID",
        "Only `npm:<package>[@version]` sources are supported",
        400,
      );
    }
    try {
      await serialize(() => runWorker("install", source));
      const response: InstallPiPackageResponse = {
        packages: listUserPackages(createManager()),
      };
      return Response.json(response);
    } catch (error) {
      // 原始 npm stderr（绝对路径/registry 细节）只进服务端日志，对外稳定文案（P3）。
      console.error(`[pi-packages] install failed: ${source}`, error);
      return jsonError(
        "PI_PACKAGE_INSTALL_FAILED",
        "Install failed; check the package name and network",
        500,
      );
    }
  }

  if (request.method === "DELETE") {
    const source = url.searchParams.get("source")?.trim() ?? "";
    if (!NPM_SOURCE_PATTERN.test(source)) {
      return jsonError(
        "PI_PACKAGE_SOURCE_INVALID",
        "Only `npm:<package>[@version]` sources are supported",
        400,
      );
    }
    try {
      // worker 返回 false = 配置里没有该包（未 spawn npm）→ 404。
      const removed = await serialize(() => runWorker("remove", source));
      if (!removed) {
        return jsonError("PI_PACKAGE_REMOVE_FAILED", "Package is not configured", 404);
      }
      const response: RemovePiPackageResponse = {
        packages: listUserPackages(createManager()),
      };
      return Response.json(response);
    } catch (error) {
      console.error(`[pi-packages] remove failed: ${source}`, error);
      return jsonError("PI_PACKAGE_REMOVE_FAILED", "Remove failed", 500);
    }
  }

  return undefined;
};
