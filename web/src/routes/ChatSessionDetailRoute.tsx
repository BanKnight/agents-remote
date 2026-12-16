import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { getChatSession } from "../api/client";
import { useT } from "../i18n";
import { useComposerKeyboardAvoidance } from "../lib/use-composer-keyboard-avoidance";
import { useSwipeBack } from "../hooks/use-swipe-back";
import { useComposerDraft } from "../lib/composer-draft";
import {
  decideDesktopEnterAction,
  handleTouchEnter,
  insertNewlineAtCursor,
  useComposerEnterPolicy,
} from "../lib/composer-enter";
import { composerImeHandlers } from "../lib/composer-ime-watch";
import { ComposerStopSend } from "../components/ui/composer-actions";
import { MobileNavBar, useHeaderCollapseIn } from "../components/shell/mobile-nav-bar";
import { ComposerCard } from "../components/shell/shell-primitives";
import { usePiSession, type PiAttachment } from "./pi-adapter";
import { VirtualizedThreadContent } from "./ClaudeSessionDetailRoute";
import type { RetryInfo } from "./claude-adapter";

/**
 * Chat 会话 detail（设计 workbench-views §3.1，Phase 4 接线）。`/chat/$id` 独立路由
 *（rootRoute 平级，同 settingsRoute 范式）——chat 不绑项目；桌面端由 workbench focus 体系
 * 在中栏打开（ChatPanelRef{kind:"chat"}），移动端「全屏聚焦态」由本页全屏渲染呈现（无底部
 * nav、无返回 header 栏之外的 chrome）。
 *
 * Route wrapper 极薄：仅 useParams 取 id，渲染
 * {@link ChatSessionDetailBody}（embedded=false 时带全屏 `<main>` + header）。嵌入式
 *（中栏 `kind:"chat"` tab）走 `ChatSessionDetailBody embedded`——跳过 `<main>`/header，
 * 直接渲染 runtime + thread + composer；hooks 全在 body 持有（route 层不调，避免 conditional
 * hooks），useComposerKeyboardAvoidance / usePiSession 不因 embedded 与否条件调用。
 */
export function ChatSessionDetailRoute() {
  const { id } = useParams({ from: "/chat/$id" });
  return <ChatSessionDetailBody id={id} />;
}

/**
 * Chat 会话 detail 主体（embedded 可选）。复用 `ClaudeChat` UI 形态
 *（`useExternalStoreRuntime` provider-agnostic）：渲染链复用 `VirtualizedThreadContent`
 *（turn 虚拟化 + sticky-bottom + ChatSkeleton），数据源 `/api/chat-sessions/:id/stream`
 *（pi 事件流 → usePiSession storeAdapter），历史走 pi SessionManager JSONL 回放。composer
 * 镜像 `ComposerWithInterrupt` 卡片结构，砍三 selector 与 slash catalog（pi 不暴露
 * model/permission/effort 运行态切换、无 slash 命令面），保留发送/中断/Stop-Send 互斥 +
 * 桌面/移动 Enter 决策 + iOS 键盘避让。沙发调用方须 `flex min-h-0 flex-1 flex-col overflow-hidden`。
 */
export function ChatSessionDetailBody({
  id,
  embedded = false,
}: {
  id: string;
  embedded?: boolean;
}) {
  const { t } = useT();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["chat-sessions", id],
    queryFn: () => getChatSession(id),
  });
  // RetryInfo 是 claude 专属（pi 无重试 UI），传 null——VirtualizedThreadContent 的
  // RetryIndicator 在 null 时 no-op。
  const retryInfo: RetryInfo | null = null;
  const {
    runtime,
    connected,
    loading,
    streamError,
    title: liveTitle,
    onCancel,
    attachments,
    addAttachments,
    removeAttachment,
  } = usePiSession(id);

  useComposerKeyboardAvoidance();

  // LLM 标题已落盘 registry 元数据——失效列表 + detail query，列表页 displayName 同步刷新。
  useEffect(() => {
    if (liveTitle) {
      void queryClient.invalidateQueries({ queryKey: ["chat-sessions"] });
    }
  }, [liveTitle, queryClient]);

  const backToList = () => void navigate({ to: "/projects", search: { mode: "chat" } });
  // live 期 chat_title 帧优先（最新）；重连/重启后从元数据 displayName 读。
  const title = liveTitle ?? data?.session.displayName ?? id;

  // iOS 边缘手势返回（design_spec §7.6）：push 页整页热区，与行内 back 同语义。
  // DOM 就绪信号用 state ref callback（frontend-notes §14）。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLElement | null>(null);
  useSwipeBack(swipeBackNode, backToList);

  // 导航玻璃浮现（design_spec §7.6 scroll edge effect）：线程滚动器滚过 8px 即出材质。
  // 委托监听（capture）覆盖 VirtualizedThreadContent 内部滚动器；embedded 时本页不渲染
  // MobileNavBar，监听空转无害（外层工作台自有同款钩子）。
  const contentRootRef = useRef<HTMLDivElement | null>(null);
  const { material: navMaterialVisible } = useHeaderCollapseIn(contentRootRef);

  const threadBody = (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" ref={contentRootRef}>
        {streamError ? (
          // pi 流错误条（批 3 接线）：原 error 帧只进 adapter state 零消费，失败静默。
          // 非终态（重连 session_init 会清）→ 细横幅不挡操作；message 为第一手错误信息。
          <div
            className="mt-[var(--shell-nav-overlay-inset,0px)] shrink-0 border-b border-error/20 bg-error/10 px-4 py-1.5 text-center text-caption text-error"
            role="alert"
          >
            {streamError}
          </div>
        ) : null}
        <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <VirtualizedThreadContent loading={loading} retryInfo={retryInfo} sessionId={id} />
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
                  sessionId={id}
                  attachments={attachments}
                  addAttachments={addAttachments}
                  removeAttachment={removeAttachment}
                />
              </ComposerPrimitive.Root>
            </div>
          </div>
        </ThreadPrimitive.Root>
      </div>
    </AssistantRuntimeProvider>
  );

  if (embedded) {
    // 中栏 `kind:"chat"` tab：无独立全屏/返回 header（tab chip 提供名字），直接嵌 thread。
    return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{threadBody}</div>;
  }

  return (
    <main
      /* 内容穿透（2026-12-10 六轮真机反馈：聊天型与项目页 L1 同语义——初始让位、滚起内容
         穿到屏顶玻璃背后）。main 不再垫 safe-area（垫了内容层就裁在 y=safe，顶带成实心
         贴片）；根层从屏顶起，导航行浮层按 --shell-nav-overlay-top 下移，线程滚动器按
         --shell-nav-overlay-inset 让位（VirtualizedThreadContent 内消费）。桌面 safe=0
         时两个变量分别退化为 0px / 导航行高，行为不变。 */
      className="relative flex h-[var(--app-viewport-height)] flex-col overflow-hidden bg-surface text-on-surface"
      ref={setSwipeBackNode}
      style={
        {
          "--shell-nav-overlay-top": "var(--shell-safe-area-top,0px)",
          "--shell-nav-overlay-inset":
            "calc(var(--shell-safe-area-top,0px) + var(--shell-nav-bar-height))",
        } as CSSProperties
      }
    >
      <MobileNavBar
        back={{ ariaLabel: t("chat.backToList"), onClick: backToList }}
        materialVisible={navMaterialVisible}
        overlay
        title={title}
      />
      {threadBody}
    </main>
  );
}

/**
 * pi composer：镜像 `ComposerWithInterrupt` 卡片结构（rounded-xl border bg-surface-raised
 * + Input + 底行 Stop/Send 互斥同槽），砍 ModelSelector/PermissionModeSelector/EffortSelector
 * 与 slash catalog（pi 不暴露这些运行态切换）。Stop/Send 互斥、桌面/移动 Enter 决策、
 * iOS 键盘避让（useComposerKeyboardAvoidance 在页层调用）全部复用 claude 同款逻辑。
 */
function ComposerWithInterruptPi({
  connected,
  onCancel,
  sessionId,
  attachments,
  addAttachments,
  removeAttachment,
}: {
  connected: boolean;
  onCancel?: () => void;
  sessionId: string;
  attachments: PiAttachment[];
  addAttachments: (files: File[]) => void;
  removeAttachment: (id: string) => void;
}) {
  const { t } = useT();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const isEmpty = useAuiState((s) => s.composer.isEmpty);
  const composer = useAui().composer;
  const { isMac, isMobileComposer } = useComposerEnterPolicy();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 草稿持久化（同 Claude composer，key 按 runtime 类型 + 会话隔离）。
  useComposerDraft(`pi:${sessionId}`);

  const disconnected = !connected;
  const inputDisabled = disconnected;
  const running = isRunning;
  const hasInput = !isEmpty;
  // 发送按钮规则两端统一（2026-10-14 真机反馈「不做两套规则，和移动端共享一套」）：此前
  // 仅移动模式显式 Send（hasInput && isMobileComposer），桌面恒无。isMobileComposer 仍驱动
  // Enter 键行为分族（下方 onKeyDown），按钮规则不再分族。
  const showSend = hasInput && !inputDisabled;
  const showStop = running && !disconnected && !showSend && !!onCancel;

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    addAttachments(Array.from(files));
  };

  return (
    <ComposerCard>
      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-2 px-3 pt-2.5">
          {attachments.map((a) => (
            <div
              key={a.id}
              className="group relative h-14 w-14 overflow-hidden rounded-input border border-on-surface/10"
            >
              <img src={a.previewUrl} alt="" className="h-full w-full object-cover" />
              <button
                type="button"
                onClick={() => removeAttachment(a.id)}
                aria-label={t("pi.attachRemove")}
                title={t("pi.attachRemove")}
                className="absolute right-0.5 top-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white transition hover:bg-black/80 cursor-pointer"
              >
                <svg aria-hidden="true" className="h-3 w-3" fill="none" viewBox="0 0 16 16">
                  <path
                    d="M4 4l8 8M12 4l-8 8"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeWidth={1.5}
                  />
                </svg>
              </button>
            </div>
          ))}
        </div>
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
          // 触屏（含平板接硬件键盘）：Enter 换行、⌘/Ctrl+Enter 发送。
          if (isMobileComposer) {
            handleTouchEnter(
              e,
              () => void composer.send(),
              (text) => composer.setText(text),
            );
            return;
          }
          if (
            decideDesktopEnterAction({ shiftKey: e.shiftKey, metaKey: e.metaKey, isMac }) ===
            "newline"
          ) {
            // Shift+Enter / Mac Cmd+Enter：显式插入换行（不依赖原生默认——平板接硬件键盘
            // 时用户实测默认路径被吞，显式插入两端一致）。
            e.preventDefault();
            insertNewlineAtCursor(e.currentTarget, (text) => composer.setText(text));
            return;
          }
          e.preventDefault();
          void composer.send();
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
            addAttachments(files);
          }
        }}
      />
      <div className="flex h-9 items-center gap-2 px-2.5 pb-2 pt-0.5">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          aria-label={t("pi.attachAria")}
          title={t("pi.attach")}
          disabled={inputDisabled}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-on-surface-muted transition hover:bg-on-surface/5 hover:text-on-surface disabled:opacity-40 cursor-pointer"
        >
          <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24">
            <path
              d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
            />
          </svg>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <ComposerStopSend
          onCancel={onCancel}
          send={() => composer.send()}
          showSend={showSend}
          showStop={showStop}
        />
      </div>
    </ComposerCard>
  );
}
