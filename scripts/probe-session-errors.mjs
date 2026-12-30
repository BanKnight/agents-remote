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
//      abort_retry）。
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
} catch (err) {
  allPass = false;
  console.error("探针异常：", err);
} finally {
  await browser.close();
}

console.log(`\n${allPass ? "全部通过" : "存在失败"}`);
process.exit(allPass ? 0 : 1);
