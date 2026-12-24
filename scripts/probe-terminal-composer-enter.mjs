// 探针：终端 composer（SessionDetailRoute 的 SessionInputDrawer）Enter 键行为——
// 与四个 agent composer 同源（composer-enter.ts）：桌面 / 平板实体键盘 plain Enter 发送、
// Ctrl/Shift+Enter 换行（Mac 另加 Cmd+Enter）；手机形态 Enter 换行、Ctrl+Enter 换行。
// 回归锚点：旧实现 `e.key === "Enter" && !e.shiftKey` 会让 Ctrl+Enter 走发送（2026-12-25
// 用户真机反馈），本探针锁住终端侧分支。
// 密码由脚本自读，不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-terminal-composer-enter.mjs
import { chromium } from "@playwright/test";
import { readAppPassword, readAppPasswordSource } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = "proj1";
const TERM = {
  id: "terminal_probe-enter",
  projectName,
  displayName: "probe-term-enter",
  status: "running",
  createdAt: "2026-12-25T00:00:00.000Z",
};

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function setupMocks(page, onInput) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: [projectName],
        candidates: [{ ...TERM, sessionId: TERM.id, type: "terminal" }],
      }),
    ),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(json([{ name: projectName, path: "/srv/projects/proj1" }])),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [TERM] })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions\/terminal_probe-enter$/, (r) =>
    r.fulfill(json({ session: TERM })),
  );
  // 纯 mock stream WS：xterm 空白但保持 connected（canSend 可用），收集客户端 input 帧
  //（routeWebSocket 回调在 Node 侧执行，帧收进闭包数组，不能写 window）。
  await page.routeWebSocket(/\/stream/, (ws) => {
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "input") onInput(msg.data);
      } catch {
        /* 非 JSON 帧忽略 */
      }
    });
  });
}

async function attachSubmitTrace(page) {
  await page.evaluate(() => {
    window.__submitCount = 0;
    const form = document.querySelector("textarea#session-input")?.closest("form");
    if (form) form.addEventListener("submit", () => (window.__submitCount += 1));
  });
}

async function pressAndRead(page, combo, frames) {
  const before = await page.evaluate(() => window.__submitCount ?? 0);
  const frameCountBefore = frames.length;
  await page.keyboard.press(combo);
  await page.waitForTimeout(120);
  const after = await page.evaluate(() => ({
    value: document.querySelector("textarea#session-input")?.value ?? null,
    submits: window.__submitCount ?? 0,
  }));
  return {
    value: after.value,
    submitted: after.submits > before,
    sentFrame: frames.length > frameCountBefore,
  };
}

async function probeTerm(browser, label, contextOptions, isMac) {
  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  const frames = [];
  await setupMocks(page, (data) => frames.push(data));
  if (isMac) {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
      Object.defineProperty(navigator, "userAgent", {
        get: () =>
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0",
      });
    });
  }
  const pw = await readAppPasswordSource();
  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator('input[type="password"]').fill(await readAppPassword());
  await page.keyboard.press("Enter");
  await page.goto(`${WEB_ORIGIN}/projects/${projectName}/session/${TERM.id}`);
  await page.waitForSelector(".qkey", { timeout: 15000 });
  // 终端输入抽屉默认收起：点展开钮唤出 textarea。
  if ((await page.locator("textarea#session-input").count()) === 0) {
    await page.locator(".xbtn").click();
    await page.waitForSelector("textarea#session-input", { timeout: 10000 });
  }
  await attachSubmitTrace(page);
  const textarea = page.locator("textarea#session-input");
  console.log(`[${label}] (密码源: ${pw})`);

  const results = {};
  const run = async (name, combo) => {
    await textarea.focus();
    await textarea.fill("hi");
    results[name] = await pressAndRead(page, combo, frames);
    console.log(
      `[${label}] ${name}: value=${JSON.stringify(results[name].value)} submitted=${results[name].submitted} sentFrame=${results[name].sentFrame}`,
    );
  };
  await run("plainEnter", "Enter");
  await run("shiftEnter", "Shift+Enter");
  await run("ctrlEnter", "Control+Enter");
  if (isMac) await run("cmdEnter", "Meta+Enter");

  await ctx.close();
  return results;
}

(async () => {
  const browser = await chromium.launch();
  try {
    const desktop = await probeTerm(browser, "desktop", {}, false);
    const desktopMac = await probeTerm(browser, "desktop-mac", {}, true);
    const mobile = await probeTerm(
      browser,
      "mobile",
      {
        isMobile: true,
        hasTouch: true,
        viewport: { width: 390, height: 844 },
        screen: { width: 390, height: 844 },
      },
      false,
    );

    const checks = [
      // 桌面 plain Enter：发送（提交 + 值清空 + 发 input 帧），不换行。
      [
        "T-D1 桌面 plain Enter 发送（不换行）",
        desktop.plainEnter.submitted &&
          desktop.plainEnter.sentFrame &&
          desktop.plainEnter.value === "",
      ],
      [
        "T-D2 桌面 Shift+Enter 换行（不发送）",
        desktop.shiftEnter.value.includes("\n") && !desktop.shiftEnter.submitted,
      ],
      [
        "T-D3 桌面 Ctrl+Enter 换行（不发送）",
        desktop.ctrlEnter.value.includes("\n") && !desktop.ctrlEnter.submitted,
      ],
      [
        "T-M1 Mac Cmd+Enter 换行（不发送）",
        desktopMac.cmdEnter?.value.includes("\n") && !desktopMac.cmdEnter?.submitted,
      ],
      [
        "T-M2 Mac Ctrl+Enter 换行（不发送）",
        desktopMac.ctrlEnter.value.includes("\n") && !desktopMac.ctrlEnter.submitted,
      ],
      [
        "T-P1 手机 plain Enter 换行（不发送）",
        mobile.plainEnter.value.includes("\n") && !mobile.plainEnter.submitted,
      ],
      [
        "T-P2 手机 Ctrl+Enter 换行（不发送）",
        mobile.ctrlEnter.value.includes("\n") && !mobile.ctrlEnter.submitted,
      ],
    ];
    let allPass = true;
    console.log("\n=== 判定 ===");
    for (const [name, pass] of checks) {
      if (!pass) allPass = false;
      console.log(`${name}: ${pass ? "PASS" : "FAIL"}`);
    }
    console.log(`\n总计: ${allPass ? "ALL PASS" : "有 FAIL"}`);
    process.exit(allPass ? 0 : 1);
  } finally {
    await browser.close();
  }
})();
