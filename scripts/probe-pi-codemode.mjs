// 探针：pi codemode 工具卡（批次6，UI 接线面）。
//
// 覆盖单测（pi-frames.test.ts toolResult.details → artifact）测不到的真实浏览器渲染：
//   - pi 历史帧里的 codemode tool-call + toolResult(details) → 专用卡片（非通用回退）；
//   - 折叠头：脚本首行 detail、嵌套调用数 trailing、失败卡错误图标态；
//   - 展开体：脚本源码 pre（等宽 + max-h 滚动容器）、嵌套调用清单（ok/error/cancelled
//     状态文案 + 名称 + 参数 + 耗时 + 错误信息）、输出文本、fullOutputPath 提示；
//   - 无 details 的 toolResult 降级（脚本 + 输出，无嵌套调用段、不崩）；
//   - 失败输出用 error-text 语义色（与同页 token 物化值一致，非裸色）。
// mock 纪律（verification.md）：REST /api/overview 与 /api/sessions/stream 同源。
// 用法：bun scripts/probe-pi-codemode.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj-pi-codemode";
const SESSION_ID = "agent_pi_codemode";

const LONG_SCRIPT = [
  "const r = await tools.ls({ path: '.' });",
  "const files = r.output.split('\\n');",
  ...Array.from(
    { length: 20 },
    (_, i) => `// line ${i + 1} filler to overflow the capped script box`,
  ),
  "return files.length;",
].join("\n");

const ERROR_SCRIPT = "throw new Error('boom');";
const PLAIN_SCRIPT = "return await tools.grep({ pattern: 'TODO' });";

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
  displayName: "pi codemode 会话",
  status: "done",
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T02:00:00Z",
  mode: "chat",
  piSessionId: "pi-sess-codemode",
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

const piEvent = (seq, message) =>
  JSON.stringify({ type: "pi_event", seq, event: { type: "message_end", message } });

const userFrame = (seq, text) => piEvent(seq, { role: "user", content: text, timestamp: 1 });

const assistantToolCallsFrame = (seq, calls) =>
  piEvent(seq, {
    role: "assistant",
    content: calls.map((c) => ({ type: "toolCall", ...c })),
    stopReason: "toolUse",
    timestamp: 2,
  });

const toolResultFrame = (seq, { id, text, isError = false, details }) =>
  piEvent(seq, {
    role: "toolResult",
    toolCallId: id,
    toolName: "codemode",
    content: [{ type: "text", text }],
    isError,
    timestamp: 3,
    ...(details !== undefined ? { details } : {}),
  });

const OK_DETAILS = {
  calls: [
    { id: "cm-1/0", name: "ls", args: '{"path":"."}', status: "ok", durationMs: 42.4 },
    {
      id: "cm-1/1",
      name: "mcp__ar_hub__wiki_read",
      args: '{"slug":"missing"}',
      status: "error",
      durationMs: 120,
      error: "Not found",
    },
    {
      id: "cm-1/2",
      name: "bash",
      args: '{"command":"sleep 100"}',
      status: "cancelled",
    },
  ],
  fullOutputPath: "/tmp/codemode-full-output.txt",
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

  // pi stream 回放：三条 codemode 调用（成功+details / 失败无 details / 成功无 details）。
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
      ws.send(JSON.stringify({ type: "history_start", count: 7 }));
      ws.send(userFrame(0, "用脚本汇总一下"));
      ws.send(
        assistantToolCallsFrame(1, [
          { id: "cm-1", name: "codemode", arguments: { code: LONG_SCRIPT } },
          { id: "cm-2", name: "codemode", arguments: { code: ERROR_SCRIPT } },
          { id: "cm-3", name: "codemode", arguments: { code: PLAIN_SCRIPT } },
        ]),
      );
      ws.send(
        toolResultFrame(2, {
          id: "cm-1",
          text: "Script completed\nWall time: 1.23s\n\n==> text 1/1 <==\n42",
          details: OK_DETAILS,
        }),
      );
      ws.send(
        toolResultFrame(3, {
          id: "cm-2",
          text: "Script failed\nWall time: 0.01s\nScript error: boom",
          isError: true,
        }),
      );
      ws.send(
        toolResultFrame(4, {
          id: "cm-3",
          text: "Script completed\nWall time: 0.05s\n==> text 1/1 <==\n3 matches",
        }),
      );
      ws.send(JSON.stringify({ type: "history_end" }));
      ws.send(JSON.stringify({ type: "live_start", count: 0 }));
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
  // CSS 落盘硬闸（verification.md）：本探针大量断 computed style，漏 CSS 时须先中止。
  const css = await verifyCssFlushed({
    origin: WEB_ORIGIN,
    expectClasses: [
      "max-h-64",
      "overflow-y-auto",
      "rounded-input",
      "bg-codeblock",
      "border-sep",
      "font-mono",
      "text-micro",
      "text-error-text",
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
  // 登录后再收集 console error（登录前 /api 的 401 属预期噪声）。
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
  await page.getByText("用脚本汇总一下").first().waitFor({ timeout: 15_000 });
  await emitShells(page);
  await page.waitForTimeout(600);

  // 三张 codemode 卡片（badge「脚本」；非通用「工具」卡）。
  const headers = page.getByRole("button").filter({ hasText: "脚本" });
  check(
    "三张 codemode 专用卡在场",
    (await headers.count()) === 3,
    `count=${await headers.count()}`,
  );

  const cardFor = (headerText) => headers.filter({ hasText: headerText }).first();
  const okCard = cardFor("tools.ls");
  const errCard = cardFor("throw new Error");
  const plainCard = cardFor("tools.grep");

  check(
    "折叠头显示脚本首行 detail",
    ((await okCard.innerText()) ?? "").includes("const r = await tools.ls({ path: '.' });"),
    "",
  );
  check(
    "折叠头 trailing 显示嵌套调用数（3 次调用）",
    ((await okCard.innerText()) ?? "").includes("3 次调用"),
    await okCard.innerText(),
  );

  // 展开成功卡：脚本 + 嵌套调用清单 + 输出 + 完整输出路径。
  check("折叠头 aria-expanded=false", (await okCard.getAttribute("aria-expanded")) === "false");
  await okCard.click();
  await page.waitForTimeout(200);
  check("展开后 aria-expanded=true", (await okCard.getAttribute("aria-expanded")) === "true");
  const okRoot = okCard.locator("xpath=..");
  const okText = await okRoot.innerText();
  check("展开后脚本源码可见", okText.includes("return files.length;"), "");
  check(
    "嵌套调用行：ok/error/cancelled 状态文案 + 名称 + 错误信息 + 耗时（浮点取整）",
    okText.includes("成功") &&
      okText.includes("mcp__ar_hub__wiki_read") &&
      okText.includes("失败") &&
      okText.includes("已取消") &&
      okText.includes("Not found") &&
      okText.includes("42ms") &&
      okText.includes("120ms") &&
      !okText.includes("42.4"),
    "",
  );
  check("输出文本可见", okText.includes("Script completed"), "");
  check("fullOutputPath 提示可见", okText.includes("完整输出：/tmp/codemode-full-output.txt"), "");

  // 脚本容器几何：等宽字体 + 高度被 max-h-64 限制且可滚（长脚本溢出）。
  const scriptMetrics = await okRoot
    .locator("pre")
    .first()
    .evaluate((pre) => {
      const cs = getComputedStyle(pre);
      const box = pre.parentElement;
      const boxCs = box ? getComputedStyle(box) : null;
      const tokenProbe = document.createElement("span");
      tokenProbe.className = "bg-codeblock";
      document.body.appendChild(tokenProbe);
      const expectedBg = getComputedStyle(tokenProbe).backgroundColor;
      tokenProbe.remove();
      return {
        fontFamily: cs.fontFamily,
        boxClientHeight: box?.clientHeight ?? 0,
        boxScrollHeight: box?.scrollHeight ?? 0,
        overflowY: boxCs?.overflowY ?? "",
        boxBg: boxCs?.backgroundColor ?? "",
        expectedBg,
        lineHeight: cs.lineHeight,
        fontSize: cs.fontSize,
      };
    });
  check(
    "脚本块等宽字体 + 限高滚动（max-h-64 ≈ 256px）+ bg-codeblock 语义底",
    /mono/i.test(scriptMetrics.fontFamily) &&
      scriptMetrics.overflowY === "auto" &&
      scriptMetrics.boxClientHeight > 0 &&
      scriptMetrics.boxClientHeight <= 260 &&
      scriptMetrics.boxScrollHeight > scriptMetrics.boxClientHeight &&
      scriptMetrics.boxBg === scriptMetrics.expectedBg,
    JSON.stringify(scriptMetrics),
  );
  check(
    "脚本块行高走 text-micro 固定行高（13px）",
    scriptMetrics.lineHeight === "13px",
    JSON.stringify({ lh: scriptMetrics.lineHeight, fs: scriptMetrics.fontSize }),
  );
  const pathFont = await okRoot
    .locator("span.font-mono")
    .filter({ hasText: "/tmp/codemode-full-output.txt" })
    .first()
    .evaluate((el) => getComputedStyle(el).fontFamily);
  check("完整输出路径等宽字体", /mono/i.test(pathFont), pathFont);

  // 失败卡：错误输出用 error-text 语义色（与 token 物化值一致）+ 头部错误态图标。
  const errIconClass = (await errCard.locator("svg").first().getAttribute("class")) ?? "";
  check(
    "失败卡头部图标带错误态样式（opacity-50 + text-error）",
    errIconClass.includes("opacity-50") && errIconClass.includes("text-error"),
    errIconClass,
  );
  await errCard.click();
  await page.waitForTimeout(200);
  const errRoot = errCard.locator("xpath=..");
  const errText = await errRoot.innerText();
  check("失败卡输出含 Script error", errText.includes("Script error: boom"), "");
  const errColor = await errRoot
    .locator("pre")
    .last()
    .evaluate((pre) => {
      const probe = document.createElement("span");
      probe.className = "text-error-text";
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return { actual: getComputedStyle(pre).color, expected };
    });
  check(
    "失败输出使用 error-text 语义色（与 token 物化值一致）",
    errColor.actual === errColor.expected,
    JSON.stringify(errColor),
  );

  // 无 details 卡：降级展示脚本 + 输出，无嵌套调用段；折叠态 trailing 走中文字符文案。
  const plainTrailing = await plainCard.innerText();
  check(
    "折叠态 trailing 走 i18n 字符计数（中文「字符」，非英文 chars）",
    plainTrailing.includes("字符") && !plainTrailing.includes("chars"),
    plainTrailing,
  );
  await plainCard.click();
  await page.waitForTimeout(200);
  const plainRoot = plainCard.locator("xpath=..");
  const plainText = await plainRoot.innerText();
  check(
    "无 details 卡降级：脚本 + 输出在场且无嵌套调用段",
    plainText.includes("tools.grep") &&
      plainText.includes("3 matches") &&
      !plainText.includes("成功") &&
      !plainText.includes("完整输出："),
    "",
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
