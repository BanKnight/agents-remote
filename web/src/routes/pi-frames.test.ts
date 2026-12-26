import { describe, expect, test } from "bun:test";
import type { PiAgentStreamServerMessage, PiStreamServerMessage } from "@agents-remote/shared";
import { applyPiFrame, piFramesToThreadMessages, type PiRawItem } from "./pi-frames";

// 帧构造 helper（与 shared PiStreamServerMessage 形状对齐）。
const piEvent = (event: Record<string, unknown>): PiStreamServerMessage =>
  ({ type: "pi_event", event }) as unknown as PiStreamServerMessage;
const echo = (text: string, uuid: string): PiStreamServerMessage =>
  ({ type: "pi_user_echo", text, uuid }) as unknown as PiStreamServerMessage;
const userEntry = (entryId: string, text: string): PiAgentStreamServerMessage =>
  ({ type: "pi_user_entry", seq: 0, entryId, text }) as unknown as PiAgentStreamServerMessage;

const userMsg = (text: string) => ({
  role: "user" as const,
  content: text,
  timestamp: 1,
});
const assistantMsg = (parts: unknown[], stopReason = "stop") => ({
  role: "assistant" as const,
  content: parts,
  stopReason,
  timestamp: 2,
});
const toolCall = (id: string, name: string, args: Record<string, unknown> = {}) => ({
  type: "toolCall" as const,
  id,
  name,
  arguments: args,
});
const toolResultMsg = (toolCallId: string, text: string, isError = false) => ({
  role: "toolResult" as const,
  toolCallId,
  toolName: "read",
  content: [{ type: "text" as const, text }],
  isError,
  timestamp: 3,
});

const reduce = (frames: (PiStreamServerMessage | PiAgentStreamServerMessage)[]): PiRawItem[] =>
  frames.reduce((raw, f) => applyPiFrame(raw, f), [] as PiRawItem[]);

describe("applyPiFrame", () => {
  test("echo → pending echo 条目；message_start{user} 文本对齐 → 确认复用（不双条目）", () => {
    let raw = applyPiFrame([], echo("hi", "u1"));
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "echo", confirmed: false });

    raw = applyPiFrame(raw, piEvent({ type: "message_start", message: userMsg("hi") }));
    // 确认后仍是 1 条（复用 echo 条目），不 append message 条目。
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "echo", confirmed: true });

    // 渲染也只有 1 个 user 气泡。
    expect(piFramesToThreadMessages(raw)).toHaveLength(1);
  });

  test("message_start{user} 无匹配 echo → 新建 message 条目（server 侧发起）", () => {
    const raw = applyPiFrame([], piEvent({ type: "message_start", message: userMsg("hi") }));
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "message", message: { role: "user" } });
  });

  test("echo + message_start + message_end{user} 全流 → 仍 1 条 user 表示（不双气泡）", () => {
    let raw = reduce([
      echo("hi", "u1"),
      piEvent({ type: "message_start", message: userMsg("hi") }),
    ]);
    expect(raw).toHaveLength(1);
    raw = applyPiFrame(raw, piEvent({ type: "message_end", message: userMsg("hi") }));
    // message_end{user} 幂等：已确认 echo 后不再追加——否则渲染出两条 user 气泡。
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "echo", confirmed: true });
    expect(piFramesToThreadMessages(raw)).toHaveLength(1);
  });

  test("message_end{user} 尾部是未确认 echo（start 未到）→ 幂等保持不追加", () => {
    let raw = applyPiFrame([], echo("hi", "m1"));
    raw = applyPiFrame(raw, piEvent({ type: "message_end", message: userMsg("hi") }));
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "echo", confirmed: false });
  });

  test("assistant message_start → update → end：尾部替换累积（单条目终态）", () => {
    let raw = applyPiFrame(
      [],
      piEvent({
        type: "message_start",
        message: assistantMsg([{ type: "text", text: "" }], "pending"),
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_update",
        message: assistantMsg([{ type: "text", text: "Hel" }], "pending"),
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_update",
        message: assistantMsg([{ type: "text", text: "Hello" }], "pending"),
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "text", text: "Hello" }], "stop"),
      }),
    );
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "message", final: true });
    expect(piFramesToThreadMessages(raw)[0].content).toEqual([{ type: "text", text: "Hello" }]);
  });

  // 项目级 provider 路径：message_update 是服务端透传的 RPC delta（无 message），
  // 客户端以尾部未完 assistant 为 base 累积（perf P0：服务端不再广播全量快照）。
  test("delta 流：text_start/delta/end 累积成单条目，message_end 落终态", () => {
    let raw = applyPiFrame(
      [],
      piEvent({
        type: "message_start",
        message: assistantMsg([{ type: "text", text: "" }], "pending"),
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" },
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" },
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Hello" },
      }),
    );
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "message", final: false });
    expect(piFramesToThreadMessages(raw)[0].content).toEqual([{ type: "text", text: "Hello" }]);

    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "text", text: "Hello" }], "stop"),
      }),
    );
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "message", final: true });
  });

  test("delta 流：thinking + toolcall（start/delta/end 覆盖完整 toolCall）", () => {
    let raw = applyPiFrame(
      [],
      piEvent({
        type: "message_start",
        message: assistantMsg([], "pending"),
      }),
    );
    const delta = (assistantMessageEvent: Record<string, unknown>) =>
      applyPiFrame(
        raw,
        piEvent({ type: "message_update", assistantMessageEvent }) as PiStreamServerMessage,
      );
    raw = delta({ type: "thinking_start", contentIndex: 0 });
    raw = delta({ type: "thinking_delta", contentIndex: 0, delta: "hmm" });
    raw = delta({ type: "toolcall_start", contentIndex: 1 });
    raw = delta({ type: "toolcall_delta", contentIndex: 1, delta: '{"path":' });
    raw = delta({
      type: "toolcall_end",
      contentIndex: 1,
      toolCall: toolCall("t1", "read", { path: "/x" }),
    });
    const messages = piFramesToThreadMessages(raw);
    expect(messages.map((m) => m.role)).toEqual(["assistant", "system"]);
    expect(messages[0].content).toEqual([{ type: "reasoning", text: "hmm" }]);
    expect((messages[1].metadata?.custom ?? {}) as Record<string, unknown>).toMatchObject({
      systemMessageType: "tool-card",
      toolName: "read",
      toolCallId: "t1",
      args: { path: "/x" },
      argsText: JSON.stringify({ path: "/x" }),
      toolIndent: false,
    });
    expect(messages[1].id).toBe("tool-t1");
  });

  test("delta 无 base（回放从消息中间开始）→ 丢弃，message_end 完整消息兜底", () => {
    let raw = applyPiFrame(
      [],
      piEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" },
      }),
    );
    expect(raw).toHaveLength(0);
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "text", text: "Hello" }], "stop"),
      }),
    );
    expect(raw).toHaveLength(1);
    expect(piFramesToThreadMessages(raw)[0].content).toEqual([{ type: "text", text: "Hello" }]);
  });

  test("delta done 携带完整 message → 用作终态基座（后续 message_end 幂等替换）", () => {
    let raw = applyPiFrame(
      [],
      piEvent({
        type: "message_start",
        message: assistantMsg([{ type: "text", text: "par" }], "pending"),
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_update",
        assistantMessageEvent: {
          type: "done",
          message: assistantMsg([{ type: "text", text: "full" }], "stop"),
        },
      }),
    );
    expect(raw).toHaveLength(1);
    expect(piFramesToThreadMessages(raw)[0].content).toEqual([{ type: "text", text: "full" }]);
  });

  test("tool_execution_* 等其他事件不进消息日志", () => {
    let raw = applyPiFrame([], piEvent({ type: "agent_start" }));
    raw = applyPiFrame(raw, piEvent({ type: "tool_execution_start", toolCallId: "t1" }));
    raw = applyPiFrame(raw, piEvent({ type: "agent_settled" }));
    expect(raw).toHaveLength(0);
  });
});

describe("piFramesToThreadMessages", () => {
  test("thinking → reasoning 气泡；toolCall → 独立 system tool-card（按块序拆分）", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: assistantMsg([
          { type: "thinking", thinking: "hmm" },
          toolCall("t1", "read", { path: "/x" }),
          { type: "text", text: "done" },
        ]),
      }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages.map((m) => m.role)).toEqual(["assistant", "system", "assistant"]);
    expect(messages[0].content).toEqual([{ type: "reasoning", text: "hmm" }]);
    expect((messages[1].metadata?.custom ?? {}) as Record<string, unknown>).toMatchObject({
      systemMessageType: "tool-card",
      toolName: "read",
      toolCallId: "t1",
      args: { path: "/x" },
      argsText: JSON.stringify({ path: "/x" }),
    });
    expect(messages[2].content).toEqual([{ type: "text", text: "done" }]);
  });

  test("toolResult 按 toolCallId 回填 tool-card 的 result/isError（不产新消息）", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: assistantMsg([toolCall("t1", "read"), toolCall("t2", "grep")]),
      }),
      piEvent({ type: "message_end", message: toolResultMsg("t1", "file body") }),
      piEvent({ type: "message_end", message: toolResultMsg("t2", "no match", true) }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages).toHaveLength(2); // 两条 tool-card；toolResult 不产新消息
    const customs = messages.map((m) => (m.metadata?.custom ?? {}) as Record<string, unknown>);
    expect(customs.find((c) => c.toolCallId === "t1")).toMatchObject({ result: "file body" });
    expect(customs.find((c) => c.toolCallId === "t2")).toMatchObject({
      result: "no match",
      isError: true,
    });
  });

  test("toolResult.details 投影到 tool-card 的 artifact（codemode 嵌套调用清单）", () => {
    const details = {
      calls: [{ id: "c1/0", name: "read", args: '{"path":"a.ts"}', status: "ok", durationMs: 12 }],
      fullOutputPath: "/tmp/out.txt",
    };
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: assistantMsg([toolCall("t1", "codemode"), toolCall("t2", "read")]),
      }),
      piEvent({
        type: "message_end",
        message: {
          ...toolResultMsg("t1", "Script completed\noutput"),
          details,
        },
      }),
      piEvent({ type: "message_end", message: toolResultMsg("t2", "file body") }),
    ]);
    const customs = piFramesToThreadMessages(raw).map(
      (m) => (m.metadata?.custom ?? {}) as Record<string, unknown>,
    );
    expect(customs.find((c) => c.toolCallId === "t1")).toMatchObject({
      result: "Script completed\noutput",
      artifact: details,
    });
    // 无 details 的 toolResult 不带 artifact 键。
    expect(customs.find((c) => c.toolCallId === "t2")).not.toHaveProperty("artifact");
  });

  test("多轮完整流：echo/user/assistant/toolResult 序列 → 气泡顺序正确", () => {
    const raw = reduce([
      echo("first question", "u1"),
      piEvent({ type: "message_start", message: userMsg("first question") }),
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "text", text: "answer 1" }]),
      }),
      echo("second", "u2"),
      piEvent({ type: "message_start", message: userMsg("second") }),
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "text", text: "answer 2" }]),
      }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect((messages[0] as { content: string }).content).toBe("first question");
  });

  // 回归：pi 上下文含 role:"system" 消息（pi-keeper 注入的隐藏纠正等），其 content 是
  // 字符串——曾落进 toolResult 分支 `content.filter(...)` 崩整页（e.content.filter is
  // not a function）。system 只进 state、不进渲染投影。
  test("system 消息：进 raw 日志但不产气泡，后续消息正常渲染（不崩）", () => {
    const raw = reduce([
      piEvent({ type: "message_end", message: userMsg("hi") }),
      piEvent({
        type: "message_end",
        message: { role: "system", content: "hidden correction" },
      }),
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "text", text: "ok" }]),
      }),
    ]);
    expect(raw).toHaveLength(3); // state 保留全部原始消息
    const messages = piFramesToThreadMessages(raw);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  test("toolResult content 为字符串（非 block 数组）→ result 正常回填", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: assistantMsg([toolCall("t1", "bash")]),
      }),
      piEvent({
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "t1",
          toolName: "bash",
          content: "plain output",
          isError: false,
          timestamp: 3,
        },
      }),
    ]);
    const custom = (piFramesToThreadMessages(raw)[0].metadata?.custom ?? {}) as Record<
      string,
      unknown
    >;
    expect(custom).toMatchObject({ toolCallId: "t1", result: "plain output" });
  });

  test("assistant content 非数组（协议异常）→ 空 parts 渲染，不崩", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: { role: "assistant", content: "oops", timestamp: 2 },
      }),
    ]);
    expect(piFramesToThreadMessages(raw)[0].content).toEqual([]);
  });

  test("仅有流式 toolcall 占位块（id/name 未到）→ 仍产空 assistant 占位消息", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: assistantMsg([{ type: "toolCall", id: "", name: "", arguments: {} }]),
      }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("assistant");
    expect(messages[0].content).toEqual([]);
  });

  test("畸形 toolCall（有 name 无 id / 有 id 无 name）→ 不投影工具卡", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: assistantMsg([
          { type: "toolCall", id: "", name: "bash", arguments: {} },
          { type: "toolCall", id: "t1", name: "", arguments: {} },
        ]),
      }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("assistant");
    expect(messages[0].content).toEqual([]);
  });

  // 回归（pi-keeper 实抓帧序）：echo 之后、user 消息之前会插入 system 消息，
  // 使 message_end{user} 的「尾部是 echo」幂等判定失效 → 双 user 气泡。回看要跨过 system。
  test("echo → system 帧 → user 消息帧序：user 气泡恰好一个", () => {
    const raw = reduce([
      echo("跑一下", "u1"),
      piEvent({
        type: "message_start",
        message: { role: "system", content: "hidden correction" },
      }),
      piEvent({
        type: "message_end",
        message: { role: "system", content: "hidden correction" },
      }),
      piEvent({
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "跑一下" }] },
      }),
      piEvent({
        type: "message_end",
        message: { role: "user", content: [{ type: "text", text: "跑一下" }] },
      }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    // system 只占 state 一条（start/end 同内容合并），不产气泡。
    expect(raw.filter((it) => it.kind === "message" && it.message.role === "system")).toHaveLength(
      1,
    );
  });
});

// `pi_user_entry` 补充帧（checkpoint 锚）：pi RPC 的 message_start 不带 entryId，runtime
// 用 get_entries 回查后按文本挂到对应 user 气泡上；Pass 2 投影进
// `metadata.custom.sourceUuids`，供 useCheckpointEntry 匹配本轮 anchorUuid。
describe("pi_user_entry（checkpoint 锚绑定）", () => {
  test("live：echo 未确认 + 补充帧 → 挂到 echo，投影出 sourceUuids", () => {
    const raw = reduce([echo("hi", "u1"), userEntry("e1", "hi")]);
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "echo", entryId: "e1" });
    const messages = piFramesToThreadMessages(raw);
    expect(messages).toHaveLength(1);
    expect(messages[0].metadata).toEqual({ custom: { sourceUuids: ["e1"] } });
  });

  test("回放：user message 条目 + 补充帧 → 挂到 message 条目，投影出 sourceUuids", () => {
    const raw = reduce([
      piEvent({ type: "message_end", message: userMsg("hi") }),
      userEntry("e1", "hi"),
    ]);
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "message", entryId: "e1" });
    expect(piFramesToThreadMessages(raw)[0].metadata).toEqual({
      custom: { sourceUuids: ["e1"] },
    });
  });

  test("文本不匹配 → 不误绑（该气泡只是没有 checkpoint 入口）", () => {
    const raw = reduce([echo("hi", "u1"), userEntry("e1", "totally different")]);
    expect(raw[0]).toMatchObject({ kind: "echo" });
    expect((raw[0] as { entryId?: string }).entryId).toBeUndefined();
  });

  test("已绑定的不重绑（第二个补充帧挂到更早的同文本气泡）", () => {
    const raw = reduce([
      echo("same", "u1"),
      piEvent({ type: "message_start", message: userMsg("same") }),
      userEntry("e1", "same"),
      echo("same", "u2"),
      piEvent({ type: "message_start", message: userMsg("same") }),
      userEntry("e2", "same"),
    ]);
    const echoes = raw.filter((it) => it.kind === "echo") as { entryId?: string }[];
    expect(echoes.map((e) => e.entryId)).toEqual(["e1", "e2"]);
  });
});

// 扩展注入的自定义消息（pi-code 后台命令完成通知 customType:"bash-background"）。
describe("custom message（bash-background 完成通知）", () => {
  const customMsg = (customType: string, content: unknown, display?: boolean) => ({
    role: "custom" as const,
    customType,
    content,
    ...(display !== undefined ? { display } : {}),
    timestamp: 10,
  });

  test("message_start + message_end → raw 单条目 final:true（不双条）", () => {
    let raw = applyPiFrame(
      [],
      piEvent({
        type: "message_start",
        message: customMsg("bash-background", [{ type: "text", text: "done" }], true),
      }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({
        type: "message_end",
        message: customMsg("bash-background", [{ type: "text", text: "done" }], true),
      }),
    );
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ kind: "message", final: true });
  });

  test("display:true → 投影为 system 消息（systemMessageType = customType，content 支持 block 数组与字符串）", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: customMsg(
          "bash-background",
          [{ type: "text", text: 'Background command bg1 ("sleep 3") completed (exit code 0).' }],
          true,
        ),
      }),
      piEvent({
        type: "message_end",
        message: customMsg("other-type", "plain string body", true),
      }),
    ]);
    const messages = piFramesToThreadMessages(raw);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: "system",
      content: [
        { type: "text", text: 'Background command bg1 ("sleep 3") completed (exit code 0).' },
      ],
      metadata: { custom: { systemMessageType: "bash-background" } },
    });
    expect(messages[1]).toMatchObject({
      role: "system",
      content: [{ type: "text", text: "plain string body" }],
      metadata: { custom: { systemMessageType: "other-type" } },
    });
  });

  test("display:false / 缺省 → 进 raw 但不入渲染投影", () => {
    const raw = reduce([
      piEvent({ type: "message_end", message: customMsg("hidden", "secret", false) }),
      piEvent({
        type: "message_end",
        message: customMsg("hidden2", "secret", undefined),
      }),
    ]);
    expect(raw).toHaveLength(2);
    expect(piFramesToThreadMessages(raw)).toHaveLength(0);
  });

  test("echo → system → custom → user message_end：user 回溯跨过 custom 不双气泡", () => {
    const raw = reduce([
      echo("go", "u1"),
      piEvent({ type: "message_start", message: userMsg("go") }),
      piEvent({
        type: "message_end",
        message: customMsg("bash-background", "completed", true),
      }),
      piEvent({ type: "message_end", message: userMsg("go") }),
    ]);
    expect(piFramesToThreadMessages(raw).filter((m) => m.role === "user")).toHaveLength(1);
  });

  test("details 透传到投影 metadata.custom.details", () => {
    const raw = reduce([
      piEvent({
        type: "message_end",
        message: { ...customMsg("bash-background", "done", true), details: { exitCode: 0 } },
      }),
    ]);
    expect(piFramesToThreadMessages(raw)[0]?.metadata).toMatchObject({
      custom: { systemMessageType: "bash-background", details: { exitCode: 0 } },
    });
  });

  test("空文本（content 无可用 text）→ 不入渲染投影", () => {
    const raw = reduce([
      piEvent({ type: "message_end", message: customMsg("bash-background", [], true) }),
      piEvent({ type: "message_end", message: customMsg("bash-background", "", true) }),
    ]);
    expect(raw).toHaveLength(2);
    expect(piFramesToThreadMessages(raw)).toHaveLength(0);
  });

  test("连续两条同类型已 final 通知 / 孤立 end：各自成条，不互相覆盖", () => {
    const raw = reduce([
      piEvent({ type: "message_end", message: customMsg("bash-background", "first", true) }),
      piEvent({ type: "message_end", message: customMsg("bash-background", "second", true) }),
    ]);
    expect(raw).toHaveLength(2);
    expect(piFramesToThreadMessages(raw).map((m) => m.content)).toEqual([
      [{ type: "text", text: "first" }],
      [{ type: "text", text: "second" }],
    ]);
  });

  test("start/end 连续两条同类型：第一条 final 后，第二条 start/end 仍各自配对（共 2 条）", () => {
    let raw = applyPiFrame(
      [],
      piEvent({ type: "message_start", message: customMsg("bash-background", "a", true) }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({ type: "message_end", message: customMsg("bash-background", "a", true) }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({ type: "message_start", message: customMsg("bash-background", "b", true) }),
    );
    raw = applyPiFrame(
      raw,
      piEvent({ type: "message_end", message: customMsg("bash-background", "b", true) }),
    );
    expect(raw).toHaveLength(2);
    expect(raw.every((it) => it.kind === "message" && it.final === true)).toBe(true);
  });
});
