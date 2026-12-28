import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExternalStoreAdapter, AppendMessage, ThreadMessageLike } from "@assistant-ui/react";
import type {
  ClaudeAttachment,
  ClaudeContextUsage,
  ClaudeContextUsageChanged,
  ClaudeControlResponse,
  ClaudeCostState,
  ClaudeQueueOperation,
  ClaudeQueuedCommand,
  ClaudeUserImageBlock,
  EffortLevel,
  SessionStreamServerMessage,
} from "@agents-remote/shared";
import {
  isCompactBoundarySubtype,
  isOneClickApprovable,
  isUnresolvedControlRequest,
} from "@agents-remote/shared";
import { claudeStreamUrl } from "../api/client";
import type { PendingAttachments } from "@/components/ui/composer-attach";
import {
  clearReplayCache,
  loadReplayCache,
  replayCacheKey,
  saveReplayCache,
  REPLAY_CACHE_MAX_LINES,
  REPLAY_WINDOW_MAX_CHARS,
} from "../lib/claude-replay-cache";
import {
  formatCanvasSelectionContext,
  type CanvasSelectionContext,
} from "../lib/canvas-context-model";
import { isConnectionFresh } from "./console-model";
import { isPerfTraceEnabled, isSocketLoggingEnabled } from "../lib/debug-flags";
import { DIAG_ENABLED_EVENT, isDiagEnabled, recordDiag } from "../lib/diag-log";
import { HEARTBEAT_INTERVAL_MS, PONG_TIMEOUT_MS } from "../lib/ws-heartbeat";
import {
  count,
  markOnce,
  measureFrom,
  measureSince,
  peekMark,
  recordSample,
  reportArrival,
  resetArrival,
  tickArrival,
  timed,
} from "../lib/perf-trace";
import { queryClient } from "../lib/query-client";

export type TaskInfo = {
  id: string;
  agentType?: string;
  workflowName?: string;
  subject?: string;
  description: string;
  status: "pending" | "in_progress" | "completed" | "error" | "backgrounded";
  text?: string;
  summary?: string;
  error?: string;
  kind: "agent" | "workflow" | "task";
};

/**
 * Sort tasks for display by status priority, then numeric task id ascending:
 * in_progress first (the active signal), then pending, then any other
 * non-completed state (error/backgrounded), with completed tasks last. Grouping
 * by status — not just completed/not — keeps in_progress tasks clustered at the
 * top instead of interleaved with pending by id order. Pure; shared by TaskPanel
 * (expanded list) and the collapsed-header first-in-progress pick so the two
 * views never disagree on ordering.
 */
export function sortTasks(tasks: TaskInfo[]): TaskInfo[] {
  const numericId = (id: string): number => {
    const n = Number(id);
    return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
  };
  const statusRank = (status: TaskInfo["status"]): number => {
    switch (status) {
      case "in_progress":
        return 0;
      case "pending":
        return 1;
      case "completed":
        return 3;
      default:
        return 2;
    }
  };
  return [...tasks].sort((a, b) => {
    const rankDiff = statusRank(a.status) - statusRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    return numericId(a.id) - numericId(b.id);
  });
}

type TaskSystemMessage = Extract<
  SessionStreamServerMessage,
  { type: "system"; subtype: "task_started" | "task_updated" | "task_notification" }
>;

const _isTaskSystemMessage = (msg: SessionStreamServerMessage): msg is TaskSystemMessage =>
  msg.type === "system" &&
  "subtype" in msg &&
  (msg.subtype === "task_started" ||
    msg.subtype === "task_updated" ||
    msg.subtype === "task_notification");

export const isSyntheticAssistantMessage = (msg: SessionStreamServerMessage): boolean =>
  msg.type === "assistant" && (msg.message as { model?: string }).model === "<synthetic>";

export const buildAllowAllControlResponse = (requestId: string): ClaudeControlResponse => ({
  type: "control_response",
  response: {
    subtype: "success",
    request_id: requestId,
    response: { behavior: "allow", updatedInput: {} },
  },
});

export type RetryInfo = {
  attempt: number;
  maxRetries: number;
  retryDelayMs: number;
  error?: string;
  errorStatus?: number;
  startTime: number;
};

/**
 * 从 system.api_retry 消息派生 RetryInfo（纯函数，便于单测）。
 * api_retry 是纯实时流信号（不进 JSONL，回放看不到），attempt/max_retries/
 * retry_delay_ms 三者缺一不可；error/error_status 可选。缺必要字段返回 null
 * （applyMessageScalarState 不更新标量）。startTime 默认 Date.now()，测试可注入固定值。
 */
export function deriveRetryInfo(
  msg: SessionStreamServerMessage,
  startTime: number = Date.now(),
): RetryInfo | null {
  const r = msg as {
    attempt?: number;
    max_retries?: number;
    retry_delay_ms?: number;
    error?: string;
    error_status?: number;
  };
  if (
    typeof r.attempt !== "number" ||
    typeof r.max_retries !== "number" ||
    typeof r.retry_delay_ms !== "number"
  ) {
    return null;
  }
  return {
    attempt: r.attempt,
    maxRetries: r.max_retries,
    retryDelayMs: r.retry_delay_ms,
    error: typeof r.error === "string" ? r.error : undefined,
    errorStatus: typeof r.error_status === "number" ? r.error_status : undefined,
    startTime,
  };
}

// Tracks client-initiated control_request actions (set_model /
// set_permission_mode / interrupt / cancel_queued) awaiting the CLI's
// control_response. Keyed by request_id so the response can be matched to the
// originating action and rolled back on error.
export type PendingControlAction =
  | { kind: "set_model"; priorModel: string | undefined }
  | { kind: "set_permission_mode"; priorMode: string | undefined }
  | { kind: "interrupt" }
  // 撤回排队 prompt（interrupt + cancel_queued:true）：独立于 "interrupt" kind——
  // 探针实锤（v3/2.1.325）它是「interrupt 执行中 turn + 清队列」，api 侧 ack 即按
  // turn_interrupted 收口；web 不设 interruptAtIndex turn-close 标记（running 收口
  // 归 M2 queue_held 回执），success 回执触发 queuedResendRef 重发（见 cancelQueuedEntry）。
  | { kind: "cancel_queued" };

export const applyTaskSystemMessage = (prev: TaskInfo[], msg: TaskSystemMessage): TaskInfo[] => {
  // task_started: always creates. TaskCreate-originated ops use the tool_use_id
  // (block.id) as a TEMPORARY id — the real id arrives later in the tool_result
  // (toolUseResult/task.id, backfilled by applyMessageScalarState's user branch).
  // Real system/task_started messages keep their own task_id. The
  // `|| String(prev.length+1)` only covers a never-assigned edge.
  if (msg.subtype === "task_started") {
    const id = msg.task_id || String(prev.length + 1);
    const kind: TaskInfo["kind"] = msg.workflowName ? "workflow" : msg.agentType ? "agent" : "task";
    return [
      ...prev,
      {
        id,
        kind,
        agentType: msg.agentType,
        workflowName: msg.workflowName,
        subject: msg.subject,
        description: msg.prompt ?? "",
        // pending = implicit initial state. TaskCreate's tool input/result carry
        // NO status (confirmed across session JSONLs); TaskUpdate always sends an
        // explicit in_progress/completed afterward. Don't switch to in_progress —
        // that skips the pending phase the CLI's lifecycle actually has.
        status: "pending",
      },
    ];
  }

  // task_updated / task_notification: update an EXISTING task only.
  // Unknown ids are skipped — never create orphan entries.
  const existing = prev.findIndex((t) => t.id === msg.task_id);
  if (existing < 0) return prev;

  const updated = [...prev];
  const current = updated[existing];
  const kind = current.kind;

  if (msg.subtype === "task_updated") {
    // Two sources feed this branch:
    //  (1) TaskUpdate tool calls (via extractTaskOpFromBlock) carry `taskStatus`
    //      = the raw protocol status (pending/in_progress/completed/deleted, or
    //      undefined when only editing addBlockedBy/addBlocks dependencies).
    //  (2) system.task_updated telemetry carries isBackgrounded/error with NO
    //      taskStatus. Status machine: pending → in_progress → completed; any
    //      state → deleted (removal). undefined keeps the current status.
    const rawStatus = (msg as Record<string, unknown>).taskStatus as string | undefined;
    if (rawStatus === "deleted") return prev.filter((t) => t.id !== msg.task_id);
    if (msg.error) {
      updated[existing] = { ...current, kind, status: "error", error: msg.error };
      return updated;
    }
    if (msg.isBackgrounded) {
      updated[existing] = { ...current, kind, status: "backgrounded" };
      return updated;
    }
    const nextStatus: TaskInfo["status"] | undefined =
      rawStatus === "completed"
        ? "completed"
        : rawStatus === "in_progress"
          ? "in_progress"
          : rawStatus === "pending"
            ? "pending"
            : undefined; // undefined (system msg / dependency edit) → keep current
    if (nextStatus === undefined) return prev;
    updated[existing] = { ...current, kind, status: nextStatus };
    return updated;
  }

  updated[existing] = {
    ...current,
    kind,
    status: "completed",
    description: msg.summary || current.description,
    text: msg.text ?? current.text,
    ...(msg.summary ? { summary: msg.summary } : {}),
  };
  return updated;
};

// ── Queue Operation State ──────────────────────────────────────────────

export type QueueEntry = {
  content: string;
  source: "user" | "assistant";
};

/** XML 格式 → "assistant"，其余（斜杠命令、纯文本、空）→ "user" */
export const deriveQueueSource = (content: string | undefined): "user" | "assistant" => {
  if (!content) return "user";
  const trimmed = content.trim();
  return /^<[A-Za-z][\s\S]*<\/[A-Za-z][\w-]*>$/.test(trimmed) ||
    /^<[A-Za-z][\w-]*(\s[^>]*)?\/>$/.test(trimmed)
    ? "assistant"
    : "user";
};

// 本地排队记录（排队可视的数据源）：排队状态由 api relay 服务端维持（queue-state
// serverization）——CLI 在 running turn 中对后续 prompt 零遥测，api 在写 gate 处
// 记账并广播 queue_state 全量快照帧（整体替换语义）。web 只消费快照 + 保留撤回
// 编排（帧语义所有端同构：cancel_queued 全清 + 剩余按序重发）。类型 = shared
// ClaudeQueuedCommand 单源。

/** 纯 reducer：按 operation 语义操作 FIFO+LIFO 混合队列 */
export const applyQueueOperation = (
  state: QueueEntry[],
  msg: ClaudeQueueOperation,
): QueueEntry[] => {
  switch (msg.operation) {
    case "enqueue":
      return [...state, { content: msg.content ?? "", source: deriveQueueSource(msg.content) }];
    case "dequeue":
      return state.slice(1);
    case "remove":
      return state.slice(0, -1);
    case "popAll":
      return [];
    // JSONL 回放存在无 operation 的记账形态 {type:"queue-operation",queuedType:"user"}
    //（agent-history.test.ts fixture 实锤）——switch 落空会隐式返回 undefined 打穿
    // inputQueue state，未知 operation 一律保原 state。
    default:
      return state;
  }
};

// KEPT: task 批量派生，后续在新架构下重新接入
/*
export const deriveTasksFromReplayBatch = (batch: SessionStreamServerMessage[]): TaskInfo[] => {
  let tasks: TaskInfo[] = [];
  for (const msg of batch) {
    if (!msg || !isTaskSystemMessage(msg)) continue;
    tasks = applyTaskSystemMessage(tasks, msg);
  }
  return tasks;
};
*/

// ── Bridge Context ──────────────────────────────────────────────────
//
// AskUserQuestionToolUI renders deep inside the assistant-ui tree and
// needs to send answers back through the WebSocket. Instead of module-
// level singletons (which Vite HMR resets), we use React Context — the
// hook creates the bridge, the route component provides it, and the
// tool UI consumes it.

// A permission-mode change the CLI applies after a control_response allow.
// The CLI reads `permission_updates` (NOT updatedInput.permissionMode) — this
// is how ExitPlanMode approval conveys which mode to resume in.
export type PermissionUpdate = {
  type: "setMode";
  mode: string;
  destination: "session";
};

// "Auto" approve for plan-exit prefers the newer `auto` mode when the CLI
// advertises it (parsed from `claude --help --permission-mode` choices via
// availablePermissionModes); otherwise falls back to the classic, universally
// supported `acceptEdits`.
export function resolveAutoPermissionMode(available: readonly string[]): "auto" | "acceptEdits" {
  return available.includes("auto") ? "auto" : "acceptEdits";
}

export type ClaudeBridge = {
  // 会话归属 project（tool 渲染层按需回源 api 资源用——MCP Apps display tool 卡片经此
  // 拼 mcp-ui-resource URL；bridge 是 renderer 唯一可达的会话上下文面）。
  projectName: string;
  // 会话实例名（gen-ui widgetState 读写按 `${projectName}` + 此 id 定位 state 文件）。
  sessionId: string;
  respondToControlRequest: (
    requestId: string,
    updatedInput: Record<string, unknown>,
    permissionUpdates?: PermissionUpdate[],
  ) => void;
  cancelControlRequest: (requestId: string, message?: string) => void;
  sendToolResult: (toolUseId: string, content: string) => void;
  sendMessage: (text: string) => void;
  switchModel: (model: string) => void;
  switchPermissionMode: (mode: string) => void;
  // Per-session effort switch. Unlike model/permission (in-process
  // control_request), effort requires a CLI relaunch on a direct-pull host:
  // the server persists metadata.effort, relaunches the CLI with --resume + new
  // CLAUDE_CODE_EFFORT_LEVEL, and closes the WS so this client reconnects into
  // the respawned stream. No request_id/rollback — the reconnect either applies
  // the new effort or the server sends an error frame.
  switchEffort: (effort: EffortLevel) => void;
  onCompact:
    | ((
        event:
          | { phase: "start" }
          | { phase: "progress"; stage: "summarizing" }
          | { phase: "end"; error?: "interrupted" | "failed" },
      ) => void)
    | null;
  // ℹ 信息面快照读取（非响应式，同 registry 取用语义）：会话累计费用标量（cost-state
  // latest-wins）。经 ref 镜像，bridge 身份稳定不因标量更新抖动（openInfo 打开瞬间读一次）。
  getCostState?: () => ClaudeCostState | undefined;
};

export const ClaudeBridgeContext = createContext<ClaudeBridge | null>(null);

// Per-session bridge registry（第八轮批次 2b）：ℹ 实例信息浮层的运行配置选择面不在
// ClaudeBridgeContext Provider 内——浮层由 tab 带 / 移动 header 装配（instance-area），与
// chat 主体平行，拿不到 context。切换协议只走 WS bridge（control_request / set_runtime_effort，
// 无 REST 路由），故 ClaudeChat 创建 bridge 后按 `${projectName}/${sessionId}` 注册、卸载时
// 注销；选择面打开时同步取用（ℹ sheet 必然晚于 chat 主体挂载，bridge 必已注册）。非响应式：
// 取用方是打开瞬间的闭包，不需要订阅注册变化。
const claudeBridgeRegistry = new Map<string, ClaudeBridge>();

// 回放缓存落盘节奏：trailing debounce + maxWait（注释见 scheduleReplayFlush）。
const REPLAY_FLUSH_DEBOUNCE_MS = 2_000;
const REPLAY_FLUSH_MAX_WAIT_MS = 10_000;

// session_init 看门狗：onopen 后服务端必发 session_init（订阅建立的第一帧）。超时未到 =
// socket open 但从未被订阅/静默掉订阅（服务端 open 失败、relay 竞态等半死形态），而心跳
// pong 照常回复会永久掩盖——必须主动 close 触发重连自愈。放宽到 15s：合法慢路径 =
// 服务端 respawn CLI + relay activate 同步读大 JSONL（可能数秒）；误报代价只是一次重连，
// 且重连命中已 warm 的 relay。warn 同时是诊断通道：修复后若仍触发，说明还有未覆盖的
// 静默路径（2026-10-26 骨架永驻批）。
export const SESSION_INIT_WATCHDOG_MS = 15_000;

// 重连退避：onclose → scheduleReconnect 按 500ms×2ⁿ（cap 30s）递增，session_init 到达
// 或会话切换归零。基线 500ms 是既有节奏（正常瞬时断连一次即愈，不走退避增长面）；上限
// 防持久失败（服务端 open 失败 error+close）退化成 ~2 次/秒的无界重连风暴（每次都可能
// 带 CLI fork + 离线状态条闪烁）（2026-10-26 骨架永驻批 perf review）。
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 30_000;

// 连接级看门狗：new WebSocket 后 onopen 前的 CONNECTING 态自愈。既有全部自愈机制
// （session_init 看门狗/心跳 half-open 检测/退避重连）都武装在 onopen 之后——握手挂起
// （WebKit/中间层对「刚 close 就对同地址重连」的竞态，快速切换会话时高频 new/close 触发）
// 期间 socket 停在 CONNECTING、onclose 永不到来，UI 停在「正在建立连接中…」直到系统级
// TCP 超时（分钟级），退出会话页重进即愈。10s 足够覆盖移动网络+边缘握手（正常 <1s、
// 慢数秒）；误报代价只是一次退避重连。warn 带会话标识 = 真机取证通道
//（2026-10-26「一直在连接中」批）。
export const WS_CONNECT_TIMEOUT_MS = 10_000;

// 跨 remount 回放缓存的恢复超时（IDB 迁移批）：恢复链是「IDB 读 → processBatch →
// URL 锚 → new WebSocket」，IDB 读挂起的最坏面必须是一次全量回放而非骨架永驻（对齐
// 骨架永驻批的教训：任何「等一个可能不来的东西」都要有到期）。IDB 正常读 10-30ms，
// 3s 已覆盖极端慢读；超时后迟到结果被 race 丢弃（败者无 continuation，不会注入已
// 连接会话）。
export const RESTORE_TIMEOUT_MS = 3_000;

export function claudeBridgeKey(projectName: string, sessionId: string): string {
  return `${projectName}/${sessionId}`;
}

export function registerClaudeBridge(key: string, bridge: ClaudeBridge | null): void {
  if (bridge) claudeBridgeRegistry.set(key, bridge);
  else claudeBridgeRegistry.delete(key);
}

export function getClaudeBridge(key: string): ClaudeBridge | null {
  return claudeBridgeRegistry.get(key) ?? null;
}

const _SKILL_CONTENT_PREFIX = "Base directory for this skill:";

const _extractUserTextBlocks = (content: unknown): string[] => {
  if (!Array.isArray(content)) return [];
  return (content as Array<Record<string, unknown>>)
    .filter((block) => block.type === "text" && typeof block.text === "string" && block.text.trim())
    .map((block) => block.text as string);
};

const _isHiddenSkillContent = (texts: string[]): boolean =>
  texts.some((text) => text.startsWith(_SKILL_CONTENT_PREFIX));

// Tags emitted by CLI slash commands / !bash and echoed back as user messages.
// <local-command-caveat> is isMeta and is dropped upstream; the rest are
// rendered as a command-output card.
const COMMAND_ARTIFACT_TAG_PATTERN =
  "(?:local-command-(?:stdout|stderr)|command-(?:name|message|args)|bash-(?:input|stdout|stderr))";

const commandArtifactRegex = (): RegExp =>
  new RegExp(`<(${COMMAND_ARTIFACT_TAG_PATTERN})>([\\s\\S]*?)</\\1>`, "gi");

function parseCommandArtifactTags(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of content.matchAll(commandArtifactRegex())) {
    const tag = m[1]!;
    const value = m[2]!.trim();
    if (value) out[tag] = value;
  }
  return out;
}

function hasCommandArtifactTags(content: string): boolean {
  return commandArtifactRegex().test(content);
}

const getMessageUuid = (msg: SessionStreamServerMessage): string | null => {
  const uuid = (msg as Record<string, unknown>).uuid;
  return typeof uuid === "string" ? uuid : null;
};

// Build a command-output ChatStreamItem from a user message whose string
// content carries CLI command / bash echo tags. commandName falls back to
// command-message; stdout/stderr collapse the local-command and bash variants.
function buildCommandOutputItem(
  content: string,
  msg: SessionStreamServerMessage,
): Extract<ChatStreamItem, { kind: "command-output" }> {
  const tags = parseCommandArtifactTags(content);
  const isBash = "bash-input" in tags || "bash-stdout" in tags || "bash-stderr" in tags;
  return {
    kind: "command-output",
    commandName: (tags["command-name"] ?? tags["command-message"])?.replace(/^\//, ""),
    args: tags["command-args"],
    stdout: tags["local-command-stdout"] ?? tags["bash-stdout"],
    stderr: tags["local-command-stderr"] ?? tags["bash-stderr"],
    input: tags["bash-input"],
    sourceType: isBash ? "bash" : "local-command",
    sourceUuids: getMessageUuid(msg) ? [getMessageUuid(msg)!] : [],
    _rawSnapshots: [msg],
  };
}

// Build a command-output INPUT fragment from a plain-text slash-command echo
// (form D: some CLI commands persist the command INPUT as a system/local_command
// record with plain-text content like "/status" — no XML tags). commandName is
// the first token with the leading "/" stripped (matching buildCommandOutputItem);
// remaining tokens are args. stdout is left undefined so Pass B merges this
// input fragment with the following <local-command-stdout> output fragment.
function buildCommandOutputItemFromPlainText(
  text: string,
  msg: SessionStreamServerMessage,
): Extract<ChatStreamItem, { kind: "command-output" }> {
  const tokens = text.trim().split(/\s+/);
  return {
    kind: "command-output",
    commandName: tokens[0]!.replace(/^\//, ""),
    args: tokens.length > 1 ? tokens.slice(1).join(" ") : undefined,
    sourceType: "local-command",
    sourceUuids: getMessageUuid(msg) ? [getMessageUuid(msg)!] : [],
    _rawSnapshots: [msg],
  };
}

// Heuristic command-name recovery for form C: a single stdout-only
// command-output card (no input echo, so no commandName from tags/echo). Maps
// the stdout's first line against a whitelist of known CLI output prefixes.
// Unknown patterns return undefined (never guessed) → the card keeps its
// generic title. Extend STDOUT_COMMAND_HINTS to recognize more commands.
const STDOUT_COMMAND_HINTS: ReadonlyArray<{ test: RegExp; name: string }> = [
  { test: /^Set model to\b/i, name: "model" },
  { test: /^Reloaded skills:/i, name: "reload-skills" },
  { test: /^Total cost:/i, name: "cost" },
];

function inferCommandNameFromStdout(stdout: string): string | undefined {
  const head = stdout.trim().split("\n")[0] ?? "";
  for (const rule of STDOUT_COMMAND_HINTS) {
    if (rule.test.test(head)) return rule.name;
  }
  return undefined;
}

// Whether a command-output item was derived from a CLI synthetic assistant
// (model "<synthetic>"). JSONL replay double-records some slash commands
// (e.g. /reload-skills): a synthetic assistant echo AND separate user-tag +
// system/local_command records for the same command. The merge pass uses this
// to collapse the synthetic echo into the tag-based card.
const isSyntheticCommandOutput = (item: ChatStreamItem): boolean => {
  if (item.kind !== "command-output") return false;
  const raw = item._rawSnapshots[0] as Record<string, unknown> | undefined;
  if (!raw || raw.type !== "assistant") return false;
  const model = (raw.message as { model?: string } | undefined)?.model;
  return model === "<synthetic>";
};

// KEPT: 后续需要去重时启用
/*
const findMissingTailByUuid = (
  localMessages: SessionStreamServerMessage[],
  snapshotMessages: SessionStreamServerMessage[],
): SessionStreamServerMessage[] | null => {
  if (localMessages.length === 0) return snapshotMessages;

  const localUuids = new Set(
    localMessages.map(getMessageUuid).filter((uuid): uuid is string => uuid !== null),
  );
  if (localUuids.size === 0) return snapshotMessages;

  for (let i = snapshotMessages.length - 1; i >= 0; i--) {
    const uuid = getMessageUuid(snapshotMessages[i]!);
    if (!uuid) continue;
    if (localUuids.has(uuid)) {
      return snapshotMessages.slice(i + 1);
    }
  }

  return null;
};
*/

/**
 * Whether a turn is currently in-flight (isRunning) — i.e. the user is
 * waiting for / receiving the assistant's answer — counted over the live +
 * instantaneous segments ONLY.
 *
 * Opens on the first user-input echo (isUserInput) OR assistant delta /
 * thinking_tokens event of a turn, closes when a `result` arrives. Opening on
 * the user echo covers the network/CLI-startup gap between sending a message
 * and the first assistant event (the gap where the UI previously showed no
 * running indicator). Multiple assistant deltas in the same response count as
 * one, not N.
 *
 * Segment scope (see docs/design-v1/message-replay.md "服务端状态"):
 * - history (JSONL archive): NEVER scanned. `result` is stdout-only and never
 *   persisted to JSONL, so history has no turn-close signal. Scanning it would
 *   leave waitingForAnswer stuck true on any archive ending in an assistant
 *   message (e.g. a resumed session's tail block) and falsely show running —
 *   the "three-dot animation + stop button on resume entry" bug.
 * - live + instantaneous (CLI stdout during this process lifetime): scanned.
 *   Both contain `result`, so opens/closes resolve correctly.
 *
 * `liveStart` is the rawMessages index where the live+instantaneous region
 * begins (= history segment length, captured at the `history_end` protocol
 * signal by the adapter). Defaults to 0 (no history segment — fresh session,
 * or history empty), so existing callers that omit it scan the whole array.
 *
 * `interruptAtIndex`: the index of a confirmed interrupt control_response.
 * The CLI replies control_response (not result) to an interrupt, so without
 * this boundary a stopped turn would never close; when the scan reaches this
 * index it closes the turn exactly like a `result`.
 *
 * Why resume shows idle: a resumed CLI is a fresh process; its live +
 * instantaneous region holds no open turn until the user sends a new prompt,
 * so the count is 0 on entry. Same invariant applyToolLifecycle encodes via
 * isResume (resume ⇒ turn already ended) — running and tool-interrupted are
 * two branches of one semantic tree.
 */
export function computeRunningCount(
  rawMessages: SessionStreamServerMessage[],
  opts?: { liveStart?: number; interruptAtIndex?: number },
): number {
  const liveStart = opts?.liveStart ?? 0;
  const interruptAtIndex = opts?.interruptAtIndex;
  let waitingForAnswer = false;

  for (let i = liveStart; i < rawMessages.length; i++) {
    const msg = rawMessages[i];
    if (!msg) continue;

    // A confirmed interrupt closes the turn just like `result`: the CLI replies
    // control_response (not result) to an interrupt, so without this boundary
    // the running indicator would stick after stop.
    if (i === interruptAtIndex) {
      waitingForAnswer = false;
      continue;
    }

    if (msg.type === "result") {
      waitingForAnswer = false;
      continue;
    }

    if (msg.type === "assistant") {
      waitingForAnswer = true;
      continue;
    }

    if (msg.type === "system" && "subtype" in msg && msg.subtype === "thinking_tokens") {
      waitingForAnswer = true;
      continue;
    }

    if (msg.type === "user") {
      // In the live stream, user messages are echoes our api service injects
      // when the client submits (the CLI never echoes user input on stdout).
      // Such an echo arrives before any assistant event, so it is the earliest
      // "a turn has started" signal — open running here to cover the network/
      // CLI-startup gap before the first assistant delta. Only trust the
      // isUserInput flag set at inject time: CLI-internal user messages
      // (isMeta/isSynthetic skill bodies, compact summaries, command noise) do
      // not carry it and stay neutral, so they never open running.
      if ((msg as { isUserInput?: boolean }).isUserInput) waitingForAnswer = true;
      continue;
    }
  }

  return waitingForAnswer ? 1 : 0;
}

/**
 * Latest estimated_tokens of the in-flight response's thinking phase, or null.
 *
 * The thinking phase is when the response is running and thinking_tokens are
 * streaming but no assistant content has arrived yet for this turn — i.e. the
 * most recent thinking_tokens comes after the most recent assistant message.
 * Drives the live "Thinking… (N tokens)" indicator. Once the assistant(thinking)
 * block arrives this returns null and the reasoning part (ReasoningGroup, with
 * the final stamped count) takes over. Null when idle, in replay, or when the
 * turn has no thinking_tokens at all.
 *
 * Same segment scope as computeRunningCount: only the live + instantaneous
 * region (from `liveStart`) is considered — history thinking_tokens belong to
 * archived turns and must not drive the live indicator.
 */
export function deriveLiveThinkingTokens(
  rawMessages: SessionStreamServerMessage[],
  opts?: { liveStart?: number },
): number | null {
  const liveStart = opts?.liveStart ?? 0;
  if (computeRunningCount(rawMessages, { liveStart }) === 0) return null;
  let lastAssistantIdx = -1;
  let lastThinkingTokensIdx = -1;
  let lastEstimated: number | null = null;
  for (let i = liveStart; i < rawMessages.length; i++) {
    const msg = rawMessages[i];
    if (!msg) continue;
    if (msg.type === "assistant") {
      lastAssistantIdx = i;
    } else if (msg.type === "system" && "subtype" in msg && msg.subtype === "thinking_tokens") {
      lastThinkingTokensIdx = i;
      lastEstimated = (msg as unknown as { estimated_tokens?: number }).estimated_tokens ?? null;
    }
  }
  if (lastThinkingTokensIdx === -1 || lastAssistantIdx > lastThinkingTokensIdx) return null;
  return lastEstimated;
}

// ── Agent container status derivation ────────────────────────────────
// Pure function: derives an Agent container's lifecycle status from its
// tool signals alone — no socket state, no independent container state.
// This is a projection of rawMessages, per UI = f(state).
//
// Tool/Agent status derives ONLY from server-side CLI execution signals:
// - COMPLETION is by tool_use_id pairing (hasTail = the tail tool_result
//   arrived).
// - INTERRUPTION timing is by turn-end: applyToolLifecycle marks a
//   still-unresolved tool `isInterrupted` once the turn has ended (the
//   `result` message's position), or unconditionally on resume.
//   hasTail + !isError     → complete
//   hasTail + isError      → error
//   !hasTail + interrupted → interrupted (turn ended / resumed without result)
//   !hasTail + !interrupted → running (turn still active)
export type AgentContainerStatus = "running" | "complete" | "error" | "interrupted";

export function deriveStatus(input: {
  hasTail: boolean;
  isError: boolean;
  isInterrupted: boolean;
}): AgentContainerStatus {
  if (input.isInterrupted) return "interrupted";
  if (input.hasTail) return input.isError ? "error" : "complete";
  return "running";
}

// ── Pending approvals (aggregated permission tray) ───────────────────
// Pure projection over chatStream: every tool-call awaiting a permission
// control_request (controlRequestId stamped, no result, not interrupted).
// This is the same predicate makeToolRenderer's needsPermission renders
// inline — the tray is a second projection of the same data (UI = f(state)),
// not a separate pipeline. ExitPlanMode / AskUserQuestion are excluded
//（谓词单源 shared isOneClickApprovable，服务端审批中心登记同口径）:
// their approval UIs carry extra decisions (mode selection / answer
// submission) that a one-click tray row can't express; their composer-blocked
// semantics remain covered by pendingInteraction.
//
// aliveIds（会话级 pending 事实源）：服务端 ApprovalRegistry 快照的 controlRequestId
// 集合（null = 快照未就绪，退回纯谓词）。客户端 part 只带 controlRequestId 投影，
// 而 control_request 仅存 stdout 不落 JSONL —— CLI 死亡 / 回放裁剪后这类 part 的
// result 永不到达且不会被标 interrupted（applyToolLifecycle 豁免），纯谓词会把它
// 当成待确认（幽灵行）。registry 是权威事实（register=can_use_tool 到达，
// clearRuntime=result 帧/进程退出/应答），不在其中即幽灵。
export type PendingApproval = {
  controlRequestId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  /** 所属 subagent（body 内工具）；顶层工具为 undefined。 */
  owner?: { subagentType?: string; description?: string };
};

/**
 * 会话内「待用户确认」的判定 = shared isUnresolvedControlRequest（单源谓词）。
 * composer blocked（pendingInteraction）与审批托盘共用此一处；幽灵（进程死亡后
 * result 永不到达的未决请求）由 session_init.anchor 作废机制在 state 层解除——
 * 旧实时段请求被标 interrupted 后谓词自动 false（见 markStaleControlRequests）。
 */
export function collectPendingApprovals(chatStream: ChatStreamItem[]): PendingApproval[] {
  // Pass 1: agent part meta (toolCallId → subagent_type/description) so body
  // tools can be attributed to their owning subagent.
  const agentMeta = new Map<string, { subagentType?: string; description?: string }>();
  for (const item of chatStream) {
    if (item.kind !== "assistant") continue;
    for (const part of item.parts) {
      if (
        part.type === "tool-call" &&
        AGENT_TOOL_NAMES.has(part.toolName) &&
        !agentMeta.has(part.toolCallId)
      ) {
        agentMeta.set(part.toolCallId, {
          subagentType:
            typeof part.args.subagent_type === "string" ? part.args.subagent_type : undefined,
          description:
            typeof part.args.description === "string" ? part.args.description : undefined,
        });
      }
    }
  }

  // Pass 2: collect pending permission tool-calls; owner from the item's
  // bodyParentToolUseId (body items carry their Agent tool_use id there).
  const approvals: PendingApproval[] = [];
  for (const item of chatStream) {
    if (item.kind !== "assistant") continue;
    for (const part of item.parts) {
      if (part.type !== "tool-call") continue;
      if (!isUnresolvedControlRequest(part)) continue;
      if (!isOneClickApprovable(part.toolName)) continue;
      const ownerMeta = item.bodyParentToolUseId
        ? agentMeta.get(item.bodyParentToolUseId)
        : undefined;
      approvals.push({
        controlRequestId: part.controlRequestId,
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        args: part.args,
        ...(ownerMeta ? { owner: ownerMeta } : {}),
      });
    }
  }
  return approvals;
}

/**
 * 实时段重启作废（2026-11-03 幽灵 blocked 根治，取代服务端审批快照门禁）：
 * control_request 仅存 stdout 不落 JSONL，户籍在实时段——进程死亡后它在任何缓冲
 * 都不会重现，result 永不到达。重连时 session_init.anchor = "history"（锚命中
 * JSONL 历史缓冲 = 当前 live 缓冲是重启后新进程的，旧实时段已凝固）→ 把重连前
 * state 里全部 control_request 帧标 stale；投影层（renderChatStream 盖章处）对
 * 尚未解决的 part 补标 isInterrupted——保留「曾有一个未答请求」的痕迹，且
 * isUnresolvedControlRequest 及其全部消费点（composer/托盘/金框/计划提问卡）
 * 零 gate 自动解除。纯函数，hook 单测共用。
 *
 * delta 分支内 anchor=history ⟺ 进程重启的论证：compact 清空双缓冲 → 锚 miss → full；
 * LIVE_BUFFER_CAP trim 只裁 live 缓冲，但 historyLines 是 relay activate 时的一次性
 * 快照（不含本生命周期内 CLI 新写盘的行）→ trim 后锚在 history 缓冲也 miss → full。
 * 两个条件缺一不可，故「进程活着 + 锚命中 history」不存在，无误杀活请求面。
 * anchor="live"（纯网络重连/刷新）→ 保留原样。
 *
 * 已知边界（2026-11-03 review 记档）：作废只挂重连路径——CLI 崩溃而本端 WS 仍连着时
 * composer 保持 blocked 直到该端重连/刷新（服务端 session_status 广播可挂同款 stale
 * 化作后续加固方向）；多端同挂同一会话时未断线的另一端同理。
 */
export function markStaleControlRequests(
  messages: SessionStreamServerMessage[],
): SessionStreamServerMessage[] {
  return messages.map((m) =>
    m.type === "control_request" && !m.stale ? { ...m, stale: true } : m,
  );
}

/**
 * 回放窗口配对审计（raw 层、同步）：扫合并窗口统计 tool_use / tool_result 配对。
 * unpaired tool_use = 「已中断」/「已失效」卡的直接原料（applyToolLifecycle 在
 * isResume 下对它们盖章）——这个数字是切分「缓存+增量 ≠ 全量」类回放缺陷的
 * 第一手：unpaired 恒 0 而用户仍见中断 → 渲染层；unpaired 大批 > 0 → 数据层
 * （缓存残缺/增量缺口）。每连接 live_end 后随一行常开日志输出（§22 取证通道，
 * 服务端 [relay] addSubscriber 日志为对端印证）。纯函数，hook 单测共用。
 */
export function auditReplayPairing(messages: SessionStreamServerMessage[]): {
  toolUse: number;
  unpaired: number;
} {
  const useIds = new Set<string>();
  const resultIds = new Set<string>();
  for (const m of messages) {
    const content = (m as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content as Array<{
      type?: unknown;
      id?: unknown;
      tool_use_id?: unknown;
    }>) {
      if (b?.type === "tool_use" && typeof b.id === "string") useIds.add(b.id);
      if (b?.type === "tool_result" && typeof b.tool_use_id === "string")
        resultIds.add(b.tool_use_id);
    }
  }
  let unpaired = 0;
  for (const id of useIds) if (!resultIds.has(id)) unpaired++;
  return { toolUse: useIds.size, unpaired };
}

/**
 * 渲染层审计（v2 取证通道）：数渲染消息里的中断卡（tool-card / assistant tool-call
 * part）与失效 Ask 卡，与 raw 配对审计并排上报。raw unpaired=0 且 render
 * interrupted>0 = 断层锁定在投影/渲染管线在设备上的实际输入（缓存窗口内容）；
 * 两者恒 0 仍见中断 = renderer 组件层。samples 只留前 4 个中断工具名（横幅容量）。
 */
export function auditRenderedToolCards(messages: ThreadMessageLike[]): {
  tool: number;
  withResult: number;
  interrupted: number;
  askOrphaned: number;
  samples: string[];
} {
  let tool = 0;
  let withResult = 0;
  let interrupted = 0;
  let askOrphaned = 0;
  const samples: string[] = [];
  for (const msg of messages) {
    const custom = msg.metadata?.custom as Record<string, unknown> | undefined;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const p of msg.content as Array<Record<string, unknown>>) {
        if (p.type !== "tool-call") continue;
        tool++;
        if ("result" in p && p.result != null) withResult++;
        if (p.isInterrupted === true) {
          interrupted++;
          if (samples.length < 4) samples.push(String(p.toolName));
        }
      }
    }
    if (msg.role === "system" && custom?.systemMessageType === "tool-card") {
      tool++;
      if (custom.result != null || custom.isError === true) withResult++;
      if (custom.isInterrupted === true) {
        interrupted++;
        if (samples.length < 4) samples.push(String(custom.toolName ?? custom.subtype ?? "?"));
      }
    }
    if (msg.role === "system" && custom?.systemMessageType === "agent-container") {
      tool++;
      if (custom.tailResult != null || custom.tailIsError === true) withResult++;
      if (custom.isInterrupted === true) {
        interrupted++;
        if (samples.length < 4) samples.push(String(custom.toolName ?? "agent"));
      }
    }
    // AskUserQuestion / ExitPlanMode 卡的「失效」判据 = part.isInterrupted 透传到
    // isOrphaned（renderChatStream 的专用卡分支），与 tool-card 的 isInterrupted 分列。
    if (
      (custom?.systemMessageType === "ask-user-question" ||
        custom?.systemMessageType === "exit-plan-mode") &&
      custom.isOrphaned === true
    )
      askOrphaned++;
  }
  return { tool, withResult, interrupted, askOrphaned, samples };
}

// ── Agent container tail envelope ────────────────────────────────────
// The Agent tool_result's tool_use_result envelope carries final stats +
// full content. Pure projection parsed once in Pass 2: stats (everything
// except content) drive the always-visible tail row; content is expandable.
export type AgentTailStats = {
  agentType?: string;
  status?: string;
  totalTokens?: number;
  totalToolUseCount?: number;
  totalDurationMs?: number;
  toolStats?: Record<string, number>;
};

export type AgentTail = {
  stats: AgentTailStats;
  content: string;
};

export function extractAgentTail(envelope: unknown, fallbackContent?: string): AgentTail | null {
  if (!envelope || typeof envelope !== "object") return null;
  const e = envelope as Record<string, unknown>;
  let content = fallbackContent ?? "";
  const c = e.content;
  if (typeof c === "string") {
    content = c;
  } else if (Array.isArray(c)) {
    const texts = c
      .map((b) => {
        const block = b as Record<string, unknown>;
        return block?.type === "text" ? String(block.text ?? "") : "";
      })
      .filter((t) => t.length > 0);
    if (texts.length > 0) content = texts.join("\n");
  }
  return {
    stats: {
      agentType: typeof e.agentType === "string" ? e.agentType : undefined,
      status: typeof e.status === "string" ? e.status : undefined,
      totalTokens: typeof e.totalTokens === "number" ? e.totalTokens : undefined,
      totalToolUseCount: typeof e.totalToolUseCount === "number" ? e.totalToolUseCount : undefined,
      totalDurationMs: typeof e.totalDurationMs === "number" ? e.totalDurationMs : undefined,
      toolStats:
        e.toolStats && typeof e.toolStats === "object"
          ? (e.toolStats as Record<string, number>)
          : undefined,
    },
    content,
  };
}

// ── Async Agent lifecycle signals ────────────────────────────────────
// Claude CLI v2.1.325 的异步 Agent：Agent tool_use 立即返回一条 tool_result
//（tool_use_result: { isAsync: true, status: "async_launched", agentId, ... }），
// 这条回执只是「已在后台启动」，不是完成。完成/失败由后续 system 信号送达：
// task_progress（运行中用量）、task_updated（patch.status）、task_notification
//（终态 + usage + handback_report）、JSONL attachment task_status（回放终态）。
// 这些信号只带 task_id / tool_use_id，需要建 task_id → tool_use_id 映射。

export function isAsyncAgentLaunchEnvelope(envelope: unknown): boolean {
  if (!envelope || typeof envelope !== "object") return false;
  const e = envelope as Record<string, unknown>;
  return e.isAsync === true || e.status === "async_launched";
}

export function extractAsyncAgentId(envelope: unknown, fallbackText?: string): string | undefined {
  if (envelope && typeof envelope === "object") {
    const e = envelope as Record<string, unknown>;
    if (typeof e.agentId === "string" && e.agentId) return e.agentId;
    if (typeof e.agent_id === "string" && e.agent_id) return e.agent_id;
  }
  if (typeof fallbackText === "string") {
    const m = /\bagentId:\s*([A-Za-z0-9_-]+)/.exec(fallbackText);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

export function normalizeAsyncAgentStatus(raw: unknown): AsyncAgentState["status"] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  switch (raw) {
    case "completed":
    case "complete":
    case "succeeded":
    case "success":
      return "completed";
    case "failed":
    case "error":
    case "cancelled":
    case "canceled":
    case "stopped":
    case "interrupted":
    case "killed":
      return "failed";
    case "running":
    case "in_progress":
    case "pending":
    case "started":
    case "queued":
    case "async_launched":
      return "running";
    default:
      return undefined;
  }
}

export function extractAsyncAgentUsage(
  raw: unknown,
): { total_tokens?: number; tool_uses?: number; duration_ms?: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const usage: { total_tokens?: number; tool_uses?: number; duration_ms?: number } = {};
  if (typeof u.total_tokens === "number") usage.total_tokens = u.total_tokens;
  if (typeof u.tool_uses === "number") usage.tool_uses = u.tool_uses;
  if (typeof u.duration_ms === "number") usage.duration_ms = u.duration_ms;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

// ── Unified message dispatch ─────────────────────────────────────────
// Entry point for all live messages after batch processing.
// Converts SessionStreamServerMessage → ThreadMessageLike | null.
// Returns null for messages that don't produce UI output (business logic
// like compact, retry, task, etc. handled internally).

// ── State delta ──────────────────────────────────────────────────────
// processMessage is the single entry point: raw message → all state updates.
// It lives inside the hook and directly applies state changes.
// Building blocks (convertContentToBubble, extractTaskOps, etc.) are
// exported for unit testing; the orchestration is integration-tested
// via the hook tests.

// ── Content block processor ─────────────────────────────────────────

type RawContentBlock = { type: string } & Record<string, unknown>;

function processContentBlock(block: RawContentBlock): Record<string, unknown> | null {
  switch (block.type) {
    case "thinking": {
      const t = (block.thinking as string) ?? "";
      if (!t.trim()) return null;
      return { type: "reasoning", text: t };
    }
    case "text":
      return { type: "text", text: block.text as string };
    case "tool_use": {
      const b = block;
      return {
        type: "tool-call",
        toolCallId: b.id as string,
        toolName: b.name as string,
        args: (b.input ?? {}) as Record<string, unknown>,
        argsText: JSON.stringify(b.input ?? {}),
      };
    }
    default:
      return null;
  }
}

function extractTaskOpFromBlock(block: RawContentBlock): TaskSystemMessage | null {
  if (block.type !== "tool_use") return null;
  const toolName = block.name as string;
  const input = (block.input ?? {}) as Record<string, unknown>;

  if (toolName === "TaskCreate") {
    // The real task id is assigned by the CLI and only arrives in the
    // tool_result (user message toolUseResult.task.id). Use the tool_use's
    // block.id (tool_use_id) as a TEMPORARY id here; applyMessageScalarState's
    // user branch backfills the real id when the tool_result lands. TaskUpdate
    // later references the real id via input.taskId.
    return {
      type: "system",
      subtype: "task_started",
      task_id: (block.id as string) ?? "",
      agentType: input.subagent_type as string | undefined,
      workflowName: input.workflow_name as string | undefined,
      subject: input.subject as string | undefined,
      prompt: (input.description ?? input.prompt ?? toolName) as string,
      session_id: "",
    } as unknown as TaskSystemMessage;
  }
  if (toolName === "TaskUpdate") {
    const taskId = (input.taskId ?? input.task_id ?? input.id) as string;
    return {
      type: "system",
      subtype: "task_updated",
      task_id: taskId,
      // Pass the raw protocol status through untouched (pending/in_progress/
      // completed/deleted, or undefined when only editing addBlockedBy/
      // addBlocks). The reducer owns the status machine — no boolean
      // pre-translation here.
      taskStatus: input.status as string | undefined,
      error: input.error as string | undefined,
      session_id: "",
    } as unknown as TaskSystemMessage;
  }
  return null;
}

export function extractTaskOps(msg: SessionStreamServerMessage): TaskSystemMessage[] {
  if (msg.type !== "assistant") return [];
  const assistantMsg = msg as unknown as { message: { content: RawContentBlock[] } };
  return assistantMsg.message.content
    .map(extractTaskOpFromBlock)
    .filter((op): op is TaskSystemMessage => op !== null);
}

export function hasToolUseNamed(msg: SessionStreamServerMessage, toolName: string): boolean {
  if (msg.type !== "assistant") return false;
  const assistantMsg = msg as unknown as { message: { content: RawContentBlock[] } };
  return assistantMsg.message.content.some(
    (b) => b.type === "tool_use" && (b.name === toolName || b.name === toolName.toLowerCase()),
  );
}

// ── Attachment handler ─────────────────────────────────────────────────
//
// Pure function: maps an attachment message to { bubble?, stateOps? }.
// The caller (handleExternalMessage hook context) applies state side effects
// and pushes the bubble to the message list. Exported for unit testing.
//
// Each case maps to one of:
//   1. bubble only (file, hook, environment subtypes)
//   2. stateOps only (task, session metadata subtypes — no bubble)
//   3. bubble + stateOps (mode transitions)
//
// Unknown / unimplemented subtypes fall through to a placeholder bubble.

export type AttachmentStateOps = {
  permissionMode?: string;
  replaceTasks?: TaskInfo[];
  taskStatus?: {
    id: string;
    taskType: string;
    description: string;
    status: string;
  };
  skills?: string[];
  skillsAdd?: string[];
  slashCommands?: string[];
  mcpServersAdd?: string[];
};

export type AttachmentResult = {
  bubble?: ThreadMessageLike | null;
  stateOps?: AttachmentStateOps | null;
};

function makeAttachmentBubble(subtype: string, raw: ClaudeAttachment): ThreadMessageLike {
  return {
    role: "system",
    content: [{ type: "text", text: `Attachment: ${subtype}` }],
    metadata: { custom: { _raw: raw, attachmentType: subtype } },
  };
}

export function handleAttachment(msg: ClaudeAttachment): AttachmentResult {
  const att = msg.attachment;
  if (!att?.type) return { bubble: makeAttachmentBubble("unknown", msg) };

  switch (att.type) {
    // ── Mode transitions ──────────────────────────────────────────
    case "plan_mode":
    case "plan_mode_reentry":
      return {
        bubble: makeAttachmentBubble(att.type, msg),
        stateOps: { permissionMode: "plan" },
      };
    case "plan_mode_exit":
      return { bubble: makeAttachmentBubble(att.type, msg) };
    case "auto_mode":
      return {
        bubble: makeAttachmentBubble(att.type, msg),
        stateOps: { permissionMode: "auto" },
      };
    case "auto_mode_exit":
      return {
        bubble: makeAttachmentBubble(att.type, msg),
        stateOps: { permissionMode: "default" },
      };

    // ── Tasks ─────────────────────────────────────────────────────
    case "task_reminder":
      return {
        stateOps: {
          replaceTasks: att.content.map((t) => ({
            id: t.id ?? "",
            kind: "task" as const,
            description: t.subject ?? "",
            status: normalizeAttachmentTaskStatus(t.status ?? "running"),
            subject: t.subject,
          })),
        },
      };
    case "task_status":
      return {
        stateOps: {
          taskStatus: {
            id: att.taskId,
            taskType: att.taskType,
            description: att.description,
            status: att.status,
          },
        },
      };

    // ── Session metadata ──────────────────────────────────────────
    case "skill_listing":
      return {
        stateOps: {
          skills: att.content
            .split("\n")
            .filter((l) => l.startsWith("- "))
            .map((l) => l.slice(2).split(":")[0].trim())
            .filter(Boolean),
        },
      };
    case "mcp_instructions_delta":
      return { stateOps: { mcpServersAdd: att.addedNames } };
    case "command_permissions":
      return { stateOps: { slashCommands: att.allowedTools } };
    case "invoked_skills":
      return {
        stateOps: {
          skillsAdd: att.skills.map((s) => s.name),
        },
      };

    // ── Files / Hooks / Environment ───────────────────────────────
    // All render as collapsible or single-line bubbles via the
    // attachment-bubble component. The _raw payload in metadata
    // provides the full fields for the renderer.
    case "file":
    case "edited_text_file":
    case "compact_file_reference":
    case "plan_file_reference":
    case "hook_success":
    case "hook_non_blocking_error":
    case "hook_additional_context":
    case "date_change":
    case "queued_command":
    case "opened_file_in_ide":
    case "selected_lines_in_ide":
    case "diagnostics":
    case "goal_status":
      // remote_session_change / environment（CLI 2.1.299+，commit/PR attribution 与环境
      // 快照）无需在此列 case——default 同为 makeAttachmentBubble，渲染差异全由
      // attachment-bubble 的 ATTACHMENT_CONFIG 条目承载（契约测试见 claude-adapter.test.ts）。
      return { bubble: makeAttachmentBubble(att.type, msg) };

    // total_tokens_reminder: model-facing token budget reminder that the CLI
    // injects before every API call. Purely internal — renders nothing.
    case "total_tokens_reminder":
      return {};

    default:
      // Unknown subtype — placeholder bubble with subtype name
      return { bubble: makeAttachmentBubble((att as { type: string }).type, msg) };
  }
}

export function normalizeAttachmentTaskStatus(status: string): TaskInfo["status"] {
  switch (status) {
    case "completed":
      return "completed";
    case "in_progress":
      return "in_progress";
    case "pending":
      return "pending";
    case "error":
      return "error";
    case "backgrounded":
      return "backgrounded";
    default:
      return "in_progress";
  }
}

// ── Handlers ─────────────────────────────────────────────────────────

/**
 * user 消息 content 数组 → 气泡内容（文本合并 + 图片块 dataUrl 化）。tool_result 块由
 * extractToolResults 单独消费，此处忽略。纯函数导出可单测（composer 发图批）。
 */
/** 用户气泡图片块接受的 media_type 白名单（CLI/Claude API 支持的四种；收紧 data: URL 拼接面）。 */
const USER_IMAGE_MEDIA_TYPES = /^image\/(jpeg|png|webp|gif)$/;

export function extractUserBubbleContent(content: unknown): {
  text: string;
  images: ExtractedImage[];
} {
  const texts: string[] = [];
  const images: ExtractedImage[] = [];
  if (Array.isArray(content)) {
    for (const block of content as Array<Record<string, unknown>>) {
      if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
      else if (block.type === "image") {
        const source = block.source as
          | { type?: unknown; media_type?: unknown; data?: unknown }
          | undefined;
        if (
          source?.type === "base64" &&
          typeof source.media_type === "string" &&
          USER_IMAGE_MEDIA_TYPES.test(source.media_type) &&
          typeof source.data === "string"
        ) {
          images.push({
            mediaType: source.media_type,
            dataUrl: `data:${source.media_type};base64,${source.data}`,
          });
        }
      }
    }
  }
  return { text: texts.join("\n"), images: images };
}

export function convertContentToBubble(
  msg: SessionStreamServerMessage,
  opts?: { estimatedTokens?: number | null },
): ThreadMessageLike | null {
  switch (msg.type) {
    case "assistant": {
      const assistantMsg = msg as unknown as { message: { content: RawContentBlock[] } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parts = assistantMsg.message.content.map((block): any => {
        const rendered = processContentBlock(block);
        if (rendered) return rendered;
        return { type: "text", text: JSON.stringify(block) };
      });
      const estimatedTokens = opts?.estimatedTokens ?? null;
      const custom: Record<string, unknown> = { _raw: msg };
      if (estimatedTokens != null) custom.estimatedTokens = estimatedTokens;
      return enrichBubbleMetadata({
        role: "assistant",
        content: parts,
        metadata: { custom },
      });
    }
    case "user": {
      const userMsg = msg as { message?: { role?: string; content?: unknown } };
      const content = userMsg.message?.content;
      if (Array.isArray(content)) {
        // Only text blocks form the user bubble.
        // tool_result blocks are consumed separately by extractToolResults.
        const texts: string[] = [];
        for (const b of content as Array<Record<string, unknown>>) {
          if (b.type === "text" && typeof b.text === "string") texts.push(b.text);
        }
        if (texts.length === 0) return null;
        return enrichBubbleMetadata({
          role: "user",
          content: texts.join("\n"),
          metadata: { custom: { _raw: msg } },
        });
      }
      if (typeof content === "string" && content.trim()) {
        if (
          content.startsWith("<local-command") ||
          content.startsWith("<command-name>") ||
          content.startsWith("<command-message>")
        ) {
          return null;
        }
        return enrichBubbleMetadata({
          role: "user",
          content,
          metadata: { custom: { _raw: msg } },
        });
      }
      return null;
    }
    default:
      return null;
  }
}

// ── API Error Attachment ────────────────────────────────────────────

export type ApiErrorAttachment = {
  uuid?: string;
  parentUuid?: string;
  error?: string;
  text: string;
  raw: SessionStreamServerMessage;
  resolution: "direct-parent" | "ancestor" | "tool-result-parent" | "pending";
};

/** Check if a message is an API error annotation (not a normal assistant reply). */
export function isExternalApiErrorMessage(msg: SessionStreamServerMessage): boolean {
  const m = msg as Record<string, unknown>;
  if ((m.message as { model?: string } | undefined)?.model !== "<synthetic>") return false;
  // JSONL 回放带 isApiErrorMessage:true；实时流 rate_limit/server_error synthetic 带
  // top-level error 分类字符串（rate_limit/server_error/unknown/…），不一定带
  // isApiErrorMessage 标记。两种都当 API 错误（receiveApiError 挂父或 pending 丢弃），
  // 避免实时流 synthetic error 误判成 command-output 卡片。
  return m.isApiErrorMessage === true || (typeof m.error === "string" && m.error.length > 0);
}

/** Extract human-readable error text from an API error message. */
export function extractApiErrorText(msg: SessionStreamServerMessage): string {
  // Assistant-shaped API errors: extract from content blocks.
  try {
    const assistantMsg = msg as unknown as {
      message?: { content?: Array<{ type: string; text?: string }> };
    };
    const texts = (assistantMsg.message?.content ?? [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text!);
    if (texts.length > 0) return texts.join("\n");
  } catch {
    /* fall through */
  }
  // system.api_error: error is an object with .formatted / .message.
  const err = (msg as Record<string, unknown>).error;
  if (typeof err === "string") return err;
  if (typeof err === "object" && err !== null) {
    const e = err as { formatted?: string; message?: string };
    if (e.formatted) return e.formatted;
    if (e.message) return e.message;
  }
  return JSON.stringify(msg).slice(0, 500);
}

/** Get the parentUuid from a message's envelope fields. */
export function getMsgParentUuid(msg: SessionStreamServerMessage): string | null {
  const m = msg as Record<string, unknown>;
  return (m.parentUuid as string) ?? (m.logicalParentUuid as string) ?? null;
}

/** Standalone UUID extractor (for pure functions; mirrors getMessageUuid in the hook). */
export function getMsgUuid(msg: SessionStreamServerMessage): string | null {
  const uuid = (msg as Record<string, unknown>).uuid;
  return typeof uuid === "string" ? uuid : null;
}

/** Extract tool_use_id values from a user message's tool_result content blocks. */
export function getMsgToolResultIds(msg: SessionStreamServerMessage): string[] {
  if (msg.type !== "user") return [];
  const content = msg.message.content;
  if (typeof content === "string") return [];
  return content
    .filter(
      (b): b is typeof b & { type: "tool_result"; tool_use_id: string } =>
        b.type === "tool_result" && typeof b.tool_use_id === "string",
    )
    .map((b) => b.tool_use_id);
}

/**
 * For a TaskCreate tool_result (user message), pair the tool_use_id with the
 * REAL task id carried in the structured result envelope. The field name
 * differs by source — live stdout uses snake_case `tool_use_result`, JSONL/
 * replay uses camelCase `toolUseResult` (same wire message, different keys on
 * disk) — so both are accepted. Returns null for non-Task tool_results (no
 * `.task`, e.g. Write/File) and non-user messages. The temporary task was
 * created with tool_use_id as its id (see extractTaskOpFromBlock);
 * applyMessageScalarState uses this mapping to backfill the real id.
 */
export function extractTaskIdAssignment(
  msg: SessionStreamServerMessage,
): { toolUseId: string; taskId: string } | null {
  if (msg.type !== "user") return null;
  const m = msg as Record<string, unknown>;
  const tur = (m.toolUseResult ?? m.tool_use_result) as { task?: { id?: unknown } } | undefined;
  const id = tur?.task?.id;
  if (typeof id !== "string" && typeof id !== "number") return null;
  const toolUseIds = getMsgToolResultIds(msg);
  if (toolUseIds.length === 0) return null;
  // TaskCreate tool_result is single (the tool must wait for its result to get
  // the id, so it never runs in parallel); the task.id belongs to that one
  // tool_result → pair with the first (only) tool_use_id.
  return { toolUseId: toolUseIds[0], taskId: String(id) };
}

/** Check if a thread message's tool-call parts include a specific tool_use_id. */
export function threadMessageHasToolCallId(msg: ThreadMessageLike, toolUseId: string): boolean {
  const content = msg.content;
  if (!Array.isArray(content)) return false;
  return content.some(
    (part: unknown) =>
      (part as { type?: string; toolCallId?: string }).type === "tool-call" &&
      (part as { toolCallId: string }).toolCallId === toolUseId,
  );
}

/** tool_result 内的 image block（base64）→ dataUrl，供 tool 卡片缩略图渲染。 */
export type ExtractedImage = { mediaType: string; dataUrl: string };

export type ExtractedToolResult = {
  toolUseId: string;
  content: string;
  isError: boolean;
  images: ExtractedImage[];
};

/** Extract tool_result blocks from a user message into {toolUseId, content, isError, images}. */
export function extractToolResults(msg: SessionStreamServerMessage): ExtractedToolResult[] {
  if (msg.type !== "user") return [];
  const content = msg.message.content;
  if (typeof content === "string") return [];
  const results: ExtractedToolResult[] = [];
  for (const block of content) {
    if (block.type !== "tool_result") continue;
    const toolUseId = block.tool_use_id;
    if (typeof toolUseId !== "string") continue;
    const c = block.content;
    const texts: string[] = [];
    const images: ExtractedImage[] = [];
    if (typeof c === "string") {
      texts.push(c);
    } else if (Array.isArray(c)) {
      for (const item of c as Array<Record<string, unknown>>) {
        if (item.type === "text" && typeof item.text === "string") texts.push(item.text);
        // image block（Read 读图 / 截图工具）：base64 → dataUrl 带给渲染层；
        // 非 base64 source（url 等）不在此管道。
        if (
          item.type === "image" &&
          (item.source as Record<string, unknown> | undefined)?.type === "base64" &&
          typeof (item.source as Record<string, unknown>).media_type === "string" &&
          typeof (item.source as Record<string, unknown>).data === "string"
        ) {
          const source = item.source as { media_type: string; data: string };
          images.push({
            mediaType: source.media_type,
            dataUrl: `data:${source.media_type};base64,${source.data}`,
          });
        }
      }
    }
    results.push({
      toolUseId,
      content: texts.join("\n") || "Tool result",
      isError: !!block.is_error,
      images,
    });
  }
  return results;
}

/**
 * Match tool_results to tool-call parts by tool_use_id and set result/isError.
 * Scans messages backwards (most-recent first) — a performance optimization
 * since tool_use_id values are unique.
 */
export function applyToolResultsToMessages(
  messages: ThreadMessageLike[],
  results: ExtractedToolResult[],
): { messages: ThreadMessageLike[]; appliedCount: number } {
  if (results.length === 0) return { messages, appliedCount: 0 };
  const pending = [...results];
  let appliedCount = 0;
  const next = [...messages];
  for (let i = next.length - 1; i >= 0 && pending.length > 0; i--) {
    const msg = next[i];
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    let content = msg.content;
    let touched = false;
    for (let p = pending.length - 1; p >= 0; p--) {
      const r = pending[p];
      const idx = content.findIndex(
        (part: unknown) =>
          (part as { type?: string; toolCallId?: string }).type === "tool-call" &&
          (part as { toolCallId?: string }).toolCallId === r.toolUseId,
      );
      if (idx === -1) continue;
      content = content.map((part: unknown, j: number) => {
        if (j !== idx) return part;
        const update: Record<string, unknown> = {
          ...(part as Record<string, unknown>),
          result: r.content,
          ...(r.isError ? { isError: true } : {}),
          ...(r.images.length > 0 ? { resultImages: r.images } : {}),
        };
        // Self-heal: a late result overrides a premature interrupted mark
        delete update.isInterrupted;
        return update;
      });
      touched = true;
      appliedCount++;
      pending.splice(p, 1);
    }
    if (touched) next[i] = { ...msg, content };
  }
  return { messages: appliedCount > 0 ? next : messages, appliedCount };
}

/**
 * Apply the tool execution lifecycle: mark still-unresolved tools
 * `isInterrupted` once their turn has ended, so a tool whose `tool_result`
 * never arrived doesn't render as "running" forever.
 *
 * Two separate mechanisms — do NOT conflate them (this was a recurring source
 * of confusion):
 * - Tool COMPLETION is by `tool_use_id` pairing: normalizeChatStream fills
 *   `custom.result` / `custom.tailResult` when the matching result arrives.
 *   A tool with a result is complete regardless of any turn boundary.
 * - Tool INTERRUPTION timing is by turn-end: a tool still missing its result
 *   when the turn ends is marked `isInterrupted`. The turn-end signal is the
 *   `result` message's position (captured in `turnEndBoundaries`); a tool at
 *   render index `i < lastBoundary` belongs to a turn that already ended.
 *
 * So tool↔result association is by id, NOT by turn-end; turn-end only decides
 * WHEN an unresolved tool is considered interrupted.
 *
 * `result` is stdout-only (never persisted to JSONL — see docs/research/
 * claude-cli-stream-protocol.md), so resumed history has no turn-end markers.
 * On resume every still-unresolved tool is therefore marked interrupted
 * unconditionally via `opts.isResume` — matching the invariant that a resumed
 * CLI is a fresh process whose prior pending tools will never receive results.
 * Tool status derives ONLY from these server-side CLI signals — never from
 * client socket state. (The running indicator shares this same resume
 * invariant in `computeRunningCount`, but via live+instantaneous segment
 * scope rather than isResume directly.)
 *
 * `turnEndBoundaries` are render-list indices captured by renderChatStream
 * at each `turn-end` item (= messages.length at that point).
 *
 * Returns `{ messages: prev, changed: false }` when nothing was marked
 * (no-alloc pass to avoid needless re-render).
 */
export function applyToolLifecycle(
  messages: ThreadMessageLike[],
  turnEndBoundaries: number[],
  opts: { isResume: boolean },
): { messages: ThreadMessageLike[]; changed: boolean } {
  if (turnEndBoundaries.length === 0 && !opts.isResume) {
    return { messages, changed: false };
  }
  const lastBoundary =
    turnEndBoundaries.length > 0 ? turnEndBoundaries[turnEndBoundaries.length - 1] : -1;
  const turnEndedAt = (i: number) => opts.isResume || i < lastBoundary;

  let changed = false;
  const next = messages.map((msg, i) => {
    const custom = msg.metadata?.custom as Record<string, unknown> | undefined;
    // Standalone tool-card system message
    if (msg.role === "system" && custom?.systemMessageType === "tool-card") {
      if (custom.result != null || custom.isError === true || custom.isInterrupted === true)
        return msg;
      // Don't interrupt a tool awaiting a permission control_request.
      if (custom.controlRequestId) return msg;
      if (!turnEndedAt(i)) return msg;
      changed = true;
      return {
        ...msg,
        metadata: { custom: { ...custom, isInterrupted: true } },
      };
    }
    // Agent container (subagent tool): resolved when its tail result arrives.
    if (msg.role === "system" && custom?.systemMessageType === "agent-container") {
      // Async Agent (background) may outlive the turn — turn-end does NOT
      // interrupt it. Only resume (fresh CLI process) abandons pending runs.
      const asyncAgent = custom.asyncAgent as AsyncAgentState | undefined;
      if (asyncAgent) {
        if (asyncAgent.status !== "running") return msg;
        if (custom.isInterrupted === true) return msg;
        if (!opts.isResume) return msg;
        changed = true;
        return {
          ...msg,
          metadata: { custom: { ...custom, isInterrupted: true } },
        };
      }
      if (custom.tailResult != null || custom.tailIsError === true || custom.isInterrupted === true)
        return msg;
      if (!turnEndedAt(i)) return msg;
      changed = true;
      return {
        ...msg,
        metadata: { custom: { ...custom, isInterrupted: true } },
      };
    }
    // Legacy: tool-call content parts inside assistant bubbles
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      let partChanged = false;
      const content = msg.content.map((part: unknown): unknown => {
        const p = part as Record<string, unknown>;
        if (p.type !== "tool-call") return part;
        if ("result" in p) return part;
        if (p.isError === true || p.isInterrupted === true) return part;
        if (p.controlRequestId) return part;
        if (!turnEndedAt(i)) return part;
        partChanged = true;
        return { ...p, isInterrupted: true };
      });
      if (!partChanged) return msg;
      changed = true;
      return { ...msg, content };
    }
    return msg;
  }) as ThreadMessageLike[];
  return { messages: changed ? next : messages, changed };
}

// Map the CLI's terminal_reason (authoritative turn-termination signal) to a
// display tone for the turn-end footer. When terminal_reason is unset (local
// slash command, or external budget/retry interrupt between yields) fall back
// to the coarse result subtype, then null — the footer still shows stats, just
// without a status word. terminal_reason enum confirmed from CLI v2.1.160.
export function mapTurnStatusTone(
  terminalReason?: string | null,
  subtype?: string | null,
): TurnStatusTone | null {
  switch (terminalReason ?? undefined) {
    case "completed":
      return "completed";
    case "aborted_streaming":
    case "aborted_tools":
      return "interrupted";
    case "max_turns":
      return "maxTurns";
    case "model_error":
    case "image_error":
    case "prompt_too_long":
      return "error";
    case "blocking_limit":
    case "rapid_refill_breaker":
      return "rateLimited";
    case "stop_hook_prevented":
    case "hook_stopped":
      return "hookStopped";
    case "tool_deferred":
      return "toolDeferred";
  }
  switch (subtype ?? undefined) {
    case "interrupted":
      return "interrupted";
    case "error":
    case "error_max_turns":
    case "error_during_execution":
      return "error";
    case "success":
      return "completed";
    default:
      return null;
  }
}

type RawByUuid = Map<string, SessionStreamServerMessage>;

function findBubbleForRawUuid(
  messages: ThreadMessageLike[],
  uuid: string,
): ThreadMessageLike | null {
  for (const m of messages) {
    const custom = m.metadata?.custom as Record<string, unknown> | undefined;
    if (!custom) continue;
    const sourceUuids = custom.sourceUuids as string[] | undefined;
    if (sourceUuids?.includes(uuid)) return m;
    const raw = custom._raw as Record<string, unknown> | undefined;
    if (raw?.uuid === uuid) return m;
  }
  return null;
}

function resolveErrorAnchor(
  errorMsg: SessionStreamServerMessage,
  messages: ThreadMessageLike[],
  rawByUuid: RawByUuid,
): { bubble: ThreadMessageLike; resolution: ApiErrorAttachment["resolution"] } | null {
  const parentUuid = getMsgParentUuid(errorMsg);
  if (!parentUuid) return null;

  const direct = findBubbleForRawUuid(messages, parentUuid);
  if (direct) return { bubble: direct, resolution: "direct-parent" };

  const parentRaw = rawByUuid.get(parentUuid);
  if (!parentRaw) return null;

  const toolResultIds = getMsgToolResultIds(parentRaw);
  if (toolResultIds.length > 0) {
    for (const m of messages) {
      if (m.role !== "assistant") continue;
      if (toolResultIds.some((tid) => threadMessageHasToolCallId(m, tid))) {
        return { bubble: m, resolution: "tool-result-parent" };
      }
    }
  }

  let ancestor = parentRaw;
  for (let i = 0; i < 10; i++) {
    const ancestorParentUuid = getMsgParentUuid(ancestor);
    if (!ancestorParentUuid) break;
    const ancestorBubble = findBubbleForRawUuid(messages, ancestorParentUuid);
    if (ancestorBubble) return { bubble: ancestorBubble, resolution: "ancestor" };
    const next = rawByUuid.get(ancestorParentUuid);
    if (!next) break;
    ancestor = next;
  }

  return null;
}

function makeApiErrorAttachment(
  msg: SessionStreamServerMessage,
  resolution: ApiErrorAttachment["resolution"],
): ApiErrorAttachment {
  const rawErr = (msg as Record<string, unknown>).error;
  // system.api_error carries error as an object { message, formatted, … }.
  // Use .message as the short label; .formatted as the full detail (in text).
  // isExternalApiErrorMessage carries it as a plain string.
  let errLabel: string | undefined;
  if (typeof rawErr === "string") errLabel = rawErr;
  else if (typeof rawErr === "object" && rawErr !== null) {
    const e = rawErr as { message?: string; formatted?: string };
    errLabel = e.message ?? e.formatted ?? undefined;
  }
  return {
    uuid: getMsgUuid(msg) ?? undefined,
    parentUuid: getMsgParentUuid(msg) ?? undefined,
    error: errLabel,
    text: extractApiErrorText(msg),
    raw: msg,
    resolution,
  };
}

/** Add sourceUuids / _rawMessages metadata to a newly created bubble. */
export function enrichBubbleMetadata(bubble: ThreadMessageLike): ThreadMessageLike {
  const custom = (bubble.metadata?.custom ?? {}) as Record<string, unknown>;
  const raw = custom._raw as SessionStreamServerMessage | undefined;
  if (!raw) {
    if (!bubble.metadata?.custom) {
      return { ...bubble, metadata: { custom: { sourceUuids: [], _rawMessages: [] } } };
    }
    return bubble;
  }
  const uuid = getMsgUuid(raw);
  const existingSources = (custom.sourceUuids as string[]) ?? [];
  const existingRawMessages = (custom._rawMessages as SessionStreamServerMessage[]) ?? [];
  return {
    ...bubble,
    metadata: {
      custom: {
        ...custom,
        sourceUuids: [...existingSources, ...(uuid ? [uuid] : [])],
        _rawMessages: [...existingRawMessages, raw],
      },
    },
  };
}

/** Attach an API error to a bubble (returns new bubble, does not mutate). */
export function attachErrorToBubble(
  bubble: ThreadMessageLike,
  attachment: ApiErrorAttachment,
): ThreadMessageLike {
  const custom = { ...bubble.metadata?.custom } as Record<string, unknown>;
  const existing =
    (custom._rawMessages as SessionStreamServerMessage[]) ??
    (custom._raw ? [custom._raw as SessionStreamServerMessage] : []);
  const existingSources = (custom.sourceUuids as string[]) ?? [];
  return {
    ...bubble,
    metadata: {
      custom: {
        ...custom,
        apiErrors: [...((custom.apiErrors as ApiErrorAttachment[]) ?? []), attachment],
        _rawMessages: [...existing, attachment.raw],
        sourceUuids: [...existingSources, ...(attachment.uuid ? [attachment.uuid] : [])],
      },
    },
  };
}

export function attachApiErrorToMessages(
  messages: ThreadMessageLike[],
  errorMsg: SessionStreamServerMessage,
  rawByUuid: RawByUuid,
): { messages: ThreadMessageLike[]; attached: boolean } {
  const anchor = resolveErrorAnchor(errorMsg, messages, rawByUuid);
  if (!anchor) return { messages, attached: false };

  const attachment = makeApiErrorAttachment(errorMsg, anchor.resolution);
  return {
    messages: messages.map((m) => (m === anchor.bubble ? attachErrorToBubble(m, attachment) : m)),
    attached: true,
  };
}

// ── Synthetic Body Attachment ───────────────────────────────────────

function extractSyntheticBody(msg: SessionStreamServerMessage): string {
  const content = (msg as Record<string, unknown>).message as
    | { content?: Array<{ type?: string; text?: string }> }
    | undefined;
  if (Array.isArray(content?.content)) {
    return content.content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text!)
      .join("\n");
  }
  // Fallback: stringify the whole message for non-standard shapes.
  return JSON.stringify(msg).slice(0, 2000);
}

// ── /model echo parsers ─────────────────────────────────────────────

// CLI 原生 alias 1M-context 后缀（opus[1m] / sonnet[1m] / opusplan[1m]）。
// 复用于 isOpusplanBase + 路由层 modelDisplayLabel/resolveDisplayModelId 的后缀剥离，
// 避免散写魔数 -4。
export const MODEL_1M_SUFFIX = "[1m]";

const MODEL_SET_RE = /^Set model to\s+(\S+)/m;

// /model echo → display text. query → "Current model:" tail; set → alias.
export function extractModelEchoLabel(body: string | undefined): string | undefined {
  if (!body) return undefined;
  const q = body.match(/^Current model:\s*(.+)$/m);
  if (q) return q[1].trim();
  const s = body.match(MODEL_SET_RE);
  if (s) return s[1].trim();
  return undefined;
}

// typed `/model X` set echo → alias X (setCurrentModel). Non-set → undefined.
export function parseModelSetAlias(body: string | undefined): string | undefined {
  if (!body) return undefined;
  const s = body.match(MODEL_SET_RE);
  return s ? s[1].trim() : undefined;
}

// alias → base is "opusplan" (strip [1m] suffix if present).
export function isOpusplanBase(alias: string | undefined): boolean {
  if (!alias) return false;
  return (
    (alias.endsWith(MODEL_1M_SUFFIX) ? alias.slice(0, -MODEL_1M_SUFFIX.length) : alias) ===
    "opusplan"
  );
}

// CLI emits "AbortError: Compaction canceled." when a compaction is aborted
// (user stop or upstream abort). Live form: assistant {model:"<synthetic>"}
// echo. Replay form: system local_command <local-command-stderr>…</…>. The
// merge pass folds either into the /compact echo as one command-output card,
// which duplicates the CompactIndicator abort feedback — normalizeChatStream
// drops such cards so the abort surfaces only via the compact lifecycle UI.
const COMPACT_ABORT_MARKER = "Compaction canceled";
function isCompactAbortRaw(msg: SessionStreamServerMessage): boolean {
  if (msg.type === "assistant" && isSyntheticAssistantMessage(msg)) {
    const body = extractSyntheticBody(msg);
    return typeof body === "string" && body.includes(COMPACT_ABORT_MARKER);
  }
  if (msg.type === "system" && (msg as { subtype?: string }).subtype === "local_command") {
    const content = (msg as { content?: string }).content;
    return typeof content === "string" && content.includes(COMPACT_ABORT_MARKER);
  }
  return false;
}

export function drainPendingErrors(
  messages: ThreadMessageLike[],
  pending: SessionStreamServerMessage[],
  rawByUuid: RawByUuid,
): { messages: ThreadMessageLike[]; remaining: SessionStreamServerMessage[] } {
  const remaining: SessionStreamServerMessage[] = [];
  let current = messages;
  for (const errorMsg of pending) {
    const result = attachApiErrorToMessages(current, errorMsg, rawByUuid);
    if (result.attached) {
      current = result.messages;
    } else {
      remaining.push(errorMsg);
    }
  }
  return { messages: current, remaining };
}

/** Build a thin horizontal divider marking the history/live batch boundary. */
export function makeBoundaryDivider(): ThreadMessageLike {
  return {
    role: "system",
    content: [{ type: "text", text: "" }],
    metadata: { custom: { systemMessageType: "batch-boundary" } },
  };
}

// ── messageToThreadLike ──────────────────────────────────────────────
// Simple mapping: one raw message → one ThreadMessageLike bubble.
// Does NOT do grouping, tool matching, dedup, or filtering.
// Kept intentionally simple — complex rendering logic belongs in
// future sub-handlers.

export function messageToThreadLike(msg: SessionStreamServerMessage): ThreadMessageLike | null {
  if (
    msg.type === "mode" ||
    msg.type === "permission-mode" ||
    msg.type === "ai-title" ||
    msg.type === "agent-name" ||
    msg.type === "queue-operation" ||
    msg.type === "queue_state" ||
    msg.type === "queue_held" ||
    msg.type === "last-prompt" ||
    msg.type === "session_init" ||
    msg.type === "history_start" ||
    msg.type === "history_end" ||
    msg.type === "live_start" ||
    msg.type === "live_end" ||
    msg.type === "ended" ||
    // CLI 2.1.325+ 请求审计日志（回放已过滤；同上防御纵深不落 debug 气泡）。
    msg.type === "api-request" ||
    msg.type === "api-request-shape" ||
    msg.type === "api-request-blob" ||
    // 工具使用累计快照（遥测行，atis-latch 同族）。
    msg.type === "tools-used"
  ) {
    return null;
  }
  const raw = JSON.stringify(msg, null, 2);
  const meta = { custom: { _raw: msg } };
  const subtype = (msg as Record<string, unknown>).subtype as string | undefined;
  const uuid = (msg as Record<string, unknown>).uuid as string | undefined;
  const summary = [msg.type, subtype, uuid ? `#${(uuid as string).slice(0, 8)}` : undefined]
    .filter(Boolean)
    .join(" · ");
  if (msg.type === "assistant") {
    return { role: "assistant", content: [{ type: "text", text: raw }], metadata: meta };
  }
  if (msg.type === "user") {
    return { role: "user", content: raw, metadata: meta };
  }
  if (msg.type === "file-history-snapshot") {
    const count = Object.keys(msg.snapshot?.trackedFileBackups ?? {}).length;
    const text = `文件历史快照 · ${count} 个文件`;
    return { role: "system", content: [{ type: "text", text }], metadata: meta };
  }
  return { role: "system", content: [{ type: "text", text: summary }], metadata: meta };
}

// ── ChatStream domain model ──────────────────────────────────────────
// Two pure layers over rawMessages:
//   1. normalizeChatStream — state/association only (merging, tool_result /
//      skill-body / api_error attachment, assistant accumulation by message.id).
//      Outputs ChatStreamItem[]. NEVER touches ThreadMessageLike, NEVER formats
//      divider text, NEVER decides bubbles.
//   2. renderChatStream     — render only. Maps each ChatStreamItem to its
//      ThreadMessageLike bubble. ALL render decisions live here, including the
//      "draw batch divider only when a visible neighbor exists" rule.
// Both are pure functions; the hook wires them with useMemo.

/** 异步 Agent（Claude CLI `Agent` 后台启动）的生命周期状态。 */
export type AsyncAgentState = {
  /** CLI task_id（= 启动回执 tool_use_result.agentId），用于 task_updated / task_status 关联。 */
  taskId?: string;
  status: "running" | "completed" | "failed";
  error?: string;
  /** 完成报告（task_notification.handback_report.text / summary），作为 Agent 的 tail 内容。 */
  content?: string;
  usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number };
};

export type NormalizedPart =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | {
      type: "tool-call";
      toolName: string;
      toolCallId: string;
      args: Record<string, unknown>;
      argsText: string;
      result?: string;
      /** tool_result content 内的 image block（base64 → dataUrl），tool 卡片缩略图渲染。 */
      resultImages?: ExtractedImage[];
      isError?: boolean;
      isInterrupted?: boolean;
      skillContent?: string;
      // Agent container: uuids of child messages (subagent output stream)
      // that render inside this tool-call's body. hasAgentBody is derived
      // (= bodyChildUuids non-empty) — drives head-body-tail rendering.
      bodyChildUuids?: string[];
      hasAgentBody?: boolean;
      controlRequestId?: string;
      structuredResult?: unknown;
      rawSnapshots?: SessionStreamServerMessage[];
      // 异步 Agent：启动回执（isAsync/async_launched）不是完成态；终态由
      // task_updated / task_notification / attachment task_status 驱动。
      asyncAgent?: AsyncAgentState;
      progress?: {
        subagentType?: string;
        description: string;
        lastToolName?: string;
        usage: { total_tokens: number; tool_uses: number; duration_ms: number };
      };
      // tool_progress{heartbeat}: 运行中工具的已耗时秒数（CLI 每 30s 心跳覆盖
      // 更新，按 parent_tool_use_id 关联；tool_use_id 是合成 id 不参与匹配）。
      // 仅 running 态渲染（completed 后旧值残留无意义），独立于 subagent 的
      // progress 形状，两种信号不打架。
      heartbeatElapsedSeconds?: number;
      // system{permission_denied}: classifier/permission auto-deny of this tool
      // call. Violet banner; coexists with isError result (red), not interchangeable.
      permissionDenied?: { reasonType?: string; reason?: string };
      // system{background_tasks_changed}: Bash run_in_background 后台命令运行态。
      // taskId === tool_use_result.backgroundTaskId 关联到本 tool-call；active =
      // taskId 在最新 tasks 全量快照里（后台运行中）。注入 Bash tool-card 后台行。
      backgroundTask?: {
        taskId: string;
        taskType?: string;
        description?: string;
        active: boolean;
      };
    };

// Per-turn statistics lifted from the `result` message. All fields optional —
// Pass 1 only carries raw values extracted from the wire; render/word decisions
// (terminal_reason → status tone) happen in Pass 2 / the component.
export type TurnStats = {
  terminalReason?: string;
  subtype?: string;
  numTurns?: number;
  totalCostUsd?: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
};

// Display tones terminal_reason collapses into (finer than subtype, coarser
// than the raw 12-value enum). Used by mapTurnStatusTone + the footer.
export type TurnStatusTone =
  | "completed"
  | "interrupted"
  | "maxTurns"
  | "error"
  | "rateLimited"
  | "hookStopped"
  | "toolDeferred";

export type ChatStreamItem =
  | {
      kind: "assistant";
      messageId: string;
      parts: NormalizedPart[];
      estimatedTokens?: number;
      apiErrors: SessionStreamServerMessage[];
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
      // When non-null, this assistant item belongs to an Agent subagent's body
      // (its messages carried parent_tool_use_id pointing at this Agent tool_use).
      // Used only for body-aware message.id merging; render association goes via
      // the Agent part's bodyChildUuids -> bodyIndices.
      bodyParentToolUseId?: string | null;
    }
  | {
      kind: "user-prompt";
      text: string;
      // 发图批：随消息内联的图片块（stream-json base64 → dataUrl），实时 echo 与 JSONL
      // 回放同管道携带；渲染映射层转 image parts。无图消息不带该字段（现状零变化）。
      images?: ExtractedImage[];
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // One compact_boundary + its trailing compaction messages (isCompactSummary
      // user message + in-window attachments + isMeta/isSynthetic noise), merged
      // by position during normalize. Renders as a single default-collapsed
      // CompactBlock. Carries raw values only — localization is the component's
      // job (never hardcode user-facing text here).
      kind: "compact-block";
      trigger: "manual" | "auto" | "micro";
      preTokens?: number;
      postTokens?: number;
      durationMs?: number;
      messagesSummarized?: number;
      summaryText?: string;
      attachments: Array<{ subtype: string; raw: Record<string, unknown> }>;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      kind: "result-error";
      text: string;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // hook_started + hook_response pair, matched by hook_id during normalize
      // (started emits a running item; response mutates it to complete/error).
      // Renders as a single default-collapsed HookCard.
      kind: "hook-event";
      hookName: string;
      hookEvent?: string;
      output?: string;
      stderr?: string;
      exitCode?: number;
      outcome?: string;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | { kind: "batch-boundary" }
  | {
      kind: "attachment";
      bubble: ThreadMessageLike;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      kind: "mode-change";
      mode: string;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // system{vcs_state_changed}: agent 在会话内执行了 git 操作（commit/push/
      // merge/rebase，kind 为开放枚举未知值原样显示）。Live-only 信号（CLI 不写
      // JSONL，刷新后消失）——渲染为居中分隔线轻量行（VcsChangeNotice）；Git
      // 面板数据刷新由 applyMessageScalarState → invalidateQueries 负责。
      kind: "vcs-change";
      vcsKind: string;
      branch?: string;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // system{informational}: CLI 运营公告（CLI 2.1.299+，JSONL 落盘，如 auto-mode
      // 计费政策变更通知）。渲染为 warning 色轻量提示块（InformationalNotice）；
      // 未收录前落 fallback 杂音原始气泡（真机用户可见的「原始气泡」即此帧）。
      kind: "informational";
      text: string;
      level?: string;
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // Gen UI 生成页（M1.b）：assistant 文本行的 `::gen-ui{...}` 标记投影出的卡片。
      // 标记行从文本中剥离（完整才投影；流式中不完整 → 行文本不显示、暂不投影，
      // 下一轮全量重算自然收敛）；解析失败（完整但非法 JSON）→ 保留原行文本不静默吞。
      // live/replay 同函数零分支（单一管道）。
      kind: "gen-ui-widget";
      /** 生成页路径（相对项目根，必须落在 .agents-remote/gen-ui/ 内）。 */
      path: string;
      title?: string;
      /** 宽模式预留字段：当前渲染层未消费（卡片恒撑满消息列宽）。保留解析以备
       *  后续宽幅/侧栏承载形态。 */
      mode?: "wide";
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // CLI slash-command / bash echo feedback rendered as a command card
      // (Dialog popup). Aggregates the command-input tags (<command-name>,
      // <command-message>, <command-args>, <bash-input>) and the command-output
      // tags (<local-command-stdout>/<local-command-stderr>, <bash-stdout>/
      // <bash-stderr>). Adjacent input+output messages for one command are
      // merged into a single item by the post-walk merge pass. The isMeta
      // <local-command-caveat> is dropped upstream (it addresses the model,
      // not the user).
      kind: "command-output";
      commandName?: string;
      args?: string;
      stdout?: string;
      stderr?: string;
      input?: string;
      sourceType: "local-command" | "bash";
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // /model slash-command rendered as a lightweight inline notice (like
      // ModeChangeNotice) instead of the heavy CommandOutputCard. Converted
      // from command-output{commandName:"model"} by Pass E.
      kind: "model-change";
      echoLabel?: string;
      sourceType: "local-command";
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // Compact-abort: a compaction was stopped (user interrupt or upstream
      // error) and the CLI emitted "AbortError: Compaction canceled." — as a
      // live assistant <synthetic> echo (source "live") or a replay
      // system/local_command stderr (source "replay"). Both fold into this
      // single banner item, suppressing the /compact echo, so live and replay
      // render the same banner. The reason (manual/system) is resolved at
      // render time from lastAbortReason (live) or marked unknown (replay).
      kind: "compact-abort";
      source: "live" | "replay";
      sourceUuids: string[];
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | {
      // Turn-end marker: emitted for every `result` message (success /
      // interrupted / error). Renders no bubble — only records a turn
      // boundary so applyToolLifecycle can mark unresolved tools interrupted.
      // turnStats carries the per-turn cost/token/duration/terminal_reason
      // lifted from the result message (Pass 2 stamps it onto the turn's last
      // assistant bubble for the TurnStatsFooter).
      kind: "turn-end";
      subtype?: string;
      turnStats?: TurnStats;
      _rawSnapshots: SessionStreamServerMessage[];
    }
  | { kind: "fallback"; ui: ThreadMessageLike };

// ── Gen UI 标记解析（M1.b，ZCode ::visualize 同构）────────────────────

/** 标记前缀。assistant 文本一行 `::gen-ui{"path":...,"title":...,"mode":"wide"?}`。 */
export const GEN_UI_MARKER = "::gen-ui";

/** 标记载荷形状（服务端 gen-ui 相对路径约定同 api 侧 isGenUiRelativePath）。 */
export type GenUiMarkerPayload = {
  path: string;
  title?: string;
  mode?: "wide";
};

/** 解析单条标记行：`::gen-ui{...}` JSON 载荷。返回 null = 该行不是完整合法标记
 *  （非标记 / 流式中不完整 / JSON 非法——调用方按「保留原行」处理，不静默吞）。 */
export const parseGenUiMarkerLine = (line: string): GenUiMarkerPayload | null => {
  const trimmed = line.trim();
  if (!trimmed.startsWith(GEN_UI_MARKER)) return null;
  const payload = trimmed.slice(GEN_UI_MARKER.length).trim();
  if (!payload.startsWith("{") || !payload.endsWith("}")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { path, title, mode } = parsed as Record<string, unknown>;
  // path 守卫:必须落在 .agents-remote/gen-ui/ 内(web 侧镜像 api isGenUiRelativePath)。
  if (typeof path !== "string" || !path.startsWith(".agents-remote/gen-ui/")) {
    return null;
  }
  if (path.includes("\0") || isAbsoluteWeb(path)) return null;
  if (title !== undefined && typeof title !== "string") return null;
  if (mode !== undefined && mode !== "wide") return null;
  return {
    path,
    ...(typeof title === "string" && title.length > 0 ? { title } : {}),
    ...(mode === "wide" ? { mode } : {}),
  };
};

const isAbsoluteWeb = (p: string) =>
  p.startsWith("/") || p.startsWith("\\\\") || /^[A-Za-z]:/.test(p);

/**
 * 把 assistant text 按行扫描成 (保留文本段 | gen-ui 标记) 序列。语义:
 * - 行首完整合法标记 → 产出 marker,该行从文本剥离;
 * - 行首标记但载荷不完整/非法 JSON → **保留原行**(用户看得到 agent 的坏标记,
 *   不静默吞内容;流式中「半截 JSON」行会被误保留,下一轮全量重算收敛后消失);
 * - 非标记行原样保留。
 * 保留段合并回 text 保留原始换行结构。无标记时返回 null(调用方零成本快速路径)。
 */
export const scanGenUiMarkers = (
  text: string,
): { text: string; markers: GenUiMarkerPayload[] } | null => {
  if (!text.includes(GEN_UI_MARKER)) return null;
  const lines = text.split("\n");
  const kept: string[] = [];
  const markers: GenUiMarkerPayload[] = [];
  let changed = false;
  for (const line of lines) {
    if (line.trimStart().startsWith(GEN_UI_MARKER)) {
      const payload = parseGenUiMarkerLine(line);
      if (payload) {
        markers.push(payload);
        changed = true;
        continue;
      }
      // 不完整/非法:保留原行(流式中半截行下一轮收敛;完整非法让用户看到)。
      kept.push(line);
      continue;
    }
    kept.push(line);
  }
  if (!changed) return null;
  return { text: kept.join("\n"), markers };
};

// ── Gen UI 回流块剥离（user 文本投影）────────────────────────────────

/**
 * user 文本投影前剥离 `<gen-ui-context>` 回流块：api 在 WS/REST 注入路径把块追加
 * 进写 CLI stdin 的 user 帧（JSONL 由 CLI 记录 forwarded 版本 → 回放带块；live echo
 * 用原始 parsed 不含块）。剥掉让两端显示一致——数据完整保留（JSONL 是唯一权威），
 * 渲染层过滤。
 */
export const stripGenUiContextBlock = (text: string): string => {
  if (!text.includes("<gen-ui-context>")) return text;
  return text.replace(/<gen-ui-context>[\s\S]*?<\/gen-ui-context>/, "").replace(/\s+$/, "");
};

// Tool names that spawn a subagent and stream child messages via
// parent_tool_use_id. Only these tool-calls get head-body-tail rendering;
// skill bodies still fold into skillContent.
const AGENT_TOOL_NAMES = new Set(["Agent", "agent", "Task", "task"]);

/**
 * User messages that are CLI command artifacts (not real user input) and should
 * be dropped as noise by an open compact window so the window stays open for
 * the trailing attachments. Only invoked while a compact window is open, so it
 * never affects real user prompts.
 *
 * Two shapes:
 * - isMeta/isSynthetic: caveats, hook echoes (CLI already flags these).
 * - Manual `/compact` text command: the CLI emits a `<command-name>` echo and a
 *   `<local-command-stdout>` reply WITHOUT isMeta, so content-shape detection is
 *   required. Auto/programmatic compaction never emits these, which is why a
 *   manual compact used to break attachment merging while auto didn't.
 */
export function isCompactWindowUserNoise(msg: SessionStreamServerMessage): boolean {
  if (msg.type !== "user") return false;
  const meta = msg as Record<string, unknown>;
  if (meta.isMeta === true || meta.isSynthetic === true) return true;
  const content = (meta.message as { content?: unknown } | undefined)?.content;
  if (typeof content !== "string") return false;
  return (
    content.startsWith("<command-name>") ||
    content.startsWith("<local-command-stdout>") ||
    content.startsWith("<local-command-caveat>")
  );
}

/**
 * Layer 1 — state. Walks rawMessages once, performs all merging /
 * association / folding, emits a domain model (ChatStreamItem[]).
 *
 * Pure: no ThreadMessageLike output, no divider text formatting, no bubble
 * decisions. Association is self-contained here (works over NormalizedPart[] /
 * ChatStreamItem[]), reusing only the pure extraction helpers.
 */
export function normalizeChatStream(rawMessages: SessionStreamServerMessage[]): ChatStreamItem[] {
  const items: ChatStreamItem[] = [];

  const lastAssistant = (): Extract<ChatStreamItem, { kind: "assistant" }> | null =>
    items.length > 0 && items[items.length - 1].kind === "assistant"
      ? (items[items.length - 1] as Extract<ChatStreamItem, { kind: "assistant" }>)
      : null;

  const pushAssistant = (
    messageId: string,
    sourceUuids: string[],
    rawSnapshots: SessionStreamServerMessage[],
  ): Extract<ChatStreamItem, { kind: "assistant" }> => {
    const item: Extract<ChatStreamItem, { kind: "assistant" }> = {
      kind: "assistant",
      messageId,
      parts: [],
      apiErrors: [],
      bodyParentToolUseId: null,
      sourceUuids,
      _rawSnapshots: rawSnapshots,
    };
    items.push(item);
    drainPendingApiErrors();
    return item;
  };

  // Push a raw message into the matching tool-call part's per-part snapshot
  // array so the debug panel shows exactly the messages that compose this
  // tool-card's rendering.
  const pushPartRaw = (toolUseId: string, msg: SessionStreamServerMessage) => {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind !== "assistant") continue;
      for (const part of item.parts) {
        if (part.type === "tool-call" && part.toolCallId === toolUseId) {
          if (!part.rawSnapshots) part.rawSnapshots = [];
          if (!part.rawSnapshots.includes(msg)) part.rawSnapshots.push(msg);
          return;
        }
      }
    }
  };

  let pendingEstimatedTokens: number | null = null;
  // Most-recent tool_use_id seen via tool_result — fallback anchor for
  // synthetic / meta skill bodies that carry no sourceToolUseID.
  let lastToolUseId: string | null = null;
  // backgroundTaskId → tool_use_id：Bash run_in_background 的 tool_result 带
  // backgroundTaskId，而 system.background_tasks_changed 只带 task_id（= backgroundTaskId）
  // 不带 tool_use_id。在此单遍建映射，收到 background_tasks_changed 时反查注入 tool-call part。
  const bgTaskByToolUseId = new Map<string, string>();
  // asyncTaskId → tool_use_id：异步 Agent 的 task_updated / attachment task_status
  // 只带 task_id（= 启动回执 agentId），而 Agent tool-call 以 tool_use_id 为键。
  const asyncTaskToToolUseId = new Map<string, string>();
  // asyncAgent 只在启动回执分支创建一次，记下它所在的 assistant item——终态/进度
  // 更新只在该 item 内查 part，避免长会话每条 lifecycle 事件全量扫 items。
  // 不缓存 part 下标：同 message.id 的流式合并会 push/splice parts，下标会漂移。
  const asyncAgentItems = new Map<string, Extract<ChatStreamItem, { kind: "assistant" }>>();
  const findAsyncPartIndex = (
    item: Extract<ChatStreamItem, { kind: "assistant" }>,
    toolUseId: string,
  ): number =>
    item.parts.findIndex(
      (p) => p.type === "tool-call" && p.toolCallId === toolUseId && p.asyncAgent !== undefined,
    );
  const updateAsyncAgent = (
    toolUseId: string | undefined,
    updater: (prev: AsyncAgentState) => AsyncAgentState,
  ): boolean => {
    if (!toolUseId) return false;
    const item = asyncAgentItems.get(toolUseId);
    if (!item) return false;
    const partIdx = findAsyncPartIndex(item, toolUseId);
    if (partIdx < 0) return false;
    const part = item.parts[partIdx];
    if (!part || part.type !== "tool-call" || !part.asyncAgent) return false;
    const next = updater(part.asyncAgent);
    if (next === part.asyncAgent) return false;
    item.parts = item.parts.map((p, j) => (j === partIdx ? { ...part, asyncAgent: next } : p));
    return true;
  };
  const resolveAsyncToolUseId = (taskId?: string, toolUseId?: string): string | undefined => {
    if (typeof toolUseId === "string" && toolUseId) return toolUseId;
    return typeof taskId === "string" && taskId ? asyncTaskToToolUseId.get(taskId) : undefined;
  };
  // api_error messages whose parent isn't emitted yet; resolved lazily.
  const pendingApiErrors: SessionStreamServerMessage[] = [];
  // Slash-command names awaiting their synthetic response, in send order.
  // The CLI filters the user command-input message from stream-json stdout
  // (only assistant {model:"<synthetic>"} + result come back), so the command
  // name can't be recovered from the wire — it's recovered positionally:
  // each "/" user prompt enqueues its ITEM INDEX, each synthetic assistant
  // dequeues (FIFO) and rewrites that user-prompt item in place into a
  // command-output card (form E: live slash commands merge into one card). If
  // no synthetic arrives, the user-prompt stays rendered (fallback — echo kept).
  const pendingSlashItemIdx: number[] = [];
  // hook_started → hook_response pairing by hook_id. started emits a running
  // hook-event item immediately; response mutates the same item (object ref).
  const pendingHooks = new Map<string, Extract<ChatStreamItem, { kind: "hook-event" }>>();

  // Compact window: opened at a compact/microcompact_boundary, absorbs the
  // boundary's trailing compaction messages (isCompactSummary user message +
  // in-window attachments + isMeta/isSynthetic noise) into one compact-block.
  // Closed (flushed) at the next real content message — see the absorption
  // block at the top of the walk loop. Mirrors the pendingEstimatedTokens /
  // pendingApiErrors forward-scan accumulator pattern.
  let compactWindow: {
    trigger: "manual" | "auto" | "micro";
    preTokens?: number;
    postTokens?: number;
    durationMs?: number;
    messagesSummarized?: number;
    summaryText?: string;
    attachments: Array<{ subtype: string; raw: Record<string, unknown> }>;
    sourceUuids: string[];
    _rawSnapshots: SessionStreamServerMessage[];
  } | null = null;
  const flushCompactWindow = () => {
    if (!compactWindow) return;
    const w = compactWindow;
    items.push({
      kind: "compact-block",
      trigger: w.trigger,
      preTokens: w.preTokens,
      postTokens: w.postTokens,
      durationMs: w.durationMs,
      messagesSummarized: w.messagesSummarized,
      summaryText: w.summaryText,
      attachments: w.attachments,
      sourceUuids: w.sourceUuids,
      _rawSnapshots: w._rawSnapshots,
    });
    compactWindow = null;
  };

  // Pre-scan: identify Agent tool_use ids. Only Agent tool-calls get the
  // head-body-tail container; their child messages (parent_tool_use_id) are
  // kept as standalone items instead of folded into skillContent.
  const agentToolUseIds = new Set<string>();
  for (const msg of rawMessages) {
    if (msg?.type !== "assistant") continue;
    const content =
      (msg as unknown as { message?: { content?: Array<Record<string, unknown>> } }).message
        ?.content ?? [];
    for (const block of content) {
      if (
        block.type === "tool_use" &&
        typeof block.name === "string" &&
        AGENT_TOOL_NAMES.has(block.name)
      ) {
        const id = block.id as string | undefined;
        if (id) agentToolUseIds.add(id);
      }
    }
  }

  // Record a child message uuid onto its parent Agent tool-call part so the
  // renderer can collect bodyIndices.
  const pushBodyChild = (toolUseId: string, uuid: string) => {
    if (!toolUseId || !uuid) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind !== "assistant") continue;
      for (const part of item.parts) {
        if (part.type === "tool-call" && part.toolCallId === toolUseId) {
          if (!part.bodyChildUuids) part.bodyChildUuids = [];
          if (!part.bodyChildUuids.includes(uuid)) part.bodyChildUuids.push(uuid);
          return;
        }
      }
    }
  };

  const rawByUuid = new Map<string, SessionStreamServerMessage>();
  for (const msg of rawMessages) {
    const uuid = getMsgUuid(msg);
    if (uuid) rawByUuid.set(uuid, msg);
  }

  // Stamp an api_error onto a matching assistant item (in-buffer or already
  // emitted) by parentUuid chain. Returns true if attached anywhere.
  const attachApiError = (errorMsg: SessionStreamServerMessage): boolean => {
    const parentUuid = getMsgParentUuid(errorMsg);
    if (!parentUuid) return false;

    // 1. Direct parent in any assistant item's sourceUuids.
    for (const item of items) {
      if (item.kind !== "assistant") continue;
      if (item.sourceUuids.includes(parentUuid)) {
        item.apiErrors.push(errorMsg);
        return true;
      }
    }

    const parentRaw = rawByUuid.get(parentUuid);
    if (!parentRaw) return false;

    // 2. Parent is a tool_result user message — anchor on the assistant
    //    item whose tool-call matches that tool_use_id.
    const toolResultIds = getMsgToolResultIds(parentRaw);
    if (toolResultIds.length > 0) {
      for (const item of items) {
        if (item.kind !== "assistant") continue;
        if (
          toolResultIds.some((tid) =>
            item.parts.some((p) => p.type === "tool-call" && p.toolCallId === tid),
          )
        ) {
          item.apiErrors.push(errorMsg);
          return true;
        }
      }
    }

    // 3. Walk the ancestor chain via rawByUuid.
    let ancestor = parentRaw;
    for (let i = 0; i < 10; i++) {
      const ancestorParentUuid = getMsgParentUuid(ancestor);
      if (!ancestorParentUuid) break;
      for (const item of items) {
        if (item.kind !== "assistant") continue;
        if (item.sourceUuids.includes(ancestorParentUuid)) {
          item.apiErrors.push(errorMsg);
          return true;
        }
      }
      const next = rawByUuid.get(ancestorParentUuid);
      if (!next) break;
      ancestor = next;
    }

    return false;
  };

  // Attach an api_error now, or defer it if no anchor exists yet.
  const receiveApiError = (errorMsg: SessionStreamServerMessage) => {
    if (!attachApiError(errorMsg)) pendingApiErrors.push(errorMsg);
  };

  // Retry every pending api_error against currently-emitted items.
  const drainPendingApiErrors = () => {
    if (pendingApiErrors.length === 0) return;
    const remaining: SessionStreamServerMessage[] = [];
    for (const err of pendingApiErrors) {
      if (!attachApiError(err)) remaining.push(err);
    }
    pendingApiErrors.length = 0;
    pendingApiErrors.push(...remaining);
  };

  // Fold a skill body into a tool-call part (already emitted).
  const attachSkillBody = (toolUseId: string, body: string): boolean => {
    if (!toolUseId || !body) return false;

    // Scan backwards through emitted assistant items (ids are unique).
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind !== "assistant") continue;
      const partIdx = item.parts.findIndex(
        (p) => p.type === "tool-call" && p.toolCallId === toolUseId,
      );
      if (partIdx >= 0) {
        item.parts = item.parts.map((p, j) =>
          j === partIdx && p.type === "tool-call" ? { ...p, skillContent: body } : p,
        );
        return true;
      }
    }
    return false;
  };

  // Fold a synthetic / meta message's body into its parent assistant item
  // (by parentUuid). Returns true if attached.
  const attachSyntheticBody = (syntheticMsg: SessionStreamServerMessage): boolean => {
    const parentUuid = getMsgParentUuid(syntheticMsg);
    if (!parentUuid) return false;
    for (const item of items) {
      if (item.kind !== "assistant") continue;
      if (item.sourceUuids.includes(parentUuid)) {
        const body = extractSyntheticBody(syntheticMsg);
        const uuid = getMsgUuid(syntheticMsg);
        if (uuid && !item.sourceUuids.includes(uuid)) item.sourceUuids.push(uuid);
        item._rawSnapshots.push(syntheticMsg);
        // Stamp the body onto the last tool-call part as skill content (best
        // effort) so the renderer can surface it; the parentUuid association
        // itself is already recorded via sourceUuids.
        const lastToolIdx = [...item.parts].reverse().findIndex((p) => p.type === "tool-call");
        if (lastToolIdx >= 0 && body) {
          const realIdx = item.parts.length - 1 - lastToolIdx;
          item.parts = item.parts.map((p, j) =>
            j === realIdx && p.type === "tool-call" && !p.skillContent
              ? { ...p, skillContent: body }
              : p,
          );
        }
        return true;
      }
    }
    return false;
  };

  for (const msg of rawMessages) {
    if (!msg) continue;

    // ═══ Compact-window absorption ═══
    // While a compact window is open (after a compact/microcompact_boundary),
    // absorb the boundary's trailing messages into the single compact-block:
    // the isCompactSummary user message, in-window attachments, and
    // isMeta/isSynthetic user noise. The window closes at the next real
    // content message, which then falls through to its normal branch below.
    // isCompactSummary is checked before isMeta because a summary may also
    // carry isMeta — we never want to drop the summary.
    if (compactWindow) {
      const cmeta = msg as Record<string, unknown>;

      // isCompactSummary user message → summary text + messagesSummarized.
      if (msg.type === "user" && cmeta.isCompactSummary === true) {
        const sm = cmeta.summarizeMetadata as { messagesSummarized?: number } | undefined;
        if (sm?.messagesSummarized != null)
          compactWindow.messagesSummarized = sm.messagesSummarized;
        const content = (cmeta.message as { content?: unknown } | undefined)?.content;
        if (typeof content === "string" && content.trim()) compactWindow.summaryText = content;
        const uuid = getMsgUuid(msg);
        if (uuid && !compactWindow.sourceUuids.includes(uuid)) compactWindow.sourceUuids.push(uuid);
        compactWindow._rawSnapshots.push(msg);
        continue;
      }

      // In-window attachment → absorb (subtype + raw). Scalar state
      // (permissionMode/tasks/mcpServers) is applied by the independent
      // scalar-state handler, not here, so absorbing is render-only.
      if (msg.type === "attachment") {
        const att = cmeta.attachment as { type?: string } | undefined;
        compactWindow.attachments.push({ subtype: att?.type ?? "unknown", raw: cmeta });
        const uuid = getMsgUuid(msg);
        if (uuid && !compactWindow.sourceUuids.includes(uuid)) compactWindow.sourceUuids.push(uuid);
        compactWindow._rawSnapshots.push(msg);
        continue;
      }

      // In-window user noise (command-caveat, isMeta/isSynthetic echoes, manual
      // `/compact` command echo + local-command-stdout) → drop, keep the window
      // open. Handled here rather than via attachSkillBody so a stale
      // lastToolUseId can't inject this noise into the preceding tool card.
      if (isCompactWindowUserNoise(msg)) {
        continue;
      }

      // Anything else (real assistant turn, real user prompt, another
      // boundary, …) ends the window: flush, then fall through.
      flushCompactWindow();
    }

    // Body membership: a message whose parent_tool_use_id points at an Agent
    // tool-call belongs to that Agent's body. Body messages flow through the
    // SAME assistant/user branches as top-level (so message.id merging and
    // tool_result pairing are reused, not reimplemented) — bodyParentToolUseId
    // only tags the resulting item / drives prompt-echo suppression.
    const msgParentToolUseId = (msg as Record<string, unknown>).parent_tool_use_id;
    const bodyParentToolUseId =
      typeof msgParentToolUseId === "string" &&
      msgParentToolUseId &&
      agentToolUseIds.has(msgParentToolUseId)
        ? msgParentToolUseId
        : null;

    // ═══ Assistant ═══
    if (msg.type === "assistant") {
      // ApiError: attach to parent, never standalone.
      if (isExternalApiErrorMessage(msg)) {
        receiveApiError(msg);
        continue;
      }

      // Synthetic assistant (model === "<synthetic>"): the CLI's universal
      // echo container for non-LLM output — slash-command responses (/cost,
      // /help, /status, …), "No response requested.", etc. Render its body as
      // a command-output card; the command name is recovered positionally
      // from the most recent "/" user prompt (pendingSlashItemIdx FIFO). API-error
      // synthetics (isApiErrorMessage) are caught above at the ApiError branch.
      if (isSyntheticAssistantMessage(msg)) {
        const body = extractSyntheticBody(msg) || undefined;
        const echoIdx = pendingSlashItemIdx.shift();
        const echoItem = echoIdx != null ? items[echoIdx] : undefined;
        // Compact-abort (live): synthetic "AbortError: Compaction canceled."
        // becomes a compact-abort banner. Rewrite the /compact echo in place
        // (Form E style, raws merged) so the abort surfaces as one persistent
        // banner instead of a command card.
        if (body && isCompactAbortRaw(msg)) {
          if (echoItem?.kind === "user-prompt") {
            items[echoIdx!] = {
              kind: "compact-abort",
              source: "live",
              sourceUuids: [
                ...echoItem.sourceUuids,
                ...(getMsgUuid(msg) ? [getMsgUuid(msg)!] : []),
              ],
              _rawSnapshots: [...echoItem._rawSnapshots, msg],
            };
          } else {
            items.push({
              kind: "compact-abort",
              source: "live",
              sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
              _rawSnapshots: [msg],
            });
          }
          continue;
        }
        // Form E: rewrite the preceding slash-echo user-prompt item in place
        // into a command-output card (command name + args from the echo text,
        // stdout from the synthetic body, raws merged) — so live slash commands
        // render as a single card instead of a user bubble + a card.
        if (echoItem?.kind === "user-prompt") {
          const tokens = echoItem.text.trim().split(/\s+/);
          items[echoIdx!] = {
            kind: "command-output",
            commandName: tokens[0]!.replace(/^\//, ""),
            args: tokens.length > 1 ? tokens.slice(1).join(" ") : undefined,
            stdout: body,
            sourceType: "local-command",
            sourceUuids: [...echoItem.sourceUuids, ...(getMsgUuid(msg) ? [getMsgUuid(msg)!] : [])],
            _rawSnapshots: [...echoItem._rawSnapshots, msg],
          };
        } else {
          // No matching slash echo (replay C-shape, or echo already consumed) —
          // standalone command-output; commandName left undefined for Pass D.
          items.push({
            kind: "command-output",
            stdout: body,
            sourceType: "local-command",
            sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
            _rawSnapshots: [msg],
          });
        }
        continue;
      }

      // Hidden / internal assistant (isMeta / isSynthetic): fold into parent
      // or tool-call; no standalone item.
      const assistantMeta = msg as Record<string, unknown>;
      if (assistantMeta.isMeta === true || assistantMeta.isSynthetic === true) {
        const sourceToolUseId = assistantMeta.sourceToolUseID as string | undefined;
        const attachedViaParent = attachSyntheticBody(msg);
        if (!attachedViaParent && sourceToolUseId) {
          attachSkillBody(sourceToolUseId, extractSyntheticBody(msg));
        }
        if (sourceToolUseId) pushPartRaw(sourceToolUseId, msg);
        continue;
      }

      // Merge into the last assistant item if it shares the same message.id
      // AND the same body context; otherwise push a new one. Body-aware merge
      // keeps a subagent's same-turn tool_uses together even when interleaved
      // with top-level items.
      const msgId = (msg.message as { id?: string })?.id;
      const prev = lastAssistant();
      const target =
        prev &&
        msgId &&
        prev.messageId === msgId &&
        prev.bodyParentToolUseId === bodyParentToolUseId
          ? prev
          : pushAssistant(msgId ?? "__no_id__", getMsgUuid(msg) ? [getMsgUuid(msg)!] : [], [msg]);
      if (bodyParentToolUseId) {
        target.bodyParentToolUseId = bodyParentToolUseId;
        const bodyUuid = getMsgUuid(msg);
        if (bodyUuid) pushBodyChild(bodyParentToolUseId, bodyUuid);
      }

      // Stamp pending estimatedTokens onto the first assistant item of a turn.
      if (pendingEstimatedTokens != null) {
        target.estimatedTokens = pendingEstimatedTokens;
        pendingEstimatedTokens = null;
      }

      const uuid = getMsgUuid(msg);
      if (uuid && !target.sourceUuids.includes(uuid)) target.sourceUuids.push(uuid);
      if (!target._rawSnapshots.includes(msg)) target._rawSnapshots.push(msg);
      const content =
        (msg as unknown as { message: { content: Array<Record<string, unknown>> } }).message
          ?.content ?? [];
      for (const block of content) {
        const part = processContentBlock(block as RawContentBlock);
        if (part) target.parts.push(part as NormalizedPart);
      }
      // Gen UI 标记扫描（M1.b）：text part 中的 `::gen-ui{...}` 行剥离投影成
      // gen-ui-widget item（卡片跟在 assistant 文本后）。扫描是纯函数，流式增量
      // 全量重算天然收敛（不完整标记行文本暂不显示、暂不投影）；live/replay 同
      // 函数零分支。同 path 重复标记 → 只保留首个（重复出现常见于 agent 重述）。
      const genUiMarkers: GenUiMarkerPayload[] = [];
      for (let i = 0; i < target.parts.length; i += 1) {
        const part = target.parts[i]!;
        if (part.type !== "text") continue;
        const scanned = scanGenUiMarkers(part.text);
        if (!scanned) continue;
        genUiMarkers.push(...scanned.markers);
        if (scanned.text.length > 0) {
          target.parts[i] = { ...part, text: scanned.text };
        } else {
          // 标记是 text part 的全部内容 → part 删除（不渲染空气泡）。
          target.parts.splice(i, 1);
          i -= 1;
        }
      }
      if (genUiMarkers.length > 0) {
        const seen = new Set<string>();
        for (const marker of genUiMarkers) {
          if (seen.has(marker.path)) continue;
          seen.add(marker.path);
          items.push({
            kind: "gen-ui-widget",
            path: marker.path,
            title: marker.title,
            mode: marker.mode,
            sourceUuids: [...target.sourceUuids],
            _rawSnapshots: [...target._rawSnapshots],
          });
        }
      }
      // Parent assistant message belongs to every tool-call part it produced.
      for (const part of target.parts) {
        if (part.type === "tool-call") {
          if (!part.rawSnapshots) part.rawSnapshots = [];
          if (!part.rawSnapshots.includes(msg)) part.rawSnapshots.push(msg);
        }
      }
      continue;
    }

    // ═══ User ═══
    if (msg.type === "user") {
      const toolResults = extractToolResults(msg);
      // ToolResult: match to tool-call part, no item.
      if (toolResults.length > 0) {
        lastToolUseId = toolResults[toolResults.length - 1].toolUseId;
        for (const tr of toolResults) {
          // Search emitted assistant items. 补齐**所有**未配对的同 id part（防御纵深）：
          // 重复行（full replay 残留的重复段 / delta overlap）会让同一 tool_use 投影出
          // 多份 part，result 被首份消费后其余副本永远悬空 → isResume 下整屏假中断卡
          // （22router 取证实锤）。result 属于这个 id——凡持有此 id 且尚无 result 的
          // part 都补上；正常数据（无重复）行为与「首份 break」完全一致。
          for (const item of items) {
            if (item.kind !== "assistant") continue;
            if (
              !item.parts.some(
                (p) => p.type === "tool-call" && p.toolCallId === tr.toolUseId && p.result == null,
              )
            )
              continue;
            item.parts = item.parts.map((p) =>
              p.type === "tool-call" && p.toolCallId === tr.toolUseId && p.result == null
                ? {
                    ...p,
                    result: tr.content,
                    ...(tr.isError ? { isError: true } : {}),
                    ...(tr.images.length > 0 ? { resultImages: tr.images } : {}),
                  }
                : p,
            );
            pushPartRaw(tr.toolUseId, msg);
          }
        }
        // Do NOT continue — the user message may also carry text blocks.
      }

      // toolUseResult at top level: attach structuredResult to matching tool-call.
      const toolUseResult =
        (msg as Record<string, unknown>).toolUseResult ??
        (msg as Record<string, unknown>).tool_use_result;
      if (toolUseResult && lastToolUseId) {
        const rawBgId = (toolUseResult as Record<string, unknown>).backgroundTaskId;
        const bgTaskId = typeof rawBgId === "string" ? rawBgId : undefined;
        if (bgTaskId) bgTaskByToolUseId.set(bgTaskId, lastToolUseId);
        const asyncLaunch = isAsyncAgentLaunchEnvelope(toolUseResult);
        const launchResult = asyncLaunch
          ? toolResults.find((r) => r.toolUseId === lastToolUseId)?.content
          : undefined;
        const asyncTaskId = asyncLaunch
          ? extractAsyncAgentId(toolUseResult, launchResult)
          : undefined;
        if (asyncTaskId) asyncTaskToToolUseId.set(asyncTaskId, lastToolUseId);
        for (const item of items) {
          if (item.kind !== "assistant") continue;
          const partIdx = item.parts.findIndex(
            (p) => p.type === "tool-call" && p.toolCallId === lastToolUseId,
          );
          if (partIdx >= 0) {
            item.parts = item.parts.map((p, j) => {
              if (j !== partIdx || p.type !== "tool-call") return p;
              const existingAsync = p.asyncAgent;
              let nextAsync = existingAsync;
              if (asyncLaunch) {
                if (existingAsync && existingAsync.status !== "running") {
                  // 重复启动回执不回退已收到的终态，仅在缺 taskId 时补齐。
                  if (asyncTaskId && existingAsync.taskId !== asyncTaskId) {
                    nextAsync = { ...existingAsync, taskId: asyncTaskId };
                  }
                } else if (asyncTaskId || !existingAsync) {
                  nextAsync = {
                    ...existingAsync,
                    ...(asyncTaskId ? { taskId: asyncTaskId } : {}),
                    status: "running" as const,
                  };
                }
              }
              return {
                ...p,
                structuredResult: toolUseResult,
                // Bash run_in_background：标记后台任务，active 暂 false，由后续
                // background_tasks_changed 全量快照判定（无该消息则保持 false，不误报）。
                ...(bgTaskId ? { backgroundTask: { taskId: bgTaskId, active: false } } : {}),
                // 异步 Agent 启动回执：先置 running，终态等 task_* / task_status。
                ...(nextAsync ? { asyncAgent: nextAsync } : {}),
              } as NormalizedPart;
            });
            if (asyncLaunch) {
              asyncAgentItems.set(lastToolUseId, item);
            }
            pushPartRaw(lastToolUseId, msg);
            break;
          }
        }
      }

      // parent_tool_use_id: this user message is additional output from a
      // tool execution. For an Agent body message this is the subagent's
      // prompt echo (user text) — suppress it from rendering (the Agent head
      // already shows the description) but keep the raw on the Agent part for
      // the debug tooltip. For other tools, fold the text into skillContent.
      // Body tool_results have no text blocks and only reach pushPartRaw here.
      const parentToolUseId = (msg as Record<string, unknown>).parent_tool_use_id;
      if (typeof parentToolUseId === "string" && parentToolUseId) {
        if (!bodyParentToolUseId) {
          const texts = _extractUserTextBlocks(msg.message.content);
          if (texts.length > 0) {
            attachSkillBody(parentToolUseId, texts.join("\n"));
          }
        }
        pushPartRaw(parentToolUseId, msg);
        continue;
      }

      // SkillBody: attach text to tool-call, no item.
      const isSkillBody = msg.isSynthetic === true || msg.isMeta === true;
      if (isSkillBody) {
        const sourceToolUseId = msg.sourceToolUseID;
        const toolUseId = sourceToolUseId ?? lastToolUseId;
        const body = extractSyntheticBody(msg);
        attachSkillBody(toolUseId ?? "", body);
        if (toolUseId) pushPartRaw(toolUseId, msg);
        continue;
      }

      const texts = _extractUserTextBlocks(msg.message.content);

      // CLI slash-command / bash echo embedded in text blocks → command-output.
      if (texts.some((t) => hasCommandArtifactTags(t))) {
        items.push(buildCommandOutputItem(texts.join("\n"), msg));
        continue;
      }

      // Skill content via prefix detection (isMeta/isSynthetic may be absent).
      if (_isHiddenSkillContent(texts)) {
        const sourceToolUseId = msg.sourceToolUseID;
        const toolUseId = sourceToolUseId ?? lastToolUseId;
        attachSkillBody(toolUseId ?? "", texts.join("\n"));
        if (toolUseId) pushPartRaw(toolUseId, msg);
        continue;
      }

      // UserPrompt: text content → user-prompt item.
      // 发图批：图片块随 user-prompt 携带（extractUserBubbleContent 单源提取；纯图无文本
      // 也产 item——此前落到下方 dropped 分支丢气泡）。
      const { images: userImages } = extractUserBubbleContent(msg.message.content);
      if (texts.length > 0 || userImages.length > 0) {
        const promptText = stripGenUiContextBlock(texts.join("\n"));
        items.push({
          kind: "user-prompt",
          text: promptText,
          ...(userImages.length > 0 ? { images: userImages } : {}),
          sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
          _rawSnapshots: [msg],
        });
        const trimmed = promptText.trim();
        if (trimmed.startsWith("/")) pendingSlashItemIdx.push(items.length - 1);
        continue;
      }

      // String-content user message.
      const rawContent = msg.message.content;
      if (typeof rawContent === "string" && rawContent.trim()) {
        // CLI slash-command / bash echo: parse tags into a command-output item
        // rendered as a card. <local-command-caveat> is isMeta and was already
        // dropped upstream by the skill-body branch.
        if (hasCommandArtifactTags(rawContent)) {
          items.push(buildCommandOutputItem(rawContent, msg));
          continue;
        }

        // Other bare CLI command tags without parseable content → drop.
        if (
          rawContent.startsWith("<local-command") ||
          rawContent.startsWith("<command-name>") ||
          rawContent.startsWith("<command-message>")
        )
          continue;

        items.push({
          kind: "user-prompt",
          text: stripGenUiContextBlock(rawContent),
          sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
          _rawSnapshots: [msg],
        });
        if (rawContent.trim().startsWith("/")) {
          pendingSlashItemIdx.push(items.length - 1);
        }
        continue;
      }

      // Hidden/internal user message with no association key → dropped.
      continue;
    }

    // ═══ System ═══
    if (msg.type === "system") {
      const subtype = (msg as Record<string, unknown>).subtype as string | undefined;

      // skill_catalog_changed is a pure server notification (handled by
      // applyMessageScalarState → invalidateQueries). Never render a bubble.
      if (subtype === "skill_catalog_changed") continue;

      // SessionInit: no bubble. Scalar state (model / permissionMode / skills /
      // mcp) is folded by applyMessageScalarState, and model / permissionMode
      // also show in the session header — the summary card carried no unique
      // value.
      if (subtype === "init") continue;

      // seed_init: replay-time scalar seed (model / permissionMode / contextUsage).
      // Same as init — folded by applyMessageScalarState and shown in the session
      // header. No bubble.
      if (subtype === "seed_init") continue;

      // context_usage: 服务端合成的上下文规模标量广播,标量由
      // applyMessageScalarState 折算(contextUsage),不产聊天气泡、不落 fallback。
      if (subtype === "context_usage") continue;

      // permission_check_status: CLI 2.1.299+ 内部权限检查生命周期信号
      // (tool_use_id + status)，无 UI 价值——skip 不落 fallback（每次权限检查
      // 一条，落兜底即调试气泡刷屏）。
      if (subtype === "permission_check_status") continue;

      // turn_duration: turn-end stats (durationMs + token budget). Pure display
      // message with no scalar side effect — drop it.
      if (subtype === "turn_duration") continue;

      // ThinkingTokens: stamp into the current assistant accumulator.
      if (subtype === "thinking_tokens") {
        pendingEstimatedTokens =
          (msg as unknown as { estimated_tokens?: number }).estimated_tokens ?? null;
        continue;
      }

      // ApiError: attach to parent.
      if (subtype === "api_error") {
        receiveApiError(msg);
        continue;
      }

      // ApiRetry: 纯实时流重试信号，标量由 applyMessageScalarState 接管
      //（→ retryInfo → RetryIndicator），不产聊天气泡、不落 fallback。
      if (subtype === "api_retry") continue;

      // CompactBoundary: open a compact window that absorbs the trailing
      // compaction messages (summary + attachments + noise) into one block.
      if (isCompactBoundarySubtype(subtype)) {
        flushCompactWindow();
        const isMicro = subtype === "microcompact_boundary";
        const cmeta = (msg as Record<string, unknown>).compactMetadata as
          | {
              trigger?: string;
              preTokens?: number;
              postTokens?: number;
              durationMs?: number;
              messagesSummarized?: number;
            }
          | undefined;
        const trigger: "manual" | "auto" | "micro" = isMicro
          ? "micro"
          : cmeta?.trigger === "manual"
            ? "manual"
            : "auto";
        compactWindow = {
          trigger,
          preTokens: cmeta?.preTokens,
          postTokens: cmeta?.postTokens,
          durationMs: cmeta?.durationMs,
          messagesSummarized: cmeta?.messagesSummarized,
          attachments: [],
          sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
          _rawSnapshots: [msg],
        };
        continue;
      }

      // TaskProgress: inject into matching tool-call part, no item.
      if (subtype === "task_progress") {
        const tp = msg as unknown as {
          task_id?: string;
          tool_use_id?: string;
          description?: string;
          subagent_type?: string;
          last_tool_name?: string;
          usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number };
        };
        if (tp.task_id && tp.tool_use_id) asyncTaskToToolUseId.set(tp.task_id, tp.tool_use_id);
        const toolUseId = resolveAsyncToolUseId(tp.task_id, tp.tool_use_id);
        if (!toolUseId) continue;

        const progress = {
          subagentType: tp.subagent_type,
          description: tp.description ?? "",
          lastToolName: tp.last_tool_name,
          usage: {
            total_tokens: tp.usage?.total_tokens ?? 0,
            tool_uses: tp.usage?.tool_uses ?? 0,
            duration_ms: tp.usage?.duration_ms ?? 0,
          },
        };

        const applyProgress = (p: NormalizedPart): NormalizedPart => {
          if (p.type !== "tool-call") return p;
          if (!p.asyncAgent) return { ...p, progress };
          // 补全异步 Agent 的 task_id（启动回执缺 agentId 时由 progress 回填）。
          const nextAsync =
            tp.task_id && p.asyncAgent.taskId !== tp.task_id
              ? { ...p.asyncAgent, taskId: tp.task_id }
              : p.asyncAgent;
          return { ...p, progress, asyncAgent: nextAsync };
        };

        // 异步 Agent 只在其所属 item 内定位；同步工具仍按原路径全量扫描。
        const asyncItem = asyncAgentItems.get(toolUseId);
        if (asyncItem) {
          const partIdx = findAsyncPartIndex(asyncItem, toolUseId);
          if (partIdx >= 0) {
            asyncItem.parts = asyncItem.parts.map((p, j) => (j === partIdx ? applyProgress(p) : p));
            pushPartRaw(toolUseId, msg);
            continue;
          }
        }
        for (const item of items) {
          if (item.kind !== "assistant") continue;
          const partIdx = item.parts.findIndex(
            (p) => p.type === "tool-call" && p.toolCallId === toolUseId,
          );
          if (partIdx >= 0) {
            item.parts = item.parts.map((p, j) => (j === partIdx ? applyProgress(p) : p));
            pushPartRaw(toolUseId, msg);
            break;
          }
        }
        continue;
      }

      // BackgroundTasksChanged: Bash run_in_background 后台任务集合的**全量快照**。
      // task_id === tool_use_result.backgroundTaskId（经 bgTaskByToolUseId 映射到 tool_use_id）。
      // 不产独立 item；按最新 tasks 数组更新对应 Bash tool-call part 的 backgroundTask
      //（active = task_id 在数组里 = 后台运行中）。注意与 TaskPanel 的 task_started 那套隔离。
      if (subtype === "background_tasks_changed") {
        const tasks =
          (
            msg as {
              tasks?: { task_id?: string; task_type?: string; description?: string }[];
            }
          ).tasks ?? [];
        const activeById = new Map<string, { task_type?: string; description?: string }>();
        for (const tk of tasks) {
          if (typeof tk.task_id === "string") activeById.set(tk.task_id, tk);
        }
        for (const [bgId, toolUseId] of bgTaskByToolUseId) {
          const active = activeById.get(bgId);
          for (const item of items) {
            if (item.kind !== "assistant") continue;
            const partIdx = item.parts.findIndex(
              (p) => p.type === "tool-call" && p.toolCallId === toolUseId,
            );
            if (partIdx >= 0) {
              item.parts = item.parts.map((p, j) =>
                j === partIdx && p.type === "tool-call"
                  ? {
                      ...p,
                      backgroundTask: {
                        taskId: bgId,
                        taskType: active?.task_type,
                        description: active?.description,
                        active: activeById.has(bgId),
                      },
                    }
                  : p,
              );
              pushPartRaw(toolUseId, msg);
              break;
            }
          }
        }
        continue;
      }

      // permission_denied: classifier/permission system auto-denied a tool call.
      // Realtime-only signal (not in JSONL). Mount { reasonType, reason } onto
      // the matching tool-call part (same pattern as task_progress above) so the
      // tool card renders a violet denial banner coexisting with an is_error
      // result, instead of the meaningless debug fallback bubble.
      if (subtype === "permission_denied") {
        const pd = msg as unknown as {
          tool_use_id?: string;
          decision_reason_type?: string;
          decision_reason?: string;
        };
        const toolUseId = pd.tool_use_id;
        if (!toolUseId) continue;
        const permissionDenied = {
          reasonType: pd.decision_reason_type,
          reason: pd.decision_reason,
        };
        for (const item of items) {
          if (item.kind !== "assistant") continue;
          const partIdx = item.parts.findIndex(
            (p) => p.type === "tool-call" && p.toolCallId === toolUseId,
          );
          if (partIdx >= 0) {
            item.parts = item.parts.map((p, j) =>
              j === partIdx && p.type === "tool-call" ? { ...p, permissionDenied } : p,
            );
            pushPartRaw(toolUseId, msg);
            break;
          }
        }
        continue;
      }

      // TaskState: no item (scalar state handled by the handler).
      // 异步 Agent 的终态信号顺带喂给对应 Agent tool-call part 的 asyncAgent。
      if (subtype === "task_started") {
        const ts = msg as unknown as { task_id?: string; tool_use_id?: string };
        if (ts.task_id && ts.tool_use_id) asyncTaskToToolUseId.set(ts.task_id, ts.tool_use_id);
        continue;
      }
      if (subtype === "task_updated") {
        const tu = msg as unknown as {
          task_id?: string;
          patch?: { status?: string; error?: string; end_time?: number };
          error?: string;
        };
        const toolUseId = resolveAsyncToolUseId(tu.task_id);
        if (toolUseId) {
          const status = normalizeAsyncAgentStatus(tu.patch?.status);
          const error =
            typeof tu.patch?.error === "string" && tu.patch.error
              ? tu.patch.error
              : typeof tu.error === "string" && tu.error
                ? tu.error
                : undefined;
          if (status || error) {
            updateAsyncAgent(toolUseId, (prev) => {
              const nextStatus = status ?? (error ? "failed" : prev.status);
              // 终态不回退到 running（乱序/重复的 patch 不推翻已完成）。
              if (nextStatus === "running" && prev.status !== "running") return prev;
              const nextError = error ?? prev.error;
              if (nextStatus === prev.status && nextError === prev.error) return prev;
              return {
                ...prev,
                status: nextStatus,
                ...(nextError ? { error: nextError } : {}),
              };
            });
          }
        }
        continue;
      }
      if (subtype === "task_notification") {
        const tn = msg as unknown as {
          task_id?: string;
          tool_use_id?: string;
          status?: string;
          error?: string;
          summary?: string;
          text?: string;
          usage?: unknown;
          handback_report?: { text?: unknown };
        };
        if (tn.task_id && tn.tool_use_id) asyncTaskToToolUseId.set(tn.task_id, tn.tool_use_id);
        const toolUseId = resolveAsyncToolUseId(tn.task_id, tn.tool_use_id);
        if (toolUseId) {
          const error = typeof tn.error === "string" && tn.error ? tn.error : undefined;
          const explicit = normalizeAsyncAgentStatus(tn.status);
          // Notification 是终态事件：缺 status 按 completed（有 error 则 failed）。
          const status: AsyncAgentState["status"] = explicit ?? (error ? "failed" : "completed");
          const reportText =
            tn.handback_report &&
            typeof tn.handback_report === "object" &&
            typeof tn.handback_report.text === "string"
              ? tn.handback_report.text
              : undefined;
          const content =
            reportText ??
            (typeof tn.summary === "string" && tn.summary
              ? tn.summary
              : typeof tn.text === "string" && tn.text
                ? tn.text
                : undefined);
          const usage = extractAsyncAgentUsage(tn.usage);
          updateAsyncAgent(toolUseId, (prev) => {
            if (status === "running" && prev.status !== "running") return prev;
            const usageUnchanged =
              !usage ||
              (prev.usage !== undefined &&
                (usage.total_tokens === undefined ||
                  usage.total_tokens === prev.usage.total_tokens) &&
                (usage.tool_uses === undefined || usage.tool_uses === prev.usage.tool_uses) &&
                (usage.duration_ms === undefined || usage.duration_ms === prev.usage.duration_ms));
            const nextUsage = usage && !usageUnchanged ? { ...prev.usage, ...usage } : prev.usage;
            if (
              prev.status === status &&
              prev.error === (error ?? prev.error) &&
              prev.content === (content ?? prev.content) &&
              nextUsage === prev.usage
            ) {
              return prev;
            }
            return {
              ...prev,
              status,
              ...(error ? { error } : {}),
              ...(content ? { content } : {}),
              ...(nextUsage ? { usage: nextUsage } : {}),
            };
          });
        }
        continue;
      }

      // Batch boundary (synthetic, injected by the handler).
      if (subtype === "batch_boundary") {
        items.push({ kind: "batch-boundary" });
        continue;
      }

      // System.status: 权限模式切换(permissionMode) → 专属提示项；
      // compact 生命周期 → 跳过（CompactIndicator 拥有）。permissionMode 的
      // 标量更新由 applyMessageScalarState 负责。
      if (subtype === "status") {
        const s = msg as {
          permissionMode?: string;
          status?: string | null;
          compact_result?: unknown;
        };
        if (s.status === "compacting" || s.compact_result !== undefined) continue;
        if (s.permissionMode) {
          items.push({
            kind: "mode-change",
            mode: s.permissionMode,
            sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
            _rawSnapshots: [msg],
          });
          continue;
        }
        // 未知 status 变体 → 继续落到下方既有 fallback（保持现状）。
      }

      // VcsStateChanged: agent 在会话内执行了 git 操作。产轻量系统行（live-only，
      // replay 无此帧）；kind 是开放枚举，未知值原样携带不猜。Git 面板刷新由
      // applyMessageScalarState 负责（invalidateQueries），本分支只管渲染投影。
      if (subtype === "vcs_state_changed") {
        const v = msg as unknown as { kind?: unknown; branch?: unknown };
        items.push({
          kind: "vcs-change",
          vcsKind: typeof v.kind === "string" && v.kind ? v.kind : "unknown",
          branch: typeof v.branch === "string" && v.branch ? v.branch : undefined,
          sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
          _rawSnapshots: [msg],
        });
        continue;
      }

      // system{informational}: CLI 运营公告（CLI 2.1.299+，level 开放枚举如
      // "warning"）。正投影成轻量提示项；无文本的畸形帧继续落 fallback（观察面）。
      if (subtype === "informational") {
        const info = msg as unknown as { content?: unknown; level?: unknown };
        const text = typeof info.content === "string" ? info.content : "";
        if (text) {
          items.push({
            kind: "informational",
            text,
            ...(typeof info.level === "string" && info.level ? { level: info.level } : {}),
            sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
            _rawSnapshots: [msg],
          });
          continue;
        }
      }

      // CLI slash-command / bash output messages emitted as system subtype
      // local_command on JSONL replay. Convert them to command-output items so
      // the merge pass can combine them with the preceding command-input echo.
      if (subtype === "local_command") {
        const rawContent = (msg as Record<string, unknown>).content;
        if (typeof rawContent === "string" && rawContent.trim()) {
          // Compact-abort (replay): local_command stderr "AbortError:
          // Compaction canceled." becomes a compact-abort banner. Rewrite the
          // preceding /compact tags echo (command-output, no output) in place
          // so the abort surfaces as one persistent banner instead of a card.
          if (isCompactAbortRaw(msg)) {
            const prev = items[items.length - 1];
            const abortUuids = getMsgUuid(msg) ? [getMsgUuid(msg)!] : [];
            if (
              prev?.kind === "command-output" &&
              prev.commandName === "compact" &&
              prev.stdout == null &&
              prev.stderr == null
            ) {
              items[items.length - 1] = {
                kind: "compact-abort",
                source: "replay",
                sourceUuids: [...prev.sourceUuids, ...abortUuids],
                _rawSnapshots: [...prev._rawSnapshots, msg],
              };
            } else {
              items.push({
                kind: "compact-abort",
                source: "replay",
                sourceUuids: abortUuids,
                _rawSnapshots: [msg],
              });
            }
            continue;
          }
          // Output fragment: <local-command-stdout>/<bash-stdout> tags.
          if (hasCommandArtifactTags(rawContent)) {
            items.push(buildCommandOutputItem(rawContent, msg));
            continue;
          }
          // Form D: plain-text slash-command input echo ("/status", no tags) —
          // convert to an input fragment so Pass B merges it with the next
          // stdout output fragment. Non-slash plain text still falls back below.
          if (rawContent.trim().startsWith("/")) {
            items.push(buildCommandOutputItemFromPlainText(rawContent, msg));
            continue;
          }
        }
      }

      // hook_started / hook_response: pair by hook_id into one hook-event
      // item. started emits a running item (no output/outcome yet); response
      // mutates the same item to complete/error.
      if (subtype === "hook_started" || subtype === "hook_response") {
        const hm = msg as unknown as {
          hook_id?: string;
          hook_name?: string;
          hook_event?: string;
          output?: string;
          stderr?: string;
          exit_code?: number;
          outcome?: string;
        };
        const hookId = hm.hook_id;
        const uuid = getMsgUuid(msg);
        if (subtype === "hook_started") {
          const item: Extract<ChatStreamItem, { kind: "hook-event" }> = {
            kind: "hook-event",
            hookName: hm.hook_name ?? "hook",
            ...(hm.hook_event ? { hookEvent: hm.hook_event } : {}),
            sourceUuids: uuid ? [uuid] : [],
            _rawSnapshots: [msg],
          };
          items.push(item);
          if (hookId) pendingHooks.set(hookId, item);
        } else {
          const existing = hookId ? pendingHooks.get(hookId) : undefined;
          if (existing) {
            existing.output = hm.output;
            if (hm.stderr) existing.stderr = hm.stderr;
            if (hm.exit_code != null) existing.exitCode = hm.exit_code;
            if (hm.outcome) existing.outcome = hm.outcome;
            if (uuid) existing.sourceUuids.push(uuid);
            existing._rawSnapshots.push(msg);
            if (hookId) pendingHooks.delete(hookId);
          } else {
            // response without a preceding started — emit a standalone completed item
            const item: Extract<ChatStreamItem, { kind: "hook-event" }> = {
              kind: "hook-event",
              hookName: hm.hook_name ?? "hook",
              ...(hm.hook_event ? { hookEvent: hm.hook_event } : {}),
              ...(hm.output != null ? { output: hm.output } : {}),
              ...(hm.stderr ? { stderr: hm.stderr } : {}),
              ...(hm.exit_code != null ? { exitCode: hm.exit_code } : {}),
              ...(hm.outcome ? { outcome: hm.outcome } : {}),
              sourceUuids: uuid ? [uuid] : [],
              _rawSnapshots: [msg],
            };
            items.push(item);
          }
        }
        continue;
      }

      // Other system messages: fallback.

      const ui = messageToThreadLike(msg);
      if (ui) items.push({ kind: "fallback", ui });
      continue;
    }

    // ═══ Result (turn end) ═══
    if (msg.type === "result") {
      const resultMsg = msg as {
        is_error?: boolean;
        result?: string;
        subtype?: string;
        terminal_reason?: string;
        num_turns?: number;
        total_cost_usd?: number;
        duration_ms?: number;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
        };
      };
      // Lift per-turn stats off the result message. Pass 1 carries raw values
      // only — the terminal_reason → status-tone mapping is a render decision,
      // made in mapTurnStatusTone / the footer component.
      const usage = resultMsg.usage;
      const turnStats: TurnStats = {
        terminalReason: resultMsg.terminal_reason,
        subtype: resultMsg.subtype,
        numTurns: typeof resultMsg.num_turns === "number" ? resultMsg.num_turns : undefined,
        totalCostUsd:
          typeof resultMsg.total_cost_usd === "number" ? resultMsg.total_cost_usd : undefined,
        durationMs: typeof resultMsg.duration_ms === "number" ? resultMsg.duration_ms : undefined,
        inputTokens: usage?.input_tokens,
        outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
      };
      const hasStats = Object.values(turnStats).some((v) => v !== undefined);
      // turn-end marker drives tool "interrupted" marking in Pass 2 — emitted
      // for every result (success / interrupted / error), renders no bubble.
      items.push({
        kind: "turn-end",
        subtype: resultMsg.subtype,
        turnStats: hasStats ? turnStats : undefined,
        _rawSnapshots: [msg],
      });
      if (resultMsg.is_error && typeof resultMsg.result === "string") {
        items.push({
          kind: "result-error",
          text: resultMsg.result,
          sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
          _rawSnapshots: [msg],
        });
      }
      continue;
    }

    // ═══ Attachment ═══
    if (msg.type === "attachment") {
      const att = (msg as ClaudeAttachment).attachment;
      // 异步 Agent 的 JSONL 回放终态：attachment task_status（taskId = agentId）。
      if (att && att.type === "task_status" && typeof att.taskId === "string") {
        const toolUseId = asyncTaskToToolUseId.get(att.taskId);
        const status = normalizeAsyncAgentStatus(att.status);
        if (toolUseId && status) {
          updateAsyncAgent(toolUseId, (prev) => {
            if (prev.status === status) return prev;
            if (status === "running" && prev.status !== "running") return prev;
            return { ...prev, status };
          });
        }
      }
      const result = handleAttachment(msg as ClaudeAttachment);
      if (result.bubble) {
        items.push({
          kind: "attachment",
          bubble: enrichBubbleMetadata(result.bubble),
          sourceUuids: getMsgUuid(msg) ? [getMsgUuid(msg)!] : [],
          _rawSnapshots: [msg],
        });
      }
      continue;
    }

    // last-prompt: scalar state only (already handled in Pass 1). No item.
    if (msg.type === "last-prompt") continue;

    // permission-mode: global state, not a chat event. mode is set at resume
    // (--permission-mode / seed_init), not replayed as an update — so this only
    // updates the permissionMode scalar (Pass 1) and renders no item. The live
    // mode-change notice comes from system.status{permissionMode} instead.
    if (msg.type === "permission-mode") continue;

    // atis-latch: CLI-internal session state latch, consumed by the CLI itself
    // on resume (last-wins merge). No chat value — skip silently.
    if (msg.type === "atis-latch") continue;

    // cost-state: 会话累计费用/用量标量帧（CLI 2.1.299+），Pass 1 已由
    // applyMessageScalarState 折 costState 标量——不产聊天气泡、不落 fallback
    // （每帧一条，落兜底即杂音气泡刷屏）。
    if (msg.type === "cost-state") continue;

    // control_request: attach request_id as controlRequestId to the matching
    // tool-call part. Same pattern as tool_result and task_progress above.
    // stale（markStaleControlRequests 的作废标记）→ 尚未解决的 part 补标
    // isInterrupted：请求已随旧进程死亡永无 result，谓词自动解除（composer/
    // 托盘/金框零 gate）；已回填 result 的 part 不动（完成态优先于中断态）。
    if (msg.type === "control_request") {
      const cr = msg as {
        request_id: string;
        request?: { tool_use_id?: string };
        stale?: boolean;
      };
      const toolUseId = cr.request?.tool_use_id;
      if (toolUseId) {
        for (let i = items.length - 1; i >= 0; i--) {
          const item = items[i];
          if (item.kind !== "assistant") continue;
          const partIdx = item.parts.findIndex(
            (p) => p.type === "tool-call" && p.toolCallId === toolUseId,
          );
          if (partIdx >= 0) {
            item.parts = item.parts.map((p, j) =>
              j === partIdx && p.type === "tool-call"
                ? {
                    ...p,
                    controlRequestId: cr.request_id,
                    ...(cr.stale && p.result === undefined ? { isInterrupted: true } : {}),
                  }
                : p,
            );
            pushPartRaw(toolUseId, msg);
            break;
          }
        }
      }
      continue;
    }

    // control_response is the CLI's receipt for a client-initiated control
    // action (set_model / set_permission_mode / interrupt). It carries no chat
    // content, so the known scalar-only confirmations render no bubble — their
    // notice comes from the CLI's own echo (system.status{permissionMode} →
    // mode-change; <local-command-stdout>Set model to → dropped; interrupt →
    // interruptAtIndex turn-close). Scalar effects/rollback are handled by
    // applyMessageScalarState. Payload-based identification (not a blind
    // type skip) so an UNKNOWN future control_response with another payload
    // still falls through to the fallback debug bubble.
    //   set_permission_mode → inner {mode}; set_model → empty inner or {model};
    //   interrupt → empty inner; cancel_queued（撤回排队）→ inner {still_queued,
    //   turn}（2.1.325 实测；still_queued = 撤回后仍在队列的 uuid 清单，turn =
    //   "stopped"/"spared" 本次是否打断执行中命令）。
    if (msg.type === "control_response") {
      const inner = (msg as { response?: { response?: Record<string, unknown> } }).response
        ?.response;
      const isEmpty = !inner || Object.keys(inner).length === 0;
      if (
        isEmpty ||
        inner.mode !== undefined ||
        inner.model !== undefined ||
        // cancelled：旧调研记载的形状（版本防御）；still_queued/turn：2.1.325 实测形状。
        inner.cancelled !== undefined ||
        inner.still_queued !== undefined
      )
        continue;
    }

    // tool_progress: CLI 瞬态进度信号家族（CLI v2.1.268+，live-only 不写 JSONL）。
    // heartbeat 变体每 30s 一帧，tool_use_id 是合成 id（`${parent}-heartbeat-N`），
    // 按 parent_tool_use_id 反查 tool-call part 挂已耗时秒数（覆盖更新，不累积）。
    // 其余变体（bash_progress/repl_call/agent_api_retry）当前无 UI 价值，静默
    // skip 不落 fallback——服务端 relay 也不把它们写进 liveLines（错过不补）。
    if (msg.type === "tool_progress") {
      const tp = msg as unknown as {
        heartbeat?: boolean;
        parent_tool_use_id?: string | null;
        elapsed_time_seconds?: number;
      };
      const parentToolUseId = tp.parent_tool_use_id;
      if (tp.heartbeat && parentToolUseId) {
        const elapsed = typeof tp.elapsed_time_seconds === "number" ? tp.elapsed_time_seconds : 0;
        for (let i = items.length - 1; i >= 0; i--) {
          const item = items[i];
          if (item.kind !== "assistant") continue;
          const partIdx = item.parts.findIndex(
            (p) => p.type === "tool-call" && p.toolCallId === parentToolUseId,
          );
          if (partIdx >= 0) {
            item.parts = item.parts.map((p, j) =>
              j === partIdx && p.type === "tool-call"
                ? { ...p, heartbeatElapsedSeconds: elapsed }
                : p,
            );
            pushPartRaw(parentToolUseId, msg);
            break;
          }
        }
      }
      continue;
    }

    // command_lifecycle: CLI 命令（用户 prompt）队列生命周期遥测，live-only 不写
    // JSONL（6d09c971 会话 JSONL + subagents 零命中实证）。形状 {type,
    // command_uuid(我们上行 user 帧的 uuid), state, uuid, session_id}，state =
    // queued/started/completed/cancelled（turn 被 interrupt/抢占时）。CLI 自身把它
    // 归入非内容消息（skip 表与 init/rate_limit_event/conversation_reset 同类）；
    // turn 生命周期已由 result/ended + 状态点呈现，无气泡——排队清理职责已上收
    // api relay（v2），此处静默 skip 不落 fallback。
    if (msg.type === "command_lifecycle") continue;

    // queue_state: api relay 维持的服务端排队快照（queue-state serverization），
    // broadcast-only 不入 liveLines/JSONL。标量副作用（整体替换排队列表）在
    // applyMessageScalarState 的 queue_state 分支处理，此处静默 skip 不落 fallback。
    if (msg.type === "queue_state") continue;

    // queue_held: 停止冻结快照（M2），同 queue_state 家族——broadcast-only、标量
    // 副作用（冻结列表替换 + 停止/恢复确认）在 applyMessageScalarState 处理，
    // 此处静默 skip 不落 fallback。
    if (msg.type === "queue_held") continue;

    // api-request 族（api-request / -shape / -blob）：CLI 2.1.325+ 请求审计日志，
    // JSONL-only 不进 stdout 实时流。api relay 回放路径已整族过滤（isApiRequestAuditLine），
    // 正常路径收不到；此 skip 是防御纵深（旧 replay cache 残留等旁路），不落 fallback。
    if (
      msg.type === "api-request" ||
      msg.type === "api-request-shape" ||
      msg.type === "api-request-blob"
    ) {
      continue;
    }

    // tools-used：CLI 2.1.325+ 会话工具使用累计快照（遥测行，atis-latch 同族）——
    // 无对话内容、UI 零价值，静默 skip 不落 fallback（raw 面保留，api 回放不过滤）。
    if (msg.type === "tools-used") continue;

    // ═══ Other (fallback) ═══
    const fallback = messageToThreadLike(msg);
    if (fallback) items.push({ kind: "fallback", ui: fallback });
  }

  // Flush a compact window still open at end of stream (boundary as the final
  // message, or window absorbing with no subsequent real content).
  flushCompactWindow();

  // Collapse command-output fragments into a single card.
  //
  // Pass A — synthetic echo + tag input: JSONL replay double-records some slash
  // commands (/reload-skills, …) as BOTH a synthetic assistant echo AND separate
  // user-tag + system/local_command records. The synthetic echo (has stdout,
  // commandName undefined — pendingSlashItemIdx is empty on replay)
  // would otherwise render as an empty duplicate card. Fold its stdout into the
  // following tag-based item (which carries the accurate, slash-stripped name).
  for (let i = 0; i + 1 < items.length; i++) {
    const a = items[i];
    const b = items[i + 1];
    if (
      a?.kind === "command-output" &&
      b?.kind === "command-output" &&
      a.sourceType === b.sourceType &&
      isSyntheticCommandOutput(a) &&
      !isSyntheticCommandOutput(b) &&
      b.commandName != null &&
      b.stdout == null
    ) {
      items.splice(i, 2, {
        ...b,
        args: a.args ?? b.args,
        stdout: a.stdout ?? b.stdout,
        stderr: a.stderr ?? b.stderr,
        input: a.input ?? b.input,
        sourceUuids: [...a.sourceUuids, ...b.sourceUuids],
        _rawSnapshots: [...a._rawSnapshots, ...b._rawSnapshots],
      });
      i--; // re-check in case another fragment follows
    }
  }

  // Pass B — input + output: a slash command's input echo
  // (<command-name>/<command-args>) followed immediately by its output
  // (<local-command-stdout>, no command-name) collapses into a single card.
  // a.stdout may already be set from Pass A; the output fragment's stdout wins.
  for (let i = 0; i + 1 < items.length; i++) {
    const a = items[i];
    const b = items[i + 1];
    if (
      a?.kind === "command-output" &&
      b?.kind === "command-output" &&
      a.sourceType === b.sourceType &&
      a.commandName != null &&
      b.commandName == null &&
      b.stdout != null
    ) {
      items.splice(i, 2, {
        ...a,
        args: a.args ?? b.args,
        stdout: b.stdout,
        stderr: a.stderr ?? b.stderr,
        input: a.input ?? b.input,
        sourceUuids: [...a.sourceUuids, ...b.sourceUuids],
        _rawSnapshots: [...a._rawSnapshots, ...b._rawSnapshots],
      });
      i--; // re-check in case a third fragment follows
    }
  }

  // Derive hasAgentBody: any tool-call that collected subagent child
  // messages (bodyChildUuids) becomes an Agent container. Pure projection
  // of the association work done during the walk — no extra state.
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    for (const part of item.parts) {
      if (part.type === "tool-call" && part.bodyChildUuids && part.bodyChildUuids.length > 0) {
        part.hasAgentBody = true;
      }
    }
  }

  // Pass D — infer commandName for single stdout-only cards (form C: no input
  // echo, so commandName is null). Whitelist-based, first-line, ^-anchored;
  // unknown stays undefined. Runs after Pass A/B so real command names from
  // tags/echo (forms A/B/D/E) are already filled and skipped here.
  for (const item of items) {
    if (item.kind !== "command-output" || item.commandName != null) continue;
    if (item.stdout != null) {
      const inferred = inferCommandNameFromStdout(item.stdout);
      if (inferred) item.commandName = inferred;
    }
  }

  // Pass E — convert /model command-output cards into lightweight model-change
  // notices (live/replay unified: live Form E rewrites slash-echo+body into
  // command-output; replay Pass B/D fill commandName on the same card shape).
  // Only convert when the body is a recognizable /model echo (query → "Current
  // model:" tail; set → alias token). An unrecognizable body (e.g. invalid
  // `/model bogus` error, diagnostic output, or a CLI version whose echo
  // phrasing drifted) is left as a command-output card so its stdout/stderr stay
  // visible — converting it would render an empty "模型 · " notice and swallow
  // the error the user needs to see.
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== "command-output" || it.commandName !== "model") continue;
    const echoLabel = extractModelEchoLabel(it.stdout);
    if (!echoLabel) continue;
    items[i] = {
      kind: "model-change",
      echoLabel,
      sourceType: "local-command",
      sourceUuids: it.sourceUuids,
      _rawSnapshots: it._rawSnapshots,
    } as Extract<ChatStreamItem, { kind: "model-change" }>;
  }

  return items;
}

/**
 * Layer 2 — render. Maps each ChatStreamItem to its ThreadMessageLike bubble.
 * ALL render decisions live here. A batch-boundary is drawn only when a
 * visible (non-boundary) item sits immediately before or after it.
 */
export function renderChatStream(
  items: ChatStreamItem[],
  opts?: { isResume?: boolean },
): ThreadMessageLike[] {
  // compact-block windowing: render only the LAST compact block (the block the
  // most recent compact_boundary opens) plus the live that follows it. Earlier
  // compacted-away content is dropped here, at the render/projection layer —
  // rawMessages (state) stay intact. Mirrors the server's tail-load so a long
  // session renders one bounded block regardless of how many compacts ran.
  // See docs/design-v1/message-replay.md 「特殊时期 history 缩容」.
  let lastCompactIdx = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === "compact-block") {
      lastCompactIdx = i;
      break;
    }
  }
  const renderItems = lastCompactIdx >= 0 ? items.slice(lastCompactIdx) : items;

  const messages: ThreadMessageLike[] = [];
  // Render-list indices at each turn-end (result) item. A tool at index
  // i < lastBoundary belongs to a turn that already ended → interrupted if
  // still unresolved. Captured by the "turn-end" case below.
  const turnEndBoundaries: number[] = [];

  for (let itemIdx = 0; itemIdx < renderItems.length; itemIdx++) {
    const item = renderItems[itemIdx];
    switch (item.kind) {
      case "assistant": {
        const rawMsgs = item._rawSnapshots;
        // Messages that carry only text/reasoning (no tool_use) — used for
        // the assistant bubble's debug info so it excludes tool-destined content.
        const hasToolUse = (m: SessionStreamServerMessage) => {
          const content = (m as Record<string, unknown>).message as
            | { content?: Array<{ type?: string }> }
            | undefined;
          return Array.isArray(content?.content)
            ? content.content.some((b) => b.type === "tool_use")
            : false;
        };
        const textOnlyMsgs = rawMsgs.filter((m) => !hasToolUse(m));
        const customBase: Record<string, unknown> = {
          sourceUuids: [...item.sourceUuids],
          _rawMessages: textOnlyMsgs,
        };
        if (item.estimatedTokens != null) customBase.estimatedTokens = item.estimatedTokens;

        // Split parts into text/reasoning groups, emitting each tool-call as a
        // standalone system message. Consecutive non-tool-call parts share one
        // assistant bubble; each tool-call gets its own message.
        let textParts: NormalizedPart[] = [];
        const flushText = () => {
          if (textParts.length === 0) return;
          const bubble: ThreadMessageLike = {
            role: "assistant",
            content: [...textParts] as unknown as ThreadMessageLike["content"],
            metadata: { custom: { ...customBase } },
          };
          messages.push(enrichBubbleMetadata(bubble));
          textParts = [];
        };

        const hasTextParts = item.parts.some((p) => p.type !== "tool-call");
        const toolMessageId = item.messageId;

        for (const part of item.parts) {
          if (part.type === "tool-call") {
            flushText();
            if (part.hasAgentBody) {
              // Agent container head. The renderer routes this to
              // AgentContainer (head-body-tail). Body child messages are
              // emitted as normal items in this loop; the post-process at
              // the end resolves bodyChildUuids → bodyIndices and stamps
              // absorbed on the children so the top-level stream skips them.
              const argsRecord = part.args as Record<string, unknown>;
              const tail = extractAgentTail(part.structuredResult, part.result);
              const asyncAgent = part.asyncAgent;
              // Async Agent: the launch tool_result is only an acknowledgement;
              // running stays tail-less (so deriveStatus → running) until
              // task_notification / task_updated / task_status settles it.
              let tailResult: string | undefined = part.result;
              let tailIsError = part.isError === true;
              let tailStats = tail?.stats;
              let tailContent: string | undefined = tail?.content ?? part.result;
              if (asyncAgent) {
                if (asyncAgent.status === "running") {
                  tailResult = undefined;
                  tailIsError = false;
                  tailStats = undefined;
                  tailContent = undefined;
                } else {
                  const failed = asyncAgent.status === "failed";
                  const text =
                    asyncAgent.content ?? asyncAgent.error ?? (failed ? "Agent failed" : "");
                  const u = asyncAgent.usage;
                  tailResult = text;
                  tailIsError = failed;
                  tailStats = {
                    ...tail?.stats,
                    status: asyncAgent.status,
                    ...(u?.total_tokens != null ? { totalTokens: u.total_tokens } : {}),
                    ...(u?.tool_uses != null ? { totalToolUseCount: u.tool_uses } : {}),
                    ...(u?.duration_ms != null ? { totalDurationMs: u.duration_ms } : {}),
                  };
                  tailContent = text;
                }
              }
              // Split the part's raw snapshots for independent debug tooltips:
              // head = the Agent tool_use (the assistant message that invoked
              // the subagent); tail = the user tool_result carrying the
              // tool_use_result envelope. The subagent prompt echo and other
              // user-text messages belong to neither — body/tail already cover
              // their own raws, so the head stays lean. Tail is empty while
              // running.
              const partRaws = (part.rawSnapshots ??
                item._rawSnapshots) as SessionStreamServerMessage[];
              const isTailResultRaw = (m: SessionStreamServerMessage): boolean => {
                const r = m as Record<string, unknown>;
                if (r.type !== "user") return false;
                if (r.toolUseResult != null || r.tool_use_result != null) return true;
                const content = (m as { message?: { content?: unknown[] } }).message?.content;
                return (
                  Array.isArray(content) &&
                  content.some(
                    (b) =>
                      (b as Record<string, unknown>)?.type === "tool_result" &&
                      (b as Record<string, unknown>)?.tool_use_id === part.toolCallId,
                  )
                );
              };
              const tailRawMessages = partRaws.filter(isTailResultRaw);
              const headRawMessages = partRaws.filter(
                (m) => (m as Record<string, unknown>).type === "assistant",
              );
              const agentCustom: Record<string, unknown> = {
                sourceUuids: [...item.sourceUuids],
                _rawMessages: headRawMessages,
                tailRawMessages,
                systemMessageType: "agent-container",
                toolName: part.toolName,
                toolCallId: part.toolCallId,
                subagentType: argsRecord?.subagent_type,
                description: argsRecord?.description,
                args: part.args,
                argsText: part.argsText,
                tailResult,
                ...(part.resultImages ? { tailResultImages: part.resultImages } : {}),
                tailIsError,
                tailStats,
                tailContent,
                isInterrupted: part.isInterrupted === true,
                controlRequestId: part.controlRequestId,
                bodyChildUuids: part.bodyChildUuids ?? [],
                toolMessageId,
                ...(asyncAgent ? { asyncAgent } : {}),
                ...(part.progress ? { progress: part.progress } : {}),
              };
              messages.push({
                role: "system",
                content: [{ type: "text", text: "" }],
                metadata: { custom: agentCustom },
              });
            } else if (part.toolName === "ExitPlanMode") {
              // ExitPlanMode renders as its own head/body/tail container
              // (plan body + approve-with-mode / reject-with-feedback tail),
              // not the generic tool-card. controlRequestId (from a paired
              // control_request) marks the awaiting-confirmation state.
              const planArgs = part.args as Record<string, unknown>;
              const planCustom: Record<string, unknown> = {
                sourceUuids: [...item.sourceUuids],
                _rawMessages: part.rawSnapshots ?? item._rawSnapshots,
                systemMessageType: "exit-plan-mode",
                toolCallId: part.toolCallId,
                plan: planArgs?.plan,
                planFilePath: planArgs?.planFilePath,
                controlRequestId: part.controlRequestId,
                result: part.result,
                isError: part.isError === true,
                isOrphaned: part.isInterrupted === true,
                toolMessageId,
              };
              messages.push({
                role: "system",
                content: [{ type: "text", text: "" }],
                metadata: { custom: planCustom },
              });
            } else if (part.toolName === "AskUserQuestion") {
              // AskUserQuestion renders as its own dedicated card (structured
              // questions + submit/skip tail), unified with ExitPlanMode's
              // emission→router→card pipeline. controlRequestId (from a paired
              // control_request) marks the live awaiting state; its absence in
              // replay means history view. `args` is kept so the bridge submit
              // can restore {...args, answers} as the control_response updatedInput.
              const askArgs = part.args as Record<string, unknown> | undefined;
              const askCustom: Record<string, unknown> = {
                sourceUuids: [...item.sourceUuids],
                _rawMessages: part.rawSnapshots ?? item._rawSnapshots,
                systemMessageType: "ask-user-question",
                toolCallId: part.toolCallId,
                questions: Array.isArray(askArgs?.questions) ? askArgs.questions : [],
                args: askArgs ?? {},
                controlRequestId: part.controlRequestId,
                result: part.result,
                isError: part.isError === true,
                isOrphaned: part.isInterrupted === true,
                toolMessageId,
              };
              messages.push({
                role: "system",
                content: [{ type: "text", text: "" }],
                metadata: { custom: askCustom },
              });
            } else {
              const toolCustom: Record<string, unknown> = {
                sourceUuids: [...item.sourceUuids],
                _rawMessages: part.rawSnapshots ?? item._rawSnapshots,
                systemMessageType: "tool-card",
                toolName: part.toolName,
                toolCallId: part.toolCallId,
                args: part.args,
                argsText: part.argsText,
                result: part.result,
                ...(part.resultImages ? { resultImages: part.resultImages } : {}),
                isError: part.isError,
                isInterrupted: part.isInterrupted,
                skillContent: part.skillContent,
                controlRequestId: part.controlRequestId,
                toolMessageId,
                toolIndent: hasTextParts,
                ...(part.progress ? { progress: part.progress } : {}),
                ...(part.heartbeatElapsedSeconds !== undefined
                  ? { heartbeatElapsedSeconds: part.heartbeatElapsedSeconds }
                  : {}),
                ...(part.permissionDenied ? { permissionDenied: part.permissionDenied } : {}),
                ...(part.backgroundTask ? { backgroundTask: part.backgroundTask } : {}),
                // MCP Apps display tool（SEP-1865）：CLI 把 MCP tool result 的
                // structuredContent 原样透传进 tool_use_result envelope（web 宿主卡片唯一
                // 数据通道）。仅当 envelope 带 structuredContent 键时透传（普通 Bash 等工具
                // 的 envelope 无此键 → 卡片 metadata 零增量）。
                ...(part.structuredResult != null &&
                typeof part.structuredResult === "object" &&
                "structuredContent" in part.structuredResult
                  ? {
                      structuredContent: (part.structuredResult as { structuredContent: unknown })
                        .structuredContent,
                    }
                  : {}),
              };
              messages.push({
                role: "system",
                content: [{ type: "text", text: "" }],
                metadata: { custom: toolCustom },
              });
            }
          } else {
            textParts.push(part);
          }
        }
        flushText();

        // If the assistant item produced no messages at all (empty delta, no
        // tool-calls), emit an empty assistant bubble so it still appears in
        // the rendered list.  This preserves the pre-tool-independence
        // behavior for truly empty deltas.
        if (item.parts.length === 0) {
          const emptyBubble: ThreadMessageLike = {
            role: "assistant",
            content: [],
            metadata: { custom: { ...customBase } },
          };
          messages.push(enrichBubbleMetadata(emptyBubble));
        }

        // Attach api_errors to the last assistant bubble (if any).
        if (item.apiErrors.length > 0) {
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === "assistant") {
              let withErrors = messages[i];
              for (const err of item.apiErrors) {
                const attachment: ApiErrorAttachment = {
                  uuid: getMsgUuid(err) ?? undefined,
                  parentUuid: getMsgParentUuid(err) ?? undefined,
                  error: undefined,
                  text: extractApiErrorText(err),
                  raw: err,
                  resolution: "direct-parent",
                };
                withErrors = attachErrorToBubble(withErrors, attachment);
              }
              messages[i] = withErrors;
              break;
            }
          }
        }
        break;
      }
      case "user-prompt": {
        // 发图批：有图 → image parts 在前 + 可选文本块（UserImageView 消费）；无图维持
        // 字符串 content（现状零变化）。
        const hasImages = (item.images?.length ?? 0) > 0;
        messages.push(
          enrichBubbleMetadata({
            role: "user",
            content: hasImages
              ? [
                  ...item.images!.map((img) => ({
                    type: "image" as const,
                    image: img.dataUrl,
                  })),
                  ...(item.text ? [{ type: "text" as const, text: item.text }] : []),
                ]
              : item.text,
            metadata: {
              custom: {
                sourceUuids: [...item.sourceUuids],
                _rawMessages: item._rawSnapshots,
              },
            },
          }),
        );
        break;
      }
      case "compact-block": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "compact-block",
              trigger: item.trigger,
              ...(item.preTokens != null ? { preTokens: item.preTokens } : {}),
              ...(item.postTokens != null ? { postTokens: item.postTokens } : {}),
              ...(item.durationMs != null ? { durationMs: item.durationMs } : {}),
              ...(item.messagesSummarized != null
                ? { messagesSummarized: item.messagesSummarized }
                : {}),
              ...(item.summaryText != null ? { summaryText: item.summaryText } : {}),
              attachments: item.attachments,
            },
          },
        });
        break;
      }
      case "result-error": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: item.text }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "error",
            },
          },
        });
        break;
      }
      case "batch-boundary": {
        // Draw the divider only when a visible neighbor exists on either side.
        // Boundaries themselves are not "visible content".
        const prev = messages[messages.length - 1];
        const prevVisible =
          !!prev &&
          (prev.metadata?.custom as Record<string, unknown> | undefined)?.systemMessageType !==
            "batch-boundary";
        // Look ahead for the next visible item (skip boundaries).
        let nextVisible = false;
        for (let j = itemIdx + 1; j < renderItems.length; j++) {
          if (renderItems[j].kind === "batch-boundary") continue;
          nextVisible = true;
          break;
        }
        if (prevVisible || nextVisible) {
          messages.push(makeBoundaryDivider());
        }
        break;
      }
      case "attachment": {
        messages.push(item.bubble);
        break;
      }
      case "mode-change": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "mode-change",
              mode: item.mode,
            },
          },
        });
        break;
      }
      case "vcs-change": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "vcs-change",
              vcsKind: item.vcsKind,
              branch: item.branch,
            },
          },
        });
        break;
      }
      case "informational": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "informational",
              text: item.text,
              ...(item.level ? { level: item.level } : {}),
            },
          },
        });
        break;
      }
      case "command-output": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "command-output",
              commandName: item.commandName,
              args: item.args,
              stdout: item.stdout,
              stderr: item.stderr,
              input: item.input,
              sourceType: item.sourceType,
            },
          },
        });
        break;
      }
      case "model-change": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "model-change",
              echoLabel: item.echoLabel,
            },
          },
        });
        break;
      }
      case "compact-abort": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "compact-abort",
              source: item.source,
            },
          },
        });
        break;
      }
      case "hook-event": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "hook-card",
              hookName: item.hookName,
              hookEvent: item.hookEvent,
              output: item.output,
              stderr: item.stderr,
              exitCode: item.exitCode,
              outcome: item.outcome,
            },
          },
        });
        break;
      }
      case "gen-ui-widget": {
        messages.push({
          role: "system",
          content: [{ type: "text", text: "" }],
          metadata: {
            custom: {
              sourceUuids: [...item.sourceUuids],
              _rawMessages: item._rawSnapshots,
              systemMessageType: "gen-ui-widget",
              genUiPath: item.path,
              genUiTitle: item.title,
              genUiMode: item.mode,
            },
          },
        });
        break;
      }
      case "turn-end": {
        // Stamp per-turn stats onto the turn's last assistant bubble (the
        // footer caption), scoped to this turn's message range so we never
        // reach across a prior turn boundary. Mirrors applyToolResultsToMessages'
        // retroactive mutate of an already-emitted assistant message. The
        // boundary itself is still recorded below for applyToolLifecycle.
        if (item.turnStats) {
          const startIdx =
            turnEndBoundaries.length > 0 ? turnEndBoundaries[turnEndBoundaries.length - 1] : 0;
          for (let i = messages.length - 1; i >= startIdx; i--) {
            if (messages[i].role === "assistant") {
              const prev = messages[i];
              messages[i] = {
                ...prev,
                metadata: {
                  ...prev.metadata,
                  custom: {
                    ...(prev.metadata?.custom as Record<string, unknown> | undefined),
                    turnStats: item.turnStats,
                  },
                },
              };
              break;
            }
          }
        }
        // No bubble — record the turn boundary for applyToolLifecycle.
        turnEndBoundaries.push(messages.length);
        break;
      }
      case "fallback": {
        messages.push(item.ui);
        break;
      }
    }
  }

  // Post-process: assign toolGroupPosition for consecutive tool-cards
  // sharing the same message.id so the UI can merge them into a list.
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const custom = msg.metadata?.custom as Record<string, unknown> | undefined;
    if (custom?.systemMessageType !== "tool-card") continue;
    const curId = custom.toolMessageId as string;
    const prevCustom =
      i > 0 ? (messages[i - 1].metadata?.custom as Record<string, unknown> | undefined) : undefined;
    const nextCustom =
      i < messages.length - 1
        ? (messages[i + 1].metadata?.custom as Record<string, unknown> | undefined)
        : undefined;
    const prevSameGroup =
      prevCustom?.systemMessageType === "tool-card" && prevCustom.toolMessageId === curId;
    const nextSameGroup =
      nextCustom?.systemMessageType === "tool-card" && nextCustom.toolMessageId === curId;
    if (!prevSameGroup && !nextSameGroup) custom.toolGroupPosition = "solo";
    else if (!prevSameGroup && nextSameGroup) custom.toolGroupPosition = "first";
    else if (prevSameGroup && nextSameGroup) custom.toolGroupPosition = "middle";
    else custom.toolGroupPosition = "last";
    // Indent propagates from first to rest in same group.
    if (prevSameGroup) custom.toolIndent = prevCustom?.toolIndent;
  }

  // Post-process: resolve Agent container body. For each agent-container head,
  // map its bodyChildUuids → global message indices (bodyIndices), and stamp
  // absorbed on those children so the top-level render skips them — the
  // AgentContainer renders them inside its body instead. Atomic within this
  // single renderChatStream pass.
  // Map each source uuid → ALL render indices that carry it. A merged body
  // item (subagent's same-turn tool_uses share message.id) renders as several
  // tool-card messages, each carrying the item's sourceUuids — so one uuid
  // spans multiple indices, and the body must own all of them.
  const uuidToIndices = new Map<string, number[]>();
  for (let i = 0; i < messages.length; i++) {
    const custom = messages[i].metadata?.custom as Record<string, unknown> | undefined;
    const uuids = custom?.sourceUuids as string[] | undefined;
    if (uuids) {
      for (const u of uuids) {
        let list = uuidToIndices.get(u);
        if (!list) {
          list = [];
          uuidToIndices.set(u, list);
        }
        list.push(i);
      }
    }
  }
  for (const msg of messages) {
    const custom = msg.metadata?.custom as Record<string, unknown> | undefined;
    if (custom?.systemMessageType !== "agent-container") continue;
    const childUuids = (custom.bodyChildUuids as string[] | undefined) ?? [];
    const bodyIndices: number[] = [];
    for (const u of childUuids) {
      const idxs = uuidToIndices.get(u);
      if (!idxs) continue;
      for (const idx of idxs) {
        if (bodyIndices.includes(idx)) continue;
        bodyIndices.push(idx);
        const childCustom = messages[idx]?.metadata?.custom as Record<string, unknown> | undefined;
        if (childCustom) {
          childCustom.absorbed = true;
          childCustom.absorbedBy = custom.toolCallId;
        }
      }
    }
    custom.bodyIndices = bodyIndices;
  }

  return applyToolLifecycle(messages, turnEndBoundaries, { isResume: !!opts?.isResume }).messages;
}

export function useClaudeSession(
  projectName: string,
  sessionId: string,
  initialModel?: string,
  initialPermissionMode?: string,
  // composer 附件接线（发图批）：ref 持有（onNew 依赖稳定），发送瞬间取快照组帧。
  // onModeConflict（多端跟随，2026-10-16）：另一端把会话切成 terminal 形态后，本端重连撞
  // open() 的 terminal 守卫（SESSION_STATE_CONFLICT）→ 停止重连 + 通知外层失效 detail。
  options?: {
    takePendingAttachments?: () => PendingAttachments | null;
    // 画布选区待发上下文（M3）：发送瞬间取走并入 prompt（同附件快照模式）。
    takePendingModelContext?: () => CanvasSelectionContext | null;
    clearPendingModelContext?: () => void;
    clearPendingAttachments?: () => void;
    onModeConflict?: () => void;
  },
) {
  const [connectionVersion, setConnectionVersion] = useState(0);

  // ── Unified message state ──────────────────────────────────────────
  // ── Unified raw message state ────────────────────────────────────
  const [rawMessages, setRawMessages] = useState<SessionStreamServerMessage[]>([]);
  const rawMessagesRef = useRef<SessionStreamServerMessage[]>([]);
  useEffect(() => {
    rawMessagesRef.current = rawMessages;
  }, [rawMessages]);
  // rendered 空间的镜像（commit 后由 effect 写入）：WS effect 闭包捕获 mount 渲染的
  // 空数组，session_init delta 分支的 deltaEnter.from 必须读镜像——恢复场景 effect
  // 不重跑、闭包不重建，读闭包变量会把整个恢复窗口套上淡入动画（连接级重连碰巧正确，
  // 因为重连 effect 重跑时闭包恰好是断线前最新渲染值）。
  const renderedMessagesRef = useRef<ThreadMessageLike[]>([]);
  const messageMapRef = useRef<Map<string, SessionStreamServerMessage>>(new Map());
  const historyBatchRef = useRef<SessionStreamServerMessage[] | null>(null);
  const liveBatchRef = useRef<SessionStreamServerMessage[] | null>(null);
  // Server-authoritative: whether this session instance was spawned with --resume.
  // Populated on session_init; used at history_end to decide orphan marking.
  const isResumeRef = useRef(false);
  // rawMessages index where the live + instantaneous region begins (= history
  // segment length). Set at history_end (history is 1:1 appended by processBatch,
  // so batch.length is the exact live-region start). Reset on session_init. Used
  // to scope computeRunningCount / deriveLiveThinkingTokens to live+instantaneous
  // only — history (JSONL archive) has no `result` and must not drive running.
  // Like isResumeRef, this is a ref coupled to rawMessages changes (history_end
  // sets it synchronously right before processBatch's setRawMessages triggers a
  // re-render), so it intentionally is not a useMemo dependency.
  const liveStartRef = useRef(0);

  // ── Queued-command state（服务端快照驱动）──────────────────────────
  // 排队状态由 api relay 服务端维持（queue-state serverization），web 消费
  // queue_state 全量快照帧整体替换。ref 是唯一真相，state 是渲染镜像——
  // cancelQueuedEntry 的乐观移除与重发整体替换仍走本地路径（帧语义所有端同构），
  // 二者共用 setQueuedCommandsSync 单点双写，避免 ref/state 漂移。
  const queuedCommandsRef = useRef<ClaudeQueuedCommand[]>([]);
  const [queuedCommands, setQueuedCommands] = useState<ClaudeQueuedCommand[]>([]);
  // 撤单条的重发闭包（cancel_queued 全清后按序重发剩余条目）——闭包由
  // cancelQueuedEntry 构造（可达 sendToSocket），Pass 1 cancel_queued case 消费。
  // 走 ref 桥接：sendToSocket 定义在 applyMessageScalarState 之后，后者若直接
  // 引用前者（useCallback deps 数组求值）会 TDZ。
  const queuedResendRef = useRef<(() => void) | null>(null);
  // 冻结队列（M2 停止 = 冻结）：queue_held 快照整体替换（同 queue_state 家族）。
  // 快照帧同时是「停止已生效」的客户端回执（stopPendingRef 见 onCancel 注释）。
  const [heldCommands, setHeldCommands] = useState<ClaudeQueuedCommand[]>([]);
  // 恢复重发闭包（resumeHeld 构造，queue_held 空快照到达后消费）——必须等 api
  // 清 held 的空快照确认后再重发：早发会被 api 侧未清的 hold 状态竞态。
  const heldResendRef = useRef<(() => void) | null>(null);
  // 本地停止未确认标志：onCancel 置位，收到 queue_held 帧消费（设 interruptAtIndex
  // 收口 running）。重连种子不误收口（resetSessionState 清 ref）。
  const stopPendingRef = useRef(false);
  const setQueuedCommandsSync = useCallback(
    (updater: (prev: ClaudeQueuedCommand[]) => ClaudeQueuedCommand[]) => {
      queuedCommandsRef.current = updater(queuedCommandsRef.current);
      setQueuedCommands(queuedCommandsRef.current);
    },
    [],
  );

  // ── Shared helper: push a bubble + drain pending API errors ──

  // ── Content message handlers ──

  // bridgeRef lets applyMessageScalarState (defined above the `bridge` useMemo)
  // reach the current onCompact handler the route injected into bridge, without
  // hitting the const TDZ between applyMessageScalarState and bridge.
  const bridgeRef = useRef<ClaudeBridge | null>(null);

  // composer 附件接线（发图批）：ref 持有 options，onNew 依赖保持 [sendToSocket] 不变。
  const pendingAttachmentsRef = useRef(options);
  pendingAttachmentsRef.current = options;
  // 画布选区待发上下文（M3）同款 ref 镜像。
  const pendingModelContextRef = useRef(options);
  pendingModelContextRef.current = options;
  // onModeConflict 同样经 ref 进 WS effect 闭包（回调身份不稳定，不能进依赖）。
  const onModeConflictRef = useRef(options?.onModeConflict);
  onModeConflictRef.current = options?.onModeConflict;

  // ── Scalar state updater ──────────────────────────────────────────
  // Applies per-message scalar state updates (tasks, model, etc.).
  // Bubble/visibility decisions are handled by renderChatStream, not here.
  const applyMessageScalarState = useCallback(
    (msg: SessionStreamServerMessage) => {
      const sm = msg as Record<string, unknown>;

      // result（turn 结束）→ 清空瞬时重试状态。api_retry 一旦有了结果就无意义；
      // 倒计时 effect 是兜底，这里让 turn 结束时立即消失，不等倒计时。result 在
      // Pass-1 无其他 scalar 处理（usage/cost 在 Pass-2），故直接 return。assistant
      // 的清空合并进下方现有 assistant 分支（它还负责 extractTaskOps/plan mode，
      // 不能在此提前 return 抢占，否则 task ops 永远不提取）。
      if (msg.type === "result") {
        setRetryInfo(null);
        return;
      }

      // system.init
      if (msg.type === "system" && sm.subtype === "init") {
        const init = msg as {
          model?: string;
          permissionMode?: string;
          slash_commands?: string[];
          skills?: string[];
          mcp_servers?: Array<{ name?: string }>;
        };
        if (init.model) {
          setResolvedModel(init.model);
        }
        if (init.permissionMode) setPermissionMode(init.permissionMode);
        if (init.mcp_servers?.length) {
          setMcpServers(init.mcp_servers.map((s) => s.name ?? "").filter(Boolean));
        }
        return;
      }

      // system.seed_init: scalar seed injected on replay. Carries only
      // model/permissionMode/contextUsage (tools/skills/mcp come from the REST
      // catalog, not the seed). Distinct subtype from live system.init so this
      // folds scalar state without the full init payload.
      if (msg.type === "system" && sm.subtype === "seed_init") {
        const seed = msg as {
          model?: string;
          modelAlias?: string;
          permissionMode?: string;
          contextUsage?: ClaudeContextUsage;
        };
        // currentModel 只收 alias（REST 种子 / seed_init / switchModel / typed set-echo），
        // 优先 seed.modelAlias（服务端始终 alias 语义）；system.init 的 concrete model 不进
        // currentModel——opusplanActive 由 isOpusplanBase(currentModel) 纯派生，无探测。
        // resolvedModel 仍用 model（spinner baseline，值 alias/concrete 混皆可）。
        if (seed.modelAlias ?? seed.model) setCurrentModel(seed.modelAlias ?? seed.model);
        if (seed.model) setResolvedModel(seed.model);
        if (seed.permissionMode) setPermissionMode(seed.permissionMode);
        if (seed.contextUsage) setContextUsage(seed.contextUsage);
        return;
      }

      // system.context_usage: 服务端合成的上下文占用明细标量广播（broadcast-only，
      // 不进 liveLines/history——持久值由 seed_init.contextUsage 回放恢复）。
      // scalar-only：折标量即 return，不产渲染 item。
      if (msg.type === "system" && sm.subtype === "context_usage") {
        const frame = msg as ClaudeContextUsageChanged;
        // 字段守卫（对齐 seed path 的 if (seed.contextUsage)）：缺字段会让
        // pct = NaN 渲染进环弧 dasharray 与百分比文本。
        if (frame.contextTokens === undefined || frame.contextWindow === undefined) return;
        // 帧不带 categories（stdout 折算帧）时保留上一次分类——否则 turn 中途的折算帧
        // 会把控制帧带来的分类打掉，浮层在「分类 ↔ 四行」间闪变，turn 结束才变回。
        setContextUsage((prev) => ({
          contextTokens: frame.contextTokens,
          inputTokens: frame.inputTokens,
          cacheCreationTokens: frame.cacheCreationTokens,
          cacheReadTokens: frame.cacheReadTokens,
          outputTokens: frame.outputTokens,
          contextWindow: frame.contextWindow,
          categories: frame.categories ?? prev?.categories,
        }));
        return;
      }

      // cost-state: CLI 2.1.299+ 会话累计费用/用量标量帧。latest-wins：每帧整体覆盖
      // （帧自带全量累计值，无 delta 合并）。totalCostUSD 字段守卫（缺字段没有展示价值）。
      if (msg.type === "cost-state") {
        const frame = msg as ClaudeCostState;
        if (typeof frame.totalCostUSD === "number") setCostState(frame);
        return;
      }

      // system.api_retry: 纯实时流重试信号（不进 JSONL，回放看不到）。合并为单个
      // retryInfo 标量驱动 RetryIndicator——网络波动常连续多条（attempt 1→max），
      // 逐条 inline 会刷屏，故只更新标量、不在 normalizeChatStream 产 item。
      // 字段映射抽 deriveRetryInfo 纯函数（对齐 deriveLiveThinkingTokens）。
      if (msg.type === "system" && sm.subtype === "api_retry") {
        const info = deriveRetryInfo(msg);
        if (info) setRetryInfo(info);
        return;
      }

      // Task state
      if (
        msg.type === "system" &&
        (sm.subtype === "task_started" ||
          sm.subtype === "task_updated" ||
          sm.subtype === "task_notification")
      ) {
        const ops = extractTaskOps(msg);
        if (ops.length > 0) setTasks((prev) => ops.reduce(applyTaskSystemMessage, prev));
        return;
      }

      // Compact state
      if (msg.type === "system" && isCompactBoundarySubtype(sm.subtype as string | undefined)) {
        compactActiveRef.current = true;
        bridgeRef.current?.onCompact?.({ phase: "end" });
        return;
      }

      // SessionStart:compact hook_response → compact hook finished, the summary
      // is about to be written. Advances the progress card's stage.
      if (msg.type === "system" && sm.subtype === "hook_response") {
        const hm = msg as { hook_name?: string };
        if (hm.hook_name?.startsWith("SessionStart:compact")) {
          bridgeRef.current?.onCompact?.({ phase: "progress", stage: "summarizing" });
        }
        return;
      }

      // system.status: 权限模式切换的权威实时信号；compact 变体（compacting /
      // compact_result）在此驱动 onCompact 生命周期（renderChatStream 仍跳过它们）。
      if (msg.type === "system" && sm.subtype === "status") {
        const s = msg as { permissionMode?: string; status?: string; compact_result?: string };
        if (s.status === "compacting") {
          // Fresh compaction: clear any stale user-interrupt flag so a later
          // natural failure isn't mislabeled as "stopped".
          compactInterruptedRef.current = false;
          bridgeRef.current?.onCompact?.({ phase: "start" });
          return;
        }
        if (s.compact_result === "failed") {
          // Distinguish user-initiated stop (interrupted) from a natural failure:
          // onCancel set the flag when the user pressed stop during this compaction.
          const userStopped = compactInterruptedRef.current;
          compactInterruptedRef.current = false;
          bridgeRef.current?.onCompact?.({
            phase: "end",
            error: userStopped ? "interrupted" : "failed",
          });
          return;
        }
        if (s.permissionMode) setPermissionMode(s.permissionMode);
        return;
      }

      // permission-mode
      if (msg.type === "permission-mode") {
        setPermissionMode((msg as { permissionMode: string }).permissionMode);
        return;
      }

      // control_response: CLI's reply to client-initiated control_request actions
      // (set_model / set_permission_mode / interrupt). Match by request_id and
      // apply/rollback the corresponding scalar state. Responses to CLI-initiated
      // can_use_tool requests are sent by us, never received, so they never
      // reach this handler.
      if (msg.type === "control_response") {
        const r = msg as unknown as ClaudeControlResponse;
        const requestId = r.response?.request_id;
        if (!requestId) return;
        const pending = pendingControlRequestsRef.current.get(requestId);
        if (!pending) return;
        setPendingControlRequests((prev) => {
          const next = new Map(prev);
          next.delete(requestId);
          return next;
        });
        switch (pending.kind) {
          case "set_model":
            if (r.response.subtype === "success") {
              setResolvedModel(currentModelRef.current);
              setModelSwitchVersion((v) => v + 1);
            } else if (pending.priorModel != null) {
              setCurrentModel(pending.priorModel);
              setResolvedModel(pending.priorModel);
            }
            break;
          case "set_permission_mode":
            if (r.response.subtype === "error" && pending.priorMode != null) {
              setPermissionMode(pending.priorMode);
            }
            break;
          case "interrupt":
            if (r.response.subtype === "success") {
              // setRawMessages runs before applyMessageScalarState, so the
              // control_response message is already the last item in rawMessages.
              setInterruptAtIndex(rawMessagesRef.current.length - 1);
            }
            break;
          case "cancel_queued":
            // 撤回回执（实测形状：cancel_queued:true → {still_queued:[],
            // cancelled:[被清 uuid]}；for_user_message_uuids → {still_queued,
            // turn}——双形态都不产气泡，skip 判定两字段同守）。success 时 CLI
            // 队列已全清（cancel_queued:true = interrupt 执行中 + 清队列，v3 探
            // 针实锤被 started 的命令也产生 cancelled），此处消费重发闭包按序重
            // 发剩余条目——必须等响应再重发：早于 cancel_queued 到达 CLI 会被
            // 它一并清掉。error 时闭包作废不重发（CLI 队列未清，剩余条目仍在
            // 原队列；被撤条目保持乐观移除，started 后流里自然呈现——plan
            // 「不做」节拍板静默）。
            if (r.response.subtype === "success") queuedResendRef.current?.();
            queuedResendRef.current = null;
            break;
        }
        return;
      }

      // mode: skip
      if (msg.type === "mode") return;

      // ai-title
      if (msg.type === "ai-title") {
        const title = (msg as { aiTitle: string }).aiTitle;
        if (title !== lastAiTitleRef.current) {
          lastAiTitleRef.current = title;
          setAiTitle(title);
        }
        return;
      }

      // agent-name
      if (msg.type === "agent-name") {
        const name = (msg as { agentName: string }).agentName;
        if (name !== lastAgentNameRef.current) {
          lastAgentNameRef.current = name;
          setAgentName(name);
        }
        return;
      }

      // queue-operation
      if (msg.type === "queue-operation") {
        setInputQueue((prev) => applyQueueOperation(prev, msg));
        return;
      }

      // queue_state（排队状态服务端化的快照帧）：全量快照语义——整体替换本地
      // 队列。来源 = api 写 gate 的入队/移除广播 + 重连种子快照（live_end 后）。
      // 仅快照到达驱动状态；command_lifecycle 的清理职责已上收 api relay。
      if (msg.type === "queue_state") {
        setQueuedCommandsSync(() => msg.entries);
        return;
      }

      // queue_held（停止冻结快照，M2）：整体替换冻结列表（同 queue_state 快照语义）。
      // 本帧同时承载两个确认语义：
      // ① stopPendingRef 在场 = 本端发起的停止已生效 → 收口 running 指示
      //    （interruptAtIndex = 当前 raw 末尾，与旧 interrupt ack 虚拟收口同款）；
      // ② heldResendRef 在场 = 恢复请求已被 api 确认（held 已清）→ 按序重发冻结
      //    条目（新 uuid，CLI 视作新命令；turn 已停时 gate 不登记、CLI 直接执行）。
      // 重连种子也走本帧——ref 已被 resetSessionState 清空 → 只更新列表。
      if (msg.type === "queue_held") {
        setHeldCommands(msg.entries);
        if (stopPendingRef.current) {
          stopPendingRef.current = false;
          setInterruptAtIndex(rawMessagesRef.current.length - 1);
        }
        if (heldResendRef.current) {
          const resend = heldResendRef.current;
          heldResendRef.current = null;
          resend();
        }
        return;
      }

      // command_lifecycle（CLI 命令队列生命周期遥测；投影层 skip 不产气泡）：
      // 清理职责已上收 api relay（v2），web 只 skip——回归 v1 前的纯 skip 族。
      if (msg.type === "command_lifecycle") {
        return;
      }

      // last-prompt
      if (msg.type === "last-prompt") {
        setLastPrompt((msg as { lastPrompt: string }).lastPrompt);
        setSessionLeafUuid((msg as { leafUuid?: string }).leafUuid ?? null);
        return;
      }

      // attachment: apply stateOps (bubble is handled by renderChatStream)
      if (msg.type === "attachment") {
        const result = handleAttachment(msg as ClaudeAttachment);
        if (result.stateOps) {
          const ops = result.stateOps;
          if (ops.permissionMode) setPermissionMode(ops.permissionMode);
          if (ops.replaceTasks) setTasks(ops.replaceTasks);
          if (ops.taskStatus)
            setTasks((prev) =>
              prev.map((t) =>
                t.id === ops.taskStatus!.id
                  ? {
                      ...t,
                      status: normalizeAttachmentTaskStatus(ops.taskStatus!.status),
                      description: ops.taskStatus!.description,
                    }
                  : t,
              ),
            );
          if (ops.mcpServersAdd)
            setMcpServers((prev) => [...new Set([...prev, ...ops.mcpServersAdd!])]);
        }
        return;
      }

      // assistant: extract task ops + detect plan mode entry. 也是重试成功的
      // 信号 → 清空瞬时重试状态（对齐 result 分支；api_retry 有了真实回复即无意义）。
      // Visibility/bubble decisions live in renderChatStream, not here.
      if (msg.type === "assistant") {
        setRetryInfo(null);
        if (isExternalApiErrorMessage(msg)) return;
        if (isSyntheticAssistantMessage(msg)) {
          const body = extractSyntheticBody(msg);
          // typed `/model X` set echo → update currentModel (dropdown switches
          // go through control_request, not here). opusplanActive derives purely
          // from currentModel via the effect below — no probe.
          const setAlias = parseModelSetAlias(body);
          if (setAlias) {
            setCurrentModel(setAlias);
          }
          return;
        }
        const ops = extractTaskOps(msg);
        if (ops.length > 0) setTasks((prev) => ops.reduce(applyTaskSystemMessage, prev));
        if (hasToolUseNamed(msg, "EnterPlanMode")) setPermissionMode("plan");
        return;
      }

      // system.skill_catalog_changed: /reload-skills succeeded server-side.
      // Invalidate the REST catalog query — it re-fetches with the refreshed disk
      // scan. No payload on the message by design (broadcast-only notification).
      if (msg.type === "system" && sm.subtype === "skill_catalog_changed") {
        const catalogKey = [
          "projects",
          projectName,
          "agent-sessions",
          sessionId,
          "skill-slash-catalog",
        ];
        // hadCached confirms the adapter's queryClient singleton matches the one
        // the catalog useQuery registered against (false ⇒ HMR instance split).
        if (isSocketLoggingEnabled())
          console.log(
            "[claude-adapter] skill_catalog_changed hadCached",
            queryClient.getQueryData(catalogKey) != null,
          );
        queryClient.invalidateQueries({ queryKey: catalogKey });
        return;
      }

      // system.vcs_state_changed: agent 在会话内执行了 git 操作（commit/push/
      // merge/rebase）。Invalidate the Git workspace queries so status/log/
      // ahead-behind/diff reflect the new state without manual refresh. The
      // in-stream notice is a normalize-time vcs-change item; this branch only
      // owns the data refresh.
      if (msg.type === "system" && sm.subtype === "vcs_state_changed") {
        queryClient.invalidateQueries({ queryKey: ["projects", projectName, "git"] });
        queryClient.invalidateQueries({
          queryKey: ["projects", projectName, "workbench-git-left"],
        });
        return;
      }

      // user: a TaskCreate tool_result carries the REAL task id in the
      // structured result envelope (camelCase `toolUseResult` on JSONL/replay,
      // snake_case `tool_use_result` on live stdout — extractTaskIdAssignment
      // handles both). Backfill the temporary task (created with tool_use_id as
      // its id) so a later TaskUpdate(taskId=real id) can match it. Other user
      // messages (prompts, non-Task tool_results) yield no assignment.
      if (msg.type === "user") {
        const assign = extractTaskIdAssignment(msg);
        if (assign) {
          setTasks((prev) =>
            prev.map((t) => (t.id === assign.toolUseId ? { ...t, id: assign.taskId } : t)),
          );
        }
        return;
      }

      // The remaining types (system, result, file-history-snapshot,
      // control_request) carry no scalar state. Bubble/visibility decisions for
      // them live entirely in renderChatStream. control_request attaches its
      // request_id to the matching tool-call part in normalizeChatStream.
    },
    [projectName, sessionId, setQueuedCommandsSync],
  );

  // rawMessages 的统一追加口：所有批量/单条/合成(divider)追加都走这里，让 rawCountRef
  // 在 updater 内同步推进——同宏任务连续处理多 batch 时 state.length 不可靠（见上）。
  const appendRawMessages = useCallback((msgs: SessionStreamServerMessage[]) => {
    setRawMessages((prev) => [...prev, ...msgs]);
  }, []);

  const processBatch = useCallback(
    (rawMsgs: SessionStreamServerMessage[]) =>
      timed(
        "processBatch",
        () => {
          // delta 重连的防御去重：服务端仍下发了客户端已持有的 uuid → skip（正常路径
          // 不触发；全量重放时 map 刚被 reset 清空、filter 为恒等，行为不变）。
          const batch = deltaReplayRef.current
            ? rawMsgs.filter((m) => {
                const uuid = getMessageUuid(m);
                return !(uuid && messageMapRef.current.has(uuid));
              })
            : rawMsgs;
          // Phase 1: register all uuids + advance the reconnect anchor. 按到达序
          // append，循环结束时 cursor 严格 = 最后一条带 uuid 的行。
          for (const m of batch) {
            const uuid = getMessageUuid(m);
            if (uuid) {
              messageMapRef.current.set(uuid, m);
              cursorRef.current = uuid;
            }
          }
          appendRawMessages(batch);
          // Phase 2: update scalar state for each message in the batch
          for (const m of batch) {
            applyMessageScalarState(m);
          }
        },
        rawMsgs.length,
      ),
    [applyMessageScalarState, appendRawMessages],
  );

  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 连续重连次数（scheduleReconnect 递增；session_init 到达 / 会话切换归零）——驱动退避。
  const reconnectAttemptRef = useRef(0);
  // Index of the last confirmed interrupt control_response, or undefined. When
  // set, computeRunningCount treats that message position as a turn-close
  // boundary (the CLI replies control_response — not result — to an interrupt).
  const [interruptAtIndex, setInterruptAtIndex] = useState<number | undefined>();
  const isRunning = useMemo(
    () =>
      computeRunningCount(rawMessages, {
        liveStart: liveStartRef.current,
        interruptAtIndex,
      }) > 0,
    [rawMessages, interruptAtIndex],
  );
  const liveThinkingTokens = useMemo(
    () => deriveLiveThinkingTokens(rawMessages, { liveStart: liveStartRef.current }),
    [rawMessages],
  );
  const [loading, setLoading] = useState(true);
  // 直接连接状态（onopen/onclose 驱动，不用 lastPong 推断）——供 composer 门控：
  // 断开时禁用输入 + 提示「重连中」，消息留框不丢，避免 half-open 黑洞期间静默发送。
  const [connected, setConnected] = useState(false);
  // Pending live_end: set synchronously when the live batch ends, consumed by the
  // deferred-loading effect to flip loading=false on the next render.
  const liveEndPendingRef = useRef(false);
  const [currentModel, setCurrentModel] = useState<string | undefined>();
  const [resolvedModel, setResolvedModel] = useState<string | undefined>(initialModel);
  const [modelSwitchVersion, setModelSwitchVersion] = useState(0);
  const [permissionMode, setPermissionMode] = useState<string | undefined>(initialPermissionMode);
  // 上下文占用明细标量（统一会话标量管道第一个标量）：live 靠 context_usage 帧、
  // 回放靠 seed_init.contextUsage 恢复；均为 broadcast-only 标量，无渲染 item。
  const [contextUsage, setContextUsage] = useState<ClaudeContextUsage | undefined>();
  // 会话累计费用/用量标量（CLI 2.1.299+ cost-state）：live 靠 WS 帧 latest-wins；回放靠
  // liveLines 重放恢复（relay 保留该帧）。消费面 = ℹ 信息面「累计费用」行（bridge.getCostState）。
  const [costState, setCostState] = useState<ClaudeCostState | undefined>();
  const costStateRef = useRef(costState);
  costStateRef.current = costState;
  // opusplanActive: whether currentModel is the opusplan alias. Derived purely
  // from currentModel (effect below) — no network probe.
  const [opusplanActive, setOpusplanActive] = useState<boolean | undefined>();
  const [aiTitle, setAiTitle] = useState<string | null>(null);
  const [agentName, setAgentName] = useState<string | null>(null);
  const lastAiTitleRef = useRef<string | null>(null);
  const lastAgentNameRef = useRef<string | null>(null);
  // Refs mirror the latest state so callbacks/useMemo with empty deps don't
  // close over stale values.
  const currentModelRef = useRef(currentModel);
  const permissionModeRef = useRef(permissionMode);
  const pendingControlRequestsRef = useRef<Map<string, PendingControlAction>>(new Map());

  const [pendingControlRequests, setPendingControlRequests] = useState<
    Map<string, PendingControlAction>
  >(new Map());

  useEffect(() => {
    if (initialModel !== undefined && resolvedModel === undefined) {
      setResolvedModel(initialModel);
    }
  }, [initialModel, resolvedModel]);
  useEffect(() => {
    currentModelRef.current = currentModel;
  }, [currentModel]);
  useEffect(() => {
    permissionModeRef.current = permissionMode;
  }, [permissionMode]);
  useEffect(() => {
    pendingControlRequestsRef.current = pendingControlRequests;
  }, [pendingControlRequests]);
  useEffect(() => {
    if (initialPermissionMode !== undefined && permissionMode === undefined) {
      setPermissionMode(initialPermissionMode);
    }
  }, [initialPermissionMode, permissionMode]);

  const cursorRef = useRef<string | null>(null);
  // ── 跨 remount 回放缓存（claude-replay-cache.ts）──
  // 锚 + raw 窗口持久化到 IndexedDB（2026-10-26 自 localStorage 迁入，存储层
  // replay-cache-store.ts），remount 恢复后 WS 带 since → 服务端 delta 只补
  // 离开期间的增量（连接级 delta 的锚活在内存，页面级重建后必全量——用户观察的「每次
  // 重连都从旧的地方加载到最新」缺口）。行采集在 ingestion 侧（原始 JSON 行，不含
  // batch_boundary 合成 divider），恢复 = 逐行 parse 走现有 processBatch，零新处理路径。
  // 本会话累计的原始行窗口：flush 时整体落盘（截头/字节 cap/LRU 在 cache 层做）。
  const replayLinesRef = useRef<string[]>([]);
  const replayKeyRef = useRef<string | null>(null);
  // 会话代数：切会话/重挂载 ++，旧会话的已排队 flush 回调执行时发现 gen 漂移即丢弃
  //（数据已由切会话分支的同步 flush 落盘）——flush 总读当前 ref，gen 是唯一的串档防线。
  const replayGenRef = useRef(0);
  // 自上次落盘以来行窗口是否有变化：恢复置 true（内容就是盘上的），采集置 false——
  // 恢复后的到点 flush 不重写同一份数据。
  const replayCleanRef = useRef(true);
  // 内存窗口的字符总量（与落盘同一口径）：采集侧按「行数 + 字符」双 cap 裁剪，防大
  // tool_result 让常驻 ref 无界增长（此前字符 cap 只作用于落盘副本，从不回写）。
  const replayCharsRef = useRef(0);
  // 毒化：窗口内出现单行超预算的原始行（真实 JSONL 有 MB 级 tool_result）时，行数/字符
  // cap 的「至少保留一行」兜底会让它击穿全部预算——常驻内存 + 落盘 entry 超预算触发全局
  // 淘汰误删其他会话缓存 + 反复 stringify 浪费。处置 = 整窗放弃（清盘 + 本会话不再采集
  // 落盘），remount 自然走全量——缓存是增强能力，不能安全缓存就明确不缓存。大行在 JSONL
  // 里永久存在，重放还会再遇到它：clearReplayCache 立持久墓碑挡住后续所有写（含跨
  // remount），LRU 淘汰墓碑后自然重试（自愈）。会话切换时 ref 复位（毒化不跨会话传染）。
  const replayPoisonedRef = useRef(false);
  const replayDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replayMaxWaitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replayFlush = useCallback(() => {
    if (replayPoisonedRef.current) return;
    if (replayDebounceRef.current) {
      clearTimeout(replayDebounceRef.current);
      replayDebounceRef.current = null;
    }
    if (replayMaxWaitRef.current) {
      clearTimeout(replayMaxWaitRef.current);
      replayMaxWaitRef.current = null;
    }
    if (replayCleanRef.current || !replayKeyRef.current) return;
    // 锚不传：cache 层从窗口尾逆序推导（与恢复端 processBatch 的行内推导同源）——
    // cursorRef 可能落后于采集行窗口（history 批次先采集、history_end 才 processBatch）。
    // save 是异步的且同步段先快照（cache 层注释）：fire-and-forget，gen 漂移后迟到的
    // 写被墓碑/换代检查与「写者只有本层」纪律兜住。
    void saveReplayCache(replayKeyRef.current, isResumeRef.current, replayLinesRef.current);
    replayCleanRef.current = true;
  }, []);
  // trailing debounce + maxWait：纯 debounce 在连续流式期间被每条 append 无限重置
  //（thinking_tokens/assistant 逐条到达），长回合期间永不落盘、PWA 被杀丢整个回合——
  // maxWait 强制周期性落盘。gen 漂移检查见 replayGenRef 注释。
  const scheduleReplayFlush = useCallback(() => {
    if (replayPoisonedRef.current) return;
    replayCleanRef.current = false;
    const gen = replayGenRef.current;
    if (replayDebounceRef.current) clearTimeout(replayDebounceRef.current);
    replayDebounceRef.current = setTimeout(() => {
      replayDebounceRef.current = null;
      if (gen === replayGenRef.current) replayFlush();
    }, REPLAY_FLUSH_DEBOUNCE_MS);
    if (!replayMaxWaitRef.current) {
      replayMaxWaitRef.current = setTimeout(() => {
        replayMaxWaitRef.current = null;
        if (gen === replayGenRef.current) replayFlush();
      }, REPLAY_FLUSH_MAX_WAIT_MS);
    }
  }, [replayFlush]);
  /**
   * 采集一行原始 JSON（ingestion 侧）——**只入窗 + 裁剪，不调度**。调度由调用方在
   * 批结束（history_end/live_end）或整帧处理完（per-message 单行）时调一次
   * `touchReplayFlush`：回放 burst 可上万行，批内逐行 clearTimeout+setTimeout 纯属浪费
   * （同宏任务里只有最后一次生效）。
   */
  const pushReplayLine = useCallback((line: string) => {
    if (replayPoisonedRef.current) return;
    // 单行超窗口预算 = 病态大行（真实数据里最大窗口 2.9M，8M 是病态防线），毒化整窗
    // 放弃——阈值复用 REPLAY_WINDOW_MAX_CHARS（单行 ≤ 窗口预算，「至少保留一行」的
    // 兜底才有意义）。IDB 版此阈值从 1.5M 放大到 8M：落盘不截断后，被旧版截断的 2.9M
    // 窗口原样缓存；超 8M 的行放弃缓存整窗（不能安全缓存就明确不缓存）。
    if (line.length > REPLAY_WINDOW_MAX_CHARS) {
      replayPoisonedRef.current = true;
      replayLinesRef.current = [];
      replayCharsRef.current = 0;
      // clean=true 让到点的 flush 短路（窗口已空写不出 entry）；已排队的 timer 由
      // replayFlush 开头的 poisoned 检查兜住。
      replayCleanRef.current = true;
      if (replayKeyRef.current) void clearReplayCache(replayKeyRef.current);
      return;
    }
    replayLinesRef.current.push(line);
    replayCharsRef.current += line.length + 1;
    const lines = replayLinesRef.current;
    // 行数粗剪：每 600 次 push 触发一次，摊还 O(1)。
    if (lines.length > REPLAY_CACHE_MAX_LINES * 2) {
      const kept = lines.slice(-REPLAY_CACHE_MAX_LINES);
      replayLinesRef.current = kept;
      replayCharsRef.current = kept.reduce((sum, l) => sum + l.length + 1, 0);
      return;
    }
    // 字符 cap 与落盘同口径（窗口进 save 前已被这里剪过）：超限从头部丢行（锚在尾部
    // 天然保留；窗口首行落在回合中间已由恢复路径容忍，见「回合中间起点」单测）。
    // 摊还 O(1)：每行只被丢一次。IDB 版从 1.5M 放大到 8M（落盘不截断的内存面）。
    if (replayCharsRef.current > REPLAY_WINDOW_MAX_CHARS) {
      let start = 0;
      while (replayCharsRef.current > REPLAY_WINDOW_MAX_CHARS && start < lines.length - 1) {
        replayCharsRef.current -= lines[start]!.length + 1;
        start += 1;
      }
      if (start > 0) replayLinesRef.current = lines.slice(start);
    }
  }, []);
  // ── delta 重连（增量回放）──
  // deltaReplayRef：本连接的回放是增量（session_init.replay==="delta" 且本地有锚）。
  // gate 三件事：processBatch 防御去重、divider 抑制、liveStart 基准修正。
  const deltaReplayRef = useRef(false);
  // replayCursor：delta 回合内 history 增量段终点的同步游标（session_init 记起点，
  // history_end += batch.length）。只服务 liveStart 修正公式——setRawMessages 的
  // updater 到下次 render 才执行，同宏任务连续处理多 batch（gzip blob 串行链）时
  // state.length 不可读。
  const replayCursorRef = useRef(0);
  // deltaEnter：增量回合新增消息范围 [from, to)，**rendered 索引空间**——消费方是
  // buildTurns 的 turn.startIndex（renderChatStream 投影），raw 索引因 HiddenDropped/
  // 合并普遍大于 rendered 索引，混用会让动画静默失效。from = session_init 时的
  // renderedMessages.length（重连闭包=最新值）；to 由封口 effect 在增量渲染落地后
  // 取最新 renderedMessages.length，再延迟清 null（摘动画 class，防虚拟列表滚出
  // 滚回重播）。
  const [deltaEnter, setDeltaEnter] = useState<{ from: number; to: number } | null>(null);
  const deltaClosePendingRef = useRef(false);
  const deltaEnterCleanupRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAskRef = useRef<SessionStreamServerMessage | null>(null);
  const compactActiveRef = useRef(false);
  const compactInterruptedRef = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  // 最近一次收到 pong 的时刻（onopen 时初始化为连上时刻）。心跳 tick 与 visibilitychange
  // 回前台用它判定 half-open：readyState 仍 OPEN 但 Date.now()-lastPong 超过 PONG_TIMEOUT_MS
  // 即说明对端不回 pong、连接已静默断开，主动 close / bump 重连。
  const lastPongRef = useRef<number>(0);

  // opusplanActive derives purely from currentModel: alias === "opusplan".
  useEffect(() => {
    if (!currentModel) return;
    setOpusplanActive(isOpusplanBase(currentModel));
  }, [currentModel]);

  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [mcpServers, setMcpServers] = useState<string[]>([]);
  const [inputQueue, setInputQueue] = useState<QueueEntry[]>([]);
  const [lastPrompt, setLastPrompt] = useState<string | null>(null);
  const [sessionLeafUuid, setSessionLeafUuid] = useState<string | null>(null);

  const [retryInfo, setRetryInfo] = useState<RetryInfo | null>(null);
  const retryCountdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const resetSessionState = useCallback(() => {
    setRawMessages([]);
    messageMapRef.current = new Map();
    setTasks([]);
    setMcpServers([]);
    setInputQueue([]);
    // 排队列表一并清空：重连/切换后由服务端种子快照（live_end 后）重置为权威
    // 状态——先清再等快照，防旧快照残留。
    queuedCommandsRef.current = [];
    setQueuedCommands([]);
    queuedResendRef.current = null;
    // 冻结列表同款先清再等种子快照；停止未确认标志一并复位（重连种子 queue_held
    // 不得被当作本端停止回执误收口 running）。
    setHeldCommands([]);
    heldResendRef.current = null;
    stopPendingRef.current = false;
    setLastPrompt(null);
    setSessionLeafUuid(null);
    setRetryInfo(null);
    setOpusplanActive(undefined);
    if (retryCountdownRef.current) {
      clearInterval(retryCountdownRef.current);
      retryCountdownRef.current = null;
    }
    setLoading(true);
    liveEndPendingRef.current = false;
    cursorRef.current = null;
    deltaReplayRef.current = false;
    deltaClosePendingRef.current = false;
    replayCursorRef.current = 0;
    if (deltaEnterCleanupRef.current) {
      clearTimeout(deltaEnterCleanupRef.current);
      deltaEnterCleanupRef.current = null;
    }
    setDeltaEnter(null);
    pendingAskRef.current = null;
    historyBatchRef.current = null;
    liveBatchRef.current = null;
    compactActiveRef.current = false;
    compactInterruptedRef.current = false;
    liveStartRef.current = 0;
    // NOTE: this callback never reads initialModel/initialPermissionMode (the
    // initial values are applied by the dedicated effects below), so its deps
    // must be empty. Listing them here made the TanStack Query resolve
    // (detail.data undefined → string on mount) change this callback's identity,
    // which re-triggered the WebSocket effect mid-replay — tearing the connection
    // down and reconnecting (historyStart=2, inflated historyRecv).
  }, []);

  // Countdown timer for retry
  useEffect(() => {
    if (retryCountdownRef.current) {
      clearInterval(retryCountdownRef.current);
      retryCountdownRef.current = null;
    }
    if (!retryInfo) return;
    const endTime = retryInfo.startTime + retryInfo.retryDelayMs;
    retryCountdownRef.current = setInterval(() => {
      if (Date.now() >= endTime) {
        setRetryInfo(null);
        if (retryCountdownRef.current) {
          clearInterval(retryCountdownRef.current);
          retryCountdownRef.current = null;
        }
      }
    }, 250);
    return () => {
      if (retryCountdownRef.current) {
        clearInterval(retryCountdownRef.current);
        retryCountdownRef.current = null;
      }
    };
  }, [retryInfo]);

  const scheduleReconnect = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
    }
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttemptRef.current, RECONNECT_MAX_MS);
    reconnectAttemptRef.current += 1;
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      setConnectionVersion((version) => version + 1);
    }, delay);
  }, []);

  // KEPT: 后续需要去重时启用
  /*
  const reconcileSnapshot = useCallback(
    (
      localMessages: SessionStreamServerMessage[],
      snapshotMessages: SessionStreamServerMessage[],
    ) => {
      if (snapshotMessages.length === 0) {
        return localMessages;
      }

      const missingTail = findMissingTailByUuid(localMessages, snapshotMessages);
      if (missingTail === null) {
        return snapshotMessages;
      }
      if (missingTail.length === 0) {
        return localMessages;
      }
      return [...localMessages, ...missingTail];
    },
    [],
  );
  */

  const activeSessionKeyRef = useRef<string | null>(null);

  const sendToSocket = useCallback(
    (data: unknown) => {
      const socket = socketRef.current;
      if (!socket) {
        // socketRef 已清（onclose 后/重连退避期）——不再静默丢，主动 bump 重连。
        scheduleReconnect();
        return;
      }
      const raw = JSON.stringify(data);
      if (isSocketLoggingEnabled()) {
        console.log(
          `[claude-adapter] ws send: readyState=${socket.readyState} msg=${raw.slice(0, 200)}`,
        );
      }
      if (socket.readyState === WebSocket.OPEN) {
        // half-open 兜底：readyState 仍 OPEN 但距上次 pong 超时 → 中间层（cloudflare/NAT）
        // 静默掐断未发 close 帧，send 会进黑洞。主动 close 触发 onclose → scheduleReconnect。
        if (!isConnectionFresh(lastPongRef.current)) {
          if (isSocketLoggingEnabled()) {
            console.log("[claude-adapter] ws send: half-open detected, closing to reconnect");
          }
          socket.close();
          return;
        }
        try {
          socket.send(raw);
        } catch (err) {
          console.error("[claude-adapter] ws send error", err);
        }
      } else if (socket.readyState === WebSocket.CONNECTING) {
        socket.addEventListener(
          "open",
          () => {
            try {
              socket.send(raw);
            } catch (err) {
              console.error("[claude-adapter] ws deferred send error", err);
            }
          },
          { once: true },
        );
      } else {
        // CLOSED/CLOSING——旧实现静默丢消息，现主动 bump 重连，避免消息无声消失。
        scheduleReconnect();
      }
    },
    [scheduleReconnect],
  );

  const bridge = useMemo<ClaudeBridge>(
    () => ({
      projectName,
      sessionId,
      respondToControlRequest(requestId, updatedInput, permissionUpdates) {
        const allowResponse: Record<string, unknown> = {
          behavior: "allow",
          updatedInput: updatedInput,
        };
        if (permissionUpdates && permissionUpdates.length > 0) {
          allowResponse.permission_updates = permissionUpdates;
        }
        sendToSocket({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: requestId,
            response: allowResponse,
          },
        });
      },
      cancelControlRequest(requestId, message) {
        sendToSocket({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: requestId,
            response: { behavior: "deny", message: message ?? "User skipped" },
          },
        });
      },
      sendToolResult(toolUseId, content) {
        sendToSocket({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUseId, content }],
          },
        } as Record<string, unknown>);
      },
      sendMessage(text) {
        sendToSocket({
          type: "user",
          message: { role: "user", content: [{ type: "text", text }] },
          // 锚 uuid：CLI 对上行自带 uuid 直接采用 → 同一 id 贯穿 UI 消息 / JSONL / turn
          // checkpoint 锚（docs/design/checkpoint-rollback.md §3.2）。
          uuid: crypto.randomUUID(),
        });
      },
      switchModel(model) {
        const requestId = crypto.randomUUID();
        setPendingControlRequests((prev) => {
          const next = new Map(prev);
          next.set(requestId, { kind: "set_model", priorModel: currentModelRef.current });
          return next;
        });
        setCurrentModel(model);
        sendToSocket({
          type: "control_request",
          request_id: requestId,
          request: { subtype: "set_model", model },
        });
      },
      switchPermissionMode(mode) {
        const requestId = crypto.randomUUID();
        setPendingControlRequests((prev) => {
          const next = new Map(prev);
          next.set(requestId, {
            kind: "set_permission_mode",
            priorMode: permissionModeRef.current,
          });
          return next;
        });
        setPermissionMode(mode);
        sendToSocket({
          type: "control_request",
          request_id: requestId,
          request: { subtype: "set_permission_mode", mode },
        });
      },
      switchEffort(effort) {
        // Server persists metadata.effort, relaunches the CLI (--resume + new
        // CLAUDE_CODE_EFFORT_LEVEL), and closes this WS → scheduleReconnect →
        // the respawned stream. No control_response correlation (not a CLI
        // control_request), so no pendingControlRequests tracking.
        sendToSocket({
          type: "set_runtime_effort",
          effort,
        });
      },
      onCompact: null,
      getCostState: () => costStateRef.current,
    }),
    [sendToSocket],
  );

  // Keep bridgeRef in sync every render so applyMessageScalarState can invoke
  // the latest onCompact the route injected into bridge.
  bridgeRef.current = bridge;

  // Clear stale reconnect timer BEFORE the WebSocket effect runs.
  // A timer from a previous session's onclose → scheduleReconnect (500ms)
  // can fire after we've already connected the new session's WebSocket,
  // triggering a spurious reconnect → session_init → resetSessionState.
  useEffect(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    // 会话切换归零退避计数：退避语义是「同一会话的连续失败序列」，新会话不应继承
    // 旧会话攒出的延迟（依赖数组只有 projectName/sessionId——重连重跑不经过这里）。
    reconnectAttemptRef.current = 0;
  }, [projectName, sessionId]);

  // 回前台立即重连:移动端切后台一段时间后 WS 被中间层超时断开,回前台时不应
  // 再等固定 500ms 重连。监听 visibilitychange,回前台且连接已断时立即 bump
  // connectionVersion(触发 WS effect 重跑),跳过退避。
  useEffect(() => {
    const onVisibilityChange = () => {
      if (
        document.visibilityState === "visible" &&
        (socketRef.current?.readyState !== WebSocket.OPEN ||
          Date.now() - lastPongRef.current > PONG_TIMEOUT_MS)
      ) {
        setConnectionVersion((version) => version + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  // 回放缓存落盘三点：PWA 切后台（hidden）/ 页面卸载
  //（pagehide，iOS 回收前最后时机）/ 组件卸载（离开会话页）——pending 行窗口立即
  // flush，不等 debounce。
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") replayFlush();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", replayFlush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", replayFlush);
      replayFlush();
    };
  }, [replayFlush]);

  useEffect(() => {
    const sessionKey = `${projectName}/${sessionId}`;
    const isSessionChange =
      activeSessionKeyRef.current !== null && sessionKey !== activeSessionKeyRef.current;
    activeSessionKeyRef.current = sessionKey;

    let cancelled = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    const clearWatchdog = () => {
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };
    // 多端跟随（2026-10-16）：重连撞 terminal 守卫（SESSION_STATE_CONFLICT）= 会话已被
    // 其它端切成 terminal 形态——停止重连（ChatPanel 马上被 AgentPanelRouter 撤下），
    // onclose 据此跳过 scheduleReconnect。
    let modeConflict = false;

    // Reset on session change or initial mount; reconnect otherwise.
    if (isSessionChange || connectionVersion === 0) {
      // 先落旧会话的 pending 行窗口（replayKeyRef 还是旧的），再换代作废已排队的
      // debounce/maxWait 回调（gen 漂移检查）——顺序反了会把新会话数据写进旧 key。
      replayFlush();
      replayGenRef.current += 1;
      resetSessionState();
      replayLinesRef.current = [];
      replayCharsRef.current = 0;
      // 上一会话的毒化不传染：新会话/重挂载重新尝试缓存（大行只属于触发它的那个会话）。
      replayPoisonedRef.current = false;
      replayKeyRef.current = replayCacheKey(projectName, sessionId);
      const replayKey = replayKeyRef.current;
      // Connection state belongs to the socket lifecycle (onopen/onclose), not to
      // resetSessionState — which is ALSO invoked from the onmessage session_init
      // branch on every (re)connect, after onopen already set connected=true.
      // Resetting it there would leave connected=false forever while messages
      // replay. Here (pre-open) it's the correct pre-open baseline.
      setConnected(false);
      // 跨 remount 恢复（claude-replay-cache）：命中即恢复尾部窗口——先于 URL 构造，
      // cursorRef 由 processBatch 从行内 uuid 推导，连接自动带上 since 锚。恢复行
      // 全部是已归档内容 → liveStartRef=行数（整窗视作 history，防 delta 补齐前的
      // 假 running/假 Thinking 指示；服务端对 delta 也恒发四个 batch 标记，随后按
      // 公式修正）；isResumeRef 写回窗口快照（孤儿 tool_use 的 interrupted 语义）。
      // ⚠️ 恢复路径不得注入 batch_boundary divider——「恢复行数 = raw 增量 1:1」是
      // liveStart 公式与 delta 回合 liveStart 基准的共同前提。
      // IDB 版为异步读（10-30ms 落在 resetSessionState 已置的 loading 骨架帧内）：
      // 超时竞速（RESTORE_TIMEOUT_MS）= IDB 挂起的最坏面是一次全量回放而非骨架永驻
      //（对齐骨架永驻批的教训）；双守卫（cancelled + gen 快照）挡「恢复窗口内卸载/
      // 切换会话」的迟到应用——旧 IIFE 醒来即 bail，不应用旧窗口、不为旧会话开连。
      const gen = replayGenRef.current;
      void (async () => {
        const cached = await Promise.race([
          loadReplayCache(replayKey),
          new Promise<null>((r) => setTimeout(() => r(null), RESTORE_TIMEOUT_MS)),
        ]);
        if (cancelled || gen !== replayGenRef.current) return;
        if (cached) {
          const parsed: SessionStreamServerMessage[] = [];
          for (const line of cached.raw) {
            try {
              parsed.push(JSON.parse(line) as SessionStreamServerMessage);
            } catch {
              // skip malformed cached line
            }
          }
          if (parsed.length > 0) {
            // messageMapRef 重建 + scalar 折叠 + cursorRef 推导全在 processBatch 内；
            // 恢复行里已有 batch 内容，无 divider（缓存行不含合成行），1:1 成立。
            processBatch(parsed);
            liveStartRef.current = parsed.length;
            isResumeRef.current = cached.resume;
            setLoading(false);
            // 取证通道（§22，常开一行）：恢复窗口规模/快照新旧——与 live_end 的
            // replay audit 行拼起来即「缓存+增量=全量」等式的两侧完整数据。
            const restoredLine = `cache restored lines=${parsed.length} resume=${cached.resume} anchor=${cached.cursorUuid.slice(0, 8)} savedAt=${Math.round((Date.now() - cached.savedAt) / 60000)}min`;
            console.log(`[claude-adapter] replay ${restoredLine} ago`);
            recordDiag("replay", restoredLine);
            replayLinesRef.current = [...cached.raw];
            replayCharsRef.current = cached.raw.reduce((sum, line) => sum + line.length + 1, 0);
            replayCleanRef.current = true;
          } else {
            console.log("[claude-adapter] replay cache: hit but no parseable line — full replay");
            recordDiag("replay", "cache hit no-parseable-line → full");
          }
        } else {
          console.log("[claude-adapter] replay cache: miss — full replay");
          recordDiag("replay", "cache miss → full");
        }
        openConnection();
      })();
    } else {
      setLoading(true);
      // 重连：同步开连——不读缓存、锚取现有 cursorRef（重连零新增延迟、零重复恢复）。
      openConnection();
    }

    // 开连段（原 effect 主体顺序段，IDB 迁移批封装为函数）：URL 依赖恢复出的
    // cursorRef，首挂/切会话时必须等异步恢复完成——由两个分支在正确时机调用（函数
    // 声明提升：else 分支的提前调用合法）。socket 经 socketRef 暴露给 cleanup。
    function openConnection() {
      // 重连锚：本地已持有的最后一条消息 uuid（ref 同步维护）。服务端命中 → 增量补齐；
      // 未命中/无锚 → 全量（session_init.replay 区分）。首连/session 切换刚 reset 过 =
      // 无 query（构造必须在 reset 之后，否则会把上一会话的锚带进新会话的 URL）。
      const url = claudeStreamUrl(projectName, sessionId, cursorRef.current ?? undefined);
      const socket = new WebSocket(url);
      // Receive the gzipped history/live replay batches as ArrayBuffer so they can
      // be detected via `instanceof ArrayBuffer` and decompressed before buffering.
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;

      // 连接级看门狗：CONNECTING 态（onopen 前）的唯一自愈——握手挂起时 onclose 不会来、
      // 其余机制都还没武装。到期 close → onclose → 既有退避重连；onopen 时 clearWatchdog
      // 后同一 timer 槽转武装 session_init 看门狗（阶段接力）。
      watchdogTimer = setTimeout(() => {
        watchdogTimer = null;
        console.warn(
          `[claude-adapter] connect watchdog fired after ${WS_CONNECT_TIMEOUT_MS}ms in CONNECTING — closing hung handshake to reconnect (${projectName}/${sessionId})`,
        );
        socket.close();
      }, WS_CONNECT_TIMEOUT_MS);

      socket.onopen = () => {
        console.log("[claude-adapter] ws open");
        // 握手落定：解除连接级看门狗（下方 session_init 看门狗接管同一 timer 槽，
        // 不 clear 会泄漏旧 timer 并在 open 后 10s 误杀活连接）。
        clearWatchdog();
        lastPongRef.current = Date.now();
        setConnected(true);
        // session_init 看门狗（SESSION_INIT_WATCHDOG_MS）：open 后服务端必先发 session_init。
        // 超时未到 = open 但从未订阅的半死连接（pong 照常，心跳/浏览器都发现不了），主动
        // close → onclose → 重连自愈；warn 留取证（见常量注释）。
        watchdogTimer = setTimeout(() => {
          watchdogTimer = null;
          console.warn(
            `[claude-adapter] session_init watchdog fired after ${SESSION_INIT_WATCHDOG_MS}ms — closing silent socket to reconnect (${projectName}/${sessionId})`,
          );
          socket.close();
        }, SESSION_INIT_WATCHDOG_MS);
        // 应用层心跳:每 HEARTBEAT_INTERVAL_MS 发 ping,重置 cloudflare/NAT/Bun 三层
        // idle 超时,防前台空闲被中间层静默断开(浏览器无法发协议层 ping,只能 JSON)。
        heartbeatTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
            // half-open 检测:ping 已发但若距上次 pong 超时,说明对端不回 pong(连接静默断,
            // readyState 仍 OPEN 但数据进黑洞)。主动 close → onclose → scheduleReconnect 自愈。
            if (Date.now() - lastPongRef.current > PONG_TIMEOUT_MS) {
              console.log("[claude-adapter] pong timeout — closing half-open socket");
              socket.close();
            }
          }
        }, HEARTBEAT_INTERVAL_MS);
      };

      // delta 重连期间的缓存行去重：与 processBatch 的防御 filter 同谓词——已持有的
      // uuid 行进 rawMessages 会被过滤，缓存窗口（replayLinesRef）却曾无条件 push，
      // 服务端增量与缓存重叠时缓存塞进重复行（与 full replay 残留同族，见 session_init
      // full 分支注释）。收集期 messageMapRef 尚未纳入本 batch，与 processBatch 过滤期
      // 看到的是同一状态，判定一致。
      const shouldCacheReplayLine = (msg: SessionStreamServerMessage): boolean => {
        // queue_state 是 broadcast-only 快照（不入 liveLines/JSONL），重连由服务端
        // live_end 后重新种子——缓存它只会留下陈旧快照（真实队列可能已推进）。
        // queue_held（M2 冻结快照）同款。
        if (msg.type === "queue_state") return false;
        if (msg.type === "queue_held") return false;
        if (!deltaReplayRef.current) return true;
        const uuid = getMessageUuid(msg);
        return !(uuid && messageMapRef.current.has(uuid));
      };

      const decompressGzip = async (buf: ArrayBuffer): Promise<string> => {
        const stream = new Response(buf).body!.pipeThrough(new DecompressionStream("gzip"));
        return await new Response(stream).text();
      };

      // Binary frame = one gzipped history/live replay batch. Decompress and push
      // into the currently-open batch buffer. The text branch in handleFrame still
      // buffers per-row text frames, which is how the server's gzip-failure
      // fallback is delivered — the client needs no explicit fallback switch.
      const handleBinaryBatch = async (buf: ArrayBuffer) => {
        const t0 = performance.now();
        const text = await decompressGzip(buf);
        const target = historyBatchRef.current ?? liveBatchRef.current;
        const kind = historyBatchRef.current != null ? "history" : "live";
        if (!target) {
          console.error(
            "[claude-adapter] compressed batch arrived outside a batch window — dropping",
          );
          return;
        }
        let rows = 0;
        if (text.length > 0) {
          for (const line of text.split("\n")) {
            try {
              const parsed = JSON.parse(line) as SessionStreamServerMessage;
              target.push(parsed);
              if (shouldCacheReplayLine(parsed)) pushReplayLine(line);
              // Mirror handleTextFrame's ws recv log so the (compressed) history
              // and live batches are also visible row-by-row when socket logging
              // is on — otherwise only the text-frame batch markers show up.
              if (isSocketLoggingEnabled()) console.log("[claude-adapter] ws recv", parsed);
              rows++;
            } catch {
              // skip malformed batch line
            }
          }
          // 整批只调度一次（批内逐行调度只有最后一次生效，纯浪费）。
          scheduleReplayFlush();
        }
        // historyDecompress = client CPU added by compression (DecompressionStream +
        // per-line parse). historyBlobBytes = compressed wire size. Together with
        // historyRecv: transfer ≈ historyRecv − historyDecompress.
        recordSample(`${kind}Decompress`, performance.now() - t0, rows);
        recordSample(`${kind}BlobBytes`, 0, buf.byteLength);
      };

      // Synchronous handling for text frames (control markers, real-time rows, and
      // the server's per-row gzip-failure fallback). Kept synchronous so latency
      // and the text-only test paths are unchanged when no blob is in flight.
      const handleTextFrame = (event: MessageEvent) => {
        if (cancelled) return;
        // Arrival probe: while a history batch is open, time each frame's arrival
        // (inter-arrival gap) and processing (parse+dispatch+push) so the report can
        // separate network work from client work. See resetArrival/reportArrival.
        const trackArrival = isPerfTraceEnabled() && historyBatchRef.current != null;
        const arriveMs = trackArrival ? performance.now() : 0;
        try {
          const raw = event.data as string;
          const msg = JSON.parse(raw) as SessionStreamServerMessage;
          if (isSocketLoggingEnabled()) console.log("[claude-adapter] ws recv", msg);

          // terminal 守卫拒绝（多端跟随）：会话已在其它端切成 terminal 形态。关 socket 并停止
          // 重连，通知外层失效 detail → AgentPanelRouter 重读 mode 换渲染 terminal 面板。
          if (
            msg.type === "error" &&
            (msg as { code?: string }).code === "SESSION_STATE_CONFLICT"
          ) {
            modeConflict = true;
            onModeConflictRef.current?.();
            socket.close();
            return;
          }

          // ── Batch markers ────────────────────────────────────────────
          // Start markers are transport control — never render.
          // End markers render as a horizontal divider only when the
          // batch contained at least one visible content bubble.
          if (msg.type === "session_init") {
            // 订阅建立的第一帧——看门狗完成使命（delta/full 都算，见常量注释）；
            // 重连成功归零退避计数。
            clearWatchdog();
            reconnectAttemptRef.current = 0;
            // 连接级决策日志（常开一行，§22 取证通道）：回放模式 / 锚落点 / 本地锚
            // 状态——「走了哪条路」的第一手，与服务端 [relay] addSubscriber 日志
            // 对端印证；live_end 的 replay audit 补「合并窗口是否残缺」。
            console.log(
              `[claude-adapter] session_init replay=${msg.replay ?? "full"} anchor=${msg.anchor ?? "-"} resume=${msg.resume ?? false} local_cursor=${cursorRef.current != null ? cursorRef.current.slice(0, 8) : "no"}`,
            );
            recordDiag(
              "replay",
              `init replay=${msg.replay ?? "full"} anchor=${msg.anchor ?? "-"} resume=${msg.resume ?? false} cursor=${cursorRef.current != null ? cursorRef.current.slice(0, 8) : "no"}`,
            );
            if (msg.replay === "delta" && cursorRef.current != null) {
              // delta 重连：服务端确认了 since 锚，接下来只补锚后的行——保留全部 state
              //（rawMessages/scalars/tasks/UI 都不动），不 reset、不置 isResume（没有
              // turn 被打断；增量段若悬空，补齐的 result 会正常闭合它）。
              // 锚落点 = history（进程重启，control_request 户籍在实时段）→ 旧实时段
              // 全部未决请求作废（标 stale；投影层对未解决 part 补 isInterrupted）。
              // anchor="live"（纯网络重连/刷新，进程没死）→ 原样保留。updater 形式：
              // 恒基于最新 state（ref 镜像只在 commit 后 effect 更新，直接写入有丢失
              // 已入队 append 帧的理论竞态）；纯函数保长度 + 幂等，updater 安全。
              if (msg.anchor === "history") {
                setRawMessages((prev) => markStaleControlRequests(prev));
                if (isSocketLoggingEnabled())
                  console.log(
                    "[claude-adapter] session_init delta anchor=history — voiding stale controlRequests:",
                    rawMessagesRef.current.filter((m) => m.type === "control_request").length,
                  );
              }
              deltaReplayRef.current = true;
              // 镜像而非闭包：恢复场景 effect 重跑不重建闭包，闭包里 rawMessages/rendered
              // 是 mount 渲染的空数组——读闭包 = liveStart 落进恢复窗口内部（假 running）
              // + 淡入动画覆盖整个恢复窗口。
              replayCursorRef.current = rawMessagesRef.current.length;
              // from 取 rendered 空间：turn.startIndex 是 renderChatStream 投影的索引，
              // rawMessages.length（raw 空间）在有 HiddenDropped/合并的会话里普遍偏大，
              // 混用 = 没有任何 turn 命中范围。
              setDeltaEnter({
                from: renderedMessagesRef.current.length,
                to: Number.POSITIVE_INFINITY,
              });
              if (isSocketLoggingEnabled())
                console.log(
                  "[claude-adapter] session_init delta replay from=",
                  renderedMessagesRef.current.length,
                );
            } else {
              // Full replay (or pre-delta server) — discard all state from the prior
              // connection before replaying history/output batches.
              resetSessionState();
              // replayLinesRef 与 rawMessages 同步清空（恢复「缓存窗口 = 渲染 state」
              // 不变量）：full 重连的 history 段从服务端窗口头部重放（含更早的行），
              // append 在旧缓存行之后 = 行序倒置 + 重复段——normalize 的 result 配对
              // 是一次性消费（首份 break），重复段的 use 副本永远悬空，isResume 下
              // 整屏假中断卡（22router 取证实锤：缓存 600 行投影 45/0/45 而
              // messageMapRef 去重后 39/39/0）。本连接的 [history, live] 就是新窗口。
              replayLinesRef.current = [];
              replayCharsRef.current = 0;
              isResumeRef.current = msg.resume ?? false;
            }
            return;
          }
          // seed_init: replay-time scalar seed (model/permissionMode), sent between
          // session_init and history_start (session-relay.ts addSubscriber) so the
          // scalar fold has a value before the gzip history batch. It is
          // connection-level metadata, NOT message-stream content — fold its
          // scalars and return without appending to rawMessages or touching loading.
          // Falling through to per-message dispatch would setLoading(false) before
          // any content arrives, opening a window where the skeleton gate hides
          // (loading=false ∧ hasRenderedContent=false ∧ turns=[]) then re-shows at
          // live_end — the resume-open skeleton flicker.
          if (msg.type === "system" && (msg as { subtype?: string }).subtype === "seed_init") {
            applyMessageScalarState(msg);
            return;
          }
          if (msg.type === "history_start") {
            markOnce("historyLoad");
            // Count starts so the report surfaces a StrictMode/reconnect double-load
            // (historyStart.count > 1) that would otherwise inflate loadE2E/historyRecv.
            count("historyStart");
            resetArrival();
            historyBatchRef.current = [];
            if (isSocketLoggingEnabled())
              console.log("[claude-adapter] history batch start, count=", msg.count);
            return;
          }
          if (msg.type === "history_end") {
            const batch = historyBatchRef.current ?? [];
            historyBatchRef.current = null;
            // history_start → history_end wall-clock = the WS reception/transfer phase
            // (everything before this point was onmessage buffering). Read without
            // clearing so live_end's loadE2E can still measure from the same start.
            const recvStart = peekMark("historyLoad");
            const recvMs = recvStart != null ? performance.now() - recvStart : 0;
            if (recvStart != null) measureFrom("historyRecv", recvStart, batch.length);
            // Break historyRecv down: how much was client processing vs waiting for
            // frames to arrive. procTotal ≪ recvMs + even gaps ⇒ network, not client.
            reportArrival(recvMs);
            // The history segment occupies rawMessages[base..base+batch.length)
            // (processBatch appends 1:1). The live + instantaneous region starts at
            // base + batch.length — capture it BEFORE processBatch so the re-render
            // it triggers reads the new value. Full replay: base = 0. Delta replay:
            // base = replayCursorRef（session_init 记增量起点；此处同步 += batch.length
            // ——updater 到下次 render 才执行,同宏任务连续处理多 batch 时 state.length
            // 不可读）。Empty history (non-resume) leaves liveStart at its 0 reset.
            if (deltaReplayRef.current) {
              liveStartRef.current = replayCursorRef.current + batch.length;
            } else {
              liveStartRef.current = batch.length;
            }
            processBatch(batch);
            // 缓存落盘调度（批末一次，批内只入窗）。
            scheduleReplayFlush();
            if (deltaReplayRef.current) {
              replayCursorRef.current += batch.length;
            }
            // Inject a batch divider whenever the batch carried any messages at
            // all; whether it actually renders is decided in renderChatStream
            // (visible-neighbor rule), so this stays a pure state append. Delta
            // replay skips the divider — the incremental rows continue the same
            // stream the user is already looking at; a mid-conversation boundary
            // would render as a bogus「历史」split.
            if (batch.length > 0 && !deltaReplayRef.current) {
              appendRawMessages([
                {
                  type: "system",
                  subtype: "batch_boundary",
                } as unknown as SessionStreamServerMessage,
              ]);
            }
            if (isSocketLoggingEnabled())
              console.log(
                "[claude-adapter] history batch end, processed",
                batch.length,
                "messages",
              );
            return;
          }
          if (msg.type === "live_start") {
            liveBatchRef.current = [];
            if (isSocketLoggingEnabled())
              console.log("[claude-adapter] live batch start, count=", msg.count);
            return;
          }
          if (msg.type === "live_end") {
            const batch = liveBatchRef.current ?? [];
            liveBatchRef.current = null;
            processBatch(batch);
            // 配对审计（§22 取证通道，进通用诊断日志）：messageMapRef 是 processBatch
            // Phase 1 同步维护的合并窗口（缓存恢复 + 本次回放增量的全部带 uuid 行；
            // rawMessagesRef 要等 commit 后 effect 才镜像，此处读它会滞后一批），
            // 此刻已含全部到行——unpaired 大批 > 0 = 「已中断」卡的数据层实锤；
            // 恒 0 = 渲染层问题。开关门控：审计跑容器完整投影链有成本，默认关
            //（稳态零开销），诊断开关打开后才计算 + 记录。
            if (isDiagEnabled()) {
              const audit = auditReplayPairing([...messageMapRef.current.values()]);
              console.log(
                `[claude-adapter] replay audit: raw=${messageMapRef.current.size} tool_use=${audit.toolUse} unpaired=${audit.unpaired} resume=${isResumeRef.current}`,
              );
              recordDiag(
                "replay",
                `audit raw=${messageMapRef.current.size} tool_use=${audit.toolUse} unpaired=${audit.unpaired} resume=${isResumeRef.current}`,
              );
              // 渲染层审计（v2 取证）：raw 配对完好但 UI 全中断的设备现象 → 同点跑
              // 容器完整投影链（与渲染管线同函数），数 isInterrupted 卡 + 失效 Ask 卡。
              // render interrupted>0 且 raw unpaired=0 → 断层锁定投影在设备上的实际
              // 输入（缓存窗口内容）；两者恒 0 仍见中断 → renderer 组件层。
              const renderAudit = auditRenderedToolCards(
                renderChatStream(normalizeChatStream([...messageMapRef.current.values()]), {
                  isResume: isResumeRef.current,
                }),
              );
              console.log(
                `[claude-adapter] render audit: tool=${renderAudit.tool} withResult=${renderAudit.withResult} interrupted=${renderAudit.interrupted} askOrphaned=${renderAudit.askOrphaned} sample=[${renderAudit.samples.join(",")}]`,
              );
              recordDiag(
                "replay",
                `render audit tool=${renderAudit.tool} withResult=${renderAudit.withResult} interrupted=${renderAudit.interrupted} askOrphaned=${renderAudit.askOrphaned}` +
                  (renderAudit.samples.length > 0
                    ? ` sample=${renderAudit.samples.join(",")}`
                    : ""),
              );
            }
            // 缓存落盘调度（批末一次，批内只入窗）。
            scheduleReplayFlush();
            // delta 回合封口：to 不能在此处取值——renderedMessages 是 rawMessages 的
            // memo，同宏任务内增量还没投影。置 pending，由下方 effect 在投影落地后
            // 用最新 renderedMessages.length 收口并延迟摘除动画 class。
            if (deltaReplayRef.current) {
              deltaReplayRef.current = false;
              deltaClosePendingRef.current = true;
            }
            // No divider here: the boundary lives at the history/live junction
            // (injected at history_end), not at the tail of the live batch.
            // Defer setLoading(false) to the next render (the effect below): flipping
            // it synchronously here would land loading=false in the same batch as
            // setRawMessages, one frame before assistant-ui pushes storeAdapter→
            // thread.messages, so the gate (turns===0 && loading) would drop the
            // skeleton with turns still empty — a blank flash. The effect runs after
            // commit, landing loading=false on the same render turns catches up.
            liveEndPendingRef.current = true;
            if (isSocketLoggingEnabled())
              console.log("[claude-adapter] live batch end, processed", batch.length, "messages");
            return;
          }

          if (msg.type === "pong") {
            lastPongRef.current = Date.now();
            return;
          }

          // In batch collection — buffer, don't process yet
          if (historyBatchRef.current) {
            historyBatchRef.current.push(msg);
            if (shouldCacheReplayLine(msg)) pushReplayLine(raw);
            if (trackArrival) tickArrival(arriveMs, performance.now() - arriveMs);
            return;
          }
          if (liveBatchRef.current) {
            liveBatchRef.current.push(msg);
            if (shouldCacheReplayLine(msg)) pushReplayLine(raw);
            return;
          }

          // ── Per-message dispatch (live, after batches) ───────────────
          const liveUuid = getMessageUuid(msg);
          if (liveUuid) {
            messageMapRef.current.set(liveUuid, msg);
            cursorRef.current = liveUuid;
          }
          pushReplayLine(raw);
          scheduleReplayFlush();
          appendRawMessages([msg]);
          applyMessageScalarState(msg);
          setLoading(false);
        } catch {
          // skip
        }
      };

      // A compressed batch decompresses asynchronously. While a blob is in flight,
      // route subsequent frames through a serial promise chain so completion order
      // matches arrival order — otherwise a coalesced history_end would drain the
      // buffer before the blob's rows land, or a fast live blob could overtake a
      // slow history blob. When no blob is pending (the common case, and every
      // text-only path), frames are handled synchronously with no microtask hop.
      let blobInFlight = false;
      let chain: Promise<void> = Promise.resolve();
      socket.onmessage = (event) => {
        if (cancelled) return;
        if (event.data instanceof ArrayBuffer) {
          blobInFlight = true;
          chain = chain
            .then(() => handleBinaryBatch(event.data))
            .catch((e) => console.error("[claude-adapter] binary batch error", e))
            .finally(() => {
              blobInFlight = false;
            });
          return;
        }
        if (blobInFlight) {
          chain = chain
            .then(() => handleTextFrame(event))
            .catch((e) => console.error("[claude-adapter] handleFrame error", e));
          return;
        }
        handleTextFrame(event);
      };

      socket.onclose = () => {
        clearWatchdog();
        // modeConflict 关闭同样清理连接态（review P3-7）：面板即将被撤下，但残留 connected/
        // loading 会让其它消费面读到假连接态；只跳过重连（重连注定再撞守卫）。
        if (modeConflict) {
          if (socketRef.current === socket) socketRef.current = null;
          setConnected(false);
          setLoading(false);
          return;
        }
        if (!cancelled) {
          socketRef.current = null;
          setConnected(false);
          setLoading(true);
          scheduleReconnect();
        }
      };

      socket.onerror = (e) => {
        console.log("[claude-adapter] ws error", e);
      };
    }

    return () => {
      cancelled = true;
      clearWatchdog();
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      // socket 可能尚未创建（异步恢复窗口内卸载/切换）：socketRef 是唯一事实，?.
      // close() no-op 安全。cleanup 先于下一次 effect body（React 保证），此刻
      // socketRef.current 必属本 effect 的 socket——?.close + 置 null 语义等价旧
      // 「ref 比对后 close」且覆盖「未开连」态。
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [
    projectName,
    sessionId,
    bridge,
    resetSessionState,
    connectionVersion,
    scheduleReconnect,
    sendToSocket,
    processBatch,
    applyMessageScalarState,
  ]);

  // ── Pass 2: derive rendered output from raw state ──────────────
  const chatStream = useMemo(
    () =>
      isPerfTraceEnabled()
        ? timed("normalize", () => normalizeChatStream(rawMessages), rawMessages.length)
        : normalizeChatStream(rawMessages),
    [rawMessages],
  );
  const renderedMessages = useMemo(
    () =>
      isPerfTraceEnabled()
        ? timed(
            "render",
            () => renderChatStream(chatStream, { isResume: isResumeRef.current }),
            chatStream.length,
          )
        : renderChatStream(chatStream, { isResume: isResumeRef.current }),
    [chatStream],
  );
  // commit 后镜像 rendered 长度（deltaEnter.from 的唯一读取方是 WS 事件回调，必然晚于
  // 本次 commit——effect 时序足够，且避免 render-phase 写 ref 的并发渲染理论风险）。
  // 不能读 JSX 闭包：恢复场景 WS effect 不因 setState 重跑，闭包里的 rendered 是
  // mount 渲染的空数组。
  useEffect(() => {
    renderedMessagesRef.current = renderedMessages;
  }, [renderedMessages]);

  // v3 取证（进通用诊断日志）：对**真实渲染输出**统计——输入是 rawMessages 全行（含无 uuid
  // 行），与 live_end 审计（messageMapRef 带 uuid 行）可能不同；这是屏幕内容的唯一
  // 真相，不重跑投影。仅统计签名变化时 record（流式期间不刷屏；中断出现/消失的
  // 瞬间必留证据行）。开关门控：关闭时清签名并跳过审计计算（稳态零开销）。
  const renderAuditSigRef = useRef("");
  useEffect(() => {
    if (!isDiagEnabled()) {
      renderAuditSigRef.current = "";
      return;
    }
    const audit = auditRenderedToolCards(renderedMessages);
    const sig = `${audit.tool}/${audit.withResult}/${audit.interrupted}/${audit.askOrphaned}`;
    if (sig === renderAuditSigRef.current) return;
    renderAuditSigRef.current = sig;
    recordDiag(
      "replay",
      `rendered raw=${rawMessages.length} tool=${audit.tool} withResult=${audit.withResult} interrupted=${audit.interrupted} askOrphaned=${audit.askOrphaned}${audit.samples.length > 0 ? ` sample=${audit.samples.join(",")}` : ""}`,
    );
  }, [renderedMessages, rawMessages.length]);

  // 开关切换清签名：关→开后首个 rendered 变化必 record 最新状态（v3 行不滞后旧签名）。
  useEffect(() => {
    const clearSig = () => {
      renderAuditSigRef.current = "";
    };
    window.addEventListener(DIAG_ENABLED_EVENT, clearSig);
    return () => window.removeEventListener(DIAG_ENABLED_EVENT, clearSig);
  }, []);

  // delta 回合封口：增量段已投影（renderedMessages 落地），用最新 rendered 长度收口
  // 淡入范围，再延迟清 null——动画 class 摘除后虚拟列表滚出/滚回重挂不再重播淡入
  //（delta 范围可很大，长滚动反复淡入是噪音）。timer 挂 ref、一次性调度：effect 因
  // renderedMessages 变化重跑时不得清掉未触发的 timer（early return 路径）。
  useEffect(() => {
    if (!deltaClosePendingRef.current) return;
    deltaClosePendingRef.current = false;
    setDeltaEnter((prev) => (prev ? { from: prev.from, to: renderedMessages.length } : null));
    if (deltaEnterCleanupRef.current) clearTimeout(deltaEnterCleanupRef.current);
    deltaEnterCleanupRef.current = setTimeout(() => setDeltaEnter(null), 600);
  }, [renderedMessages]);
  useEffect(
    () => () => {
      if (deltaEnterCleanupRef.current) clearTimeout(deltaEnterCleanupRef.current);
    },
    [],
  );

  // A control_request is pending when some tool-call part carries an injected
  // controlRequestId that is still unresolved（shared isUnresolvedControlRequest
  // 单源）. This is the session-level "agent is waiting on the user" signal shared
  // by AskUserQuestion / ExitPlanMode / permission prompts; it gates the composer
  // into its blocked state.
  //
  // Anti-hang guarantee（2026-11-03 二次根治）= 聊天流自洽的作废机制，不再依赖
  // 服务端审批快照：control_request 仅存 stdout（不落 JSONL），户籍在实时段——
  // CLI 进程死亡（API 重启/崩溃/TUI 切换）后 result 永不到达，而 applyToolLifecycle
  // 对 controlRequestId part 永不标 interrupted（活着的 permission prompt 必须能
  // 跨 turn 边界存活）。作废路径：重连时 session_init.anchor = "history"（锚命中
  // JSONL 历史缓冲 = 实时段重启）→ markStaleControlRequests 把旧实时段未决请求
  // 标 stale → 投影层补标 part.isInterrupted → 本谓词自动 false。没有这条路径的
  // 幽灵 part 曾把 composer 永久卡死（"请先确认上方操作"但上方无卡——真机 bug）。
  const pendingInteraction = useMemo(
    () =>
      chatStream.some(
        (item) =>
          item.kind === "assistant" &&
          item.parts.some((part) => part.type === "tool-call" && isUnresolvedControlRequest(part)),
      ),
    [chatStream],
  );

  // Aggregated permission tray data (same predicate family as
  // pendingInteraction but enumerable + permission-tools-only; see
  // collectPendingApprovals).
  const pendingApprovals = useMemo(() => collectPendingApprovals(chatStream), [chatStream]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const textContent = (Array.isArray(message.content) ? message.content : [])
        .filter((p) => p.type === "text")
        .map((p) => (p as { text: string }).text)
        .join("\n");

      // 附件快照（composer 发图批）：图片 → stream-json 图片块（api 原样透传 stdin，CLI
      // 直达模型）；uploads 文件 → 就绪路径的提及行并入文本；内联小文本（批 8）→ 前导行
      // + fence 块并入文本（消息级上下文不落库，文案在 takeSnapshot 组好）。纯图片（无文
      // 本）也发——CLI 接受纯图片 content 数组；此前 `textContent.trim()` 单一条件会丢纯图消息。
      const pending = pendingAttachmentsRef.current?.takePendingAttachments?.() ?? null;
      const images = pending?.images ?? [];
      const modelCtx = pendingModelContextRef.current?.takePendingModelContext?.() ?? null;
      const modelCtxBlock = modelCtx ? formatCanvasSelectionContext(modelCtx) : null;
      const text = [
        modelCtxBlock,
        textContent.trim(),
        ...(pending?.mentionLines ?? []),
        ...(pending?.inlineTexts ?? []),
      ]
        .filter(Boolean)
        .join("\n");
      if (!text && images.length === 0) return;

      const content: Array<{ type: "text"; text: string } | ClaudeUserImageBlock> = [];
      for (const img of images) {
        content.push({
          type: "image",
          source: { type: "base64", media_type: img.mediaType, data: img.data },
        });
      }
      if (text) content.push({ type: "text", text });

      // 排队登记已上收 api（queue-state serverization）：api 写 gate 判 working
      // 入队并广播 queue_state，web 零本地记账。
      const uuid = crypto.randomUUID();
      sendToSocket({
        type: "user",
        message: { role: "user", content },
        // 同上：带附件的新消息同属 turn 起点，锚 uuid 让回滚入口可达。
        uuid,
      });
      pendingAttachmentsRef.current?.clearPendingAttachments?.();
      pendingModelContextRef.current?.clearPendingModelContext?.();
    },
    [sendToSocket],
  );

  const onCancel = useCallback(async () => {
    // Mark any in-flight compaction as user-stopped so its compact_result is
    // labeled "interrupted" rather than "failed". Harmless when no compaction
    // is active — a fresh status:compacting clears it before the next result.
    compactInterruptedRef.current = true;
    // 停止 = 冻结队列（M2）：上行 queue_hold → api 冻结排队快照 + 代发 CLI
    // cancel_queued:true（= interrupt + 清 CLI 队列）。api 广播的 queue_held 快照
    // 帧是「停止已生效」回执：queue_held 分支按 stopPendingRef 收口 running 指示
    //（设 interruptAtIndex）——不再依赖本地 control_request/ack 虚拟收口（request_id
    // 归 api 生成，web 无法匹配）。断线等异常面：resetSessionState 清 stopPendingRef，
    // 重连后由 shell status 广播自愈。
    stopPendingRef.current = true;
    sendToSocket({ type: "queue_hold" });
  }, [sendToSocket]);

  // ── 撤回排队 prompt（cancel_queued:true 全清 + 剩余重发）─────────────
  // 协议事实（2.1.325 两轮探针实测）：CLI 无「从队列移除单条」的 API——
  // for_user_message_uuids 只 interrupt 名单中正在执行的命令（turn:"stopped"），
  // 队列中的不动（still_queued 原样返回）；cancel_queued:true 才清队列但只能
  // 全清。因此撤单条 = 全清 + 响应到达后按序重发剩余条目（新 uuid，CLI 视作
  // 新命令入队，顺序保持）。重发必须等响应：早于 cancel_queued 到达 CLI 会
  // 被它一并清掉（响应消费在 applyMessageScalarState 的 cancel_queued case，
  // 经 queuedResendRef 桥接）。

  // 构造 cancel_queued control_request 的公共段。
  const sendCancelQueuedRequest = useCallback(() => {
    const requestId = crypto.randomUUID();
    setPendingControlRequests((prev) => {
      const next = new Map(prev);
      next.set(requestId, { kind: "cancel_queued" });
      return next;
    });
    sendToSocket({
      type: "control_request",
      request_id: requestId,
      request: { subtype: "interrupt", cancel_queued: true },
    });
  }, [sendToSocket]);

  /** 撤回单条排队 prompt。其余条目在队列清空后按原顺序以新 uuid 重发。 */
  const cancelQueuedEntry = useCallback(
    (uuid: string) => {
      const queue = queuedCommandsRef.current;
      const idx = queue.findIndex((e) => e.uuid === uuid);
      if (idx < 0) return;
      // cancel_queued 清空整个 CLI 队列：除被撤条目外的**全部**排队条目（含 idx
      // 之前的）都出队了，需一并重发（filter 保序 = 重发后原顺序保持）。
      const resend = queue.filter((e) => e.uuid !== uuid);
      // 乐观只移除被撤条目（即时反馈）；随后 cancelled 帧驱动的服务端空快照到达，
      // 整体替换语义自然收敛两端一致。
      setQueuedCommandsSync((prev) => prev.filter((e) => e.uuid !== uuid));
      queuedResendRef.current = () => {
        queuedResendRef.current = null;
        // 重发后不设本地登记——排队状态唯一驱动 = 服务端快照：turn 仍在跑时重发
        // 帧经 api gate 入队、快照广播让 chip 重现；恰已 idle（race：success 回执
        // 时 turn 刚结束）时 gate 不登记、CLI 立即执行，本就该无 chip。v1 在此
        // 整体替换本地登记靠 lifecycle 帧自愈，v2 不再消费 lifecycle——留本地
        // 登记会是无快照跟进的永久假 chip。
        for (const entry of resend) {
          sendToSocket({
            type: "user",
            message: { role: "user", content: [{ type: "text", text: entry.content }] },
            uuid: crypto.randomUUID(),
          });
        }
      };
      sendCancelQueuedRequest();
    },
    [sendCancelQueuedRequest, sendToSocket, setQueuedCommandsSync],
  );

  /** 撤回全部排队 prompt（全清，不重发）。 */
  const cancelAllQueued = useCallback(() => {
    // 乐观清空（即时反馈）；cancelled 帧驱动的服务端空快照随后覆盖同值。
    setQueuedCommandsSync(() => []);
    queuedResendRef.current = null;
    sendCancelQueuedRequest();
  }, [sendCancelQueuedRequest, setQueuedCommandsSync]);

  // ── 冻结队列恢复/放弃（M2 停止 = 冻结）───────────────────────────────

  /** 恢复冻结条目：api 清 held（广播空 queue_held 确认）后按序重发（新 uuid）。
   *  重发闭包走 ref 桥接（sendToSocket 定义顺序同 queuedResendRef 模式）；不乐观
   *  清本地 held——等空快照到达，失败时条目仍在可重试。turn 已停时重发帧直接执行
   *  （gate 不登记），仍在跑时经 gate 入队回 chip。 */
  const resumeHeld = useCallback(() => {
    const entries = heldCommands;
    if (entries.length === 0) return;
    heldResendRef.current = () => {
      for (const entry of entries) {
        sendToSocket({
          type: "user",
          message: { role: "user", content: [{ type: "text", text: entry.content }] },
          uuid: crypto.randomUUID(),
        });
      }
    };
    sendToSocket({ type: "queue_resume" });
  }, [heldCommands, sendToSocket]);

  /** 放弃冻结条目：api 清 held（广播空快照同值收敛）；本地乐观清空即时反馈。 */
  const discardHeld = useCallback(() => {
    setHeldCommands([]);
    heldResendRef.current = null;
    sendToSocket({ type: "queue_discard" });
  }, [sendToSocket]);

  const storeAdapter = useMemo<ExternalStoreAdapter<ThreadMessageLike>>(
    () => ({
      messages: renderedMessages,
      isRunning,
      convertMessage: (m: ThreadMessageLike) => m,
      onNew,
      onCancel,
    }),
    [renderedMessages, isRunning, onNew, onCancel],
  );

  // Defer loading→false to the render after live_end. live_end sets
  // liveEndPendingRef synchronously (same batch as setRawMessages); this effect
  // runs after commit, so loading=false lands on the same render assistant-ui
  // pushes storeAdapter→thread.messages and turns catches up — closing the
  // one-frame blank window a synchronous setLoading(false) would open.
  useEffect(() => {
    if (!liveEndPendingRef.current) return;
    liveEndPendingRef.current = false;
    setLoading(false);
    measureSince("historyLoad", "loadE2E");
  }, [rawMessages]);

  return {
    storeAdapter,
    bridge,
    currentModel,
    resolvedModel,
    modelSwitchVersion,
    opusplanActive,
    permissionMode,
    contextUsage,
    costState,
    aiTitle,
    agentName,
    loading,
    connected,
    liveThinkingTokens,
    tasks,
    mcpServers,
    inputQueue,
    /** 本地排队记录（running 中发送、CLI 尚未 started 的 prompt，按发送序） */
    queuedCommands,
    /** 撤回单条排队 prompt（cancel_queued 全清 + 剩余按序重发） */
    cancelQueuedEntry,
    /** 撤回全部排队 prompt（全清不重发） */
    cancelAllQueued,
    /** 停止冻结的排队条目（queue_held 快照；空 = 无冻结态） */
    heldCommands,
    /** 恢复冻结条目（api 确认后按序重发） */
    resumeHeld,
    /** 放弃冻结条目 */
    discardHeld,
    lastPrompt,
    sessionLeafUuid,
    retryInfo,
    pendingInteraction,
    pendingApprovals,
    /**
     * 原始消息数组 ref（chat 版 terminalDataRef，Phase 5 缩略预览数据源）。当前 raw state 的
     * ref 镜像（useEffect 同步），供 SplitPanel header 在 AssistantRuntimeProvider 外读取末 2 行
     * assistant 文本（零 AUI 依赖，ref 模式）。仅读：`.current` 在 render 间稳定，不触发重渲染
     *（预览随 live message 自然刷新——previewLines 经 useMemo 依赖 rawMessages.length 变化）。
     */
    rawMessagesRef,
    /**
     * delta 重连增量回合新增消息范围 [from, to)：buildTurns 派生的 turn.startIndex 落在
     * 范围内 → turn 容器挂淡入动画（仅 delta 重连批次，正常流式新 turn 不加）。
     */
    deltaEnter,
  };
}
