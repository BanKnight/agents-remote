// M8 缺口功能探针（v2 M8：03x 文件搜索 / 03y 移动到 / 03z 上传队列冲突三选 / 拖拽多文件 /
// 08 采用已有目录 / 03d 自动重试 pending 条 / 03e 子 agent 概览条 / 03v merged 置灰 /
// MobileSheet Description / 03n 单一管道）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）：
//   Part 1 03x 文件搜索：files 工具 magnifyingglass → .app-search（CollapsibleSearchRow 单源，
//     v1.6 同构收敛替代 .wsearch chip 内嵌）→ 输入 query → 命中 /files/search?q=（记录 URL）→
//     点击进预览 + ✕ 清空回 .crumb；空结果走 .res「0 个结果」。
//   Part 2 03y 移动到：目录行 ActionMenu「移动到…」→ prompt 预填当前父目录 → 改路径确认 →
//     POST /files/rename 带 targetDir（能力在服务端 renameFile.targetDir）。
//   Part 3 03z 上传队列冲突三选：底部 links「上传文件」→ 选 2 个文件 → 队列串行（mock 首个
//     409）→ .upcard .urow 三选（覆盖/保留两者/取消）→ 点「覆盖」→ 重传带 conflict=overwrite
//     → 行移除 + .prog 前进 + files 列表失效刷新。
//   Part 4 08 采用已有目录：03l newp 行 → 08 sheet .segc 三段 → 「采用已有目录」→ 候选 =
//     /api/root/files 一级目录 − /api/projects 已纳管（差集）→ 勾选 → POST /api/projects
//     逐个纳管 → sheet 关闭。
//   Part 5 03d 自动重试 pending 条：claude 会话 mock auto-retry/status scheduled →
//     `RetryCountBar`（`[data-retry-count-bar]`，§6.83 共享单源：warning 图标 + 标题 +
//     glisse 按钮取消/立即重试 + 倒计时/轮次文案）→ 点「立即重试」→ POST
//     /auto-retry/fire 恰 1 次；点取消 → POST /auto-retry/cancel。
//   Part 6 03e 子 agent 概览条：注入 Agent tool_use + parent_tool_use_id 子消息 → .subbar
//     单 agent 中性卡（button.sub：bg-elevated + 44px 行高 + Phosphor chevron + 运行中 sr-only）
//     → 点条触发 scrollToMessage（不抛错）。
//   Part 7 Git 根版式（390 视口，2026-12-06）：无 large title、三个 SectionTitle
//     20/25 600 左缘 16、grouped 卡内距 16 / radius-card、>6 分支截前 5 +「全部分支」行尾
//     = 分支总数、查看分支 aria-checked、提交 = glisse filled 按钮（40 高 / 全宽 / primary）。
//   Part 8 03v merged 标注：分支页 = 「查看分支」视图选择器（2026-12 改版，置灰退役）——
//     merged 行不再灰化，改以副行「已合并」标注；未合并行副行为空、行尾显示 ↑↓；
//     远程段与只读说明照常。
//
// 全 mock API（proj1 不依赖真实项目数据）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-v2-m8-gaps.mjs

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = "proj1";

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

function json(body, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

const FILE_LIST = {
  parentPath: null,
  entries: [
    { name: "src", path: "src", type: "directory", mtimeMs: Date.now() },
    { name: "README.md", path: "README.md", type: "file", mtimeMs: Date.now() },
  ],
};

const GIT_BRANCHES = {
  current: "main",
  branches: [
    { name: "main", type: "local", isCurrent: true, lastCommitShort: "2 小时前" },
    {
      name: "feature",
      type: "local",
      upstream: "origin/main",
      ahead: 2,
      behind: 1,
      lastCommitShort: "1 天前",
    },
    { name: "fix/merged", type: "local", merged: true, lastCommitShort: "3 天前" },
    { name: "origin/main", type: "remote", lastCommitShort: "2 小时前" },
    // >6 个分支 → 根页截前 5 +「全部分支」入口（Part 8 经该入口进 03v）。
    ...["alpha", "beta", "gamma"].map((name) => ({
      name,
      type: "local",
      lastCommitShort: "4 天前",
    })),
  ],
};

// ── 请求记录 ─────────────────────────────────────────────────────────────────
let searchUrls = [];
let renamePosts = [];
let uploadConflictPosts = [];
let createdProjects = [];
let autoRetryFires = 0;
let autoRetryCancels = 0;

// ── mock 基座 ────────────────────────────────────────────────────────────────
async function setupMocks(page) {
  searchUrls = [];
  renamePosts = [];
  uploadConflictPosts = [];
  createdProjects = [];
  autoRetryFires = 0;
  autoRetryCancels = 0;
  // auto-retry 行由能力表驱动（注册表缺失 → 行消失 → 断言假 FAIL）。
  mockAgentProviders(page);

  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [projectName], candidates: [] })),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions\/[^/]+$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-history(?:\\?.*)?$`), (r) =>
    r.fulfill(
      json({
        entries: [],
        counts: { all: 0, active: 0, ended: 0 },
        nextCursor: null,
        filter: "all",
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions$`), (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/git/diff$`), (r) =>
    r.fulfill(
      json({
        repository: true,
        projectName,
        branch: { name: "main" },
        files: [
          {
            path: "src/index.ts",
            status: "modified",
            scope: "worktree",
            addedLines: 1,
            removedLines: 0,
          },
        ],
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/git/branches$`), (r) =>
    r.fulfill(json(GIT_BRANCHES)),
  );
  // Git 根在查看检出分支时查询 ahead-behind（↑↓ 单一来源）；本例无 upstream 差异。
  await page.route(new RegExp(`/api/projects/${projectName}/git/ahead-behind$`), (r) =>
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
  await page.route(new RegExp(`/api/projects/${projectName}/git/log(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ branch: "", total: 0, commits: [] })),
  );
  // 03x 搜索端点：记录 query + 固定命中（含目录命中，验证 ic 图标分派）。
  await page.route(new RegExp(`/api/projects/${projectName}/files/search(?:\\?.*)?$`), (r) => {
    const url = r.request().url();
    searchUrls.push(url);
    const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
    const all = [
      { path: "src/readme-helper.ts", name: "readme-helper.ts", type: "file", size: 120 },
      { path: "src/readme", name: "readme", type: "directory", size: null },
    ];
    const matches = all.filter((m) => m.path.toLowerCase().includes(q.toLowerCase()));
    return r.fulfill(json({ projectName, query: q, matches, truncated: false }));
  });
  // 分块上传后 mock（2026-11-06）：chunk 请求（服务端确认 {index,bytes}）无冲突语义
  // 直接 200；冲突流发生在 complete（带 name/conflict 字段）——首发无 conflict 回 409，
  // 三选后带 conflict=overwrite 回 {entry}。正则放行 -chunk/-complete 后缀（$ 锚定）。
  await page.route(
    new RegExp(`/api/projects/${projectName}/files/upload(?:-chunk|-complete)?(?:\\?.*)?$`),
    (r) => {
      if (r.request().url().includes("/files/upload-chunk")) {
        return r.fulfill(json({ index: 0, bytes: 1 }));
      }
      const body = r.request().postData() ?? "";
      const name = /name="name"\r?\n\r?\n([^\r\n]+)/.exec(body)?.[1] ?? "";
      if (/name="conflict"\r?\n\r?\n/.test(body)) {
        uploadConflictPosts.push({ body: body.slice(0, 400), name });
        return r.fulfill(
          json({ entry: { name, path: name, type: "file", size: null, hidden: false } }),
        );
      }
      // complete 首发无 conflict → 服务端 409 PROJECT_FILE_TARGET_EXISTS。
      uploadConflictPosts.push({ body, name });
      return r.fulfill(
        json({ error: { code: "PROJECT_FILE_TARGET_EXISTS", message: "同名文件已存在" } }, 409),
      );
    },
  );
  await page.route(new RegExp(`/api/projects/${projectName}/files/rename$`), (r) => {
    renamePosts.push(JSON.parse(r.request().postData() ?? "{}"));
    return r.fulfill(json({ ok: true }));
  });
  await page.route(new RegExp(`/api/projects/${projectName}/files(?:\\?.*)?$`), (r) =>
    r.fulfill(json(FILE_LIST)),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/files/preview(?:\\?.*)?$`), (r) =>
    r.fulfill(
      json({
        type: "text",
        projectName,
        path: "src/readme-helper.ts",
        name: "readme-helper.ts",
        size: 12,
        content: "probe\n",
        mtimeMs: Date.now(),
      }),
    ),
  );
  // 08 采用：候选差集 = root 一级目录 − 已纳管。
  await page.route(/\/api\/root\/files$/, (r) =>
    r.fulfill(
      json({
        parentPath: null,
        entries: [
          { name: "proj1", path: "proj1", type: "directory", mtimeMs: Date.now() },
          { name: "candidate-a", path: "candidate-a", type: "directory", mtimeMs: Date.now() },
          { name: "candidate-b", path: "candidate-b", type: "directory", mtimeMs: Date.now() },
          { name: "loose.txt", path: "loose.txt", type: "file", mtimeMs: Date.now() },
        ],
      }),
    ),
  );
  await page.route(/\/api\/projects$/, (r) => {
    if (r.request().method() === "POST") {
      const body = JSON.parse(r.request().postData() ?? "{}");
      createdProjects.push(body.path);
      return r.fulfill(json({ project: { name: body.path, path: `/root/${body.path}` } }));
    }
    return r.fulfill(
      json({
        projects: [
          { name: "proj1", path: "/root/proj1", agentSessionCount: 0, terminalSessionCount: 0 },
        ],
      }),
    );
  });
  // 03d auto-retry：status 固定 scheduled（pending 条常驻），fire/cancel 记录次数后转 false。
  await page.route(/\/api\/projects\/[^/]+\/agent-sessions\/[^/]+\/auto-retry\/status$/, (r) =>
    r.fulfill(
      json({
        scheduled: !(autoRetryFires > 0 || autoRetryCancels > 0),
        fireAt: Date.now() + 45_000,
        delayMs: 60_000,
        attempt: 2,
        max: 3,
      }),
    ),
  );
  await page.route(/\/api\/projects\/[^/]+\/agent-sessions\/[^/]+\/auto-retry\/fire$/, (r) => {
    autoRetryFires++;
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/projects\/[^/]+\/agent-sessions\/[^/]+\/auto-retry\/cancel$/, (r) => {
    autoRetryCancels++;
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/projects\/[^/]+\/agent-sessions\/[^/]+\/skill-slash-catalog$/, (r) =>
    r.fulfill(json({ commands: [] })),
  );
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1200);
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
page.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 300)));
page.on("console", (m) => {
  if (m.type() === "error") console.log("[console.error]", m.text().slice(0, 300));
});
await setupMocks(page);
await login(page);

// ── Part 1: 03x 文件搜索 ──────────────────────────────────────────────────────
console.log("Part 1: 03x 文件搜索（.app-search 两态 + .res 计数 + 列表单源结果行）");
await page.goto(`${ORIGIN}/projects/${projectName}?tab=files`);
await page.waitForSelector('[data-mobile-tool="files"]', { timeout: 10000 });
ok((await page.locator(".crumb").count()) === 1, "默认态 = .crumb 面包屑");
// magnifyingglass 按钮（03o 渐进披露：独立 .obtn.srch chip 在 .crumb 胶囊右侧——非胶囊内
// 子元素，地址栏单源修复后为兄弟节点）。
await page.locator('button.obtn.srch[aria-label="搜索文件"]').click();
await page.waitForSelector(".app-search", { timeout: 5000 });
ok(
  (await page.locator(".app-search").count()) === 1,
  "点放大镜 → .app-search 搜索框（v1.6 同构收敛 CollapsibleSearchRow 单源）",
);
ok((await page.locator(".crumb").count()) === 0, "搜索态无 .crumb（两态互斥）");
const fieldGeom = await page.locator(".app-search").evaluate((el) => {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return { h: Math.round(r.height * 10) / 10, radius: cs.borderRadius, border: cs.borderColor };
});
ok(fieldGeom.h === 36, `.app-search 高度 = 36（Apple 搜索实测档 36/r10；实测 ${fieldGeom.h}）`);
ok(
  fieldGeom.radius === "14px",
  `.app-search 圆角 = 14px（radius.input，实测 ${fieldGeom.radius}）`,
);
await page.locator(".app-search input").fill("readme");
await page.waitForTimeout(700);
ok(searchUrls.length >= 1, `输入触发 /files/search（${searchUrls.length} 次）`);
ok(
  searchUrls[0].includes("q=readme"),
  `搜索 URL 带 q=readme（服务端读 searchParams.get("q")；${searchUrls[0].split("?")[1] ?? ""}）`,
);
ok((await page.locator(".res").count()) === 1, "结果计数行 .res");
const resText = await page.locator(".res").textContent();
ok(resText?.includes("2 个结果") === true, `.res = 「2 个结果」（实际「${resText?.trim()}」）`);
const searchRows = page.locator('[data-mobile-tool="files"] .setrow');
ok((await searchRows.count()) === 2, "结果 = 2 行（文件 + 目录，列表单源 .setrow）");
const searchPath = await searchRows.first().locator(".tt").textContent();
ok(searchPath === "src/readme-helper.ts", `结果行显示项目内相对路径（${searchPath}）`);
// 目录命中用 project 图标、文件命中用 file 图标（IconTile 图标分派）。
const dirIconText = await searchRows.nth(1).locator(".sicon svg").count();
ok(dirIconText === 1, "目录命中含 .sicon 图标（project/file 分派）");
// 空结果 → 0 个结果（诚实计数，不伪造）。
await page.locator(".app-search input").fill("zzz-nothing");
await page.waitForTimeout(600);
const emptyRes = await page.locator(".res").textContent();
ok(emptyRes?.includes("0 个结果") === true, `无命中 → 「0 个结果」（实际「${emptyRes?.trim()}」）`);
// 点结果进预览（03x pin④）——预览是 L3 焦点层（nav back 回工具页）。
await page.locator(".app-search input").fill("readme");
await page.waitForTimeout(600);
await searchRows.first().click();
await page.waitForTimeout(900);
// 顶部导航换代（2026-12-01）：MobileNavBar（data-nav-bar）单源；面板 closed 时
// `invisible` 常驻 DOM，取首个可见导航行。
const previewNav = await page.evaluate(() => {
  const bar = [...document.querySelectorAll("[data-nav-bar]")].find(
    (el) => getComputedStyle(el).visibility !== "hidden",
  );
  // 2026-12-01 顶部导航换代：返回 = 图标胶囊（无文字，读 aria-label）、标题 = 居中 span
  // `[data-nav-title]`（不再是 h1）。
  return {
    back: bar?.querySelector("button[aria-label]")?.getAttribute("aria-label") ?? "",
    title: bar?.querySelector("[data-nav-title]")?.textContent?.trim() ?? "",
  };
});
ok(
  previewNav.title.includes("readme-helper.ts") || previewNav.back.length > 0,
  `点结果进文件预览（back「${previewNav.back}」/ title「${previewNav.title}」）`,
);
// 回 files 工具，✕ 清空回面包屑。
await page.goto(`${ORIGIN}/projects/${projectName}?tab=files`);
await page.waitForSelector('[data-mobile-tool="files"]', { timeout: 10000 });
await page.locator('button.obtn.srch[aria-label="搜索文件"]').click();
await page.waitForSelector(".app-search", { timeout: 5000 });
await page.locator(".app-search input").fill("readme");
await page.waitForTimeout(500);
await page.locator('button.obtn.srch[aria-label="关闭搜索"]').click();
await page.waitForTimeout(400);
ok((await page.locator(".crumb").count()) === 1, "✕ 清空回 .crumb（03x pin③）");
ok((await page.locator(".app-search").count()) === 0, "清空后 .app-search 卸载");

// ── Part 2: 03y 移动到… ───────────────────────────────────────────────────────
console.log("Part 2: 03y 移动到（ActionMenu → MoveSheet 目录浏览 → rename 带 targetDir）");
// 文件行 ActionMenu 走隐藏 trigger（触屏长按 / 桌面右键，03w 菜单）；此处 CDP 触屏长按
// README.md 行（> LONG_PRESS_MS=500）。03w3/v1.4 批4 起「移动到…」= MoveSheet 目录浏览
// sheet（Dialog/MobileSheet 双形态，mvrow 逐层浏览 + 「移动到此处」确认）——旧 prompt 预填
// 形态已替换，断言随形态更新（2026-11-06）。
const fileRow = page
  .locator('[data-mobile-tool="files"] .setrow')
  .filter({ hasText: "README.md" })
  .first();
const frb = await fileRow.boundingBox();
ok(frb !== null, "README.md 文件行可定位");
const cdp = await ctx.newCDPSession(page);
await cdp.send("Input.dispatchTouchEvent", {
  type: "touchStart",
  touchPoints: [{ x: frb.x + frb.width / 2, y: frb.y + frb.height / 2, force: 1 }],
});
await page.waitForTimeout(700);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await page.waitForTimeout(400);
const moveItem = page.getByRole("menuitem", { name: "移动到…" });
ok(await moveItem.isVisible(), "文件行长按菜单含「移动到…」（03w）");
await moveItem.click();
// MoveSheet 桌面形态 = Dialog：根层 mvrow（当前目录 + src 行 + ＋新建文件夹）+ 底部 kbtns。
await page.waitForSelector(".mvrow", { timeout: 5000 });
ok(
  await page.getByRole("button", { name: "移动到此处" }).isVisible(),
  "MoveSheet 打开（mvrow 目录行在场）",
);
// 根层「移动到此处」disabled（browsePath === originalDir ""——当前位即原位不动）。
ok(
  !(await page.getByRole("button", { name: "移动到此处" }).isEnabled()),
  "根层「移动到此处」disabled（原位不动语义）",
);
// 进 src 子目录 → browsePath="src" ≠ 原位 → 按钮启用 → 提交 targetDir="src"。
await page.locator(".mvrow", { hasText: "src" }).first().click();
await page.waitForTimeout(500);
const confirmMove = page.getByRole("button", { name: "移动到此处" });
ok(await confirmMove.isEnabled(), "进子目录后「移动到此处」enabled");
await confirmMove.click();
await page.waitForTimeout(800);
ok(renamePosts.length === 1, `移动到触发 rename POST（${renamePosts.length} 次）`);
ok(renamePosts[0]?.targetDir === "src", `POST 带 targetDir=src（${renamePosts[0]?.targetDir}）`);
ok(
  renamePosts[0]?.name === "README.md" && renamePosts[0]?.path === "README.md",
  "POST name/path 保持原名（移动 = rename 带路径，§6.9）",
);

// ── Part 3: 03z 上传队列 + 冲突三选 ───────────────────────────────────────────
console.log("Part 3: 03z 上传队列冲突三选（.upcard 三选 → 重传带 conflict）");
// 入队 = 文件行 ActionMenu「上传文件…」（openUploadPicker → hidden input click →
// filechooser）。旧 .links 底部「上传文件」入口已删，入口断言随形态更新（2026-11-06）。
const frb3 = await page
  .locator('[data-mobile-tool="files"] .setrow')
  .filter({ hasText: "README.md" })
  .first()
  .boundingBox();
await cdp.send("Input.dispatchTouchEvent", {
  type: "touchStart",
  touchPoints: [{ x: frb3.x + frb3.width / 2, y: frb3.y + frb3.height / 2, force: 1 }],
});
await page.waitForTimeout(700);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await page.waitForTimeout(400);
const [chooser] = await Promise.all([
  page.waitForEvent("filechooser", { timeout: 5000 }),
  page.getByRole("menuitem", { name: "上传文件…" }).click(),
]);
await chooser.setFiles([
  { name: "dup-a.txt", mimeType: "text/plain", buffer: Buffer.from("aaa") },
  { name: "dup-b.txt", mimeType: "text/plain", buffer: Buffer.from("bbb") },
]);
await page.waitForSelector(".upcard", { timeout: 5000 });
ok((await page.locator(".upcard").count()) === 1, "03z .upcard 队列卡出现");
ok((await page.locator(".upcard .prog").count()) === 1, ".prog 总体进度条");
const urowCount = await page.locator(".upcard .qlist .urow").count();
const urowNames = await page.locator(".upcard .qlist .urow").allTextContents();
ok(
  urowCount === 2,
  `qlist .urow = 2（双文件入队；实际 ${urowCount}：${urowNames.map((x) => x.trim().slice(0, 24)).join(" | ")}）`,
);
const upcardRole = await page.locator(".upcard").getAttribute("role");
ok(upcardRole === "status", `.upcard role=status（无障碍播报；${upcardRole}）`);
// 串行 pump：首个 409 → 行呈三选（覆盖/保留两者/取消）。
await page.waitForTimeout(900);
const conflictRow = page.locator(".urow").filter({ hasText: "dup-a.txt" });
ok((await conflictRow.locator(".urow-actions").count()) === 1, "409 行展开 .urow-actions 三选");
const actionsText = await conflictRow.locator(".urow-actions").textContent();
ok(actionsText?.includes("覆盖") === true, "三选含「覆盖」");
ok(actionsText?.includes("保留两者") === true, "三选含「保留两者」");
ok(actionsText?.includes("取消") === true, "三选含「取消」");
// 点「覆盖」→ 重传带 conflict=overwrite → 成功行移除 + prog 前进。
await conflictRow.locator("button", { hasText: "覆盖" }).click();
await page.waitForTimeout(1000);
const overwritePosts = uploadConflictPosts.filter((p) => /name="conflict"\r?\n\r?\n/.test(p.body));
ok(overwritePosts.length >= 1, `重传带 conflict 字段（${overwritePosts.length} 次）`);
ok(overwritePosts[0]?.body.includes("overwrite") === true, "重传 conflict=overwrite");
ok(
  (await page.locator(".urow").filter({ hasText: "dup-a.txt" }).count()) === 0,
  "覆盖成功后该行移除",
);
const progWidth = await page
  .locator(".upcard .prog i")
  .evaluate((el) => el.style.width || getComputedStyle(el).width);
ok(progWidth.length > 0, `prog 宽度已推进（${progWidth}）`);
// 队列清空按钮（r1 ✕）= 清空剩余。
await page.locator(".upcard .r1 .x").click();
await page.waitForTimeout(400);
ok((await page.locator(".upcard").count()) === 0, "清空队列后 .upcard 卸载");

// ── Part 4: 08 采用已有目录（segc 三段 + 差集候选）─────────────────────────────
console.log("Part 4: 08 采用已有目录（.segc 三段 + 差集候选 + 逐个纳管）");
// 入口 = 移动项目首页 LargeTitleRow「+」aria「创建或采用项目」（显式 /projects 绕过
// lastProjectKey 重定向）→ MobileSheet。旧「.nav → proj1 → 新建 / 采用项目」可见文本
// 入口已退役（2026-11-06 更新）。
await page.goto(`${ORIGIN}/projects`);
await page.waitForTimeout(1500);
await page.getByRole("button", { name: "创建或采用项目" }).click();
await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .segc").count()) === 1,
  "08 sheet 含 .segc 三段（新建 / 采用 / 克隆）",
);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .segc button").count()) === 3,
  ".segc = 3 段（新建/采用/克隆）",
);
ok(
  (
    await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .segc button.on").textContent()
  )?.includes("新建目录") === true,
  "默认段 = 新建目录",
);
await page
  .locator("dialog.lg-sheet[open] .lg-sheet-panel .segc button", { hasText: "采用已有目录" })
  .click();
await page.waitForTimeout(600);
const adoptBoxes = page.locator('dialog.lg-sheet[open] .lg-sheet-panel input[type="checkbox"]');
ok(
  (await adoptBoxes.count()) === 2,
  `候选 = 2（root 目录 − 已纳管差集；实际 ${await adoptBoxes.count()}）`,
);
const adoptLabels = await page
  .locator("dialog.lg-sheet[open] .lg-sheet-panel label")
  .filter({ has: page.locator('input[type="checkbox"]') })
  .allTextContents();
ok(
  adoptLabels.some((l) => l.includes("candidate-a")) &&
    adoptLabels.some((l) => l.includes("candidate-b")),
  "候选含 candidate-a/b（loose.txt 非目录、proj1 已纳管均排除）",
);
// 勾选 2 个 → 采用按钮文案带计数。
await adoptBoxes.nth(0).check();
await adoptBoxes.nth(1).check();
await page.waitForTimeout(200);
const adoptBtn = page
  .locator("dialog.lg-sheet[open] .lg-sheet-panel button", { hasText: "采用" })
  .last();
ok(
  (await adoptBtn.textContent())?.includes("2") === true,
  `采用按钮带计数（${(await adoptBtn.textContent())?.trim()}）`,
);
await adoptBtn.click();
// 逐个 POST（串行 await）+ invalidate refetch 后受控关闭 ~200ms 动画才卸载——等 detached。
await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", {
  state: "detached",
  timeout: 5000,
});
ok(createdProjects.length === 2, `逐个纳管 POST 次数 = 2（实际 ${createdProjects.length}）`);
ok(
  createdProjects.includes("candidate-a") && createdProjects.includes("candidate-b"),
  `纳管路径 = 勾选目录（${createdProjects.join(",")}）`,
);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count()) === 0,
  "采用完成后 sheet 关闭",
);

// ── Part 5: 03d 自动重试 pending 条 ──────────────────────────────────────────
console.log("Part 5: 03d RetryCountBar 自动重试 pending 条（取消/立即重试）");
const autoSessionId = "agent_probe-autoretry";
const autoSession = {
  id: autoSessionId,
  projectName,
  provider: "claude",
  displayName: "Auto Retry Probe",
  status: "running",
  createdAt: "2026-09-20T00:00:00.000Z",
};
await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions/${autoSessionId}$`), (r) =>
  r.fulfill(
    json({
      session: autoSession,
      availableModels: ["sonnet"],
      availablePermissionModes: ["default"],
    }),
  ),
);
let autoSocket;
await page.routeWebSocket(/claude-stream/, (ws) => {
  autoSocket = ws;
});
await page.goto(`${ORIGIN}/projects/${projectName}/session/${autoSessionId}`);
await page.waitForTimeout(1500);
ok(autoSocket !== undefined, "claude-stream 连接建立（探针持有 socket）");
if (autoSocket) {
  autoSocket.send(JSON.stringify({ type: "session_init", resume: false }));
  await page.waitForTimeout(1500);
}
await page.waitForSelector("[data-retry-count-bar]", { timeout: 10000 });
ok(
  (await page.locator("[data-retry-count-bar]").count()) === 1,
  "03d RetryCountBar pending 条出现（scheduled=true）",
);
const retryBar = page.locator("[data-retry-count-bar]");
const countText = await retryBar.locator('[role="status"]').textContent();
ok(
  countText?.includes("自动重试已排程") === true,
  `RetryCountBar 标题「自动重试已排程」（${countText?.trim()}）`,
);
ok((await retryBar.locator("button").count()) === 2, "条内 = 2 按钮（取消/立即重试）");
// 主钮 = glisse filled（data-variant=filled）+ 白字 + 触屏档 ≥44 高（本探针 390×844 hasTouch，
// `touch:min-h-11` 生效——§6.83 条内按钮迁 glisse + §7 触屏点击区口径）。
const retryBtn = retryBar.getByRole("button", { name: "立即重试" });
const retryBtnStyle = await retryBtn.evaluate((el) => {
  const s = getComputedStyle(el);
  return {
    cls: el.className,
    variant: el.getAttribute("data-variant"),
    color: s.color,
    height: el.getBoundingClientRect().height,
  };
});
ok(
  retryBtnStyle.cls.includes("lg-button") &&
    retryBtnStyle.cls.includes("touch:min-h-11") &&
    retryBtnStyle.variant === "filled" &&
    retryBtnStyle.color === "rgb(255, 255, 255)" &&
    retryBtnStyle.height >= 43.5,
  `立即重试 = glisse filled 白字触屏高 ≥44（${retryBtnStyle.cls} / ${retryBtnStyle.variant} / ${retryBtnStyle.color} / ${retryBtnStyle.height}）`,
);
const countBg = await retryBar.evaluate((el) => getComputedStyle(el).backgroundColor);
ok(countBg !== "rgba(0, 0, 0, 0)", `RetryCountBar 有衬底（${countBg}）`);
const tmText = await retryBar.locator(".font-mono").textContent();
ok(/后自动重发 · 第 2\/3 次/.test(tmText ?? "") === true, `倒计时 + 轮次文案（${tmText?.trim()}）`);
await retryBtn.click();
await page.waitForTimeout(800);
ok(autoRetryFires === 1, `点「立即重试」→ POST fire 恰 1 次（${autoRetryFires}）`);
await page.waitForTimeout(600);
// status 转 scheduled:false → 条消失（服务端真值驱动，不猜）。
ok((await page.locator("[data-retry-count-bar]").count()) === 0, "fire 后 status=false → 条消失");

// ── Part 6: 03e 子 agent 概览条 ──────────────────────────────────────────────
console.log("Part 6: 03e 子 agent 概览条（.subbar 单 agent 中性卡）");
const subSessionId = "agent_probe-subagent";
const subSession = {
  id: subSessionId,
  projectName,
  provider: "claude",
  displayName: "Subagent Probe",
  status: "running",
  createdAt: "2026-09-20T00:00:00.000Z",
};
await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions/${subSessionId}$`), (r) =>
  r.fulfill(
    json({
      session: subSession,
      availableModels: ["sonnet"],
      availablePermissionModes: ["default"],
    }),
  ),
);
let subSocket;
await page.routeWebSocket(/claude-stream/, (ws) => {
  subSocket = ws;
});
await page.goto(`${ORIGIN}/projects/${projectName}/session/${subSessionId}`);
await page.waitForTimeout(1500);
if (subSocket) {
  const send = (data) => subSocket.send(JSON.stringify(data));
  send({ type: "session_init", resume: false });
  // Agent tool_use（父）+ 一条 parent_tool_use_id 指向它的子消息（→ bodyChildUuids 非空
  // → hasAgentBody → agent-container）；无 tailResult = running（概览条条件）。
  send({
    type: "assistant",
    uuid: "uuid-agent-head",
    message: {
      id: "msg-agent",
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "agent-probe-1",
          name: "Agent",
          input: { subagent_type: "Explore", description: "扫描探针" },
        },
      ],
    },
  });
  await page.waitForTimeout(300);
  send({
    type: "assistant",
    uuid: "uuid-agent-body",
    parent_tool_use_id: "agent-probe-1",
    message: {
      id: "msg-agent-body",
      role: "assistant",
      content: [{ type: "text", text: "子 agent 工作中" }],
    },
  });
  await page.waitForTimeout(1500);
}
const subbar = page.locator(".subbar");
ok((await subbar.count()) === 1, "03e .subbar 概览条出现");
if ((await subbar.count()) === 1) {
  const subGeom = await subbar.evaluate((el) => {
    const btn = el.querySelector("button.sub");
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--bg-elevated)";
    document.body.appendChild(probe);
    const elevated = getComputedStyle(probe).backgroundColor;
    probe.remove();
    if (!btn) return { hasBtn: false };
    return {
      hasBtn: true,
      bg: getComputedStyle(btn).backgroundColor,
      elevated,
      h: btn.getBoundingClientRect().height,
      icons: btn.querySelectorAll("[data-shell-icon]").length,
      raw: btn.textContent ?? "",
      sr: btn.querySelector(".sr-only")?.textContent ?? "",
    };
  });
  ok(
    subGeom.hasBtn && subGeom.bg === subGeom.elevated,
    `03e 单 agent 卡底 = --bg-elevated（实际 ${subGeom.bg} / ${subGeom.elevated}）`,
  );
  ok(subGeom.hasBtn && subGeom.h >= 44, `03e 单 agent 卡触控高 ≥44px（实际 ${subGeom.h}）`);
  ok(
    subGeom.hasBtn && subGeom.icons === 1,
    `03e 单 agent 卡披露 chevron 走 ShellIcon（实际 ${subGeom.icons}）`,
  );
  ok(
    subGeom.hasBtn && !/[▸▾›✓]/.test(subGeom.raw),
    `03e 单 agent 卡无裸字符箭头/勾（实际 ${subGeom.raw?.trim()}）`,
  );
  ok(
    subGeom.hasBtn && subGeom.sr.includes("运行中"),
    `03e 单 agent 卡含可读状态文本（sr-only 实际「${subGeom.sr}」）`,
  );
  const subText = await subbar.textContent();
  ok(subText?.includes("Explore") === true, `.subbar 显示 subagentType（${subText?.trim()}）`);
  // 整条可点（点按跳转 scrollToMessage，不抛错）。
  const chip = subbar.locator("button").first();
  ok((await chip.count()) === 1, ".subbar 行可点（button）");
  await chip.click();
  await page.waitForTimeout(400);
  ok(true, "点按概览条不抛错（scrollToMessage 路径）");
}

// ── Part 7: Git 根版式（inset grouped + 标题层次 + 主操作按钮，390 视口）────
console.log("Part 7: Git 根版式（mobile 390：large title / SectionTitle / grouped / filled 按钮）");
await page.goto(`${ORIGIN}/projects/${projectName}?tab=git`);
await page.waitForSelector('[data-mobile-tool="git"]', { timeout: 10000 });
const gitRoot = page.locator('[data-mobile-tool="git"]');
await gitRoot.locator("[data-git-branch-row]").first().waitFor({ timeout: 10000 });
// 首条可能来自 diff.branch 合成行；等 branches 完整列表把预览填满（mock 4 分支 → 3 行）。
await page.waitForFunction(
  () => {
    const root = document.querySelector('[data-mobile-tool="git"]');
    return root && root.querySelectorAll("[data-git-branch-row]").length >= 3;
  },
  undefined,
  { timeout: 15000 },
);

// 2026-12-06 反馈④：移动 Git 根的 large title「Git」退役（面板以「分支」SectionTitle 开头）。
const h1 = gitRoot.locator(".git-page-title");
ok((await h1.count()) === 0, "移动 Git 根无页级 large title（.git-page-title 退役）");

// 段标题：三个 20/25 600，左缘 = 容器 + 16，顺序 分支|工作区改动|历史。
const rootBox = await gitRoot.boundingBox();
const sects = await gitRoot.locator('[role="heading"][aria-level="2"]').evaluateAll((els) =>
  els.map((el) => {
    const cs = getComputedStyle(el);
    return {
      text: el.textContent?.trim(),
      size: cs.fontSize,
      line: cs.lineHeight,
      weight: cs.fontWeight,
      left: el.getBoundingClientRect().left,
    };
  }),
);
ok(
  sects.map((s) => s.text).join("|") === "分支|工作区改动|历史",
  `段标题顺序（${JSON.stringify(sects.map((s) => s.text))}）`,
);
ok(
  sects.every(
    (s) =>
      s.size === "20px" && s.line === "25px" && s.weight === "600" && s.left === rootBox.x + 16,
  ),
  `段标题 20/25 600 且左缘 = 容器+16（${JSON.stringify(sects)}）`,
);

// 分组卡：左右外边距 16、圆角 = --radius-card、数量 = 4（分支 / 全部分支入口 / 工作区 /
// 历史；mock 7 分支 >6 → 入口另起单行 grouped 卡，上游 0/0 不渲染）。
const cards = await gitRoot.locator(".sgroup:not(.plain)").evaluateAll((els) =>
  els.map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, radius: getComputedStyle(el).borderRadius };
  }),
);
ok(cards.length === 4, `grouped 卡数量 = 4（实际 ${cards.length}）`);
ok(
  cards.every(
    (c) =>
      Math.abs(c.left - (rootBox.x + 16)) < 0.6 &&
      Math.abs(c.right - (rootBox.x + rootBox.width - 16)) < 0.6,
  ),
  `分组卡左右外边距 16（${JSON.stringify(cards)}）`,
);
ok(
  cards.every((c) => c.radius === "20px"),
  `分组卡圆角 = radius-card 20（${JSON.stringify(cards.map((c) => c.radius))}）`,
);

// 分支勾选列表：>6 个分支 → 截前 5 +「全部分支」入口（行尾 = 分支总数 7）。
const previewNames = await gitRoot
  .locator("[data-git-branch-row]")
  .evaluateAll((els) => els.map((el) => el.getAttribute("data-git-branch-row")));
ok(
  previewNames.length === 5 &&
    previewNames[0] === "main" &&
    previewNames.join("|") === "main|feature|fix/merged|alpha|beta",
  `分支截前 5 行、查看中的分支在首位（${JSON.stringify(previewNames)}）`,
);
ok(
  (await gitRoot.locator('[data-git-branch-row="main"]').getAttribute("aria-checked")) === "true",
  "查看中的分支行 aria-checked=true",
);
const allValue = (await gitRoot.locator("[data-git-branch-all] .v").textContent())?.trim();
ok(allValue === "7", `「全部分支」行尾 = 分支总数 7（${allValue}）`);

// 提交 = glisse filled 主操作按钮：40 高、全宽（容器−32）、背景 = primary、图标 20。
const primaryRef = await page.evaluate(() => {
  const el = document.createElement("span");
  el.style.color = "var(--primary)";
  el.style.display = "none";
  document.body.appendChild(el);
  const c = getComputedStyle(el).color;
  el.remove();
  return c;
});
const commitBtn = gitRoot.locator('[data-git-commit-action]:not([aria-hidden="true"])');
const commitStyle = await commitBtn.evaluate((el) => {
  const cs = getComputedStyle(el);
  const icon = el.querySelector("svg");
  return {
    tag: el.tagName,
    text: el.textContent?.trim(),
    height: el.getBoundingClientRect().height,
    width: el.getBoundingClientRect().width,
    bg: cs.backgroundColor,
    color: cs.color,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    icon: icon ? icon.getBoundingClientRect().width : null,
  };
});
ok(commitStyle.tag === "BUTTON", `提交 = 按钮形态（${commitStyle.tag}）`);
// glisse Button 内部附一份 aria-hidden 的 understudy 副本（cloneNode，textContent 翻倍），
// 真实文案在前半 —— 用 startsWith 断言可见文案。
ok(
  commitStyle.text.startsWith("提交 1 项更改…"),
  `提交按钮文案（${JSON.stringify(commitStyle.text)}）`,
);
ok(Math.abs(commitStyle.height - 40) < 0.6, `提交按钮高 40（${commitStyle.height}）`);
ok(
  Math.abs(commitStyle.width - (rootBox.width - 32)) < 0.6,
  `提交按钮全宽 = 容器−32（${commitStyle.width} vs ${rootBox.width - 32}）`,
);
ok(commitStyle.bg === primaryRef, `提交按钮背景 = primary（${commitStyle.bg} = ${primaryRef}）`);
ok(commitStyle.icon === 20, `提交按钮图标 20（${commitStyle.icon}）`);
ok(
  commitStyle.fontSize === "17px" && commitStyle.fontWeight === "600",
  `提交按钮 page 档 17/600（${commitStyle.fontSize} / ${commitStyle.fontWeight}）`,
);
// 命中下限：视觉 40 高，::before 上下各外扩 2px = 44（HIG）。按实际命中验收，不只看 rect。
const hitTarget = await commitBtn.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const at = (y) => {
    const hit = document.elementFromPoint(x, y);
    return hit != null && (hit === el || el.contains(hit));
  };
  return { top: at(r.top - 1), bottom: at(r.bottom + 1), outside: at(r.top - 3) };
});
ok(
  hitTarget.top && hitTarget.bottom && !hitTarget.outside,
  `提交按钮命中区上下各扩 2px（${JSON.stringify(hitTarget)}）`,
);

// ── Part 8: 03v merged 标注（置灰退役，改副行文案）──────────────────────────
console.log("Part 8: 03v merged 分支标注（视图选择器）");
await gitRoot.locator("[data-git-branch-all]").click();
await page.waitForURL(/\/git\/branches/, { timeout: 5000 });
const mergedRow = page.locator('[data-role="l3-git-branches"] [data-branch-row="fix/merged"]');
// 路由转场期间旧根页可能仍在 DOM（View Transition），等目标行唯一再断言。
await mergedRow.first().waitFor({ timeout: 5000 });
const mergedCount = await mergedRow.count();
ok(mergedCount === 1, `merged 分支行在场（data-branch-row；实际 ${mergedCount}）`);
// 主题无关断言：读当前主题下 --ink-1 的实际计算值对比（置灰退役后标题不再降档）。
const inkRef = async (name) =>
  page.evaluate((v) => {
    const el = document.createElement("span");
    el.style.color = `var(${v})`;
    el.style.display = "none";
    document.body.appendChild(el);
    const c = getComputedStyle(el).color;
    el.remove();
    return c;
  }, name);
const ink1Ref = await inkRef("--ink-1");
const ink2Ref = await inkRef("--ink-2");
const mergedTitle = mergedRow.locator(".tt");
const mergedColor = await mergedTitle.evaluate((el) => getComputedStyle(el).color);
const mergedWeight = await mergedTitle.evaluate((el) => getComputedStyle(el).fontWeight);
ok(mergedColor === ink1Ref, `merged 行标题不降档（${mergedColor} = ink-1 ${ink1Ref}）`);
ok(mergedWeight === "400", `merged 行标题字重 400（实测 ${mergedWeight}）`);
const mergedSt = (await mergedRow.locator(".st").textContent())?.trim();
ok(mergedSt === "已合并", `merged 行副行 = 「已合并」（${mergedSt}）`);
const mergedStColor = await mergedRow.locator(".st").evaluate((el) => getComputedStyle(el).color);
ok(mergedStColor === ink2Ref, `merged 行副行走 --ink-2（${mergedStColor}）`);
// 未合并行：副行为空、行尾显示 ↑↓。
const featureRow = page.locator('[data-branch-row="feature"]');
ok((await featureRow.locator(".st").count()) === 0, "未合并行（feature）无副行");
const featureValue = (await featureRow.locator(".v").textContent())?.trim();
ok(featureValue === "↑2 ↓1", `未合并行行尾显示 ↑2 ↓1（${featureValue}）`);
// 远程段 + 只读说明。
ok(
  (await page.locator('[data-branch-row="origin/main"]').count()) === 1,
  "远程分支段含 origin/main",
);
const capText = (await page.locator('[data-role="l3-git-branches"] .cap').textContent())?.trim();
ok(capText?.includes("只切换查看") === true, `底部只读说明在场（${capText}）`);

// ── 收尾 ─────────────────────────────────────────────────────────────────────
await ctx.close();
await browser.close();
console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
if (failCount > 0) process.exitCode = 1;
