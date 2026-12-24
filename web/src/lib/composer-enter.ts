import { useEffect, useState } from "react";
import type { KeyboardEvent } from "react";

// 「移动 composer 模式」的宽窄分界（px），与项目桌面断点（lg = 1024）对齐。
export const COMPOSER_DESKTOP_MIN_WIDTH_PX = 1024;

// 是否走「移动 composer 模式」（窄屏：Enter 换行；发送走卡片内 Send 按钮 / ⌘+Enter）。
// 判定 = 视口是否窄屏（< COMPOSER_DESKTOP_MIN_WIDTH_PX），**不看触屏能力**：Enter 发送、
// Shift/Ctrl/⌘+Enter 换行都是键盘快捷键语义，按布局宽度（可用空间）分档，不按设备——
// 平板宽屏态与桌面宽屏统一桌面语义。宽度维度曾因「平板接硬件键盘不能换行」被删
// （2026-12-16），但删后宽屏触屏的 Enter 发送也一并消失——换行现已改为显式插入（不依赖
// 原生默认路径），宽度分档不再有副作用。
export function isMobileComposerMode(opts: { wide: boolean }): boolean {
  return !opts.wide;
}

// 窄屏 composer 的 Enter 决策：Enter / Shift+Enter / Ctrl+Enter 换行（Ctrl 作为换行
// 修饰键所有设备生效）；⌘(Meta)+Enter 发送（硬件键盘可用）。
export function decideTouchEnterAction(opts: {
  metaKey: boolean;
  ctrlKey: boolean;
}): "send" | "newline" {
  if (opts.ctrlKey) return "newline";
  return opts.metaKey ? "send" : "newline";
}

// 桌面语义（非触屏 / 宽屏触屏）Enter 键的换行/发送决策。
// 规则：Shift+Enter / Ctrl+Enter（所有设备）换行；Mac 上 Cmd+Enter 也换行；其余 Enter 发送。
export type DesktopEnterAction = "send" | "newline";

export function decideDesktopEnterAction(opts: {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  isMac: boolean;
}): DesktopEnterAction {
  if (opts.shiftKey || opts.ctrlKey) return "newline";
  if (opts.isMac && opts.metaKey) return "newline";
  return "send";
}

// 在 textarea 光标处插入换行（桌面 / 宽屏触屏的 Shift·Ctrl·Cmd+Enter 换行用）。execCommand
// insertText 触发原生 input 事件 → 库 onChange → setText，浏览器自动维护光标与撤销栈（受控
// 组件下手动 setText 复位光标不可靠）。composer.setText 仅作 execCommand 不可用时的回退。
// 自动滚动：execCommand 插入换行不像原生 Enter 那样把光标滚进视口（Chromium 实测
// scrollTop 不动）——原本视图贴底或光标在最后一行时手动滚到底，保持「行尾回车看到新行」。
export function insertNewlineAtCursor(
  ta: HTMLTextAreaElement,
  setText: (text: string) => void,
): void {
  ta.focus();
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? start;
  const wasAtBottom = ta.scrollTop + ta.clientHeight >= ta.scrollHeight - 1;
  const caretOnLastLine = !ta.value.includes("\n", end);
  const scrollToBottom = wasAtBottom || caretOnLastLine;
  if (document.execCommand("insertText", false, "\n")) {
    if (scrollToBottom) ta.scrollTop = ta.scrollHeight;
    return;
  }
  setText(`${ta.value.slice(0, start)}\n${ta.value.slice(end)}`);
  requestAnimationFrame(() => {
    ta.selectionStart = ta.selectionEnd = start + 1;
    if (scrollToBottom) ta.scrollTop = ta.scrollHeight;
  });
}

// 窄屏 composer 的 Enter 动作（四个 route 的 onKeyDown 共用）：Ctrl/Shift+Enter 换行，
// 其余按 decideTouchEnterAction（⌘+Enter 发送 / Enter 换行）。必须显式插入并 preventDefault
// ——硬件键盘/触控板接入时 assistant-ui 的 touch-primary 判定（`(pointer: coarse) and (not
// (any-pointer: fine))`）可能翻为 false，库会把裸 Enter 当提交，
// unstable_insertNewlineOnTouchEnter 不再兜底。preventDefault 也让库的 handleKeyPress 被
// composeEventHandlers 跳过（不重复发送）。
export function handleTouchEnter(
  event: KeyboardEvent<HTMLTextAreaElement>,
  send: () => void,
  setText: (text: string) => void,
): void {
  event.preventDefault();
  if (decideTouchEnterAction(event) === "send") {
    send();
    return;
  }
  insertNewlineAtCursor(event.currentTarget, setText);
}

const COMPOSER_POLICY_MEDIA_QUERY = `(min-width: ${COMPOSER_DESKTOP_MIN_WIDTH_PX}px)`;

function readIsMobileComposer(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return isMobileComposerMode({ wide: window.matchMedia(COMPOSER_POLICY_MEDIA_QUERY).matches });
}

/**
 * 移动 composer 模式 + 平台判定（三 adapter composer 单源，此前
 * ClaudeSessionDetailRoute/ChatSessionDetailRoute(Pi)/AcpSessionDetailRoute 各自 useState
 * 四连逐字重复）。isMobileComposer 仅驱动 Enter 键行为分族（窄屏 Enter 换行 / 宽屏 Enter
 * 发送）；发送按钮显隐已两端统一（hasInput && !inputDisabled），不再由它驱动。
 * isMac 供桌面 Enter 键分支（Cmd+Enter 换行）。
 * isMobileComposer 响应式：宽度随旋转/窗口缩放变化——订阅 media query change 重算
 * （此前 mount 快照会让 iPad 竖屏→横屏后 Enter 语义滞后）。
 */
export function useComposerEnterPolicy(): { isMac: boolean; isMobileComposer: boolean } {
  const [isMobileComposer, setIsMobileComposer] = useState(readIsMobileComposer);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia(COMPOSER_POLICY_MEDIA_QUERY);
    const update = () => setIsMobileComposer(readIsMobileComposer());
    mql.addEventListener?.("change", update);
    update();
    return () => {
      mql.removeEventListener?.("change", update);
    };
  }, []);
  // 平台判定（桌面 Enter 键分支用）：Mac 上 Cmd+Enter 换行、其余平台无此修饰键语义。mount 时一次性判定。
  const [isMac] = useState(
    () =>
      typeof navigator !== "undefined" &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent),
  );
  return { isMac, isMobileComposer };
}
