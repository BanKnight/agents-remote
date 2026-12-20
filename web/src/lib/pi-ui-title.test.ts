import { describe, expect, test } from "bun:test";

import { splitUiRequestTitle } from "./pi-ui-title";

describe("splitUiRequestTitle", () => {
  test("单行标题：detail 为空，标题 trim 后原样", () => {
    expect(splitUiRequestTitle("  Allow this?  ")).toEqual({ title: "Allow this?", detail: "" });
  });

  test("多行（pi-keeper 权限卡）：第一行作标题，余下保留缩进与换行", () => {
    const raw = [
      "Permission required (default mode)",
      "",
      "  bash: echo hi",
      "",
      "  outside the working directory",
      "",
    ].join("\n");
    expect(splitUiRequestTitle(raw)).toEqual({
      title: "Permission required (default mode)",
      detail: "  bash: echo hi\n\n  outside the working directory",
    });
  });

  test("前导空行跳过（取第一个非空行作标题）", () => {
    expect(splitUiRequestTitle("\n \nTitle line\n   detail")).toEqual({
      title: "Title line",
      detail: "   detail",
    });
  });

  test("空串 / 全空白：标题与 detail 均为空（调用方回退到 pending 文案）", () => {
    expect(splitUiRequestTitle("")).toEqual({ title: "", detail: "" });
    expect(splitUiRequestTitle(" \n\t\n")).toEqual({ title: "", detail: "" });
  });

  test("CRLF 归一化", () => {
    expect(splitUiRequestTitle("A\r\nB\r\nC")).toEqual({ title: "A", detail: "B\nC" });
  });
});
