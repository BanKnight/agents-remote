import { randomUUID } from "node:crypto";
import { constants as fsConstants, existsSync } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  PiAgentSessionStats,
  PiAgentStreamServerMessage,
  PiAgentUiPlan,
  PiAgentUiRequest,
  PiRpcModelInfo,
  PiRpcSlashCommand,
} from "@agents-remote/shared";
import { getAgentDir, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { RuntimeStream } from "./session-registry";
import type { TurnCheckpointer } from "./turn-checkpointer";
import { PiSessionRelay } from "./pi-relay";
import { getAgentProviderProfile } from "./agent-provider-profiles";
import { buildMcpInjectorForProvider, type McpSpawnConfig } from "./mcp-injector";

// ── PiAgentRuntime（项目级 pi provider，RPC 子进程）─────────────────────────────────
//
// 每会话一个 `node <pi-cli> --mode rpc --session-id <id>` 子进程（JSONL over stdio；
// argv 数组直拉，非 tmux）。协议事实（0.84.2 源码 + 冒烟实测，见计划 misty-munching-sun.md）：
// - stdin 命令：`{type:"prompt"|"abort"|"get_state"|... , id?}`；
// - stdout：`{type:"response", command, success, data|error}`（按 id 关联）、agent 事件
//   （`agent_start`/`message_start`/`message_update`/`message_end`/`turn_end`/
//   `tool_execution_*`/`agent_settled`）、`extension_ui_request`（扩展 UI 对话框/
//   通知）、`extension_error`。
// - **`message_update` 不含完整 `message`**（`toJsonEvent` 只留 `{type,usage,
//   assistantMessageEvent}` 且剥掉 `partial`）→ 服务端**原样透传 delta**（不再累积重建
//   全量快照：每 delta 广播整条消息是 O(T²) 线上字节 + live 缓冲内存平方增长，perf
//   review P0）。累积在 web 侧 applyPiFrame 内做（以 raw 尾部未完 assistant 为 base，
//   copy-on-write），raw/回放/派生全部不变；message_start/end 仍带完整 message。
// - 历史权威源 = `get_entries`（append-only 完整日志；按 leafId 回溯出 active branch，
//   被 fork 弃掉的旁支自动排除）——ensureRunning 时合成 message_start/message_end 历史行
//   定格进 relay；user 消息追加 `pi_user_entry` 补充帧带 entryId（checkpoint 锚，见
//   docs/design/checkpoint-rollback.md §8.1）。
// - 扩展 UI 阻塞方法（select/confirm/input/editor）需回 `{type:"extension_ui_response",
//   id, value|confirmed|cancelled}`；notify/setStatus/setTitle/set_editor_text 为
//   fire-and-forget。pi-kit 的 permissions 审批卡即经此到 Web。
//
// 与全局 chat 页 PiRuntime 的差异：不进程内嵌入 SDK——用 CLI 的 RPC 模式（用户已拍板），
// 共享用户 `~/.pi/agent`（登录/扩展/skills/历史与终端 pi 一致；测试用
// AGENTS_REMOTE_PI_AGENT_DIR 隔离）。

/** pi CLI 的 dist/cli.js 绝对路径（从 api 的依赖解析；测试可用 AGENTS_REMOTE_PI_CLI 覆盖）。 */
let cachedPiCliPath: string | undefined;
export function resolvePiCliPath(): string {
  const override = process.env.AGENTS_REMOTE_PI_CLI;
  if (override) return override;
  if (cachedPiCliPath) return cachedPiCliPath;
  // 包 exports 只声明 `types`/`import` 条件（无 `require`/`default`）——createRequire()
  // .resolve 会抛 ERR_PACKAGE_PATH_NOT_EXPORTED（bun 报 MODULE_NOT_FOUND，实证于
  // 2026-12-17 M1 冒烟：创建 pi 会话 500）。改用 ESM 解析取包入口；CLI 与 dist/index.js
  // 同目录（package.json bin = dist/cli.js）。
  const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
  cachedPiCliPath = join(dirname(fileURLToPath(entry)), "cli.js");
  return cachedPiCliPath;
}

/** pi CLI 的 node 可执行文件（测试 seam；pi 的 bin 是 node shebang）。 */
const resolveNodeBin = (): string => process.env.AGENTS_REMOTE_PI_NODE ?? "node";

/** pi 子进程的最小环境白名单（security review P0，照抄 codexSpawnEnv 先例）：API 进程
 * 的其余 env（APP_PASSWORD / provider API key / tunnel 内部配置）不经环境泄漏给 agent
 * 进程及其工具执行面。HOME 供 `~/.pi/agent` 兜底（登录/扩展/历史）、PATH 供代理二进制、
 * 代理/locale/TMPDIR 是基础运行面、PI_CODING_AGENT_DIR 支持自定义共享目录。 */
const PI_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TZ",
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "PI_CODING_AGENT_DIR",
] as const;

export function piSpawnEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PI_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  const agentDirOverride = process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  if (agentDirOverride) env.PI_CODING_AGENT_DIR = agentDirOverride;
  return env;
}

// ── 项目信任（批次 8）───────────────────────────────────────────────────────────
//
// pi rpc 启动时序（1.10 实测）：`runRpcMode` 先 `await rebindSession()`（串行执行所有
// 扩展的 session_start），**之后**才 attach stdin 行读取器。扩展在 session_start 期间
// 发起的 confirm 应答行没人读 → promise 永不 resolve → 进程空转退出。因此 pi-code 的
// 「Trust this project?」弹窗在 rpc 下**必然死锁**，信任决定只能在 spawn 前落定。
// 落点 = pi 自己的 `~/.pi/agent/trust.json`（与终端 pi / pi-code 共用同一份）：
//   - 有 true 决定 → 正常 spawn（pi-code 读到 savedDecision=true 不再确认）；
//   - 有 false 决定 → 正常 spawn（pi 视为未信任，pi-code 不加载、不弹窗）；
//   - 无决定 → 前端先确认；取消/超时则本次 spawn 带 `--no-approve`（不加载、无弹窗、
//     不写文件，下次打开再问）。

/** 子进程实际使用的 pi agent 目录（与 piSpawnEnv 的 PI_CODING_AGENT_DIR 同口径）。 */
export function piAgentDir(): string {
  return process.env.AGENTS_REMOTE_PI_AGENT_DIR ?? getAgentDir();
}

/** 项目信任决定（父目录继承与 pi ProjectTrustStore 同源）；读失败按「无决定」。 */
export function readPiProjectTrust(projectPath: string, agentDir = piAgentDir()): boolean | null {
  try {
    return new ProjectTrustStore(agentDir).get(projectPath);
  } catch (error) {
    console.warn(`[pi-agent] read project trust failed ${projectPath}`, error);
    return null;
  }
}

/**
 * 写项目信任决定（helper 支持 true/false，与 pi `ProjectTrustStore` 同源）；失败返回 false。
 * 当前 API 只在用户确认时写 true——取消/超时**不落盘**，下次打开再问（见 pi-agent-stream
 * `askProjectTrust`），与 pi-code 终端「取消写 false」刻意不同：web 用户取消可能只是没空看，
 * 不应被永久记住为拒绝。
 */
export function writePiProjectTrust(
  projectPath: string,
  decision: boolean,
  agentDir = piAgentDir(),
): boolean {
  try {
    new ProjectTrustStore(agentDir).set(projectPath, decision);
    return true;
  } catch (error) {
    console.warn(`[pi-agent] write project trust failed ${projectPath}`, error);
    return false;
  }
}

/**
 * codemode 启用参数：`+codemode` 是 `--tools` modifier，只追加默认工具选择（保留
 * read/bash/edit/write，不覆盖用户 settings 的 defaultTools），RPC 与 terminal TUI
 * 两形态一致启用。**强制附加**：用户 settings 写 `-codemode` 或白名单排除也退不掉；
 * 嵌套调用仍逐次过 pi-keeper 的 tool_call 权限 hook（带 parentToolCallId）与 plan 拒答。
 */
export const PI_CODEMODE_TOOL_ARGS = ["--tools", "+codemode"] as const;

/** RPC 形态 argv 前缀（web 会话走这条；与 buildPiTerminalArgs 同序：command → mode → mcp → codemode）。 */
export function buildPiRpcArgs(command: string[], mcpArgs: string[] = []): string[] {
  return [...command, "--mode", "rpc", ...mcpArgs, ...PI_CODEMODE_TOOL_ARGS];
}

/**
 * RPC 形态完整 argv（doEnsureRunning 实际 spawn 的）：前缀 + session/model/thinking。
 * 项目信任（批次 8）：`noApprove` 为真时追加 `--no-approve`——用于「`trust.json` 无
 * 肯定决定」的场景，强制 pi 按未信任处理，pi-code 因而既不加载项目 `.claude` 资源、
 * 也不会在 session_start 发起必然死锁的 confirm（见上方「项目信任」段）。
 */
export function buildPiRpcSpawnArgs(
  target: { piSessionId?: string; piSessionFile?: string; model?: string; thinkingLevel?: string },
  command: string[] = [resolveNodeBin(), resolvePiCliPath()],
  mcpArgs: string[] = [],
  options: { noApprove?: boolean } = {},
): string[] {
  const args = buildPiRpcArgs(command, mcpArgs);
  if (options.noApprove) args.push("--no-approve");
  // `--session` 只认真实存在的文件（同 buildPiTerminalArgs 注释：不存在的路径会让 pi
  // 静默换新 id）；否则回落 `--session-id` 保住会话身份。
  if (target.piSessionFile && existsSync(target.piSessionFile)) {
    args.push("--session", target.piSessionFile);
  } else if (target.piSessionId) {
    args.push("--session-id", target.piSessionId);
  }
  if (target.model) args.push("--model", target.model);
  if (target.thinkingLevel) args.push("--thinking", target.thinkingLevel);
  return args;
}

/**
 * terminal 形态 argv（agent-tui 的 switchPiToTerminal 用）：`node <cli> --session <file>`
 * 或 `--session-id <id>`（creating it if missing）——**不带 `--mode rpc`**，CLI 缺省即交互
 * TUI；模型/thinking/历史由 session 自身恢复（我们不重复持久化进 metadata）。
 * 不带 `--no-approve`：终端是用户亲手操作的 TUI，项目信任交给 CLI 自己的交互确认面。
 * RPC 形态不适用这条路——pi rpc 先串行执行扩展 `session_start`、之后才 attach stdin
 * 读取器，任何启动期 UI 确认（pi 内置提示 / pi-code 的 `ctx.ui.confirm`）都收不到应答，
 * 必然死锁（pi-code-config-migration.md §3.1）。因此 RPC 由 api 在 spawn 前决定信任：
 * `readPiProjectTrust` 为 true 才不加 `--no-approve`，其余（含无决定且用户取消/超时）
 * 一律追加，确认卡在 spawn 前经 `pi_ui_request` 通道弹给 web。
 */
export function buildPiTerminalArgs(
  target: { piSessionId?: string; piSessionFile?: string },
  command: string[] = [resolveNodeBin(), resolvePiCliPath()],
  mcpArgs: string[] = [],
): string[] {
  const args = [...command, ...mcpArgs, ...PI_CODEMODE_TOOL_ARGS];
  // `--session` 只认真实存在的文件：pi 的 get_state 在首条消息前就报告 sessionFile
  // （计划路径，磁盘上还没有文件，实测 0.84.2）——拿不存在的路径喂 `--session` 时 pi
  // 会**静默生成一个全新随机 session id**（实测），会话身份漂移。文件不存在 → 回落
  // `--session-id`（id 被尊重，首条消息后才落盘）。
  if (target.piSessionFile && existsSync(target.piSessionFile)) {
    args.push("--session", target.piSessionFile);
  } else if (target.piSessionId) {
    args.push("--session-id", target.piSessionId);
  }
  return args;
}

/**
 * terminal 形态的 tmux -e 覆盖：只放测试隔离 seam 覆盖的 agent 目录；其余基础 env
 * （PATH/HOME/代理）由 tmux server 继承，重放既无意义又会把键值摊进 tmux client argv。
 */
export function piTerminalEnv(extra?: Record<string, string>): Record<string, string> | undefined {
  const agentDir = piSpawnEnv().PI_CODING_AGENT_DIR;
  const env = { ...(agentDir ? { PI_CODING_AGENT_DIR: agentDir } : {}), ...extra };
  return Object.keys(env).length > 0 ? env : undefined;
}

/** RPC 请求超时（prompt 响应在 preflight 成功即回，不等整轮；compact 是完整压缩）。 */
const PI_RPC_TIMEOUT_MS = 60_000;
const PI_COMPACT_TIMEOUT_MS = 10 * 60_000;

/** turn 进行中再来的 user 消息排队上限（与 codex/acp 同值）。 */
const PI_PENDING_QUEUE_CAP = 32;

/** 阻塞型扩展 UI 请求的应答上限。M1 还没有应答面——不兜底会让会话永久停在 blocked
 *  （任何后续消息都排队不执行）；M3 接上审批卡后同样保留（过期卡片点按无效比自动
 *  取消更糟）。超时按「用户取消」应答扩展，并如实发一条 pi_error。 */
const PI_UI_RESPONSE_TIMEOUT_MS = 5 * 60_000;

/** 扩展命令（如 `/plan`）不产生 agent run，也没有 `agent_settled`——prompt 预检成功后
 *  用 `get_state.isStreaming` 复核「确实没有 run 在飞」才把 working 落回 done。扩展命令
 *  里 fire-and-forget 的 `sendUserMessage` 会经几个微任务/异步检查才把 isStreaming 置真，
 *  所以 idle 时再等一个复核窗口复确认，避免把真跑的 run 误判成无 run。 */
const PI_PROMPT_SETTLE_RECHECK_MS = 120;

/** 合成历史时只放行 web 渲染层认识的 role（自定义 message 形态跳过，防前端按
 *  toolResult 形状解码时崩）。`custom` 只来自 custom_message 条目（见下）。 */
const PI_RENDERABLE_ROLES = new Set(["user", "assistant", "toolResult"]);

/** session entry 的最小形状（`get_entries` 返回 append-only 条目；message 条目带 message，
 *  custom_message 条目直接平铺 customType/content/display/details/timestamp）。 */
export type PiSessionFileEntry = {
  id: string;
  parentId?: string | null;
  type?: string;
  message?: Record<string, unknown>;
  customType?: string;
  content?: unknown;
  display?: boolean;
  details?: unknown;
  /** `custom` 条目的载荷（`appendCustomEntry(customType, data)` 的 data 字段；
   *  pi-keeper 的 `{ mode, planFilePath }` 走这里）。 */
  data?: unknown;
  timestamp?: string | number;
};

/** plan 批准请求的标题首行（pi-keeper `plan-approval.ts` 的 `selectPlanActionPlain`）。 */
const PI_PLAN_READY_TITLE = "Plan ready";

/** 计划正文随 select 帧下发，读取上限 64 KiB（超出截断，不拒答）。 */
export const PI_PLAN_FILE_MAX_BYTES = 64 * 1024;

/** plan 正文补挂的 `get_entries` 短超时：它先于审批登记执行，读慢了会拖住审批卡
 *  （常规 rpc 请求 60s 超时不适合这里）。超时/失败 = 无正文降级。 */
const PI_PLAN_ENTRIES_TIMEOUT_MS = 3_000;

/** 是否为 plan 批准请求（keeper `exit_plan_mode` → rpc `ctx.ui.select`，标题首行固定）。 */
export function isPlanApprovalRequest(
  request: Pick<PiAgentUiRequest, "method" | "title">,
): boolean {
  return (
    request.method === "select" && request.title.split("\n")[0]?.trim() === PI_PLAN_READY_TITLE
  );
}

/** pi-keeper 权限审批弹窗的标题首行（ask.ts dialogTitle / remote-asks.ts prefixTitle）：
 *  `Permission required (<mode> mode)`、`Permission required (subagent, <mode> mode)`；
 *  后台子 agent 的请求首行带 `Background subagent <label>: ` 前缀。 */
const PI_KEEPER_PERMISSION_TITLE_RE =
  /^(?:Background subagent .+: )?Permission required \((?:subagent, )?[a-z][a-z-]* mode\)$/;

/** pi-keeper 权限弹窗的两个必选二值（extensions/options.ts ALLOW_ONCE / REJECT）：
 *  primary 恒含精确 Yes + No（More… 次级列表不含），应答按精确值匹配。 */
const PI_KEEPER_PERMISSION_ALLOW = "Yes";
const PI_KEEPER_PERMISSION_REJECT = "No";

/** 是否为 pi-keeper 权限审批请求（登记 ApprovalCenter 的判据）。
 *  select + options 同时含精确 Yes/No + 标题首行形如 Permission required——已逐一核对
 *  keeper / pi-code 其它 select 调用点（plan 批准、/mode、/permissions、keeper 命令、
 *  ladder、scope、rulebook / project review 等）不会同时命中。 */
export function isKeeperPermissionRequest(
  request: Pick<PiAgentUiRequest, "method" | "title"> & { options?: readonly string[] },
): boolean {
  if (request.method !== "select") return false;
  const options = request.options ?? [];
  if (
    !options.includes(PI_KEEPER_PERMISSION_ALLOW) ||
    !options.includes(PI_KEEPER_PERMISSION_REJECT)
  ) {
    return false;
  }
  const firstLine = request.title.split("\n")[0]?.trim() ?? "";
  return PI_KEEPER_PERMISSION_TITLE_RE.test(firstLine);
}

/** 从 keeper 权限标题解析审批卡字段：首行为 `Permission required (...)`，其后是
 *  描述块 + hints + 非 TUI 预览（多行命令续行 / `(full command shown below)` 占位符
 *  对应的完整命令 / write+edit diff；keeper dialog.ts 拼进 RPC select title）。
 *  toolName 取首个描述行标签；inputSummary **完整保留其余所有行**（安全边界：审批人看到
 *  的必须与实际执行内容一致——续行 / 预览尾部不得被首行摘要吞掉，危险续行统一进卡片
 *  文本供 hot 标记与阅读）。 */
export function parseKeeperPermissionSummary(request: Pick<PiAgentUiRequest, "title">): {
  toolName: string;
  inputSummary: string;
} {
  const bodyLines = request.title.split("\n").slice(1);
  const firstIdx = bodyLines.findIndex((line) => line.trim().length > 0);
  if (firstIdx === -1) return { toolName: "permission", inputSummary: "permission" };
  const descriptionLine = bodyLines[firstIdx]?.trim() ?? "";
  const subagentMatch = /^([^\s(]+) \([^)]*\):\s*(.*)$/.exec(descriptionLine);
  const colonMatch = subagentMatch ? null : /^([^\s:]+):\s*(.*)$/.exec(descriptionLine);
  const spaceMatch =
    subagentMatch || colonMatch ? null : /^([^\s:]+)\s+(.*)$/.exec(descriptionLine);
  let toolName = "permission";
  let main = "";
  if (subagentMatch) {
    toolName = "subagent_launch";
    main = subagentMatch[2] ?? "";
  } else if (colonMatch) {
    toolName = colonMatch[1] ?? "permission";
    main = colonMatch[2] ?? "";
  } else if (spaceMatch) {
    toolName = spaceMatch[1] ?? "permission";
    main = spaceMatch[2] ?? "";
  } else if (descriptionLine.length > 0) {
    toolName = descriptionLine;
  }
  const firstSummary = (main === "" ? toolName : `${toolName}: ${main}`)
    .replace(/\s+/g, " ")
    .trim();
  const rest = bodyLines.slice(firstIdx + 1).map((line) => line.replace(/\s+$/g, ""));
  // 只去尾部空行，保留描述行后的空行 / 缩进（预览块与 diff 依赖原有排版）。
  while (rest.length > 0 && rest[rest.length - 1]?.trim() === "") rest.pop();
  const inputSummary = rest.length > 0 ? `${firstSummary}\n${rest.join("\n")}` : firstSummary;
  return { toolName, inputSummary };
}

/**
 * 会话条目里最后一条 pi-keeper 状态记录的 planFilePath（keeper 恢复语义同口径：
 * 只认最后一条，它没有路径就是「当前不在 plan 模式/计划已清」）。
 */
export function parsePlanFilePathFromEntries(
  entries: readonly PiSessionFileEntry[],
): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const node = entries[i];
    if (node?.type !== "custom" || node.customType !== "pi-keeper") continue;
    const data = node.data as { planFilePath?: unknown } | undefined;
    return typeof data?.planFilePath === "string" && data.planFilePath
      ? data.planFilePath
      : undefined;
  }
  return undefined;
}

/** 读计划文件：realpath 必须落在 `<agentDir>/plans` 内（防逃逸），超限截断。
 *  一次打开、按 fd 有界读取——`plans/` 内容由模型可写，整读会让超大文件/FIFO 吃住
 *  控制平面进程；`O_NOFOLLOW` 拒绝叶子符号链接（realpath 与 open 之间换靶的 TOCTOU）。
 *  目录/文件不存在或不可读 → undefined（读不到只是没有正文，不阻塞审批）。 */
export async function readPiPlanFile(planFilePath: string): Promise<PiAgentUiPlan | undefined> {
  let handle: FileHandle | undefined;
  try {
    const plansDir = await realpath(join(piAgentDir(), "plans"));
    const resolved = await realpath(planFilePath);
    if (resolved !== plansDir && !resolved.startsWith(`${plansDir}${sep}`)) return undefined;
    handle = await open(resolved, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    if (!(await handle.stat()).isFile()) return undefined;
    // 有界循环读（POSIX 不保证一次读满）；读满上限后探 1 字节定 truncated——不信
    // stat.size（stat 与 read 之间文件可能增长）。UTF-8 在边界切断可能出现一个替换符。
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < PI_PLAN_FILE_MAX_BYTES) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, PI_PLAN_FILE_MAX_BYTES - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    const probe = Buffer.alloc(1);
    const truncated =
      total >= PI_PLAN_FILE_MAX_BYTES && (await handle.read(probe, 0, 1, total)).bytesRead > 0;
    return {
      path: resolved,
      content: Buffer.concat(chunks).toString("utf8"),
      truncated,
    };
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** custom_message 条目 → role:"custom" 消息（与 live `sendCustomMessage` 帧同形：
 *  timestamp 归一为 ms；缺失/非法时间戳省略该字段）。 */
export function customMessageFromEntry(
  entry: PiSessionFileEntry,
): Record<string, unknown> | undefined {
  if (entry.type !== "custom_message" || typeof entry.customType !== "string") return undefined;
  const rawTs = entry.timestamp;
  const parsed =
    typeof rawTs === "number" ? rawTs : typeof rawTs === "string" ? Date.parse(rawTs) : Number.NaN;
  return {
    role: "custom",
    customType: entry.customType,
    content: entry.content ?? [],
    ...(entry.display !== undefined ? { display: entry.display } : {}),
    ...(entry.details !== undefined ? { details: entry.details } : {}),
    ...(Number.isFinite(parsed) ? { timestamp: parsed } : {}),
  };
}

/** 活跃分支条目 → 可渲染历史消息（按文件序；user 消息带上 entryId 作 checkpoint 锚）。 */
export function historyMessagesFromChain(
  chain: PiSessionFileEntry[],
): { message: Record<string, unknown>; entryId?: string }[] {
  const out: { message: Record<string, unknown>; entryId?: string }[] = [];
  for (const node of chain) {
    const message =
      node.message ?? (node.type === "custom_message" ? customMessageFromEntry(node) : undefined);
    if (!message || typeof message.role !== "string") continue;
    if (message.role === "custom") {
      out.push({ message });
      continue;
    }
    if (!PI_RENDERABLE_ROLES.has(message.role)) continue;
    out.push({
      message,
      ...(message.role === "user" && typeof node.id === "string" ? { entryId: node.id } : {}),
    });
  }
  return out;
}

/**
 * 活跃分支（leaf 沿 parentId 回溯的祖先集，按文件序过滤）：`get_entries` 是 append-only
 * 全量日志（含被 fork/rewind 弃掉的旁支），回放只能取当前 leaf 的祖先链。leafId 缺失或
 * 不在条目表（旧文件/异常）→ 全量兜底（宁可多放，不丢历史）。
 */
export function activeEntryChain<T extends PiSessionFileEntry>(
  entries: T[],
  leafId?: string | null,
): T[] {
  if (!leafId) return entries;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const onChain = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | null | undefined = leafId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    onChain.add(cursor);
    cursor = node.parentId ?? null;
  }
  if (onChain.size === 0) return entries;
  return entries.filter((entry) => onChain.has(entry.id));
}

/** message.content 的文本投影（string 或 [{type:"text",text}] 数组，其余块忽略）。 */
export function messageTextOf(message: Record<string, unknown> | undefined): string {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

export type PiAgentSpawnTarget = {
  sessionId: string;
  projectName: string;
  /** runtimeKey = Map key（`ar-agent-pi-…`）。 */
  runtimeKey: string;
  /** session cwd（Project-safe resolver 产出的绝对路径）。 */
  projectPath: string;
  /** 创建时钉下的 pi session id（`--session-id` 精确恢复 / 首次创建）。 */
  piSessionId?: string;
  /** 已回读的 session 文件路径（`--session` 优先于 id，精确恢复同一份 JSONL）。 */
  piSessionFile?: string;
  /** 初始模型（provider/modelId；空 = pi 默认）。 */
  model?: string;
  /** 初始 thinking level（空 = pi 默认）。 */
  thinkingLevel?: string;
};

/** 项目信任预检结果（批次 8）：让 open 能区分「确认了但没存下来」并提示用户。 */
export type PiProjectTrustOutcome = {
  /** 本次是否发起了询问（已有 trust.json 决定时为 false）。 */
  asked: boolean;
  approved: boolean;
  /** 确认是否成功写入 trust.json（false = 本次仍以未信任形态运行）。 */
  persisted: boolean;
  /** 是否因此重启了已运行的未信任进程。 */
  restarted: boolean;
};

type PiSessionEntry = {
  sessionId: string;
  projectName: string;
  projectPath: string;
  runtimeKey: string;
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  conn: PiRpcConn;
  relay: PiSessionRelay;
  /** runtime 纪元（每次启动新值）：seq 从 0 重排，跨进程的旧锚靠它失效。 */
  epoch: string;
  /** 本次进程是否以已信任项目拉起（信任后置变更需重启才能加载项目配置）。 */
  projectTrusted: boolean;
  /** 下一条 relay 行的顶层 seq（历史与 live 共用同一单调计数——增量回放锚）。 */
  nextSeq: number;
  status: "working" | "blocked" | "done" | "error" | "closed";
  /** 扩展 UI 阻塞前的状态（resolve 后回落）。 */
  statusBeforeBlocked: "working" | "done";
  /** 等待用户应答的扩展 UI 请求（respond_ui 校验 + 多端补发用）。 */
  pendingUi: Map<string, PiAgentUiRequest>;
  /** 阻塞请求的应答倒计时（超时自动取消，见 PI_UI_RESPONSE_TIMEOUT_MS）。 */
  uiTimers: Map<string, ReturnType<typeof setTimeout>>;
  /** 最近一次 get_state 快照（模型/thinking 选择器与状态帧的数据源）。 */
  state: Record<string, unknown>;
  /** 最近一次推送的目录快照（models/levels/commands）——标量帧不进回放缓冲，订阅
   *  接入时从这里重放（delta 重连不重拉目录）。 */
  catalogs: {
    models?: PiRpcModelInfo[];
    levels?: string[];
    commands?: PiRpcSlashCommand[];
  };
  /** 最近一次的会话标题（pi_title latest-wins，重连补发）。 */
  title?: string;
  /** 排队中的用户消息（turn 进行中入队，agent_settled 后 flush）。 */
  queue: PiPendingMessage[];
  /** 原生转向/后续队列快照（queue_update → latest-wins 帧 + 重连补发）。 */
  queueState: { steering: string[]; followUp: string[] };
  /** 最近一次 get_session_stats 快照（连接/轮末/压缩后刷新，重连补发）。 */
  stats?: PiAgentSessionStats;
  /** 统计请求序号（乱序守卫：只认最后一次请求的响应）。 */
  statsReqId: number;
  /** 运行中 steer/follow_up 的在途请求数（原生队列上限判定用，见 queueNative）。 */
  nativeQueueInFlight: number;
  /** 最近一次绑定过的 user message entryId（captureUserEntry 去重：同一条消息不重复绑定）。 */
  lastUserEntryId?: string;
};

type PiPendingMessage = {
  text: string;
  uuid?: string;
  images?: { data: string; mimeType: string }[];
};

export type PiUiResponse = { value?: string; confirmed?: boolean; cancelled?: boolean };

/** ANSI 转义序列（SGR/OSC/光标控制）：pi 扩展的 setStatus 常用 `ui.theme.fg()` 上色，
 *  而 Web 是纯文本渲染面——不剥离就会把转义码原样显示（pi-keeper 的模式行即此形态）。
 *  只用于**展示用**字段（notify / status / 标题 / placeholder）；select option 等
 *  回传值不剥离——响应按字符串原样匹配回扩展的 options。 */
// eslint-disable-next-line no-control-regex -- ANSI 剥离必需含控制字符 \x1b/\x07（tmux-runtime.ts 同款）
const ANSI_ESCAPE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>]|\x1b\][^\x07]*\x07|\x07/g;
const stripAnsi = (text: string): string => text.replace(ANSI_ESCAPE, "");

/** extension_ui_request 的白名单投影结果（阻塞四方法 → 请求，其余 → 帧/title/忽略）。 */
export type PiExtensionUiRoute =
  | { kind: "frame"; frame: Record<string, unknown> }
  | { kind: "title"; title: string }
  | { kind: "blocking"; request: PiAgentUiRequest }
  | { kind: "ignore" };

/**
 * 扩展 UI 帧的纯映射（数据流规则：可独立测试的转换抽纯函数）。未知 method 与
 * setWidget（RPC 只支持字符串行、组件工厂被忽略）一律忽略——不伪造渲染面。
 */
export function routeExtensionUiFrame(frame: Record<string, unknown>): PiExtensionUiRoute {
  const id = typeof frame.id === "string" ? frame.id : "";
  const method = typeof frame.method === "string" ? frame.method : "";
  if (!id || !method) return { kind: "ignore" };
  const stringField = (key: string) =>
    typeof frame[key] === "string" ? (frame[key] as string) : undefined;
  switch (method) {
    case "notify":
      return {
        kind: "frame",
        frame: {
          type: "pi_notify",
          message: stripAnsi(String(frame.message ?? "")),
          ...(stringField("notifyType") ? { notifyType: stringField("notifyType") } : {}),
        },
      };
    case "setStatus":
      return {
        kind: "frame",
        frame: {
          type: "pi_status",
          statusKey: String(frame.statusKey ?? ""),
          ...(stringField("statusText") !== undefined
            ? { statusText: stripAnsi(stringField("statusText") as string) }
            : {}),
        },
      };
    case "setTitle": {
      const title = String(frame.title ?? "");
      return title ? { kind: "title", title: stripAnsi(title) } : { kind: "ignore" };
    }
    case "set_editor_text":
      // editor text 是回填到输入框、随用户消息回传的**内容**，不剥离（只去展示面的色码
      // 会改变发送内容）。
      return { kind: "frame", frame: { type: "pi_editor_text", text: String(frame.text ?? "") } };
    case "select":
      // options 是应答回传值（扩展按字符串原样匹配），不剥离；只清标题的展示色码。
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "select",
          title: stripAnsi(String(frame.title ?? "")),
          options: Array.isArray(frame.options) ? frame.options.map(String) : [],
        },
      };
    case "confirm":
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "confirm",
          title: stripAnsi(String(frame.title ?? "")),
          ...(stringField("message") !== undefined
            ? { message: stripAnsi(stringField("message") as string) }
            : {}),
        },
      };
    case "input":
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "input",
          title: stripAnsi(String(frame.title ?? "")),
          ...(stringField("placeholder") !== undefined
            ? { placeholder: stripAnsi(stringField("placeholder") as string) }
            : {}),
        },
      };
    case "editor":
      // prefill 与 set_editor_text 同理是内容（编辑后回传），只剥离标题色码。
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "editor",
          title: stripAnsi(String(frame.title ?? "")),
          ...(stringField("prefill") !== undefined ? { prefill: stringField("prefill") } : {}),
        },
      };
    default:
      return { kind: "ignore" };
  }
}

/** 客户端应答 → extension_ui_response 载荷（cancelled 优先；confirmed 即使 false 也输出）。 */
export function buildUiResponsePayload(
  id: string,
  response: PiUiResponse,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: "extension_ui_response", id };
  if (response.cancelled) {
    payload.cancelled = true;
  } else if (response.confirmed !== undefined) {
    payload.confirmed = response.confirmed;
  } else {
    payload.value = response.value ?? "";
  }
  return payload;
}

/**
 * JSONL over stdio 的连接层：严格行解析（残行回填）、id→Promise 关联、退出时拒绝全部
 * 在飞请求。非 response 行交给 onFrame（agent 事件 / 扩展 UI）。
 */
class PiRpcConn {
  private readonly pending = new Map<
    string,
    {
      resolve: (data: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private nextId = 0;

  constructor(
    private readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    private readonly onFrame: (frame: Record<string, unknown>) => void,
    private readonly onExit: () => void,
  ) {
    void this.readLoop();
  }

  private async readLoop(): Promise<void> {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    // 分片累积（codex CodexConn 同款）：含换行的片段才 join 一次，避免 O(S²) 重拷。
    let parts: string[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        parts.push(text);
        if (!text.includes("\n")) continue;
        const joined = parts.join("");
        parts = [];
        let start = 0;
        let idx: number;
        while ((idx = joined.indexOf("\n", start)) >= 0) {
          const line = joined.slice(start, idx);
          start = idx + 1;
          if (!line.trim()) continue;
          try {
            this.onFrame(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // 非法行丢弃（RPC 模式理论上只产 JSONL）。
          }
        }
        const rest = joined.slice(start);
        if (rest) parts.push(rest);
      }
    } catch {
      // 流中断（进程退出）走 onExit 路径。
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("pi rpc process exited"));
    }
    this.pending.clear();
    this.onExit();
  }

  request(
    type: string,
    payload: Record<string, unknown> = {},
    timeoutMs = PI_RPC_TIMEOUT_MS,
  ): Promise<unknown> {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`pi ${type} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.write({ ...payload, type, id });
    });
  }

  write(frame: Record<string, unknown>): void {
    try {
      this.proc.stdin.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // stdin 已断（进程退出路径上报 error，不在这里抛）。
    }
  }

  private handleResponse(frame: Record<string, unknown>): void {
    const id = typeof frame.id === "string" ? frame.id : undefined;
    if (id === undefined) return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (frame.success === false) {
      pending.reject(
        new Error(
          typeof frame.error === "string" ? frame.error : `pi ${String(frame.command)} failed`,
        ),
      );
      return;
    }
    pending.resolve(frame.data);
  }

  /** 仅 response 关联；其余帧由构造方在 onFrame 里分流。 */
  deliver(frame: Record<string, unknown>): boolean {
    if (frame.type !== "response") return false;
    this.handleResponse(frame);
    return true;
  }
}

/** keeper 权限审批登记信息（index.ts 接 setOnApprovalRequest → ApprovalCenter）。 */
export type PiApprovalRequestInfo = {
  runtimeKey: string;
  projectName: string;
  sessionId: string;
  /** 扩展 UI 请求 id（控制面 controlRequestId = `pi:<requestId>`，index.ts 组装）。 */
  requestId: string;
  toolName: string;
  inputSummary: string;
};

export class PiAgentRuntime {
  private readonly sessions = new Map<string, PiSessionEntry>();
  private onPiSessionId?: (sessionId: string, piSessionId: string, piSessionFile?: string) => void;
  private onActivity?: (sessionId: string) => void;
  private onStatusChange?: (
    sessionId: string,
    status: "working" | "blocked" | "done" | "error" | "closed",
  ) => void;
  private onTitle?: (sessionId: string, title: string) => void;
  private onExit?: (runtimeKey: string) => void;
  private onApprovalRequest?: (info: PiApprovalRequestInfo) => void;
  private onApprovalResponded?: (runtimeKey: string, requestId: string) => void;
  /** 会话终态（close / 进程退出）→ 清审批中心该 runtime 残留卡（index.ts 注入
   *  approvalCenter.clearRuntime；镜像 codex 的 approvalRuntimeSettled）。 */
  approvalRuntimeSettled?: (runtimeKey: string) => void;
  /** turn checkpoint 编排（index.ts 注入；未注入 = 只跑会话，不捕获快照）。 */
  private turnCheckpointer?: TurnCheckpointer;
  /**
   * 测试 seam：替换 spawn 命令（fake NDJSON 脚本），缺省 = [node, <pi cli>, ...]。
   * mcpPort 未配置（0/undefined）→ 不注入 ar-hub（会话照常可跑，静默降级非错误）。
   */
  constructor(
    private readonly command?: string[],
    private readonly mcpPort?: number,
  ) {}

  /** ar-hub MCP 注入片段（能力门禁走 injector 注册表；不可用 → 空，不阻塞 spawn）。 */
  mcpSpawnConfig(projectName: string, sessionId?: string): McpSpawnConfig {
    if (!this.mcpPort || projectName.length === 0) return { args: [] };
    const profile = getAgentProviderProfile("pi");
    const injector = profile ? buildMcpInjectorForProvider(profile) : null;
    if (!injector) return { args: [] };
    return (
      injector.buildMcpConfig({ project: projectName, mcpPort: this.mcpPort, sessionId }) ?? {
        args: [],
      }
    );
  }

  setOnPiSessionId(
    callback: (sessionId: string, piSessionId: string, piSessionFile?: string) => void,
  ): void {
    this.onPiSessionId = callback;
  }

  setOnActivity(callback: (sessionId: string) => void): void {
    this.onActivity = callback;
  }

  /** Turn checkpoint 编排注入（与 claude 共用同一个 TurnCheckpointer 实例）。 */
  setTurnCheckpointer(checkpointer: TurnCheckpointer): void {
    this.turnCheckpointer = checkpointer;
  }

  setOnStatusChange(
    callback: (
      sessionId: string,
      status: "working" | "blocked" | "done" | "error" | "closed",
    ) => void,
  ): void {
    this.onStatusChange = callback;
  }

  /** 扩展 setTitle → 会话 displayName 落盘（index.ts 接 renameAgentSession）。 */
  setOnTitle(callback: (sessionId: string, title: string) => void): void {
    this.onTitle = callback;
  }

  /** 子进程意外退出 → 控制面关闭该会话全部 pi-agent-stream socket（客户端退避重连，
   *  ensureRunning 重新拉起进程恢复会话）。 */
  setOnExit(callback: (runtimeKey: string) => void): void {
    this.onExit = callback;
  }

  /** keeper 权限请求登记审批中心（index.ts 注入 registerFromTransport）。 */
  setOnApprovalRequest(callback: (info: PiApprovalRequestInfo) => void): void {
    this.onApprovalRequest = callback;
  }

  /** 任意路径应答（会话内 UI / 审批中心 / 超时取消）→ 清中心转发卡。 */
  setOnApprovalResponded(callback: (runtimeKey: string, requestId: string) => void): void {
    this.onApprovalResponded = callback;
  }

  exists(runtimeKey: string): boolean {
    return this.sessions.has(runtimeKey);
  }

  listAliveRuntimeKeys(): string[] {
    return [...this.sessions.keys()];
  }

  /** RuntimeResources.startAgent：创建即拉起（spawn + get_state + get_messages 历史定格）。 */
  async startAgent(metadata: {
    id: string;
    projectName: string;
    runtimeKey: string;
    projectPath: string;
    piSessionId?: string;
    piSessionFile?: string;
    model?: string;
    thinkingLevel?: string;
  }): Promise<void> {
    await this.ensureRunning({
      sessionId: metadata.id,
      projectName: metadata.projectName,
      runtimeKey: metadata.runtimeKey,
      projectPath: metadata.projectPath,
      piSessionId: metadata.piSessionId,
      piSessionFile: metadata.piSessionFile,
      model: metadata.model,
      thinkingLevel: metadata.thinkingLevel,
    });
  }

  private readonly ensureInFlight = new Map<string, Promise<void>>();

  /** 懒启动（幂等 + 单飞）：并发 open 共享同一启动 promise，失败后可重试。 */
  async ensureRunning(target: PiAgentSpawnTarget): Promise<void> {
    const inFlight = this.ensureInFlight.get(target.runtimeKey);
    if (inFlight) return inFlight;
    const promise = this.doEnsureRunning(target).finally(() => {
      this.ensureInFlight.delete(target.runtimeKey);
    });
    this.ensureInFlight.set(target.runtimeKey, promise);
    return promise;
  }

  private async doEnsureRunning(target: PiAgentSpawnTarget): Promise<void> {
    if (this.sessions.has(target.runtimeKey)) return;

    const mcp = this.mcpSpawnConfig(target.projectName, target.sessionId);
    // 无肯定信任决定 → 强制未信任（见「项目信任」段）：不加载项目配置，也不让
    // pi-code 在 session_start 发起必然死锁的 confirm。
    const projectTrusted = readPiProjectTrust(target.projectPath) === true;
    const args = buildPiRpcSpawnArgs(
      target,
      this.command ?? [resolveNodeBin(), resolvePiCliPath()],
      mcp.args,
      { noApprove: !projectTrusted },
    );

    const proc = Bun.spawn(args, {
      cwd: target.projectPath,
      env: { ...piSpawnEnv(), ...mcp.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const entry: PiSessionEntry = {
      sessionId: target.sessionId,
      projectName: target.projectName,
      projectPath: target.projectPath,
      runtimeKey: target.runtimeKey,
      proc,
      conn: null as unknown as PiRpcConn,
      relay: new PiSessionRelay(),
      epoch: randomUUID(),
      projectTrusted,
      nextSeq: 0,
      status: "done",
      statusBeforeBlocked: "done",
      pendingUi: new Map(),
      uiTimers: new Map(),
      state: {},
      catalogs: {},
      title: undefined,
      queue: [],
      queueState: { steering: [], followUp: [] },
      statsReqId: 0,
      nativeQueueInFlight: 0,
    };
    const conn = new PiRpcConn(
      proc,
      (frame) => {
        if (conn.deliver(frame)) return;
        this.handleFrame(entry, frame);
      },
      () => this.handleExit(target.runtimeKey, entry),
    );
    entry.conn = conn;
    // entry 立即入表（启动窗口内 close/exists 可观测到进程，不产生「close 后复活」孤儿）；
    // 启动失败走 catch 出表 + 杀进程。
    this.sessions.set(target.runtimeKey, entry);
    void this.pumpStderr(target.runtimeKey, proc.stderr);

    try {
      // 历史定格：get_entries 的 active branch（append-only 完整日志 → 压缩前的历史
      // 也在回放里出现，与 live 缓冲语义一致；user 消息附带 entryId 供 checkpoint 锚）。
      const historyCount = await this.loadEntriesHistory(entry);
      entry.relay.setEpoch(entry.epoch);
      entry.relay.setResume(historyCount > 0);

      await this.refreshState(entry);
      await this.pushCatalogs(entry);
      await this.refreshStats(entry);
    } catch (error) {
      this.sessions.delete(target.runtimeKey);
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
      entry.relay.destroy();
      throw error;
    }
  }

  private readonly trustAsks = new Map<string, Promise<PiProjectTrustOutcome>>();

  /**
   * 项目信任预检（批次 8，spawn 前调用）：无 `trust.json` 决定时经 `ask` 向用户确认，
   * 确认 → 写 true 并让已以未信任形态跑着的进程重启（否则项目配置不会加载）；取消/
   * 超时（`ask` 返回 false）→ 什么都不写，随后的 ensureRunning 以 `--no-approve` 拉起。
   * 已有决定时无需询问，但若当前进程形态与决定不一致（同项目另一会话刚确认、或外部
   * 撤销了信任），同样重启使项目配置立即生效/失效。
   * 单飞：同 runtimeKey 并发 open 共享同一次询问/同步。
   */
  async ensureProjectTrust(
    target: PiAgentSpawnTarget,
    ask: (request: { projectPath: string; projectName: string }) => Promise<boolean>,
  ): Promise<PiProjectTrustOutcome> {
    const inFlight = this.trustAsks.get(target.runtimeKey);
    if (inFlight) return inFlight;
    const promise = this.doEnsureProjectTrust(target, ask).finally(() => {
      this.trustAsks.delete(target.runtimeKey);
    });
    this.trustAsks.set(target.runtimeKey, promise);
    return promise;
  }

  private async doEnsureProjectTrust(
    target: PiAgentSpawnTarget,
    ask: (request: { projectPath: string; projectName: string }) => Promise<boolean>,
  ): Promise<PiProjectTrustOutcome> {
    const decided = readPiProjectTrust(target.projectPath);
    if (decided !== null) {
      const restarted = await this.restartForTrustChange(target.runtimeKey, decided);
      return { asked: false, approved: decided, persisted: true, restarted };
    }
    const approved = await ask({
      projectPath: target.projectPath,
      projectName: target.projectName,
    });
    if (!approved) return { asked: true, approved: false, persisted: false, restarted: false };
    const persisted = writePiProjectTrust(target.projectPath, true);
    if (!persisted) return { asked: true, approved: true, persisted: false, restarted: false };
    const restarted = await this.restartForTrustChange(target.runtimeKey, true);
    return { asked: true, approved: true, persisted: true, restarted };
  }

  /**
   * 让运行中的进程与期望信任态一致：形态已一致则不动；回合在飞时不重启（kill 会
   * 丢未落盘的 turn 输出，决定已落盘，下次进程启动自然生效）；否则 kill → 等退出 →
   * 若 handleExit 尚未跑（stdout 尾部未读完）手动补一次同一清理路径（身份守卫幂等），
   * 保证随后的 ensureRunning 不会因表里残留旧 entry 而直接返回。
   */
  private async restartForTrustChange(
    runtimeKey: string,
    desiredTrusted: boolean,
  ): Promise<boolean> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry || entry.projectTrusted === desiredTrusted) return false;
    if (entry.status === "working" || entry.status === "blocked") {
      console.warn(`[pi-agent] trust changed while busy; restart deferred ${runtimeKey}`);
      return false;
    }
    try {
      entry.proc.kill();
    } catch {
      /* ignore */
    }
    try {
      await entry.proc.exited;
    } catch {
      /* ignore */
    }
    if (this.sessions.get(runtimeKey) === entry) {
      this.handleExit(runtimeKey, entry);
    }
    return true;
  }

  /** get_state → entry.state + piSessionId/sessionFile 回写 + pi_state 帧。 */
  private async refreshState(entry: PiSessionEntry): Promise<void> {
    const state = (await entry.conn.request("get_state").catch((err: unknown) => {
      console.warn(`[pi-agent] get_state failed ${entry.sessionId}`, err);
      return undefined;
    })) as Record<string, unknown> | undefined;
    if (!state) return;
    entry.state = state;
    const piSessionId = typeof state.sessionId === "string" ? state.sessionId : undefined;
    // sessionFile 在首条消息前只是计划路径（磁盘上没有文件）——**只持久化真实存在的文件**，
    // 否则下次启动走 `--session <不存在路径>` 会静默换新 id（会话身份漂移，探针实锤）。
    const piSessionFile =
      typeof state.sessionFile === "string" && existsSync(state.sessionFile)
        ? state.sessionFile
        : undefined;
    if (piSessionId) this.onPiSessionId?.(entry.sessionId, piSessionId, piSessionFile);
    this.appendFrame(entry, { type: "pi_state", state, status: entry.status });
  }

  /** 模型目录 / 斜杠命令 / thinking 档位（空目录也发帧 = 诚实的能力信号）。 */
  private async pushCatalogs(entry: PiSessionEntry): Promise<void> {
    const [models, commands, levels] = await Promise.all([
      entry.conn.request("get_available_models").catch((): undefined => undefined),
      entry.conn.request("get_commands").catch((): undefined => undefined),
      entry.conn.request("get_available_thinking_levels").catch((): undefined => undefined),
    ]);
    const modelList = (models as { models?: PiRpcModelInfo[] } | undefined)?.models ?? [];
    const commandList =
      (commands as { commands?: PiRpcSlashCommand[] } | undefined)?.commands ?? [];
    const levelList = (levels as { levels?: string[] } | undefined)?.levels ?? [];
    entry.catalogs = { models: modelList, levels: levelList, commands: commandList };
    this.appendFrame(entry, { type: "pi_models", models: modelList });
    this.pushThinkingLevels(entry);
    this.appendFrame(entry, { type: "pi_commands", commands: commandList });
  }

  /** get_session_stats → entry.stats + pi_session_stats 帧。统计是 latest-wins 标量：
   *  连接、每轮结束、压缩后刷新；失败静默（不影响会话，下一次触发再补）。
   *  乱序守卫：多个刷新并发（连接 + turn 结束 + 客户端请求）时只认最后一次请求的结果，
   *  旧响应的迟到值不回写（code review P1）。
   *  broadcastOnly：该帧不进回放缓冲——重连由 replaySnapshot 直接补当前快照，入列只会
   *  在重放时被重复消费（code review P2）。 */
  private async refreshStats(entry: PiSessionEntry): Promise<void> {
    const reqId = ++entry.statsReqId;
    const stats = (await entry.conn.request("get_session_stats").catch((err: unknown) => {
      console.warn(`[pi-agent] get_session_stats failed ${entry.sessionId}`, err);
      return undefined;
    })) as PiAgentSessionStats | undefined;
    if (!stats || reqId !== entry.statsReqId) return;
    entry.stats = stats;
    this.broadcastFrame(entry, { type: "pi_session_stats", stats });
  }

  /** 原生队列快照（queue_update latest-wins；清空后也发空数组）。
   *  broadcastOnly 同 refreshStats：重连补发走 replaySnapshot，不进回放缓冲。 */
  private pushQueueState(
    entry: PiSessionEntry,
    state: { steering: readonly string[]; followUp: readonly string[] },
  ): void {
    entry.queueState = {
      steering: [...state.steering],
      followUp: [...state.followUp],
    };
    this.broadcastFrame(entry, { type: "pi_queue", ...entry.queueState });
  }

  /** pi_thinking_levels 帧（level 列表 + 当前档；current 取 state.thinkingLevel）——
   *  pushCatalogs 与 thinking_level_changed 共用，保证「改档后选择器当前值」不移位。 */
  private pushThinkingLevels(entry: PiSessionEntry): void {
    // 档位目录未拉到时只发 current 会把客户端列表清空（latest-wins）——宁可不发；
    // 客户端 thinkingCurrent 由 pi_state.state.thinkingLevel 兜底（M2 选择器同源消费）。
    const levels = entry.catalogs.levels;
    if (!levels) return;
    const current =
      typeof entry.state.thinkingLevel === "string" ? entry.state.thinkingLevel : undefined;
    this.appendFrame(entry, {
      type: "pi_thinking_levels",
      levels,
      ...(current ? { current } : {}),
    });
  }

  /**
   * get_entries 的活跃分支 → relay 历史行（ensureRunning / fork 后同一路径）：
   * 每条 message 合成 message_start/message_end，user 消息再追加一条 `pi_user_entry`
   * 补充帧（entryId 是 checkpoint 锚；RPC 事件本身不带 entryId，live 与回放同走补充帧）。
   * 返回历史行数（session_init.resume 判据）。
   */
  private async loadEntriesHistory(entry: PiSessionEntry): Promise<number> {
    const data = (await entry.conn.request("get_entries").catch(() => undefined)) as
      | { entries?: PiSessionFileEntry[]; leafId?: string | null }
      | undefined;
    const chain = activeEntryChain(data?.entries ?? [], data?.leafId);
    entry.lastUserEntryId = undefined;
    entry.nextSeq = 0;
    const lines = this.buildHistoryLines(entry, chain);
    entry.relay.loadHistory(lines);
    return lines.length;
  }

  /** 活跃分支的 message 条目 → 历史行（seq 0..n-1，user 消息带 pi_user_entry）。 */
  private buildHistoryLines(entry: PiSessionEntry, chain: PiSessionFileEntry[]): string[] {
    const lines: string[] = [];
    for (const { message, entryId } of historyMessagesFromChain(chain)) {
      for (const eventType of ["message_start", "message_end"]) {
        lines.push(
          this.serialize(entry, {
            type: "pi_event",
            seq: entry.nextSeq++,
            event: { type: eventType, message },
          }),
        );
      }
      if (message.role === "user" && entryId) {
        lines.push(
          this.serialize(entry, {
            type: "pi_user_entry",
            seq: entry.nextSeq++,
            entryId,
            text: messageTextOf(message),
          }),
        );
        entry.lastUserEntryId = entryId;
      }
    }
    return lines;
  }

  /** 帧序列化 + 顶层 seq 自增（增量回放锚：pi 消息没有 id，seq 是唯一定位符）。 */
  private serialize(entry: PiSessionEntry, frame: Record<string, unknown>): string {
    return JSON.stringify(frame);
  }

  /** 入 live 缓冲 + 广播（重连者回放可见）。 */
  private appendFrame(
    entry: PiSessionEntry,
    frame: PiAgentStreamServerMessage | Record<string, unknown>,
  ): void {
    entry.relay.appendAndBroadcast(JSON.stringify(frame));
  }

  /** 仅广播（不入回放缓冲）：瞬态控制帧（ended/error）用。 */
  private broadcastFrame(entry: PiSessionEntry, frame: Record<string, unknown>): void {
    entry.relay.broadcastOnly(JSON.stringify(frame));
  }

  /** 广播一条 pi 事件行（带 seq，进 live 缓冲）。 */
  private emitEvent(entry: PiSessionEntry, event: Record<string, unknown>): void {
    this.appendFrame(entry, { type: "pi_event", seq: entry.nextSeq++, event });
  }

  private handleFrame(entry: PiSessionEntry, frame: Record<string, unknown>): void {
    const type = frame.type;
    if (type === "extension_ui_request") {
      void this.handleUiRequest(entry, frame);
      return;
    }
    if (type === "extension_error") {
      console.warn(`[pi-agent] extension error ${entry.sessionId}`, frame.error);
      this.appendFrame(entry, {
        type: "pi_error",
        message:
          typeof frame.error === "string"
            ? frame.error
            : JSON.stringify(frame.error ?? "extension error"),
      });
      return;
    }
    if (typeof type !== "string") return;
    // 其余即 AgentSessionEvent。
    this.handleAgentEvent(entry, frame);
  }

  private handleAgentEvent(entry: PiSessionEntry, event: Record<string, unknown>): void {
    const type = event.type as string;
    this.onActivity?.(entry.sessionId);

    if (type === "tool_execution_update") {
      // codemode 等扩展每次嵌套调用都推全量 details 快照（O(N²) 字节），web 不消费
      // tool_execution_update（running 判定只用 tool_execution_start）→ 不入 relay。
      return;
    }

    if (type === "message_start") {
      this.emitEvent(entry, event);
      this.touchWorking(entry);
      const message = event.message as Record<string, unknown> | undefined;
      if (message?.role === "user") {
        // user 消息 = 一个 turn 的开始：先同步开 turn 保住文件 checkpoint（baseline 落在
        // 真实 turn 前态），entryId 回查是异步往返、可能与极短 turn 的 settled 竞速——
        // 拿到后只回填锚（code review C1：解耦后不会整轮 checkpoint 静默丢失）。
        this.beginUserTurn(entry);
        void this.captureUserEntry(entry, messageTextOf(message));
      }
      return;
    }

    if (type === "message_update") {
      // delta 透传（含 done/error 携带的完整 message）：累积在 web 侧 applyPiFrame 做。
      // `usage` 每个 delta 都带且客户端不消费——丢掉以缩小帧（线上字节是 perf P0）。
      this.emitEvent(
        entry,
        event.assistantMessageEvent === undefined || event.assistantMessageEvent === null
          ? { type: "message_update" }
          : { type: "message_update", assistantMessageEvent: event.assistantMessageEvent },
      );
      this.touchWorking(entry);
      return;
    }

    if (type === "message_end") {
      this.emitEvent(entry, event);
      return;
    }

    if (type === "queue_update") {
      // latest-wins 标量：不进 pi_event 日志，改发 pi_queue（连接快照同源）。
      this.pushQueueState(entry, {
        steering: Array.isArray(event.steering) ? (event.steering as string[]) : [],
        followUp: Array.isArray(event.followUp) ? (event.followUp as string[]) : [],
      });
      return;
    }

    if (type === "agent_settled") {
      // isError 必须在 setStatus 之前取（done 覆盖后无从判断；prompt 失败置 error）。
      const isError = entry.status === "error";
      this.emitEvent(entry, event);
      this.setStatus(entry, "done");
      void this.turnCheckpointer?.endTurn(entry.runtimeKey, isError);
      // settled = 原生队列已排空：清掉快照里的残留（queue_update 若缺席也不留幽灵队列）。
      if (entry.queueState.steering.length > 0 || entry.queueState.followUp.length > 0) {
        this.pushQueueState(entry, { steering: [], followUp: [] });
      }
      void this.refreshState(entry);
      void this.refreshStats(entry);
      this.flushQueue(entry);
      return;
    }

    if (type === "compaction_end") {
      this.emitEvent(entry, event);
      // 压缩改变上下文占用与 token 统计：回读 state + stats（失败静默，下一轮补）。
      void this.refreshState(entry);
      void this.refreshStats(entry);
      return;
    }

    if (type === "session_info_changed") {
      const name = typeof event.name === "string" ? event.name : undefined;
      if (name) {
        entry.title = name;
        this.appendFrame(entry, { type: "pi_title", title: name });
        this.onTitle?.(entry.sessionId, name);
      }
      this.emitEvent(entry, event);
      return;
    }

    if (type === "thinking_level_changed" && typeof event.level === "string") {
      entry.state = { ...entry.state, thinkingLevel: event.level };
      this.appendFrame(entry, { type: "pi_state", state: entry.state, status: entry.status });
      this.pushThinkingLevels(entry);
    }

    this.emitEvent(entry, event);
    if (
      type === "agent_start" ||
      type === "turn_start" ||
      type === "tool_execution_start" ||
      type === "auto_retry_start"
    ) {
      this.touchWorking(entry);
    }
    if (type === "agent_end" && event.willRetry === true) {
      this.touchWorking(entry);
    }
  }

  /**
   * user 消息的 entryId 回查 → `pi_user_entry` 补充帧 + 回填 turn 锚。
   * `get_entries` 取最后一条 user message 条目（pi 在 prompt 提交时 append，message_start
   * 时通常已在）；落盘可见可能有微延迟 → 重试一次，文本比对防错绑上一条。拿不到 entryId
   * 时该轮仅对话回滚不可用（文件 checkpoint 已由 message_start 同步开 turn 保住）。
   * get_entries 是整份 append-only 日志，长会话下每次往返随条目数增长——不做超过两次
   * 的全量重拉（perf review E1）。
   */
  private async captureUserEntry(entry: PiSessionEntry, text: string): Promise<void> {
    const normalized = text.trim();
    let fallbackId: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.sessions.get(entry.runtimeKey) !== entry) return;
      const data = (await entry.conn.request("get_entries").catch(() => undefined)) as
        | { entries?: PiSessionFileEntry[] }
        | undefined;
      const entries = data?.entries ?? [];
      let lastUser: PiSessionFileEntry | undefined;
      for (let i = entries.length - 1; i >= 0; i--) {
        const node = entries[i];
        if (node.type === "message" && node.message?.role === "user") {
          lastUser = node;
          break;
        }
      }
      if (lastUser && lastUser.id !== entry.lastUserEntryId) {
        const nodeText = messageTextOf(lastUser.message).trim();
        // 与客户端 bindUserEntry 同一口径（trim 后全等）：两侧阈值不一致会出现「服务端
        // 发了帧、客户端静默不绑」（code review C4）。
        if (normalized.length === 0 || nodeText === normalized) {
          this.bindUserEntry(entry, lastUser.id, text);
          return;
        }
        fallbackId = lastUser.id;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (fallbackId) {
      console.warn(`[pi-agent] user entry text mismatch ${entry.sessionId}; binding last entry`);
      this.bindUserEntry(entry, fallbackId, text);
    }
  }

  private bindUserEntry(entry: PiSessionEntry, entryId: string, text: string): void {
    entry.lastUserEntryId = entryId;
    this.appendFrame(entry, { type: "pi_user_entry", seq: entry.nextSeq++, entryId, text });
    // turn 已在 message_start 时同步开启；回查晚到只回填锚（收口后 = no-op）。
    this.turnCheckpointer?.setAnchor(entry.runtimeKey, entryId);
  }

  /** 只在该 turn 仍进行中时开 checkpoint（settled 后才开 = 永挂）。 */
  private beginUserTurn(entry: PiSessionEntry): void {
    if (entry.status !== "working" && entry.status !== "blocked") return;
    void this.turnCheckpointer?.beginTurn({
      runtimeKey: entry.runtimeKey,
      sessionId: entry.sessionId,
      projectPath: entry.projectPath,
    });
  }

  private touchWorking(entry: PiSessionEntry): void {
    if (entry.status === "blocked") return; // 扩展 UI 阻塞期间不改状态
    this.setStatus(entry, "working");
  }

  private setStatus(entry: PiSessionEntry, status: PiSessionEntry["status"]): void {
    if (entry.status === status) return;
    entry.status = status;
    this.onStatusChange?.(entry.sessionId, status);
    this.appendFrame(entry, { type: "pi_state", state: entry.state, status });
  }

  /** 扩展 UI 请求分流：纯映射（routeExtensionUiFrame）+ 阻塞登记/超时/状态迁移。
   *  plan 批准请求在登记前补读计划正文（异步，见 attachPlan）——正文读取失败只降级。 */
  private async handleUiRequest(
    entry: PiSessionEntry,
    frame: Record<string, unknown>,
  ): Promise<void> {
    const route = routeExtensionUiFrame(frame);
    if (route.kind === "ignore") return;
    if (route.kind === "frame") {
      this.appendFrame(entry, route.frame);
      return;
    }
    if (route.kind === "title") {
      entry.title = route.title;
      this.appendFrame(entry, { type: "pi_title", title: route.title });
      this.onTitle?.(entry.sessionId, route.title);
      return;
    }

    const request = route.request;
    await this.attachPlan(entry, request);
    const id = request.id;
    if (entry.status !== "blocked")
      entry.statusBeforeBlocked = entry.status === "working" ? "working" : "done";
    entry.pendingUi.set(id, request);
    // 定时器先于回调/广播登记：任何一环抛错时，5 分钟兜底仍能清掉 pendingUi
    // （否则 pendingUi 非空会永久卡住队列 flush）。
    const timer = setTimeout(() => {
      if (!entry.pendingUi.has(id)) return;
      console.warn(`[pi-agent] extension ui request timed out ${entry.sessionId} ${id}`);
      this.respondUi(entry.runtimeKey, id, { cancelled: true });
      this.appendFrame(entry, {
        type: "pi_error",
        message: "extension ui request timed out (auto-cancelled)",
      });
    }, PI_UI_RESPONSE_TIMEOUT_MS);
    timer.unref?.();
    entry.uiTimers.set(id, timer);
    // 审批中心登记：仅 keeper 权限请求（plan 批准等其它 select 走会话内专用 UI）。
    // 登记先于 appendFrame/setStatus——卡片在用户看到审批条前就在中心快照里。
    // 外部回调 try/catch：审批中心异常不得拖垮扩展 UI 主链路（pending 已登记 + 定时器已挂）。
    if (this.onApprovalRequest && isKeeperPermissionRequest(request)) {
      try {
        const { toolName, inputSummary } = parseKeeperPermissionSummary(request);
        this.onApprovalRequest({
          runtimeKey: entry.runtimeKey,
          projectName: entry.projectName,
          sessionId: entry.sessionId,
          requestId: id,
          toolName,
          inputSummary,
        });
      } catch (error) {
        console.warn(
          `[pi-agent] onApprovalRequest failed ${entry.sessionId} ${id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    this.appendFrame(entry, request);
    this.setStatus(entry, "blocked");
  }

  /** plan 批准请求补挂计划正文：keeper 要求模型把计划写进 plan 文件后直接调
   *  `exit_plan_mode`（不写文字总结），而 `tool_execution_update` 的 details 快照被
   *  丢弃 → rpc 形态下 select 帧只有选项，用户盲批。这里按会话 entry 的 planFilePath
   *  读正文挂到 request 上（`pendingUi` 与重连补发同源）。任何失败只 warn + 降级；
   *  `get_entries` 用短超时——它跑在登记 pending 之前，读慢了会把审批卡一起拖住。 */
  private async attachPlan(entry: PiSessionEntry, request: PiAgentUiRequest): Promise<void> {
    if (request.method !== "select" || !isPlanApprovalRequest(request)) return;
    const warn = (reason: string) =>
      console.warn(`[pi-agent] plan attachment skipped ${entry.sessionId}: ${reason}`);
    try {
      const data = (await entry.conn
        .request("get_entries", {}, PI_PLAN_ENTRIES_TIMEOUT_MS)
        .catch(() => undefined)) as
        | { entries?: PiSessionFileEntry[]; leafId?: string | null }
        | undefined;
      if (!data) return warn("get_entries failed or timed out");
      const planFilePath = parsePlanFilePathFromEntries(
        activeEntryChain(data.entries ?? [], data.leafId),
      );
      if (!planFilePath) return warn("no planFilePath in active branch");
      const plan = await readPiPlanFile(planFilePath);
      if (!plan) return warn(`plan file not readable: ${planFilePath}`);
      request.plan = plan;
    } catch (error) {
      warn(error instanceof Error ? error.message : String(error));
    }
  }

  /** respond_ui（客户端应答）→ extension_ui_response + pi_ui_resolved + 状态回落。
   *  返回是否消费了 pending（false = 会话不在/请求已应答——调用方不得当成功）。 */
  respondUi(runtimeKey: string, id: string, response: PiUiResponse): boolean {
    const entry = this.sessions.get(runtimeKey);
    if (!entry || !entry.pendingUi.has(id)) return false;
    entry.pendingUi.delete(id);
    clearTimeout(entry.uiTimers.get(id));
    entry.uiTimers.delete(id);
    entry.conn.write(buildUiResponsePayload(id, response));
    this.appendFrame(entry, { type: "pi_ui_resolved", id });
    // 任何应答路径（会话内 UI / 审批中心 / 超时自动取消）都清审批中心转发卡（幂等）。
    // 回调放 write/append 之后并 try/catch：外部通知失败不得中断状态回落与队列 flush。
    try {
      this.onApprovalResponded?.(runtimeKey, id);
    } catch (error) {
      console.warn(
        `[pi-agent] onApprovalResponded failed ${entry.sessionId} ${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (entry.pendingUi.size === 0) {
      this.setStatus(entry, entry.statusBeforeBlocked);
      // 阻塞期间入队的消息在状态回落后才有跑的机会（blocked 前的状态可能已是 done，
      // 没有后续 agent_settled 来触发 flush——code review P1）。
      this.flushQueue(entry);
      // 扩展命令（如 `/plan`）的 UI 应答后没有 agent_settled：确认没有 run 在飞则落回 done。
      void this.settleIdlePrompt(entry);
    }
    return true;
  }

  /** 扩展命令没有 agent run / agent_settled：复核 isStreaming 仍为假才把 working 落回
   *  done 并 flush 队列（否则第二条消息永远排不上）。真 run 的用例在复核期 isStreaming
   *  已为真，直接退出不碰状态。
   *  已知取舍（code review C3）：两次复核间隔内 isStreaming 若短暂假阴性，会提前 endTurn
   *  并把 endpoint 落在 turn 中段（文件 checkpoint 少录尾段）；概率低，暂不接受额外状态。 */
  private async settleIdlePrompt(entry: PiSessionEntry): Promise<void> {
    if (entry.status !== "working" || entry.pendingUi.size > 0) return;
    const isStreaming = async (): Promise<boolean | undefined> => {
      const state = (await entry.conn.request("get_state").catch(() => undefined)) as
        | Record<string, unknown>
        | undefined;
      if (!state) return undefined;
      return state.isStreaming === true;
    };
    const first = await isStreaming();
    if (first !== false) return;
    await new Promise((resolve) => setTimeout(resolve, PI_PROMPT_SETTLE_RECHECK_MS));
    if (this.sessions.get(entry.runtimeKey) !== entry) return;
    if (entry.status !== "working" || entry.pendingUi.size > 0) return;
    if ((await isStreaming()) !== false) return;
    if (entry.status !== "working" || entry.pendingUi.size > 0) return;
    this.setStatus(entry, "done");
    // 扩展命令没有 agent_settled：turn 在这里收口（无 agent_settled 兜底 endTurn）。
    void this.turnCheckpointer?.endTurn(entry.runtimeKey, false);
    this.flushQueue(entry);
  }

  /** 用户消息：合成 echo（pi 事件流不回显用户输入）+ 入队/立即 prompt。 */
  write(
    runtimeKey: string,
    text: string,
    uuid?: string,
    images?: { data: string; mimeType: string }[],
  ): void {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) throw new Error("pi agent session is not running");
    if (entry.queue.length >= PI_PENDING_QUEUE_CAP) {
      // 队满拒收新消息（对齐 codex 口径）：丢最旧的会让已发出的 echo 变成「从未发送」
      // 的幽灵气泡（code review P1），只剩「拒收 + 不发 echo + 如实通知」这一个自洽选项。
      this.appendFrame(entry, {
        type: "pi_notify",
        message: "pi message queue is full: message was not sent",
        notifyType: "error",
      });
      return;
    }
    if (uuid) {
      this.appendFrame(entry, { type: "pi_user_echo", seq: entry.nextSeq++, text, uuid });
    }
    entry.queue.push({ text, uuid, images });
    this.flushQueue(entry);
  }

  /** turn 进行中（status=working/blocked）不抢跑；agent_settled 后逐条 prompt。 */
  private flushQueue(entry: PiSessionEntry): void {
    if (entry.status === "working" || entry.status === "blocked") return;
    const next = entry.queue.shift();
    if (!next) return;
    this.setStatus(entry, "working");
    const payload: Record<string, unknown> = { type: "prompt", message: next.text };
    if (next.images?.length) {
      payload.images = next.images.map((i) => ({
        type: "image",
        data: i.data,
        mimeType: i.mimeType,
      }));
    }
    void entry.conn
      .request("prompt", payload)
      .then(() => {
        // prompt 预检成功即回；会话 id/文件在首条消息后才落盘，回读一次。
        void this.refreshState(entry);
        void this.refreshStats(entry);
        // 扩展命令不经 agent run（无 agent_settled）：复核后落回 done 并接续队列。
        void this.settleIdlePrompt(entry);
      })
      .catch((err: unknown) => {
        this.setStatus(entry, "error");
        // prompt 未进入 run：不会有 agent_settled，turn 在此失败收口。
        void this.turnCheckpointer?.endTurn(entry.runtimeKey, true);
        this.appendFrame(entry, {
          type: "pi_error",
          message: err instanceof Error ? err.message : String(err),
        });
        this.flushQueue(entry);
      });
  }

  /** 原生 steer/follow_up（运行中插话/排队）。空闲时回落本地队列（同 write 语义）。 */
  private async queueNative(
    runtimeKey: string,
    command: "steer" | "follow_up",
    text: string,
    uuid?: string,
    images?: { data: string; mimeType: string }[],
  ): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) throw new Error("pi agent session is not running");
    if (entry.status !== "working") {
      this.write(runtimeKey, text, uuid, images);
      return;
    }
    // 原生队列上限（security review Low）：steer/follow_up 由 pi 自己排队，本地看不到
    // 完整队列；按「快照条数 + 在途请求数」封顶，与 write 的本地队列口径一致。
    if (
      entry.queueState.steering.length +
        entry.queueState.followUp.length +
        entry.nativeQueueInFlight >=
      PI_PENDING_QUEUE_CAP
    ) {
      this.appendFrame(entry, {
        type: "pi_notify",
        message: "pi message queue is full: message was not sent",
        notifyType: "error",
      });
      return;
    }
    const payload: Record<string, unknown> = { message: text };
    if (images?.length) {
      payload.images = images.map((i) => ({
        type: "image",
        data: i.data,
        mimeType: i.mimeType,
      }));
    }
    entry.nativeQueueInFlight += 1;
    try {
      await entry.conn.request(command, payload);
      if (uuid) {
        this.appendFrame(entry, { type: "pi_user_echo", seq: entry.nextSeq++, text, uuid });
      }
      void this.refreshStats(entry);
    } catch (err) {
      this.appendFrame(entry, {
        type: "pi_error",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      entry.nativeQueueInFlight -= 1;
    }
  }

  steer(
    runtimeKey: string,
    text: string,
    uuid?: string,
    images?: { data: string; mimeType: string }[],
  ): Promise<void> {
    return this.queueNative(runtimeKey, "steer", text, uuid, images);
  }

  followUp(
    runtimeKey: string,
    text: string,
    uuid?: string,
    images?: { data: string; mimeType: string }[],
  ): Promise<void> {
    return this.queueNative(runtimeKey, "follow_up", text, uuid, images);
  }

  /** 清空本地队列 + pi 原生转向/后续队列。失败如实报错、**不广播假成功**（code review
   *  P1）：客户端若收到空队列帧会以为已清空，而原生队列仍在，下一条 prompt 时被投递。 */
  async clearQueue(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    // 本地待发队列（尚未进 pi）直接丢弃：用户意图是「别发了」，即使 clear_queue
    // 失败也不能留到下一次空闲 flush。
    entry.queue = [];
    try {
      await entry.conn.request("clear_queue");
    } catch (err) {
      this.appendFrame(entry, {
        type: "pi_error",
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    this.pushQueueState(entry, { steering: [], followUp: [] });
  }

  /** 中断自动重试（auto_retry_start 后的用户停止入口）。 */
  async abortRetry(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    try {
      await entry.conn.request("abort_retry");
      void this.refreshStats(entry);
    } catch (err) {
      console.warn(`[pi-agent] abort_retry failed ${entry.sessionId}`, err);
    }
  }

  /** 主动刷新会话统计（WS 连接 / 客户端请求共用）。 */
  async getSessionStats(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await this.refreshStats(entry);
  }

  async interrupt(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    entry.queue = [];
    // 先清 pi 原生队列再 abort：否则中断后队列里遗留的 steer/followUp 会在下一次
    // prompt 时被投递（用户意图是「停下」，不是「暂停后继续」）。
    await this.clearQueue(runtimeKey);
    try {
      await entry.conn.request("abort");
      // abort 后 pi 正常会发 agent_settled（endTurn 幂等，重复 = no-op）；若异常收不到，
      // in-flight 残留会让后续所有 turn 被 beginTurn 的 inFlight 守卫跳过（code review
      // C2）——这里兜底收口。isError=false：用户打断是正常收尾（与 claude 同口径）。
      void this.turnCheckpointer?.endTurn(entry.runtimeKey, false);
    } catch (err) {
      console.warn(`[pi-agent] abort failed ${entry.sessionId}`, err);
    }
    void this.refreshStats(entry);
  }

  async compact(runtimeKey: string): Promise<boolean> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return false;
    try {
      await entry.conn.request("compact", {}, PI_COMPACT_TIMEOUT_MS);
      await this.refreshState(entry);
      return true;
    } catch (err) {
      this.appendFrame(entry, {
        type: "pi_error",
        message: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async setModel(runtimeKey: string, provider: string, modelId: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("set_model", { provider, modelId });
    await this.refreshState(entry);
  }

  async cycleModel(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("cycle_model");
    await this.refreshState(entry);
  }

  async setThinking(runtimeKey: string, level: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("set_thinking_level", { level });
    await this.refreshState(entry);
  }

  async cycleThinking(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("cycle_thinking_level");
    await this.refreshState(entry);
  }

  async setSessionName(runtimeKey: string, name: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("set_session_name", { name });
  }

  /** 订阅 relay 流（open 先 ensureRunning，entry 必在；兜底出错误流）。 */
  stream(
    runtimeKey: string,
    onData: (line: string) => void,
    onError: (err: Error) => void,
    sinceId?: string,
    sinceEpoch?: string,
  ): RuntimeStream {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) {
      queueMicrotask(() => onError(new Error("pi agent session is not running")));
      return { close: () => {} };
    }
    const stream = entry.relay.addSubscriber(onData, onError, {
      sinceId,
      ...(sinceEpoch ? { epoch: sinceEpoch } : {}),
    });
    // 订阅接入补发（code review P1）：标量帧（status/state/catalogs/title）与阻塞中的
    // 扩展 UI 请求是 latest-wins 语义、**不进回放缓冲**——delta 重连/多端接入必须用
    // 当前快照补齐，否则刷新后目录与状态丢失、审批卡消失而 pi 仍停在 blocked 等应答。
    // relay 的 addSubscriber 已同步发完 session_init/history/live 三段，这里追加的帧
    // 落在 live_end 之后，客户端状态机按「无批标记帧」直接应用（同 codex config 帧）。
    this.replaySnapshot(entry, onData);
    // 统计是 latest-wins 标量、随时可能变化：接入即回读一次（失败静默）。
    void this.refreshStats(entry);
    return stream;
  }

  /** 新订阅者的非回放态补发（见 stream() 注释；顺序 = pendingUi → state → 目录 → 标题）。 */
  private replaySnapshot(entry: PiSessionEntry, onData: (line: string) => void): void {
    const send = (frame: Record<string, unknown>) => {
      try {
        onData(JSON.stringify(frame));
      } catch {
        /* subscriber error shouldn't block replay */
      }
    };
    for (const request of entry.pendingUi.values()) send(request);
    send({ type: "pi_state", state: entry.state, status: entry.status });
    if (entry.catalogs.models) send({ type: "pi_models", models: entry.catalogs.models });
    if (entry.catalogs.levels) {
      const current =
        typeof entry.state.thinkingLevel === "string" ? entry.state.thinkingLevel : undefined;
      send({
        type: "pi_thinking_levels",
        levels: entry.catalogs.levels,
        ...(current ? { current } : {}),
      });
    }
    if (entry.catalogs.commands) send({ type: "pi_commands", commands: entry.catalogs.commands });
    if (entry.title) send({ type: "pi_title", title: entry.title });
    if (entry.stats) send({ type: "pi_session_stats", stats: entry.stats });
    send({ type: "pi_queue", ...entry.queueState });
  }

  /**
   * 对话回滚（fork）：`fork {entryId}` 生成**新 session 文件**（createBranchedSession，
   * entry id 原样保留）并替换 runtime 上下文——position 默认 "before"，正好截断到该条
   * user 消息之前（docs/design/checkpoint-rollback.md §8.2）。fork 不产生 session 帧，
   * 新 id 靠 refreshState 主动回读（onPiSessionId 落盘）；随后以新 session 的 entries
   * 重建 relay 历史 + 清 live + 换 epoch。调用方（回滚路由）负责事后关该会话全部
   * pi-agent-stream socket——客户端 epoch 失配 → 全量重放截断后的历史。
   */
  async forkConversation(runtimeKey: string, entryId: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) throw new Error("pi agent session is not running");
    if (entry.status === "working" || entry.status === "blocked") {
      throw new Error("pi agent session is busy");
    }
    await entry.conn.request("fork", { entryId });
    this.turnCheckpointer?.resetSession(runtimeKey);
    // 回读新 sessionId/sessionFile（refreshState 的 pi_state 帧进的是旧 live buffer，
    // 下面 resetLive 一并清掉）。
    await this.refreshState(entry);
    entry.relay.resetLive();
    entry.epoch = randomUUID();
    const historyCount = await this.loadEntriesHistory(entry);
    entry.relay.setEpoch(entry.epoch);
    entry.relay.setResume(historyCount > 0);
    await this.refreshStats(entry);
  }

  async close(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    this.sessions.delete(runtimeKey);
    // 进程销毁：清 turn snapshot 的 in-flight（残留会把后续 turn 误判为排队消息）。
    this.turnCheckpointer?.resetSession(runtimeKey);
    for (const timer of entry.uiTimers.values()) clearTimeout(timer);
    entry.uiTimers.clear();
    try {
      entry.proc.kill();
    } catch {
      /* ignore */
    }
    entry.relay.destroy();
    this.approvalRuntimeSettled?.(runtimeKey);
  }

  private handleExit(runtimeKey: string, entry: PiSessionEntry): void {
    // 身份守卫（P2）：connection 的 onExit 可能迟到——entry 已被 close() 或新进程替换时
    // 不能把 Map 里的新 entry 删掉（否则重连后的活会话凭空消失）。
    if (this.sessions.get(runtimeKey) !== entry) return;
    this.sessions.delete(runtimeKey);
    this.turnCheckpointer?.resetSession(runtimeKey);
    entry.status = "error";
    this.onStatusChange?.(entry.sessionId, "error");
    for (const request of entry.pendingUi.values()) {
      this.broadcastFrame(entry, { type: "pi_ui_resolved", id: request.id });
    }
    entry.pendingUi.clear();
    for (const timer of entry.uiTimers.values()) clearTimeout(timer);
    entry.uiTimers.clear();
    // 终态帧先发（ended → 客户端停 running/loading），再报错、销毁 relay；最后通知控制面
    // 关该会话全部 socket——adapter onclose 500ms 退避重连 → ensureRunning 重新拉起子
    // 进程（`--session`/`--session-id` 恢复）。不关 socket 的话客户端停在不可恢复的
    // 错误态（code review P1）。relay.destroy 必须在帧发完之后（清空 subscriber 后
    // broadcast 是空操作）。
    this.broadcastFrame(entry, { type: "ended" });
    entry.relay.reportError(new Error("pi rpc process exited"));
    entry.relay.destroy();
    this.approvalRuntimeSettled?.(runtimeKey);
    this.onExit?.(runtimeKey);
  }

  private async pumpStderr(
    runtimeKey: string,
    stderr: Bun.Subprocess<"pipe", "pipe", "pipe">["stderr"],
  ): Promise<void> {
    const reader = (stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    // 跨 chunk 的半行残留（stdout 的 JSONL 读取器同款分段问题，这里只管日志可读性）。
    let carry = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (carry + decoder.decode(value, { stream: true })).split("\n");
        carry = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          console.log(`[pi-agent-stderr] ${runtimeKey.slice(-8)} ${line}`);
        }
      }
    } catch {
      /* ignore */
    }
  }
}
