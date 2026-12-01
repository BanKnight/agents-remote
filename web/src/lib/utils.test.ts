import { expect, test } from "bun:test";
import { cn } from "./utils";

// 回归防护（2026-12-01 顶部导航批次实证）：tailwind-merge 不认识 @theme 自定义字号，
// cn("text-large-title … text-ink-title") 曾把字号类当 text-color 冲突丢弃（大标题退化成
// 继承字号）。utils.ts 用 extendTailwindMerge 注册自定义字号值后，字号与颜色必须共存。
test("cn keeps custom @theme font sizes alongside text colors", () => {
  expect(cn("text-large-title font-extrabold text-ink-title")).toBe(
    "text-large-title font-extrabold text-ink-title",
  );
  expect(cn("text-title", "text-ink-3")).toBe("text-title text-ink-3");
  expect(cn("text-subhead font-semibold text-primary")).toBe(
    "text-subhead font-semibold text-primary",
  );
});

// 自定义圆角档（--radius-menu = 14px）同一回归面：rounded-menu 必须与 base 的
// rounded-* 同组互覆盖，否则弹出层圆角会按 CSS 源序随机胜出。
test("cn merges custom @theme radius with base radius utilities", () => {
  expect(cn("rounded-xl rounded-menu")).toBe("rounded-menu");
  expect(cn("rounded-menu", "rounded-2xl")).toBe("rounded-2xl");
});

test("cn still merges same-group utilities (surgical override)", () => {
  // 同组覆盖语义不变：后传字号/颜色覆盖前者。
  expect(cn("text-title", "text-callout")).toBe("text-callout");
  expect(cn("text-ink-1", "text-primary")).toBe("text-primary");
});
