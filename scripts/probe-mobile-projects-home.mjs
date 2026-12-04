// 移动项目 Tab 主页形态验证（v2 M3-a，对标 02-tab-projects.html 原型）。
//
// 覆盖单测验不到的真实浏览器 DOM 几何（禁截图，getComputedStyle/getBoundingClientRect 硬数据）：
//   Large title「项目」34px/700（--text-large-title，HIG 默认档）+ ➕/⚙ 20px 图标组（D21：设置自项目页 push）
//   搜索框 h36 / r10 / bg = --fill-search（Apple 搜索实测档；双主题按 CSS var 换算比对）
//   全局活动卡 rounded-xl(20px = --radius-xl，2026-12-02 圆角重映射) + 无外边框（2026-12-03）+ bg = --bg-elevated；活动行 dot 7×7 圆（有数据时）
//   「项目」段标题（SectionTitle button[aria-expanded] 整行折叠）+ 行首 `.sicon` 29×29
//   彩色方块（批⑥：与设置行同规格）+ 尾部 tchip（● N / —）
//   搜索过滤交互（乱串 → 项目行全消失）+ 点项目行 → /projects/$key（一级导航仍在）
//
// 只读探针：不创建/删除任何数据（导航与搜索输入均为纯客户端 state）。
// 密码自读（config.yaml → api environ），不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-mobile-projects-home.mjs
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

// CSS var 返回 #rrggbb 原文，backgroundColor 返回 rgb(...) —— 换算后比对，双主题通用。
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

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
const page = await ctx.newPage();
await page.goto(`${ORIGIN}/`);
await page.waitForSelector('input[type="password"]', { timeout: 15000 });
await page.getByLabel("访问密码").fill(await readAppPassword());
await page.getByRole("button", { name: "登录" }).click();
await page.waitForSelector("nav[aria-label]", { timeout: 15000 });
await page.goto(`${ORIGIN}/projects`);
await page.waitForTimeout(2000);

console.log("Part 1: Large title 行（原型 .h-row）");
const title = await page.evaluate(() => {
  const h1 = [...document.querySelectorAll("h1")].find((x) => x.textContent.trim() === "项目");
  if (!h1) return null;
  const cs = getComputedStyle(h1);
  return { fontSize: cs.fontSize, weight: cs.fontWeight };
});
ok(
  title?.fontSize === "34px" && String(title?.weight) === "700",
  `Large title 34px/700（HIG 默认档；实际 ${title?.fontSize}/${title?.weight}）`,
);

ok(
  (await page.getByRole("button", { name: "创建或采用项目" }).count()) === 1,
  "➕ 新建项目入口恰 1 个（aria-label）",
);
ok(
  // exact：子串匹配会命中其它含「设置」的可访问名（如设置弹层触发器），只认精确名。
  (await page.getByRole("button", { name: "设置", exact: true }).count()) === 1,
  "⚙ 设置入口恰 1 个（D21：仅项目页 ⚙，底 nav 无设置）",
);
const iconSize = await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === "创建或采用项目",
  );
  const svg = btn?.querySelector("svg");
  if (!svg) return null;
  const { width, height } = svg.getBoundingClientRect();
  return { width, height };
});
ok(
  Math.round(iconSize?.width ?? 0) === 20 && Math.round(iconSize?.height ?? 0) === 20,
  `➕ 图标 20×20（§7.6 导航动作组图标 20px，实际 ${iconSize?.width}×${iconSize?.height}）`,
);

console.log("Part 2: 搜索框（原型 .search）");
const search = await page.evaluate(() => {
  const input = document.querySelector('input[placeholder="搜索项目与会话"]');
  const box = input?.parentElement;
  if (!box) return null;
  const { height } = box.getBoundingClientRect();
  const cs = getComputedStyle(box);
  const varVal = getComputedStyle(document.documentElement)
    .getPropertyValue("--fill-search")
    .trim();
  return { height, radius: cs.borderRadius, bg: cs.backgroundColor, varVal };
});
ok(
  Math.round(search?.height ?? 0) === 36,
  `搜索框高 36px（Apple 搜索实测档，实际 ${Math.round(search?.height ?? 0)}）`,
);
ok(search?.radius === "14px", `搜索框圆角 14px = radius.input（实际 ${search?.radius}）`);
ok(
  search?.bg === hexToRgb(search?.varVal ?? ""),
  `搜索框底 = --fill-search（${search?.varVal} → ${search?.bg}）`,
);

console.log("Part 3: 全局活动卡 + 项目卡（原型 .gcard / .pj-row）");
// 卡专属选择器（rounded-xl + bg-elevated）：底 nav 胶囊是 rounded-2xl 不匹配；2026-12-03 去外边框后
// border-sep 类已不在卡上（design_spec §7.8），不再用它定位。
const cardCount = await page.locator("div.rounded-xl.bg-elevated").count();
ok(cardCount === 2, `两卡（活动 + 项目）（实际 ${cardCount}）`);

const actCard = await page.evaluate(() => {
  const el = document.querySelectorAll("div.rounded-xl.bg-elevated")[0];
  if (!el) return null;
  const cs = getComputedStyle(el);
  const root = getComputedStyle(document.documentElement);
  return {
    radius: cs.borderRadius,
    borderW: cs.borderTopWidth,
    borderStyle: cs.borderTopStyle,
    bg: cs.backgroundColor,
    varElev: root.getPropertyValue("--bg-elevated").trim(),
    secVisible: [...document.querySelectorAll("span")].some((s) => s.textContent === "全局活动"),
    dot: (() => {
      const d = el.querySelector("span.dot");
      if (!d) return null;
      const { width, height } = d.getBoundingClientRect();
      return { width, height };
    })(),
    // 批⑥：活动行首 = 设置同规格 `.sicon`（29px 彩色方块 + 白字）。空态无行 → null。
    icon: (() => {
      const s = el.querySelector("span.sicon");
      if (!s) return null;
      const { width, height } = s.getBoundingClientRect();
      const cs = getComputedStyle(s);
      return {
        width,
        height,
        radius: cs.borderRadius,
        color: cs.color,
        bg: cs.backgroundColor,
      };
    })(),
  };
});
ok(actCard?.secVisible, "「全局活动」sec 标题可见");
ok(actCard?.radius === "20px", `活动卡圆角 20px（--radius-xl，实际 ${actCard?.radius}）`);
ok(
  actCard?.borderW === "0px",
  `活动卡无外边框（2026-12-03，实际 ${actCard?.borderW} ${actCard?.borderStyle}）`,
);
ok(
  actCard?.bg === hexToRgb(actCard?.varElev ?? ""),
  `活动卡底 = --bg-elevated（${actCard?.varElev} → ${actCard?.bg}）`,
);
// dot 仅在有活动行时渲染（空态只有 noActivity 文案）——条件断言。
if (actCard?.dot) {
  ok(
    Math.round(actCard.dot.width) === 7 && Math.round(actCard.dot.height) === 7,
    `活动行状态 dot 7×7（实际 ${actCard.dot.width}×${actCard.dot.height}）`,
  );
} else {
  console.log("  · 无活动实例，dot 断言跳过（空态「暂无进行中的活动」承担）");
}
// 行首图标列（批⑥）：活动行 = `.sicon` 29×29 / radius 10 / 白字（与设置 sicon 同规格）。
if (actCard?.icon) {
  ok(
    Math.round(actCard.icon.width) === 29 && Math.round(actCard.icon.height) === 29,
    `活动行 .sicon 29×29（实际 ${actCard.icon.width}×${actCard.icon.height}）`,
  );
  ok(actCard.icon.radius === "10px", `活动行 .sicon 圆角 10（实际 ${actCard.icon.radius}）`);
  ok(
    actCard.icon.color === "rgb(255, 255, 255)",
    `活动行 .sicon 白字（实际 ${actCard.icon.color}）`,
  );
} else {
  console.log("  · 无活动实例，行首 `.sicon` 断言跳过");
}

const overview = await page.evaluate(async () => {
  const r = await fetch("/api/overview");
  if (!r.ok) return null;
  return r.json();
});
const projectCount = overview?.projectNames?.length ?? 0;
ok(projectCount > 0, `探针前提：overview 有项目（${projectCount} 个）`);

const projCard = await page.evaluate(() => {
  const el = document.querySelectorAll("div.rounded-xl.bg-elevated")[1];
  if (!el) return null;
  const spans = [...el.querySelectorAll("span")];
  const badge = spans.find((s) => {
    const r = s.getBoundingClientRect();
    return Math.round(r.width) === 29 && Math.round(r.height) === 29;
  });
  // 段标题行（统计行已删，2026-12-02 四轮优化点②；整行折叠 = SectionTitle button[aria-expanded]，
  // 2026-12-02 字阶重建后标题是 role=heading 的 20/600 span，不再是 13 灰大写）。
  const sec = [...document.querySelectorAll('[role="heading"]')].find(
    (s) => s.textContent.trim() === "项目",
  );
  // 段标题行在行卡之外（CollapsibleRows 是兄弟节点）——按文案定位项目段那个。
  const toggle = [...document.querySelectorAll("button[data-list-collapse][aria-expanded]")].find(
    (b) => b.textContent.trim() === "项目",
  );
  const chips = spans
    .map((s) => ({ text: s.textContent.trim(), radius: getComputedStyle(s).borderRadius }))
    .filter((x) => x.radius === "999px");
  return {
    badgeFound: !!badge,
    secFound: !!sec,
    secFont: sec ? getComputedStyle(sec).fontSize : null,
    toggleExpanded: toggle?.getAttribute("aria-expanded") ?? null,
    chipTexts: chips.map((c) => c.text),
  };
});
ok(projCard?.secFound, "「项目」段标题可见（统计行已删）");
ok(projCard?.secFont === "20px", `段标题 20/600（Title 3 档，实际 ${projCard?.secFont}）`);
ok(
  projCard?.toggleExpanded !== null,
  `段标题整行可折叠（button[aria-expanded]=${projCard?.toggleExpanded}）`,
);
ok(projCard?.badgeFound, "项目行 `.sicon` 29×29（设置行同规格，批⑥）");
ok(
  (projCard?.chipTexts ?? []).length >= 1 &&
    (projCard?.chipTexts ?? []).every((t) => /^● \d+\/\d+$/.test(t) || t === "—"),
  `项目行尾 tchip 形态（● 运行中/实例数 / —，实际 ${JSON.stringify(projCard?.chipTexts)}）`,
);

console.log("Part 4: 搜索过滤 + 项目行导航");
const input = page.locator('input[placeholder="搜索项目与会话"]');
// 项目行 = 卡内 29×29 `.sicon`；空结果时整卡不渲染（2026-12-02 四轮优化点②后无统计行）。
const pjBadgeCount = () =>
  page.evaluate(
    () =>
      [...document.querySelectorAll("span")].filter((s) => {
        const r = s.getBoundingClientRect();
        return Math.round(r.width) === 29 && Math.round(r.height) === 29;
      }).length,
  );
await input.fill("zzzz_no_match_zzzz");
await page.waitForTimeout(300);
ok((await pjBadgeCount()) === 0, "乱串 → 项目行全部消失（客户端过滤）");
await input.fill("");
await page.waitForTimeout(300);
ok((await pjBadgeCount()) > 0, "清空搜索 → 项目行恢复");

const firstName = overview?.projectNames?.[0];
// 项目列表默认完全折叠（2026-12-02 用户确认：折叠态一行不留）——折叠容器高 0 时行仍在
// DOM 里但被 overflow-hidden 裁掉、不可命中。先经段标题行 chevron 展开，等 300ms grid
// 过渡撑开再点行（否则 Playwright 报「pb 包装层拦截 pointer」）。
const expand = page.locator("button[data-list-collapse]").filter({ hasText: "项目" });
if ((await expand.getAttribute("aria-expanded")) === "false") await expand.click();
await page.waitForFunction(() => {
  // 必须在「项目卡」内找行首方块：活动卡的行首也是 29px `.sicon`，活动段收起时它的
  // overflow-hidden 恒 0 高，会把这个等待卡死（批⑥ 实测）。
  const card = document.querySelectorAll("div.rounded-xl.bg-elevated")[1];
  const wrap = card?.closest("div.overflow-hidden");
  return !!wrap && wrap.getBoundingClientRect().height > 40;
});
await page
  .locator("div.rounded-xl.bg-elevated")
  .nth(1)
  .locator("button")
  .filter({ hasText: firstName })
  .first()
  .click();
await page.waitForURL(`**/projects/${firstName}`, { timeout: 5000 });
ok(
  new URL(page.url()).pathname === `/projects/${firstName}`,
  `点项目行 → /projects/${firstName}（实际 ${new URL(page.url()).pathname}）`,
);
// v2 M3-b：project scope 是 push 二级页（03 原型）——底 nav 只在全局一级页，项目工作台
// 由导航行文字返回「项目」承担（MobileNavBar 单源，data-nav-bar 锚点；2026-12-01 顶部导航换代）。
// 批⑦ 起「/projects → /projects/$key」升级为深度档 forward 转场：URL 先变、DOM 在 VT
// 回调内提交 → 必须等导航行就绪再断言（否则读到旧快照）。
const hasBack = await page
  .waitForSelector('[data-nav-bar] button[aria-label="项目"]', { timeout: 5000 })
  .then(() => true)
  .catch(() => false);
ok(hasBack, "进项目后是工作台二级页（导航行返回「项目」入口在，03 原型 push 形态）");

await ctx.close();
await browser.close();
console.log(`\n${passCount} pass, ${failCount} fail`);
if (failCount > 0) process.exit(1);
