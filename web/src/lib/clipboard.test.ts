import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { JSDOM } from "jsdom";

import { copyText } from "./clipboard";

// copyText 双路径语义：安全上下文走 async Clipboard API；不可用 / 被拒 → execCommand
// 回退（textarea + select）。非安全上下文（http）下复制静默失败是用户真机反馈的
// 根因之一——断言回退真的被走到、且只在成功后返回 true。
let dom: JSDOM;
const originals = new Map<string, PropertyDescriptor | undefined>();

const setGlobal = (name: string, value: unknown) => {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
};

let execCommandLog: string[];

beforeEach(() => {
  dom = new JSDOM();
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  execCommandLog = [];
  (dom.window.document as unknown as { execCommand: (cmd: string) => boolean }).execCommand = (
    cmd,
  ) => {
    execCommandLog.push(cmd);
    return true;
  };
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

describe("copyText", () => {
  it("空文本直接返回 false，不触碰任何写入通道", async () => {
    setGlobal("navigator", { clipboard: { writeText: () => Promise.resolve() } });
    expect(await copyText("")).toBe(false);
    expect(execCommandLog.length).toBe(0);
  });

  it("Clipboard API 成功 → true，不走 execCommand 回退", async () => {
    const written: string[] = [];
    setGlobal("navigator", {
      clipboard: {
        writeText: (text: string) => {
          written.push(text);
          return Promise.resolve();
        },
      },
    });
    expect(await copyText("你好")).toBe(true);
    expect(written).toEqual(["你好"]);
    expect(execCommandLog.length).toBe(0);
  });

  it("Clipboard API 被拒（非安全上下文）→ execCommand 回退生效", async () => {
    setGlobal("navigator", {
      clipboard: { writeText: () => Promise.reject(new Error("clipboard unavailable")) },
    });
    expect(await copyText("回退文本")).toBe(true);
    expect(execCommandLog).toEqual(["copy"]);
    // 兜底 textarea 用后即删（不污染 DOM / 不抢焦点）
    expect(dom.window.document.querySelectorAll("textarea").length).toBe(0);
  });

  it("navigator 无 clipboard 对象 → 同样走回退", async () => {
    setGlobal("navigator", {});
    expect(await copyText("无 API")).toBe(true);
    expect(execCommandLog).toEqual(["copy"]);
  });

  it("两路都失败 → false（调用方不得显示「已复制」）", async () => {
    setGlobal("navigator", {});
    (dom.window.document as unknown as { execCommand: (cmd: string) => boolean }).execCommand = (
      cmd,
    ) => {
      execCommandLog.push(cmd);
      return false;
    };
    expect(await copyText("失败")).toBe(false);
    expect(execCommandLog).toEqual(["copy"]);
  });
});
