#!/usr/bin/env bun
// iOS 26/27「已安装 PWA 顶部系统模糊」修复的结构探针——锁「让开」（top clearance）方案
// （2026-12-10 真机 A/B 定稿；决策与机制见 redesign-v2 §6.47 / frontend-notes §51）。
//
// 真机 A/B 结论：最顶实底 fixed 条单独**无效**（实验 1 胶囊仍被盖），「让开」单独即有效
// （实验 2 正常）。故方案 = 只在 iOS standalone 下给 --shell-safe-area-top 加 1.25rem，
// 实底条已删。
//
// 为什么必须探针：生效形态（standalone + iOS WebKit）在 Chromium 里**模拟不了**
// ——CDP `Emulation.setEmulatedMedia` 不认 `display-mode`（实测前后 matchMedia 恒
// false），Linux 无 WebKit 依赖。真机行为交用户验收；探针锁唯一可自动化的回归面：
//   ① 普通浏览器形态**零回归**：--shell-safe-area-top 解析为 0px 原样（多看 / 桌面 /
//      Safari 标签页都不能吃到这 20px）；
//   ② 规则挂在 @media (display-mode: standalone) > @supports
//      (-webkit-touch-callout: none) > :root 之下（双门控：Android / 桌面 PWA 无此
//      系统层，少 @supports 会白丢 1.25rem）；
//   ③ 补量恰为 +1.25rem（模糊带实测最深渗入 ~20px）；
//   ④ 已无残存 #status-bg 实底条（A/B 否证后删除；防止回潮）。
//
// 用法：bun scripts/probe-ios-pwa-top-clearance.mjs（dev web 43012 在跑即可，无鉴权需求）。

import { chromium } from "@playwright/test";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

/**
 * 在全部样式表里找 `:root { --shell-safe-area-top }` 的所有声明，返回
 * { conditionChain, raw }[]（顶层默认值 chain=[] 与 standalone 覆盖值都在内）。
 */
const readClearanceRules = () => {
  const found = [];
  const walk = (rules, chain) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
        const cond =
          rule instanceof CSSMediaRule
            ? `@media ${rule.conditionText}`
            : `@supports ${rule.conditionText}`;
        walk(rule.cssRules, [...chain, cond]);
        continue;
      }
      if (rule instanceof CSSStyleRule && rule.selectorText.trim() === ":root") {
        const raw = rule.style.getPropertyValue("--shell-safe-area-top").trim();
        if (raw) found.push({ conditionChain: chain, raw });
      }
    }
  };
  for (const sheet of document.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // 跨源 sheet 不可读
    }
    walk(rules, []);
  }
  return found;
};

/**
 * 页面首载会被 index.html 的 SW 版本清理脚本（`CV` 提版）重载一次，evaluate 可能撞上
 * 导航销毁执行上下文。带重试直到上下文稳定。
 */
const evaluateWithRetry = async (page, fn, attempts = 6) => {
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await page.evaluate(fn);
    } catch (err) {
      if (!/Execution context was destroyed|navigation/i.test(String(err))) throw err;
      await page.waitForLoadState("load").catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error("page never stabilised after SW reload");
};

const browser = await chromium.launch();
try {
  const page = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await page.goto(ORIGIN, { waitUntil: "load" });

  // ① 普通浏览器形态零回归：Chromium 命中不了 standalone，computed 必须是 0px 原样。
  const resolved = await evaluateWithRetry(page, () =>
    getComputedStyle(document.documentElement).getPropertyValue("--shell-safe-area-top").trim(),
  );
  record(
    "non-standalone: no extra top clearance applied (visual zero-regression)",
    resolved === "0px",
    `--shell-safe-area-top=${resolved}`,
  );

  const rules = await evaluateWithRetry(page, readClearanceRules);
  // 只看「带条件门控」的那条（顶层默认值 chain=[] 是基线，不算覆盖规则）。
  const rule =
    rules.find(
      (r) =>
        r.conditionChain.some((c) => c.includes("display-mode: standalone")) &&
        r.conditionChain.some((c) => c.includes("-webkit-touch-callout")),
    ) ?? rules.find((r) => r.conditionChain.length > 0);

  // ② 双门控：standalone 媒体查询 + iOS WebKit @supports 同时在场。
  const chain = rule?.conditionChain ?? [];
  record(
    "clearance rule nested under standalone media + iOS WebKit @supports (double gate)",
    chain.some((c) => c.includes("display-mode: standalone")) &&
      chain.some((c) => c.includes("-webkit-touch-callout")),
    `chain=${JSON.stringify(chain)}`,
  );

  // ③ 补量 = env(safe-area-inset-top) + 1.25rem（= 20px，覆盖实测最深渗入）。
  const padPx = (() => {
    const raw = rule?.raw ?? "";
    if (!raw.includes("env(safe-area-inset-top")) return null;
    const m = raw.match(/\+\s*([\d.]+)(px|rem)/);
    if (!m) return null;
    return m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1]);
  })();
  record(
    "clearance = env(safe-area-inset-top) + 1.25rem (≥20px covers deepest measured bleed)",
    padPx !== null && padPx >= 20,
    `raw=${rule?.raw ?? "none"} → ${padPx ?? "NaN"}px`,
  );

  // ④ 已无残存 #status-bg 实底条（A/B 否证后删除；防回潮）。
  const shimGone = await evaluateWithRetry(
    page,
    () => document.getElementById("status-bg") === null,
  );
  record("no leftover #status-bg solid-bar element (A/B disproved it)", shimGone);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length > 0 ? 1 : 0);
