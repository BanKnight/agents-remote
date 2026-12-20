import { describe, expect, test } from "bun:test";
import { applyPiStatus, piStatsToContextUsage } from "./pi-agent-adapter";

describe("applyPiStatus", () => {
  test("有文本：设置/覆盖状态行", () => {
    expect(applyPiStatus(null, "plan-mode", "◆ plan · drafting")).toEqual({
      key: "plan-mode",
      text: "◆ plan · drafting",
    });
    expect(applyPiStatus({ key: "plan-mode", text: "旧" }, "plan-mode", "◆ plan · ready")).toEqual({
      key: "plan-mode",
      text: "◆ plan · ready",
    });
  });

  test("statusText 缺席（setStatus(key, undefined)）：清除同 key 状态行", () => {
    expect(applyPiStatus({ key: "plan-mode", text: "◆ plan · drafting" }, "plan-mode")).toBeNull();
  });

  test("清除只针对同 key，不误伤其它扩展的状态行", () => {
    const other = { key: "plan-mode", text: "◆ plan · drafting" };
    expect(applyPiStatus(other, "other-ext")).toBe(other);
  });

  test("空 statusKey：清除当前状态行", () => {
    expect(applyPiStatus({ key: "plan-mode", text: "x" }, "")).toBeNull();
    expect(applyPiStatus(null, "")).toBeNull();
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
