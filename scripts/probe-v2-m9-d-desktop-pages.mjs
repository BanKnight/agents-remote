// M9 批次 d 探针：桌面版页面（09m 插件 / 10m 全局文件 ⌘F / 07m 设置 mainPage /
// 13 MCP 详情桌面入口 / 预览只读化 §6.10-8）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）——1600×1000 桌面：
//   A. mainPage IA：/plugins /files 中栏整页切换 + 左栏恒 sidewin 项目总览（09m/10m）。
//   B. 13 入口：MCP 列表行点击 → pluginmcp_ focusId 开中栏 tab（MobileMcpDetail 复用）。
//   C. ⌘F（10m pin④）：全局文件页聚焦搜索框 + 客户端 filter 过滤文件行。
//   D. 预览只读化：file tab 无保存钮 + CodeMirror contenteditable=false（双端一致）。
//   E. 07m：设置 = main 整页（mhead h1 + 560px col）+ footnav .on + 无 Dialog overlay。
//   G. 批次 5（§6.12j）：05g 全部会话分组列表（置顶/项目分组/空组/限定符/点行激活）+
//      状态栏审批段（v1.5 批 7：.aprow 橙行退役断言 + .sbar 审批段点击开审批中心）+
//      侧栏分档（Mac 250 / iPad 260）。Part 2 = 1100×800 iPad 档 context（260px + global
//      seg4 + .sbar 在场——iPad ≥1024 与 Mac 同构渲染状态栏，spec §9:327-328）。
//
// mock 三铁律：形状对齐 shared；overview candidates 完备（prune activeIds 源）；
// approvals/stream abort（铁律③，隔离真实环境 WS 推送）。用法：
//   bun scripts/probe-v2-m9-d-desktop-pages.mjs
import { chromium } from "@playwright/test";
import { PHOSPHOR_ICONS } from "../web/src/assets/icons.ts";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";

// overview candidate 形状（shared OverviewCandidate）——左栏项目总览 + prune activeIds 源。
const AGENT_A_OV = {
  type: "agent",
  sessionId: "agent_m9d-1",
  projectName: "proj1",
  provider: "claude",
  displayName: "Probe Agent A",
  status: "running",
  createdAt: "2026-07-26T00:00:00.000Z",
  updatedAt: "2026-07-26T00:00:00.000Z",
};
const AGENT_B_OV = {
  type: "agent",
  sessionId: "agent_m9d-2",
  projectName: "proj2",
  provider: "claude",
  displayName: "Probe Agent B",
  status: "idle",
  createdAt: "2026-07-26T01:00:00.000Z",
  updatedAt: "2026-07-26T01:00:00.000Z",
};
const TERM_T_OV = {
  type: "terminal",
  sessionId: "term_m9d-1",
  projectName: "proj1",
  displayName: "probe-term",
  status: "running",
  createdAt: "2026-07-26T02:00:00.000Z",
  updatedAt: "2026-07-26T02:00:00.000Z",
};
// 项目内 session 形状（id 字段，与 overview candidate 分开构造——批次 b 教训）。
const AGENT_A_S = { ...AGENT_A_OV, id: "agent_m9d-1" };
const TERM_T_S = { ...TERM_T_OV, id: "term_m9d-1" };

// rootBrowse 全局文件页（10m）：root 一级 = proj1 目录；proj1 内 = README.md（filter 与
// preview 断言目标）+ src 目录。
const ROOT_FILES = {
  parentPath: null,
  entries: [{ name: "proj1", path: "proj1", type: "directory", mtimeMs: 0 }],
};
const PROJ1_FILES = {
  parentPath: null,
  entries: [
    { name: "README.md", path: "README.md", type: "file", mtimeMs: 0 },
    { name: "probe.txt", path: "probe.txt", type: "file", mtimeMs: 0 },
    { name: "src", path: "src", type: "directory", mtimeMs: 0 },
  ],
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

/** hex (#rgb/#rrggbb) → "r, g, b"（token hex ↔ computed backgroundColor rgb 字符串对照用）。 */
function hexToRgb(hex) {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const n = parseInt(full, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: ["proj1", "proj2", "proj3"],
        candidates: [AGENT_A_OV, AGENT_B_OV, TERM_T_OV],
      }),
    }),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ subtitles: {} }),
    }),
  );
  await page.route(/\/api\/approvals$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        approvals: [
          {
            projectName: "proj1",
            sessionId: "agent_m9d-1",
            sessionName: "Probe Agent A",
            runtimeKey: "Probe Agent A",
            controlRequestId: "cr_probe_1",
            toolName: "Bash",
            inputSummary: "git push --force origin main",
            createdAt: "2026-07-26T00:00:00.000Z",
            runtimeAlive: true,
          },
        ],
      }),
    }),
  );
  // 05g 置顶段数据源（pin③；§6.12j 批次 5）：置顶 agent_m9d-1。
  await page.route(/\/api\/state\/overview\/pinned-sessions$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: ["agent_m9d-1"] }),
    }),
  );
  // 铁律③：拒掉真实环境 approvals WS，防空快照竞速覆盖 REST mock。
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  // sessions-stream WS 同理隔离：use-session-shells 用服务端帧整体覆盖 ["overview"] 缓存，
  // 真实会话会顶掉探针 candidates（prune activeIds / 左栏平铺断言偶发失败）。帧与 REST 同源。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [AGENT_A_OV, AGENT_B_OV, TERM_T_OV] }));
  });
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [AGENT_A_S] }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [TERM_T_S] }),
    }),
  );
  // F7 状态点依赖 usePanelMeta 的 detail（列表缓存预填兜底也在，detail mock 消除真实 api 噪音）。
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/agent_m9d-1$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session: AGENT_A_S,
        availableModels: ["opus"],
        availablePermissionModes: ["plan"],
      }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/agent-history\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ entries: [] }),
    }),
  );
  // 全局文件页（10m）：rootBrowse 走 /api/root/files，进项目走 project files。
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(ROOT_FILES),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/files(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(PROJ1_FILES),
    }),
  );
  // file tab 预览（D 只读断言目标）。name 必须是 probe.txt——响应 name 决定 md/html render
  // 分支（README.md 会走 render 模式不渲 CodeMirror）。
  await page.route(/\/api\/projects\/proj1\/files\/preview(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        type: "text",
        projectName: "proj1",
        path: "probe.txt",
        name: "probe.txt",
        size: 6,
        content: "probe\n",
        mtimeMs: 0,
      }),
    }),
  );
  // 13 入口：全局 MCP 列表（McpPanel ListRow onOpenDetail 目标）。
  await page.route(/\/api\/mcp$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        servers: [{ name: "probe-mcp", type: "stdio", command: "uvx", args: ["mcp-probe"] }],
      }),
    }),
  );
  // 插件页 skill tab（默认 section）与 18 市场：installed/sources 静态空。
  await page.route(/\/api\/skills\/installed\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ skills: [] }),
    }),
  );
  await page.route(/\/api\/skills\/sources$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sources: [] }),
    }),
  );
  // 07m 设置页数据（SettingsRootView 只读展示；形状对齐 GetSettingsResponse）。
  await page.route(/\/api\/settings$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        settings: {
          runtimes: {
            claude: {
              presets: [],
              activePresetId: "",
              enable1mContext: false,
              effort: "medium",
              autoCompactWindow: "auto",
            },
            // runtimes.pi 已随 settings v6 退役（旧全局聊天 Pi），fixture 不带。
            acp: {},
          },
          skills: { sources: [] },
        },
      }),
    }),
  );
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

/** 左栏 sidewin（GlobalProjectsOverview）是否在渲染（项目树行文本）。 */
async function sideOverviewVisible(page) {
  return page.getByText("proj1", { exact: true }).first().isVisible();
}

(async () => {
  const browser = await chromium.launch();
  try {
    console.log("Part 1: 1600×1000 桌面 → mainPage IA / 13 入口 / ⌘F / 预览只读 / 07m 设置");
    const ctx = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      locale: "zh-CN",
    });
    const page = await ctx.newPage();
    page.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 400)));
    await setupMocks(page);
    await login(page);

    // ── A1. /plugins mainPage ──
    await page.goto(`${WEB_ORIGIN}/plugins`);
    await page.waitForTimeout(1500);
    // §6.12j 批次 4（09m 单页）：桌面插件 mainPage = MobilePluginsOverview（MCP 组标题 +
    // 作用域分段），替代 PluginsPanel 的 seg「MCP」大段切。
    ok(
      (await page.locator(".psect").filter({ hasText: "MCP 服务器" }).count()) >= 1,
      "A1 /plugins 中栏渲染 09m 插件单页（MCP 服务器组标题在）",
    );
    ok((await page.locator(".segc").count()) >= 1, "A1b 09m 作用域分段（全局/本项目）在");
    ok(await sideOverviewVisible(page), "A1 左栏恒 sidewin 项目总览（proj1 树行可见）");
    ok(
      (await page.locator("[data-drop-group]").count()) === 0,
      "A1 无实例区窗格（mainPage 态不渲染工作台实例区）",
    );

    // ── B. 13 入口：MCP 卡点击进深度页（第八轮 pluginView 化，不进 tab 体系）──
    const mcpRow = page.getByText("probe-mcp", { exact: true }).first();
    ok(await mcpRow.isVisible(), "B1 09m MCP 组卡渲染（probe-mcp）");
    await mcpRow.click();
    await page.waitForTimeout(1200);
    ok(
      page.url().includes("focusId=pluginmcp_probe-mcp") ||
        /\/plugins\/mcp\/probe-mcp/.test(page.url()),
      "B2 URL 命中 pluginmcp_probe-mcp（focusId 或深度路由）",
    );
    ok(
      (await page.getByText("probe-mcp").count()) === 1,
      "B3 详情主体渲染 probe-mcp 且无 tab chip（pluginView 化：详情不进 tab 体系，仅 nav 单点）",
    );
    ok((await page.locator(".cfg").count()) > 0, "B3b MobileMcpDetail 配置容器渲染（.cfg 键值段）");
    ok(await sideOverviewVisible(page), "B4 进深度页后左栏仍 sidewin 项目总览");

    // ── A2. /files mainPage ──
    await page.goto(`${WEB_ORIGIN}/files`);
    await page.waitForTimeout(1500);
    const wsearch = page.locator(".app-search input");
    ok(await wsearch.isVisible(), "A2 /files 中栏渲染全局文件页（.app-search 搜索框在）");
    ok(await sideOverviewVisible(page), "A2 左栏恒 sidewin 项目总览");

    // ── A3. 10m 页面形态断言（§6.12j 批次 4）──
    // §6.12k 批次 5 起 /projects 合并 side（WorkbenchSide）恒有分组列表，
    // .seg4 全页计数为 2——10m 断言限定 main section（.app-search 所在 section）。
    ok(
      (await page
        .locator("section")
        .filter({ has: page.locator(".app-search") })
        .locator(".seg4")
        .count()) === 1,
      "A3a 10m 作用域 seg4 恰 1（main section 内，左栏 global seg4 另计）",
    );
    ok(
      (await page.getByRole("tab", { name: "全局", exact: true }).isVisible()) &&
        (await page
          .getByRole("tab", { name: /本项目/ })
          .first()
          .isVisible()),
      "A3b seg4 全局/本项目 两段都在",
    );
    ok(
      (await page.locator(".app-search").getByText("⌘F", { exact: true }).count()) === 1,
      "A3c ⌘F 角标恰 1",
    );
    ok(
      (await page.locator("[aria-label='Project files'] .sgroup.plain .setrow").count()) >= 1,
      "A3d 根层 plain 列表行在（2026-12-05 卡形态退役）",
    );

    // ── B5-B7. market/sources 桌面可达断言（§6.12j 批次 4）──
    await page.goto(`${WEB_ORIGIN}/plugins/market`);
    await page.waitForTimeout(1200);
    const mktSeg = await page.locator(".tabseg").count();
    ok(mktSeg === 1, "B5 /plugins/market 桌面渲染市场页恰 1（tabseg 双段）");
    const mcpMkt = await page.getByText("MCP 服务器", { exact: true }).count();
    ok(mcpMkt >= 1, "B6 市场页 tabseg「MCP 服务器」段按钮在");
    await page.goto(`${WEB_ORIGIN}/plugins/sources`);
    await page.waitForTimeout(1200);
    const srcPage = await page.getByText("市场源管理", { exact: true }).count();
    ok(srcPage >= 1, "B7 源管理页渲染");

    // 回 /files（B7 停在 sources）——C 段在 /files 页做 ⌘F/filter/probe.txt。
    await page.goto(`${WEB_ORIGIN}/files`);
    await page.waitForTimeout(1200);

    // ── C. ⌘F 聚焦 + filter ──
    // 先进 proj1（中栏 section 作用域——左栏 sidewin 项目树有同名行，误点会跳项目工作台），
    // 再 ⌘F 聚焦 + filter 过滤（顺序反了 filter 会把 proj1 行先滤掉，后续点击空找）。
    await page
      .locator("section")
      .filter({ has: page.locator(".app-search") })
      .getByText("proj1", { exact: true })
      .first()
      .click();
    await page.waitForTimeout(800);
    await page.keyboard.press("Control+f");
    await page.waitForTimeout(300);
    ok(
      await page.evaluate(() => document.activeElement?.tagName === "INPUT"),
      "C1 ⌘F 聚焦全局文件页搜索框",
    );
    await page.locator(".app-search input").fill("read");
    await page.waitForTimeout(500);
    const readmeVisible = await page
      .locator("section")
      .filter({ has: page.locator(".app-search") })
      .getByText("README.md")
      .first()
      .isVisible();
    const srcVisible = await page
      .locator("section")
      .getByText("src", { exact: true })
      .first()
      .isVisible();
    ok(readmeVisible, "C2 filter=read 命中 README.md 行");
    ok(!srcVisible, "C3 filter=read 过滤掉 src 行（客户端 filter）");
    await page.locator(".app-search input").fill("");

    // ── D. 10m2 推入态预览（v1.5 批 4：file tab 只读化翻案——推入预览；v1.6 点正文编辑）──
    // 用 .txt（非 md/html → 无 render toggle，直接 source 模式 = CodeMirror）。
    await page
      .locator("section")
      .filter({ has: page.locator(".app-search") })
      .getByText("probe.txt")
      .first()
      .click();

    await page.waitForTimeout(1500);
    ok((await page.locator("h1.font-mono").count()) === 1, "D0 10m2 推入态 h1 文件名（mono）");
    const cmContent = page.locator(".cm-content").first();
    ok((await cmContent.isVisible()) === true, "D1 推入预览渲染代码体（CodeMirror 只读画布）");
    ok(
      (await page.locator(".cm-editor").count()) > 0,
      "D2 预览态只读代码面（批 13 CodeMirror 三态；v1.6 编辑 = 点正文进入）",
    );
    ok(
      (await page.getByRole("button", { name: "保存" }).count()) === 0,
      "D3 无保存按钮（编辑 UI 入口移除，saveFileContent API 保留）",
    );

    // ── E. 07m 设置 mainPage ──
    await page.locator(".footnav button", { hasText: "设置" }).click();
    await page.waitForTimeout(1000);
    ok(page.url().includes("leftMode=settings"), "E1 footnav 设置 → URL leftMode=settings");
    const h1 = page.locator("h1", { hasText: "设置" }).first();
    ok(await h1.isVisible(), "E2 main 整页 mhead h1「设置」");
    const col = page.locator(".max-w-\\[560px\\]").first();
    ok(await col.isVisible(), "E3 560px 居中 col（07m .col 语义）");
    ok(
      await page.evaluate(() => {
        const el = document.querySelector(".footnav .on");
        return el ? el.textContent?.includes("设置") : false;
      }),
      "E4 footnav 设置项 .on 激活",
    );
    ok(
      (await page.locator("[role=dialog]").count()) === 0,
      "E5 无 Dialog overlay（取代 M7 居中弹窗）",
    );
    ok(await sideOverviewVisible(page), "E6 设置页左栏仍 sidewin 项目总览");
    ok(
      await page
        .locator("h1")
        .first()
        .evaluate((el) => getComputedStyle(el).fontSize === "26px"),
      "E7 mhead h1 26px（桌面一级大标题档，批⑦）",
    );

    // ── E 补充. 设置 → [文件] footnav 导航闭环 ──
    await page.goto(`${WEB_ORIGIN}/files`);
    await page.waitForTimeout(800);
    ok(
      !(await page.evaluate(
        () => document.querySelector(".footnav .on")?.textContent?.includes("设置") ?? false,
      )),
      "E8 非设置页 footnav 无 .on（active 判定随 leftMode）",
    );

    // ── F. 工作台 tabstrip 形制（§6.12j 批次 2）──
    // 05 原型 tabstrip：32px 条（bg-tabstrip + border-b sep）+ .tb 文本 tab（on=ink-1 600 +
    // ::after 2.5px 主色下划线）+ 6px 状态点 + 条上「＋」；右栏 Inspector = glabel2「检视 ·
    // 只读」+ 标准 .seg4（32px）。全部 DOM 几何/computed 硬数据。
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(1200);
    try {
      // 2026-12-07 侧栏分组重构：同一会话可同时出现在「置顶」组与项目组 → getByText 命中
      // 多个节点触发 strict violation。按行原语定位（.srow2 = 会话行 button），取首个。
      await page
        .locator("nav.side .srow2", { hasText: "Probe Agent A" })
        .first()
        .click({ timeout: 5000 });
    } catch {
      const dbg = await page.evaluate(() => ({
        url: location.href,
        asides: document.querySelectorAll("main > div > aside").length,
        rootLen: document.getElementById("root")?.innerHTML.length ?? -1,
        body: document.body.innerText.replace(/\s+/g, " ").slice(0, 250),
      }));
      console.error(
        await page.evaluate(() => {
          const btn = [...document.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Show Error"),
          );
          btn?.click();
          return document.body.innerText.replace(/\s+/g, " ").slice(0, 900);
        }),
      );
      console.error("F 段现场:", JSON.stringify(dbg));
      throw new Error("F 段点击超时（现场已打印）");
    }
    await page.waitForFunction(() => document.querySelectorAll("[data-drop-group]").length >= 1, {
      timeout: 5000,
    });
    const strip = await page.evaluate(() => {
      const el = document.querySelector(".tabstrip");
      if (!el) return null;
      const rootStyle = getComputedStyle(document.documentElement);
      const style = getComputedStyle(el);
      const active = el.querySelector(".tb.on");
      const after = active ? getComputedStyle(active, "::after") : null;
      const dot = el.querySelector('.tb span[role="img"]');
      const plus = el.querySelector(".tabstrip .plus");
      // 2026-12-11 轮：tab 栏 = 流内玻璃条（与移动导航行同一 GlassEdgeMaterial 材质，
      // 但保留 desktop 结构条语义）——position: relative、高 32 占流，面板从其下缘开始
      // （用户纠正：中栏内容不应滚到 tab 栏位置）；无底色、无下边框。
      const edge = el.querySelector(".glass-edge");
      const layers = edge ? [...edge.querySelectorAll(":scope > i")] : [];
      return {
        h: Math.round(el.getBoundingClientRect().height),
        bg: style.backgroundColor,
        position: style.position,
        borderBottom: style.borderBottomWidth,
        glassLayers: layers.length,
        glassBlurs: layers.map((i) => getComputedStyle(i).backdropFilter || ""),
        underlineH: after ? after.height : null,
        underlineBg: after ? after.backgroundColor : null,
        primaryToken: rootStyle.getPropertyValue("--c-primary").trim(),
        dotSize: dot ? Math.round(dot.getBoundingClientRect().width) : null,
        dotLabel: dot ? dot.getAttribute("aria-label") : null,
        plusTag: plus ? plus.tagName : null,
        plusLabel: plus ? plus.getAttribute("aria-label") : null,
      };
    });
    ok(strip !== null, "F1 GroupHeader tabstrip 渲染（.tabstrip）");
    if (strip) {
      ok(strip.h === 32, `F2 tabstrip 高 32px（实际 ${strip.h}）`);
      ok(
        strip.position === "relative" && strip.bg === "rgba(0, 0, 0, 0)",
        `F3 tabstrip = 流内透明玻璃条（position ${strip.position} / bg ${strip.bg}；2026-12-11 用户纠正）`,
      );
      ok(
        strip.glassLayers === 4 && strip.glassBlurs.every((b) => b.includes("blur")),
        `F4 tabstrip 共用 GlassEdgeMaterial 渐进模糊（layers ${strip.glassLayers}）`,
      );
      ok(strip.underlineH === "2.5px", `F5 active 下划线 2.5px（实际 ${strip.underlineH}）`);
      ok(
        strip.underlineBg === `rgb(${hexToRgb(strip.primaryToken)})`,
        `F6 下划线 = --c-primary（${strip.underlineBg}）`,
      );
      ok(strip.dotSize === 6, `F7 状态点 6px（实际 ${strip.dotSize}）`);
      ok(!!strip.dotLabel, `F8 状态点 aria-label 在（${strip.dotLabel}）`);
      ok(strip.plusTag === "BUTTON", `F9 「＋」= button.plus（实际 ${strip.plusTag}）`);
      ok(
        (strip.plusLabel ?? "").includes("新建"),
        `F10 ＋ aria-label 含「新建」（${strip.plusLabel}）`,
      );
    }

    // 右栏 Inspector（v1.4 批3）：glabel2「检视 · 只读」+ ptabs 动态标签条（.ptab 30px，
    // 05:99；四基础常驻——pages 2026-11-07 平级接入）。
    await page.getByRole("button", { name: "展开右栏" }).click();
    await page.waitForFunction(() => document.querySelectorAll("main > div > aside").length === 2, {
      timeout: 5000,
    });
    const insp = await page.evaluate(() => {
      const aside = document.querySelectorAll("main > div > aside")[1];
      if (!aside) return null;
      const label = aside.querySelector(".glabel2");
      const ptab = aside.querySelector(".ptab");
      // 右栏折叠钮 = glabel2 行首 clps（panel-right-close 图标 14px；2026-10-13 真机反馈②
      // 文字字形「»」退役、同日复核定 panel-*-close 形制）。svg 显式尺寸 = frontend-notes
      // §15⑤ 契约（裸 svg WebKit 收缩 0×0）。
      const clps = label?.querySelector(".clps");
      const clpsSvg = clps?.querySelector("svg");
      const cr = clpsSvg?.getBoundingClientRect();
      // ink-2 中性参照（.clps 规则仅存属性 = color:var(--ink-2)，2026-10-13 验收拍板
      // 「不要蓝色太突出」降中性；锁死防无声漂移回主蓝）。
      const ref = document.createElement("span");
      ref.style.color = "var(--ink-2)";
      document.body.appendChild(ref);
      const neutralResolved = getComputedStyle(ref).color;
      ref.remove();
      return {
        clpsIcon: clpsSvg
          ? {
              w: +cr.width.toFixed(1),
              h: +cr.height.toFixed(1),
              viewBox: clpsSvg.getAttribute("viewBox"),
              body: clpsSvg.innerHTML
                .replace(/<\/path>/g, "")
                .replace(/\/>/g, ">")
                .replace(/\s+/g, ""),
            }
          : null,
        clpsColor: clps ? getComputedStyle(clps).color : null,
        neutralResolved,
        label: label
          ? label.textContent.trim()
          : aside.textContent.includes("检视")
            ? "检视"
            : null,
        ptabH: ptab ? Math.round(ptab.getBoundingClientRect().height) : null,
        tabs: [...aside.querySelectorAll('[role="tab"]')].map((s) => s.getAttribute("aria-label")),
      };
    });
    ok(insp !== null, "F11 右栏 Inspector 渲染");
    if (insp) {
      // glabel2 行内折叠钮 = panel-right-close 图标（05:103 折叠语义；2026-10-13 反馈②
      // 图标化后 textContent 回归纯「检视 · 只读」——svg 不入 textContent）。
      ok(
        insp.label === "检视 · 只读",
        `F12 glabel2「检视 · 只读」+ 行内折叠钮（实际 ${insp.label}）`,
      );
      ok(
        insp.clpsIcon !== null &&
          Math.abs(insp.clpsIcon.w - 14) <= 0.5 &&
          Math.abs(insp.clpsIcon.h - 14) <= 0.5 &&
          insp.clpsIcon.viewBox === "0 0 256 256" &&
          ["caret-double-left", "caret-double-right"].some(
            (k) =>
              insp.clpsIcon.body ===
              PHOSPHOR_ICONS[k].body
                .replace(/<\/path>/g, "")
                .replace(/\/>/g, ">")
                .replace(/\s+/g, ""),
          ),
        `F12b .clps 折叠钮已图标化（caret-double-*，实际 ${insp.clpsIcon ? `${insp.clpsIcon.w}×${insp.clpsIcon.h} ${insp.clpsIcon.viewBox}` : "无 svg"}）`,
      );
      ok(
        insp.clpsColor === insp.neutralResolved,
        `F12c .clps 色为中性 var(--ink-2)（实际 ${insp.clpsColor} vs 中性 ${insp.neutralResolved}）`,
      );
      ok(insp.ptabH === 30, `F13 .ptab 高 30px（实际 ${insp.ptabH}）`);
      ok(
        insp.tabs.join(",") === "文件,Git,页面,Wiki",
        `F14 ptabs 默认 = [文件,Git,页面,Wiki]（四基础常驻，pages 2026-11-07 平级接入；实际 ${JSON.stringify(insp.tabs)}）`,
      );
    }

    // ── G. 05g 全部会话分组 + aprow 审批橙行 + 侧栏分档（§6.12j 批次 5）──
    // 当前在 /projects/proj1（F 段）。合并 side = aside nth(0)，右栏 Inspector = nth(1)。
    const side = page.locator("main > div > aside").nth(0);
    // 2026-12-07 反馈⑤：左栏 seg4「项目/全部」退役——会话区恒按项目分组（全部语义）。
    ok(
      (await side.locator(".seg4.mini").count()) === 0,
      "G1 侧栏 seg4 作用域切换退役（按项目分组恒全部）",
    );
    // 目标态等待（替代固定 500ms）：overview candidates + pinned 两 query 渲染齐才有
    // 全部组头（置顶组最后到——等它在场 = 数据齐；负载时段固定 500ms 会 flaky）。
    await page
      .waitForFunction(
        () =>
          [
            ...(document
              .querySelectorAll("main > div > aside")[0]
              ?.querySelectorAll(".microlabel") ?? []),
          ].some((el) => (el.textContent ?? "").includes("置顶")),
        { timeout: 8000 },
      )
      .catch(() => {});
    const microLabels = await side.locator(".microlabel").allTextContents();
    const groupHeads = await side.locator("[data-side-group-header] .tt").allTextContents();
    ok(
      microLabels.some((s) => s.includes("置顶")),
      "G2 05g 置顶组头在（pinned mock）",
    );
    ok(
      groupHeads.some((s) => s.includes("proj2 · 1")),
      `G3 proj2 分组组头「proj2 · 1」在（实际 ${JSON.stringify(groupHeads)}）`,
    );
    ok(
      groupHeads.some((s) => s.includes("proj3 · 0")),
      "G4 proj3 空组组头「proj3 · 0」在",
    );
    ok(
      (await side.getByText("暂无活跃会话").count()) === 1,
      "G5 proj3 空组「暂无活跃会话」引导行在",
    );
    // G6 旧断言「置顶行含项目限定符 proj1」已随 23f3dbd（v1.7 统一行形）拍板退役——置顶
    // 行与项目组行形统一（displayName + 行尾簇），项目限定符文本退出列表行。新语义：置顶组
    // 首行 = mock 置顶会话（displayName 在场、无 proj1 文本）；跨项目行为由 G7 覆盖。
    const pinnedRowText = await side
      .locator("button", { hasText: "Probe Agent A" })
      .first()
      .textContent();
    ok(
      (pinnedRowText ?? "").includes("Probe Agent A") && !(pinnedRowText ?? "").includes("proj1"),
      "G6 置顶组行形统一（§4.8 统一行形 23f3dbd 拍板；displayName 在场、项目限定符已退出）",
    );
    // pin⑤：点行 → 中栏开 tab 并激活（跨项目 proj2）。
    await side.getByText("Probe Agent B", { exact: true }).click();
    await page.waitForTimeout(800);
    ok(
      page.url().includes("/projects/proj2/session/agent_m9d-2"),
      "G7 点分组行 → 跨项目激活（/projects/proj2/session/agent_m9d-2）",
    );
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(1200);

    // aprow 退役 + 状态栏审批段（v1.5 批 7，spec §9:328「Sidebar 审批行退役」）：审批入口
    // = 状态栏审批段（.sbar 内 ApprovalPopover），Mac/iPad 同构；旧橙行断言随之换代。
    ok((await page.locator(".aprow").count()) === 0, "G8 .aprow 审批橙行已退役（count = 0）");
    const sbar = page.locator(".sbar").first();
    ok((await sbar.boundingBox()) !== null, "G9 .sbar 底部状态栏在场（1600 桌面档）");
    const approvalBtn = sbar.locator("button", { hasText: "待审批" });
    ok(
      (await approvalBtn.textContent())?.includes("1 项待审批 ›"),
      "G10 .sbar 审批段按钮文本「1 项待审批 ›」（mock 1 条 approval）",
    );
    await approvalBtn.click();
    await page.waitForTimeout(500);
    ok(
      (await page.locator(".apop").count()) === 1,
      "G11 状态栏审批段点击开审批中心 Popover（.apop）",
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    ok((await page.locator(".apop").count()) === 0, "G12 Escape 关闭审批 Popover（.apop 消失）");

    // 侧栏分档 Mac 档（1600 ≥ 1180 → 250px；Part 2 为 iPad 档 260px）。
    const firstCol = await page.evaluate(() => {
      const grid = document.querySelector("main > div");
      return grid ? getComputedStyle(grid).gridTemplateColumns.split(" ")[0] : "";
    });
    ok(firstCol === "250px", `G13 Mac 档（1600px）侧栏首列 250px（实际 ${firstCol}）`);

    // Part 2：1100×800 iPad 档 context——260px 分档 + global scope 左栏 05g seg4。
    console.log("Part 2: 1100×800 iPad 档 → 侧栏 260px / global seg4");
    const ctx2 = await browser.newContext({
      viewport: { width: 1100, height: 800 },
      locale: "zh-CN",
    });
    const page2 = await ctx2.newPage();
    page2.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 400)));
    await setupMocks(page2);
    await login(page2);
    await page2.goto(`${WEB_ORIGIN}/projects`);
    await page2.waitForTimeout(1500);
    const firstColPad = await page2.evaluate(() => {
      const grid = document.querySelector("main > div");
      return grid ? getComputedStyle(grid).gridTemplateColumns.split(" ")[0] : "";
    });
    ok(firstColPad === "260px", `G14 iPad 档（1100px）侧栏首列 260px（实际 ${firstColPad}）`);
    ok(
      (await page2.locator("main > div > aside").nth(0).locator(".microlabel").count()) >= 1,
      "G15 /projects global scope side = 05g 分组列表（microlabel 分组在）",
    );
    ok(
      (await page2.locator("main > div > aside").nth(0).locator(".seg4.mini").count()) === 0,
      "G16 global scope 也无 seg4（2026-12-07 反馈⑤统一分组列表）",
    );
    ok(
      (await page2
        .locator("main > div > aside")
        .nth(0)
        .locator("[data-side-group-header]")
        .count()) >= 3,
      "G17 global scope 会话按项目分组（组头 ≥3：proj1/2/3）",
    );
    // iPad 底部状态栏（v1.5 批 7 spec §9:327）：1100px ≥1024（useIsDesktopViewport 分界），
    // iPad 与 Mac 同构渲染 .sbar——旧「移动 return null」在 ≥1024 档不再命中。
    const sbarPad = page2.locator(".sbar").first();
    ok(
      (await sbarPad.boundingBox()) !== null,
      "G18 iPad 档（1100px）底部状态栏 .sbar 在场（iPad/Mac 同构，spec §9:327）",
    );
    // 审批 chip 由 approvals query 异步填充：目标态等待（固定 sleep 在负载时段会 race）。
    await page2
      .waitForFunction(
        () =>
          [...document.querySelectorAll(".sbar button")].some((b) =>
            (b.textContent ?? "").includes("待审批"),
          ),
        { timeout: 8000 },
      )
      .catch(() => {});
    ok(
      (await sbarPad.locator("button", { hasText: "待审批" }).count()) === 1,
      "G19 iPad 状态栏审批段按钮在场（与 Mac 同源 mock）",
    );
    await ctx2.close();

    await ctx.close();
  } finally {
    await browser.close();
  }
  console.log(`\n结果: ${passCount} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
})();
