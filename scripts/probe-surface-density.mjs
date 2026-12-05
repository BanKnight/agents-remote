// 面密度档（page / panel / compact）+ 搜索框平铺材质探针（2026-12-03，redesign-v2 §6.28）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何 / computed 硬数据，禁截图）：
//   A. 移动 390：/files 根层 .setrow（page 档 17 / 副行 13）+ 进目录（17 / 行高 ≥44 / 图标 29）；
//      首页 .app-search 材质 = 平铺 --fill-search（无 backdrop / 无阴影），几何 36 / r14 / 17。
//   B. 桌面 1440：/files 主页面根层与子目录同为 page 档（内距 20）；/projects 搜索框桌面档 32 / 13；
//      工作台左栏 panel 档（.srow2 15 / 36、.srow2.inst 13、live 12）；右栏检视器仍 compact。
//   C. 深色：搜索框填充 = --fill-search 深色值（#1c1c1e），无玻璃残留。
//
// 只读探针：不创建 / 删除任何数据。密码自读（config.yaml → api environ），不打印。
// 用法：bun scripts/probe-surface-density.mjs
import { chromium } from "@playwright/test";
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

/** hex (#rgb/#rrggbb) → "rgb(r, g, b)"（token hex ↔ computed 对照；双主题通用）。 */
function hexToRgb(hex) {
  const m = /^#([0-9a-f]+)$/i.exec(hex.trim());
  if (!m) return hex.trim();
  const v = m[1];
  const full =
    v.length === 3
      ? v
          .split("")
          .map((c) => c + c)
          .join("")
      : v;
  const n = parseInt(full, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

/** 读搜索框（glisse .lg-input.app-search）几何 + 材质 computed。 */
function readSearchField() {
  const input = document.querySelector(".app-search input");
  const box = input?.closest(".lg-input");
  if (!box) return null;
  const cs = getComputedStyle(box);
  const ics = getComputedStyle(input);
  const root = getComputedStyle(document.documentElement);
  return {
    height: Math.round(box.getBoundingClientRect().height),
    radius: cs.borderRadius,
    bg: cs.backgroundColor,
    bgImage: cs.backgroundImage,
    backdrop: cs.backdropFilter,
    shadow: cs.boxShadow,
    font: ics.fontSize,
    fill: root.getPropertyValue("--fill-search").trim(),
  };
}

const browser = await chromium.launch();

// ── A. 移动 390 ──────────────────────────────────────────────────────────────
console.log("Part 1: 移动 390 · page 档 + 搜索框材质");
const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
const mp = await mobile.newPage();
await login(mp);

await mp.goto(`${ORIGIN}/projects`);
await mp.waitForSelector(".app-search input", { timeout: 15000 });
const mSearch = await mp.evaluate(readSearchField);
ok(mSearch?.height === 36, `搜索框高 36（实际 ${mSearch?.height}）`);
ok(mSearch?.radius === "14px", `搜索框圆角 14 = radius.input（实际 ${mSearch?.radius}）`);
ok(mSearch?.font === "17px", `搜索框正文 17（实际 ${mSearch?.font}）`);
ok(
  mSearch?.bg === hexToRgb(mSearch?.fill ?? ""),
  `搜索框底 = --fill-search（${mSearch?.fill} → ${mSearch?.bg}）`,
);
ok(mSearch?.backdrop === "none", `搜索框无 backdrop-filter（实际 ${mSearch?.backdrop}）`);
ok(mSearch?.bgImage === "none", `搜索框无 rim 背景图（实际 ${mSearch?.bgImage}）`);
ok(mSearch?.shadow === "none", `搜索框无阴影 / 描边（实际 ${mSearch?.shadow}）`);

await mp.goto(`${ORIGIN}/files`);
await mp.waitForSelector("[aria-label='Project files'] .setrow", { timeout: 15000 });
const mRoot = await mp.evaluate(() => {
  const row = document.querySelector("[aria-label='Project files'] .setrow");
  const n = row?.querySelector(".tt");
  const d = row?.querySelector(".st");
  return n ? { n: getComputedStyle(n).fontSize, d: d ? getComputedStyle(d).fontSize : null } : null;
});
ok(mRoot?.n === "17px", `/files 根层行标题 17（实际 ${mRoot?.n}）`);
ok(!mRoot?.d || mRoot.d === "13px", `/files 根层行副行 13（实际 ${mRoot?.d}）`);

// plain 列表（2026-12-05 列表单源）：无卡片外壳，行间分隔靠 ::before，两端由面档内距决定。
const mBorders = await mp.evaluate(() => {
  const rows = document.querySelectorAll("[aria-label='Project files'] .setrow");
  const sep = rows[1] ? getComputedStyle(rows[1], "::before") : null;
  return {
    sepH: sep ? sep.height : null,
    sepBg: sep ? sep.backgroundColor : null,
    sepLeft: sep ? sep.left : null,
    sepRight: sep ? sep.right : null,
  };
});
ok(
  mBorders.sepH === "1px" && mBorders.sepBg !== "rgba(0, 0, 0, 0)",
  `文件行间分隔 ::before 1px（实际 ${mBorders.sepH} / ${mBorders.sepBg}）`,
);
ok(
  mBorders.sepLeft === "57px" && mBorders.sepRight === "16px",
  `文件分隔线只走内容区 57/16（移动 page 内距 16 + 图标 29 + 间距 12；实际 ${mBorders.sepLeft}/${mBorders.sepRight}）`,
);

await mp.goto(`${ORIGIN}/settings`);
await mp.waitForSelector(".sgroup", { timeout: 15000 });
const sBorders = await mp.evaluate(() => {
  const card = document.querySelector(".sgroup");
  const rows = card?.querySelectorAll(".setrow");
  // 分隔迁 ::before（同 .gfrow）：1px 高、左缩随行首图标列（--row-lead）。
  const sep = rows && rows[1] ? getComputedStyle(rows[1], "::before") : null;
  return {
    card: card ? getComputedStyle(card).borderTopWidth : null,
    sepH: sep ? sep.height : null,
    sepBg: sep ? sep.backgroundColor : null,
  };
});
ok(sBorders.card === "0px", `设置组无外边框（实际 ${sBorders.card}）`);
ok(
  sBorders.sepH === "1px" && sBorders.sepBg !== "rgba(0, 0, 0, 0)",
  `设置行间分隔 ::before 1px（实际 ${sBorders.sepH} / ${sBorders.sepBg}）`,
);

await mp.goto(`${ORIGIN}/plugins`);
await mp.waitForSelector(".pcard", { timeout: 15000 });
const pBorder = await mp.evaluate(() => {
  const card = document.querySelector(".pcard");
  return card ? getComputedStyle(card).borderTopWidth : null;
});
ok(pBorder === "0px", `插件卡无外边框（实际 ${pBorder}）`);

await mp.goto(`${ORIGIN}/files`);
await mp.waitForSelector("[aria-label='Project files'] .setrow", { timeout: 15000 });

const enteredDir = await mp.evaluate(() => {
  const btn = document.querySelector("[aria-label='Project files'] .setrow");
  if (!btn) return false;
  btn.click();
  return true;
});
ok(enteredDir, "/files 根层有可进入的项目目录行");
if (enteredDir) {
  // 项目根层（组标签 = 根层总览专有；消失即项目文件列表已就绪）。
  await mp.waitForFunction(() => !document.querySelector(".grplabel"), null, { timeout: 15000 });
  const mDir = await mp.evaluate(() => {
    const row = document.querySelector("[aria-label='Project files'] .setrow");
    const tt = row?.querySelector(".tt");
    const ic = row?.querySelector(".sicon");
    return row
      ? {
          font: tt ? getComputedStyle(tt).fontSize : null,
          h: Math.round(row.getBoundingClientRect().height),
          ic: ic ? Math.round(ic.getBoundingClientRect().width) : null,
        }
      : null;
  });
  ok(mDir?.font === "17px", `子目录行主文本 17（实际 ${mDir?.font}）`);
  ok((mDir?.h ?? 0) >= 44, `子目录行高 ≥ 44（实际 ${mDir?.h}）`);
  ok(!mDir?.ic || mDir.ic === 29, `子目录行图标 29（page 档，实际 ${mDir?.ic}）`);
}

// ── B. 桌面 1440 ─────────────────────────────────────────────────────────────
console.log("Part 2: 桌面 1440 · 页面 / 侧栏 / 检视器分档");
const desktop = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
});
const dp = await desktop.newPage();
await login(dp);

await dp.goto(`${ORIGIN}/files`);
await dp.waitForSelector("[aria-label='Project files'] .setrow", { timeout: 15000 });
await dp.waitForSelector(".app-search input", { timeout: 15000 });
const dSearch = await dp.evaluate(readSearchField);
ok(dSearch?.height === 32, `桌面搜索框高 32（实际 ${dSearch?.height}）`);
ok(dSearch?.font === "13px", `桌面搜索框正文 13（实际 ${dSearch?.font}）`);
ok(
  dSearch?.bg === hexToRgb(dSearch?.fill ?? ""),
  `桌面搜索框同样平铺 --fill-search（${dSearch?.fill} → ${dSearch?.bg}）`,
);
ok(dSearch?.backdrop === "none" && dSearch?.shadow === "none", "桌面搜索框无玻璃残留");

const dRoot = await dp.evaluate(() => {
  const n = document.querySelector("[aria-label='Project files'] .setrow .tt");
  return n ? getComputedStyle(n).fontSize : null;
});
ok(dRoot === "17px", `桌面 /files 主页面行标题 17（实际 ${dRoot}）`);
const firstProject = await dp.evaluate(() => {
  const row = document.querySelector("[aria-label='Project files'] .setrow");
  return row?.querySelector(".tt")?.textContent?.trim() ?? null;
});
const dEntered = await dp.evaluate(() => {
  const btn = document.querySelector("[aria-label='Project files'] .setrow");
  if (!btn) return false;
  btn.click();
  return true;
});
if (dEntered) {
  await dp.waitForFunction(() => !document.querySelector(".grplabel"), null, { timeout: 15000 });
  const dDir = await dp.evaluate(() => {
    const tt = document.querySelector("[aria-label='Project files'] .setrow .tt");
    return tt ? getComputedStyle(tt).fontSize : null;
  });
  ok(dDir === "17px", `桌面子目录行主文本 17（page 档，实际 ${dDir}）`);
}

if (firstProject) {
  await dp.goto(`${ORIGIN}/projects/${encodeURIComponent(firstProject)}`);
  await dp.waitForSelector(".side", { timeout: 15000 });
  await dp.waitForTimeout(1200);
  const side = await dp.evaluate(() => {
    const pick = (sel) => [...document.querySelectorAll(sel)].find((el) => el.offsetHeight > 0);
    const row = pick(".side .srow2");
    const inst = pick(".side .srow2.inst");
    const live = pick(".side .srow2 .live");
    const glabel = pick(".side .glabel, .side .ghead .tt");
    const micro = pick(".side .microlabel");
    const px = (el) => (el ? getComputedStyle(el).fontSize : null);
    const h = (el) => (el ? Math.round(el.getBoundingClientRect().height) : null);
    // 右栏检视器（有则断）：compact 档不得被 page 档污染。
    const inspector = pick("[data-desktop-inspector]");
    const insRow = inspector?.querySelector(".setrow .tt, .crow");
    return {
      rowFont: px(row),
      rowH: h(row),
      instFont: px(inst),
      liveFont: px(live),
      glabelFont: px(glabel),
      microFont: px(micro),
      inspectorRowFont: px(insRow),
    };
  });
  ok(side.rowFont === "15px", `侧栏行主文本 15（panel 档，实际 ${side.rowFont}）`);
  ok(side.rowH === 36, `侧栏行高 36（实际 ${side.rowH}）`);
  ok(!side.instFont || side.instFont === "13px", `侧栏实例试点行 13（实际 ${side.instFont}）`);
  ok(!side.liveFont || side.liveFont === "12px", `侧栏 live 计数 12（实际 ${side.liveFont}）`);
  ok(!side.glabelFont || side.glabelFont === "13px", `侧栏组头 13（实际 ${side.glabelFont}）`);
  ok(!side.microFont || side.microFont === "12px", `侧栏 microlabel 12（实际 ${side.microFont}）`);
  ok(
    !side.inspectorRowFont || side.inspectorRowFont === "13px",
    `检视器行仍 compact 13（实际 ${side.inspectorRowFont}）`,
  );
}

// ── C. 深色搜索框 ────────────────────────────────────────────────────────────
console.log("Part 3: 深色 · 搜索框填充");
const dark = await browser.newContext({
  viewport: { width: 390, height: 844 },
  locale: "zh-CN",
  colorScheme: "dark",
});
const dkp = await dark.newPage();
await login(dkp);
await dkp.goto(`${ORIGIN}/projects`);
await dkp.waitForSelector(".app-search input", { timeout: 15000 });
const darkSearch = await dkp.evaluate(() => {
  document.documentElement.setAttribute("data-theme", "dark");
  const input = document.querySelector(".app-search input");
  const box = input?.closest(".lg-input");
  const cs = getComputedStyle(box);
  const root = getComputedStyle(document.documentElement);
  return {
    bg: cs.backgroundColor,
    backdrop: cs.backdropFilter,
    shadow: cs.boxShadow,
    fill: root.getPropertyValue("--fill-search").trim(),
  };
});
ok(
  darkSearch.bg === hexToRgb(darkSearch.fill),
  `深色搜索框填充 = --fill-search（${darkSearch.fill} → ${darkSearch.bg}）`,
);
ok(darkSearch.fill === "#1c1c1e", `深色 --fill-search = #1c1c1e（实际 ${darkSearch.fill}）`);
ok(darkSearch.backdrop === "none", `深色搜索框无玻璃残留（实际 ${darkSearch.backdrop}）`);
ok(darkSearch.shadow === "none", `深色搜索框无阴影 / 发丝边（实际 ${darkSearch.shadow}）`);

await mobile.close();
await desktop.close();
await dark.close();
await browser.close();
console.log(`\n${passCount} pass, ${failCount} fail`);
if (failCount > 0) process.exit(1);
