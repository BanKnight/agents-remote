// 探针：/files 移动页滚动容器分支（frontend-notes §39 同族回归守卫）。
// 背景：FilesPanel 曾无条件使用 glisse ScrollArea（bar = 导航行深度），glisse ScrollEdges
// 在 WebKit 把 SVG progressive-blur filter 挂到滚动容器祖先上，吞掉触摸滚动惯性
// （2026-12-02 真机「/files 没有惯性、工作台侧栏文件正常」——桌面 Chromium 不受影响）。
// 断言（390×844）：
//  A. WebKit UA：文件面板滚动容器是原生 div（overflow-y auto/scroll），全链祖先无 filter；
//     且确实可滚（scrollHeight > clientHeight）。
//  B. Chromium UA：走 glisse ScrollArea（.lg-scroll 在场）。
//  C. 两分支内容起点一致：滚动容器 padding-top = 导航行深度（WebKit 回退手动补齐）。
// 只读，不写任何数据。用法：bun scripts/probe-files-scroll-webkit.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

const WEBKIT_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const CHROMIUM_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36";

let allPass = true;
function record(ok, label) {
  if (!ok) allPass = false;
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  return ok;
}

// 根目录 30 个项目目录 → 必然溢出可滚。
const ROOT_ENTRIES = Array.from({ length: 30 }, (_, i) => ({
  name: `demo-project-${String(i).padStart(2, "0")}`,
  path: `demo-project-${String(i).padStart(2, "0")}`,
  type: "directory",
  hidden: false,
  size: null,
}));

async function setup(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ projectNames: [], candidates: [] }),
    }),
  );
  await page.route(/\/api\/root\/files$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectName: "",
        path: "",
        parentPath: null,
        rootPath: "/srv/mock-projects",
        entries: ROOT_ENTRIES,
      }),
    }),
  );
  await page.route(/\/api\/projects\/[^/]+\/files(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ projectName: "", path: "", parentPath: null, entries: [] }),
    }),
  );
}

// 量滚动容器：从首个文件行向上找最近的 overflow-y auto/scroll 元素；并检查其祖先链 filter。
async function readScroller(page) {
  return await page.evaluate(() => {
    // 行原语随批次演进（2026-12 起全局文件根层 = grouped `.setrow`；`.frow`/`.gfrow`
    // 保留兼容旧结构）。
    const row =
      document.querySelector('[data-mobile-tool="files"] .setrow') ??
      document.querySelector(".setrow") ??
      document.querySelector(".frow") ??
      document.querySelector(".gfrow");
    if (!row) return { error: "no file row" };
    let el = row.parentElement;
    let scroller = null;
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll") {
        scroller = el;
        break;
      }
      el = el.parentElement;
    }
    if (!scroller) return { error: "no scroll container" };
    const filters = [];
    for (let p = scroller; p && p !== document.body; p = p.parentElement) {
      const f = getComputedStyle(p).filter;
      if (f && f !== "none") filters.push(`${p.className || p.tagName}: ${f}`);
    }
    const cs = getComputedStyle(scroller);
    return {
      hasLgScroll: document.querySelector(".lg-scroll") != null,
      overflowY: cs.overflowY,
      paddingTop: cs.paddingTop,
      scrollable: scroller.scrollHeight > scroller.clientHeight + 40,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      filters,
    };
  });
}

async function loginAndOpen(browser, userAgent) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    userAgent,
  });
  const page = await ctx.newPage();
  await setup(page);
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
  await page.goto(`${WEB_ORIGIN}/files`);
  await page.waitForSelector(".setrow, .gfrow, .frow", { timeout: 8000 });
  await page.waitForTimeout(600);
  return { ctx, page };
}

async function run() {
  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    console.log("\n===== A. WebKit UA：原生滚动回退（惯性前提）=====");
    const a = await loginAndOpen(browser, WEBKIT_UA);
    const wa = await readScroller(a.page);
    record(
      !wa.error && wa.hasLgScroll === false,
      `无 glisse .lg-scroll（原生回退）${wa.error ?? ""}`,
    );
    record(
      wa.filters?.length === 0,
      `滚动容器祖先链无 filter（filters=${JSON.stringify(wa.filters)}）`,
    );
    record(wa.scrollable === true, `容器可滚（${wa.scrollHeight} > ${wa.clientHeight}）`);
    record(
      wa.paddingTop === "52px",
      `padding-top = 导航行深 52px（实际 ${wa.paddingTop}，内容起点在行底；2026-12-10 由 44 上调）`,
    );

    console.log("\n===== B. Chromium UA：glisse ScrollArea 保留 =====");
    const b = await loginAndOpen(browser, CHROMIUM_UA);
    const wb = await readScroller(b.page);
    record(!wb.error && wb.hasLgScroll === true, `glisse .lg-scroll 在场${wb.error ?? ""}`);
    record(wb.scrollable === true, `容器可滚（${wb.scrollHeight} > ${wb.clientHeight}）`);

    await a.ctx.close();
    await b.ctx.close();
  } finally {
    await browser.close();
  }
  console.log(`\n${allPass ? "ALL PASS" : "FAIL"}`);
  process.exit(allPass ? 0 : 1);
}

await run();
