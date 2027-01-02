import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  ThreadPrimitive,
  unstable_useSlashCommandAdapter,
  useAui,
  useAuiState,
  type Unstable_SlashCommand,
} from "@assistant-ui/react";
import type { PiAgentSessionStats, PiRpcModelInfo, PiRpcSlashCommand } from "@agents-remote/shared";
import { Button } from "glisse";
import { useT } from "../i18n";
import { useComposerKeyboardAvoidance } from "../lib/use-composer-keyboard-avoidance";
import { useComposerDraft } from "../lib/composer-draft";
import {
  decideDesktopEnterAction,
  handleMobileEnter,
  insertNewlineAtCursor,
  traceComposerEnterKeydown,
  useComposerEnterPolicy,
} from "../lib/composer-enter";
import { composerImeHandlers } from "../lib/composer-ime-watch";
import { ComposerStopSend } from "../components/ui/composer-actions";
import {
  AttachmentChipRow,
  ComposerAttachMenu,
  useComposerAttachments,
} from "../components/ui/composer-attach";
import { piStatsToContextUsage, usePiAgentSession } from "./pi-agent-adapter";
import type { PiQueueState } from "./pi-agent-adapter";
import { classifyPiError, PI_ERROR_COPY } from "./pi-error";
import { VirtualizedThreadContent } from "./ClaudeSessionDetailRoute";
import { ClaudeBridgeContext } from "./claude-adapter";
import {
  ComposerCard,
  MOBILE_NAV_OVERLAY_CONSUMED,
  MOBILE_NAV_OVERLAY_GAP,
  shellSurfaceClasses,
} from "../components/shell/shell-primitives";
import {
  plainTextFormatter,
  triggerPopoverPanelClasses,
  TriggerPopoverItemRow,
  useTriggerPopoverActiveRef,
} from "../components/ui/composer-trigger";
import { ConfigSelector, ContextUsageIndicator } from "../components/ui/composer-controls";
import { ShellIcon } from "../components/shell/icons";
import { RetryCountBar } from "../components/workbench/retry-count-bar";
import { PiUiRequestDialog } from "../components/pi/pi-ui-request";
import {
  CheckpointRollbackDialog,
  CheckpointUIContext,
  type CheckpointTarget,
} from "../components/claude/checkpoint-rollback";
import { useSessionCheckpoints } from "../hooks/session-checkpoints";

/** slash 弹层的「Enter 提交」时间窗（keydown Enter → onExecute 是同一事件循环内同步的，
 *  400ms 只用于排除残留状态；超窗视作鼠标点项 = 仅回填不发送）。 */
const SLASH_ENTER_COMMIT_MS = 400;
/** pi notify（fire-and-forget 通知，如 `/llama` 的 RPC 不可用提示）的横幅驻留时长。 */
const NOTICE_VISIBLE_MS = 8_000;

/** 会话错误条（批次 12.3）：分类标题 + 原始错误 + 处置建议 + 动作。上下文类只给
 *  「压缩上下文」（主操作），其余给「重试」（主操作，重发最后一条用户 prompt）。
 *  窄屏动作列落到正文下方（外层 flex-col sm:flex-row）；role="alert" 只包文本块。 */
function PiErrorBanner({
  message,
  canRetry,
  compactionRunning,
  onRetry,
  onCompact,
}: {
  message: string;
  canRetry: boolean;
  compactionRunning: boolean;
  onRetry: () => void;
  onCompact: () => void;
}) {
  const { t } = useT();
  const kind = useMemo(() => classifyPiError(message), [message]);
  const copy = PI_ERROR_COPY[kind];
  const showRetry = canRetry && !compactionRunning && kind !== "context";
  return (
    <div className="shrink-0 border-b border-error/20 bg-error/5 px-4 py-2" data-pi-error={kind}>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2 text-footnote" role="alert">
          <ShellIcon className="mt-0.5 size-4 shrink-0 text-error-text" name="warning-triangle" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-error-text">{t(copy.title)}</div>
            <div className="max-h-24 break-words overflow-y-auto text-on-surface-soft">
              {message}
            </div>
            <div className="mt-0.5 text-on-surface-soft">{t(copy.hint)}</div>
          </div>
        </div>
        {kind === "context" || showRetry ? (
          <div className="flex shrink-0 items-center gap-1.5 sm:pt-0.5">
            {kind === "context" ? (
              <Button
                className="touch:min-h-11"
                disabled={compactionRunning}
                loading={compactionRunning}
                onClick={onCompact}
                size="md"
                tint="var(--primary)"
                type="button"
                variant="filled"
              >
                {t("pi.error.compact")}
              </Button>
            ) : null}
            {showRetry ? (
              <Button
                className="touch:min-h-11"
                onClick={onRetry}
                size="md"
                tint="var(--primary)"
                type="button"
                variant="filled"
              >
                {t("pi.error.retry")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** 压缩成功恢复条：上下文超限错误被「压缩上下文」修复后，错误条转为中性提示条并保留
 *  重试入口（直接清错会丢重试按钮）。 */
function PiCompactedBanner({ canRetry, onRetry }: { canRetry: boolean; onRetry: () => void }) {
  const { t } = useT();
  return (
    <div
      className="shrink-0 border-b border-on-surface/10 bg-surface-raised/70 px-4 py-2"
      data-pi-compacted="true"
    >
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-1.5 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-2 text-footnote" role="status">
          <ShellIcon className="mt-0.5 size-4 shrink-0 text-success-text" name="check" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-on-surface">{t("pi.error.compacted.title")}</div>
            <div className="text-on-surface-soft">{t("pi.error.compacted.hint")}</div>
          </div>
        </div>
        {canRetry ? (
          <Button
            className="touch:min-h-11"
            onClick={onRetry}
            size="md"
            tint="var(--primary)"
            type="button"
            variant="filled"
          >
            {t("pi.error.retry")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Pi 会话 detail 主体（RPC 直连，workbench 面板 embedded 形态）。数据源
 * `/api/projects/:p/agent-sessions/:id/pi-agent-stream`（pi_event 帧 → usePiAgentSession，
 * 消息层复用全局聊天页 pi 的同一条 applyPiFrame 管道）；渲染链复用
 * `VirtualizedThreadContent`；composer 以 CodexChatPanel 为模板（M1 = 文本 + 附件 + 中断，
 * 模型/thinking/斜杠命令在 M2、扩展 UI 审批卡在 M3）。
 *
 * 审批/扩展交互：pi 无 claude 式 control_request，审批走扩展 UI（pi-kit permissions）。
 * 本组件只提供最小 ClaudeBridge（respond/cancel no-op——tool card 不出金框按钮，真实
 * 审批面是 M3 的扩展 UI 对话框），其余 claude 专属成员 no-op。
 * 调用方须 `flex min-h-0 flex-1 flex-col overflow-hidden`（workbench AgentPanelRouter）。
 */
export function PiChatPanel({
  projectName,
  sessionId,
}: {
  projectName: string;
  sessionId: string;
}) {
  const composerAttachments = useComposerAttachments({ projectName });
  const queryClient = useQueryClient();
  const { t } = useT();
  const {
    runtime,
    connected,
    loading,
    streamError,
    compactionRecovered,
    state,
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
  } = usePiAgentSession(projectName, sessionId, {
    takePendingAttachments: composerAttachments.takeSnapshot,
    clearPendingAttachments: composerAttachments.clear,
    // 双模式多端跟随：会话被其它端切成 terminal → 失效 detail，AgentPanelRouter 重读
    // mode 换渲染终端面板（本端 PiPanel 随之分流撤下）。
    onModeConflict: () => {
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: ["projects", projectName, "agent-sessions", sessionId],
      });
    },
  });

  useComposerKeyboardAvoidance();

  // pi notify 是无清除通道的 fire-and-forget 帧（adapter 只在重连 reset 清）：横幅
  // 自动驻留 8s 后隐藏，避免常驻占位。隐藏记录按 adapter 自增的 `seq` 比较——同文案的
  // 新通知仍然重弹（按文案比较会吞掉后一条，design review P2）。
  const [hiddenNoticeSeq, setHiddenNoticeSeq] = useState<number | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setHiddenNoticeSeq(notice.seq), NOTICE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // 扩展 setTitle（如 pi-kit rewind 改会话名）→ 服务端已 renameAgentSession，这里让
  // detail 查询失效，workbench 面板标题随之更新。
  useEffect(() => {
    if (!title) return;
    void queryClient.invalidateQueries({
      exact: true,
      queryKey: ["projects", projectName, "agent-sessions", sessionId],
    });
  }, [title, queryClient, projectName, sessionId]);

  // 本次挂载后曾连上过（VirtualizedThreadContent 离线条的防伪状态门）。
  const everConnectedRef = useRef(false);
  if (connected) everConnectedRef.current = true;

  // Turn checkpoint 浮层（claude 同款接线）：目标 state + 会话级单订阅的列表经 context
  // 下发给消息级入口按钮（frontend-notes §3；pi 的锚 = user 气泡的 entryId，经
  // pi_user_entry 帧挂进 metadata.custom.sourceUuids，匹配逻辑零改动）。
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

  // tool card → ClaudeBridgeContext 的唯一可达面；pi 语义下无审批中心（M3 走扩展 UI），
  // 给 no-op 而非伪造。
  const bridge = useRef({
    projectName,
    sessionId,
    respondToControlRequest: () => {},
    cancelControlRequest: () => {},
    sendToolResult: () => {},
    sendMessage: () => {},
    switchModel: () => {},
    switchPermissionMode: () => {},
    switchEffort: () => {},
    onCompact: null,
  }).current;

  return (
    <ClaudeBridgeContext.Provider value={bridge}>
      <AssistantRuntimeProvider runtime={runtime}>
        <CheckpointUIContext.Provider value={checkpointUI}>
          <div
            className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${shellSurfaceClasses.runtimeBody}`}
          >
            {/* 顶部非滚动条带（错误横幅 / 压缩恢复 / notice / statusLines / compaction）：
                穿透页导航行（+ 置顶条）浮层下让到行底（empty:hidden = 全条件为假时不占位、
                不留边距）；让位只发生一次（GAP 在容器外，margin 让位区露 runtimeBody 根面；
                CONSUMED 归零变量 → 下游 ThreadPrimitive / VirtualizedThreadContent 不再叠让位）。 */}
            <div
              className={`shrink-0 empty:hidden ${MOBILE_NAV_OVERLAY_GAP} ${MOBILE_NAV_OVERLAY_CONSUMED}`}
            >
              {streamError ? (
                // 会话错误条（批次 12.3 错误分类）：按错误文本分流标题/建议 + 处置动作
                // （上下文超限 → 压缩；有上一条 prompt 且空闲 → 手动重试）。原始 message
                // 保留（第一手错误信息），非终态（重连 session_init / 新 prompt 会清）。
                <PiErrorBanner
                  canRetry={canRetry}
                  compactionRunning={compaction !== null}
                  message={streamError}
                  onCompact={compact}
                  onRetry={manualRetry}
                />
              ) : compactionRecovered ? (
                <PiCompactedBanner canRetry={canRetry} onRetry={manualRetry} />
              ) : null}
              {notice && hiddenNoticeSeq !== notice.seq ? (
                // pi notify 横幅（design review P1）：extension 命令在 RPC 下可能只发 notice
                // （如 `/llama` 的交互模式提示）；此前 adapter 有状态而 UI 零消费，点菜单项后
                // 完全无回声。消息是 pi 原文（不翻译）。
                <div
                  className="shrink-0 border-b border-on-surface/10 bg-surface-raised/70 px-4 py-1.5 text-center text-caption text-on-surface-soft"
                  role="status"
                  data-pi-notice="true"
                >
                  {notice.message}
                </div>
              ) : null}
              {Object.entries(statusLines).map(([key, text]) => (
                // 扩展 setStatus（如 rewind 进度、pi-keeper 模式、background-bash 后台计数）：
                // 按 statusKey 分行的细状态行，多扩展并存互不覆盖；setStatus(key, undefined)
                // 或重连重置清除。
                <div
                  key={key}
                  className="shrink-0 truncate border-b border-on-surface/10 px-4 py-1 text-center text-caption text-on-surface-muted"
                  data-pi-status={key}
                  role="status"
                  title={text || key}
                >
                  {text || key}
                </div>
              ))}
              {compaction ? (
                // 压缩运行态 = 纯状态（不可中止、无动作）：走既有顶部细状态条通道，与
                // notice/statusLines 同形态；不再在 composer 上方叠第二张浮动卡（design
                // review P2-1）。reason 是机器枚举，不直接露给用户（P2-3）。
                <div
                  className="shrink-0 truncate border-b border-on-surface/10 px-4 py-1 text-center text-caption text-on-surface-muted"
                  data-pi-compaction={compaction.reason}
                  role="status"
                >
                  {t("pi.compaction.running")}
                </div>
              ) : null}
            </div>
            <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              <VirtualizedThreadContent
                loading={loading}
                projectName={projectName}
                retryInfo={null}
                sessionId={sessionId}
                offlineCap={!connected}
                everConnected={everConnectedRef.current}
              />
              <div
                data-composer-float
                className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 pb-[max(var(--shell-floating-bottom-inset),calc(var(--shell-mobile-bottom-nav-space,0px)+0.25rem))] lg:static lg:z-auto lg:px-4 lg:py-2.5 lg:pb-2.5"
              >
                <div
                  className="pointer-events-auto mx-auto w-full max-w-2xl transition-transform duration-200 ease-out lg:transition-none"
                  style={{
                    transform: "translateY(calc(-1 * var(--composer-keyboard-offset, 0px)))",
                  }}
                >
                  {retry ? (
                    // 自动重试（auto_retry_start → end）：共享 `RetryCountBar`（与 claude/codex
                    // 的 AutoRetryBanner 同一设计语言——重试源于上游错误，用 danger tint 而非
                    // 「健康运行」的绿点）。Pi 无倒计时，次行只放次数与原始错误。
                    <RetryCountBar
                      actions={
                        <Button
                          className="touch:min-h-11"
                          onClick={abortRetry}
                          size="sm"
                          type="button"
                          variant="glass"
                        >
                          {t("pi.retry.abort")}
                        </Button>
                      }
                      className="mb-1.5"
                      data-pi-retry="true"
                      meta={
                        retry.maxAttempts > 0 || retry.errorMessage ? (
                          <>
                            {retry.maxAttempts > 0 ? (
                              <span className="font-mono">
                                {t("pi.retry.attempt", {
                                  attempt: retry.attempt,
                                  maxAttempts: retry.maxAttempts,
                                })}
                              </span>
                            ) : null}
                            {retry.errorMessage ? (
                              <span className="min-w-0 flex-1 truncate" title={retry.errorMessage}>
                                {retry.errorMessage}
                              </span>
                            ) : null}
                          </>
                        ) : undefined
                      }
                      title={t("pi.retry.title")}
                    />
                  ) : null}
                  {/* TriggerPopoverRoot：slash（pi get_commands 目录）补全弹层的根上下文
                    （claude/codex composer 同款包裹层级）。 */}
                  <ComposerPrimitive.TriggerPopoverRoot>
                    <ComposerPrimitive.Root>
                      <ComposerWithInterruptPi
                        connected={connected}
                        onCancel={onCancel}
                        sessionId={sessionId}
                        attachments={composerAttachments}
                        state={state}
                        models={models}
                        thinkingLevels={thinkingLevels}
                        thinkingCurrent={thinkingCurrent}
                        commands={commands}
                        stats={stats}
                        queue={queue}
                        compacting={compaction !== null}
                        onClearQueue={clearQueue}
                        onCompact={compact}
                        editorText={editorText}
                        onSetModel={setModel}
                        onSetThinking={setThinking}
                        clearEditorText={clearEditorText}
                      />
                    </ComposerPrimitive.Root>
                  </ComposerPrimitive.TriggerPopoverRoot>
                </div>
              </div>
            </ThreadPrimitive.Root>
            {/* 阻塞型扩展 UI（select/confirm/input/editor）→ glisse Dialog（M3 审批卡）。 */}
            <PiUiRequestDialog onRespond={respondUi} requests={uiRequests} />
          </div>
        </CheckpointUIContext.Provider>
        <CheckpointRollbackDialog
          target={checkpointTarget}
          onClose={() => setCheckpointTarget(null)}
          projectName={projectName}
          sessionId={sessionId}
        />
      </AssistantRuntimeProvider>
    </ClaudeBridgeContext.Provider>
  );
}

/**
 * Pi composer：卡片结构镜像 codex composer（Enter 策略 / Stop-Send 互斥 / 键盘避让 /
 * 附件 chips 全部复用）。底部行 = 附件加号 + 模型/思考深度选择器 + 右组发送/停止；
 * slash 弹层数据源 = `get_commands` 目录（extension / prompt / skill 三源，pi 的
 * `/rewind`、`/permissions` 等扩展命令由此可达）。目录为空 = 诚实降级不渲染（不伪造）。
 */
function ComposerWithInterruptPi({
  connected,
  onCancel,
  sessionId,
  attachments,
  state,
  models,
  thinkingLevels,
  thinkingCurrent,
  commands,
  stats,
  queue,
  compacting,
  onClearQueue,
  onCompact,
  editorText,
  onSetModel,
  onSetThinking,
  clearEditorText,
}: {
  connected: boolean;
  onCancel?: () => void;
  sessionId: string;
  attachments: ReturnType<typeof useComposerAttachments>;
  /** 最近一次 get_state 快照（当前模型/思考档的唯一回读源）。 */
  state: Record<string, unknown> | null;
  models: PiRpcModelInfo[];
  thinkingLevels: string[];
  thinkingCurrent: string | null;
  commands: PiRpcSlashCommand[];
  /** get_session_stats 快照（上下文占用环 + 轮次/费用明细）。 */
  stats: PiAgentSessionStats | null;
  /** pi 原生转向/后续队列（运行中输入排队）。 */
  queue: PiQueueState;
  /** 压缩进行中（不可中止）：压缩入口随之一并禁用，避免重复触发。 */
  compacting: boolean;
  onClearQueue: () => void;
  onCompact: () => void;
  /** set_editor_text 的一次性写入（扩展把文本回填编辑器）；消费后清空。 */
  editorText: string | null;
  onSetModel: (provider: string, modelId: string) => void;
  onSetThinking: (level: string) => void;
  clearEditorText: () => void;
}) {
  const { t } = useT();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const isEmpty = useAuiState((s) => s.composer.isEmpty);
  const aui = useAui();
  const composer = aui.composer;
  const { isMac, isMobileComposer } = useComposerEnterPolicy();

  // 扩展 set_editor_text（如 rewind 回填原 prompt）：写入 composer 后清空，一次性消费。
  useEffect(() => {
    if (editorText === null) return;
    composer.setText(editorText);
    clearEditorText();
  }, [editorText, composer, clearEditorText]);

  // slash 补全目录（claude/codex 同构）：id = 命令名（pi 端 `skill:` 前缀已含在 name），
  // 项执行 no-op——提交走 Action.onExecute 回填 `/name`。三源（extension/prompt/skill）
  // 可能同名：按 name 保留首条（pi 展开 `prompt()` 也是首匹配语义），否则重复 React key
  // + 图标源后写覆盖前写。
  const uniqueCommands = useMemo<PiRpcSlashCommand[]>(() => {
    const seen = new Set<string>();
    const out: PiRpcSlashCommand[] = [];
    for (const c of commands) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      out.push(c);
    }
    return out;
  }, [commands]);
  const slashItems = useMemo<readonly Unstable_SlashCommand[]>(
    () =>
      uniqueCommands.map((c) => ({
        id: c.name,
        description: c.description,
        execute: () => undefined,
      })),
    [uniqueCommands],
  );
  const kindById = useMemo(() => {
    const map = new Map<string, "command" | "skill">();
    for (const c of uniqueCommands) map.set(c.name, c.source === "skill" ? "skill" : "command");
    return map;
  }, [uniqueCommands]);
  // Enter 提交判定只认「弹层打开时的 Enter」这一条路径（时间窗内有效）：鼠标点项、粘贴 /
  // 草稿回填、Shift+Enter 换行、IME 上屏都不置位，残留状态不会把点项误判成「直接发送」。
  const slashEnterAtRef = useRef<number>(-Infinity);
  const slash = unstable_useSlashCommandAdapter({ commands: slashItems });
  // 弹层激活时 Enter 让位 popover（提交高亮项），不触发 composer 发送。
  const slashOpenRef = useTriggerPopoverActiveRef();

  // 当前模型（pi_state.state.model = 模型对象 {provider,id,name}）；目录为空诚实隐藏。
  const currentModel = state?.model as
    | { provider?: unknown; id?: unknown; name?: unknown }
    | undefined;
  const currentProvider =
    typeof currentModel?.provider === "string" ? currentModel.provider : undefined;
  const currentModelId = typeof currentModel?.id === "string" ? currentModel.id : undefined;
  const currentThinking =
    thinkingCurrent ?? (typeof state?.thinkingLevel === "string" ? state.thinkingLevel : null);

  // 草稿持久化（同 claude/codex composer，key 按 runtime 类型 + 会话隔离）。
  useComposerDraft(`pi:${sessionId}`);

  const disconnected = !connected;
  const inputDisabled = disconnected;
  const running = isRunning;
  const hasInput = !isEmpty;
  const hasUploadingAttachment = attachments.attachments.some((a) => a.status === "uploading");
  const attachmentCount = attachments.attachments.length;
  const showSend = hasInput && !inputDisabled;
  const showStop = running && !disconnected && !showSend && !!onCancel;

  const contextUsage = piStatsToContextUsage(stats);
  const queueItems = [...queue.steering, ...queue.followUp];
  const extraRows: Array<[string, string]> | undefined = stats
    ? [
        ...(stats.totalMessages != null
          ? [[t("pi.stats.messages"), String(stats.totalMessages)] as [string, string]]
          : []),
        ...(stats.toolCalls != null
          ? [[t("pi.stats.toolCalls"), String(stats.toolCalls)] as [string, string]]
          : []),
        ...(typeof stats.cost === "number" && stats.cost > 0
          ? [
              [t("pi.stats.cost"), t("pi.stats.costValue", { cost: stats.cost.toFixed(4) })] as [
                string,
                string,
              ],
            ]
          : []),
      ]
    : undefined;

  const sendComposer = () => {
    if (inputDisabled || hasUploadingAttachment) return;
    if (attachmentCount > 0 && isEmpty) {
      aui.thread.append(" ");
    } else {
      composer.send();
    }
  };

  return (
    <ComposerCard>
      {queueItems.length > 0 ? (
        // pi 原生队列（运行中输入走 follow_up，运行中 steer 也归到这里）：随会话状态
        // 持久，队列条只做「有几条、清除」与文本预览，不伪造可编辑操作。
        <div
          className="border-b border-on-surface/10 px-3.5 py-2"
          data-pi-queue={queueItems.length}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-semibold text-ink-2">
              {t("pi.queue.title")} · {queueItems.length}
            </span>
            <button type="button" className="btn ghost shrink-0" onClick={onClearQueue}>
              {t("pi.queue.clear")}
            </button>
          </div>
          {/* 队列可长（上限 32 条）：限高内部滚动，别把它当 composer 的撑高器。 */}
          <ul className="mt-1 max-h-24 space-y-1 overflow-y-auto">
            {queueItems.map((text, index) => (
              <li
                key={`${index}-${text}`}
                className="flex items-center gap-1.5 truncate text-footnote text-ink-2"
              >
                <span aria-hidden="true" className="dot idle" />
                <span className="min-w-0 flex-1 truncate">{text}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {attachmentCount > 0 ? (
        <AttachmentChipRow
          attachments={attachments.attachments}
          onRemove={attachments.remove}
          onRetry={attachments.retry}
          overflowCount={attachments.overflowCount}
        />
      ) : null}
      <ComposerPrimitive.Input
        {...composerImeHandlers}
        placeholder={disconnected ? t("claude.disconnected") : t("pi.inputPlaceholder")}
        disabled={inputDisabled}
        unstable_insertNewlineOnTouchEnter
        className="block min-h-[2.5rem] max-h-32 sm:min-h-[4.5rem] w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1 text-sm text-on-surface placeholder:text-on-surface-muted outline-none"
        rows={1}
        onKeyDown={(e) => {
          traceComposerEnterKeydown(e, {
            mobile: isMobileComposer,
            isMac,
            slash: slashOpenRef.current,
            disabled: inputDisabled,
          });
          if (e.key !== "Enter") return;
          if (e.nativeEvent.isComposing) return;
          if (slashOpenRef.current) {
            // slash 菜单打开 → popover 提交高亮项；置位供 Action.onExecute 判「Enter 提交」
            slashEnterAtRef.current = performance.now();
            return;
          }
          if (inputDisabled) return;
          if (isMobileComposer) {
            handleMobileEnter(e, sendComposer, (text) => composer.setText(text));
            return;
          }
          if (
            decideDesktopEnterAction({
              shiftKey: e.shiftKey,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
              isMac,
            }) === "newline"
          ) {
            e.preventDefault();
            insertNewlineAtCursor(e.currentTarget, (text) => composer.setText(text));
            return;
          }
          e.preventDefault();
          sendComposer();
        }}
        onPaste={(e) => {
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
      <div className="flex h-9 items-center gap-2 px-2.5 pb-2 pt-0.5">
        {/* 顺序对齐 claude/03a 口径：附件加号 → 模型 → 思考深度 → send。pi 无权限模式
            （审批走扩展 UI，M3），故无 perm 选择器。 */}
        <ComposerAttachMenu onFiles={attachments.pick} />
        {!disconnected ? (
          <>
            <PiModelSelector
              models={models}
              provider={currentProvider}
              modelId={currentModelId}
              onSelect={onSetModel}
            />
            <PiThinkingSelector
              levels={thinkingLevels}
              current={currentThinking}
              onSelect={onSetThinking}
            />
          </>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <ContextUsageIndicator
            compactDisabled={running || disconnected || compacting}
            contextUsage={contextUsage}
            extraRows={extraRows}
            onCompact={onCompact}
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
      {/* slash 弹层（pi get_commands 目录）：项执行 = 回填 `/name`；Enter 提交时直接发送
          （IDE 式，非 Enter 只回填不发送）。目录为空不渲染（诚实降级）。 */}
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
              const committed =
                performance.now() - slashEnterAtRef.current <= SLASH_ENTER_COMMIT_MS;
              slashEnterAtRef.current = -Infinity;
              if (committed) {
                aui.thread.append(`/${item.id}`);
                composer.setText("");
              }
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
  );
}

/** 模型目录为空整体隐藏（不伪造能力）。菜单 value 用目录下标（provider/id 拼接在
 *  provider 自身含 `/` 时会碰撞；下标无歧义），副行仍展示 `provider/id`。 */
function PiModelSelector({
  models,
  provider,
  modelId,
  onSelect,
}: {
  models: PiRpcModelInfo[];
  provider: string | undefined;
  modelId: string | undefined;
  onSelect: (provider: string, modelId: string) => void;
}) {
  const { t } = useT();
  if (models.length === 0) return null;
  const currentIndex = models.findIndex((m) => m.provider === provider && m.id === modelId);
  const current = currentIndex >= 0 ? models[currentIndex] : undefined;
  return (
    <ConfigSelector
      accent="model"
      icon="sparkle"
      label={t("workbench.piModelLabel")}
      currentLabel={current?.name ?? modelId ?? ""}
      activeValue={currentIndex >= 0 ? String(currentIndex) : undefined}
      options={models.map((m, index) => ({
        value: String(index),
        label: m.name,
        description: `${m.provider}/${m.id}`,
      }))}
      onSelect={(value) => {
        const hit = models[Number(value)];
        if (hit) onSelect(hit.provider, hit.id);
      }}
    />
  );
}

/** 思考档目录为空整体隐藏；档位词表是 pi 原值（off/minimal/low/medium/high/xhigh）。 */
function PiThinkingSelector({
  levels,
  current,
  onSelect,
}: {
  levels: string[];
  current: string | null;
  onSelect: (level: string) => void;
}) {
  const { t } = useT();
  // 与 codex effort 同口径：目录非空即渲染（单档时选择器仍准确展示当前档，隐藏会让
  // 「当前 thinking」这个状态从 UI 消失）；空目录才是能力缺失，不伪造。
  if (levels.length === 0) return null;
  return (
    <ConfigSelector
      accent="eff"
      icon="brain"
      pillIcon="brain"
      label={t("workbench.piThinkingLabel")}
      currentLabel={current ?? ""}
      activeValue={current ?? undefined}
      options={levels.map((level) => ({ value: level, label: level }))}
      onSelect={onSelect}
    />
  );
}
