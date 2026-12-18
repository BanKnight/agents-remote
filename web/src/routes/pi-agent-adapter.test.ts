import { describe, expect, test } from "bun:test";
import { applyPiStatus } from "./pi-agent-adapter";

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
