// 统一 markdown 容器样式。聊天流（assistant-ui）与 Files 预览（react-markdown）共用。
//
// block code 的样式由 CodeBlock 自带（容器背景 / 语言标签 / 复制按钮 / Prism 渲染），
// 故这里不再挂 [&_pre] 选择器；只保留 inline code（行内 `code`）的浅背景，并用
// [&_pre_code] 把 CodeBlock 内的 code 重置为透明，避免行内样式污染 Prism 输出。
// [overflow-wrap:anywhere]（第九轮）：容器级长词断行——无空格超长 URL 等串不撑破容器。
// overflow-wrap 可继承，一处声明覆盖全部后代；anywhere 把断点计入 min-content（比 break-word
// 在嵌套约束链下更稳）。仅词超容器宽时介入，正常文本零视觉变化。
// [&>*:first-child]:mt-0（2026-10-12 真机反馈② review P2 收编单源）：首块标题（h1 mt-4）与
// 消费方容器 padding 叠加出异常顶隙（聊天流气泡 py-3、Files 预览 p-4/sm:p-6）——容器自带
// padding 即足够，首元素 margin-top 压平。收在 MARKDOWN_CLASS 单源 = 聊天流与文件预览两端
// 统一生效；特异性 (0,2,0) 高于下方 [&_h1]:mt-4（0,1,1），frontmatter 在场时首子是
// FrontmatterCard dl（无 mt）天然无感。
export const MARKDOWN_CLASS =
  "text-sm leading-relaxed text-on-surface [overflow-wrap:anywhere] [&>*:first-child]:mt-0 " +
  "[&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-bold " +
  "[&_h2]:mt-3 [&_h2]:mb-2 [&_h2]:text-callout [&_h2]:font-bold " +
  "[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold " +
  "[&_p]:mb-2 " +
  "[&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 " +
  "[&_ol]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 " +
  "[&_li]:mb-1 " +
  "[&_code]:rounded [&_code]:bg-surface-inset/60 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-caption " +
  "[&_pre_code]:bg-transparent [&_pre_code]:px-0 [&_pre_code]:py-0 " +
  "[&_a]:text-primary [&_a]:underline " +
  "[&_blockquote]:border-l-2 [&_blockquote]:border-neutral-line [&_blockquote]:pl-3 [&_blockquote]:text-on-surface-muted " +
  "[&_hr]:my-3 [&_hr]:border-neutral-line";

// 聊天流专用 markdown 容器样式（redesign-v2 §6.68）：iOS 参考截图方向的 HIG 字阶
// —— 正文 17/22（桌面紧凑档 13/16 显式双写），标题按 HIG Title 档位递进，段间距 12/8。
// 与 MARKDOWN_CLASS 分开维护：Files 预览与既有探针依赖 MARKDOWN_CLASS 的 text-sm/标题档，
// 不能因聊天流调整而联动（两处消费场景的密度档本就不同）。
export const CHAT_MARKDOWN_CLASS =
  "text-body text-on-surface sm:text-body-compact [overflow-wrap:anywhere] " +
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 " +
  "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-title-2 [&_h1]:font-bold [&_h1]:sm:text-title-2-compact " +
  "[&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-title-3 [&_h2]:font-bold [&_h2]:sm:text-title-3-compact " +
  "[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-title [&_h3]:font-semibold [&_h3]:sm:text-title-compact " +
  "[&_p]:mb-3 [&_p]:sm:mb-2 " +
  "[&_ul]:mb-3 [&_ul]:sm:mb-2 [&_ul]:list-disc [&_ul]:pl-5 " +
  "[&_ol]:mb-3 [&_ol]:sm:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 " +
  "[&_li]:mb-1.5 [&_li]:sm:mb-1 " +
  "[&_code]:rounded-glyph [&_code]:bg-surface-inset/60 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-footnote [&_code]:sm:text-caption " +
  "[&_pre_code]:bg-transparent [&_pre_code]:px-0 [&_pre_code]:py-0 " +
  // 代码块保留 CodeBlock PRE_STYLE 的 12/1.6（[&_code] 的 footnote/caption 会
  // 直接命中 <pre><code> 并盖过继承自 pre 的内联样式，导致移动端代码块变 13/18、
  // 桌面行高偏离；更高特异性的 pre code 规则压回）。
  "[&_pre_code]:text-[0.75rem] [&_pre_code]:leading-[1.6] " +
  "[&_a]:text-primary [&_a]:underline " +
  "[&_blockquote]:border-l-2 [&_blockquote]:border-neutral-line [&_blockquote]:pl-3 [&_blockquote]:text-on-surface-muted " +
  "[&_hr]:my-4 [&_hr]:sm:my-3 [&_hr]:border-neutral-line";
