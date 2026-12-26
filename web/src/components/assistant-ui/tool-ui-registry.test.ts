import { describe, expect, test } from "bun:test";
import {
  buildToolCardToolProps,
  describeToolCall,
  getToolRenderer,
  isToolCardRunning,
  lineDiff,
} from "./tool-ui-registry";

describe("lineDiff", () => {
  test("identical strings produce only same lines", () => {
    const out = lineDiff("a\nb\nc", "a\nb\nc");
    expect(out).toEqual([
      { type: "same", text: "a" },
      { type: "same", text: "b" },
      { type: "same", text: "c" },
    ]);
  });

  test("pure insertion marks new lines as add", () => {
    const out = lineDiff("a\nc", "a\nb\nc");
    expect(out).toEqual([
      { type: "same", text: "a" },
      { type: "add", text: "b" },
      { type: "same", text: "c" },
    ]);
  });

  test("pure deletion marks removed lines as del", () => {
    const out = lineDiff("a\nb\nc", "a\nc");
    expect(out).toEqual([
      { type: "same", text: "a" },
      { type: "del", text: "b" },
      { type: "same", text: "c" },
    ]);
  });

  test("replacement of a middle line", () => {
    const out = lineDiff("a\nold\nc", "a\nnew\nc");
    expect(out).toEqual([
      { type: "same", text: "a" },
      { type: "del", text: "old" },
      { type: "add", text: "new" },
      { type: "same", text: "c" },
    ]);
  });

  test("empty old string is all additions", () => {
    const out = lineDiff("", "x\ny");
    expect(out).toEqual([
      { type: "add", text: "x" },
      { type: "add", text: "y" },
    ]);
  });

  test("both empty yields no diff lines", () => {
    const out = lineDiff("", "");
    expect(out).toEqual([]);
  });
});

describe("pi tool renderer registry", () => {
  test("pi built-in lowercase tools resolve to non-generic renderers", () => {
    for (const name of ["read", "ls", "grep", "find"]) {
      expect(getToolRenderer(name)).not.toBe(getToolRenderer("unknown_tool"));
    }
  });

  test("codemode 注册为专用卡片（非通用回退）", () => {
    expect(getToolRenderer("codemode")).not.toBe(getToolRenderer("unknown_tool"));
  });

  test("unknown tool still falls back to GenericToolUI", () => {
    const generic = getToolRenderer("definitely_not_a_tool");
    const generic2 = getToolRenderer("generic_tool");
    expect(generic).toBe(generic2);
  });

  test("pi 归一化的 MCP server 名（ar_hub）命中 hub 专属卡片", () => {
    // pi 把 `ar-hub` 归一成 `ar_hub`（非 [A-Za-z0-9_] → `_`），注册表按原名登记。
    expect(getToolRenderer("mcp__ar_hub__wiki_read")).toBe(
      getToolRenderer("mcp__ar-hub__wiki_read"),
    );
    expect(getToolRenderer("mcp__ar_hub__git_status")).toBe(
      getToolRenderer("mcp__ar-hub__git_status"),
    );
    // 未注册的 hub 工具仍走通用 MCP 卡（不是 GenericToolUI）。
    expect(getToolRenderer("mcp__ar_hub__nonexistent")).toBe(
      getToolRenderer("mcp__ar-hub__nonexistent"),
    );
    expect(getToolRenderer("mcp__ar_hub__nonexistent")).not.toBe(
      getToolRenderer("definitely_not_a_tool"),
    );
  });
});

describe("tool call summary + running state (single source)", () => {
  test("describeToolCall 与工具卡同口径只解析 argsText（忽略 custom.args）", () => {
    expect(
      describeToolCall(
        {
          args: { pattern: "from-args" },
          argsText: JSON.stringify({ pattern: "from-args-text" }),
        },
        "Glob",
      ),
    ).toBe("from-args-text");
    expect(describeToolCall({ args: { pattern: "from-args" } }, "Glob")).toBeNull();
  });

  test("describeToolCall 单行化空白并精确截断 96 字符 + …", () => {
    const longPattern = `${"a".repeat(50)}   \n  ${"b".repeat(60)}`;
    const out = describeToolCall({ argsText: JSON.stringify({ pattern: longPattern }) }, "Glob");
    expect(out).not.toBeNull();
    expect(out!.length).toBe(97);
    expect(out!.endsWith("…")).toBe(true);
    expect(out!.slice(0, -1).length).toBe(96);
    expect(out).not.toContain("\n");
    expect(out).not.toContain("  ");
  });

  test("isToolCardRunning：无 result 运行中，空 result / 错误为完成", () => {
    expect(isToolCardRunning(undefined)).toBe(true);
    expect(isToolCardRunning({})).toBe(true);
    expect(isToolCardRunning({ result: "" })).toBe(false);
    expect(isToolCardRunning({ result: "ok" })).toBe(false);
    expect(isToolCardRunning({ isError: true })).toBe(false);
  });

  test("MCP App 工具 detail 与卡片头行同源：有效 structuredContent 用 config.detail", () => {
    expect(
      describeToolCall(
        {
          result: "ok",
          argsText: JSON.stringify({ slug: "arch" }),
          structuredContent: { kind: "wiki-page", slug: "arch", markdown: "# Arch" },
        },
        "mcp__ar-hub__wiki_read",
      ),
    ).toBe("arch");
    expect(
      describeToolCall(
        {
          result: "ok",
          argsText: "{}",
          structuredContent: { kind: "git-status", branch: "main", clean: true, files: [] },
        },
        "mcp__ar-hub__git_status",
      ),
    ).toBe("main");
    // pi 归一化 server 名同样命中 hub 卡片 detail。
    expect(
      describeToolCall(
        {
          result: "ok",
          argsText: "{}",
          structuredContent: { kind: "git-status", branch: "feat/pi", clean: false, files: [] },
        },
        "mcp__ar_hub__git_status",
      ),
    ).toBe("feat/pi");
  });

  test("MCP App 不可用结构化内容时回退 server/tool（运行中 / 非法 kind），普通 MCP 同口径", () => {
    expect(
      describeToolCall(
        {
          argsText: JSON.stringify({ slug: "arch" }),
          structuredContent: { kind: "wiki-page", slug: "arch", markdown: "# Arch" },
        },
        "mcp__ar-hub__wiki_read",
      ),
    ).toBe("ar-hub/wiki_read");
    expect(
      describeToolCall(
        { result: "ok", argsText: "{}", structuredContent: { kind: "unknown" } },
        "mcp__ar-hub__git_status",
      ),
    ).toBe("ar-hub/git_status");
    expect(describeToolCall({ result: "ok", argsText: "{}" }, "mcp__other__search")).toBe(
      "other/search",
    );
  });
});

describe("buildToolCardToolProps 顶层转发", () => {
  test("args 对象与 artifact 透传到 renderer props（codemode / todo 依赖）", () => {
    const artifact = { calls: [{ id: "c1/0", name: "read" }], fullOutputPath: "/tmp/out.txt" };
    const props = buildToolCardToolProps(
      { args: { code: "console.log(1)" }, argsText: '{"code":"console.log(1)"}', artifact },
      "codemode",
    );
    expect(props.args).toEqual({ code: "console.log(1)" });
    expect(props.artifact).toEqual(artifact);
    // 缺省：args 回落空对象，artifact 无键不抛。
    const plain = buildToolCardToolProps({ result: "ok" }, "read");
    expect(plain.args).toEqual({});
    expect(plain.artifact).toBeUndefined();
  });
});
