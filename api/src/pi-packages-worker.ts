// pi-packages-worker.ts — 独立的 pi 扩展包操作子进程（安全隔离边界 + 主进程零 SDK spawn）。
//
// **为什么单独一个进程**：pi SDK 的 DefaultPackageManager 会 spawn `npm` 等子进程，且以
// 完整 `process.env` 作为子进程 env（dist/core/package-manager.js `getEnv()`），包括
// `APP_PASSWORD` / provider key / token：
// - install/remove 的 `npm install` 及包的 lifecycle 脚本能读到这些密钥（security review P1）；
// - list/toggle 的资源解析 `resolve()` / `listConfiguredPackages()` 在 managed 路径
//   （`~/.pi/agent/npm/node_modules/...`）缺失时会**同步**回退 spawn `npm root -g` /
//   `pnpm list -g`（legacy 全局路径探测），同样携带完整 env，且阻塞事件循环（批次 5
//   security review Medium）。
// 父进程用 piSpawnEnv() 白名单起本 worker → SDK/npm 及其子进程只见基础运行面（PATH/HOME/
// 代理/locale），看不到任何密钥。**本文件是唯一 import pi SDK 的地方**；pi-packages.ts
// 父进程只做 HTTP 校验与 spawn。
//
// 协议：argv = [kind, ...args]，kind ∈ list | toggle | install | remove；结果以一行
// `__PI_PKG_RESULT__ <json>` 写 stdout（marker 之前可能混有 SDK/npm 日志，父进程取最后一行
// marker）。业务失败（未配置包/资源）也走 result（ok:false + error），进程退出码 0；意外
// 异常走非 0 退出码 + stderr（父进程只把细节写服务端日志，对外稳定文案）。
//   list                     → { ok:true, packages }
//   toggle source type p en  → { ok:true, packages } | { ok:false, error:{code,status,message} }
//   install source           → { ok:true, packages }
//   remove source            → { ok:true, packages } | { ok:false }（配置里没有该包）

import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import {
  DefaultPackageManager,
  SettingsManager,
  type PackageSource,
} from "@earendil-works/pi-coding-agent";
import {
  PI_PACKAGE_RESOURCE_TYPES,
  type ApiErrorCode,
  type PiPackageInfo,
  type PiPackageResource,
  type PiPackageResourceType,
} from "@agents-remote/shared";

const RESULT_MARKER = "__PI_PKG_RESULT__";
const RESOURCE_TYPES = PI_PACKAGE_RESOURCE_TYPES;

/** settings.packages 条目的可变结构（与 pi settings-schema 的 PackageSource 同形子集）。 */
type MutablePackage = {
  source: string;
  autoload?: boolean;
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
};

type PiPackageErrorCode = Extract<
  ApiErrorCode,
  | "PI_PACKAGE_TOGGLE_INVALID"
  | "PI_PACKAGE_TOGGLE_FAILED"
  | "PI_PACKAGE_RESOURCE_NOT_FOUND"
  | "PI_PACKAGE_NOT_CONFIGURED"
  | "PI_PACKAGE_SETTINGS_WRITE_FAILED"
>;

/** 带 HTTP 语义的业务错误（未配置包或资源 404 / settings 写入失败 500）。 */
class PiPackageError extends Error {
  constructor(
    readonly code: PiPackageErrorCode,
    readonly status: number,
    message: string,
    /** 仅进服务端日志的细节（不回给客户端——避免回显绝对路径/设置文件片段）。 */
    readonly detail?: string,
  ) {
    super(message);
  }
}

type WorkerResult = {
  ok?: boolean;
  packages?: PiPackageInfo[];
  error?: { code: PiPackageErrorCode; status: number; message: string };
};

const finish = async (payload: WorkerResult): Promise<never> => {
  await Bun.write(Bun.stdout, `${RESULT_MARKER} ${JSON.stringify(payload)}\n`);
  process.exit(0);
};

const agentDir =
  process.env.PI_CODING_AGENT_DIR ??
  process.env.AGENTS_REMOTE_PI_AGENT_DIR ??
  join(homedir(), ".pi", "agent");

/** 只操作 pi 自己的 agent 目录（global settings 单源）——manager 的 cwd 同取该目录，
 *  任何 project 落盘路径都不碰真实项目 `.pi`。 */
const createManager = () => {
  const settingsManager = SettingsManager.create(agentDir, agentDir);
  const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager });
  return { manager, settingsManager };
};

/** 资源 pattern：相对包根（与 pi config TUI 的 getPackageResourcePattern 同式）。 */
const resourcePattern = (path: string, baseDir?: string): string =>
  relative(baseDir ?? dirname(path), path);

/**
 * 展示名（与 pi config TUI buildGroups 同规则）。嵌套目录取 `parentFolder/fileName`；
 * 仅当同包内存在 `a/foo.ts` 与 `b/a/foo.ts` 这类两层同构路径时才会重名（pi 扩展包常规
 * 布局不出现；UI 行以 pattern 作 key 与 data 锚点，展示名重名时靠 title=pattern 区分）。
 */
const resourceDisplayName = (type: PiPackageResourceType, path: string): string => {
  const fileName = basename(path);
  const parentFolder = basename(dirname(path));
  if (type === "extensions" && parentFolder !== "extensions") return `${parentFolder}/${fileName}`;
  if (type === "skills" && fileName === "SKILL.md") return parentFolder;
  return fileName;
};

/** pattern 必须是包根内相对路径（第三方包 manifest 可写越界条目，SDK 不校验）。 */
const isSafePattern = (pattern: string): boolean =>
  pattern.length > 0 && !isAbsolute(pattern) && !pattern.split(/[\\/]/).includes("..");

/**
 * 每个用户级包解析出的资源清单（source → resources）。
 * `resolve(() => "skip")`：缺包的来源**跳过而不是安装**（不触网）；已装包读文件系统
 * （npm 源在 managed 路径缺失时 SDK 会同步探测 legacy 全局 npm root——发生在 worker 内，
 * 携带 piSpawnEnv 白名单 env，不阻塞 API 主进程）。
 */
const collectUserResources = async (
  manager: DefaultPackageManager,
): Promise<Map<string, PiPackageResource[]>> => {
  const resolved = await manager.resolve(async () => "skip");
  const bySource = new Map<string, PiPackageResource[]>();
  for (const type of RESOURCE_TYPES) {
    for (const resource of resolved[type]) {
      const { metadata } = resource;
      // origin==="package" = 来自 packages 配置；top-level/builtin 不是扩展包。
      if (metadata.origin !== "package" || metadata.scope !== "user") continue;
      const pattern = resourcePattern(resource.path, metadata.baseDir);
      if (!isSafePattern(pattern)) {
        console.error(`[pi-packages] skip out-of-root resource: ${metadata.source} ${pattern}`);
        continue;
      }
      const list = bySource.get(metadata.source) ?? [];
      list.push({
        type,
        name: resourceDisplayName(type, resource.path),
        pattern,
        enabled: resource.enabled,
      });
      bySource.set(metadata.source, list);
    }
  }
  // 稳定顺序：类型序 → 名称序（resolve 的文件发现顺序随平台/fs 变化，不可作为 UI 序）。
  for (const list of bySource.values()) {
    list.sort(
      (a, b) =>
        RESOURCE_TYPES.indexOf(a.type) - RESOURCE_TYPES.indexOf(b.type) ||
        a.name.localeCompare(b.name),
    );
  }
  return bySource;
};

/** 已安装版本：读包自身 package.json（installedPath 已经过 SDK existsSync 判定，不暴露路径）。 */
const readInstalledVersion = async (
  installedPath: string | undefined,
): Promise<string | undefined> => {
  if (!installedPath) return undefined;
  try {
    const manifest = (await Bun.file(join(installedPath, "package.json")).json()) as {
      version?: unknown;
    };
    return typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
};

/** 用户级包列表（scope 过滤在投影层，project 条目不出现在响应里）。 */
const listUserPackages = async (manager: DefaultPackageManager): Promise<PiPackageInfo[]> => {
  const resources = await collectUserResources(manager);
  const packages = manager.listConfiguredPackages().filter((pkg) => pkg.scope === "user");
  return Promise.all(
    packages.map(async (pkg) => ({
      source: pkg.source,
      scope: "user" as const,
      filtered: pkg.filtered,
      // installedPath 已由 SDK 做 existsSync（不存在时为 undefined）。
      installed: pkg.installedPath !== undefined,
      version: await readInstalledVersion(pkg.installedPath),
      resources: resources.get(pkg.source) ?? [],
      // 不暴露 installedPath 绝对路径（服务端内部信息，security review P3）。
    })),
  );
};

/** 用全新 manager 重读 settings（install/remove/toggle 写盘后取最新列表）。 */
const readUserPackages = async (): Promise<PiPackageInfo[]> =>
  listUserPackages(createManager().manager);

/** settings 过滤器条目的目标 pattern（剥 `!` / `+` / `-` 前缀）。 */
const stripPatternPrefix = (entry: string): string =>
  entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-") ? entry.slice(1) : entry;

type ToggleInput = {
  source: string;
  type: PiPackageResourceType;
  pattern: string;
  enabled: boolean;
};

/**
 * 启停单个资源：与 `pi config` TUI 的 togglePackageResource 同语义——包条目内该类型的
 * 资源数组里剥旧条目、追加 `+pattern` / `-pattern`。数组非空 = 白名单 + 显式启停
 * （`applyPatterns` 语义），与 pi 实际加载口径一致；注意空数组在 pi 语义里 = 禁用整类，
 * 所以这里永远写至少 1 项的数组（条目保持对象形态，不塌回字符串）。
 */
const toggleResource = async (input: ToggleInput): Promise<PiPackageInfo[]> => {
  const { manager, settingsManager } = createManager();

  // 先查包是否已配置（读 global settings——setPackages 写的也是 global；垃圾 source
  // 不触发 resolve）。
  const packages = settingsManager.getGlobalSettings().packages ?? [];
  const index = packages.findIndex(
    (pkg) => (typeof pkg === "string" ? pkg : pkg.source) === input.source,
  );
  if (index === -1) {
    throw new PiPackageError("PI_PACKAGE_NOT_CONFIGURED", 404, "Package is not configured");
  }

  // 校验 (type, pattern) 属于该包真实解析出的资源——防止把任意字符串写进 settings.json。
  const resources = await collectUserResources(manager);
  const known = resources
    .get(input.source)
    ?.some((resource) => resource.type === input.type && resource.pattern === input.pattern);
  if (!known) {
    throw new PiPackageError(
      "PI_PACKAGE_RESOURCE_NOT_FOUND",
      404,
      "Resource not found in this package",
    );
  }

  // getGlobalSettings 返回 structuredClone，可直接改条目副本。
  const next: PackageSource[] = [...packages];
  const entry = next[index];
  const pkg: MutablePackage = typeof entry === "string" ? { source: entry } : entry;
  const current = [...(pkg[input.type] ?? [])];
  const updated = current.filter((pattern) => stripPatternPrefix(pattern) !== input.pattern);
  updated.push(`${input.enabled ? "+" : "-"}${input.pattern}`);
  pkg[input.type] = updated;
  next[index] = pkg;

  settingsManager.setPackages(next);
  await settingsManager.flush();
  const [firstError] = settingsManager.drainErrors();
  if (firstError) {
    // 细节（路径/解析错误片段）只进服务端日志，不回给客户端。
    throw new PiPackageError(
      "PI_PACKAGE_SETTINGS_WRITE_FAILED",
      500,
      "Failed to save settings",
      `${firstError.scope}: ${firstError.error.message}`,
    );
  }
  // 同一 settingsManager 已就地更新，复用同一 manager（不重读 settings / 不再探测 npm root）。
  return listUserPackages(manager);
};

const [kind, ...args] = process.argv.slice(2);

try {
  if (kind === "list") {
    await finish({ ok: true, packages: await readUserPackages() });
  } else if (kind === "toggle") {
    const [source = "", type = "", pattern = "", enabled = ""] = args;
    try {
      const packages = await toggleResource({
        source,
        type: type as PiPackageResourceType,
        pattern,
        enabled: enabled === "1",
      });
      await finish({ ok: true, packages });
    } catch (error) {
      if (error instanceof PiPackageError) {
        if (error.detail) console.error(`[pi-packages] ${error.code}: ${error.detail}`);
        await finish({
          ok: false,
          error: { code: error.code, status: error.status, message: error.message },
        });
      }
      throw error;
    }
  } else if (kind === "install") {
    const source = args[0] ?? "";
    if (!source) {
      console.error("missing source argument");
      process.exit(64);
    }
    const { manager } = createManager();
    await manager.installAndPersist(source);
    await finish({ ok: true, packages: await readUserPackages() });
  } else if (kind === "remove") {
    const source = args[0] ?? "";
    if (!source) {
      console.error("missing source argument");
      process.exit(64);
    }
    const { manager } = createManager();
    // removeAndPersist 返回 false = 配置里没有该包（不 spawn npm）。
    const removed = await manager.removeAndPersist(source);
    if (!removed) await finish({ ok: false });
    await finish({ ok: true, packages: await readUserPackages() });
  } else {
    console.error(`unknown operation: ${kind}`);
    process.exit(64);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
