// 探针：气泡输入模式（桌面右键/原生选取 + 触屏长按；2026-12-26 优化批）。
//
// 覆盖面：
//   D1 桌面鼠标长按 >500ms 不开气泡菜单（long-press 只留触屏）。
//   D2 无选区右键：开应用菜单（派发 contextmenu + defaultPrevented），菜单含「复制」、
//      用户气泡含 checkpoint 项；不含「选取文字」「展开」。
//   D3 有选区右键：交还原生菜单（不 preventDefault）、选区仍保留、不打开应用菜单。
//   D4 桌面鼠标拖选可生成非空选区（computed user-select 非 none）。
//   D5 触屏主指针设备接鼠标/触控板（hasTouch + 宽屏）：鼠标拖选照常可用；触屏按下后
//      长按禁选恢复（pointer-kind 动态门控，不再被 (pointer: coarse) 一刀切）。
//   T1 触屏流式（无可用动作）：不挂长按绑定、长按不开空菜单。
//   T2 触屏长按：菜单含「选取文字」「复制」，不含「展开」。
//   T3 Android 式补发 contextmenu（pointerType=touch）不重复开卡。
//   T4 触屏长按用户气泡图片：出气泡菜单、不开 lightbox；长按后合成 click 被 guardClick 吞掉（lightbox 仍不开）。
//
// 用法：bun scripts/probe-bubble-input-modes.mjs
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const SESSION_ID = "agent_input-modes";
const AGENT = {
  id: SESSION_ID,
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe Input Modes",
  status: "running",
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
};

const PNG_BASE64 = readFileSync(
  new URL("../web/public/icons/icon-192.png", import.meta.url),
).toString("base64");

let passCount = 0;
let failCount = 0;
function check(cond, msg, detail) {
  if (cond) {
    passCount++;
    console.log(`  ✓ ${msg}`);
  } else {
    failCount++;
    console.error(`  ✗ ${msg}${detail === undefined ? "" : `（${JSON.stringify(detail)}）`}`);
  }
}

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function setupMocks(page) {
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
  await page.route(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/checkpoints`),
    (r) =>
      r.fulfill(
        json({
          repository: true,
          checkpoints: [
            {
              ordinal: 1,
              commit: "1111111111111111111111111111111111111111",
              anchorUuid: "uuid-im-user",
              at: new Date().toISOString(),
              filesChanged: 1,
              insertions: 1,
              deletions: 0,
              status: "ready",
            },
          ],
        }),
      ),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [{ type: "agent", ...AGENT }] }));
  });
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page
    .getByLabel("密码")
    .or(page.getByLabel("Password"))
    .fill(await readAppPassword());
  await page.getByRole("button", { name: /登录|Sign in/ }).click();
  await page.waitForTimeout(600);
}

async function connectSocket(page) {
  const sockets = [];
  await page.routeWebSocket(/\/claude-stream(\?|$)/, (ws) => sockets.push(ws));
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}/session/${SESSION_ID}`);
  const deadline = Date.now() + 12000;
  while (sockets.length === 0 && Date.now() < deadline) await page.waitForTimeout(100);
  const socket = sockets.at(-1);
  if (!socket) throw new Error("claude-stream WS 未建立");
  socket.send(JSON.stringify({ type: "session_init", resume: false }));
  return socket;
}

function sendFixture(socket) {
  socket.send(
    JSON.stringify({
      type: "user",
      uuid: "uuid-im-user",
      message: {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG_BASE64 },
          },
          { type: "text", text: "用户第一段。\n\n用户第二段，用于输入模式验证。" },
        ],
      },
    }),
  );
  socket.send(
    JSON.stringify({
      type: "assistant",
      uuid: "uuid-im-assistant",
      message: {
        id: "msg-im-assistant",
        role: "assistant",
        content: [{ type: "text", text: "助手第一段。\n\n助手第二段，用于输入模式验证。" }],
      },
    }),
  );
}

function textRect(page, needle) {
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
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
    };
  }, needle);
}

function menuState(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll(".lg-context-menu-card")];
    const open = cards.filter((c) => c.getAttribute("data-phase") === "open");
    return {
      openCards: open.length,
      allCards: cards.length,
      labels: open.flatMap((c) =>
        [...c.querySelectorAll("[role='menuitem']")].map((el) => el.textContent?.trim() ?? ""),
      ),
      prevented: window.__ctxEvents?.at(-1)?.prevented ?? null,
      eventSelection: window.__ctxEvents?.at(-1)?.selection ?? null,
      selection: document.getSelection()?.toString() ?? "",
    };
  });
}

async function waitMenuOpen(page) {
  await page
    .waitForFunction(() => !!document.querySelector(".lg-context-menu-card[data-phase='open']"), {
      timeout: 3500,
    })
    .catch(() => {});
  await page.waitForTimeout(350);
}

async function waitMenuClosed(page) {
  await page
    .waitForFunction(() => !document.querySelector(".lg-context-menu-card"), { timeout: 3000 })
    .catch(() => {});
  await page.waitForTimeout(120);
}

async function dispatchTouchAt(page, x, y, waitMs = 650) {
  await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      el?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "touch",
          isPrimary: true,
          pointerId: 91,
        }),
      );
    },
    { x, y },
  );
  await page.waitForTimeout(waitMs);
  await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y) ?? document.body;
      el.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "touch",
          isPrimary: true,
          pointerId: 91,
        }),
      );
    },
    { x, y },
  );
}

async function dispatchTouchPress(page, needle, waitMs = 650) {
  const rect = await textRect(page, needle);
  if (!rect) return false;
  await dispatchTouchAt(page, rect.cx, rect.cy, waitMs);
  return true;
}

async function desktop(browser) {
  console.log("D: 桌面右键 / 原生选取 / 长按不触发");
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);
  const socket = await connectSocket(page);
  sendFixture(socket);
  socket.send(JSON.stringify({ type: "result", uuid: "uuid-im-result", result: "ok" }));
  await page.locator("text=助手第二段，用于输入模式验证。").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);

  // 记录 document 冒泡阶段看到的 contextmenu 事件状态（React 根监听先跑）。
  await page.evaluate(() => {
    window.__ctxEvents = [];
    document.addEventListener("contextmenu", (e) => {
      window.__ctxEvents.push({
        prevented: e.defaultPrevented,
        selection: document.getSelection()?.toString() ?? "",
      });
    });
  });

  // D1 桌面鼠标长按 >500ms 不开菜单。
  const p = await textRect(page, "助手第二段");
  check(!!p, "D1 命中助手第二段文本");
  if (p) {
    await page.mouse.move(p.cx, p.cy);
    await page.mouse.down();
    await page.waitForTimeout(650);
    const during = await menuState(page);
    await page.mouse.up();
    await page.waitForTimeout(450);
    const after = await menuState(page);
    check(during.openCards === 0 && after.openCards === 0, "D1 桌面鼠标长按 >500ms 不开气泡菜单", {
      during: during.openCards,
      after: after.openCards,
    });
  }

  // D2 无选区右键：开应用菜单、preventDefault、菜单项集合正确。
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.mouse.click(p.cx, p.cy, { button: "right" });
  await waitMenuOpen(page);
  let st = await menuState(page);
  check(st.openCards === 1, "D2 无选区右键打开应用菜单", st);
  check(st.prevented === true, "D2 打开应用菜单时 contextmenu defaultPrevented=true", st);
  check(st.labels.includes("复制"), "D2 菜单含「复制」", st.labels);
  check(!st.labels.includes("选取文字"), "D2 桌面菜单不含「选取文字」", st.labels);
  check(!st.labels.includes("展开"), "D2 桌面菜单不含「展开」", st.labels);
  await page.keyboard.press("Escape");
  await waitMenuClosed(page);

  // 用户气泡：有 checkpoint 时桌面菜单含 checkpoint 项 + 复制。
  const up = await textRect(page, "用户第二段");
  if (up) {
    await page.mouse.click(up.cx, up.cy, { button: "right" });
    await waitMenuOpen(page);
    st = await menuState(page);
    check(st.openCards === 1, "D2 用户气泡右键打开菜单", st);
    check(st.labels.includes("复制"), "D2 用户气泡菜单含「复制」", st.labels);
    check(
      st.labels.some((l) => l.includes("本轮改动") || l.includes("查看")),
      "D2 有 checkpoint 时用户气泡菜单含 checkpoint 项",
      st.labels,
    );
    check(
      !st.labels.includes("选取文字") && !st.labels.includes("展开"),
      "D2 用户气泡无选取/展开",
      st.labels,
    );
    await page.keyboard.press("Escape");
    await waitMenuClosed(page);
  }

  // D4 桌面鼠标拖选：非空选区 + computed userSelect 非 none。
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  if (p) {
    await page.mouse.move(p.left + 1, p.cy);
    await page.mouse.down();
    await page.mouse.move(p.right - 1, p.cy, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  }
  const dragState = await page.evaluate(() => {
    const sel = document.getSelection()?.toString() ?? "";
    const bubble = document.querySelector('[data-chat-bubble="assistant"]');
    return {
      selection: sel,
      userSelect: bubble ? getComputedStyle(bubble).userSelect : "",
    };
  });
  check(
    dragState.selection.includes("助手第二段"),
    "D4 桌面鼠标拖选得到非空选区",
    dragState.selection,
  );
  check(
    dragState.userSelect !== "none",
    `D4 桌面气泡 user-select 非 none（${dragState.userSelect}）`,
  );

  // D3 有选区右键：不 preventDefault、不开应用菜单、选区保留。
  if (p) {
    await page.mouse.click(p.cx, p.cy, { button: "right" });
    await page.waitForTimeout(700);
  }
  st = await menuState(page);
  check(st.openCards === 0, "D3 有选区右键不开应用菜单", st);
  check(st.prevented === false, "D3 有选区右键 contextmenu defaultPrevented=false", st);
  check(
    (st.eventSelection ?? "").includes("助手第二段"),
    "D3 contextmenu 事件时选区仍在",
    st.eventSelection,
  );
  check(st.selection.includes("助手第二段"), "D3 右键后选区保留", st.selection);

  // D6 桌面鼠标双击走浏览器原生选词（不进入触屏双击选区模式）。
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  if (p) {
    await page.mouse.dblclick(p.cx, p.cy);
    await page.waitForTimeout(200);
  }
  const dblState = await page.evaluate(() => {
    const bubble = document.querySelector('[data-chat-bubble="assistant"]');
    return {
      selection: document.getSelection()?.toString() ?? "",
      selecting: bubble?.classList.contains("select-text") ?? false,
      menuOpen: !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
    };
  });
  check(dblState.selection.trim().length > 0, "D6 桌面鼠标双击原生选中文字", dblState);
  check(!dblState.selecting, "D6 桌面双击不触发触屏选区模式", dblState);
  check(!dblState.menuOpen, "D6 桌面双击不打开气泡菜单", dblState);

  await ctx.close();
}

async function hybrid(browser) {
  console.log("D5: 触屏主指针 + 鼠标（混合设备）鼠标拖选");
  const ctx = await browser.newContext({
    hasTouch: true,
    viewport: { width: 1280, height: 900 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);
  const socket = await connectSocket(page);
  sendFixture(socket);
  socket.send(JSON.stringify({ type: "result", uuid: "uuid-im-result", result: "ok" }));
  await page.locator("text=助手第二段，用于输入模式验证。").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const env = await page.evaluate(() => ({
    pointerCoarse: matchMedia("(pointer: coarse)").matches,
    hoverNone: matchMedia("(hover: none)").matches,
    pointerKind: document.documentElement.getAttribute("data-pointer-kind"),
    userSelect: getComputedStyle(document.querySelector('[data-chat-bubble="assistant"]'))
      .userSelect,
  }));
  check(env.pointerCoarse && env.hoverNone, "D5 环境匹配粗指针媒体（复现混合设备主指针）", env);

  const p = await textRect(page, "助手第二段");
  if (p) {
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await page.mouse.move(p.left + 1, p.cy);
  }
  // hover move 在按压前就应切到 fine（WebKit 真机按压同时改样式可能赶不上选区判定）。
  const hoverState = await page.evaluate(() => ({
    pointerKind: document.documentElement.getAttribute("data-pointer-kind"),
    userSelect: getComputedStyle(document.querySelector('[data-chat-bubble="assistant"]'))
      .userSelect,
  }));
  check(hoverState.pointerKind === "fine", "D5 鼠标划入（未按下）即 pointer-kind=fine", hoverState);
  check(
    hoverState.userSelect !== "none",
    `D5 鼠标划入后气泡 user-select 非 none（${hoverState.userSelect}）`,
    hoverState,
  );
  if (p) {
    await page.mouse.down();
    await page.mouse.move(p.right - 1, p.cy, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  }
  let st = await page.evaluate(() => ({
    selection: document.getSelection()?.toString() ?? "",
    pointerKind: document.documentElement.getAttribute("data-pointer-kind"),
  }));
  check(st.pointerKind === "fine", "D5 鼠标拖选按下后 pointer-kind=fine", st);
  check(st.selection.includes("助手第二段"), "D5 混合设备上鼠标拖选得到选区", st);

  // 触屏按下 → 切回 touch 禁选（长按菜单前不触发原生选字）；再鼠标按下 → 恢复可选。
  await page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes(needle)) {
        node = walker.currentNode;
        break;
      }
    }
    node?.parentElement?.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        isPrimary: true,
        pointerId: 88,
      }),
    );
  }, "助手第二段");
  st = await page.evaluate(() => ({
    pointerKind: document.documentElement.getAttribute("data-pointer-kind"),
    userSelect: getComputedStyle(document.querySelector('[data-chat-bubble="assistant"]'))
      .userSelect,
  }));
  check(st.pointerKind === "touch", "D5 触屏按下后 pointer-kind=touch", st);
  check(st.userSelect === "none", "D5 触屏按下后气泡 user-select:none（长按不选字）", st);

  if (p) {
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await page.mouse.move(p.left + 1, p.cy);
    await page.mouse.down();
    await page.mouse.move(p.right - 1, p.cy, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  }
  st = await page.evaluate(() => ({
    selection: document.getSelection()?.toString() ?? "",
    pointerKind: document.documentElement.getAttribute("data-pointer-kind"),
  }));
  check(st.pointerKind === "fine", "D5 再次鼠标按下后 pointer-kind=fine", st);
  check(st.selection.includes("助手第二段"), "D5 触屏后鼠标拖选仍可用", st);

  await ctx.close();
}

async function touch(browser) {
  console.log("T: 触屏长按菜单 + Android contextmenu 去重");
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);
  const socket = await connectSocket(page);
  sendFixture(socket);
  await page.locator("text=助手第二段，用于输入模式验证。").first().waitFor({ timeout: 10000 });

  // T1 流式（running → 无 copy 且无 checkpoint）：不绑空长按、长按不开菜单。
  const beforeResult = await page.evaluate(() => {
    const bubble = document.querySelector('[data-chat-bubble="assistant"]');
    return { bound: bubble?.hasAttribute("data-long-press-row") ?? false };
  });
  check(!beforeResult.bound, "T1 流式无可用动作时不挂长按绑定", beforeResult);
  await dispatchTouchPress(page, "助手第二段");
  await page.waitForTimeout(450);
  let st = await menuState(page);
  check(st.openCards === 0, "T1 无可用动作时长按不开空菜单", st);

  socket.send(JSON.stringify({ type: "result", uuid: "uuid-im-result", result: "ok" }));
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-chat-bubble="assistant"]')
        ?.hasAttribute("data-long-press-row") === true,
    { timeout: 8000 },
  );

  // T2 触屏长按菜单：含选取文字 + 复制，无展开。
  await dispatchTouchPress(page, "助手第二段");
  await waitMenuOpen(page);
  st = await menuState(page);
  check(st.openCards === 1, "T2 触屏长按打开菜单", st);
  check(st.labels.includes("选取文字"), "T2 触屏菜单含「选取文字」", st.labels);
  check(st.labels.includes("复制"), "T2 触屏菜单含「复制」", st.labels);
  check(!st.labels.includes("展开"), "T2 触屏菜单不含「展开」", st.labels);

  // T3 Android 式补发 contextmenu（pointerType=touch）不重复开卡。
  const rect = await textRect(page, "助手第二段");
  if (rect) {
    await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y) ?? document.body;
        el.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x,
            clientY: y,
          }),
        );
      },
      { x: rect.cx, y: rect.cy },
    );
  }
  await page.waitForTimeout(550);
  st = await menuState(page);
  check(st.openCards === 1 && st.allCards === 1, "T3 补发 contextmenu 不重复开卡", st);

  await page.keyboard.press("Escape");
  await waitMenuClosed(page);

  // T4 触屏长按用户气泡图片：出菜单、不开 lightbox；长按后合成 click 被 guardClick 吞掉。
  const imageButton = page.locator('[data-chat-bubble="user"] button.cursor-zoom-in').first();
  await imageButton.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  const imageBox = await imageButton.boundingBox();
  if (imageBox) {
    await dispatchTouchAt(page, imageBox.x + imageBox.width / 2, imageBox.y + imageBox.height / 2);
  }
  await waitMenuOpen(page);
  st = await menuState(page);
  const lightboxBefore = await page.evaluate(
    () => document.querySelectorAll('[role="dialog"]').length,
  );
  check(!!imageBox && st.openCards === 1, "T4 触屏长按用户图片打开气泡菜单", {
    imageBox,
    openCards: st.openCards,
  });
  check(st.labels.includes("复制"), "T4 用户图片菜单含「复制」", st.labels);
  check(lightboxBefore === 0, "T4 长按用户图片不打开 lightbox", { lightboxBefore });

  await page.evaluate(() => {
    const btn = document.querySelector('[data-chat-bubble="user"] button.cursor-zoom-in');
    btn?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(300);
  st = await menuState(page);
  const lightboxAfter = await page.evaluate(
    () => document.querySelectorAll('[role="dialog"]').length,
  );
  check(lightboxAfter === 0, "T4 长按后合成 click 被 guardClick 吞掉（不再开 lightbox）", {
    lightboxAfter,
  });
  check(st.openCards === 1, "T4 合成 click 后气泡菜单仍开", st);

  await page.keyboard.press("Escape");
  await waitMenuClosed(page);

  await ctx.close();
}

(async () => {
  const css = await verifyCssFlushed({
    origin: WEB_ORIGIN,
    expectClasses: ["select-text", "cursor-zoom-in"],
  });
  if (!css.pass) {
    console.error(css.details.join("\n"));
    process.exit(1);
  }
  const browser = await chromium.launch();
  try {
    await desktop(browser);
    await hybrid(browser);
    await touch(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n=== bubble-input-modes: ${passCount} pass / ${failCount} fail ===`);
  if (failCount > 0) process.exitCode = 1;
})();
