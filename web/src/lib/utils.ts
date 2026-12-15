import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge 不认识 @theme 自定义字号（text-title / text-callout / text-large-title 等），
// 会把它们当 text-color 与随后的 text-ink-* 冲突丢弃（实测 cn("text-large-title …
// text-ink-title") → 字号类被吃掉，大标题退化成继承字号）。注册自定义字号值到 font-size
// 组，保证「字号 + 颜色」可安全共存。
/** @theme 自定义圆角档（index.css 物化），twMerge 需要知道它们与数字档同组。 */
const RADIUS_SEMANTIC_VALUES = [
  "card",
  "input",
  "menu",
  "sheet",
  "dialog",
  "segmented",
  "thumb",
  "pill",
  "glyph",
] as const;

/** 方向/逻辑角圆角的 twMerge 组名（rounded-t-input / rounded-br-card …）——只注册 base
 *  `rounded` 组时，方向写法会被当成未知值，与数字档不同组、合并时不互斥。 */
const RADIUS_SIDE_GROUPS = [
  "rounded-s",
  "rounded-e",
  "rounded-t",
  "rounded-r",
  "rounded-b",
  "rounded-l",
  "rounded-ss",
  "rounded-se",
  "rounded-es",
  "rounded-ee",
  "rounded-tl",
  "rounded-tr",
  "rounded-br",
  "rounded-bl",
] as const;

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      // @theme 自定义圆角档同样要注册，否则 cn() 里 rounded-card/-menu/… 与 base 的
      // rounded-* 不同组、不互相覆盖（frontend-notes §11 家族）。
      rounded: [{ rounded: RADIUS_SEMANTIC_VALUES }],
      ...Object.fromEntries(
        RADIUS_SIDE_GROUPS.map((group) => [group, [{ [group]: RADIUS_SEMANTIC_VALUES }]]),
      ),
      "font-size": [
        {
          text: [
            "large-title",
            "title",
            "body",
            "callout",
            "subhead",
            "footnote",
            "caption",
            "micro",
            // iOS 26 字阶重建新增（Title 1/2/3）+ 桌面紧凑档（frontend-notes §40）
            "title-1",
            "title-2",
            "title-3",
            "large-title-compact",
            "title-1-compact",
            "title-2-compact",
            "title-3-compact",
            "title-compact",
            "body-compact",
            "callout-compact",
            "subhead-compact",
            "footnote-compact",
          ],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Token counts render in compact K/M units (12.3K, 1.2M) — tokens routinely run
// thousands-to-millions and the compact form is far more scannable than comma
// grouping. en-US forces K/M (not 万/亿) regardless of the app locale.
const tokenCountFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatTokenCount(n: number): string {
  return tokenCountFormatter.format(n);
}

// Compact wall-clock duration: 340ms · 4.2s · 5m 47s · 1h 12m.
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.floor(ms / 1000);
  if (ms < 3_600_000) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}m ${s}s`;
  }
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return `${h}h ${m}m`;
}
