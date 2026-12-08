// M9 批次 c 探针：桌面快捷键（spec §10.2）+ 05f 审批 Popover。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）：
//   Part 1（1600×1000 桌面，Control 系 = hook 兼容 ⌘/Ctrl）：
//     - ⌘N：左栏创建菜单程序化打开（ActionMenu 半受控）→ Esc 关（Radix 内建）。
//     - ⌘\：分屏（onSplitLeaf → splitLeafWithActiveTab，**复制激活 tab 不新建会话**，
//       用户拍板「分屏仅分屏」606fb1ae）→ 双窗格。
//     - ⌘2 / ⌘1：切窗格（collectLeaves 顺序 + onSelectTab）——焦点态读 localStorage
//       workbenchLayoutV4 的 activeGroupId（两窗格同 ref，URL 不可区分，§29 勿用预置假设）。
//     - ⌘R：会话 WS error 态下触发重连（reconnectKey bump → 会话 WS 重连）。会话 mock 为
//       terminal 形态（SessionDetailRoute 是 ⌘R 信号唯一消费方），WS 用 routeWebSocket 首帧
//       送 error（真实后端 404 只走指数退避，45s 后才进 error 态，⌘R 在 connecting 态被
//       清零——旧断言靠退避竞态偶然通过）。
//     - 05f Popover：sbar 待审批 chip 点击 → .apop（ahd 计数 + 全部允许两段确认 +
//       acard 桌面紧凑单行 + respond POST 逐卡命中）。
//   Part 2（820×1180 中档移动形态）：⌘N 不绑（菜单不出）+ 无 sbar（桌面专属件）。
//
// mock 数据不污染真环境；overview candidate 形状对齐 shared OverviewCandidate（sessionId/type），
// 项目内 session 形状（id）分开构造（批次 b 教训）。用法：bun scripts/probe-v2-m9-c-shortcuts-approval.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";

// overview candidate 形状（shared OverviewCandidate）。
const AGENT_A_OV = {
  type: "agent",
  sessionId: "agent_m9c-1",
  projectName: "proj1",
  provider: "claude",
  displayName: "Probe Agent A",
  status: "running",
  createdAt: "2026-07-26T00:00:00.000Z",
  updatedAt: "2026-07-26T00:00:00.000Z",
};
const TERM_T_OV = {
  type: "terminal",
  sessionId: "term_m9c-1",
  projectName: "proj1",
  displayName: "probe-term",
  status: "running",
  createdAt: "2026-07-26T02:00:00.000Z",
  updatedAt: "2026-07-26T02:00:00.000Z",
};
// 项目内 AgentSession/TerminalSession 形状（id 字段）。mode="terminal" → AgentTerminalPanel
// （SessionDetailRoute = ⌘R 重连信号的唯一消费方；chat 形态走 ChatPanel 不消费）。
const AGENT_A_S = { ...AGENT_A_OV, id: "agent_m9c-1", mode: "terminal" };
const TERM_T_S = { ...TERM_T_OV, id: "term_m9c-1" };
// ApprovalSummary 形状（shared）。
const APPROVALS = [
  {
    projectName: "proj1",
    sessionId: "agent_m9c-1",
    sessionName: "claude·auth",
    runtimeKey: "proj1/agent_m9c-1",
    controlRequestId: "req_1",
    toolName: "Bash",
    inputSummary: "bash · curl https://api.example",
    createdAt: "2026-07-26T03:00:00.000Z",
    runtimeAlive: true,
  },
  {
    projectName: "proj1",
    sessionId: "agent_m9c-1",
    sessionName: "支付联调脚本",
    runtimeKey: "proj1/agent_m9c-1",
    controlRequestId: "req_2",
    toolName: "Bash",
    inputSummary: "git push --force origin main",
    createdAt: "2026-07-26T03:01:00.000Z",
    runtimeAlive: true,
  },
];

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

async function setupMocks(page, state) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: ["proj1"],
        candidates: [AGENT_A_OV],
      }),
    }),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ subtitles: {} }),
    }),
  );
  await page.route(/\/api\/approvals$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ approvals: APPROVALS }),
    }),
  );
  // respond：记数并从快照移除（服务端广播语义——简化为立即移除）。
  await page.route(/\/api\/approvals\/respond$/, (r) => {
    state.respondCalls++;
    const body = r.request().postDataJSON();
    state.responded.add(body.controlRequestId);
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [AGENT_A_S] }),
    }),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${AGENT_A_S.id}$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session: AGENT_A_S,
        availableModels: ["sonnet"],
        availablePermissionModes: ["default"],
      }),
    }),
  );
  await page.route(new RegExp(`/api/projects/proj1/terminal-sessions(?:\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      state.terminalsCreated++;
      return r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ session: TERM_T_S }),
      });
    }
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: state.terminalsCreated > 0 ? [TERM_T_S] : [] }),
    });
  });
  await page.route(/\/api\/projects\/proj1\/agent-history\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ entries: [] }),
    }),
  );
  // approvals WS：mock 帧推送快照（EventTarget on* IDL 见 memory——用 HTTP 轮询兜底即可，
  // 这里直接拒掉 WS（探针内 approvals 靠 REST 初值 + refetchInterval），respond 后快照由
  // route 闭包重算即可满足断言。
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  // 会话 WS（terminal 形态 = agent-sessions/<id>/stream；chat 形态 = claude-stream）：
  // mock 掉不连真实后端，连接即送 error 帧 → SessionDetail 确定性进 error 态。被 mock 的
  // WS 不触发 page.on("websocket")，连接数由 handler 自计。
  await page.routeWebSocket(/(claude-stream|agent-sessions\/[^/]+\/stream)(\?|$)/, (ws) => {
    state.claudeStreamConnects++;
    ws.onMessage(() => {});
    // 延迟再送：socket 未 open 时立即 send 可能丢帧（实测 handler 命中但页面收不到）。
    setTimeout(() => {
      ws.send(
        JSON.stringify({ type: "error", code: "PROBE_WS_ERROR", message: "probe simulated" }),
      );
    }, 100);
  });
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

(async () => {
  const browser = await chromium.launch();
  try {
    console.log("Part 1: 1600×1000 桌面 → ⌘N/⌘\\/⌘1..9/⌘R + 05f 审批 Popover");
    const ctx = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      locale: "zh-CN",
    });
    const page = await ctx.newPage();
    const state = {
      terminalsCreated: 0,
      respondCalls: 0,
      responded: new Set(),
      claudeStreamConnects: 0,
    };
    await setupMocks(page, state);
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(1500);

    // 开第一个窗格（新 context 无持久化 layout）。
    await page.locator("main > div > aside").nth(0).getByText("Probe Agent A").click();
    await page.waitForFunction(() => document.querySelectorAll("[data-drop-group]").length === 1, {
      timeout: 8000,
    });

    // ── ⌘N 创建菜单 ──
    await page.keyboard.press("Control+n");
    await page.waitForTimeout(300);
    ok((await page.getByRole("menu").count()) >= 1, "⌘N 打开左栏创建菜单（ActionMenu 半受控）");
    await page.keyboard.press("Escape");
    // 等退场动画播完 + Radix Presence 卸载（固定 300ms 在冷启动/机器负载下会抢跑，
    // 实测首跑假 FAIL、复跑绿）。
    await page
      .waitForFunction(() => document.querySelectorAll('[role="menu"]').length === 0, null, {
        timeout: 3000,
      })
      .catch(() => {});
    ok((await page.getByRole("menu").count()) === 0, "Esc 关闭创建菜单（Radix 内建）");

    // ── ⌘\ 分屏（复制激活 tab，不新建会话）──
    await page.keyboard.press("Control+\\");
    await page.waitForFunction(() => document.querySelectorAll("[data-drop-group]").length === 2, {
      timeout: 8000,
    });
    ok(state.terminalsCreated === 0, "⌘\\ 分屏不新建会话（splitLeafWithActiveTab 复制语义）");
    ok(
      (await page.evaluate(() => document.querySelectorAll("[data-drop-group]").length)) === 2,
      "⌘\\ 后双窗格",
    );

    // ── ⌘2 / ⌘1 切窗格 ──
    // 两窗格同 ref（agent_m9c-1），URL 不可区分焦点 → 读持久化 layout 的 activeGroupId
    // （leaf id / activeTabId 都来自 localStorage「workbenchLayoutV4」）。
    const readLayout = () =>
      page.evaluate(() => {
        try {
          const raw = localStorage.getItem("workbenchLayoutV4");
          if (!raw) return null;
          const walk = (n, out) => {
            if (!n) return;
            if (n.kind === "leaf") {
              out.push({ id: n.id, activeTabId: n.activeTabId });
              return;
            }
            for (const c of n.children ?? []) walk(c, out);
          };
          const v = JSON.parse(raw);
          const leaves = [];
          walk(v.root, leaves);
          return { activeGroupId: v.activeGroupId, leaves };
        } catch {
          return null;
        }
      });
    await page.waitForTimeout(600);
    const splitLayout = await readLayout();
    ok(
      splitLayout?.leaves.length === 2 &&
        splitLayout.leaves.every((l) => l.activeTabId === "agent_m9c-1"),
      `分屏后两窗格同 ref（${JSON.stringify(splitLayout?.leaves)}）`,
    );
    const leafIds = splitLayout?.leaves.map((l) => l.id) ?? [];
    ok(
      splitLayout?.activeGroupId === leafIds[1],
      `分屏后焦点随新窗格（active=${splitLayout?.activeGroupId}，期望 ${leafIds[1]}）`,
    );
    await page.keyboard.press("Control+1");
    await page.waitForTimeout(400);
    const focus1 = await readLayout();
    ok(
      focus1?.activeGroupId === leafIds[0] && page.url().includes("/session/agent_m9c-1"),
      `⌘1 聚焦第一窗格（active=${focus1?.activeGroupId}，URL ${page.url()}）`,
    );
    await page.keyboard.press("Control+2");
    await page.waitForTimeout(400);
    const focus2 = await readLayout();
    ok(
      focus2?.activeGroupId === leafIds[1] && focus2.activeGroupId !== focus1?.activeGroupId,
      `⌘2 聚焦第二窗格（active=${focus2?.activeGroupId}）`,
    );

    // ── 05f 审批 Popover ──
    await page.locator("main > .sbar").getByText("2 项待审批").click();
    await page.waitForSelector(".apop", { timeout: 5000 });
    await page.waitForTimeout(400); // zoom-in 动画结束后测量（scale 中段 rect 偏小）
    const apopGeo = await page.evaluate(() => {
      const el = document.querySelector(".apop");
      const r = el?.getBoundingClientRect();
      return r ? { w: r.width, cards: el.querySelectorAll(".acard").length } : null;
    });
    ok(apopGeo !== null, "sbar chip 点击 → .apop 打开");
    ok(apopGeo && Math.abs(apopGeo.w - 378) <= 2, `.apop 宽 378px（实际 ${apopGeo?.w}）`);
    ok(apopGeo?.cards === 2, "acard 两卡（桌面紧凑单行）");
    const hotCmd = await page.evaluate(
      () => document.querySelector(".apop .acard .cmd.hot") !== null,
    );
    ok(hotCmd, "危险命令 .hot 高亮（git push）");
    // 全部允许两段确认 → 逐卡 POST。
    await page.locator(".apop .ahd .all").click();
    const confirmTxt = await page.locator(".apop .ahd .all").textContent();
    ok(
      confirmTxt.includes("确认允许 2 项"),
      `全部允许两段确认（实际 ${JSON.stringify(confirmTxt)}）`,
    );
    await page.locator(".apop .ahd .all").click();
    await page.waitForTimeout(600);
    ok(state.respondCalls === 2, `全部允许 = 逐卡 POST ×2（实际 ${state.respondCalls}）`);

    // ── ⌘R 重连（error 态）──
    // claude-stream WS 由 routeWebSocket mock：连上即送 error 帧 → SessionDetail error 态。
    await page.waitForTimeout(800);
    await page.getByText("连接失败").first().waitFor({ timeout: 8000 }); // 双窗格 → 两处
    const connectsBefore = state.claudeStreamConnects;
    await page.keyboard.press("Control+r");
    await page.waitForTimeout(1200);
    ok(
      state.claudeStreamConnects > connectsBefore,
      `⌘R 在 error 态触发重连（WS 尝试 ${connectsBefore} → ${state.claudeStreamConnects}）`,
    );
    await ctx.close();

    console.log("Part 2: 820×1180 中档移动形态 → 快捷键不绑 + 无 sbar");
    const mobile = await browser.newContext({
      viewport: { width: 820, height: 1180 },
      locale: "zh-CN",
    });
    const mp = await mobile.newPage();
    await setupMocks(mp, {
      terminalsCreated: 0,
      respondCalls: 0,
      responded: new Set(),
      claudeStreamConnects: 0,
    });
    await login(mp);
    await mp.goto(`${WEB_ORIGIN}/projects/proj1`);
    await mp.waitForTimeout(1200);
    await mp.keyboard.press("Control+n");
    await mp.waitForTimeout(400);
    ok((await mp.getByRole("menu").count()) === 0, "移动形态 ⌘N 不绑（无创建菜单）");
    ok(
      (await mp.evaluate(() => document.querySelector("main > .sbar"))) === null,
      "移动形态无 sbar（桌面专属件）",
    );
    await mobile.close();

    await browser.close();
    console.log(`\n${passCount} pass, ${failCount} fail`);
    if (failCount > 0) process.exit(1);
  } finally {
    await browser.close();
  }
})();
