// 探针：桌面中栏 session tab ℹ 实例信息（2026-08-17）。进 /projects/proj1 → 左总览点会话卡
// 开 tab → tab chip ℹ 按钮（aria-label=session.instanceInfo.title）→ 点击 → 居中 modal
// （非底部 sheet）显示实例信息字段（name/project/type/model/permission/createdAt/status）。
// 验证三断言：① session tab 有 ℹ 按钮；② 点击弹居中 modal（dialog-content 非 fixed bottom——
// 居中 = left-1/2 top-1/2 未被覆盖）；③ modal 内字段与 mock detail 一致（displayName/provider/model/
// permissionMode/createdAt/status）+ file/git tab 无 ℹ（对照，可选）。
//
// 密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-desktop-instance-info.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

const AGENT = {
  id: "agent_probe-info-1",
  projectName: "proj1",
  provider: "claude",
  displayName: "Probe Info Agent",
  status: "idle",
  createdAt: "2026-08-17T00:00:00.000Z",
  model: "sonnet",
  permissionMode: "default",
  claudeSessionId: "claude-resume-uuid-1234-5678",
};

let allPass = true;
function record(ok, label) {
  if (!ok) allPass = false;
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  return ok;
}

const DESKTOP_CTX = {
  viewport: { width: 1280, height: 900 },
  locale: "zh-CN",
};

async function setupMocks(page) {
  // overview candidates 必须含本 fixture：侧栏行由 ["overview"] 缓存驱动，且
  // sessions-stream 真实帧会整体覆盖该缓存（applyShellsFrame）——不 mock WS 时
  // "Probe Info Agent" 行被真实会话顶掉（verification.md 铁律）。
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: ["proj1"],
        candidates: [{ type: "agent", sessionId: AGENT.id, ...AGENT }],
      }),
    }),
  );
  // WS 路由：Playwright 后注册优先——透传兜底必须先注册，否则真实 sessions-stream
  // 帧会接进来整体覆盖 mock candidates（fixture 行被真实会话顶掉，2026-12-15 实锤）。
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  // sessions-stream 同源帧（与 REST overview candidates 一致）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(
      JSON.stringify({
        type: "sessions",
        sessions: [{ type: "agent", sessionId: AGENT.id, ...AGENT }],
      }),
    );
  });
  // claude-stream：开 session tab 后 composer 建 socket，mock 回 pong（fake session
  // 在真实后端不存在会 404）。
  await page.routeWebSocket(/claude-stream/, (ws) => {
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {}
    });
  });
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [AGENT] }),
    }),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${AGENT.id}$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session: AGENT,
        availableModels: ["sonnet", "opus"],
        availablePermissionModes: ["default", "bypassPermissions"],
      }),
    }),
  );
  await page.route(new RegExp(`/api/projects/proj1/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [] }),
    }),
  );
  // 会话目录行派生源自 getProject（openInfo 内 query）；给真实路径避免依赖后端。
  await page.route(new RegExp(`/api/projects/proj1$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        project: {
          name: "proj1",
          path: "/home/deploy/srv/agents-web",
          homePath: "/home/deploy",
          agentSessionCount: 1,
          terminalSessionCount: 0,
        },
      }),
    }),
  );
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

async function run() {
  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    const ctx = await browser.newContext(DESKTOP_CTX);
    const page = await ctx.newPage();
    await setupMocks(page);
    await login(page);

    console.log("===== 1. 进 /projects/proj1 → 左总览点会话行 → 中栏开 session tab =====");
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    // 行原语 = button.srow2.inst（老「会话卡片」IA 已改行），按 displayName 过滤定位。
    const card = page.locator("button.srow2.inst").filter({ hasText: AGENT.displayName }).first();
    await card.waitFor({ timeout: 8000 });
    await card.click();
    // 点卡片开 tab（活动 group 开新 tab）→ 中栏 group tab 栏出现 session tab chip
    await page.waitForTimeout(500);

    console.log("===== 2. tabstrip 右端 ⋯ → 菜单「实例信息 ›」→ 居中 modal =====");
    // v1.5 批 4 起 TabChip ℹ 退役（instance-area TabChip 注释）：实例信息入口 = tabstrip
    // 右端 ⋯ 会话菜单第一项（v6.3 三区导航区）。菜单项 dispatchEvent（frontend-notes §26：
    // 锚定弹层内 menuitem 的 click 几何判定会被 Radix fixed+transform 弹层误伤）。
    const moreBtn = page.getByRole("button", { name: "更多操作" });
    await moreBtn.waitFor({ timeout: 8000 });
    // 菜单触发 ⋯ 图标 = 16px 档（与文件 tab ⋯ / 行菜单同档）。历史回归：会话 tab 曾
    // 误用结构钮 12px 档（Phosphor 三点在该尺寸下 ~1.7px/点，看起来像没有图标，
    // 2026-12-16 用户反馈）——几何断言锁住修复值防回潮。
    const moreIconW = await moreBtn.evaluate((btn) => {
      const svg = btn.querySelector("svg");
      return svg ? Math.round(svg.getBoundingClientRect().width) : null;
    });
    record(moreIconW === 16, `⋯ 图标 16px 档（got ${moreIconW}px）`);
    // 层叠回归（与 16px 同批真机反馈「还是看不到」的真根因）：⋯ 触发器经 glisse
    // ContextMenu 的 display:contents 包裹（无盒 → position/z-index 对包装层无效），
    // 按钮自身 position:static；玻璃层若为默认 z-index（auto/absolute 画在流内非定位
    // 内容之上），backdrop-filter blur + wash 会把 2px 三点糊没。契约 = 玻璃层负
    // z-index（在 .tabstrip 这个 stacking context 内画在根背景之上、流内内容之下）。
    const tabLayers = await page.evaluate(() => {
      const strip = document.querySelector(".tabstrip");
      const glass = strip?.querySelector(":scope > .glass-edge");
      const stripCs = strip ? getComputedStyle(strip) : null;
      const glassCs = glass ? getComputedStyle(glass) : null;
      return {
        stripPosition: stripCs?.position ?? null,
        stripZIndex: stripCs?.zIndex ?? null,
        glassZIndex: glassCs?.zIndex ?? null,
      };
    });
    record(
      tabLayers.glassZIndex === "-1" &&
        tabLayers.stripPosition === "relative" &&
        tabLayers.stripZIndex === "20",
      `tabstrip 玻璃层负 z-index（glass=${tabLayers.glassZIndex}，` +
        `strip=${tabLayers.stripPosition}/${tabLayers.stripZIndex}）`,
    );
    await moreBtn.click({ timeout: 5000 });
    const infoItem = page.getByRole("menuitem", { name: /实例信息/ });
    await infoItem.waitFor({ timeout: 5000 });
    record(true, "⋯ 会话菜单含「实例信息 ›」项（TabChip ℹ 退役后入口）");
    await infoItem.dispatchEvent("click");

    // 居中 modal 断言：信息弹窗桌面形态已由 Radix Dialog 迁为 glisse Dialog（原生
    // <dialog class="lg-dialog">，Batch 4 家族；dialog 自身铺满视口，卡片 = .lg-dialog-card）。
    // 居中断言口径 = 卡片矩形中心 ≈ 视口中心，且非底部 sheet 形态（无贴底）。
    // 按标题过滤而非 .last()：第 4 段会在其上叠 RuntimeConfigDialog（第二个 open dialog），
    // .last() 是动态求值的，一旦第二层出现就会漂移到新卡上（2026-12-15 实测）。
    // 标题 = 会话名（第八轮批次 2a：h2 单点展示 displayName），不是「实例信息」文案。
    const dialog = page
      .locator("dialog.lg-dialog[open]")
      .filter({ has: page.locator(".lg-dialog-title", { hasText: AGENT.displayName }) });
    await dialog.waitFor({ timeout: 5000 });
    const position = await dialog.evaluate((el) => {
      const card = el.querySelector(".lg-dialog-card");
      if (!card) return { hasCard: false };
      const rect = card.getBoundingClientRect();
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      const centerDx = Math.abs(rect.left + rect.width / 2 - viewportW / 2);
      const centerDy = Math.abs(rect.top + rect.height / 2 - viewportH / 2);
      return {
        hasCard: true,
        isCentered: centerDx <= 2 && centerDy <= 2,
        inViewport: rect.top >= 0 && rect.bottom <= viewportH,
        isBottomSheet: rect.bottom > viewportH - 8,
      };
    });
    record(position.hasCard === true, "modal 卡片 = glisse .lg-dialog-card");
    record(position.isBottomSheet === false, "非底部 sheet（卡片不贴视口底）");
    record(position.isCentered && position.inViewport, "居中卡片（矩形中心 ≈ 视口中心）");

    console.log("===== 3. modal 字段与 mock detail 一致 =====");
    const bodyText = (await dialog.textContent()) ?? "";
    for (const expected of [
      AGENT.displayName,
      "proj1",
      "Claude",
      AGENT.model,
      AGENT.permissionMode,
      AGENT.claudeSessionId,
    ]) {
      record(bodyText.includes(expected), `modal 含字段值 ${expected}`);
    }
    // resume id wrap 展示：value 不 truncate（scrollWidth ≤ clientWidth，无溢出截断）+ label 行存在
    const resumeWrap = await dialog.evaluate((el) => {
      const dds = Array.from(el.querySelectorAll("dd"));
      const dd = dds.find((n) => (n.textContent ?? "").includes("claude-resume-uuid"));
      if (!dd) return { found: false, notTruncated: false };
      return { found: true, notTruncated: dd.scrollWidth <= dd.clientWidth };
    });
    record(resumeWrap.found && resumeWrap.notTruncated, "resume id 完整展示（wrap 不 truncate）");

    console.log("===== 4. ℹ 浮层「模型」行下钻 → RuntimeConfigDialog（glisse Dialog）=====");
    // 模型/权限/effort 三设置行（InfoField.onSelect = role=button）点开 RuntimeConfigDialog。
    // 2026-12-15 该弹窗由 Radix Dialog 迁 glisse Dialog：Radix modal 的 body `hideOthers`
    // 会把叠在其上的原生 dialog（effort running 确认框等）整树置 aria-hidden——迁移后
    // 两层原生 dialog 同处 top layer、互不遮蔽（下方 aria-hidden 断言锁住这一动机）。
    const modelRow = dialog.getByRole("button", { name: /模型|Model/ }).first();
    await modelRow.waitFor({ timeout: 5000 });
    await modelRow.click();
    const runtimeDialog = page
      .locator("dialog.lg-dialog[open]")
      .filter({ has: page.locator(".lg-dialog-title", { hasText: "模型" }) })
      .last();
    await runtimeDialog.waitFor({ timeout: 5000 });
    record(
      (await page.locator("dialog.lg-dialog[open]").count()) === 2,
      "RuntimeConfigDialog 叠开（ℹ 浮层 + 模型卡 = 2 个 open dialog）",
    );
    const runtimeText = (await runtimeDialog.textContent()) ?? "";
    record(
      runtimeText.includes("Sonnet") && runtimeText.includes("Opus"),
      "模型卡选项 = availableModels 两档（Sonnet / Opus）",
    );
    const runtimeHidden = await runtimeDialog.evaluate((el) => {
      for (let n = el; n; n = n.parentElement) {
        if (n.getAttribute?.("aria-hidden") === "true") return true;
      }
      return false;
    });
    record(!runtimeHidden, "模型卡不在 aria-hidden 子树下（Radix hideOthers 已随迁移消除）");
    // 取消 = glisse Dialog actions 里的 Button（t("cancel")）。
    await runtimeDialog
      .locator(".lg-dialog-actions")
      .getByRole("button", { name: "取消", exact: true })
      .click();
    await page.waitForTimeout(400);
    record(
      (await page.locator("dialog.lg-dialog[open]").count()) === 1,
      "点「取消」只关模型卡（ℹ 浮层仍在 = 1 个 open dialog）",
    );

    console.log("===== 5. Esc 关闭 modal =====");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const stillOpen = await page.locator("dialog.lg-dialog[open]").count();
    record(stillOpen === 0, "Esc 后 modal 关闭");
    await ctx.close();
  } finally {
    await browser.close();
  }
}

(async () => {
  await run();
  console.log(`\n总计: ${allPass ? "ALL PASS" : "有 FAIL"}`);
  process.exit(allPass ? 0 : 1);
})();
