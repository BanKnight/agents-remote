// 行图标方块（IconTile）分档 + /files 列表规格 + 桌面一级大标题探针（批⑦；2026-12-05
// 列表单源后选择器跟随：行 = .setrow plain 原语，不再有 .gfrow/.gfile/.frow）。
//
// 规格（design_spec §7.10 / Apple 设置行范式）：图标方块规格全站一套（彩色底 + 白色 fill
// 字形 + 同比例圆角），尺寸跟面分档——page 29 / panel 20 / compact 17（radius 10 / 7 / 6）。
// 覆盖面：
//   - /files 根层两类行（项目目录 / 散文件）= page 29，桌面与移动同档；
//   - /files 根层、项目文件根、子目录三层同一图标列 / 文字列（含「..」上一级行）；
//   - 行分隔线只走内容区：左 = 面内距 + 29 + 12，右 = 面内距（桌面 page 20 → 61/20；
//     移动 page 16 → 57/16；检视器 compact 14 → 43/14）；
//   - 桌面侧栏项目行 / 会话行 = panel 20；
//   - 桌面检视器文件树 = compact 17；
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

/** 项目根（path 非空 → 渲染「..」上一级行，行首必须有图标槽；parentPath null 回服务器根）。 */
const PROJECT_ROOT_FILES = {
  projectName: "alpha",
  path: "alpha",
  parentPath: null,
  rootPath: "/srv/projects",
  entries: [
    { name: "nested", path: "alpha/nested", type: "directory", hidden: false, size: 0 },
    {
      name: "inner.md",
      path: "alpha/inner.md",
      type: "file",
      hidden: false,
      size: 512,
      mtimeMs: now - 1_800_000,
    },
    // 隐藏文件：检视器/项目树的值列语义（hidden 优先占 .v，mtime 让位）必须有样本。
    { name: ".env", path: "alpha/.env", type: "file", hidden: true, size: 12 },
  ],
};

/** 更深一层子目录（parentPath = "" 指回项目根）。 */
const DEEP_FILES = {
  ...PROJECT_ROOT_FILES,
  path: "alpha/nested",
  parentPath: "",
  entries: [
    {
      name: "deep.md",
      path: "alpha/nested/deep.md",
      type: "file",
      hidden: false,
      size: 128,
      mtimeMs: now - 900_000,
    },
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
  // 根层 = 服务器根（只读、无「..」）；项目根 = path 非空（有「..」）；再带 path 查询 = 更深层。
  const filesByPath = (r) => {
    const path = new URL(r.request().url()).searchParams.get("path");
    if (/\/api\/root\/files/.test(r.request().url())) return path ? PROJECT_ROOT_FILES : ROOT_FILES;
    return path ? DEEP_FILES : PROJECT_ROOT_FILES;
  };
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) => r.fulfill(json(filesByPath(r))));
  await page.route(/\/api\/projects\/alpha\/files(?:\?.*)?$/, (r) =>
    r.fulfill(json(filesByPath(r))),
  );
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

/** 行分隔线（::before）计算值（只在真有 line 的行上采样）。 */
async function readSeps(page, selector) {
  return page.$$eval(selector, (els) =>
    els
      .map((el) => {
        const s = getComputedStyle(el, "::before");
        return { left: s.left, right: s.right, height: s.height };
      })
      .filter((x) => x.height === "1px"),
  );
}

/** 行内图标列 / 文字列 x（跨行型对齐）。 */
async function columnX(page, selector) {
  return page.evaluate((sel) => {
    const row = document.querySelector(sel);
    const icon = row?.querySelector(".sicon");
    const text = row?.querySelector(".tx");
    if (!icon || !text) return null;
    return {
      icon: +icon.getBoundingClientRect().left.toFixed(2),
      text: +text.getBoundingClientRect().left.toFixed(2),
      label: text.textContent?.trim() ?? "",
    };
  }, selector);
}

async function readH1(page, path) {
  await page.goto(`${ORIGIN}${path}`);
  await page.waitForSelector("h1", { timeout: 15000 });
  return page.$eval("h1", (el) => {
    const s = getComputedStyle(el);
    return { text: el.textContent?.trim() ?? "", fontSize: s.fontSize, lineHeight: s.lineHeight };
  });
}

/** /files 列表断言组（桌面 20 / 移动 16 两档同构）。 */
async function assertFilesList(page, { inset, label }) {
  const lead = 29 + 12;
  const tiles = await readTiles(page, "[aria-label='Project files'] .setrow .sicon");
  assertTiles(tiles, { size: 29, radius: 10, glyph: 17, label: `${label}（page 档）` });
  ok(tiles.length === 5, `${label}：两类行图标数量 = 目录 2 + 文件 3（实测 ${tiles.length}）`);

  const seps = await readSeps(page, "[aria-label='Project files'] .setrow");
  ok(seps.length >= 3, `${label}：行分隔线存在（${seps.length} 条）`);
  ok(
    seps.every((s) => s.left === `${inset + lead}px`),
    `${label}：分隔线起点 ${inset + lead}px（内距 ${inset} + 图标 29 + 间距 12；实测 ${seps.map((s) => s.left).join(" / ")}）`,
  );
  ok(
    seps.every((s) => s.right === `${inset}px`),
    `${label}：分隔线止于内容尾缘 ${inset}px（实测 right ${seps.map((s) => s.right).join(" / ")}）`,
  );

  const info = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("[aria-label='Project files'] .setrow")];
    const proj = rows.find((r) => r.querySelector(".mt .live"));
    const file = rows.find((r) => r.querySelector(".tt.mono"));
    return {
      projName: proj?.querySelector(".tt")?.textContent?.trim() ?? "",
      projMeta: proj?.querySelector(".st")?.textContent?.trim() ?? "",
      live: proj?.querySelector(".mt .live")?.textContent?.trim() ?? "",
      projMenu: Boolean(proj?.querySelector("button[aria-label$='actions']")),
      fileName: file?.querySelector(".tt")?.textContent?.trim() ?? "",
      fileMenu: Boolean(file?.querySelector("button[aria-label$='actions']")),
      times: [...document.querySelectorAll("[aria-label='Project files'] .setrow .v")].map(
        (e) => e.textContent?.trim() ?? "",
      ),
      liveCount: document.querySelectorAll("[aria-label='Project files'] .setrow .mt .live").length,
      captions: document.querySelectorAll(".grplabel").length,
    };
  });
  ok(info.projName === "alpha", `信息保全：项目名（${info.projName}）`);
  ok(info.projMeta.length > 0, `信息保全：项目统计副行（${info.projMeta}）`);
  ok(/● \d+\/\d+|—/.test(info.live), `信息保全：live 计数（${info.live}）`);
  ok(info.liveCount > 0, `信息保全：live 徽章元素在场（${info.liveCount} 个）`);
  ok(info.fileName === "notes.md", `信息保全：文件名（${info.fileName}）`);
  ok(info.times.length >= 3, `信息保全：文件行值列（${info.times.length} 条）`);
  ok(
    info.times.some((t) => /前|ago|分钟|小时/.test(t)),
    "信息保全：相对 mtime 仍在",
  );
  // 服务器根只读（既有语义）：行菜单按钮本就不渲染，图标列改造不得改变这一点。
  ok(!info.projMenu && !info.fileMenu, "只读根目录：行操作菜单保持不渲染（既有语义）");

  // ── 图标列跨行型对齐（2026-12-05 用户反馈「图标理应是单独列的」）──────────
  const SCOPE = "[aria-label='Project files'] .setrow";
  const rootCol = await columnX(page, SCOPE);
  // 进入项目（path 非空 → 首行渲染「..」上一级行 = 真切换完成的判据；根层无该行）。
  // 「..」行是 FilesPanel 内容的直接子行（不在 FileTreeRows 的 aria-label 作用域内），
  // 故父行单独按面板直接子 button 定位。
  const PARENT = "div.sgroup.plain.pb-3 > button.setrow";
  await page.evaluate(() =>
    document.querySelector("[aria-label='Project files'] .setrow")?.click(),
  );
  await page.waitForFunction(
    () =>
      document.querySelector("div.sgroup.plain.pb-3 > button.setrow .tt")?.textContent?.trim() ===
      "..",
    null,
    { timeout: 15000 },
  );
  const parentCol = await columnX(page, PARENT);
  ok(
    parentCol !== null &&
      parentCol.label === ".." &&
      Math.abs(parentCol.icon - rootCol.icon) < 0.5 &&
      Math.abs(parentCol.text - rootCol.text) < 0.5,
    `${label}：根层行与「..」上一级行同图标列/文字列（图标 ${rootCol?.icon} vs ${parentCol?.icon} / 文字 ${rootCol?.text} vs ${parentCol?.text}，首行「${parentCol?.label}」）`,
  );
  const fileCol = await columnX(page, `${SCOPE}:has(.tt.mono)`);
  ok(
    fileCol !== null &&
      Math.abs(fileCol.icon - rootCol.icon) < 0.5 &&
      Math.abs(fileCol.text - rootCol.text) < 0.5,
    `${label}：项目内文件行同列（图标 ${fileCol?.icon} / 文字 ${fileCol?.text}）`,
  );
  const treeSeps = await readSeps(page, SCOPE);
  ok(
    treeSeps.length > 0 &&
      treeSeps.every((s) => s.left === `${inset + lead}px` && s.right === `${inset}px`),
    `${label}：文件树分隔线只走内容区 ${inset + lead}/${inset}（实测 ${treeSeps.map((s) => `${s.left}/${s.right}`).join(" / ")}）`,
  );
}

const browser = await chromium.launch();
try {
  const css = await verifyCssFlushed({
    origin: ORIGIN,
    expectClasses: ["tile-glyph", "tile-glyph-brand", "setrow", "sgroup"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  // ══ Part 1: 桌面 /files（page 档 29 + 分隔线 61/20 + 信息保全 + 三层同列） ══
  console.log("Part 1: 桌面 /files 列表");
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await desktop.newPage();
  await setupMocks(page);
  await login(page);
  await page.goto(`${ORIGIN}/files`);
  await page.waitForSelector("[aria-label='Project files'] .setrow .sicon", { timeout: 15000 });
  await assertFilesList(page, { inset: 20, label: "桌面 /files" });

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

  await page.waitForSelector("[data-desktop-inspector] .setrow .sicon", { timeout: 15000 });
  // 检视器多段（文件树 / 全部历史…）并发加载：骨架行同样命中 `.setrow .sicon`，
  // 早测会把 skeleton-shimmer 当图标（边长 0、无 tile-glyph）。等骨架退场再量。
  await page
    .waitForFunction(() => !document.querySelector("[data-desktop-inspector] .skeleton-shimmer"), {
      timeout: 15000,
    })
    .catch(() => {});
  const inspectorTiles = await readTiles(page, "[data-desktop-inspector] .setrow .sicon");
  assertTiles(inspectorTiles, {
    size: 17,
    radius: 6,
    glyph: 10,
    label: "检视器文件树（compact 档）",
  });

  // 文件树信息保全（hidden 标记 + 行箭头）。
  const treeInfo = await page.evaluate(() => ({
    values: [...document.querySelectorAll("[data-desktop-inspector] .setrow .v")].map((e) =>
      e.textContent?.trim(),
    ),
    chevrons: document.querySelectorAll("[data-desktop-inspector] .setrow .ar").length,
  }));
  ok(
    treeInfo.values.includes("隐藏"),
    `文件树：hidden 标记占值列（${treeInfo.values.join(" / ")}）`,
  );
  ok(treeInfo.chevrons > 0, `文件树：行箭头 .ar 仍在（${treeInfo.chevrons} 个）`);

  const inspectorSeps = await readSeps(page, "[data-desktop-inspector] .setrow:has(.sicon)");
  ok(
    inspectorSeps.length > 0 && inspectorSeps.every((s) => s.left === "43px" && s.right === "14px"),
    `检视器：分隔线 43/14（compact 内距 14 + 图标 17 + 间距 12；实测 ${inspectorSeps.map((s) => `${s.left}/${s.right}`).join(" / ")}）`,
  );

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

  // ══ Part 4: 移动 /files（同 page 档 29 + 分隔线 57/16） ═══════════════════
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
  await mpage.waitForSelector("[aria-label='Project files'] .setrow .sicon", { timeout: 15000 });
  await assertFilesList(mpage, { inset: 16, label: "移动 /files" });

  const pass = failCount === 0;
  console.log(`\n${pass ? "ALL PASS" : "FAIL"}（${passCount}/${passCount + failCount}）`);
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
