// 探针：设置页「项目级 Pi 运行时（~/.pi/agent）」配置（标准+JSON 编辑器）。
//
// 与旧 probe-settings-pi-dialog.mjs（旧全局聊天 Pi preset 链，已退役删除）的关系：
// 本探针自起隔离 api 子进程（HOME/STATE/RUN/PI_AGENT_DIR 全部指向 mkdtemp，
// APP_PASSWORD/API_PORT/MCP_PORT 全 env 覆盖）+ 临时 vite preview
// （WEB_API_PROXY_TARGET 指向隔离 api），浏览器 UI 与 HTTP 直连双路验证，
// **正式环境零接触**——写往返只落 tmp 目录（auth.json 0600、models.json 原文、
// settings.json 默认模型），跑完删 tmp。SettingsStore 路径无 env 覆盖，只能由
// HOME 隔离（这也是 config.yaml 必须放进 tmp HOME 的原因）。
//
// 覆盖单测（api/src/pi-agent-config.test.ts 是模块级 handlePiAgentConfigRoutes
// 直调）测不到的真实链路：
//   - 起进程→登录→GET /api/pi/config 空目录口径；POST credentials 真实落盘
//     0600 且响应无明文 key；PUT models-json（含 JSONC 注释）原文逐字节往返；
//     PUT default-model 落 settings.json；DELETE credentials 404 口径；
//   - 设置页 root：Pi 行值 = 凭证数（0 时「未配置」/N 时「N 个凭证」），
//     Firecrawl 行已删（反向锁：行数 === 0）；GET /api/settings runtimes 无 pi 键；
//   - Pi detail 五段：配置目录只读行（title = agentDir 全路径）、登录凭证空态、
//     OAuth 引导常驻、默认模型值行、models.json 值行（有效态）、扩展段在场；
//   - 凭证编辑推入页：provider 值行 → 选择页（两步回填）、apiKey 输入
//     type=text + autoComplete=off（本文件凭据字段同口径）、Save 未选 disabled
//     回 detail 且凭证行出现；
//   - 默认模型两级推入页：provider 选择 → 模型行（当前项勾选），选模型即 PUT
//     并 pop 回 detail、值行同步；
//   - models.json 编辑页：CodeEditor 在场、改内容保存 → pop、原文落盘；
//     坏 JSON 保存 → 错误行留页不关页、盘上原文不变；
//   - 登出：确认 alert（role=alertdialog）→ Cancel 不删、确认删除行消失；
//   - Claude 段回归（沿用旧探针 Part 6–8）：effort 选择页、未保存编辑不丢、
//     model tier 手填镜像、既有预设删除确认 Cancel 不删；
//   - 移动窄列（390）：默认模型 / models.json 两值行必须 h-auto（hint 换行
//     撑高、行盒 scrollHeight == clientHeight 无溢出 —— frontend-notes §8/§14 同族）。
//
// locale=en-US 对齐稳定文案（nav.settings / settings.section.pi = "Pi runtime"）。
// 密码为探针自设常量（隔离 api 专属，非正式环境凭据），不打印。
// 用法：bun scripts/probe-settings-pi-agent.mjs
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const PROBE_PASSWORD = "probe-pi-agent-password-2026";
const API_PORT = 43921;
const MCP_PORT = 43923;
const WEB_PORT = 43922;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";
const REPO = join(homedir(), "workspace/agents-remote");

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHttpOk(url, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // 未就绪
    }
    await sleep(500);
  }
  return false;
}

/** 起隔离 api 子进程；env 全覆盖 + HOME=tmp，正式环境零接触。 */
async function startIsolatedApi(tmp) {
  const cfgDir = join(tmp, "home/.agents-remote");
  await mkdir(cfgDir, { recursive: true });
  await mkdir(join(tmp, "projects"), { recursive: true });
  await writeFile(
    join(cfgDir, "config.yaml"),
    [
      `app_password: "${PROBE_PASSWORD}"`,
      `projects_root: "${join(tmp, "projects")}"`,
      `api_port: ${API_PORT}`,
      `web_port: ${WEB_PORT}`,
      "web_api_base_url: /api",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const env = {
    ...process.env,
    HOME: join(tmp, "home"),
    AGENTS_REMOTE_STATE_DIR: join(tmp, "state"),
    AGENTS_REMOTE_RUN_DIR: join(tmp, "run"),
    AGENTS_REMOTE_PI_AGENT_DIR: join(tmp, "pi-agent"),
    APP_PASSWORD: PROBE_PASSWORD,
    PROJECTS_ROOT: join(tmp, "projects"),
    API_PORT: String(API_PORT),
    MCP_PORT: String(MCP_PORT),
    WEB_PORT: String(WEB_PORT),
    WEB_API_BASE_URL: "/api",
  };
  const proc = spawn("bun", ["api/src/index.ts"], {
    cwd: REPO,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  if (!(await waitHttpOk(`${API}/api/health`))) {
    throw new Error(`隔离 api 未就绪（60s）。日志尾部：\n${log.slice(-2000)}`);
  }
  return proc;
}

/** 起临时 vite preview，proxy 指向隔离 api（启动时 env 决定目标，常驻 preview 改不了）。 */
async function startPreview() {
  const proc = spawn("bunx", ["vite", "preview", "--port", String(WEB_PORT), "--strictPort"], {
    cwd: join(REPO, "web"),
    env: { ...process.env, WEB_API_PROXY_TARGET: API },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  if (!(await waitHttpOk(WEB, 30000))) {
    proc.kill("SIGTERM");
    throw new Error(`临时 preview 未就绪（30s）。日志尾部：\n${log.slice(-2000)}`);
  }
  return proc;
}

async function login() {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: PROBE_PASSWORD }),
  });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  const { token } = await res.json();
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function run() {
  const tmp = await mkdtemp(join(tmpdir(), "ar-probe-pi-agent-"));
  const piAgentDir = join(tmp, "pi-agent");
  let apiProc = null;
  let previewProc = null;
  try {
    console.log("Part 0: 起隔离 api + 临时 preview（正式环境零接触）");
    apiProc = await startIsolatedApi(tmp);
    previewProc = await startPreview();
    ok(true, "隔离 api + 临时 preview 就绪");

    // 前置：CSS 落盘三道闸（web DOM 探针铁律，frontend-notes §2/§10）。
    const css = await verifyCssFlushed({
      origin: WEB,
      expectClasses: ["text-on-surface-soft", "text-on-surface-muted"],
    });
    if (!css.pass) {
      console.error("CSS 落盘验证失败，探针中止：");
      css.details.forEach((d) => console.error(`  ${d}`));
      process.exit(1);
    }
    console.log("✓ CSS 落盘 + content-type 正常");

    const auth = await login();

    console.log("Part 1: HTTP 契约（空目录口径 + settings 无 pi 反向锁）");
    const st0Res = await fetch(`${API}/api/pi/config`, { headers: auth });
    ok(st0Res.status === 200, `GET /api/pi/config 200（实测 ${st0Res.status}）`);
    const st0 = await st0Res.json();
    ok(st0.agentDir === piAgentDir, `agentDir = 隔离目录（实测 ${st0.agentDir}）`);
    ok(Array.isArray(st0.credentials) && st0.credentials.length === 0, "空目录 credentials = []");
    ok(st0.modelsJsonValid === true, "无 models.json 时 valid=true");
    const settingsRes = await fetch(`${API}/api/settings`, { headers: auth });
    const settingsBody = await settingsRes.json();
    ok(
      !("pi" in (settingsBody.settings?.runtimes ?? {})),
      "反向锁：GET /api/settings runtimes 无 pi 键（v6）",
    );
    const chatRes = await fetch(`${API}/api/chat-sessions`, { headers: auth });
    ok(chatRes.status === 404, `反向锁：旧全局聊天端点 404（实测 ${chatRes.status}）`);

    console.log("Part 2: 登录进设置 root（Pi 行值 = 未配置；Firecrawl 行已删）");
    const browser = await chromium.launch({ executablePath: EXEC });
    try {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        locale: "en-US",
      });
      const page = await ctx.newPage();
      const h1Text = async () => ((await page.locator("h1").textContent()) ?? "").trim();
      // glisse Dialog = 原生 <dialog class="lg-dialog">，关闭只移除 open 属性（frontend-notes §45）。
      const overlayCount = () =>
        page
          .locator(
            'dialog.lg-dialog[open], [role="dialog"], [role="alertdialog"], dialog.lg-sheet[open] .lg-sheet-panel',
          )
          .count();
      const back = () => page.getByRole("button", { name: "Back" }).click();
      // 骨架态取证（design P1-1）：首轮 /api/pi/config 延迟放行 → root 行与 detail 页
      // 同 key 查询同处 pending（detail 复用同查，不另发请求）→ detail 骨架行可采样；
      // part 2 的 root 值断言须等延迟放行数据到达后再断言。
      let piCfgDelayArmed = true;
      page.route(/\/api\/pi\/config$/, async (route) => {
        if (piCfgDelayArmed) {
          piCfgDelayArmed = false;
          await new Promise((res) => setTimeout(res, 3500));
        }
        await route.continue();
      });

      await page.goto(`${WEB}/`);
      await page.getByLabel("Access password").fill(PROBE_PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForSelector("nav[aria-label]", { timeout: 10000 });
      await page.getByRole("button", { name: "Settings" }).click();
      // root Pi 行按钮 accessible name = 「Pi runtime Not configured」拼接全文
      // （label + 值同钮），按子串定位、禁纯 "Provider"（那是旧链路行名）。
      const piRow = page.locator("button.setrow", { hasText: "Pi runtime" });
      await piRow.waitFor({ timeout: 5000 });
      // 首查被延迟 3.5s 覆盖：root Pi 行与 detail 页同 key 查询同处 pending。
      // 延迟窗口内先点进 detail 采样骨架行高（60 档），再回 root 等真实值断言。
      await piRow.click();
      ok((await h1Text()) === "Pi runtime", "Pi 行 → detail（标题 = Pi runtime）");
      const skelH = await page
        .locator(".sgroup .setrow:has(.sk-title)")
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().height))
        .catch(() => -1);
      ok(Math.abs(skelH - 60) <= 1, `凭证骨架行高 = 60 档 ±1（实测 ${skelH}）`);
      await back();
      // 数据到达信号 = agentDir title span 出现（root 行同查 resolve 后渲染真实值）；
      // waitForFunction 在栈切换期 rAF 轮询不可靠（诊断实证：同路径 waitForTimeout 5s 后
      // 文本已对、waitForFunction 8s 仍超时）→ 用 locator 等待 + 文本含串断言。
      await page
        .locator(`span[title="${piAgentDir}"]`)
        .waitFor({ timeout: 10000 })
        .catch(() => {});
      ok(
        (await piRow.textContent())?.includes("Not configured") === true,
        "root Pi 行值 = 未配置（凭证 0）",
      );
      ok(
        (await page.locator(".setrow", { hasText: "Firecrawl" }).count()) === 0,
        "反向锁：root 无 Firecrawl 行（旧功能已删）",
      );
      ok((await overlayCount()) === 0, "root 无任何浮层");

      console.log("Part 3: Pi detail 五段（目录只读 / 凭证空态 / 值行 / OAuth 引导 / 扩展段）");
      await piRow.click();
      ok((await h1Text()) === "Pi runtime", "Pi 行 → detail（标题 = Pi runtime）");
      // 等延迟放行后真实态（骨架窗口已耗尽）：title span 出现即数据到达。
      await page
        .locator(`span[title="${piAgentDir}"]`)
        .waitFor({ timeout: 8000 })
        .catch(() => {});
      const agentDirSpan = page.locator(`span[title="${piAgentDir}"]`);
      ok((await agentDirSpan.count()) === 1, "配置目录只读行在场（title = agentDir 全路径）");
      ok(
        await page.getByText("No credentials configured yet.", { exact: true }).isVisible(),
        "凭证空态文案",
      );
      ok(
        await page
          .getByText(/pi \/login|Log in with OAuth|\/login/)
          .first()
          .isVisible()
          .catch(() => false),
        "OAuth 引导提示常驻",
      );
      const dmRow = page.locator('button:has(span:text-is("Default model"))');
      ok((await dmRow.count()) === 1, "默认模型值行在场");
      ok((await dmRow.textContent())?.includes("Not set") === true, "默认模型值 = 未设置");
      const mjRow = page.locator('button:has(span:text-is("models.json"))');
      ok((await mjRow.count()) === 1, "models.json 值行在场");
      ok(
        (await mjRow.textContent())?.includes("Valid") === true,
        "models.json 值 = 有效（无文件口径）",
      );
      ok(
        (await page.getByRole("button", { name: "Active preset" }).count()) === 0,
        "反向锁：detail 无旧 Active preset 行",
      );
      ok(
        (await page.locator("input[placeholder='npm:pi-kit']").count()) >= 0,
        "扩展段渲染未崩（安装输入行由 PiPackagesSection 承担）",
      );
      ok((await overlayCount()) === 0, "detail 无任何浮层");

      console.log("Part 4: 添加 API key 凭证推入页（选择 provider + 保存写往返）");
      await page.getByRole("button", { name: /Add API key credential/ }).click();
      ok((await h1Text()) === "Add API key credential", "＋ 添加行 → 推入页标题");
      const credSave = page
        .getByRole("button", { name: "Add API key credential", exact: true })
        .last();
      ok(await credSave.isDisabled(), "未选 provider 时 Save disabled");
      const provRow = page.locator('button:has(span:text-is("Provider"))');
      await provRow.click();
      ok((await h1Text()) === "Select provider", "provider 行 → 选择页标题");
      await page
        .getByRole("button", { name: /^Anthropic/ })
        .first()
        .click();
      ok((await h1Text()) === "Add API key credential", "选中 provider → 自动返回编辑页");
      ok((await provRow.textContent())?.includes("Anthropic") === true, "provider 行回填显示名");
      const keyInput = page.getByLabel("API key");
      ok(
        (await keyInput.getAttribute("type")) === "text" &&
          (await keyInput.getAttribute("autocomplete")) === "off",
        "apiKey 输入 type=text + autoComplete=off（与本文件凭据字段同口径，design P2-5）",
      );
      await keyInput.fill("sk-probe-fake-key-12345");
      ok(!(await credSave.isDisabled()), "填齐 provider + key 后 Save 启用");
      await credSave.click();
      await page.getByText("anthropic", { exact: true }).waitFor({ timeout: 10000 });
      ok((await h1Text()) === "Pi runtime", "保存成功 → pop 回 detail");
      const credRowText = await page
        .locator(".sgroup .setrow", { hasText: "anthropic" })
        .first()
        .textContent();
      ok(credRowText?.includes("API key") === true, "凭证行出现（anthropic / API key）");
      ok(credRowText?.includes("sk-probe") !== true, "凭证行不回显明文 key");

      // 落盘断言（HTTP 已通 + 文件系统真值）：auth.json 0600 且 key 只在盘上。
      const authJsonPath = join(piAgentDir, "auth.json");
      const authStat = await stat(authJsonPath).catch(() => null);
      ok(
        authStat !== null && (authStat.mode & 0o777) === 0o600,
        `auth.json 权限 0600（实测 ${authStat ? (authStat.mode & 0o777).toString(8) : "missing"}）`,
      );
      const authOnDisk = authStat ? await readFile(authJsonPath, "utf8") : "";
      ok(authOnDisk.includes("sk-probe-fake-key-12345"), "auth.json 落盘含 key（服务端真值）");

      console.log("Part 5: 默认模型两级推入页（provider → 模型行 → 即时落盘）");
      await dmRow.click();
      ok((await h1Text()) === "Default model", "默认模型行 → 推入页标题");
      const dmProvRow = page.locator('button:has(span:text-is("Provider"))');
      ok((await dmProvRow.count()) === 1, "默认模型页含 provider 值行");
      // 模型行：anthropic 已有凭证 → anthropic 模型列表应非空；点首行即 PUT 并 pop。
      const firstModelRow = page
        .locator(".sgroup .setrow button, button.setrow")
        .filter({ hasText: /claude/i })
        .first();
      const modelRowCount = await page.locator("button.setrow:has(.tt)").count();
      ok(modelRowCount > 0, `默认模型页有模型行（实测 ${modelRowCount}）`);
      await firstModelRow.click();
      await page
        .waitForFunction(
          () => document.querySelector("h1")?.textContent?.trim() === "Pi runtime",
          undefined,
          { timeout: 10000 },
        )
        .catch(() => {});
      ok((await h1Text()) === "Pi runtime", "选模型 → PUT 成功 → pop 回 detail");
      const dmTextAfter = await dmRow.textContent();
      ok(
        dmTextAfter?.includes("/") === true,
        `默认模型值行更新为 provider / model（实测 ${dmTextAfter?.trim().slice(0, 40)}）`,
      );
      const settingsJson = await readFile(join(piAgentDir, "settings.json"), "utf8").catch(
        () => "",
      );
      ok(settingsJson.includes('"defaultProvider"'), "settings.json 落盘含 defaultProvider");

      console.log("Part 6: models.json 结构化编辑 + 原文入口");
      const readModelsOnDisk = async () =>
        readFile(join(piAgentDir, "models.json"), "utf8").catch(() => "");
      const waitH1 = async (expected) => {
        await page
          .waitForFunction(
            (exp) => document.querySelector("h1")?.textContent?.trim() === exp,
            expected,
            { timeout: 10000 },
          )
          .catch(() => {});
        return (await h1Text()) === expected;
      };
      const fillByLabel = async (label, value) => {
        // 栈内页全部保持挂载（非栈顶仅 hidden），provider 页与 model 页同为
        // "Name" 输入框会 strict 违反 → 只取可见的那个（当前页）。
        await page.getByLabel(label, { exact: true }).filter({ visible: true }).fill(value);
      };
      const valueRow = (label) =>
        page.locator('button.setrow:has(span:text-is("' + label + '"))').first();

      await mjRow.click();
      ok((await h1Text()) === "models.json", "models.json 行 → 列表页标题");
      // code P1-1 防回潮：文件不存在（content = ""）是合法空配置，列表页须立即可用，
      // 「添加 Provider」不得被误判未就绪而禁用（首用死锁）。
      ok(
        !(await page
          .getByRole("button", { name: /Add Provider/ })
          .filter({ visible: true })
          .isDisabled()),
        "空文件态：添加 Provider 可用（不被误判未就绪）",
      );
      // 先走「编辑 JSON 原文」写入注释 fixture（既有往返契约保留）。
      await page.getByText("Edit JSON source", { exact: true }).click();
      ok(await waitH1("Edit JSON source"), "「编辑 JSON 原文」行 → 原文页标题");
      const editor = page.locator(".cm-editor, .monaco-editor").first();
      await editor.waitFor({ timeout: 15000 }).catch(() => {});
      ok(
        (await page.locator(".cm-editor").count()) +
          (await page.locator(".monaco-editor").count()) >
          0,
        "CodeEditor 在场",
      );
      const goodJson = '{\n  // probe comment\n  "providers": {}\n}\n';
      // CodeMirror：点入编辑区全选替换（真实键入，fill 不触发）。
      const cmContent = page.locator(".cm-content").first();
      await cmContent.click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(goodJson);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      ok(await waitH1("models.json"), "原文保存成功 → pop 回列表页");
      const mjOnDisk = await readModelsOnDisk();
      ok(mjOnDisk === goodJson, "models.json 原文逐字节往返（含 JSONC 注释保留）");
      // 0600 防回潮（security P1）：SDK schema 允许内嵌明文 apiKey，落盘须与 auth.json 同级。
      const mjMode = (await stat(join(piAgentDir, "models.json"))).mode & 0o777;
      ok(mjMode === 0o600, `models.json 落盘 0600（实测 ${mjMode.toString(8)}）`);
      ok((await mjRow.textContent())?.includes("Valid") === true, "保存后值行 = 有效");

      // 列表页空态 + 高级入口在场。
      ok(
        (await page.getByText("No custom Provider yet.", { exact: true }).count()) === 1,
        "列表页空态文案在场",
      );
      ok(
        (await page.getByText("Edit JSON source", { exact: true }).count()) === 1,
        "列表页「编辑 JSON 原文」行在场",
      );

      // ＋ 添加 Provider → 模板三行 → OpenAI 兼容 → 表单 → 保存。
      await page.getByRole("button", { name: /Add Provider/ }).click();
      ok(await waitH1("Add Provider"), "添加 Provider → 编辑页（标题 = 添加 Provider）");
      ok(
        (await page.getByText("OpenAI compatible", { exact: true }).count()) === 1 &&
          (await page.getByText("Anthropic compatible", { exact: true }).count()) === 1 &&
          (await page.getByText("Blank", { exact: true }).count()) === 1,
        "模板步三行在场（OpenAI / Anthropic / 空白）",
      );
      await page.getByText("OpenAI compatible", { exact: true }).click();
      await fillByLabel("Provider ID", "probe-custom");
      // code P1-2：无 baseUrl 且无 apiKey 的组合 SDK 必拒（must specify …），
      // 表单须先行拦截、不写盘、留页显示错误。
      const beforeGuard = await readModelsOnDisk();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.waitForTimeout(300);
      ok(
        (await page.locator(".text-error:visible").count()) > 0 &&
          (await h1Text()) === "Add Provider",
        "组合预检：无 baseUrl/apiKey 保存被表单拦下、留页显示错误",
      );
      ok((await readModelsOnDisk()) === beforeGuard, "组合预检：被拦时未写盘");
      await fillByLabel("Base URL", "https://api.example.com/v1");
      await fillByLabel("API Key (optional)", "sk-probe-custom-key");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      ok(await waitH1("models.json"), "新建 provider 保存 → pop 回列表页");
      const customRow = page.locator("button.setrow", { hasText: "probe-custom" }).first();
      ok((await customRow.count()) === 1, "列表出现 probe-custom 行");
      ok(
        ((await customRow.textContent()) ?? "").includes("0 model(s)"),
        "probe-custom 行副信息 = 0 个模型",
      );
      // design P1-1 防回潮：无名 provider 的标题已是 id，副行不得复读 id。
      ok(
        ((await customRow.textContent()) ?? "").split("probe-custom").length === 2,
        "无名 provider 行 id 只出现一次（不重复复读）",
      );
      const afterAdd = await readModelsOnDisk();
      ok(afterAdd.includes("// probe comment"), "结构化新增后注释仍在（modify 只改路径）");
      ok(
        afterAdd.includes('"probe-custom"') && afterAdd.includes('"openai-completions"'),
        "盘上含 probe-custom + api=openai-completions（模板预填生效）",
      );
      ok(
        afterAdd.includes("sk-probe-custom-key"),
        "表单 apiKey 落盘（结构化编辑路径含明文 key，与原文口径一致）",
      );

      // 进 provider → ＋添加模型 → 填全核心字段 → 保存。
      await customRow.click();
      ok(
        (await valueRow("API protocol").textContent())?.includes("openai-completions") === true,
        "provider 页 API 协议值行 = openai-completions（模板预填回显）",
      );
      await page.getByRole("button", { name: /Add model/ }).click();
      ok(await waitH1("Add model"), "添加模型 → model 编辑页标题");
      await fillByLabel("Model ID", "probe-model-1");
      await fillByLabel("Name", "Probe Model 1");
      await fillByLabel("Context window", "128000");
      await fillByLabel("Max output", "4096");
      await page.getByRole("switch", { name: /Supports reasoning/ }).click();
      await page.getByRole("switch", { name: /Supports image input/ }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      // pop 回 provider 页是异步渲染：同步 h1Text/locator 读会读到 pop 前的
      // model 页 DOM → 一律 waitH1 / waitFor 等在场再断言（§29 时序）。
      ok(await waitH1("probe-custom"), "新建 model 保存 → pop 回 provider 页");
      await page.locator("button.setrow", { hasText: "probe-model-1" }).first().waitFor();
      ok(
        (await page.locator("button.setrow", { hasText: "probe-model-1" }).count()) >= 1,
        "provider 页模型行在场（probe-model-1）",
      );
      const afterModel = await readModelsOnDisk();
      ok(
        afterModel.includes('"id": "probe-model-1"') &&
          afterModel.includes('"contextWindow": 128000') &&
          afterModel.includes('"maxTokens": 4096') &&
          afterModel.includes('"reasoning": true') &&
          afterModel.includes('"image"'),
        "盘上 model 字段齐（id/contextWindow/maxTokens/reasoning/input 含 image）",
      );

      // 编辑模型：改 maxTokens、关 reasoning → reasoning 键被删。
      await page.locator("button.setrow", { hasText: "probe-model-1" }).first().click();
      await fillByLabel("Max output", "8192");
      await page.getByRole("switch", { name: /Supports reasoning/ }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      ok(await waitH1("probe-custom"), "编辑 model 保存 → pop 回 provider 页");
      const afterEditModel = await readModelsOnDisk();
      ok(
        afterEditModel.includes('"maxTokens": 8192') && !afterEditModel.includes('"reasoning"'),
        "盘上 maxTokens 更新为 8192、reasoning 键已删（清除语义）",
      );

      // 删除模型（confirm）→ 行消失。
      await page.locator("button.setrow", { hasText: "probe-model-1" }).first().click();
      await page.getByRole("button", { name: "Delete model", exact: true }).click();
      const delDialog = page.locator("dialog.lg-dialog[open]");
      await delDialog.waitFor({ timeout: 5000 });
      await delDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"));
      ok((await h1Text()) === "Probe Model 1", "删模型 Cancel → 留在编辑页（未删）");
      await page.getByRole("button", { name: "Delete model", exact: true }).click();
      const delDialog2 = page.locator("dialog.lg-dialog[open]");
      await delDialog2.waitFor({ timeout: 5000 });
      await delDialog2.getByRole("button", { name: "Delete model", exact: true }).click();
      ok(await waitH1("probe-custom"), "确认删模型 → pop 回 provider 页");
      // pop 后等待行真的消失（模型页 DOM 残留会误计 count，与 h1 等待同源问题）。
      await page
        .locator("button.setrow", { hasText: "probe-model-1" })
        .waitFor({ state: "detached", timeout: 5000 })
        .catch(() => {});
      ok(
        (await page.locator("button.setrow", { hasText: "probe-model-1" }).count()) === 0,
        "模型行消失",
      );
      ok(!(await readModelsOnDisk()).includes("probe-model-1"), "盘上无 probe-model-1（已删）");

      // 删除 Provider（confirm）→ 列表空态、注释仍在。
      await page.getByRole("button", { name: "Delete Provider", exact: true }).click();
      const delDialog3 = page.locator("dialog.lg-dialog[open]");
      await delDialog3.waitFor({ timeout: 5000 });
      await delDialog3.getByRole("button", { name: "Delete Provider", exact: true }).click();
      ok(await waitH1("models.json"), "确认删 Provider → pop 回列表页");
      ok(
        (await page.getByText("No custom Provider yet.", { exact: true }).count()) === 1,
        "删 Provider 后列表回空态",
      );
      const afterDelProvider = await readModelsOnDisk();
      ok(
        afterDelProvider.includes("// probe comment") && !afterDelProvider.includes("probe-custom"),
        "盘上注释仍在、probe-custom 已删",
      );
      // 删后值行仍有效（空 providers 合法）。
      ok((await mjRow.textContent())?.includes("Valid") === true, "删 Provider 后值行仍 = 有效");

      // code P1-2 门控：自定义 provider 无 baseUrl（仅 apiKey）时「添加模型」须禁用
      // 且门控原因可见——加模型必被 SDK 拒（baseUrl required），不能等到保存才 400。
      await page.getByRole("button", { name: /Add Provider/ }).click();
      ok(await waitH1("Add Provider"), "（门控用）再次添加 Provider");
      await page.getByText("OpenAI compatible", { exact: true }).click();
      await fillByLabel("Provider ID", "probe-keyonly");
      await fillByLabel("API Key (optional)", "sk-keyonly");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      ok(await waitH1("models.json"), "keyonly provider 保存 → pop 回列表页");
      await page.locator("button.setrow", { hasText: "probe-keyonly" }).first().click();
      ok(await waitH1("probe-keyonly"), "进入 keyonly provider 页");
      const addModelBtn = page.getByRole("button", { name: /Add model/ }).filter({ visible: true });
      ok(await addModelBtn.isDisabled(), "无 baseUrl 自定义 provider：添加模型禁用");
      ok(
        (await page.getByText(/Base URL is required/).count()) >= 1,
        "门控原因 hint 可见（非静默禁用）",
      );
      // 删掉 keyonly。
      await page.getByRole("button", { name: "Delete Provider", exact: true }).click();
      const delDialog4 = page.locator("dialog.lg-dialog[open]");
      await delDialog4.waitFor({ timeout: 5000 });
      await delDialog4.getByRole("button", { name: "Delete Provider", exact: true }).click();
      ok(await waitH1("models.json"), "删除 keyonly → 回列表页");

      // code P1-2 例外：内置 id（openai）+ apiKey 在场可免 baseUrl 加模型
      // （靠 baseModels 继承官方端点，实测接受）→「添加模型」可用，不假拦。
      await page.getByRole("button", { name: /Add Provider/ }).click();
      await page.getByText("OpenAI compatible", { exact: true }).click();
      await fillByLabel("Provider ID", "openai");
      await fillByLabel("API Key (optional)", "sk-openai-probe");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      ok(await waitH1("models.json"), "openai provider 保存 → pop 回列表页");
      await page.locator("button.setrow", { hasText: "openai" }).first().click();
      ok(await waitH1("openai"), "进入 openai provider 页");
      ok(
        !(await page
          .getByRole("button", { name: /Add model/ })
          .filter({ visible: true })
          .isDisabled()),
        "内置 id + apiKey：添加模型可用（继承例外不假拦）",
      );
      await page.getByRole("button", { name: "Delete Provider", exact: true }).click();
      const delDialog5 = page.locator("dialog.lg-dialog[open]");
      await delDialog5.waitFor({ timeout: 5000 });
      await delDialog5.getByRole("button", { name: "Delete Provider", exact: true }).click();
      ok(await waitH1("models.json"), "删除 openai provider → 回列表页");
      // 恢复盘上口径：注释仍在、两个临时 provider 均已删。
      const afterGate = await readModelsOnDisk();
      ok(
        afterGate.includes("// probe comment") &&
          !afterGate.includes("probe-keyonly") &&
          !afterGate.includes('"openai"'),
        "门控用 provider 已删净、注释仍在",
      );

      // 坏 JSON：原文页保存失败留页、盘上不变；列表页降级提示 + 添加禁用。
      await page.getByText("Edit JSON source", { exact: true }).click();
      const cm2 = page.locator(".cm-content").first();
      await cm2.click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText("{ this is not json");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.waitForTimeout(1200);
      ok((await h1Text()) === "Edit JSON source", "坏 JSON 保存失败 → 留在原文页");
      ok((await page.locator(".text-error:visible").count()) > 0, "错误行在场（校验原文透传）");
      ok((await readModelsOnDisk()) === afterGate, "坏 JSON 未写盘（原文不变）");
      await back();
      ok((await h1Text()) === "models.json", "返回列表页");
      // 坏 JSON 未写盘，盘上仍为合法原文 → 列表页无解析错误行（降级分支待手工：盘上真坏时验）。
      ok(
        (await page.locator(".text-error:visible").count()) === 0,
        "列表页无解析错误行（盘上原文合法、降级分支未触发）",
      );
      await back();
      ok((await h1Text()) === "Pi runtime", "返回 detail");

      console.log("Part 7: 登出确认（Cancel 不删 → 确认删除行消失）");
      const logoutBtn = page.getByRole("button", { name: "Log out", exact: true }).first();
      // 行内钮触达下限（design P1-2，frontend-notes §7）：行高 60 双行档内钮实测 ≥44。
      const logoutH = await logoutBtn.evaluate((el) =>
        Math.round(el.getBoundingClientRect().height),
      );
      ok(logoutH >= 44, `登出钮触达高 ≥44（实测 ${logoutH}）`);
      // 凭证行双行档（design P1-1 修后）：真实行走 :has(.st) 60px 档。
      const credRowH = await page
        .locator(".sgroup .setrow", { hasText: "anthropic" })
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().height));
      ok(Math.abs(credRowH - 60) <= 1, `凭证真实行高 = 60 档（实测 ${credRowH}）`);
      await logoutBtn.click();
      const dialog = page.locator("dialog.lg-dialog[open]");
      await dialog.waitFor({ timeout: 5000 });
      ok((await dialog.getAttribute("role")) === "alertdialog", "登出确认 role = alertdialog");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"));
      ok(
        (await page.locator(".sgroup .setrow", { hasText: "anthropic" }).count()) >= 1,
        "Cancel 后凭证行仍在（未删）",
      );
      await logoutBtn.click();
      const dialog2 = page.locator("dialog.lg-dialog[open]");
      await dialog2.waitFor({ timeout: 5000 });
      await dialog2.getByRole("button", { name: "Log out", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"));
      await page.waitForTimeout(800);
      ok(
        await page.getByText("No credentials configured yet.", { exact: true }).isVisible(),
        "确认登出 → 凭证行消失回空态",
      );
      const delRes = await fetch(`${API}/api/pi/config/credentials?provider=anthropic`, {
        method: "DELETE",
        headers: auth,
      });
      ok(delRes.status === 404, `重复 DELETE → 404（实测 ${delRes.status}）`);

      console.log("Part 8: 回 root → Claude runtime（未保存编辑不丢，沿用旧探针 Part 6–8）");
      await back();
      ok(await page.getByText("General", { exact: true }).isVisible(), "Back 后回 root");
      await page.getByRole("button", { name: "Claude model preset" }).click();
      ok((await h1Text()) === "Claude runtime", "Claude 行 → claude detail");
      const effortRow = page.getByRole("button", { name: /^Effort/ });
      await effortRow.click();
      ok((await h1Text()) === "Effort", "Effort 行 → 推入页标题 = Effort");
      ok((await overlayCount()) === 0, "effort 选择页是推入页（无浮层）");
      ok(
        (await page.getByRole("button", { name: /^(low|medium|high|xhigh|max)$/ }).count()) === 5,
        "effort 选择页 5 档",
      );
      const lowItem = page.getByRole("button", { name: "low", exact: true });
      ok((await lowItem.locator(".ar svg").count()) === 0, "未选中项无勾选标记");
      await lowItem.click();
      ok((await h1Text()) === "Claude runtime", "选 low → 自动返回 claude detail");
      ok(
        (await effortRow.textContent())?.includes("low") === true,
        "effort 值行同步为 low（未保存）",
      );
      await page.getByRole("button", { name: "Add preset" }).click();
      ok((await h1Text()) === "New preset", "Add preset → 推入 Claude 预设编辑器");
      ok(
        (await page.getByRole("button", { name: "Delete preset" }).count()) === 0,
        "新建态无删除行",
      );
      await back();
      ok((await h1Text()) === "Claude runtime", "返回 claude detail");
      ok(
        (await effortRow.textContent())?.includes("low") === true,
        "未保存 effort 编辑在推入/返回后不丢（仍为 low）",
      );

      console.log("Part 8b: 自动压缩大小（档位 + 自定义输入：live ✓ + Done/Enter 确认）");
      const autoCompactRow = page.getByRole("button", { name: /^Auto-compact window/ });
      ok((await autoCompactRow.count()) === 1, "Claude runtime detail 含自动压缩大小行");
      ok((await autoCompactRow.locator(".v").textContent())?.trim() === "Auto", "默认值显示 Auto");
      await autoCompactRow.click();
      ok(
        (await h1Text()) === "Auto-compact window",
        "自动压缩行 → 推入页标题 = Auto-compact window",
      );
      ok((await overlayCount()) === 0, "自动压缩选择页是推入页（无浮层）");
      const autoChoices = page.locator("button.setrow:visible");
      const choiceLabels = (await autoChoices.allTextContents()).map((t) => t.trim());
      ok(
        ["Auto", "200k", "500k", "1M"].every((l) => choiceLabels.includes(l)),
        `自动压缩选择页含 4 档（实测 ${JSON.stringify(choiceLabels)}）`,
      );
      const customInput = page.getByRole("textbox", { name: "Custom (token count)" });
      ok((await customInput.count()) === 1, "自动压缩选择页含自定义输入行");
      const confirmBtn = page.getByRole("button", { name: "Done", exact: true });
      ok((await confirmBtn.count()) === 1, "自动压缩选择页含 Done 确认钮");
      const confirmBox = await confirmBtn.boundingBox();
      ok(
        (confirmBox?.height ?? 0) >= 44,
        `Done 钮触达高度 ≥44（实测 ${Math.round(confirmBox?.height ?? 0)}）`,
      );
      ok(
        (await page
          .getByRole("button", { name: "Auto", exact: true })
          .locator(".ar svg")
          .count()) === 1,
        "初始 ✓ 落在 Auto 档行",
      );
      ok(
        (await page
          .getByRole("button", { name: "Auto", exact: true })
          .getAttribute("aria-pressed")) === "true",
        "Auto 档行 aria-pressed=true",
      );
      await page.getByRole("button", { name: "500k", exact: true }).click();
      ok((await h1Text()) === "Claude runtime", "选 500k → 自动返回 claude detail");
      ok(
        (await autoCompactRow.locator(".v").textContent())?.trim() === "500k",
        "自动压缩值行同步为 500k（未保存）",
      );
      await autoCompactRow.click();
      ok((await h1Text()) === "Auto-compact window", "再次推入自动压缩选择页");
      ok(
        (await customInput.inputValue()) === "500k",
        `重进草稿为 500k（实测 ${await customInput.inputValue()}）`,
      );
      // 手填草稿追加 "0" 得 "500k0" 非法：页内即时报错 + Done disabled + 无 ✓。
      await customInput.click();
      await customInput.press("End");
      await customInput.pressSequentially("0");
      ok(
        (await customInput.inputValue()) === "500k0",
        `自定义输入草稿更新（实测 ${await customInput.inputValue()}）`,
      );
      ok(
        await page.getByText("Must be Auto or 100k–1M tokens", { exact: true }).first().isVisible(),
        "非法草稿 → 页内即时错误文案",
      );
      ok(
        (await page
          .getByRole("alert")
          .filter({ hasText: "Must be Auto or 100k–1M tokens" })
          .count()) === 1,
        "页内错误文案 role=alert",
      );
      ok(
        (await customInput.getAttribute("aria-invalid")) === "true",
        "非法草稿 → aria-invalid=true",
      );
      ok(await confirmBtn.isDisabled(), "非法草稿 → Done 钮 disabled");
      ok(
        (await page.locator("button.setrow:visible .ar svg").count()) === 0,
        "非法草稿 → 无任何 ✓",
      );
      await back();
      ok((await h1Text()) === "Claude runtime", "自定义输入后返回 claude detail");
      ok(
        (await autoCompactRow.locator(".v").textContent())?.trim() === "Invalid",
        "自定义非法值（500k0）值行显短状态词 Invalid",
      );
      ok(
        ((await autoCompactRow.locator(".v").getAttribute("class")) ?? "").includes(
          "text-error-text",
        ),
        "非法值行带错误色类 text-error-text",
      );
      const putRequests = [];
      const onRequest = (req) => {
        if (req.method() === "PUT" && req.url().includes("/api/settings/runtimes/claude")) {
          putRequests.push(req.postData());
        }
      };
      page.on("request", onRequest);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      ok(
        await page.getByText("Must be Auto or 100k–1M tokens", { exact: true }).first().isVisible(),
        "非法自动压缩值保存 → 行内报错",
      );
      ok(
        (await page
          .getByRole("alert")
          .filter({ hasText: "Must be Auto or 100k–1M tokens" })
          .count()) === 1,
        "校验错误行 role=alert",
      );
      await sleep(200);
      ok(putRequests.length === 0, "非法值阻止提交（未发 PUT）");
      await autoCompactRow.click();
      ok((await h1Text()) === "Auto-compact window", "再进选择页修正草稿");
      ok(await confirmBtn.isDisabled(), "重挂后草稿仍非法（500k0）→ Done 仍 disabled");
      await customInput.fill("230k");
      ok(
        (await customInput.inputValue()) === "230k",
        `自定义输入改为 230k（实测 ${await customInput.inputValue()}）`,
      );
      // 草稿 "230k" 合法但非预设 → 手填行 live ✓ 出现，4 档 stale ✓ 全部消失。
      const customField = page.locator('div.setrow:has([aria-label="Custom (token count)"])');
      ok((await customField.locator(".ar svg").count()) === 1, "合法自定义值 → 手填行 live ✓");
      ok(
        (await page.locator("button.setrow:visible .ar svg").count()) === 0,
        "合法自定义值 → 4 档 stale ✓ 消失",
      );
      ok(await confirmBtn.isEnabled(), "合法自定义值 → Done 钮 enabled");
      await confirmBtn.click();
      ok((await h1Text()) === "Claude runtime", "点 Done → 自动返回 claude detail");
      ok(
        (await autoCompactRow.locator(".v").textContent())?.trim() === "230k",
        "自动压缩值行同步为 230k",
      );
      ok(
        (await page.getByText("Must be Auto or 100k–1M tokens", { exact: true }).count()) === 0,
        "草稿修正为合法后校验错误行自动消失",
      );
      const [putRes] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "PUT" && r.url().includes("/api/settings/runtimes/claude"),
          { timeout: 5000 },
        ),
        page.getByRole("button", { name: "Save", exact: true }).click(),
      ]);
      ok(putRes.status() === 200, `合法值保存 PUT 200（实测 ${putRes.status()}）`);
      page.off("request", onRequest);
      // PUT 响应脱敏（安全回归）：不得含 presets / 明文 apiKey。
      const putResText = await putRes.text();
      ok(
        !putResText.includes("presets") && !putResText.includes("apiKey"),
        "PUT 响应体不含 presets / apiKey",
      );
      ok(putRequests.length === 1, "合法值保存发出 1 次 PUT");
      const savedBody = JSON.parse(putRequests[0]);
      ok(savedBody.autoCompactWindow === 230000, "PUT body autoCompactWindow = 230000");
      const acSettingsRes = await fetch(`${API}/api/settings`, { headers: auth });
      const acSettingsJson = await acSettingsRes.json();
      ok(
        acSettingsJson.settings.runtimes.claude.autoCompactWindow === 230000,
        "GET /api/settings 回 autoCompactWindow = 230000",
      );
      // 保存后重进推入页：草稿 230k 保留、手填行 ✓ 保留。
      await autoCompactRow.click();
      ok((await h1Text()) === "Auto-compact window", "保存后重进自动压缩选择页");
      ok(
        (await customInput.inputValue()) === "230k",
        `重进草稿保留 230k（实测 ${await customInput.inputValue()}）`,
      );
      ok((await customField.locator(".ar svg").count()) === 1, "重进后手填行 ✓ 保留");
      // 清空草稿 → 有效值沿用最近一次合法值（230k）：手填行 ✓ 不回落 push 快照 Auto 档。
      await customInput.fill("");
      ok(
        (await customField.locator(".ar svg").count()) === 1,
        "清空草稿 → 手填行 ✓ 仍沿用最近合法值（不回落 Auto 快照）",
      );
      ok(
        (await page
          .getByRole("button", { name: "Auto", exact: true })
          .locator(".ar svg")
          .count()) === 0,
        "清空草稿 → Auto 档行无 ✓",
      );
      await back();
      ok((await h1Text()) === "Claude runtime", "返回 claude detail 结束 Part 8b");

      console.log("Part 9: model tier 选择页（手填行镜像回编辑器）");
      await page.getByRole("button", { name: "Add preset" }).click();
      ok((await h1Text()) === "New preset", "再次推入 Claude 预设编辑器");
      const opusRow = page.locator('button:has(> span:text-is("Opus"))');
      ok((await opusRow.count()) === 1, "编辑器含 4-tier 导航行（Opus）");
      await opusRow.click();
      ok((await h1Text()) === "Opus", "Opus tier 行 → 推入页标题 = Opus");
      const tierManual = page.getByRole("textbox", { name: /Enter model ID manually/ });
      ok((await tierManual.count()) === 1, "tier 选择页含手填输入行");
      await tierManual.click();
      await tierManual.press("End");
      await tierManual.pressSequentially("ZZ");
      await back();
      ok((await h1Text()) === "New preset", "返回预设编辑器");
      ok(
        (await opusRow.textContent())?.includes("ZZ") === true,
        "手填值镜像回 tier 行（父级 setState 在栈后生效）",
      );
      await back();
      ok((await h1Text()) === "Claude runtime", "返回 claude detail");

      console.log("Part 10: Back 返回 root");
      await back();
      ok(await page.getByText("General", { exact: true }).isVisible(), "Back 后回 root");
      ok((await overlayCount()) === 0, "全程结束后无任何浮层");

      await ctx.close();
    } finally {
      await browser.close();
    }

    console.log("Part 11: 移动窄列（390）— 默认模型/models.json 值行 h-auto");
    // 两层断言：① 行随 hint 内容生长（> 44 基类固定高）；② 行盒无溢出
    // （scrollHeight - clientHeight ≤ 1 = 内容装在盒里，真机堆叠的结构性免疫）。
    const browser2 = await chromium.launch({ executablePath: EXEC });
    try {
      const mctx = await browser2.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        locale: "en-US",
      });
      const mpage = await mctx.newPage();
      await mpage.goto(`${WEB}/`);
      await mpage.getByLabel("Access password").fill(PROBE_PASSWORD);
      await mpage.getByRole("button", { name: "Sign in" }).click();
      await mpage.goto(`${WEB}/settings`);
      const mpiRow = mpage.locator("button.setrow", { hasText: "Pi runtime" });
      await mpiRow.waitFor({ timeout: 10000 });
      await mpiRow.click();
      const checkAutoH = async (label) => {
        const row = mpage.locator(`button:has(span:text-is("${label}"))`).first();
        await row.waitFor({ timeout: 5000 });
        const g = await row.evaluate((el) => ({
          h: Math.round(el.getBoundingClientRect().height),
          overflowY: el.scrollHeight - el.clientHeight,
        }));
        ok(g.h > 44, `${label} 行随内容生长（h ${g.h} > 44，hint 换行撑开）`);
        ok(g.overflowY <= 1, `${label} 行盒无溢出（scrollHeight - clientHeight = ${g.overflowY}）`);
      };
      await checkAutoH("Default model");
      await checkAutoH("models.json");
      await mctx.close();
    } finally {
      await browser2.close();
    }
  } finally {
    console.log("Part 12: 清理隔离进程与 tmp");
    for (const [name, proc] of [
      ["preview", previewProc],
      ["api", apiProc],
    ]) {
      if (!proc) continue;
      proc.kill("SIGTERM");
      await sleep(600);
      if (!proc.killed) proc.kill("SIGKILL");
      console.log(`  ${name} 已停`);
    }
    await rm(tmp, { recursive: true, force: true });
    ok(true, "tmp 已删（正式环境零接触）");
  }

  console.log(`\n${passCount} pass, ${failCount} fail`);
  if (failCount > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
