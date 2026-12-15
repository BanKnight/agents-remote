// M11 移动底部导航探针（§6.21 glisse TabBar 换代：三 Tab + 浮动玻璃胶囊，spec 铁律 4/§3.3）。
//
// v1.5 原型规则（tabbar 仅覆盖 L1 三 Tab 页 + 设置等全局页；workspace*.html 会话现场、
// tool-git-*/wiki-reader L3 深层、workspace-session-history 均无 tabbar）对照断言
// （DOM 几何硬数据，禁截图）：
//   Part 1 全局一级页（/projects）：nav 存在 3 tab（项目/文件/插件，无工作台项）+
//     glisse 玻璃胶囊悬浮形态（.lg-tab-bar 在场、宽 < vw、胶囊圆角、居中、无通栏描边）+
//     选中态（aria-current=page + data-selected）+ 图标 26px + label 10px + 测高注入非零。
//   Part 2 project scope（/projects/proj1）：nav 不存在（会话现场 = 全屏 push 层，
//     spec §3.3——旧实现此处恒显，v1.5 起摘除）。
//   Part 3 聚焦态（自动聚焦 session）：nav 不存在 + composer 底部间距收敛
//     --shell-floating-bottom-inset（21px，redesign-v2 §6.21 浮动层固定底距）。
//   Part 4 L3 深度页（git/history）：nav 不存在（project scope 深层无 tabbar）。
//   Part 5 设置页（/settings）：nav 存在 + data-selected 跟随路由（回归 + glisse 选中态）。
//
// 全 mock API（无真实数据创建/删除）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-v2-m11-mobile-nav.mjs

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

function json(body) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

const AGENTS = [
  {
    id: "agent_a",
    projectName: "proj1",
    provider: "claude",
    displayName: "AAA-running",
    status: "running",
    createdAt: "2026-09-22T00:00:00.000Z",
    model: "opus",
    permissionMode: "plan",
    claudeSessionId: "uuid-aaaa",
  },
];

async function setupMocks(page) {
  await page.route("**/api/projects", (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill(json([{ name: "proj1", path: "/srv/projects/proj1" }]));
    }
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: ["proj1"],
        candidates: AGENTS.map((a) => ({
          sessionId: a.id,
          projectName: a.projectName,
          displayName: a.displayName,
          status: a.status,
          provider: a.provider,
          type: "agent",
          createdAt: a.createdAt,
          updatedAt: a.createdAt,
        })),
      }),
    ),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: AGENTS })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/[^/]+$/, (r) =>
    r.fulfill(
      json({
        session: AGENTS[0],
        availableModels: ["opus"],
        availablePermissionModes: ["plan"],
      }),
    ),
  );
  // 插件/文件域杂项（shell 可能拉取）。
  await page.route(/\/api\/mcp(\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/installed\?.*$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/updates\?.*$/, (r) => r.fulfill(json({ updates: [] })));
  // session 面板 WS（聚焦态 ClaudeChat 会连；直连真实 dev api，错误帧由面板承接）。
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

/**
 * nav 几何与形态（胶囊悬浮校准断言共用，§6.21）。
 * glisse 空闲时会把 bar 克隆一份预演 lift 动画（rehearse understudy，播完自删）——几何/
 * 计数断言一律锚定本体 bar（nav 的直接子 `.lg-tab-bar`，克隆嵌套在其内部），计数读
 * `:scope > .lg-tab-bar > .lg-tab-labels:not(.lg-tab-lensed) a`（本体 labels，排除克隆与
 * lensed/tint 副本），避免撞上瞬态克隆假 fail。
 */
async function navGeo(page) {
  return page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="移动端主导航"]');
    if (!nav) return null;
    const rect = nav.getBoundingClientRect();
    const bar = nav.querySelector(":scope > .lg-tab-bar");
    const barRect = bar?.getBoundingClientRect();
    const style = getComputedStyle(nav);
    const labels = bar?.querySelector(":scope > .lg-tab-labels:not(.lg-tab-lensed)");
    const tabs = labels ? [...labels.querySelectorAll("a.lg-tab")] : [];
    const current = tabs.find((a) => a.getAttribute("aria-current") === "page") ?? null;
    const selected = tabs.filter((a) => a.hasAttribute("data-selected"));
    const icon = labels?.querySelector(".lg-tab-icon svg");
    const label = selected[0]?.querySelector(".lg-tab-label");
    const spaceEl = document.querySelector('[style*="--shell-mobile-bottom-nav-space"]');
    const space = spaceEl
      ? Number.parseFloat(spaceEl.style.getPropertyValue("--shell-mobile-bottom-nav-space") || "0")
      : 0;
    return {
      exists: true,
      width: Math.round(rect.width),
      vw: window.innerWidth,
      barLeft: barRect ? Math.round(barRect.left) : null,
      barRight: barRect ? Math.round(barRect.right) : null,
      barWidth: barRect ? Math.round(barRect.width) : null,
      barTop: barRect ? Math.round(barRect.top) : null,
      barBottom: barRect ? Math.round(barRect.bottom) : null,
      vh: window.innerHeight,
      navPb: style.paddingBottom,
      radius: barRect ? getComputedStyle(bar).borderRadius : null,
      hasBorderTop: style.borderTopWidth,
      currentText: current?.textContent ?? null,
      tabCount: tabs.length,
      tabTexts: tabs.map((a) => a.textContent),
      selectedCount: selected.length,
      iconW: icon ? Math.round(icon.getBoundingClientRect().width) : null,
      labelFs: label ? getComputedStyle(label).fontSize : null,
      navSpace: space,
    };
  });
}

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  locale: "zh-CN",
});
const page = await ctx.newPage();
await setupMocks(page);
await login(page);

// ── Part 1: 全局一级页（回归：nav 存在 + 通栏形态 + 三 tab）────────────────────
console.log("Part 1: 全局一级页（/projects）");
await page.goto(`${ORIGIN}/projects`);
await page.waitForSelector('nav[aria-label="移动端主导航"]', { timeout: 10000 });
await page.waitForTimeout(400);
let g = await navGeo(page);
ok(g !== null, "nav 存在");
ok(g.tabCount === 3, `glisse 本体 bar 在场 + 3 tab（count ${g.tabCount}，本体 labels 内）`);
ok(
  g.tabTexts.every((s) => !s.includes("工作台")),
  "无「工作台」项（铁律 4 退役）",
);
ok(g.barWidth !== null && g.barWidth < g.vw, `胶囊悬浮（胶囊宽 ${g.barWidth} < vw ${g.vw}）`);
ok(
  g.barLeft !== null && Math.abs(g.barLeft - (g.vw - g.barRight)) <= 2,
  `胶囊居中（左 ${g.barLeft} / 右距 ${g.vw - g.barRight}）`,
);
ok(g.radius !== null && g.radius !== "0px", `胶囊圆角（radius ${g.radius}）`);
ok(g.hasBorderTop === "0px", `无通栏描边（border-top ${g.hasBorderTop}，玻璃 rim 由 glisse 绘制）`);
ok(
  g.currentText !== null && g.currentText.includes("项目"),
  `aria-current=page 落在项目 tab（got ${g.currentText}）`,
);
ok(g.selectedCount === 1, `data-selected 唯一（count ${g.selectedCount}）`);
ok(g.iconW === 26, `图标 26px（glisse .lg-tab-icon 规格，got ${g.iconW}）`);
ok(g.labelFs === "10px", `label 10px（glisse data-icons 规格，got ${g.labelFs}）`);
ok(g.navSpace > 0, `测高注入非零（--shell-mobile-bottom-nav-space = ${g.navSpace}px）`);
// 浮动层固定底距（redesign-v2 §6.21）：胶囊底 = 视口底 − 21px（不叠加 safe-area；
// Playwright 下 env=0，真机同值）。
ok(
  g.barBottom !== null && Math.abs(g.vh - g.barBottom - 21) <= 1,
  `胶囊底距视口底 21px（got ${g.barBottom === null ? "null" : g.vh - g.barBottom}，pb ${g.navPb}）`,
);

// ── Part 1b: 路由切换 → 选中态跟随（goto /files 后 data-selected 迁移）─────────
console.log("Part 1b: 路由切换（/files）选中态跟随");
await page.goto(`${ORIGIN}/files`);
await page.waitForSelector('nav[aria-label="移动端主导航"]', { timeout: 10000 });
await page.waitForTimeout(400);
g = await navGeo(page);
ok(
  g.currentText !== null && g.currentText.includes("文件"),
  `aria-current=page 迁移到文件 tab（got ${g.currentText}）`,
);
ok(g.selectedCount === 1, `data-selected 迁移后仍唯一（count ${g.selectedCount}）`);

// ── Part 2: project scope = 会话现场，无 tab bar（v1.5 §3.3 全屏 push 层）──────
console.log("Part 2: project scope（/projects/proj1 会话现场无 nav）");
await page.goto(`${ORIGIN}/projects/proj1`);
// （原等 .chips 作 project scope 就绪标志；chips 行 2026-09-28 真机反馈整体退役，
// 就绪标志改等工作台 tab 渲染。）
await page.waitForSelector('[data-tab-id="agent_a"]', { timeout: 10000 });
await page.waitForTimeout(400);
g = await navGeo(page);
ok(g === null, "project scope 无 nav（会话现场全屏，v1.5 §3.3）");

// ── Part 3: 聚焦态 composer 底部间距（无 nav → 固定底距 21px，§6.21）─────────────
console.log("Part 3: 聚焦态（?session=agent_a）composer 底部间距");
await page.goto(`${ORIGIN}/projects/proj1?session=agent_a`);
await page.waitForTimeout(1200);
g = await navGeo(page);
ok(g === null, "聚焦态无 nav（会话现场全屏）");
const composerGeo = await page.evaluate(() => {
  const composer = document.querySelector("[data-composer-float]");
  if (!composer) return { cardBottom: null, pb: null, vh: window.innerHeight };
  // composer 外层容器 bottom-0 锚定（rect.bottom 恒=面板底，padding 在盒内）；卡片 =
  // 内层 translateY div，其底边才是视觉底。
  const card = composer.firstElementChild;
  return {
    cardBottom: card ? card.getBoundingClientRect().bottom : null,
    pb: getComputedStyle(composer).paddingBottom,
    vh: window.innerHeight,
  };
});
if (composerGeo.cardBottom !== null) {
  // pb 语义（redesign-v2 §6.21）：pb = max(--shell-floating-bottom-inset, nav-space + 4px)。
  // 聚焦态无 nav（navH=0）→ 取固定底距 21px（与 tab bar 胶囊同口径）；有 nav 时落 nav 顶
  // 上方 4px。卡片底 = 视口底 − pb（外层 bottom-0，padding 在盒内）。
  const pbNum = Number.parseFloat(composerGeo.pb) || 0;
  ok(
    Math.abs(pbNum - 21) <= 1,
    `composer 底部间距收敛 21px（实际 ${composerGeo.pb}，--shell-floating-bottom-inset）`,
  );
  ok(
    Math.abs(composerGeo.cardBottom + pbNum - composerGeo.vh) <= 2,
    `composer 卡片底 ${Math.round(composerGeo.cardBottom)} + pb ≈ 视口底 ${composerGeo.vh}（贴底工作流）`,
  );
} else {
  console.log("  · composer 未挂载（WS 未就绪错误态承接），跳过贴底断言");
}

// ── Part 4: L3 深度页（project scope 深层，无 tabbar）────────────────────────
console.log("Part 4: L3 深度页（git/history）");
await page.goto(`${ORIGIN}/projects/proj1/git/history`);
await page.waitForTimeout(1000);
g = await navGeo(page);
ok(g === null, "L3 页无 nav（project scope 深层 push 无 tabbar）");

// ── Part 5: 设置页回归 ───────────────────────────────────────────────────────
console.log("Part 5: 设置页（/settings，push 页无底部一级导航）");
await page.goto(`${ORIGIN}/settings`);
await page.waitForSelector("header[data-nav-bar]", { timeout: 10000 });
await page.waitForTimeout(400);
g = await navGeo(page);
// 2026-12-04 用户反馈：设置经 ⚙ push 进入，不是 Tab 目的地 → 不挂底部一级导航。
ok(g === null, "设置页无底部一级导航（push 页）");
ok((await page.locator(".sgroup").count()) >= 1, "设置内容正常渲染（无 nav 也不影响内容区）");

// ── Part 6: 文件页滚动链全高（玻璃胶囊透视 + spacer 避让，v1.6.2 用户反馈）────
// 文件页此前在 nav 上方截断滚动链（容器 pb），内容永远进不了胶囊背后 → 玻璃无内容
// 可透视，与项目/插件 L1 页观感不一致。修复 = 滚动容器全高 + 内容末尾 spacer（计入
// scrollHeight：任何内容高都产生滚动量，尾行滚到底仍停在胶囊上方——死角不复发）。
console.log("Part 6: 文件页滚动链全高（胶囊透视 + spacer 避让）");
await page.goto(`${ORIGIN}/files`);
await page.waitForSelector('nav[aria-label="移动端主导航"]', { timeout: 10000 });
await page.waitForTimeout(400);
const glass = await page.evaluate(() => {
  const nav = document.querySelector('nav[aria-label="移动端主导航"]');
  const bar = nav?.querySelector(":scope > .lg-tab-bar");
  // 滚动载体：Chromium 走 glisse ScrollArea（.lg-scroll-view），WebKit UA 回退原生
  // overflow-y-auto（frontend-notes §39）——两形态都取。
  const sc =
    document.querySelector("main .lg-scroll-view") ??
    document.querySelector("main div.overflow-y-auto");
  if (!bar || !sc) return null;
  const br = bar.getBoundingClientRect();
  const sr = sc.getBoundingClientRect();
  // mock 列表内容少，注入长列表才能触发滚动（仅本页内存 DOM，mock 探针无副作用）。
  // 注入点必须在 spacer（末尾避让块）之前——真实列表内容同序（FileEntryList 在前）。
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 40; i++) {
    const d = document.createElement("div");
    // 2026-12-16 行原语单源：`.setrow`（原 .frow 已退役，空 div 无高度会让几何断言空转）。
    d.className = "setrow";
    frag.appendChild(d);
  }
  const spacer = sc.querySelector('div[class*="shell-mobile-bottom-nav-space"]');
  if (spacer) spacer.before(frag);
  else sc.insertBefore(frag, sc.lastElementChild);
  const scrollable = sc.scrollHeight > sc.clientHeight;
  // 滚到中途：内容行出现在胶囊背后（玻璃可透视 = iOS 质感，与项目/插件页一致）
  sc.scrollTop = Math.floor((sc.scrollHeight - sc.clientHeight) / 2);
  const midRows = [...sc.querySelectorAll(".setrow")].map((e) => e.getBoundingClientRect());
  const entering = midRows.filter((r) => r.top < br.bottom && r.bottom > br.top).length;
  // 滚到底：尾行底 ≤ 胶囊顶（spacer 避让生效，尾行不被胶囊遮挡）
  sc.scrollTop = sc.scrollHeight;
  const botRows = [...sc.querySelectorAll(".setrow")].map((e) => e.getBoundingClientRect());
  const maxBottom = botRows.length ? Math.max(...botRows.map((r) => r.bottom)) : null;
  // 玻璃材质（2026-12-05 用户反馈「一级导航透明度很高，完全能看清下方内容」）：glisse
  // TabBar 默认吃 field 材质（--lg-field-glass ≈50% + blur 3px），须覆写成工具栏玻璃配方
  // （blur 16 + saturate 1.5，index.css unlayered 区）——读 computed 断材质而非 class。
  const glassEl = bar.querySelector(":scope > .lg-tab-bar-glass");
  const gcs = glassEl ? getComputedStyle(glassEl) : null;
  return {
    containerBottom: Math.round(sr.bottom),
    vh: window.innerHeight,
    barTop: Math.round(br.top),
    scrollable,
    entering,
    maxBottom: maxBottom === null ? null : Math.round(maxBottom),
    blurVar: gcs?.getPropertyValue("--lg-blur").trim() ?? null,
    backdrop: gcs ? gcs.backdropFilter || gcs.webkitBackdropFilter : null,
  };
});
ok(
  glass !== null && Math.abs(glass.containerBottom - glass.vh) <= 1,
  `文件页滚动容器全高（bottom ${glass?.containerBottom} ≈ vh ${glass?.vh}，不再 nav 顶截断）`,
);
ok(glass !== null && glass.scrollable, "长列表可滚动（spacer 计入 scrollHeight，无零滚量死角）");
ok(
  glass !== null && glass.entering > 0,
  `滚动中内容可进入胶囊背后（玻璃透视，${glass?.entering} 行覆盖胶囊区间）`,
);
ok(
  glass !== null && glass.blurVar === "16px" && (glass.backdrop ?? "").includes("blur(16px)"),
  `导航玻璃 blur 16px（--lg-blur ${glass?.blurVar}、backdrop ${glass?.backdrop}；不再是默认 3px）`,
);
ok(
  glass !== null && (glass.backdrop ?? "").includes("saturate(1.95)"),
  `填充/饱和仍走 glisse 默认值（${glass?.backdrop}；不自行覆写材质）`,
);
ok(
  glass !== null && glass.maxBottom !== null && glass.maxBottom <= glass.barTop + 1,
  `滚到底尾行完整在胶囊上方（bottom ${glass?.maxBottom} ≤ 胶囊顶 ${glass?.barTop}）`,
);

await browser.close();
console.log(`\n${passCount} pass, ${failCount} fail`);
process.exit(failCount > 0 ? 1 : 0);
