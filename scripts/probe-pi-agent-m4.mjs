// probe-pi-agent-m4.mjs — 项目级 pi provider M4（终端双模式）端到端探针。
//
// 覆盖：/api/agent-providers 的 pi 能力表（dualMode native + piSessionId）→ 创建 pi 会话
// → POST mode=terminal（mode 落盘 + RPC 让位 + tmux 起 pi 交互 TUI）→ 浏览器渲染
// xterm 终端面板 → terminal 形态下 pi-agent-stream 被 SESSION_STATE_CONFLICT 拒绝 →
// POST mode=chat（pane 关闭 + RPC 子进程按同一 piSessionId 复位）→ 浏览器恢复 composer
// → 清理（只删本探针自建的会话/项目/pane）。
//
// 不触发 LLM：全程只建会话/切形态，不发 prompt。密码自读不打印。
// 用法：bun scripts/probe-pi-agent-m4.mjs
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { readAppPassword, readDeployConfig } from "./lib/deploy-config.mjs";

const API = process.env.API_ORIGIN ?? "http://127.0.0.1:43011";
const WEB = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const WS = API.replace(/^http/, "ws");
const MARKER = "_pi-m4-probe-";
// 持久 metadata（runtimeKey 的权威来源：createRuntimeKey 取 session id 前 12 字符，
// 按完整 id 做 tmux 名后缀匹配永远不命中）。
const STATE_DIR =
  process.env.AGENTS_REMOTE_STATE_DIR ??
  join(process.env.HOME ?? "/root", ".local/share/agents-remote/state");

const results = [];
const check = (name, cond, detail = "") => {
  results.push(Boolean(cond));
  console.log(`${cond ? "[PASS]" : "[FAIL]"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const pw = await readAppPassword();
const loginRes = await fetch(`${API}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password: pw }),
});
if (!loginRes.ok) throw new Error(`login failed: ${loginRes.status}`);
const { token } = await loginRes.json();
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

const config = await readDeployConfig();
const projectsRoot = config.projects_root;
if (!projectsRoot) throw new Error("projects_root missing in deploy config");

const slug = `${MARKER}${Date.now()}`;
const projectDir = join(projectsRoot, slug);
await mkdir(projectDir, { recursive: true });
let projectName = slug;
let sessionId = null;
let runtimeKey = null;
let browser;

/** tmux 存活会话名（API 进程与探针同机同用户，server 共享）。 */
async function tmuxSessionNames() {
  const proc = Bun.spawn(["tmux", "list-sessions", "-F", "#{session_name}"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 落盘 metadata（runtimeKey/piSessionFile 的权威来源，不按 tmux 名猜）。 */
const sessionMetadata = async () =>
  JSON.parse(await readFile(join(STATE_DIR, "sessions", `${sessionId}.json`), "utf8"));

const detailPath = () =>
  `${API}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}`;

const getDetail = async () => (await (await fetch(detailPath(), { headers: auth })).json()).session;

const postMode = async (mode) =>
  fetch(`${detailPath()}/mode`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ mode }),
  });

try {
  // 0) 能力表：pi 双模式已声明（UI 菜单与路由门禁同源，shared resolveModeSwitch）。
  const providers = (await (await fetch(`${API}/api/agent-providers`, { headers: auth })).json())
    .providers;
  const piCaps = providers?.find((p) => p.provider === "pi")?.capabilities;
  check(
    "pi 能力表声明双模式（dualMode native + terminalResumeId piSessionId）",
    piCaps?.modes?.dualMode === "native" && piCaps.modes.terminalResumeId === "piSessionId",
    JSON.stringify(piCaps?.modes ?? null),
  );

  // 1) 建项目 + pi 会话（未 prompt；status idle，满足严格 idle-only 切换门禁）。
  const createProject = await fetch(`${API}/api/projects`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ path: projectDir }),
  });
  if (!createProject.ok) throw new Error(`createProject ${createProject.status}`);
  projectName = (await createProject.json()).project.name;

  const created = await (
    await fetch(`${API}/api/projects/${encodeURIComponent(projectName)}/agent-sessions`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ provider: "pi", displayName: "PI-M4-PROBE" }),
    })
  ).json();
  sessionId = created.session.id;
  const piSessionId = created.session.piSessionId;
  check(
    "创建 pi 会话即钉 piSessionId（terminal 接力前置）",
    typeof piSessionId === "string",
    String(piSessionId),
  );

  // 2) chat → terminal：mode 落盘 + RPC 让位 + tmux 起交互 TUI。
  const toTerminal = await postMode("terminal");
  check("POST mode=terminal 成功", toTerminal.ok, `status=${toTerminal.status}`);
  if (toTerminal.ok) {
    const detail = await getDetail();
    check("detail.mode = terminal", detail?.mode === "terminal", String(detail?.mode));
    runtimeKey = (await sessionMetadata()).runtimeKey ?? null;
    const names = await tmuxSessionNames();
    check(
      "tmux pane 已起（按落盘 runtimeKey 精确定位）",
      runtimeKey !== null && names.includes(runtimeKey),
      String(runtimeKey),
    );
    // 终端形态守卫：pi-agent-stream WS 必须被拒（与 pane 同 session 双写会坏历史）。
    const wsError = await new Promise((resolve) => {
      const ws = new WebSocket(
        `${WS}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}/pi-agent-stream?token=${encodeURIComponent(token)}`,
      );
      const timer = setTimeout(() => {
        ws.close();
        resolve(null);
      }, 8_000);
      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        let frame = null;
        try {
          frame = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (frame?.type === "error") {
          clearTimeout(timer);
          ws.close();
          resolve(frame);
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
    });
    check(
      "terminal 形态下 pi-agent-stream 被拒（SESSION_STATE_CONFLICT）",
      wsError?.code === "SESSION_STATE_CONFLICT",
      JSON.stringify(wsError ?? null),
    );

    // 3) 浏览器：terminal 形态渲染 xterm 终端面板（不是 chat composer）。
    browser = await chromium.launch();
    const context = await browser.newContext({ locale: "zh-CN" });
    await context.addCookies([
      { name: "agents_remote_token", value: encodeURIComponent(token), url: WEB },
    ]);
    const page = await context.newPage();
    await page.goto(
      `${WEB}/projects/${encodeURIComponent(projectName)}/session/${encodeURIComponent(sessionId)}`,
    );
    const term = page.locator(".xterm");
    await term
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => {});
    check("terminal 形态渲染 xterm 终端面板", (await term.count()) > 0);
    check(
      "terminal 形态不渲染 chat composer",
      (await page.getByPlaceholder("向 pi 提问...").count()) === 0,
    );
    await context.close();
  }

  // 4) terminal → chat：pane 关闭 + RPC 子进程按同一 session 复位。
  const toChat = await postMode("chat");
  check("POST mode=chat 成功", toChat.ok, `status=${toChat.status}`);
  if (toChat.ok) {
    const detail = await getDetail();
    check("detail.mode = chat", detail?.mode === "chat", String(detail?.mode));
    check(
      "回切后 piSessionId 不变（同一 session 精确恢复）",
      detail?.piSessionId === piSessionId,
      String(detail?.piSessionId),
    );
    // 首条消息前 pi 报 sessionFile 只是计划路径（磁盘上没有文件）——若把它落盘，下次
    // 启动走 `--session <不存在路径>` 会静默换新 id（本探针首轮实测的漂移根因）。
    const meta = await sessionMetadata();
    check(
      "落盘 piSessionFile 只含真实文件（无首条消息前为 undefined）",
      meta.piSessionFile === undefined || meta.piSessionFile === null,
      String(meta.piSessionFile),
    );
    const names = await tmuxSessionNames();
    check(
      "tmux pane 已关闭",
      runtimeKey === null || !names.includes(runtimeKey),
      String(runtimeKey),
    );

    // 5) 浏览器：chat 面板恢复（RPC 复位成功，composer 回场）。
    browser ??= await chromium.launch();
    const context = await browser.newContext({ locale: "zh-CN" });
    await context.addCookies([
      { name: "agents_remote_token", value: encodeURIComponent(token), url: WEB },
    ]);
    const page = await context.newPage();
    await page.goto(
      `${WEB}/projects/${encodeURIComponent(projectName)}/session/${encodeURIComponent(sessionId)}`,
    );
    const input = page.getByPlaceholder("向 pi 提问...");
    await input.waitFor({ timeout: 20_000 }).catch(() => {});
    check("回切后 chat composer 恢复", (await input.count()) > 0);
    await context.close();
  }
} catch (error) {
  console.error("PROBE ERROR", error);
  results.push(false);
} finally {
  if (sessionId) {
    await fetch(detailPath(), { method: "DELETE", headers: auth }).catch(() => {});
  }
  // 只杀本探针创建的 pane（切换异常残留）：按落盘 runtimeKey 精确匹配，不碰其它会话。
  if (runtimeKey && (await tmuxSessionNames().catch(() => [])).includes(runtimeKey)) {
    Bun.spawn(["tmux", "kill-session", "-t", `=${runtimeKey}`]).exited.catch(() => {});
  }
  if (projectName) {
    await fetch(`${API}/api/projects/${encodeURIComponent(projectName)}?deleteFiles=true`, {
      method: "DELETE",
      headers: auth,
    }).catch(() => {});
  }
  await rm(projectDir, { recursive: true, force: true }).catch(() => {});
  await browser?.close().catch(() => {});
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass} pass / ${results.length - pass} fail`);
  process.exit(results.every(Boolean) ? 0 : 1);
}
