import { constants } from "node:fs";
import { access, mkdir, rename } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StartupError } from "./startup-error";

/**
 * 两类目录，两种生命周期（拆分前是一个 runDir，默认值在 tmpfs/持久之间二选一，
 * 导致同一部署换个启动方式就换了数据源——token/会话列表/队列丢过）：
 *
 * - stateDir：持久状态。token-secret、sessions/（会话列表唯一来源）、queues/（重启重物化）、
 *   codex-home/（provider 凭据）。跨重启必须保留。
 * - runtimeDir：易失运行时。claude/acp/codex-stderr 日志、agent-settings/、agent-status/
 *   （pane 级派生文件，随会话生命周期生成/清理）。
 *
 * 变量名与语义一一对应：AGENTS_REMOTE_STATE_DIR（持久）/ AGENTS_REMOTE_RUN_DIR（运行时）。
 */
export type RuntimePaths = {
  stateDir: string;
  runtimeDir: string;
};

type ResolveRuntimePathsOptions = {
  env?: Record<string, string | undefined>;
  /** 注入 home（默认 os.homedir()）——迁移与解析可测。 */
  homeDir?: string;
};

type MigrationOptions = ResolveRuntimePathsOptions & {
  /** 迁移日志出口（默认 console.warn；测试可静默）。 */
  log?: (message: string) => void;
};

/** 持久状态目录的默认根：XDG data home 约定下本应用的数据目录。 */
const appDataDir = (home: string) => resolve(home, ".local/share/agents-remote");

export const defaultStateDir = (home: string) => resolve(appDataDir(home), "state");

/** 拆分前的默认 runDir（混合目录），仅用于一次性迁移读取。 */
const legacyStateDir = (home: string) => resolve(appDataDir(home), "run");

const defaultRuntimeDir = (env: Record<string, string | undefined>) => {
  const xdg = env.XDG_RUNTIME_DIR;
  if (xdg) return resolve(xdg, "agents-remote");
  // systemd 服务没有 XDG：退到系统临时目录（service 已 PrivateTmp=true）。
  const uid = typeof process.getuid === "function" ? process.getuid() : "user";
  return resolve(tmpdir(), `agents-remote-${uid}`);
};

export const resolveRuntimePaths = (options: ResolveRuntimePathsOptions = {}): RuntimePaths => {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  return {
    stateDir: resolve(env.AGENTS_REMOTE_STATE_DIR ?? defaultStateDir(home)),
    runtimeDir: resolve(env.AGENTS_REMOTE_RUN_DIR ?? defaultRuntimeDir(env)),
  };
};

/** 拆分前 runDir 下属于持久状态的四项；易失物（*-stderr/agent-settings/agent-status）不迁移。 */
const PERSISTENT_ENTRIES = ["token-secret", "sessions", "queues", "codex-home"] as const;

const pathExists = async (path: string): Promise<boolean> =>
  access(path, constants.F_OK).then(
    () => true,
    () => false,
  );

/**
 * 一次性迁移：拆分前默认 runDir（~/.local/share/agents-remote/run）→ stateDir。
 *
 * 仅当 stateDir 为默认值时触发（自定义目录 = 用户显式指定，不猜）；逐项「目标已存在跳过」
 * 本身即幂等机制——部分迁移后重启会续迁，不用 token-secret 之类单项当哨兵。
 * 失败 best-effort 且大声报错（绝不静默——静默失败正是本 bug 的形态）。
 */
export const migrateLegacyState = async (
  { stateDir }: RuntimePaths,
  options: MigrationOptions = {},
): Promise<{ migrated: string[]; failed: string[] }> => {
  const home = options.homeDir ?? homedir();
  const log = options.log ?? ((message: string) => console.warn(message));
  const migrated: string[] = [];
  const failed: string[] = [];

  if (stateDir !== defaultStateDir(home)) return { migrated, failed };

  const legacy = legacyStateDir(home);
  if (!(await pathExists(legacy))) return { migrated, failed };

  for (const entry of PERSISTENT_ENTRIES) {
    const from = join(legacy, entry);
    if (!(await pathExists(from))) continue;
    const to = join(stateDir, entry);
    if (await pathExists(to)) continue;
    try {
      await rename(from, to);
      migrated.push(entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push(entry);
      log(`[runtime-dir] 迁移 ${entry} 失败：${message}；手工迁移：mv '${from}' '${to}'`);
    }
  }

  if (migrated.length > 0) {
    log(`[runtime-dir] 已从 ${legacy} 迁移持久状态：${migrated.join(", ")}`);
  }
  return { migrated, failed };
};

/**
 * 创建两类目录（0700）并执行一次性迁移。
 * 目录不可用属于启动级失败；迁移失败只报错不阻塞（日志仍可写、服务仍可起）。
 */
export const ensureRuntimePaths = async (
  paths: RuntimePaths,
  options: MigrationOptions = {},
): Promise<RuntimePaths> => {
  for (const [label, dir] of [
    ["state", paths.stateDir],
    ["runtime", paths.runtimeDir],
  ] as const) {
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new StartupError(
        "RUNTIME_DIR_UNAVAILABLE",
        `${label} directory is unavailable: ${dir}. ${message}`,
      );
    }
  }
  await migrateLegacyState(paths, options);
  return paths;
};
