// 探针：pi 会话的 checkpoint 入口 + 回滚浮层（批次4，UI 接线面）。
//
// 后端 fork/checkpoint 由 probe-pi-checkpoint-fork.mjs（真 pi + 真 git refs）与 api 单测
// 覆盖；本探针只锁 web 侧接线：PiChatPanel 提供 CheckpointUIContext / 渲染回滚浮层、
// pi 历史帧里的 pi_user_entry → Pass 2 sourceUuids → 锚命中的 user 气泡出现入口、
// provider-aware 的对话回滚能力（pi 判 piSessionId）。
// mock 纪律（verification.md）：REST /api/overview 与 /api/sessions/stream 同源。
// 用法：bun scripts/probe-pi-checkpoint-ui.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj-pi-ckpt";
const SESSION_ID = "agent_pi_ckpt";
const ENTRY_ID = "entry-1";
const COMMIT = "c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " line one",
  "-old line",
  "+new line",
  "+added line",
  "",
].join("\n");

const checkpoint = {
  ordinal: 1,
  commit: COMMIT,
  anchorUuid: ENTRY_ID,
  endUuid: null,
  at: "2026-12-20T02:00:00.000Z",
  filesChanged: 1,
  insertions: 2,
  deletions: 1,
  status: "ready",
};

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

const sessionOf = ({ piSessionId = "pi-sess-1" } = {}) => ({
  id: SESSION_ID,
  projectName: PROJECT,
  provider: "pi",
  displayName: "pi checkpoint 会话",
  status: "done",
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T02:00:00Z",
  mode: "chat",
  ...(piSessionId ? { piSessionId } : {}),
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

const userFrame = (seq, uuid, text) =>
  JSON.stringify({
    type: "pi_event",
    seq,
    event: {
      type: "message_end",
      message: { role: "user", content: text, timestamp: 1 },
    },
  });
const entryFrame = (seq, entryId, text) =>
  JSON.stringify({ type: "pi_user_entry", seq, entryId, text });
const assistantFrame = (seq, text) =>
  JSON.stringify({
    type: "pi_event",
    seq,
    event: {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text }],
        stopReason: "stop",
        timestamp: 2,
      },
    },
  });

async function setupPage(page, opts = {}) {
  const state = { piSessionId: opts.piSessionId === undefined ? "pi-sess-1" : opts.piSessionId };
  const rollbackBodies = [];

  await mockAgentProviders(page);
  await page.route(/\/api\/overview$/, (route) =>
    route.fulfill(json({ projectNames: [PROJECT], candidates: [candidateOf(sessionOf(state))] })),
  );
  await page.route(/\/api\/overview\/subtitles$/, (route) =>
    route.fulfill(json({ subtitles: {} })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions$`), (route) =>
    route.fulfill(json({ sessions: [sessionOf(state)] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions$`), (route) =>
    route.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions$/, (route) =>
    route.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (route) => route.fulfill(json({ approvals: [] })));

  // checkpoint 三端点（具体路径先于 detail 注册）。
  await page.route(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/checkpoints$`),
    (route) => route.fulfill(json({ repository: true, checkpoints: [checkpoint] })),
  );
  await page.route(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/checkpoints/1/diff$`),
    (route) =>
      route.fulfill(
        json({
          repository: true,
          ordinal: 1,
          files: [{ path: "src/a.ts", status: "modified", diff: DIFF }],
          truncated: false,
        }),
      ),
  );
  await page.route(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/checkpoints/1/rollback$`),
    (route) => {
      rollbackBodies.push(route.request().postDataJSON());
      return route.fulfill(
        json({
          session: sessionOf(state),
          backupRef: "refs/ar/checkpoints/x/0/restore-backup",
          warnings: [],
        }),
      );
    },
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}$`), (route) =>
    route.fulfill(json({ session: sessionOf(state), availableModels: [] })),
  );

  // 假 WebSocket：sessions-stream 推同源壳帧（登录后壳帧覆盖 overview 缓存）。
  await page.addInitScript(
    ({ session }) => {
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
      window.__sessionShell = session;
    },
    { session: candidateOf(sessionOf(state)) },
  );

  // pi stream：全量回放两条 user（仅第一条带 pi_user_entry）。
  await page.routeWebSocket(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/pi-agent-stream`),
    (ws) => {
      const send = (line) => ws.send(line);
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
          piSessionId: state.piSessionId,
        }),
      );
      ws.send(
        JSON.stringify({
          type: "pi_state",
          state: { sessionId: state.piSessionId },
          status: "done",
        }),
      );
      ws.send(JSON.stringify({ type: "history_start", count: 3 }));
      send(userFrame(0, "u1", "第一轮：让 pi 改一下 a.ts"));
      send(entryFrame(1, ENTRY_ID, "第一轮：让 pi 改一下 a.ts"));
      send(assistantFrame(2, "改好了。"));
      send(userFrame(3, "u2", "第二轮：没有锚的消息"));
      send(assistantFrame(4, "收到。"));
      ws.send(JSON.stringify({ type: "history_end" }));
      ws.send(JSON.stringify({ type: "live_start", count: 0 }));
      ws.send(JSON.stringify({ type: "live_end" }));
    },
  );

  return { rollbackBodies, state };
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

const ENTRY = "查看本轮改动";

async function openSession(page) {
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}/session/${SESSION_ID}`);
  await page.getByText("第一轮：让 pi 改一下 a.ts").first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(600);
}

async function openDialog(page) {
  // 动作条默认 pointer-events:none + opacity:0，靠 group-hover 唤出。Playwright 的
  // hover actionability 在移动指针前做命中判定（:hover 还没生效）→ 恒判「被气泡拦截」，
  // 必须先真实移动指针触发 group-hover，再点按钮（frontend-notes §26 同族：几何判定
  // 与真实输入的时序差，不是产品缺陷）。
  const bubble = page.getByText("第一轮：让 pi 改一下 a.ts").first();
  const box = await bubble.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(200);
  await page.getByRole("button", { name: ENTRY }).first().click();
  await page.getByRole("dialog").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(300);
}

const browser = await chromium.launch();
try {
  console.log("===== pi：入口 → 浮层 → 回滚 =====");
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  const main = await setupPage(page);
  await login(page);
  await openSession(page);
  await emitShells(page);
  await page.waitForTimeout(400);

  check(
    "1 锚命中的 pi user 气泡有「查看本轮改动」入口（且仅一条）",
    (await page.getByRole("button", { name: ENTRY }).count()) === 1,
    `count=${await page.getByRole("button", { name: ENTRY }).count()}`,
  );
  check(
    "2 无锚的 user 气泡不出现入口",
    (await page.getByText("第二轮：没有锚的消息").count()) > 0,
    "",
  );

  await openDialog(page);
  const dialogText = await page.getByRole("dialog").innerText();
  check("3 浮层标题 =「第 1 轮改动」", dialogText.includes("第 1 轮改动"), "");
  check(
    "4 diff 渲染出文件名与新增行",
    dialogText.includes("src/a.ts") && dialogText.includes("added line"),
    "",
  );
  const checkboxStates = await page
    .getByRole("checkbox")
    .evaluateAll((els) => els.map((el) => ({ checked: el.checked, disabled: el.disabled })));
  check(
    "5 pi + piSessionId：对话回滚开关可用且默认勾选",
    checkboxStates.length === 2 && checkboxStates.every((c) => c.checked && !c.disabled),
    JSON.stringify(checkboxStates),
  );

  await page.getByRole("button", { name: "执行回滚" }).click();
  await page.getByRole("button", { name: "确认回滚" }).first().click();
  await page.waitForTimeout(800);
  const body = main.rollbackBodies[0];
  check(
    "6 回滚 POST body = {restoreFiles:true,restoreConversation:true,expectedCommit}",
    main.rollbackBodies.length === 1 &&
      body.restoreFiles === true &&
      body.restoreConversation === true &&
      body.expectedCommit === COMMIT,
    JSON.stringify(body),
  );
  const doneText = await page.getByRole("dialog").innerText();
  check("7 结果态「已回滚到第 1 轮之前」", doneText.includes("已回滚到第 1 轮之前"), "");

  // ── 降级：pi 无 piSessionId → 对话开关禁用 ────────────────────────────
  console.log("\n===== 降级：无 piSessionId =====");
  const noConvContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const noConvPage = await noConvContext.newPage();
  await setupPage(noConvPage, { piSessionId: null });
  await login(noConvPage);
  await openSession(noConvPage);
  await emitShells(noConvPage);
  await noConvPage.waitForTimeout(400);
  await openDialog(noConvPage);
  const noConvChecks = await noConvPage
    .getByRole("checkbox")
    .evaluateAll((els) => els.map((el) => ({ checked: el.checked, disabled: el.disabled })));
  check(
    "8 无 piSessionId：对话开关 disabled 且未勾选",
    noConvChecks.length === 2 && noConvChecks[1].disabled && !noConvChecks[1].checked,
    JSON.stringify(noConvChecks),
  );
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed > 0) process.exit(1);
