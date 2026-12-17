import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rmdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import type { AgentHistoryEntry } from "@agents-remote/shared";
import type { ActiveAgentSessionRefMap } from "./session-registry";

// ── pi 会话历史扫描（`~/.pi/agent/sessions/--<cwd 编码>--/<ts>_<id>.jsonl`）──────────
//
// pi 的 session 存储由 SDK 的 SessionManager 管理（append-only JSONL 树，首行 header =
// `{type:"session", id, timestamp, cwd}`）。本模块列表走 SDK 的 `SessionManager.list`
// （权威解析：header + session_info 名称 + 首条 user 消息 + 消息计数），**不 spawn CLI**；
// 删除/项目目录操作按「自算编码目录 + 文件名/header 复核」直接做 FS，与 codex-history 同构。
//
// cwd 编码（session-manager.js getDefaultSessionDirPath 源码核实）：
// `--<cwd 去掉开头 /、[/\\:] 全部换 - >--`，挂在 agentDir/sessions 下。
// agentDir 解析链：AGENTS_REMOTE_PI_AGENT_DIR（测试隔离）→ PI_CODING_AGENT_DIR（pi 官方
// env）→ `~/.pi/agent`（与终端 pi 共享）。

const FIRST_MESSAGE_MAX_LEN = 120;

/** 历史删除的 session id 白名单（pi = randomUUID 全量 UUID）。 */
const PI_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** pi agent 配置目录（登录/扩展/skills/历史共享根）。 */
export function resolvePiAgentDir(): string {
  const override = process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  if (override) return expandHome(override);
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir) return expandHome(envDir);
  return join(homedir(), ".pi", "agent");
}

/** env 里的 `~` / `~/x` 展开为 homedir（pi 自身对 PI_CODING_AGENT_DIR 不展开——不展开
 *  会在 cwd 下造出字面 `~` 目录，历史与列表双错位，code review P2）。 */
function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return resolve(path);
}

/** 项目 cwd → pi session 目录（编码规则与 SDK getDefaultSessionDirPath 逐字一致）。 */
export function piSessionsDir(projectPath: string): string {
  const resolved = resolve(projectPath);
  const safePath = `--${resolved.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(resolvePiAgentDir(), "sessions", safePath);
}

/**
 * session 文件归属复核（header.cwd）。`--<cwd>--` 编码把 `/`、`\`、`:` 统一换 `-`，
 * 是**多对一**映射（如 `a:b` 与 `a-b` 落同一目录）——而 SDK `SessionManager.list` 在
 * 「目录 = 默认目录」时不按 header cwd 过滤（源码核实），故列表/项目级删除必须自行按
 * header.cwd 复核，否则可读到/删掉碰撞项目的会话（security review P1）。项目重命名时
 * 由 migratePiHistoryProject 改写 header，本复核对改名后的历史同样成立。
 */
async function headerBelongsToProject(filePath: string, projectPath: string): Promise<boolean> {
  const header = await readSessionHeader(filePath);
  return Boolean(
    header &&
    header.type === "session" &&
    typeof header.cwd === "string" &&
    resolve(header.cwd) === resolve(projectPath),
  );
}

/**
 * 列出项目历史 pi session（与 listCodexHistory 同返回形状，供 session-routes 合流）。
 * activePiSessionMap：piSessionId → 活跃 agent session ref（getActivePiSessionMap），用于
 * hasActiveSession / activeSessionId / lastActivityAt 覆盖（活跃条目时间 = 实例活动时间）。
 */
export async function listPiHistory(
  projectPath: string,
  activePiSessionMap: ActiveAgentSessionRefMap,
): Promise<AgentHistoryEntry[]> {
  const dir = piSessionsDir(projectPath);
  const sessions = await SessionManager.list(projectPath, dir);

  const entries = await Promise.all(
    sessions.map(async (info): Promise<AgentHistoryEntry | null> => {
      // 编码碰撞防护：只列 header.cwd 属于本项目的文件（见 headerBelongsToProject）。
      if (!(await headerBelongsToProject(info.path, projectPath))) return null;
      const size = await stat(info.path)
        .then((s) => s.size)
        .catch(() => undefined);
      if (size === undefined) return null; // 文件在 list 后被删 → 跳过
      const activeRef = activePiSessionMap.get(info.id);
      const firstMessage = firstMessageOf(info);
      return {
        provider: "pi",
        piSessionId: info.id,
        title: info.name?.trim() || null,
        firstMessage,
        startedAt: toIso(info.created),
        lastActivityAt: activeRef?.updatedAt ?? toIso(info.modified),
        fileSize: size,
        hasActiveSession: activeRef !== undefined,
        activeSessionId: activeRef?.sessionId,
      };
    }),
  );

  return entries
    .filter((e): e is AgentHistoryEntry => e !== null)
    .sort((a, b) => {
      const aTime = a.lastActivityAt ?? a.startedAt ?? "";
      const bTime = b.lastActivityAt ?? b.startedAt ?? "";
      return bTime.localeCompare(aTime);
    });
}

const toIso = (date: Date): string | null => {
  const t = date.getTime();
  return Number.isNaN(t) ? null : date.toISOString();
};

/** 首条 user 消息（SDK 无消息时返回 "(no messages)" 占位 → 归一为 null）。 */
const firstMessageOf = (info: SessionInfo): string | null => {
  const text = info.firstMessage?.trim();
  if (!text || text === "(no messages)") return null;
  return text.slice(0, FIRST_MESSAGE_MAX_LEN);
};

/** session 文件首行 header（`{type:"session", id, cwd}`）；解析失败 → null。 */
async function readSessionHeader(
  filePath: string,
): Promise<{ id?: unknown; cwd?: unknown; type?: unknown } | null> {
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      return JSON.parse(line) as { id?: unknown; cwd?: unknown; type?: unknown };
    }
    return null;
  } catch {
    return null;
  } finally {
    rl.close();
    stream.destroy();
  }
}

/**
 * 删除单条 pi 历史会话（session JSONL 文件）。活跃判定在 handler 层（activeMap 409），
 * 本函数管文件 + header 复核。
 *
 * 安全：piSessionId 先过 UUID 白名单；删除目标来自**目录扫描 + 文件名尾段匹配**
 *（`_<id>.jsonl`），再以 header id / cwd 复核（防文件名碰巧相等/跨项目路径注入）；
 * 用户输入永不拼接为完整路径。
 *
 * @returns false = 未找到/未删除匹配文件（幂等成功）
 * @throws piSessionId 非法（UUID 白名单外）
 */
export async function deletePiHistoryEntry(
  piSessionId: string,
  projectPath: string,
): Promise<boolean> {
  if (!PI_SESSION_ID_PATTERN.test(piSessionId)) {
    throw new Error(`invalid pi session id: ${JSON.stringify(piSessionId)}`);
  }
  const dir = piSessionsDir(projectPath);
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return false; // 目录不存在 = 无历史（幂等）
  }
  const matches = files.filter((f) => f.endsWith(`_${piSessionId}.jsonl`));
  const resolvedProject = resolve(projectPath);
  let deleted = 0;
  for (const file of matches) {
    const path = join(dir, file);
    const header = await readSessionHeader(path);
    if (!header || header.type !== "session" || header.id !== piSessionId) continue;
    if (typeof header.cwd !== "string" || resolve(header.cwd) !== resolvedProject) continue;
    await unlink(path);
    deleted += 1;
  }
  // 按实际删除数返回（文件名命中但 header 复核不过 = 未删——返回 true 会让 handler
  // 谎报「已删」，code review P2）。
  return deleted > 0;
}

/**
 * 项目删除：只删 header.cwd 属于本项目的 session 文件（编码碰撞目录可能同时存有另一
 * 项目的会话——逐文件复核后 unlink，非本项目文件原样保留）。目录清空才移除；仍有其它
 * 文件（碰撞项目/异常残留）则保留目录。不存在即幂等成功。
 */
export async function deletePiHistoryProject(projectPath: string): Promise<void> {
  const dir = piSessionsDir(projectPath);
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return; // 无历史
  }
  await Promise.all(
    files
      .filter((file) => file.endsWith(".jsonl"))
      .map(async (file) => {
        const path = join(dir, file);
        if (await headerBelongsToProject(path, projectPath)) {
          await unlink(path).catch(() => {});
        }
      }),
  );
  await rmdir(dir).catch(() => {}); // 非空（他项目文件/非 jsonl 残留）→ 保留
}

/**
 * 项目重命名：pi session 目录跟迁到新 cwd 编码目录，并改写 session 文件 header 的
 * `cwd`——列表/项目删除都以 header.cwd 判归属（见 headerBelongsToProject），不改写
 * 会让改名后的历史「消失」、也留下列表归属歧义。
 *
 * **逐文件按 header 归属迁移（security review P2）**：编码目录是多对一映射（`a:b`
 * 与 `a-b` 落同一目录），整目录 rename + 无条件重写全部 header 会把碰撞项目的会话
 * 一并搬走/改写（跨项目污染历史）。这里只处理 header.cwd === 旧项目路径的 `.jsonl`；
 * 他项目文件原地保留（目录因此清空才移除）。源目录不存在 → 幂等返回。
 *
 * 目标目录已存在（碰撞项目的编码目录）时不冒险合并（session 文件含活跃树状态，
 * 逐文件 link/unlink 易产生半态），抛错交用户处理。
 */
export async function migratePiHistoryProject(
  oldProjectPath: string,
  newProjectPath: string,
): Promise<void> {
  const from = piSessionsDir(oldProjectPath);
  const to = piSessionsDir(newProjectPath);
  const nextCwd = resolve(newProjectPath);

  let files: string[];
  try {
    files = await readdir(from);
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ENOENT") return; // 无历史
    throw error;
  }

  const owned = (
    await Promise.all(
      files
        .filter((file) => file.endsWith(".jsonl"))
        .map(async (file) =>
          (await headerBelongsToProject(join(from, file), oldProjectPath)) ? file : null,
        ),
    )
  ).filter((file): file is string => file !== null);
  if (owned.length === 0) return; // 无本项目历史：目录（可能全属碰撞项目）原样保留

  // 编码碰撞：新旧路径同一目录 → 只改写归属本项目的 header，不搬目录。
  if (from !== to) {
    const targetExists = await stat(to)
      .then(() => true)
      .catch(() => false);
    if (targetExists) {
      throw new Error(`pi session dir already exists for ${newProjectPath}: ${to}`);
    }
    await mkdir(to, { recursive: true });
    await Promise.all(
      owned.map((file) =>
        rename(join(from, file), join(to, file)).catch((error: unknown) => {
          console.warn(`[pi-agent-history] move failed: ${file}`, error);
        }),
      ),
    );
  }

  await Promise.all(
    owned.map((file) =>
      rewriteSessionCwd(join(to, file), nextCwd).catch((error: unknown) => {
        // 单个文件改写失败不阻断迁移（其余文件照常）——但不能静默：该文件的历史此后
        // 在列表里「消失」，日志是唯一的诊断线索（code review P2）。
        console.warn(`[pi-agent-history] rewrite cwd failed: ${file}`, error);
      }),
    ),
  );

  if (from !== to) await rmdir(from).catch(() => {}); // 非空（碰撞项目文件）→ 保留
}

/**
 * 流式改写 session 文件首行 header 的 cwd（其余行原样拷贝；首行非 session header 时不动）。
 * 大文件（长会话 JSONL）不整文件进内存。写临时文件后 rename，避免半写坏文件。
 */
async function rewriteSessionCwd(filePath: string, nextCwd: string): Promise<void> {
  const tmp = `${filePath}.rewrite-${process.pid}`;
  const input = createReadStream(filePath, { encoding: "utf8" });
  const output = createWriteStream(tmp, { encoding: "utf8" });
  const rl = createInterface({ input, crlfDelay: Infinity });
  let first = true;
  try {
    for await (const line of rl) {
      if (!first) {
        output.write(`${line}\n`);
        continue;
      }
      first = false;
      try {
        const header = JSON.parse(line) as { type?: unknown; cwd?: unknown };
        if (header.type === "session" && typeof header.cwd === "string") header.cwd = nextCwd;
        output.write(`${JSON.stringify(header)}\n`);
      } catch {
        output.write(`${line}\n`); // 首行非 JSON → 原样保留
      }
    }
    await new Promise<void>((resolveDone, rejectDone) => {
      output.on("error", rejectDone);
      output.end(() => resolveDone());
    });
  } finally {
    rl.close();
    input.destroy();
  }
  await rename(tmp, filePath);
}
