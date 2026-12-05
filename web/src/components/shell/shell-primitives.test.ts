import { describe, expect, test } from "bun:test";

import {
  countsAsRunning,
  isSettledView,
  listGroupClasses,
  listRowClasses,
} from "./shell-primitives";

describe("countsAsRunning", () => {
  test("agent = turn 在飞(working/blocked;blocked 是 turn 内等审批的暂停)", () => {
    expect(countsAsRunning("agent", "working")).toBe(true);
    expect(countsAsRunning("agent", "blocked")).toBe(true);
    expect(countsAsRunning("agent", "done")).toBe(false);
    expect(countsAsRunning("agent", "idle")).toBe(false);
    expect(countsAsRunning("agent", "error")).toBe(false);
  });

  test("terminal = 进程存活(running),closed/error 不计入", () => {
    expect(countsAsRunning("terminal", "running")).toBe(true);
    expect(countsAsRunning("terminal", "closed")).toBe(false);
    expect(countsAsRunning("terminal", "error")).toBe(false);
  });
});

describe("isSettledView", () => {
  test("settledAt 成立且不在跑 → 归已了结组", () => {
    expect(
      isSettledView({ settledAt: "2026-11-13T00:00:00Z", status: "done", type: "agent" }),
    ).toBe(true);
    expect(
      isSettledView({ settledAt: "2026-11-13T00:00:00Z", status: "closed", type: "terminal" }),
    ).toBe(true);
  });

  test("settled 但在跑 → 仍显活跃（跑完才出列，无抖动）", () => {
    expect(
      isSettledView({ settledAt: "2026-11-13T00:00:00Z", status: "working", type: "agent" }),
    ).toBe(false);
    expect(
      isSettledView({ settledAt: "2026-11-13T00:00:00Z", status: "blocked", type: "agent" }),
    ).toBe(false);
    expect(
      isSettledView({ settledAt: "2026-11-13T00:00:00Z", status: "running", type: "terminal" }),
    ).toBe(false);
  });

  test("未 settle（settledAt 缺省）→ 恒活跃", () => {
    expect(isSettledView({ status: "done", type: "agent" })).toBe(false);
    expect(isSettledView({ status: "closed", type: "terminal" })).toBe(false);
  });
});

describe("listGroupClasses", () => {
  test("全站唯一列表容器：.sgroup 默认 plain（无卡）", () => {
    const cls = listGroupClasses();
    expect(cls).toContain("sgroup");
    expect(cls).toContain("plain");
    // 旧 Tailwind 体系退役
    expect(cls).not.toContain("divide-y");
  });

  test("grouped 变体：卡片外壳（无 plain）", () => {
    const cls = listGroupClasses({ variant: "grouped" });
    expect(cls).toContain("sgroup");
    expect(cls).not.toContain("plain");
  });

  test("className 透传（兼容旧的字符串入参）", () => {
    expect(listGroupClasses("custom-group")).toContain("custom-group");
    expect(listGroupClasses({ className: "custom-group" })).toContain("custom-group");
  });
});

describe("listRowClasses", () => {
  test("全站唯一列表行：.setrow（几何 / 分隔线全在 CSS 单源）", () => {
    const cls = listRowClasses();
    expect(cls).toContain("setrow");
    expect(cls).not.toContain("px-3");
    expect(cls).not.toContain("interactive-row");
    expect(cls).not.toContain("rounded-xl");
  });

  test("size=sm → panel 面档", () => {
    expect(listRowClasses({ size: "sm" })).toContain("panel");
  });

  test("selected → .sel（fill-selected）", () => {
    const cls = listRowClasses({ selected: true });
    expect(cls).toContain("sel");
    expect(listRowClasses({ selected: false })).not.toContain("sel");
  });

  test("className 透传", () => {
    expect(listRowClasses({ selected: true, className: "extra-row" })).toContain("extra-row");
  });
});
