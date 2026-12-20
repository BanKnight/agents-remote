import { fileURLToPath } from "node:url";
import { piSpawnEnv } from "./pi-agent-runtime";
import { resolvePiAgentDir } from "./pi-agent-config";
import {
  PI_PACKAGE_RESOURCE_TYPES,
  type ApiErrorCode,
  type InstallPiPackageRequest,
  type InstallPiPackageResponse,
  type ListPiPackagesResponse,
  type PiPackageInfo,
  type PiPackageResourceType,
  type RemovePiPackageResponse,
  type UpdatePiPackageResourceRequest,
  type UpdatePiPackageResourceResponse,
} from "@agents-remote/shared";
import { jsonError } from "./http-auth";

// ── pi 扩展包管理（M5）──────────────────────────────────────────────────────────
//
// 走 pi SDK 的 DefaultPackageManager + SettingsManager（**不拼 shell argv**，供应链/注入
// 面交给 SDK）：packages 数组写用户级 settings（~/.pi/agent/settings.json），npm 包装进
// `npm root -g`（pi 自身语义，与终端 `pi` 共享）。范围按计划收紧：
// - **安装只接受 `npm:` 来源**（来源形态收敛：拒绝 git/本地路径/hosted——不是「npm 不跑
//   脚本」，npm 包同样执行 lifecycle scripts，SDK 的 install 不带 `--ignore-scripts`
//   （code review P3）。脚本执行面的真实防线是 worker 子进程 + env 白名单，见
//   pi-packages-worker.ts）。**列表/启停对任意已配置来源生效**——启停只写 settings、
//   不跑任何安装代码；
// - **只操作 user scope**（list 结果过滤 scope==="user"；project-local 安装拒绝）。
//
// 生效时机：pi 在**会话启动时**加载扩展——安装/卸载/启停对新生效，运行中的 RPC
// 子进程不变（UI 文案如实说明「新会话生效」）。
//
// **本文件不 import pi SDK**：SDK 会以完整 process.env spawn 子进程（npm install /
// 资源解析的 legacy 回退 `npm root -g`），主进程只做 HTTP 校验 + spawn worker
// （piSpawnEnv 白名单 env）；list / toggle / install / remove 全部在 worker 内执行。

/** `npm:<package>[@version]`：package 可带 scope；version 允许 semver 范围字符。 */
const NPM_SOURCE_PATTERN =
  /^npm:(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)(@[a-z0-9._^~*<>=|-]+)?$/i;

/** worker 结果行 marker（见 pi-packages-worker.ts 协议注释）。 */
const PI_PKG_RESULT_MARKER = "__PI_PKG_RESULT__";
const PI_PACKAGE_OPERATION_TIMEOUT_MS = 120_000;
const PI_PACKAGE_WORKER_PATH = fileURLToPath(new URL("./pi-packages-worker.ts", import.meta.url));

type WorkerErrorCode = Extract<
  ApiErrorCode,
  | "PI_PACKAGE_TOGGLE_INVALID"
  | "PI_PACKAGE_TOGGLE_FAILED"
  | "PI_PACKAGE_RESOURCE_NOT_FOUND"
  | "PI_PACKAGE_NOT_CONFIGURED"
  | "PI_PACKAGE_SETTINGS_WRITE_FAILED"
>;

type WorkerResult = {
  ok?: boolean;
  packages?: PiPackageInfo[];
  error?: { code: WorkerErrorCode; status: number; message: string };
};

/** 子进程输出（ReadableStream → text；Bun.Subprocess 的 pipe 流不带 .text()）。 */
const readPipe = async (stream: ReadableStream<Uint8Array>): Promise<string> =>
  new Response(stream).text();

/** spawn worker（piSpawnEnv 白名单 env）并解析 marker 行；非 0 退出/无结果行抛错（细节只进日志）。 */
const runWorker = async (args: string[]): Promise<WorkerResult> => {
  const agentDir = resolvePiAgentDir();
  const proc = Bun.spawn([process.execPath, PI_PACKAGE_WORKER_PATH, ...args], {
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
        `pi package worker failed (${args[0]} exit ${code}): ${(stderr || stdout).slice(0, 800)}`,
      );
    }
    return JSON.parse(resultLine.slice(PI_PKG_RESULT_MARKER.length).trim() || "{}") as WorkerResult;
  } finally {
    clearTimeout(timer);
  }
};

/** JSON body 归一：非对象（null / 数组 / 解析失败）一律视作 {}，避免字段访问抛 TypeError。 */
const parseJsonObject = async (request: Request): Promise<Record<string, unknown>> => {
  const raw = await request.json().catch(() => null);
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
};

// 所有 worker 操作串行化：install/remove/toggle 写 settings.json（SDK 写队列是实例级的，
// 每次请求新建 manager，并发写会竞态后写覆盖先写）；GET 也走同一队列保持读一致性。
let operationTail: Promise<unknown> = Promise.resolve();
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = operationTail.then(operation, operation);
  operationTail = run.catch(() => undefined);
  return run;
};

/**
 * `/api/pi/packages`：GET 列表（含资源清单）；POST 安装；PUT 启停资源；DELETE ?source= 卸载。
 * 返回 undefined = 非本路由（交给后续 handler）。
 */
export const handlePiPackageRoutes = async (
  request: Request,
  url: URL,
): Promise<Response | undefined> => {
  if (url.pathname !== "/api/pi/packages") return undefined;

  if (request.method === "GET") {
    try {
      const result = await serialize(() => runWorker(["list"]));
      if (!result.packages) throw new Error("worker list result missing packages");
      const response: ListPiPackagesResponse = { packages: result.packages };
      return Response.json(response);
    } catch (error) {
      console.error("[pi-packages] list failed", error);
      return jsonError("PI_PACKAGE_LIST_FAILED", "Failed to load extensions", 500);
    }
  }

  if (request.method === "POST") {
    const body = (await parseJsonObject(request)) as Partial<InstallPiPackageRequest>;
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
      const result = await serialize(() => runWorker(["install", source]));
      if (!result.ok || !result.packages) throw new Error("worker install result missing packages");
      const response: InstallPiPackageResponse = { packages: result.packages };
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

  if (request.method === "PUT") {
    const body = (await parseJsonObject(request)) as Partial<UpdatePiPackageResourceRequest>;
    const source = typeof body.source === "string" ? body.source.trim() : "";
    const type = body.type;
    const pattern = typeof body.pattern === "string" ? body.pattern.trim() : "";
    if (
      !source ||
      !pattern ||
      typeof body.enabled !== "boolean" ||
      !PI_PACKAGE_RESOURCE_TYPES.includes(type as PiPackageResourceType)
    ) {
      return jsonError(
        "PI_PACKAGE_TOGGLE_INVALID",
        "source, type, pattern and enabled are required",
        400,
      );
    }
    try {
      const result = await serialize(() =>
        runWorker([
          "toggle",
          source,
          type as PiPackageResourceType,
          pattern,
          body.enabled ? "1" : "0",
        ]),
      );
      if (result.error) {
        if (result.error.status >= 500) {
          console.error(
            `[pi-packages] toggle failed: ${source} ${pattern}: ${result.error.message}`,
          );
        }
        return jsonError(result.error.code, result.error.message, result.error.status);
      }
      if (!result.ok || !result.packages) throw new Error("worker toggle result missing packages");
      const response: UpdatePiPackageResourceResponse = { packages: result.packages };
      return Response.json(response);
    } catch (error) {
      console.error(`[pi-packages] toggle failed: ${source} ${pattern}`, error);
      return jsonError("PI_PACKAGE_TOGGLE_FAILED", "Failed to update extension resources", 500);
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
      const result = await serialize(() => runWorker(["remove", source]));
      if (result.ok === false) {
        return jsonError("PI_PACKAGE_REMOVE_FAILED", "Package is not configured", 404);
      }
      if (!result.ok || !result.packages) throw new Error("worker remove result missing packages");
      const response: RemovePiPackageResponse = { packages: result.packages };
      return Response.json(response);
    } catch (error) {
      console.error(`[pi-packages] remove failed: ${source}`, error);
      return jsonError("PI_PACKAGE_REMOVE_FAILED", "Remove failed", 500);
    }
  }

  return undefined;
};
