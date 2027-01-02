import { describe, expect, test } from "bun:test";
import { buildTurns, isTopLevelHiddenMessage, parseSignature } from "./ClaudeSessionDetailRoute";

// buildTurns / buildTurnUnits 的 hidden（absorbed 子 agent body 子消息）透明语义回归：
// live 流里 parent_tool_use_id 子消息交错落地在顶层 thread.messages 数组中，它们顶层
// 不渲染（AgentContainer 按 bodyIndices 单独渲染），但会打断连续 groupable 活动 run
// → 实时流出现大量「2 项」碎片组；退出重进走 JSONL 回放不含 body 子消息所以能合并。
// 修复 = messageSignature 第 5 列 hidden，buildTurnUnits 对 hidden 行透明。见
// docs/design/redesign-v2.md §6.85。

function signature(
  rows: Array<[role: string, groupable: boolean, hidden: boolean, toolId?: string]>,
) {
  return JSON.stringify(
    rows.map(([role, groupable, hidden, toolId], i) => [
      role,
      `m${i}`,
      groupable,
      toolId ?? null,
      hidden,
    ]),
  );
}

describe("buildTurns hidden (absorbed) 透明语义", () => {
  test("absorbed 行交错在 groupable 之间时不切段，仍合成一个大组", () => {
    const sig = signature([
      ["assistant", true, false],
      ["assistant", false, true],
      ["assistant", true, false],
      ["assistant", false, true],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.units).toEqual([{ kind: "activity-group", indices: [0, 2, 4] }]);
  });

  test("absorbed 行不进入 activity-group 的 indices", () => {
    const sig = signature([
      ["assistant", true, false],
      ["assistant", false, true],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns[0]!.units).toEqual([{ kind: "activity-group", indices: [0, 2] }]);
  });

  test("absorbed 行单独在场（前后非 groupable）不产出 unit，也不切 turn", () => {
    const sig = signature([
      ["assistant", false, false],
      ["assistant", false, true],
      ["assistant", false, true],
      ["assistant", false, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.units).toEqual([
      { kind: "message", index: 0 },
      { kind: "message", index: 3 },
    ]);
  });

  test("只有一个可见 groupable（其余是 hidden）→ 单个 message unit，不成组", () => {
    const sig = signature([
      ["assistant", false, true],
      ["assistant", true, false],
      ["assistant", false, true],
    ]);
    const turns = buildTurns(sig);
    expect(turns[0]!.units).toEqual([{ kind: "message", index: 1 }]);
  });

  test("非 groupable 的可见消息仍切断 groupable run（hidden 才透明）", () => {
    const sig = signature([
      ["assistant", true, false],
      ["assistant", true, false],
      ["assistant", false, false],
      ["assistant", true, false],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns[0]!.units).toEqual([
      { kind: "activity-group", indices: [0, 1] },
      { kind: "message", index: 2 },
      { kind: "activity-group", indices: [3, 4] },
    ]);
  });

  test("user 行仍按 turn 切分（hidden 行不影响 turn 边界）", () => {
    const sig = signature([
      ["user", false, false],
      ["assistant", true, false],
      ["assistant", false, true],
      ["assistant", true, false],
      ["user", false, false],
      ["assistant", true, false],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns.map((t) => [t.startIndex, t.endIndex])).toEqual([
      [0, 4],
      [4, 7],
    ]);
    expect(turns[0]!.units).toEqual([
      { kind: "message", index: 0 },
      { kind: "activity-group", indices: [1, 3] },
    ]);
  });

  test("toolPositions：相邻同 toolMessageId 的独立 tool-card 跨 hidden 行仍连组", () => {
    const sig = signature([
      ["assistant", false, false, "t1"],
      ["assistant", false, true, "t1"],
      ["assistant", false, false, "t1"],
    ]);
    const turns = buildTurns(sig);
    expect(turns[0]!.toolPositions).toEqual({ 0: "first", 2: "last" });
  });

  test("无 hidden 第 5 列的旧签名（缺列）按 hidden=false 处理", () => {
    const legacy = JSON.stringify([
      ["assistant", "m0", true, null],
      ["assistant", "m1", true, null],
    ]);
    expect(parseSignature(legacy).map((r) => r.hidden)).toEqual([false, false]);
    expect(buildTurns(legacy)[0]!.units).toEqual([{ kind: "activity-group", indices: [0, 1] }]);
  });

  test("hidden 行即使原始 role 是 user 也不切 turn（absorbed tool_result 子消息）", () => {
    const sig = signature([
      ["user", false, false],
      ["assistant", true, false],
      ["assistant", true, false],
      ["user", false, true],
      ["assistant", true, false],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.units).toEqual([
      { kind: "message", index: 0 },
      { kind: "activity-group", indices: [1, 2, 4, 5] },
    ]);
  });

  test("整 turn 全 hidden（无可见 unit）不产出空 turn", () => {
    const sig = signature([
      ["assistant", false, true],
      ["assistant", false, true],
      ["user", false, false],
      ["assistant", true, false],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns.map((t) => [t.startIndex, t.endIndex])).toEqual([[2, 5]]);
    expect(turns[0]!.units).toEqual([
      { kind: "message", index: 2 },
      { kind: "activity-group", indices: [3, 4] },
    ]);
  });

  test("全部行 hidden → 不产出任何 turn", () => {
    const sig = signature([
      ["assistant", false, true],
      ["assistant", false, true],
    ]);
    expect(buildTurns(sig)).toEqual([]);
  });

  test("hidden 夹在两个不同 toolMessageId 的独立 tool-card 之间 → 各自 solo", () => {
    const sig = signature([
      ["assistant", false, false, "t1"],
      ["assistant", false, true, "t1"],
      ["assistant", false, false, "t2"],
    ]);
    const turns = buildTurns(sig);
    expect(turns[0]!.toolPositions).toEqual({ 0: "solo", 2: "solo" });
  });

  test("turn 尾部 hidden 行不泄漏进下一 turn，也不产 unit", () => {
    const sig = signature([
      ["user", false, false],
      ["assistant", true, false],
      ["assistant", true, false],
      ["assistant", false, true],
      ["user", false, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns.map((t) => [t.startIndex, t.endIndex])).toEqual([
      [0, 4],
      [4, 5],
    ]);
    expect(turns[0]!.units).toEqual([
      { kind: "message", index: 0 },
      { kind: "activity-group", indices: [1, 2] },
    ]);
  });

  test("hidden 且 groupable 的防御性组合仍被跳过", () => {
    const sig = signature([
      ["assistant", true, false],
      ["assistant", true, true],
      ["assistant", true, false],
    ]);
    const turns = buildTurns(sig);
    expect(turns[0]!.units).toEqual([{ kind: "activity-group", indices: [0, 2] }]);
  });
});

describe("isTopLevelHiddenMessage 单源判定", () => {
  const msg = (custom: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    role: "system",
    metadata: { custom },
    ...extra,
  });

  test("absorbed：顶层 hidden，AgentContainer body（renderAbsorbed）内可见", () => {
    const m = msg({ absorbed: true });
    expect(isTopLevelHiddenMessage(m)).toBe(true);
    expect(isTopLevelHiddenMessage(m, true)).toBe(false);
  });

  test("SessionStart:compact hook-card hidden，其余 hook-card 可见", () => {
    expect(
      isTopLevelHiddenMessage(
        msg({ systemMessageType: "hook-card", hookName: "SessionStart:compact" }),
      ),
    ).toBe(true);
    expect(
      isTopLevelHiddenMessage(msg({ systemMessageType: "hook-card", hookName: "PreToolUse" })),
    ).toBe(false);
    expect(isTopLevelHiddenMessage(msg({ systemMessageType: "hook-card" }))).toBe(false);
  });

  test("informational 空文本 hidden，有文本可见", () => {
    expect(isTopLevelHiddenMessage(msg({ systemMessageType: "informational", text: "" }))).toBe(
      true,
    );
    expect(isTopLevelHiddenMessage(msg({ systemMessageType: "informational", text: "x" }))).toBe(
      false,
    );
  });

  test("bash-background 空内容 hidden，有内容可见", () => {
    expect(isTopLevelHiddenMessage(msg({ systemMessageType: "bash-background" }))).toBe(true);
    expect(
      isTopLevelHiddenMessage(
        msg(
          { systemMessageType: "bash-background" },
          { content: [{ type: "text", text: "done" }] },
        ),
      ),
    ).toBe(false);
  });

  test("codex-notice 缺 notice hidden，带 notice 可见", () => {
    expect(isTopLevelHiddenMessage(msg({ systemMessageType: "codex-notice" }))).toBe(true);
    expect(
      isTopLevelHiddenMessage(msg({ systemMessageType: "codex-notice", notice: { type: "x" } })),
    ).toBe(false);
  });

  test("普通消息与无 custom 消息可见", () => {
    expect(isTopLevelHiddenMessage({ role: "assistant" })).toBe(false);
    expect(isTopLevelHiddenMessage(msg({}))).toBe(false);
  });
});
