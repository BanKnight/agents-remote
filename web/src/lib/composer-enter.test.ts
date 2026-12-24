import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import {
  decideDesktopEnterAction,
  decideMobileEnterAction,
  handleMobileEnter,
  insertNewlineAtCursor,
  isMobileComposerMode,
} from "./composer-enter";

test("mobile composer mode = phone form factor (screen short edge < 600px)", () => {
  // 手机（短边 360–440）→ 移动语义（Enter 换行 + 输入法换行键原样）。
  expect(isMobileComposerMode({ screenShortEdge: 390 })).toBe(true);
  expect(isMobileComposerMode({ screenShortEdge: 430 })).toBe(true);
  expect(isMobileComposerMode({ screenShortEdge: 599 })).toBe(true);
  // 平板（iPad mini 短边 744 起）/ 桌面（含窄窗口，screen 短边 ≥ 600）→ 桌面语义。
  expect(isMobileComposerMode({ screenShortEdge: 600 })).toBe(false);
  expect(isMobileComposerMode({ screenShortEdge: 744 })).toBe(false);
  expect(isMobileComposerMode({ screenShortEdge: 1440 })).toBe(false);
});

test("mobile composer: Cmd+Enter sends; Enter/Shift/Ctrl+Enter newline", () => {
  expect(decideMobileEnterAction({ metaKey: true, ctrlKey: false })).toBe("send");
  // Ctrl 作为换行修饰键：所有设备生效（覆盖 ⌘）。
  expect(decideMobileEnterAction({ metaKey: false, ctrlKey: true })).toBe("newline");
  expect(decideMobileEnterAction({ metaKey: true, ctrlKey: true })).toBe("newline");
  expect(decideMobileEnterAction({ metaKey: false, ctrlKey: false })).toBe("newline");
});

test("plain Enter sends on all desktop platforms", () => {
  expect(
    decideDesktopEnterAction({ shiftKey: false, ctrlKey: false, metaKey: false, isMac: false }),
  ).toBe("send");
  expect(
    decideDesktopEnterAction({ shiftKey: false, ctrlKey: false, metaKey: false, isMac: true }),
  ).toBe("send");
});

test("Shift+Enter inserts a newline on all desktop platforms", () => {
  expect(
    decideDesktopEnterAction({ shiftKey: true, ctrlKey: false, metaKey: false, isMac: false }),
  ).toBe("newline");
  expect(
    decideDesktopEnterAction({ shiftKey: true, ctrlKey: false, metaKey: false, isMac: true }),
  ).toBe("newline");
});

test("Ctrl+Enter inserts a newline on all desktop platforms (including Mac)", () => {
  expect(
    decideDesktopEnterAction({ shiftKey: false, ctrlKey: true, metaKey: false, isMac: false }),
  ).toBe("newline");
  expect(
    decideDesktopEnterAction({ shiftKey: false, ctrlKey: true, metaKey: false, isMac: true }),
  ).toBe("newline");
  // 双修饰键同为换行。
  expect(
    decideDesktopEnterAction({ shiftKey: true, ctrlKey: true, metaKey: false, isMac: true }),
  ).toBe("newline");
});

test("Cmd+Enter inserts a newline only on Mac", () => {
  expect(
    decideDesktopEnterAction({ shiftKey: false, ctrlKey: false, metaKey: true, isMac: true }),
  ).toBe("newline");
  // 非 Mac：Meta 不是换行修饰键 → 仍发送
  expect(
    decideDesktopEnterAction({ shiftKey: false, ctrlKey: false, metaKey: true, isMac: false }),
  ).toBe("send");
});

// handleMobileEnter：手机形态 Enter 显式插入换行（不依赖库的 touch-primary 判定），Ctrl/Shift+Enter
// 换行、⌘+Enter 才发送。JSDOM 无 execCommand → 走 setText 回退（断言回退路径被走到，与真机
// 行为一致）。
let dom: JSDOM;
const originals = new Map<string, PropertyDescriptor | undefined>();
let rafCallbacks: FrameRequestCallback[] = [];
const setGlobal = (name: string, value: unknown) => {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
};

beforeEach(() => {
  dom = new JSDOM();
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  // Node 全局没有 rAF（JSDOM 默认非 visual 模式也不提供）：收集回调，测试里手动 flush。
  rafCallbacks = [];
  setGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  });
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

function makeTextarea(value: string, caret: number): HTMLTextAreaElement {
  const ta = dom.window.document.createElement("textarea");
  dom.window.document.body.appendChild(ta);
  ta.value = value;
  ta.selectionStart = ta.selectionEnd = caret;
  return ta;
}

function setScrollMetrics(
  ta: HTMLTextAreaElement,
  scrollHeight: number,
  clientHeight: number,
  initialScrollTop = 0,
): void {
  let scrollTop = initialScrollTop;
  Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(ta, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(ta, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
}

test("phone Enter inserts a newline and does not send", () => {
  const ta = makeTextarea("hello", 5);
  const send = mock(() => {});
  const setText = mock((_text: string) => {});
  const preventDefault = mock(() => {});
  handleMobileEnter(
    {
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      shiftKey: true,
      currentTarget: ta,
    } as unknown as Parameters<typeof handleMobileEnter>[0],
    send,
    setText,
  );
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(setText).toHaveBeenCalledWith("hello\n");
});

test("phone Ctrl+Enter inserts a newline and does not send", () => {
  const ta = makeTextarea("hello", 5);
  const send = mock(() => {});
  const setText = mock((_text: string) => {});
  const preventDefault = mock(() => {});
  handleMobileEnter(
    {
      preventDefault,
      metaKey: false,
      ctrlKey: true,
      shiftKey: false,
      currentTarget: ta,
    } as unknown as Parameters<typeof handleMobileEnter>[0],
    send,
    setText,
  );
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(setText).toHaveBeenCalledWith("hello\n");
});

test("phone Cmd+Enter sends without inserting a newline", () => {
  const ta = makeTextarea("hello", 5);
  const send = mock(() => {});
  const setText = mock((_text: string) => {});
  const preventDefault = mock(() => {});
  handleMobileEnter(
    {
      preventDefault,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      currentTarget: ta,
    } as unknown as Parameters<typeof handleMobileEnter>[0],
    send,
    setText,
  );
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(setText).not.toHaveBeenCalled();
});

test("insertNewlineAtCursor scrolls to bottom when view is at bottom (fallback path)", () => {
  const ta = makeTextarea("hello", 5);
  setScrollMetrics(ta, 300, 100, 200); // 200 + 100 = 300 → 贴底
  // 受控组件语义：setText 后 DOM 值更新为新文本，rAF 里再把光标复位到插入点后。
  const setText = mock((text: string) => {
    ta.value = text;
  });
  insertNewlineAtCursor(ta, setText);
  expect(setText).toHaveBeenCalledWith("hello\n");
  // 回退路径在 rAF 里复位光标并滚到底。
  expect(ta.scrollTop).toBe(200);
  for (const cb of rafCallbacks) cb(0);
  expect(ta.selectionStart).toBe(6);
  expect(ta.selectionEnd).toBe(6);
  expect(ta.scrollTop).toBe(300);
});

test("insertNewlineAtCursor scrolls to bottom when caret is on the last line (execCommand path)", () => {
  const ta = makeTextarea("line1\nline2", 11); // 光标在最后一行
  (dom.window.document as unknown as { execCommand: () => boolean }).execCommand = () => {
    ta.value += "\n";
    return true;
  };
  setScrollMetrics(ta, 400, 100, 150); // 视图并未贴底，但光标在最后一行
  const setText = mock((_text: string) => {});
  insertNewlineAtCursor(ta, setText);
  expect(setText).not.toHaveBeenCalled();
  expect(ta.value).toBe("line1\nline2\n");
  expect(ta.scrollTop).toBe(400);
});

test("insertNewlineAtCursor falls back to setText when execCommand returns true but value unchanged", () => {
  const ta = makeTextarea("hello", 5);
  // iOS / iPadOS WebKit 可能返回 true 却未改动值——必须视为失败并回退。
  (dom.window.document as unknown as { execCommand: () => boolean }).execCommand = () => true;
  const setText = mock((text: string) => {
    ta.value = text;
  });
  insertNewlineAtCursor(ta, setText);
  expect(setText).toHaveBeenCalledWith("hello\n");
  for (const cb of rafCallbacks) cb(0);
  expect(ta.selectionStart).toBe(6);
});

test("insertNewlineAtCursor does not scroll when caret is in the middle and view is not at bottom", () => {
  const ta = makeTextarea("a\nb\nc", 1); // 光标在首行中间，后面还有行
  setScrollMetrics(ta, 300, 100, 0);
  const setText = mock((_text: string) => {});
  insertNewlineAtCursor(ta, setText);
  for (const cb of rafCallbacks) cb(0);
  expect(ta.scrollTop).toBe(0);
});
