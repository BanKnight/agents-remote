import { createContext, useContext } from "react";
import type { Components } from "react-markdown";
import { CodeBlock } from "./CodeBlock";
import { ExpandableParagraph, ExpandableTable } from "./content-expand";
import { ImageThumb } from "../ui/image-lightbox";
import { isRelativeFileHref } from "../files/relative-md-link";

// react-markdown / assistant-ui 共用的 components override。
//
// pre override 是两条管线的统一点：从 hast AST 提取 code 文本 + 语言标记，
// 一律渲染 <CodeBlock>，使聊天流气泡、tool_result、ExitPlanMode、AskUserQuestion preview
// 与 Files 预览的代码块视觉完全一致。table/th/td 保持与原聊天流一致的紧凑表格样式。
// img override：图片缩略图 + lightbox（ImageViewer 手势），聊天流与 Files md 预览共用。
//
// HtmlRenderContext：CodeBlock 的 html「渲染」按钮回调（→ 工作台 render tab）。
// 模块级 MARKDOWN_COMPONENTS 内组件经 useContext 响应 Provider——聊天流在
// ClaudeSessionDetailRoute 根部 Provider 提供开启动作；Files md 预览无 Provider，
// 按钮自然隐藏（html 代码块在文件预览里有 render mode 兜底，无需跳 tab）。
export const HtmlRenderContext = createContext<((html: string) => void) | null>(null);

// MarkdownLinkContext：相对链接的接管契约。Provider 缺省 = 相对链接保持浏览器默认行为
//（同 HtmlRenderContext 的优雅降级）；接 Provider 的容器语义 = 打开 href 指向的项目文件
//（文件预览以当前文件目录、会话面板与 wiki 阅读器以项目根为解析基准）。
// - open：打开 href（原样，未 resolve）——解析责任在 Provider 侧，用 resolveRelativeFilePath
//   （../files/relative-md-link）闭进回调；
// - accepts（可选）：是否接管该 href 的判定；缺省 = isRelativeFileHref（带扩展名的相对文件
//   路径）。wiki 阅读器需要接管裸 slug（guide / ./guide）时提供自定义判定，否则裸 slug 在
//   a 组件门控阶段就被拒、永远到不了 Provider。
export type MarkdownLinkHandler = {
  open: (href: string) => void;
  accepts?: (href: string) => boolean;
};

export const MarkdownLinkContext = createContext<MarkdownLinkHandler | null>(null);

function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  if (!src) return null;
  return <ImageThumb alt={alt} src={src} />;
}

type HastNode = {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
};

function collectText(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  if (node.children) return node.children.map(collectText).join("");
  return "";
}

function extractCodeBlock(
  node: HastNode | undefined,
): { code: string; language: string | undefined } | null {
  if (!node?.children) return null;
  const codeNode = node.children.find((child) => child.tagName === "code");
  if (!codeNode) return null;
  const className = codeNode.properties?.className;
  const classes = Array.isArray(className) ? className : [className];
  const language = classes
    .find((c): c is string => typeof c === "string" && c.startsWith("language-"))
    ?.replace("language-", "");
  return { code: collectText(codeNode), language };
}

// 判断 markdown 链接是否为外部域名 → 决定是否 target="_blank" 新标签打开。
// currentHostname 默认渲染时取 window.location.hostname（部署无关，自动适配当前访问域名）；
// 作为参数暴露便于单测注入，避免依赖 DOM。
export function isExternalLink(
  href: string | undefined,
  currentHostname: string = typeof window !== "undefined" ? window.location.hostname : "",
): boolean {
  if (!href) return false;
  let url: URL;
  try {
    // 用 currentHostname 构造 base，使相对路径解析与 hostname 比对同源（测试/运行时一致）。
    url = new URL(href, `https://${currentHostname}`);
  } catch {
    return false;
  }
  // 仅 http(s) 外部链接新标签；mailto/tel/相对路径/anchor/同源都保持本页。
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  // 用 hostname（不含端口），避免同站不同端口被误判为外部。
  return url.hostname !== currentHostname;
}

export const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children, node: _node, ...rest }) => {
    const linkHandler = useContext(MarkdownLinkContext);
    if (isExternalLink(href)) {
      return (
        <a {...rest} href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    }
    // 相对链接：接 Provider 的容器按 accepts 判定接管点击（打开对应文件 / wiki 页），阻断
    // 浏览器默认导航（SPA 下 404）；无 Provider 落到裸 <a> 现行为。href 原样透传，未 resolve。
    if (
      typeof href === "string" &&
      linkHandler !== null &&
      (linkHandler.accepts?.(href) ?? isRelativeFileHref(href))
    ) {
      return (
        <a
          href={href}
          {...rest}
          onClick={(event) => {
            event.preventDefault();
            linkHandler.open(href);
          }}
        >
          {children}
        </a>
      );
    }
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  },
  p: ({ children }) => <ExpandableParagraph>{children}</ExpandableParagraph>,
  table: ({ children }) => <ExpandableTable>{children}</ExpandableTable>,
  th: ({ children }) => (
    <th className="max-w-[var(--markdown-table-cell-max)] border border-neutral-line bg-surface/50 px-2 py-1 text-left font-medium text-on-surface-soft">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="max-w-[var(--markdown-table-cell-max)] border border-neutral-line px-2 py-1 text-on-surface-soft">
      {children}
    </td>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" ? <MarkdownImage alt={alt ?? ""} src={src} /> : null,
  pre: ({ children, node }) => {
    const extracted = extractCodeBlock(node as unknown as HastNode | undefined);
    if (!extracted) return <pre>{children}</pre>;
    return <CodeBlock code={extracted.code} language={extracted.language} />;
  },
};
