// probe-pi-agent-m1.mjs — 项目级 pi provider 最小闭环（M1）浏览器探针。
//
// 覆盖：创建菜单出现 Pi 项 → 点 Pi 建会话 → 落地 PiChatPanel（composer 在场）→
// reload 后会话壳恢复 + 面板重挂（回放通道活）→ 历史列表含合成 pi 会话 → 清理。
// 密码自读不打印；只用「_pi-m1-probe-」前缀的自建项目/会话（含崩溃残留按前缀识别）。
// 未登录 LLM 的提示词错误路径不入断言（手动验证域）。
// 用法：bun scripts/probe-pi-agent-m1.mjs
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { readAppPassword, readDeployConfig } from "./lib/deploy-config.mjs";

const apiDir = join(import.meta.dir, "..", "api");

const API = process.env.API_ORIGIN ?? "http://127.0.0.1:43011";
const WEB = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const MARKER = "_pi-m1-probe-";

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
let browser;

try {
  // 1) 建项目 + 合成 pi 历史（SessionManager 真实落盘 → 历史列表可见）
  const createProject = await fetch(`${API}/api/projects`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ path: projectDir }),
  });
  if (!createProject.ok) throw new Error(`createProject ${createProject.status}`);
  projectName = (await createProject.json()).project.name;

  // 包入口走 Bun.resolveSync（不写死绝对路径 / 不硬编码 dist 布局）；目录编码复用
  // api 侧单源 piSessionsDir（agentDir 链含 AGENTS_REMOTE_PI_AGENT_DIR 隔离 seam）。
  const { SessionManager } = await import(
    Bun.resolveSync("@earendil-works/pi-coding-agent", apiDir)
  );
  const { piSessionsDir } = await import(join(apiDir, "src", "pi-agent-history.ts"));
  const sessionsDir = piSessionsDir(projectDir);
  await mkdir(sessionsDir, { recursive: true });
  const sm = SessionManager.create(projectDir, sessionsDir);
  sm.appendMessage({ role: "user", content: "probe history message", timestamp: Date.now() });
  sm.appendSessionInfo("PROBE PI HISTORY");
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "probe reply" }],
    api: "test",
    provider: "anthropic",
    model: "test-model",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
    stopReason: "stop",
    timestamp: Date.now(),
  });

  // 2) 历史列表（REST 侧接线）
  const hist = await (
    await fetch(
      `${API}/api/projects/${encodeURIComponent(projectName)}/agent-history?provider=pi`,
      { headers: auth },
    )
  ).json();
  const histEntry = hist.entries?.find((e) => e.title === "PROBE PI HISTORY");
  check("历史列表含 pi 会话（title/firstMessage）", Boolean(histEntry), JSON.stringify(histEntry));
  check("历史条目 provider=pi", histEntry?.provider === "pi");

  // 3) 浏览器：cookie 鉴权 + 中文
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: "zh-CN" });
  await context.addCookies([
    { name: "agents_remote_token", value: encodeURIComponent(token), url: WEB },
  ]);
  const page = await context.newPage();
  const consoleErrors = [];
  const notFound = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("response", (res) => {
    if (res.status() === 404) notFound.push(`${res.request().method()} ${res.url()}`);
  });
  await page.goto(`${WEB}/projects/${encodeURIComponent(projectName)}`);
  await page.waitForSelector("[data-nav-bar], main", { timeout: 15_000 });

  // 4) 创建菜单出现 Pi（左栏 CreateSessionBar「+ 新建」；glisse 菜单：
  //    dispatchEvent 避开 focus→scroll dismiss，同 verification.md 约定）
  const createTrigger = page
    .locator('button:has-text("+ 新建"), button[aria-label="新建会话"]')
    .first();
  await createTrigger.waitFor({ timeout: 15_000 });
  await createTrigger.dispatchEvent("click");
  const piItem = page.getByRole("menuitem", { name: /^Pi/ }).first();
  await piItem.waitFor({ timeout: 8_000 });
  const providerItems = await page.getByRole("menuitem").allInnerTexts();
  check(
    "创建菜单含 Pi 项",
    providerItems.some((text) => text.trim().startsWith("Pi")),
    providerItems.map((t) => t.trim()).join(" | "),
  );
  await piItem.dispatchEvent("click");

  // 4b) 命名 prompt（glisse Dialog，输入 aria-label 与标题同口径）→ 创建
  const nameInput = page.getByRole("textbox", { name: "创建 Agent 会话" });
  await nameInput.waitFor({ timeout: 10_000 });
  await nameInput.fill("PI-M1-PROBE");
  await page.getByRole("button", { name: "创建", exact: true }).click();

  // 5) 会话落地：URL 进 session、Pi composer 在场（placeholder 文案单源）
  await page.waitForURL(/\/session\//, { timeout: 20_000 });
  const placeholder = page.getByPlaceholder("向 pi 提问...");
  await placeholder.waitFor({ timeout: 20_000 });
  check("PiChatPanel composer 在场（placeholder 命中）", true);
  check("composer 可见", await placeholder.isVisible());

  // 6) reload → 会话壳恢复、面板重挂（回放/增量通道活）
  await page.reload();
  await page.getByPlaceholder("向 pi 提问...").waitFor({ timeout: 20_000 });
  check("reload 后 Pi 面板恢复", true);

  // 7) REST 兜底：本次创建的会话 provider=pi 且已回填 piSessionId
  const sessions = (
    await (
      await fetch(`${API}/api/projects/${encodeURIComponent(projectName)}/agent-sessions`, {
        headers: auth,
      })
    ).json()
  ).sessions;
  const created = sessions.find(
    (s) => s.displayName?.startsWith("Pi Agent") || s.provider === "pi",
  );
  sessionId = created?.id ?? null;
  check(
    "REST 会话 provider=pi",
    created?.provider === "pi",
    JSON.stringify(created)?.slice(0, 200),
  );
  check("REST 已回填 piSessionId", typeof created?.piSessionId === "string");

  // Console 噪声（排除鉴权 401 重试类已知项）
  const fatal = consoleErrors.filter((e) => !/401|UNAUTHENTICATED/.test(e));
  check(
    "页面无 console error",
    fatal.length === 0,
    fatal.slice(0, 3).join(" | ") + (notFound.length > 0 ? ` ｜ 404: ${notFound.join(" , ")}` : ""),
  );
} catch (error) {
  console.error("PROBE ERROR", error);
  results.push(false);
} finally {
  if (sessionId) {
    await fetch(
      `${API}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE", headers: auth },
    ).catch(() => {});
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
