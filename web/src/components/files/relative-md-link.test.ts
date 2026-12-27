import { describe, expect, test } from "bun:test";
import { isRelativeFileHref, resolveRelativeFilePath } from "./relative-md-link";

describe("isRelativeFileHref", () => {
  test("相对文件路径（多段 / 单段 / ./ ../ / 根相对）均接管", () => {
    expect(isRelativeFileHref("docs/design/design_spec.md")).toBe(true);
    expect(isRelativeFileHref("docs/next.md#section")).toBe(true);
    expect(isRelativeFileHref("src/a.ts?raw=1")).toBe(true);
    expect(isRelativeFileHref("README.md")).toBe(true);
    expect(isRelativeFileHref("./a/b.json")).toBe(true);
    expect(isRelativeFileHref("../shared/x.ts")).toBe(true);
    expect(isRelativeFileHref("/docs/a.md")).toBe(true);
    expect(isRelativeFileHref(".gitignore")).toBe(true);
  });

  test("协议 / 协议相对 / 锚点 / 无扩展名 / 目录不接管", () => {
    expect(isRelativeFileHref("https://example.com/a.md")).toBe(false);
    expect(isRelativeFileHref("http://example.com/a.md")).toBe(false);
    expect(isRelativeFileHref("mailto:a@b.c")).toBe(false);
    expect(isRelativeFileHref("javascript:alert(1)")).toBe(false);
    expect(isRelativeFileHref("//host/a.md")).toBe(false);
    expect(isRelativeFileHref("#anchor")).toBe(false);
    expect(isRelativeFileHref("?query=1")).toBe(false);
    expect(isRelativeFileHref("other-page")).toBe(false);
    expect(isRelativeFileHref("img/")).toBe(false);
    expect(isRelativeFileHref(".")).toBe(false);
    expect(isRelativeFileHref("..")).toBe(false);
    expect(isRelativeFileHref("docs/..")).toBe(false);
    expect(isRelativeFileHref("file.")).toBe(false);
    expect(isRelativeFileHref("")).toBe(false);
    expect(isRelativeFileHref(" javascript:alert(1).md")).toBe(false);
    expect(isRelativeFileHref("\tfoo.md")).toBe(false);
    expect(isRelativeFileHref("\nfoo.md")).toBe(false);
  });
});

describe("resolveRelativeFilePath", () => {
  test("以当前文件目录为基准归一，/ 开头 = 项目根", () => {
    expect(resolveRelativeFilePath("README.md", "docs/next.md")).toBe("docs/next.md");
    expect(resolveRelativeFilePath("docs/a.md", "../src/x.md")).toBe("src/x.md");
    expect(resolveRelativeFilePath("docs/a.md", "/readme.md#sec")).toBe("readme.md");
    expect(resolveRelativeFilePath("", "docs/design/design_spec.md")).toBe(
      "docs/design/design_spec.md",
    );
  });

  test("../ 越出根时留在根", () => {
    expect(resolveRelativeFilePath("", "../x.md")).toBe("x.md");
  });
});
