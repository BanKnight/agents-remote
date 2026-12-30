// 面板级空态 / 错误态共享原语（§6.82）：独立轻模块，会话路由等非文件面直接消费，
// 不把 file-browser 的依赖图（markdown / upload-queue / dialogs / file-editor）带进静态 chunk。
// 旧消费方从 file-browser 的 re-export 继续可用。

import type { ReactNode } from "react";
import { shellSurfaceClasses } from "../shell/shell-primitives";

type ResourceStatePanelProps = {
  children?: ReactNode;
  message?: ReactNode;
  title?: ReactNode;
  tone?: "danger" | "dashed" | "inset" | "warning";
};

export function ResourceStatePanel({
  children,
  message,
  title,
  tone = "dashed",
}: ResourceStatePanelProps) {
  const isCompact = tone === "inset" || tone === "danger" || tone === "warning";
  const surfaceClass = shellSurfaceClasses[tone];
  // 面板级错误/空态（§6.82）：圆角走 card 档（20）、标题 16→15 紧凑档、正文 footnote（13/18），
  // 颜色只用对比度校正的语义 token（error/warning-text）与 v2 ink 层。
  const toneText =
    tone === "danger" ? "text-error-text" : tone === "warning" ? "text-warning-text" : null;
  const titleColor = toneText ?? "text-ink-1";
  const messageColor = toneText ?? "text-ink-2";
  return (
    <div
      className={`min-w-0 rounded-card p-4 ${isCompact ? "" : "text-center sm:p-6"} ${surfaceClass}`}
      role={tone === "danger" ? "alert" : undefined}
    >
      {title ? (
        <p className={`text-callout font-semibold sm:text-title-3-compact ${titleColor}`}>
          {title}
        </p>
      ) : null}
      {message ? <p className={`mt-2 text-footnote ${messageColor}`}>{message}</p> : null}
      {children}
    </div>
  );
}
