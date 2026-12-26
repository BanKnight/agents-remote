import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { MARKDOWN_COMPONENTS } from "./markdown-components";
import { ContentExpandProvider } from "./content-expand";
import { CHAT_MARKDOWN_CLASS } from "./markdown-styles";

// 聊天流 assistant message parts 渲染入口。assistant-ui 的 MarkdownTextPrimitive 走同一套
// components（pre → CodeBlock）；容器 class 用聊天专用档（CHAT_MARKDOWN_CLASS，§6.68），
// Files 预览仍消费 MARKDOWN_CLASS。ContentExpandProvider 只在此启用局部放大
//（表格 / 代码块 / Mermaid / 长文本段落）；其他 MarkdownString 消费面默认不启用。
export function MarkdownText() {
  return (
    <ContentExpandProvider markdownClassName={CHAT_MARKDOWN_CLASS}>
      <MarkdownTextPrimitive
        remarkPlugins={[remarkGfm]}
        className={CHAT_MARKDOWN_CLASS}
        components={MARKDOWN_COMPONENTS}
      />
    </ContentExpandProvider>
  );
}
