// 探针：移动端文件树 cwd 记忆（后台重开停留）+ 路径不存在回退。
// 断言（zh-CN locale，iPhone 12 Pro 390×844，全新 context 无 SW）：
//  1. 项目 Files tab 逐级进入 A→B→C→D，breadcrumb 停在 D。
//  2. reload 后仍停在 D（localStorage 记忆——本任务核心）。
//  3. 切「总览」tab 再切回「文件」仍停在 D（跨 tab 保活）。
//  4. 切项目（proj2）Files tab 回根（按项目 key 隔离，不串项目）。
//  5. 回 proj1 Files tab 仍停在 D（记忆按 key 分组）。
//  6. 记忆路径不存在（mock 该目录 404）reload 后回退根目录（边界处理）。
// 密码自读不打印。用法：bun scripts/probe-files-cwd-memory.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

let allPass = true;
function record(ok, label) {
  if (!ok) allPass = false;
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  return ok;
}

// 目录树 mock：proj1 = A/B/C/D 链，proj2 = X/y。deletedPath 非空时该路径返回 404。
function buildTreeMocks({ deletedPath = null } = {}) {
  // parentPath 语义对齐服务端 parentProjectPath（v1.6 真机反馈③探针化）：项目根 = null；
  // 一级子目录 = ""（空串，回项目根）；更深层 = 父相对路径。此前 mock 一律 null 会掩盖
  // FilesPanel「..」行的空串父路径链路。
  const parentOf = (p) => {
    if (p === "") return null;
    return p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
  };
  const proj1 = (p) => {
    const entries =
      p === ""
        ? [
            { name: "A", path: "A", type: "directory" },
            { name: "file1.ts", path: "file1.ts", type: "file" },
          ]
        : p === "A"
          ? [{ name: "B", path: "A/B", type: "directory" }]
          : p === "A/B"
            ? [{ name: "C", path: "A/B/C", type: "directory" }]
            : p === "A/B/C"
              ? [{ name: "D", path: "A/B/C/D", type: "directory" }]
              : p === "A/B/C/D"
                ? [{ name: "deep.ts", path: "A/B/C/D/deep.ts", type: "file" }]
                : [];
    return {
      projectName: "proj1",
      path: p,
      parentPath: parentOf(p),
      entries,
    };
  };
  const proj2 = (p) => {
    const entries =
      p === ""
        ? [
            { name: "X", path: "X", type: "directory" },
            { name: "y.ts", path: "y.ts", type: "file" },
          ]
        : p === "X"
          ? [{ name: "z.ts", path: "X/z.ts", type: "file" }]
          : [];
    return {
      projectName: "proj2",
      path: p,
      parentPath: parentOf(p),
      entries,
    };
  };
  return (url) => {
    const m = url.pathname.match(/^\/api\/projects\/([^/]+)\/files$/);
    if (!m) return null;
    const project = decodeURIComponent(m[1]);
    const p = url.searchParams.get("path") ?? "";
    if (deletedPath !== null && p === deletedPath) {
      return { status: 404, body: null };
    }
    const data = project === "proj1" ? proj1(p) : project === "proj2" ? proj2(p) : null;
    if (!data) return { status: 404, body: null };
    return { status: 200, body: data };
  };
}

async function setup(page) {
  const state = { deletedPath: null };
  // 登录走真实后端（43012 → api 43011，密码自读）。仅 mock 项目数据：
  // 1) /api/overview 提供 proj1/proj2 两个假项目（隔离断言用）；2) 文件树目录 mock。
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ projectNames: ["proj1", "proj2"], candidates: [] }),
    }),
  );
  // 项目文件列表（目录树），按 path query 返回；404 flag 由 state.deletedPath 控制。
  await page.route(/\/api\/projects\/[^/]+\/files(?:\?.*)?$/, (r) => {
    const handler = buildTreeMocks({ deletedPath: state.deletedPath });
    const hit = handler(new URL(r.request().url()));
    if (!hit) return r.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    return r.fulfill({
      status: hit.status,
      contentType: "application/json",
      body: hit.status === 200 ? JSON.stringify(hit.body) : JSON.stringify({}),
    });
  });
  // 根 listing mock（v1.6 真机反馈②根名真实化）：rootPath 带真实 basename 数据源，Part 7
  // 断言 crumb 根名 = basename「mock-projects」（不拦则 /files 走真实 PROJECTS_ROOT 列表）。
  await page.route(/\/api\/root\/files$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectName: "",
        path: "",
        parentPath: null,
        rootPath: "/srv/mock-projects",
        entries: [{ name: "proj1", path: "proj1", type: "directory", hidden: false, size: null }],
      }),
    }),
  );
  return state;
}

// 读当前路径：header .crumb chip = 根段 + segment buttons（无 svg；搜索按钮 aria-label=搜索
// 且含 svg，排除）。last = 最后一个 segment；根目录 = 无段（v1.6 起根态渲染 <b>{rootLabel}</b>
// —— 根名文字不是路径段，segments 为空即回根）。
async function readPath(page) {
  return await page.evaluate(() => {
    const crumb = document.querySelector(".crumb");
    if (!crumb) return { last: null, segments: [], hasCrumb: false };
    // 03o crumb 形态：段 buttons 在前、当前段 <b> 收尾；根段 = .cico 项目图标（含 svg，排除）。
    const segments = Array.from(crumb.querySelectorAll("button"))
      .filter((b) => !b.querySelector("svg"))
      .map((b) => (b.textContent ?? "").trim())
      .filter((s) => s.length > 0);
    const current = crumb.querySelector("b")?.textContent?.trim() ?? null;
    return {
      last: segments.length > 0 ? (current ?? segments[segments.length - 1]) : null,
      segments,
      hasCrumb: true,
    };
  });
}

async function waitLast(page, expected) {
  await page
    .waitForFunction(
      (exp) => {
        const crumb = document.querySelector(".crumb");
        if (!crumb) return exp === null;
        // 与 readPath 同款：无段按钮 = 根态（根态 <b> 是根名文字，不是路径段）。
        const hasSegments =
          Array.from(crumb.querySelectorAll("button")).filter((b) => !b.querySelector("svg"))
            .length > 0;
        const last = hasSegments ? (crumb.querySelector("b")?.textContent?.trim() ?? null) : null;
        return last === exp;
      },
      expected,
      { timeout: 8000 },
    )
    .catch(() => {});
}

// 进入项目 Files 视图并逐级点击目录链。入口 = row2 检视面板 ticon（v1.4 批2 IA：
// 文件树收进 InspectionPanel，默认 files 标签激活）。
async function openProjectFiles(page, projectName) {
  await page.goto(`${WEB_ORIGIN}/projects/${projectName}`);
  // v1.5 批 2 IA 换代适配（2026-10-07 批 10 顺手修）：project scope 无 <nav> tabbar
  //（会话现场全屏）→ 就绪标志改等行1 导航条返回钮（2026-12-15：`.nav/.back` v1 原语
  // 退役 → `[data-nav-bar]` 契约，back = 条内第一个 button）。
  await page.waitForSelector("[data-nav-bar] button", { timeout: 8000 });
  await page
    .locator('button[aria-label="检视面板"], button[aria-label="Inspection panel"]')
    .first()
    .click({ timeout: 8000 });
  await page.waitForSelector('[data-inspection-panel="open"] [data-mobile-tool="files"]', {
    timeout: 8000,
  });
  await page.waitForTimeout(500);
}

// 刷新后面板 open 是内存态（不持久化）→ 重开面板（row2 ticon）。
async function reopenPanel(page) {
  await page
    .locator('button[aria-label="检视面板"], button[aria-label="Inspection panel"]')
    .first()
    .click({ timeout: 8000 });
  await page.waitForSelector('[data-inspection-panel="open"] [data-mobile-tool="files"]', {
    timeout: 8000,
  });
  await page.waitForTimeout(400);
}

/** 行定位（2026-12-05 列表单源：行 = .setrow、行名 = .tt；:visible 避隐藏壳残留）。 */
const visibleRow = (page, name) =>
  page
    .locator(".setrow:visible")
    .filter({ has: page.locator(".tt", { hasText: name }) })
    .first();

// 点击目录行进入下一级（移动文件工具面板 [data-mobile-tool="files"] 内行）。
// 2026-12-05 列表单源：.frow/.p.dir 退役 → 行 = .setrow、目录名 = .tt（file-tree-rows.tsx）。
async function enterDir(page, dirName) {
  await page
    .locator('[data-mobile-tool="files"] .setrow')
    .filter({ has: page.locator(".tt", { hasText: dirName }) })
    .first()
    .click({ timeout: 4000 });
  await page.waitForTimeout(450);
}

async function run() {
  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    });
    const page = await ctx.newPage();
    const state = await setup(page);
    await page.goto(`${WEB_ORIGIN}/`);
    await page.waitForSelector('input[type="password"]', { timeout: 15000 });
    await page.getByLabel("访问密码").fill(await readAppPassword());
    await page.getByRole("button", { name: "登录" }).click();
    await page.waitForTimeout(700);

    console.log("\n===== 1. 项目 Files tab 逐级进入 A→B→C→D =====");
    await openProjectFiles(page, "proj1");
    await enterDir(page, "A");
    await waitLast(page, "A");
    await enterDir(page, "B");
    await waitLast(page, "B");
    await enterDir(page, "C");
    await waitLast(page, "C");
    await enterDir(page, "D");
    await waitLast(page, "D");
    record((await readPath(page)).last === "D", "文件树停在 D（breadcrumb 最后段 = D）");

    console.log("\n===== 1b. 工具 chip 搜索展开同构（v1.6 真机反馈④）=====");
    // 展开态 = CollapsibleSearchRow 单源：.app-search 全宽 + .obtn.srch ✕（与全局文件/插件页
    // 同构，非旧 .wsearch chip 内嵌）。
    await page
      .locator('[data-inspection-panel="open"] button[aria-label="搜索文件"]')
      .first()
      .click({ timeout: 4000 });
    await page.waitForTimeout(300);
    const searchForm = await page.evaluate(() => {
      const panel = document.querySelector('[data-inspection-panel="open"]');
      return {
        psearch: panel?.querySelector(".app-search") != null,
        wsearch: panel?.querySelector(".wsearch") != null,
        close: panel?.querySelector('button[aria-label="关闭搜索"]') != null,
      };
    });
    record(
      searchForm.psearch && !searchForm.wsearch && searchForm.close,
      `工具 chip 搜索展开 = .app-search + ✕ 单源（wsearch=${searchForm.wsearch}）`,
    );
    // 输入过滤词生效（FilesToolTab searchQuery 透传链）后关闭回 crumb。
    await page.locator('[data-inspection-panel="open"] .app-search input').fill("file1");
    await page.waitForTimeout(300);
    await page.locator('[data-inspection-panel="open"] button[aria-label="关闭搜索"]').click();
    await page.waitForTimeout(300);
    record(
      (await page.evaluate(
        () =>
          document.querySelector('[data-inspection-panel="open"]')?.querySelector(".crumb") != null,
      )) === true,
      "关闭搜索 → 回 crumb 地址栏（清词收起）",
    );

    console.log("\n===== 2. reload 后仍停在 D（localStorage 记忆）=====");
    await page.reload();
    await reopenPanel(page);
    await waitLast(page, "D");
    record((await readPath(page)).last === "D", "reload 后仍停在 D（记忆核心断言）");

    console.log("\n===== 3. 关面板（‹ 工作台）再开 仍停在 D =====");
    // 面板开关语义（v1.4 批2）：‹ 工作台 关面板（零销毁）；row2 ticon 重开，cwd 记忆保留。
    await page
      .locator('[data-inspection-panel="open"] [data-nav-bar] button')
      .first()
      .click({ timeout: 4000 });
    await page.waitForSelector('[data-inspection-panel="closed"]', {
      state: "attached",
      timeout: 4000,
    });
    await reopenPanel(page);
    await waitLast(page, "D");
    record((await readPath(page)).last === "D", "面板开关保活（关→开仍 D）");

    console.log("\n===== 4. 切项目 proj2：Files tab 回根（按项目隔离）=====");
    await openProjectFiles(page, "proj2");
    await waitLast(page, null);
    const p2 = await readPath(page);
    record(p2.last === null, `proj2 Files 回根（last=${p2.last ?? "null"}，不串 proj1 的 D）`);

    console.log("\n===== 5. 回 proj1 Files tab 仍停在 D（记忆按 key 分组）=====");
    await openProjectFiles(page, "proj1");
    await waitLast(page, "D");
    record((await readPath(page)).last === "D", "回 proj1 仍停在 D（按项目 key 分组）");

    console.log("\n===== 6. 记忆路径不存在（mock 404）→ 回退根目录 =====");
    // 当前 proj1 记忆在 D；让 D 变 404 模拟目录被删，reload 后应回退根。
    state.deletedPath = "A/B/C/D";
    await page.reload();
    await reopenPanel(page);
    await waitLast(page, null);
    const pAfter404 = await readPath(page);
    record(pAfter404.last === null, `路径不存在回退根（last=${pAfter404.last ?? "null"}）`);
    // 回退后 cwd 记忆应已清空（下次重开也在根，不会再撞 404）。
    await page.reload();
    await reopenPanel(page);
    await waitLast(page, null);
    record((await readPath(page)).last === null, "回退后记忆已清空（二次 reload 仍在根）");

    console.log("\n===== 7. 全局文件页：根名真实化 + 「..」同构（v1.6 真机反馈②③）=====");
    await page.goto(`${WEB_ORIGIN}/files`);
    // 页面上存在隐藏的 crumb 实例（桌面/移动双壳残留）→ 取可见的（:visible 过滤）。
    await page.locator(".crumb:visible").first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(500);
    // ② 根名 = rootPath basename（mock rootPath=/srv/mock-projects → 「mock-projects」，
    //    不再是 i18n 硬编码「服务器根」/「agents-remote」）——rootDisplayName 端到端断言。
    const rootName = await page.evaluate(() => {
      const crumb = [...document.querySelectorAll(".crumb")].find((n) => n.getClientRects().length);
      return crumb?.querySelector("b")?.textContent?.trim() ?? null;
    });
    record(
      rootName === "mock-projects",
      `根态 crumb 根名 = rootPath basename「mock-projects」（实际 ${rootName ?? "null"}）`,
    );
    // 2026-12-05 列表单源：根层项目行 = .setrow + .tt（.gfrow 已退役）；点击进项目根。
    await visibleRow(page, "proj1").click({ timeout: 4000 });
    await waitLast(page, "proj1");
    // ③ 项目根（path=""）无「..」行——「服务器根/项目根无『..』」规则两端一致。
    // 「..」行 = ParentDirRow（.setrow 内 .tt 文本恰为「..」）。
    const countDotdot = () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll(".setrow")].filter(
            (el) => el.querySelector(".tt")?.textContent?.trim() === "..",
          ).length,
      );
    const dotdotAtRoot = await countDotdot();
    record(dotdotAtRoot === 0, `项目根无「..」行（实际 ${dotdotAtRoot}）`);
    // 进一级子目录 A：真实服务端 parentPath=""（空串）→「..」必须在场（空串 truthy 判定
    // 会吞行的回归防线，parentOf mock 已对齐真实语义）。
    await visibleRow(page, "A").first().click({ timeout: 4000 });
    await waitLast(page, "A");
    const dotdotInA = await countDotdot();
    record(dotdotInA >= 1, `一级子目录「..」在场（空串 parentPath 链路，实际 ${dotdotInA}）`);
    // 点「..」回项目根（parentPath="" → goToPath("")）。
    await visibleRow(page, "..").first().click({ timeout: 4000 });
    await waitLast(page, "proj1");
    const dotdotAfterBack = await countDotdot();
    record(dotdotAfterBack === 0, "「..」点击回项目根（行消失）");
  } finally {
    await browser.close();
  }
}

(async () => {
  await run();
  console.log(`\n总计: ${allPass ? "ALL PASS" : "有 FAIL"}`);
  process.exit(allPass ? 0 : 1);
})();
