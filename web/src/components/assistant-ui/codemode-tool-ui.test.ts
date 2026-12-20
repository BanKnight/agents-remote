import { describe, expect, test } from "bun:test";
import { parseCodemodeDetails } from "./codemode-tool-ui";

describe("parseCodemodeDetails", () => {
  test("非法 artifact 形状返回 null", () => {
    expect(parseCodemodeDetails(undefined)).toBeNull();
    expect(parseCodemodeDetails(null)).toBeNull();
    expect(parseCodemodeDetails("x")).toBeNull();
    expect(parseCodemodeDetails({ calls: [], fullOutputPath: "" })).toBeNull();
    expect(parseCodemodeDetails({ calls: [{ args: "no-name" }] })).toBeNull();
  });

  test("归一化 calls + fullOutputPath，非字符串 args 序列化", () => {
    const parsed = parseCodemodeDetails({
      calls: [
        { id: "c1", name: "ls", args: { path: "." }, status: "ok", durationMs: 12 },
        { name: "bash", args: "rm", status: "error", error: "denied" },
      ],
      fullOutputPath: "/tmp/out.txt",
    });
    expect(parsed).toEqual({
      calls: [
        { id: "c1", name: "ls", args: '{"path":"."}', status: "ok", durationMs: 12 },
        { id: "", name: "bash", args: "rm", status: "error", error: "denied" },
      ],
      fullOutputPath: "/tmp/out.txt",
    });
  });

  test("durationMs 浮点取整 + NaN/Infinity 丢弃（pi 写 performance.now 差值）", () => {
    const parsed = parseCodemodeDetails({
      calls: [
        { id: "a", name: "ls", args: "{}", status: "ok", durationMs: 42.4 },
        { id: "b", name: "ls", args: "{}", status: "ok", durationMs: Number.NaN },
        { id: "c", name: "ls", args: "{}", status: "ok", durationMs: Number.POSITIVE_INFINITY },
      ],
    });
    expect(parsed?.calls[0]?.durationMs).toBe(42);
    expect(parsed?.calls[1]).not.toHaveProperty("durationMs");
    expect(parsed?.calls[2]).not.toHaveProperty("durationMs");
  });

  test("超出渲染上限的 calls 折叠计数（防大脚本放大 DOM）", () => {
    const raw = Array.from({ length: 205 }, (_, i) => ({
      id: `c${i}`,
      name: "ls",
      args: "{}",
      status: "ok",
    }));
    const parsed = parseCodemodeDetails({ calls: raw });
    expect(parsed?.calls.length).toBe(200);
    expect(parsed?.omittedCalls).toBe(5);
  });

  test("超长 args/error/fullOutputPath 截断并加省略号；ANSI 控制序列剥离", () => {
    const parsed = parseCodemodeDetails({
      calls: [
        {
          id: "c1",
          name: "bash\u001b[31m",
          args: "a".repeat(300),
          status: "error",
          error: "\u001b[1m" + "e".repeat(600),
        },
      ],
      fullOutputPath: "/tmp/" + "p".repeat(600),
    });
    const call = parsed?.calls[0];
    expect(call?.name).toBe("bash");
    expect(call?.args.length).toBe(201);
    expect(call?.args.endsWith("…")).toBe(true);
    expect(call?.error?.length).toBe(501);
    expect(call?.error?.startsWith("e")).toBe(true);
    expect(parsed?.fullOutputPath?.length).toBe(513);
    expect(parsed?.fullOutputPath?.endsWith("…")).toBe(true);
  });
});
