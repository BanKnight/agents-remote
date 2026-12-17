import { homedir } from "node:os";
import { join } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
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
// - **只接受 `npm:` 来源**（git/本地路径/hosted 来源可执行安装脚本，面更大，后续再开）；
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

/** 用户级包列表（scope 过滤在投影层，project 条目不出现在响应里）。 */
const listUserPackages = (manager: DefaultPackageManager): PiPackageInfo[] =>
  manager
    .listConfiguredPackages()
    .filter((pkg) => pkg.scope === "user")
    .map((pkg) => ({
      source: pkg.source,
      scope: "user" as const,
      filtered: pkg.filtered,
      ...(pkg.installedPath ? { installedPath: pkg.installedPath } : {}),
    }));

// 安装/卸载串行化：SDK 的 settings 写队列是**实例级**的，而我们每次请求新建 manager；
// 并发安装两个包会竞态写 settings.json（后写覆盖先写）。单锁是这里唯一需要的协调。
let operationTail: Promise<unknown> = Promise.resolve();
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = operationTail.then(operation, operation);
  operationTail = run.catch(() => undefined);
  return run;
};

const errorMessage = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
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
      const manager = await serialize(() => {
        const m = createManager();
        return m.installAndPersist(source).then(() => m);
      });
      const response: InstallPiPackageResponse = { packages: listUserPackages(manager) };
      return Response.json(response);
    } catch (error) {
      return jsonError("PI_PACKAGE_INSTALL_FAILED", errorMessage(error), 500);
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
      const manager = await serialize(async () => {
        const m = createManager();
        // removeAndPersist 返回 boolean（配置里存在且已移除 = true）。
        const removed = await m.removeAndPersist(source);
        return { m, removed };
      });
      if (!manager.removed) {
        return jsonError("PI_PACKAGE_REMOVE_FAILED", "Package is not configured", 404);
      }
      const response: RemovePiPackageResponse = {
        packages: listUserPackages(manager.m),
      };
      return Response.json(response);
    } catch (error) {
      return jsonError("PI_PACKAGE_REMOVE_FAILED", errorMessage(error), 500);
    }
  }

  return undefined;
};
