// 桌面左栏项目列表布局探针（2026-10-16 项目过多挤压会话区批）：项目列表段
// max-h-[40%] + overflow-y-auto。DOM 几何硬数据断言：
//   Part 1（40 项目）：wrapper scrollHeight > clientHeight（可滚）；wrapper 高 ≤ 栏高
//     40%（上限生效）；#side-instance-panel 高 ≥ 8 行会话（会话区可操作保底）。
//   Part 2（3 项目）：scrollHeight ≤ clientHeight（项目少时无内部滚动，与现状零差异）。
//
// mock 数据（不污染真环境）；密码自读不打印。用法：bun scripts/probe-side-projects-scroll.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";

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

// 项目列表 wrapper = 首个 button.srow2 的最近 overflow-y-auto 祖先。
// 2026-12-07 反馈⑤：行列表外包了 CollapsibleRows（grid 展开动画层），行不再是滚动器
// 直接子元素——按「直接子含 button.srow2」会落到内层 auto 高内容 div（1440），量错元素。
async function measure(page) {
  return page.evaluate(() => {
    const nav = document.querySelector("nav.side");
    if (!nav) return null;
    const firstRow = nav.querySelector("button.srow2");
    let wrapper = firstRow?.parentElement ?? null;
    while (wrapper && wrapper !== nav && !/auto|scroll/.test(getComputedStyle(wrapper).overflowY)) {
      wrapper = wrapper.parentElement;
    }
    if (wrapper === nav) wrapper = null;
    const panel = document.querySelector("#side-instance-panel");
    if (!wrapper || !panel) return null;
    const navRect = nav.getBoundingClientRect();
    // 2026-12-02 滚动条结构修正：滚动器出血贴栏缘（overlay 滚动条贴 border）+ padding
    // 补偿（行缩进逐像素不变）。wrapper 右缘 = nav padding-box 右缘（= rect.right - 1px
    // border）；首个 srow2 行盒左缘 = border(1) + side-pad-x(10) 不变。
    const wrapRect = wrapper.getBoundingClientRect();
    const row = wrapper.querySelector("button.srow2");
    return {
      navH: nav.clientHeight,
      wScroll: wrapper.scrollHeight,
      wClient: wrapper.clientHeight,
      wScrollable: wrapper.scrollHeight > wrapper.clientHeight,
      panelH: panel.clientHeight,
      bleedRightDelta: wrapRect.right - (navRect.right - 1),
      rowLeftDelta: row ? row.getBoundingClientRect().left - navRect.left : null,
      panelBleedRightDelta: panel.getBoundingClientRect().right - (navRect.right - 1),
    };
  });
}

async function runScenario(browser, projectCount) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  const names = Array.from(
    { length: projectCount },
    (_, i) => `probe-proj-${String(i).padStart(2, "0")}`,
  );
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: names,
        candidates: [],
      }),
    ),
  );
  await page.route(/\/api\/projects\/[^/]+\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
  await page.goto(`${WEB_ORIGIN}/projects/${names[0]}`);
  await page.waitForSelector("nav.side", { timeout: 10000 });
  await page.waitForSelector("#side-instance-panel", { timeout: 10000 });
  await page.waitForTimeout(400);
  const m = await measure(page);
  await ctx.close();
  return m;
}

// ChatOverview 滚动器量度：跨语境组件——桌面在 `.side` 内（出血 10 + 补偿 10+12 = 22），
// 移动 /projects?mode=chat（MobileChatOverview）无 .side 语境（fallback 0px → margin 0 /
// padding 12 = 原 p-3）。design review P1 实测漏网点，此处补回归断言。
async function measureChat(page) {
  return page.evaluate(() => {
    const scroller = [...document.querySelectorAll("div")].find(
      (el) =>
        typeof el.className === "string" &&
        el.className.includes("px-[calc(") &&
        el.className.includes("overflow-y-auto"),
    );
    if (!scroller) return null;
    const cs = getComputedStyle(scroller);
    const r = scroller.getBoundingClientRect();
    const nav = document.querySelector("nav.side");
    return {
      padLeft: Math.round(parseFloat(cs.paddingLeft)),
      padRight: Math.round(parseFloat(cs.paddingRight)),
      marginLeft: Math.round(parseFloat(cs.marginLeft)),
      // 桌面 = 贴 .side padding-box 右缘；移动 = 视口右缘（滚动容器通铺屏幕）。
      rightDelta: nav ? r.right - (nav.getBoundingClientRect().right - 1) : r.right - innerWidth,
      hasSide: !!nav,
    };
  });
}

async function openChat(browser, { viewport, mobile }) {
  const ctx = await browser.newContext({
    viewport,
    locale: "zh-CN",
    ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
  });
  const page = await ctx.newPage();
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [], candidates: [] })),
  );
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
  await page.goto(`${WEB_ORIGIN}/projects?mode=chat`);
  await page.waitForTimeout(800);
  const m = await measureChat(page);
  await ctx.close();
  return m;
}

(async () => {
  const browser = await chromium.launch();

  // ── Part 1: 40 项目 = 上限滚动 + 会话区保底 ──
  console.log("Part 1: 40 项目 → 项目列表内部滚动 + 会话区保底");
  const many = await runScenario(browser, 40);
  ok(!!many, "几何量度取得");
  if (many) {
    ok(
      many.wScrollable,
      `项目列表可滚（scrollHeight ${many.wScroll} > clientHeight ${many.wClient}）`,
    );
    ok(
      many.wClient <= many.navH * 0.4 + 1,
      `项目列表高 ≤ 栏高 40%（${many.wClient}px ≤ ${Math.floor(many.navH * 0.4)}px）`,
    );
    // 会话区保底用绝对地板（8 行会话 ≈ 可操作）而非栏高百分比——栏内 chrome 区
    //（组头/dsep/seg4/footnav ≈180px）不随栏高缩放，百分比阈值会误伤。
    ok(many.panelH >= 8 * 34, `会话区高 ≥ 8 行会话（${many.panelH}px ≥ 272px）`);
    // 2026-12-02 滚动条结构修正：滚动器出血贴栏缘 + 行缩进不变。
    ok(
      Math.abs(many.bleedRightDelta) < 0.5,
      `项目列表滚动器右缘贴栏缘（|Δ| ${Math.abs(many.bleedRightDelta).toFixed(2)}px < 0.5）`,
    );
    ok(
      many.rowLeftDelta !== null && Math.abs(many.rowLeftDelta - 10) < 0.5,
      `首行缩进不变（行盒 left − nav left = ${many.rowLeftDelta?.toFixed(2)} ≈ 10 = side-pad-x；.side 无左边框）`,
    );
    ok(
      Math.abs(many.panelBleedRightDelta) < 0.3,
      `实例区滚动器右缘贴栏缘（|Δ| 实测 ${many.panelBleedRightDelta.toFixed(2)}px < 0.3px）`,
    );
  }

  // ── Part 2: ChatOverview 跨语境（桌面侧栏贴缘 / 移动 fallback 原 p-3 行为）──
  console.log("Part 2: ChatOverview 跨语境 padding/margin");
  const chat = await openChat(browser, { viewport: { width: 1440, height: 900 }, mobile: false });
  ok(!!chat, "桌面 ChatOverview 滚动器取得");
  if (chat) {
    ok(chat.hasSide, "桌面 ChatOverview 在 nav.side 内");
    ok(
      chat.padLeft === 22 && chat.padRight === 22,
      `桌面 ChatOverview 横向 padding = 10+12 = 22（got ${chat.padLeft}/${chat.padRight}）`,
    );
    ok(
      chat.marginLeft === -10,
      `桌面 ChatOverview 出血 margin-left = -10（got ${chat.marginLeft}）`,
    );
    ok(
      Math.abs(chat.rightDelta) < 0.5,
      `桌面 ChatOverview 滚动器右缘贴栏缘（|Δ| ${Math.abs(chat.rightDelta).toFixed(2)}px）`,
    );
  }
  const chatM = await openChat(browser, { viewport: { width: 390, height: 844 }, mobile: true });
  ok(!!chatM, "移动 ChatOverview 滚动器取得");
  if (chatM) {
    ok(!chatM.hasSide, "移动 ChatOverview 无 nav.side（--side-pad-x 未定义语境）");
    ok(
      chatM.padLeft === 12 && chatM.padRight === 12,
      `移动 ChatOverview padding 回退原 p-3 = 12（got ${chatM.padLeft}/${chatM.padRight}；design review P1 fallback 契约）`,
    );
    ok(
      chatM.marginLeft === 0,
      `移动 ChatOverview margin 0（got ${chatM.marginLeft}；IACVT 归 0 = 正确回退）`,
    );
    ok(
      Math.abs(chatM.rightDelta) < 0.5,
      `移动 ChatOverview 滚动器右缘贴屏幕缘（|Δ| ${Math.abs(chatM.rightDelta).toFixed(2)}px）`,
    );
  }

  // ── Part 3: 3 项目 = 无内部滚动 ──
  console.log("Part 3: 3 项目 → 与现状零差异（无内部滚动）");
  const few = await runScenario(browser, 3);
  ok(!!few, "几何量度取得");
  if (few) {
    ok(
      !few.wScrollable,
      `项目列表不滚（scrollHeight ${few.wScroll} ≤ clientHeight ${few.wClient}）`,
    );
    ok(few.panelH >= 8 * 34, `会话区高 ≥ 8 行会话（${few.panelH}px）`);
  }

  await browser.close();
  console.log(
    `\n${failCount === 0 ? "ALL PASS" : "SOME FAILED"}: ${passCount} pass / ${failCount} fail`,
  );
  process.exit(failCount === 0 ? 0 : 1);
})();
