import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { MARKDOWN_COMPONENTS } from "./markdown-components";
import { CHAT_MARKDOWN_CLASS } from "./markdown-styles";

// 聊天流 assistant message parts 渲染入口。assistant-ui 的 MarkdownTextPrimitive 走同一套
// components（pre → CodeBlock）；容器 class 用聊天专用档（CHAT_MARKDOWN_CLASS，§6.68），
// Files 预览仍消费 MARKDOWN_CLASS。
export function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      className={CHAT_MARKDOWN_CLASS}
      components={MARKDOWN_COMPONENTS}
    />
  );
}
