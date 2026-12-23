import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useExternalStoreRuntime } from "@assistant-ui/react";
import type { AppendMessage, ExternalStoreAdapter, ThreadMessageLike } from "@assistant-ui/react";
import type {
  AgentSessionStatus,
  ClaudeContextUsage,
  PiAgentSessionStats,
  PiAgentStreamServerMessage,
  PiAgentUiRequest,
  PiRpcModelInfo,
  PiRpcSlashCommand,
  PiStreamServerMessage,
} from "@agents-remote/shared";
import type { PendingAttachments } from "../components/ui/composer-attach";
import { piAgentStreamUrl } from "../api/client";
import { isConnectionFresh } from "./console-model";
import { HEARTBEAT_INTERVAL_MS, PONG_TIMEOUT_MS } from "../lib/ws-heartbeat";
import { applyPiFrame, piFramesToThreadMessages, userMessageText } from "./pi-frames";
import type { PiRawItem } from "./pi-frames";
import { assistantErrorMessage, classifyPiError } from "./pi-error";
import {
  PI_AGENT_REPLAY_CACHE_MAX_LINES,
  loadPiAgentReplayCache,
  piAgentReplayCacheKey,
  savePiAgentReplayCache,
} from "../lib/pi-agent-replay-cache";

// ── Pi agent（项目级 provider）会话流 ──────────────────────────────────────────
//
// 服务端 spawn `pi --mode rpc`，把 RPC 事件归一成与全局聊天页 pi 同形的 pi_event 帧
// （message_update 为 delta 透传，累积在 applyPiFrame 内做；message_start/end 带完整
// message）。消息层直接复用 pi-frames 的 applyPiFrame / piFramesToThreadMessages——同一管道消费实时与回放
// （data-flow：UI = f(state)，实时/历史不分叉）。本文件只负责：
//   1) WS 生命周期（心跳 / 重连 / 批处理解压 / 双模式守卫）——镜像 codex-adapter；
//   2) 帧族分流：消息帧进 raw 日志，标量帧（state/models/thinking/commands/ui/...）进
//      独立 latest-wins state（不进 raw——同 codex config/skills 惯例）；
//   3) 增量回放：pi 帧带顶层单调 seq，锚 = 最后收到的 seq（持久化进 replay cache，
//      remount 恢复窗口 + URL ?since=<seq>，服务端 delta 只补锚后行）。

const REPLAY_FLUSH_DEBOUNCE_MS = 2_000;
const REPLAY_FLUSH_MAX_WAIT_MS = 10_000;
// 跨 remount 恢复的 IDB 读超时竞速（与 claude/codex 同值）。
const PI_AGENT_RESTORE_TIMEOUT_MS = 3_000;

/** 扩展 UI 的 fire-and-forget 通知（pi_notify 帧，toast 语义）。`seq` 是客户端自增序号：
 *  同样的文案再次到达也必须重新展示（按文案比较会把「同一条通知」和「新的一条同文案
 *  通知」混为一谈，design review P2）。 */
export type PiAgentNotice = { message: string; notifyType?: string; seq: number };

/** 多扩展状态行（按 statusKey 存储；background-bash 的 background-shells 与
 *  pi-keeper/plan 的 pi-keeper-mode 等可并存，互不覆盖）。 */
export type PiAgentStatusLines = Record<string, string>;
export const EMPTY_PI_STATUS_LINES: PiAgentStatusLines = Object.freeze({});

/** 剥离 ANSI SGR/CSI 转义（pi-code 用 theme.fg 给 status 上色，web 状态行走 token 配色；
 *  服务端 pi_status 已先 stripAnsi，这里兜底防旧帧/局部帧）。 */
// eslint-disable-next-line no-control-regex -- 状态行来自 pi-code 的 theme.fg 上色，需剥离 ESC 序列
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/** pi 原生转向/后续队列（queue_update 与重连快照同源，latest-wins）。 */
export type PiQueueState = { steering: string[]; followUp: string[] };
export const EMPTY_PI_QUEUE: PiQueueState = { steering: [], followUp: [] };
/** 自动重试进行中（auto_retry_start → end 之间；banner + 停止入口）。 */
export type PiRetryState = {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  errorMessage?: string;
};
/** 压缩进行中（compaction_start → end 之间）。 */
export type PiCompactionState = { reason: string };

/** 手动重试携带的最后一条用户 prompt（本轮 onNew 的记忆；重连后只剩文本）。 */
type PiRetryPrompt = { text: string; images?: { data: string; mimeType: string }[] };

/** 从 raw 日志尾部取最后一条用户 prompt 文本（echo 或 user 消息；重连后手动重试
 *  的文本来源，不依赖内存 ref）。 */
export function lastPiUserPromptText(raw: readonly PiRawItem[]): string | null {
  for (let i = raw.length - 1; i >= 0; i--) {
    const item = raw[i];
    if (item.kind === "echo") {
      if (item.text.trim()) return item.text;
      continue;
    }
    if (item.message.role === "user") {
      const text = userMessageText(item.message);
      if (text.trim()) return text;
    }
  }
  return null;
}

/** `get_session_stats` → 共享上下文占用指示的数据形状（Pi 无分类明细，走 usage 四行）。 */
export function piStatsToContextUsage(
  stats: PiAgentSessionStats | null,
): ClaudeContextUsage | undefined {
  const usage = stats?.contextUsage;
  // 压缩后 pi 会给出 tokens=null + 保留窗口：未知 ≠ 0%，整段留空（环与占比不渲染）。
  if (!usage || !(usage.contextWindow > 0) || typeof usage.tokens !== "number") return undefined;
  const tokens = stats?.tokens ?? {};
  return {
    contextTokens: usage.tokens,
    contextWindow: usage.contextWindow,
    inputTokens: tokens.input ?? 0,
    cacheCreationTokens: tokens.cacheWrite ?? 0,
    cacheReadTokens: tokens.cacheRead ?? 0,
    outputTokens: tokens.output ?? 0,
  };
}

/** `pi_status` 帧 → 多 key 状态行 map（Pi `setStatus(key, undefined)` = 删除该 key，JSON
 *  里 statusText 缺席；有文本 = 设置/覆盖）。空 key = 清除全部状态行。无变化时返回原引用
 *  （React 免重渲染）。文本里的 ANSI 转义在此剥离。 */
export function applyPiStatus(
  current: PiAgentStatusLines,
  statusKey: string,
  statusText?: string,
): PiAgentStatusLines {
  if (statusKey === "") {
    return Object.keys(current).length === 0 ? current : EMPTY_PI_STATUS_LINES;
  }
  if (statusText === undefined) {
    if (!Object.hasOwn(current, statusKey)) return current;
    const next = { ...current };
    delete next[statusKey];
    return next;
  }
  const text = statusText.replace(ANSI_ESCAPE_RE, "");
  if (Object.hasOwn(current, statusKey) && current[statusKey] === text) return current;
  return { ...current, [statusKey]: text };
}

/**
 * pi 事件 → running 判定（agent 层权威信号）。较全局聊天页 pi-adapter 的判定更宽：
 * 增量回放后可能只补到 message_update（agent_start 在锚前），不能只认 start 事件。
 * agent_settled 是 pi 的「本轮/队列全部结束」权威终态。
 */
function eventAffectsRunning(event: Record<string, unknown>): boolean | null {
  const type = event.type;
  if (type === "agent_settled") return false;
  if (
    type === "agent_start" ||
    type === "turn_start" ||
    type === "tool_execution_start" ||
    type === "message_start" ||
    type === "message_update"
  ) {
    return true;
  }
  return null;
}

/** 消息帧才进 raw 日志（其余帧族都是标量/瞬态）。 */
function isMessageFrame(msg: PiAgentStreamServerMessage): boolean {
  if (msg.type === "pi_user_echo" || msg.type === "pi_user_entry") return true;
  if (msg.type !== "pi_event") return false;
  const type = msg.event.type;
  if (type !== "message_start" && type !== "message_update" && type !== "message_end") {
    return false;
  }
  // 项目级 provider 的 message_update 是服务端透传的 RPC delta（无 message，带
  // assistantMessageEvent）——必须进 raw，由 applyPiFrame 以尾部未完成 assistant 为 base
  // 累积。message_start/end 仍带完整 message（无该字段的帧按非消息帧丢弃）。
  const event = msg.event;
  if (typeof event.message === "object" && event.message !== null) return true;
  return event.type === "message_update" && typeof event.assistantMessageEvent === "object";
}

export function usePiAgentSession(
  projectName: string,
  sessionId: string,
  options?: {
    takePendingAttachments?: () => PendingAttachments | null;
    clearPendingAttachments?: () => void;
    /** 另一端把会话切成 terminal 形态（open 守卫 SESSION_STATE_CONFLICT）→ 停止重连。 */
    onModeConflict?: () => void;
  },
) {
  const pendingAttachmentsRef = useRef(options);
  pendingAttachmentsRef.current = options;
  const onModeConflictRef = useRef(options?.onModeConflict);
  onModeConflictRef.current = options?.onModeConflict;
  const modeConflictRef = useRef(false);
  const lastPromptRef = useRef<PiRetryPrompt | null>(null);

  const [rawMessages, setRawMessages] = useState<PiRawItem[]>([]);
  // ── 标量帧（latest-wins，不进 raw 日志）──
  const [state, setState] = useState<Record<string, unknown> | null>(null);
  const [status, setStatus] = useState<AgentSessionStatus | undefined>();
  const [models, setModels] = useState<PiRpcModelInfo[]>([]);
  const [thinkingLevels, setThinkingLevels] = useState<string[]>([]);
  const [thinkingCurrent, setThinkingCurrent] = useState<string | null>(null);
  const [commands, setCommands] = useState<PiRpcSlashCommand[]>([]);
  const [title, setTitle] = useState<string | null>(null);
  const [notice, setNotice] = useState<PiAgentNotice | null>(null);
  const noticeSeqRef = useRef(0);
  const [statusLines, setStatusLines] = useState<PiAgentStatusLines>(EMPTY_PI_STATUS_LINES);
  /** 会话统计（get_session_stats；连接/轮末/压缩后刷新）。 */
  const [stats, setStats] = useState<PiAgentSessionStats | null>(null);
  const [queue, setQueue] = useState<PiQueueState>(EMPTY_PI_QUEUE);
  const [retry, setRetry] = useState<PiRetryState | null>(null);
  const [compaction, setCompaction] = useState<PiCompactionState | null>(null);
  // 阻塞型扩展 UI 请求（select/confirm/input/editor）：队列而非单槽——pi 的 select 可能
  // 在扩展内部继续发 input（后一条在前一条 resolved 后到达），多端重连时服务端也会一次
  // 补发全部 pending（pi-agent-runtime 的 replayPendingState 遍历 Map）。UI 一次只呈现
  // 队首，应答后自动推进下一条。应答走 respondUi。
  const [uiRequests, setUiRequests] = useState<PiAgentUiRequest[]>([]);
  /** set_editor_text 的一次性写入（composer 消费后调 clearEditorText 清空）。 */
  const [editorText, setEditorText] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [streamError, setStreamError] = useState<string | null>(null);
  // 压缩成功（上下文超限错误被压缩修复）后的恢复态：横幅转为「已压缩，可重试」，
  // Retry 入口保留——直接清错会丢掉重试按钮，用户只能手打 prompt。
  const [compactionRecovered, setCompactionRecovered] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  // streamError 的 ref 镜像：handleScalars 在 setState 外需要读当前错误判定
  // compaction_end 成功时是否该清「上下文超限」错误。
  const streamErrorRef = useRef<string | null>(null);
  const updateStreamError = useCallback((value: string | null) => {
    streamErrorRef.current = value;
    setStreamError(value);
    // 新错误顶掉旧恢复态（避免错误条与「已压缩」条纹并存）。
    if (value !== null) setCompactionRecovered(false);
  }, []);
  const lastPongRef = useRef(0);
  const [connectionVersion, setConnectionVersion] = useState(0);
  const connectionVersionRef = useRef(0);

  // ── 增量回放 ──
  const anchorRef = useRef<string | null>(null);
  /** 与**已提交 raw 日志**同步推进的锚（落盘用）。anchorRef 是「最后收到的 seq」——
   *  flush 有 2s 防抖，期间新帧已推进 anchorRef 但未进 raw；落盘时若用 anchorRef，
   *  恢复后 server 只补「anchor 之后」而 raw 缺 anchor 之前那段 → 内容空洞（P2）。
   *  所以落盘锚单独在 raw 变更点推进（含 applyPiFrame 去重帧——其内容已由等价条目
   *  表达，跳过不算空洞）。 */
  const rawAnchorRef = useRef<string | null>(null);
  /** 锚所属 runtime 纪元（session_init 下发；seq 跨进程重排，缓存/增量都带它校验）。 */
  const epochRef = useRef<string | null>(null);
  const sessionKeyRef = useRef<string | null>(null);
  const replayRawRef = useRef<PiRawItem[]>([]);
  const replayKeyRef = useRef<string | null>(null);
  const replayGenRef = useRef(0);
  const replayCleanRef = useRef(true);
  const replayDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replayMaxWaitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replayFlush = useCallback(() => {
    if (replayDebounceRef.current) {
      clearTimeout(replayDebounceRef.current);
      replayDebounceRef.current = null;
    }
    if (replayMaxWaitRef.current) {
      clearTimeout(replayMaxWaitRef.current);
      replayMaxWaitRef.current = null;
    }
    if (replayCleanRef.current || !replayKeyRef.current) return;
    // 只序列化会被保存的窗口（savePiAgentReplayCache 内部同样截头保尾到同一行数上限）——
    // 全量 map 每次 flush 都是 O(会话总长) 的写放大（perf review P1）。
    const lines = replayRawRef.current
      .slice(-PI_AGENT_REPLAY_CACHE_MAX_LINES)
      .map((item) => JSON.stringify(item));
    void savePiAgentReplayCache(
      replayKeyRef.current,
      lines,
      rawAnchorRef.current,
      epochRef.current,
    );
    replayCleanRef.current = true;
  }, []);
  const scheduleReplayFlush = useCallback(() => {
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

  const scheduleReconnect = useCallback(() => {
    setConnectionVersion((v) => v + 1);
  }, []);

  // 前台恢复：lastPong 过期即 half-open，直接 bump 重连（镜像 pi/codex-adapter）。
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const socket = socketRef.current;
      if (
        socket &&
        socket.readyState === WebSocket.OPEN &&
        !isConnectionFresh(lastPongRef.current)
      ) {
        socket.close();
      } else if (!socket) {
        scheduleReconnect();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [scheduleReconnect]);

  const sendToSocket = useCallback(
    (data: unknown) => {
      const socket = socketRef.current;
      if (!socket) {
        scheduleReconnect();
        return;
      }
      if (socket.readyState === WebSocket.OPEN) {
        if (!isConnectionFresh(lastPongRef.current)) {
          socket.close();
          return;
        }
        try {
          socket.send(JSON.stringify(data));
        } catch (err) {
          console.error("[pi-agent-adapter] ws send error", err);
        }
      } else if (socket.readyState === WebSocket.CONNECTING) {
        socket.addEventListener(
          "open",
          () => {
            try {
              socket.send(JSON.stringify(data));
            } catch (err) {
              console.error("[pi-agent-adapter] ws deferred send error", err);
            }
          },
          { once: true },
        );
      } else {
        scheduleReconnect();
      }
    },
    [scheduleReconnect],
  );

  const resetScalars = useCallback(() => {
    setState(null);
    setStatus(undefined);
    setModels([]);
    setThinkingLevels([]);
    setThinkingCurrent(null);
    setCommands([]);
    setTitle(null);
    setNotice(null);
    setStatusLines(EMPTY_PI_STATUS_LINES);
    setStats(null);
    setQueue(EMPTY_PI_QUEUE);
    setRetry(null);
    setCompaction(null);
    setUiRequests([]);
    setEditorText(null);
    updateStreamError(null);
    setCompactionRecovered(false);
    lastPromptRef.current = null;
    setIsRunning(false);
  }, [updateStreamError]);

  // Pass 1 标量 dispatch：连接态 / 会话配置 / 扩展 UI 就地 set。消息帧也在这里推进
  // 回放锚与 running 判定，但不碰 raw 日志（单帧路径见 handleFrame，批路径见 processBatch）。
  const handleScalars = useCallback(
    (msg: PiAgentStreamServerMessage) => {
      if (msg.type === "session_init") {
        // delta = 服务端命中 since 锚，只补锚后行——保留全部 state（断线前内容继续在屏）。
        // full/缺省 = 全量回放，重置重建。
        if (!(msg.replay === "delta" && anchorRef.current != null)) {
          setRawMessages([]);
          anchorRef.current = null;
          rawAnchorRef.current = null;
          resetScalars();
          setLoading(true);
        }
        // 纪元以服务端为准（delta 时是同一 runtime；全量时是新 runtime → 旧缓存锚作废）。
        epochRef.current = typeof msg.epoch === "string" && msg.epoch.length > 0 ? msg.epoch : null;
        updateStreamError(null);
        setCompactionRecovered(false);
        return;
      }
      if (msg.type === "history_start" || msg.type === "history_end") return;
      if (msg.type === "live_start") return;
      if (msg.type === "live_end") {
        setLoading(false);
        return;
      }
      if (msg.type === "pong") {
        lastPongRef.current = Date.now();
        return;
      }
      if (msg.type === "ended") {
        setIsRunning(false);
        return;
      }
      if (msg.type === "error") {
        if ((msg as { code?: string }).code === "SESSION_STATE_CONFLICT") {
          modeConflictRef.current = true;
          onModeConflictRef.current?.();
          socketRef.current?.close();
          return;
        }
        updateStreamError(msg.message);
        setIsRunning(false);
        return;
      }
      if (msg.type === "pi_state") {
        setState(msg.state);
        if (msg.status) {
          setStatus(msg.status);
          setIsRunning(msg.status === "working");
        }
        return;
      }
      if (msg.type === "pi_models") {
        setModels(Array.isArray(msg.models) ? msg.models : []);
        return;
      }
      if (msg.type === "pi_thinking_levels") {
        setThinkingLevels(Array.isArray(msg.levels) ? msg.levels : []);
        setThinkingCurrent(typeof msg.current === "string" ? msg.current : null);
        return;
      }
      if (msg.type === "pi_commands") {
        setCommands(Array.isArray(msg.commands) ? msg.commands : []);
        return;
      }
      if (msg.type === "pi_session_stats") {
        setStats(msg.stats);
        return;
      }
      if (msg.type === "pi_queue") {
        setQueue({
          steering: Array.isArray(msg.steering) ? msg.steering : [],
          followUp: Array.isArray(msg.followUp) ? msg.followUp : [],
        });
        return;
      }
      if (msg.type === "pi_ui_request") {
        // 去重：重连补发可能与已有请求同 id（服务端补发全部 pending）。
        setUiRequests((prev) => (prev.some((r) => r.id === msg.id) ? prev : [...prev, msg]));
        setIsRunning(false);
        return;
      }
      if (msg.type === "pi_ui_resolved") {
        setUiRequests((prev) => prev.filter((r) => r.id !== msg.id));
        return;
      }
      if (msg.type === "pi_notify") {
        noticeSeqRef.current += 1;
        setNotice({
          message: msg.message,
          ...(msg.notifyType ? { notifyType: msg.notifyType } : {}),
          seq: noticeSeqRef.current,
        });
        return;
      }
      if (msg.type === "pi_status") {
        setStatusLines((prev) => applyPiStatus(prev, msg.statusKey, msg.statusText));
        return;
      }
      if (msg.type === "pi_title") {
        setTitle(msg.title);
        return;
      }
      if (msg.type === "pi_editor_text") {
        // 扩展把文本写回编辑器（如 rewind 后回填原 prompt）：composer 一次性消费。
        setEditorText(msg.text);
        return;
      }
      if (msg.type === "pi_error") {
        updateStreamError(msg.message);
        return;
      }
      if (msg.type === "pi_event" || msg.type === "pi_user_echo" || msg.type === "pi_user_entry") {
        if (typeof msg.seq === "number") anchorRef.current = String(msg.seq);
        if (msg.type === "pi_event") {
          const running = eventAffectsRunning(msg.event);
          if (running !== null) setIsRunning(running);
          const event = msg.event;
          // assistant 错误消息（retry 禁用的终态，或 retry 耗尽前的原始信号）：先于
          // auto_retry_start 到达时会被其清掉（重试条自带 errorMessage），否则留在横幅。
          // 成功的 assistant message_end 同时清旧错误（历史回放里旧错→后续成功消息、
          // 或超时恢复后继续对话，横幅不得常驻）。
          if (event.type === "message_end") {
            const assistantError = assistantErrorMessage(event);
            const role = (event.message as { role?: unknown } | undefined)?.role;
            if (assistantError !== null) {
              updateStreamError(assistantError);
            } else if (role === "assistant") {
              updateStreamError(null);
              setCompactionRecovered(false);
            }
          }
          if (event.type === "auto_retry_start") {
            updateStreamError(null);
            setCompactionRecovered(false);
            setRetry({
              attempt: typeof event.attempt === "number" ? event.attempt : 0,
              maxAttempts: typeof event.maxAttempts === "number" ? event.maxAttempts : 0,
              delayMs: typeof event.delayMs === "number" ? event.delayMs : 0,
              ...(typeof event.errorMessage === "string"
                ? { errorMessage: event.errorMessage }
                : {}),
            });
            setIsRunning(true);
          } else if (event.type === "auto_retry_end") {
            setRetry(null);
            // 重试耗尽：pi 把最终错误放在 finalError 里，丢了就只剩一个静默的空转回
            // （code review P2）——转进既有的顶部错误条通道。
            if (
              event.success === false &&
              typeof event.finalError === "string" &&
              event.finalError !== "Retry cancelled"
            ) {
              updateStreamError(event.finalError);
            }
          } else if (event.type === "compaction_start") {
            setCompaction({ reason: typeof event.reason === "string" ? event.reason : "manual" });
          } else if (event.type === "compaction_end") {
            setCompaction(null);
            if (typeof event.errorMessage === "string" && event.errorMessage.trim()) {
              updateStreamError(event.errorMessage);
            } else if (
              event.aborted !== true &&
              streamErrorRef.current !== null &&
              classifyPiError(streamErrorRef.current) === "context"
            ) {
              // 压缩成功且原错误是上下文超限：清错误条、转恢复态（保留重试入口）。
              updateStreamError(null);
              setCompactionRecovered(true);
            }
          } else if (event.type === "agent_settled") {
            setRetry(null);
            setCompaction(null);
            // settled = 队列排空；即使 queue_update 缺席也不留幽灵队列。
            setQueue(EMPTY_PI_QUEUE);
          }
        }
      }
    },
    [resetScalars, updateStreamError],
  );

  // Pass 1 dispatch：标量（见 handleScalars）+ 消息帧折进 raw 日志。
  const handleFrame = useCallback(
    (msg: PiAgentStreamServerMessage) => {
      handleScalars(msg);
      if (isMessageFrame(msg)) {
        const seq = (msg as { seq?: unknown }).seq;
        if (typeof seq === "number") rawAnchorRef.current = String(seq);
        setRawMessages((prev) => applyPiFrame(prev, msg as unknown as PiStreamServerMessage));
        scheduleReplayFlush();
      }
    },
    [handleScalars, scheduleReplayFlush],
  );

  // 锚/flush 镜像（raw 提交态 → replayRawRef）。
  useEffect(() => {
    replayRawRef.current = rawMessages;
  }, [rawMessages]);

  // 回放缓存落盘三点（claude/codex 同款）：hidden / pagehide / 卸载。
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
    let cancelled = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    modeConflictRef.current = false;

    const sessionKey = `${projectName}\u0000${sessionId}`;
    let connect: () => void;
    if (sessionKeyRef.current !== sessionKey || connectionVersion === 0) {
      sessionKeyRef.current = sessionKey;
      replayFlush();
      replayGenRef.current += 1;
      replayCleanRef.current = true;
      replayKeyRef.current = piAgentReplayCacheKey(projectName, sessionId);
      const replayKey = replayKeyRef.current;
      setRawMessages([]);
      replayRawRef.current = [];
      anchorRef.current = null;
      rawAnchorRef.current = null;
      epochRef.current = null;
      resetScalars();
      setConnected(false);
      setLoading(true);

      const gen = replayGenRef.current;
      connect = () => {
        void (async () => {
          const cached = await Promise.race([
            loadPiAgentReplayCache(replayKey),
            new Promise<null>((r) => setTimeout(() => r(null), PI_AGENT_RESTORE_TIMEOUT_MS)),
          ]);
          if (cancelled || gen !== replayGenRef.current) return;
          if (cached) {
            const parsed: PiRawItem[] = [];
            for (const line of cached.raw) {
              try {
                const item = JSON.parse(line) as PiRawItem;
                if (!item || typeof item.kind !== "string") continue;
                parsed.push(item);
              } catch {
                // skip malformed cached line
              }
            }
            if (parsed.length > 0) {
              replayRawRef.current = parsed;
              anchorRef.current = cached.anchorId;
              rawAnchorRef.current = cached.anchorId;
              epochRef.current = cached.epoch;
              setRawMessages(parsed);
              setLoading(false);
            }
          }
          openConnection();
        })();
      };
    } else {
      setConnected(false);
      connect = () => openConnection();
    }

    function openConnection() {
      const socket = new WebSocket(
        piAgentStreamUrl(projectName, sessionId, anchorRef.current ?? undefined, epochRef.current),
      );
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;

      socket.onopen = () => {
        lastPongRef.current = Date.now();
        setConnected(true);
        heartbeatTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
            if (Date.now() - lastPongRef.current > PONG_TIMEOUT_MS) {
              socket.close();
            }
          }
        }, HEARTBEAT_INTERVAL_MS);
      };

      const decompressGzip = async (buf: ArrayBuffer): Promise<string> => {
        const stream = new Response(buf).body!.pipeThrough(new DecompressionStream("gzip"));
        return await new Response(stream).text();
      };

      let historyBatch: PiAgentStreamServerMessage[] | null = null;
      let liveBatch: PiAgentStreamServerMessage[] | null = null;

      // 批量提交：标量逐帧（React 批处理合并 render），raw 日志整批一次折加——
      // 逐帧 functional setState 在长回放是 O(N²)（codex 同款 perf 收口）。
      const processBatch = (batch: PiAgentStreamServerMessage[]) => {
        if (batch.length === 0) return;
        for (const msg of batch) handleScalars(msg);
        const messageFrames = batch.filter(isMessageFrame);
        if (messageFrames.length === 0) return;
        // 批路径同样推进 raw 锚（code review P1）：只推 handleScalars 的 anchorRef 时，
        // rawAnchorRef 恒为 null/滞后 → 回放 flush 写出 null 锚会硬删缓存、delta 重连
        // 后的批还会把旧锚配新 raw。取批内最后一条消息帧的 seq，与单帧路径同口径。
        const tailSeq = (messageFrames[messageFrames.length - 1] as { seq?: unknown }).seq;
        if (typeof tailSeq === "number") rawAnchorRef.current = String(tailSeq);
        setRawMessages((prev) => {
          let next = prev;
          for (const msg of messageFrames) {
            next = applyPiFrame(next, msg as unknown as PiStreamServerMessage);
          }
          return next;
        });
        scheduleReplayFlush();
      };
      const processOne = (msg: PiAgentStreamServerMessage) => handleFrame(msg);

      const handleBinaryBatch = async (buf: ArrayBuffer) => {
        const text = await decompressGzip(buf);
        const target = historyBatch ?? liveBatch;
        if (!target) return;
        if (text.length > 0) {
          for (const line of text.split("\n")) {
            try {
              target.push(JSON.parse(line) as PiAgentStreamServerMessage);
            } catch {
              // skip malformed line
            }
          }
        }
      };

      const handleTextFrame = (event: MessageEvent) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(event.data as string) as PiAgentStreamServerMessage;
          if (msg.type === "history_start") {
            historyBatch = [];
            return;
          }
          if (msg.type === "history_end") {
            const batch = historyBatch ?? [];
            historyBatch = null;
            processBatch(batch);
            processOne({ type: "history_end" });
            return;
          }
          if (msg.type === "live_start") {
            liveBatch = [];
            return;
          }
          if (msg.type === "live_end") {
            const batch = liveBatch ?? [];
            liveBatch = null;
            processBatch(batch);
            processOne({ type: "live_end" });
            return;
          }
          if (historyBatch) {
            historyBatch.push(msg);
            return;
          }
          if (liveBatch) {
            liveBatch.push(msg);
            return;
          }
          handleFrame(msg);
        } catch {
          // skip
        }
      };

      let blobInFlight = false;
      let chain: Promise<void> = Promise.resolve();
      socket.onmessage = (event) => {
        if (cancelled) return;
        if (event.data instanceof ArrayBuffer) {
          blobInFlight = true;
          chain = chain
            .then(() => handleBinaryBatch(event.data))
            .catch((e) => console.error("[pi-agent-adapter] binary batch error", e))
            .finally(() => {
              blobInFlight = false;
            });
          return;
        }
        if (blobInFlight) {
          chain = chain
            .then(() => handleTextFrame(event))
            .catch((e) => console.error("[pi-agent-adapter] handleFrame error", e));
          return;
        }
        handleTextFrame(event);
      };

      socket.onclose = () => {
        if (modeConflictRef.current) {
          if (socketRef.current === socket) socketRef.current = null;
          setConnected(false);
          setLoading(false);
          return;
        }
        if (!cancelled) {
          socketRef.current = null;
          setConnected(false);
          // loading 不动：下一连接 session_init 分支裁决（delta 保留 / full 骨架）。
          setTimeout(() => {
            if (!cancelled) {
              connectionVersionRef.current += 1;
              setConnectionVersion(connectionVersionRef.current);
            }
          }, 500);
        }
      };

      socket.onerror = (e) => {
        console.log("[pi-agent-adapter] ws error", e);
      };
    }

    connect();
    return () => {
      cancelled = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      const s = socketRef.current;
      if (s) {
        socketRef.current = null;
        s.close();
      }
      replayFlush();
    };
  }, [
    projectName,
    sessionId,
    connectionVersion,
    handleFrame,
    resetScalars,
    scheduleReplayFlush,
    replayFlush,
  ]);

  // Pass 2：渲染列表派生（与全局聊天页 pi 同一条管道）。
  const renderedMessages = useMemo(() => piFramesToThreadMessages(rawMessages), [rawMessages]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const textContent = (Array.isArray(message.content) ? message.content : [])
        .filter((p) => p.type === "text")
        .map((p) => (p as { text: string }).text)
        .join("\n");
      const pending = pendingAttachmentsRef.current?.takePendingAttachments?.() ?? null;
      const images = (pending?.images ?? []).map(({ mediaType, data }) => ({
        mimeType: mediaType,
        data,
      }));
      // uploads 文件提及行 / 内联文本块并入文本（claude/codex 同款组装语义）。
      const text = [
        textContent.trim(),
        ...(pending?.mentionLines ?? []),
        ...(pending?.inlineTexts ?? []),
      ]
        .filter(Boolean)
        .join("\n");
      if (!text && images.length === 0) return;
      updateStreamError(null);
      setCompactionRecovered(false);
      lastPromptRef.current = {
        text,
        ...(images.length > 0 ? { images } : {}),
      };
      setIsRunning(true);
      // 运行中的输入走 pi 原生 follow_up 队列（与 Claude Code「排队」同语义：
      // 等当前工具调用结束、没有更多转向消息后投递），不再落到服务端本地队列。
      sendToSocket({
        type: isRunning ? "follow_up" : "user",
        text,
        uuid: crypto.randomUUID(),
        ...(images.length > 0 ? { images } : {}),
      });
      pendingAttachmentsRef.current?.clearPendingAttachments?.();
    },
    [sendToSocket, isRunning, updateStreamError],
  );

  const onCancel = useCallback(async () => {
    sendToSocket({ type: "interrupt" });
  }, [sendToSocket]);
  const clearQueue = useCallback(() => {
    sendToSocket({ type: "clear_queue" });
  }, [sendToSocket]);
  const abortRetry = useCallback(() => {
    sendToSocket({ type: "abort_retry" });
  }, [sendToSocket]);
  const compact = useCallback(() => {
    sendToSocket({ type: "compact" });
  }, [sendToSocket]);
  // 手动重试（批次 12.3）：pi RPC 无「重试上一轮」命令，等价语义 = 重发最后一条
  // 用户 prompt（末尾 onNew 的文本+图片记忆优先，重连后回落到 raw 日志里的文本）。
  // 仅在错误在场且空闲时扫 raw（O(n) 扫描不进正常流式热路径）；memo 按 raw 身份缓存，
  // 空闲态标量帧引起的重渲染不重复倒扫。
  const lastUserPromptText = useMemo(
    () =>
      (streamError !== null || compactionRecovered) && !isRunning
        ? lastPiUserPromptText(rawMessages)
        : null,
    [streamError, compactionRecovered, isRunning, rawMessages],
  );
  const canRetry =
    (streamError !== null || compactionRecovered) &&
    !isRunning &&
    retry === null &&
    compaction === null &&
    lastUserPromptText !== null;
  const manualRetry = useCallback(() => {
    if (!canRetry) return;
    const text = lastUserPromptText;
    if (!text) return;
    const last = lastPromptRef.current;
    const images = last && last.text === text ? last.images : undefined;
    updateStreamError(null);
    setCompactionRecovered(false);
    setIsRunning(true);
    sendToSocket({
      type: "user",
      text,
      uuid: crypto.randomUUID(),
      ...(images?.length ? { images } : {}),
    });
  }, [canRetry, lastUserPromptText, sendToSocket, updateStreamError]);

  // 配置热切换（M2）：pi 的 set_model / set_thinking_level 即时生效（app-server 不同，
  // 无需「下轮生效」cue）；服务端收到 response 后 refreshState → pi_state 帧回读当前值。
  const setModel = useCallback(
    (provider: string, modelId: string) => {
      sendToSocket({ type: "set_model", provider, modelId });
    },
    [sendToSocket],
  );
  const setThinking = useCallback(
    (level: string) => {
      sendToSocket({ type: "set_thinking", level });
    },
    [sendToSocket],
  );

  const respondUi = useCallback(
    (response: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean }) => {
      // 不做本地乐观删除（code review P2）：sendToSocket 在断线/half-open/延迟到 onopen
      // 时可能没送出去，先删卡片会让「服务端仍在等应答」的用户失去重试入口。以服务端
      // pi_ui_resolved 为准（它进 relay 回放，重连也会补到）。
      sendToSocket({ type: "respond_ui", ...response });
    },
    [sendToSocket],
  );
  const clearEditorText = useCallback(() => setEditorText(null), []);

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

  const runtime = useExternalStoreRuntime(storeAdapter);

  return {
    runtime,
    storeAdapter,
    isRunning,
    connected,
    loading,
    streamError,
    compactionRecovered,
    state,
    status,
    models,
    thinkingLevels,
    thinkingCurrent,
    commands,
    title,
    notice,
    statusLines,
    stats,
    queue,
    retry,
    compaction,
    uiRequests,
    editorText,
    clearEditorText,
    respondUi,
    onCancel,
    clearQueue,
    abortRetry,
    compact,
    manualRetry,
    canRetry,
    setModel,
    setThinking,
  };
}
