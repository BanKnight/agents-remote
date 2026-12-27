// 探针：长按菜单行禁选字 + 气泡「选取文字」（frontend-notes §55，2026-12-15）。
//
// 覆盖面：
//   R1 移动项目行 / 文件行：`useLongPressActions.bind` 注入 `data-long-press-row`，粗指针下
//      computed user-select / -webkit-touch-callout 均 none（长按不再并行选字）。
//   B1 助手气泡：长按 markdown 第二段 → 菜单含「选取文字」→ 点击后选区 == 第二段、气泡
//      computed user-select:text、菜单卡关闭；清空选区后回 none、长按菜单恢复。
//   B2 用户气泡（assistant-ui 默认纯文本）：长按第二段 → 只选第二段（`\n\n` 段落扩展）。
//
// Chromium 验证范围：结构 / computed / 选区文本。WebKit 的选区手柄与系统编辑菜单是
// 真机移交项（见交付说明）。密码自读不打印；前置 CSS 落盘三道闸。
// 用法：bun scripts/probe-long-press-selection.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const SESSION_ID = "agent_lp-selection";
const AGENT = {
  id: SESSION_ID,
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe LongPress",
  status: "running",
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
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

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function setupMocks(page) {
  // 通配放最前（Playwright 后注册先匹配）：sessions-stream 专用 mock 必须晚注册才命中，
  // 否则真实帧会顶掉 mock 候选（verification.md 同源铁律）。
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [PROJECT], candidates: [{ type: "agent", ...AGENT }] })),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/state\/overview\/pinned-sessions/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-history(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ entries: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [AGENT], total: 1 })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}$`), (r) =>
    r.fulfill(
      json({
        session: AGENT,
        availableModels: ["sonnet"],
        availablePermissionModes: ["default"],
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/files(?:\\?.*)?$`), (r) =>
    r.fulfill(
      json({
        projectName: PROJECT,
        path: "",
        parentPath: null,
        entries: [
          { name: "src", path: "src", type: "directory", hidden: false, size: 0 },
          { name: "README.md", path: "README.md", type: "file", hidden: false, size: 128 },
        ],
      }),
    ),
  );
  await page.route(/\/api\/root\/files$/, (r) =>
    r.fulfill(
      json({
        entries: [{ name: PROJECT, path: PROJECT, type: "directory", hidden: false, size: 0 }],
      }),
    ),
  );
  // sessions-stream 必须 mock 且与 REST 同源（verification.md 铁律）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [{ type: "agent", ...AGENT }] }));
  });
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator("input[type='password']").fill(await readAppPassword());
  await page.locator("button[type='submit']").click();
  await page.waitForTimeout(600);
}

/**
 * `-webkit-touch-callout` 是 WebKit-only 属性，Chromium 的 computed 恒空、CSSOM 解析时
 * 直接丢弃该声明——只能抓样式表原文验证「规则已落盘」（真机行为在移交清单）。
 */
function longPressCssText(page) {
  return page.evaluate(async () => {
    const parts = [];
    for (const sheet of document.styleSheets) {
      if (sheet.href) {
        try {
          parts.push(await (await fetch(sheet.href)).text());
        } catch {
          /* 跨源样式表 */
        }
      }
    }
    return parts.join("\n");
  });
}

/** 长按行样式：属性 + 粗指针下的 computed 抑制（Chromium mobile context 实测）。 */
function rowSelectionStyle(page, needle) {
  return page.evaluate((text) => {
    const row = [...document.querySelectorAll("[data-long-press-row]")].find((el) => {
      const rect = el.getBoundingClientRect();
      return el.textContent.includes(text) && rect.width > 0 && rect.height > 0;
    });
    if (!row) return null;
    return { tagged: true, userSelect: getComputedStyle(row).userSelect };
  }, needle);
}

/** marker 文本片段中心（viewport 坐标）。 */
function textPoint(page, marker) {
  return page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes(needle)) {
        node = walker.currentNode;
        break;
      }
    }
    if (!node) return null;
    const idx = node.textContent.indexOf(needle);
    const range = document.createRange();
    range.setStart(node, idx);
    range.setEnd(node, idx + needle.length);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, marker);
}

async function touchTapAt(page, point, pointerId = 77) {
  await page.evaluate(
    ({ x, y, pointerId }) => {
      const el = document.elementFromPoint(x, y);
      el?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "touch",
          isPrimary: true,
          pointerId,
        }),
      );
    },
    { ...point, pointerId },
  );
  await page.waitForTimeout(60);
  await page.evaluate(
    ({ x, y, pointerId }) => {
      const el = document.elementFromPoint(x, y) ?? document.body;
      el.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "touch",
          isPrimary: true,
          pointerId,
        }),
      );
    },
    { ...point, pointerId },
  );
}

/** 在包含 marker 的文本片段中心长按（touch pointer 序列，>500ms 阈值）。 */
async function longPressText(page, marker) {
  const point = await textPoint(page, marker);
  if (!point) return null;
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    el?.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        pointerType: "touch",
        isPrimary: true,
        pointerId: 77,
      }),
    );
  }, point);
  await page.waitForTimeout(650);
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y) ?? document.body;
    el.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        pointerType: "touch",
        isPrimary: true,
        pointerId: 77,
      }),
    );
  }, point);
  return point;
}

/** 触屏快速轻点两次（双击）；gapMs 可调大用于负例。 */
async function doubleTapText(page, marker, gapMs = 80) {
  const point = await textPoint(page, marker);
  if (!point) return null;
  await touchTapAt(page, point, 78);
  await page.waitForTimeout(gapMs);
  await touchTapAt(page, point, 79);
  return point;
}

async function waitMenuOpen(page) {
  await page
    .waitForFunction(() => !!document.querySelector(".lg-context-menu-card[data-phase='open']"), {
      timeout: 8000,
    })
    .catch(() => console.error("  [probe] 长按菜单未开（后续断言将失败）"));
  await page.waitForTimeout(500); // 展开 spring 播完（点菜单项前几何稳定）
}

/** 当前选区文本 + 气泡 computed 样式（marker 所在气泡）。 */
function selectionState(page, marker) {
  return page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes(needle)) {
        node = walker.currentNode;
        break;
      }
    }
    const bubble = node?.parentElement?.closest("[data-chat-bubble]") ?? null;
    const cs = bubble ? getComputedStyle(bubble) : null;
    return {
      text: document.getSelection()?.toString() ?? "",
      hasBubble: !!bubble,
      userSelect: cs?.userSelect ?? "",
      tagged: bubble?.hasAttribute("data-long-press-row") ?? false,
      menuOpen: !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
    };
  }, marker);
}

async function markTouchPointer(page) {
  await page.evaluate(() => {
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }),
    );
  });
}

async function rows(browser) {
  console.log("R: 长按行禁选（项目行 / 文件行）");
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);

  // 项目行（移动首页；用户反馈的原始场景）。
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForFunction(
    (text) =>
      [...document.querySelectorAll("[data-long-press-row]")].some((el) => {
        const r = el.getBoundingClientRect();
        return el.textContent.includes(text) && r.width > 0 && r.height > 0;
      }),
    PROJECT,
    { timeout: 15000 },
  );
  await markTouchPointer(page); // 登录是鼠标点击；触屏按下的 pointer-kind 才应禁选
  const proj = await rowSelectionStyle(page, PROJECT);
  ok(proj?.tagged === true, "R1 项目行带 data-long-press-row");
  ok(proj?.userSelect === "none", `R1 项目行 user-select:none（${proj?.userSelect}）`);
  const cssText = await longPressCssText(page);
  ok(
    /\[data-long-press-row\][^{]*\{[^}]*user-select:\s*none/.test(cssText),
    "R1 规则落盘：data-long-press-row → user-select:none",
  );
  ok(
    /\[data-long-press-row\][^{]*\{[^}]*-webkit-touch-callout:\s*none/.test(cssText),
    "R1 规则落盘：-webkit-touch-callout:none（Chromium 无法 computed）",
  );
  const at = cssText.indexOf("[data-long-press-row]");
  ok(
    /@media[^{]*pointer:\s*coarse/.test(cssText.slice(Math.max(0, at - 200), at)),
    "R1 规则限定在粗指针媒体内（不在桌面生效）",
  );
  ok(
    cssText.includes("[data-pointer-kind") && cssText.includes("[data-touch-no-select]"),
    "R1 规则按 pointer-kind 门控（触屏禁选 / 混合设备鼠标放行）",
  );

  // 文件行（长按菜单实证面）。
  await page.goto(`${WEB_ORIGIN}/files`);
  const projRow = page.locator(".setrow").filter({ hasText: PROJECT }).first();
  await projRow.waitFor({ timeout: 15000 });
  await projRow.click();
  await page.waitForTimeout(600);
  await markTouchPointer(page); // projRow.click() 是鼠标点击，重新标成触屏输入
  const fileRow = page.locator(".setrow").filter({ hasText: "README.md" }).first();
  await fileRow.waitFor({ timeout: 10000 });
  const file = await rowSelectionStyle(page, "README.md");
  ok(file?.tagged === true, "R1 文件行带 data-long-press-row");
  ok(file?.userSelect === "none", `R1 文件行 user-select:none（${file?.userSelect}）`);
  await ctx.close();
}

async function bubbles(browser) {
  console.log("B: 气泡「选取文字」（助手 markdown / 用户纯文本）");
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  const sockets = [];
  await setupMocks(page);
  // 必须注册在 setupMocks 之后：Playwright 路由后注册先匹配，早注册会被通配 /stream/ 抢走。
  // URL 可能带 `?since=` 查询（claudeStreamUrl），不能用 $ 锚。
  await page.routeWebSocket(/\/claude-stream(\?|$)/, (ws) => sockets.push(ws));
  await login(page);
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}/session/${SESSION_ID}`);
  const deadline = Date.now() + 10000;
  while (sockets.length === 0 && Date.now() < deadline) await page.waitForTimeout(100);
  const socket = sockets.at(-1);
  if (!socket) throw new Error("claude-stream WS 未建立");
  socket.send(JSON.stringify({ type: "session_init", resume: false }));
  socket.send(
    JSON.stringify({
      type: "user",
      uuid: "uuid-lp-user",
      message: {
        role: "user",
        content: [{ type: "text", text: "用户第一段。\n\n用户第二段，用于选取验证。" }],
      },
    }),
  );
  socket.send(
    JSON.stringify({
      type: "assistant",
      uuid: "uuid-lp-assistant",
      message: {
        id: "msg-lp-assistant",
        role: "assistant",
        content: [{ type: "text", text: "助手第一段。\n\n助手第二段，用于选取验证。" }],
      },
    }),
  );
  // result 收口 turn：否则消息 status 恒 running → useBubbleCopy 返回 null →
  // 触屏菜单无可用项（复制/选取文字皆无）→ 不挂空菜单，长按无反应。
  socket.send(JSON.stringify({ type: "result", uuid: "uuid-lp-result", result: "ok" }));
  await page.locator("text=助手第二段，用于选取验证。").first().waitFor({ timeout: 10000 });

  // B1 助手气泡：选第二段。
  const p1 = await longPressText(page, "助手第二段");
  ok(!!p1, "B1 命中助手第二段文本");
  await waitMenuOpen(page);
  const selectCount = await page.getByRole("menuitem").filter({ hasText: "选取文字" }).count();
  ok(selectCount >= 1, `B1 菜单含「选取文字」（${selectCount}）`);
  await page.getByRole("menuitem").filter({ hasText: "选取文字" }).first().dispatchEvent("click");
  await page.waitForTimeout(350);
  let state = await selectionState(page, "助手第二段");
  ok(
    state.text.trim() === "助手第二段，用于选取验证。",
    `B1 选区 == 第二段（「${state.text.trim()}」）`,
  );
  ok(state.userSelect === "text", `B1 选区模式 user-select:text（${state.userSelect}）`);
  ok(!state.menuOpen, "B1 选后菜单已关（即点即关）");

  // 模拟系统侧清理（真机：菜单卡退场夺焦点清掉选区）：无用户手势地清空 → settle 窗口内
  // 必须自动补写，而不是退出选区模式（否则真机「选区一闪而过」）。
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.waitForTimeout(450);
  state = await selectionState(page, "助手第二段");
  ok(
    state.text.trim() === "助手第二段，用于选取验证。",
    `B1 系统清理后自动补写选区（「${state.text.trim()}」）`,
  );
  ok(state.userSelect === "text", `B1 补写后仍在选区模式（${state.userSelect}）`);

  // 用户亲手点空白清空（pointerdown 手势，此时已过 settle 窗口）→ 退出选区模式、长按绑定恢复。
  const clearByGesture = () =>
    page.evaluate(() => {
      document.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }),
      );
      document.getSelection()?.removeAllRanges();
    });
  await clearByGesture();
  await page.waitForTimeout(300);
  state = await selectionState(page, "助手第二段");
  ok(state.userSelect === "none", `B1 清空选区后回 user-select:none（${state.userSelect}）`);
  ok(state.tagged === true, "B1 清空选区后长按绑定恢复（data-long-press-row）");
  await longPressText(page, "助手第二段");
  await waitMenuOpen(page);
  const reopened = await page.evaluate(
    () => !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
  );
  ok(reopened, "B1 选区退出后长按可再次开菜单");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  // B1c 窗口内手势优先：重新选取后 **600ms settle 窗口内** 亲手清空 → 必须退出且不被
  // 定时补写拉回（审查 P1：定时补写若不看手势会把用户的选区拽回旧范围）。
  await longPressText(page, "助手第二段");
  await waitMenuOpen(page);
  await page.getByRole("menuitem").filter({ hasText: "选取文字" }).first().dispatchEvent("click");
  await page.waitForTimeout(200); // 选区已写入（rAF），仍在 settle 窗口内
  state = await selectionState(page, "助手第二段");
  ok(state.text.trim() === "助手第二段，用于选取验证。", "B1c 重新选取生效（窗口内手势用）");
  await clearByGesture();
  await page.waitForTimeout(350);
  state = await selectionState(page, "助手第二段");
  ok(state.userSelect === "none", `B1c 窗口内手势清空即退出（${state.userSelect}）`);
  await page.waitForTimeout(400); // 越过 360ms 末次补写点
  state = await selectionState(page, "助手第二段");
  ok(state.text.trim() === "", `B1c 定时补写不拉回用户清空的选区（「${state.text.trim()}」）`);
  ok(state.userSelect === "none", `B1c 退出态稳定（${state.userSelect}）`);

  // B2 用户气泡（纯文本）：只选第二段。
  await longPressText(page, "用户第二段");
  await waitMenuOpen(page);
  await page.getByRole("menuitem").filter({ hasText: "选取文字" }).first().dispatchEvent("click");
  await page.waitForTimeout(350);
  state = await selectionState(page, "用户第二段");
  ok(
    state.text.trim() === "用户第二段，用于选取验证。",
    `B2 纯文本只选第二段（「${state.text.trim()}」）`,
  );
  ok(!state.text.includes("用户第一段"), "B2 选区不含第一段（段落扩展边界正确）");

  // B3 触屏双击进入选区（与菜单「选取文字」同源），不打开长按菜单。
  await clearByGesture();
  await page.waitForTimeout(300);
  const dtPoint = await doubleTapText(page, "助手第二段");
  ok(!!dtPoint, "B3 命中助手第二段文本（双击）");
  await page.waitForTimeout(350);
  state = await selectionState(page, "助手第二段");
  ok(
    state.text.trim() === "助手第二段，用于选取验证。",
    `B3 双击助手气泡选中第二段（「${state.text.trim()}」）`,
  );
  ok(state.userSelect === "text", `B3 双击选区模式 user-select:text（${state.userSelect}）`);
  ok(!state.menuOpen, "B3 双击不打开长按菜单");

  // B3b 用户气泡双击同样生效（只选第二段）。
  await clearByGesture();
  await page.waitForTimeout(300);
  await doubleTapText(page, "用户第二段");
  await page.waitForTimeout(350);
  state = await selectionState(page, "用户第二段");
  ok(
    state.text.trim() === "用户第二段，用于选取验证。",
    `B3b 双击用户气泡只选第二段（「${state.text.trim()}」）`,
  );
  ok(!state.text.includes("用户第一段"), "B3b 双击选区不含第一段");
  ok(state.userSelect === "text", `B3b 双击选区模式 user-select:text（${state.userSelect}）`);

  // B3c 负例：两下间隔超过双击阈值（320ms）不进入选区。
  await clearByGesture();
  await page.waitForTimeout(300);
  await doubleTapText(page, "助手第二段", 450);
  await page.waitForTimeout(350);
  state = await selectionState(page, "助手第二段");
  ok(state.text.trim() === "", `B3c 慢速两下轻点不触发双击选区（「${state.text.trim()}」）`);
  ok(state.userSelect === "none", `B3c 慢速两下轻点后仍 user-select:none（${state.userSelect}）`);
  await ctx.close();
}

(async () => {
  const css = await verifyCssFlushed({ expectClasses: ["select-text"], origin: WEB_ORIGIN });
  if (!css.pass) {
    console.error(css.details.join("\n"));
    process.exit(1);
  }
  const browser = await chromium.launch();
  try {
    await rows(browser);
    await bubbles(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n=== long-press-selection: ${passCount} pass / ${failCount} fail ===`);
  if (failCount > 0) process.exitCode = 1;
})();
