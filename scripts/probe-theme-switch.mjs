// 双主题验证（v2 data-theme 机制 + 三态 + FOUC + token 命中 + 桥接 utility 换值）。
//
// 覆盖单测验不到的真实浏览器行为：
//   Part 1（静态）:index.html FOUC inline script 存在（读 localStorage["theme"] +
//     prefers-color-scheme → 首帧前注入 <html data-theme> + .dark class + 背景色）。
//   Part 2（运行时，无需登录）:goto 后写入 localStorage theme 并 reload（FOUC 脚本首帧前读
//     新值）→ 验 v2 双轨（data-theme 属性 + .dark class 三态同步）+ getComputedStyle
//     (documentElement).backgroundColor 命中 --bg-base 值（light #f2f2f7 / dark #000000）
//     + v2 语义 token 与 Terminal ANSI 两态值 + 桥接 utility（v1 名 bg-surface-raised →
//     var(--bg-elevated)）两态换值 + meta theme-color 由 theme.ts 根 effect 更新。
//   Part 3（登录后设置弹窗）:ActivityBar 设置按钮 → SettingsDialog → theme SegmentedControl
//     点 Light/Dark/System → 验双轨实时切换 + system 跟随系统偏好实时变化。
//
// 密码自读（config.yaml → api environ），不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-theme-switch.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
// index.css `html { background-color: var(--bg-base) }` 的两态值（FOUC 内联同值）。
const LIGHT_BG = "rgb(242, 242, 247)"; // #f2f2f7
const DARK_BG = "rgb(0, 0, 0)"; // #000000

// v2 语义 token（tokens.json：$value=浅 / mode.dark=深）+ Terminal xterm 外壳 token
//（--terminal-* 16 色沿用 v1 双主题校准值；--bg-codeblock 双主题同 var 换值）。
// readTerminalTheme（SessionDetailRoute）读 --c-primary/--bg-codeblock/--ink-1/--terminal-*。
const TOKEN_KEYS = [
  "--ink-1",
  "--c-primary",
  "--bg-base",
  "--bg-codeblock",
  "--terminal-black",
  "--terminal-bright-black",
  "--terminal-red",
  "--terminal-bright-red",
  "--terminal-green",
  "--terminal-bright-green",
  "--terminal-yellow",
  "--terminal-bright-yellow",
  "--terminal-blue",
  "--terminal-bright-blue",
  "--terminal-magenta",
  "--terminal-bright-magenta",
  "--terminal-cyan",
  "--terminal-bright-cyan",
  "--terminal-white",
  "--terminal-bright-white",
];
const LIGHT_TOKENS = {
  "--ink-1": "#1c1c1e",
  "--c-primary": "#007aff",
  "--bg-base": "#f2f2f7",
  "--bg-codeblock": "#f6f6f8",
  "--terminal-black": "#1e293b",
  "--terminal-bright-black": "#64748b",
  "--terminal-red": "#dc2626",
  "--terminal-bright-red": "#ef4444",
  "--terminal-green": "#16a34a",
  "--terminal-bright-green": "#22c55e",
  "--terminal-yellow": "#ca8a04",
  "--terminal-bright-yellow": "#eab308",
  "--terminal-blue": "#2563eb",
  "--terminal-bright-blue": "#1d4ed8",
  "--terminal-magenta": "#9333ea",
  "--terminal-bright-magenta": "#a855f7",
  "--terminal-cyan": "#0891b2",
  "--terminal-bright-cyan": "#06b6d4",
  "--terminal-white": "#64748b",
  "--terminal-bright-white": "#0f1520",
};
const DARK_TOKENS = {
  "--ink-1": "#f2f2f7",
  "--c-primary": "#0a84ff",
  "--bg-base": "#000", // CSSOM 序列化把 #000000 压成 #000
  "--bg-codeblock": "#0d0d0f",
  "--terminal-black": "#0f172a",
  "--terminal-bright-black": "#334155",
  "--terminal-red": "#f87171",
  "--terminal-bright-red": "#fca5a5",
  "--terminal-green": "#4ade80",
  "--terminal-bright-green": "#86efac",
  "--terminal-yellow": "#fbbf24",
  "--terminal-bright-yellow": "#fde68a",
  "--terminal-blue": "#60a5fa",
  "--terminal-bright-blue": "#93c5fd",
  "--terminal-magenta": "#c084fc",
  "--terminal-bright-magenta": "#d8b4fe",
  "--terminal-cyan": "#22d3ee",
  "--terminal-bright-cyan": "#67e8f9",
  "--terminal-white": "#cbd5e1",
  "--terminal-bright-white": "#f1f5f9",
};

let passCount = 0;
let failCount = 0;
function ok(cond, msg) {
  if (cond) {
    passCount++;
    console.log(`  ✓ ${msg}`);
  } else {
    failCount++;
    console.error(`  ✗ ${msg}`);
  }
}

// ── Part 1:静态（index.html FOUC script + 无内联背景 style）────────────────────
console.log("Part 1: FOUC 静态检查");
const html = await (await fetch(`${ORIGIN}/`)).text();
ok(/localStorage\.getItem\("theme"\)/.test(html), "FOUC script 读 localStorage[theme]");
ok(/prefers-color-scheme: dark/.test(html), "FOUC script 用 prefers-color-scheme 解析 system");
ok(
  /dataset\.theme = dark \? "dark" : "light"/.test(html),
  "FOUC script 首帧注入 <html data-theme>",
);
ok(
  /classList\.add\("dark"\)/.test(html),
  "FOUC script 首帧注入 <html>.dark class（shadcn 兼容轨）",
);

// ── Part 2:运行时三态 + FOUC + 双轨 + token 命中（无需登录）────────────────────
console.log("Part 2: 运行时三态双轨 + token 命中 + 桥接 utility 换值");
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
const page = await ctx.newPage();

async function gotoWithTheme(theme, colorScheme) {
  await page.emulateMedia({ colorScheme });
  await page.goto(`${ORIGIN}/`);
  // 首次 goto 用旧 theme；写入目标 theme 后 reload，让 FOUC 脚本在首帧前读新值。
  await page.evaluate((t) => {
    if (t === null) localStorage.removeItem("theme");
    else localStorage.setItem("theme", t);
  }, theme);
  await page.reload();
  await page.waitForLoadState("load");
}

async function snapshot() {
  return page.evaluate(() => {
    const bg = getComputedStyle(document.documentElement).backgroundColor;
    const meta = document.querySelector('meta[name="theme-color"]');
    return {
      dataTheme: document.documentElement.dataset.theme ?? null,
      dark: document.documentElement.classList.contains("dark"),
      bg,
      meta: meta?.getAttribute("content") ?? null,
    };
  });
}

async function readTokenSnapshot() {
  return page.evaluate((keys) => {
    const cs = getComputedStyle(document.documentElement);
    const out = {};
    for (const k of keys) out[k] = cs.getPropertyValue(k).trim();
    return out;
  }, TOKEN_KEYS);
}

// 桥接 utility 换值验证：v1 语义名 bg-surface-raised 在 @theme inline 桥接到 var(--bg-elevated)，
// 旧页面（~250 处 v1 utility）不改动即随 data-theme 换新外观——抽一个探针元素读两态 computed。
async function bridgeSnapshot() {
  return page.evaluate(() => {
    const el = document.createElement("div");
    el.className = "bg-surface-raised";
    el.style.display = "none";
    document.body.appendChild(el);
    const color = getComputedStyle(el).backgroundColor;
    el.remove();
    return color;
  });
}

function assertTokens(label, actual, expected) {
  for (const k of TOKEN_KEYS) {
    ok(actual[k] === expected[k], `${label} ${k}=${actual[k]} 命中 ${expected[k]}`);
  }
}

// 滚动条 thumb 对比度（§6.84 2027-01-01 拍板）：token 两态名值 + 对主要背景 ≥3:1
// （WCAG 2.1 非文本对比度）。token 是 oklch，浏览器 ComputedStyle 序列化会把 0.6 压成 60%
// ——断言用物化后的 sRGB 像素判色值（不锁序列化文本）。
const SCROLLBAR_THUMB_TOKENS = {
  light: { thumb: "rgb(128, 128, 128)", hover: "rgb(99, 99, 99)" },
  dark: { thumb: "rgb(137, 137, 137)", hover: "rgb(164, 164, 164)" },
};
const CONTRAST_BGS = {
  light: ["#ffffff", "#f2f2f7", "#f6f6f8", "#e9e9eb"],
  dark: ["#000000", "#0d0d0f", "#1c1c1e", "#2c2c2e", "#3a3a3c"],
};
function parseRgb(s) {
  const m = s.match(/rgba?\((\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)/);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function relLum([r, g, b]) {
  const lin = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
// 把 oklch 序列化值（`oklch(60% 0 0)` 或 `oklch(0.6 0 0)`）换算成 sRGB 像素：
// L 的百分比/小数两式都认；无彩度灰（C=0）→ 各通道相等 = gamma(L³)。
function oklchGrayToRgb(s) {
  const m = s.match(/oklch\(\s*([\d.]+)(%?)\s+0\s+0\s*\)/);
  if (!m) return null;
  const L = m[2] === "%" ? Number(m[1]) / 100 : Number(m[1]);
  const lin = Math.min(1, Math.max(0, L ** 3));
  const g = lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055;
  const v = Math.round(g * 255);
  return `rgb(${v}, ${v}, ${v})`;
}
// 浏览器 computed color 现代序列化可能保留 oklch()（不转 rgb）；两种都归一成 rgb。
function colorToRgb(s) {
  if (/^rgba?\(/.test(s)) return s;
  return oklchGrayToRgb(s) ?? s;
}
async function assertScrollbarThumbContrast(label, expectedTokens) {
  // token 消费面：元素 background 物化（直接走 getComputedStyle，与滚动条伪元素同源）。
  const used = await page.evaluate(() => {
    const el = document.createElement("div");
    el.style.cssText = "display:none;background:var(--scrollbar-thumb)";
    const hover = document.createElement("div");
    hover.style.cssText = "display:none;background:var(--scrollbar-thumb-hover)";
    document.body.append(el, hover);
    const out = {
      thumb: getComputedStyle(el).backgroundColor,
      hover: getComputedStyle(hover).backgroundColor,
    };
    el.remove();
    hover.remove();
    return out;
  });
  const thumbRgb = colorToRgb(used.thumb);
  const hoverRgb = colorToRgb(used.hover);
  ok(
    thumbRgb === expectedTokens.thumb && hoverRgb === expectedTokens.hover,
    `${label} --scrollbar-thumb=${thumbRgb}（${used.thumb}）/ hover=${hoverRgb}（${used.hover}）命中 ${expectedTokens.thumb} / ${expectedTokens.hover}`,
  );
  const fg = parseRgb(thumbRgb);
  const crs = CONTRAST_BGS[label].map((h) => {
    const bg = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const a = relLum(fg);
    const b = relLum(bg);
    return [h, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)];
  });
  const [minBg, minCr] = crs.reduce((a, b) => (b[1] < a[1] ? b : a));
  ok(minCr >= 3, `${label} thumb 对全部主要背景 ≥3:1（最低 ${minBg} ${minCr.toFixed(2)}:1）`);
}

await gotoWithTheme("light", "light");
let s = await snapshot();
ok(s.dataTheme === "light", "light:html data-theme=light");
ok(!s.dark, "light:html 无 .dark");
ok(s.bg === LIGHT_BG, `light:html bg=${s.bg} 命中 ${LIGHT_BG}`);
assertTokens("light", await readTokenSnapshot(), LIGHT_TOKENS);
const bridgeLight = await bridgeSnapshot();
await assertScrollbarThumbContrast("light", SCROLLBAR_THUMB_TOKENS.light);

await gotoWithTheme("dark", "dark");
s = await snapshot();
ok(s.dataTheme === "dark", "dark:html data-theme=dark");
ok(s.dark, "dark:html 有 .dark");
ok(s.bg === DARK_BG, `dark:html bg=${s.bg} 命中 ${DARK_BG}`);
assertTokens("dark", await readTokenSnapshot(), DARK_TOKENS);
const bridgeDark = await bridgeSnapshot();
await assertScrollbarThumbContrast("dark", SCROLLBAR_THUMB_TOKENS.dark);
ok(
  bridgeLight === "rgb(255, 255, 255)" && bridgeDark === "rgb(28, 28, 30)",
  `桥接 bg-surface-raised 两态换值（light ${bridgeLight} / dark ${bridgeDark} = var(--bg-elevated)）`,
);

await gotoWithTheme(null, "dark");
s = await snapshot();
ok(s.dataTheme === "dark" && s.dark, "system + 系统 dark:双轨均 dark");
ok(s.bg === DARK_BG, `system dark:html bg=${s.bg} 命中 ${DARK_BG}`);

await gotoWithTheme(null, "light");
s = await snapshot();
ok(s.dataTheme === "light" && !s.dark, "system + 系统 light:双轨均 light");
ok(s.bg === LIGHT_BG, `system light:html bg=${s.bg} 命中 ${LIGHT_BG}`);

// meta theme-color：theme.ts 根 effect（ThemeSync）挂载后按 resolved 更新。
await gotoWithTheme("light", "light");
await page.waitForFunction(
  () => document.querySelector('meta[name="theme-color"]')?.getAttribute("content") === "#f2f2f7",
  null,
  { timeout: 5000 },
);
ok(true, "light:meta theme-color → #f2f2f7（ThemeSync 根 effect）");
await gotoWithTheme("dark", "dark");
await page.waitForFunction(
  () => document.querySelector('meta[name="theme-color"]')?.getAttribute("content") === "#000000",
  null,
  { timeout: 5000 },
);
ok(true, "dark:meta theme-color → #000000（ThemeSync 根 effect）");

// ── Part 3:登录 + 设置弹窗三态切换 ─────────────────────────────────────────────
console.log("Part 3: 设置弹窗三态切换");
await page.goto(`${ORIGIN}/`);
await page.getByLabel("Access password").fill(await readAppPassword());
await page.getByRole("button", { name: "Sign in" }).click();
await page.waitForSelector("nav[aria-label]", { timeout: 10000 });

// 桌面 ActivityBar 设置按钮（aria-label = nav.settings = "Settings"）→ 居中 SettingsDialog。
// Dialog 两层结构（决策 48）：root view = 设置行列表，点「Appearance」行进外观 detail。
await page.getByRole("button", { name: "Settings", exact: true }).click();
await page.getByRole("button", { name: /^Appearance/ }).click();
// 2026-12-04 起外观 detail = Apple 设置勾选行列表（ChoiceListDetail：role=radiogroup + radio 行），
// 不再是 .segc / tablist（旧断言过期，按当前契约改）。
const seg = page.getByRole("radiogroup", { name: "Appearance" });
await seg.waitFor({ timeout: 5000 });

const dualTrack = () =>
  page.evaluate(() => ({
    dataTheme: document.documentElement.dataset.theme ?? null,
    dark: document.documentElement.classList.contains("dark"),
  }));

await seg.getByRole("radio", { name: "Light" }).click();
await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
ok(!(await dualTrack()).dark, "设置点 Light → data-theme=light 且无 .dark");

await seg.getByRole("radio", { name: "Dark" }).click();
await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
ok((await dualTrack()).dark, "设置点 Dark → data-theme=dark 且有 .dark");

// System：切系统偏好（emulateMedia colorScheme）→ 双轨实时跟随（matchMedia change）。
await seg.getByRole("radio", { name: "System" }).click();
await page.emulateMedia({ colorScheme: "dark" });
await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
ok((await dualTrack()).dark, "设置点 System + 系统切 dark → 双轨实时 dark");
await page.emulateMedia({ colorScheme: "light" });
await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
ok(!(await dualTrack()).dark, "设置点 System + 系统切 light → 双轨实时 light");

await browser.close();
console.log(`\n${passCount} pass, ${failCount} fail`);
if (failCount > 0) process.exit(1);
