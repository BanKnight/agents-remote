import {
  isRelativeFileHref,
  resolveRelativeFilePath,
  stripHashAndQuery,
} from "../files/relative-md-link";

export type WikiBodyLinkTarget = { kind: "wiki"; slug: string } | { kind: "file"; path: string };

/**
 * Wiki 阅读正文内相对链接的目标分流（03s 相对 wiki 页 vs 项目文件）：
 * 1. 先按 wiki index slug 匹配（原值 / 去 `.md` 后缀 / 去前导 `./`）→ wiki 页；
 * 2. 否则按项目根相对文件路径解析（`docs/design/design_spec.md` 等）→ 文件。
 *
 * 后端 wiki slug 是 flat slug（`WIKI_SLUG_RE` 拒 `/`），带 `/` 的相对链接只能是项目文件，
 * 不能落回 `/projects/$key/wiki/docs/...`（会 400/404 显示「Wiki 页面不存在」）。
 */
export function resolveWikiBodyLink(
  href: string,
  pageSlugs: readonly string[],
): WikiBodyLinkTarget {
  const normalized = stripHashAndQuery(href).replace(/^(\.\/)+/, "");
  const withoutMd = normalized.endsWith(".md") ? normalized.slice(0, -3) : normalized;
  if (normalized !== "" && pageSlugs.includes(normalized)) {
    return { kind: "wiki", slug: normalized };
  }
  if (withoutMd !== "" && pageSlugs.includes(withoutMd)) {
    return { kind: "wiki", slug: withoutMd };
  }
  return { kind: "file", path: resolveRelativeFilePath("", href) };
}

/**
 * wiki 正文的 MarkdownLinkContext 接管判定：
 * - 命中 wiki index slug（含裸 slug `guide` / `./guide` / `guide.md`）→ 接管（切 wiki 页）；
 * - 相对文件链接（带扩展名，`docs/a.md` 等）→ 仅在有文件打开通道时接管（无通道不静默吞掉，
 *   保留浏览器默认行为）；
 * - 其余（外链、站内路由、锚点等）不接管。
 */
export function acceptsWikiBodyLink(
  href: string,
  pageSlugs: readonly string[],
  hasFileOpener: boolean,
): boolean {
  if (resolveWikiBodyLink(href, pageSlugs).kind === "wiki") return true;
  return hasFileOpener && isRelativeFileHref(href);
}
