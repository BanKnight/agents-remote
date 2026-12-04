// 批⑥：push 页 View Transitions（Apple 滑入 / 返回反向）探针。
//
// 覆盖单测验不到的真实浏览器行为（DOM / computed / CSSOM 硬数据，禁截图）：
//   Part 0 环境契约：typed VT 支持双判（API + :active-view-transition-type）、底部浮动
//     TabBar 独立 group（viewTransitionName = mobile-tab-bar，转场期间静止）、
//     `::view-transition` 根伪元素 pointer-events:none（不加则整页不可点）、四组类型动画规则在场。
//   Part 1 设置：/projects ⚙ → /settings = forward（路由 push）；设置内 通用行 → detail =
//     forward（内存栈 push）；返回 → back；再返回 → back（回 /projects）。
//   Part 2 插件市场：/plugins → /plugins/market = forward（路由 push）；浏览器返回 = back。
//   Part 3 一级 tab 切换（projects → files）不启动转场（两侧非深度页）。
//   Part 4 prefers-reduced-motion: reduce → 不启动转场。
//
// 判定方式：addInitScript 包装 document.startViewTransition 记录每次调用的 types。
// 每次导航后等转场时长（340ms）+ 余量再断言，避免与下一次转场抢 started。
//
// 全 mock API（WS 帧与 REST 同源）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-push-transition.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
const VT_SETTLE = 700; // --duration-page 340ms + 余量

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

const CANDIDATES = [
  {
    type: "agent",
    sessionId: "agent_vt-1",
    projectName: "proj1",
    provider: "claude",
    displayName: "VT Probe 1",
    status: "running",
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    subtitle: "vt probe subtitle",
  },
];

const SETTINGS = {
  settings: {
    runtimes: {
      claude: { presets: [], activePresetId: null, enable1mContext: false, effort: "high" },
      pi: { presets: [], activePresetId: null },
      acp: {},
    },
    skills: { sources: [] },
  },
};

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["proj1"], candidates: CANDIDATES })),
  );
  // WS 帧与 REST 同源（verification.md 铁律）：壳帧整体覆盖 overview 缓存。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route("**/api/projects", (r) =>
    r.fulfill(json([{ name: "proj1", path: "/p/proj1" }])),
  );
  // 工作台（/projects/proj1）内容 mock：壳/会话列表/文件树读取不 404。
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        sessions: [
          {
            id: "agent_vt-1",
            type: "agent",
            provider: "claude",
            projectName: "proj1",
            displayName: "VT Probe 1",
            status: "running",
            createdAt: CANDIDATES[0].createdAt,
            updatedAt: CANDIDATES[0].updatedAt,
          },
        ],
        total: 1,
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-history(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        entries: [],
        counts: { all: 0, active: 0, ended: 0 },
        nextCursor: null,
        filter: "all",
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/files(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        projectName: "proj1",
        path: "",
        parentPath: null,
        rootPath: "/p/proj1",
        entries: [
          { name: "src", path: "src", type: "directory", hidden: false, size: 0 },
          { name: "README.md", path: "README.md", type: "file", hidden: false, size: 512 },
        ],
      }),
    ),
  );
  await page.route(/\/api\/settings$/, (r) => r.fulfill(json(SETTINGS)));
  await page.route(/\/api\/agent-providers$/, (r) => r.fulfill(json({ providers: [] })));
  await page.route(/\/api\/pi\/providers$/, (r) => r.fulfill(json({ providers: [] })));
  await page.route(/\/api\/mcp$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/installed(?:\?.*)?$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/sources(?:\?.*)?$/, (r) => r.fulfill(json({ sources: [] })));
  await page.route(/\/api\/skills\/updates(?:\?.*)?$/, (r) => r.fulfill(json({ updates: [] })));
  await page.route(/\/api\/mcp\/search(?:\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/search(?:\?.*)?$/, (r) => r.fulfill(json({ skills: [] })));
}

/** 记录每次 startViewTransition 的 types（数组；函数形式记 "fn"）。 */
const INIT_RECORDER = () => {
  window.__vt = [];
  const orig = Document.prototype.startViewTransition;
  if (typeof orig !== "function") return;
  Document.prototype.startViewTransition = function (arg) {
    const types = typeof arg === "function" ? "fn" : (arg?.types ?? []);
    window.__vt.push({ types: Array.isArray(types) ? types : [types], at: performance.now() });
    return orig.call(this, arg);
  };
};

async function resetVt(page) {
  await page.evaluate(() => {
    window.__vt = [];
  });
}

async function vtCalls(page) {
  return page.evaluate(() => window.__vt ?? []);
}

async function loginAndOpen(page, path) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForSelector("nav[aria-label]", { timeout: 15000 });
  await page.goto(`${ORIGIN}${path}`);
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  await ctx.addInitScript(INIT_RECORDER);
  const page = await ctx.newPage();
  await setupMocks(page);
  await loginAndOpen(page, "/projects");
  await page.waitForTimeout(1500);

  // ── Part 0: 环境与 CSS 契约 ──────────────────────────────────────────────
  console.log("Part 0: typed VT 支持 + TabBar 静止 group + CSS 契约");
  const env = await page.evaluate(() => ({
    api: typeof document.startViewTransition === "function",
    typed: window.CSS?.supports?.("selector(:active-view-transition-type(forward))") === true,
  }));
  ok(env.api, "document.startViewTransition 在场（Chromium）");
  ok(env.typed, "支持 :active-view-transition-type()（typed VT 双判前提）");

  const tabBar = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="移动端主导航"]');
    return nav ? getComputedStyle(nav).viewTransitionName : null;
  });
  ok(tabBar === "mobile-tab-bar", `底部 TabBar 独立 group（viewTransitionName=${tabBar}）`);

  const css = await page.evaluate(() => {
    const out = { root: null, typedRules: [], keyframes: [], groupStill: 0 };
    const walk = (rules) => {
      for (const r of rules) {
        if (r.cssRules) walk(r.cssRules);
        if (r.type === CSSRule.KEYFRAMES_RULE) out.keyframes.push(r.name);
        if (!r.selectorText) continue;
        const sel = r.selectorText;
        if (sel.includes("::view-transition")) {
          if (sel.trim() === "::view-transition") out.root = r.style.pointerEvents;
          if (sel.includes("active-view-transition-type")) {
            // shorthand 含 var() 时 CSSOM 不展开长属性（animationName 恒空）→ 读 cssText。
            const m = /animation:\s*([\w-]+)/.exec(r.cssText);
            out.typedRules.push({ sel, anim: m ? m[1] : "" });
          }
          if (sel.includes("(mobile-tab-bar)")) out.groupStill++;
        }
      }
    };
    for (const sh of document.styleSheets) {
      try {
        walk(sh.cssRules);
      } catch {
        /* 跨源样式表 */
      }
    }
    return out;
  });
  ok(css.root === "none", `::view-transition 根伪元素 pointer-events:none（实际 ${css.root}）`);
  ok(
    css.typedRules.length >= 4,
    `四组类型动画规则在场（forward/back × old/new，实际 ${css.typedRules.length} 条）`,
  );
  ok(
    css.typedRules.some((r) => r.sel.includes("forward") && r.anim === "vt-page-in-forward") &&
      css.typedRules.some((r) => r.sel.includes("back") && r.anim === "vt-page-out-back"),
    "forward/back 动画名绑定正确（new 滑入 / old 反向滑出）",
  );
  ok(
    css.keyframes.includes("vt-page-in-forward") &&
      css.keyframes.includes("vt-page-out-forward") &&
      css.keyframes.includes("vt-page-in-back") &&
      css.keyframes.includes("vt-page-out-back"),
    "四个页面转场 keyframes 在场",
  );
  ok(css.groupStill >= 3, `TabBar group old/new/group 动画规则在场（${css.groupStill} 条）`);

  // ── Part 1: 设置（路由 push + 内存栈 push/back） ────────────────────────
  console.log("Part 1: 设置 push/back 转场");
  await resetVt(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.waitForURL("**/settings", { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  let calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "forward",
    `⚙ 进设置 = forward（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // 设置内 push：通用组首行（外观）→ detail（内存栈，手动 runViewTransition）。
  await page.locator(".sgroup").first().locator(".setrow").first().waitFor({ timeout: 8000 });
  await resetVt(page);
  await page.locator(".sgroup").first().locator(".setrow").first().click();
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "forward",
    `设置内 push = forward（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // 设置内 pop：返回。
  await resetVt(page);
  await page.locator('[data-nav-bar] button[aria-label="返回"]').click();
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "back",
    `设置内 pop = back（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // 出设置：回 /projects（路由 back）。
  await resetVt(page);
  await page.locator('[data-nav-bar] button[aria-label="返回"]').click();
  await page.waitForURL("**/projects", { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "back",
    `出设置 = back（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // ── Part 1.5: 工作台（/projects → /projects/proj1）进入 forward / 返回 back ──
  // 批⑦：此前 header/边缘手势返回走 navigate push，__TSR_index 递增 → 恒播「进入」。
  console.log("Part 1.5: 工作台进入/返回方向");
  await page.goto(`${ORIGIN}/projects`);
  await page.waitForSelector(".mx-4", { timeout: 10000 });
  const projectsCollapsed = page
    .locator('[data-list-collapse][aria-expanded="false"]')
    .filter({ hasText: "项目" });
  if (await projectsCollapsed.count()) {
    await projectsCollapsed.first().click();
    await page.waitForTimeout(400);
  }
  const enterWorkbench = async () => {
    await page
      .getByRole("button", { name: /^proj1/ })
      .first()
      .click();
    await page.waitForURL(/\/projects\/proj1$/, { timeout: 5000 });
    await page.waitForTimeout(VT_SETTLE);
  };
  const tsrIndex = () => page.evaluate(() => window.history.state?.__TSR_index ?? null);

  await resetVt(page);
  await enterWorkbench();
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "forward",
    `项目行 → 工作台 = forward（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // header 返回钮（aria-label「实例列表」）= pop → back，栈索引递减。
  const indexAtWorkbench = await tsrIndex();
  await resetVt(page);
  await page.locator('[data-nav-bar] button[aria-label="项目"]').click();
  await page.waitForURL(/\/projects$/, { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  const indexAfterHeaderBack = await tsrIndex();
  ok(
    calls.length === 1 && calls[0].types.join() === "back",
    `header 返回 = back（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );
  ok(
    indexAtWorkbench !== null &&
      indexAfterHeaderBack !== null &&
      indexAfterHeaderBack < indexAtWorkbench,
    `header 返回走 pop（__TSR_index ${indexAtWorkbench} → ${indexAfterHeaderBack}）`,
  );

  // 边缘手势返回（同 hook）：合成 pointer 序列验证接线（真机手势行为交用户）。
  await resetVt(page);
  await enterWorkbench();
  const indexAtWorkbench2 = await tsrIndex();
  await resetVt(page);
  await page.evaluate(() => {
    const el = document.querySelector('[data-density="page"]');
    if (!el) throw new Error("swipe root 未找到");
    const ev = (type, x, y) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        clientX: x,
        clientY: y,
        buttons: type === "pointerup" ? 0 : 1,
      });
    el.dispatchEvent(ev("pointerdown", 5, 420));
    el.dispatchEvent(ev("pointermove", 40, 421));
    el.dispatchEvent(ev("pointermove", 120, 422));
    el.dispatchEvent(ev("pointerup", 120, 422));
  });
  await page.waitForURL(/\/projects$/, { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  const indexAfterSwipeBack = await tsrIndex();
  ok(
    calls.length === 1 && calls[0].types.join() === "back",
    `边缘手势返回 = back（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );
  ok(
    indexAtWorkbench2 !== null &&
      indexAfterSwipeBack !== null &&
      indexAfterSwipeBack < indexAtWorkbench2,
    `边缘手势返回走 pop（__TSR_index ${indexAtWorkbench2} → ${indexAfterSwipeBack}）`,
  );

  // ── Part 2: 插件 → 市场（路由 push / 浏览器返回） ───────────────────────
  console.log("Part 2: 插件 → 市场 push/back 转场");
  await page.goto(`${ORIGIN}/plugins`);
  await page.waitForSelector(".quick .q", { timeout: 10000 });
  await resetVt(page);
  await page.locator(".quick .q", { hasText: "MCP 市场" }).click();
  await page.waitForURL(/\/plugins\/market/, { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "forward",
    `插件 → 市场 = forward（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  await resetVt(page);
  await page.goBack();
  await page.waitForURL(/\/plugins$/, { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "back",
    `浏览器返回 = back（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // ── Part 3: 一级 tab 切换不转场 ─────────────────────────────────────────
  console.log("Part 3: 一级 tab 切换（两侧非深度页）不启动转场");
  await page.goto(`${ORIGIN}/projects`);
  await page.waitForTimeout(800);
  await resetVt(page);
  await page.locator('nav[aria-label="移动端主导航"] a').nth(1).click();
  await page.waitForURL("**/files", { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 0,
    `projects → files 不启动转场（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // ── Part 4: reduced-motion 不转场 ───────────────────────────────────────
  console.log("Part 4: prefers-reduced-motion: reduce 不启动转场");
  const state = await ctx.storageState();
  const rmCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
    reducedMotion: "reduce",
    storageState: state,
  });
  await rmCtx.addInitScript(INIT_RECORDER);
  const rmPage = await rmCtx.newPage();
  await setupMocks(rmPage);
  await rmPage.goto(`${ORIGIN}/projects`);
  await rmPage.waitForSelector('button[aria-label="设置"]', { timeout: 15000 });
  await rmPage.waitForTimeout(800);
  await resetVt(rmPage);
  await rmPage.getByRole("button", { name: "设置", exact: true }).click();
  await rmPage.waitForURL("**/settings", { timeout: 5000 });
  await rmPage.waitForTimeout(VT_SETTLE);
  const rmCalls = await vtCalls(rmPage);
  ok(
    rmCalls.length === 0,
    `reduce 下进设置不启动转场（实际 ${JSON.stringify(rmCalls.map((c) => c.types))}）`,
  );
} finally {
  await browser.close();
}

console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
process.exit(failCount > 0 ? 1 : 0);
