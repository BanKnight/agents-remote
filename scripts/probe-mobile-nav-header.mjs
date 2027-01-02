// 移动端顶部导航探针（design_spec §7.6 / redesign-v2 §6.22：MobileNavBar + 大标题收缩 +
// 玻璃动作组 + 手势返回）。
//
// DOM 几何硬数据断言（禁截图）：
//   Part 1 projects L1：导航行 52px + 收缩前 inline 标题隐藏 / 大标题在滚动内容内 +
//     玻璃动作组（.lg-glass 胶囊 + 32×32 按钮 + aria-label）+ 滚动后 data-collapsed +
//     标题淡入 + 玻璃浮现 + 滚回恢复。
//   Part 2 settings（push 页）：root 也有玻璃返回胶囊 + 居中标题「设置」+ 无大标题 +
//     无底部一级导航；返回离开设置（深链 fallback /projects）；detail icon-only 返回 +
//     标题绝对居中（中心 x ≈ 行中心，容差 4px）。
//   Part 3 插件市场（PluginNav 同构）：文字返回「插件」。
//   Part 4 工作台行 1（project scope）：文字返回「项目」+ [检视面板][更多操作] 玻璃组。
//   Part 5 手势返回：project scope 页左缘 pointer 序列 → URL 回 /projects（navigate 兜底）。
//   Part 5b 手势 state 版（settings detail）：短滑不触发 / 长滑回 root。
//
// 全 mock API（无真实数据创建/删除）；WS 阻断（verification.md 教训：透传会被真实
// sessions 帧顶掉 REST mock）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-mobile-nav-header.mjs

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

// 12 个候选分属 8 个项目：活动/项目列表超 preview(3) → 段标题行折叠 chevron 在场，
// 展开活动后内容必超一屏（收缩断言前提）。
const CANDIDATES = Array.from({ length: 12 }, (_, i) => ({
  id: `agent_${i + 1}`,
  projectName: `proj${(i % 8) + 1}`,
  provider: "claude",
  displayName: `inst-${i + 1}`,
  status: i === 0 ? "running" : "idle",
  createdAt: "2026-09-22T00:00:00.000Z",
  updatedAt: "2026-09-22T00:00:00.000Z",
}));

const PROJECTS = Array.from({ length: 8 }, (_, i) => ({
  name: `proj${i + 1}`,
  path: `/srv/projects/proj${i + 1}`,
}));

async function setupMocks(page) {
  // 全局文件 L1（Part 6）：根目录列表 mock（空树即可断言标题/地址栏次序）。
  await page.route(/\/api\/root\/files(\?.*)?$/, (r) =>
    r.fulfill(json({ projectName: "", path: "", parentPath: null, entries: [] })),
  );
  await page.route("**/api/projects", (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill(json(PROJECTS));
    }
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: PROJECTS.map((p) => p.name),
        candidates: CANDIDATES.map((a) => ({
          sessionId: a.id,
          projectName: a.projectName,
          displayName: a.displayName,
          status: a.status,
          provider: a.provider,
          type: "agent",
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        })),
      }),
    ),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        sessions: [
          {
            id: "agent_1",
            projectName: "proj1",
            provider: "claude",
            displayName: "inst-1",
            status: "running",
            createdAt: CANDIDATES[0].createdAt,
            model: "opus",
            permissionMode: "plan",
            claudeSessionId: "uuid-a1",
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/[^/]+$/, (r) =>
    r.fulfill(
      json({
        session: {
          id: "agent_1",
          projectName: "proj1",
          provider: "claude",
          displayName: "inst-1",
          status: "running",
          createdAt: CANDIDATES[0].createdAt,
          model: "opus",
          permissionMode: "plan",
          claudeSessionId: "uuid-a1",
        },
        availableModels: ["opus"],
        availablePermissionModes: ["plan"],
      }),
    ),
  );
  await page.route(/\/api\/mcp(\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/installed\?.*$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/updates\?.*$/, (r) => r.fulfill(json({ updates: [] })));
  // /api/chat-sessions 已随全局聊天退役删除（本探针不再 mock，应用也不再请求）。
  // WS 阻断：handler 不 connectToServer = 页面侧连接关闭 → applyShellsFrame 不会用
  // 真实会话帧整体覆盖 ["overview"] 缓存（verification.md「mock 完备性」教训），
  // REST mock 保持唯一数据源，列表行数确定。
  await page.routeWebSocket(/stream/, () => {});
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

/** MobileNavBar 几何与状态（页面内首个可见 header[data-nav-bar]；浮层/保活层可能有隐藏副本）。 */
async function navBarState(page) {
  return page.evaluate(() => {
    const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
      (h) => h.getBoundingClientRect().height > 0,
    );
    if (!header) return null;
    const rect = header.getBoundingClientRect();
    // 材质背景层 = [data-nav-material]（2026-12-02 起语义 token 自绘，不再是 glisse
    // Glass——rim 在通栏长条上会呈可见边框；胶囊按钮仍用 .lg-glass）。属性锚点替代
    // 位置型选择器（design review P3-5）。
    const glassLayer = header.querySelector("[data-nav-material]");
    // 材质层结构（2026-12-10 二轮渐进模糊）：外层 [data-nav-material] 承载 opacity，
    // 内层 = 共享 GlassEdgeMaterial（.glass-edge，4 个 <i> 各一层递减 mask 的 backdrop
    // blur + ::after wash）——移动导航行与桌面 tab 栏同一组件。
    const fillLayer = glassLayer?.firstElementChild ?? glassLayer;
    const glassStyle = fillLayer ? getComputedStyle(fillLayer) : null;
    const layerStyle = glassLayer ? getComputedStyle(glassLayer) : null;
    const glassEdgeIts = glassLayer ? [...glassLayer.querySelectorAll(".glass-edge > i")] : [];
    const glassEdgeStyles = glassEdgeIts.map((i) => getComputedStyle(i));
    // scroll edge effect = glisse ScrollArea（2026-12-02 五轮：内容滚到导航行下必须走
    // ScrollArea，不自绘 mask；bar 深度 = 导航行 + safe-area，内容在栏下由 glisse 软化）。
    const area = document.querySelector(".lg-scroll-area[data-bar]");
    const areaStyle = area ? getComputedStyle(area) : null;
    const view = area?.querySelector(":scope > .lg-scroll-view");
    const viewStyle = view ? getComputedStyle(view) : null;
    const edgeEl = area?.querySelector(":scope > .lg-scroll-edge[data-bar]");
    const edgeIts = area
      ? [...area.querySelectorAll(":scope > .lg-scroll-edge[data-bar] > i")]
      : [];
    const itsStyle = edgeIts.map((i) => getComputedStyle(i));
    const back = header.querySelector(":scope > div > button");
    const backSvg = back?.querySelector("svg");
    const backGlass = back?.querySelector(".lg-glass");
    const backGlassRect = backGlass?.getBoundingClientRect();
    // label 读法：ShellIcon 外层是 <span><svg/></span> 包装（textContent 空），不能
    // querySelector("span")——取按钮整体 textContent（svg 无文本，即 label 文案）。
    const backLabel = back?.textContent ?? null;
    const title = header.querySelector("[data-nav-title]");
    const titleStyle = title ? getComputedStyle(title) : null;
    const largeTitle = [...document.querySelectorAll("h1")].find((h) =>
      h.className.includes("text-large-title"),
    );
    const buttons = [...header.querySelectorAll("button")].filter((b) => b !== back);
    const btn = buttons[0];
    const btnRect = btn?.getBoundingClientRect();
    const scrollable = (el) => {
      let cur = el?.parentElement;
      while (cur && cur !== document.body) {
        if (cur.scrollHeight > cur.clientHeight + 1) return true;
        cur = cur.parentElement;
      }
      return false;
    };
    return {
      exists: true,
      h: Math.round(rect.height),
      collapsed: header.hasAttribute("data-collapsed"),
      glassOpacity: layerStyle ? Number(layerStyle.opacity) : null,
      materialMask: (layerStyle?.maskImage || layerStyle?.webkitMaskImage) ?? "",
      materialBottom: glassLayer && layerStyle?.bottom ? layerStyle.bottom : null,
      glassBorderW: glassStyle?.borderTopWidth ?? null,
      glassShadow: glassStyle?.boxShadow ?? null,
      glassBackdrop: glassStyle?.backdropFilter ?? glassStyle?.webkitBackdropFilter ?? null,
      // 渐进模糊（2026-12-10 二轮）：4 层 <i> 各自 backdrop-filter + mask 递减。
      glassEdgeBlurs: glassEdgeStyles.map(
        (st) => st.backdropFilter || st.webkitBackdropFilter || "",
      ),
      glassEdgeMasks: glassEdgeStyles.map((st) => st.maskImage || st.webkitMaskImage || ""),
      // 材质 wash（2026-12-10 二轮）：底色不再是元素 background-color，而是 .glass-edge
      // ::after 的纵向渐变（color-mix(glisse --lg-glass, navMaterialFill) → transparent）。
      glassBg: glassStyle?.backgroundColor ?? null,
      glassWash: (() => {
        const edge = glassLayer?.querySelector(".glass-edge");
        if (!edge) return null;
        const st = getComputedStyle(edge, "::after");
        return st.backgroundImage || st.background || null;
      })(),
      // P4 rim 回归防护：材质层自身与后代都不得是 .lg-glass——通栏长条上 Glass 的
      // rim/edge hairline 呈可见边框（2026-12-02 真机反馈），Glass 只允许在胶囊。
      // design review P3：只查后代防不住「材质层自身改成 .lg-glass」的 rim 回归，须含自身。
      glassHasGlassClass:
        !!glassLayer &&
        (glassLayer.classList.contains("lg-glass") || !!glassLayer.querySelector(".lg-glass")),
      // ScrollArea：bar 深度 / 视图垫高 / 4 层渐进模糊 / 软化通道。--lg-edge-top-size 是
      // 未注册的自定义属性（computed 保留 calc 串），深度用量出来的人用值断言：view
      // padding-top 与代理滚动条 top 都吃这个深度。
      hasScrollArea: !!area,
      edgeH: edgeEl ? Math.round(edgeEl.getBoundingClientRect().height) : null,
      edgeTopSize: areaStyle?.getPropertyValue("--lg-edge-top-size").trim() ?? null,
      viewPadTop: viewStyle?.paddingTop ?? null,
      scrollerInsetTop: (() => {
        const s = area?.querySelector(":scope > .lg-scroller");
        return s ? getComputedStyle(s).top : null;
      })(),
      edgeTop: areaStyle?.getPropertyValue("--lg-edge-top").trim() ?? null,
      edgeBlurs: itsStyle.map((st) => st.backdropFilter || st.webkitBackdropFilter || ""),
      edgeMasks: itsStyle.map((st) => st.maskImage || st.webkitMaskImage || ""),
      soften: area?.getAttribute("data-soften") ?? null,
      under: area?.hasAttribute("data-under") ?? false,
      areaFilter: area?.style.filter ?? "",
      areaMask: (areaStyle?.maskImage || areaStyle?.webkitMaskImage) ?? "",
      viewMask: (viewStyle?.maskImage || viewStyle?.webkitMaskImage) ?? "",
      // 材质==胶囊同源校验的胶囊侧取样：.lg-glass 本体 background-color = var(--lg-glass)
      // （glisse dist/styles.css:180-182），直接比较两层的 computed backgroundColor。
      theme: document.documentElement.getAttribute("data-theme"),
      pillBg: (() => {
        const pill = header.querySelector(".lg-glass");
        return pill ? getComputedStyle(pill).backgroundColor : null;
      })(),
      backText: backLabel?.trim() ?? null,
      // 返回前景色（2026-12-02 优化点②：苹果规范返回为正常前景色，不再是主色蓝）。
      backColor: back ? getComputedStyle(back).color : null,
      backHasSvg: !!backSvg,
      backGlassH: backGlassRect ? Math.round(backGlassRect.height) : null,
      backGlassW: backGlassRect ? Math.round(backGlassRect.width) : null,
      titleText: title?.textContent ?? null,
      titleOpacity: titleStyle?.opacity ?? null,
      titleCenterX: title
        ? Math.round(title.getBoundingClientRect().left + title.getBoundingClientRect().width / 2)
        : null,
      headerCenterX: Math.round(rect.left + rect.width / 2),
      largeTitleExists: !!largeTitle,
      largeTitleScrollable: largeTitle ? scrollable(largeTitle) : false,
      actionBtnCount: buttons.length,
      actionBtnW: btnRect ? Math.round(btnRect.width) : null,
      actionBtnH: btnRect ? Math.round(btnRect.height) : null,
      actionBtnLabels: buttons.map((b) => b.getAttribute("aria-label")),
      glassPillInHeader: !!header.querySelector(".lg-glass"),
    };
  });
}

/**
 * 段标题行折叠态（2026-12-02 四轮优化点②）：两个段（全局活动 / 项目）的 chevron 折叠钮
 * 与各自 CollapsibleRows 容器状态。按钮以 aria-label 定位（视觉仅图标，文案退为可访问名）。
 * 折叠 = 完全折叠（用户确认）：DOM 序 wraps[0] 活动卡外层 / wraps[1] 活动行 / wraps[2] 项目卡。
 */
async function collapseState(page) {
  return page.evaluate(() => {
    // 按 data-list-collapse 锚点取（展开后 aria-label 会从「查看全部」翻成「收起」，
    // 文本/label 定位不稳）；DOM 序 = 全局活动段在前、项目段在后。
    const btns = [...document.querySelectorAll("button[data-list-collapse]")];
    const read = (i) => {
      const btn = btns[i];
      if (!btn) return null;
      // rotate 落在 ShellIcon 的 span 上（Tailwind v4 rotate-* 是独立 `rotate` 属性，
      // frontend-notes §19），svg 只是 size-full 子元素——必须读 data-shell-icon 容器。
      const icon = btn.querySelector("[data-shell-icon]") ?? btn.querySelector("svg");
      const r = btn.getBoundingClientRect();
      const cs = getComputedStyle(btn);
      return {
        label: btn.getAttribute("aria-label"),
        expanded: btn.getAttribute("aria-expanded"),
        color: cs.color,
        rotate: icon ? getComputedStyle(icon).rotate : null,
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    };
    const wraps = [...document.querySelectorAll("[data-collapsible-rows]")].map((el) => ({
      rows: getComputedStyle(el).gridTemplateRows,
      h: Math.round(el.getBoundingClientRect().height),
      transition: getComputedStyle(el).transitionProperty,
      duration: getComputedStyle(el).transitionDuration,
    }));
    return {
      activity: read(0),
      projects: read(1),
      wraps,
      // 原底部文字按钮必须绝迹（用户要求删除）。
      legacySeeAll: [...document.querySelectorAll("button")].some((b) =>
        (b.textContent ?? "").includes("查看全部"),
      ),
    };
  });
}

/**
 * 确保 L1 页可滚：两段列表默认完全折叠（一行不留），需把**两个**段都展开才超一屏
 * （只展活动段高度 392px 级，不够）。点击后等所有折叠容器展开到位再返回。
 */
async function ensureScrollable(page) {
  const before = await page.evaluate(() => {
    const large = [...document.querySelectorAll("h1")].find((h) =>
      h.className.includes("text-large-title"),
    );
    let cur = large?.parentElement;
    while (cur && cur !== document.body) {
      if (cur.scrollHeight > cur.clientHeight + 1) return true;
      cur = cur.parentElement;
    }
    return false;
  });
  if (!before) {
    const toggles = page.locator("button[data-list-collapse]");
    const count = await toggles.count();
    let clicked = false;
    for (let i = 0; i < count; i += 1) {
      const toggle = toggles.nth(i);
      if ((await toggle.getAttribute("aria-expanded")) === "false") {
        await toggle.click();
        clicked = true;
      }
    }
    if (clicked) {
      await page.waitForFunction(
        () => {
          const wraps = [...document.querySelectorAll("[data-collapsible-rows]")];
          return wraps.length > 0 && wraps.every((el) => el.getBoundingClientRect().height > 0);
        },
        { timeout: 5000 },
      );
    }
  }
  // 展开动画 300ms 播完后才真正溢出：等滚动容器达标，避免几何断言赶在动画中段落空。
  await page.waitForFunction(
    () => {
      const large = [...document.querySelectorAll("h1")].find((h) =>
        h.className.includes("text-large-title"),
      );
      let el = large?.parentElement;
      while (el && el !== document.body) {
        if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== "visible")
          return true;
        el = el.parentElement;
      }
      return false;
    },
    { timeout: 5000 },
  );
}

// Chromium（本机 WebKit 缺系统依赖起不来；WebKit 分支 = data-soften=backdrop 的 4 层
// backdrop-filter，只能真机验）。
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

// ── Part 1: projects L1 大标题收缩 ────────────────────────────────────────────
console.log("Part 1: projects L1（大标题 + 玻璃动作组 + 收缩）");
await page.goto(`${ORIGIN}/projects`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.waitForTimeout(600);
let s = await navBarState(page);
ok(s !== null, "MobileNavBar 存在");
ok(s.h === 52, `导航行 52px（got ${s.h}；2026-12-10 由 44 上调，胶囊 40 + 上下各 6）`);
ok(!s.collapsed, "初始未收缩（data-collapsed 缺省）");
// 材质层常驻挂载（2026-12-02 起 CSS 自绘、无 lens 成本）：初始必须透明（仅 opacity 过渡）。
ok(s.glassOpacity === 0, `初始材质透明（opacity ${s.glassOpacity}）`);
ok(s.titleOpacity === "0", `收缩前 inline 标题隐藏（opacity ${s.titleOpacity}）`);
ok(s.largeTitleExists, "大标题 h1（text-large-title）在场");
ok(
  s.actionBtnCount === 2 &&
    s.actionBtnW === 40 &&
    s.actionBtnH === 40 &&
    s.actionBtnLabels.every(Boolean),
  `玻璃组 2 按钮 40×40 视觉 + aria-label（got ${s.actionBtnW}×${s.actionBtnH} ${JSON.stringify(s.actionBtnLabels)}；2026-12-02 胶囊尺寸对齐批）`,
);
ok(s.glassPillInHeader, "导航行内 .lg-glass 玻璃胶囊在场");

// ── Part 1b: 项目页两段列表折叠（2026-12-02 四轮优化点②；真机反馈②整行化迁移）──
let c = await collapseState(page);
ok(c.activity !== null && c.projects !== null, "两段标题行折叠行在场（data-list-collapse 定位）");
ok(
  c.activity.expanded === "false" && c.projects.expanded === "false",
  `初始两段均折叠（aria-expanded ${c.activity.expanded}/${c.projects.expanded}）`,
);
const isBlue = (color) => {
  const [r, g, b] = (color.match(/\d+/g) ?? []).map(Number);
  return b > r + 20 && b > g;
};
// 2026-12-02 真机反馈②：iOS 折叠指示是灰（secondaryLabel），蓝 chevron 退役——
// 按钮前景色（含 chevron currentColor）非蓝即合规。
ok(
  !isBlue(c.activity.color) && !isBlue(c.projects.color),
  `折叠行非主色蓝（activity ${c.activity.color} / projects ${c.projects.color}）`,
);
// 整行按钮：宽 = 内容宽（≥300 = 全行命中），高 ≥28（HIG 控件下限）。
ok(
  c.activity.w >= 300 && c.activity.h >= 28 && c.projects.h >= 28,
  `折叠行整行宽 + 命中高 ≥28（got ${c.activity.w}×${c.activity.h} / ${c.projects.w}×${c.projects.h}）`,
);
ok(
  (c.activity.rotate === "none" || c.activity.rotate === "0deg") &&
    (c.projects.rotate === "none" || c.projects.rotate === "0deg"),
  `折叠态 chevron 向右（rotate ${c.activity.rotate}）`,
);
ok(
  c.wraps.length === 3 && c.wraps[0].h === 0 && c.wraps[0].rows === "0px",
  `折叠态整卡完全收起（一行不留：外套高度 ${c.wraps[0]?.h} / rows ${c.wraps[0]?.rows}）`,
);
ok(!c.legacySeeAll, "原卡片底部「查看全部 X ›」文字按钮已删除");
// 段标题行仅剩标题文案：右侧统计（「● N 进行中」/「项目 · N」计数）已删除。
const headerTexts = await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button[data-list-collapse]")];
  return {
    activity: btns[0]?.textContent?.trim() ?? null,
    projects: btns[1]?.textContent?.trim() ?? null,
  };
});
ok(
  headerTexts.activity === "全局活动" && headerTexts.projects === "项目",
  `段标题行统计已删除（活动「${headerTexts.activity}」/ 项目「${headerTexts.projects}」）`,
);

// 展开动画：点击 → aria-expanded 翻转 + chevron rotate 90°（向下 = 展开中）+ 溢出行
// grid 轨道 0fr→1fr 过渡（300ms ease-out）。等终态而不写死 sleep——headless Chromium
// 帧调度有 ~300ms 级延迟（类已打上、过渡要等下一帧起跑），固定等待会假挂。
await page.locator("button[data-list-collapse]").first().click();
await page.waitForFunction(
  () => {
    const btn = document.querySelector("button[data-list-collapse]");
    const el = document.querySelector("[data-collapsible-rows]");
    const icon = btn?.querySelector("[data-shell-icon]");
    const raw = icon ? getComputedStyle(icon).rotate : "none";
    const rot = raw === "none" ? 0 : Number.parseFloat(raw);
    return (
      btn?.getAttribute("aria-expanded") === "true" &&
      el !== null &&
      el.getBoundingClientRect().height > 0 &&
      rot >= 90
    );
  },
  { timeout: 5000 },
);
c = await collapseState(page);
ok(c.activity.expanded === "true", `展开后 aria-expanded=true（got ${c.activity.expanded}）`);
ok(c.activity.rotate === "90deg", `展开后 chevron 向下（rotate ${c.activity.rotate}）`);
ok(
  c.wraps[0].h > 0 && c.wraps[0].rows !== "0px",
  `展开后整卡可见（h=${c.wraps[0]?.h} / rows ${c.wraps[0]?.rows}）`,
);
ok(
  c.wraps[0].transition.includes("grid-template-rows") && c.wraps[0].duration.startsWith("0.3"),
  `展开动画契约 = grid-template-rows 300ms（${c.wraps[0].transition} / ${c.wraps[0].duration}）`,
);
await page.locator("button[data-list-collapse]").first().click();
await page.waitForFunction(
  () => {
    const btn = document.querySelector("button[data-list-collapse]");
    const el = document.querySelector("[data-collapsible-rows]");
    const icon = btn?.querySelector("[data-shell-icon]");
    const raw = icon ? getComputedStyle(icon).rotate : "none";
    const rot = raw === "none" ? 0 : Number.parseFloat(raw);
    return (
      btn?.getAttribute("aria-expanded") === "false" &&
      el !== null &&
      el.getBoundingClientRect().height === 0 &&
      rot === 0
    );
  },
  { timeout: 5000 },
);
c = await collapseState(page);
ok(
  c.activity.expanded === "false" && c.wraps[0].h === 0,
  `再点收起回 0 高（aria-expanded ${c.activity.expanded} / h ${c.wraps[0]?.h}）`,
);
// 材质层玻璃同源 + rim 防护（P4）：显式钉浅色主题后，材质 bg 必须 = glisse 浅色
// --lg-glass 值且与胶囊 .lg-glass 的 computed 背景**完全相同**（同源硬校验，design
// review P3-8：二选一断言不校验主题对应、不比胶囊会放过主题错配/失去同源）；材质层
// 自身与后代都禁 .lg-glass（通栏 rim = 可见边框回归，P3-7）。
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
await page.waitForTimeout(120);
// 材质底色 = glisse --lg-glass × navMaterialFill(0.50) 混合（color-mix → oklab 字符串）。
// 断言 alpha 落 0.28–0.34 且**低于**胶囊的 0.6：内容能透出来（2026-12-02 三条优化点②
// 「太糊」修复 = 薄档 toolbar；2026-12-10 三轮「屏顶附近也要能透视」再减到 0.50），
// 同时保留 glisse 同源色相。
const alphaOf = (bg) => {
  if (!bg) return null;
  // oklab/color() 用斜杠分隔（color-mix 结果）；rgba() 用逗号分隔（glisse 变量直出）。
  const slash = /\/\s*([\d.]+)\s*\)/.exec(bg);
  if (slash) return Number(slash[1]);
  const comma = /rgba?\([^)]*,\s*([\d.]+)\s*\)/.exec(bg);
  return comma ? Number(comma[1]) : null;
};
s = await navBarState(page);
const lightAlpha = alphaOf(s.glassWash);
ok(
  lightAlpha !== null && lightAlpha >= 0.27 && lightAlpha <= 0.34 && lightAlpha < alphaOf(s.pillBg),
  `浅色材质 wash = glisse 同源薄档（alpha ${lightAlpha} ∈ [0.27,0.34] 且 < 胶囊 ${alphaOf(s.pillBg)}；wash ${s.glassWash}）`,
);
ok(!s.glassHasGlassClass, "材质层（自身与后代）无 .lg-glass（rim 回归防护）");
// 深色态：data-theme=dark 后材质与胶囊同步切到 glisse 深色值（两态同为一片玻璃）。
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
await page.waitForTimeout(120);
const darkS = await navBarState(page);
const darkAlpha = alphaOf(darkS.glassWash);
ok(
  darkAlpha !== null && darkAlpha >= 0.27 && darkAlpha <= 0.35 && darkAlpha < alphaOf(darkS.pillBg),
  `深色材质 wash = glisse 深色薄档（alpha ${darkAlpha} ∈ [0.27,0.35] 且 < 胶囊 ${alphaOf(darkS.pillBg)}，theme=${darkS.theme}；wash ${darkS.glassWash}）`,
);
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
await page.waitForTimeout(120);

// 动作按钮热区 = 视觉 40 + ::after 环 2px = 44×44（HIG 触控目标下限；frontend-notes §31
// 命中区按实际量度验收——elementFromPoint 四边中点外 1px 命中自身**或同组相邻按钮**：
// 组内 gap 2px < 环扩 2px×2，相邻热区在缝上重叠，命中邻居 = 热区连续覆盖，同样有效）。
const hitTargets = await page.evaluate(() => {
  const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
    (h) => h.getBoundingClientRect().height > 0,
  );
  const buttons = [...(header?.querySelectorAll("button") ?? [])].filter(
    (b) => !b.textContent?.includes("‹") && b.getAttribute("aria-label") !== "返回",
  );
  return buttons.slice(0, 2).map((btn) => {
    const r = btn.getBoundingClientRect();
    const midY = r.top + r.height / 2;
    const midX = r.left + r.width / 2;
    const probe = (x, y) => {
      const hit = document.elementFromPoint(x, y)?.closest("button");
      return !!hit && (hit === btn || hit.closest(".lg-glass") === btn.closest(".lg-glass"));
    };
    return {
      label: btn.getAttribute("aria-label"),
      w: Math.round(r.width),
      h: Math.round(r.height),
      left: probe(r.left - 1, midY),
      right: probe(r.right + 1, midY),
      top: probe(midX, r.top - 1),
      bottom: probe(midX, r.bottom + 1),
    };
  });
});
ok(
  hitTargets.length === 2 &&
    hitTargets.every((t) => t.w === 40 && t.h === 40 && t.left && t.right && t.top && t.bottom),
  `动作按钮 44×44 有效热区（40 视觉 + after 环 2px，四边外 1px 命中自身或同组按钮：${JSON.stringify(hitTargets)}）`,
);

await ensureScrollable(page);
s = await navBarState(page);
ok(s.largeTitleScrollable, "大标题在可滚动容器内（随内容滚走）");

// 滚动触发收缩：大标题滚过导航行 → data-collapsed + 标题淡入 + 玻璃浮现。
const marked = await page.evaluate(() => {
  const large = [...document.querySelectorAll("h1")].find((h) =>
    h.className.includes("text-large-title"),
  );
  let el = large?.parentElement;
  while (el && el !== document.body) {
    if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== "visible") {
      el.setAttribute("data-probe-scroll", "1");
      return true;
    }
    el = el.parentElement;
  }
  return false;
});
ok(marked, "定位滚动容器成功");
// 双阈值（优化点①）：小滚 20px（<52）→ 玻璃已浮现（内容已进入导航行背后），但未切
// inline 标题（data-collapsed 缺）——material 阈值 8px、title 阈值 52px。
await page.evaluate(() => {
  const el = document.querySelector("[data-probe-scroll='1']");
  el.scrollTop = 20;
  el.dispatchEvent(new Event("scroll", { bubbles: true }));
});
// ensureScrollable 的 toggle.click() 可能已把容器滚过 52px（material 早已是 1），
// 所以下面等「opacity === 1」会立刻返回——必须等两帧 rAF 让 scroll handler 消费新的
// scrollTop 并提交 collapsed=false（rAF 节流 + setState 重渲染），否则读到旧 collapsed。
await page.evaluate(
  () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
);
await page.waitForFunction(
  () => {
    const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
      (h) => h.getBoundingClientRect().height > 0,
    );
    const layer = header?.querySelector(":scope > div[aria-hidden]");
    // 状态型 wait（消时序竞态）：小滚 20px 只该让 material=1（玻璃浮现）、不该切 inline 标题，
    // 必须同时等 collapsed 提交为 false 再采样（否则读旧 state 假 FAIL）。
    return (
      header &&
      !header.hasAttribute("data-collapsed") &&
      layer &&
      getComputedStyle(layer).opacity === "1"
    );
  },
  { timeout: 3000 },
);
s = await navBarState(page);
ok(s.glassOpacity === 1, `小滚 20px 玻璃已浮现（opacity ${s.glassOpacity}；material 阈值 8px）`);
// scroll edge effect（五轮：改走 glisse ScrollArea，不再自绘 mask）：bar 深度 = 导航行
// 52px（探针无 safe-area），滚动视图垫高同值 = 内容从栏底起；栏下内容由 glisse 的
// 4 层渐进模糊边带软化（WebKit backdrop）或 SVG filter + mask 渐隐（Chromium）。
ok(s.hasScrollArea, "滚动容器 = glisse ScrollArea（.lg-scroll-area[data-bar] 在场）");
ok(
  s.viewPadTop === "52px" && s.scrollerInsetTop === "52px",
  `ScrollArea bar 深度 = 导航行（view padding-top=${s.viewPadTop} / scroller top=${s.scrollerInsetTop} / 声明 ${s.edgeTopSize}）`,
);
const blurPx = s.edgeBlurs.map((b) => (b.match(/blur\(([\d.]+)px\)/) ?? [])[1] ?? null);
ok(
  s.edgeBlurs.length === 4 &&
    blurPx.join(",") === "2,4,6,10" &&
    s.edgeMasks.every((m) => /linear-gradient/.test(m)),
  `4 层渐进模糊 + mask 渐隐（blur=${blurPx.join("/")} / mask ${s.edgeMasks[0]}）`,
);
ok(
  s.areaFilter.startsWith("url(") || s.soften === "backdrop",
  `滚动后软化通道激活（Chromium filter=${s.areaFilter || "—"} / WebKit data-soften=${s.soften}）`,
);
ok(
  (s.areaFilter.startsWith("url(") && /linear-gradient/.test(s.areaMask)) ||
    /linear-gradient/.test(s.viewMask),
  `软化 mask 就位（area mask=${s.areaMask || "—"} / view mask=${s.viewMask || "—"}）`,
);
ok(!s.collapsed, "小滚 20px 尚未切 inline 标题（data-collapsed 缺；title 阈值 52px）");
await page.evaluate(() => {
  const el = document.querySelector("[data-probe-scroll='1']");
  el.scrollTop = 200;
  el.dispatchEvent(new Event("scroll", { bubbles: true }));
});
// 玻璃过渡走 scroll→rAF→setState→class→200ms transition 链路，固定 sleep 会读到中间
// 态——轮询等终态（collapsed class 与玻璃 opacity 同一次渲染切换）。
await page.waitForFunction(
  () => {
    const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
      (h) => h.getBoundingClientRect().height > 0,
    );
    const layer = header?.querySelector(":scope > div[aria-hidden]");
    const title = header?.querySelector("[data-nav-title]");
    // 小滚段已让玻璃提前到位（opacity 1），此处须等 inline 标题 200ms 过渡完成。
    return (
      header?.hasAttribute("data-collapsed") &&
      layer &&
      getComputedStyle(layer).opacity === "1" &&
      title &&
      getComputedStyle(title).opacity !== "0"
    );
  },
  { timeout: 3000 },
);
s = await navBarState(page);
ok(s.collapsed, "滚动 200px 后收缩（data-collapsed）");
ok(s.glassOpacity === 1, `材质浮现（opacity ${s.glassOpacity}）`);
ok(
  s.glassBorderW === "0px" && s.glassShadow === "none",
  `材质无边框/无 rim/无投影（border ${s.glassBorderW}, shadow ${s.glassShadow}；2026-12-02 真机反馈回归防护）`,
);
// 渐进模糊（2026-12-10 二轮用户纠正）：4 层 backdrop blur，mask 递减
// （顶部最模糊、下缘完全清晰）——单层 blur 已否证。三/四轮真机调参后定为 2/3/5/7px
// （层结束 100/78/56/38%，导航行区保留约 50% 透视）。
const navBlurs = s.glassEdgeBlurs.map((b) => (b.match(/blur\(([\d.]+)px\)/) ?? [])[1] ?? null);
ok(
  s.glassEdgeBlurs.length === 4 &&
    navBlurs.join("/") === "2/3/5/7" &&
    s.glassEdgeMasks.every((m) => /linear-gradient/.test(m)),
  `导航行 4 层渐进模糊（blur=${navBlurs.join("/")} / mask ${s.glassEdgeMasks[0]}）`,
);
ok(s.titleOpacity !== "0", `inline 标题淡入（opacity ${s.titleOpacity}，200ms 过渡后非 0）`);
// 滚回恢复。
await page.evaluate(() => {
  const el = document.querySelector("[data-probe-scroll='1']");
  el.scrollTop = 0;
  el.dispatchEvent(new Event("scroll", { bubbles: true }));
});
await page.waitForFunction(
  () => {
    const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
      (h) => h.getBoundingClientRect().height > 0,
    );
    const layer = header?.querySelector(":scope > div[aria-hidden]");
    return (
      !header?.hasAttribute("data-collapsed") && layer && getComputedStyle(layer).opacity === "0"
    );
  },
  { timeout: 3000 },
);
s = await navBarState(page);
ok(!s.collapsed, "滚回顶部恢复未收缩");
ok(s.glassOpacity === 0, `滚回后玻璃退场（opacity ${s.glassOpacity}）`);
await page.evaluate(() => {
  document.querySelector("[data-probe-scroll='1']")?.removeAttribute("data-probe-scroll");
});

// ── Part 2: settings root / detail ────────────────────────────────────────────
console.log("Part 2: settings（push 页：root 也有返回 + 居中标题）");
await page.goto(`${ORIGIN}/settings`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.waitForTimeout(400);
s = await navBarState(page);
ok(s !== null && s.h === 52, `settings root 导航行 52px（got ${s?.h}）`);
// 2026-12-04：设置改 push 页——root 不再是 tab 根，大标题收缩形态退役，头部统一 =
// 玻璃返回胶囊 + 居中标题「设置」；底部一级导航移除。
ok(
  s?.backText === "" && s.backHasSvg && s.backGlassW === 40 && s.backGlassH === 40,
  `root 返回玻璃胶囊 40×40（got ${s?.backGlassW}×${s?.backGlassH}）`,
);
ok(!s.largeTitleExists, "settings root 无大标题（收缩形态已退役）");
ok(
  s?.titleText === "设置" &&
    s.titleCenterX !== null &&
    Math.abs(s.titleCenterX - s.headerCenterX) <= 4,
  `root 标题「${s?.titleText}」绝对居中（中心 ${s?.titleCenterX} vs 行中心 ${s?.headerCenterX}）`,
);
ok(
  (await page.locator("nav[aria-label]").count()) === 0,
  "settings 无底部一级导航（push 页，不是 Tab 目的地）",
);
// root 返回 = 退出设置（深链直达 → fallback 项目页）。
await page.getByRole("button", { name: "返回" }).click();
await page.waitForTimeout(500);
ok(!page.url().includes("/settings"), `root 返回离开设置（→ ${page.url()}）`);
ok(page.url().endsWith("/projects"), "深链直达返回 fallback 项目页");
// 推入来路 → 返回回原页（pop，不堆 history）：项目页 ⚙ → /settings → 返回 → /projects。
await page.getByRole("button", { name: "设置" }).waitFor({ timeout: 5000 });
await page.getByRole("button", { name: "设置" }).click();
await page.waitForTimeout(500);
ok(page.url().includes("/settings"), "项目页 ⚙ 推入设置");
await page.getByRole("button", { name: "返回" }).click();
await page.waitForTimeout(500);
ok(page.url().endsWith("/projects"), "设置返回回原页（history pop）");
await page.goto(`${ORIGIN}/settings`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.waitForTimeout(400);

await page.getByRole("button", { name: "语言" }).click();
await page.waitForTimeout(300);
s = await navBarState(page);
ok(
  s !== null &&
    s.backText === "" &&
    s.backHasSvg &&
    (s.backColor === "rgb(0, 0, 0)" || s.backColor === "rgb(255, 255, 255)"),
  `detail 返回 icon-only（仅 chevron、无文字、ink-title 正常色；got color ${s?.backColor}；2026-12-02 优化点②）`,
);
ok(
  s?.backGlassH === 40 && s?.backGlassW === 40,
  `返回玻璃胶囊 40×40 圆形（got ${s?.backGlassW}×${s?.backGlassH}；2026-12-02 三条优化点①：icon-only 胶囊应为正圆）`,
);
ok(
  s.titleText === "语言" &&
    s.titleCenterX !== null &&
    Math.abs(s.titleCenterX - s.headerCenterX) <= 4,
  `detail 标题「${s?.titleText}」绝对居中（中心 ${s?.titleCenterX} vs 行中心 ${s?.headerCenterX}）`,
);

// ── Part 3: 插件市场（PluginNav 同构）─────────────────────────────────────────
console.log("Part 3: 插件市场（PluginNav）");
await page.goto(`${ORIGIN}/plugins/market`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.waitForTimeout(400);
s = await navBarState(page);
ok(
  s !== null && s.backText === "" && s.backHasSvg,
  `市场页 icon-only 返回（got text ${JSON.stringify(s?.backText)}；优化点②）`,
);

// ── Part 4: 工作台行 1（project scope）────────────────────────────────────────
console.log("Part 4: 工作台行 1（project scope）");
await page.goto(`${ORIGIN}/projects/proj1`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.waitForTimeout(600);
s = await navBarState(page);
ok(
  s !== null && s.backText === "" && s.backHasSvg,
  `行 1 icon-only 返回（got text ${JSON.stringify(s?.backText)}；优化点②）`,
);
// 2026-12-10 完整穿透：工作台导航行 = 浮层（absolute 不占流）+ 内容层从行顶开始 +
// 渐进模糊材质（2026-12-10 二轮：单层 blur 否证，4 层递减 mask）。
const overlayGeo = await page.evaluate(() => {
  const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
    (h) => h.getBoundingClientRect().height > 0,
  );
  if (!header) return null;
  const root = header.parentElement;
  const contentRoot = [...(root?.children ?? [])].find(
    (el) => el !== header && el.getBoundingClientRect().height > 0,
  );
  const edge = header.querySelector("[data-nav-material] .glass-edge");
  const its = edge ? [...edge.querySelectorAll(":scope > i")] : [];
  const hr = header.getBoundingClientRect();
  return {
    position: getComputedStyle(header).position,
    headerTop: Math.round(hr.top),
    contentTop: contentRoot ? Math.round(contentRoot.getBoundingClientRect().top) : null,
    edgeCoverRatio: edge ? edge.getBoundingClientRect().height / hr.height : null,
    layers: its.length,
    blurs: its.map((i) => getComputedStyle(i).backdropFilter || ""),
  };
});
ok(
  overlayGeo?.position === "absolute",
  `工作台导航行 = 浮层（position ${overlayGeo?.position}；2026-12-10 完整穿透）`,
);
ok(
  overlayGeo !== null && overlayGeo.contentTop === overlayGeo.headerTop,
  `内容层从导航行顶开始（content top ${overlayGeo?.contentTop} = header top ${overlayGeo?.headerTop}；穿透前提）`,
);
// 材质 = 共享 GlassEdgeMaterial（与桌面 tab 栏同组件）：铺满行高 + 4 层渐进 blur。
ok(
  overlayGeo?.layers === 4 &&
    Math.abs((overlayGeo?.edgeCoverRatio ?? 0) - 1) < 0.01 &&
    overlayGeo.blurs.every((b) => b.includes("blur")),
  `材质 = 4 层渐进模糊玻璃铺满行高（layers ${overlayGeo?.layers} / cover ${overlayGeo?.edgeCoverRatio}）`,
);
// 安全区避让（绝对定位的包含块 = 父级 padding box，padding-top 推不开浮层行）：模拟刘海
// safe-area 40px，导航行必须落在安全区下缘、材质层再从行顶向上铺回 0（盖住刘海带）。
// 桌面 safe-area=0 测不出该差异，真机形态交用户；此处锁接线。
const safeAreaGeo = await page.evaluate(() => {
  document.documentElement.style.setProperty("--shell-safe-area-top", "40px");
  const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
    (h) => h.getBoundingClientRect().height > 0,
  );
  const hr = header?.getBoundingClientRect();
  const layer = header?.querySelector("[data-nav-material]");
  const lr = layer?.getBoundingClientRect();
  // 内容上穿（2026-12-10 五轮）：工作台根层从屏顶起——面板层 / 线程滚动器盒顶必须到 0（不再
  // 被 main 的 safe-area padding 卡在 y=safe 裁剪），滚动内容才能穿进整块顶部玻璃背后被渐进
  // 模糊；让位改由滚动器自身 padding-top 承担（须含安全区 + 导航行）。
  const tabWrap = document.querySelector("[data-tab-id]");
  const twr = tabWrap?.getBoundingClientRect();
  const scroller = tabWrap?.querySelector('[class*="overflow-y-auto"]');
  const sr = scroller?.getBoundingClientRect();
  const scrollerPadTop = scroller ? parseFloat(getComputedStyle(scroller).paddingTop) : null;
  document.documentElement.style.removeProperty("--shell-safe-area-top");
  return hr && lr
    ? {
        headerTop: Math.round(hr.top),
        layerTop: Math.round(lr.top),
        tabWrapTop: twr ? Math.round(twr.top) : null,
        scrollerTop: sr ? Math.round(sr.top) : null,
        scrollerPadTop,
      }
    : null;
});
ok(
  safeAreaGeo?.headerTop === 40 && safeAreaGeo?.layerTop === 0,
  `模拟 safe-area 40px：导航行落安全区下缘（header top ${safeAreaGeo?.headerTop}）、材质层上铺到 0（layer top ${safeAreaGeo?.layerTop}）`,
);
ok(
  safeAreaGeo?.tabWrapTop === 0 && safeAreaGeo?.scrollerTop === 0,
  `模拟 safe-area 40px：面板层 / 滚动器盒顶到 0（tab ${safeAreaGeo?.tabWrapTop} / scroller ${safeAreaGeo?.scrollerTop}；内容上穿、无 y=safe 硬裁剪）`,
);
ok(
  safeAreaGeo?.scrollerPadTop !== null && safeAreaGeo.scrollerPadTop >= 40 + 52,
  `模拟 safe-area 40px：滚动器让位含安全区 + 导航行（padding-top ${safeAreaGeo?.scrollerPadTop}px）`,
);
ok(
  s?.actionBtnLabels.includes("检视面板") === true &&
    s?.actionBtnLabels.includes("更多操作") === true,
  `[面板][⋯] 玻璃组（labels ${JSON.stringify(s?.actionBtnLabels)}）`,
);
// 条目 3：行 1 中间实例切换 = 40px 玻璃胶囊、内容宽（不撑满）、左对齐贴返回胶囊（gap-1）。
const midRow = await page.evaluate(() => {
  const header = [...document.querySelectorAll("header[data-nav-bar]")].find(
    (h) => h.getBoundingClientRect().height > 0,
  );
  const backBtn = [...(header?.querySelectorAll("button") ?? [])].find(
    (b) => b.querySelector("svg") && !b.getAttribute("aria-label")?.includes("切换实例"),
  );
  const trigger = header?.querySelector('button[aria-label*="切换实例"]');
  const glass = trigger?.querySelector(".lg-glass");
  if (!header || !backBtn || !trigger || !glass) return null;
  const b = backBtn.getBoundingClientRect();
  const t = trigger.getBoundingClientRect();
  const g = glass.getBoundingClientRect();
  return {
    glassH: Math.round(g.height),
    gap: Math.round(t.left - b.right),
    triggerW: Math.round(t.width),
    rowW: Math.round(header.getBoundingClientRect().width),
  };
});
ok(
  midRow !== null && midRow.glassH === 40,
  `行 1 切换 = 40px 玻璃胶囊（got ${midRow?.glassH}；优化点③）`,
);
ok(
  midRow !== null && midRow.gap >= 2 && midRow.gap <= 8,
  `切换胶囊左对齐贴返回胶囊（间距 ${midRow?.gap}px ∈ [2,8]；优化点③）`,
);
ok(
  midRow !== null && midRow.triggerW < midRow.rowW * 0.85,
  `切换胶囊宽度随内容（不撑满整行：trigger ${midRow?.triggerW} < row ${midRow?.rowW}×0.85；优化点③）`,
);
// 条目 4：实例切换浮层 = 玻璃材质（bg = glisse --lg-glass，backdrop blur 16 + saturate）。
await page.getByRole("button", { name: /切换实例/ }).click();
await page.waitForSelector('[data-slot="dropdown-menu-content"]', { timeout: 5000 });
await page.waitForTimeout(250);
const menuGlass = await page.evaluate(() => {
  const el = document.querySelector('[data-slot="dropdown-menu-content"]');
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { bg: cs.backgroundColor, backdrop: cs.backdropFilter || cs.webkitBackdropFilter };
});
ok(
  menuGlass?.bg === "rgba(255, 255, 255, 0.6)",
  `浮层玻璃底色 = glisse --lg-glass（got ${menuGlass?.bg}；优化点④，浅色主题）`,
);
ok(
  (menuGlass?.backdrop ?? "").includes("blur(16px)"),
  `浮层 backdrop blur 16px 生效（got ${menuGlass?.backdrop}；优化点④）`,
);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 条目 3（2026-12-02 三条优化点③）：右上角 ⋯ = 锚定菜单——出现在触发按钮右下方
// （右缘对齐、下距 0-12px），glisse 卡片（2026-12-14 菜单统一批：原 Radix 锚定菜单换
// glisse ContextMenu 卡片；展开动画 = spring(600/46) 从触发点长出，不再是 zoom-in 类名）。
// 卡片外壳透明只承担定位，玻璃材质在 `.lg-menu-surface`（frontend-notes §54）。
await page.getByRole("button", { name: "更多操作" }).click();
await page.waitForSelector(".lg-context-menu-card[role='menu']", { timeout: 5000 });
await page.waitForTimeout(400); // 入场 spring（600/46）落定再取几何
const moreMenu = await page.evaluate(() => {
  const card = document.querySelector(".lg-context-menu-card[role='menu']");
  const trigger = document.querySelector('button[aria-label="更多操作"]');
  if (!card || !trigger) return null;
  const c = card.getBoundingClientRect();
  const t = trigger.getBoundingClientRect();
  const surface = card.querySelector(".lg-menu-surface");
  const cs = getComputedStyle(surface ?? card);
  const probe = document.createElement("div");
  probe.style.background = "var(--lg-glass)";
  document.body.appendChild(probe);
  const tokenBg = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return {
    rightGap: Math.round(t.right - c.right),
    topGap: Math.round(c.top - t.bottom),
    phase: card.getAttribute("data-phase"),
    bg: cs.backgroundColor,
    tokenBg,
    blur: cs.backdropFilter,
    inSheet: !!card.closest(".lg-sheet-panel"),
  };
});
ok(
  moreMenu !== null && Math.abs(moreMenu.rightGap) <= 8 && !moreMenu.inSheet,
  `⋯ 菜单锚定在右上角（右缘对齐 Δ${moreMenu?.rightGap}px、非底部 sheet；优化点③）`,
);
ok(
  moreMenu !== null && moreMenu.topGap >= 0 && moreMenu.topGap <= 12,
  `⋯ 菜单紧随触发器下方展开（下距 ${moreMenu?.topGap}px ∈ [0,12]；优化点③）`,
);
ok(
  moreMenu !== null &&
    moreMenu.phase === "open" &&
    moreMenu.bg === moreMenu.tokenBg &&
    /blur\(/.test(moreMenu.blur ?? ""),
  `⋯ 菜单 = glisse 玻璃卡片（bg ${moreMenu?.bg} = --lg-glass ${moreMenu?.tokenBg}、blur ${moreMenu?.blur}、phase ${moreMenu?.phase}；优化点③）`,
);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 4c：返回栈——会话间切换只 replace 当前 history 条目（2026-12-05 用户反馈：多次切换会话后
// 「返回」要按多次才回项目页）。project → sessionA 是 push（返回可回项目页）；sessionA →
// sessionB 必须 replace，因此**一次返回**应直接落回项目页，而不是先回上一个会话。
const openSwitchMenu = async () => {
  await page.getByRole("button", { name: /切换实例/ }).click();
  await page.waitForSelector('[data-slot="dropdown-menu-content"]', { timeout: 5000 });
  await page.waitForTimeout(200);
};
await openSwitchMenu();
await page
  .getByRole("menuitem", { name: /inst-1/ })
  .first()
  .click();
await page.waitForTimeout(600);
ok(page.url().includes("/projects/proj1/session/agent_1"), `进入会话 A（→ ${page.url()}）`);
await openSwitchMenu();
await page
  .getByRole("menuitem", { name: /inst-2/ })
  .first()
  .click();
await page.waitForTimeout(600);
ok(page.url().includes("/projects/proj2/session/agent_2"), `会话间切换落会话 B（→ ${page.url()}）`);
// 项目 scope 的返回胶囊 aria-label = 「项目」（MobileProjectHeader back.ariaLabel）。
await page.locator("header[data-nav-bar]:visible").getByRole("button", { name: "项目" }).click();
await page.waitForTimeout(600);
ok(page.url().endsWith("/projects/proj1"), `一次返回直落项目页、不回上一个会话（→ ${page.url()}）`);

// ── Part 5: 手势返回（左缘 pointer 序列 → pop-first 回 /projects）─────────────
// 手势 hook 按 frontend-notes §7 契约跳过 pointerType==="mouse"（桌面鼠标拖拽不触发返回），
// 而 page.mouse 只产出 mouse 指针 → 用页内 PointerEvent 序列（pointerType:"touch"）驱动
// hook 逻辑。真实触控管线的滚动抢占/pointercancel 属真机验证面（§14/§22：Chromium 复现不了）。
async function edgeSwipe(dx) {
  await page.evaluate((d) => {
    const x0 = 8;
    const y = 420;
    const target = document.elementFromPoint(x0, y);
    if (!target) return;
    const opts = (x) => ({
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      isPrimary: true,
      pointerType: "touch",
      clientX: x,
      clientY: y,
    });
    target.dispatchEvent(new PointerEvent("pointerdown", opts(x0)));
    for (let i = 1; i <= 8; i++) {
      target.dispatchEvent(new PointerEvent("pointermove", opts(x0 + (d * i) / 8)));
    }
    target.dispatchEvent(new PointerEvent("pointerup", opts(x0 + d)));
  }, dx);
}
console.log("Part 5: 手势返回");
// 上一步返回落项目页后有一帧重渲染（浮层导航 + 内容让位）——等布局稳定再派发指针序列，
// 否则 pointerdown 可能落在即将被替换的节点上（探针实测 flaky，非产品缺陷）。
await page.waitForTimeout(400);
const urlBefore = page.url();
await edgeSwipe(96);
await page.waitForTimeout(600);
ok(
  page.url() !== urlBefore &&
    page.url().includes("/projects") &&
    !page.url().includes("/projects/proj1"),
  `左缘右滑触发返回（${urlBefore} → ${page.url()}）`,
);

// ── Part 5b: 手势 state 版（settings detail）──────────────────────────────────
console.log("Part 5b: settings detail 手势（短滑不触发 / 长滑回 root）");
await page.goto(`${ORIGIN}/settings`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.getByRole("button", { name: "语言" }).click();
await page.waitForTimeout(300);
s = await navBarState(page);
ok(s?.backText === "", "进入 settings detail（icon-only back 在场）");
// 短滑 34px（< 64px 阈值）不触发：仍在 detail（back 在场）。
await edgeSwipe(34);
await page.waitForTimeout(400);
s = await navBarState(page);
ok(s?.backText === "", "短滑 34px 不触发返回（仍在 detail）");
// 长滑 96px（> 64px）触发回 root：标题回「设置」，返回钮仍在（push 页唯一形态）。
await edgeSwipe(96);
await page.waitForTimeout(400);
s = await navBarState(page);
ok(s?.backText === "" && s.titleText === "设置", "长滑 96px 触发返回（回 root，返回钮仍在）");

// ── Part 6: 全局文件 L1 次序（大标题在上、地址栏/搜索在下；2026-12-02 真机反馈）─────
console.log("Part 6: /files L1 次序（大标题 → 地址栏/搜索）");
await page.goto(`${ORIGIN}/files`);
await page.waitForSelector("header[data-nav-bar]:visible", { timeout: 10000 });
await page.waitForTimeout(600);
const filesOrder = await page.evaluate(() => {
  const h1 = [...document.querySelectorAll("h1")].find((h) => h.textContent.trim() === "文件");
  const searchBtn = document.querySelector('button[aria-label="搜索文件"]');
  // FilesPanel 内部还有一条被 hideCrumbHeader 隐藏的 .crumb（display:none，rect 全 0）——
  // 取搜索钮同一行内的可见 crumb（移动页头行）。
  const crumb = searchBtn?.parentElement?.querySelector(".crumb");
  if (!h1 || !searchBtn || !crumb) return null;
  const h1Rect = h1.getBoundingClientRect();
  const searchRect = searchBtn.getBoundingClientRect();
  const crumbRect = crumb.getBoundingClientRect();
  // 滚动容器顶必须 = 导航行底（52px）：曾有移动档 pt-2.5 造成导航行底–+10px 不可滚的带
  // （design review P2-1），与项目/插件 L1 跨页不一致。
  let scroller = h1.parentElement;
  while (scroller && scroller !== document.body) {
    const oy = getComputedStyle(scroller).overflowY;
    if ((oy === "auto" || oy === "scroll") && scroller.clientHeight > 0) break;
    scroller = scroller.parentElement;
  }
  const header = document.querySelector("header[data-nav-bar]");
  // 滚动容器右缘 = 视口宽（overlay 滚动条画在滚动盒 border-box 右缘 → 通铺 = 滚动条贴
  // 屏幕缘；2026-12-02 真机反馈「文件列表滚动条偏内侧」的几何代理断言）。
  const vw = document.documentElement.clientWidth;
  return {
    h1Top: Math.round(h1Rect.top),
    h1Bottom: Math.round(h1Rect.bottom),
    searchTop: Math.round(searchRect.top),
    h1Left: Math.round(h1Rect.left),
    crumbLeft: Math.round(crumbRect.left),
    scrollerTop: scroller ? Math.round(scroller.getBoundingClientRect().top) : null,
    scrollerRight: scroller ? Math.round(scroller.getBoundingClientRect().right) : null,
    navBottom: header ? Math.round(header.getBoundingClientRect().bottom) : null,
    vw,
  };
});
ok(filesOrder !== null, "文件页大标题 / 地址栏 / 搜索钮在场");
ok(
  filesOrder !== null && filesOrder.searchTop >= filesOrder.h1Bottom,
  `地址栏/搜索在大标题下方（h1 bottom ${filesOrder?.h1Bottom} ≤ search top ${filesOrder?.searchTop}）`,
);
ok(
  filesOrder !== null && filesOrder.h1Left === 16 && filesOrder.crumbLeft === 16,
  `大标题与地址栏同在容器 16px 边距（h1 ${filesOrder?.h1Left} / crumb ${filesOrder?.crumbLeft}；滚动容器通铺后由内容侧承担）`,
);
ok(
  filesOrder !== null && filesOrder.scrollerRight === filesOrder.vw,
  `滚动容器右缘 = 视口宽（滚动条贴屏幕缘；got ${filesOrder?.scrollerRight} vs ${filesOrder?.vw}；2026-12-02 滚动条结构修正）`,
);
ok(
  filesOrder !== null && filesOrder.scrollerTop === 0,
  `滚动容器上延穿到导航行背后（scroller top ${filesOrder?.scrollerTop} = 0；优化点①）`,
);
ok(
  filesOrder !== null && filesOrder.h1Top === filesOrder.navBottom,
  `内容起点仍在导航行底（h1 top ${filesOrder?.h1Top} = nav bottom ${filesOrder?.navBottom}；pt-1 在 h1 盒内不改变 rect 起点；优化点①无内容跳位）`,
);

await browser.close();
console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
if (failCount > 0) process.exit(1);
