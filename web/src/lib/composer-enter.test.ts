import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import {
  decideDesktopEnterAction,
  decideTouchEnterAction,
  handleTouchEnter,
  isMobileComposerMode,
} from "./composer-enter";

test("mobile composer mode = touch device, independent of viewport width", () => {
  // 真手机：触屏 + 窄屏 → 移动模式（Enter 换行 + Send）。
  expect(isMobileComposerMode({ coarse: true, anyCoarse: true, maxTouchPoints: 5 })).toBe(true);
  // 平板横屏（宽屏）接硬件键盘：仍是触屏设备 → 移动模式（Enter 换行，曾因宽屏被判桌面而无法换行）。
  expect(isMobileComposerMode({ coarse: true, anyCoarse: true, maxTouchPoints: 5 })).toBe(true);
  // 接触控板后 pointer 可能翻成 fine，但 any-pointer 仍 coarse → 仍按触屏设备处理。
  expect(isMobileComposerMode({ coarse: false, anyCoarse: true, maxTouchPoints: 5 })).toBe(true);
  // 误报 coarse 的桌面（用户远程环境）：maxTouchPoints = 0 → 桌面模式（Enter 发送）。
  expect(isMobileComposerMode({ coarse: true, anyCoarse: true, maxTouchPoints: 0 })).toBe(false);
  // 普通桌面。
  expect(isMobileComposerMode({ coarse: false, anyCoarse: false, maxTouchPoints: 0 })).toBe(false);
});

test("touch composer: Cmd/Ctrl+Enter sends, everything else newline", () => {
  expect(decideTouchEnterAction({ metaKey: true, ctrlKey: false })).toBe("send");
  expect(decideTouchEnterAction({ metaKey: false, ctrlKey: true })).toBe("send");
  expect(decideTouchEnterAction({ metaKey: false, ctrlKey: false })).toBe("newline");
});

test("plain Enter sends on all desktop platforms", () => {
  expect(decideDesktopEnterAction({ shiftKey: false, metaKey: false, isMac: false })).toBe("send");
  expect(decideDesktopEnterAction({ shiftKey: false, metaKey: false, isMac: true })).toBe("send");
});

test("Shift+Enter inserts a newline on all desktop platforms", () => {
  expect(decideDesktopEnterAction({ shiftKey: true, metaKey: false, isMac: false })).toBe(
    "newline",
  );
  expect(decideDesktopEnterAction({ shiftKey: true, metaKey: false, isMac: true })).toBe("newline");
});

test("Cmd+Enter inserts a newline only on Mac", () => {
  expect(decideDesktopEnterAction({ shiftKey: false, metaKey: true, isMac: true })).toBe("newline");
  // 非 Mac：Meta 不是换行修饰键 → 仍发送
  expect(decideDesktopEnterAction({ shiftKey: false, metaKey: true, isMac: false })).toBe("send");
});

// handleTouchEnter：触屏 Enter 显式插入换行（不依赖库的 touch-primary 判定），⌘/Ctrl+Enter
// 才发送。JSDOM 无 execCommand → 走 setText 回退（断言回退路径被走到，与真机行为一致）。
let dom: JSDOM;
const originals = new Map<string, PropertyDescriptor | undefined>();
const setGlobal = (name: string, value: unknown) => {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
};

beforeEach(() => {
  dom = new JSDOM();
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  // Node 全局没有 rAF（JSDOM 默认非 visual 模式也不提供）：回退路径末尾用它复位光标，
  // 测试只需要「排一次帧回调、不报错」的语义，不真正执行。
  setGlobal("requestAnimationFrame", (_cb: FrameRequestCallback) => 0);
  (dom.window.document as unknown as { execCommand: () => boolean }).execCommand = () => false;
});

afterEach(() => {
  for (const [name, desc] of originals) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
    originals.delete(name);
  }
  dom.window.close();
  mock.restore();
});

test("touch Enter inserts a newline and does not send", () => {
  const ta = dom.window.document.createElement("textarea");
  dom.window.document.body.appendChild(ta);
  ta.value = "hello";
  ta.selectionStart = ta.selectionEnd = 5;
  const send = mock(() => {});
  const setText = mock((_text: string) => {});
  const preventDefault = mock(() => {});
  handleTouchEnter(
    {
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      shiftKey: true,
      currentTarget: ta,
    } as unknown as Parameters<typeof handleTouchEnter>[0],
    send,
    setText,
  );
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(setText).toHaveBeenCalledWith("hello\n");
});

test("touch Cmd/Ctrl+Enter sends without inserting a newline", () => {
  const ta = dom.window.document.createElement("textarea");
  dom.window.document.body.appendChild(ta);
  for (const mods of [
    { metaKey: true, ctrlKey: false },
    { metaKey: false, ctrlKey: true },
  ]) {
    const send = mock(() => {});
    const setText = mock((_text: string) => {});
    const preventDefault = mock(() => {});
    handleTouchEnter(
      {
        preventDefault,
        ...mods,
        shiftKey: false,
        currentTarget: ta,
      } as unknown as Parameters<typeof handleTouchEnter>[0],
      send,
      setText,
    );
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(setText).not.toHaveBeenCalled();
  }
});
