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
import type { PiRpcModelInfo, PiRpcSlashCommand } from "@agents-remote/shared";
import { useT } from "../i18n";
import { useComposerKeyboardAvoidance } from "../lib/use-composer-keyboard-avoidance";
import { useComposerDraft } from "../lib/composer-draft";
import {
  decideDesktopEnterAction,
  handleTouchEnter,
  insertNewlineAtCursor,
  useComposerEnterPolicy,
} from "../lib/composer-enter";
import { composerImeHandlers } from "../lib/composer-ime-watch";
import { ComposerStopSend } from "../components/ui/composer-actions";
import {
  AttachmentChipRow,
  ComposerAttachMenu,
  useComposerAttachments,
} from "../components/ui/composer-attach";
import { usePiAgentSession } from "./pi-agent-adapter";
import { VirtualizedThreadContent } from "./ClaudeSessionDetailRoute";
import { ClaudeBridgeContext } from "./claude-adapter";
import { ComposerCard, shellSurfaceClasses } from "../components/shell/shell-primitives";
import {
  plainTextFormatter,
  triggerPopoverPanelClasses,
  TriggerPopoverItemRow,
  useTriggerPopoverActiveRef,
} from "../components/ui/composer-trigger";
import { ConfigSelector } from "../components/ui/composer-controls";
import { PiUiRequestDialog } from "../components/pi/pi-ui-request";

/** slash 弹层的「Enter 提交」时间窗（keydown Enter → onExecute 是同一事件循环内同步的，
 *  400ms 只用于排除残留状态；超窗视作鼠标点项 = 仅回填不发送）。 */
const SLASH_ENTER_COMMIT_MS = 400;
/** pi notify（fire-and-forget 通知，如 `/llama` 的 RPC 不可用提示）的横幅驻留时长。 */
const NOTICE_VISIBLE_MS = 8_000;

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
  const {
    runtime,
    connected,
    loading,
    streamError,
    state,
    models,
    thinkingLevels,
    thinkingCurrent,
    commands,
    title,
    notice,
    statusLine,
    uiRequests,
    editorText,
    clearEditorText,
    respondUi,
    onCancel,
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
        <div
          className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${shellSurfaceClasses.runtimeBody}`}
        >
          {streamError ? (
            // 流错误条（code review P1③）：错误帧此前只进 adapter state 零消费，失败静默。
            // 非终态（重连 session_init 会清）→ 细横幅不挡操作；message 为第一手错误信息。
            <div
              className="shrink-0 border-b border-error/20 bg-error/10 px-4 py-1.5 text-center text-caption text-error"
              role="alert"
            >
              {streamError}
            </div>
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
          {statusLine ? (
            // 扩展 setStatus（如 rewind 的进度提示）：细状态行，随下一次 setStatus 或
            // 重连重置消失（pi 不提供显式清除通道时由 text 为空置 null）。
            <div
              className="shrink-0 truncate border-b border-on-surface/10 px-4 py-1 text-center text-caption text-on-surface-muted"
              data-pi-status={statusLine.key}
              role="status"
              title={statusLine.text ?? statusLine.key}
            >
              {statusLine.text ?? statusLine.key}
            </div>
          ) : null}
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
                style={{ transform: "translateY(calc(-1 * var(--composer-keyboard-offset, 0px)))" }}
              >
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
          if (e.key !== "Enter") return;
          if (e.nativeEvent.isComposing) return;
          if (slashOpenRef.current) {
            // slash 菜单打开 → popover 提交高亮项；置位供 Action.onExecute 判「Enter 提交」
            slashEnterAtRef.current = performance.now();
            return;
          }
          if (inputDisabled) return;
          if (isMobileComposer) {
            handleTouchEnter(e, sendComposer, (text) => composer.setText(text));
            return;
          }
          if (
            decideDesktopEnterAction({ shiftKey: e.shiftKey, metaKey: e.metaKey, isMac }) ===
            "newline"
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
