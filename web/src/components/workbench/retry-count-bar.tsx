// 条状重试/倒计时条（03d 原 `.count`）：AutoRetryBanner / Claude RetryIndicator / Pi retry
// 共用单源（redesign-v2 §6.83）。语义 danger tint（重试源于上游错误），标题行 live region
// 只包标题、倒计时/错误原文落在次行（放外面会被读屏逐秒朗读）。

import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";
import { shellSurfaceClasses } from "../shell/shell-primitives";
import { ShellIcon } from "../shell/icons";

export function RetryCountBar({
  title,
  meta,
  actions,
  className,
  ...rest
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "title">) {
  return (
    <div
      className={cn("rounded-input px-3 py-2.5", shellSurfaceClasses.danger, className)}
      data-retry-count-bar=""
      {...rest}
    >
      <div className="flex items-center gap-2 text-footnote font-semibold text-error-text">
        <ShellIcon className="size-4 shrink-0" name="warning-triangle" />
        <span className="min-w-0 flex-1 truncate" role="status">
          {title}
        </span>
        {actions ? <span className="flex shrink-0 items-center gap-1.5">{actions}</span> : null}
      </div>
      {meta ? (
        <div className="mt-1 flex min-w-0 items-center gap-2 text-micro text-warning-text">
          {meta}
        </div>
      ) : null}
    </div>
  );
}
