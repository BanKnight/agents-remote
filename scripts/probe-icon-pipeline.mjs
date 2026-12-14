// 图标管线探针（2026-12-03 Phosphor 单族双字重换代，spec §7.4）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 硬数据，禁截图）：
//   A. 全局不变量：每个 ShellIcon svg 都是 256 网格、fill=currentColor、实测尺寸 > 0
//      （WebKit flex 收缩隐形的回归面，frontend-notes §15⑤）。
//   B. 身份位 = fill 字形：移动底部 tab bar（项目 / 文件 / 插件）与桌面侧栏 footnav
//      （文件 / 插件 / 设置）的 svg body 必须命中注册表里对应 `*-fill` 件的 path。
//   C. 控件位 = regular 字形：设置入口齿轮按钮是 regular（不是 gear-fill）。
//
// 只读探针：不创建 / 删除任何数据。密码自读（config.yaml → api environ），不打印。
// 用法：bun scripts/probe-icon-pipeline.mjs
import { chromium } from "@playwright/test";

import { PHOSPHOR_ICONS } from "../web/src/assets/icons.ts";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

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

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

/** 页内收集所有 ShellIcon svg 的几何 / 属性 / body 指纹。
 *  指纹必须用**规范化后的完整 body**：Phosphor 同族字形前缀高度相似（file / file-text、
 *  folder / folder-plus 前 24 字符相同），截断指纹会把不同图标判成同一个。 */
function readShellIcons() {
  const head = (s) =>
    s.innerHTML
      .replace(/<\/path>/g, "")
      .replace(/\/>/g, ">")
      .replace(/\s+/g, "");
  return [...document.querySelectorAll("[data-shell-icon] svg")].map((s) => {
    const r = s.getBoundingClientRect();
    const path = s.querySelector("path");
    const pcs = path ? getComputedStyle(path) : null;
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      fill: s.getAttribute("fill"),
      viewBox: s.getAttribute("viewBox"),
      head: head(s),
      size: Number.parseFloat(getComputedStyle(s.parentElement).fontSize) || 0,
      // regular 笔画校准（2026-12-13）：svg 属性 + 内层 path 的继承实况。
      strokeWidthAttr: s.getAttribute("stroke-width"),
      strokeLinejoinAttr: s.getAttribute("stroke-linejoin"),
      strokeLinecapAttr: s.getAttribute("stroke-linecap"),
      strokeWidthComputed: pcs ? Math.round(Number.parseFloat(pcs.strokeWidth) * 100) / 100 : null,
      strokeComputed: pcs ? pcs.stroke : null,
    };
  });
}

const norm = (h) =>
  h
    .replace(/<\/path>/g, "")
    .replace(/\/>/g, ">")
    .replace(/\s+/g, "");
const bodies = Object.fromEntries(
  Object.entries(PHOSPHOR_ICONS).map(([k, v]) => [norm(v.body), k]),
);

const browser = await chromium.launch();

// ── A/B. 移动 390：tab bar 身份位 ─────────────────────────────────────────────
console.log("Part 1: 移动 390 · 全局不变量 + 底部 tab bar");
const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
const mp = await mobile.newPage();
await login(mp);
await mp.goto(`${ORIGIN}/projects`);
await mp.waitForSelector("[data-shell-icon]", { timeout: 15000 });
await mp.waitForTimeout(800);

const icons = await mp.evaluate(readShellIcons);
ok(icons.length > 5, `页面上有 ShellIcon 渲染（${icons.length} 个）`);
ok(
  icons.every((i) => i.viewBox === "0 0 256 256"),
  "全部 svg viewBox = 0 0 256 256（Phosphor 网格）",
);
ok(
  icons.every((i) => i.fill === "currentColor"),
  "全部 svg fill = currentColor（无 CSS 抹成 none）",
);
ok(
  icons.every((i) => i.w > 0 && i.h > 0),
  `全部 svg 有非零尺寸（最小 ${Math.min(...icons.map((i) => i.w))}px）`,
);

// glisse TabBar 的图标 span 是 26px（shell/mobile-primary-nav.tsx）。
const tabIcons = icons.filter((i) => i.w === 26).map((i) => bodies[i.head]);
ok(tabIcons.includes("folder-fill"), `tab「项目」= folder fill（实际 ${tabIcons.join(",")}）`);
ok(tabIcons.includes("file-fill"), "tab「文件」= file fill");
ok(tabIcons.includes("puzzle-piece-fill"), "tab「插件」= puzzle-piece fill");

// 项目页头 ⚙ 是控件位（regular）。
ok(icons.map((i) => bodies[i.head]).includes("gear"), "项目页头设置按钮 = gear regular（控件位）");

// regular（控件位）统一「regular 路径 + 7 单位圆头描边」笔画校准；fill（身份位）不加。
// 2026-12-13 真机并排对照后拍板（site/icon-compare/ 样张第三行）。
const fillIcons = icons.filter((i) => bodies[i.head]?.endsWith("-fill"));
const regularIcons = icons.filter((i) => bodies[i.head] && !bodies[i.head].endsWith("-fill"));
ok(regularIcons.length > 0, `存在 regular 控件位图标（${regularIcons.length} 个）`);
ok(
  regularIcons.every(
    (i) =>
      i.strokeWidthAttr === "13" &&
      i.strokeLinejoinAttr === "round" &&
      i.strokeLinecapAttr === "round",
  ),
  "regular 图标带 13 单位圆头描边（stroke-width / linejoin / linecap 全命中）",
);
ok(
  regularIcons.every((i) => i.strokeWidthComputed === 13 && i.strokeComputed !== "none"),
  `regular 图标描边实际落到内层 path（computed ${[...new Set(regularIcons.map((i) => `${i.strokeWidthComputed}/${i.strokeComputed}`))].join(",")}）`,
);
ok(
  fillIcons.every((i) => i.strokeWidthAttr === null),
  `fill 图标不带描边（${fillIcons.length} 个）`,
);

// ── C. 桌面 1440：侧栏 footnav 身份位 ───────────────────────────────────────
console.log("Part 2: 桌面 1440 · 侧栏 footnav 身份位");
const desktop = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
});
const dp = await desktop.newPage();
await login(dp);
await dp.goto(`${ORIGIN}/projects`);
await dp.waitForSelector("[data-nav-density], .side, aside", { timeout: 15000 });
await dp.waitForTimeout(1200);

const dIcons = await dp.evaluate(readShellIcons);
const dHeads = dIcons.map((i) => bodies[i.head]);
ok(dHeads.includes("file-fill"), `侧栏「全局文件」= file fill（实际 ${dHeads.join(",")}）`);
ok(dHeads.includes("puzzle-piece-fill"), "侧栏「插件」= puzzle-piece fill");
ok(dHeads.includes("gear-fill"), "侧栏「设置」= gear fill（nav 身份位）");

// ── D. 移动 /settings：行图标方块（design_spec §7.10）────────────────────────
console.log("Part 3: 移动 /settings · 行图标方块");
await mp.goto(`${ORIGIN}/settings`);
await mp.waitForSelector(".setrow .sicon", { timeout: 15000 });
await mp.waitForTimeout(600);
const rowTiles = await mp.evaluate(() =>
  [...document.querySelectorAll(".setrow .sicon")].map((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const svg = el.querySelector("svg");
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      bg: cs.backgroundColor,
      radius: cs.borderRadius,
      color: cs.color,
      svgFill: svg?.getAttribute("fill") ?? null,
      brand: el.querySelector("[data-provider-icon]")?.getAttribute("data-provider-icon") ?? null,
    };
  }),
);
ok(rowTiles.length >= 12, `设置行图标方块 ≥12 个（实际 ${rowTiles.length}）`);
ok(
  rowTiles.every((r) => r.w === 29 && r.h === 29),
  `全部方块 29×29（${[...new Set(rowTiles.map((r) => `${r.w}×${r.h}`))].join(",")}）`,
);
ok(
  rowTiles.every((r) => r.radius === "10px"),
  "全部方块圆角 10（radius.tile）",
);
ok(
  rowTiles.every((r) => r.bg !== "rgba(0, 0, 0, 0)"),
  "全部方块有底色（--appicon-* 或品牌白底）",
);
const brandRows = rowTiles.filter((r) => r.brand).map((r) => r.brand);
ok(
  ["claude", "omp", "codex"].every((p) => brandRows.includes(p)),
  `provider 行用品牌件（实际 ${brandRows.join(",")}）`,
);
ok(
  rowTiles.filter((r) => !r.brand).every((r) => r.color === "rgb(255, 255, 255)"),
  "非品牌方块字形为白色",
);
ok(
  rowTiles.filter((r) => !r.brand).every((r) => r.svgFill === "currentColor"),
  "非品牌字形 fill=currentColor（256 网格填充件）",
);
const overflow = await mp.evaluate(
  () =>
    [...document.querySelectorAll(".setrow")].filter((el) => el.scrollWidth > el.clientWidth + 1)
      .length,
);
ok(overflow === 0, `行内容不溢出（溢出 ${overflow} 行）`);
ok(
  new Set(rowTiles.filter((r) => !r.brand).map((r) => r.bg)).size >= 4,
  "取色覆盖 ≥4 档（蓝 / 橙 / 灰 / 黄 / 红）",
);

// ── E. 移动插件域：卡片行首类型图标（design_spec §7.10 插件行）──────────────
console.log("Part 4: 移动插件域 · 卡片类型图标");
const tileBgs = async (page, sel) =>
  page.evaluate(
    (q) =>
      [...document.querySelectorAll(q)].map((el) => {
        const t = el.querySelector(":scope > .sicon");
        const r = t?.getBoundingClientRect();
        return {
          hasTile: Boolean(t),
          bg: t ? getComputedStyle(t).backgroundColor : null,
          w: r ? Math.round(r.width) : 0,
        };
      }),
    sel,
  );
const BLUE = "rgb(0, 122, 255)";
const PURPLE = "rgb(175, 82, 222)";
const GREEN = "rgb(52, 199, 89)";
const TEAL = "rgb(48, 176, 199)";

await mp.goto(`${ORIGIN}/plugins`);
await mp.waitForSelector(".pcard", { timeout: 15000 });
await mp.waitForTimeout(800);
const pluginCards = await tileBgs(mp, ".pcard");
ok(pluginCards.length > 0, `插件主页有卡片（${pluginCards.length}）`);
ok(
  pluginCards.every((c) => c.hasTile && c.w === 29),
  "每张插件卡都有 29px 行首图标方块",
);
ok(
  pluginCards.every((c) => c.bg === BLUE || c.bg === PURPLE),
  `插件主页取色 = MCP 蓝 / 技能紫（实际 ${[...new Set(pluginCards.map((c) => c.bg))].join(",")}）`,
);

// 市场检索走外部 registry（技能走 skills.sh / MCP 走 npm registry）——探针注入
// fixture 响应，只验证卡内类型图标，不依赖外网。
await mp.route("**/api/mcp/search**", (route) =>
  route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      query: "e2e",
      count: 1,
      servers: [
        {
          registryName: "io.e2e/fixture",
          name: "fixture",
          description: "探针 fixture",
          version: "1.0.0",
          repositorySource: "github",
          remote: null,
          package: null,
        },
      ],
    }),
  }),
);
await mp.goto(`${ORIGIN}/plugins/market?marketTab=mcp`, { waitUntil: "domcontentloaded" });
await mp.waitForSelector(".stabseg, .segc, input", { timeout: 20000 });
await mp.locator("input").first().fill("e2e");
await mp.waitForSelector(".mcard", { timeout: 20000 });
await mp.waitForTimeout(400);
const marketCards = await tileBgs(mp, ".mcard");
ok(marketCards.length > 0, `市场页有结果卡（${marketCards.length}）`);
ok(
  marketCards.every((c) => c.hasTile && c.bg === GREEN),
  `市场卡取色 = storefront 绿（实际 ${[...new Set(marketCards.map((c) => c.bg))].join(",")}）`,
);

await mp.goto(`${ORIGIN}/plugins/sources`);
await mp.waitForSelector(".scard .sicon", { timeout: 15000 });
await mp.waitForTimeout(600);
const sourceCards = await tileBgs(mp, ".scard");
ok(sourceCards.length >= 2, `来源页有卡片（${sourceCards.length}）`);
ok(
  sourceCards.every((c) => c.hasTile && c.bg === TEAL),
  `来源卡取色 = link 青（实际 ${[...new Set(sourceCards.map((c) => c.bg))].join(",")}）`,
);

await mobile.close();
await desktop.close();
await browser.close();
console.log(`\n${passCount} pass, ${failCount} fail`);
if (failCount > 0) process.exit(1);
