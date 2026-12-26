// 探针：pi 长任务 UI 接线面（批次7）：todo 卡 / 后台 bash 标记 / task_stop 卡 /
// bash-background 完成通知行 / 多 key 状态行。
//
// 覆盖单测测不到的真实浏览器渲染：
//   - todo 专用卡（解析 details → 折叠头 detail/trailing、展开任务行状态标记与几何）；
//   - 无 details 降级（list 结果纯文本）；error details 错误行 + 头部错误态；
//   - pi bash 后台 badge 两种判定（run_in_background 参数 / 结果文本后台 ID）；
//   - task_stop 卡（badge「停止任务」+ detail task_id）；
//   - custom bash-background（display:true）历史回放 message_start+end 不双条、
//     display:false 不渲染；通知行 i18n 前缀 + 原文；
//   - 多 key 状态行并存（pi-keeper-mode + background-shells）且 ANSI 被剥离。
// mock 纪律（verification.md）：REST /api/overview 与 /api/sessions/stream 同源。
// 用法：bun scripts/probe-pi-long-tasks.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj-pi-long-tasks";
const SESSION_ID = "agent_pi_long_tasks";

const results = [];
function check(name, cond, detail = "") {
  results.push(Boolean(cond));
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const sessionOf = () => ({
  id: SESSION_ID,
  projectName: PROJECT,
  provider: "pi",
  displayName: "pi 长任务会话",
  status: "done",
  createdAt: "2026-12-21T00:00:00Z",
  updatedAt: "2026-12-21T02:00:00Z",
  mode: "chat",
  piSessionId: "pi-sess-long-tasks",
  modelAlias: "mock-model",
});
const candidateOf = (s) => ({
  type: "agent",
  projectName: PROJECT,
  sessionId: s.id,
  displayName: s.displayName,
  status: s.status,
  provider: "pi",
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

let seq = 0;
const piEvent = (message) =>
  JSON.stringify({
    type: "pi_event",
    seq: seq++,
    event: { type: "message_end", message },
  });
const piEventStart = (message) =>
  JSON.stringify({
    type: "pi_event",
    seq: seq++,
    event: { type: "message_start", message },
  });
const userFrame = (text) => piEvent({ role: "user", content: text, timestamp: 1 });
const assistantToolCallsFrame = (calls) =>
  piEvent({
    role: "assistant",
    content: calls.map((c) => ({ type: "toolCall", ...c })),
    stopReason: "toolUse",
    timestamp: 2,
  });
const toolResultFrame = ({ id, toolName, text, isError = false, details }) =>
  piEvent({
    role: "toolResult",
    toolCallId: id,
    toolName,
    content: [{ type: "text", text }],
    isError,
    timestamp: 3,
    ...(details !== undefined ? { details } : {}),
  });
const customFrame = (customType, content, display) => {
  const msg = {
    role: "custom",
    customType,
    content,
    ...(display !== undefined ? { display } : {}),
    timestamp: 10,
  };
  return [piEventStart(msg), piEvent(msg)];
};

const TODO_1 = { id: 1, text: "写测试", status: "pending" };
const TODO_2 = { id: 2, text: "跑测试", status: "pending" };
const DONE_1 = { id: 1, text: "写测试", status: "completed" };
const INPROGRESS_1 = {
  id: 1,
  text: "写测试",
  status: "in_progress",
  activeForm: "正在写测试",
};

async function setupPage(page) {
  const session = sessionOf();

  await mockAgentProviders(page);
  await page.route(/\/api\/overview$/, (route) =>
    route.fulfill(json({ projectNames: [PROJECT], candidates: [candidateOf(session)] })),
  );
  await page.route(/\/api\/overview\/subtitles$/, (route) =>
    route.fulfill(json({ subtitles: {} })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions$`), (route) =>
    route.fulfill(json({ sessions: [session] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions$`), (route) =>
    route.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions$/, (route) =>
    route.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (route) => route.fulfill(json({ approvals: [] })));
  await page.route(new RegExp(`/api/projects/${PROJECT}$`), (route) =>
    route.fulfill(
      json({
        project: {
          name: PROJECT,
          path: `/tmp/${PROJECT}`,
          agentSessionCount: 1,
          terminalSessionCount: 0,
        },
      }),
    ),
  );
  await page.route(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/checkpoints$`),
    (route) => route.fulfill(json({ repository: false, checkpoints: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}$`), (route) =>
    route.fulfill(json({ session, availableModels: [] })),
  );

  // 假 WebSocket：sessions-stream 推送同源壳帧（登录后覆盖 overview 缓存）。
  await page.addInitScript(
    ({ shell }) => {
      localStorage.setItem("lang", "zh");
      const sockets = [];
      class FakeWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor(url) {
          this.url = String(url);
          this.readyState = 1;
          this.__handlers = {};
          sockets.push(this);
        }
        send() {}
        close() {
          this.readyState = 3;
        }
        addEventListener(type, fn) {
          (this.__handlers[type] ??= []).push(fn);
        }
        removeEventListener() {}
        dispatchEvent() {
          return true;
        }
      }
      for (const prop of ["onopen", "onmessage", "onclose", "onerror"]) {
        Object.defineProperty(FakeWebSocket.prototype, prop, {
          get() {
            return this.__handlers[prop]?.[0] ?? null;
          },
          set(fn) {
            this.__handlers[prop] = fn ? [fn] : [];
          },
        });
      }
      window.WebSocket = FakeWebSocket;
      window.__emitSessionsFrame = (frame) => {
        const data = JSON.stringify(frame);
        for (const socket of sockets) {
          if (!socket.url.includes("/api/sessions/stream")) continue;
          for (const fn of socket.__handlers.onmessage ?? []) fn({ data });
        }
      };
      window.__sessionShell = shell;
    },
    { shell: candidateOf(session) },
  );

  // pi stream 回放：todo 卡 ×6（add / start / complete / error / clear / 无 details）+ bash ×3 + task_stop + 通知 ×2。
  await page.routeWebSocket(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/pi-agent-stream`),
    (ws) => {
      ws.onMessage((data) => {
        try {
          if (JSON.parse(String(data)).type === "ping") ws.send(JSON.stringify({ type: "pong" }));
        } catch {
          /* ignore */
        }
      });
      ws.send(
        JSON.stringify({
          type: "session_init",
          replay: "full",
          epoch: "ep-probe",
          piSessionId: session.piSessionId,
        }),
      );
      ws.send(
        JSON.stringify({
          type: "pi_state",
          state: { sessionId: session.piSessionId },
          status: "done",
        }),
      );
      ws.send(JSON.stringify({ type: "history_start", count: 16 }));
      ws.send(userFrame("跑一下长任务"));

      const calls = [
        { id: "td1", name: "todo", arguments: { action: "add", text: "写测试" } },
        { id: "td2", name: "todo", arguments: { action: "start", id: 1 } },
        { id: "td3", name: "todo", arguments: { action: "complete", id: 1 } },
        { id: "td4", name: "todo", arguments: { action: "start", id: 99 } },
        { id: "td5", name: "todo", arguments: { action: "clear" } },
        { id: "td6", name: "todo", arguments: { action: "list" } },
        {
          id: "bg1",
          name: "bash",
          arguments: { command: "sleep 3; echo done", run_in_background: true },
        },
        { id: "bg2", name: "bash", arguments: { command: "sleep 5; echo late" } },
        { id: "fg1", name: "bash", arguments: { command: "echo hi" } },
        { id: "ts1", name: "task_stop", arguments: { task_id: "bg1" } },
      ];
      ws.send(assistantToolCallsFrame(calls));

      // todo toolResult（details 形状 = pi-code TodoDetails）。
      ws.send(
        toolResultFrame({
          id: "td1",
          toolName: "todo",
          text: "Added todo 1: 写测试",
          details: { action: "add", todos: [TODO_1], nextId: 2 },
        }),
      );
      ws.send(
        toolResultFrame({
          id: "td2",
          toolName: "todo",
          text: "Started todo 1",
          details: { action: "start", todos: [INPROGRESS_1, TODO_2], nextId: 3 },
        }),
      );
      ws.send(
        toolResultFrame({
          id: "td3",
          toolName: "todo",
          text: "Completed todo 1",
          details: { action: "complete", todos: [DONE_1, TODO_2], nextId: 3 },
        }),
      );
      ws.send(
        toolResultFrame({
          id: "td4",
          toolName: "todo",
          text: "Error: Todo 99 not found",
          isError: true,
          details: { action: "start", todos: [], error: "Todo 99 not found" },
        }),
      );
      ws.send(
        toolResultFrame({
          id: "td5",
          toolName: "todo",
          text: "Cleared todos",
          details: { action: "clear", todos: [], nextId: 1 },
        }),
      );
      // 无 details（旧会话 / 异常）→ 降级纯结果文本。
      ws.send(
        toolResultFrame({
          id: "td6",
          toolName: "todo",
          text: "Todos:\n1. [pending] 写测试",
        }),
      );

      // bash：显式 run_in_background + 结果文本判定（bg2 未传参但结果带后台 ID）+ 前台。
      ws.send(
        toolResultFrame({
          id: "bg1",
          toolName: "bash",
          text: "Command running in background with ID: bg1. Output will be written to /tmp/bg1.log.",
        }),
      );
      ws.send(
        toolResultFrame({
          id: "bg2",
          toolName: "bash",
          text: "Command running in background with ID: bg2. Output will be written to /tmp/bg2.log.",
        }),
      );
      ws.send(toolResultFrame({ id: "fg1", toolName: "bash", text: "hi" }));
      ws.send(toolResultFrame({ id: "ts1", toolName: "task_stop", text: "Stopped task bg1" }));

      // bash-background 完成通知：历史回放 message_start + message_end（api 合成帧）。
      ws.send(
        ...customFrame(
          "bash-background",
          [
            {
              type: "text",
              text: 'Background command bg1 ("sleep 3; echo done") completed (exit code 0). Output: /tmp/bg1.log',
            },
          ],
          true,
        ),
      );
      // display:false → 进 state 不渲染。
      ws.send(
        ...customFrame("bash-background", [{ type: "text", text: "HIDDEN_CUSTOM_TEXT" }], false),
      );

      ws.send(JSON.stringify({ type: "history_end" }));
      ws.send(JSON.stringify({ type: "live_start", count: 0 }));
      // 多 key 状态行（pi-keeper + background-shells，后者带 ANSI 颜色）。
      ws.send(
        JSON.stringify({ type: "pi_status", statusKey: "pi-keeper-mode", statusText: "≡ plan" }),
      );
      ws.send(
        JSON.stringify({
          type: "pi_status",
          statusKey: "background-shells",
          statusText: "\x1b[38;5;33m1 shell running\x1b[39m",
        }),
      );
      ws.send(JSON.stringify({ type: "live_end" }));
    },
  );
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1200);
}

const emitShells = (page) =>
  page.evaluate(() =>
    window.__emitSessionsFrame({ type: "sessions", sessions: [window.__sessionShell] }),
  );

const browser = await chromium.launch();
try {
  const css = await verifyCssFlushed({
    origin: WEB_ORIGIN,
    expectClasses: [
      "text-success-text",
      "text-error-text",
      "text-footnote",
      "text-caption",
      "rounded-input",
      "text-on-surface-muted",
    ],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await setupPage(page);
  await login(page);
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  const badResponses = [];
  page.on("response", (res) => {
    if (res.status() >= 400) badResponses.push(`${res.status()} ${res.url()}`);
  });
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}/session/${SESSION_ID}`);
  await page.getByText("跑一下长任务").first().waitFor({ timeout: 15_000 });
  await emitShells(page);
  await page.waitForTimeout(600);

  // ── todo 卡 ────────────────────────────────────────────────────────
  const buttons = page.getByRole("button");
  const todoCards = buttons.filter({ hasText: "待办" });
  // 6 个 todo 头 + pending 状态 span 不是 button，不会混入。
  check(
    "六张 todo 专用卡在场（badge「待办」）",
    (await todoCards.count()) === 6,
    `count=${await todoCards.count()}`,
  );

  const addCard = todoCards.filter({ hasText: "0/1 完成" }).first();
  check(
    "add 卡折叠头：detail = 首个任务 + trailing「0/1 完成」",
    ((await addCard.innerText()) ?? "").includes("写测试") &&
      ((await addCard.innerText()) ?? "").includes("0/1 完成"),
    await addCard.innerText(),
  );

  const startCard = todoCards.filter({ hasText: "正在写测试" }).first();
  const startText = (await startCard.innerText()) ?? "";
  check(
    "start 卡折叠头：detail = in_progress 的 activeForm，trailing「0/2 完成」",
    startText.includes("正在写测试") && startText.includes("0/2 完成"),
    startText,
  );
  check(
    "add 卡初始 aria-expanded=false",
    (await addCard.getAttribute("aria-expanded")) === "false",
  );
  await startCard.click();
  await page.waitForTimeout(200);
  check(
    "start 卡展开后 aria-expanded=true",
    (await startCard.getAttribute("aria-expanded")) === "true",
  );
  const startRoot = page.locator(`[id="${await startCard.getAttribute("aria-controls")}"]`);
  const startRootText = await startRoot.innerText();
  check(
    "展开体：in_progress 行 + pending 行 + 状态标记 data-todo-status",
    (await startRoot.locator('[data-todo-status="in_progress"]').count()) === 1 &&
      (await startRoot.locator('[data-todo-status="pending"]').count()) === 1 &&
      startRootText.includes("写测试") &&
      startRootText.includes("跑测试"),
    startRootText,
  );
  const spinner = startRoot.locator('[data-todo-status="in_progress"] [role="img"][aria-label]');
  const spinMetrics = await spinner.evaluate((el) => ({
    // 旋转中 getBoundingClientRect 是旋转后的外接框（~12√2），量盒用 offsetWidth/Height。
    width: el.offsetWidth,
    height: el.offsetHeight,
    animationName: getComputedStyle(el).animationName,
    label: el.getAttribute("aria-label"),
  }));
  check(
    "in_progress 旋转指示器：正圆（12×12）+ 旋转动画生效 + 可访问名（几何断言防盒模型污染）",
    (await spinner.count()) === 1 &&
      spinMetrics.width === 12 &&
      spinMetrics.height === 12 &&
      spinMetrics.animationName !== "none" &&
      Boolean(spinMetrics.label),
    JSON.stringify(spinMetrics),
  );

  const completeCard = todoCards.filter({ hasText: "1/2 完成" }).first();
  const completeText = (await completeCard.innerText()) ?? "";
  check("complete 卡折叠头：trailing「1/2 完成」", completeText.includes("1/2 完成"), completeText);
  await completeCard.click();
  await page.waitForTimeout(200);
  const completeRoot = page.locator(`[id="${await completeCard.getAttribute("aria-controls")}"]`);
  const completedRow = completeRoot.locator('[data-todo-status="completed"]').first();
  const completedProbe = await completedRow.locator("[data-todo-text]").evaluate((el) => {
    const probe = document.createElement("span");
    probe.className = "text-on-surface-muted";
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return {
      decoration: getComputedStyle(el).textDecorationLine,
      actual: getComputedStyle(el).color,
      expected,
    };
  });
  check(
    "completed 行：删除线 + 弱化语义色（text-on-surface-muted 物化值）",
    completedProbe.decoration.includes("line-through") &&
      completedProbe.actual === completedProbe.expected,
    JSON.stringify(completedProbe),
  );
  const completedIcon = completedRow.locator('[role="img"][aria-label]');
  const completedA11y = await completedIcon.evaluate((el) => ({
    label: el.getAttribute("aria-label"),
    iconCount: el.querySelectorAll("[data-shell-icon]").length,
  }));
  check(
    "completed 行状态图标：可访问名 + 勾选图标（ShellIcon check）",
    (await completedIcon.count()) === 1 &&
      Boolean(completedA11y.label) &&
      completedA11y.iconCount === 1,
    JSON.stringify(completedA11y),
  );

  const errTodoCard = todoCards.filter({ hasText: "开始" }).first();
  const errIconProbe = await errTodoCard
    .locator('[data-tool-status="error"]')
    .first()
    .evaluate((el) => {
      const probe = document.createElement("span");
      probe.className = "text-error";
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return {
        opacity: getComputedStyle(el).opacity,
        actual: getComputedStyle(el).color,
        expected,
      };
    });
  check(
    "todo 错误卡头部图标错误态（data-tool-status=error → 半透明 + error 色）",
    (await errTodoCard.locator('[data-tool-status="error"]').count()) === 1 &&
      errIconProbe.opacity === "0.5" &&
      errIconProbe.actual === errIconProbe.expected,
    JSON.stringify(errIconProbe),
  );
  await errTodoCard.click();
  await page.waitForTimeout(200);
  const errTodoRoot = page.locator(`[id="${await errTodoCard.getAttribute("aria-controls")}"]`);
  const errTodoText = await errTodoRoot.innerText();
  const todoErrProbe = await errTodoRoot
    .locator("[data-todo-error]")
    .first()
    .evaluate((el) => {
      const probe = document.createElement("span");
      probe.className = "text-error-text text-footnote";
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe);
      const out = {
        actual: getComputedStyle(el).color,
        expected: expected.color,
        actualSize: getComputedStyle(el).fontSize,
        expectedSize: expected.fontSize,
      };
      probe.remove();
      return out;
    });
  check(
    "todo 错误卡展开：错误行文本 + error-text 语义色 + footnote 字号；error-only 不渲染空态",
    errTodoText.includes("Todo 99 not found") &&
      !errTodoText.includes("暂无待办") &&
      todoErrProbe.actual === todoErrProbe.expected &&
      todoErrProbe.actualSize === todoErrProbe.expectedSize &&
      (await errTodoRoot.locator("[data-todo-list]").count()) === 0,
    JSON.stringify(todoErrProbe),
  );

  const clearCard = todoCards.filter({ hasText: "清空" }).first();
  await clearCard.click();
  await page.waitForTimeout(200);
  const clearRoot = page.locator(`[id="${await clearCard.getAttribute("aria-controls")}"]`);
  const clearText = await clearRoot.innerText();
  check("clear 卡展开：空态行「暂无待办」", clearText.includes("暂无待办"), clearText);

  const listCard = todoCards.filter({ hasText: "查看列表" }).first();
  check(
    "无 details 降级：折叠头 detail = action 标签「查看列表」，trailing 走字符计数",
    ((await listCard.innerText()) ?? "").includes("字符"),
    await listCard.innerText(),
  );
  await listCard.click();
  await page.waitForTimeout(200);
  const listRoot = page.locator(`[id="${await listCard.getAttribute("aria-controls")}"]`);
  const listText = await listRoot.innerText();
  check(
    "无 details 降级展开：结果文本可见且无任务清单",
    listText.includes("Todos:") &&
      listText.includes("[pending] 写测试") &&
      (await listRoot.locator("[data-todo-list]").count()) === 0,
    "",
  );

  // ── pi bash 后台标记 + task_stop ────────────────────────────────────
  // 三张 bash 工具卡现为可聚合活动（§6.70 Pi 投影拆分：toolCall → 独立 system
  // tool-card）→ 默认折叠进活动组摘要；先断折叠摘要含命令 detail，再展开验证卡片徽章。
  const bashGroup = page.locator("[data-activity-group]");
  check(
    "bash 工具卡并入活动组默认折叠",
    (await bashGroup.count()) === 1,
    `count=${await bashGroup.count()}`,
  );
  const bashSummaryText =
    (await bashGroup.locator("button[aria-expanded]").first().innerText()) ?? "";
  check(
    "bash 折叠摘要含三条命令 detail",
    bashSummaryText.includes("sleep 3; echo done") &&
      bashSummaryText.includes("sleep 5; echo late") &&
      bashSummaryText.includes("echo hi"),
    bashSummaryText,
  );
  await bashGroup.locator("button[aria-expanded]").first().click();
  await bashGroup.locator('[data-activity-member="tool"]').first().waitFor({ timeout: 10_000 });
  const memberButtons = bashGroup.locator('[data-activity-member="tool"]').getByRole("button");
  const bgBadges = memberButtons.filter({ hasText: "后台" });
  check(
    "两张后台 bash 卡带「后台」徽章（显式 run_in_background + 结果文本判定）",
    (await bgBadges.count()) === 2,
    `count=${await bgBadges.count()}`,
  );
  const bg1Card = bgBadges.filter({ hasText: "sleep 3; echo done" }).first();
  const bg2Card = bgBadges.filter({ hasText: "sleep 5; echo late" }).first();
  check(
    "bg1/bg2 分别按命令 detail 命中",
    (await bg1Card.count()) === 1 && (await bg2Card.count()) === 1,
    "",
  );
  const fgCard = memberButtons
    .filter({ hasText: "echo hi" })
    .filter({ hasNotText: "后台" })
    .first();
  check("前台 bash 卡无「后台」徽章（回退 typeLabel「终端」）", (await fgCard.count()) === 1, "");
  const fgText = (await fgCard.innerText()) ?? "";
  check("前台 bash 卡 badge = 终端", fgText.includes("终端"), fgText);

  const stopCard = buttons.filter({ hasText: "停止任务" }).first();
  const stopText = (await stopCard.innerText()) ?? "";
  check("task_stop 卡：badge「停止任务」+ detail task_id", stopText.includes("bg1"), stopText);

  // ── bash-background 通知行 ──────────────────────────────────────────
  const notices = page.locator('[data-pi-custom="bash-background"]');
  check(
    "bash-background 通知行恰好一条（message_start+end 不双条、display:false 不渲染）",
    (await notices.count()) === 1,
    `count=${await notices.count()}`,
  );
  const noticeText = (await notices.first().innerText()) ?? "";
  check(
    "通知行：i18n 前缀「后台任务」+ pi 原文（退出码/输出路径）",
    noticeText.includes("后台任务") &&
      noticeText.includes("Background command bg1") &&
      noticeText.includes("exit code 0") &&
      noticeText.includes("/tmp/bg1.log"),
    noticeText,
  );
  check(
    "display:false custom 消息正文不上屏",
    !(await page.locator("body").innerText()).includes("HIDDEN_CUSTOM_TEXT"),
    "",
  );

  // ── 多 key 状态行 ───────────────────────────────────────────────────
  const statusRows = page.locator("[data-pi-status]");
  const statusCount = await statusRows.count();
  const statuses = await statusRows.evaluateAll((els) =>
    els.map((el) => ({ key: el.getAttribute("data-pi-status"), text: el.textContent ?? "" })),
  );
  const planRow = statuses.find((s) => s.key === "pi-keeper-mode");
  const shellsRow = statuses.find((s) => s.key === "background-shells");
  check(
    "两条状态行并存（pi-keeper-mode + background-shells 不互相覆盖）",
    statusCount === 2 && planRow?.text === "≡ plan",
    JSON.stringify(statuses),
  );
  check(
    "background-shells 状态行 ANSI 颜色码被剥离",
    shellsRow?.text === "1 shell running",
    JSON.stringify(shellsRow),
  );

  check(
    "页面无 console error / 失败请求",
    consoleErrors.length === 0 && badResponses.length === 0,
    [...consoleErrors.slice(0, 3), ...badResponses.slice(0, 5)].join(" | "),
  );
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed} pass / ${failed} fail`);
process.exit(failed === 0 ? 0 : 1);
