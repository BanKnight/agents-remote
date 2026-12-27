import { describe, expect, test } from "bun:test";
import { acceptsWikiBodyLink, resolveWikiBodyLink } from "./wiki-body-link";

describe("resolveWikiBodyLink", () => {
  test("命中 wiki index slug（原值 / 去 ./ / 去 .md）→ wiki 页", () => {
    expect(resolveWikiBodyLink("other", ["other", "index"])).toEqual({
      kind: "wiki",
      slug: "other",
    });
    expect(resolveWikiBodyLink("./other", ["other"])).toEqual({
      kind: "wiki",
      slug: "other",
    });
    expect(resolveWikiBodyLink("other.md#sec", ["other"])).toEqual({
      kind: "wiki",
      slug: "other",
    });
    expect(resolveWikiBodyLink("release.v2", ["release.v2"])).toEqual({
      kind: "wiki",
      slug: "release.v2",
    });
  });

  test("未命中 wiki index → 项目根相对文件路径", () => {
    expect(resolveWikiBodyLink("docs/design/design_spec.md", ["index", "guide"])).toEqual({
      kind: "file",
      path: "docs/design/design_spec.md",
    });
    expect(resolveWikiBodyLink("./docs/a.ts#L1", ["index"])).toEqual({
      kind: "file",
      path: "docs/a.ts",
    });
    expect(resolveWikiBodyLink("/README.md", [])).toEqual({
      kind: "file",
      path: "README.md",
    });
    expect(resolveWikiBodyLink("../src/x.ts", ["index"])).toEqual({
      kind: "file",
      path: "src/x.ts",
    });
  });
});

describe("acceptsWikiBodyLink", () => {
  test("命中 wiki slug（含裸 slug / ./slug）→ 接管，不管有无文件打开通道", () => {
    expect(acceptsWikiBodyLink("guide", ["guide"], false)).toBe(true);
    expect(acceptsWikiBodyLink("./guide", ["guide"], false)).toBe(true);
    expect(acceptsWikiBodyLink("guide.md", ["guide"], false)).toBe(true);
  });

  test("相对文件链接仅在 hasFileOpener 时接管", () => {
    expect(acceptsWikiBodyLink("docs/design/design_spec.md", ["index"], true)).toBe(true);
    expect(acceptsWikiBodyLink("./docs/a.ts#L1", ["index"], true)).toBe(true);
    expect(acceptsWikiBodyLink("docs/design/design_spec.md", ["index"], false)).toBe(false);
  });

  test("外链 / 站内路由 / 未命中 slug 的无扩展名链接不接管", () => {
    const slugs = ["index", "guide"];
    expect(acceptsWikiBodyLink("https://example.com/a.md", slugs, true)).toBe(false);
    expect(acceptsWikiBodyLink("mailto:a@b.c", slugs, true)).toBe(false);
    expect(acceptsWikiBodyLink("other-page", slugs, true)).toBe(false);
    expect(acceptsWikiBodyLink("#anchor", slugs, true)).toBe(false);
  });
});
