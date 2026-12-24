// 探针：验证 claude composer 的 Enter 键行为（按形态分族：手机 vs 平板/桌面）。
//
// 桌面 / 平板（实体键盘，任意屏幕方向与窗口宽度）目标：plain Enter 发送（textarea 不换行）
// / Shift+Enter / Ctrl+Enter / Mac Cmd+Enter 换行 + 光标在最后一行换行后自动滚到底。
// 手机（screen 短边 < 600px，软键盘 + 输入法换行）目标：plain Enter 换行 + Ctrl+Enter 换行
// + 卡片内显式 Send 才发送（回归保护）。
//
// 核心断言不依赖 send 是否成功——preventDefault 已阻止换行，与 send 路径无关。
// 密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-claude-composer-enter.mjs
import { chromium } from "@playwright/test";
import { readAppPassword, readAppPasswordSource } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = process.env.PROBE_PROJECT ?? "test";
const fakeSessionId = "agent_probe-composer-enter";

async function setupMocks(page) {
  const session = {
    id: fakeSessionId,
    projectName,
    provider: "claude",
    displayName: "Probe Agent",
    status: "idle",
    createdAt: "2026-07-26T00:00:00.000Z",
  };
  const detail = {
    session,
    availableModels: ["sonnet", "opus", "haiku"],
    availablePermissionModes: ["default", "bypassPermissions"],
  };
  await page.route(
    new RegExp(`/api/projects/${projectName}/agent-sessions/${fakeSessionId}$`),
    (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(detail) }),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [session] }),
    }),
  );
  await page.route(new RegExp("/api/overview$"), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ projectNames: [projectName], candidates: [] }),
    }),
  );
  // WS 全 mock（无 connectToServer）：fake session 不存在于真实 server（upgrade → 404），
  // 7c2f975 起 composer disconnected 时禁用输入——与 e2e claude-windowing 同款：全 mock 使
  // socket open（→ connected → composer enabled），回 pong 防 half-open 自愈关连接。
  await page.routeWebSocket(/claude-stream/, (ws) => {
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* 非 JSON 帧忽略 */
      }
    });
  });
}

// 在 textarea 上挂 bubble 阶段 keydown listener，记录我们的 handler 跑完后 e.defaultPrevented。
// bubble 在 React 合成 onKeyDown（也是 bubble）之后触发，所以 defaultPrevented 反映最终结果。
// 同时监听 form submit：库 handleKeyPress 走 requestSubmit → 触发 form submit 事件；我们的
// composer.send() 不经 form submit。借此区分 plain Enter 走的是"我们的分支"还是"库分支"。
async function attachKeydownTrace(page) {
  await page.evaluate(() => {
    const ta = document.querySelector("[data-composer-float] textarea");
    if (!ta) return;
    ta.addEventListener("keydown", (e) => {
      window.__lastKey = {
        key: e.key,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        defaultPrevented: e.defaultPrevented,
        valueBefore: ta.value,
      };
    });
    window.__formSubmitCount = 0;
    const form = ta.closest("form");
    if (form) form.addEventListener("submit", () => (window.__formSubmitCount += 1));
  });
}

async function pressAndRead(page, combo) {
  const submitBefore = await page.evaluate(() => window.__formSubmitCount ?? 0);
  await page.keyboard.press(combo);
  await page.waitForTimeout(80);
  const { value, submitAfter } = await page.evaluate(() => {
    const ta = document.querySelector("[data-composer-float] textarea");
    return { value: ta ? ta.value : null, submitAfter: window.__formSubmitCount ?? 0 };
  });
  const lastKey = await page.evaluate(() => window.__lastKey);
  return { value, lastKey, formSubmitFired: submitAfter > submitBefore };
}

async function probe(browser, label, contextOptions, isMac) {
  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  await setupMocks(page);

  // 可选：把 navigator.platform 伪装成 Mac，测 Cmd+Enter 换行分支（isMac=true）。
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
  await page.getByLabel("Password").fill(await readAppPassword());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.goto(`${WEB_ORIGIN}/projects/${projectName}/agent-sessions/${fakeSessionId}/claude`);

  const textarea = page.locator("[data-composer-float] textarea").first();
  await textarea.waitFor({ state: "visible", timeout: 15000 });
  await attachKeydownTrace(page);

  const coarse = await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
  const platform = await page.evaluate(() => navigator.platform);
  const screenShortEdge = await page.evaluate(() =>
    Math.min(window.screen.width, window.screen.height),
  );
  console.log(
    `[${label}] (pointer:coarse)=${coarse}  platform=${platform}  screenShortEdge=${screenShortEdge}  (密码源: ${pw})`,
  );

  const results = {};

  // 桌面 plain Enter：应发送，不换行。
  await textarea.focus();
  await textarea.fill("hi");
  results.plainEnter = await pressAndRead(page, "Enter");
  console.log(
    `[${label}] plain Enter: value=${JSON.stringify(results.plainEnter.value)} 含\\n=${results.plainEnter.value.includes("\n")} formSubmit=${results.plainEnter.formSubmitFired}`,
  );

  // Shift+Enter：应换行。
  await textarea.focus();
  await textarea.fill("hi");
  results.shiftEnter = await pressAndRead(page, "Shift+Enter");
  console.log(
    `[${label}] Shift+Enter: value=${JSON.stringify(results.shiftEnter.value)} 含\\n=${results.shiftEnter.value.includes("\n")}`,
  );

  // Cmd+Enter（仅 Mac label）：应换行。
  if (isMac) {
    await textarea.focus();
    await textarea.fill("hi");
    results.cmdEnter = await pressAndRead(page, "Meta+Enter");
    console.log(
      `[${label}] Cmd+Enter: value=${JSON.stringify(results.cmdEnter.value)} 含\\n=${results.cmdEnter.value.includes("\n")} defaultPrevented=${results.cmdEnter.lastKey?.defaultPrevented}`,
    );
  }

  // Ctrl+Enter（所有设备）：应换行。
  await textarea.focus();
  await textarea.fill("hi");
  results.ctrlEnter = await pressAndRead(page, "Control+Enter");
  console.log(
    `[${label}] Ctrl+Enter: value=${JSON.stringify(results.ctrlEnter.value)} 含\\n=${results.ctrlEnter.value.includes("\n")}`,
  );

  // 自动滚动：长内容滚到底、光标在最后一行 → Ctrl+Enter 插入换行后视图仍贴底。
  await textarea.focus();
  await textarea.fill(Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n"));
  await page.evaluate(() => {
    const ta = document.querySelector("[data-composer-float] textarea");
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    ta.scrollTop = ta.scrollHeight;
  });
  await page.keyboard.press("Control+Enter");
  await page.waitForTimeout(120);
  results.scrollFollow = await page.evaluate(() => {
    const ta = document.querySelector("[data-composer-float] textarea");
    return {
      value: ta.value,
      scrollTop: ta.scrollTop,
      maxScrollTop: ta.scrollHeight - ta.clientHeight,
    };
  });
  console.log(
    `[${label}] 换行自动滚动: 含\\n=${results.scrollFollow.value.includes("\n")} scrollTop=${results.scrollFollow.scrollTop} maxScrollTop=${results.scrollFollow.maxScrollTop}`,
  );

  // Send 按钮存在性（移动端回归保护：有输入时应存在 Send）。
  const sendBtn = page.locator(
    '[data-composer-float] button[aria-label="Send"], [data-composer-float] button[aria-label="发送"]',
  );
  await textarea.focus();
  await textarea.fill("hi");
  await page.waitForTimeout(100);
  results.sendCount = await sendBtn.count();
  console.log(`[${label}] 输入"hi"后 Send 按钮数=${results.sendCount}`);

  await ctx.close();
  return { label, coarse, screenShortEdge, ...results };
}

(async () => {
  const browser = await chromium.launch();
  try {
    const desktop = await probe(browser, "desktop", {}, false);
    const desktopMac = await probe(browser, "desktop-mac", {}, true);
    // 误报触屏（hasTouch → coarse=true）的台式机：不受触屏条件影响 → 仍桌面语义。
    const coarseDesktop = await probe(
      browser,
      "coarse-desktop",
      {
        hasTouch: true,
        viewport: { width: 1440, height: 900 },
        screen: { width: 1440, height: 900 },
      },
      false,
    );
    // 手机（screen 短边 390 < 600）→ 移动语义回归保护。
    const mobile = await probe(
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
    // 触屏平板竖屏（iPad 820×1180，短边 820 ≥ 600）：用户接实体键盘要求 Enter 发送。
    const tabletPortrait = await probe(
      browser,
      "tablet-portrait",
      {
        hasTouch: true,
        viewport: { width: 820, height: 1180 },
        screen: { width: 820, height: 1180 },
      },
      false,
    );
    // 桌面窄窗口（窗口 700×800，但屏幕 1440×900）：窗口宽度不影响分族 → Enter 发送。
    const desktopNarrow = await probe(
      browser,
      "desktop-narrow",
      {
        viewport: { width: 700, height: 800 },
        screen: { width: 1440, height: 900 },
      },
      false,
    );

    console.log("\n=== 判定 ===");
    // D1: 桌面 plain Enter 不换行（preventDefault 生效，走 send 分支）。
    const d1 = !desktop.plainEnter.value.includes("\n");
    console.log(
      `D1 桌面 plain Enter 不换行(=发送): ${d1 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktop.plainEnter.value)}, formSubmit=${desktop.plainEnter.formSubmitFired})`,
    );
    // D2: 桌面 Shift+Enter 换行。
    const d2 = desktop.shiftEnter.value.includes("\n");
    console.log(
      `D2 桌面 Shift+Enter 换行: ${d2 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktop.shiftEnter.value)})`,
    );
    // D3: Mac Cmd+Enter 换行。
    const d3 = desktopMac.cmdEnter?.value.includes("\n");
    console.log(
      `D3 Mac Cmd+Enter 换行: ${d3 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktopMac.cmdEnter?.value)}, defaultPrevented=${desktopMac.cmdEnter?.lastKey?.defaultPrevented})`,
    );
    // D4: 桌面有输入即显示 Send（发送按钮两端统一 2026-10-14：不做桌面/移动两套规则）。
    const d4 = desktop.sendCount === 1;
    console.log(
      `D4 桌面有输入时 Send 在（按钮两端统一）: ${d4 ? "PASS" : "FAIL"} (sendCount=${desktop.sendCount})`,
    );
    // D5: 桌面 Ctrl+Enter 换行。
    const d5 = desktop.ctrlEnter.value.includes("\n");
    console.log(
      `D5 桌面 Ctrl+Enter 换行: ${d5 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktop.ctrlEnter.value)})`,
    );
    // D6: 光标在最后一行换行后自动滚到底（换行插入 + 贴底）。
    const d6 =
      desktop.scrollFollow.value.includes("\n") &&
      desktop.scrollFollow.maxScrollTop > 0 &&
      desktop.scrollFollow.scrollTop >= desktop.scrollFollow.maxScrollTop - 1;
    console.log(
      `D6 换行后自动滚到底: ${d6 ? "PASS" : "FAIL"} (scrollTop=${desktop.scrollFollow.scrollTop}, max=${desktop.scrollFollow.maxScrollTop})`,
    );

    // M1: 移动 plain Enter 换行（回归保护）。
    const m1 = mobile.plainEnter.value.includes("\n");
    console.log(
      `M1 移动 plain Enter 换行(回归保护): ${m1 ? "PASS" : "FAIL"} (value=${JSON.stringify(mobile.plainEnter.value)})`,
    );
    // M2: 移动有输入时 Send 存在（回归保护）。
    const m2 = mobile.sendCount === 1;
    console.log(
      `M2 移动 Send 按钮存在(回归保护): ${m2 ? "PASS" : "FAIL"} (sendCount=${mobile.sendCount})`,
    );
    // M3: 移动 Ctrl+Enter 也换行（Ctrl 换行修饰键所有设备生效）。
    const m3 = mobile.ctrlEnter.value.includes("\n");
    console.log(
      `M3 移动 Ctrl+Enter 换行: ${m3 ? "PASS" : "FAIL"} (value=${JSON.stringify(mobile.ctrlEnter.value)})`,
    );

    // C1: 误报触屏的台式机 plain Enter 不换行（=发送）——分族不看触屏条件。
    const c1 = !coarseDesktop.plainEnter.value.includes("\n");
    console.log(
      `C1 误报触屏台式机 plain Enter 不换行(=发送): ${c1 ? "PASS" : "FAIL"} (coarse=${coarseDesktop.coarse}, value=${JSON.stringify(coarseDesktop.plainEnter.value)}, formSubmit=${coarseDesktop.plainEnter.formSubmitFired})`,
    );
    // C2: 该环境同样显示 Send（按钮两端统一，仅 Enter 行为分族）。
    const c2 = coarseDesktop.sendCount === 1;
    console.log(
      `C2 误报触屏台式机 Send 在（按钮两端统一）: ${c2 ? "PASS" : "FAIL"} (coarse=${coarseDesktop.coarse}, sendCount=${coarseDesktop.sendCount})`,
    );
    // T1: 触屏平板竖屏（iPad 820×1180）plain Enter 发送（用户实体键盘需求）。
    const t1 = !tabletPortrait.plainEnter.value.includes("\n");
    console.log(
      `T1 平板竖屏 plain Enter 不换行(=发送): ${t1 ? "PASS" : "FAIL"} (shortEdge=${tabletPortrait.screenShortEdge}, value=${JSON.stringify(tabletPortrait.plainEnter.value)})`,
    );
    // N1: 桌面窄窗口（700 宽，屏幕 1440×900）plain Enter 发送——不看窗口宽度。
    const n1 = !desktopNarrow.plainEnter.value.includes("\n");
    console.log(
      `N1 桌面窄窗口 plain Enter 不换行(=发送): ${n1 ? "PASS" : "FAIL"} (shortEdge=${desktopNarrow.screenShortEdge}, value=${JSON.stringify(desktopNarrow.plainEnter.value)})`,
    );
    // K1: Mac plain Enter 不换行（=发送）——与 Windows/Linux 桌面同等体验。
    const k1 = !desktopMac.plainEnter.value.includes("\n");
    console.log(
      `K1 Mac plain Enter 不换行(=发送): ${k1 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktopMac.plainEnter.value)})`,
    );
    // K2: Mac Shift+Enter 换行。
    const k2 = desktopMac.shiftEnter.value.includes("\n");
    console.log(
      `K2 Mac Shift+Enter 换行: ${k2 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktopMac.shiftEnter.value)})`,
    );
    // K3: Mac Ctrl+Enter 换行（Ctrl 换行修饰键所有设备生效）。
    const k3 = desktopMac.ctrlEnter.value.includes("\n");
    console.log(
      `K3 Mac Ctrl+Enter 换行: ${k3 ? "PASS" : "FAIL"} (value=${JSON.stringify(desktopMac.ctrlEnter.value)})`,
    );

    const allPass =
      d1 && d2 && d3 && d4 && d5 && d6 && m1 && m2 && m3 && c1 && c2 && t1 && n1 && k1 && k2 && k3;
    console.log(`\n总计: ${allPass ? "ALL PASS" : "有 FAIL"}`);
    process.exit(allPass ? 0 : 1);
  } finally {
    await browser.close();
  }
})();
