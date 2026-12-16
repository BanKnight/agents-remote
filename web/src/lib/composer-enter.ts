import { useState } from "react";
import type { KeyboardEvent } from "react";

// 是否走「移动 composer 模式」（Enter 换行；发送按钮显隐已两端统一，不再由本判定驱动）。
// 判定 = 触屏设备，**与宽度无关**：平板横屏（宽屏）接硬件键盘后曾落到桌面语义
//（Enter 发送），用户无法换行——触屏平板无论宽窄统一按移动语义（Enter 换行，发送走
// 卡片内 Send 按钮 / ⌘·Ctrl+Enter）。不裸用 `pointer: coarse`：远程桌面等环境有误报
// coarse 的先例（见 2026-10-14 判定），以 `maxTouchPoints > 0` 作第二条件排除误报桌面；
// `any-pointer: coarse` 覆盖接触控板后 `pointer` 可能翻成 fine 的平板。
export function isMobileComposerMode(opts: {
  coarse: boolean;
  anyCoarse: boolean;
  maxTouchPoints: number;
}): boolean {
  return opts.maxTouchPoints > 0 && (opts.coarse || opts.anyCoarse);
}

// 触屏 composer 的 Enter 决策：⌘/Ctrl+Enter 发送（硬件键盘可用），其余（含 Shift+Enter）
// 一律换行——触屏设备上「Enter = 换行」是既有移动语义，接键盘后不得被桌面语义顶掉。
export function decideTouchEnterAction(opts: {
  metaKey: boolean;
  ctrlKey: boolean;
}): "send" | "newline" {
  return opts.metaKey || opts.ctrlKey ? "send" : "newline";
}

// 桌面端（非触屏）Enter 键的换行/发送决策。触屏路径由 assistant-ui 的
// unstable_insertNewlineOnTouchEnter 处理，不经过这里。
// 规则：Shift+Enter 换行（通用）；Mac 上 Cmd+Enter 也换行；其余 Enter 发送。
export type DesktopEnterAction = "send" | "newline";

export function decideDesktopEnterAction(opts: {
  shiftKey: boolean;
  metaKey: boolean;
  isMac: boolean;
}): DesktopEnterAction {
  if (opts.shiftKey) return "newline";
  if (opts.isMac && opts.metaKey) return "newline";
  return "send";
}

// 在 textarea 光标处插入换行（桌面 Cmd+Enter 换行用）。execCommand insertText 触发原生
// input 事件 → 库 onChange → setText，浏览器自动维护光标与撤销栈（受控组件下手动 setText
// 复位光标不可靠）。composer.setText 仅作 execCommand 不可用时的回退。
export function insertNewlineAtCursor(
  ta: HTMLTextAreaElement,
  setText: (text: string) => void,
): void {
  ta.focus();
  if (document.execCommand("insertText", false, "\n")) return;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? start;
  setText(`${ta.value.slice(0, start)}\n${ta.value.slice(end)}`);
  requestAnimationFrame(() => {
    ta.selectionStart = ta.selectionEnd = start + 1;
  });
}

// 触屏 composer 的 Enter 动作（四个 route 的 onKeyDown 共用）：⌘/Ctrl+Enter 发送，其余插入
// 换行。必须显式插入并 preventDefault——硬件键盘/触控板接入时 assistant-ui 的
// touch-primary 判定（`(pointer: coarse) and (not (any-pointer: fine))`）可能翻为 false，
// 库会把裸 Enter 当提交，unstable_insertNewlineOnTouchEnter 不再兜底。
// preventDefault 也让库的 handleKeyPress 被 composeEventHandlers 跳过（不重复发送）。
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

/**
 * 移动 composer 模式 + 平台判定的 mount 时一次性快照（三 adapter composer 单源，此前
 * ClaudeSessionDetailRoute/ChatSessionDetailRoute(Pi)/AcpSessionDetailRoute 各自 useState
 * 四连逐字重复）。isMobileComposer 仅驱动 Enter 键行为分族（触屏 Enter 换行 / 桌面
 * Enter 发送）；发送按钮显隐已两端统一（hasInput && !inputDisabled），不再由它驱动。
 * isMac 供桌面 Enter 键分支（Cmd+Enter 换行）。
 */
export function useComposerEnterPolicy(): { isMac: boolean; isMobileComposer: boolean } {
  const [isMobileComposer] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return isMobileComposerMode({
      coarse: window.matchMedia("(pointer: coarse)").matches,
      anyCoarse: window.matchMedia("(any-pointer: coarse)").matches,
      maxTouchPoints: window.navigator.maxTouchPoints ?? 0,
    });
  });
  // 平台判定（桌面 Enter 键分支用）：Mac 上 Cmd+Enter 换行、其余平台无此修饰键语义。mount 时一次性判定。
  const [isMac] = useState(
    () =>
      typeof navigator !== "undefined" &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent),
  );
  return { isMac, isMobileComposer };
}
