// 行图标方块（IconTile）分档 + /files 列表规格 + 桌面一级大标题探针（批⑦）。
//
// 规格（design_spec §7.10 / Apple 设置行范式）：图标方块规格全站一套（彩色底 + 白色 fill
// 字形 + 同比例圆角），尺寸跟面分档——page 29 / panel 20 / compact 17（radius 10 / 7 / 6）。
// 覆盖面：
//   - /files 根层两类行（项目目录 gfrow / 散文件 gfile）= page 29，桌面与移动同档；
//   - 桌面侧栏项目行 / 会话行 = panel 20；
//   - 桌面检视器文件树（[data-desktop-inspector] .frow）= compact 17；
//   - 桌面一级页（设置 / 文件 / 插件）h1 = 26px / 32px。
// 附带信息保全断言（批⑦ 用户点名「文件别丢信息」）：项目名 / 统计副行 / live 计数 /
// 文件名 / mtime / hidden 标记 / 行菜单按钮均在位。
//
// 只读探针（全 mock，无数据创建/删除）。密码自读，不打印值。
// 用法：bun scripts/probe-icon-tile.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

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

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const now = Date.now();
const ROOT_FILES = {
  projectName: "",
  path: "",
  parentPath: null,
  rootPath: "/srv/projects",
  entries: [
    { name: "alpha", path: "alpha", type: "directory", hidden: false, size: 0 },
    { name: "beta", path: "beta", type: "directory", hidden: false, size: 0 },
    {
      name: "notes.md",
      path: "notes.md",
      type: "file",
      hidden: false,
      size: 1024,
      mtimeMs: now - 3_600_000,
    },
    {
      name: "README.md",
      path: "README.md",
      type: "file",
      hidden: false,
      size: 2048,
      mtimeMs: now - 7_200_000,
    },
    { name: ".env.local", path: ".env.local", type: "file", hidden: true, size: 64 },
  ],
};

const CANDIDATES = [
  {
    sessionId: "s-alpha",
    projectName: "alpha",
    displayName: "alpha 会话",
    status: "running",
    provider: "claude",
    type: "agent",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:10:00.000Z",
  },
  {
    sessionId: "s-beta",
    projectName: "beta",
    displayName: "beta 终端",
    status: "running",
    provider: "claude",
    type: "terminal",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:05:00.000Z",
  },
];

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["alpha", "beta"], candidates: CANDIDATES })),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  // WS 帧与 REST 同源（verification.md 铁律）：壳帧整体覆盖 overview 缓存。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) => r.fulfill(json(ROOT_FILES)));
  await page.route(/\/api\/projects\/alpha\/files(?:\?.*)?$/, (r) => r.fulfill(json(ROOT_FILES)));
  await page.route(/\/api\/projects\/alpha\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [CANDIDATES[0]], total: 1 })),
  );
  await page.route(/\/api\/projects\/alpha\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/projects\/alpha\/agent-history(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        entries: [],
        counts: { all: 0, active: 0, ended: 0 },
        nextCursor: null,
        filter: "all",
      }),
    ),
  );
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(900);
}

/** 读取一组图标的盒/圆角/颜色/字形尺寸（DOM 几何硬数据，禁截图）。 */
async function readTiles(page, selector) {
  return page.$$eval(selector, (els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      const glyph = el.querySelector(":scope > .tile-glyph, :scope > .tile-glyph-brand");
      const gr = glyph?.getBoundingClientRect();
      return {
        w: +r.width.toFixed(2),
        h: +r.height.toFixed(2),
        radius: s.borderTopLeftRadius,
        color: s.color,
        glyphW: gr ? +gr.width.toFixed(2) : null,
        glyphH: gr ? +gr.height.toFixed(2) : null,
      };
    }),
  );
}

const near = (value, expect, tol = 0.6) => value !== null && Math.abs(value - expect) <= tol;
const white = (c) => c === "rgb(255, 255, 255)";

function assertTiles(tiles, { size, radius, glyph, label }) {
  ok(tiles.length > 0, `${label}：图标存在（${tiles.length} 个）`);
  if (tiles.length === 0) return;
  ok(
    tiles.every((t) => t.w === size && t.h === size),
    `${label}：边长 ${size}（实测 ${tiles.map((t) => `${t.w}×${t.h}`).join(" / ")}）`,
  );
  ok(
    tiles.every((t) => t.radius === `${radius}px`),
    `${label}：圆角 ${radius}px（实测 ${tiles.map((t) => t.radius).join(" / ")}）`,
  );
  ok(
    tiles.every((t) => white(t.color)),
    `${label}：字形白色（实测 ${tiles.map((t) => t.color).join(" / ")}）`,
  );
  // 字形两档：线性件 = 方块 × 0.586；品牌件 = 方块 × 0.655（tokens 单源）。
  const glyphAccepted = Array.isArray(glyph) ? glyph : [glyph];
  ok(
    tiles.every(
      (t) =>
        t.glyphW !== null &&
        t.glyphH !== null &&
        glyphAccepted.some((g) => near(t.glyphW, g) && near(t.glyphH, g)),
    ),
    `${label}：字形 ≈${glyphAccepted.join("/")}px 且非零（实测 ${tiles.map((t) => `${t.glyphW}×${t.glyphH}`).join(" / ")}）`,
  );
}

/** 行分隔线（::before）计算值。 */
async function readSeps(page, selector) {
  return page.$$eval(selector, (els) =>
    els.map((el) => {
      const s = getComputedStyle(el, "::before");
      return { left: s.left, right: s.right, height: s.height };
    }),
  );
}

async function readH1(page, path) {
  await page.goto(`${ORIGIN}${path}`);
  await page.waitForSelector("h1", { timeout: 15000 });
  return page.$eval("h1", (el) => {
    const s = getComputedStyle(el);
    return { text: el.textContent?.trim() ?? "", fontSize: s.fontSize, lineHeight: s.lineHeight };
  });
}

const browser = await chromium.launch();
try {
  const css = await verifyCssFlushed({
    origin: ORIGIN,
    expectClasses: ["tile-glyph", "tile-glyph-brand"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  // ══ Part 1: 桌面 /files（page 档 29 + 分隔线 41 + 信息保全） ══════════════
  console.log("Part 1: 桌面 /files 列表");
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await desktop.newPage();
  await setupMocks(page);
  await login(page);
  await page.goto(`${ORIGIN}/files`);
  await page.waitForSelector(".gfrow .sicon", { timeout: 15000 });

  const fileTiles = await readTiles(page, ".gfrow .sicon, .gfile .sicon");
  assertTiles(fileTiles, { size: 29, radius: 10, glyph: 17, label: "桌面 /files（page 档）" });
  ok(
    fileTiles.length === 5,
    `桌面 /files：两类行图标数量 = 目录 2 + 文件 3（实测 ${fileTiles.length}）`,
  );

  const fileSeps = await readSeps(page, ".gfrow + .gfrow, .gfile + .gfile");
  ok(fileSeps.length >= 3, `桌面 /files：行分隔线存在（${fileSeps.length} 条）`);
  ok(
    fileSeps.every((s) => s.height === "1px"),
    `桌面 /files：分隔线高 1px（实测 ${fileSeps.map((s) => s.height).join(" / ")}）`,
  );
  ok(
    fileSeps.every((s) => s.left === "41px"),
    `桌面 /files：分隔线起点 41px（29 图标 + 12 间距；实测 ${fileSeps.map((s) => s.left).join(" / ")}）`,
  );
  ok(
    fileSeps.every((s) => s.right === "0px"),
    `桌面 /files：分隔线右端贴卡缘（桌面卡 padding 0，实测 right ${fileSeps.map((s) => s.right).join(" / ")}）`,
  );

  const info = await page.evaluate(() => {
    const proj = document.querySelector(".gfrow");
    const file = document.querySelector(".gfile");
    return {
      projName: proj?.querySelector(".tx .n")?.textContent?.trim() ?? "",
      projMeta: proj?.querySelector(".tx .d")?.textContent?.trim() ?? "",
      live: proj?.querySelector(".live")?.textContent?.trim() ?? "",
      projMenu: Boolean(proj?.querySelector("button[aria-label$='actions']")),
      fileName: file?.querySelector(".p")?.textContent?.trim() ?? "",
      fileMenu: Boolean(file?.querySelector("button[aria-label$='actions']")),
      times: [...document.querySelectorAll(".gfile .tm")].map((e) => e.textContent?.trim() ?? ""),
      captions: document.querySelectorAll(".grplabel").length,
    };
  });
  ok(info.projName === "alpha", `信息保全：项目名（${info.projName}）`);
  ok(info.projMeta.length > 0, `信息保全：项目统计副行（${info.projMeta}）`);
  ok(/● \d+\/\d+|—/.test(info.live), `信息保全：live 计数（${info.live}）`);
  ok(info.fileName === "notes.md", `信息保全：文件名（${info.fileName}）`);
  ok(info.times.length >= 3, `信息保全：文件行 tm 槽（${info.times.length} 条）`);
  ok(
    info.times.some((t) => /前|ago|分钟|小时/.test(t)),
    "信息保全：相对 mtime 仍在",
  );
  // 服务器根只读（既有语义）：行菜单按钮本就不渲染，图标列改造不得改变这一点。
  ok(!info.projMenu && !info.fileMenu, "只读根目录：行操作菜单保持不渲染（既有语义）");

  // ══ Part 2: 桌面侧栏 panel 20 + 检视器 compact 17 ════════════════════════
  console.log("Part 2: 桌面侧栏（panel）/ 检视器（compact）");
  // 检视器默认开（记忆 = 展开），与桌面三栏探针同法。
  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await page.goto(`${ORIGIN}/projects/alpha`);
  await page.waitForSelector("nav.side .sicon", { timeout: 20000 });

  const sideTiles = await readTiles(page, "nav.side .sicon");
  assertTiles(sideTiles, {
    size: 20,
    radius: 7,
    glyph: [11.72, 13.1],
    label: "桌面侧栏（panel 档）",
  });
  ok(
    (await page.locator("nav.side .srow2.inst .sicon").count()) > 0,
    "桌面侧栏：会话行图标位（srow2 inst）",
  );
  ok(
    (await page.locator("nav.side .srow2 .sicon[data-density='panel']").count()) > 0,
    "桌面侧栏：panel 档显式落 data-density",
  );

  await page.waitForSelector("[data-desktop-inspector] .frow .sicon", { timeout: 15000 });
  const inspectorTiles = await readTiles(page, "[data-desktop-inspector] .frow .sicon");
  assertTiles(inspectorTiles, {
    size: 17,
    radius: 6,
    glyph: 10,
    label: "检视器文件树（compact 档）",
  });

  // 文件树信息保全（hidden 标记 + 行箭头）。
  const treeInfo = await page.evaluate(() => ({
    times: [...document.querySelectorAll("[data-desktop-inspector] .frow .tm")].map((e) =>
      e.textContent?.trim(),
    ),
    chevrons: document.querySelectorAll("[data-desktop-inspector] .frow .ar").length,
  }));
  ok(
    treeInfo.times.includes("隐藏"),
    `文件树：hidden 标记占 tm 槽（${treeInfo.times.join(" / ")}）`,
  );
  ok(treeInfo.chevrons > 0, `文件树：行箭头 .ar 仍在（${treeInfo.chevrons} 个）`);

  // ══ Part 3: 桌面一级页大标题 26 / 32 ══════════════════════════════════════
  console.log("Part 3: 桌面一级页大标题");
  for (const [path, label] of [
    ["/files", "文件"],
    // 桌面设置 = workbench mainPage（footnav 设置钮落点），非 /settings 路由（移动专用）。
    ["/projects?leftMode=settings", "设置"],
    ["/plugins", "插件"],
  ]) {
    const h1 = await readH1(page, path);
    ok(
      h1.fontSize === "26px" && h1.lineHeight === "32px",
      `桌面 ${label} 页 h1 = 26px / 32px（实测 ${h1.fontSize} / ${h1.lineHeight}，文案「${h1.text}」）`,
    );
  }

  // ══ Part 4: 移动 /files（同 page 档 29 + 分隔线 41/贴卡缘 -16） ═════════════
  console.log("Part 4: 移动 /files");
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  const mpage = await mobile.newPage();
  await setupMocks(mpage);
  await login(mpage);
  await mpage.goto(`${ORIGIN}/files`);
  await mpage.waitForSelector(".gfrow .sicon", { timeout: 15000 });
  const mobileTiles = await readTiles(mpage, ".gfrow .sicon, .gfile .sicon");
  assertTiles(mobileTiles, { size: 29, radius: 10, glyph: 17, label: "移动 /files（page 档）" });
  const mobileSeps = await readSeps(mpage, ".gfrow + .gfrow, .gfile + .gfile");
  ok(
    mobileSeps.length > 0 && mobileSeps.every((s) => s.left === "41px"),
    `移动 /files：分隔线起点 41px（实测 ${mobileSeps.map((s) => s.left).join(" / ")}）`,
  );
  ok(
    mobileSeps.every((s) => s.right === "-16px"),
    `移动 /files：分隔线右端延伸到卡缘（卡 padding 16，实测 right ${mobileSeps.map((s) => s.right).join(" / ")}）`,
  );
  ok((await mpage.locator(".gfrow .live").count()) > 0, "移动 /files：live 计数仍在");

  const pass = failCount === 0;
  console.log(`\n${pass ? "ALL PASS" : "FAIL"}（${passCount}/${passCount + failCount}）`);
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
