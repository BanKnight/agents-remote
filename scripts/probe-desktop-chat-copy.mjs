// 探针：桌面聊天复制（2026-12-16 真机反馈「桌面端没有办法对聊天内容进行复制」）。
//
// 覆盖三条入口与一条兜底语义：
//   A. 悬停动作条「复制」：可见、可点、aria-label 存在、图标 16px 档；
//   B. 桌面右键气泡 → 与触屏长按同源菜单（含「复制」项）→ 点「复制」写入剪贴板；
//   C. 有选区时右键**不接管**（defaultPrevented=false，交还浏览器原生「复制选区」）；
//   D. 剪贴板回退（非安全上下文）由 clipboard.test.ts 单测覆盖，此处不复测。
//
// 密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-desktop-chat-copy.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

const projectName = "proj1";
const SESSION_ID = "agent_probe-chat-copy-1";
const ASSISTANT_TEXT = "这是一段用于桌面复制探针的回答文字，长度足够拖动选中。";
const USER_TEXT = "请复述这段用于复制探针的内容。";

const AGENT = {
  id: SESSION_ID,
  projectName,
  provider: "claude",
  displayName: "Probe Chat Copy",
  status: "idle",
  createdAt: "2026-08-17T00:00:00.000Z",
  model: "sonnet",
  permissionMode: "default",
  claudeSessionId: "claude-resume-uuid-1234-5678",
};

const userMsg = (uuid, text) => ({
  type: "user",
  uuid,
  isUserInput: true,
  session_id: "s1",
  message: { role: "user", content: [{ type: "text", text }] },
});
const assistantMsg = (uuid, id, text) => ({
  type: "assistant",
  uuid,
  message: { id, role: "assistant", content: [{ type: "text", text }] },
  session_id: "s1",
});

let allPass = true;
function record(ok, label) {
  if (!ok) allPass = false;
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  return ok;
}

const DESKTOP_CTX = {
  viewport: { width: 1280, height: 900 },
  locale: "zh-CN",
  permissions: ["clipboard-read", "clipboard-write"],
};

async function setupMocks(page) {
  const json = (body) => ({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: [projectName],
        candidates: [{ type: "agent", sessionId: SESSION_ID, ...AGENT }],
      }),
    ),
  );
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(
      JSON.stringify({
        type: "sessions",
        sessions: [{ type: "agent", sessionId: SESSION_ID, ...AGENT }],
      }),
    );
  });
  await page.routeWebSocket(/claude-stream/, (ws) => {
    const send = (msg) => ws.send(JSON.stringify(msg));
    ws.onMessage((data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    });
    send({ type: "session_init", resume: false, replay: "full" });
    send({ type: "history_start", count: 2 });
    send(userMsg("uuid-u1", USER_TEXT));
    send(assistantMsg("uuid-a1", "a1", ASSISTANT_TEXT));
    send({ type: "history_end" });
    send({ type: "live_start", count: 0 });
    send({ type: "live_end" });
  });
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [AGENT] })),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions/${SESSION_ID}$`), (r) =>
    r.fulfill(
      json({
        session: AGENT,
        availableModels: ["sonnet", "opus"],
        availablePermissionModes: ["default", "bypassPermissions"],
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(new RegExp(`/api/projects/${projectName}$`), (r) =>
    r.fulfill(
      json({
        project: {
          name: projectName,
          path: "/home/deploy/srv/agents-web",
          homePath: "/home/deploy",
          agentSessionCount: 1,
          terminalSessionCount: 0,
        },
      }),
    ),
  );
}

/** 找到含指定文本的文本节点，返回其所在元素矩形 + 气泡盒矩形。 */
async function locateText(page, needle) {
  return page.evaluate((text) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.textContent?.includes(text)) break;
    }
    if (!node) return null;
    const el = node.parentElement;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, needle);
}

/** 记录 document 冒泡阶段 contextmenu 的 defaultPrevented（判定应用是否接管右键）。 */
async function installContextMenuProbe(page) {
  await page.evaluate(() => {
    window.__ctxDefaultPrevented = [];
    document.addEventListener(
      "contextmenu",
      (e) => window.__ctxDefaultPrevented.push(e.defaultPrevented),
      false,
    );
  });
}
async function readContextMenuProbe(page) {
  return page.evaluate(() => {
    const v = window.__ctxDefaultPrevented ?? [];
    window.__ctxDefaultPrevented = [];
    return v;
  });
}

async function clipboardText(page) {
  return page.evaluate(() => navigator.clipboard.readText().catch(() => "<read-failed>"));
}

async function run() {
  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    const ctx = await browser.newContext(DESKTOP_CTX);
    const page = await ctx.newPage();
    await setupMocks(page);
    await page.goto(`${WEB_ORIGIN}/`);
    await page.waitForSelector('input[type="password"]', { timeout: 15000 });
    await page.getByLabel("访问密码").fill(await readAppPassword());
    await page.getByRole("button", { name: "登录" }).click();
    await page.waitForTimeout(700);
    await page.goto(`${WEB_ORIGIN}/projects/${projectName}/agent-sessions/${SESSION_ID}/claude`);
    await page.waitForTimeout(1500);

    console.log("===== A. 悬停动作条「复制」=====");
    // 悬停助手气泡行 → 动作条从 opacity-0 变可见；按钮必须带 aria-label（icon-only a11y）。
    const assistantRow = page
      .locator(".group.relative")
      .filter({ hasText: ASSISTANT_TEXT })
      .first();
    await assistantRow.hover();
    await page.waitForTimeout(300);
    const bar = await page.evaluate((text) => {
      const rows = [...document.querySelectorAll(".group.relative")].filter((row) =>
        row.textContent?.includes(text),
      );
      const row = rows[rows.length - 1];
      if (!row) return { found: false };
      const copyBtn = [...row.querySelectorAll("button")].find(
        (b) => b.getAttribute("aria-label") === "复制",
      );
      const allButtons = [...row.querySelectorAll("button")].map((b) => ({
        label: b.getAttribute("aria-label"),
        opacity: getComputedStyle(b).opacity,
        pointerEvents: getComputedStyle(b).pointerEvents,
        rect: (() => {
          const r = b.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        })(),
      }));
      const svg = copyBtn?.querySelector("svg");
      return {
        found: true,
        allButtons,
        copyLabel: copyBtn?.getAttribute("aria-label") ?? null,
        copyOpacity: copyBtn ? getComputedStyle(copyBtn).opacity : null,
        copyPointerEvents: copyBtn ? getComputedStyle(copyBtn).pointerEvents : null,
        copyIcon: svg ? Math.round(svg.getBoundingClientRect().width) : null,
      };
    }, ASSISTANT_TEXT);
    record(bar.found, "找到助手气泡行");
    record(bar.copyLabel === "复制", `复制按钮有 aria-label「复制」（got ${bar.copyLabel}）`);
    record(bar.copyOpacity === "1", `悬停后复制按钮可见（opacity=${bar.copyOpacity}）`);
    record(
      bar.copyPointerEvents === "auto",
      `悬停后复制按钮可点（pointer-events=${bar.copyPointerEvents}）`,
    );
    record(bar.copyIcon === 16, `复制图标 16px 档（got ${bar.copyIcon}px）`);
    const copyBox = bar.allButtons.find((b) => b.label === "复制")?.rect;
    record(
      Boolean(copyBox && copyBox.w >= 24 && copyBox.h >= 24),
      `复制按钮命中区 ≥24×24（got ${copyBox ? `${copyBox.w}×${copyBox.h}` : "null"}）`,
    );

    await page.evaluate(() => navigator.clipboard.writeText("__unset__"));
    // 必须限定在助手气泡行内：两个气泡各有一枚「复制」，first() 会命中用户气泡里
    // 不可见的按钮（被行盒拦截 pointer events）。
    await assistantRow.getByRole("button", { name: "复制" }).click();
    await page.waitForTimeout(200);
    const hoverCopied = await clipboardText(page);
    record(hoverCopied === ASSISTANT_TEXT, `悬停动作条复制写入剪贴板（got ${hoverCopied}）`);

    console.log("===== B. 桌面右键气泡 → 同源菜单「复制」=====");
    const aRect = await locateText(page, ASSISTANT_TEXT);
    record(Boolean(aRect), "定位助手文本矩形");
    await installContextMenuProbe(page);
    await page.evaluate(() => navigator.clipboard.writeText("__unset__"));
    await page.mouse.click(aRect.x + Math.round(aRect.w / 2), aRect.y + 5, { button: "right" });
    const menu = page.locator(".lg-menu-card").last();
    await menu.waitFor({ timeout: 5000 });
    record(true, "右键打开 glisse 菜单卡（与触屏长按同源）");
    const prevented = await readContextMenuProbe(page);
    record(
      prevented.includes(true),
      `应用接管右键（defaultPrevented=${JSON.stringify(prevented)}）`,
    );
    const copyItem = page.getByRole("menuitem", { name: "复制" });
    await copyItem.waitFor({ timeout: 5000 });
    record(true, "右键菜单含「复制」项");
    await copyItem.dispatchEvent("click");
    await page.waitForTimeout(250);
    const menuCopied = await clipboardText(page);
    record(menuCopied === ASSISTANT_TEXT, `右键菜单复制写入剪贴板（got ${menuCopied}）`);
    await page.waitForFunction(
      () => document.querySelectorAll(".lg-menu-card").length === 0,
      null,
      {
        timeout: 5000,
      },
    );
    record(true, "选「复制」后菜单卡关闭");

    console.log("===== C. 有选区时右键交还浏览器原生菜单 =====");
    const y = aRect.y + Math.min(14, aRect.h / 2);
    await page.mouse.move(aRect.x + 6, y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(aRect.x + 6 + ((aRect.w - 12) * i) / 6, y);
      await page.waitForTimeout(15);
    }
    await page.mouse.up();
    const selText = await page.evaluate(() => document.getSelection()?.toString() ?? "");
    record(selText.length > 0, `拖拽产生选区（${selText.length} 字符）`);
    await installContextMenuProbe(page);
    await page.mouse.click(aRect.x + Math.round(aRect.w / 2), y, { button: "right" });
    await page.waitForTimeout(300);
    const preventedSel = await readContextMenuProbe(page);
    record(
      !preventedSel.includes(true),
      `有选区时右键不接管（defaultPrevented=${JSON.stringify(preventedSel)}）`,
    );
    const cardCount = await page.evaluate(() => document.querySelectorAll(".lg-menu-card").length);
    record(cardCount === 0, `有选区时不开应用菜单卡（count=${cardCount}）`);

    console.log(`总计: ${allPass ? "ALL PASS" : "FAIL"}`);
    await ctx.close();
    if (!allPass) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

await run();
