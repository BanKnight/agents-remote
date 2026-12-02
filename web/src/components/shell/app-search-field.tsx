import { forwardRef, type ReactNode } from "react";

import { SearchField } from "glisse";

import { cn } from "../../lib/utils";

/**
 * 页面级搜索壳单源(2026-12-02 控件度量批,redesign-v2 §6.24):glisse `SearchField`
 * (iOS 26 原生搜索形态 = 玻璃场 + 放大镜 + 有词即现的清空钮,替代原生
 * `type=search` 的取消键)校到 Apple 实测档——移动 36/r10/17px、桌面 ≥1024 32/13px,
 * 几何覆写在 index.css unlayered 区 `.lg-input.app-search`(glisse 无 layer,
 * @layer 内声明永远输——frontend-notes §38)。
 *
 * 契约:`value` + `onValueChange`(glisse 无 onChange);ref 透传到原生 input
 * (⌘F 聚焦消费方);`aria-label` 必传(无可见 label);`compact` = size="sm"
 * 28/13(侧栏 / 聊天头);`trailing` 承载 ⌘F 之类尾提示。旧 `.psearch`/`.msearch`
 * 38/12/14 自绘壳随本组件退役。
 */
export const AppSearchField = forwardRef<
  HTMLInputElement,
  {
    ariaLabel: string;
    placeholder: string;
    value: string;
    onValueChange: (value: string) => void;
    className?: string;
    /** 字段远端尾提示(如桌面 ⌘F 角标)。 */
    trailing?: ReactNode;
    /** 紧凑档(28 高 / 13px):侧栏、聊天头等非一级页语境。 */
    compact?: boolean;
    autoFocus?: boolean;
  }
>(function AppSearchField(
  { ariaLabel, placeholder, value, onValueChange, className, trailing, compact, autoFocus },
  ref,
) {
  return (
    <SearchField
      aria-label={ariaLabel}
      autoFocus={autoFocus}
      className={cn("app-search", className)}
      onValueChange={onValueChange}
      placeholder={placeholder}
      ref={ref}
      size={compact ? "sm" : undefined}
      trailing={trailing}
      value={value}
    />
  );
});
