import { useState } from "react";
import type { KeyboardEvent } from "react";
import { isDiagEnabled, recordDiag } from "./diag-log";

// 手机屏短边上限（px）：手机短边 ≤ ~440（iPhone Pro Max 430、Android 常见 360–412）；
// iPad mini 竖屏短边 744 起、桌面显示器短边通常 ≥ 768（上网本 1024×600 恰在界外）。用
// screen 的短边（不随横竖屏变化）区分「手机形态」与「平板 / 桌面」，不看窗口宽度：
// - 手机（软键盘 + 输入法换行）：保持移动 composer 语义（Enter 换行、Ctrl/Shift+Enter
//   换行、⌘+Enter 发送）——浏览器拿不到按键来源，只要无修饰 Enter 被当发送，输入法的
//   换行键也会被吞，所以手机形态必须保留 Enter 换行。
// - 平板（触屏 + 实体键盘）与桌面：一律桌面语义（Enter 发送、Shift/Ctrl/⌘+Enter 换行），
//   横竖屏一致；桌面窄窗口也不退回移动语义。
export const PHONE_MAX_SHORT_EDGE_PX = 600;

export function isMobileComposerMode(opts: { screenShortEdge: number }): boolean {
  return opts.screenShortEdge < PHONE_MAX_SHORT_EDGE_PX;
}

// 手机形态 composer 的 Enter 决策：Enter / Shift+Enter / Ctrl+Enter 换行（Ctrl 作为换行
// 修饰键所有设备生效）；⌘(Meta)+Enter 发送（硬件键盘可用）。
export function decideMobileEnterAction(opts: {
  metaKey: boolean;
  ctrlKey: boolean;
}): "send" | "newline" {
  if (opts.ctrlKey) return "newline";
  return opts.metaKey ? "send" : "newline";
}

// 桌面语义（桌面 / 平板实体键盘）Enter 键的换行/发送决策。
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

// 在 textarea 光标处插入换行（桌面 / 平板实体键盘的 Shift·Ctrl·Cmd+Enter 换行用）。
// execCommand insertText 触发原生 input 事件 → 库 onChange → setText，浏览器自动维护光标
// 与撤销栈（受控组件下手动 setText 复位光标不可靠）。composer.setText 仅作 execCommand
// 不可用时的回退。
// execCommand 返回值不可尽信：某些环境（iOS / iPadOS WebKit）可能返回 true 却未实际改动
// 值——必须对照 ta.value 是否变化，没变就走 setText 回退，否则换行静默丢失。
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
  const valueBefore = ta.value;
  let execRet: boolean | null = null;
  try {
    execRet = document.execCommand("insertText", false, "\n");
  } catch {
    execRet = null;
  }
  const execChanged = ta.value !== valueBefore;
  if (execRet === true && execChanged) {
    if (isDiagEnabled()) {
      recordDiag(
        "composer",
        `nl path=exec exec=1 chg=1 len=${valueBefore.length}->${ta.value.length} scroll=${+scrollToBottom}`,
      );
    }
    if (scrollToBottom) ta.scrollTop = ta.scrollHeight;
    return;
  }
  setText(`${ta.value.slice(0, start)}\n${ta.value.slice(end)}`);
  if (isDiagEnabled()) {
    recordDiag(
      "composer",
      `nl path=fallback exec=${execRet === null ? "throw" : +execRet} chg=${+execChanged} len=${valueBefore.length}->${ta.value.length} scroll=${+scrollToBottom}`,
    );
  }
  requestAnimationFrame(() => {
    ta.selectionStart = ta.selectionEnd = start + 1;
    if (scrollToBottom) ta.scrollTop = ta.scrollHeight;
  });
}

// 诊断（临时取证）：Enter 键 keydown 的原始字段 + 分族状态，经 DiagFab 查看/上传
//（iPadOS WebKit 修饰键行为 Chromium 复现不了，§22 证据纪律：先取真机第一手数据）。
// 开关关闭时零开销；只记 Enter 或带 Ctrl/Alt 的组合，避免普通键入刷掉 24 行缓冲。
export function traceComposerEnterKeydown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  state: { mobile: boolean; isMac: boolean; slash: boolean; disabled: boolean },
): void {
  if (!isDiagEnabled()) return;
  if (event.key !== "Enter" && event.key !== "Return" && !event.ctrlKey && !event.altKey) return;
  const native = event.nativeEvent;
  recordDiag(
    "composer",
    `kd key=${event.key} code=${event.code} sk=${+event.shiftKey} ck=${+event.ctrlKey} mk=${+event.metaKey} ak=${+event.altKey} ic=${+native.isComposing} kc=${native.keyCode} morph=${state.mobile ? "phone" : "desk"} mac=${+state.isMac} slash=${+state.slash} dis=${+state.disabled}`,
  );
}

// 手机形态 composer 的 Enter 动作（四个 route 的 onKeyDown 共用）：Ctrl/Shift+Enter 换行，
// 其余按 decideMobileEnterAction（⌘+Enter 发送 / Enter 换行）。必须显式插入并 preventDefault
// ——硬件键盘/触控板接入时 assistant-ui 的 touch-primary 判定（`(pointer: coarse) and (not
// (any-pointer: fine))`）可能翻为 false，库会把裸 Enter 当提交，
// unstable_insertNewlineOnTouchEnter 不再兜底。preventDefault 也让库的 handleKeyPress 被
// composeEventHandlers 跳过（不重复发送）。
export function handleMobileEnter(
  event: KeyboardEvent<HTMLTextAreaElement>,
  send: () => void,
  setText: (text: string) => void,
): void {
  event.preventDefault();
  if (decideMobileEnterAction(event) === "send") {
    send();
    return;
  }
  insertNewlineAtCursor(event.currentTarget, setText);
}

function readIsMobileComposer(): boolean {
  if (typeof window === "undefined") return false;
  const width = window.screen?.width || window.innerWidth || 0;
  const height = window.screen?.height || window.innerHeight || 0;
  return isMobileComposerMode({ screenShortEdge: Math.min(width, height) });
}

/**
 * 移动 composer 模式 + 平台判定（三 adapter composer 单源，此前
 * ClaudeSessionDetailRoute/ChatSessionDetailRoute(Pi)/AcpSessionDetailRoute 各自 useState
 * 四连逐字重复）。isMobileComposer 仅驱动 Enter 键行为分族（手机形态 Enter 换行 / 桌面与
 * 平板实体键盘 Enter 发送）；发送按钮显隐已两端统一（hasInput && !inputDisabled），不再由
 * 它驱动。isMac 供桌面 Enter 键分支（Cmd+Enter 换行）。mount 时一次性判定（形态不随窗口
 * 尺寸变化）。
 */
export function useComposerEnterPolicy(): { isMac: boolean; isMobileComposer: boolean } {
  const [isMobileComposer] = useState(readIsMobileComposer);
  // 平台判定（桌面 Enter 键分支用）：Mac 上 Cmd+Enter 换行、其余平台无此修饰键语义。mount 时一次性判定。
  const [isMac] = useState(
    () =>
      typeof navigator !== "undefined" &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent),
  );
  return { isMac, isMobileComposer };
}
