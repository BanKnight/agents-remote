// 探针：[项目] Tab 两列表折叠（完全折叠）+ 记忆（2026-11-05 拍板收起记忆；2026-12-02
// 用户确认「折叠是完全折叠」——折叠态整卡收起、一行不留，不再有预览 3 行）。
// fixture 走 page.route 拦 /api/overview（5 项目 / 7 会话，updatedAt 错开），不动服务器数据。
// 断言：
//  1. 默认态：两段完全折叠（CollapsibleRows 外套高度 0）+ 段标题行蓝色 chevron 在场
//     （aria-expanded=false）；原底部「查看全部 ›」文字按钮绝迹
//  2. 点 chevron 展开活动 → 整卡高度 > 0；reload → 仍展开（localStorage 记忆）
//  3. 项目同理；reload → 仍展开
//  4. 双收起 → 两卡高度 0；reload → 仍收起（收起态同样记忆）；aria-label 回「查看全部」
// 密码自读不打印。用法：bun scripts/probe-projects-home-collapse.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";

const results = [];
function check(name, cond, detail = "") {
  results.push(Boolean(cond));
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// 5 项目（proj-a..e，localeCompare 序）+ 7 会话（s-a..s-g 分属各项目；数组序 = 活动列表 rank 序）。
const CANDIDATES = [
  {
    sessionId: "s-a",
    projectName: "proj-a",
    displayName: "s-a",
    status: "idle",
    type: "agent",
    updatedAt: "2026-11-04T10:00:00Z",
    createdAt: "2026-11-01T10:00:00Z",
  },
  {
    sessionId: "s-b",
    projectName: "proj-b",
    displayName: "s-b",
    status: "idle",
    type: "agent",
    updatedAt: "2026-11-04T09:00:00Z",
    createdAt: "2026-11-01T09:00:00Z",
  },
  {
    sessionId: "s-c",
    projectName: "proj-c",
    displayName: "s-c",
    status: "idle",
    type: "agent",
    updatedAt: "2026-11-04T08:00:00Z",
    createdAt: "2026-11-01T08:00:00Z",
  },
  {
    sessionId: "s-d",
    projectName: "proj-d",
    displayName: "s-d",
    status: "idle",
    type: "agent",
    updatedAt: "2026-11-04T07:00:00Z",
    createdAt: "2026-11-01T07:00:00Z",
  },
  {
    sessionId: "s-e",
    projectName: "proj-e",
    displayName: "s-e",
    status: "idle",
    type: "agent",
    updatedAt: "2026-11-04T06:00:00Z",
    createdAt: "2026-11-01T06:00:00Z",
  },
  {
    sessionId: "s-f",
    projectName: "proj-a",
    displayName: "s-f",
    status: "idle",
    type: "terminal",
    updatedAt: "2026-11-04T05:00:00Z",
  },
  {
    sessionId: "s-g",
    projectName: "proj-b",
    displayName: "s-g",
    status: "idle",
    type: "terminal",
    updatedAt: "2026-11-04T04:00:00Z",
  },
];

async function newPage(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await page.route("**/api/overview", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: ["proj-a", "proj-b", "proj-c", "proj-d", "proj-e"],
        candidates: CANDIDATES,
      }),
    }),
  );
  await page.route("**/api/overview/subtitles", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ subtitles: {} }),
    }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("lang", "zh");
    // mock WS（page.route 拦不了 WebSocket）：session-shells WS 首帧全量快照会
    // setQueryData(["overview"]) 用真实会话覆盖 route fixture（use-session-shells.ts
    // applyShellsFrame——实测间歇性「candidates 真实 + projectNames fixture」混合态）。
    // 假开 socket 吞掉 onmessage 赋值让推送通道静默，fixture 恒生效；WS 断流由
    // overview 10s 轮询兜底（也被 route 拦），无自愈副作用。
    class FakeWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor() {
        this.readyState = 1;
      }
      send() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() {
        return true;
      }
    }
    for (const prop of ["onopen", "onmessage", "onclose", "onerror"]) {
      Object.defineProperty(FakeWebSocket.prototype, prop, {
        get() {
          return null;
        },
        set() {},
      });
    }
    window.WebSocket = FakeWebSocket;
  });
  await page.goto(`${WEB_ORIGIN}/`);
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1200);
  return page;
}

async function goProjects(page) {
  await page.goto(`${WEB_ORIGIN}/projects`);
  await page
    .locator("button[data-list-collapse]")
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
}

/** 折叠容器高度 + 折叠钮状态（DOM 序：0/1 = 活动卡外套/活动行，2 = 项目卡）。 */
async function collapseState(page) {
  return page.evaluate(() => {
    const wraps = [...document.querySelectorAll("[data-collapsible-rows]")].map((el) =>
      Math.round(el.getBoundingClientRect().height),
    );
    const btns = [...document.querySelectorAll("button[data-list-collapse]")];
    return {
      wraps,
      expanded: btns.map((b) => b.getAttribute("aria-expanded")),
      texts: btns.map((b) => b.textContent.trim()),
    };
  });
}

const browser = await chromium.launch();
try {
  const page = await newPage(browser);
  await goProjects(page);

  // 1. 默认态：完全折叠（一行不留）
  let c = await collapseState(page);
  check(
    "1a 默认两段完全折叠（整卡高度 0，一行不留）",
    c.wraps.length === 3 && c.wraps[0] === 0 && c.wraps[2] === 0,
    `wraps=${JSON.stringify(c.wraps)}`,
  );
  check(
    "1b 折叠钮在场且 aria-expanded=false",
    c.expanded.length === 2 && c.expanded.every((v) => v === "false"),
    `expanded=${JSON.stringify(c.expanded)}`,
  );
  check(
    "1c 折叠行可访问名 = 段标题文字（整行 DisclosureGroup）",
    c.texts[0] === "全局活动" && c.texts[1] === "项目",
    `texts=${JSON.stringify(c.texts)}`,
  );
  check(
    "1d 原底部「查看全部 ›」文字按钮绝迹",
    (await page.getByText("查看全部活动 ›").count()) === 0 &&
      (await page.getByText("查看全部项目 ›").count()) === 0,
  );

  // 2. 活动展开（点击标题行**左侧文字区** = 整行命中，2026-12-02 真机反馈②）+ reload 记忆
  await page
    .locator("button[data-list-collapse]")
    .nth(0)
    .click({ position: { x: 24, y: 10 } });
  await page.waitForFunction(
    () => document.querySelector("[data-collapsible-rows]")?.getBoundingClientRect().height > 0,
    { timeout: 5000 },
  );
  c = await collapseState(page);
  check("2a 活动展开后整卡可见（高度 > 0）", c.wraps[0] > 0, `h=${c.wraps[0]}`);
  check(
    "2b 活动全部行已渲染（s-d / s-g 在 DOM）",
    (await page.getByText("s-d", { exact: true }).count()) === 1 &&
      (await page.getByText("s-g", { exact: true }).count()) === 1,
  );
  await page.reload();
  await page
    .locator("button[data-list-collapse]")
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForFunction(
    () => document.querySelector("[data-collapsible-rows]")?.getBoundingClientRect().height > 0,
    { timeout: 5000 },
  );
  c = await collapseState(page);
  check("2c reload 后活动仍展开（高度 > 0）", c.wraps[0] > 0 && c.expanded[0] === "true");

  // 3. 项目展开（同样点击文字区）+ reload 记忆
  await page
    .locator("button[data-list-collapse]")
    .nth(1)
    .click({ position: { x: 24, y: 10 } });
  await page.waitForFunction(
    () => {
      const wraps = [...document.querySelectorAll("[data-collapsible-rows]")];
      return wraps[2]?.getBoundingClientRect().height > 0;
    },
    { timeout: 5000 },
  );
  c = await collapseState(page);
  check("3a 项目展开后整卡可见（高度 > 0）", c.wraps[2] > 0, `h=${c.wraps[2]}`);
  check(
    "3b 项目全部行已渲染（proj-d / proj-e 在 DOM）",
    (await page.getByText("proj-d", { exact: true }).count()) === 1 &&
      (await page.getByText("proj-e", { exact: true }).count()) === 1,
  );
  await page.reload();
  await page
    .locator("button[data-list-collapse]")
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const wraps = [...document.querySelectorAll("[data-collapsible-rows]")];
      return wraps[2]?.getBoundingClientRect().height > 0;
    },
    { timeout: 5000 },
  );
  c = await collapseState(page);
  check("3c reload 后项目仍展开（高度 > 0）", c.wraps[2] > 0 && c.expanded[1] === "true");

  // 4. 双收起 + reload 记忆（收起态同样持久化）
  await page
    .locator("button[data-list-collapse]")
    .nth(0)
    .click({ position: { x: 24, y: 10 } });
  await page
    .locator("button[data-list-collapse]")
    .nth(1)
    .click({ position: { x: 24, y: 10 } });
  await page.waitForFunction(
    () => {
      const wraps = [...document.querySelectorAll("[data-collapsible-rows]")];
      return (
        wraps[0]?.getBoundingClientRect().height === 0 &&
        wraps[2]?.getBoundingClientRect().height === 0
      );
    },
    { timeout: 5000 },
  );
  await page.reload();
  await page
    .locator("button[data-list-collapse]")
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(400);
  c = await collapseState(page);
  check(
    "4a reload 后两段仍收起（整卡高度 0）",
    c.wraps[0] === 0 && c.wraps[2] === 0 && c.expanded.every((v) => v === "false"),
    `wraps=${JSON.stringify(c.wraps)}`,
  );

  // 5. iOS grouped section header 规范样式（2026-12-02 真机反馈②）：
  //    13 regular 灰 + uppercase，chevron 同灰 15px，行命中高 ≥28（HIG 下限）。
  const s = await page.evaluate(() => {
    const btn = document.querySelector("button[data-list-collapse]");
    const label = btn?.querySelector("span");
    const icon = btn?.querySelector("svg");
    const cs = label ? getComputedStyle(label) : null;
    return {
      fontSize: cs?.fontSize,
      weight: cs?.fontWeight,
      transform: cs?.textTransform,
      color: cs?.color,
      iconColor: icon ? getComputedStyle(icon).color : null,
      iconW: icon ? Math.round(icon.getBoundingClientRect().width) : null,
      rowH: btn ? Math.round(btn.getBoundingClientRect().height) : null,
    };
  });
  check(
    "5a 段标题 13px regular（semibold 退役）",
    s.fontSize === "13px" && s.weight === "400",
    `got=${s.fontSize}/${s.weight}`,
  );
  check(
    "5b 段标题 uppercase（英文 locale 生效，汉字 no-op）",
    s.transform === "uppercase",
    `got=${s.transform}`,
  );
  check(
    "5c 标题与 chevron 同灰（蓝色 chevron 退役）",
    s.iconColor === s.color && s.color !== "rgb(10, 132, 255)",
    `label=${s.color} icon=${s.iconColor}`,
  );
  check("5d chevron 15px", s.iconW === 15, `got=${s.iconW}`);
  check("5e 标题行命中高 ≥28（HIG 控件下限）", s.rowH >= 28, `got=${s.rowH}`);

  // 还原探针写入的 keys（只动自己的两个 key）
  await page.evaluate(() => {
    localStorage.removeItem("projectsHome.activityExpanded");
    localStorage.removeItem("projectsHome.projectsExpanded");
  });

  const pass = results.every(Boolean);
  console.log(
    `\n${pass ? "ALL PASS" : "FAIL"}（${results.filter(Boolean).length}/${results.length}）`,
  );
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
