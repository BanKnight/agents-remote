// v1.5 批 7 探针：多端骨架与杂项（spec §4.1:118 / §4.7:182 / §6.2:237 / §9:327-328）。
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）：
//   Part 1（移动 390×844 终端会话）：输入抽屉默认收起——.qkey 快捷键条常驻贴底、textarea
//          不渲染；展开钮（.xbtn aria-label「展开输入」）唤出双行 composer（textarea 回归 +
//          ⏎ 行）；再点收回；reload 后收起态保持（atomFamily per type 持久化，terminal 档）。
//   Part 2（桌面 1600×1000）：会话类型图标统一（spec §6.2）——侧栏 agent 行行首 .sicon
//          fill 身份位图标 + 状态点移名称后（sicon < 名 < dot2 顺序）；terminal 行
//          terminal-window-fill；footnav 插件钮 puzzle；中栏 TabChip DOM 顺序 = marker <
//          label < statusDot。图标内容用 Phosphor 生成物 body 的 path 片段断言（版本锁定）。
//   Part 3（桌面 1400×900 agent 会话）：子 agent 概览条——≥2 计数条「n 个子 agent · m 运行
//          中」点按展开 .slist 列表卡；行点按 = 跳转 + 一次性展开信号（body 展开恢复，概览
//          条展开态不变）；tool_result 到达 → 完成行置灰置底 + running 归零自动折叠回
//          「n 个子 agent 已完成」；新 user 消息落地 → 概览条清空（回合边界，spec「新回合
//          开始时清空」）。Part 3b：异步 Agent 启动（isAsync/async_launched 回执）保持运行
//          中（不误判完成），task_notification 终态后才折叠 body 并展示完成报告与统计。
//
// mock 三铁律：形状对齐 shared；approvals/stream abort（铁律③）；routeWebSocket 纯 mock
// （终端 stream 直连真实 api 会 ensureRunning tmux，探针禁开真实进程——只删自建数据纪律）。
// 用法：bun scripts/probe-v15-batch7-skeleton.mjs
import { chromium } from "@playwright/test";
import { PHOSPHOR_ICONS } from "../web/src/assets/icons.ts";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

const AGENT = {
  id: "agent_b7-1",
  projectName: "proj1",
  provider: "claude",
  displayName: "Probe Agent",
  status: "running",
  createdAt: "2026-10-06T00:00:00.000Z",
};
const CODEX = {
  // id 前缀必须 agent_（inferSessionTypeFromId 只认 agent_/terminal_ 前缀判面板类型；
  // provider 字段才区分 claude/codex 面板路由）。同 agent 档 = 输入抽屉默认展开。
  id: "agent_b7-2",
  projectName: "proj1",
  provider: "codex",
  displayName: "Probe Codex",
  status: "idle",
  codexThreadId: "thread_b7",
  createdAt: "2026-10-06T02:00:00.000Z",
};
const TERM = {
  id: "terminal_b7-1",
  projectName: "proj1",
  displayName: "probe-term",
  status: "running",
  createdAt: "2026-10-06T01:00:00.000Z",
};
// 图标 body 特征片段（scripts/build-icons.mjs 生成物；2026-12-03 起 Phosphor 单族双字重，
// 片段直接取自生成物，避免手抄 path 随字形换代过期）。
/** body → path d 前缀（DOM 侧读的是 d 属性，不是带标签的 innerHTML）。 */
const dOf = (key) => PHOSPHOR_ICONS[key].body.match(/d="([^"]+)"/)?.[1].slice(0, 24) ?? "";
const ICON_SIGNS = {
  sparkles: dOf("sparkle"),
  puzzle: dOf("puzzle-piece-fill"),
  // 侧栏行首 IconTile 走身份位 fill 字重（Terminal InstanceTile → ShellIcon weight=fill）。
  terminal: dOf("terminal-window-fill"),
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

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1200);
}

/** 会话域公共 mock：overview / pinned / approvals（REST + WS abort）。 */
async function setupShellMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: ["proj1"],
        candidates: [
          { ...AGENT, sessionId: AGENT.id, type: "agent" },
          { ...CODEX, sessionId: CODEX.id, type: "agent" },
          { ...TERM, sessionId: TERM.id, type: "terminal" },
        ],
      }),
    ),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
}

/** Part 1：终端会话域（列表 + 详情 + 纯 mock stream WS——不开真实 tmux）。 */
async function setupTerminalMocks(page) {
  await setupShellMocks(page);
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(json([{ name: "proj1", path: "/srv/projects/proj1" }])),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [TERM] })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions\/terminal_b7-1$/, (r) =>
    r.fulfill(json({ session: TERM })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [AGENT] })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/agent_b7-2$/, (r) =>
    r.fulfill(json({ session: CODEX, availableModels: [], availablePermissionModes: [] })),
  );
  // 纯 mock（不 connectToServer）：xterm 空白渲染但不开真实终端进程。
  await page.routeWebSocket(/\/stream/, () => {});
}

/** Part 3：agent 会话域（详情 + auto-retry + mock claude-stream WS 收集器）。 */
async function setupAgentMocks(page) {
  await setupShellMocks(page);
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(json([{ name: "proj1", path: "/srv/projects/proj1" }])),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [AGENT] })),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/agent_b7-1$/, (r) =>
    r.fulfill(
      json({ session: AGENT, availableModels: ["sonnet"], availablePermissionModes: ["default"] }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/agent_b7-1\/auto-retry\/status$/, (r) =>
    r.fulfill(json({ scheduled: false })),
  );
  const sockets = [];
  await page.routeWebSocket(/claude-stream$/, (ws) => {
    sockets.push(ws);
  });
  return { socketsRef: () => sockets };
}

/** Part 3 注入：2 turn 撑上下文 → 同回合 2 个 running 子 agent（head + body）。
 * 顺序铁律：agent-container 必须在最后一条 user 消息之后（回合边界，见
 * claude-subagent-overview.tsx 头注释）。 */
function seedTwoAgents(socket) {
  const send = (d) => socket.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  for (let i = 0; i < 2; i++) {
    send({
      type: "user",
      uuid: `uuid-b7-u${i}`,
      message: {
        id: `msg-b7-u${i}`,
        role: "user",
        content: [{ type: "text", text: `第 ${i + 1} 轮提问` }],
      },
    });
    send({
      type: "assistant",
      uuid: `uuid-b7-a${i}`,
      message: {
        id: `msg-b7-a${i}`,
        role: "assistant",
        content: [{ type: "text", text: `第 ${i + 1} 轮回答` }],
      },
    });
  }
  for (const [n, subType, desc] of [
    [1, "Explore", "扫描收敛路径"],
    [2, "Bash", "运行构建脚本"],
  ]) {
    send({
      type: "assistant",
      uuid: `uuid-b7-agent${n}`,
      message: {
        id: `msg-b7-agent${n}`,
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: `toolu-b7-${n}`,
            name: "Agent",
            input: { subagent_type: subType, description: desc },
          },
        ],
      },
    });
    send({
      type: "assistant",
      uuid: `uuid-b7-agent${n}-body`,
      parent_tool_use_id: `toolu-b7-${n}`,
      message: {
        id: `msg-b7-agent${n}-body`,
        role: "assistant",
        content: [{ type: "text", text: `子任务${n}仍在工作` }],
      },
    });
  }
}

/** Part 3b 注入：异步 Agent（启动回执 isAsync/async_launched 只是 ack，不是完成）。
 * 调用方须已在本回合发过 user 消息（Part 3b 复用 P3-14 的新回合），本函数只追加 Agent 帧。 */
function seedAsyncAgent(socket) {
  const send = (d) => socket.send(JSON.stringify(d));
  send({
    type: "assistant",
    uuid: "uuid-b7-async-agent",
    message: {
      id: "msg-b7-async-agent",
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu-b7-async",
          name: "Agent",
          input: { subagent_type: "Explore", description: "后台异步扫描" },
        },
      ],
    },
  });
  send({
    type: "assistant",
    uuid: "uuid-b7-async-body",
    parent_tool_use_id: "toolu-b7-async",
    message: {
      id: "msg-b7-async-body",
      role: "assistant",
      content: [{ type: "text", text: "异步子任务仍在后台工作" }],
    },
  });
  // 启动回执（tool_use_result envelope）——CLI v2.1.325 异步启动形状。
  send({
    type: "user",
    uuid: "uuid-b7-async-ack",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu-b7-async",
          content: "Async agent launched successfully.\nagentId: task-b7-async",
        },
      ],
    },
    tool_use_result: {
      isAsync: true,
      status: "async_launched",
      agentId: "task-b7-async",
      description: "后台异步扫描",
      resolvedModel: "claude-sonnet-5-5",
    },
  });
  send({
    type: "system",
    subtype: "task_progress",
    task_id: "task-b7-async",
    tool_use_id: "toolu-b7-async",
    description: "后台异步扫描",
    subagent_type: "Explore",
    usage: { total_tokens: 1200, tool_uses: 2, duration_ms: 4000 },
    last_tool_name: "Bash",
  });
  // 回合结束：后台异步 Agent 仍应保持 running（不被 turn-end 标完成/中断）。
  send({ type: "result", subtype: "success" });
}

(async () => {
  const browser = await chromium.launch();
  try {
    // ─────────────── Part 1 移动终端：输入抽屉默认收起 ───────────────
    console.log("\n=== Part 1: 移动终端输入抽屉（390×844，默认收起 spec §4.7:182）===");
    const ctx1 = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
    });
    const p1 = await ctx1.newPage();
    p1.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 400)));
    await setupTerminalMocks(p1);
    await login(p1);
    await p1.goto(`${ORIGIN}/projects/proj1/session/terminal_b7-1`);
    await p1.waitForSelector(".qkey", { timeout: 10000 });

    const collapsedGeom = await p1.evaluate(() => {
      const q = document.querySelector(".qkey");
      const qs = q ? getComputedStyle(q) : null;
      const x = document.querySelector(".xbtn");
      return {
        qkeys: document.querySelectorAll(".qkey").length,
        textarea: document.querySelectorAll("textarea#session-input").length,
        xbtn: x?.getBoundingClientRect() ?? null,
        xbtnExpanded: x?.getAttribute("aria-expanded"),
        xbtnLabel: x?.getAttribute("aria-label"),
        // 2026-12-10 二轮（用户：「只有 glisse 才能提供玻璃材质」）：快捷键与展开钮
        // = glisse Button（lg-glass 玻璃材质），项目侧只校键块几何/字面。
        qkeyGlass: q
          ? q.classList.contains("lg-glass") && q.classList.contains("lg-button")
          : false,
        qkeyRadius: qs?.borderRadius ?? null,
        qkeyFont: qs?.fontFamily ?? null,
        qkeyBackdrop: qs?.backdropFilter ?? null,
        xbtnGlass: x ? x.classList.contains("lg-glass") : false,
      };
    });
    ok(collapsedGeom.qkeys >= 8, `P1-1 收起态 .qkey 快捷键条常驻（${collapsedGeom.qkeys} 键 ≥ 8）`);
    ok(
      collapsedGeom.textarea === 0,
      `P1-2 默认收起 → textarea 不渲染（count ${collapsedGeom.textarea}）`,
    );
    ok(
      collapsedGeom.xbtn !== null && collapsedGeom.xbtnExpanded === "false",
      "P1-3 .xbtn 展开钮在场 aria-expanded=false",
    );
    ok(
      collapsedGeom.xbtnLabel === "展开输入",
      `P1-4 aria-label「展开输入」（实际 ${collapsedGeom.xbtnLabel}）`,
    );
    ok(
      collapsedGeom.xbtn !== null &&
        collapsedGeom.xbtn.width >= 30 &&
        collapsedGeom.xbtn.width <= 40 &&
        collapsedGeom.xbtn.height >= 28 &&
        collapsedGeom.xbtn.height <= 38,
      `P1-5 .xbtn 尺寸 ≈ 32×32（glisse icon-only；实际 ${collapsedGeom.xbtn?.width}×${collapsedGeom.xbtn?.height}）`,
    );
    // 2026-12-10 二轮用户纠正（「只有 glisse 才能提供玻璃材质」）：快捷键与展开钮必须是
    // glisse Button（lg-glass + backdrop 模糊），键块几何走 tile 圆角 + mono 字面。
    ok(
      collapsedGeom.qkeyGlass && collapsedGeom.xbtnGlass,
      `P1-5b 快捷键/展开钮 = glisse Button 玻璃（qkey ${collapsedGeom.qkeyGlass} / xbtn ${collapsedGeom.xbtnGlass}）`,
    );
    ok(
      collapsedGeom.qkeyRadius === "10px" &&
        (collapsedGeom.qkeyBackdrop ?? "").includes("blur") &&
        /mono/i.test(collapsedGeom.qkeyFont ?? ""),
      `P1-5c .qkey 几何/字面（radius ${collapsedGeom.qkeyRadius} / backdrop ${collapsedGeom.qkeyBackdrop} / font ${collapsedGeom.qkeyFont?.slice(0, 40)}）`,
    );

    // 展开：textarea 回归 + ⏎ 提交行 + 快捷键条仍在（常驻上移不消失）。
    await p1.locator(".xbtn").click();
    await p1.waitForTimeout(300);
    const expandedGeom = await p1.evaluate(() => ({
      qkeys: document.querySelectorAll(".qkey").length,
      textarea: document.querySelectorAll("textarea#session-input").length,
      submit: [...document.querySelectorAll('form button[type="submit"]')].length,
      xbtnExpanded: document.querySelector(".xbtn")?.getAttribute("aria-expanded"),
      xbtnLabel: document.querySelector(".xbtn")?.getAttribute("aria-label"),
    }));
    ok(expandedGeom.textarea === 1, "P1-6 展开态 textarea#session-input 渲染");
    ok(expandedGeom.submit === 1, "P1-7 展开态双行 composer 的提交钮在");
    // v1.6 send2 换装（workspace-terminal-input ③）：28×28 r12 主色方形 + 白 arrow-up，
    // 与会话版 composer-actions 同源形态；itext 纯 mono 无 $ 提示符。
    const sendBtn = p1.locator('form button[type="submit"]');
    ok(
      (await sendBtn.getAttribute("class"))?.includes("send2") === true,
      "P1-7b 发送钮 = .send2 形态",
    );
    const sendBox = await sendBtn.boundingBox();
    ok(
      sendBox !== null && Math.abs(sendBox.width - 28) <= 1 && Math.abs(sendBox.height - 28) <= 1,
      `P1-7c send2 28×28（实际 ${sendBox?.width}×${sendBox?.height}）`,
    );
    const sendGeo = await sendBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        radius: s.borderRadius,
        bg: s.backgroundColor,
        svg: el.querySelector("svg") !== null,
      };
    });
    ok(
      sendGeo.radius === "999px" && sendGeo.bg !== "rgba(0, 0, 0, 0)" && sendGeo.svg === true,
      `P1-7d send2 pill 实心底 + svg 图标（${JSON.stringify(sendGeo)}）`,
    );
    const hasDollar = await p1.evaluate(() => {
      const row = document.querySelector("textarea#session-input")?.parentElement;
      return row?.textContent?.includes("$") ?? false;
    });
    ok(
      hasDollar === false,
      "P1-7e itext 行无 $ 提示符（字体已随批对齐 agent sans，断言只查提示符）",
    );
    ok(expandedGeom.qkeys >= 8, `P1-8 展开态快捷键条仍在（${expandedGeom.qkeys} 键，上移不消失）`);
    ok(
      expandedGeom.xbtnExpanded === "true" && expandedGeom.xbtnLabel === "收回输入",
      `P1-9 展开钮翻转（aria-expanded=true / aria-label「${expandedGeom.xbtnLabel}」）`,
    );
    // 口径对齐 agent composer（2026-10-14 真机反馈「终端高度明显比 agent 高」）：空隙结构
    // 同构——textarea 自带 pt-2.5/pb-1、卡片零纵向 padding、底行 h-9；空态卡高 = claude 卡
    // 108px 口径（旧结构卡 py-2 包裹时为 120px、文字下方空白多 14px）。
    const alignGeo = await p1.evaluate(() => {
      const ta = document.querySelector("textarea#session-input");
      const card = ta?.closest("form")?.firstElementChild;
      const row = ta?.parentElement?.nextElementSibling;
      const cs = (el) => (el ? getComputedStyle(el) : null);
      return {
        cardPt: cs(card)?.paddingTop,
        taPt: cs(ta)?.paddingTop,
        taPb: cs(ta)?.paddingBottom,
        rowH: row ? row.getBoundingClientRect().height : null,
      };
    });
    ok(
      alignGeo.cardPt === "0px" &&
        alignGeo.taPt === "10px" &&
        alignGeo.taPb === "4px" &&
        Math.abs((alignGeo.rowH ?? 0) - 36) < 0.6,
      `P1-9b composer 空隙结构同构 agent（card-pt=${alignGeo.cardPt} ta=${alignGeo.taPt}/${alignGeo.taPb} row-h=${alignGeo.rowH}）`,
    );

    // 收回：textarea 消失、快捷键条保留。
    await p1.locator(".xbtn").click();
    await p1.waitForTimeout(300);
    const recollapsed = await p1.evaluate(() => ({
      qkeys: document.querySelectorAll(".qkey").length,
      textarea: document.querySelectorAll("textarea#session-input").length,
    }));
    ok(recollapsed.textarea === 0, "P1-10 再点收回 → textarea 消失");
    ok(recollapsed.qkeys >= 8, "P1-11 收回后快捷键条仍常驻");

    // 持久化：reload 后收起态保持（atomFamily per type，terminal 档默认 true）。
    await p1.reload();
    await p1.waitForSelector(".qkey", { timeout: 10000 });
    await p1.waitForTimeout(400);
    const afterReload = await p1.evaluate(
      () => document.querySelectorAll("textarea#session-input").length,
    );
    ok(afterReload === 0, `P1-12 reload 后收起态保持（textarea count ${afterReload}）`);

    // xterm 滚动条隐藏守卫（2026-10-14 真机反馈「终端区域出现滚动条，明显不应该」）：
    // 滚动条真身 = xterm 6 内置 vscode 浮层滚动条（.xterm-scrollable-element > .scrollbar，
    // scrollback 有滚动量时 slider 浮现）+ .xterm-viewport 原生条（Linux/Win 经典滚动条环境）。
    // 本项目滚动语义 = 滚轮/触摸全走 tmux copy-mode（frontend-notes §6），本地滚动条是纯
    // 视觉噪音 → v2-primitives 终端段 CSS 双隐藏。mock 环境即可断言 computed。
    const sbGuard = await p1.evaluate(() => {
      const bar = document.querySelector(".xterm .xterm-scrollable-element > .scrollbar");
      const vp = document.querySelector(".xterm-viewport");
      if (!bar || !vp) return { bar: "missing", sbw: "missing" };
      return {
        bar: getComputedStyle(bar).display,
        sbw: getComputedStyle(vp).scrollbarWidth,
      };
    });
    ok(
      sbGuard.bar === "none" && sbGuard.sbw === "none",
      `P1-12b xterm 滚动条隐藏（scrollbar display=${sbGuard.bar} / viewport scrollbar-width=${sbGuard.sbw}）`,
    );

    // agent（codex 形态）默认展开（分族语义：spec 只约束终端默认收起；agent 档默认 false
    // 与旧行为一致）。codex 会话复用同一 mock 域。
    await p1.goto(`${ORIGIN}/projects/proj1/session/agent_b7-2`);
    await p1.waitForTimeout(1500);
    const agentDrawer = await p1.evaluate(() => ({
      // codex 拆独立路由组件（CodexSessionDetailRoute）后主输入无 #session-input id——
      // 改断 composer 浮卡锚（probe-composer-container 同款）。
      textarea: document.querySelectorAll("[data-composer-float] textarea").length,
    }));
    ok(
      agentDrawer.textarea === 1,
      `P1-13 codex 会话输入抽屉默认展开（composer textarea count ${agentDrawer.textarea}）`,
    );
    await ctx1.close();

    // ─────────────── Part 2 桌面：会话类型图标统一 ───────────────
    console.log("\n=== Part 2: 桌面会话类型图标（1600×1000，spec §6.2）===");
    const ctx2 = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      locale: "zh-CN",
    });
    const p2 = await ctx2.newPage();
    p2.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 400)));
    await setupTerminalMocks(p2);
    await login(p2);
    await p2.goto(`${ORIGIN}/projects/proj1`);
    await p2.waitForTimeout(1800);

    const rowGeom = await p2.evaluate(
      ([signs]) => {
        const rows = [...document.querySelectorAll("aside button")].filter((b) =>
          /Probe Agent|probe-term/.test(b.textContent ?? ""),
        );
        const agentRow = rows.find((b) => (b.textContent ?? "").includes("Probe Agent"));
        const termRow = rows.find((b) => (b.textContent ?? "").includes("probe-term"));
        const describe = (row) => {
          if (!row) return null;
          // 2026-12-05 列表单源：行首图标 = IconTile `.sicon`（instance-area InstanceTile），
          // 旧 `.dicon` 行首图标契约已退役。
          const sicon = row.querySelector(".sicon svg");
          const kids = [...row.children];
          // §4.8 统一行形：dot2 收进 InstanceRowTrail（row 的孙辈），直接子序拿不到——
          // order 改按「行内关键槽位锚点」的文档序序列化（sicon → 名字 → dot2）。
          const anchors = [
            row.querySelector(".sicon"),
            row.querySelector(".min-w-0"),
            row.querySelector(".dot2"),
          ]
            .filter((el) => el !== null)
            .sort((a, b) =>
              a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
            );
          return {
            // 2026-11-02 品牌件批：agent 行 sicon = ProviderIcon（data-provider-icon 锚点）。
            diconProvider: row
              .querySelector(".sicon [data-provider-icon]")
              ?.getAttribute("data-provider-icon"),
            diconSign: sicon
              ? [...sicon.querySelectorAll("path, rect")]
                  .map((p) => p.getAttribute("d") ?? "")
                  .join(" ")
                  .slice(0, 200)
              : null,
            diconFirst: kids[0]?.classList.contains("sicon") ?? false,
            order: anchors.map((el) => el.classList[0] ?? el.tagName).join("|"),
          };
        };
        return {
          agent: describe(agentRow),
          term: describe(termRow),
          signs,
        };
      },
      [[ICON_SIGNS.sparkles, ICON_SIGNS.terminal]],
    );
    ok(rowGeom.agent !== null, "P2-1 侧栏 agent 行在场");
    ok(
      rowGeom.agent?.diconProvider === "claude",
      "P2-2 agent 行 .sicon = 品牌件 claude（2026-11-02 品牌化，data-provider-icon 锚点）",
    );
    ok(rowGeom.agent?.diconFirst ?? false, "P2-3 agent 行 .sicon 行首（图标在名称前）");
    ok(
      typeof rowGeom.agent?.order === "string" &&
        rowGeom.agent.order.indexOf("sicon") < rowGeom.agent.order.indexOf("dot2"),
      `P2-4 agent 行顺序 sicon < dot2（状态点随名称后；实际 ${rowGeom.agent?.order}）`,
    );
    ok(rowGeom.term !== null, "P2-5 侧栏 terminal 行在场");
    ok(
      rowGeom.term?.diconSign?.includes(ICON_SIGNS.terminal) ?? false,
      "P2-6 terminal 行 .sicon = terminal-window",
    );

    // footnav 插件钮 = puzzlepiece（spec §3.5/§6.2）。
    const puzzleBtn = await p2.evaluate((sign) => {
      const btns = [...document.querySelectorAll("aside button")];
      const hit = btns.find((b) => b.querySelector("svg")?.innerHTML.includes(sign));
      return hit ? (hit.textContent?.trim() ?? "") : null;
    }, ICON_SIGNS.puzzle);
    ok(puzzleBtn !== null, "P2-7 footnav 插件钮 = puzzle 图标（body 特征命中）");
    ok((puzzleBtn ?? "").includes("插件"), `P2-8 插件钮文本「插件」（实际 ${puzzleBtn}）`);

    // TabChip DOM 顺序 = marker < label button < statusDot（进会话现场开 tab）。
    await p2.goto(`${ORIGIN}/projects/proj1/session/agent_b7-1`);
    await p2.waitForTimeout(1500);
    const chipOrder = await p2.evaluate(() => {
      const chip = document.querySelector(".tb");
      if (!chip) return null;
      const svg = chip.querySelector("svg");
      const btn = chip.querySelector("button");
      const dot = chip.querySelector('span[role="img"]'); // statusDot（h-1.5 圆点，无 .dot2 类）
      const rel = (el) => (el ? [...chip.children].findIndex((k) => k.contains(el)) : -1);
      return {
        hasSvg: !!svg,
        svgSign: svg
          ? (svg.getAttribute("d") ?? "") +
            [...svg.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "").join(" ")
          : "",
        svgProvider: chip.querySelector("[data-provider-icon]")?.getAttribute("data-provider-icon"),
        order: { svg: rel(svg), btn: rel(btn), dot: rel(dot) },
      };
    });
    ok(
      chipOrder !== null && chipOrder.hasSvg,
      "P2-9 TabChip 行首 marker svg 在（§6.2 marker 回归）",
    );
    ok(
      chipOrder?.svgProvider === "claude",
      "P2-10 TabChip marker = 品牌件 claude（agent 会话，2026-11-02 品牌化）",
    );
    ok(
      chipOrder !== null &&
        chipOrder.order.svg >= 0 &&
        chipOrder.order.svg < chipOrder.order.btn &&
        chipOrder.order.btn < chipOrder.order.dot,
      `P2-11 TabChip 顺序 marker < label < statusDot（实际 ${JSON.stringify(chipOrder?.order)}）`,
    );
    await ctx2.close();

    // ─────────────── Part 3 agent 会话：子 agent 概览条 ───────────────
    console.log("\n=== Part 3: 子 agent 概览条（1400×900，spec §4.1:118）===");
    const ctx3 = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      locale: "zh-CN",
    });
    const p3 = await ctx3.newPage();
    p3.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 400)));
    const { socketsRef } = await setupAgentMocks(p3);
    await login(p3);
    await p3.goto(`${ORIGIN}/projects/proj1/session/agent_b7-1`);
    await p3.waitForTimeout(1500);
    const socket = socketsRef().at(-1);
    ok(socket != null, "P3-0 claude-stream WS 连接建立");
    if (!socket) throw new Error("claude-stream WS 未建立");
    seedTwoAgents(socket);
    await p3.waitForSelector(".sub", { timeout: 8000 });

    // 计数条头行（≥2 → 计数条形态，非单 chip .subbar）。
    const headText = (await p3.locator(".sub").textContent()) ?? "";
    ok(
      headText.includes("2 个子 agent") && headText.includes("2 运行中"),
      `P3-1 计数条头行「2 个子 agent · 2 运行中」（实际 ${headText.trim()}）`,
    );
    {
      // 苹果化契约（redesign-v2 §6.67）：44px 触控行高 + Phosphor chevron + 无裸字符箭头。
      const headGeom = await p3.evaluate(() => {
        const el = document.querySelector(".sub");
        if (!el) return null;
        const st = getComputedStyle(el);
        const probe = document.createElement("div");
        probe.style.backgroundColor = "var(--bg-elevated)";
        document.body.appendChild(probe);
        const elevated = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          h: el.getBoundingClientRect().height,
          icons: el.querySelectorAll("[data-shell-icon]").length,
          raw: el.textContent ?? "",
          bg: st.backgroundColor,
          elevated,
        };
      });
      ok(headGeom != null && headGeom.h >= 44, `P3-1b 头行触控高 ≥44px（实际 ${headGeom?.h}）`);
      ok(headGeom?.icons === 1, `P3-1c 头行披露 chevron 走 ShellIcon（实际 ${headGeom?.icons}）`);
      ok(
        headGeom != null && !/[▸▾›✓]/.test(headGeom.raw),
        `P3-1d 头行无裸字符箭头/勾（实际 ${headGeom?.raw.trim()}）`,
      );
      ok(
        headGeom != null && headGeom.bg === headGeom.elevated,
        `P3-1e 头行中性卡底 = --bg-elevated（实际 ${headGeom?.bg} / ${headGeom?.elevated}）`,
      );
    }
    ok((await p3.locator(".subbar").count()) === 0, "P3-2 多 agent → 旧单 chip .subbar 形态不渲染");

    // 展开 → .slist + 2 行（running 段在前）。
    await p3.locator(".sub").click();
    await p3.waitForTimeout(300);
    const listGeom = await p3.evaluate(() => {
      const rows = [...document.querySelectorAll(".subrow")];
      return {
        slist: document.querySelectorAll(".slist").length,
        rows: rows.length,
        first: rows[0]?.textContent ?? "",
        runningDots: rows.filter((r) => r.querySelector(".dot.run")).length,
      };
    });
    ok(listGeom.slist === 1 && listGeom.rows === 2, "P3-3 展开 → .slist 列表卡 + 2 行");
    ok(
      listGeom.first.includes("Explore") && listGeom.first.includes("运行中"),
      `P3-4 首行 = Explore · 扫描收敛路径 + 「运行中」（实际 ${listGeom.first.slice(0, 60)}）`,
    );
    ok(listGeom.runningDots === 2, "P3-5 两行 running 绿点");

    // 行点按：跳转 + 一次性展开信号。先点容器 head 收起 body（running 默认展开），
    // 行点按后 body 应重新展开；概览条展开态不变。
    await p3.locator(".tb button", { hasText: "Probe Agent" }).first().click();
    await p3.waitForTimeout(800);
    // 前置：running 容器 body 默认展开；随后点容器 head（cursor-pointer 头部行）收起。
    const bodyVisible = await p3.evaluate(() =>
      document.body.textContent.includes("子任务1仍在工作"),
    );
    ok(bodyVisible, "P3-6 running 容器 body 默认展开（body 文本可见）");
    const headRow = p3
      .getByText("扫描收敛路径")
      .locator("xpath=ancestor::div[contains(@class,'cursor-pointer')][1]");
    await headRow.click();
    await p3.waitForTimeout(300);
    const bodyGone = await p3.evaluate(
      () => !document.body.textContent.includes("子任务1仍在工作"),
    );
    ok(bodyGone, "P3-7 点容器 head → body 收起（「子任务1仍在工作」不可见）");
    await p3.locator(".subrow").first().click();
    await p3.waitForTimeout(500);
    const signalGeom = await p3.evaluate(() => ({
      bodyBack: document.body.textContent.includes("子任务1仍在工作"),
      slistStill: document.querySelectorAll(".slist").length,
    }));
    ok(signalGeom.bodyBack, "P3-8 概览条行点按 → 容器 body 重新展开（一次性信号）");
    ok(signalGeom.slistStill === 1, "P3-9 跳转不改概览条展开状态（.slist 仍在）");

    // 完成态：tool_result ×2 → complete 置底 + running 归零自动折叠。
    const send = (d) => socket.send(JSON.stringify(d));
    send({
      type: "user",
      uuid: "uuid-b7-tr1",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu-b7-1", content: "子任务1完成" }],
      },
    });
    send({
      type: "user",
      uuid: "uuid-b7-tr2",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu-b7-2", content: "子任务2完成" }],
      },
    });
    await p3.waitForFunction(
      () => (document.querySelector(".sub")?.textContent ?? "").includes("已完成"),
      { timeout: 8000 },
    );
    const doneGeom = await p3.evaluate(() => ({
      head: document.querySelector(".sub")?.textContent ?? "",
      slist: document.querySelectorAll(".slist").length,
    }));
    ok(
      doneGeom.head.includes("2 个子 agent 已完成"),
      `P3-10 完成态头行「2 个子 agent 已完成」（实际 ${doneGeom.head.trim()}）`,
    );
    ok(doneGeom.slist === 0, "P3-11 running 归零 → 自动折叠（.slist 消失，入口保留）");

    // 再展开 → 完成行置灰置底（.subrow.done）。
    await p3.locator(".sub").click();
    await p3.waitForTimeout(300);
    const doneRows = await p3.evaluate(() => {
      const rows = [...document.querySelectorAll(".subrow")];
      // 完成行类名 = .complete（子 agent 行状态契约；03c 横幅已让位 .turn-complete）。
      const doneRow = rows.find((r) => r.classList.contains("complete"));
      return {
        done: rows.filter((r) => r.classList.contains("complete")).length,
        first: rows[0]?.textContent ?? "",
        // done 行状态字色 = --ink-3（原型 .srow.done 状态字无显式 color 继承行色；防回退成 ink-2）
        doneStColor: doneRow ? getComputedStyle(doneRow.querySelector(".st")).color : null,
        ink3: getComputedStyle(document.documentElement).getPropertyValue("--ink-3").trim(),
      };
    });
    ok(doneRows.done === 2, `P3-12 完成行 .complete 置灰（${doneRows.done}/2）`);
    ok(
      doneRows.first.includes("完成") && !doneRows.first.includes("✓"),
      `P3-13 行状态文案「完成」（无裸勾字符；实际 ${doneRows.first.slice(0, 50)}）`,
    );
    {
      const rowGeom = await p3.evaluate(() => {
        const rows = [...document.querySelectorAll(".subrow")];
        const first = rows[0];
        const second = rows[1];
        const cs = second ? getComputedStyle(second) : null;
        const sep = second ? getComputedStyle(second, "::before") : null;
        const dot = second?.querySelector(".dot");
        const icon = first?.querySelector("[data-shell-icon]");
        return {
          minH:
            rows.length > 0 ? Math.min(...rows.map((r) => r.getBoundingClientRect().height)) : 0,
          icons: first ? first.querySelectorAll("[data-shell-icon]").length : 0,
          iconW: icon ? icon.getBoundingClientRect().width : 0,
          // 几何期望按运行时 computed 派生（不抄写死常量，§29）。
          borderRadius: first ? getComputedStyle(first).borderRadius : null,
          sepLeft: sep ? parseFloat(sep.left) : null,
          sepRight: sep ? parseFloat(sep.right) : null,
          expectedLeft:
            cs && dot
              ? parseFloat(cs.paddingLeft) +
                dot.getBoundingClientRect().width +
                parseFloat(cs.columnGap || cs.gap || "0")
              : null,
          expectedRight: cs ? parseFloat(cs.paddingRight) : null,
        };
      });
      ok(rowGeom.minH >= 44, `P3-13b 列表行触控高 ≥44px（实际 ${rowGeom.minH}）`);
      ok(rowGeom.icons === 1, `P3-13c 行尾披露 chevron 走 ShellIcon（实际 ${rowGeom.icons}）`);
      ok(
        rowGeom.iconW === 14,
        `P3-13c2 披露 chevron = 14px（与行原语 RowChevron 对齐，实际 ${rowGeom.iconW}）`,
      );
      ok(
        rowGeom.borderRadius === "0px",
        `P3-13c3 完成行无圆角泄漏（防 .complete 撞名，实际 ${rowGeom.borderRadius}）`,
      );
      ok(
        rowGeom.expectedLeft != null &&
          Math.abs(rowGeom.sepLeft - rowGeom.expectedLeft) <= 0.5 &&
          Math.abs(rowGeom.sepRight - rowGeom.expectedRight) <= 0.5,
        `P3-13d 行间 hairline 从文字列起、右端对齐内容尾缘（实测 left ${rowGeom.sepLeft}/right ${rowGeom.sepRight}，期望 ${rowGeom.expectedLeft}/${rowGeom.expectedRight}）`,
      );
    }
    {
      // --ink-3 以 HEX 存储、computed color 是 rgb() —— hex→rgb 归一 + 去空白后比对同源。
      const toRgb = (hexOrRgb) => {
        const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hexOrRgb.trim());
        const rgb = m
          ? `rgb(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})`
          : hexOrRgb;
        return rgb.replace(/\s+/g, "");
      };
      ok(
        doneRows.doneStColor != null && toRgb(doneRows.doneStColor) === toRgb(doneRows.ink3),
        `P3-15 done 行状态字色 = --ink-3（实际 ${doneRows.doneStColor} / ink3 ${doneRows.ink3}）`,
      );
    }

    // 新回合清空：新 user 消息落地 → 概览条消失（回合边界前移）。
    send({
      type: "user",
      uuid: "uuid-b7-newturn",
      message: { role: "user", content: [{ type: "text", text: "新回合提问" }] },
    });
    await p3.waitForFunction(() => document.querySelectorAll(".sub").length === 0, {
      timeout: 8000,
    });
    ok((await p3.locator(".sub").count()) === 0, "P3-14 新回合开始 → 概览条清空（回合边界）");

    // ─────────────── Part 3b 异步 Agent 生命周期（启动 ack 不误判完成） ───────────────
    console.log("\n=== Part 3b: 异步 Agent 启动保持运行中，task_notification 才完成 ===");
    const asyncSocket = socket;
    seedAsyncAgent(asyncSocket);
    await p3.waitForSelector(".subbar", { timeout: 8000 });
    {
      const asyncGeom = await p3.evaluate(() => {
        const bar = document.querySelector(".subbar");
        const btn = bar?.querySelector("button.sub");
        return {
          text: btn?.textContent ?? "",
          runningDots: bar?.querySelectorAll(".dot.run").length ?? 0,
        };
      });
      // 作用域限定在异步 Agent 容器（Part 3 旧的两个已完成容器仍在 DOM 里，各带 tail）。
      const asyncCard = p3
        .getByText("后台异步扫描", { exact: true })
        .locator("xpath=ancestor::div[contains(@class,'rounded-input')][1]");
      const cardGeom = await asyncCard.evaluate((el) => ({
        bodyVisible: (el.textContent ?? "").includes("异步子任务仍在后台工作"),
        finalResultBtns: [...el.querySelectorAll("button")].filter((b) =>
          /Final result|Error details/.test(b.textContent ?? ""),
        ).length,
      }));
      ok(
        asyncGeom.text.includes("Explore") &&
          asyncGeom.text.includes("后台异步扫描") &&
          asyncGeom.text.includes("运行中"),
        `P3b-1 异步启动 ack 后概览条保持「运行中」（实际 ${asyncGeom.text.trim()}）`,
      );
      ok(
        asyncGeom.runningDots === 1 && !asyncGeom.text.includes("完成"),
        `P3b-2 概览条 running 绿点且无「完成」（dot ${asyncGeom.runningDots} / 文本 ${asyncGeom.text.trim()}）`,
      );
      ok(cardGeom.bodyVisible, "P3b-3 turn-end 后异步容器仍 running（body 默认展开且可见）");
      ok(
        cardGeom.finalResultBtns === 0,
        "P3b-4 启动回执未被当作 tail（无 Final result/Error details）",
      );
    }
    asyncSocket.send(
      JSON.stringify({
        type: "system",
        subtype: "task_notification",
        task_id: "task-b7-async",
        tool_use_id: "toolu-b7-async",
        status: "completed",
        usage: { total_tokens: 126252, tool_uses: 3, duration_ms: 12000 },
        handback_report: { text: "# 异步任务完成报告\n\n后台工作已全部完成。" },
      }),
    );
    await p3.waitForFunction(() => document.querySelectorAll(".subbar").length === 0, {
      timeout: 8000,
    });
    ok(
      (await p3.locator(".subbar").count()) === 0,
      "P3b-5 task_notification 完成 → 单 agent 概览条消失",
    );
    const asyncCard = p3
      .getByText("后台异步扫描", { exact: true })
      .locator("xpath=ancestor::div[contains(@class,'rounded-input')][1]");
    const asyncDone = await asyncCard.evaluate((el) => {
      const text = el.textContent ?? "";
      return {
        bodyVisible: text.includes("异步子任务仍在后台工作"),
        hasFinal: text.includes("Final result"),
        text,
      };
    });
    ok(!asyncDone.bodyVisible, "P3b-6 完成后容器 body 自动折叠");
    ok(
      asyncDone.hasFinal &&
        asyncDone.text.includes("3 tools") &&
        asyncDone.text.includes("126.3K tokens") &&
        asyncDone.text.includes("12s"),
      "P3b-7 完成态 tail 显示 Final result + 最终用量统计",
    );
    await asyncCard.getByRole("button", { name: /Final result/ }).click();
    await p3.waitForTimeout(300);
    ok(
      (await asyncCard.evaluate((el) => el.textContent ?? "")).includes("异步任务完成报告"),
      "P3b-8 展开 Final result → 显示 handback_report 文本",
    );
    await ctx3.close();
  } finally {
    await browser.close();
  }
  console.log(`\n结果: ${passCount} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
})();
