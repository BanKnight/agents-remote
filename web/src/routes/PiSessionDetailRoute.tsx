import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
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
  const { runtime, connected, loading, streamError, onCancel } = usePiAgentSession(
    projectName,
    sessionId,
    {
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
    },
  );

  useComposerKeyboardAvoidance();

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
                <ComposerPrimitive.Root>
                  <ComposerWithInterruptPi
                    connected={connected}
                    onCancel={onCancel}
                    sessionId={sessionId}
                    attachments={composerAttachments}
                  />
                </ComposerPrimitive.Root>
              </div>
            </div>
          </ThreadPrimitive.Root>
        </div>
      </AssistantRuntimeProvider>
    </ClaudeBridgeContext.Provider>
  );
}

/**
 * Pi composer：卡片结构镜像 codex composer（Enter 策略 / Stop-Send 互斥 / 键盘避让 /
 * 附件 chips 全部复用）。M1 无配置选择器（模型/thinking 在 M2）——底部行只留附件加号 +
 * 右组发送/停止，不用占位伪造能力。
 */
function ComposerWithInterruptPi({
  connected,
  onCancel,
  sessionId,
  attachments,
}: {
  connected: boolean;
  onCancel?: () => void;
  sessionId: string;
  attachments: ReturnType<typeof useComposerAttachments>;
}) {
  const { t } = useT();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const isEmpty = useAuiState((s) => s.composer.isEmpty);
  const aui = useAui();
  const composer = aui.composer;
  const { isMac, isMobileComposer } = useComposerEnterPolicy();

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
        <ComposerAttachMenu onFiles={attachments.pick} />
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
    </ComposerCard>
  );
}
