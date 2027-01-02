import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  AuiIf,
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  unstable_useSlashCommandAdapter,
  type Unstable_SlashCommand,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
  groupPartByType,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import {
  plainTextFormatter,
  triggerPopoverPanelClasses,
  TriggerPopoverItemRow,
  useTriggerPopoverActiveRef,
} from "../components/ui/composer-trigger";
import { MarkdownString } from "../components/markdown/MarkdownString";
import { MarkdownText } from "../components/markdown/MarkdownText";
import { AutoRetryBanner } from "../components/workbench/auto-retry-banner";
import { RetryCountBar } from "../components/workbench/retry-count-bar";
import { getAgentSession, getSkillSlashCatalog } from "../api/client";
import { customMessageText } from "./pi-frames";
import { useT, type TranslationKey, type TranslateFn } from "../i18n";
import { copyText } from "../lib/clipboard";
import { formatDuration, formatTokenCount } from "../lib/utils";
import {
  applySelection,
  contentsRange,
  expandRangeToParagraph,
  findTextBlock,
  rangeFromPoint,
  rangeWithinBlock,
  resolveSelectableBlock,
} from "../lib/text-selection";
import { isDebugButtonEnabled, isPerfTraceEnabled } from "../lib/debug-flags";
import { ComposerStopSend } from "../components/ui/composer-actions";
import { useComposerKeyboardAvoidance } from "../lib/use-composer-keyboard-avoidance";
import {
  decideDesktopEnterAction,
  handleMobileEnter,
  insertNewlineAtCursor,
  traceComposerEnterKeydown,
  useComposerEnterPolicy,
} from "../lib/composer-enter";
import { composerImeHandlers } from "../lib/composer-ime-watch";
import { measureFrom, timed } from "../lib/perf-trace";
import { useComposerDraft } from "../lib/composer-draft";
import { useIsMobile } from "../lib/use-is-mobile";
import { useAtom } from "jotai";
import { useConfirm } from "../components/shell/confirm-dialog";
import { tasksExpandedAtom } from "./console-model";
import { HtmlRenderContext } from "../components/markdown/markdown-components";
import { useOpenRenderTab } from "./workbench-model";
import {
  chatEntryBodyPaddingClasses,
  chatEntryFooterBottomGapClasses,
  chatEntryFooterPaddingClasses,
  chatEntryPaddingClasses,
  chatScrollPaddingClasses,
  ChatSkeleton,
  ComposerCard,
  isTurnActive,
  MOBILE_NAV_OVERLAY_CONSUMED,
  MOBILE_NAV_OVERLAY_GAP,
  shellSurfaceClasses,
} from "../components/shell/shell-primitives";
import { ShellIcon } from "../components/shell/icons";
import { ResourceStatePanel } from "../components/workbench/resource-state-panel";
import { Button } from "glisse";
import { PhosphorIcon } from "../components/shell/phosphor-icon";
import {
  canvasContextKey,
  canvasSelectionContextAtom,
  type CanvasSelectionContext,
} from "../lib/canvas-context-model";
import { Dialog, DialogContent } from "../components/ui/dialog";
import { ImageThumb } from "../components/ui/image-lightbox";
import {
  buildBubbleMenuActions,
  type BubbleMenuAvailability,
  type BubbleMenuSource,
} from "../lib/bubble-menu";
import {
  ActionMenu,
  useLongPressActions,
  useRowContextMenu,
  type ActionMenuItem,
} from "../components/ui/action-menu";
import {
  CheckpointEntryButton,
  CheckpointRollbackDialog,
  CheckpointUIContext,
  useCheckpointEntry,
  type CheckpointTarget,
} from "../components/claude/checkpoint-rollback";
import { useSessionCheckpoints } from "../hooks/session-checkpoints";
import {
  ContextUsageIndicator,
  EffortSelector,
  ModelSelector,
  PermissionModeSelector,
} from "../components/ui/composer-controls";
import {
  AttachmentChipRow,
  ComposerAttachMenu,
  useComposerAttachments,
} from "../components/ui/composer-attach";
import {
  buildToolCardToolProps,
  describeToolCall,
  getToolDisplayMeta,
  getToolRenderer,
  isToolCardRunning,
} from "../components/assistant-ui/tool-ui-registry";
import { GenUiWidgetMessage } from "../components/assistant-ui/gen-ui-widget-card";
import { Spinner, ToolHead, ToolIcon } from "../components/assistant-ui/tool-head";
import { AttachmentBubble, ATTACHMENT_CONFIG } from "../components/assistant-ui/attachment-bubble";
import { CompactBlock } from "../components/assistant-ui/compact-block";
import type { CodexNotice } from "./codex-adapter";
import { HookCard } from "../components/assistant-ui/hook-card";
import { CollapsibleSection } from "../components/assistant-ui/collapsible-section";
import { useVirtualizer } from "@tanstack/react-virtual";
import { createPortal } from "react-dom";
import {
  ClaudeBridgeContext,
  claudeBridgeKey,
  registerClaudeBridge,
  useClaudeSession,
  deriveStatus,
  mapTurnStatusTone,
  resolveAutoPermissionMode,
  sortTasks,
  type AgentContainerStatus,
  type PendingApproval,
  type AgentTailStats,
  type ExtractedImage,
  type ApiErrorAttachment,
  type PermissionUpdate,
  type RetryInfo,
  type TaskInfo,
  type TurnStats,
  type TurnStatusTone,
} from "./claude-adapter";
import { SubagentOverviewBar, agentCardExpandSignalAtom } from "./claude-subagent-overview";
import type {
  ClaudeContextUsage,
  ClaudeFileHistorySnapshot,
  ClaudeQueuedCommand,
  EffortLevel,
} from "@agents-remote/shared";
import { isUnresolvedControlRequest } from "@agents-remote/shared";

// ── Compact UI: TWO surfaces, NON-OVERLAPPING jobs ──────────────────
//
// A compaction shows up in the UI through three separate components. They
// were repeatedly confused during development, so the split is spelled out
// here once and referenced from all:
//
//   1. CompactProgress — INLINE transient card at the stream's tail while a
//      compaction is in flight (status "compacting"). Spinner + current hook
//      stage (running → summarizing). Driven by onCompact via bridgeRef
//      (status:compacting / hook_response / compact_boundary). Live-only:
//      history has no "compacting" state, so it never appears on replay.
//
//   2. CompactIndicator — TRANSIENT banner above the composer. Now shows ONLY
//      failure states ("interrupted" / "error"), auto-dismissing. The
//      "compacting" state moved to the inline CompactProgress card.
//
//   3. CompactBlock — PERMANENT inline block in the message stream. The
//      single source of truth that "a compaction happened". Driven by the
//      compact_boundary record via normalizeChatStream/renderChatStream, so it
//      appears identically in BOTH live streaming and history load (one path
//      — the single-source-pipeline rule).
//
// Why the split: a successful compaction is a permanent fact about the
// conversation, so it lives in the durable message stream (the block). The
// progress card and banner only communicate ephemeral state ("working on
// it" / "it failed"), which has no place in history. That is why there is NO
// "compacted" success status below — on success the banner clears to "idle"
// and the block carries the record.
type CompactStatus = "idle" | "compacting" | "interrupted" | "error";

type CompactState = {
  status: CompactStatus;
  // Hook-driven progress stage while status === "compacting".
  stage: "running" | "summarizing" | null;
  // Reason the last compaction was aborted, captured live from the compact
  // lifecycle (compact_result:failed + interrupt flag). Null on replay (JSONL
  // records no reason). Read by CompactAbortBanner to label the abort.
  lastAbortReason: "manual" | "system" | null;
  setCompacting: () => void;
  setInterrupted: () => void;
  setCompactError: () => void;
  // Success path: clear the banner. The block records the success.
  reset: () => void;
};

const ClaudeCompactContext = createContext<CompactState | null>(null);

// Synthetic tail message rendered as the inline CompactProgress card while a
// compaction is in flight. Appended to storeAdapter.messages only while
// compactStatus === "compacting"; removed once the compact_boundary lands.
const COMPACT_PROGRESS_MESSAGE = {
  role: "system",
  content: [{ type: "text", text: "" }],
  metadata: { custom: { systemMessageType: "compact-progress" } },
} as ThreadMessageLike;

// Permission modes the server CLI advertises (parsed from
// `claude --help --permission-mode`). ExitPlanMode approval reads this to
// decide whether "auto" mode is available (else fall back to acceptEdits).
const PermissionModesContext = createContext<readonly string[]>([]);

// Latest estimated_tokens of the in-flight response's thinking phase (null when
// not thinking). AssistantChatBubble reads this to show a live "Thinking… (N
// tokens)" indicator on assistant-ui's running placeholder before the thinking
// block arrives. Thread-level derived state; the placeholder's metadata is not
// ours to set, so it flows through context.
const LiveThinkingTokensContext = createContext<number | null>(null);

// 模型/权限显示层 helper 已迁 @/lib/model-labels（v1.4 批1 composer 控制行换代，
// 与 composer-controls 共用）；re-export 保持 ℹ RuntimeConfigDialog 的既有 import 源不变。
import { PERMISSION_MODE_LABELS } from "../lib/model-labels";
export {
  modelDisplayLabel,
  PERMISSION_MODE_LABELS,
  resolveCurrentModelAlias,
} from "../lib/model-labels";

function TaskPanel({
  collapsed,
  t,
  tasks,
  onToggle,
}: {
  collapsed: boolean;
  t: ReturnType<typeof useT>["t"];
  tasks: TaskInfo[];
  onToggle: () => void;
}) {
  // Sort: non-completed first, completed last; within the same group, by numeric
  // task id ascending. Shared with the collapsed-header first-in-progress pick.
  const sorted = sortTasks(tasks);

  const runningTasks = sorted.filter((t) => t.status !== "completed");
  const doneCount = sorted.length - runningTasks.length;
  // First in-progress task, shown under the collapsed title bar. Undefined when
  // nothing is in_progress → the row is omitted. Same sort order as the list.
  const firstInProgress = sorted.find((t) => t.status === "in_progress");
  // Collapsed: body hidden, only the title bar (+ optional first in-progress)
  // shows. Expanded: full list, capped at 3 visible rows — the rest scrolls.
  // Row height is ~1.5rem (text-caption line + icon); 3 rows = 4.5rem. The earlier
  // 1.75rem/row estimate let a 4th row fit inside the maxHeight, defeating the cap.
  const TASK_ROW_REM = 1.5;
  const TASK_MAX_VISIBLE = 3;
  const visible = collapsed ? [] : sorted;
  const totalHeight = Math.min(visible.length, TASK_MAX_VISIBLE) * TASK_ROW_REM;

  const renderRow = (task: TaskInfo) => {
    const title =
      task.subject ||
      task.description ||
      task.summary ||
      task.agentType ||
      task.workflowName ||
      t("claude.taskFallback", { id: task.id.slice(0, 6) });
    const hasTooltip = !!task.description && task.subject;
    const meta = [task.agentType, task.workflowName].filter(Boolean);
    return (
      <div
        key={task.id}
        className="flex items-start gap-2 text-caption"
        title={hasTooltip ? task.description : undefined}
      >
        <span className="mt-0.5 shrink-0">
          {task.status === "in_progress" ? (
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-assistant/40 border-t-assistant" />
          ) : task.status === "completed" ? (
            <svg
              className="h-3 w-3 text-success"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M3 8l3.5 3.5L13 5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : task.status === "error" ? (
            <svg
              className="h-3 w-3 text-error-text"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4 4l8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          ) : task.status === "pending" ? (
            <span className="inline-block h-3 w-3 rounded-full border border-dashed border-neutral-line" />
          ) : (
            <span className="inline-block h-3 w-3 rounded-full border border-neutral-line" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <span
            className={`block truncate ${task.status === "completed" ? "text-on-surface-muted" : task.status === "error" ? "text-error-text" : task.status === "pending" ? "text-on-surface-muted" : "text-on-surface-soft"}`}
          >
            <span className="text-on-surface-muted">#{task.id}</span> {title}
          </span>
          {(task.text || meta.length > 0) && (
            <span className="block truncate text-micro text-on-surface-muted">
              {task.text}
              {task.text && meta.length > 0 ? " · " : ""}
              {meta.join(" · ")}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="mb-1.5 shrink-0 rounded-xl border border-on-surface/10 bg-surface-raised/60 px-3 py-2 shadow-lg shadow-black/30 backdrop-blur-xl backdrop-saturate-150 lg:bg-surface-raised/80 lg:shadow-none lg:backdrop-blur-none">
      <button
        className={`flex w-full cursor-pointer items-center gap-1.5 text-left ${collapsed ? "" : "mb-1"}`}
        onClick={onToggle}
        type="button"
      >
        <svg
          className={`h-3 w-3 shrink-0 text-on-surface-muted transition ${collapsed ? "" : "rotate-90"}`}
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6 4l4 4-4 4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="text-caption font-medium text-on-surface-muted">{t("claude.tasks")}</span>
        <span className="text-micro text-on-surface-muted">
          {collapsed ? `${doneCount}/${sorted.length}` : sorted.length}
        </span>
        {collapsed && firstInProgress && (
          <>
            <span className="text-on-surface-muted">·</span>
            <span className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-assistant/40 border-t-assistant" />
            <span className="min-w-0 truncate text-caption text-on-surface-soft">
              <span className="text-on-surface-muted">#{firstInProgress.id}</span>{" "}
              {firstInProgress.subject ||
                firstInProgress.description ||
                firstInProgress.summary ||
                firstInProgress.agentType ||
                firstInProgress.workflowName ||
                t("claude.taskFallback", { id: firstInProgress.id.slice(0, 6) })}
            </span>
          </>
        )}
      </button>
      <div
        className="flex flex-col gap-1 overflow-y-auto"
        style={{ maxHeight: `${totalHeight}rem` }}
      >
        {visible.map(renderRow)}
      </div>
    </div>
  );
}

export function ClaudeChat({ projectName, sessionId }: { projectName: string; sessionId: string }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const { confirm, holder } = useConfirm();

  useComposerKeyboardAvoidance();

  const detail = useQuery({
    queryKey: ["projects", projectName, "agent-sessions", sessionId],
    queryFn: () => getAgentSession(projectName, sessionId),
  });

  const session = detail.data?.session;
  const availableModels = detail.data?.availableModels ?? [];
  const availableModelResolved = detail.data?.availableModelResolved;
  const availablePermissionModes = detail.data?.availablePermissionModes ?? [];

  // composer 附件（发图批）：状态挂 route 顶层（适配器 useClaudeSession 的取快照回调在
  // 此接线；ComposerWithInterrupt 深层经 props 消费）。
  const composerAttachments = useComposerAttachments({ projectName });
  // 画布选区待发上下文（M3）：卡片「引用」写 atom → chip 展示 → 发送时取走并入
  // prompt。atom 按会话隔离（workbench 用 CSS hidden 保留非激活 tab,全局单槽会让
  // A 会话的选区混进 B 会话的 prompt）;ref 镜像供 adapter options 的 take 回调读
  // 最新值（同附件 ref 纪律）。
  const [canvasState, setCanvasState] = useAtom(canvasSelectionContextAtom);
  const canvasKey = canvasContextKey(projectName, sessionId);
  const canvasCtx = canvasState[canvasKey] ?? null;
  const canvasCtxRef = useRef(canvasCtx);
  canvasCtxRef.current = canvasCtx;
  const clearCanvasContext = () => {
    setCanvasState((prev) => {
      if (!(canvasKey in prev)) return prev;
      const next = { ...prev };
      delete next[canvasKey];
      return next;
    });
  };
  // 未发送即关闭会话：条目是纯内存残留（keyed 读取无跨会话泄漏）,卸载时清自己的 key。
  // 前提：sessionId/projectName 在挂载期不变（ChatPanel 按会话 key 挂载）,空依赖闭包
  // 捕获首渲染的 canvasKey 是正确语义;若二者变为可变,此处需改为依赖驱动。
  useEffect(() => () => clearCanvasContext(), []);

  const {
    storeAdapter,
    bridge,
    currentModel,
    resolvedModel,
    modelSwitchVersion,
    permissionMode,
    contextUsage,
    aiTitle,
    agentName,
    loading,
    connected,
    liveThinkingTokens,
    tasks,
    retryInfo,
    pendingInteraction,
    pendingApprovals,
    opusplanActive,
    deltaEnter,
    queuedCommands,
    cancelQueuedEntry,
    heldCommands,
    resumeHeld,
    discardHeld,
  } = useClaudeSession(
    projectName,
    sessionId,
    detail.data?.session.modelAlias ?? detail.data?.session.model,
    detail.data?.session.permissionMode,
    // composer 附件接线（发图批）：onNew 发送瞬间取快照组帧、成功后清 chips。
    // onModeConflict（多端跟随）：会话被其它端切成 terminal → 失效 detail，AgentPanelRouter
    // 重读 mode 换渲染终端面板（本端 ChatPanel 随之分流撤下）。
    {
      takePendingAttachments: composerAttachments.takeSnapshot,
      clearPendingAttachments: composerAttachments.clear,
      takePendingModelContext: () => canvasCtxRef.current,
      clearPendingModelContext: clearCanvasContext,
      onModeConflict: () => {
        void queryClient.invalidateQueries({
          exact: true,
          queryKey: ["projects", projectName, "agent-sessions", sessionId],
        });
      },
    },
  );

  // 曾连上过（review 消化）：offlineCap={!connected} 在首连窗口同为 true，空会话离线反馈
  // 需区分「从未连上」（显骨架）与「连上后断了」（显离线）。effect 写入防 render 期副作用。
  const everConnectedRef = useRef(false);
  useEffect(() => {
    if (connected) everConnectedRef.current = true;
  }, [connected]);

  // 聊天流 ```html 代码块「渲染」→ 工作台 render tab（sandbox iframe）。瞬态：
  // 内容在内存 atom，刷新即失（normalizeRef 恢复时剔除 render tab）。
  const openRenderTab = useOpenRenderTab();

  // Effort has no in-process CLI switch on a direct-pull host: the server
  // relaunches the CLI (--resume + new CLAUDE_CODE_EFFORT_LEVEL) and reconnects
  // the stream. Warn when a turn is running (it gets interrupted), then switch
  // and invalidate the detail query — effort has no stream signal, so the
  // selector only sees the new value after the refetch.
  const onSelectEffort = async (effort: EffortLevel) => {
    // turn 活跃门读 REST detail 的 status——壳状态由 sessions-stream 广播保鲜
    //（invalidate detail query），无需再从 chat 流取 WS 实时标量。blocked 也打断
    // turn，语义同拦。
    if (session && isTurnActive(session.status)) {
      const ok = await confirm({
        title: t("claude.effort.restartTitle"),
        message: t("claude.effort.restartConfirmRunning"),
        confirmLabel: t("claude.effort.restart"),
        cancelLabel: t("cancel"),
        tone: "danger",
      });
      if (!ok) return;
    }
    bridge.switchEffort(effort);
    void queryClient.invalidateQueries({
      exact: true,
      queryKey: ["projects", projectName, "agent-sessions", sessionId],
    });
  };

  const [compactStatus, setCompactStatus] = useState<CompactStatus>("idle");
  const [compactStage, setCompactStage] = useState<"running" | "summarizing" | null>(null);
  const [lastCompactAbortReason, setLastCompactAbortReason] = useState<"manual" | "system" | null>(
    null,
  );
  const [tasksExpanded, setTasksExpanded] = useAtom(tasksExpandedAtom);

  // Approval-tray → chat 跳转句柄：VirtualizedThreadContent 挂载时填充
  // scrollToMessage（unpin + 定位 turn），卸载时清空。
  const scrollerApiRef = useRef<{ scrollToMessage: (messageIndex: number) => void } | null>(null);

  const compactState: CompactState = useMemo(
    () => ({
      status: compactStatus,
      stage: compactStage,
      lastAbortReason: lastCompactAbortReason,
      setCompacting: () => setCompactStatus("compacting"),
      setInterrupted: () => setCompactStatus("interrupted"),
      setCompactError: () => setCompactStatus("error"),
      reset: () => setCompactStatus("idle"),
    }),
    [compactStatus, compactStage, lastCompactAbortReason],
  );

  // Auto-dismiss the transient banner. "interrupted"/"error" linger 4s so
  // the user can read them, then clear. ("compacted" is intentionally not a
  // status — success is shown by the permanent CompactBlock, not here.)
  useEffect(() => {
    if (compactStatus === "interrupted" || compactStatus === "error") {
      const timer = setTimeout(() => setCompactStatus("idle"), 4000);
      return () => clearTimeout(timer);
    }
  }, [compactStatus]);

  // 注册 per-session bridge（第八轮批次 2b）：ℹ 浮层运行配置选择面经 registry 取用。
  // bridge 引用稳定（useMemo [sendToSocket]），effect 随挂载注册/卸载注销。
  useEffect(() => {
    registerClaudeBridge(claudeBridgeKey(projectName, sessionId), bridge);
    return () => registerClaudeBridge(claudeBridgeKey(projectName, sessionId), null);
  }, [bridge, projectName, sessionId]);

  // Bridge from the WebSocket compact lifecycle to the route's compact state.
  //   phase:"start"        → "compacting" + stage "running" → inline CompactProgress
  //                          card at the stream's tail (drives the progress UI).
  //   phase:"progress"     → stage "summarizing" (SessionStart:compact hook done).
  //   phase:"end" + error  → "interrupted"/"error" → CompactIndicator banner (4s).
  //   phase:"end" success  → reset; CompactBlock (compact_boundary) records it.
  bridge.onCompact = (event) => {
    if (event.phase === "start") {
      setCompactStatus("compacting");
      setCompactStage("running");
    } else if (event.phase === "progress") {
      setCompactStage("summarizing");
    } else if (event.error) {
      setCompactStatus(event.error === "interrupted" ? "interrupted" : "error");
      setLastCompactAbortReason(event.error === "interrupted" ? "manual" : "system");
      setCompactStage(null);
    } else {
      setCompactStatus("idle");
      setCompactStage(null);
    }
  };

  // While a compaction is in flight, append a synthetic tail message so the
  // CompactProgress card renders inline at the stream's end — same virtualizer
  // / auto-scroll pipeline as every other message (single-source pipeline).
  const storeAdapterWithCompact = useMemo(
    () =>
      compactStatus === "compacting"
        ? {
            ...storeAdapter,
            messages: [...(storeAdapter.messages ?? []), COMPACT_PROGRESS_MESSAGE],
          }
        : storeAdapter,
    [storeAdapter, compactStatus],
  );

  const runtime = useExternalStoreRuntime(storeAdapterWithCompact);

  // Turn checkpoint 浮层：会话级单例，目标存 state → 经 context 下发给消息级入口按钮
  //（frontend-notes §3 结构关系收敛成 state）。快照列表也在会话级订阅一次，逐条消息的
  // 入口按钮只读 context——每条各挂一个 query 会让订阅方数量随消息数增长。
  const [checkpointTarget, setCheckpointTarget] = useState<CheckpointTarget | null>(null);
  const checkpointList = useSessionCheckpoints(projectName, sessionId);
  const checkpoints = useMemo(
    () =>
      checkpointList.data && checkpointList.data.repository ? checkpointList.data.checkpoints : [],
    [checkpointList.data],
  );
  const checkpointUI = useMemo(
    () => ({ projectName, sessionId, checkpoints, openCheckpoint: setCheckpointTarget }),
    [projectName, sessionId, checkpoints],
  );

  return (
    <>
      <AssistantRuntimeProvider runtime={runtime}>
        <ClaudeBridgeContext.Provider value={bridge}>
          <PermissionModesContext.Provider value={availablePermissionModes}>
            <LiveThinkingTokensContext.Provider value={liveThinkingTokens}>
              <ClaudeCompactContext.Provider value={compactState}>
                <HtmlRenderContext.Provider value={openRenderTab}>
                  <CheckpointUIContext.Provider value={checkpointUI}>
                    <div
                      className={`flex min-h-0 flex-1 min-w-0 flex-col overflow-hidden ${shellSurfaceClasses.runtimeBody}`}
                    >
                      {detail.error instanceof Error ? (
                        // 顶部非滚动错误面板：穿透页导航行（+ 置顶条）浮层下让到行底
                        // （§7.6 / redesign-v2 §6.88；桌面变量未声明 = 0px；CONSUMED 归零变量
                        // → 下游 ThreadPrimitive / VirtualizedThreadContent 不再叠让位）。
                        <div
                          className={`shrink-0 px-4 py-2 sm:px-5 ${MOBILE_NAV_OVERLAY_GAP} ${MOBILE_NAV_OVERLAY_CONSUMED}`}
                        >
                          <ResourceStatePanel
                            message={detail.error.message}
                            title={t(
                              detail.data
                                ? "workbench.sessionRefreshFailed"
                                : "workbench.sessionLoadFailed",
                            )}
                            tone="danger"
                          >
                            <div className="mt-3">
                              <Button
                                disabled={detail.isFetching}
                                icon={<ShellIcon className="size-5" name="refresh" />}
                                className="touch:min-h-11"
                                loading={detail.isFetching}
                                onClick={() => void detail.refetch()}
                                size="lg"
                                tint="var(--primary)"
                                type="button"
                                variant="filled"
                              >
                                {t("retry")}
                              </Button>
                            </div>
                          </ResourceStatePanel>
                        </div>
                      ) : null}

                      <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                        <VirtualizedThreadContent
                          autoRetryEnabled
                          loading={loading}
                          projectName={projectName}
                          retryInfo={retryInfo}
                          scrollerApi={scrollerApiRef}
                          sessionId={sessionId}
                          offlineCap={!connected}
                          everConnected={everConnectedRef.current}
                          deltaEnter={deltaEnter}
                        />

                        <CompactIndicator />
                        <div
                          data-composer-float
                          // 底部间距 = max(浮动层固定底距 21px, nav 测高 + 4px)：无 nav（会话现场全屏）
                          // 卡片距屏幕物理底 21px（对齐 iOS 26 浮动 tab bar 口径，redesign-v2 §6.21）；
                          // 有 nav 时落在 nav 顶上方 4px——nav 测高已含其自身底距，不再叠加 env（防双重
                          // 避让，frontend-notes §1）。focus 前后 padding 恒定（均取 max 结果），避免
                          // textarea 获焦瞬间 pb 变化引发 layout shift（iOS WebKit 会因此取消键盘触发）。
                          // 键盘弹起后 --composer-keyboard-offset 把浮动区抬到键盘上方，pb 自然成为卡片与
                          // 键盘间距。桌面 lg:pb-2.5 收尾覆盖。
                          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 pb-[max(var(--shell-floating-bottom-inset),calc(var(--shell-mobile-bottom-nav-space,0px)+0.25rem))] lg:static lg:z-auto lg:px-4 lg:py-2.5 lg:pb-2.5"
                        >
                          <div
                            className="pointer-events-auto mx-auto w-full max-w-2xl transition-transform duration-200 ease-out lg:transition-none"
                            style={{
                              transform:
                                "translateY(calc(-1 * var(--composer-keyboard-offset, 0px)))",
                            }}
                          >
                            {tasks.length > 0 && (
                              <TaskPanel
                                collapsed={!tasksExpanded}
                                t={t}
                                tasks={tasks}
                                onToggle={() => setTasksExpanded((v) => !v)}
                              />
                            )}
                            {pendingApprovals.length > 0 ? (
                              <ApprovalTray
                                approvals={pendingApprovals}
                                onLocate={(messageIndex) =>
                                  scrollerApiRef.current?.scrollToMessage(messageIndex)
                                }
                              />
                            ) : null}
                            <ComposerPrimitive.TriggerPopoverRoot>
                              <ComposerPrimitive.Root>
                                <ComposerWithInterrupt
                                  opusplanActive={opusplanActive}
                                  currentModel={currentModel}
                                  currentResolved={resolvedModel ?? session?.model}
                                  availableModels={availableModels}
                                  availableModelResolved={availableModelResolved}
                                  modelSwitchVersion={modelSwitchVersion}
                                  permissionMode={permissionMode}
                                  contextUsage={contextUsage}
                                  availablePermissionModes={availablePermissionModes}
                                  projectName={projectName}
                                  sessionId={sessionId}
                                  compactStatus={compactStatus}
                                  pendingInteraction={pendingInteraction}
                                  connected={connected}
                                  onCancel={storeAdapter.onCancel}
                                  currentEffort={session?.effort}
                                  onSelectEffort={onSelectEffort}
                                  attachments={composerAttachments}
                                  canvasContext={canvasCtx}
                                  onRemoveCanvasContext={clearCanvasContext}
                                  queuedCommands={queuedCommands}
                                  onCancelQueuedEntry={cancelQueuedEntry}
                                  heldCommands={heldCommands}
                                  onResumeHeld={resumeHeld}
                                  onDiscardHeld={discardHeld}
                                />
                              </ComposerPrimitive.Root>
                            </ComposerPrimitive.TriggerPopoverRoot>
                            {aiTitle ? (
                              <div className="mt-1 flex justify-end px-1">
                                <span className="select-none max-w-[80%] truncate rounded-md bg-assistant-deep/40 px-2 py-0.5 text-micro text-assistant whitespace-nowrap">
                                  {agentName ? (
                                    <span className="mr-1.5 font-semibold text-assistant/60">
                                      {agentName}
                                    </span>
                                  ) : null}
                                  {aiTitle}
                                </span>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </ThreadPrimitive.Root>
                    </div>
                  </CheckpointUIContext.Provider>
                </HtmlRenderContext.Provider>
              </ClaudeCompactContext.Provider>
            </LiveThinkingTokensContext.Provider>
          </PermissionModesContext.Provider>
        </ClaudeBridgeContext.Provider>
      </AssistantRuntimeProvider>
      <CheckpointRollbackDialog
        target={checkpointTarget}
        onClose={() => setCheckpointTarget(null)}
        projectName={projectName}
        sessionId={sessionId}
      />
      {holder}
    </>
  );
}

// Shared fullscreen reader shell for the plan and ask cards. Provides a
// fixed, safe-area-aware overlay portaled to document.body (escaping the
// virtualizer's transform ancestor), a header bar with a role-specific left
// side + an always-right close button, a scrollable body, and an optional
// pinned footer (ExitPlanMode uses it for the approve/reject tail). Esc closes.
function FullscreenReader({
  header,
  onClose,
  closeLabel,
  children,
  footer,
}: {
  header: React.ReactNode;
  onClose: () => void;
  closeLabel: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Dialog defaultOpen onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // sm:max-w-none 必须：DialogContent base 的 sm:max-w-lg 是 sm-variant 组，无 variant
        // 的 max-w-none 经 twMerge 去不掉它 → 桌面端被钳到 512px 且贴左缘（inset-0 干掉
        // left-1/2 后不再居中）。全屏语义需全断点解除 max-w。
        className="fixed inset-0 z-[100] max-w-none sm:max-w-none w-full translate-x-0 translate-y-0 flex flex-col bg-surface-inset/95 backdrop-blur-sm"
        style={{
          paddingTop: "max(env(safe-area-inset-top, 0px), 0.75rem)",
          paddingBottom: "max(env(safe-area-inset-bottom, 0px), 0.75rem)",
          paddingLeft: "max(env(safe-area-inset-left, 0px), 0.75rem)",
          paddingRight: "max(env(safe-area-inset-right, 0px), 0.75rem)",
        }}
      >
        <div className="flex items-center gap-2 rounded-t-input border-b border-neutral-line/60 bg-surface-raised/60 px-4 py-2 sm:px-5">
          {header}
          <button
            type="button"
            onClick={onClose}
            className="ml-auto cursor-pointer rounded p-2 text-on-surface-muted transition hover:bg-neutral-line/60 hover:text-on-surface"
            aria-label={closeLabel}
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M4 4l8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <div className={`flex-1 overflow-y-auto ${chatScrollPaddingClasses}`}>{children}</div>
        {footer}
      </DialogContent>
    </Dialog>
  );
}

// 用户消息里的内联图片 part（发图批）：实时 echo 与 JSONL 回放同管道抵达（base64 图片块
// → adapter 转 dataUrl image part）。约束在气泡内自适应；点击图片打开 ImageLightbox 看大图
//（复用 markdown / tool_result 图片同一 lightbox，无边框变体保持气泡内原视觉）。
function UserImageView({ image }: { image: string }) {
  return <ImageThumb alt="" frameless src={image} />;
}

/**
 * 气泡菜单的复制动作：assistant-ui 只导出 `ActionBarPrimitive.Copy` 组件、不导出对应
 * hook（`useActionBarPrimitiveCopy` 在 dist 内部）。可用性谓词照抄其 disabled 判定
 * （messageHasSettledText：非 running 且至少一个非空文本 part），文本与 copied 反馈走
 * message scope 的 getCopyText / setIsCopied（悬停动作条同源）。
 *
 * 纯思考气泡（活动组展开里的 reasoning 成员等）没有 text part——assistant-ui 的
 * `getCopyText()` 只拼 text parts（空串），悬停复制钮因此曾是空操作。这里回退到
 * content 里的 reasoning 文本，让「复制」在触碰/右键菜单里真实可用。不可复制时返回
 * null，菜单项随之缺席。
 */
const BUBBLE_COPY_FEEDBACK_MS = 3000;

function useBubbleCopy(): { copy: () => void; copied: boolean } | null {
  const aui = useAui();
  const copyableText = useAuiState((s) => {
    if (s.message.role === "assistant" && s.message.status?.type === "running") return "";
    const text = s.message.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n");
    if (text.length > 0) return text;
    return s.message.content
      .map((part) => part as { type?: unknown; text?: unknown })
      .filter(
        (part) =>
          part.type === "reasoning" && typeof part.text === "string" && part.text.length > 0,
      )
      .map((part) => part.text as string)
      .join("\n\n");
  });
  const copied = useAuiState((s) => s.message.isCopied);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    [],
  );
  const copy = useCallback(() => {
    const text = aui.message.getCopyText() || copyableText;
    if (!text) return;
    void copyText(text).then((ok) => {
      if (!ok) return;
      aui.message.setIsCopied(true);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        aui.message.setIsCopied(false);
      }, BUBBLE_COPY_FEEDBACK_MS);
    });
  }, [aui, copyableText]);
  return copyableText.length > 0 ? { copy, copied } : null;
}

function BubbleCopyButton({
  copyState,
  className,
}: {
  copyState: { copy: () => void; copied: boolean };
  className?: string;
}) {
  const { t } = useT();
  const label = copyState.copied ? t("markdown.copied") : t("claude.message.copy");
  return (
    <button
      aria-label={label}
      className={className}
      onClick={copyState.copy}
      title={label}
      type="button"
    >
      <ShellIcon className="h-4 w-4" name={copyState.copied ? "check" : "doc.on.doc"} />
    </button>
  );
}

/**
 * 气泡菜单项构造：触屏长按（含「选取文字」）与桌面右键（仅复制 + checkpoint）共用。
 * 纯函数式映射，来源/可用性由 buildBubbleMenuActions 决定（见 lib/bubble-menu.ts）。
 */
function buildBubbleMenuItems(
  source: BubbleMenuSource,
  availability: BubbleMenuAvailability,
  t: TranslateFn,
  handlers: {
    onSelectText: () => void;
    copy: (() => void) | null;
    checkpoint: { label: string; open: () => void } | null;
  },
): ActionMenuItem[] {
  return buildBubbleMenuActions(source, availability).flatMap((action): ActionMenuItem[] => {
    if (action === "selectText") {
      return [
        {
          label: t("claude.message.selectText"),
          icon: <ShellIcon name="text.select" />,
          onSelect: handlers.onSelectText,
        },
      ];
    }
    if (action === "copy") {
      if (!handlers.copy) return [];
      return [
        {
          label: t("claude.message.copy"),
          icon: <ShellIcon name="doc.on.doc" />,
          onSelect: handlers.copy,
        },
      ];
    }
    if (!handlers.checkpoint) return [];
    return [
      {
        label: handlers.checkpoint.label,
        icon: <PhosphorIcon name="arrow-u-up-left" />,
        onSelect: handlers.checkpoint.open,
        className: "mt-2",
      },
    ];
  });
}

/**
 * 桌面右键 → 与触屏长按同源的气泡菜单（2026-12-16 真机反馈：桌面端没有复制入口——
 * 悬停动作条只有 12px 小图标、触屏长按在鼠标下不触发）。有选区时交还浏览器原生
 * 菜单：此时「右键→复制」应复制选中片段，而应用菜单的「复制」复制整条消息，语义不同。
 * 桌面不提供「选取文字」（原生鼠标选取保留）；只接管非 touch 的 button 2。
 */
function useBubbleContextMenu({
  availability,
  lastPointerTypeRef,
  openAt,
  onDesktopOpen,
}: {
  availability: BubbleMenuAvailability;
  lastPointerTypeRef: MutableRefObject<string>;
  openAt: (key: string, e: ReactMouseEvent) => void;
  onDesktopOpen: () => void;
}) {
  return (e: ReactMouseEvent) => {
    if (e.button !== 2) return;
    // 触屏长按在部分 Android 上会补发 contextmenu——那条路径归 useLongPressActions
    //（已有自己的计时与双卡守卫），不重复开卡。
    if (lastPointerTypeRef.current === "touch") return;
    // Portal 合成事件按 fiber 树冒泡（frontend-notes §4）：查看器等 portal 子树内的右键
    // 不属于气泡本体，交还原生行为（选区复制等）。
    const current = e.currentTarget as EventTarget | null;
    const target = e.target as EventTarget | null;
    if (current instanceof Node && target instanceof Node && !current.contains(target)) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    if (buildBubbleMenuActions("desktop", availability).length === 0) return;
    onDesktopOpen();
    openAt("bubble", e);
  };
}

/**
 * 菜单卡退场（spring ≈150ms）后系统焦点回落，可能顺带清掉刚写入的选区。写入后这段时间
 * 内的「非用户操作」坍缩视为系统清理并补写（真机「选区一闪而过」）；用户手势优先。
 */
const SELECTION_SETTLE_MS = 600;
/** 相对写入时刻的补写点：覆盖卡片退场与焦点回落的余波。 */
const SELECTION_REASSERT_DELAYS_MS = [180, 360] as const;

/**
 * 气泡「选取文字」状态机（用户 / 助手气泡共用）。
 *
 * 长按与选字共存：点菜单「选取文字」后进入**选区模式**——气泡切 `select-text`、调用方摘掉
 * 长按绑定，后续长按/拖动交还 WebKit 原生选字与系统编辑菜单；选区清空 / 移到气泡外时
 * （selectionchange）退出，长按菜单恢复。
 *
 * 时序：菜单卡在按压点展开，退场 spring 期间仍盖住按压点——所以 caret Range 在**长按触发
 * 瞬间**（菜单尚未挂载）由 `capture` 捕获，而不是等点菜单项后再 hit-test（frontend-notes §55）。
 */
function useBubbleTextSelection() {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<{ range: Range | null; target: Element | null } | null>(null);
  // 选区是否已真正写入：WebKit 可能在 rAF 之前因菜单项点击派发一次坍缩的 selectionchange，
  // 若直接按「坍缩即退出」判定会抢跑（cleanup 取消 rAF → 永无选区，真机表现为菜单项无效）。
  const appliedRef = useRef(false);
  // 已写入的选区本身。菜单卡退场时系统可能夺走焦点并清掉选区（真机「选区一闪而过」），
  // settle 窗口内据它补写；用户亲手操作过（gestureRef）则用户意图优先，不再补写。
  const rangeRef = useRef<Range | null>(null);
  const writtenAtRef = useRef(0);
  const gestureRef = useRef(false);
  const selectingRef = useRef(false);
  const [selecting, setSelecting] = useState(false);

  useEffect(() => {
    selectingRef.current = selecting;
  }, [selecting]);

  const capture = useCallback(
    (e: { clientX: number; clientY: number; target: EventTarget | null }) => {
      const bubble = bubbleRef.current;
      if (!bubble) return;
      anchorRef.current = {
        range: rangeFromPoint(document, e.clientX, e.clientY, bubble),
        target: e.target instanceof Element ? e.target : null,
      };
    },
    [],
  );

  const exitSelection = useCallback(() => {
    appliedRef.current = false;
    gestureRef.current = false;
    rangeRef.current = null;
    setSelecting(false);
  }, []);

  /**
   * 补写已保存的选区（Range 仍挂在气泡内才写）。系统侧清理走这里，不触发模式退出。
   * 用户手势优先：定时补写同样让位（否则会把用户正在拖拽的选区拽回旧范围）。
   * 返回是否已处于有效选区（写入成功，或用户手势接管时无需处理）；false = Range 已失效。
   */
  const reassertSelection = useCallback((): boolean => {
    if (gestureRef.current) return true;
    const bubble = bubbleRef.current;
    const range = rangeRef.current;
    if (!selectingRef.current || !bubble || !range) return false;
    if (!bubble.contains(range.startContainer) || !bubble.contains(range.endContainer))
      return false;
    try {
      applySelection(document, range);
      return true;
    } catch {
      return false;
    }
  }, []);

  const requestSelect = useCallback(() => {
    appliedRef.current = false;
    gestureRef.current = false;
    rangeRef.current = null;
    setSelecting(true);
  }, []);

  // 应用选区：等 select-text 提交后再写 Range（user-select:none 下程序化选区不显示）。
  useEffect(() => {
    if (!selecting) return;
    const bubble = bubbleRef.current;
    if (!bubble) {
      setSelecting(false);
      return;
    }
    const anchor = anchorRef.current;
    const timers: number[] = [];
    const raf = requestAnimationFrame(() => {
      // 流式 re-render 可能让捕获的 Range 失效 → 逐级退：caret 块 → 纯文本段 → 按压元素 →
      // 整条气泡。
      const liveRange =
        anchor?.range && bubble.contains(anchor.range.startContainer) ? anchor.range : null;
      let range: Range | null = null;
      if (liveRange) {
        const block = findTextBlock(liveRange.startContainer, bubble);
        range = block
          ? (rangeWithinBlock(liveRange, block) ?? contentsRange(block))
          : expandRangeToParagraph(liveRange);
      }
      if (!range) {
        const block = resolveSelectableBlock(anchor?.target ?? null, bubble);
        range = block ? contentsRange(block) : null;
      }
      range ??= contentsRange(bubble);
      if (!range) {
        setSelecting(false);
        return;
      }
      try {
        applySelection(document, range);
        rangeRef.current = range;
        writtenAtRef.current = performance.now();
        appliedRef.current = true;
        anchorRef.current = null; // 锚点一次性消费，避免后续入口静默复用旧 Range
      } catch {
        setSelecting(false);
        return;
      }
      // 菜单卡退场 spring（≈150ms）结束时系统可能夺走焦点、顺带清掉选区——真机表现为
      // 「选区一闪而过」。卡片退场后补写；用户亲手操作过则不补（意图优先）。
      for (const delay of SELECTION_REASSERT_DELAYS_MS) {
        timers.push(window.setTimeout(reassertSelection, delay));
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [selecting, reassertSelection]);

  // 选区生命周期退出：清空 / 坍缩 / 移到气泡外（点空白、改选别的气泡）→ 长按菜单恢复。
  // 但「写入后 settle 窗口内、用户没亲手操作过」的坍缩 = 系统侧清理（菜单卡退场夺焦点），
  // 补写而不是退出——否则真机看到的就是「选区一闪而过」（frontend-notes §55）。
  useEffect(() => {
    if (!selecting) return;
    const onSelectionChange = () => {
      if (!appliedRef.current) return; // 选区尚未写入（rAF 前），忽略抢先的坍缩事件
      const selection = document.getSelection();
      const bubble = bubbleRef.current;
      if (!selection || !bubble) return;
      if (
        selection.rangeCount > 0 &&
        !selection.isCollapsed &&
        bubble.contains(selection.anchorNode)
      ) {
        return;
      }
      if (!gestureRef.current && performance.now() - writtenAtRef.current < SELECTION_SETTLE_MS) {
        // Range 已失效（流式 re-render 换掉文本节点）时补写是空操作——按清除处理退出，
        // 否则会卡在「没有选区但气泡仍是 select-text、长按也不可用」的残留态。
        if (reassertSelection()) return;
      }
      exitSelection();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [selecting, reassertSelection, exitSelection]);

  // 用户亲手操作（点 / 按键）后，选区的一切变化都是用户意图：不再补写、坍缩即退出，
  // 用户点空白清除选区能正常结束选区模式。
  useEffect(() => {
    if (!selecting) return;
    const mark = () => {
      gestureRef.current = true;
    };
    document.addEventListener("pointerdown", mark, true);
    document.addEventListener("keydown", mark, true);
    return () => {
      document.removeEventListener("pointerdown", mark, true);
      document.removeEventListener("keydown", mark, true);
    };
  }, [selecting]);

  return { bubbleRef, selecting, capture, requestSelect };
}

/** 触屏双击 → 进入选区模式（与长按菜单「选取文字」同一选区映射）。 */
const BUBBLE_DOUBLE_TAP_MAX_GAP_MS = 320;
const BUBBLE_TAP_MAX_DURATION_MS = 280;
const BUBBLE_DOUBLE_TAP_SLOP_PX = 24;
const BUBBLE_DOUBLE_TAP_IGNORE_SELECTOR =
  "a, button, input, textarea, select, [role='button'], [contenteditable='true'], img";

type BubbleSelectionHandle = Pick<
  ReturnType<typeof useBubbleTextSelection>,
  "capture" | "requestSelect"
>;

/**
 * 触屏双击气泡 → 在第二下点击位置进入选区模式（与长按菜单「选取文字」同源）。
 * 桌面鼠标双击走浏览器原生选词，不进此 hook（只认 pointerType === "touch"）。
 * 第二下在 pointerup 判定：两下轻点都需短按、小位移，且两下间隔/距离在阈值内——
 * 第二下若变成长按（>500ms）或拖动则自然不触发选区（长按路径照常出菜单）。
 * 交互元素（按钮/链接/图片等）上的双击不拦截，交还其自身行为。
 */
function useBubbleDoubleTapSelect(enabled: boolean, sel: BubbleSelectionHandle) {
  const pressRef = useRef<{
    x: number;
    y: number;
    at: number;
    pointerId: number;
    isSecondTap: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; at: number } | null>(null);

  useEffect(() => {
    if (!enabled) {
      pressRef.current = null;
      lastTapRef.current = null;
    }
  }, [enabled]);

  const onPointerDownCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!enabled || e.pointerType !== "touch") return;
      if (e.target instanceof Element && e.target.closest(BUBBLE_DOUBLE_TAP_IGNORE_SELECTOR)) {
        pressRef.current = null;
        lastTapRef.current = null;
        return;
      }
      const now = performance.now();
      const last = lastTapRef.current;
      pressRef.current = {
        x: e.clientX,
        y: e.clientY,
        at: now,
        pointerId: e.pointerId,
        isSecondTap:
          last !== null &&
          now - last.at <= BUBBLE_DOUBLE_TAP_MAX_GAP_MS &&
          Math.hypot(e.clientX - last.x, e.clientY - last.y) <= BUBBLE_DOUBLE_TAP_SLOP_PX,
      };
    },
    [enabled],
  );

  const onPointerUpCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const press = pressRef.current;
      if (!press || e.pointerType !== "touch" || e.pointerId !== press.pointerId) return;
      pressRef.current = null;
      const now = performance.now();
      const duration = now - press.at;
      const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      if (!enabled || duration > BUBBLE_TAP_MAX_DURATION_MS || moved > BUBBLE_DOUBLE_TAP_SLOP_PX) {
        lastTapRef.current = null;
        return;
      }
      if (press.isSecondTap) {
        lastTapRef.current = null;
        sel.capture({ clientX: e.clientX, clientY: e.clientY, target: e.target });
        sel.requestSelect();
        return;
      }
      lastTapRef.current = { x: e.clientX, y: e.clientY, at: now };
    },
    [enabled, sel],
  );

  const onPointerCancelCapture = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") return;
    if (pressRef.current?.pointerId === e.pointerId) pressRef.current = null;
  }, []);

  return { onPointerDownCapture, onPointerUpCapture, onPointerCancelCapture };
}

function UserChatBubble() {
  const message = useAuiState((s) => s.message);
  const custom = message.metadata?.custom as Record<string, unknown> | undefined;
  const { t } = useT();
  // 触屏长按 = 气泡菜单（2026-12-10 真机反馈：常显动作条直接压在气泡内容上）；
  // 桌面右键打开同一菜单卡但动作集不同（不含选取文字，保留原生鼠标选取/复制）。
  const ctx = useRowContextMenu();
  const sel = useBubbleTextSelection();
  const [menuSource, setMenuSource] = useState<BubbleMenuSource>("touch");
  const lastPointerTypeRef = useRef("mouse");
  // 长按触发瞬间先捕获 caret（此刻菜单卡尚未挂载，hit-test 稳定命中气泡）。
  const longPress = useLongPressActions((key, e) => {
    sel.capture(e);
    setMenuSource("touch");
    ctx.openAt(key, e);
  });
  const copy = useBubbleCopy();
  const checkpoint = useCheckpointEntry();
  const availability = { copyable: copy !== null, checkpoint: checkpoint !== null };
  const doubleTap = useBubbleDoubleTapSelect(availability.copyable && !sel.selecting, sel);
  const menuItems = buildBubbleMenuItems(menuSource, availability, t, {
    onSelectText: sel.requestSelect,
    copy: copy?.copy ?? null,
    checkpoint,
  });
  const touchMenuAvailable = buildBubbleMenuActions("touch", availability).length > 0;
  const openBubbleContextMenu = useBubbleContextMenu({
    availability,
    lastPointerTypeRef,
    openAt: ctx.openAt,
    onDesktopOpen: () => setMenuSource("desktop"),
  });

  const renderBody = () => (
    <>
      {/* Image part 渲染器（发图批）：文本照旧走默认 markdown，图片块走 UserImageView。 */}
      <MessagePrimitive.Parts components={{ Image: UserImageView }} />
      <SyntheticBodyView />
      <ApiErrorAttachments />
    </>
  );

  return (
    <MessagePrimitive.Root className="flex justify-end py-1.5 group relative">
      <RawDebugTooltip custom={custom} className="self-end" />
      <div
        {...(!sel.selecting && touchMenuAvailable ? longPress.bind("bubble") : {})}
        ref={sel.bubbleRef}
        data-chat-bubble="user"
        data-touch-no-select={sel.selecting ? undefined : ""}
        className={`min-w-0 max-w-full rounded-card rounded-br-thumb bg-user-deep/60 ${chatEntryPaddingClasses} text-body sm:text-body-compact max-h-[55vh] overflow-y-auto self-start ${
          sel.selecting ? "select-text" : ""
        }`}
        onContextMenu={openBubbleContextMenu}
        onClickCapture={(e) => {
          // 长按触发后浏览器补发的合成 click 吞掉（frontend-notes §23 guardClick 契约）。
          // capture 阶段拦：先于子按钮（用户图片 lightbox 等）的 onClick，长按图片不会顺带开图。
          if (longPress.guardClick()) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onPointerDownCapture={(e) => {
          lastPointerTypeRef.current = e.pointerType;
          doubleTap.onPointerDownCapture(e);
        }}
        onPointerUpCapture={doubleTap.onPointerUpCapture}
        onPointerCancelCapture={doubleTap.onPointerCancelCapture}
      >
        {renderBody()}
      </div>
      {/* 悬停动作条（桌面）：触屏不再常显（曾 touch:opacity-100，直接压在气泡内容上——
          2026-12-10 真机反馈）；触屏走气泡长按菜单（menuItems 同源）。 */}
      <ActionBarPrimitive.Root className="pointer-events-none absolute right-1 bottom-0 flex items-center gap-0.5 opacity-0 transition-opacity hover-capable:group-hover:pointer-events-auto hover-capable:group-hover:opacity-100">
        <CheckpointEntryButton />
        {copy ? (
          <BubbleCopyButton
            className="inline-flex cursor-pointer items-center justify-center rounded p-1 text-on-surface-muted transition hover:text-on-surface-soft"
            copyState={copy}
          />
        ) : null}
      </ActionBarPrimitive.Root>
      {/* 长按菜单（触屏手势入口；桌面右键同卡不同动作集）。隐藏 trigger = 不占位，
          菜单只由长按坐标/右键坐标打开（history-list 同款先例）。 */}
      {touchMenuAvailable ? (
        <ActionMenu
          contextMenuPoint={ctx.pointFor("bubble")}
          items={menuItems}
          onContextMenuClose={ctx.close}
          trigger={<span className="hidden" />}
        />
      ) : null}
    </MessagePrimitive.Root>
  );
}

// Renders a selected AskUserQuestion option's `preview` markdown (often a code
// block or table) inline beneath the option, accordion-style. max-h + overflow
// keep long previews from blowing up the card. The caller passes indentation /
// padding / max-h via className (inline card vs fullscreen reader).
function OptionPreview({ text, className }: { text: string; className?: string }) {
  return (
    <div
      className={`rounded-input border border-neutral-line/40 bg-surface-inset/40 overflow-y-auto ${className ?? ""}`}
    >
      <MarkdownString text={text} />
    </div>
  );
}

// tone → localized status word (shown first) for the turn-end footer.
const TURN_STATUS_LABEL: Record<TurnStatusTone, TranslationKey> = {
  completed: "claude.turnStatus.completed",
  interrupted: "claude.turnStatus.interrupted",
  maxTurns: "claude.turnStatus.maxTurns",
  error: "claude.turnStatus.error",
  rateLimited: "claude.turnStatus.rateLimited",
  hookStopped: "claude.turnStatus.hookStopped",
  toolDeferred: "claude.turnStatus.toolDeferred",
};

// Compact caption under the turn's final assistant bubble summarizing what the
// turn cost: [status word] · N turns · $cost · tokens↓/↑ · duration. Sourced
// from the `result` message's turnStats (live-only — result isn't in JSONL).
// v2 M3-d：tone=completed → .done 绿横幅（03c 完成横幅，✓ + 状态词 + 统计 + .tm 时长）；
// 其余 tone → .stat 中性统计行（03d——错误细节由 ApiError 红卡承担，统计保持灰）。
function TurnStatsFooter({ stats, flush = false }: { stats: TurnStats; flush?: boolean }) {
  const { t } = useT();
  const tone = mapTurnStatusTone(stats.terminalReason, stats.subtype);

  const tailParts: string[] = [];
  if (typeof stats.numTurns === "number")
    tailParts.push(t("claude.turn.turns", { count: stats.numTurns }));
  if (typeof stats.totalCostUsd === "number") tailParts.push(`$${stats.totalCostUsd.toFixed(2)}`);
  const tokenBits: string[] = [];
  if (typeof stats.inputTokens === "number")
    tokenBits.push(`${formatTokenCount(stats.inputTokens)}↓`);
  if (typeof stats.outputTokens === "number")
    tokenBits.push(`${formatTokenCount(stats.outputTokens)}↑`);
  if (tokenBits.length > 0) tailParts.push(tokenBits.join(" "));
  const durationText =
    typeof stats.durationMs === "number" ? formatDuration(stats.durationMs) : null;

  if (!tone && tailParts.length === 0 && !durationText) return null;

  // flush = 气泡已去内距（padded 单盒）：由本组件补左右与底部内距；底部与左右同值
  // （用户反馈带消耗总结时气泡底边距过小）。否则气泡自带 chatEntryPaddingClasses，
  // 只补底部差值使底距 = 左右（单源常量见 shell-primitives.tsx）。
  const footerPaddingClass = flush ? chatEntryFooterPaddingClasses : "";
  const footerMarginClass = flush ? "" : ` ${chatEntryFooterBottomGapClasses}`;

  if (tone === "completed") {
    const banner = (
      // .turn-complete 绿横幅（03c）：类名原 .done（541099c 让位 .dot 状态点变体），
      // 二轮 .complete 被子 agent 完成行占用 → 2026-12-19 改 .turn-complete（§34 同族）。
      // 文本不 truncate、允许换行（2026-10-18 用户反馈：统计串过长被省略号截断）。
      <div className={`turn-complete${flush ? "" : " mt-2"}${footerMarginClass}`} role="status">
        <span className="min-w-0 flex-1 break-words">
          ✓ {t(TURN_STATUS_LABEL[tone])}
          {tailParts.length > 0 ? ` · ${tailParts.join(" · ")}` : ""}
        </span>
        {durationText ? <span className="tm">{durationText}</span> : null}
      </div>
    );
    return flush ? <div className={footerPaddingClass}>{banner}</div> : banner;
  }
  const parts = [tone ? t(TURN_STATUS_LABEL[tone]) : null, ...tailParts, durationText].filter(
    (p): p is string => p !== null,
  );
  const stat = (
    <div className={`stat${flush ? "" : " mt-1.5"}${footerMarginClass}`}>{parts.join(" · ")}</div>
  );
  return flush ? <div className={footerPaddingClass}>{stat}</div> : stat;
}

function AssistantChatBubble() {
  const message = useAuiState((s) => s.message);
  const isEmpty =
    !message.content || (Array.isArray(message.content) && message.content.length === 0);
  const msgStatus = (message as { status?: { type?: string } }).status;
  const isStreaming = msgStatus?.type === "running";
  const custom = message.metadata?.custom as Record<string, unknown> | undefined;
  const turnStats = custom?.turnStats as TurnStats | undefined;
  const { t } = useT();
  const liveThinkingTokens = useContext(LiveThinkingTokensContext);
  // 含思考的消息：气泡去内距，由内嵌 ReasoningGroup padded 单盒承担（同系统 file-history
  // 气泡；否则气泡 padding + 44px 折叠头双层叠加，移动端上边距过大；混合正文与
  // turnStats 也走同一路径，正文/统计条各自补齐左右与底部内距）。
  const hasReasoning =
    message.content.length > 0 && message.content.some((part) => part.type === "reasoning");
  const padlessBubble = hasReasoning && !custom?.syntheticBody;
  // 触屏长按 = 气泡菜单（与用户气泡同一标准）：动作集与悬停动作条一致，流式中不提供
  // 复制（内容未定稿）。无可用动作时（空流式消息）不挂手势，避免空菜单。
  // 桌面右键菜单只含复制/可用项（不含选取文字），保留原生鼠标选取/复制。
  const ctx = useRowContextMenu();
  const sel = useBubbleTextSelection();
  const [menuSource, setMenuSource] = useState<BubbleMenuSource>("touch");
  const lastPointerTypeRef = useRef("mouse");
  const longPress = useLongPressActions((key, e) => {
    sel.capture(e);
    setMenuSource("touch");
    ctx.openAt(key, e);
  });
  const copy = useBubbleCopy();
  const availability = { copyable: copy !== null, checkpoint: false };
  const doubleTap = useBubbleDoubleTapSelect(availability.copyable && !sel.selecting, sel);
  const menuItems = buildBubbleMenuItems(menuSource, availability, t, {
    onSelectText: sel.requestSelect,
    copy: copy?.copy ?? null,
    checkpoint: null,
  });
  const touchMenuAvailable = buildBubbleMenuActions("touch", availability).length > 0;
  const openBubbleContextMenu = useBubbleContextMenu({
    availability,
    lastPointerTypeRef,
    openAt: ctx.openAt,
    onDesktopOpen: () => setMenuSource("desktop"),
  });

  const renderBody = () => (
    <>
      <AuiIf
        condition={(s) => s.message.content.length === 0 && s.message.status?.type === "running"}
      >
        {liveThinkingTokens != null ? (
          <div className="flex items-center gap-2 py-1 text-assistant/90">
            <ToolHead
              icon="thinking"
              badge={t("claude.thinking.title")}
              badgeClassName="bg-assistant/10 text-assistant"
              detail={`${formatTokenCount(liveThinkingTokens)} tokens`}
              status="running"
            />
          </div>
        ) : (
          <div className="flex items-center gap-1.5 py-1">
            <span className="h-2 w-2 animate-bounce rounded-full bg-user [animation-delay:0ms]" />
            <span className="h-2 w-2 animate-bounce rounded-full bg-user [animation-delay:150ms]" />
            <span className="h-2 w-2 animate-bounce rounded-full bg-user [animation-delay:300ms]" />
          </div>
        )}
      </AuiIf>
      <AuiIf condition={(s) => s.message.content.length > 0}>
        <ReasoningPaddedContext.Provider value={padlessBubble}>
          <MessagePrimitive.GroupedParts
            groupBy={groupPartByType({ reasoning: ["group-reasoning"] })}
          >
            {({ part, children }) => {
              switch (part.type) {
                case "group-reasoning": {
                  return (
                    <ReasoningGroup running={part.status.type === "running"}>
                      {children}
                    </ReasoningGroup>
                  );
                }
                case "reasoning":
                  return <span className="whitespace-pre-wrap">{part.text}</span>;
                case "text":
                  return padlessBubble ? (
                    <div className={chatEntryBodyPaddingClasses}>
                      <MarkdownText />
                    </div>
                  ) : (
                    <MarkdownText />
                  );
                // tool-call 不再内联于 assistant 气泡（adapters 一律拆为 system tool-card）；
                // renderer 自身带 padded 内距，若未来内联须先让外层气泡去内距，避免双层 padding。
                default:
                  return null;
              }
            }}
          </MessagePrimitive.GroupedParts>
        </ReasoningPaddedContext.Provider>
        {isStreaming ? (
          <div
            className={
              padlessBubble
                ? `flex items-center gap-1.5 ${chatEntryBodyPaddingClasses}`
                : "mt-2 flex items-center gap-1.5 py-1"
            }
          >
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-user/60 [animation-delay:0ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-user/60 [animation-delay:150ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-user/60 [animation-delay:300ms]" />
          </div>
        ) : null}
      </AuiIf>
      <SyntheticBodyView />
      <ApiErrorAttachments padded={padlessBubble} />
      {turnStats ? <TurnStatsFooter stats={turnStats} flush={padlessBubble} /> : null}
    </>
  );

  return (
    <MessagePrimitive.Root className="flex justify-start py-1.5 group relative">
      <div
        {...(touchMenuAvailable && !sel.selecting ? longPress.bind("bubble") : {})}
        ref={sel.bubbleRef}
        data-chat-bubble="assistant"
        data-touch-no-select={sel.selecting ? undefined : ""}
        className={`min-w-0 max-w-full rounded-card rounded-bl-thumb bg-surface-raised/70 ${
          padlessBubble ? "" : chatEntryPaddingClasses
        } self-start ${sel.selecting ? "select-text" : ""}`}
        onContextMenu={openBubbleContextMenu}
        onClickCapture={(e) => {
          if (longPress.guardClick()) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onPointerDownCapture={(e) => {
          lastPointerTypeRef.current = e.pointerType;
          doubleTap.onPointerDownCapture(e);
        }}
        onPointerUpCapture={doubleTap.onPointerUpCapture}
        onPointerCancelCapture={doubleTap.onPointerCancelCapture}
      >
        {renderBody()}
      </div>
      <RawDebugTooltip custom={custom} className="self-end" />
      <ActionBarPrimitive.Root className="pointer-events-none absolute right-1 bottom-0 flex items-center gap-0.5 opacity-0 transition-opacity hover-capable:group-hover:pointer-events-auto hover-capable:group-hover:opacity-100">
        {!isEmpty && !isStreaming && copy ? (
          <BubbleCopyButton
            className="inline-flex cursor-pointer items-center justify-center rounded p-1 text-on-surface-muted transition hover:text-on-surface-soft"
            copyState={copy}
          />
        ) : null}
      </ActionBarPrimitive.Root>
      {/* 长按菜单（与用户气泡同一标准；触屏长按入口，桌面右键同卡不同动作集）。 */}
      {touchMenuAvailable ? (
        <ActionMenu
          contextMenuPoint={ctx.pointFor("bubble")}
          items={menuItems}
          onContextMenuClose={ctx.close}
          trigger={<span className="hidden" />}
        />
      ) : null}
    </MessagePrimitive.Root>
  );
}

// 活动组展开态里的思考成员复用原 AssistantChatBubble 路径；上下文让内嵌
// ReasoningGroup 默认展开（保留长按选区/复制等原气泡交互）。
const ActivityMemberExpandedContext = createContext(false);
// 外层 assistant 气泡是否含思考（此时气泡已去内距，折叠头拥有 padded 单盒内距）。
const ReasoningPaddedContext = createContext(false);

function ReasoningGroup({ running, children }: { running: boolean; children: React.ReactNode }) {
  const { t } = useT();
  const message = useAuiState((s) => s.message);
  const custom = message.metadata?.custom as Record<string, unknown> | undefined;
  const estimatedTokens =
    typeof custom?.estimatedTokens === "number" ? custom.estimatedTokens : null;
  const expandedByDefault = useContext(ActivityMemberExpandedContext);
  const padded = useContext(ReasoningPaddedContext);

  return (
    <CollapsibleSection
      defaultExpanded={expandedByDefault}
      padded={padded}
      className={`${padded ? "" : "my-1 "}text-ink-1`}
      dividerClassName="border-sep"
      header={
        <ToolHead
          icon="thinking"
          iconClassName="text-pin"
          badge={t("claude.thinking.title")}
          badgeClassName="bg-tint-purple text-ink-1"
          detail={estimatedTokens != null ? `${formatTokenCount(estimatedTokens)} tokens` : null}
          status={running ? "running" : null}
        />
      }
    >
      <div className="whitespace-pre-wrap text-caption text-ink-1 [overflow-wrap:anywhere]">
        {children}
      </div>
    </CollapsibleSection>
  );
}

// ── Synthetic Body: rendered inside parent bubble when a child message has isSynthetic: true ──

function SyntheticBodyView() {
  const message = useAuiState((s) => s.message);
  const custom = message.metadata?.custom as Record<string, unknown> | undefined;
  const syntheticBody = custom?.syntheticBody as string | undefined;
  if (!syntheticBody) return null;

  return (
    <>
      <div className="border-t border-dashed border-neutral-line/20 my-1.5" />
      <SyntheticBodyRow body={syntheticBody} />
    </>
  );
}

function SyntheticBodyRow({ body }: { body: string }) {
  const [expanded, setExpanded] = useState(false);
  const preview = body.slice(0, 120).replace(/\n/g, " ");

  return (
    <div>
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-1 py-0.5 text-left hover:bg-neutral-line/5 rounded transition cursor-pointer min-w-0"
        onClick={() => setExpanded(!expanded)}
      >
        <span className="text-on-surface-muted text-micro shrink-0 leading-none">
          {expanded ? "▾" : "▸"}
        </span>
        <svg
          className="h-3 w-3 shrink-0 text-on-surface-muted/70"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="3" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M8 9h8M8 13h8M8 17h5"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
        <span className="text-micro text-on-surface-muted/80 truncate min-w-0">{preview}</span>
        <span className="text-micro text-on-surface-muted/50 ml-auto shrink-0 whitespace-nowrap">
          {!expanded ? " ▸" : null}
        </span>
      </button>
      {expanded && (
        <div className="ml-7 pl-2 border-l-2 border-neutral-line/30">
          <pre className="text-micro whitespace-pre-wrap break-all leading-relaxed text-on-surface-soft/50 max-h-60 overflow-y-auto">
            {body}
          </pre>
        </div>
      )}
    </div>
  );
}

function ApiErrorAttachments({ padded = false }: { padded?: boolean }) {
  const message = useAuiState((s) => s.message);
  const custom = message.metadata?.custom as Record<string, unknown> | undefined;
  const apiErrors = custom?.apiErrors as ApiErrorAttachment[] | undefined;
  if (!apiErrors || apiErrors.length === 0) return null;

  const content = (
    <>
      <div className="border-t border-dashed border-error/20 my-1.5" />
      {apiErrors.map((err, i) => (
        <ApiErrorRow key={i} attachment={err} />
      ))}
    </>
  );
  return padded ? <div className={chatEntryBodyPaddingClasses}>{content}</div> : content;
}

// API 错误行（§6.83：danger tint 卡 + mono 错误行 + 展开详情；旧 `.errcard` 已退役）。
// 折叠交互保留（原始错误全文在展开区）；原型 e2 静态建议文案（「可降低并发或稍后重试」）
// 无真实数据来源不画，标题行右端放真实 retry 元数据（attempt N/M · Ns）。
function ApiErrorRow({ attachment }: { attachment: ApiErrorAttachment }) {
  const { t } = useT();
  const [expanded, setExpanded] = useState(false);
  const label = attachment.error ?? "error";
  const detail = attachment.text;
  const retry = extractRetryInfo(attachment);

  return (
    <div className={`my-1.5 rounded-card px-3 py-2 ${shellSurfaceClasses.danger}`}>
      <button
        aria-expanded={expanded}
        type="button"
        className="flex w-full cursor-pointer items-center gap-2 text-left text-footnote font-mono text-error-text"
        onClick={() => setExpanded(!expanded)}
      >
        <ShellIcon className="size-4 shrink-0" name={expanded ? "chevron-down" : "chevron-right"} />
        <ShellIcon className="size-4 shrink-0" name="warning-triangle" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 whitespace-nowrap">
          {retry
            ? retry.seconds
              ? t("claude.retry.attemptSeconds", {
                  attempt: retry.attempt,
                  max: retry.max,
                  seconds: retry.seconds,
                })
              : t("claude.retry.attempt", { attempt: retry.attempt, max: retry.max })
            : null}
        </span>
      </button>
      {expanded && (
        <div className="mt-2 border-l-2 border-error/20 pl-2">
          <pre className="text-micro whitespace-pre-wrap break-all leading-relaxed text-on-surface-soft">
            {detail}
          </pre>
        </div>
      )}
    </div>
  );
}

function extractRetryInfo(
  err: ApiErrorAttachment,
): { attempt: number; max: number; seconds?: string } | null {
  const raw = err.raw as Record<string, unknown> | undefined;
  if (!raw) return null;
  const attempt = raw.retryAttempt as number | undefined;
  const maxRetries = raw.maxRetries as number | undefined;
  const inMs = raw.retryInMs as number | undefined;
  if (attempt == null || maxRetries == null) return null;
  return {
    attempt,
    max: maxRetries,
    seconds: inMs != null ? (inMs / 1000).toFixed(1) : undefined,
  };
}

/**
 * 诊断入口已迁全局通用通道（components/shell/diag-fab.tsx）：设置 → 通用 →
 * 诊断日志开关控制，挂 App shell 不限会话页。
 */

function RawDebugTooltip({
  custom,
  className,
  compact = false,
}: {
  custom?: Record<string, unknown>;
  className?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  // The (i) raw-message tooltip is gated behind a runtime switch (default ON).
  // Flip via __arDebug.debugButton(false) in the console, then reload.
  if (!isDebugButtonEnabled()) return null;
  // _rawMessages is populated from normalizeChatStream's _rawSnapshots.
  // _raw is for legacy call sites (attachments, enrichBubbleMetadata).
  const rawMessages = custom?._rawMessages as unknown[] | undefined;
  const rawSingle = custom?._raw as unknown;
  const displayData =
    rawMessages && rawMessages.length > 0 ? rawMessages : rawSingle ? rawSingle : null;
  if (!displayData) return null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`rounded ${compact ? "p-0.5" : "p-2"} text-on-surface-muted hover:text-assistant transition cursor-pointer ${className ?? ""}`}
        onClick={() => setOpen(!open)}
        aria-label="View raw message"
      >
        <svg
          className={compact ? "h-3 w-3" : "h-4 w-4"}
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.2" />
          <path d="M8 5v0M8 7v4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      {open ? (
        <RawDebugPopover
          text={JSON.stringify(displayData, null, 2)}
          anchor={btnRef.current}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function RawDebugPopover({
  text,
  anchor,
  onClose,
}: {
  text: string;
  anchor: HTMLButtonElement | null;
  onClose: () => void;
}) {
  const rect = anchor?.getBoundingClientRect();
  const maxW = Math.min(window.innerWidth * 0.9, 28 * 16);
  const panelMaxH = Math.min(window.innerHeight * 0.8, 768);
  // Prefer right-aligning the panel's right edge to the button. When the
  // button sits near the left edge (short bubbles like brown attachment
  // notices), right-aligning would clamp to the viewport left and leave the
  // panel detached far to the right of the button — so fall back to left-
  // aligning the panel to the button in that case.
  const btnRight = Math.min(rect?.right ?? window.innerWidth, window.innerWidth - 8);
  const btnLeft = Math.max(8, rect?.left ?? 8);
  const rightAlignedLeft = btnRight - maxW;
  const left = Math.max(
    8,
    Math.min(rightAlignedLeft >= 8 ? rightAlignedLeft : btnLeft, window.innerWidth - 8 - maxW),
  );

  // Position below button when there's room; flip above when not.
  let top = rect ? rect.bottom + 4 : undefined;
  if (top != null && top + panelMaxH > window.innerHeight) {
    // Not enough space below — position above the button instead
    top = Math.max(8, (rect?.top ?? 0) - panelMaxH - 4);
  }
  // Absolute fallback when even above doesn't fit
  if (top != null && top + panelMaxH > window.innerHeight) {
    top = Math.max(8, window.innerHeight - panelMaxH - 8);
  }

  const style: React.CSSProperties = rect
    ? {
        position: "fixed",
        top,
        left,
        zIndex: 50,
        maxWidth: maxW,
      }
    : { position: "fixed", bottom: 8, right: 8, zIndex: 50, maxWidth: maxW };

  // Portal to document.body because this popover renders inside a virtualizer
  // turn item that has transform:translateY(...). Per CSS spec, position:fixed
  // inside a transform ancestor positions relative to that ancestor, not the
  // viewport — so getBoundingClientRect() (viewport coords) and position:fixed
  // (transform-relative coords) would mismatch by thousands of pixels.
  return createPortal(
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        style={style}
        className="max-h-[min(80vh,48rem)] overflow-y-auto overflow-x-hidden rounded-menu border border-neutral-line/50 bg-surface-inset p-3 shadow-xl"
      >
        <pre className="text-micro leading-relaxed text-on-surface-soft whitespace-pre-wrap break-all">
          {text}
        </pre>
      </div>
    </>,
    document.body,
  );
}

// 顶层聊天流里 MessageRouter 为每条消息包一层，把按可见 units 重算的独立工具卡
// 位置传给 SystemChatBubble（AgentContainer 体等子渲染不包 → 读 adapter 原值）。
const ToolGroupPositionContext = createContext<ToolGroupPos | null>(null);

// ── Tool-card 卡体（单卡与聚合折叠展开共用）──────────────────────────
// embedded=true：聚合组展开项形态（§6.68）——无 groupPos 边框拼接，由聚合组容器
// 承担外框与间距（卡体内距由各 renderer 的 CollapsibleSection padded 或 MCP 卡自身
// 承担，外层只给边框/背景；非 embedded 同值）。
function ToolCardInner({
  custom,
  toolName,
  embedded = false,
  groupPosition,
}: {
  custom: Record<string, unknown> | undefined;
  toolName: string;
  embedded?: boolean;
  groupPosition?: ToolGroupPos;
}) {
  const { t } = useT();
  const ToolUI = getToolRenderer(toolName);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ToolUIAny = ToolUI as React.ComponentType<any>;
  const progress = custom?.progress as
    | {
        subagentType?: string;
        description: string;
        lastToolName?: string;
        usage: { total_tokens: number; tool_uses: number; duration_ms: number };
      }
    | undefined;
  const backgroundTask = custom?.backgroundTask as
    | {
        taskId: string;
        taskType?: string;
        description?: string;
        active: boolean;
      }
    | undefined;
  const controlRequestId = custom?.controlRequestId as string | undefined;
  // custom → renderer props 重建单源于 registry 的 buildToolCardToolProps
  // （内联字面量曾漏 structuredContent 致卡片主路径不可达，2026-10-20）。
  const toolProps = buildToolCardToolProps(custom, toolName);
  const groupPos = embedded
    ? "solo"
    : (groupPosition ?? (custom?.toolGroupPosition as ToolGroupPos) ?? "solo");
  // 权限金色边框只在「待批准」期显：shared isUnresolvedControlRequest 单源谓词
  // （controlRequestId 注入且未解决：无 result、未中断）。批准后 tool 收 result、
  // 拒绝经 cancelControlRequest 触发 interrupted —— 两者都清边框。
  const needsPermission = isUnresolvedControlRequest({
    controlRequestId: typeof controlRequestId === "string" ? controlRequestId : "",
    result: custom?.result,
    isInterrupted: custom?.isInterrupted === true,
  });
  const cardBorder: Record<string, string> = {
    solo: "rounded-input border border-neutral-line/60",
    first: "rounded-t-input border-l border-r border-t border-neutral-line/60",
    middle: "border-l border-r border-neutral-line/60 border-t border-neutral-line/50",
    last: "rounded-b-input border-l border-r border-b border-neutral-line/60 border-t border-neutral-line/50",
  };
  const baseBorder = cardBorder[groupPos] ?? cardBorder.solo;
  const amberRing = needsPermission
    ? "ring-2 ring-assistant/40 shadow-[0_0_16px_color-mix(in_srgb,var(--color-assistant)_15%,transparent)]"
    : "";
  const pulseClass = needsPermission ? "animate-pulse" : "";
  return (
    <div
      className={`${baseBorder} ${amberRing} ${pulseClass} bg-surface-raised/40 overflow-hidden`}
    >
      <ToolUIAny {...toolProps} />
      {progress || backgroundTask ? (
        <div className={chatEntryBodyPaddingClasses}>
          {progress ? (
            <div className="flex items-center gap-2 text-caption border-t border-neutral-line/50 pt-2">
              {progress.subagentType ? (
                <span className="shrink-0 rounded bg-assistant-deep/30 px-1.5 py-0.5 text-micro font-medium text-assistant">
                  {progress.subagentType}
                </span>
              ) : null}
              <span className="truncate text-on-surface-soft">{progress.description}</span>
              <span className="shrink-0 text-on-surface-muted ml-auto tabular-nums">
                {progress.usage.tool_uses} tools · {formatTokenCount(progress.usage.total_tokens)}{" "}
                tokens ·{" "}
                {progress.usage.duration_ms >= 10000
                  ? `${Math.round(progress.usage.duration_ms / 1000)}s`
                  : `${progress.usage.duration_ms}ms`}
              </span>
            </div>
          ) : null}
          {backgroundTask ? (
            <div
              className={`${progress ? "mt-2 " : ""}flex items-center gap-2 border-t border-neutral-line/50 pt-2 text-caption`}
            >
              <span
                className={`inline-block h-3 w-3 shrink-0 rounded-full ${backgroundTask.active ? "animate-spin border-2 border-assistant/40 border-t-assistant" : "border border-neutral-line"}`}
              />
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-micro font-medium ${backgroundTask.active ? "bg-assistant-deep/30 text-assistant" : "bg-on-surface/5 text-on-surface-muted"}`}
              >
                {backgroundTask.active ? t("claude.backgroundRunning") : t("claude.backgroundTask")}
              </span>
              {backgroundTask.taskType ? (
                <span className="shrink-0 text-on-surface-muted">{backgroundTask.taskType}</span>
              ) : null}
              <span className="truncate text-on-surface-soft">
                <span className="text-on-surface-muted">#{backgroundTask.taskId.slice(0, 8)}</span>{" "}
                {backgroundTask.description ??
                  (custom?.args as { description?: string } | undefined)?.description ??
                  ""}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ── 工具/思考活动聚合折叠（§6.68 + §6.69）────────────────────────────
// 连续 ≥2 个 groupable 活动（tool-card 或 reasoning-only 消息）折叠为一条摘要行，
// 默认折叠；折叠态内容超出视口时单行横向滚动（广告屏式）。展开后逐成员复用原卡。
function GroupedToolCardMessage() {
  const custom = useAuiState(
    (s) => s.message.metadata?.custom as Record<string, unknown> | undefined,
  );
  const toolName = (custom?.toolName as string) ?? "?";
  return (
    <div data-activity-member="tool" className="relative">
      <ToolCardInner custom={custom} toolName={toolName} embedded />
      <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
    </div>
  );
}

// 展开组内的 reasoning-only 成员：复用原 AssistantChatBubble（保留长按选区/复制/
// 全屏等原气泡交互），上下文让内嵌 ReasoningGroup 默认展开。
function GroupedReasoningMember() {
  return (
    <div data-activity-member="reasoning" className="min-w-0">
      <ActivityMemberExpandedContext.Provider value={true}>
        <AssistantChatBubble />
      </ActivityMemberExpandedContext.Provider>
    </div>
  );
}

function EmptyActivityMember() {
  return null;
}

// 展开组内成员只可能是 reasoning-only assistant 或 tool-card system。
const ACTIVITY_MEMBER_COMPONENTS = {
  UserMessage: EmptyActivityMember,
  AssistantMessage: GroupedReasoningMember,
  SystemMessage: GroupedToolCardMessage,
} as const;

const ACTIVITY_TICKER_PX_PER_SECOND = 40;
const ACTIVITY_TICKER_MIN_DURATION_SECONDS = 6;
const ACTIVITY_TICKER_OVERFLOW_TOLERANCE_PX = 1;

type ActivityTickerRow = {
  kind: "reasoning" | "tool";
  icon: string;
  labelKey: string | null;
  fallback: string;
  detail: string | null;
  running: boolean;
};

type ActivitySummaryTuple = [
  ActivityTickerRow["kind"],
  string,
  string | null,
  string,
  string | null,
  number,
];

function ActivityGroup({ indices }: { indices: number[] }) {
  const { t } = useT();
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const [ticker, setTicker] = useState({ overflow: false, durationSeconds: 0 });
  // selector 只产出 primitive JSON 字符串（useAuiState 需引用稳定，§useaui-state-selector-stability）。
  const summaryJson = useAuiState((s) =>
    JSON.stringify(
      indices.map((i): ActivitySummaryTuple => {
        const m = s.thread.messages[i];
        const custom = (m?.metadata?.custom ?? {}) as Record<string, unknown>;
        if (m && isReasoningOnlyAssistantMessage(m)) {
          const running = (m as { status?: { type?: string } }).status?.type === "running";
          const estimatedTokens =
            typeof custom.estimatedTokens === "number" ? custom.estimatedTokens : null;
          return [
            "reasoning",
            "thinking",
            "claude.thinking.title",
            "",
            estimatedTokens != null ? `${formatTokenCount(estimatedTokens)} tokens` : null,
            running ? 1 : 0,
          ];
        }
        const toolName = (custom.toolName as string) ?? "?";
        const meta = getToolDisplayMeta(toolName);
        const running = isToolCardRunning(custom);
        return [
          "tool",
          meta.icon,
          meta.typeLabel ?? null,
          toolName,
          describeToolCall(custom, toolName),
          running ? 1 : 0,
        ];
      }),
    ),
  );
  const summary = useMemo(
    () =>
      (JSON.parse(summaryJson) as ActivitySummaryTuple[]).map(
        (row): ActivityTickerRow => ({
          kind: row[0],
          icon: row[1],
          labelKey: row[2],
          fallback: row[3],
          detail: row[4],
          running: row[5] === 1,
        }),
      ),
    [summaryJson],
  );
  const running = summary.some((row) => row.running);
  const leadingIcon = summary[0]?.icon ?? "command";
  const hasReasoning = summary.some((row) => row.kind === "reasoning");
  const countLabel = t(hasReasoning ? "claude.activityGroup.count" : "claude.toolGroup.count", {
    count: indices.length,
  });
  const accessibleLabels = Array.from(
    new Set(
      summary.map((row) => (row.labelKey ? t(row.labelKey as TranslationKey) : row.fallback)),
    ),
  ).join(" · ");
  const accessibleSummary = accessibleLabels ? `${countLabel} · ${accessibleLabels}` : countLabel;
  const accessibleAction = t(
    expanded ? "claude.activityGroup.collapse" : "claude.activityGroup.expand",
  );
  const accessibleName = running
    ? t("claude.activityGroup.ariaRunning", {
        state: t("claude.activityGroup.running"),
        summary: accessibleSummary,
        action: accessibleAction,
      })
    : t("claude.activityGroup.ariaLabel", {
        summary: accessibleSummary,
        action: accessibleAction,
      });
  const shouldScroll = !expanded && ticker.overflow;

  // 折叠态量视口/首份内容宽度：溢出才滚动（不溢出不产生重复 DOM 与动画）。
  useLayoutEffect(() => {
    if (expanded) return;
    const viewport = viewportRef.current;
    const copy = copyRef.current;
    if (!viewport || !copy) return;
    const measure = () => {
      const copyWidth = copy.scrollWidth;
      const overflow = copyWidth > viewport.clientWidth + ACTIVITY_TICKER_OVERFLOW_TOLERANCE_PX;
      const durationSeconds = overflow
        ? Math.max(ACTIVITY_TICKER_MIN_DURATION_SECONDS, copyWidth / ACTIVITY_TICKER_PX_PER_SECOND)
        : 0;
      setTicker((prev) =>
        prev.overflow === overflow && Math.abs(prev.durationSeconds - durationSeconds) < 0.05
          ? prev
          : { overflow, durationSeconds },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(copy);
    return () => observer.disconnect();
  }, [expanded, summaryJson]);

  const renderEntries = (withTrailingSeparator: boolean) =>
    summary.map((row, idx) => {
      const label = row.labelKey ? t(row.labelKey as TranslationKey) : row.fallback;
      return (
        <Fragment key={idx}>
          <span
            data-ticker-entry={row.kind}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
          >
            <span className="text-caption font-semibold text-ink-1">{label}</span>
            {row.detail ? <span className="text-caption text-ink-1">{row.detail}</span> : null}
          </span>
          {idx < summary.length - 1 || withTrailingSeparator ? (
            <span aria-hidden="true" className="mx-2 shrink-0 text-micro text-on-surface-muted">
              ·
            </span>
          ) : null}
        </Fragment>
      );
    });

  // 展开态摘要行自成一张卡、下方直接排成员卡（不再套外框）：外框 + 内嵌卡同为
  // rounded-input 会平行圆角且双框（§7.8 同心规则）。
  const frameClass = "rounded-input border border-neutral-line/60 bg-surface-raised/30";
  const summaryButtonClass = `flex w-full cursor-pointer items-center gap-1.5 rounded-input ${chatEntryPaddingClasses} text-left transition-[background-color,opacity] hover:bg-surface-raised/50 active:opacity-80 touch:min-h-11`;
  return (
    <div data-activity-group className="py-1.5">
      <div className={expanded ? "flex flex-col gap-1.5" : `${frameClass} overflow-hidden`}>
        <button
          type="button"
          aria-label={accessibleName}
          aria-expanded={expanded}
          aria-controls={expanded ? contentId : undefined}
          onClick={() => setExpanded((v) => !v)}
          className={`activity-ticker-host ${summaryButtonClass} ${expanded ? frameClass : ""}`}
        >
          {running ? (
            <Spinner className="text-on-surface-muted" dataStatus="running" />
          ) : (
            <ToolIcon name={leadingIcon} className="text-on-surface-muted" />
          )}
          <span className="shrink-0 rounded-pill bg-on-surface/5 px-1.5 py-0.5 text-micro font-semibold tracking-wide text-ink-1">
            {countLabel}
          </span>
          <span ref={viewportRef} className="relative min-w-0 flex-1 overflow-hidden">
            <div
              data-ticker-track
              data-ticker-scrolling={shouldScroll ? "true" : "false"}
              className="activity-ticker-track flex w-max items-center"
              style={
                shouldScroll
                  ? ({
                      "--activity-ticker-duration": `${ticker.durationSeconds}s`,
                    } as CSSProperties)
                  : undefined
              }
            >
              <div ref={copyRef} className="flex shrink-0 items-center">
                {renderEntries(shouldScroll)}
              </div>
              {shouldScroll ? (
                <div aria-hidden="true" className="flex shrink-0 items-center">
                  {renderEntries(true)}
                </div>
              ) : null}
            </div>
          </span>
          <ShellIcon
            name={expanded ? "chevron-down" : "chevron-right"}
            className="h-4 w-4 shrink-0 text-on-surface-muted"
          />
        </button>
        {expanded ? (
          <div id={contentId} className="flex flex-col gap-1.5">
            {indices.map((i) => (
              <ThreadPrimitive.MessageByIndex
                key={i}
                index={i}
                components={ACTIVITY_MEMBER_COMPONENTS}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── SystemChatBubble: renders role:"system" messages (other types) ────
// Distinct from assistant (slate) and user (cyan) — uses amber tint.
// Detects known system-level types (file-history-snapshot) and renders a
// structured view; falls back to raw text for observation.
function SystemChatBubble() {
  const message = useAuiState((s) => s.message);
  const custom = message.metadata?.custom as Record<string, unknown> | undefined;
  const { t } = useT();
  const systemMessageType = custom?.systemMessageType as string | undefined;
  const visiblePosition = useContext(ToolGroupPositionContext);

  // Tool-card: standalone tool message rendered outside of assistant bubbles.
  // Metadata carries all tool-call props; we reconstruct ToolCallMessagePartProps.
  if (systemMessageType === "tool-card") {
    const toolName = (custom?.toolName as string) ?? "?";
    const groupPos =
      visiblePosition ?? (custom?.toolGroupPosition as ToolGroupPos | undefined) ?? "solo";
    const indent = custom?.toolIndent !== false;
    const rootPy: Record<string, string> = {
      solo: "py-1.5",
      first: "pt-1.5 pb-0",
      middle: "py-0",
      last: "pt-0 pb-1.5",
    };
    const inner = <ToolCardInner custom={custom} toolName={toolName} groupPosition={groupPos} />;
    return (
      <MessagePrimitive.Root
        data-tool-position={groupPos}
        className={`flex justify-start group relative ${rootPy[groupPos] ?? rootPy.solo}`}
      >
        {indent ? (
          <div className="w-full border-l-2 border-neutral-line/50 pl-3">{inner}</div>
        ) : (
          <div className="w-full">{inner}</div>
        )}
        <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
      </MessagePrimitive.Root>
    );
  }

  // Gen UI widget card（`::gen-ui` 标记投影，claude-adapter 产 custom）。
  if (systemMessageType === "gen-ui-widget") {
    return (
      <MessagePrimitive.Root className="flex justify-start py-1.5 group relative">
        <GenUiWidgetMessage custom={custom} />
        <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
      </MessagePrimitive.Root>
    );
  }

  // Batch boundary divider: thin horizontal line, no bubble, no debug tooltip.
  if (systemMessageType === "batch-boundary") {
    return (
      <MessagePrimitive.Root className="flex w-full py-1.5">
        <div className="w-full border-t border-neutral-line/50" />
      </MessagePrimitive.Root>
    );
  }

  // Compact block: merged compaction boundary + summary + in-window attachments,
  // rendered as one default-collapsed ToolHead-styled block.
  if (systemMessageType === "compact-block") {
    return (
      <MessagePrimitive.Root className="flex justify-start py-1.5 group relative">
        <CompactBlock custom={custom} />
        <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
      </MessagePrimitive.Root>
    );
  }

  // Codex 通知（批 E parity）：重连/最终错误/模型切换/认证恢复的单行系统提示。语义对象
  // （codex-adapter CodexNotice）在此 i18n 组装——通知原文是服务端英文串，不直接上屏；
  // 三档色调 = 最终错误 error / 重连中 warning / reroute·authRecovery 中性。
  if (systemMessageType === "codex-notice") {
    const notice = custom?.notice as CodexNotice | undefined;
    if (!notice) return null;
    // 「Reconnecting... n/m」解析成次数（design review L2-2）：不把服务端英文原文拼进
    // 中文句子；解析失败才落原文。
    const retryMatch =
      notice.type === "error" && notice.willRetry
        ? /(\d+)\s*\/\s*(\d+)/.exec(notice.message)
        : null;
    const text =
      notice.type === "error"
        ? notice.willRetry
          ? retryMatch
            ? t("codex.notice.reconnecting", { attempt: retryMatch[1]!, max: retryMatch[2]! })
            : t("codex.notice.reconnectingRaw", { message: notice.message })
          : t("codex.notice.error", { message: notice.message })
        : notice.type === "modelRerouted"
          ? t("codex.notice.modelRerouted", {
              from: notice.fromModel || t("codex.notice.modelUnknown"),
              to: notice.toModel,
            })
          : t("codex.notice.authRecoveryStarted");
    const tone =
      notice.type === "error" && !notice.willRetry
        ? "bg-error/10 text-error-text"
        : notice.type === "error"
          ? // warningText 语义 token（浅底警示文字；裸 text-warning 在浅色 1.91:1）
            "bg-warning/10 text-warning-text"
          : "bg-on-surface/5 text-on-surface-soft";
    return (
      <MessagePrimitive.Root className="flex justify-start py-1.5 group relative">
        <div
          // 重连提示就地演进（反复改写文本）：live region 让读屏播报（auto-retry-banner 同款）。
          role={notice.type === "error" && notice.willRetry ? "status" : undefined}
          className={`inline-flex max-w-full items-center gap-1.5 rounded-input ${chatEntryPaddingClasses} ${tone}`}
        >
          <span className="min-w-0 whitespace-pre-wrap text-footnote sm:text-caption break-words">
            {text}
          </span>
        </div>
        <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
      </MessagePrimitive.Root>
    );
  }

  // Hook card: hook_started + hook_response pair shown as a single
  // default-collapsed ToolHead-styled card, consistent with compact-block.
  if (systemMessageType === "hook-card") {
    return (
      <MessagePrimitive.Root className="flex justify-start py-1.5 group relative">
        <HookCard custom={custom} />
        <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
      </MessagePrimitive.Root>
    );
  }

  const attachmentType = custom?.attachmentType as string | undefined;
  const rawData = custom?._raw as Record<string, unknown> | undefined;
  const fileSnapshot =
    rawData && (rawData as { type?: string }).type === "file-history-snapshot"
      ? (rawData as ClaudeFileHistorySnapshot)
      : null;

  // 已收编 attachment（ATTACHMENT_CONFIG 有条目）→ 无容器轻量行，与
  // compact-block / hook-card / vcs-change 的「已处理 system 帧」语言一致；
  // 未收编 subtype 无 config 条目 → 落下方琥珀容器 =「未处理」观察面信号
  //（2026-11-04 用户拍板：默认气泡区分语义恢复）。
  if (attachmentType && rawData && ATTACHMENT_CONFIG[attachmentType]) {
    return (
      <MessagePrimitive.Root className="flex justify-start py-1.5 group relative">
        <AttachmentBubble subtype={attachmentType} raw={rawData} />
        <RawDebugTooltip custom={custom} className="absolute -top-1 right-0.5" />
      </MessagePrimitive.Root>
    );
  }

  const renderBody = () => (
    <>
      {attachmentType && rawData ? (
        <AttachmentBubble subtype={attachmentType} raw={rawData} />
      ) : fileSnapshot ? (
        <FileHistorySnapshotView snapshot={fileSnapshot} />
      ) : (
        <div className="text-caption text-assistant/80 font-mono whitespace-pre-wrap break-all overflow-wrap-anywhere">
          <MessagePrimitive.Parts />
        </div>
      )}
      <SyntheticBodyView />
      <ApiErrorAttachments />
    </>
  );

  return (
    <MessagePrimitive.Root className="flex justify-start py-1.5 group">
      <div
        data-chat-bubble="system"
        className={`min-w-0 max-w-full rounded-card rounded-bl-thumb bg-assistant-deep/30 ${fileSnapshot ? "" : chatEntryPaddingClasses} overflow-x-hidden self-start`}
      >
        {renderBody()}
      </div>
      <RawDebugTooltip custom={custom} className="self-end" />
    </MessagePrimitive.Root>
  );
}

// file-history-snapshot: CLI's internal file-tracking checkpoint.
// trackedFileBackups maps file path → { backupFileName, version, backupTime }.
function FileHistorySnapshotView({ snapshot }: { snapshot: ClaudeFileHistorySnapshot }) {
  const { t } = useT();
  const backups = snapshot.snapshot?.trackedFileBackups ?? {};
  const entries = Object.entries(backups);
  const isUpdate = snapshot.isSnapshotUpdate === true;
  const ts = snapshot.snapshot?.timestamp;
  const timeStr = ts ? formatSnapshotTime(ts) : null;

  return (
    <CollapsibleSection
      padded
      className="min-w-[14rem] text-assistant/90"
      dividerClassName="border-assistant-deep/20"
      header={
        <ToolHead
          icon="history"
          badge={t("claude.fileSnapshot.title")}
          badgeClassName="bg-assistant-deep/30 text-assistant"
          detail={t("claude.fileSnapshot.files", { count: entries.length })}
          trailing={
            <span
              className={`rounded px-1.5 py-0.5 text-micro font-semibold ${
                isUpdate
                  ? "bg-assistant-deep/30 text-assistant"
                  : "bg-assistant-deep/30 text-assistant/60"
              }`}
            >
              {t(isUpdate ? "claude.fileSnapshot.incremental" : "claude.fileSnapshot.full")}
            </span>
          }
        />
      }
    >
      {entries.length > 0 ? (
        <div className="max-h-40 space-y-0.5 overflow-y-auto">
          {entries.map(([path, info]) => {
            const version = typeof info?.version === "number" ? info.version : null;
            return (
              <div key={path} className="flex items-center gap-2 text-micro">
                <span className="truncate text-assistant/70 break-all" title={path}>
                  {path}
                </span>
                {version !== null ? (
                  <span className="ml-auto shrink-0 rounded bg-assistant-deep/30 px-1 py-0.5 text-micro font-semibold text-assistant">
                    v{version}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-micro text-assistant/40">{t("claude.fileSnapshot.noTrackedFiles")}</p>
      )}
      {timeStr ? <p className="mt-1 text-micro text-assistant/40">{timeStr}</p> : null}
    </CollapsibleSection>
  );
}

function formatSnapshotTime(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ── Virtualization: turn builder ──────────────────────────────────
// Turn = a user message + all following non-user messages up to the
// next user message. Virtualizer operates on turns, not messages.

// 可进工具聚合组的 tool-card 准入/排除（§6.68、§6.74）：专用交互卡、待审批、错误/中断、
// 带后台任务/进度/图片的卡都保持原单卡形态；MCP 工具（含 MCP App 结构化卡）与普通工具同口径进组。
const NON_GROUPABLE_TOOL_NAMES = new Set([
  "codemode",
  "todo",
  "slash-command",
  "EnterPlanMode",
  "AskUserQuestion",
  "Skill",
  "Agent",
  "agent",
  "Task",
  "task",
  "task_stop",
]);

function isGroupableToolMessage(m: {
  role?: string;
  metadata?: { custom?: Record<string, unknown> };
}): boolean {
  if (m.role !== "system") return false;
  const custom = m.metadata?.custom;
  if (!custom || custom.systemMessageType !== "tool-card") return false;
  if (custom.absorbed === true) return false;
  const toolName = custom.toolName;
  if (typeof toolName !== "string" || toolName.length === 0) return false;
  if (NON_GROUPABLE_TOOL_NAMES.has(toolName)) return false;
  if (custom.isError === true || custom.isInterrupted === true) return false;
  // permissionDenied 是 { reasonType?, reason? } 对象（claude-adapter 挂载），不是布尔。
  if (custom.permissionDenied != null) return false;
  if (custom.backgroundTask != null || custom.progress != null) return false;
  if (Array.isArray(custom.resultImages) && custom.resultImages.length > 0) return false;
  const controlRequestId =
    typeof custom.controlRequestId === "string" ? custom.controlRequestId : "";
  if (
    isUnresolvedControlRequest({
      controlRequestId,
      result: custom.result,
      isInterrupted: custom.isInterrupted === true,
    })
  ) {
    return false;
  }
  return true;
}

// 纯思考 assistant 气泡（adapter 在 tool_use 前 flush reasoning 块产生）可进活动组；
// 带正文/错误/统计/合成体/子 agent 的画面是重要内容，保持原气泡并打断分组。
function isReasoningOnlyAssistantMessage(m: {
  role?: string;
  content?: unknown;
  metadata?: { custom?: Record<string, unknown> };
}): boolean {
  if (m.role !== "assistant") return false;
  // provider 中性：Codex/ACP/pi 的 assistant 没有 metadata.custom，仍须参与活动聚合。
  const custom = (m.metadata?.custom ?? {}) as Record<string, unknown>;
  if (custom.absorbed === true) return false;
  if (custom.systemMessageType != null) return false;
  if (typeof custom.syntheticBody === "string" && custom.syntheticBody.length > 0) return false;
  if (Array.isArray(custom.apiErrors) && custom.apiErrors.length > 0) return false;
  if (custom.turnStats != null) return false;
  const content = m.content;
  if (!Array.isArray(content) || content.length === 0) return false;
  return content.every((part) => {
    if (!part || typeof part !== "object") return false;
    const p = part as { type?: unknown; text?: unknown };
    return p.type === "reasoning" && typeof p.text === "string" && p.text.trim().length > 0;
  });
}

function isGroupableActivityMessage(m: {
  role?: string;
  content?: unknown;
  metadata?: { custom?: Record<string, unknown> };
}): boolean {
  return isGroupableToolMessage(m) || isReasoningOnlyAssistantMessage(m);
}

type MessageLike = {
  role?: string;
  content?: unknown;
  metadata?: { custom?: Record<string, unknown> };
};

// 顶层不渲染、对顶层活动分组透明的行（单一来源：MessageRouter 的 null 分支与
// messageSignature 的 hidden 列共用）。涵盖：
// - absorbed（子 agent body 子消息；只在顶层隐藏，AgentContainer 内 renderAbsorbed 时渲染）
// - SessionStart:compact hook-card（语义已由 CompactProgress + CompactBlock 承载）
// - 空内容的 informational / bash-background / 缺 notice 的 codex-notice（组件自身返回 null）
export function isTopLevelHiddenMessage(
  m: MessageLike | undefined,
  renderAbsorbed = false,
): boolean {
  const custom = m?.metadata?.custom;
  if (!custom) return false;
  const systemMessageType = custom.systemMessageType;
  if (
    systemMessageType === "hook-card" &&
    typeof custom.hookName === "string" &&
    custom.hookName.startsWith("SessionStart:compact")
  ) {
    return true;
  }
  if (systemMessageType === "informational" && !custom.text) return true;
  if (systemMessageType === "bash-background" && !customMessageText(m?.content)) return true;
  if (systemMessageType === "codex-notice" && !custom.notice) return true;
  return !renderAbsorbed && custom.absorbed === true;
}

type TurnUnit = { kind: "message"; index: number } | { kind: "activity-group"; indices: number[] };
type ToolGroupPos = "solo" | "first" | "middle" | "last";
type Turn = {
  startIndex: number;
  endIndex: number;
  key: string;
  units: TurnUnit[];
  // 按渲染后可见 units 重算的独立工具卡位置（code-reviewer #2）：聚合组的
  // 分隔会切断邻接，adapter 预计算的 toolGroupPosition 会残留 first/middle/last
  // → 缺圆角/断边。activity-group unit 视为分隔符；仅相邻独立 tool-card unit 且
  // toolMessageId 相同才连成 first/middle/last，其余 solo。
  toolPositions: Record<number, ToolGroupPos>;
};

export type SignatureRow = {
  role: string;
  groupable: boolean;
  toolMessageId: string | null;
  /** absorbed = 子 agent body 子消息（留在 thread.messages 供 AgentContainer 按
   * bodyIndices 渲染，顶层不渲染）。对顶层分组透明：不产出 unit，也不切段。 */
  hidden: boolean;
};

export function parseSignature(signature: string): SignatureRow[] {
  if (!signature) return [];
  try {
    const raw = JSON.parse(signature) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.map((row) => {
      const [role, , groupable, toolMessageId, hidden] = row as [
        unknown,
        unknown,
        unknown,
        unknown,
        unknown,
      ];
      return {
        role: typeof role === "string" ? role : "",
        groupable: groupable === true,
        toolMessageId: typeof toolMessageId === "string" ? toolMessageId : null,
        hidden: hidden === true,
      };
    });
  } catch {
    return [];
  }
}

// 连续 ≥2 个可见 groupable 活动 → 一个 activity-group unit；单个活动仍是普通消息。
// hidden（absorbed）行跳过：不产出 unit、不进入 activity-group 的 indices、也不切断
// 连续 groupable run——否则 live 流里交错落地的子 agent body 子消息会把主 agent 的
// 可聚合活动切成碎片小组（退出重进走 JSONL 回放不含 body 子消息，因而能正常合并）。
function buildTurnUnits(startIndex: number, endIndex: number, rows: SignatureRow[]): TurnUnit[] {
  const units: TurnUnit[] = [];
  let i = startIndex;
  while (i < endIndex) {
    if (rows[i]?.hidden) {
      i += 1;
      continue;
    }
    if (rows[i]?.groupable) {
      // 单次推进收集可见 groupable；hidden 行透明（跳过但不切段）。i 本身非 hidden
      // 且 groupable → indices 至少含 i，不会为空。
      const indices: number[] = [];
      let j = i;
      while (j < endIndex) {
        const row = rows[j];
        if (row?.hidden === true) {
          j += 1;
          continue;
        }
        if (row?.groupable !== true) break;
        indices.push(j);
        j += 1;
      }
      units.push(
        indices.length >= 2
          ? { kind: "activity-group", indices }
          : { kind: "message", index: indices[0]! },
      );
      i = j;
    } else {
      units.push({ kind: "message", index: i });
      i += 1;
    }
  }
  return units;
}

function computeToolPositions(
  units: TurnUnit[],
  rows: SignatureRow[],
): Record<number, ToolGroupPos> {
  const positions: Record<number, ToolGroupPos> = {};
  let u = 0;
  while (u < units.length) {
    const unit = units[u];
    const toolMessageId = unit.kind === "message" ? rows[unit.index]?.toolMessageId : null;
    if (!toolMessageId) {
      u += 1;
      continue;
    }
    let end = u + 1;
    while (end < units.length) {
      const next = units[end];
      if (next.kind !== "message" || rows[next.index]?.toolMessageId !== toolMessageId) break;
      end += 1;
    }
    const len = end - u;
    for (let k = u; k < end; k += 1) {
      const current = units[k];
      if (current.kind !== "message") continue;
      positions[current.index] =
        len === 1 ? "solo" : k === u ? "first" : k === end - 1 ? "last" : "middle";
    }
    u = end;
  }
  return positions;
}

export function buildTurns(signature: string): Turn[] {
  const rows = parseSignature(signature);
  if (rows.length === 0) return [];
  const turns: Turn[] = [];
  const pushTurn = (startIndex: number, endIndex: number) => {
    const units = buildTurnUnits(startIndex, endIndex, rows);
    // 全 hidden 的 turn（无可见 unit）不产出空容器——虚拟列表 / turns.length 空态判定
    // / deltaEnter / scrollToMessage 索引口径都按「有可见内容的 turn」为准。
    if (units.length === 0) return;
    turns.push({
      startIndex,
      endIndex,
      key: `turn-${startIndex}`,
      units,
      toolPositions: computeToolPositions(units, rows),
    });
  };
  let currentTurnStart = 0;
  for (let i = 0; i < rows.length; i++) {
    // hidden 行不切 turn（即使其原始 role 是 user，如 absorbed tool_result 子消息）。
    if (!rows[i].hidden && rows[i].role === "user" && i !== currentTurnStart) {
      pushTurn(currentTurnStart, i);
      currentTurnStart = i;
    }
  }
  pushTurn(currentTurnStart, rows.length);
  return turns;
}

// Module-level constant: stable reference for ThreadPrimitive.MessageByIndex memo.
const MESSAGE_COMPONENTS = {
  UserMessage: UserChatBubble,
  AssistantMessage: AssistantChatBubble,
  SystemMessage: SystemChatBubble,
} as const;

// ── Agent container (head-body-tail) ──────────────────────────────────
// An Agent tool-call whose subagent streamed child messages (parent_tool_use_id)
// renders as a fixed-height container: HEAD bar (status) + BODY (real child
// messages via MessageByIndex, tree connector line, internal scroll) + TAIL
// bar (token usage + result). Status is derived purely from tail arrival +
// socket connection — no independent container state.

type AgentContainerCustom = {
  systemMessageType: "agent-container";
  toolName?: string;
  toolCallId?: string;
  subagentType?: string;
  description?: string;
  tailResult?: string;
  tailResultImages?: ExtractedImage[];
  tailIsError?: boolean;
  tailStats?: AgentTailStats;
  tailContent?: string;
  isInterrupted?: boolean;
  asyncAgent?: {
    taskId?: string;
    status: "running" | "completed" | "failed";
    error?: string;
    content?: string;
    usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number };
  };
  progress?: {
    subagentType?: string;
    description: string;
    lastToolName?: string;
    usage: { total_tokens: number; tool_uses: number; duration_ms: number };
  };
  bodyIndices?: number[];
  tailRawMessages?: unknown[];
};

function AgentTailBar({
  status,
  progress,
  tailResult,
  tailResultImages,
  tailIsError,
  tailStats,
  tailContent,
  tailRawMessages,
}: {
  status: AgentContainerStatus;
  progress: AgentContainerCustom["progress"];
  tailResult?: string;
  tailResultImages?: ExtractedImage[];
  tailIsError?: boolean;
  tailStats?: AgentTailStats;
  tailContent?: string;
  tailRawMessages?: unknown[];
}) {
  const [resultOpen, setResultOpen] = useState(false);
  const showTail = status === "complete" || status === "error";
  const content = tailContent ?? tailResult;
  // Prefer final stats from the tool_use_result envelope (complete state);
  // fall back to live task_progress stats while running.
  const tools = tailStats?.totalToolUseCount ?? progress?.usage.tool_uses;
  const tokens = tailStats?.totalTokens ?? progress?.usage.total_tokens;
  const durationMs = tailStats?.totalDurationMs ?? progress?.usage.duration_ms;
  const hasStats = tools != null || tokens != null || durationMs != null;
  return (
    <div className="rounded-b-input border-t border-neutral-line/50 bg-surface-raised/40">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-2 pb-1.5 sm:px-5">
        {hasStats ? (
          <div className="flex flex-wrap gap-3 text-micro text-on-surface-muted">
            {tools != null ? <span>{tools} tools</span> : null}
            {tokens != null ? <span>{formatTokenCount(tokens)} tokens</span> : null}
            {durationMs != null ? <span>{Math.round(durationMs / 1000)}s</span> : null}
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {showTail && (tailResultImages?.length ?? 0) > 0 ? (
            <span className="text-micro text-on-surface-muted">
              {tailResultImages!.length} image{tailResultImages!.length > 1 ? "s" : ""}
            </span>
          ) : null}
          {showTail && content ? (
            <button
              type="button"
              onClick={() => setResultOpen(!resultOpen)}
              className="cursor-pointer text-micro text-on-surface-muted hover:text-on-surface-soft"
            >
              {resultOpen ? "▾" : "▸"} {tailIsError ? "Error details" : "Final result"}
            </button>
          ) : null}
          {status === "error" && !content ? (
            <span className="text-caption text-error-text">Agent execution failed</span>
          ) : null}
          <RawDebugTooltip custom={{ _rawMessages: tailRawMessages }} />
        </div>
      </div>
      {resultOpen && content ? (
        <div className="max-h-48 overflow-y-auto px-3 pb-2 sm:px-5">
          <MarkdownString text={content} />
        </div>
      ) : null}
    </div>
  );
}

function AgentContainer({ headIndex }: { headIndex: number }) {
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as AgentContainerCustom,
  );
  const status = deriveStatus({
    hasTail: custom.tailResult != null,
    isError: custom.tailIsError === true,
    isInterrupted: custom.isInterrupted === true,
  });
  // Complete agents auto-collapse their body (they're the bulk of scroll
  // height when many run in parallel); running stays expanded so streaming
  // output is visible. Mirror of AskUserQuestionCard's result-arrival collapse.
  const [bodyExpanded, setBodyExpanded] = useState(status === "running");
  useEffect(() => {
    if (status !== "running") setBodyExpanded(false);
  }, [status]);
  const [expandSignal, setExpandSignal] = useAtom(agentCardExpandSignalAtom);
  // 概览条行点按 → 一次性展开信号（置 null 防跨会话泄漏/重放）；跳转滚动由 route 层 onJump 承担。
  useEffect(() => {
    if (expandSignal && expandSignal.index === headIndex) {
      setBodyExpanded(true);
      setExpandSignal(null);
    }
  }, [expandSignal, headIndex, setExpandSignal]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const prevScrollTopRef = useRef(0);
  const bodyIndices = custom.bodyIndices ?? [];
  const subagentType = custom.subagentType ?? "Agent";

  // Sticky-to-bottom, same scheme as VirtualizedThreadContent. Our
  // programmatic auto-scrolls only increase scrollTop (toward bottom), so
  // unpinning purely on a scrollTop DECREASE makes our own scrolls incapable
  // of unpinning — no race with content growth during streaming.
  const stickToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onScroll = () => {
      if (!el) return;
      if (prevScrollTopRef.current - el.scrollTop > CHAT_SCROLL_UP_EPS) {
        stickRef.current = false;
      }
      if (el.scrollHeight - el.scrollTop - el.clientHeight < CHAT_BOTTOM_THRESHOLD) {
        stickRef.current = true;
      }
      prevScrollTopRef.current = el.scrollTop;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    prevScrollTopRef.current = el.scrollTop;
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  // Follow body content growth while sticky. MutationObserver (not
  // ResizeObserver) so NO extra wrapper div is needed — body cards keep their
  // original parent and spacing. Covers new messages (childList) and in-place
  // streaming growth of the last message (characterData in subtree).
  // RAF-coalesced so a burst of streaming deltas scrolls at most once/frame.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    let raf = 0;
    const onMutate = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (stickRef.current) stickToBottom("auto");
      });
    };
    const mo = new MutationObserver(onMutate);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [stickToBottom]);

  // Pin to bottom on mount and as body messages arrive while sticky.
  // MutationObserver has no observe-time callback, so the initial pin lives
  // here; this also scrolls before paint for new messages (no flicker).
  useLayoutEffect(() => {
    if (stickRef.current) stickToBottom("auto");
  }, [bodyIndices.length, stickToBottom]);

  return (
    <div className="my-1 rounded-input border border-neutral-line/60 bg-surface-raised/30">
      {/* head 行可点击切换 body 折叠（div 而非 button：trailing 里有按钮，禁 button 嵌套）。 */}
      <div
        onClick={() => setBodyExpanded(!bodyExpanded)}
        className="flex cursor-pointer items-center gap-2 rounded-t-input bg-surface-raised/60 px-3 pt-1.5 pb-2 sm:px-5"
      >
        <ToolHead
          icon="agent"
          iconClassName="text-user"
          badge={subagentType}
          badgeClassName="bg-neutral-line/60 text-on-surface-soft"
          detail={custom.description ?? (status === "running" ? "Working..." : "Agent")}
          status={status === "complete" ? null : status}
          trailing={
            <>
              {bodyIndices.length > 0 && !bodyExpanded ? (
                <span className="text-micro text-on-surface-muted">{bodyIndices.length} msgs</span>
              ) : null}
              <RawDebugTooltip custom={custom} className="-mr-1" />
            </>
          }
        />
        <span aria-hidden="true" className="ml-1 shrink-0 text-micro text-on-surface-muted">
          {bodyExpanded ? "▾" : "▸"}
        </span>
      </div>
      {bodyIndices.length > 0 && bodyExpanded ? (
        <div ref={bodyRef} data-agent-body className="max-h-96 overflow-y-auto px-3 sm:px-5">
          {bodyIndices.map((i) => (
            <MessageRouter key={i} index={i} renderAbsorbed />
          ))}
        </div>
      ) : null}
      <AgentTailBar
        status={status}
        progress={custom.progress}
        tailResult={custom.tailResult}
        tailResultImages={custom.tailResultImages}
        tailIsError={custom.tailIsError}
        tailStats={custom.tailStats}
        tailContent={custom.tailContent}
        tailRawMessages={custom.tailRawMessages}
      />
    </div>
  );
}

// ── Aggregated approval tray ──────────────────────────────────────────
// Second projection of the same pending-permission data the inline bars in
// makeToolRenderer render (makeToolRenderer reads metadata.controlRequestId;
// the tray reads collectPendingApprovals over chatStream — same predicate).
// Lets the user approve/deny sub-agent tool calls from one fixed spot
// instead of scrolling into each Agent body; row body click jumps to the
// original card. ExitPlanMode / AskUserQuestion are excluded upstream
// (complex approval UIs — see collectPendingApprovals).
function ApprovalTray({
  approvals,
  onLocate,
}: {
  approvals: PendingApproval[];
  /** 定位到待审批工具所在消息（messageIndex）；index → turn → scrollToIndex 由 route 层完成。 */
  onLocate: (messageIndex: number) => void;
}) {
  const { t } = useT();
  const bridge = useContext(ClaudeBridgeContext);
  // 点击定位：toolCallId → message index。useAuiState selector 只产出
  // primitive 签名字符串（getSnapshot 稳定），map 由 useMemo 从签名派生。
  const toolCallIdSignature = useAuiState((s) =>
    JSON.stringify(
      s.thread.messages.flatMap((m, i) => {
        const custom = (m.metadata?.custom ?? {}) as Record<string, unknown>;
        return typeof custom.toolCallId === "string" ? [[custom.toolCallId, i]] : [];
      }),
    ),
  );
  const locateIndex = useMemo(() => {
    const map = new Map<string, number>();
    for (const [id, i] of JSON.parse(toolCallIdSignature) as [string, number][]) map.set(id, i);
    return map;
  }, [toolCallIdSignature]);
  const locateToolCall = (toolCallId: string): number | null => locateIndex.get(toolCallId) ?? null;
  // 入口②（§6.4 / 03 原型 pin ④「标题点击 = 审批中心」）：tray 标题行点击 → /projects?approvals=1
  //（移动端；桌面状态栏入口归 M9）。
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const navigateToCenter = () => {
    void navigate({ to: "/projects", search: { approvals: true } });
  };
  // 03b 托盘两态：默认胶囊（⚠ n 项待审批 + 「全部允许 ›」两段确认——spec §4.2「全部允许
  //（二次确认）」，与审批中心 .all/use-approvals 同款状态机），点 ⚠ 行展开完整托盘
  //（= 逐条 允许/拒绝 + 定位）。展开态 useState 不持久化（审批是瞬态高频变化面，
  // 新审批到达时保持展开态避免反复折叠；刷新/重开回默认胶囊）。
  const [expanded, setExpanded] = useState(false);
  // 两段确认状态机 + 防重（双击 = 同 request_id 双发重复批准；首点即锁）。
  const [confirming, setConfirming] = useState(false);
  const [allowAllSent, setAllowAllSent] = useState(false);
  const allowAll = () => {
    if (allowAllSent) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setAllowAllSent(true);
    for (const item of approvals) {
      bridge?.respondToControlRequest(item.controlRequestId, item.args);
    }
  };
  return (
    // v2 M3-d .tray 原语（03/04/05 三端同源：tint-orange + w 警示行 + c mono 摘要 +
    // btn ghost/ok）。utility 覆盖原型 margin（挂载点在 composer 区，间距由布局层管）。
    <div
      aria-label={t("claude.approval.trayAriaLabel")}
      className="tray mx-0 mb-1 flex-wrap gap-y-1.5"
    >
      {!expanded ? (
        // 胶囊态（原型 03b tray 单行）：⚠ 行点击 = 展开；「全部允许 ›」首点切确认态
        //（文案 approvals.confirmAll），再点执行；执行后禁用防双击重复帧。
        <div className="flex w-full items-center gap-1">
          <button
            aria-expanded={false}
            className="w flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left"
            onClick={() => setExpanded(true)}
            type="button"
          >
            <ShellIcon
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
              name="warning-triangle"
            />
            <span className="truncate">
              {t("claude.approval.trayTitle", { count: approvals.length })}
            </span>
          </button>
          <button
            className="-mx-1 -my-1 shrink-0 cursor-pointer px-1 py-1 text-footnote font-semibold text-warning-text disabled:cursor-default disabled:opacity-50"
            disabled={allowAllSent}
            onClick={allowAll}
            type="button"
          >
            {confirming
              ? t("approvals.confirmAll", { count: approvals.length })
              : t("approvals.allowAll")}
          </button>
        </div>
      ) : (
        <>
          {isMobile ? (
            <button
              className="w w-full cursor-pointer text-left"
              onClick={navigateToCenter}
              type="button"
            >
              {/* 原型 03 .w 行 = warning 三角 SVG + 文本（非 warning 文本符号；M10 emoji 机检偏差收口）。 */}
              <span className="flex items-center gap-1">
                <ShellIcon aria-hidden="true" className="h-3.5 w-3.5" name="warning-triangle" />
                {t("claude.approval.trayTitle", { count: approvals.length })} ›
              </span>
            </button>
          ) : (
            <span className="w flex w-full items-center gap-1">
              <ShellIcon aria-hidden="true" className="h-3.5 w-3.5" name="warning-triangle" />
              {t("claude.approval.trayTitle", { count: approvals.length })}
            </span>
          )}
          {approvals.map((item) => {
            const firstArg = Object.values(item.args)[0];
            const argSummary = typeof firstArg === "string" ? firstArg.slice(0, 80) : item.toolName;
            return (
              <div key={item.controlRequestId} className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const index = locateToolCall(item.toolCallId);
                    if (index != null) onLocate(index);
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  title={t("claude.permission.awaiting")}
                >
                  <ShellIcon
                    className="h-[15px] w-[14px] shrink-0 text-warning-text"
                    name="warning-triangle"
                  />
                  {item.owner?.subagentType ? (
                    <span className="shrink-0 rounded bg-ink-1/10 px-1.5 py-0.5 text-micro font-semibold tracking-wide text-ink-2">
                      {item.owner.subagentType}
                    </span>
                  ) : null}
                  {item.owner?.description ? (
                    <span className="shrink-0 truncate text-micro font-medium text-ink-2">
                      {item.owner.description}
                    </span>
                  ) : null}
                  <span className="w shrink-0 truncate">{item.toolName}</span>
                  <span className="c min-w-0 truncate">{argSummary}</span>
                </button>
                <button
                  type="button"
                  className="btn ok shrink-0 cursor-pointer"
                  onClick={() => bridge?.respondToControlRequest(item.controlRequestId, item.args)}
                >
                  {t("claude.permission.allow")}
                </button>
                <button
                  type="button"
                  className="btn ghost shrink-0 cursor-pointer"
                  onClick={() => bridge?.cancelControlRequest(item.controlRequestId)}
                >
                  {t("claude.permission.deny")}
                </button>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

type ExitPlanModeCustom = {
  systemMessageType: "exit-plan-mode";
  toolCallId?: string;
  plan?: string;
  planFilePath?: string;
  controlRequestId?: string;
  result?: string;
  isError?: boolean;
  isOrphaned?: boolean;
};

// Approving a plan exit chooses the permissionMode the session resumes in.
// Wire layer is always allow/deny. Approve carries the target mode via
// `permission_updates: [{type:"setMode", mode, destination:"session"}]`
// (the CLI ignores updatedInput.permissionMode). Reject carries feedback
// via deny.message. Modes mirror the CLI's plan-exit prompt: 自动模式 (auto,
// falling back to acceptEdits) / 手动模式 (default) / 告诉AI怎么修改 (feedback).
function ExitPlanModeCard({ headIndex }: { headIndex: number }) {
  const { t } = useT();
  const bridge = useContext(ClaudeBridgeContext);
  const availableModes = useContext(PermissionModesContext);
  const autoMode = resolveAutoPermissionMode(availableModes);
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as ExitPlanModeCustom,
  );
  const controlRequestId = custom.controlRequestId;
  const isOrphaned = custom.isOrphaned === true;
  const error = custom.isError === true;
  const complete = custom.result != null && !error;
  // Awaiting only while a control_request is open and no response landed yet
  //（shared isUnresolvedControlRequest 单源；卡片本地补充态 isOrphaned/isError 归入
  // isInterrupted 的「不再等待」语义）。
  const awaiting = isUnresolvedControlRequest({
    controlRequestId: typeof controlRequestId === "string" ? controlRequestId : "",
    result: custom.result,
    isInterrupted: isOrphaned || error,
  });
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [resultOpen, setResultOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // Tracks the user's own approve/reject so the tail outcome pill can
  // distinguish a user reject from a genuine server error. Lost on resume
  // (component remount), where we fall back to the error label.
  const [outcome, setOutcome] = useState<"approved" | "rejected" | null>(null);
  const [approvedModeLabel, setApprovedModeLabel] = useState<string | null>(null);

  const plan = typeof custom.plan === "string" ? custom.plan : undefined;
  const planFilePath = typeof custom.planFilePath === "string" ? custom.planFilePath : undefined;
  const result = typeof custom.result === "string" ? custom.result : undefined;

  const onApprove = (mode: string) => {
    if (!controlRequestId) return;
    setOutcome("approved");
    setApprovedModeLabel(
      mode === "default" ? t("claude.plan.modeManualShort") : t("claude.plan.modeAutoShort"),
    );
    const permissionUpdates: PermissionUpdate[] = [
      { type: "setMode", mode, destination: "session" },
    ];
    bridge?.respondToControlRequest(controlRequestId, {}, permissionUpdates);
  };
  const onReject = () => {
    if (!controlRequestId) return;
    setOutcome("rejected");
    const trimmed = feedback.trim();
    bridge?.cancelControlRequest(controlRequestId, trimmed || undefined);
    setFeedback("");
    setFeedbackOpen(false);
  };

  const renderTail = () => (
    <div className="rounded-b-input border-t border-neutral-line/50 bg-surface-raised/40">
      {awaiting ? (
        <div className="px-3 py-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onApprove(autoMode)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-success/50 bg-success/10 px-3.5 py-1.5 text-caption font-semibold text-success shadow-sm transition hover:border-success/70 hover:bg-success/15 active:bg-success/20"
            >
              ✓ {t("claude.plan.modeAuto")}
            </button>
            <button
              type="button"
              onClick={() => onApprove("default")}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-success/30 px-3.5 py-1.5 text-caption font-semibold text-success/90 transition hover:border-success/50 hover:bg-success/15 active:bg-success/25"
            >
              ✓ {t("claude.plan.modeManual")}
            </button>
            <button
              type="button"
              onClick={() => setFeedbackOpen(!feedbackOpen)}
              className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-neutral-line/60 px-3.5 py-1.5 text-caption font-medium text-on-surface-soft transition hover:border-neutral-line hover:bg-neutral-line/50 active:bg-neutral-line/70"
            >
              ✎ {t("claude.plan.feedback")}
            </button>
          </div>
          {feedbackOpen ? (
            <div className="mt-2 flex flex-col gap-2">
              <textarea
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    onReject();
                  }
                }}
                placeholder={t("claude.plan.feedbackPlaceholder")}
                rows={2}
                className="w-full resize-none rounded-md border border-neutral-line/60 bg-surface-inset/50 px-2 py-1.5 text-caption text-on-surface-soft placeholder:text-on-surface-muted focus:border-assistant/60 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <span className="text-micro text-on-surface-muted">
                  {t("claude.plan.enterToSend")}
                </span>
                <button
                  type="button"
                  onClick={onReject}
                  className="cursor-pointer rounded-md bg-error/20 px-3 py-1 text-caption font-semibold text-error-text hover:bg-error/35 transition"
                >
                  {t("claude.plan.send")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : error ? (
        <div className="px-3 py-2 sm:px-5">
          {outcome === "rejected" ? (
            <span className="text-caption font-medium text-assistant">
              ⊘ {t("claude.plan.rejected")}
            </span>
          ) : (
            <span className="text-caption text-error-text">{result ?? t("claude.plan.error")}</span>
          )}
          {outcome === "rejected" && result ? (
            <div className="mt-1 text-micro text-on-surface-muted">{result}</div>
          ) : null}
        </div>
      ) : complete && result ? (
        <div className="px-3 pt-1.5 pb-1.5 sm:px-5">
          <span className="text-caption font-medium text-success">
            ✓ {t("claude.plan.approved")}
            {approvedModeLabel ? ` · ${approvedModeLabel}` : ""}
          </span>
          <button
            type="button"
            onClick={() => setResultOpen(!resultOpen)}
            className="ml-2 cursor-pointer text-micro text-on-surface-muted hover:text-on-surface-soft"
          >
            {resultOpen ? "▾" : "▸"} {t("claude.plan.result")}
          </button>
          {resultOpen ? (
            <div className="mt-1 max-h-48 overflow-y-auto">
              <MarkdownString text={result} />
            </div>
          ) : null}
        </div>
      ) : (
        <div className="px-3 py-1.5 text-micro text-on-surface-muted sm:px-5">
          {t("claude.plan.orphaned")}
        </div>
      )}
    </div>
  );

  return (
    <>
      <div
        className={`my-1 rounded-input border bg-surface-raised/30 overflow-hidden ${
          awaiting ? "border-assistant/40 plan-awaiting-flow" : "border-neutral-line/60"
        }`}
      >
        <div className="flex items-center gap-2 rounded-t-input bg-surface-raised/60 px-3 pt-1.5 pb-2 sm:px-5">
          <ToolHead
            icon="plan"
            iconClassName="text-assistant"
            badge={t("claude.plan.title")}
            badgeClassName="bg-assistant/10 text-assistant"
            detail={planFilePath}
          />
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setFullscreen(true)}
            className="cursor-pointer rounded p-2 text-on-surface-muted transition hover:bg-neutral-line/50 hover:text-assistant"
            aria-label={t("claude.plan.expand")}
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M2 6V3.5A1.5 1.5 0 013.5 2H6M14 6V3.5A1.5 1.5 0 0012.5 2H10M2 10v2.5A1.5 1.5 0 003.5 14H6M14 10v2.5a1.5 1.5 0 01-1.5 1.5H10"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <RawDebugTooltip custom={custom} className="-mr-1" />
        </div>
        {plan ? (
          <div className="max-h-80 overflow-y-auto px-3 py-2 sm:px-5">
            <MarkdownString text={plan} />
          </div>
        ) : null}
        {renderTail()}
      </div>
      {fullscreen ? (
        <FullscreenReader
          header={
            <>
              <ToolHead
                icon="plan"
                iconClassName="text-assistant"
                badge={t("claude.plan.title")}
                badgeClassName="bg-assistant/10 text-assistant"
                detail={planFilePath}
              />
              <span className="flex-1" />
            </>
          }
          onClose={() => setFullscreen(false)}
          closeLabel={t("claude.plan.exitFullscreen")}
          footer={renderTail()}
        >
          <div className="mx-auto max-w-4xl">
            {plan ? (
              <MarkdownString text={plan} />
            ) : (
              <p className="py-8 text-center text-caption text-on-surface-muted">
                {t("claude.plan.orphaned")}
              </p>
            )}
          </div>
        </FullscreenReader>
      ) : null}
    </>
  );
}

type Question = {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: Array<{ label: string; description?: string; preview?: string }>;
};

type AskUserQuestionCustom = {
  systemMessageType: "ask-user-question";
  toolCallId?: string;
  questions?: Question[];
  args?: Record<string, unknown>;
  controlRequestId?: string;
  result?: string;
  isError?: boolean;
  isOrphaned?: boolean;
};

function AskUserQuestionCard({ headIndex }: { headIndex: number }) {
  const { t } = useT();
  const bridge = useContext(ClaudeBridgeContext);
  const composer = useAui().composer;
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as AskUserQuestionCustom,
  );
  const controlRequestId = custom.controlRequestId;
  const isOrphaned = custom.isOrphaned === true;
  const error = custom.isError === true;
  const complete = custom.result != null && !error;
  // 同 ExitPlanModeCard：shared 单源谓词 + 本地补充态归入 isInterrupted。
  const awaiting = isUnresolvedControlRequest({
    controlRequestId: typeof controlRequestId === "string" ? controlRequestId : "",
    result: custom.result,
    isInterrupted: isOrphaned || error,
  });
  const questions = (custom.questions as Question[]) ?? [];
  // User can answer while the question is running AND no result has landed yet.
  const hasQuestionResult = !!custom.result;
  const canAnswer = !hasQuestionResult && !isOrphaned && !error;
  const [expanded, setExpanded] = useState(!hasQuestionResult);
  const [resultOpen, setResultOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // Tracks the user's own answer/skip so the tail outcome pill can distinguish
  // a user skip from a genuine server error. Lost on resume (component remount).
  const [outcome, setOutcome] = useState<"answered" | "skipped" | null>(null);

  // Auto-collapse when a result arrives (answer submitted).
  useEffect(() => {
    if (hasQuestionResult) setExpanded(false);
  }, [hasQuestionResult]);

  // Track selected options and free-text answers per question index.
  const [selections, setSelections] = useState<Record<number, Set<number>>>({});
  const [freeText, setFreeText] = useState<Record<number, string>>({});
  // Per question: is the auto-appended "Other" pseudo-option active (showing a
  // free-text textarea)? Single-select treats Other as mutually exclusive with
  // the option list; multi-select lets it coexist (custom text appended).
  const [otherMode, setOtherMode] = useState<Record<number, boolean>>({});

  const toggleOption = (qIdx: number, optIdx: number, multi: boolean) => {
    if (!canAnswer) return;
    // Single-select: picking an option closes the Other textarea (Other is
    // mutually exclusive with options when active).
    if (!multi) setOtherMode((prev) => ({ ...prev, [qIdx]: false }));
    setSelections((prev) => {
      const current = new Set(prev[qIdx] ?? []);
      if (multi) {
        if (current.has(optIdx)) current.delete(optIdx);
        else current.add(optIdx);
      } else {
        current.clear();
        current.add(optIdx);
      }
      return { ...prev, [qIdx]: current };
    });
  };

  const toggleOther = (qIdx: number, multi: boolean) => {
    if (!canAnswer) return;
    setOtherMode((prev) => ({ ...prev, [qIdx]: !prev[qIdx] }));
    // Single-select: activating Other clears option selection (mutual exclusion).
    if (!multi) setSelections((prev) => ({ ...prev, [qIdx]: new Set<number>() }));
  };

  const handleSubmit = () => {
    if (!canAnswer) return;
    const answers: Record<string, string> = {};
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const hasOptions = q.options && q.options.length > 0;
      if (!hasOptions) {
        const text = freeText[i]?.trim();
        if (text) answers[q.question] = text;
        continue;
      }
      // Selected option labels (multi-select may carry several). Single-select
      // Other clears them via mutual exclusion; multi-select Other appends text.
      const parts: string[] = [];
      const sel = selections[i];
      if (sel?.size) {
        parts.push(
          ...Array.from(sel)
            .map((idx) => q.options?.[idx]?.label ?? "")
            .filter(Boolean),
        );
      }
      const otherText = otherMode[i] ? freeText[i]?.trim() : "";
      if (otherText) parts.push(otherText);
      if (parts.length > 0) answers[q.question] = parts.join(", ");
    }
    if (Object.keys(answers).length === 0) return;

    const args = custom.args ?? {};
    if (controlRequestId) {
      setOutcome("answered");
      bridge?.respondToControlRequest(controlRequestId, { ...args, answers });
    } else if (custom.toolCallId) {
      setOutcome("answered");
      bridge?.sendToolResult(custom.toolCallId, JSON.stringify(answers));
    } else {
      const answersText = Object.entries(answers)
        .map(([q, a]) => `${q}: ${a}`)
        .join("\n");
      composer.setText(answersText);
    }
  };

  const handleCancel = () => {
    if (!canAnswer) return;
    setOutcome("skipped");
    if (controlRequestId) {
      bridge?.cancelControlRequest(controlRequestId);
    } else if (custom.toolCallId) {
      bridge?.sendToolResult(custom.toolCallId, "Skipped");
    }
  };

  // Gate: every question must be answered (an option picked, or non-empty
  // Other text) before submit unlocks. Single-select Other is exclusive
  // (selections empty, so Other text alone counts); multi-select Other coexists
  // (either the option set or Other text counts).
  const answeredCount = questions.reduce((n, q, i) => {
    const hasOpt = !!q.options?.length;
    const answered = hasOpt
      ? (selections[i]?.size ?? 0) > 0 || (!!otherMode[i] && !!freeText[i]?.trim())
      : !!freeText[i]?.trim();
    return n + (answered ? 1 : 0);
  }, 0);
  const allAnswered = questions.length > 0 && answeredCount === questions.length;

  const resultStr =
    typeof custom.result === "string"
      ? custom.result
      : custom.result != null
        ? JSON.stringify(custom.result, null, 2)
        : "";

  const renderTail = () => (
    <div className="rounded-b-input border-t border-neutral-line/50 bg-surface-raised/40">
      {awaiting ? (
        <div className="px-3 py-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            {controlRequestId ? (
              <>
                <button
                  type="button"
                  className="flex-1 rounded-md border border-assistant/50 bg-assistant/10 px-3.5 py-1.5 text-caption font-semibold text-assistant shadow-sm transition hover:border-assistant/70 hover:bg-assistant/15 active:bg-assistant/20 disabled:opacity-30 disabled:cursor-default cursor-pointer"
                  disabled={!allAnswered}
                  onClick={handleSubmit}
                >
                  {questions.length > 1
                    ? `${t("claude.ask.submit")} ${answeredCount}/${questions.length}`
                    : t("claude.ask.submit")}
                </button>
                <button
                  type="button"
                  className="rounded-md border border-neutral-line/50 px-3.5 py-1.5 text-caption font-medium text-on-surface-muted transition hover:border-neutral-line hover:text-on-surface-soft cursor-pointer"
                  onClick={handleCancel}
                >
                  {t("claude.ask.skip")}
                </button>
              </>
            ) : custom.toolCallId ? (
              <>
                <button
                  type="button"
                  className="flex-1 rounded-md border border-assistant/50 bg-assistant/10 px-3.5 py-1.5 text-caption font-semibold text-assistant shadow-sm transition hover:border-assistant/70 hover:bg-assistant/15 active:bg-assistant/20 disabled:opacity-30 disabled:cursor-default cursor-pointer"
                  disabled={!allAnswered}
                  onClick={handleSubmit}
                >
                  {questions.length > 1
                    ? `${t("claude.ask.submit")} ${answeredCount}/${questions.length}`
                    : t("claude.ask.submit")}
                </button>
                <button
                  type="button"
                  className="rounded-md border border-neutral-line/50 px-3.5 py-1.5 text-caption font-medium text-on-surface-muted transition hover:border-neutral-line hover:text-on-surface-soft cursor-pointer"
                  onClick={handleCancel}
                >
                  {t("claude.ask.skip")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className={`flex-1 rounded-md px-3.5 py-1.5 text-caption font-semibold transition cursor-pointer ${
                  allAnswered
                    ? "border border-assistant/50 bg-assistant/10 text-assistant hover:bg-assistant/15"
                    : "border border-assistant/20 bg-assistant/10 text-assistant/40 cursor-default"
                }`}
                disabled={!allAnswered}
                onClick={handleSubmit}
              >
                {t("claude.ask.fillComposer")}
              </button>
            )}
          </div>
          <p className="mt-1 text-micro text-assistant/40 text-center">
            {t("claude.ask.waitingHint")}
          </p>
        </div>
      ) : error ? (
        <div className="px-3 py-2 sm:px-5">
          {outcome === "skipped" ? (
            <span className="text-caption font-medium text-assistant">
              ⊘ {t("claude.ask.skipped")}
            </span>
          ) : (
            <span className="text-caption text-error-text">
              {resultStr || t("claude.ask.error")}
            </span>
          )}
        </div>
      ) : complete && resultStr ? (
        <div className="px-3 pt-1.5 pb-1.5 sm:px-5">
          <span className="text-caption font-medium text-success">
            ✓ {t("claude.ask.statusAnswered")}
          </span>
          <button
            type="button"
            onClick={() => setResultOpen(!resultOpen)}
            className="ml-2 cursor-pointer text-micro text-on-surface-muted hover:text-on-surface-soft"
          >
            {resultOpen ? "▾" : "▸"} {t("claude.ask.result")}
          </button>
          {resultOpen ? (
            <div className="mt-1 max-h-32 overflow-y-auto">
              <pre className="text-micro text-assistant/70 whitespace-pre-wrap break-all leading-relaxed">
                {resultStr}
              </pre>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="px-3 py-1.5 text-micro text-on-surface-muted sm:px-5">
          {t("claude.ask.orphaned")}
        </div>
      )}
    </div>
  );

  return (
    <>
      <div
        className={`my-1 rounded-input border bg-surface-raised/30 overflow-hidden ${
          awaiting ? "border-assistant/40 plan-awaiting-flow" : "border-neutral-line/60"
        }`}
      >
        <div className="flex items-center gap-2 rounded-t-input bg-surface-raised/60 px-3 pt-1.5 pb-2 sm:px-5">
          <ToolHead
            icon="question"
            iconClassName="text-assistant"
            badge={t("claude.ask.title")}
            badgeClassName="bg-assistant/10 text-assistant"
          />
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setFullscreen(true)}
            className="cursor-pointer rounded p-2 text-on-surface-muted transition hover:bg-neutral-line/50 hover:text-assistant"
            aria-label={t("claude.ask.expand")}
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M2 6V3.5A1.5 1.5 0 013.5 2H6M14 6V3.5A1.5 1.5 0 0012.5 2H10M2 10v2.5A1.5 1.5 0 003.5 14H6M14 10v2.5a1.5 1.5 0 01-1.5 1.5H10"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <RawDebugTooltip custom={custom} className="-mr-1" />
        </div>
        {expanded ? (
          <div className="max-h-72 overflow-y-auto px-3 py-2 space-y-3">
            {questions.map((q, i) => {
              const multi = q.multiSelect === true;
              const selected = selections[i] ?? new Set<number>();
              const hasOptions = q.options && q.options.length > 0;
              const otherActive = !!otherMode[i];
              return (
                <div
                  key={i}
                  className="rounded-input bg-surface-inset/40 border border-neutral-line/30 p-2.5"
                >
                  {q.header ? (
                    <p className="text-micro font-semibold text-assistant/80 uppercase tracking-wide mb-0.5">
                      {q.header}
                    </p>
                  ) : null}
                  <p className="text-caption text-on-surface-soft leading-relaxed mb-2">
                    {q.question}
                    {multi ? (
                      <span className="text-caption text-assistant/60 ml-1">
                        {t("claude.ask.multiSelect")}
                      </span>
                    ) : null}
                  </p>
                  {hasOptions ? (
                    <div className="space-y-1">
                      {q.options!.map((opt, j) => {
                        const isSelected = selected.has(j);
                        return (
                          <Fragment key={j}>
                            <button
                              type="button"
                              className={`flex items-center gap-2 text-caption w-full text-left rounded-input px-2 py-1.5 transition ${
                                isSelected
                                  ? "bg-assistant/10 text-assistant border border-assistant/40"
                                  : "hover:bg-surface-raised/50 text-on-surface-muted border border-transparent"
                              } ${!canAnswer ? "opacity-40 cursor-default" : "cursor-pointer"}`}
                              disabled={!canAnswer}
                              onClick={() => toggleOption(i, j, multi)}
                            >
                              <span
                                className={`shrink-0 w-4 h-4 rounded-full border flex items-center justify-center text-micro ${
                                  isSelected
                                    ? "border-assistant bg-assistant/15 text-assistant"
                                    : "border-neutral-line text-on-surface-muted"
                                }`}
                              >
                                {isSelected ? "✓" : j + 1}
                              </span>
                              <span className="flex-1">{opt.label}</span>
                              {opt.description ? (
                                <span className="text-micro text-on-surface-muted text-right max-w-[40%]">
                                  {opt.description}
                                </span>
                              ) : null}
                            </button>
                            {isSelected && opt.preview ? (
                              <OptionPreview
                                text={opt.preview}
                                className="ml-6 mt-1 max-h-44 p-2"
                              />
                            ) : null}
                          </Fragment>
                        );
                      })}
                      <div className="my-1 border-t border-neutral-line/40" />
                      <button
                        type="button"
                        className={`flex items-center gap-2 text-caption w-full text-left rounded-input px-2 py-1.5 transition ${
                          otherActive
                            ? "bg-assistant/10 text-assistant border border-assistant/40"
                            : "hover:bg-surface-raised/50 text-on-surface-muted border border-transparent"
                        } ${!canAnswer ? "opacity-40 cursor-default" : "cursor-pointer"}`}
                        disabled={!canAnswer}
                        onClick={() => toggleOther(i, multi)}
                      >
                        <span
                          className={`shrink-0 w-4 h-4 rounded-full border flex items-center justify-center text-micro ${
                            otherActive
                              ? "border-assistant bg-assistant/15 text-assistant"
                              : "border-neutral-line text-on-surface-muted"
                          }`}
                        >
                          ✎
                        </span>
                        <span className="flex-1">{t("claude.ask.other")}</span>
                      </button>
                      {otherActive ? (
                        <textarea
                          className="w-full rounded-input bg-surface-inset/60 border border-assistant/20 px-2 py-1.5 text-micro text-on-surface-soft placeholder:text-on-surface-muted outline-none resize-none"
                          rows={2}
                          placeholder={t("claude.ask.inputPlaceholder")}
                          disabled={!canAnswer}
                          value={freeText[i] ?? ""}
                          onChange={(e) =>
                            setFreeText((prev) => ({ ...prev, [i]: e.target.value }))
                          }
                        />
                      ) : null}
                    </div>
                  ) : (
                    <div className="rounded-input border border-assistant/20 bg-surface-inset/60 overflow-hidden">
                      <div className="flex items-center gap-1.5 px-2 py-1 border-b border-assistant/10">
                        <svg
                          className="h-3 w-3 text-assistant/60"
                          viewBox="0 0 16 16"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M1 4l5 5-5 5"
                            stroke="currentColor"
                            strokeWidth="1.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <span className="text-micro text-assistant/60">
                          {t("claude.ask.typeOpinion")}
                        </span>
                      </div>
                      <textarea
                        className="w-full bg-transparent px-2 py-1.5 text-micro text-on-surface-soft placeholder:text-on-surface-muted outline-none resize-none"
                        rows={2}
                        placeholder={t("claude.ask.inputPlaceholder")}
                        disabled={!canAnswer}
                        value={freeText[i] ?? ""}
                        onChange={(e) => setFreeText((prev) => ({ ...prev, [i]: e.target.value }))}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
        {renderTail()}
      </div>
      {fullscreen ? (
        <FullscreenReader
          header={
            <>
              <ToolHead
                icon="question"
                iconClassName="text-assistant"
                badge={t("claude.ask.title")}
                badgeClassName="bg-assistant/10 text-assistant"
              />
              <span className="flex-1" />
            </>
          }
          onClose={() => setFullscreen(false)}
          closeLabel={t("claude.ask.exitFullscreen")}
          footer={renderTail()}
        >
          <div className="mx-auto max-w-4xl space-y-3">
            {questions.length > 0 ? (
              questions.map((q, i) => {
                const multi = q.multiSelect === true;
                const selected = selections[i] ?? new Set<number>();
                const hasOptions = q.options && q.options.length > 0;
                const otherActive = !!otherMode[i];
                return (
                  <div
                    key={i}
                    className="rounded-input bg-surface-inset/50 border border-neutral-line/30 p-3"
                  >
                    {q.header ? (
                      <p className="text-micro font-semibold text-assistant/80 uppercase tracking-wide mb-1">
                        {q.header}
                      </p>
                    ) : null}
                    <p className="text-sm text-on-surface-soft leading-relaxed mb-3">
                      {q.question}
                      {multi ? (
                        <span className="text-caption text-assistant/60 ml-1">
                          {t("claude.ask.multiSelect")}
                        </span>
                      ) : null}
                    </p>
                    {hasOptions ? (
                      <div className="space-y-1.5">
                        {q.options!.map((opt, j) => {
                          const isSelected = selected.has(j);
                          return (
                            <Fragment key={j}>
                              <button
                                type="button"
                                className={`flex items-center gap-2 text-caption w-full text-left rounded-input px-3 py-2 transition ${
                                  isSelected
                                    ? "bg-assistant/10 text-assistant border border-assistant/40"
                                    : "hover:bg-surface-raised/50 text-on-surface-muted border border-transparent"
                                } ${!canAnswer ? "opacity-40 cursor-default" : "cursor-pointer"}`}
                                disabled={!canAnswer}
                                onClick={() => toggleOption(i, j, multi)}
                              >
                                <span
                                  className={`shrink-0 w-5 h-5 rounded-full border flex items-center justify-center text-caption ${
                                    isSelected
                                      ? "border-assistant bg-assistant/15 text-assistant"
                                      : "border-neutral-line text-on-surface-muted"
                                  }`}
                                >
                                  {isSelected ? "✓" : j + 1}
                                </span>
                                <span className="flex-1">{opt.label}</span>
                                {opt.description ? (
                                  <span className="text-caption text-on-surface-muted text-right max-w-[40%]">
                                    {opt.description}
                                  </span>
                                ) : null}
                              </button>
                              {isSelected && opt.preview ? (
                                <OptionPreview
                                  text={opt.preview}
                                  className="ml-7 mt-1.5 max-h-64 p-3"
                                />
                              ) : null}
                            </Fragment>
                          );
                        })}
                        <div className="my-1 border-t border-neutral-line/40" />
                        <button
                          type="button"
                          className={`flex items-center gap-2 text-caption w-full text-left rounded-input px-3 py-2 transition ${
                            otherActive
                              ? "bg-assistant/10 text-assistant border border-assistant/40"
                              : "hover:bg-surface-raised/50 text-on-surface-muted border border-transparent"
                          } ${!canAnswer ? "opacity-40 cursor-default" : "cursor-pointer"}`}
                          disabled={!canAnswer}
                          onClick={() => toggleOther(i, multi)}
                        >
                          <span
                            className={`shrink-0 w-5 h-5 rounded-full border flex items-center justify-center text-caption ${
                              otherActive
                                ? "border-assistant bg-assistant/15 text-assistant"
                                : "border-neutral-line text-on-surface-muted"
                            }`}
                          >
                            ✎
                          </span>
                          <span className="flex-1">{t("claude.ask.other")}</span>
                        </button>
                        {otherActive ? (
                          <textarea
                            className="w-full rounded-input bg-surface-inset/60 border border-assistant/20 px-3 py-2 text-caption text-on-surface-soft placeholder:text-on-surface-muted outline-none resize-none"
                            rows={3}
                            placeholder={t("claude.ask.inputPlaceholder")}
                            disabled={!canAnswer}
                            value={freeText[i] ?? ""}
                            onChange={(e) =>
                              setFreeText((prev) => ({ ...prev, [i]: e.target.value }))
                            }
                          />
                        ) : null}
                      </div>
                    ) : (
                      <div className="rounded-input border border-assistant/20 bg-surface-inset/60 overflow-hidden">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-assistant/10">
                          <svg
                            className="h-3.5 w-3.5 text-assistant/60"
                            viewBox="0 0 16 16"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M1 4l5 5-5 5"
                              stroke="currentColor"
                              strokeWidth="1.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                          <span className="text-caption text-assistant/60">
                            {t("claude.ask.typeOpinion")}
                          </span>
                        </div>
                        <textarea
                          className="w-full bg-transparent px-3 py-2 text-caption text-on-surface-soft placeholder:text-on-surface-muted outline-none resize-none"
                          rows={3}
                          placeholder={t("claude.ask.inputPlaceholder")}
                          disabled={!canAnswer}
                          value={freeText[i] ?? ""}
                          onChange={(e) =>
                            setFreeText((prev) => ({ ...prev, [i]: e.target.value }))
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <p className="py-8 text-center text-caption text-on-surface-muted">
                {t("claude.ask.orphaned")}
              </p>
            )}
          </div>
        </FullscreenReader>
      ) : null}
    </>
  );
}

function ModeChangeGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className ?? "h-3 w-3 shrink-0 text-assistant"}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M7 7h10l-3-3M17 17H7l3 3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type ModeChangeCustom = {
  systemMessageType: "mode-change";
  mode: string;
};

function ModeChangeNotice({ headIndex }: { headIndex: number }) {
  const { t } = useT();
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as ModeChangeCustom,
  );
  const label = PERMISSION_MODE_LABELS[custom.mode] ?? custom.mode;
  return (
    <div className="flex w-full items-center gap-2 py-1.5">
      <div className="flex-1 border-t border-assistant-deep/30" />
      <ModeChangeGlyph />
      <span className="shrink-0 whitespace-nowrap text-micro font-medium text-assistant/70">
        {t("claude.mode.changed", { mode: label })}
      </span>
      <div className="flex-1 border-t border-assistant-deep/30" />
    </div>
  );
}

type ModelChangeCustom = {
  systemMessageType: "model-change";
  echoLabel?: string;
};
function ModelChangeGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className ?? "h-3 w-3 shrink-0 text-assistant"}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ModelChangeNotice({ headIndex }: { headIndex: number }) {
  const { t } = useT();
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as ModelChangeCustom,
  );
  return (
    <div className="flex w-full items-center gap-2 py-1.5">
      <div className="flex-1 border-t border-assistant-deep/30" />
      <ModelChangeGlyph />
      <span className="shrink-0 text-micro font-medium text-assistant/70">
        {t("claude.model.changed", { model: custom.echoLabel ?? "" })}
      </span>
      <div className="flex-1 border-t border-assistant-deep/30" />
    </div>
  );
}

type VcsChangeCustom = {
  systemMessageType: "vcs-change";
  vcsKind: string;
  branch?: string;
};

// system{vcs_state_changed}: the agent ran a git op in-session (commit/push/
// merge/rebase). Live-only signal (CLI does not write it to JSONL), so this row
// appears while the session is live and is absent from replay — same class as
// ModeChangeNotice. vcsKind is an OPEN enum: render the raw value rather than
// switching exhaustively, so a future kind degrades to a readable label.
function VcsChangeNotice({ headIndex }: { headIndex: number }) {
  const { t } = useT();
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as VcsChangeCustom,
  );
  return (
    <div className="flex w-full items-center gap-2 py-1.5">
      <div className="flex-1 border-t border-assistant-deep/30" />
      <span className="shrink-0 text-assistant">
        <ShellIcon name="git-nav" />
      </span>
      <span className="shrink-0 text-micro font-medium text-assistant/70">
        {t("claude.vcs.changed", {
          kind: custom.vcsKind,
          branch: custom.branch ? ` · ${custom.branch}` : "",
        })}
      </span>
      <div className="flex-1 border-t border-assistant-deep/30" />
    </div>
  );
}

type InformationalCustom = {
  systemMessageType: "informational";
  text?: string;
  level?: string;
};

// system{informational}: CLI 运营公告（CLI 2.1.299+，JSONL 落盘，如 auto-mode
// 计费政策变更通知）。level 开放枚举：warning → warning 色，其余中性。文本为
// CLI 原文（动态公告不翻译，同 command-output 展示 stdout 的口径）。
function InformationalNotice({ headIndex }: { headIndex: number }) {
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as InformationalCustom,
  );
  if (!custom.text) return null;
  const isWarning = custom.level === "warning";
  return (
    <div className="flex justify-start py-1.5">
      <div
        className={`inline-flex max-w-full items-start gap-1.5 rounded-input ${chatEntryPaddingClasses} ${
          // warningText 语义 token（浅底警示文字；裸 text-warning 在浅色 1.91:1）
          isWarning ? "bg-warning/10 text-warning-text" : "bg-on-surface/5 text-on-surface-soft"
        }`}
      >
        <span className="mt-0.5 shrink-0 [&_svg]:size-3.5">
          <ShellIcon name={isWarning ? "warning-triangle" : "info"} />
        </span>
        <span className="min-w-0 whitespace-pre-wrap text-footnote sm:text-caption break-words">
          {custom.text}
        </span>
      </div>
    </div>
  );
}

// bash-background 完成通知行：轻量 inline 行（同 InformationalNotice 形态），
// 前缀 i18n「后台任务」，正文是 pi-code 原文（含命令/退出码/输出路径）。
function BashBackgroundNoticeRow({ text }: { text: string }) {
  const { t } = useT();
  return (
    <div
      data-pi-custom="bash-background"
      className={`inline-flex max-w-full items-start gap-1.5 rounded-input ${chatEntryPaddingClasses} bg-on-surface/5 text-on-surface-soft`}
    >
      <span className="mt-0.5 shrink-0 [&_svg]:size-3.5">
        <ShellIcon name="terminal" />
      </span>
      <span className="min-w-0 text-footnote sm:text-caption break-words">
        <span className="mr-1.5 font-medium text-on-surface">
          {t("pi.customMessage.bashBackground")}
        </span>
        <span className="whitespace-pre-wrap">{text}</span>
      </span>
    </div>
  );
}

function BashBackgroundNotice({ headIndex }: { headIndex: number }) {
  const text = useAuiState((s) => customMessageText(s.thread.messages[headIndex]?.content));
  if (!text) return null;
  return (
    <div className="flex justify-start py-1.5">
      <BashBackgroundNoticeRow text={text} />
    </div>
  );
}

type CommandOutputCustom = {
  systemMessageType: "command-output";
  commandName?: string;
  args?: string;
  stdout?: string;
  stderr?: string;
  input?: string;
  sourceType: "local-command" | "bash";
};

// Command-output card reuses the shared ToolHead row (icon + badge + detail +
// trailing debug button) so it matches the existing tool-card / CompactBlock
// design language. Body shows parsed stdout/stderr/args/input inline (no
// Dialog popup); long output scrolls within a max-height.
function CommandOutputCard({ headIndex }: { headIndex: number }) {
  const { t } = useT();
  const custom = useAuiState(
    (s) => (s.thread.messages[headIndex]?.metadata?.custom ?? {}) as CommandOutputCustom,
  );
  const isBash = custom.sourceType === "bash";
  const title = isBash
    ? custom.input
      ? `! ${custom.input}`
      : t("claude.command.title")
    : custom.commandName
      ? `/${custom.commandName}`
      : t("claude.command.title");
  const sections: Array<{ label: string; value: string; tone: "default" | "error" }> = [];
  if (custom.args)
    sections.push({ label: t("claude.command.args"), value: custom.args, tone: "default" });
  if (custom.input && !isBash)
    sections.push({ label: t("claude.command.input"), value: custom.input, tone: "default" });
  if (custom.stdout)
    sections.push({ label: t("claude.command.stdout"), value: custom.stdout, tone: "default" });
  if (custom.stderr)
    sections.push({ label: t("claude.command.stderr"), value: custom.stderr, tone: "error" });

  return (
    <div className="py-1">
      <div
        className={`rounded-input border border-neutral-line/60 bg-surface-raised/30 ${chatEntryPaddingClasses}`}
      >
        <div className="flex items-center gap-1.5">
          <ToolHead
            icon={isBash ? "terminal" : "command"}
            badge={isBash ? "BASH" : "COMMAND"}
            detail={title}
            status="completed"
            trailing={<RawDebugTooltip custom={custom} className="-mr-1" />}
          />
        </div>
        {sections.length === 0 ? (
          <p className="mt-1 text-caption text-on-surface-muted">{t("claude.command.empty")}</p>
        ) : (
          <div className="mt-2 flex flex-col gap-2 border-t border-neutral-line/30 pt-2">
            {sections.map((s, i) => (
              <div key={i}>
                <div className="mb-0.5 text-micro font-semibold uppercase tracking-wide text-on-surface-muted">
                  {s.label}
                </div>
                <pre
                  className={
                    s.tone === "error"
                      ? "max-h-60 overflow-auto rounded-md bg-error/20 p-2 text-caption text-error-text"
                      : "max-h-60 overflow-auto rounded-md bg-surface-inset/40 p-2 text-caption text-on-surface-soft"
                  }
                >
                  {s.value}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Unified message router: top-level turn rendering and Agent body rendering
// both go through this. agent-container → recursive AgentContainer. At the
// top level (renderAbsorbed=false) absorbed children return null — they are
// rendered inside their parent AgentContainer, not in the top-level stream.
// Inside a body (renderAbsorbed=true) absorbed children ARE the body's own
// items, so they render normally.
// Inline progress card at the stream's tail while a compaction is in flight
// (compactStatus === "compacting"). Appended as a synthetic compact-progress
// message so it rides the same virtualizer / auto-scroll pipeline. Replaced by
// the permanent CompactBlock once the compact_boundary lands. Stage (running →
// summarizing) comes from the compact context, driven by onCompact via bridgeRef.
function CompactProgress() {
  const compact = useContext(ClaudeCompactContext);
  const { t } = useT();
  const stage = compact?.stage ?? "running";
  return (
    <div className="flex justify-start py-1">
      <div className="inline-flex items-center gap-1.5 rounded-pill bg-assistant/10 px-2.5 py-1">
        <ToolHead
          icon="compact"
          status="running"
          iconClassName="text-assistant"
          badge={t("claude.compact.progressBadge")}
          badgeClassName="bg-assistant/15 text-assistant"
          detail={
            stage === "summarizing"
              ? t("claude.compact.progressSummarizing")
              : t("claude.compact.progressRunning")
          }
        />
      </div>
    </div>
  );
}

// Persistent inline banner rendered at the /compact command's position when a
// compaction was aborted. Mirrors CompactProgress's ToolHead + inline-pill
// shape (width follows content) so the in-flight card and the abort result
// read as one consistent element, only swapped to the red error tone. Live
// carries the reason from the compact lifecycle; replay (local_command stderr)
// records no reason in JSONL, so it is labeled "reason not recorded". Replaces
// the transient CompactIndicator banner for aborts so the abort stays visible.
function CompactAbortBanner({
  source,
  custom,
}: {
  source: "live" | "replay";
  custom?: Record<string, unknown>;
}) {
  const compact = useContext(ClaudeCompactContext);
  const { t } = useT();
  const reason = source === "live" ? compact?.lastAbortReason : null;
  const detail =
    source === "replay"
      ? t("claude.compact.abortUnknown")
      : reason === "system"
        ? t("claude.compact.abortSystem")
        : t("claude.compact.abortManual");
  return (
    <div className="flex justify-start py-1">
      <div className="inline-flex items-center gap-1.5 rounded-pill bg-error/10 px-2.5 py-1">
        <ToolHead
          icon="compact"
          status="error"
          badge={t("claude.compact.abortedBadge")}
          badgeClassName="bg-error/15 text-error-text"
          detail={detail}
          trailing={<RawDebugTooltip custom={custom} className="-mr-1" compact />}
        />
      </div>
    </div>
  );
}

function MessageRouter({
  index,
  renderAbsorbed = false,
}: {
  index: number;
  renderAbsorbed?: boolean;
}) {
  const message = useAuiState((s) => s.thread.messages[index]);
  const custom = message?.metadata?.custom as Record<string, unknown> | undefined;
  // 顶层不渲染的行（absorbed / SessionStart:compact hook-card / 空通知）与
  // messageSignature 的 hidden 共用同一判定（§6.85）。
  if (isTopLevelHiddenMessage(message, renderAbsorbed)) return null;
  if (custom?.systemMessageType === "agent-container") return <AgentContainer headIndex={index} />;
  if (custom?.systemMessageType === "exit-plan-mode") return <ExitPlanModeCard headIndex={index} />;
  if (custom?.systemMessageType === "ask-user-question")
    return <AskUserQuestionCard headIndex={index} />;
  if (custom?.systemMessageType === "mode-change") return <ModeChangeNotice headIndex={index} />;
  if (custom?.systemMessageType === "command-output")
    return <CommandOutputCard headIndex={index} />;
  if (custom?.systemMessageType === "model-change") return <ModelChangeNotice headIndex={index} />;
  if (custom?.systemMessageType === "vcs-change") return <VcsChangeNotice headIndex={index} />;
  if (custom?.systemMessageType === "informational")
    return <InformationalNotice headIndex={index} />;
  if (custom?.systemMessageType === "bash-background")
    return <BashBackgroundNotice headIndex={index} />;
  if (custom?.systemMessageType === "compact-progress") return <CompactProgress />;
  if (custom?.systemMessageType === "compact-abort")
    return (
      <CompactAbortBanner source={(custom.source as "live" | "replay") ?? "live"} custom={custom} />
    );
  return <ThreadPrimitive.MessageByIndex index={index} components={MESSAGE_COMPONENTS} />;
}

// Auto-scroll thresholds for the chat scroller (px).
// Only a scrollTop DECREASE larger than this unpins (filters sub-pixel jitter);
// our programmatic auto-scrolls only increase scrollTop, so they can never unpin.
const CHAT_SCROLL_UP_EPS = 2;
/**
 * 离线提示淡出窗口：capLeaving 保留时长 = --duration-exit（150ms，styles/index.css）+
 * 一帧余量。退出动画时长经 [--tw-animation-duration:var(--duration-exit)] 显式消费同一
 * token——改 token 时此处注释即同步点，防隐式默认值双源失配。
 */
const OFFLINE_CAP_EXIT_MS = 200;
// Within this distance of the bottom counts as "pinned" → repin is stable
// even when content keeps growing mid-stream.
const CHAT_BOTTOM_THRESHOLD = 32;

export function VirtualizedThreadContent({
  autoRetryEnabled = false,
  loading,
  projectName = "",
  retryInfo,
  scrollerApi,
  sessionId = "",
  offlineCap = false,
  everConnected = false,
  deltaEnter,
}: {
  /** 服务端 auto-retry pending 轮询开关（provider 无关：claude/codex chat 形态会话开启，
   *  ACP/Chat/terminal 形态恒 false——服务端无对应 watch，轮询只会 404）。 */
  autoRetryEnabled?: boolean;
  loading: boolean;
  /** auto-retry 状态轮询目标（仅 autoRetryEnabled 时需要）。 */
  projectName?: string;
  retryInfo: RetryInfo | null;
  scrollerApi?: MutableRefObject<{ scrollToMessage: (messageIndex: number) => void } | null>;
  sessionId?: string;
  /** 03i 流内离线分隔（.cap「离线中 · 此后内容将在重连后补齐」），断线且已有内容时显示。 */
  offlineCap?: boolean;
  /**
   * 本次挂载后曾连上过（review 消化）：区分首连（从未连上，turns=0 显骨架）与断线重连
   * （显空会话离线反馈）——offlineCap={!connected} 在首连窗口同为 true，无此信号首连期
   * 会先闪「离线中」伪状态再跳回骨架。 */
  everConnected?: boolean;
  /**
   * delta 重连增量回合新增消息范围 [from, to)：turn.startIndex 落在范围内 → turn 容器
   * 挂淡入动画（仅 delta 重连批次，正常流式新 turn 不加）。null = 无 delta 回合。
   */
  deltaEnter?: { from: number; to: number } | null;
}) {
  const { t } = useT();
  // ── Turn builder ──────────────────────────────────────────────────
  // Absorbed Agent body children report a non-user role so they never split
  // a turn (they belong to their parent Agent's turn, rendered inside it);
  // they are also flagged hidden so buildTurnUnits skips them — they must not
  // break a run of groupable top-level activities (§6.85).
  const messageSignature = useAuiState((s) => {
    const compute = () =>
      JSON.stringify(
        s.thread.messages.map((m) => {
          const custom = (m.metadata?.custom ?? {}) as Record<string, unknown>;
          const hidden = isTopLevelHiddenMessage(m);
          const role = hidden ? "assistant" : m.role;
          const toolMessageId =
            custom.systemMessageType === "tool-card" && typeof custom.toolMessageId === "string"
              ? custom.toolMessageId
              : null;
          return [role, m.id, isGroupableActivityMessage(m), toolMessageId, hidden];
        }),
      );
    return isPerfTraceEnabled()
      ? timed("messageSignature", compute, s.thread.messages.length)
      : compute();
  });
  const turns = useMemo(
    () =>
      isPerfTraceEnabled()
        ? timed("buildTurns", () => buildTurns(messageSignature))
        : buildTurns(messageSignature),
    [messageSignature],
  );

  // C proxy: time from this render to its commit (virtualizer + mounted
  // messages). The mark is written during render (gated, ref-only — no state);
  // the layout effect fires after commit, before paint. Off-path is one read.
  const commitMarkRef = useRef(0);
  if (isPerfTraceEnabled()) commitMarkRef.current = performance.now();
  useLayoutEffect(() => {
    if (commitMarkRef.current !== 0) measureFrom("commit", commitMarkRef.current);
  });

  // ── Scroll container ──────────────────────────────────────────────
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // ── 离线提示条（03i 悬浮化，2026-10-26 用户拍板）──
  // 原流内分隔占真实高度，重连卸载 = 内容上移一截（用户报「重连后布局跳动」）。悬浮在
  // composer 上方（回底浮球同层）后，出现/消失都是纯视觉层、滚动内容零移动。capLeaving
  // 只为播淡出：offlineCap true→false 时保留一拍卸载（OFFLINE_CAP_EXIT_MS），mount 即
  // false / 从未离线不播（防骨架期闪现淡出残影）。
  const [capLeaving, setCapLeaving] = useState(false);
  const prevOfflineRef = useRef<boolean | null>(null);
  useEffect(() => {
    const was = prevOfflineRef.current;
    prevOfflineRef.current = offlineCap;
    if (offlineCap) {
      // 断线（重新）出现：取消进行中的淡出。
      setCapLeaving(false);
      return;
    }
    if (was !== true) return;
    setCapLeaving(true);
    const timer = setTimeout(() => setCapLeaving(false), OFFLINE_CAP_EXIT_MS);
    return () => clearTimeout(timer);
  }, [offlineCap]);

  // 横幅可见性单源：悬浮条本体与回底浮球的让位条件共用——全宽横幅与浮球同锚点，同时
  // 在场会重叠，浮球上移横幅高度让位（transition-all 已有，退场自动平滑回落）。
  const offlineCapBarVisible = (offlineCap || capLeaving) && turns.length > 0;

  // ── Sticky-to-bottom ──────────────────────────────────────────────
  // stickyRef = "auto-follow new content". Our programmatic auto-scrolls
  // only ever increase scrollTop (toward bottom), so unpinning purely on a
  // scrollTop DECREASE makes our own scrolls incapable of unpinning — no
  // race with content growth during streaming.
  const stickyRef = useRef(true);
  const prevScrollTopRef = useRef(0);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const isRunning = useAuiState((s) => s.thread.isRunning);

  const stickToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = scrollerRef.current;
    if (!el) return;
    stickyRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onScroll = () => {
      if (!el) return;
      // User scrolled up (wheel/touch/keyboard) → stop following.
      const upDelta = prevScrollTopRef.current - el.scrollTop;
      if (upDelta > CHAT_SCROLL_UP_EPS) {
        if (stickyRef.current) {
          stickyRef.current = false;
          setShowScrollButton(true);
        }
      }
      // Back near the bottom → resume following.
      if (el.scrollHeight - el.scrollTop - el.clientHeight < CHAT_BOTTOM_THRESHOLD) {
        if (!stickyRef.current) {
          stickyRef.current = true;
          setShowScrollButton(false);
        }
      }
      prevScrollTopRef.current = el.scrollTop;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    prevScrollTopRef.current = el.scrollTop;
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  // Follow content growth while sticky (covers streaming, virtualizer
  // measurement settling, and loading→ready height changes).
  useEffect(() => {
    const wrapper = contentRef.current;
    if (!wrapper) return;
    const ro = new ResizeObserver(() => {
      if (stickyRef.current) stickToBottom("auto");
    });
    ro.observe(wrapper);
    return () => ro.disconnect();
  }, [stickToBottom]);

  // ── Virtualizer ───────────────────────────────────────────────────
  const virtualizer = useVirtualizer({
    count: turns.length,
    estimateSize: () => 200,
    getItemKey: (index: number) => turns[index]?.key ?? `turn-${index}`,
    getScrollElement: () => scrollerRef.current,
    overscan: 4,
    scrollToFn: (offset) => {
      if (!stickyRef.current) {
        scrollerRef.current?.scrollTo({ top: offset, behavior: "auto" });
      }
    },
  });

  // Pin to bottom as turns mount/stream in while sticky. Replaces the old
  // one-shot initial jump that raced with virtualizer measurement.
  useLayoutEffect(() => {
    if (turns.length > 0 && stickyRef.current) stickToBottom("auto");
  }, [turns.length, stickToBottom]);

  // Smooth follow when a run starts.
  const prevIsRunningRef = useRef(false);
  useLayoutEffect(() => {
    if (isRunning && !prevIsRunningRef.current) stickToBottom("smooth");
    prevIsRunningRef.current = isRunning;
  }, [isRunning, stickToBottom]);

  const jumpToBottom = useCallback(() => {
    stickToBottom("smooth");
    setShowScrollButton(false);
  }, [stickToBottom]);

  // ── Running-subagent overview bar ─────────────────────────────────
  // Projection over thread.messages: every agent-container still running.
  // Clicking a chip unpins + scrolls to its owning turn (turn lookup by
  // message index; scrollToIndex only works unpinned because scrollToFn
  // drops offsets while sticky).
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const scrollToMessage = useCallback(
    (messageIndex: number) => {
      const turnIdx = turnsRef.current.findIndex(
        (turn) => turn.startIndex <= messageIndex && messageIndex < turn.endIndex,
      );
      if (turnIdx < 0) return;
      stickyRef.current = false; // unpin: scrollToFn drops offsets while sticky
      setShowScrollButton(true);
      virtualizer.scrollToIndex(turnIdx, { align: "start" });
    },
    [virtualizer],
  );

  useEffect(() => {
    if (!scrollerApi) return;
    scrollerApi.current = { scrollToMessage };
    return () => {
      scrollerApi.current = null;
    };
  }, [scrollerApi, scrollToMessage]);

  // ── Render ────────────────────────────────────────────────────────
  const items = virtualizer.getVirtualItems();

  return (
    <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
      {/* 流顶非滚动条带（重试倒计时 / 自动重试条 / 子 agent 概览）：穿透页导航行浮层下
          让到行底（empty:hidden = 全部条件为假时不占位、不留边距）；CONSUMED 归零变量
          → 下游滚动器 pt 不再二次叠让位。 */}
      <div
        className={`shrink-0 empty:hidden ${MOBILE_NAV_OVERLAY_GAP} ${MOBILE_NAV_OVERLAY_CONSUMED}`}
      >
        {/* 03d 自动重试倒计时条：流上方（编号②位置），不随滚动（sticky 语义——瞬态、一眼可见）。
          RetryIndicator = CLI 内部 api_retry（只读倒计时）；AutoRetryBanner = 服务端 auto-retry
          pending 状态机（可取消/立即重试，M8 §6.9 双语义厘清）。v1.5 批1：03b 收敛迷你条退役
          （spec §4.1-3）——输出流上滚回底职能由既有回底浮球（showScrollButton）承担。 */}
        <RetryIndicator retryInfo={retryInfo} />
        <AutoRetryBanner
          enabled={autoRetryEnabled && !offlineCap}
          projectName={projectName}
          sessionId={sessionId}
        />
        {/* 03e 子 agent 概览条（spec §4.1:118）：单 agent chip 直跳 / 多 agent 计数条 +
            展开列表卡，实现与状态都在 claude-subagent-overview 模块（本层只挂载 + 传跳转）。 */}
        <SubagentOverviewBar onJump={scrollToMessage} />
      </div>
      <div
        ref={scrollerRef}
        className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))] sm:px-5`}
      >
        {/* Skeleton shows while turns===0 (nothing painted yet). loading is
            flipped false by a deferred effect on the render after live_end, so
            it stays true through the one-frame window where assistant-ui hasn't
            pushed storeAdapter→thread.messages yet — keeping the skeleton
            mounted exactly until real content is painted, no blank gap. */}
        {turns.length === 0 && loading && !(offlineCap && everConnected) ? <ChatSkeleton /> : null}
        {turns.length === 0 && offlineCap && everConnected ? (
          // 空会话断线（批 3，review 两处消化）：断线期 loading 恒 true，骨架语义失效（在重连、
          // 非加载）——原实现 ChatSkeleton 永驻伪加载。everConnected 门区分首连（显骨架，防
          // 「离线中」闪现伪状态）；min-h-full 取代 flex-1——scroller 非 flex container，
          // flex-1 是死属性（frontend-notes §8），文案贴顶不居中。
          <div className="flex min-h-full items-center justify-center p-6">
            <p className="text-center text-sm text-on-surface-muted" role="status">
              {t("claude.offlineCap")}
            </p>
          </div>
        ) : null}
        <div ref={contentRef}>
          <div style={{ position: "relative", height: virtualizer.getTotalSize() }}>
            {items.map((virtualItem) => {
              const turn = turns[virtualItem.index];
              if (!turn) return null;
              return (
                <div
                  key={virtualItem.key}
                  ref={virtualizer.measureElement}
                  data-index={virtualItem.index}
                  data-turn-message-ids={`${turn.startIndex}-${turn.endIndex - 1}`}
                  className={
                    deltaEnter &&
                    turn.startIndex >= deltaEnter.from &&
                    turn.startIndex < deltaEnter.to
                      ? "animate-msg-enter"
                      : undefined
                  }
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {turn.units.map((unit) =>
                    unit.kind === "activity-group" ? (
                      <ActivityGroup key={`group-${unit.indices[0]}`} indices={unit.indices} />
                    ) : (
                      <ToolGroupPositionContext.Provider
                        key={unit.index}
                        value={turn.toolPositions[unit.index] ?? null}
                      >
                        <MessageRouter index={unit.index} />
                      </ToolGroupPositionContext.Provider>
                    ),
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div aria-hidden style={{ height: "var(--composer-float-inset, 1rem)" }} />
      </div>
      {offlineCapBarVisible ? (
        // 离线提示条 = 全宽实底状态条（2026-10-26 用户反馈「胶囊太不明显、不自然」返工，
        // design-reviewer 消化：字色升 text-on-surface-muted、边框升全量 neutral-line——
        // /60 发丝线在浅色下与流底仅差 ~7 灰阶，「不明显」原样保留）。系统状态条语义
        // （微信「网络不可用」范式）——absolute overlay 零跳动语义不变，位置仍贴
        // composer 上缘（浮球同层同锚点，在场时浮球让位）。整链 pointer-events-none：
        // 纯指示条（role=status 无交互），不挡下方滚动触摸。淡出必须 fill-mode-forwards
        // （frontend-notes §9）：tw-animate-css 默认 fill-mode:none 会播完闪回原位一帧
        // 才被卸载；时长显式消费 --duration-exit（§16 变量注入惯例）。
        <div
          role="status"
          className={`cap pointer-events-none absolute inset-x-0 bottom-[calc(var(--composer-float-inset,1rem)+0.375rem)] z-10 border-y border-neutral-line bg-surface py-1.5 text-on-surface-muted lg:bottom-4 ${
            capLeaving
              ? "animate-out fill-mode-forwards fade-out [--tw-animation-duration:var(--duration-exit)]"
              : "animate-in fade-in slide-in-from-bottom-1"
          }`}
        >
          {t("claude.offlineCap")}
        </div>
      ) : null}
      {showScrollButton && (
        <button
          type="button"
          onClick={jumpToBottom}
          aria-label="Scroll to bottom"
          className={`pointer-events-auto absolute right-3 z-10 rounded-full bg-neutral-line/90 p-2 text-on-surface-soft shadow-lg transition-all duration-300 ease-out hover:bg-neutral-line/90 hover:scale-110 cursor-pointer ${
            // 离线横幅在场时上移一个横幅高（~1.875rem）让位，退场平滑回落。
            offlineCapBarVisible
              ? "bottom-[calc(var(--composer-float-inset,1rem)+2.25rem)] lg:bottom-[2.875rem]"
              : "bottom-[calc(var(--composer-float-inset,1rem)+0.375rem)] lg:bottom-4"
          }`}
        >
          <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M4 6l4 4 4-4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </div>
  );
}

function ComposerWithInterrupt({
  opusplanActive,
  currentModel,
  currentResolved,
  availableModels,
  availableModelResolved,
  modelSwitchVersion,
  permissionMode,
  contextUsage,
  availablePermissionModes,
  projectName,
  sessionId,
  compactStatus,
  pendingInteraction,
  connected,
  onCancel,
  currentEffort,
  onSelectEffort,
  attachments,
  canvasContext,
  onRemoveCanvasContext,
  queuedCommands,
  onCancelQueuedEntry,
  heldCommands,
  onResumeHeld,
  onDiscardHeld,
}: {
  opusplanActive: boolean | undefined;
  currentModel?: string;
  currentResolved?: string;
  availableModels: string[];
  availableModelResolved?: Record<string, string>;
  modelSwitchVersion: number;
  permissionMode?: string;
  contextUsage?: ClaudeContextUsage;
  availablePermissionModes: string[];
  projectName: string;
  sessionId: string;
  compactStatus: CompactStatus;
  pendingInteraction: boolean;
  connected: boolean;
  onCancel?: () => void;
  currentEffort?: EffortLevel;
  onSelectEffort: (effort: EffortLevel) => void;
  /** composer 附件草稿状态（发图批；useComposerAttachments 返回值）。 */
  attachments: ReturnType<typeof useComposerAttachments>;
  /** 待发画布选区（M3 引用循环;画布卡「引用到对话」写入）。 */
  canvasContext: CanvasSelectionContext | null;
  onRemoveCanvasContext: () => void;
  /** 服务端维持的排队列表（queue_state 快照驱动，按入队序）。 */
  queuedCommands: ClaudeQueuedCommand[];
  /** 撤回单条排队 prompt（cancel_queued 全清 + 剩余按序重发，adapter 单源）。 */
  onCancelQueuedEntry: (uuid: string) => void;
  /** 停止冻结的排队条目（queue_held 快照驱动，M2 停止 = 冻结）。 */
  heldCommands: ClaudeQueuedCommand[];
  /** 恢复冻结条目（adapter 确认后按序重发）。 */
  onResumeHeld: () => void;
  /** 放弃冻结条目。 */
  onDiscardHeld: () => void;
}) {
  const { t } = useT();
  // thread.isRunning drives the stop overlay for assistant turns; compactStatus
  // extends it to compactions (which don't produce an assistant turn).
  const isRunning = useAuiState((s) => s.thread.isRunning);
  // composer.isEmpty 驱动卡片内 Send/Stop 互斥（hasInput = !isEmpty）。
  const isEmpty = useAuiState((s) => s.composer.isEmpty);
  // 「移动 composer 模式」判定 = 手机形态（screen 短边 < 600px；桌面 / 平板实体键盘走桌面语义）。
  const { isMac, isMobileComposer } = useComposerEnterPolicy();

  // 草稿持久化（2026-10-02 用户需求）：未发送 / 未主动删除的输入一直保留——刷新、PWA 重开、
  // 切会话回来都在。key 按 runtime 类型 + 会话隔离（三个 agent composer 共用 lib 单源）。
  useComposerDraft(`claude:${sessionId}`);

  // Full skill+slash catalog is the sole source for the slash menu (project +
  // user + plugin + builtin). Always fetched on open — it does not depend on the
  // session's availability list, so the menu is identical on first load and on
  // reconnect (windowing may drop system.init from the replayed tail).
  const descQuery = useQuery({
    queryKey: ["projects", projectName, "agent-sessions", sessionId, "skill-slash-catalog"],
    queryFn: () => getSkillSlashCatalog(projectName, sessionId),
    staleTime: Infinity,
  });

  // Catalog is the single source for descriptions, kinds, and the item list.
  // Plugin entries are namespaced (`plugin:entry`); same-named command + skill
  // carry independent descriptions (no Map clobber), keyed apart by kind.
  const slashItems = useMemo<readonly Unstable_SlashCommand[]>(
    () =>
      (descQuery.data?.commands ?? []).map((info) => ({
        id: info.name,
        description: info.description,
        execute: () => undefined,
      })),
    [descQuery.data],
  );
  const kindById = useMemo(() => {
    const map = new Map<string, "command" | "skill">();
    for (const info of descQuery.data?.commands ?? []) map.set(info.name, info.kind);
    return map;
  }, [descQuery.data]);
  // Enter on a highlighted slash item sends it immediately (IDE-style: Tab completes,
  // Enter submits). append() drives the message through onNew → sendToSocket without
  // depending on composer text state, so it races cleanly against insertDirective.
  const api = useAui();
  const composer = api.composer;
  const lastKeyRef = useRef<string>("");
  const slash = unstable_useSlashCommandAdapter({ commands: slashItems });

  // When a trigger popover (the slash menu) is active, Enter must reach the
  // popover to submit the highlighted command — not the composer.
  const slashOpenRef = useTriggerPopoverActiveRef();

  // Composer 状态优先级：blocked（等待用户动作）> disconnected（断开）> running > idle。
  // disconnected 由 onopen/onclose 直接驱动（不猜 lastPong）：断开时禁用输入 + 提示「重连中」，
  // 消息留框不丢——避免 half-open / 重连退避期发送静默进黑洞或被丢。
  const blocked = pendingInteraction;
  const disconnected = !connected;
  const inputDisabled = blocked || disconnected;
  const running = isRunning || compactStatus === "compacting";
  // 附件在场 = 可发送（发图批）：Send 可见性与纯附件发送跟随附件，不再单看 composer 文本。
  const attachmentCount = attachments.attachments.length;
  const hasUploadingAttachment = attachments.attachments.some((a) => a.status === "uploading");
  const hasInput = !isEmpty || attachmentCount > 0;
  // 卡片内底行 Stop/Send 互斥占同一槽位（ml-auto 右对齐），Send 覆盖 Stop——有 Send 时（有
  // 输入）不显示 Stop。发送按钮规则两端统一（2026-10-14 真机反馈「不做两套规则，和移动端
  // 共享一套」）：桌面/移动都是 hasInput && !inputDisabled 即显示（此前桌面恒无 Send、仅移动
  // 显式 Send）。Stop 在 Send 未占用时显示（running && !showSend）：running 且输入框有草稿时
  // Send 压过 Stop（与移动端同规则）。底行恒渲染 → textarea 上方位置稳定不跳变。断开时 Send
  // 隐藏（不可发送），Stop 仍可（interrupt 走 sendToSocket 自带兜底）。
  const showSend = hasInput && !inputDisabled;
  const showStop = running && !!onCancel && !blocked && !showSend;

  // 统一发送入口（两条路径共用：桌面 Enter / 卡片内 Send 钮）：
  // ① 任一附件上传中 → 暂缓（提及行未就绪，放行会静默丢附件；chip 的「上传中…」自解释）；
  // ② 纯附件无文本 → composer.send() 的空文本路径不可靠（assistant-ui isEmpty 语义），走
  //    api.thread.append 直驱 onNew（slash 命令先例 :3894）；占位空格被 onNew trim 掉，
  //    文件提及行经附件快照并入帧文本，纯图成 image-only content。
  // ③ 有文本 → 原生 composer.send()（图片/提及行经 takePendingAttachments 快照随帧）。
  const sendComposer = () => {
    if (inputDisabled || hasUploadingAttachment) return;
    if (attachmentCount > 0 && isEmpty) {
      api.thread.append(" ");
    } else {
      composer.send();
    }
  };

  // 排队条目编辑（路线 2）：撤回该条 + 内容回填输入框。「编辑排队 prompt」不是
  // 协议能力，是撤回后的本地回填；回填用组装后的帧文本（entry.content = CLI 将
  // 收到的真实文本，含提及行/画布上下文，用户可原样改）。
  const editQueuedEntry = (entry: ClaudeQueuedCommand) => {
    composer.setText(entry.content);
    onCancelQueuedEntry(entry.uuid);
  };

  return (
    <>
      <ComposerCard>
        {/* 附件 chip 行（发图批）：图片缩略图 / 文件名+路径，× 移除；任一上传中会暂缓发送。 */}
        {attachmentCount > 0 ? (
          <AttachmentChipRow
            attachments={attachments.attachments}
            onRemove={attachments.remove}
            onRetry={attachments.retry}
            overflowCount={attachments.overflowCount}
          />
        ) : null}
        {/* 画布选区 chip（M3 引用循环）：卡片「引用到对话」写入的待发上下文，× 移除；
            发送时并入 prompt（adapter onNew 单点）。 */}
        {canvasContext ? (
          <div className="flex min-w-0 px-3 pt-2.5">
            <div className="flex min-w-0 items-center gap-1.5 rounded-pill bg-surface-inset px-2 py-1.5">
              <PhosphorIcon className="size-3.5 shrink-0 text-primary" name="shapes" />
              <span className="min-w-0 truncate text-caption font-medium text-on-surface-soft">
                {canvasContext.title} · {canvasContext.elements.length}
              </span>
              <button
                aria-label={t("claude.canvasCtx.remove")}
                className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full text-on-surface-muted transition hover:bg-on-surface/10"
                onClick={onRemoveCanvasContext}
                type="button"
              >
                <PhosphorIcon className="size-3.5" name="x" />
              </button>
            </div>
          </div>
        ) : null}
        {/* 排队 prompt 区（路线 1 排队可视 + 路线 2 撤回/编辑）：running 中发送的
            prompt 在 CLI 侧排队（turn 结束后依序执行），clock chip 列出待执行条目。
            点内容 = 编辑（撤回 + 回填），× = 仅撤回。数据源 = 本地发送记录 +
            command_lifecycle 对齐（headless 无 queue-operation 帧，adapter 注释）。 */}
        {queuedCommands.length > 0 ? (
          <div className="flex flex-col gap-1 px-3 pt-2.5">
            {queuedCommands.map((entry) => (
              <div
                key={entry.uuid}
                className="flex min-w-0 items-center gap-1.5 rounded-pill bg-surface-inset px-2 py-1.5"
              >
                <PhosphorIcon className="size-3.5 shrink-0 text-on-surface-muted" name="clock" />
                <button
                  aria-label={t("claude.queue.edit")}
                  className="min-w-0 flex-1 cursor-pointer truncate text-left text-caption font-medium text-on-surface-soft transition hover:text-on-surface"
                  onClick={() => editQueuedEntry(entry)}
                  title={entry.content}
                  type="button"
                >
                  {entry.content}
                </button>
                <button
                  aria-label={t("claude.queue.cancel")}
                  className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full text-on-surface-muted transition hover:bg-on-surface/10"
                  onClick={() => onCancelQueuedEntry(entry.uuid)}
                  type="button"
                >
                  <PhosphorIcon className="size-3.5" name="x" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {/* 冻结队列区（M2 停止 = 冻结）：Stop 撤下的排队条目冻结在服务端（queue_held
            快照驱动，多端同见），恢复 = api 确认后按序重发，放弃 = 丢弃。 */}
        {heldCommands.length > 0 ? (
          <div className="flex flex-col gap-1 px-3 pt-2.5">
            <div className="flex min-w-0 items-center gap-1.5 rounded-pill bg-surface-inset px-2 py-1.5">
              <PhosphorIcon className="size-3.5 shrink-0 text-on-surface-muted" name="pause" />
              <span
                className="min-w-0 flex-1 truncate text-caption font-medium text-on-surface-soft"
                title={heldCommands.map((entry) => entry.content).join("\n")}
              >
                {t("claude.queue.heldCount", { count: heldCommands.length })}
              </span>
              <button
                aria-label={t("claude.queue.heldResume")}
                className="cursor-pointer rounded px-1.5 py-0.5 text-caption font-medium text-on-surface-soft transition hover:bg-on-surface/10 hover:text-on-surface"
                onClick={onResumeHeld}
                type="button"
              >
                {t("claude.queue.heldResume")}
              </button>
              <button
                aria-label={t("claude.queue.heldDiscard")}
                className="cursor-pointer rounded px-1.5 py-0.5 text-caption font-medium text-on-surface-soft transition hover:bg-on-surface/10 hover:text-on-surface"
                onClick={onDiscardHeld}
                type="button"
              >
                {t("claude.queue.heldDiscard")}
              </button>
            </div>
          </div>
        ) : null}
        <ComposerPrimitive.Input
          {...composerImeHandlers}
          placeholder={
            blocked
              ? t("claude.blockedByPendingAction")
              : disconnected
                ? t("claude.disconnected")
                : t("claude.inputPlaceholder")
          }
          disabled={inputDisabled}
          // 触屏设备：Enter 换行、卡片内显式 Send 才发送（库自带 (pointer: coarse) 检测处理）。
          // 桌面（非触屏）：由下方 onKeyDown 显式接管——库 handleKeyPress 在 external-store 下
          // isRunning 会把 Enter 丢成换行、且在 "enter" 模式把 Cmd+Enter 当发送，均不符合预期。
          unstable_insertNewlineOnTouchEnter
          className="block min-h-[2.5rem] max-h-32 sm:min-h-[4.5rem] w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1 text-sm text-on-surface placeholder:text-on-surface-muted outline-none"
          rows={1}
          onKeyDown={(e) => {
            // Record key for slash command's Enter-submit (see Action.onExecute).
            lastKeyRef.current = e.key;
            traceComposerEnterKeydown(e, {
              mobile: isMobileComposer,
              isMac,
              slash: slashOpenRef.current,
              disabled: inputDisabled,
            });
            if (e.key !== "Enter") return;
            // 先把 Enter 让给这些路径（换行/自行处理）：
            if (e.nativeEvent.isComposing) return; // IME 组字中 → 默认换行/确认
            if (slashOpenRef.current) return; // slash 菜单打开 → popover 提交高亮项
            if (inputDisabled) return; // 等待用户动作 / 断开 → 已 disabled
            // 手机形态 composer 模式（软键盘 + 输入法换行）：Enter 换行、Ctrl/Shift+Enter
            // 换行、⌘+Enter 发送（handleMobileEnter 显式插入换行并 preventDefault——输入法
            // 换行键与实体 Enter 同一 keydown，不能把无修饰 Enter 当发送）。桌面 / 平板实体
            // 键盘走下方桌面语义（Enter 发送）。
            if (isMobileComposer) {
              handleMobileEnter(e, sendComposer, (text) => composer.setText(text));
              return;
            }
            // 桌面语义（桌面 / 平板实体键盘）：显式决策。Shift+Enter / Ctrl+Enter（通用）/
            // Cmd+Enter（Mac）换行，其余 Enter 发送。
            if (
              decideDesktopEnterAction({
                shiftKey: e.shiftKey,
                ctrlKey: e.ctrlKey,
                metaKey: e.metaKey,
                isMac,
              }) === "newline"
            ) {
              // Shift+Enter / Ctrl+Enter / Cmd+Enter（Mac）一律显式插入换行并 preventDefault：
              // 不再把 Shift+Enter 交原生默认——平板接硬件键盘时用户实测该默认路径不生效
              //（库的 touch-primary 判定/系统输入层叠加会吞掉换行），显式插入两端一致。
              e.preventDefault();
              insertNewlineAtCursor(e.currentTarget, (text) => composer.setText(text));
              return;
            }
            // 桌面 plain Enter → 发送。preventDefault 阻断库/默认换行；composer.send() 只查
            // canSend，可在运行中排队发送（库 handleKeyPress 会因 isRunning && !queue 丢成换行）。
            e.preventDefault();
            sendComposer();
          }}
          onPaste={(e) => {
            // 粘贴图片直进附件（对齐 pi composer 先例 ChatSessionDetailRoute）：只拦含图片
            // 文件的 paste——preventDefault 是事件级的，纯文本/混合里的文本照常走默认。
            // 粘贴图走同一条 pick（压图/5MiB 闸/cap 4/chip 增删），无端分支。
            const items = e.clipboardData?.items;
            if (!items) return;
            const files: File[] = [];
            for (const item of items) {
              if (item.kind !== "file") continue;
              const file = item.getAsFile();
              if (file && file.type.startsWith("image/")) files.push(file);
            }
            if (files.length > 0) {
              e.preventDefault();
              attachments.pick(files);
            }
          }}
        />
        {/* 卡片底行（恒渲染）：attach + selectors + Stop/Send 互斥占同槽（ml-auto 右对齐），加 Send 不增宽。
            顺序对齐 03a 原型 irow：附件加号 → 权限 → 模型 → 深度 → send2。 */}
        <div className="flex h-9 items-center gap-2 px-2.5 pb-2 pt-0.5">
          <ComposerAttachMenu onFiles={attachments.pick} />
          <PermissionModeSelector
            currentMode={permissionMode}
            availableModes={availablePermissionModes}
          />
          <ModelSelector
            opusplanActive={opusplanActive}
            currentModel={currentModel}
            currentResolved={currentResolved}
            availableModels={availableModels}
            availableModelResolved={availableModelResolved}
            modelSwitchVersion={modelSwitchVersion}
            permissionMode={permissionMode}
          />
          <EffortSelector currentEffort={currentEffort} onSelectEffort={onSelectEffort} />
          {/* 右组（spec 4.1-3 上下文占用指示「UI 平衡偏右」）：usage + Stop/Send 同包一个
              ml-auto 容器——.send2 自身也是 margin-left:auto，若 usage 单独 ml-auto 会与它
              均分剩余空间（usage 落正中）；容器内无剩余空间，.send2 的 auto 归零。 */}
          <div className="ml-auto flex items-center gap-2">
            {/* 压缩入口（批 E parity）：claude 发 `/compact`（slash 菜单同路径）；运行中禁用。 */}
            <ContextUsageIndicator
              compactDisabled={running}
              contextUsage={contextUsage}
              onCompact={() => api.thread.append("/compact")}
            />
            <ComposerStopSend
              onCancel={onCancel}
              send={sendComposer}
              sendDisabled={hasUploadingAttachment}
              sendDisabledTitle={t("claude.composer.sendWaitingUpload")}
              showSend={showSend}
              showStop={showStop}
            />
          </div>
        </div>
        {slashItems.length > 0 ? (
          <ComposerPrimitive.TriggerPopover
            char="/"
            adapter={slash.adapter}
            className={triggerPopoverPanelClasses}
          >
            <ComposerPrimitive.TriggerPopover.Action
              formatter={plainTextFormatter}
              onExecute={(item) => {
                slash.action.onExecute?.(item);
                if (lastKeyRef.current === "Enter") {
                  api.thread.append(`/${item.id}`);
                  composer.setText("");
                }
                lastKeyRef.current = "";
              }}
            />
            <ComposerPrimitive.TriggerPopoverItems>
              {(items) =>
                items.map((item, index) => {
                  const kind = kindById.get(item.id);
                  return (
                    <TriggerPopoverItemRow
                      key={item.id}
                      item={item}
                      index={index}
                      iconName={kind === "skill" ? "skill" : "command"}
                      iconClassName={kind === "skill" ? "text-assistant/70" : "text-user/70"}
                    />
                  );
                })
              }
            </ComposerPrimitive.TriggerPopoverItems>
          </ComposerPrimitive.TriggerPopover>
        ) : null}
      </ComposerCard>
      {/* 外部工具栏已废弃：工具/按钮收回卡片内部底行（见上方）。曾用 focus + keyboardVisible
          驱动外部工具栏，iOS 26 visualViewport 瞬态误判导致 Send 不稳定，已回退到卡片内部。 */}
    </>
  );
}

// 自动重试倒计时条（§6.83：共享 `RetryCountBar`——danger tint + 标题行 + mono 次行倒计时）。
// 挂流上方（03d 编号②位置）。M8 起待发态由下方 AutoRetryBanner（同为 `RetryCountBar`）
// 承载取消/立即重试控制端点；本组件只负责错误转注入中的只读倒计时（CLI 内部 api_retry，
// 服务端无控制面）。挂载位置由调用方决定——移动在流上方、桌面同位（共享组件流顶）。
// ── AutoRetryBanner（M8 03d 取消/立即重试）──────────────────────────────────
// 自动重试待发注入条（AutoRetryBanner）已抽到 components/workbench/auto-retry-banner.tsx
// ——claude / codex 详情页共用（provider 无关）。

function RetryIndicator({ retryInfo }: { retryInfo: RetryInfo | null }) {
  const { t } = useT();
  const [countdown, setCountdown] = useState<number>(0);

  useEffect(() => {
    if (!retryInfo) {
      setCountdown(0);
      return;
    }
    const endTime = retryInfo.startTime + retryInfo.retryDelayMs;
    const tick = () => {
      const remaining = Math.max(0, endTime - Date.now());
      setCountdown(Math.ceil(remaining / 1000));
      if (remaining <= 0) setCountdown(0);
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [retryInfo]);

  if (!retryInfo || countdown <= 0) return null;

  const errorText =
    retryInfo.error ?? (retryInfo.errorStatus ? `HTTP ${retryInfo.errorStatus}` : "error");
  const mmss = `${String(Math.floor(countdown / 60)).padStart(2, "0")}:${String(countdown % 60).padStart(2, "0")}`;
  return (
    <div className="shrink-0 px-4 pt-1.5 sm:px-5">
      <RetryCountBar
        meta={
          <span className="font-mono">
            {t("session.autoRetry.countSchedule", {
              time: mmss,
              attempt: retryInfo.attempt,
              max: retryInfo.maxRetries,
            })}
          </span>
        }
        title={t("claude.retry.countTitle", { error: errorText })}
      />
    </div>
  );
}

// successful compaction is recorded permanently by CompactBlock in the message
// stream; this banner now surfaces only compact failures.
function CompactIndicator() {
  // All compact feedback now renders inline in the message stream:
  // CompactProgress (in flight) and CompactAbortBanner (aborted, persistent).
  // This composer-anchored banner is intentionally a no-op; abort feedback lives
  // in the stream so it persists across reconnect/replay identically.
  return null;
}
