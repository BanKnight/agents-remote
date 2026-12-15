// v1.5 批 4 预览矩阵·桌面探针（spec §4.5/§4.6，DOM 几何硬数据禁截图）。
//
// 断言域：
//   Part 1 检视器结构标签投影（right-panel-tabs）：PanelTabBar 仅结构 chip
//     （files/git/pages/wiki，pages 2026-11-07 平级接入；file/wikiread 不再进检视器）；
//     files 树点文件 → 检视器无 file 标签、中栏 tabstrip 出现文件 tab（chip + body .fmeta）。
//   Part 2 tabstrip 右端动作（05h4；v1.6 pencil 退役）：file tab 激活 = ⋯；⋯ 菜单三项（复制
//     内容/复制路径/查看 diff）；「查看 diff」→ 中栏新增 git tab；点正文 → 编辑态（emeta/aux
//     桌面档无「收起键盘」）+ 编辑态 tabstrip 只剩结构钮。
//   Part 3 wikiread 进中栏（§4.6）：检视器 wiki 页行点入 → 中栏 wikiread tab + .actbtn
//     「让 Agent 读这篇」（桌面自动生效，多端同构）。
//   Part 4 session tab ⋯ 会话菜单：实例信息/重命名/置顶/关闭会话四项。
//   Part 5 全局文件推入态（10m2，mac-files-global-preview）：/files 点文件 → 主区推入
//     （mback「全局文件」+ h1 mono 文件名 + 右端 ⋯），中栏 layout 零写入（返回后无 tab
//     残留）；⋯ 菜单 = 复制内容/复制路径/在工作台打开（根作用域无查看 diff）；点正文进编辑；
//     「在工作台打开」→ 中栏 file tab + 退推入态。
//   Part 6 file tab 切走再切回 ≠ 推入态（同形 URL 回归）：leftMode=files + session focus 工作台
//     → 点回 file tab → tabstrip 保持、无推入 h1、切回 tab 为活动（真机 bug 回归守卫）；
//     裸深链无 view → 按工作台解释（focus effect 自动开 tab，行为变更守卫）；推入态内
//     md 相对链接换目标 → 仍是推入预览（pushToFilePreview 单点写 view 不丢）。
//
// 全 mock API（无真实数据创建/删除）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-v15-batch4-desktop.mjs

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";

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

const HOUR_AGO = Date.now() - 3_600_000;

// 终端实例（Part 4b：v1.6 真机反馈——终端 ⋯ 菜单置顶补齐断言）。
const TERMINAL = {
  id: "terminal_probe-term-1",
  projectName: "proj1",
  displayName: "term-1",
  status: "running",
  updatedAt: "2026-10-10T00:00:00.000Z",
};

// overview 候选：REST /api/overview 与 sessions-stream WS 帧**同源**（真实后端 overview 含
// terminal 候选，见 session-registry）——两路数据不一致时，WS 帧会经 use-session-shells
// applyShellsFrame 整体覆盖缓存，把 mock 会话顶掉导致 tab 被 prune。
const CANDIDATES = [
  ...AGENTS.map((a) => ({
    sessionId: a.id,
    projectName: a.projectName,
    displayName: a.displayName,
    status: a.status,
    provider: a.provider,
    type: "agent",
    createdAt: a.createdAt,
    updatedAt: a.createdAt,
  })),
  {
    sessionId: TERMINAL.id,
    projectName: TERMINAL.projectName,
    displayName: TERMINAL.displayName,
    status: TERMINAL.status,
    type: "terminal",
    createdAt: TERMINAL.updatedAt,
    updatedAt: TERMINAL.updatedAt,
  },
];

// 置顶集合（有态：POST/DELETE 回显，Part 4b 置顶 ✓ 断言数据源）。
const PINNED_MOCK = [];

const FILE_ENTRIES = [
  { name: "src", path: "src", type: "directory", hidden: false, size: null },
  { name: "index.ts", path: "index.ts", type: "file", hidden: false, size: 486 },
  { name: "README.md", path: "README.md", type: "file", hidden: false, size: 64 },
  { name: "archive.zip", path: "archive.zip", type: "file", hidden: false, size: 2048 },
];

const PREVIEWS = {
  "src/index.ts": {
    type: "text",
    projectName: "proj1",
    path: "src/index.ts",
    name: "index.ts",
    size: 486,
    mtimeMs: HOUR_AGO,
    content: 'export const main = (): void => {\n  console.log("hello");\n};\n',
  },
  "index.ts": {
    type: "text",
    projectName: "proj1",
    path: "index.ts",
    name: "index.ts",
    size: 486,
    mtimeMs: HOUR_AGO,
    content: "export const a = 1;\n",
  },
  "README.md": {
    type: "text",
    projectName: "proj1",
    path: "README.md",
    name: "README.md",
    size: 64,
    mtimeMs: HOUR_AGO,
    // 相对 .md 链接供 Part 6 推入态内换文件断言（MarkdownLinkContext 只接管相对 .md 内链，
    // 见 relative-md-link.ts isRelativeMdHref；.ts 等非 .md 相对链接走浏览器默认导航 = 既有
    // 语义）→ pushToFilePreview 保 view。
    content: "# proj1\n\nhello **world**\n\n[go guide](docs/guide.md)\n",
  },
  "docs/guide.md": {
    type: "text",
    projectName: "proj1",
    path: "docs/guide.md",
    name: "guide.md",
    size: 128,
    mtimeMs: HOUR_AGO,
    content: "# guide\n\npush 内链目标。\n",
  },
  "archive.zip": {
    type: "unsupported",
    projectName: "proj1",
    path: "archive.zip",
    name: "archive.zip",
    size: 2048,
    reason: "unsupported_type",
  },
};

const WIKI_PAGE = {
  slug: "intro",
  frontmatter: {
    title: "Intro",
    tags: [],
    created: "2026-09-01",
    updated: "2026-10-04",
  },
  body: "# Intro\n\nwiki body line.\n",
};

async function setupMocks(page) {
  // auto-retry 行由能力表驱动；mock 保证「终端无该行」负向断言旁有真实的 claude chat 正向基线。
  mockAgentProviders(page);
  await page.route("**/api/projects", (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill(json([{ name: "proj1", path: "/srv/projects/proj1" }]));
    }
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["proj1"], candidates: CANDIDATES })),
  );
  // 正则不锚 $（POST/DELETE 带 /{id} 后缀——Part 4b 置顶点击必须被拦，漏拦会落到真实
  // 后端吃 400；探针纪律：mock 漏路由不报错只静默穿透）。
  await page.route(/\/api\/state\/overview\/pinned-sessions/, (r) => {
    const method = r.request().method();
    const id = decodeURIComponent(r.request().url().split("/pinned-sessions/")[1] ?? "");
    if (method === "POST" && id && !PINNED_MOCK.includes(id)) PINNED_MOCK.push(id);
    if (method === "DELETE" && id) {
      const at = PINNED_MOCK.indexOf(id);
      if (at >= 0) PINNED_MOCK.splice(at, 1);
    }
    return r.fulfill(json({ sessions: [...PINNED_MOCK] }));
  });
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/[^/]+$/, (r) =>
    r.fulfill(
      json({
        session: AGENTS[0],
        availableModels: ["opus"],
        availablePermissionModes: ["plan"],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: AGENTS })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [TERMINAL] })),
  );
  await page.route(/\/api\/projects\/proj1\/files(\?.*)?$/, (r) => {
    const path = decodeURIComponent(
      r
        .request()
        .url()
        .match(/path=([^&]*)/)?.[1] ?? "",
    );
    if (path === "src") {
      return r.fulfill(
        json({
          path: "src",
          parentPath: "",
          entries: [
            { name: "index.ts", path: "src/index.ts", type: "file", hidden: false, size: 486 },
          ],
        }),
      );
    }
    return r.fulfill(
      json({
        path: "",
        parentPath: "",
        entries: FILE_ENTRIES,
      }),
    );
  });
  await page.route(/\/api\/projects\/proj1\/files\/preview\?path=([^&]+)$/, (r) => {
    const path = decodeURIComponent(
      r
        .request()
        .url()
        .match(/path=([^&]+)$/)?.[1] ?? "",
    );
    return r.fulfill(json(PREVIEWS[path] ?? PREVIEWS["archive.zip"]));
  });
  await page.route(/\/api\/projects\/proj1\/git\/diff(\?.*)?$/, (r) =>
    r.fulfill(json({ files: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/git\/branches(\?.*)?$/, (r) =>
    r.fulfill(json({ branches: [{ name: "main", current: true, ahead: 0, behind: 0 }] })),
  );
  await page.route(/\/api\/projects\/proj1\/wiki\/intro\/search(\?.*)?$/, (r) =>
    r.fulfill(json({ matches: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/wiki\/intro$/, (r) => r.fulfill(json(WIKI_PAGE)));
  await page.route(/\/api\/projects\/proj1\/wiki\/search\?.*$/, (r) =>
    r.fulfill(json({ matches: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/wiki$/, (r) =>
    r.fulfill(
      json({
        pages: [{ slug: "intro", title: "Intro", tags: [], updated: "2026-10-04" }],
      }),
    ),
  );
  await page.route(/\/api\/mcp(\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/installed\?.*$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/updates\?.*$/, (r) => r.fulfill(json({ updates: [] })));
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  // sessions-stream WS 不能透传真实后端：use-session-shells 的 applyShellsFrame 用服务端帧
  // **整体覆盖** ["overview"] 缓存（真实会话列表顶掉探针 candidates）→ stale-tab prune 把
  // mock 会话 tab 判 stale 摘除（Part 6 ⑦ 曾因此假 FAIL，pruneRefs 变真实 6 会话实锤）。
  // 帧内容与 REST mock 同源；后注册者优先，覆盖上面的通用透传。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
  });
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
const page = await ctx.newPage();
await setupMocks(page);

// ───────────── Part 1 检视器三结构投影 + 中栏文件标签 ─────────────
console.log("Part 1 检视器三结构投影 + 中栏文件标签（05h）");
await login(page);
await page.goto(`${ORIGIN}/projects/proj1?rightTab=files`);
await page.waitForTimeout(1200);
const inspector = page.locator("[data-desktop-inspector]");
ok((await inspector.count()) === 1, "① ?rightTab=files → 桌面检视器挂载");
// PanelTabBar 仅结构 chip（files/git/pages/wiki）——file/wikiread 不进检视器。
const chipIds = await inspector.locator(".ptab").allTextContents();
ok(chipIds.length === 4, `② 检视器标签数 = 4（文件/Git/页面/Wiki，实际 ${chipIds.length}）`);
// files 树点文件 → 中栏 tabstrip 出现文件 tab（批 4 通路：不再进检视器）。
const treeFile = inspector.getByText("index.ts", { exact: true }).first();
await treeFile.click();
await page.waitForTimeout(900);
const tabstrip = page.locator(".tabstrip");
ok((await tabstrip.count()) >= 1, "③ 中栏 tabstrip 在场");
const fileChip = tabstrip.locator(".tb", { hasText: "index.ts" });
ok((await fileChip.count()) === 1, "④ 中栏出现 index.ts 文件 tab chip");
// 中栏 file tab body = .fmeta（FilePreviewPane desktop 档）。
const midFmeta = page.locator('[data-role="file-preview-pane"]').locator(".fmeta");
ok((await midFmeta.count()) >= 1, "⑤ 中栏 file tab body 含 .fmeta 元信息行");
// reviewer P1-1：中栏页私 padding 档 = 左 14 / 右 26（05h .pcenter 对齐中栏右缘）。
const midFmetaPad = await midFmeta.evaluate((el) => {
  const s = getComputedStyle(el);
  return { left: s.paddingLeft, right: s.paddingRight };
});
ok(
  midFmetaPad.left === "14px" && midFmetaPad.right === "26px",
  `⑤b 中栏 .fmeta padding = 14/26（实际 ${midFmetaPad.left}/${midFmetaPad.right}）`,
);
ok(
  (await inspector.locator('[data-panel-tab-body^="file:"]').count()) === 0,
  "⑥ 检视器无 file 标签 body（预览退役出检视器）",
);

// ───────────── Part 2 tabstrip 右端 [⋯]（05h4；v1.6 pencil 退役）─────────────
console.log("Part 2 tabstrip 右端动作（05h4）");
const pencil = tabstrip.locator('[aria-label="编辑"]');
ok((await pencil.count()) === 0, "① v1.6 pencil 退役 → tabstrip 无编辑钮");
const dots = tabstrip.locator('[aria-label="更多操作"]');
ok((await dots.count()) === 1, "② tabstrip [⋯] 存在（⋯ 收尾最右）");
await dots.click();
await page.waitForTimeout(400);
const menuText = (await page.locator('[role="menu"]').textContent()) ?? "";
ok(
  /复制内容/.test(menuText) && /复制路径/.test(menuText) && /查看 diff/.test(menuText),
  "③ ⋯ 菜单 = 复制内容/复制路径/查看 diff",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
// 「查看 diff」→ 中栏新增 git tab（diff = 中栏标签）。
await dots.click();
await page.waitForTimeout(300);
await page.locator('[role="menu"]').getByText("查看 diff").click();
await page.waitForTimeout(800);
const gitChip = tabstrip.locator(".tb", { hasText: "index.ts" });
ok((await gitChip.count()) === 2, "④ 「查看 diff」→ 中栏双 tab（file + git）");
// 切回 file tab 验证点正文编辑态（v1.6「点正文任意处进入」）。
await tabstrip.locator(".tb").nth(0).click();
await page.waitForTimeout(600);
await page.locator('[data-role="file-preview-pane"] .cm-content').click();
await page.waitForTimeout(700);
const pane = page.locator('[data-role="file-preview-pane"]');
ok((await pane.locator(".emeta").count()) > 0, "⑤ 点正文 → 编辑态 .emeta");
const auxText = (await pane.locator(".emeta").textContent()) ?? "";
ok(
  /撤销/.test(auxText) && /重做/.test(auxText) && !/收起键盘/.test(auxText),
  "⑥ emeta 桌面档 = 撤销/重做（7b 工具上移；无收起键盘）",
);
ok(
  (await tabstrip.locator('[aria-label="更多操作"]').count()) === 0,
  "⑦ 编辑态 tabstrip 只剩结构钮（⋯ 消失）",
);
// 7b：.aux 条退役 → 编辑态首行 = .emeta（高 36px = .fmeta 同高，c0e48d5 行高零跳变批次；
// 探针原预置 38px 过期——§29 预置假设漂移）。
const emetaBox = await pane.locator(".emeta").evaluate((el) => {
  const s = getComputedStyle(el);
  return { h: s.height, pb: s.paddingBottom };
});
ok(emetaBox.h === "36px", `⑦b 编辑态行 .emeta 高 36px（实际 ${emetaBox.h}）`);
// 2026-10-12 反馈③：撤销/重做可用性联动（桌面中栏 FilePreviewPane 同实现——移动端
// probe-v15-batch3-preview Part 2b 已断行级/列级落点与 giveup 红，此处证桌面接线生效）。
const undoBtnD = pane.locator(".emeta button").filter({ hasText: /撤销/ });
ok((await undoBtnD.isDisabled()) === true, "⑦c 初始撤销钮 disabled（无历史）");
await page.keyboard.type("x");
await page.waitForTimeout(400);
ok((await undoBtnD.isEnabled()) === true, "⑦d 输入后撤销 enabled（undoDepth>0）");
await undoBtnD.click();
await page.waitForTimeout(400);
ok((await undoBtnD.isDisabled()) === true, "⑦e undo 后撤销回 disabled（内容回退保 clean）");
// clean 放弃回预览态。
await pane.locator(".emeta .fact .giveup").click();
await page.waitForTimeout(500);
ok((await pane.locator(".emeta").count()) === 0, "⑧ 放弃 → 回预览态");
ok((await tabstrip.locator('[aria-label="编辑"]').count()) === 0, "⑨ 预览态无 pencil（恒无）");

// ───────────── Part 3 wikiread 进中栏（§4.6）─────────────
console.log("Part 3 wikiread 进中栏（wiki 检视器 → 中栏 tab）");
const wikiChip = inspector.locator('.ptab[aria-label="Wiki"]');
if ((await wikiChip.count()) > 0) {
  await wikiChip.first().click();
  await page.waitForTimeout(600);
} else {
  // 深链直接激活 wiki 标签。
  await page.goto(`${ORIGIN}/projects/proj1?rightTab=wiki`);
  await page.waitForTimeout(900);
}
const wikiRow = inspector.getByText("Intro", { exact: true }).first();
ok((await wikiRow.count()) > 0, "① wiki 标签含 Intro 页行");
await wikiRow.click();
await page.waitForTimeout(900);
const wikiTabChip = tabstrip.locator(".tb", { hasText: "intro" });
ok((await wikiTabChip.count()) === 1, "② 页行点入 → 中栏 wikiread tab（intro chip）");
ok(
  (await page.getByText("让 Agent 读这篇").count()) > 0,
  "③ 中栏 wikiread 含 .actbtn「让 Agent 读这篇」",
);

// ───────────── Part 4 session tab ⋯ 会话菜单 ─────────────
console.log("Part 4 session tab ⋯ 会话菜单");
// 左栏实例行点入 → 中栏 session tab。
const instRow = page.locator(".sidewin .srow2").filter({ hasText: "AAA-running" }).first();
if ((await instRow.count()) > 0) {
  await instRow.click();
  await page.waitForTimeout(900);
}
const sessChip = tabstrip.locator(".tb", { hasText: "AAA-running" });
ok((await sessChip.count()) === 1, "① 实例行点入 → 中栏 session tab");
await sessChip.click();
await page.waitForTimeout(400);
const sessDots = tabstrip.locator('[aria-label="更多操作"]');
ok((await sessDots.count()) === 1, "② session tab 激活 → tabstrip [⋯]");
await sessDots.click();
await page.waitForTimeout(400);
const sessMenuText = (await page.locator('[role="menu"]').textContent()) ?? "";
ok(
  /实例信息/.test(sessMenuText) &&
    /重命名/.test(sessMenuText) &&
    /置顶/.test(sessMenuText) &&
    /关闭会话/.test(sessMenuText),
  "③ ⋯ 会话菜单 = 实例信息/重命名/置顶/关闭会话",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ───────────── Part 4b 终端 tab ⋯ 会话菜单（v1.6 真机反馈：置顶补齐）─────────────
console.log("Part 4b 终端 tab ⋯ 会话菜单（置顶补齐）");
const termRow = page.locator(".sidewin .srow2").filter({ hasText: "term-1" }).first();
await termRow.click();
await page.waitForTimeout(900);
const termChip = tabstrip.locator(".tb", { hasText: "term-1" });
ok((await termChip.count()) === 1, "① 终端实例行点入 → 中栏 terminal session tab");
await termChip.click();
await page.waitForTimeout(400);
const termDots = tabstrip.locator('[aria-label="更多操作"]');
ok((await termDots.count()) === 1, "② terminal tab 激活 → tabstrip [⋯]");
await termDots.click();
await page.waitForTimeout(400);
const termMenuText = (await page.locator('[role="menu"]').textContent()) ?? "";
ok(
  /实例信息/.test(termMenuText) &&
    /重命名/.test(termMenuText) &&
    /置顶/.test(termMenuText) &&
    /关闭会话/.test(termMenuText),
  "③ 终端 ⋯ 菜单 = 实例信息/重命名/置顶/关闭会话（置顶补齐）",
);
ok(!/自动重试/.test(termMenuText), "④ 终端无自动重试行（claude gate 不放行）");
// 菜单项 dispatchEvent（§26：锚定弹层内 menuitem click 几何判定会被 Radix fixed+transform 弹层误伤）。
await page
  .locator('[role="menu"]')
  .getByRole("menuitem")
  .filter({ hasText: "置顶" })
  .dispatchEvent("click");
await page.waitForTimeout(800);
// 即点即关（2026-12-14 菜单统一批：keepOpen 退役，glisse 卡片 choose → close）——
// 点后菜单应已关闭，重开后 ✓ 态出现在置顶行尾（trailing）。
const closedAfterPin = (await page.locator(".lg-menu-card[data-phase='open']").count()) === 0;
ok(closedAfterPin, "⑤a 点置顶即点即关（卡片关闭，keepOpen 退役）");
await termDots.click();
await page.waitForTimeout(400);
const termMenuAfter = (await page.locator('[role="menu"]').textContent()) ?? "";
ok(/置顶/.test(termMenuAfter) && /✓/.test(termMenuAfter), "⑤b 重开菜单置顶行带 ✓ 态标注");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ───────────── Part 5 全局文件推入态（10m2）─────────────
console.log("Part 5 全局文件推入态（mac-files-global-preview）");
await page.goto(`${ORIGIN}/files`);
await page.waitForTimeout(1000);
// 桌面 /files 初始 = 服务器根（全局作用域）——切 seg4 项目段「proj1」（v1.6 scopeProject =
// "{{name}}" 纯项目名）到项目根目录视图。限定 .seg4 容器：页内首处 "proj1" 文本 = 左栏侧栏
// 项目行（srow2），容器限定防误点。
const scopeSeg = page.locator(".seg4").getByText("proj1", { exact: true });
if ((await scopeSeg.count()) > 0) {
  await scopeSeg.click();
  await page.waitForTimeout(800);
}
const listFile = page.getByText("index.ts", { exact: true, timeout: 5000 }).first();
ok((await listFile.count()) > 0, "① /files 全局文件列表在场");
await listFile.click();
await page.waitForTimeout(900);
// 推入态：mback + h1 mono 文件名 + 右端 ⋯（v1.6 pencil 退役）；中栏 layout 零写入。
const mback = page.locator("header button", { hasText: "全局文件" });
ok((await mback.count()) === 1, "② 推入态 mback「‹ 全局文件」");
const pushH1 = page.locator("h1.font-mono");
ok((await pushH1.count()) === 1, "③ 推入态 h1 文件名（mono）");
ok((await pushH1.textContent()) === "index.ts", `④ h1 = index.ts（${await pushH1.textContent()}）`);
// reviewer P1-1：推入态页私 padding 档 = 左右 20（mac-files-global-preview 对齐 mhead px-5）。
const pushFmetaPad = await page.locator('[data-role="file-preview-pane"] .fmeta').evaluate((el) => {
  const s = getComputedStyle(el);
  return { left: s.paddingLeft, right: s.paddingRight };
});
ok(
  pushFmetaPad.left === "20px" && pushFmetaPad.right === "20px",
  `④b 推入态 .fmeta padding = 20/20（实际 ${pushFmetaPad.left}/${pushFmetaPad.right}）`,
);
ok((await page.locator(".tabstrip").count()) === 0, "⑤ 推入态中栏 tabstrip 无（layout 零写入）");
const pushDots = page.locator("header").locator('[aria-label="更多操作"]');
ok((await pushDots.count()) === 1, "⑥ 推入态 [⋯] 在场");
await pushDots.click();
await page.waitForTimeout(400);
const pushMenu = (await page.locator('[role="menu"]').textContent()) ?? "";
ok(
  /复制内容/.test(pushMenu) && /复制路径/.test(pushMenu) && /在工作台打开/.test(pushMenu),
  "⑦ ⋯ 菜单 = 复制内容/复制路径/在工作台打开",
);
ok(!/查看 diff/.test(pushMenu), "⑧ 根作用域无查看 diff");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
// v1.6 点正文进编辑（推入态 desktop 档 FilePreviewPane 同机制）。
await page.locator('[data-role="file-preview-pane"] .cm-content').click();
await page.waitForTimeout(700);
ok(
  (await page.locator('[data-role="file-preview-pane"] .emeta').count()) > 0,
  "⑧b 点正文 → 推入态编辑态 .emeta",
);
await page.locator('[data-role="file-preview-pane"] .emeta .fact .giveup').click();
await page.waitForTimeout(500);
// ‹ 返回 → 列表（工作台现场零销毁语义由 mback 原地退回承接）。
await mback.click();
await page.waitForTimeout(800);
ok((await page.locator("h1.font-mono").count()) === 0, "⑨ ‹ 返回 → 推入态退出回列表");
// 再推入 → 「在工作台打开」→ 中栏 file tab + 退推入。
await listFile.click();
await page.waitForTimeout(800);
await pushDots.click();
await page.waitForTimeout(300);
await page.locator('[role="menu"]').getByText("在工作台打开").click();
await page.waitForTimeout(900);
ok((await page.locator(".tabstrip").count()) === 1, "⑩ 「在工作台打开」→ 中栏 tabstrip（工作台）");
ok(
  (await page.locator(".tabstrip .tb", { hasText: "index.ts" }).count()) >= 1,
  "⑪ 中栏 file tab 已开",
);
ok((await page.locator("h1.font-mono").count()) === 0, "⑫ 推入态退出（mainPage 让位工作台）");

// ───────────── Part 6 file tab 切走再切回 ≠ 推入态（同形 URL 回归）─────────────
// 真机 bug：中栏点走再点回 file 标签 → 整页变全局文件推入预览（tabstrip 与全部 tab 消失）。
// 根因 = 推入态与「中栏 file tab 激活」URL 完全同形（/files/file/$?leftMode=files，leftMode
// 粘性透传）；修复 = 推入入口 pushToFilePreview 单点写 view=preview 显式声明推入态（见
// workbench-model.isFilePushPreview），点 tab 等 sticky 导航不带 view → 按工作台解释。
console.log("Part 6 file tab 切走再切回（推入态同形 URL 回归）");
await page.goto(`${ORIGIN}/projects/session/agent_a?leftMode=files`);
await page.waitForTimeout(1000);
ok(
  (await page.locator(".tabstrip").count()) === 1,
  "① leftMode=files + session focus → 仍工作台（tabstrip 在场）",
);
ok((await page.locator("h1.font-mono").count()) === 0, "② 非推入态（无推入 h1 文件名）");
const backChip = page.locator(".tabstrip .tb", { hasText: "index.ts" }).first();
ok((await backChip.count()) === 1, "③ file tab chip 在场（切回目标）");
await backChip.click();
await page.waitForTimeout(900);
ok(
  (await page.locator(".tabstrip").count()) === 1,
  "④ 点回 file 标签 → 中栏 tabstrip 保持（未被推入预览抢占）",
);
ok((await page.locator("h1.font-mono").count()) === 0, "⑤ 无推入态 h1（整页未突变）");
ok(
  (await page.locator(".tabstrip .tb.on", { hasText: "index.ts" }).count()) === 1,
  "⑥ 切回后 file tab 为活动 tab（.on）",
);
ok(
  (await page.locator(".tabstrip .tb", { hasText: "AAA-running" }).count()) === 1,
  "⑦ 其他 tab 未丢（layout 零损）",
);

// ⑧ 裸深链（行为变更回归守卫）：旧推入态书签/历史 URL（同形但无 view=preview）现按工作台
// 解释——focus effect 自动开 tab，不落推入态。推入态只能经列表点行（单点写 view）进入。
await page.goto(`${ORIGIN}/files/file/proj1/README.md?leftMode=files`);
await page.waitForTimeout(1000);
ok((await page.locator(".tabstrip").count()) === 1, "⑧ 裸深链无 view → 工作台（tabstrip 在场）");
ok(
  (await page.locator(".tabstrip .tb", { hasText: "README.md" }).count()) === 1,
  "⑧b 裸深链 → focus effect 自动开 README.md tab",
);
ok((await page.locator("h1.font-mono").count()) === 0, "⑧c 裸深链无推入 h1");

// ⑨ 推入态内换文件保 view：相对 .md 内链走 MarkdownLinkContext → pushToFilePreview（单点写
// view=preview）→ 换目标仍是推入预览，不落工作台（推入态内导航不丢标记）。链接用 .md 内链
//（isRelativeMdHref 只接管相对 .md；非 .md 相对链接走浏览器默认导航 = 既有语义）。
await page.goto(`${ORIGIN}/files/file/proj1/README.md?leftMode=files&view=preview`);
await page.waitForTimeout(1000);
ok(
  ((await page.locator("h1.font-mono").textContent()) ?? "") === "README.md",
  "⑨ 推入态深链 → h1 = README.md",
);
const mdLink = page.locator('[data-role="file-preview-pane"] a', { hasText: "go guide" });
ok((await mdLink.count()) >= 1, "⑨b 推入态 md 渲染相对链接在场");
await mdLink.first().click();
await page.waitForTimeout(900);
ok(
  ((await page.locator("h1.font-mono").textContent()) ?? "") === "guide.md",
  "⑨c 点链接 → h1 换 guide.md",
);
ok(
  (await page.locator("header button", { hasText: "全局文件" }).count()) === 1,
  "⑨d 换目标后仍推入态（mback 在场，view 未丢）",
);
ok((await page.locator(".tabstrip").count()) === 0, "⑨e 换目标后无 tabstrip（未落工作台）");

console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
await browser.close();
process.exit(failCount > 0 ? 1 : 0);
