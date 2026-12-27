// 聊天流 / wiki 阅读正文相对文件链接直达探针（03ab 补齐 + wiki 正文链接分流，redesign-v2 §6.77）。
//
// 断言域（6 场景，DOM 契约锚点，禁截图）：
//   Part 1 桌面会话面板：聊天 markdown 相对文件路径 docs/design/design_spec.md → 中栏新增并激活
//          file 标签 + 预览请求；重复点击不新增标签；外链保留 target=_blank；非文件相对路由不被
//          接管（click 未被 preventDefault）。
//   Part 2 桌面中栏 wiki 阅读：正文 docs/... 链接 → 中栏 file 标签且不出现「Wiki 页面不存在」、
//          不发 /wiki/docs/... 请求；正文 wiki slug 链接（guide.md / 裸 slug guide / ./guide）→
//          切 wikiread 标签；同一目标重复点击不新增标签。
//   Part 3 移动项目 scope：会话聊天链接 → 检视面板滑入并新增/激活 file 标签；重复点击幂等。
//   Part 4 移动 global scope：focus session 聊天链接 → /files/file/proj1/<path> 全局文件推入页。
//   Part 5 移动面板 wikiread 标签：docs/... → 面板 file 标签；guide.md / guide / ./guide →
//          面板 wikiread:guide 标签（同一目标重复点击不新增 ptab）。
//   Part 6 移动 global focus wiki 栏内阅读：guide / ./guide 栏内换页不换 URL；docs/... → /files/file/$。
//   末尾：pageerror 计数必须为 0。
//
// 全 mock API（不依赖真实项目/会话数据）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-chat-file-links.mjs

import { chromium } from "@playwright/test";
import { verifyCssFlushed } from "./ar-verify-css.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const SESSION = "agent_chatfile-1";
const DOC_PATH = "docs/design/design_spec.md";
const DOC_NAME = "design_spec.md";
const EXT_URL = "https://example.com/ext";
const GUIDE_MARKER = "GUIDE_BODY_MARKER";
const INDEX_MARKER = "INDEX_BODY_MARKER";

const AGENT = {
  id: SESSION,
  projectName: PROJECT,
  provider: "claude",
  displayName: "Chat File Link",
  status: "running",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
  model: "opus",
  permissionMode: "plan",
  claudeSessionId: "uuid-chatfile",
};

const CANDIDATES = [
  {
    type: "agent",
    sessionId: SESSION,
    projectName: PROJECT,
    displayName: AGENT.displayName,
    status: AGENT.status,
    provider: AGENT.provider,
    createdAt: AGENT.createdAt,
    updatedAt: AGENT.updatedAt,
  },
];

const WIKI_INDEX = {
  pages: [
    {
      slug: "index",
      title: "Index",
      tags: ["Docs"],
      updated: "2026-12-28",
    },
    {
      slug: "guide",
      title: "Guide",
      tags: ["Docs"],
      updated: "2026-12-28",
    },
  ],
};

const WIKI_PAGES = {
  index: {
    slug: "index",
    frontmatter: { title: "Index", tags: ["Docs"], created: "2026-12-01", updated: "2026-12-28" },
    body: `# Index\n\n${INDEX_MARKER}\n\n[spec](${DOC_PATH}) 和 [guide](guide.md) 和 [bare](guide) 和 [dotslash](./guide) 和 [back](index)\n`,
  },
  guide: {
    slug: "guide",
    frontmatter: { title: "Guide", tags: ["Docs"], created: "2026-12-01", updated: "2026-12-28" },
    body: `# Guide\n\n${GUIDE_MARKER}\n\n[spec](${DOC_PATH}) 和 [back](index)\n`,
  },
};

const PREVIEW_MARKER = "DOC_PREVIEW_MARKER";

const CHAT_TEXT = `请看 [spec](${DOC_PATH}) 和 [ext](${EXT_URL}) 和 [路由](other-page)。`;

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

function makeState() {
  return { previewRequests: [], badWikiRequests: [], pageRequests: [], sockets: [] };
}

async function poll(page, fn, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

async function setupMocks(page, state) {
  mockAgentProviders(page);
  await page.route(/\/api\/projects(?:\?.*)?$/, (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill(json([{ name: PROJECT, path: `/srv/projects/${PROJECT}` }]));
    }
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [PROJECT], candidates: CANDIDATES })),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/[^/]+$/, (r) =>
    r.fulfill(
      json({
        session: AGENT,
        availableModels: ["opus"],
        availablePermissionModes: ["plan"],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [AGENT], total: 1 })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/projects\/proj1\/files\/preview(?:\?.*)?$/, (r) => {
    const path = new URL(r.request().url()).searchParams.get("path") ?? "";
    state.previewRequests.push(decodeURIComponent(path));
    return r.fulfill(
      json({
        type: "text",
        projectName: PROJECT,
        path,
        name: path.split("/").pop() ?? path,
        size: 128,
        mtimeMs: Date.now() - 3_600_000,
        content: `# ${DOC_NAME}\n\n${PREVIEW_MARKER}\n`,
      }),
    );
  });
  await page.route(/\/api\/projects\/proj1\/files(?:\?.*)?$/, (r) =>
    r.fulfill(json({ projectName: PROJECT, path: "", parentPath: null, entries: [] })),
  );
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) => r.fulfill(json({ entries: [] })));
  await page.route(/\/api\/projects\/proj1\/git\/diff(?:\?.*)?$/, (r) =>
    r.fulfill(json({ files: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/git\/branches(?:\?.*)?$/, (r) =>
    r.fulfill(json({ branches: [{ name: "main", current: true, ahead: 0, behind: 0 }] })),
  );
  // wiki：模拟后端 flat slug 校验（含 / → 400 WIKI_SLUG_INVALID）——正文相对 wiki 链接被浏览器
  // 默认解析成 /wiki/docs/... 时即落此分支（修复前会显示「Wiki 页面不存在」）。
  await page.route(/\/api\/projects\/proj1\/wiki(?:\/.*)?(?:\?.*)?$/, (r) => {
    const pathname = new URL(r.request().url()).pathname;
    const m = pathname.match(/\/api\/projects\/proj1\/wiki(?:\/(.*))?$/);
    const rest = decodeURIComponent(m?.[1] ?? "");
    if (rest === "") return r.fulfill(json(WIKI_INDEX));
    if (rest === "search" || rest.endsWith("/search")) {
      return r.fulfill(json({ matches: [], truncated: false }));
    }
    state.pageRequests.push(rest);
    const pageData = WIKI_PAGES[rest];
    if (pageData) return r.fulfill(json(pageData));
    state.badWikiRequests.push(rest);
    return r.fulfill(
      json({ error: { code: "WIKI_SLUG_INVALID", message: "Invalid wiki slug" } }, 400),
    );
  });
  await page.route(/\/api\/mcp(?:\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/installed(?:\?.*)?$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/updates(?:\?.*)?$/, (r) => r.fulfill(json({ updates: [] })));
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
  });
  await page.routeWebSocket(/\/claude-stream(\?|$)/, (ws) => {
    const entry = { ws, closed: false };
    state.sockets.push(entry);
    ws.onClose(() => {
      entry.closed = true;
    });
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* 忽略非 JSON 帧 */
      }
    });
  });
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

async function resetPanelStorage(page) {
  await page.evaluate(() => {
    localStorage.removeItem("workbenchPanelTabs");
    localStorage.removeItem("workbenchPanelActive");
    localStorage.removeItem("workbenchMobileProjectFilesPath");
    localStorage.removeItem("workbenchMobileFocusTab");
    localStorage.removeItem("workbenchLayoutV4");
    localStorage.removeItem("workbenchLastProjectKey");
  });
}

async function gotoFresh(page, url, state) {
  // 清旧 WS 记录：Part 间连续 goto，sendChat 必须等到本次导航后新开的连接（旧连接已关闭）。
  if (state) state.sockets.length = 0;
  await page.goto(`${ORIGIN}/projects/${PROJECT}`);
  await resetPanelStorage(page);
  await page.goto(url);
}

async function sendChat(page, state, text, idSuffix) {
  // 多段用例连续 gotoFresh：旧 socket 已关闭但仍留在数组里，必须等新连接的 open socket。
  const connected = await poll(page, () => state.sockets.some((entry) => !entry.closed), 8000);
  if (!connected) throw new Error("claude-stream socket not connected");
  const sock = state.sockets.findLast((entry) => !entry.closed).ws;
  sock.send(JSON.stringify({ type: "session_init", resume: false }));
  sock.send(
    JSON.stringify({
      type: "assistant",
      uuid: `u-${idSuffix}`,
      message: {
        id: `m-${idSuffix}`,
        role: "assistant",
        content: [{ type: "text", text }],
      },
    }),
  );
  sock.send(JSON.stringify({ type: "result", uuid: `u-${idSuffix}-r`, result: "ok" }));
}

const browser = await chromium.launch();
const pageErrors = [];
try {
  const css = await verifyCssFlushed({
    origin: ORIGIN,
    expectClasses: ["fmeta", "ptabs", "ptab", "tabstrip", "tb"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  // ───────────── Part 1 桌面会话聊天流链接 ─────────────
  console.log("Part 1 桌面会话聊天流相对文件链接 → 中栏 file 标签");
  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
  });
  const dpage = await desktopCtx.newPage();
  const ds = makeState();
  dpage.on("pageerror", (e) => {
    pageErrors.push(`desktop: ${e.message}`);
    console.error("  [pageerror]", e.message);
  });
  await setupMocks(dpage, ds);
  await login(dpage);
  await dpage.goto(`${ORIGIN}/projects/${PROJECT}/session/${SESSION}`);
  await sendChat(dpage, ds, CHAT_TEXT, "desk1");

  const docLink = dpage.locator(`a[href="${DOC_PATH}"]`).first();
  await docLink.waitFor({ timeout: 10000 });
  const extLink = dpage.locator(`a[href="${EXT_URL}"]`).first();
  ok((await extLink.getAttribute("target")) === "_blank", "外链 target=_blank");
  ok(((await extLink.getAttribute("rel")) ?? "").includes("noopener"), "外链 rel 含 noopener");

  // 非文件相对路由：未被 Provider 接管（React click 未 preventDefault）。
  await dpage.evaluate(() => {
    window.__probeOtherPrevented = null;
    window.addEventListener("click", (e) => {
      const a = e.target instanceof Element ? e.target.closest("a") : null;
      if (a?.getAttribute("href") === "other-page") {
        window.__probeOtherPrevented = e.defaultPrevented;
        e.preventDefault(); // 仅测试：拦真实导航，不改判定结果
      }
    });
  });
  await dpage.locator('a[href="other-page"]').first().click();
  const otherPrevented = await dpage.evaluate(() => window.__probeOtherPrevented);
  ok(otherPrevented === false, "非文件相对路由 click 未被接管（defaultPrevented=false）");

  const dTabstrip = dpage.locator(".tabstrip");
  const dFileChip = dTabstrip.locator(".tb", { hasText: DOC_NAME });
  await docLink.click();
  ok(
    await poll(dpage, () => ds.previewRequests.includes(DOC_PATH)),
    "点击 docs/design/design_spec.md → 发出文件预览请求",
  );
  ok(
    await poll(dpage, async () => (await dFileChip.count()) === 1),
    "中栏新增 design_spec.md file 标签",
  );
  const dPane = dpage.locator('[data-role="file-preview-pane"]:visible').first();
  await dPane.waitFor({ timeout: 8000 });
  ok(await dPane.isVisible(), "中栏 file 预览正文可见");

  // 切回会话 tab 再点一次：同目标已开 = 激活幂等（不新增标签）。
  const dSessionChip = dTabstrip.locator(".tb", { hasText: AGENT.displayName });
  await dSessionChip.locator("button").first().click();
  await poll(dpage, () => docLink.isVisible());
  await docLink.click();
  ok(
    await poll(dpage, async () => await dFileChip.evaluate((el) => el.classList.contains("on"))),
    "重复点击后 file 标签激活",
  );
  ok((await dFileChip.count()) === 1, "重复点击不新增 file 标签（仍 1 张）");

  // ───────────── Part 2 桌面 wiki 阅读正文链接分流 ─────────────
  console.log("Part 2 桌面中栏 wiki 阅读正文链接分流");
  const badWikiBefore = ds.badWikiRequests.length;
  await dpage.goto(`${ORIGIN}/projects/${PROJECT}/wiki/index`);
  const dReader = dpage.locator('[data-role="l3-wiki-reader"]:visible').first();
  await dReader.waitFor({ timeout: 10000 });
  ok((await dReader.innerText()).includes(INDEX_MARKER), "index wiki 正文已加载");
  ok(!(await dReader.innerText()).includes("Wiki 页面不存在"), "初始 wiki 页无「不存在」文案");
  const dWikiSpec = dReader.locator(`a[href="${DOC_PATH}"]`).first();
  await dWikiSpec.waitFor({ timeout: 8000 });
  await dWikiSpec.click();
  ok(
    await poll(dpage, async () =>
      dFileChip
        .count()
        .then((n) => n === 1 && dFileChip.evaluate((el) => el.classList.contains("on"))),
    ),
    "wiki 正文 docs 链接 → 中栏 file 标签激活（复用同目标标签）",
  );
  ok(ds.badWikiRequests.length === badWikiBefore, "wiki 正文 docs 链接未发 /wiki/docs/... 请求");
  ok(
    !(await dpage.locator("body").innerText()).includes("Wiki 页面不存在"),
    "wiki 正文 docs 链接点击后不出现「Wiki 页面不存在」",
  );

  // 回 wikiread index 标签，点 guide.md（wiki slug 的 .md 形式）→ 切 wikiread guide 标签。
  const dWikiIndexChip = dTabstrip.locator(".tb", { hasText: "index" });
  ok((await dWikiIndexChip.count()) === 1, "中栏 wikiread index 标签在场");
  await dWikiIndexChip.locator("button").first().click();
  const dReader2 = dpage.locator('[data-role="l3-wiki-reader"]:visible').first();
  await dReader2.waitFor({ timeout: 8000 });
  await dReader2.locator('a[href="guide.md"]').first().click();
  ok(
    await poll(dpage, () => new URL(dpage.url()).pathname === `/projects/${PROJECT}/wiki/guide`),
    "wiki 正文 guide.md → 切到 /projects/proj1/wiki/guide",
  );
  ok(
    await poll(dpage, async () =>
      (await dpage.locator('[data-role="l3-wiki-reader"]:visible').first().innerText()).includes(
        GUIDE_MARKER,
      ),
    ),
    "guide wiki 正文已加载",
  );
  ok(ds.badWikiRequests.length === badWikiBefore, "wiki slug 链接未落 400 请求");

  // 裸 slug guide / ./guide：a 组件 accepts 门控必须接管（旧实现只认带扩展名，裸 slug 不可达）。
  const dWikiGuideChip = dTabstrip.locator(".tb", { hasText: "guide" });
  await dWikiIndexChip.locator("button").first().click();
  await poll(dpage, async () =>
    (await dpage.locator('[data-role="l3-wiki-reader"]:visible').first().innerText()).includes(
      INDEX_MARKER,
    ),
  );
  await dpage
    .locator('[data-role="l3-wiki-reader"]:visible')
    .first()
    .locator('a[href="guide"]')
    .first()
    .click();
  ok(
    await poll(dpage, () => new URL(dpage.url()).pathname === `/projects/${PROJECT}/wiki/guide`),
    "wiki 正文裸 slug guide → 切到 /projects/proj1/wiki/guide",
  );
  ok(
    await poll(dpage, async () =>
      (await dpage.locator('[data-role="l3-wiki-reader"]:visible').first().innerText()).includes(
        GUIDE_MARKER,
      ),
    ),
    "裸 slug guide 正文已加载",
  );
  await dWikiIndexChip.locator("button").first().click();
  await poll(dpage, async () =>
    (await dpage.locator('[data-role="l3-wiki-reader"]:visible').first().innerText()).includes(
      INDEX_MARKER,
    ),
  );
  await dpage
    .locator('[data-role="l3-wiki-reader"]:visible')
    .first()
    .locator('a[href="./guide"]')
    .first()
    .click();
  ok(
    await poll(dpage, () => new URL(dpage.url()).pathname === `/projects/${PROJECT}/wiki/guide`),
    "wiki 正文 ./guide → 切到 /projects/proj1/wiki/guide",
  );
  ok(
    await poll(dpage, async () =>
      (await dpage.locator('[data-role="l3-wiki-reader"]:visible').first().innerText()).includes(
        GUIDE_MARKER,
      ),
    ),
    "./guide 正文已加载",
  );
  ok(
    await poll(dpage, async () => (await dWikiGuideChip.count()) === 1),
    "同一 wiki 目标重复点击不新增 guide 标签（仍 1 张）",
  );
  ok(
    await poll(dpage, () => dWikiGuideChip.evaluate((el) => el.classList.contains("on"))),
    "重复点击后 guide 标签仍激活",
  );
  ok(ds.badWikiRequests.length === badWikiBefore, "裸 slug / ./guide 未发 400 请求");

  // ───────────── 移动上下文 ─────────────
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  const mpage = await mobileCtx.newPage();
  const ms = makeState();
  mpage.on("pageerror", (e) => {
    pageErrors.push(`mobile: ${e.message}`);
    console.error("  [pageerror]", e.message);
  });
  await setupMocks(mpage, ms);
  await login(mpage);

  // ───────────── Part 3 移动项目 scope ─────────────
  console.log("Part 3 移动项目 scope：聊天链接 → 检视面板 file 标签");
  await gotoFresh(mpage, `${ORIGIN}/projects/${PROJECT}/session/${SESSION}`, ms);
  await sendChat(mpage, ms, CHAT_TEXT, "mob1");
  const mDocLink = mpage.locator(`a[href="${DOC_PATH}"]`).first();
  await mDocLink.waitFor({ timeout: 10000 });
  await mDocLink.click();
  ok(
    await poll(
      mpage,
      async () => (await mpage.locator('[data-inspection-panel="open"]').count()) === 1,
    ),
    "检视面板滑入打开",
  );
  const mFileBodyId = `file:${PROJECT}/${DOC_PATH}`;
  const mFileBody = mpage.locator(`[data-panel-tab-body="${mFileBodyId}"]:visible`);
  await mFileBody.waitFor({ timeout: 8000 });
  ok(await mFileBody.isVisible(), "面板 file 标签 body 可见");
  ok(await poll(mpage, () => ms.previewRequests.includes(DOC_PATH)), "面板 file 标签发出预览请求");
  const mFilePtab = mpage.locator(`.ptabs .ptab[aria-label="${DOC_NAME}"]`);
  ok((await mFilePtab.count()) === 1, "ptabs 出现 design_spec.md（1 张）");
  ok((await mFilePtab.getAttribute("aria-selected")) === "true", "file 标签处于激活态");

  await mpage.locator('[data-inspection-panel="open"] [data-nav-bar] button').first().click();
  ok(
    await poll(
      mpage,
      async () => (await mpage.locator('[data-inspection-panel="closed"]').count()) === 1,
    ),
    "面板返回工作台关闭",
  );
  await mpage.waitForTimeout(450);
  await poll(mpage, () => mDocLink.isVisible());
  await mDocLink.click();
  await poll(
    mpage,
    async () => (await mpage.locator('[data-inspection-panel="open"]').count()) === 1,
  );
  await mpage.waitForTimeout(400);
  ok((await mFilePtab.count()) === 1, "重复点击不新增 file 标签（仍 1 张）");
  ok((await mFilePtab.getAttribute("aria-selected")) === "true", "重复点击后 file 标签仍激活");

  // ───────────── Part 4 移动 global scope ─────────────
  console.log("Part 4 移动 global scope：聊天链接 → 全局文件推入页");
  await gotoFresh(mpage, `${ORIGIN}/projects/session/${SESSION}`, ms);
  await sendChat(mpage, ms, CHAT_TEXT, "mob2");
  const gDocLink = mpage.locator(`a[href="${DOC_PATH}"]`).first();
  await gDocLink.waitFor({ timeout: 10000 });
  await gDocLink.click();
  const expectGlobalPath = `/files/file/${PROJECT}/${DOC_PATH}`;
  ok(
    await poll(mpage, () => decodeURIComponent(new URL(mpage.url()).pathname) === expectGlobalPath),
    "URL 落到 /files/file/proj1/docs/design/design_spec.md",
  );
  const gPane = mpage.locator('[data-role="file-preview-pane"]:visible').first();
  await gPane.waitFor({ timeout: 8000 });
  ok(await gPane.isVisible(), "全局文件推入页预览可见");
  const gH1 = (await mpage.locator("h1").first().innerText()).trim();
  ok(gH1 === DOC_NAME, `推入页 h1 文件名 = design_spec.md（实际 ${gH1}）`);

  // ───────────── Part 5 移动面板 wikiread 标签 ─────────────
  console.log("Part 5 移动面板 wikiread 标签正文链接分流");
  await gotoFresh(mpage, `${ORIGIN}/projects/${PROJECT}?tab=wiki`, ms);
  const mPanel = mpage.locator('[data-inspection-panel="open"]');
  await mPanel.waitFor({ timeout: 8000 });
  const mWikiRow = mPanel.locator(".setrow", { hasText: "Index" }).first();
  await mWikiRow.waitFor({ timeout: 8000 });
  await mWikiRow.click();
  const mWikiBodyIndex = mpage.locator('[data-panel-tab-body="wikiread:index"]:visible');
  await mWikiBodyIndex.waitFor({ timeout: 8000 });
  ok(
    await poll(
      mpage,
      async () => (await mWikiBodyIndex.locator('[data-role="l3-wiki-reader"]').count()) > 0,
    ),
    "面板 wikiread:index 标签渲染阅读器",
  );
  const mWikiSpec = mWikiBodyIndex.locator(`a[href="${DOC_PATH}"]`).first();
  await mWikiSpec.waitFor({ timeout: 8000 });
  const badWikiBefore5 = ms.badWikiRequests.length;
  await mWikiSpec.click();
  const mPanelFileBody = mpage.locator(`[data-panel-tab-body="${mFileBodyId}"]:visible`);
  await mPanelFileBody.waitFor({ timeout: 8000 });
  ok(await mPanelFileBody.isVisible(), "面板 wiki docs 链接 → file 标签激活");
  ok(
    (await mpage.locator(`.ptabs .ptab[aria-label="${DOC_NAME}"]`).count()) === 1,
    "面板出现 design_spec.md ptab",
  );
  ok(
    ms.badWikiRequests.length === badWikiBefore5,
    "面板 wiki docs 链接未发 /wiki/docs/... 400 请求",
  );
  ok(!(await mPanel.innerText()).includes("Wiki 页面不存在"), "面板不出现「Wiki 页面不存在」");

  await mpage.locator('.ptabs .ptab[aria-label="Index"]').click();
  const mWikiBodyIndex2 = mpage.locator('[data-panel-tab-body="wikiread:index"]:visible');
  await mWikiBodyIndex2.waitFor({ timeout: 8000 });
  await mWikiBodyIndex2.locator('a[href="guide.md"]').first().click();
  const mWikiBodyGuide = mpage.locator('[data-panel-tab-body="wikiread:guide"]:visible');
  await mWikiBodyGuide.waitFor({ timeout: 8000 });
  ok(
    await poll(mpage, async () => (await mWikiBodyGuide.innerText()).includes(GUIDE_MARKER)),
    "面板 wikiread 标签切到 guide 正文",
  );
  ok(ms.badWikiRequests.length === badWikiBefore5, "面板 wiki slug 链接未发 400 请求");

  // 裸 slug guide / ./guide：面板 wikiread 正文（与桌面同 Provider 契约）也要能切页且不重复建标签。
  const mGuidePtab = mpage.locator('.ptabs .ptab[aria-label="Guide"]');
  await mpage.locator('.ptabs .ptab[aria-label="Index"]').click();
  await mpage.locator('[data-panel-tab-body="wikiread:index"]:visible').waitFor({ timeout: 8000 });
  await mpage
    .locator('[data-panel-tab-body="wikiread:index"]:visible')
    .locator('a[href="guide"]')
    .first()
    .click();
  ok(
    await poll(mpage, async () =>
      (await mpage.locator('[data-panel-tab-body="wikiread:guide"]:visible').innerText()).includes(
        GUIDE_MARKER,
      ),
    ),
    "面板 wikiread 裸 slug guide → guide 正文",
  );
  ok(
    await poll(mpage, async () => (await mGuidePtab.count()) === 1),
    "面板同一 wiki 目标重复点击不新增 Guide ptab（仍 1 张）",
  );
  ok(
    await poll(mpage, async () => (await mGuidePtab.getAttribute("aria-selected")) === "true"),
    "裸 slug 后 Guide ptab 处于激活",
  );
  await mpage.locator('.ptabs .ptab[aria-label="Index"]').click();
  await mpage.locator('[data-panel-tab-body="wikiread:index"]:visible').waitFor({ timeout: 8000 });
  await mpage
    .locator('[data-panel-tab-body="wikiread:index"]:visible')
    .locator('a[href="./guide"]')
    .first()
    .click();
  ok(
    await poll(mpage, async () =>
      (await mpage.locator('[data-panel-tab-body="wikiread:guide"]:visible').innerText()).includes(
        GUIDE_MARKER,
      ),
    ),
    "面板 wikiread ./guide → guide 正文",
  );
  ok(
    await poll(mpage, async () => (await mGuidePtab.count()) === 1),
    "面板 ./guide 复访仍只有 1 张 Guide ptab",
  );
  ok(
    await poll(mpage, async () => (await mGuidePtab.getAttribute("aria-selected")) === "true"),
    "./guide 后 Guide ptab 处于激活",
  );
  ok(ms.badWikiRequests.length === badWikiBefore5, "面板裸 slug / ./guide 未发 400 请求");
  ok(
    !(await mPanel.innerText()).includes("Wiki 页面不存在"),
    "面板裸 slug 后无「Wiki 页面不存在」",
  );

  // ───────────── Part 6 移动 global focus wiki 栏内阅读 ─────────────
  console.log("Part 6 移动 global focus wiki 栏内阅读：file 链接 → /files/file/$");
  await gotoFresh(mpage, `${ORIGIN}/projects/session/${SESSION}`, ms);
  const mWikiTabBtn = mpage.getByRole("button", { name: "Wiki", exact: true });
  await mWikiTabBtn.waitFor({ timeout: 10000 });
  await mWikiTabBtn.click();
  const mWikiTool = mpage.locator('[data-mobile-tool="wiki"]');
  await mWikiTool.waitFor({ timeout: 8000 });
  await mWikiTool.locator(".setrow", { hasText: "Index" }).first().click();
  const mReader = mpage.locator('[data-role="l3-wiki-reader"]:visible').first();
  await mReader.waitFor({ timeout: 8000 });
  ok((await mReader.innerText()).includes(INDEX_MARKER), "global focus 栏内 wiki index 已加载");
  const badWikiBefore6 = ms.badWikiRequests.length;
  await mReader.locator('a[href="guide.md"]').first().click();
  ok(
    await poll(mpage, async () => (await mReader.innerText()).includes(GUIDE_MARKER)),
    "栏内 wiki guide.md → 同栏换页",
  );
  ok(
    new URL(mpage.url()).pathname === `/projects/session/${SESSION}`,
    "栏内换页不改变 URL（仍在 global focus session 页）",
  );
  // guide 正文的 [back](index) 是裸 slug → 同栏回 index；再点裸 slug guide / ./guide 也都要同栏换页。
  await mReader.locator('a[href="index"]').first().click();
  ok(
    await poll(mpage, async () => (await mReader.innerText()).includes(INDEX_MARKER)),
    "栏内 wiki 裸 slug index → 回到 index",
  );
  await mReader.locator('a[href="guide"]').first().click();
  ok(
    await poll(mpage, async () => (await mReader.innerText()).includes(GUIDE_MARKER)),
    "栏内 wiki 裸 slug guide → 同栏换页",
  );
  ok(
    new URL(mpage.url()).pathname === `/projects/session/${SESSION}`,
    "栏内裸 slug 换页不改变 URL",
  );
  await mReader.locator('a[href="index"]').first().click();
  await poll(mpage, async () => (await mReader.innerText()).includes(INDEX_MARKER));
  await mReader.locator('a[href="./guide"]').first().click();
  ok(
    await poll(mpage, async () => (await mReader.innerText()).includes(GUIDE_MARKER)),
    "栏内 wiki ./guide → 同栏换页",
  );
  ok(
    new URL(mpage.url()).pathname === `/projects/session/${SESSION}`,
    "栏内 ./guide 换页不改变 URL",
  );
  await mReader.locator('a[href="index"]').first().click();
  await poll(mpage, async () => (await mReader.innerText()).includes(INDEX_MARKER));
  await mReader.locator('a[href="guide.md"]').first().click();
  await poll(mpage, async () => (await mReader.innerText()).includes(GUIDE_MARKER));
  const mReaderSpec = mReader.locator(`a[href="${DOC_PATH}"]`).first();
  await mReaderSpec.waitFor({ timeout: 8000 });
  await mReaderSpec.click();
  ok(
    await poll(mpage, () => decodeURIComponent(new URL(mpage.url()).pathname) === expectGlobalPath),
    "栏内 wiki docs 链接 → /files/file/proj1/docs/design/design_spec.md",
  );
  const mReaderPane = mpage.locator('[data-role="file-preview-pane"]:visible').first();
  await mReaderPane.waitFor({ timeout: 8000 });
  ok(await mReaderPane.isVisible(), "栏内 docs 链接目标文件预览可见");
  ok(ms.badWikiRequests.length === badWikiBefore6, "栏内 wiki 链接未发 /wiki/docs 400 请求");
  ok(
    pageErrors.length === 0,
    `桌面/移动全程无未捕获 pageerror${pageErrors.length ? `（${pageErrors.join(" | ")}）` : ""}`,
  );

  await mobileCtx.close();
  await desktopCtx.close();
} finally {
  await browser.close();
}

console.log(
  `\n${failCount === 0 ? "✓ PASS" : "✗ FAIL"} (${passCount} passed, ${failCount} failed)`,
);
process.exit(failCount === 0 ? 0 : 1);
