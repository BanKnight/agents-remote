import { describe, expect, test } from "bun:test";
import {
  applyPiStatus,
  EMPTY_PI_STATUS_LINES,
  lastPiUserPromptText,
  piStatsToContextUsage,
} from "./pi-agent-adapter";

describe("applyPiStatus（多 key 状态行）", () => {
  test("有文本：设置/覆盖对应 key 的状态行", () => {
    expect(applyPiStatus({}, "plan-mode", "◆ plan · drafting")).toEqual({
      "plan-mode": "◆ plan · drafting",
    });
    expect(applyPiStatus({ "plan-mode": "旧" }, "plan-mode", "◆ plan · ready")).toEqual({
      "plan-mode": "◆ plan · ready",
    });
  });

  test("statusText 缺席（setStatus(key, undefined)）：清除同 key 状态行", () => {
    expect(applyPiStatus({ "plan-mode": "◆ plan · drafting" }, "plan-mode")).toEqual({});
  });

  test("多扩展并存：不同 key 各自保留，清除只删同 key 不误伤其它", () => {
    let cur = applyPiStatus({}, "pi-keeper-mode", "≡ plan");
    cur = applyPiStatus(cur, "background-shells", "1 shell running");
    expect(cur).toEqual({ "pi-keeper-mode": "≡ plan", "background-shells": "1 shell running" });
    // 清除不存在的 key：返回原引用（免重渲染）。
    expect(applyPiStatus(cur, "other-ext")).toBe(cur);
    cur = applyPiStatus(cur, "background-shells");
    expect(cur).toEqual({ "pi-keeper-mode": "≡ plan" });
  });

  test("无变化返回原引用（值相同不触发更新）", () => {
    const cur = { "plan-mode": "◆ plan · ready" };
    expect(applyPiStatus(cur, "plan-mode", "◆ plan · ready")).toBe(cur);
  });

  test("空 statusKey：清除全部状态行", () => {
    expect(applyPiStatus({ "plan-mode": "x", k2: "y" }, "")).toEqual({});
    expect(applyPiStatus({}, "")).toEqual({});
  });

  test("ANSI 转义被剥离（pi-code 用 theme.fg 给 status 上色）", () => {
    expect(applyPiStatus({}, "background-shells", "\x1b[38;5;33m1 shell running\x1b[39m")).toEqual({
      "background-shells": "1 shell running",
    });
  });

  test("原型链属性名（toString / constructor）按自身键处理，不误判为已有", () => {
    expect(applyPiStatus(EMPTY_PI_STATUS_LINES, "toString")).toBe(EMPTY_PI_STATUS_LINES);
    expect(applyPiStatus(EMPTY_PI_STATUS_LINES, "constructor")).toBe(EMPTY_PI_STATUS_LINES);
    expect(applyPiStatus(EMPTY_PI_STATUS_LINES, "toString", "x")).toEqual({ toString: "x" });
    expect(applyPiStatus({ toString: "x" }, "toString")).toEqual({});
  });

  test("EMPTY_PI_STATUS_LINES 冻结（共享空态不可原地篡改）", () => {
    expect(Object.isFrozen(EMPTY_PI_STATUS_LINES)).toBe(true);
  });
});

describe("lastPiUserPromptText", () => {
  test("从 raw 尾部取最后一条用户 prompt（echo 优先于更早的 user 消息）", () => {
    const raw = [
      {
        kind: "message" as const,
        message: { role: "user" as const, content: "first", timestamp: 1 },
        final: true,
      },
      {
        kind: "message" as const,
        message: {
          role: "user" as const,
          content: [{ type: "text" as const, text: "second" }],
          timestamp: 2,
        },
        final: true,
      },
      { kind: "echo" as const, text: "third", uuid: "u3", confirmed: false },
    ];
    expect(lastPiUserPromptText(raw)).toBe("third");
    expect(lastPiUserPromptText(raw.slice(0, 2))).toBe("second");
    expect(lastPiUserPromptText([])).toBeNull();
    expect(
      lastPiUserPromptText([{ kind: "echo", text: "  ", uuid: "u", confirmed: false }]),
    ).toBeNull();
  });
});

describe("piStatsToContextUsage", () => {
  test("contextUsage 缺席或窗口非正数 → undefined（不伪造占用）", () => {
    expect(piStatsToContextUsage(null)).toBeUndefined();
    expect(piStatsToContextUsage({})).toBeUndefined();
    expect(
      piStatsToContextUsage({ contextUsage: { tokens: 0, contextWindow: 0, percent: 0 } }),
    ).toBeUndefined();
  });

  test("字段映射：tokens 四桶 → 共享上下文形状", () => {
    expect(
      piStatsToContextUsage({
        tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, total: 100 },
        contextUsage: { tokens: 55, contextWindow: 1_000_000, percent: 0.0055 },
      }),
    ).toEqual({
      contextTokens: 55,
      contextWindow: 1_000_000,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheCreationTokens: 40,
    });
  });

  test("tokens 为 null（压缩后）→ undefined：未知 ≠ 0%，不画空环也不显示 0%", () => {
    expect(
      piStatsToContextUsage({
        contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
      }),
    ).toBeUndefined();
  });
});
