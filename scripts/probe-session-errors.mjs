#!/usr/bin/env bun
// 探针：会话内错误提示框收敛 + 合理重试（redesign-v2 §6.83）。
//
// 覆盖单测测不到的真实浏览器渲染与交互（DOM 几何 / computed style 硬数据，禁 vision）：
//   A. 会话面板加载失败（AgentPanelRouter isLoadingError → SessionLoadErrorPanel）：
//      面板样式契约（rounded-card 20 / 标题 15·600 danger / 正文 13 danger / glisse filled
//      lg 40 主钮 + refresh 图标 20×20），重试失败保持错误态，重试成功恢复聊天内容；
//   B. 终端连接错误（SessionDetail error 帧）：连接失败面板样式契约，点「重试」重连
//      （新 WS 连接）并恢复终端；
//   C. Claude 会话内错误：ApiErrorRow（rounded-card danger 卡 / mono 13 danger 行 / 两枚
//      16px 图标（chevron + warning）/ 折叠时无 pre / 展开后 chevron 换形 + pre 11px ink-1）、
//      RetryIndicator 共享 RetryCountBar（14 圆角 / 无按钮 / 标题 13·600 danger /
//      次行 11 warning）、ClaudeChat detail.error 面板（refetch 500 → 面板 + 重试恢复）；
//   D. Pi 会话三态：错误横幅（auth：认证失败 + 重试主钮 md 32 / context：压缩上下文钮无重试）、
//      压缩运行态状态行 + 压缩恢复横幅（上下文已压缩 + check 图标 + 重试）、
//      自动重试条（共享 RetryCountBar + glass sm 停止重试钮）与对应上行帧（user / compact /
//      abort_retry）；
//   E. 移动端（iPhone 390×844）会话面板顶部非滚动条让位（redesign-v2 §6.88）：Pi 错误横幅 /
//      notice / status / compaction 共用单一让位容器（margin-top = 导航行底，不倍数叠加），
//      Claude detail.error 顶部错误面板、会话加载失败面板均落在导航行（+ 置顶条 24px）下沿
//      之下，标题与按钮 elementFromPoint 命中自身；**让位只消费一次**（顶部条 CONSUMED 归零
//      变量 → 下游滚动器 padding-top = 16px / 无顶部条 = 16 + inset；嵌套场景不二次叠加）；
//      wikiRef 条、模式切换 pending 条纳入同规则；触屏重试钮 ≥44；safe-area 40px 模拟下
//      让位量跟随；桌面（A/C/D）变量未声明 = 0px 零回归。
//
// AutoRetryBanner 的样式/行为由 `probe-v2-m8-gaps.mjs` Part 5 覆盖（同共享 RetryCountBar）。
// mock 纪律（verification.md）：REST /api/overview 与 /api/sessions/stream 同源。
// 密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
// 用法：systemd-run --scope --user -p MemoryMax=4G -- bun scripts/probe-session-errors.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const T0 = "2026-12-30T00:00:00.000Z";
/** 移动视口上下文（iPhone 390×844，hasTouch → pointer: coarse，touch: variant 生效）。
 *  UA 为 Safari iPhone：会命中的 `IS_WEBKIT` 分支只有 `MobileNavScrollArea`（§39 回退原生滚动）
 *  与 `file-browser.tsx`，会话面板（Pi / Claude / 终端 / pending 条 / wikiRef）路径不受影响，
 *  DOM 几何断言与 UA 无关。 */
const MOBILE_CTX = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  locale: "zh-CN",
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
};
/** SessionLoadErrorPanel 错误面板上方的固定基距（`pt-[calc(1.5rem+var(--shell-nav-overlay-inset,0px))]`）。 */
const LOAD_ERROR_BASE_PAD_PX = 24;
/** 移动根让位（--shell-nav-overlay-inset）的导航行高：safe-area 0 + 52（置顶条可见时探针按运行时实测 navBottom）。 */
const NAV_BAR_PX = 52;
/** Claude 滚动器固定基距（`pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]`）。 */
const SCROLLER_BASE_PAD_PX = 16;

let allPass = true;
function check(name, cond, detail = "") {
  if (!cond) allPass = false;
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}
function section(title) {
  console.log(`\n── ${title}`);
}

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function makeSession(project, id, extra = {}) {
  return {
    id,
    projectName: project,
    provider: "claude",
    displayName: id,
    status: "idle",
    createdAt: T0,
    updatedAt: T0,
    mode: "chat",
    model: "sonnet",
    permissionMode: "default",
    claudeSessionId: `claude-probe-err-${id}`,
    ...extra,
  };
}

const candidateOf = (project, s) => ({
  type: "agent",
  projectName: project,
  sessionId: s.id,
  displayName: s.displayName,
  status: s.status,
  provider: s.provider,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

function safeSend(ws, frame) {
  try {
    ws.send(JSON.stringify(frame));
  } catch {
    /* socket closed */
  }
}

async function until(fn, timeout = 8000, interval = 50) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, interval));
  }
  return false;
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1200);
}

/** 公共 REST mock + sessions-stream WS（同源壳帧，登录后覆盖 overview 缓存）。 */
async function installBase(page, { project, sessions, listSessions = sessions, state }) {
  await mockAgentProviders(page);
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: [project],
        candidates: sessions.map((s) => candidateOf(project, s)),
      }),
    ),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  await page.route(new RegExp(`/api/projects/${project}$`), (r) =>
    r.fulfill(
      json({
        project: {
          name: project,
          path: `/tmp/${project}`,
          homePath: "/tmp",
          agentSessionCount: sessions.length,
          terminalSessionCount: 0,
        },
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${project}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: listSessions })),
  );
  await page.route(new RegExp(`/api/projects/${project}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/checkpoints$/, (r) =>
    r.fulfill(json({ repository: false, checkpoints: [] })),
  );
  await page.route(/\/auto-retry\/status$/, (r) => r.fulfill(json({ scheduled: false })));
  await page.route(/\/skill-slash-catalog$/, (r) => r.fulfill(json({ commands: [] })));

  // 其它未显式 mock 的 WS（如 terminal stream）透传；后注册的具体路由优先命中。
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  await page.routeWebSocket(/\/api\/sessions\/stream(?:\?|$)/, (ws) => {
    state.sessionsWs = ws;
    ws.onMessage(() => {});
    const emit = () =>
      safeSend(ws, {
        type: "sessions",
        sessions: sessions.map((s) => candidateOf(project, s)),
      });
    emit();
    setTimeout(emit, 250);
    setTimeout(emit, 800);
  });
}

/** 读取 ResourceStatePanel 错误面板的几何 / 计算样式 + 页内 token 基准色。 */
function auditPanel(page, titleText) {
  return page.evaluate((title) => {
    const probeColor = (v) => {
      const s = document.createElement("span");
      s.style.color = v;
      document.body.appendChild(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    };
    const probeBg = (v) => {
      const s = document.createElement("span");
      s.style.backgroundColor = v;
      document.body.appendChild(s);
      const c = getComputedStyle(s).backgroundColor;
      s.remove();
      return c;
    };
    // glisse 按钮内部会挂 `inert` 克隆（understudy，首按预览）——取文本/图标/按钮数时剔除。
    const labelOf = (b) => {
      if (!b) return null;
      const c = b.cloneNode(true);
      c.querySelectorAll("[inert]").forEach((n) => n.remove());
      return c.textContent.trim();
    };
    const titleEl = [...document.querySelectorAll("p")].find((p) => p.textContent.trim() === title);
    if (!titleEl) return null;
    const panel = titleEl.parentElement;
    const msgEl = panel.querySelectorAll("p")[1] ?? null;
    const btn = panel.querySelector("button:not([inert])");
    const icon = btn?.querySelector("[data-shell-icon]:not([inert] [data-shell-icon])") ?? null;
    const ps = getComputedStyle(panel);
    const ts = getComputedStyle(titleEl);
    const bs = btn ? getComputedStyle(btn) : null;
    const br = btn?.getBoundingClientRect();
    const ir = icon?.getBoundingClientRect();
    return {
      panelRadius: ps.borderRadius,
      panelBg: ps.backgroundColor,
      titleText: titleEl.textContent.trim(),
      titleSize: ts.fontSize,
      titleWeight: ts.fontWeight,
      titleColor: ts.color,
      msgText: msgEl?.textContent.trim() ?? null,
      msgSize: msgEl ? getComputedStyle(msgEl).fontSize : null,
      msgColor: msgEl ? getComputedStyle(msgEl).color : null,
      btnText: labelOf(btn),
      btnHtml: btn?.outerHTML ?? null,
      btnClass: btn?.className ?? "",
      btnVariant: btn?.getAttribute("data-variant") ?? null,
      btnHeight: br ? Math.round(br.height) : null,
      btnBg: bs?.backgroundColor ?? null,
      btnBgImage: bs?.backgroundImage ?? null,
      btnColor: bs?.color ?? null,
      iconW: ir ? Math.round(ir.width) : null,
      iconH: ir ? Math.round(ir.height) : null,
      dangerText: probeColor("var(--c-danger-text)"),
      primaryBg: probeBg("var(--primary)"),
      onAccent: probeColor("var(--on-accent)"),
    };
  }, titleText);
}

function checkPanel(a, label) {
  check(`${label} 面板圆角 = card 档 20`, a.panelRadius === "20px", a.panelRadius);
  check(`${label} 面板底色非透明（danger 面）`, a.panelBg !== "rgba(0, 0, 0, 0)", a.panelBg);
  check(
    `${label} 标题 15px/600 + danger 语义色`,
    a.titleSize === "15px" && a.titleWeight === "600" && a.titleColor === a.dangerText,
    `${a.titleSize}/${a.titleWeight}/${a.titleColor} vs ${a.dangerText}`,
  );
  check(
    `${label} 正文 13px + danger 语义色`,
    a.msgSize === "13px" && a.msgColor === a.dangerText,
    `${a.msgSize}/${a.msgColor}`,
  );
  check(
    `${label} 重试钮 = glisse filled lg（40 高，无渐变，主色底 + on-accent 字）`,
    a.btnVariant === "filled" &&
      a.btnClass.includes("lg-button") &&
      a.btnHeight === 40 &&
      !String(a.btnBgImage).includes("gradient") &&
      a.btnBg === a.primaryBg &&
      a.btnColor === a.onAccent,
    `${a.btnVariant}/${a.btnHeight}/${a.btnBg}/${a.btnColor}`,
  );
  check(`${label} refresh 图标 20×20`, a.iconW === 20 && a.iconH === 20, `${a.iconW}×${a.iconH}`);
}

const claudeUserMsg = (uuid, text) => ({
  type: "user",
  uuid,
  isUserInput: true,
  session_id: "s1",
  message: { role: "user", content: [{ type: "text", text }] },
});
const claudeAssistantMsg = (uuid, id, text) => ({
  type: "assistant",
  uuid,
  message: { id, role: "assistant", content: [{ type: "text", text }] },
  session_id: "s1",
});

/** §6.88 桌面零回归量度：目标元素自身 + 祖先的 `--shell-nav-overlay-inset` / padding-top。 */
function auditDesktopOverlay(page, selector, titleText) {
  return page.evaluate(
    ({ sel, title }) => {
      const titleEl = [...document.querySelectorAll("p, div, span")].find(
        (n) => n.children.length === 0 && n.textContent.trim() === title,
      );
      const el = titleEl?.closest(sel) ?? document.querySelector(sel);
      if (!el) return null;
      const walk = (node, n) => {
        let cur = node;
        for (let i = 0; i < n && cur; i += 1) cur = cur.parentElement;
        return cur;
      };
      const root = walk(el, 2); // 面板 → wrapper → 根容器（SessionLoadErrorPanel / 外层 wrapper）
      const target = root ?? el.parentElement;
      return {
        inset: getComputedStyle(el).getPropertyValue("--shell-nav-overlay-inset").trim(),
        parentMarginTop: el.parentElement ? getComputedStyle(el.parentElement).marginTop : null,
        grandPaddingTop: getComputedStyle(target).paddingTop,
      };
    },
    { sel: selector, title: titleText },
  );
}

// ── Part A：会话面板加载失败 + 重试恢复 ─────────────────────────────────────
async function runPartA(browser) {
  section("Part A — 会话面板加载失败（SessionLoadErrorPanel）+ 重试恢复");
  const project = "proj-sess-err-a";
  const session = makeSession(project, "agent_probe_sess_err_a");
  const state = { sessionsWs: null, claudeConnects: 0, claudeSent: [] };
  let failDetail = true;

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  const detailRe = new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`);
  await installBase(page, { project, sessions: [session], listSessions: [], state });
  await page.route(detailRe, (r) =>
    failDetail
      ? r.fulfill(json({ error: { code: "PROBE", message: "injected" } }, 500))
      : r.fulfill(
          json({
            session,
            availableModels: ["sonnet"],
            availablePermissionModes: ["default"],
          }),
        ),
  );
  await page.routeWebSocket(/claude-stream/, (ws) => {
    state.claudeConnects += 1;
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        state.claudeSent.push(msg);
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* ignore */
      }
    });
    setTimeout(() => {
      for (const frame of [
        { type: "session_init", resume: false, replay: "full" },
        { type: "history_start", count: 2 },
        claudeUserMsg("uuid-u1", "请回复"),
        claudeAssistantMsg("uuid-a1", "a1", "这是会话面板的回复"),
        { type: "history_end" },
        { type: "live_start", count: 0 },
        { type: "live_end" },
      ]) {
        safeSend(ws, frame);
      }
    }, 60);
  });

  await login(page);
  await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);

  await until(
    async () => (await page.getByText("无法加载会话。", { exact: true }).count()) > 0,
    10000,
  );
  const panel = await auditPanel(page, "无法加载会话。");
  check("A1 错误面板出现：标题「无法加载会话。」", panel?.titleText === "无法加载会话。");
  check(
    "A2 正文 = 第一手错误 message",
    panel?.msgText === "Agent 会话详情获取失败: 500",
    panel?.msgText ?? "null",
  );
  check("A3 重试钮文案「重试」", panel?.btnText === "重试", panel?.btnText ?? "null");
  if (panel) checkPanel(panel, "A4");
  // §6.88 桌面零回归：`--shell-nav-overlay-inset` 仅移动工作台根声明；桌面未声明（""，
  // 变量回退 0px）且 lg:pt-0 使根容器 padding-top=0（垂直居中不变）。
  const desktopA = await auditDesktopOverlay(page, '[role="alert"]', "无法加载会话。");
  check(
    "A4b 桌面零回归：变量未声明 + 根容器 padding-top=0（lg:pt-0 垂直居中不变）",
    desktopA !== null && desktopA.inset === "" && desktopA.grandPaddingTop === "0px",
    JSON.stringify(desktopA),
  );

  // 点击重试（仍 500）→ 错误面板保持，按钮恢复可用。
  const retryBtn = page
    .getByText("无法加载会话。", { exact: true })
    .locator("..")
    .getByRole("button");
  await Promise.all([
    page.waitForResponse((res) => detailRe.test(res.url()) && res.status() === 500, {
      timeout: 15000,
    }),
    retryBtn.click(),
  ]);
  const stillErr = await until(async () => {
    const shown = (await page.getByText("无法加载会话。", { exact: true }).count()) > 0;
    const enabled = await page.evaluate(() => {
      const t = [...document.querySelectorAll("p")].find(
        (p) => p.textContent.trim() === "无法加载会话。",
      );
      const b = t?.parentElement?.querySelector("button");
      return !!b && !b.disabled && b.getAttribute("aria-busy") === null;
    });
    return shown && enabled;
  }, 10000);
  check("A5 重试失败后错误面板仍在且按钮恢复可用", stillErr);

  // 让详情 200，再点重试 → 错误面板消失、聊天内容回来。
  failDetail = false;
  await Promise.all([
    page.waitForResponse((res) => detailRe.test(res.url()) && res.status() === 200, {
      timeout: 15000,
    }),
    retryBtn.click(),
  ]);
  const panelGone = await until(
    async () => (await page.getByText("无法加载会话。", { exact: true }).count()) === 0,
    10000,
  );
  check("A6 重试成功后面板消失", panelGone);
  const chatBack = await until(
    async () => (await page.getByText("这是会话面板的回复").count()) > 0,
    15000,
  );
  check("A7 重试成功恢复会话内容（claude stream 帧渲染）", chatBack);
  check(
    "A8 重试成功建立了 claude stream 连接",
    state.claudeConnects >= 1,
    String(state.claudeConnects),
  );

  await context.close();
}

// ── Part B：终端连接错误 + 重连 ─────────────────────────────────────────────
async function runPartB(browser) {
  section("Part B — 终端连接错误（SessionDetail error 帧）+ 重试重连");
  const project = "proj-sess-err-b";
  const session = makeSession(project, "agent_probe_sess_err_b", {
    provider: "codex",
    displayName: "Probe Session Err B",
    mode: "terminal",
    claudeSessionId: undefined,
  });
  const state = { sessionsWs: null, agentStreamConnects: 0, agentSent: [] };

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await installBase(page, { project, sessions: [session], state });
  await page.route(
    new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
    (r) => r.fulfill(json({ session, availableModels: [], availablePermissionModes: [] })),
  );
  await page.routeWebSocket(
    new RegExp(`/api/projects/${project}/agent-sessions/${session.id}/stream`),
    (ws) => {
      state.agentStreamConnects += 1;
      const n = state.agentStreamConnects;
      ws.onMessage((data) => {
        try {
          const msg = JSON.parse(String(data));
          state.agentSent.push(msg);
          if (msg.type === "ping") safeSend(ws, { type: "status", status: "connected" });
        } catch {
          /* ignore */
        }
      });
      setTimeout(() => {
        if (n === 1) {
          safeSend(ws, { type: "error", code: "CONN_LOST", message: "注入连接错误" });
        } else {
          safeSend(ws, { type: "status", status: "connected" });
          safeSend(ws, { type: "output", data: "\u001b[32mhello-session-err\u001b[0m\r\n" });
        }
      }, 100);
    },
  );

  await login(page);
  await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);

  await until(async () => (await page.getByText("连接失败", { exact: true }).count()) > 0, 12000);
  const panel = await auditPanel(page, "连接失败");
  check("B1 连接失败面板出现", panel?.titleText === "连接失败");
  check(
    "B2 正文 = 服务端 error 帧 code: message",
    panel?.msgText === "CONN_LOST: 注入连接错误",
    panel?.msgText ?? "null",
  );
  check(
    "B3 重试钮文案「重试」",
    panel?.btnText === "重试",
    `${panel?.btnText ?? "null"} :: ${panel?.btnHtml ?? "null"}`,
  );
  if (panel) checkPanel(panel, "B4");

  const retryBtn = page.getByText("连接失败", { exact: true }).locator("..").getByRole("button");
  await retryBtn.click();
  const reconnected = await until(() => state.agentStreamConnects >= 2, 8000);
  check("B5 点重试后新建 WS 连接（重连）", reconnected, `connects=${state.agentStreamConnects}`);
  const gone = await until(
    async () => (await page.getByText("连接失败", { exact: true }).count()) === 0,
    8000,
  );
  check("B6 重连后连接失败面板消失", gone);

  await context.close();
}

// ── Part C：Claude ApiErrorRow + RetryIndicator + detail.error ──────────────
async function runPartC(browser) {
  section("Part C — Claude ApiErrorRow / RetryCountBar / detail.error 重试");
  const project = "proj-sess-err-c";
  const session = makeSession(project, "agent_probe_sess_err_c");
  const dummy = makeSession(project, "agent_probe_sess_err_dummy", { displayName: "Dummy" });
  const state = { sessionsWs: null, claudeConnects: 0, claudeSent: [] };
  let failDetail = false;

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  const detailRe = new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`);
  await installBase(page, { project, sessions: [session], state });
  await page.route(detailRe, (r) =>
    failDetail
      ? r.fulfill(json({ error: { code: "PROBE", message: "injected" } }, 500))
      : r.fulfill(
          json({
            session,
            availableModels: ["sonnet"],
            availablePermissionModes: ["default"],
          }),
        ),
  );
  await page.routeWebSocket(/claude-stream/, (ws) => {
    state.claudeConnects += 1;
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        state.claudeSent.push(msg);
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* ignore */
      }
    });
    setTimeout(() => {
      for (const frame of [
        { type: "session_init", resume: false, replay: "full" },
        { type: "history_start", count: 3 },
        claudeUserMsg("uuid-u1", "请回复"),
        claudeAssistantMsg("uuid-a1", "a1", "这是 claude 的回复"),
        {
          type: "assistant",
          uuid: "uuid-e1",
          parentUuid: "uuid-a1",
          isApiErrorMessage: true,
          error: "rate_limit",
          retryAttempt: 2,
          maxRetries: 5,
          retryInMs: 3200,
          session_id: "s1",
          message: {
            id: "err1",
            model: "<synthetic>",
            role: "assistant",
            content: [
              { type: "text", text: "API Error: 429 Too Many Requests\nrequest_id: req_123" },
            ],
          },
        },
        { type: "history_end" },
        { type: "live_start", count: 1 },
        {
          type: "system",
          subtype: "api_retry",
          attempt: 2,
          max_retries: 5,
          retry_delay_ms: 30000,
          error: "rate_limit",
          error_status: 429,
        },
        { type: "live_end" },
      ]) {
        safeSend(ws, frame);
      }
    }, 60);
  });

  await login(page);
  await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
  await until(async () => (await page.getByText("这是 claude 的回复").count()) > 0, 15000);

  const readRow = () =>
    page.evaluate(() => {
      const probeColor = (v) => {
        const s = document.createElement("span");
        s.style.color = v;
        document.body.appendChild(s);
        const c = getComputedStyle(s).color;
        s.remove();
        return c;
      };
      // glisse 按钮内部的 `inert` 克隆（understudy）排除在文本/图标/按钮计数之外。
      const labelOf = (b) => {
        if (!b) return "";
        const c = b.cloneNode(true);
        c.querySelectorAll("[inert]").forEach((n) => n.remove());
        return c.textContent;
      };
      const btn = [...document.querySelectorAll("button[aria-expanded]:not([inert])")].find((b) =>
        labelOf(b).includes("重试 2/5"),
      );
      if (!btn) return null;
      const root = btn.parentElement;
      const icons = [...btn.querySelectorAll("[data-shell-icon]")].filter(
        (i) => !i.closest("[inert]"),
      );
      const cs = getComputedStyle(btn);
      const rs = getComputedStyle(root);
      const pre = root.querySelector("pre");
      return {
        rootRadius: rs.borderRadius,
        rootBg: rs.backgroundColor,
        text: labelOf(btn),
        fontSize: cs.fontSize,
        fontFamily: cs.fontFamily,
        color: cs.color,
        iconCount: icons.length,
        iconRects: icons.map((i) => {
          const r = i.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        }),
        firstIconHtml: icons[0]?.innerHTML ?? "",
        expanded: btn.getAttribute("aria-expanded"),
        preSize: pre ? getComputedStyle(pre).fontSize : null,
        preColor: pre ? getComputedStyle(pre).color : null,
        preText: pre?.textContent ?? null,
        dangerText: probeColor("var(--c-danger-text)"),
        ink1: probeColor("var(--ink-1)"),
      };
    });

  const rowReady = await until(async () => (await readRow()) !== null, 10000);
  check("C1 ApiErrorRow 出现（含重试 2/5 元数据行）", rowReady);
  const row = await readRow();
  if (row) {
    check(
      "C2 折叠行文案含 fallback label「error」与「重试 2/5，3.2s 后」",
      row.text.includes("error") && row.text.includes("重试 2/5，3.2s 后"),
      row.text,
    );
    check(
      "C3 行内无字符图标（chevron/warning 走 ShellIcon）",
      !/[▸▾✕›‹>]/.test(row.text),
      row.text,
    );
    check(
      "C4 错误卡圆角 = card 档 20 + danger 底非透明",
      row.rootRadius === "20px" && row.rootBg !== "rgba(0, 0, 0, 0)",
      `${row.rootRadius}/${row.rootBg}`,
    );
    check(
      "C5 折叠行 13px mono + danger 语义色",
      row.fontSize === "13px" && /mono/i.test(row.fontFamily) && row.color === row.dangerText,
      `${row.fontSize}/${row.color}`,
    );
    check(
      "C6 两枚 ShellIcon（chevron + warning）各 16×16",
      row.iconCount === 2 && row.iconRects.every((r) => r.w === 16 && r.h === 16),
      JSON.stringify(row.iconRects),
    );
    check(
      "C7 折叠态 aria-expanded=false 且无 pre 详情",
      row.expanded === "false" && row.preSize === null,
      String(row.expanded),
    );
  }
  const firstIconBefore = row?.firstIconHtml ?? "";

  const rowBtn = page.locator("button[aria-expanded]").filter({ hasText: "重试 2/5" });
  await rowBtn.click();
  const expanded = await until(async () => {
    const r = await readRow();
    return r !== null && r.expanded === "true" && r.preSize !== null;
  }, 5000);
  check("C8 点击展开：aria-expanded=true 且详情 pre 出现", expanded);
  const rowOpen = await readRow();
  if (rowOpen) {
    check(
      "C9 展开后 chevron 图标换形（首图标 innerHTML 变化）",
      rowOpen.firstIconHtml !== firstIconBefore && rowOpen.firstIconHtml.length > 0,
    );
    check(
      "C10 展开详情 11px + ink-1 语义色，含完整错误原文",
      rowOpen.preSize === "11px" &&
        rowOpen.preColor === rowOpen.ink1 &&
        rowOpen.preText.includes("API Error: 429 Too Many Requests") &&
        rowOpen.preText.includes("request_id: req_123"),
      `${rowOpen.preSize}/${rowOpen.preColor}`,
    );
  }

  // RetryIndicator（共享 RetryCountBar）：无按钮、14 圆角、标题 13/600 danger、次行 11 warning。
  await until(async () => (await page.locator("[data-retry-count-bar]").count()) > 0, 8000);
  const bar = await page.evaluate(() => {
    const probeColor = (v) => {
      const s = document.createElement("span");
      s.style.color = v;
      document.body.appendChild(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    };
    const el = document.querySelector("[data-retry-count-bar]");
    if (!el) return null;
    const status = el.querySelector('[role="status"]');
    const icon = el.querySelector("[data-shell-icon]");
    const metaEl = el.children[1] ?? null;
    const cs = getComputedStyle(el);
    const ss = status ? getComputedStyle(status) : null;
    const ms = metaEl ? getComputedStyle(metaEl) : null;
    const ir = icon?.getBoundingClientRect();
    return {
      barCount: document.querySelectorAll("[data-retry-count-bar]").length,
      radius: cs.borderRadius,
      bg: cs.backgroundColor,
      buttonCount: el.querySelectorAll("button").length,
      titleText: status?.textContent.trim() ?? null,
      titleSize: ss?.fontSize ?? null,
      titleWeight: ss?.fontWeight ?? null,
      titleColor: ss?.color ?? null,
      metaText: metaEl?.textContent.trim() ?? null,
      metaSize: ms?.fontSize ?? null,
      metaColor: ms?.color ?? null,
      iconW: ir ? Math.round(ir.width) : null,
      iconH: ir ? Math.round(ir.height) : null,
      dangerText: probeColor("var(--c-danger-text)"),
      warningText: probeColor("var(--c-warning-text)"),
    };
  });
  check(
    "C11 RetryIndicator 渲染共享 RetryCountBar（1 条）",
    bar?.barCount === 1,
    String(bar?.barCount),
  );
  if (bar) {
    check(
      "C12 重试条圆角 = input 档 14 + danger 底非透明",
      bar.radius === "14px" && bar.bg !== "rgba(0, 0, 0, 0)",
      `${bar.radius}/${bar.bg}`,
    );
    check("C13 重试条内无按钮（只读倒计时）", bar.buttonCount === 0, String(bar.buttonCount));
    check(
      "C14 标题「API 错误 · rate_limit」13px/600 + danger 色",
      bar.titleText === "API 错误 · rate_limit" &&
        bar.titleSize === "13px" &&
        bar.titleWeight === "600" &&
        bar.titleColor === bar.dangerText,
      `${bar.titleText}/${bar.titleSize}/${bar.titleWeight}/${bar.titleColor}`,
    );
    check(
      "C15 次行 11px + warning 色，含「后自动重发 · 第 2/5 次」",
      bar.metaSize === "11px" &&
        bar.metaColor === bar.warningText &&
        bar.metaText.includes("后自动重发 · 第 2/5 次"),
      `${bar.metaSize}/${bar.metaColor}/${bar.metaText}`,
    );
    check(
      "C16 warning 图标 16×16",
      bar.iconW === 16 && bar.iconH === 16,
      `${bar.iconW}×${bar.iconH}`,
    );
  }

  // detail.error：发含新候选的壳帧 → invalidate → refetch 500 → 内联错误面板 + 重试。
  failDetail = true;
  const wsReady = await until(() => !!state.sessionsWs, 5000);
  check("C17 sessions-stream 已连接（可推壳帧）", wsReady);
  if (state.sessionsWs) {
    safeSend(state.sessionsWs, {
      type: "sessions",
      sessions: [session, dummy].map((s) => candidateOf(project, s)),
    });
  }
  // 已有数据后 refetch 失败：标题分流为「无法刷新会话。」（detail.data 在场，§6.83 P2-1）。
  const detailErrShown = await until(
    async () => (await page.getByText("无法刷新会话。", { exact: true }).count()) > 0,
    15000,
  );
  check("C18 detail refetch 失败 → 会话内联错误面板出现", detailErrShown);
  const panel = await auditPanel(page, "无法刷新会话。");
  check(
    "C19 内联错误面板正文 = Agent 会话详情获取失败: 500",
    panel?.msgText === "Agent 会话详情获取失败: 500",
    panel?.msgText ?? "null",
  );
  check("C20 内联错误面板重试钮「重试」", panel?.btnText === "重试", panel?.btnText ?? "null");
  if (panel) checkPanel(panel, "C21");
  // §6.88 桌面零回归：wrapper margin-top=0（变量未声明 → `mt-[var(--shell-nav-overlay-inset,0px)]`
  // 回退 0px），布局与改前一致。
  const desktopC = await auditDesktopOverlay(page, '[role="alert"]', "无法刷新会话。");
  check(
    "C21b 桌面零回归：变量未声明 + wrapper margin-top=0",
    desktopC !== null && desktopC.inset === "" && desktopC.parentMarginTop === "0px",
    JSON.stringify(desktopC),
  );
  check(
    "C22 重试条不受 detail.error 影响（仍 1 条）",
    (await page.locator("[data-retry-count-bar]").count()) === 1,
  );

  failDetail = false;
  const panelRetry = page
    .getByText("无法刷新会话。", { exact: true })
    .locator("..")
    .getByRole("button");
  await Promise.all([
    page.waitForResponse((res) => detailRe.test(res.url()) && res.status() === 200, {
      timeout: 15000,
    }),
    panelRetry.click(),
  ]);
  const recovered = await until(
    async () =>
      (await page.getByText("无法刷新会话。", { exact: true }).count()) === 0 &&
      (await page.getByText("这是 claude 的回复").count()) > 0,
    10000,
  );
  check("C23 detail 重试成功：内联错误面板消失且聊天内容仍在", recovered);
  check(
    "C24 重试后重试条仍在（未被打断）",
    (await page.locator("[data-retry-count-bar]").count()) === 1,
  );

  await context.close();
}

// ── Part D：Pi 错误横幅 / 压缩 / 恢复横幅 / 自动重试条 ─────────────────────
async function runPartD(browser) {
  section("Part D — Pi 错误横幅 / 压缩 / 恢复横幅 / 自动重试条");
  const project = "proj-pi-err";
  const session = {
    id: "agent_pi_err",
    projectName: project,
    provider: "pi",
    displayName: "Pi err probe",
    status: "done",
    createdAt: T0,
    updatedAt: T0,
    mode: "chat",
    piSessionId: "pi-sess-err",
    modelAlias: "mock-model",
  };
  const state = { sessionsWs: null, piWs: null, piSent: [] };

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await installBase(page, { project, sessions: [session], state });
  await page.route(
    new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
    (r) => r.fulfill(json({ session, availableModels: [], availablePermissionModes: [] })),
  );
  await page.routeWebSocket(
    new RegExp(`/api/projects/${project}/agent-sessions/${session.id}/pi-agent-stream`),
    (ws) => {
      state.piWs = ws;
      ws.onMessage((data) => {
        try {
          const msg = JSON.parse(String(data));
          state.piSent.push(msg);
          if (msg.type === "ping") safeSend(ws, { type: "pong" });
        } catch {
          /* ignore */
        }
      });
      setTimeout(() => {
        for (const frame of [
          {
            type: "session_init",
            replay: "full",
            epoch: "ep-probe-session-errors",
            piSessionId: session.piSessionId,
          },
          { type: "pi_state", state: { sessionId: session.piSessionId }, status: "done" },
          { type: "history_start", count: 1 },
          { type: "pi_user_echo", text: "上次的提示", uuid: "u-echo-1" },
          { type: "history_end" },
          { type: "live_start", count: 0 },
          { type: "live_end" },
        ]) {
          safeSend(ws, frame);
        }
      }, 60);
    },
  );

  await login(page);
  await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
  await until(async () => (await page.getByText("上次的提示").count()) > 0, 15000);
  check("D0 pi 会话回放渲染（echo 气泡）", (await page.getByText("上次的提示").count()) > 0);
  const wsReady = await until(() => !!state.piWs, 5000);
  check("D0b pi-agent-stream 已连接", wsReady);
  if (!state.piWs) {
    await context.close();
    return;
  }

  const readPiBanner = (selector) =>
    page.evaluate((sel) => {
      const probeColor = (v) => {
        const s = document.createElement("span");
        s.style.color = v;
        document.body.appendChild(s);
        const c = getComputedStyle(s).color;
        s.remove();
        return c;
      };
      const probeBg = (v) => {
        const s = document.createElement("span");
        s.style.backgroundColor = v;
        document.body.appendChild(s);
        const c = getComputedStyle(s).backgroundColor;
        s.remove();
        return c;
      };
      const el = document.querySelector(sel);
      if (!el) return null;
      const textBox = el.querySelector('[role="alert"], [role="status"]');
      const icon = textBox?.querySelector("[data-shell-icon]");
      const ir = icon?.getBoundingClientRect();
      // 文本块结构：错误横幅 [标题, 原文, 建议]；恢复横幅无原文 [标题, 建议]。
      const parts = textBox?.children?.[1] ? [...textBox.children[1].children] : [];
      const titleEl = parts[0] ?? null;
      const hintEl = parts.length >= 2 ? parts[parts.length - 1] : null;
      const msgEl = parts.length >= 3 ? parts[1] : null;
      // glisse 按钮内部的 `inert` 克隆（understudy）排除在文本/按钮计数之外。
      const labelOf = (b) => {
        const c = b.cloneNode(true);
        c.querySelectorAll("[inert]").forEach((n) => n.remove());
        return c.textContent.trim();
      };
      const buttons = [...el.querySelectorAll("button:not([inert])")].map((b) => {
        const cs = getComputedStyle(b);
        const r = b.getBoundingClientRect();
        return {
          text: labelOf(b),
          cls: b.className,
          variant: b.getAttribute("data-variant"),
          size: b.getAttribute("data-size"),
          height: Math.round(r.height),
          bg: cs.backgroundColor,
          bgImage: cs.backgroundImage,
          color: cs.color,
        };
      });
      return {
        kind: el.getAttribute("data-pi-error") ?? el.getAttribute("data-pi-compacted"),
        hasRole: !!textBox,
        titleText: titleEl?.textContent.trim() ?? null,
        titleSize: titleEl ? getComputedStyle(titleEl).fontSize : null,
        titleWeight: titleEl ? getComputedStyle(titleEl).fontWeight : null,
        titleColor: titleEl ? getComputedStyle(titleEl).color : null,
        msgText: msgEl?.textContent.trim() ?? null,
        hintText: hintEl?.textContent.trim() ?? null,
        iconW: ir ? Math.round(ir.width) : null,
        iconH: ir ? Math.round(ir.height) : null,
        iconColor: icon ? getComputedStyle(icon).color : null,
        buttons,
        dangerText: probeColor("var(--c-danger-text)"),
        successText: probeColor("var(--c-success-text)"),
        onAccent: probeColor("var(--on-accent)"),
        primaryBg: probeBg("var(--primary)"),
      };
    }, selector);

  // ── (1) auth 错误横幅 ──
  safeSend(state.piWs, { type: "pi_error", message: "401 Unauthorized" });
  await until(async () => (await page.locator('[data-pi-error="auth"]').count()) > 0, 8000);
  const authBanner = await readPiBanner('[data-pi-error="auth"]');
  check("D1 auth 错误横幅出现（data-pi-error=auth）", authBanner?.kind === "auth");
  if (authBanner) {
    check(
      "D2 标题「认证失败」+ 原文 + 处置建议",
      authBanner.titleText === "认证失败" &&
        authBanner.msgText === "401 Unauthorized" &&
        authBanner.hintText === "请在设置中检查模型提供方与凭据后重试。",
      `${authBanner.titleText}/${authBanner.msgText}/${authBanner.hintText}`,
    );
    check(
      "D3 role=alert 文本块 + 标题 13/600 danger 色",
      authBanner.hasRole &&
        authBanner.titleSize === "13px" &&
        authBanner.titleWeight === "600" &&
        authBanner.titleColor === authBanner.dangerText,
      `${authBanner.titleSize}/${authBanner.titleWeight}/${authBanner.titleColor}`,
    );
    check(
      "D4 warning 图标 16×16 danger 色",
      authBanner.iconW === 16 &&
        authBanner.iconH === 16 &&
        authBanner.iconColor === authBanner.dangerText,
      `${authBanner.iconW}×${authBanner.iconH}`,
    );
    check(
      "D5 仅一个主操作钮「重试」（glisse filled md 32 主色底无渐变）",
      authBanner.buttons.length === 1 &&
        authBanner.buttons[0].text === "重试" &&
        authBanner.buttons[0].cls.includes("lg-button") &&
        authBanner.buttons[0].variant === "filled" &&
        authBanner.buttons[0].size === "md" &&
        authBanner.buttons[0].height === 32 &&
        !authBanner.buttons[0].bgImage.includes("gradient") &&
        authBanner.buttons[0].bg === authBanner.primaryBg &&
        authBanner.buttons[0].color === authBanner.onAccent,
      JSON.stringify(authBanner.buttons),
    );
    // §6.88 桌面零回归：错误横幅外层单一让位容器桌面 margin-top=0（变量未声明回退 0px）。
    const desktopD = await auditDesktopOverlay(page, '[data-pi-error="auth"]', "认证失败");
    check(
      "D5b 桌面零回归：变量未声明 + 顶部条外层 margin-top=0",
      desktopD !== null && desktopD.inset === "" && desktopD.parentMarginTop === "0px",
      JSON.stringify(desktopD),
    );
  }

  await page.locator('[data-pi-error="auth"]').getByRole("button", { name: "重试" }).click();
  const sentUser1 = await until(
    () => state.piSent.some((m) => m.type === "user" && m.text === "上次的提示"),
    5000,
  );
  check(
    "D6 点重试 → 上行重发上一条用户 prompt（user 帧）",
    sentUser1,
    JSON.stringify(state.piSent),
  );
  const authGone = await until(
    async () => (await page.locator("[data-pi-error]").count()) === 0,
    5000,
  );
  check("D7 重试后错误横幅消失", authGone);
  safeSend(state.piWs, { type: "pi_event", seq: 1, event: { type: "agent_settled" } });
  await page.waitForTimeout(200);

  // ── (2) context 错误 → 压缩 → 恢复横幅 ──
  safeSend(state.piWs, { type: "pi_error", message: "context length exceeded" });
  await until(async () => (await page.locator('[data-pi-error="context"]').count()) > 0, 8000);
  const ctxBanner = await readPiBanner('[data-pi-error="context"]');
  check("D8 context 错误横幅出现（data-pi-error=context）", ctxBanner?.kind === "context");
  if (ctxBanner) {
    check(
      "D9 标题「上下文超限」+ 建议「压缩上下文后重试。」",
      ctxBanner.titleText === "上下文超限" && ctxBanner.hintText === "压缩上下文后重试。",
      `${ctxBanner.titleText}/${ctxBanner.hintText}`,
    );
    check(
      "D10 context 类只给「压缩上下文」钮，不给「重试」",
      ctxBanner.buttons.length === 1 &&
        ctxBanner.buttons[0].text === "压缩上下文" &&
        ctxBanner.buttons[0].variant === "filled" &&
        ctxBanner.buttons[0].height === 32,
      JSON.stringify(ctxBanner.buttons),
    );
  }

  await page
    .locator('[data-pi-error="context"]')
    .getByRole("button", { name: "压缩上下文" })
    .click();
  const sentCompact = await until(() => state.piSent.some((m) => m.type === "compact"), 5000);
  check("D11 点「压缩上下文」→ 上行 compact 帧", sentCompact);
  safeSend(state.piWs, {
    type: "pi_event",
    seq: 2,
    event: { type: "compaction_start", reason: "manual" },
  });
  const compacting = await until(
    async () => (await page.locator('[data-pi-compaction="manual"]').count()) > 0,
    5000,
  );
  const compactLine = await page.evaluate(() => {
    const el = document.querySelector('[data-pi-compaction="manual"]');
    if (!el) return null;
    return {
      text: el.textContent.trim(),
      role: el.getAttribute("role"),
      size: getComputedStyle(el).fontSize,
    };
  });
  check(
    "D12 压缩运行态状态行（role=status / 「正在压缩上下文」）",
    compacting && compactLine?.text === "正在压缩上下文" && compactLine?.role === "status",
    JSON.stringify(compactLine),
  );

  safeSend(state.piWs, {
    type: "pi_event",
    seq: 3,
    event: { type: "compaction_end", aborted: false },
  });
  const compacted = await until(
    async () => (await page.locator('[data-pi-compacted="true"]').count()) > 0,
    5000,
  );
  check(
    "D13 压缩成功后错误横幅转为恢复横幅",
    compacted && (await page.locator("[data-pi-error]").count()) === 0,
  );
  const recoveredBanner = await readPiBanner('[data-pi-compacted="true"]');
  if (recoveredBanner) {
    check(
      "D14 恢复横幅：「上下文已压缩」+ 建议 + check 图标 success 色 16×16",
      recoveredBanner.titleText === "上下文已压缩" &&
        recoveredBanner.hintText === "现在可以重试上一条请求。" &&
        recoveredBanner.iconW === 16 &&
        recoveredBanner.iconH === 16 &&
        recoveredBanner.iconColor === recoveredBanner.successText,
      `${recoveredBanner.titleText}/${recoveredBanner.hintText}/${recoveredBanner.iconColor}`,
    );
    check(
      "D15 恢复横幅保留「重试」主钮（filled md 32）",
      recoveredBanner.buttons.length === 1 &&
        recoveredBanner.buttons[0].text === "重试" &&
        recoveredBanner.buttons[0].variant === "filled" &&
        recoveredBanner.buttons[0].height === 32,
      JSON.stringify(recoveredBanner.buttons),
    );
  }

  const userCountBefore = state.piSent.filter((m) => m.type === "user").length;
  await page.locator('[data-pi-compacted="true"]').getByRole("button", { name: "重试" }).click();
  const sentUser2 = await until(
    () => state.piSent.filter((m) => m.type === "user").length > userCountBefore,
    5000,
  );
  check("D16 恢复横幅点重试 → 再次上行 user 帧", sentUser2);
  const recoveredGone = await until(
    async () => (await page.locator('[data-pi-compacted="true"]').count()) === 0,
    5000,
  );
  check("D17 重试后恢复横幅消失", recoveredGone);
  safeSend(state.piWs, { type: "pi_event", seq: 4, event: { type: "agent_settled" } });
  await page.waitForTimeout(200);

  // ── (3) 自动重试条（共享 RetryCountBar + 停止重试） ──
  safeSend(state.piWs, {
    type: "pi_event",
    seq: 5,
    event: {
      type: "auto_retry_start",
      attempt: 2,
      maxAttempts: 5,
      delayMs: 1000,
      errorMessage: "upstream overloaded",
    },
  });
  await until(async () => (await page.locator('[data-pi-retry="true"]').count()) > 0, 8000);
  const retryBar = await page.evaluate(() => {
    const probeColor = (v) => {
      const s = document.createElement("span");
      s.style.color = v;
      document.body.appendChild(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    };
    const el = document.querySelector('[data-pi-retry="true"]');
    if (!el) return null;
    // glisse 按钮内部的 `inert` 克隆（understudy）排除在文本/按钮计数之外。
    const labelOf = (b) => {
      if (!b) return null;
      const c = b.cloneNode(true);
      c.querySelectorAll("[inert]").forEach((n) => n.remove());
      return c.textContent.trim();
    };
    const status = el.querySelector('[role="status"]');
    const metaEl = el.children[1] ?? null;
    const btn = el.querySelector("button:not([inert])");
    const cs = getComputedStyle(el);
    const ss = status ? getComputedStyle(status) : null;
    const ms = metaEl ? getComputedStyle(metaEl) : null;
    const br = btn?.getBoundingClientRect();
    return {
      radius: cs.borderRadius,
      bg: cs.backgroundColor,
      titleText: status?.textContent.trim() ?? null,
      titleSize: ss?.fontSize ?? null,
      titleWeight: ss?.fontWeight ?? null,
      titleColor: ss?.color ?? null,
      metaText: metaEl?.textContent.trim() ?? null,
      metaSize: ms?.fontSize ?? null,
      metaColor: ms?.color ?? null,
      buttons: btn
        ? [
            {
              text: labelOf(btn),
              cls: btn.className,
              variant: btn.getAttribute("data-variant"),
              size: btn.getAttribute("data-size"),
              height: br ? Math.round(br.height) : null,
            },
          ]
        : [],
      buttonCount: el.querySelectorAll("button:not([inert])").length,
      dangerText: probeColor("var(--c-danger-text)"),
      warningText: probeColor("var(--c-warning-text)"),
    };
  });
  check("D18 自动重试条出现（data-pi-retry，共享 RetryCountBar）", retryBar !== null);
  if (retryBar) {
    check(
      "D19 重试条圆角 input 档 14 + danger 底非透明",
      retryBar.radius === "14px" && retryBar.bg !== "rgba(0, 0, 0, 0)",
      `${retryBar.radius}/${retryBar.bg}`,
    );
    check(
      "D20 标题「自动重试中」13px/600 danger 色",
      retryBar.titleText === "自动重试中" &&
        retryBar.titleSize === "13px" &&
        retryBar.titleWeight === "600" &&
        retryBar.titleColor === retryBar.dangerText,
      `${retryBar.titleText}/${retryBar.titleSize}/${retryBar.titleColor}`,
    );
    check(
      "D21 次行 11px warning 色，含「第 2/5 次」与原始错误",
      retryBar.metaSize === "11px" &&
        retryBar.metaColor === retryBar.warningText &&
        retryBar.metaText.includes("第 2/5 次") &&
        retryBar.metaText.includes("upstream overloaded"),
      `${retryBar.metaSize}/${retryBar.metaColor}/${retryBar.metaText}`,
    );
    check(
      "D22 唯一动作钮「停止重试」= glisse glass sm（28 高，玻璃态无 data-variant）",
      retryBar.buttonCount === 1 &&
        retryBar.buttons[0].text === "停止重试" &&
        retryBar.buttons[0].cls.includes("lg-button") &&
        retryBar.buttons[0].cls.includes("lg-glass") &&
        retryBar.buttons[0].variant === null &&
        retryBar.buttons[0].size === "sm" &&
        retryBar.buttons[0].height === 28,
      JSON.stringify(retryBar.buttons),
    );
  }

  await page.locator('[data-pi-retry="true"]').getByRole("button", { name: "停止重试" }).click();
  const sentAbort = await until(() => state.piSent.some((m) => m.type === "abort_retry"), 5000);
  check("D23 点「停止重试」→ 上行 abort_retry 帧", sentAbort);
  safeSend(state.piWs, {
    type: "pi_event",
    seq: 6,
    event: { type: "auto_retry_end", success: false, finalError: "Retry cancelled", attempt: 2 },
  });
  safeSend(state.piWs, { type: "pi_event", seq: 7, event: { type: "agent_settled" } });
  const barGone = await until(
    async () => (await page.locator('[data-pi-retry="true"]').count()) === 0,
    5000,
  );
  check(
    "D24 取消后重试条消失且不残留错误横幅",
    barGone && (await page.locator("[data-pi-error]").count()) === 0,
  );

  await context.close();
}

// ── Part E：移动端（iPhone 390×844）会话顶部非滚动条让位（redesign-v2 §6.88）──
//
// 移动工作台根从屏顶起，导航行（52 + safe-area）与置顶条（24）是 absolute 浮层；面板根
// 首部的非滚动条 / 错误面板必须按 `--shell-nav-overlay-inset` 让到行底。断言只用 DOM 几何
// 硬数据：rect.top ≥ 浮层 bottom、外层容器 margin-top = 浮层 bottom、标题与按钮
// elementFromPoint 命中自身（剔除 glisse 按钮的 inert understudy 克隆）。
function auditMobileTop(page, selector, titleText = null) {
  return page.evaluate(
    ({ sel, title }) => {
      const r2 = (b) =>
        b
          ? {
              x: Math.round(b.x),
              y: Math.round(b.y),
              w: Math.round(b.width),
              h: Math.round(b.height),
              top: Math.round(b.top),
              bottom: Math.round(b.bottom),
            }
          : null;
      const titleEl = title
        ? ([...document.querySelectorAll("p, div, span")].find(
            (n) => n.children.length === 0 && n.textContent.trim() === title,
          ) ?? null)
        : null;
      const el = titleEl?.closest(sel) ?? document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
        (h) => h.getBoundingClientRect().height > 0,
      );
      const pinned = document.querySelector('[role="toolbar"][aria-label="置顶会话"]');
      const navR = nav?.getBoundingClientRect();
      const pinnedR = pinned?.getBoundingClientRect();
      const hitAt = (node, x, y) => {
        const t = document.elementFromPoint(x, y);
        if (!t) return null;
        return {
          tag: t.tagName,
          inEl: el.contains(t),
          inNode: node.contains(t),
          inert: !!t.closest("[inert]"),
        };
      };
      const pointOf = (b) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
      const labelOf = (b) => {
        const c = b.cloneNode(true);
        c.querySelectorAll("[inert]").forEach((n) => n.remove());
        return c.textContent.trim();
      };
      const titleR = titleEl?.getBoundingClientRect();
      const tp = titleR ? pointOf(titleR) : null;
      const ps = el.parentElement ? getComputedStyle(el.parentElement) : null;
      const gps = el.parentElement?.parentElement
        ? getComputedStyle(el.parentElement.parentElement)
        : null;
      return {
        rect: r2(r),
        navRect: r2(navR),
        pinnedRect: r2(pinnedR),
        overlapNav: navR
          ? Math.max(0, Math.min(r.bottom, navR.bottom) - Math.max(r.top, navR.top))
          : 0,
        overlapPinned: pinnedR
          ? Math.max(0, Math.min(r.bottom, pinnedR.bottom) - Math.max(r.top, pinnedR.top))
          : 0,
        insetRaw: getComputedStyle(el).getPropertyValue("--shell-nav-overlay-inset").trim(),
        parentMarginTop: ps?.marginTop ?? null,
        parentPaddingTop: ps?.paddingTop ?? null,
        grandParentPaddingTop: gps?.paddingTop ?? null,
        title: titleEl ? { rect: r2(titleR), centerHit: hitAt(titleEl, tp.x, tp.y) } : null,
        buttons: [...el.querySelectorAll("button:not([inert])")].map((b) => {
          const br = b.getBoundingClientRect();
          const c = pointOf(br);
          return { text: labelOf(b), rect: r2(br), centerHit: hitAt(b, c.x, c.y) };
        }),
      };
    },
    { sel: selector, title: titleText },
  );
}

/**
 * 「让位只消费一次」审计：从顶部条元素（或其让位容器）出发，量
 *   - 让位容器（`wrapper`）的 class / 外露 margin-top / padding-top / 是否为空态；
 *   - 后续兄弟（`wrapper.nextElementSibling`）继承到的 `--shell-nav-overlay-inset`
 *     与 computed margin-top（CONSUMED 生效时应为 `0px`）；
 *   - 会话滚动器（`pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]`）的 computed
 *     padding-top 与首条虚拟消息距滚动器顶的距离（应 = paddingTop）。
 */
function auditConsumed(page, topSel, wrapperSel = null) {
  return page.evaluate(
    ({ sel, wrapSel }) => {
      const topEl = document.querySelector(sel);
      const wrapper = wrapSel
        ? (topEl?.closest(wrapSel) ?? document.querySelector(wrapSel))
        : (topEl?.parentElement ?? null);
      if (!wrapper) return null;
      const ws = getComputedStyle(wrapper);
      const sib = wrapper.nextElementSibling;
      const ss = sib ? getComputedStyle(sib) : null;
      const scroller = document.querySelector(
        '[class~="pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]"]',
      );
      const scs = scroller ? getComputedStyle(scroller) : null;
      const firstTurn = scroller?.querySelector("[data-turn-message-ids]");
      const sr = scroller?.getBoundingClientRect();
      const fr = firstTurn?.getBoundingClientRect();
      const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
        (h) => h.getBoundingClientRect().height > 0,
      );
      return {
        navBottom: Math.round(nav?.getBoundingClientRect().bottom ?? -1),
        wrapper: {
          className: typeof wrapper.className === "string" ? wrapper.className : "",
          marginTop: ws.marginTop,
          paddingTop: ws.paddingTop,
          empty: wrapper.children.length === 0,
          display: ws.display,
        },
        sibling: sib
          ? {
              tag: sib.tagName,
              inset: ss.getPropertyValue("--shell-nav-overlay-inset").trim(),
              marginTop: ss.marginTop,
            }
          : null,
        scroller: scroller
          ? {
              paddingTop: Math.round(parseFloat(scs.paddingTop) * 100) / 100,
              inset: scs.getPropertyValue("--shell-nav-overlay-inset").trim(),
              firstTurnOffsetY: sr && fr ? Math.round(fr.top - sr.top) : null,
            }
          : null,
      };
    },
    { sel: topSel, wrapSel: wrapperSel },
  );
}

async function runPartE(browser) {
  section("Part E — 移动端（iPhone 390×844）会话顶部非滚动条让位");

  // ── E1/E2：Pi 错误横幅 + notice / status / compaction 细条组（单一让位容器） ──
  {
    const project = "proj-sess-err-e-pi";
    const session = makeSession(project, "agent_pi_sess_err_e", {
      provider: "pi",
      piSessionId: "pi-sess-err-e",
      status: "done",
      mode: "chat",
      modelAlias: "mock-model",
    });
    const state = { sessionsWs: null, piWs: null };
    const context = await browser.newContext(MOBILE_CTX);
    const page = await context.newPage();
    await installBase(page, { project, sessions: [session], state });
    await page.route(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
      (r) => r.fulfill(json({ session, availableModels: [], availablePermissionModes: [] })),
    );
    await page.routeWebSocket(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}/pi-agent-stream`),
      (ws) => {
        state.piWs = ws;
        ws.onMessage((data) => {
          try {
            const msg = JSON.parse(String(data));
            if (msg.type === "ping") safeSend(ws, { type: "pong" });
          } catch {
            /* ignore */
          }
        });
        setTimeout(() => {
          for (const frame of [
            {
              type: "session_init",
              replay: "full",
              epoch: "ep-probe-err-e",
              piSessionId: session.piSessionId,
            },
            { type: "pi_state", state: { sessionId: session.piSessionId }, status: "done" },
            { type: "history_start", count: 1 },
            { type: "pi_user_echo", text: "上次的提示", uuid: "u-echo-e" },
            { type: "history_end" },
            { type: "live_start", count: 0 },
            { type: "live_end" },
          ]) {
            safeSend(ws, frame);
          }
        }, 60);
      },
    );
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
    const ready = await until(async () => (await page.getByText("上次的提示").count()) > 0, 15000);
    check("E0 移动端 Pi 会话回放渲染（echo 气泡）", ready);
    const wsReady = await until(() => !!state.piWs, 5000);
    if (!wsReady || !state.piWs) {
      check("E0b pi-agent-stream 已连接", false);
      await context.close();
    } else {
      // 空态：让位容器无子节点 → :empty → display:none（不占位、不留边距）。
      const emptyWrapper = await page.evaluate(() => {
        const w = document.querySelector('[class~="empty:hidden"][class~="shrink-0"]');
        return w ? { display: getComputedStyle(w).display, children: w.children.length } : null;
      });
      check(
        "E0b 无顶部条时让位容器为空且 display:none（不占位不留边距）",
        emptyWrapper?.children === 0 && emptyWrapper?.display === "none",
        JSON.stringify(emptyWrapper),
      );
      // 空态不消费归零（`:not(:empty)` 不匹配）→ 滚动器保持 16 + inset（= 16 + 导航行高）。
      const noBars = await page.evaluate(() => {
        const scroller = document.querySelector(
          '[class~="pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]"]',
        );
        if (!scroller) return null;
        const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
          (h) => h.getBoundingClientRect().height > 0,
        );
        const s = getComputedStyle(scroller);
        // 探针测量技巧：自定义属性值可能是 calc(...) 表达式或 var() 引用（inset 在移动根是
        // `calc(0px + 3.25rem)`），直接比字符串不靠谱——写进临时 span 让引擎把它解析成 px。
        const resolveVar = (v) => {
          const span = document.createElement("span");
          span.style.width = `var(--probe-inset)`;
          span.style.setProperty("--probe-inset", v);
          document.body.appendChild(span);
          const px = parseFloat(getComputedStyle(span).width);
          span.remove();
          return px;
        };
        return {
          paddingTop: Math.round(parseFloat(s.paddingTop) * 100) / 100,
          insetExpr: s.getPropertyValue("--shell-nav-overlay-inset").trim(),
          insetPx: resolveVar(s.getPropertyValue("--shell-nav-overlay-inset").trim() || "0px"),
          navBottom: Math.round(nav?.getBoundingClientRect().bottom ?? -1),
        };
      });
      check(
        "E0c 无顶部条时滚动器 padding-top = 16 + inset（空态不归零，不丢让位）",
        noBars !== null &&
          noBars.insetPx === NAV_BAR_PX &&
          noBars.paddingTop === noBars.navBottom + SCROLLER_BASE_PAD_PX,
        JSON.stringify(noBars),
      );

      // ── E1：auth 错误横幅 ──
      safeSend(state.piWs, { type: "pi_error", message: "401 Unauthorized" });
      await until(async () => (await page.locator('[data-pi-error="auth"]').count()) > 0, 8000);
      const auth = await auditMobileTop(page, '[data-pi-error="auth"]', "认证失败");
      check("E1a 移动端 Pi auth 错误横幅出现", auth !== null);
      if (auth) {
        check(
          "E1b 横幅落在导航行下沿之下（rect.top ≥ nav.bottom，无重叠）",
          auth.rect.top >= auth.navRect.bottom && auth.overlapNav === 0,
          `top=${auth.rect.top} navBottom=${auth.navRect.bottom} overlap=${auth.overlapNav}`,
        );
        check(
          "E1c 让位由容器外 margin-top 承担（= 导航行底，容器内 padding 0）",
          auth.parentMarginTop === `${auth.navRect.bottom}px` && auth.parentPaddingTop === "0px",
          `wrapper marginTop=${auth.parentMarginTop} paddingTop=${auth.parentPaddingTop}`,
        );
        check(
          "E1d 标题「认证失败」中心命中自身（不被导航行/浮层遮盖）",
          auth.title?.centerHit?.inNode === true && auth.title?.centerHit?.inert === false,
          JSON.stringify(auth.title?.centerHit),
        );
        const retryBtn = auth.buttons.find((b) => b.text === "重试");
        check(
          "E1e 触屏「重试」钮高 ≥44（touch:min-h-11）且整钮在导航行下沿之下",
          retryBtn !== undefined &&
            retryBtn.rect.h >= 44 &&
            retryBtn.rect.top >= auth.navRect.bottom,
          JSON.stringify(retryBtn?.rect),
        );
        check(
          "E1f 「重试」钮中心命中自身",
          retryBtn?.centerHit?.inNode === true && retryBtn?.centerHit?.inert === false,
          JSON.stringify(retryBtn?.centerHit),
        );
        // 让位只消费一次：容器非空 → 变量归零传给兄弟；滚动器 padding-top = 16（不再叠 inset）。
        const consumed = await auditConsumed(page, '[data-pi-error="auth"]');
        check(
          "E1g 顶部条归零变量：后续兄弟继承 --shell-nav-overlay-inset=0px，滚动器 padding-top=16px 且首条消息距顶=16",
          consumed !== null &&
            consumed.sibling?.inset === "0px" &&
            consumed.sibling?.marginTop === "0px" &&
            consumed.scroller?.inset === "0px" &&
            consumed.scroller?.paddingTop === SCROLLER_BASE_PAD_PX &&
            consumed.scroller?.firstTurnOffsetY === SCROLLER_BASE_PAD_PX,
          JSON.stringify(consumed),
        );
      }

      // ── E2：notice / status / compaction 与错误横幅共用单一让位容器 ──
      safeSend(state.piWs, { type: "pi_notify", message: "probe-notice" });
      safeSend(state.piWs, { type: "pi_status", statusKey: "k1", statusText: "状态一" });
      safeSend(state.piWs, {
        type: "pi_event",
        seq: 2,
        event: { type: "compaction_start", reason: "manual" },
      });
      const barsReady = await until(
        async () =>
          (await page.locator('[data-pi-notice="true"]').count()) > 0 &&
          (await page.locator('[data-pi-status="k1"]').count()) > 0 &&
          (await page.locator('[data-pi-compaction="manual"]').count()) > 0,
        5000,
      );
      check("E2a Pi 细条组（notice / status / compaction）出现", barsReady);
      // notice 8s 自动隐藏（NOTICE_VISIBLE_MS）是墙钟计时：barsReady 之后若耗时接近 8s，
      // 采样前 notice 可能先隐藏。采样前重发一条新文案（adapter 自增 seq 重置 8s 计时）。
      safeSend(state.piWs, { type: "pi_notify", message: "probe-notice-refresh" });
      const noticeRefreshed = await until(
        async () =>
          (await page
            .locator('[data-pi-notice="true"]')
            .filter({ hasText: "probe-notice-refresh" })
            .count()) > 0,
        5000,
      );
      check("E2a2 采样前重发 notice 生效（消 8s 自动隐藏竞态）", noticeRefreshed);
      const group = await page.evaluate(() => {
        const err = document.querySelector('[data-pi-error="auth"]');
        const notice = document.querySelector('[data-pi-notice="true"]');
        const status = document.querySelector('[data-pi-status="k1"]');
        const comp = document.querySelector('[data-pi-compaction="manual"]');
        const items = [err, notice, status, comp].filter(Boolean);
        const w = items[0]?.parentElement ?? null;
        const rr = (b) => ({
          top: Math.round(b.top),
          bottom: Math.round(b.bottom),
          h: Math.round(b.height),
        });
        const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
          (h) => h.getBoundingClientRect().height > 0,
        );
        const navBottom = Math.round(nav?.getBoundingClientRect().bottom ?? -1);
        const hit = (el) => {
          const r = el.getBoundingClientRect();
          const t = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + Math.min(4, r.height / 2),
          );
          return {
            inEl: !!t && el.contains(t),
            inert: !!t?.closest("[inert]"),
            tag: t?.tagName ?? null,
          };
        };
        return {
          count: items.length,
          sameWrapper: !!w && items.every((el) => el.parentElement === w),
          wrapperClass: typeof w?.className === "string" ? w.className : "",
          wrapperMarginTop: w ? getComputedStyle(w).marginTop : null,
          wrapperPaddingTop: w ? getComputedStyle(w).paddingTop : null,
          navBottom,
          items: items.map((el) => ({
            id:
              el.getAttribute("data-pi-error") ||
              el.getAttribute("data-pi-status") ||
              el.getAttribute("data-pi-compaction") ||
              el.getAttribute("data-pi-notice"),
            rect: rr(el.getBoundingClientRect()),
            marginTop: getComputedStyle(el).marginTop,
            topHit: hit(el),
          })),
        };
      });
      check(
        "E2b 四条顶部条同属单一让位容器（让位只发生一次）",
        group.count === 4 && group.sameWrapper,
        `${group.count}/${group.sameWrapper}`,
      );
      check(
        "E2c 容器外 margin-top = 导航行底、容器内 padding 0；各条自身 margin-top=0（不倍数叠加）",
        group.wrapperMarginTop === `${group.navBottom}px` &&
          group.wrapperPaddingTop === "0px" &&
          group.items.length === 4 &&
          group.items.every((it) => it.marginTop === "0px"),
        `${group.wrapperMarginTop}/${group.wrapperPaddingTop}/${group.items.map((i) => i.marginTop).join(",")}`,
      );
      check(
        "E2d 首条 top = 导航行底，其后各条紧贴上一条 bottom（正常堆叠）",
        group.items.length === 4 &&
          group.items[0].rect.top === group.navBottom &&
          group.items.every(
            (it, i) => i === 0 || Math.abs(it.rect.top - group.items[i - 1].rect.bottom) <= 1,
          ),
        JSON.stringify(group.items.map((i) => [i.id, i.rect.top, i.rect.bottom])),
      );
      check(
        "E2e 各顶部条顶部命中自身（不被导航行/置顶条遮盖）",
        group.items.length === 4 && group.items.every((it) => it.topHit.inEl && !it.topHit.inert),
        JSON.stringify(group.items.map((i) => i.topHit)),
      );
      // 四条堆叠时让位仍只消费一次：滚动器 padding-top 不随条数增长（恒 16）。
      const consumed2 = await auditConsumed(page, '[data-pi-error="auth"]');
      check(
        "E2f 四条堆叠时滚动器 padding-top 仍为 16（让位不随条数倍数叠加）",
        consumed2 !== null &&
          consumed2.sibling?.inset === "0px" &&
          consumed2.scroller?.inset === "0px" &&
          consumed2.scroller?.paddingTop === SCROLLER_BASE_PAD_PX,
        JSON.stringify({ sibling: consumed2?.sibling, scroller: consumed2?.scroller }),
      );

      await context.close();
    }
  }

  // ── E3/E4：置顶条叠加（24px）+ safe-area 模拟 40px ──
  {
    const project = "proj-sess-err-e-pin";
    const session = makeSession(project, "agent_pi_sess_err_e_pin", {
      provider: "pi",
      piSessionId: "pi-sess-err-e-pin",
      status: "done",
      mode: "chat",
      modelAlias: "mock-model",
    });
    const state = { sessionsWs: null, piWs: null };
    const context = await browser.newContext(MOBILE_CTX);
    const page = await context.newPage();
    await installBase(page, { project, sessions: [session], state });
    // 后注册优先：置顶条可见（pinned ∩ 活跃候选）。
    await page.route(/\/api\/state\/overview\/pinned-sessions$/, (r) =>
      r.fulfill(json({ sessions: [session.id] })),
    );
    await page.route(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
      (r) => r.fulfill(json({ session, availableModels: [], availablePermissionModes: [] })),
    );
    await page.routeWebSocket(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}/pi-agent-stream`),
      (ws) => {
        state.piWs = ws;
        ws.onMessage((data) => {
          try {
            const msg = JSON.parse(String(data));
            if (msg.type === "ping") safeSend(ws, { type: "pong" });
          } catch {
            /* ignore */
          }
        });
        setTimeout(() => {
          for (const frame of [
            {
              type: "session_init",
              replay: "full",
              epoch: "ep-probe-err-e-pin",
              piSessionId: session.piSessionId,
            },
            { type: "pi_state", state: { sessionId: session.piSessionId }, status: "done" },
            { type: "history_start", count: 1 },
            { type: "pi_user_echo", text: "上次的提示", uuid: "u-echo-e-pin" },
            { type: "history_end" },
            { type: "live_start", count: 0 },
            { type: "live_end" },
          ]) {
            safeSend(ws, frame);
          }
        }, 60);
      },
    );
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
    await until(async () => (await page.getByText("上次的提示").count()) > 0, 15000);
    await until(() => !!state.piWs, 5000);
    const pinnedShown = await until(
      async () => (await page.locator('[role="toolbar"][aria-label="置顶会话"]').count()) > 0,
      15000,
    );
    check("E3a 置顶条可见（pinned ∩ 活跃候选）", pinnedShown);
    if (pinnedShown && state.piWs) {
      const pinnedGeo = await page.evaluate(() => {
        const bar = document.querySelector('[role="toolbar"][aria-label="置顶会话"]');
        const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
          (h) => h.getBoundingClientRect().height > 0,
        );
        const b = bar?.getBoundingClientRect();
        const n = nav?.getBoundingClientRect();
        return b && n
          ? {
              pinnedTop: Math.round(b.top),
              pinnedBottom: Math.round(b.bottom),
              navTop: Math.round(n.top),
              navBottom: Math.round(n.bottom),
            }
          : null;
      });
      check(
        "E3b 置顶条紧贴导航行下沿，高 24（--shell-pinned-bar-height）",
        pinnedGeo !== null &&
          pinnedGeo.pinnedTop === pinnedGeo.navBottom &&
          pinnedGeo.pinnedBottom - pinnedGeo.pinnedTop === 24,
        JSON.stringify(pinnedGeo),
      );

      safeSend(state.piWs, { type: "pi_error", message: "401 Unauthorized" });
      await until(async () => (await page.locator('[data-pi-error="auth"]').count()) > 0, 8000);
      const auth = await auditMobileTop(page, '[data-pi-error="auth"]', "认证失败");
      check("E3c 置顶条存在时 Pi 错误横幅出现", auth !== null && auth.pinnedRect !== null);
      if (auth && auth.pinnedRect) {
        check(
          "E3d 横幅落在置顶条下沿之下（rect.top ≥ pinned.bottom，与 nav/pinned 均无重叠）",
          auth.rect.top >= auth.pinnedRect.bottom &&
            auth.overlapNav === 0 &&
            auth.overlapPinned === 0,
          `top=${auth.rect.top} pinnedBottom=${auth.pinnedRect.bottom}`,
        );
        check(
          "E3e 让位容器 margin-top = 置顶条底（导航行 52 + 置顶条 24）",
          auth.parentMarginTop === `${auth.pinnedRect.bottom}px`,
          `marginTop=${auth.parentMarginTop} pinnedBottom=${auth.pinnedRect.bottom}`,
        );
        check(
          "E3f 标题与「重试」钮均命中自身",
          auth.title?.centerHit?.inNode === true &&
            auth.title?.centerHit?.inert === false &&
            auth.buttons.find((b) => b.text === "重试")?.centerHit?.inNode === true,
          JSON.stringify({ title: auth.title?.centerHit, buttons: auth.buttons }),
        );

        // ── E4：safe-area 40px 模拟（内侧验证接线，真机形态交用户）──
        await page.evaluate(() => {
          document.documentElement.style.setProperty("--shell-safe-area-top", "40px");
        });
        // 状态型等待（消固定 sleep）：导航行落到安全区下缘（top=40）即变量已生效、布局已重算。
        const saApplied = await until(
          () =>
            page.evaluate(() => {
              const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
                (h) => h.getBoundingClientRect().height > 0,
              );
              return Math.round(nav?.getBoundingClientRect().top ?? -1) === 40;
            }),
          3000,
        );
        check("E4-sa safe-area 40px 变量生效（导航行 top=40）", saApplied);
        const sa = await auditMobileTop(page, '[data-pi-error="auth"]', "认证失败");
        check("E4a safe-area 40px 下横幅仍在场", sa !== null && sa.pinnedRect !== null);
        if (sa && sa.pinnedRect) {
          check(
            "E4b 导航行落到安全区下缘（top=40 / bottom=92），置顶条紧随其下（top=92 / bottom=116）",
            sa.navRect.top === 40 &&
              sa.pinnedRect.top === sa.navRect.bottom &&
              sa.pinnedRect.bottom - sa.pinnedRect.top === 24,
            JSON.stringify({ nav: sa.navRect, pinned: sa.pinnedRect }),
          );
          check(
            "E4c 横幅 rect.top = pinned.bottom（116）且让位容器 margin-top = 116px（让位随安全区联动）",
            sa.rect.top === sa.pinnedRect.bottom &&
              sa.parentMarginTop === `${sa.pinnedRect.bottom}px`,
            `top=${sa.rect.top} marginTop=${sa.parentMarginTop}`,
          );
          check(
            "E4d 标题与「重试」钮仍命中自身",
            sa.title?.centerHit?.inNode === true &&
              sa.title?.centerHit?.inert === false &&
              sa.buttons.find((b) => b.text === "重试")?.centerHit?.inNode === true,
            JSON.stringify({ title: sa.title?.centerHit }),
          );
        }
        await page.evaluate(() => {
          document.documentElement.style.removeProperty("--shell-safe-area-top");
        });
      }
    }
    await context.close();
  }

  // ── E5：Claude detail.error 顶部错误面板（200 → 推壳帧 → refetch 500）──
  {
    const project = "proj-sess-err-e-cl";
    const session = makeSession(project, "agent_probe_sess_err_e_cl");
    const dummy = makeSession(project, "agent_probe_sess_err_e_dummy", { displayName: "Dummy E" });
    const state = { sessionsWs: null };
    let failDetail = false;
    const context = await browser.newContext(MOBILE_CTX);
    const page = await context.newPage();
    const detailRe = new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`);
    await installBase(page, { project, sessions: [session], state });
    await page.route(detailRe, (r) =>
      failDetail
        ? r.fulfill(json({ error: { code: "PROBE", message: "injected" } }, 500))
        : r.fulfill(
            json({ session, availableModels: ["sonnet"], availablePermissionModes: ["default"] }),
          ),
    );
    await page.routeWebSocket(/claude-stream/, (ws) => {
      ws.onMessage((data) => {
        try {
          const msg = JSON.parse(String(data));
          if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
        } catch {
          /* ignore */
        }
      });
      setTimeout(() => {
        for (const frame of [
          { type: "session_init", resume: false, replay: "full" },
          { type: "history_start", count: 2 },
          claudeUserMsg("uuid-u-e", "请回复"),
          claudeAssistantMsg("uuid-a-e", "ae1", "这是 claude 的回复"),
          { type: "history_end" },
          { type: "live_start", count: 0 },
          { type: "live_end" },
        ]) {
          safeSend(ws, frame);
        }
      }, 60);
    });
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
    await until(async () => (await page.getByText("这是 claude 的回复").count()) > 0, 15000);
    failDetail = true;
    await until(() => !!state.sessionsWs, 5000);
    if (state.sessionsWs) {
      // 有意与 REST /api/overview mock 的 `[session]` 不同源：本步要触发「详情 query 因
      // shell 帧变化重新拉取 → detailRe 返回 500」路径（§6.88 E5 refetch 失败场景），
      // 所以壳帧额外塞一条 dummy 候选让缓存失效；同一测试内的后续断言不依赖该帧的候选集。
      safeSend(state.sessionsWs, {
        type: "sessions",
        sessions: [session, dummy].map((s) => candidateOf(project, s)),
      });
    }
    const shown = await until(
      async () => (await page.getByText("无法刷新会话。", { exact: true }).count()) > 0,
      15000,
    );
    const cl = await auditMobileTop(page, '[role="alert"]', "无法刷新会话。");
    check("E5a 移动端 Claude detail.error「无法刷新会话。」面板出现", shown && cl !== null);
    if (cl) {
      check(
        "E5b 错误面板落在导航行下沿之下（rect.top ≥ nav.bottom，无重叠）",
        cl.rect.top >= cl.navRect.bottom && cl.overlapNav === 0,
        `top=${cl.rect.top} navBottom=${cl.navRect.bottom} overlap=${cl.overlapNav}`,
      );
      check(
        "E5c 外层让位容器 margin-top = 导航行底",
        cl.parentMarginTop === `${cl.navRect.bottom}px`,
        `marginTop=${cl.parentMarginTop}`,
      );
      check(
        "E5d 标题「无法刷新会话。」中心命中自身",
        cl.title?.centerHit?.inNode === true && cl.title?.centerHit?.inert === false,
        JSON.stringify(cl.title?.centerHit),
      );
      const retry = cl.buttons.find((b) => b.text === "重试");
      check(
        "E5e 触屏「重试」钮 ≥44（touch:min-h-11）在导航行下沿之下且中心命中自身",
        retry !== undefined &&
          retry.rect.h >= 44 &&
          retry.rect.top >= cl.navRect.bottom &&
          retry.centerHit?.inNode === true &&
          retry.centerHit?.inert === false,
        JSON.stringify(retry),
      );
      // detail.error 归零变量 → 下游流顶条带（空态不归零，但继承已 0px）与滚动器 padding-top=16。
      const consumedCl = await auditConsumed(page, '[role="alert"]');
      check(
        "E5f detail.error 归零变量：滚动器 --shell-nav-overlay-inset=0px 且 padding-top=16（不双让位）",
        consumedCl !== null &&
          consumedCl.sibling?.inset === "0px" &&
          consumedCl.sibling?.marginTop === "0px" &&
          consumedCl.scroller?.inset === "0px" &&
          consumedCl.scroller?.paddingTop === SCROLLER_BASE_PAD_PX &&
          consumedCl.scroller?.firstTurnOffsetY === SCROLLER_BASE_PAD_PX,
        JSON.stringify(consumedCl),
      );
    }
    await context.close();
  }

  // ── E6：SessionLoadErrorPanel（detail 500 首载）──
  {
    const project = "proj-sess-err-e-load";
    const session = makeSession(project, "agent_probe_sess_err_e_load");
    const state = { sessionsWs: null };
    const context = await browser.newContext(MOBILE_CTX);
    const page = await context.newPage();
    await installBase(page, { project, sessions: [session], state });
    await page.route(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
      (r) => r.fulfill(json({ error: { code: "PROBE", message: "injected" } }, 500)),
    );
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
    const shown = await until(
      async () => (await page.getByText("无法加载会话。", { exact: true }).count()) > 0,
      15000,
    );
    const load = await auditMobileTop(page, '[role="alert"]', "无法加载会话。");
    check("E6a 移动端会话加载失败面板出现（无法加载会话。）", shown && load !== null);
    if (load) {
      check(
        "E6b 面板落在导航行下沿之下（rect.top ≥ nav.bottom，无重叠）",
        load.rect.top >= load.navRect.bottom && load.overlapNav === 0,
        `top=${load.rect.top} navBottom=${load.navRect.bottom} overlap=${load.overlapNav}`,
      );
      check(
        "E6c 根容器 padding-top = 1.5rem 基距 + 导航行底（让位并入流内 padding）",
        load.grandParentPaddingTop === `${load.navRect.bottom + LOAD_ERROR_BASE_PAD_PX}px` &&
          load.rect.top === load.navRect.bottom + LOAD_ERROR_BASE_PAD_PX,
        `paddingTop=${load.grandParentPaddingTop} top=${load.rect.top}`,
      );
      check(
        "E6d 标题「无法加载会话。」中心命中自身",
        load.title?.centerHit?.inNode === true && load.title?.centerHit?.inert === false,
        JSON.stringify(load.title?.centerHit),
      );
      const retry = load.buttons.find((b) => b.text === "重试");
      check(
        "E6e 触屏「重试」钮 ≥44（touch:min-h-11）在导航行下沿之下且中心命中自身",
        retry !== undefined &&
          retry.rect.h >= 44 &&
          retry.rect.top >= load.navRect.bottom &&
          retry.centerHit?.inNode === true &&
          retry.centerHit?.inert === false,
        JSON.stringify(retry),
      );
    }
    await context.close();
  }

  // ── E7：wikiRef 顶部条（.wikiref）非空 → 让位 + CONSUMED 归零下游 ──
  {
    const project = "proj-sess-err-e-wiki";
    const session = makeSession(project, "agent_pi_sess_err_e_wiki", {
      provider: "pi",
      piSessionId: "pi-sess-err-e-wiki",
      status: "done",
      mode: "chat",
      modelAlias: "mock-model",
    });
    const state = { sessionsWs: null, piWs: null };
    const context = await browser.newContext(MOBILE_CTX);
    const page = await context.newPage();
    // 预置客户端引用记忆（localStorage key = workbenchWikiRefs）：Pi 会话面板顶部 wikiRef 卡非空。
    await page.addInitScript(
      ({ p, sid }) => {
        localStorage.setItem(
          "workbenchWikiRefs",
          JSON.stringify({ [p]: { [sid]: [{ slug: "probe-wiki", title: "Wiki Ref Probe" }] } }),
        );
      },
      { p: project, sid: session.id },
    );
    await installBase(page, { project, sessions: [session], state });
    await page.route(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
      (r) => r.fulfill(json({ session, availableModels: [], availablePermissionModes: [] })),
    );
    await page.routeWebSocket(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}/pi-agent-stream`),
      (ws) => {
        state.piWs = ws;
        ws.onMessage((data) => {
          try {
            const msg = JSON.parse(String(data));
            if (msg.type === "ping") safeSend(ws, { type: "pong" });
          } catch {
            /* ignore */
          }
        });
        setTimeout(() => {
          for (const frame of [
            {
              type: "session_init",
              replay: "full",
              epoch: "ep-probe-err-e-wiki",
              piSessionId: session.piSessionId,
            },
            { type: "pi_state", state: { sessionId: session.piSessionId }, status: "done" },
            { type: "history_start", count: 1 },
            { type: "pi_user_echo", text: "上次的提示", uuid: "u-echo-e-wiki" },
            { type: "history_end" },
            { type: "live_start", count: 0 },
            { type: "live_end" },
          ]) {
            safeSend(ws, frame);
          }
        }, 60);
      },
    );
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
    const ready = await until(async () => (await page.getByText("上次的提示").count()) > 0, 15000);
    await until(() => !!state.piWs, 5000);
    check("E7a 预置 wikiRef 场景会话就绪", ready && !!state.piWs);
    if (state.piWs) {
      safeSend(state.piWs, { type: "pi_error", message: "401 Unauthorized" });
      await until(async () => (await page.locator('[data-pi-error="auth"]').count()) > 0, 8000);
      const wiki = await page.evaluate(() => {
        const bar = document.querySelector(".wikiref");
        if (!bar) return null;
        const r = bar.getBoundingClientRect();
        const nav = [...document.querySelectorAll("[data-nav-bar]")].find(
          (h) => h.getBoundingClientRect().height > 0,
        );
        const ws = getComputedStyle(bar);
        return {
          top: Math.round(r.top),
          navBottom: Math.round(nav?.getBoundingClientRect().bottom ?? -1),
          marginTop: ws.marginTop,
          paddingTop: ws.paddingTop,
          inset: ws.getPropertyValue("--shell-nav-overlay-inset").trim(),
        };
      });
      check(
        "E7b wikiRef 条落在导航行下沿（margin-top 让位 = nav.bottom；条内 8px 为自身内距，不承担让位）",
        wiki !== null &&
          wiki.top === wiki.navBottom &&
          wiki.marginTop === `${wiki.navBottom}px` &&
          wiki.paddingTop === "8px",
        JSON.stringify(wiki),
      );
      const wikiConsumed = await auditConsumed(page, ".wikiref", ".wikiref");
      check(
        "E7c wikiRef 归零变量 → 下游 Pi 顶部容器继承 0px（GAP=0，不双让位）+ 滚动器 padding-top=16",
        wikiConsumed !== null &&
          wikiConsumed.sibling?.inset === "0px" &&
          wikiConsumed.sibling?.marginTop === "0px" &&
          wikiConsumed.scroller?.inset === "0px" &&
          wikiConsumed.scroller?.paddingTop === SCROLLER_BASE_PAD_PX,
        JSON.stringify({
          sibling: wikiConsumed?.sibling,
          scroller: wikiConsumed?.scroller,
        }),
      );
      const wikiBanner = await auditMobileTop(page, '[data-pi-error="auth"]', "认证失败");
      check(
        "E7d wikiRef 非空时 Pi 错误横幅紧跟 wikiRef 下沿（不叠加第二段让位，标题仍命中自身）",
        wikiBanner !== null &&
          wikiBanner.rect.top >= wikiBanner.navRect.bottom &&
          wikiBanner.overlapNav === 0 &&
          wikiBanner.title?.centerHit?.inNode === true,
        JSON.stringify({ top: wikiBanner?.rect.top, hit: wikiBanner?.title?.centerHit }),
      );
    }
    await context.close();
  }

  // ── E8：AgentPanelRouter 模式切换 pending 细条让位（POST /mode 挂起）──
  {
    const project = "proj-sess-err-e-pend";
    const session = makeSession(project, "agent_probe_sess_err_e_pend", {
      status: "done",
      claudeSessionId: "claude-probe-err-pend",
    });
    const state = { sessionsWs: null };
    let releaseMode = null;
    const context = await browser.newContext(MOBILE_CTX);
    const page = await context.newPage();
    await installBase(page, { project, sessions: [session], state });
    await page.route(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}(?:\\?.*)?$`),
      (r) =>
        r.fulfill(
          json({ session, availableModels: ["sonnet"], availablePermissionModes: ["default"] }),
        ),
    );
    await page.route(
      new RegExp(`/api/projects/${project}/agent-sessions/${session.id}/mode$`),
      (r) =>
        new Promise((resolve) => {
          releaseMode = () =>
            resolve(r.fulfill(json({ session: { ...session, mode: "terminal" } })));
        }),
    );
    await page.routeWebSocket(/claude-stream/, (ws) => {
      ws.onMessage((data) => {
        try {
          const msg = JSON.parse(String(data));
          if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
        } catch {
          /* ignore */
        }
      });
      setTimeout(() => {
        for (const frame of [
          { type: "session_init", resume: false, replay: "full" },
          { type: "history_start", count: 2 },
          claudeUserMsg("uuid-u-e-pend", "请回复"),
          claudeAssistantMsg("uuid-a-e-pend", "ae-pend", "这是 claude 的回复"),
          { type: "history_end" },
          { type: "live_start", count: 0 },
          { type: "live_end" },
        ]) {
          safeSend(ws, frame);
        }
      }, 60);
    });
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/${project}/session/${session.id}`);
    const ready = await until(
      async () => (await page.getByText("这是 claude 的回复").count()) > 0,
      15000,
    );
    check("E8a 模式切换场景会话就绪", ready);
    // 打开 ⋯ 菜单 → 点「在终端打开」（dispatchevent：锚定 glisse 卡片菜单项走 click 语义）。
    await page.locator('[data-nav-bar] button[aria-label="更多操作"]').click({ timeout: 5000 });
    await page.getByRole("menuitem").first().waitFor({ timeout: 5000 });
    await page.getByRole("menuitem", { name: "在终端打开" }).dispatchEvent("click");
    const pendingReady = await until(
      async () =>
        (await page.locator('[role="status"]').filter({ hasText: "正在切换运行形态…" }).count()) >
        0,
      8000,
    );
    check("E8b 模式切换 pending 细条出现", pendingReady);
    if (pendingReady) {
      const pend = await auditMobileTop(page, '[role="status"]', "正在切换运行形态…");
      const pendOwn = await page.evaluate(() => {
        const ps = [...document.querySelectorAll('[role="status"]')].find((el) =>
          (el.textContent ?? "").includes("正在切换运行形态…"),
        );
        return ps ? { marginTop: getComputedStyle(ps).marginTop } : null;
      });
      check(
        "E8c pending 条落在导航行下沿（rect.top = nav.bottom；margin-top 在条自身 = nav.bottom）",
        pend !== null &&
          pend.rect.top === pend.navRect.bottom &&
          pendOwn?.marginTop === `${pend.navRect.bottom}px`,
        JSON.stringify({ rect: pend?.rect, marginTop: pendOwn?.marginTop, nav: pend?.navRect }),
      );
      const pendConsumed = await page.evaluate(() => {
        const ps = [...document.querySelectorAll('[role="status"]')].find((el) =>
          (el.textContent ?? "").includes("正在切换运行形态…"),
        );
        const sib = ps?.nextElementSibling;
        const ss = sib ? getComputedStyle(sib) : null;
        const scroller = document.querySelector(
          '[class~="pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]"]',
        );
        const scs = scroller ? getComputedStyle(scroller) : null;
        return {
          sibClass: typeof sib?.className === "string" ? sib.className : null,
          sibInset: ss?.getPropertyValue("--shell-nav-overlay-inset").trim() ?? null,
          scrollerInset: scs?.getPropertyValue("--shell-nav-overlay-inset").trim() ?? null,
          scrollerPaddingTop: scs?.paddingTop ?? null,
        };
      });
      check(
        "E8d pending 条归零变量 → 下方会话内容继承 0px，滚动器 padding-top=16（不双让位）",
        pendConsumed.sibInset === "0px" &&
          pendConsumed.scrollerInset === "0px" &&
          pendConsumed.scrollerPaddingTop === `${SCROLLER_BASE_PAD_PX}px`,
        JSON.stringify(pendConsumed),
      );
    }
    // 收尾：放行挂起的 POST（避免 onError 的 confirm 弹窗残留）；等 pending 条退场。
    if (releaseMode) releaseMode();
    await until(
      async () =>
        (await page.locator('[role="status"]').filter({ hasText: "正在切换运行形态…" }).count()) ===
        0,
      8000,
    );
    await context.close();
  }
}

const browser = await chromium.launch();
try {
  // CSS 落盘硬闸（verification.md §CSS 落盘硬闸）：漏 CSS 时 computed style 全假，先中止。
  const css = await verifyCssFlushed({
    origin: WEB_ORIGIN,
    expectClasses: [
      "rounded-card",
      "rounded-input",
      "text-callout",
      "sm:text-title-3-compact",
      "text-footnote",
      "text-micro",
      "font-mono",
      "text-error-text",
      "text-warning-text",
      "size-4",
      "size-5",
      "empty:hidden",
      "touch:min-h-11",
      "mt-[var(--shell-nav-overlay-inset,0px)]",
      "pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]",
      "pt-[calc(1.5rem+var(--shell-nav-overlay-inset,0px))]",
      "[&:not(:empty)~*]:[--shell-nav-overlay-inset:0px]",
    ],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }

  await runPartA(browser);
  await runPartB(browser);
  await runPartC(browser);
  await runPartD(browser);
  await runPartE(browser);
} catch (err) {
  allPass = false;
  console.error("探针异常：", err);
} finally {
  await browser.close();
}

console.log(`\n${allPass ? "全部通过" : "存在失败"}`);
process.exit(allPass ? 0 : 1);
