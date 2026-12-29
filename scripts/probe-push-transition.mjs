// 批⑥：push 页 View Transitions（Apple 滑入 / 返回反向）探针。
//
// 覆盖单测验不到的真实浏览器行为（DOM / computed / CSSOM 硬数据，禁截图）：
//   Part 0 环境契约：typed VT 支持双判（API + :active-view-transition-type）、底部浮动
//     TabBar 独立 group（viewTransitionName = mobile-tab-bar，转场期间静止）、
//     `::view-transition` 根伪元素 pointer-events:none（不加则整页不可点）、四组类型动画规则在场。
//   Part 1 设置：/projects ⚙ → /settings = forward（路由 push）；设置内 通用行 → detail =
//     forward（内存栈 push）；返回 → back；再返回 → back（回 /projects）。
//   Part 2 插件市场：/plugins → /plugins/market = forward（路由 push）；浏览器返回 = back。
//   Part 2.5 Git history → commit（深度 3，路由两侧同深也播）。
//   Part 2.6 桌面右栏栈（不进路由的本地 state）：Git 详情 / Files 预览 / Wiki 阅读 进入时
//     `.stack-page` 播 `stack-page-in`，返回时 `data-stack-state="exit"` 播退出动画、
//     160ms 内旧层留在 DOM 且下层不可交互；reduced-motion 下无动画。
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
      claude: {
        presets: [],
        activePresetId: null,
        enable1mContext: false,
        effort: "high",
        autoCompactWindow: "auto",
      },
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

  // Git 深层页（Part 2.5）：history → commit 的深度 3 转场需要两侧都真渲染。
  await page.route(/\/api\/projects\/proj1\/git\/diff$/, (r) =>
    r.fulfill(
      json({
        repository: true,
        projectName: "proj1",
        branch: { name: "main" },
        files: [
          {
            path: "README.md",
            status: "modified",
            scope: "worktree",
            addedLines: 1,
            removedLines: 1,
          },
        ],
      }),
    ),
  );
  const commit = {
    hash: "abc1234",
    message: "feat: vt commit",
    author: "Probe",
    relativeTime: "2 小时前",
    isoDate: "2026-12-01",
  };
  await page.route(/\/api\/projects\/proj1\/git\/log(?:\?.*)?$/, (r) =>
    r.fulfill(json({ branch: "main", total: 1, commits: [commit] })),
  );
  await page.route(/\/api\/projects\/proj1\/git\/branches(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        current: "main",
        branches: [{ name: "main", type: "local", isCurrent: true, lastCommitShort: "2 小时前" }],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/git\/ahead-behind$/, (r) =>
    r.fulfill(
      json({
        branch: "main",
        upstream: "origin/main",
        ahead: 0,
        behind: 0,
        aheadCommits: [],
        behindCommits: [],
      }),
    ),
  );
  // 单文件 diff（面板内 / 右栏栈的 diff 详情体）。
  await page.route(/\/api\/projects\/proj1\/git\/diff\/file\?.*$/, (r) =>
    r.fulfill(
      json({
        repository: true,
        projectName: "proj1",
        path: "README.md",
        scope: "worktree",
        status: "modified",
        diff: "@@ -1,2 +1,2 @@\n-old\n+new",
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/git\/commit\?.*hash=abc1234$/, (r) =>
    r.fulfill(
      json({
        repository: true,
        projectName: "proj1",
        meta: commit,
        files: [{ path: "README.md", status: "modified", addedLines: 1, removedLines: 1 }],
      }),
    ),
  );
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

/** 读某个 `.stack-page` 的转场相位与正在跑的动画（phase / variant / animationName[]）。
 *  durations = 各动画实际时长（reduced-motion 兜底把时长压到 0.01ms，实例仍在）。 */
async function readStackState(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const anims = el.getAnimations();
    return {
      anims: anims.map((a) => a.animationName),
      durations: anims.map((a) => a.effect?.getTiming?.().duration ?? null),
      state: el.getAttribute("data-stack-state"),
      variant: el.getAttribute("data-stack-variant"),
    };
  }, selector);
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

  // ── Part 2.5: Git 深层页（history → commit = 深度 3）──────────────────────
  // 2026-12-06 反馈③：此前 git 所有子路径都压成 2，history(2) → commit 不再播转场。
  console.log("Part 2.5: Git history → commit 深度 3 转场");
  await page.goto(`${ORIGIN}/projects/proj1/git/history`);
  // 面板开合是内存态、可能从上一步带过来；L3 是内容区页面，先关掉覆盖层再点。
  if ((await page.locator('[data-inspection-panel="open"]').count()) > 0) {
    await page.locator('[data-inspection-panel="open"] [data-nav-bar] button').first().click();
    await page.waitForSelector('[data-inspection-panel="closed"]', {
      state: "attached",
      timeout: 5000,
    });
    await page.waitForTimeout(400);
  }
  await page.waitForSelector('[data-role="l3-git-history"] [data-commit-row]', { timeout: 15000 });
  await page.waitForTimeout(800);
  await resetVt(page);
  await page.locator('[data-role="l3-git-history"] [data-commit-row]').first().click();
  await page.waitForURL(/\/git\/commit\/abc1234/, { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "forward",
    `history → commit = forward（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );
  await page.waitForSelector('[data-role="l3-git-commit"]', { timeout: 5000 });
  await resetVt(page);
  // 面板 open 时工作台 header 也有一份 L3 nav（在面板之下），点它会被面板拦截 →
  // 有面板取面板里的返回钮，无面板才取主体区。
  const backBtn =
    (await page.locator('[data-inspection-panel="open"]').count()) > 0
      ? page.locator('[data-inspection-panel="open"] [data-nav-bar] button[aria-label]').first()
      : page.locator("[data-nav-bar] button[aria-label]").first();
  await backBtn.click();
  await page.waitForURL(/\/git\/history/, { timeout: 5000 });
  await page.waitForTimeout(VT_SETTLE);
  calls = await vtCalls(page);
  ok(
    calls.length === 1 && calls[0].types.join() === "back",
    `commit → history = back（实际 ${JSON.stringify(calls.map((c) => c.types))}）`,
  );

  // ── Part 2.6: 桌面右栏栈（本地 state，不经路由）的元素级转场 ─────────────
  // 2026-12-06 反馈③的另一半：桌面 Files / Git / Wiki 三个栈不在 URL 里，整页 VT 覆盖
  // 不到，改用 `.stack-page` 元素动画（同向同曲线、位移 24px）。
  console.log("Part 2.6: 桌面右栏栈元素级转场（open → exit）");
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    storageState: await ctx.storageState(),
  });
  await desktop.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  const dp = await desktop.newPage();
  await setupMocks(dp);
  await dp.goto(`${ORIGIN}/projects/proj1`);
  await dp.waitForSelector('[data-desktop-inspector] [data-panel-tab-body="git"]', {
    timeout: 15000,
  });
  const gitBody = dp.locator('[data-desktop-inspector] [data-panel-tab-body="git"]');
  await gitBody.locator("[data-git-branch-row]").first().waitFor({ timeout: 15000 });

  // Git 栈：点改动行进 diff 详情 → `.stack-page` 播 stack-page-in（首行 .setrow 是分支行，
  // 按路径文本点真正的改动行）。
  await gitBody.locator(".setrow", { hasText: "README.md" }).first().click();
  await gitBody.locator(".stack-page").waitFor({ timeout: 5000 });
  const enter = await readStackState(dp, "[data-desktop-inspector] .stack-page");
  ok(enter?.state === "enter", `Git 入栈 data-stack-state=enter（${enter?.state}）`);
  ok(
    enter?.anims.includes("stack-page-in") === true,
    `Git 入栈动画 stack-page-in 在场（${JSON.stringify(enter?.anims)}）`,
  );
  // 桌面面板位移 = 24px（移动全屏覆盖层才 100%）：读动画关键帧的实际 transform 值。
  const shift = await dp.evaluate(() => {
    const el = document.querySelector("[data-desktop-inspector] .stack-page");
    const anim = el?.getAnimations()[0];
    const frames = anim?.effect?.getKeyframes?.() ?? [];
    const found = frames.find((f) => typeof f.transform === "string" && f.transform !== "none");
    return found?.transform ?? null;
  });
  ok(shift === "translateX(24px)", `桌面栈位移 = 24px（动画关键帧实际 ${shift}）`);

  // 入栈动画播完 → settle 收成 idle（不留 enter 属性，避免返回后反向重播）。
  await dp.waitForTimeout(VT_SETTLE);
  const settled = await readStackState(dp, "[data-desktop-inspector] .stack-page");
  ok(settled?.state === null, `入栈动画结束收成 idle（data-stack-state=${settled?.state}）`);

  // 返回按钮形态（2026-12-07 反馈④）：深层页返回 = 「一直用的箭头按钮」——44px 命中热区
  // （MobileNavBackButton 外层 h-11 min-w-11）+ 内部 40px 玻璃圆胶囊 + aria-label 承载文案，
  // 无可见文字（此前是文字按钮）。
  const backGeo = await gitBody.getByRole("button", { name: "返回 Git" }).evaluate((btn) => {
    const glass = btn.querySelector(".lg-glass");
    const r = btn.getBoundingClientRect();
    const g = glass?.getBoundingClientRect();
    return {
      hitW: Math.round(r.width),
      hitH: Math.round(r.height),
      capsuleW: g ? Math.round(g.width) : null,
      capsuleH: g ? Math.round(g.height) : null,
      text: btn.textContent?.trim() ?? "",
      hasChevron: !!btn.querySelector("svg, [data-shell-icon]"),
    };
  });
  ok(
    backGeo.hitW >= 44 && backGeo.hitH >= 44,
    `返回钮命中热区 ≥44×44（实际 ${backGeo.hitW}×${backGeo.hitH}）`,
  );
  ok(
    backGeo.capsuleW === 40 && backGeo.capsuleH === 40,
    `返回钮玻璃胶囊 40×40（实际 ${backGeo.capsuleW}×${backGeo.capsuleH}）`,
  );
  ok(
    backGeo.text === "" && backGeo.hasChevron,
    `返回钮 = 纯箭头（无可见文字；text=${JSON.stringify(backGeo.text)} chevron=${backGeo.hasChevron}）`,
  );

  // 返回 → exit 相位：退出动画在播、下层以视觉快照露出且不可交互。
  await gitBody.getByRole("button", { name: "返回 Git" }).click();
  const exiting = await readStackState(dp, "[data-desktop-inspector] .stack-page");
  ok(exiting?.state === "exit", `返回时 data-stack-state=exit（${exiting?.state}）`);
  ok(
    exiting?.anims.includes("stack-page-out") === true,
    `退出动画 stack-page-out 在场（${JSON.stringify(exiting?.anims)}）`,
  );
  const underlay = await dp.evaluate(() => {
    const el = document.querySelector("[data-desktop-inspector] [data-stack-underlay]");
    const layer = document.querySelector("[data-desktop-inspector] .stack-page");
    return el
      ? {
          hidden: el.getAttribute("aria-hidden") === "true",
          inert: el.hasAttribute("inert") && el.inert === true,
          pe: getComputedStyle(el).pointerEvents,
          layerInert: layer ? layer.inert === true : null,
        }
      : null;
  });
  ok(
    underlay?.hidden === true && underlay?.inert === true && underlay?.pe === "none",
    `退出期间下层 = 视觉快照（aria-hidden / inert / pointer-events=${underlay?.pe}）`,
  );
  ok(underlay?.layerInert === true, "退出期间旧层 inert（焦点随之释放）");
  // 160ms 后弹栈完成：diff 层卸载（退出动画 fill forwards 播完 → pop）。
  await gitBody
    .locator(".stack-page")
    .waitFor({ state: "detached", timeout: 5000 })
    .catch(() => {});
  ok((await gitBody.locator(".stack-page").count()) === 0, "退出动画播完弹栈 → 回列表（无栈层）");
  await gitBody.locator("[data-git-branch-row]").first().waitFor({ timeout: 5000 });
  ok(true, "回到 Git 列表（分支行在场）");

  // Files 栈：桌面右栏点文件行走中栏 file tab（不进栈），栈来自行菜单「在 Git 中查看
  // diff」（dirty 行）→ 栏内 diff 详情。
  await dp.locator('[data-desktop-inspector] [role="tab"]', { hasText: "文件" }).first().click();
  const filesBody = dp.locator('[data-desktop-inspector] [data-panel-tab-body="files"]');
  await filesBody.locator(".setrow").first().waitFor({ timeout: 10000 });
  // 本探针的 dirty 文件 = git diff mock 里的 README.md（行菜单才会出现「在 Git 中查看 diff」）。
  const dirtyRow = filesBody.locator(".setrow").filter({ hasText: "README.md" }).first();
  await dirtyRow.click({ button: "right" });
  await dp.getByRole("menuitem", { name: "在 Git 中查看 diff" }).first().click();
  await filesBody.locator(".stack-page").waitFor({ timeout: 5000 });
  const filesEnter = await readStackState(
    dp,
    '[data-desktop-inspector] [data-panel-tab-body="files"] .stack-page',
  );
  ok(
    filesEnter?.state === "enter" && filesEnter?.anims.includes("stack-page-in"),
    `Files 栏内 diff 入栈播 stack-page-in（${JSON.stringify(filesEnter?.anims)}）`,
  );
  await dp.waitForTimeout(VT_SETTLE);
  await filesBody.getByRole("button", { name: "返回 Git" }).click();
  const filesExit = await readStackState(
    dp,
    '[data-desktop-inspector] [data-panel-tab-body="files"] .stack-page',
  );
  ok(filesExit?.state === "exit", `Files 栏内 diff 返回播退出相位（${filesExit?.state}）`);
  await filesBody
    .locator(".stack-page")
    .waitFor({ state: "detached", timeout: 5000 })
    .catch(() => {});
  ok((await filesBody.locator(".stack-page").count()) === 0, "Files 退出动画播完弹栈 → 回列表");

  // reduced-motion：同一操作不产生 stack-page 动画。
  const rmDesk = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    reducedMotion: "reduce",
    storageState: await ctx.storageState(),
  });
  await rmDesk.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  const rmDp = await rmDesk.newPage();
  await setupMocks(rmDp);
  await rmDp.goto(`${ORIGIN}/projects/proj1`);
  const rmGit = rmDp.locator('[data-desktop-inspector] [data-panel-tab-body="git"]');
  await rmGit.locator("[data-git-branch-row]").first().waitFor({ timeout: 15000 });
  await rmGit.locator(".setrow", { hasText: "README.md" }).first().click();
  await rmGit.locator(".stack-page").waitFor({ timeout: 5000 });
  const rmState = await readStackState(rmDp, "[data-desktop-inspector] .stack-page");
  // 站点级 reduced-motion 兜底把 animation-duration 压到 0.01ms（实例仍在，只是瞬时完成）——
  // 断有效时长而非「动画不存在」。
  ok(
    (rmState?.durations ?? []).every((d) => typeof d === "number" && d <= 0.01),
    `reduced-motion 下 stack-page 动画时长压到 0（${JSON.stringify(rmState?.durations)}）`,
  );
  await desktop.close();
  await rmDesk.close();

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
