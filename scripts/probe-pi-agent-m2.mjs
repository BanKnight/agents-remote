// probe-pi-agent-m2.mjs — 项目级 pi provider M2（配置目录 + 斜杠命令）浏览器探针。
//
// 覆盖：模型 / thinking 选择器的「目录驱动显隐 + 当前值回读（pi_state）+ 切换闭环
// （仅目录 ≥2 时，set_model → refreshState → 按钮文案更新；本机未登录 pi 即跳过）」、
// slash 弹层（get_commands 目录 → 前缀过滤 → 点项回填 `/name` 不发送）、批次1 的
// pi_session_stats / pi_queue 帧与对应 UI（上下文占用胶囊、队列条）、页面无
// console error、piSessionFile 惰性落盘语义（首条消息前不暴露）、清理。
//
// 环境自适应：catalogs 由探针自己的 WS 订阅先取第一手帧（pi_models / pi_thinking_levels /
// pi_commands / pi_state），DOM 断言按帧内容分流——不把「本机未登录」写死成预期；
// 当前模型真值取 pi_state.state.model（不从按钮文案反推）。
// 不触发 LLM：slash 项只回填不发送；仅当选中项是 extension 源命令时按 Enter 实发
// （RPC 下 extension 命令走 notify / 阻塞式延伸 UI，不调用模型——用于验证 M2 的
// 两条反馈横幅：notify 通知 / 阻塞扩展请求可取消）。
// 密码自读不打印；只删本探针创建的项目/会话（`_pi-m2-probe-` 前缀）。
// 用法：bun scripts/probe-pi-agent-m2.mjs
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { readAppPassword, readDeployConfig } from "./lib/deploy-config.mjs";

const API = process.env.API_ORIGIN ?? "http://127.0.0.1:43011";
const WEB = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const WS = API.replace(/^http/, "ws");
const MARKER = "_pi-m2-probe-";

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

/** 打开探针自己的 WS 订阅，收集目录帧（pi 端目录在 open 后由服务端 replaySnapshot 补齐）。 */
function captureCatalogs(forProject) {
  const catalogs = {
    models: null,
    levels: null,
    commands: null,
    state: null,
    stats: null,
    queue: null,
  };
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${WS}/api/projects/${encodeURIComponent(forProject)}/agent-sessions/${encodeURIComponent(sessionId)}/pi-agent-stream?token=${encodeURIComponent(token)}`,
    );
    let graceTimer = null;
    const finish = () => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      ws.close();
      resolve(catalogs);
    };
    const timer = setTimeout(finish, 12_000);
    ws.onerror = (err) => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      reject(err);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      for (const line of ev.data.split("\n")) {
        if (!line.trim()) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          continue;
        }
        // 帧顶层带 seq/type：目录帧数据可能与 REST 响应同形（data 包裹两种形态都认）。
        const body = frame.data ?? frame;
        if (frame.type === "pi_state" && body.state) catalogs.state = body.state;
        if (frame.type === "pi_models" && Array.isArray(body.models)) catalogs.models = body.models;
        if (frame.type === "pi_thinking_levels" && Array.isArray(body.levels)) {
          catalogs.levels = { levels: body.levels, current: body.current };
        }
        if (frame.type === "pi_commands" && Array.isArray(body.commands)) {
          catalogs.commands = body.commands;
        }
        // 批次1：stats 是上下文占用/费用 UI 的真值源；queue 是队列条的真值源。
        // stats 由 stream() 里的 refreshStats 异步补齐，可能比目录帧晚一拍——收齐目录后
        // 不立即 resolve，留 grace 等它（未登录 pi 也不影响 get_session_stats）。
        if (frame.type === "pi_session_stats" && body.stats) catalogs.stats = body.stats;
        if (frame.type === "pi_queue") {
          catalogs.queue = { steering: body.steering ?? [], followUp: body.followUp ?? [] };
        }
        if (catalogs.models && catalogs.levels && catalogs.commands && catalogs.state) {
          if (catalogs.stats && catalogs.queue) {
            finish();
          } else if (!graceTimer) {
            graceTimer = setTimeout(finish, 2_000);
          }
        }
      }
    };
  });
}

try {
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
      body: JSON.stringify({ provider: "pi", displayName: "PI-M2-PROBE" }),
    })
  ).json();
  sessionId = created.session.id;
  check("脚本创建 pi 会话", typeof sessionId === "string", String(sessionId));

  // 1) 目录第一手帧（与 DOM 断言同源）
  const catalogs = await captureCatalogs(projectName);
  check("收到 pi_models 帧", Array.isArray(catalogs.models), `count=${catalogs.models?.length}`);
  check("收到 pi_thinking_levels 帧", Boolean(catalogs.levels), JSON.stringify(catalogs.levels));
  check(
    "收到 pi_commands 帧",
    Array.isArray(catalogs.commands),
    `count=${catalogs.commands?.length}`,
  );
  check(
    "收到 pi_state 帧（当前模型/thinking 的回读源）",
    Boolean(catalogs.state),
    JSON.stringify(catalogs.state?.model ?? null),
  );
  // 批次1 面：stats（上下文占用/费用）与 queue（队列快照）必须由服务端补齐。
  check(
    "收到 pi_session_stats 帧（上下文占用真值源）",
    Boolean(catalogs.stats),
    JSON.stringify(catalogs.stats?.contextUsage ?? null),
  );
  // contextUsage 在未配置模型时可能缺席（pi 不估算）；在场则窗口必须为正（分母有效）。
  check(
    "pi_session_stats 的 contextUsage 若在场则 contextWindow > 0",
    catalogs.stats?.contextUsage ? (catalogs.stats.contextUsage.contextWindow ?? 0) > 0 : true,
    JSON.stringify(catalogs.stats?.contextUsage ?? null),
  );
  check(
    "收到 pi_queue 帧（队列快照真值源）",
    Boolean(catalogs.queue),
    JSON.stringify(catalogs.queue),
  );
  const models = catalogs.models ?? [];
  const levels = catalogs.levels?.levels ?? [];
  const commands = catalogs.commands ?? [];
  const currentModel = catalogs.state?.model;
  const currentProvider =
    typeof currentModel?.provider === "string" ? currentModel.provider : undefined;
  const currentModelId = typeof currentModel?.id === "string" ? currentModel.id : undefined;

  // 2) 浏览器：直接进 detail（创建流程已由 M1 探针覆盖）
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: "zh-CN" });
  await context.addCookies([
    { name: "agents_remote_token", value: encodeURIComponent(token), url: WEB },
  ]);
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await page.goto(
    `${WEB}/projects/${encodeURIComponent(projectName)}/session/${encodeURIComponent(sessionId)}`,
  );
  const input = page.getByPlaceholder("向 pi 提问...");
  await input.waitFor({ timeout: 20_000 });
  check("Pi composer 在场", await input.isVisible());

  // 2b) 批次1 UI：上下文占用胶囊由 pi_session_stats 驱动；队列条由 pi_queue 驱动。
  const usagePill = page.locator("button", { has: page.locator(".ipill.usage") }).first();
  check("上下文占用胶囊在场（composer 底栏）", (await usagePill.count()) > 0);
  const hasContextWindow = (catalogs.stats?.contextUsage?.contextWindow ?? 0) > 0;
  const pctShown =
    hasContextWindow &&
    (await page
      .waitForFunction(
        () => {
          const el = document.querySelector(".ipill.usage");
          // 胶囊尾部带展开箭头（`0%▾`），只认前缀百分比。
          return el ? /^\d+%/.test((el.textContent ?? "").trim()) : false;
        },
        undefined,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false));
  const pillText = (
    (await page
      .locator(".ipill.usage")
      .first()
      .textContent()
      .catch(() => "")) ?? ""
  ).trim();
  check(
    "胶囊文本与 contextWindow 真值一致（有分母显示百分比，无分母留空）",
    hasContextWindow ? pctShown : pillText === "",
    `contextWindow=${catalogs.stats?.contextUsage?.contextWindow ?? "none"} text=${JSON.stringify(pillText)}`,
  );
  const queueLen =
    (catalogs.queue?.steering?.length ?? 0) + (catalogs.queue?.followUp?.length ?? 0);
  const queueStripCount = await page.locator("[data-pi-queue]").count();
  check(
    "队列条与 pi_queue 快照一致（有队列才出现）",
    queueLen > 0 === queueStripCount > 0,
    `queue=${queueLen} strip=${queueStripCount}`,
  );

  // 2c) usage 弹层：i18n 占位符必须真实插值（P0 回归锁——单花括号会让 `${cost}` /
  // `第 {attempt} 次` 原样上屏，typecheck 看不出来）。
  await usagePill.first().dispatchEvent("click");
  const usagePop = page.locator(".u-pop").first();
  const popOpen = await usagePop
    .waitFor({ timeout: 8_000 })
    .then(() => true)
    .catch(() => false);
  check("usage 弹层可打开", popOpen);
  if (popOpen) {
    const popText = ((await usagePop.textContent()) ?? "").trim();
    check(
      "usage 弹层无未插值占位符（无 {name} / ${name} 字面量）",
      !/\{[A-Za-z0-9_]+\}/.test(popText) && !popText.includes("${"),
      popText.slice(0, 160),
    );
    await page.keyboard.press("Escape");
    await usagePop.waitFor({ state: "detached", timeout: 8_000 }).catch(() => {});
  }

  // 3) 选择器：目录驱动显隐 + 当前值（诚实降级断言；当前模型真值来自 pi_state）
  const modelPill = page.locator('button[aria-label="模型"]');
  const thinkingPill = page.locator('button[aria-label="推理深度"]');
  if (models.length > 0) {
    await modelPill.first().waitFor({ timeout: 8_000 });
    check("模型目录非空 → 模型选择器在场", (await modelPill.count()) > 0);
    // 与 pi_state.state.model.name 比对（不从按钮文案反推目录项——回退 label 或只剩
    // 省略号都能骗过「非空」断言，frontend-notes §29「探针也是软件」）。
    const expectedName = typeof currentModel?.name === "string" ? currentModel.name : null;
    const pillText = ((await modelPill.first().textContent()) ?? "").trim();
    check(
      "模型选择器展示当前模型名",
      expectedName !== null && pillText.includes(expectedName),
      `${JSON.stringify(pillText)} vs ${JSON.stringify(expectedName)}`,
    );
  } else {
    // 本机未登录 pi：目录为空必须不渲染（不伪造能力）。
    check("模型目录为空 → 模型选择器隐藏", (await modelPill.count()) === 0);
  }
  // 与 codex effort 同口径：目录非空即渲染（单档也展示当前档）；空目录才隐藏。
  if (levels.length > 0) {
    await thinkingPill.first().waitFor({ timeout: 8_000 });
    const levelText = ((await thinkingPill.first().textContent()) ?? "").trim();
    check("thinking 目录非空 → 思考选择器在场", (await thinkingPill.count()) > 0, levelText);
    check(
      "思考选择器展示当前档位",
      levels.some((level) => levelText.includes(level)),
      `${JSON.stringify(levelText)} vs ${JSON.stringify(levels)}`,
    );
  } else {
    check("thinking 目录为空 → 思考选择器隐藏", (await thinkingPill.count()) === 0);
  }

  // 3b) 模型切换闭环（仅当目录 ≥2 时；set_model → 服务端 refreshState → 按钮文案变）
  if (models.length >= 2) {
    // 当前下标取 pi_state 真值（provider+id 匹配）；定位失败 = M2 回读面坏了，直接 fail。
    const currentIndex = models.findIndex(
      (m) => m.provider === currentProvider && m.id === currentModelId,
    );
    check(
      "pi_state 当前模型可定位到目录项（切换闭环前置）",
      currentIndex >= 0,
      `${currentProvider}/${currentModelId}`,
    );
    const currentText = ((await modelPill.first().textContent()) ?? "").trim();
    await modelPill.first().dispatchEvent("click");
    // glisse 菜单契约：卡片 `.lg-menu-card[data-phase]`，行 = `<button role="menuitem"
    // class="lg-menu-item">`（`div[role=menuitem]` 是 Radix 时代的选择器，已过期）。
    const card = page.locator(".lg-menu-card[data-phase='open']").first();
    await card.waitFor({ timeout: 8_000 });
    const rows = card.locator("[role='menuitem']");
    const rowCount = await rows.count();
    check("模型菜单项数 = 目录数", rowCount === models.length, `${rowCount} vs ${models.length}`);
    // 目标 = 目录里第一个非当前项（不靠按钮文案反查；菜单行序与目录 map 序一致）。
    // 期望文案直接用目录真值 name（不解析菜单行 DOM——行内含 label+provider/id 副行，
    // 整行 textContent 粘连，拿它做包含断言必错）。
    const targetIndex = models.findIndex((_, i) => i !== currentIndex);
    const targetModel = models[targetIndex];
    const targetLabel = targetModel?.name ?? "";
    const target = rows.nth(targetIndex);
    check(
      "切换目标 ≠ 当前模型",
      targetIndex >= 0 && targetLabel.length > 0 && !currentText.includes(targetLabel),
      `${JSON.stringify(targetLabel)} vs ${JSON.stringify(currentText)}`,
    );
    await target.dispatchEvent("click");
    const updated = await page
      .waitForFunction(
        (label) =>
          (document.querySelector('button[aria-label="模型"]')?.textContent ?? "").includes(label),
        targetLabel,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("切模型后按钮文案更新（set_model 生效）", updated, targetLabel);
  }

  // 4) slash 弹层：`/` 触发 → 前缀过滤 → 点项回填（不发送）
  if (commands.length > 0) {
    await input.click();
    await input.fill("/");
    const listbox = page.locator('[role="listbox"]');
    await listbox.first().waitFor({ timeout: 8_000 });
    const optionCount = await page.locator('[role="listbox"] [role="option"]').count();
    check("输入 / 后弹出命令列表", optionCount > 0, `options=${optionCount}`);
    check(
      "命令列表条数不超过目录条数",
      optionCount <= commands.length,
      `${optionCount} <= ${commands.length}`,
    );

    // 选一个目录里的命令，按全名过滤（前缀最大化，减少同前缀多条干扰）；命中项按
    // 「首字段 = 命令名」精确判定——hasText 子串匹配会把 `skill:foo` 误中 `skill:foobar`。
    const pick = commands[0];
    await input.fill(`/${pick.name}`);
    await page
      .locator('[role="listbox"]')
      .first()
      .waitFor({ timeout: 8_000 })
      .catch(() => {});
    const filteredOptions = page.locator('[role="listbox"] [role="option"]');
    const filteredCount = await filteredOptions.count();
    check(
      "全名前缀过滤后仍命中目标命令",
      filteredCount > 0,
      `filter="/${pick.name}" options=${filteredCount}`,
    );
    let target = null;
    for (let i = 0; i < filteredCount; i += 1) {
      const row = filteredOptions.nth(i);
      if (await rowLabelMatches(row, pick.name)) {
        target = row;
        break;
      }
    }
    check("目标命令行精确可定位", target !== null, JSON.stringify(pick.name));
    await (target ?? filteredOptions.first()).dispatchEvent("click");
    const value = await input.inputValue();
    // assistant-ui 应用指令时会在项后补一个分隔空格（`/name `）；trim 后精确比对命令名。
    check(
      "点命令项回填到 composer（不发送）",
      value.trim() === `/${pick.name}`,
      JSON.stringify(value),
    );
    check("回填后弹层关闭", (await page.locator('[role="listbox"]').count()) === 0);

    // 4b) extension 源的反馈面（design review P1：extension 命令在 RPC 下只可能走
    // notify（如 `/llama`）或阻塞式延伸 UI——两条横幅至少必须有一条出场，不允许
    // 「点了没任何回声」。发送后若出现阻塞请求横幅，点取消回 extension_ui_response。
    if (pick.source === "extension") {
      await input.press("Enter");
      // 反馈面两条路（M3 起阻塞请求是 glisse Dialog，不再是横幅）：
      //   notify → `[data-pi-notice]` 横幅；select/confirm/input/editor → `dialog.lg-dialog[open]`。
      // `[role=status]` 会命中全局连接状态条（「已连接·N/M 实例运行中」）让断言假绿，
      // 所以只认契约锚点。
      const noticeBar = page.locator("[data-pi-notice]").first();
      const uiDialog = page.locator("dialog.lg-dialog[open]").first();
      await Promise.race([
        noticeBar.waitFor({ timeout: 12_000 }).catch(() => {}),
        uiDialog.waitFor({ timeout: 12_000 }).catch(() => {}),
      ]);
      const noticeCount = await page.locator("[data-pi-notice]").count();
      const dialogCount = await page.locator("dialog.lg-dialog[open]").count();
      const feedbackText =
        noticeCount > 0
          ? ((await noticeBar.textContent()) ?? "").trim()
          : dialogCount > 0
            ? ((await uiDialog.textContent()) ?? "").trim()
            : "";
      check(
        "extension 命令执行有反馈（notify 横幅或阻塞请求对话框）",
        (noticeCount > 0 || dialogCount > 0) && feedbackText.length > 0,
        feedbackText,
      );
      if (dialogCount > 0) {
        await uiDialog.getByRole("button", { name: "取消" }).click();
        // glisse Dialog 关闭只移除 `open` 属性、元素常驻（frontend-notes §45）。
        const cancelled = await page
          .waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"), undefined, {
            timeout: 10_000,
          })
          .then(() => true)
          .catch(() => false);
        check("阻塞请求对话框可取消（respond_ui cancelled）", cancelled);
      }
    }
  } else {
    check(
      "命令目录为空 → 不渲染 slash 弹层",
      (await page.locator('[role="listbox"]').count()) === 0,
    );
  }

  // 5) Console 噪声（排除鉴权 401 重试类已知项）
  const fatal = consoleErrors.filter((e) => !/401|UNAUTHENTICATED/.test(e));
  check("页面无 console error", fatal.length === 0, fatal.slice(0, 3).join(" | "));

  // 6) 落盘可见性（pi 会话文件由 pi 自己维护；M2 的模型/thinking 持久化单源在 JSONL）
  const detail = await (
    await fetch(
      `${API}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}`,
      { headers: auth },
    )
  ).json();
  // pi 的会话文件是**惰性落盘**：首条消息前 get_state 报的 sessionFile 只是计划路径，
  // 磁盘上并没有文件；M4 已改为只持久化真实存在的文件（否则下次 spawn 走
  // `--session <不存在路径>` 会静默换新 session id）。本探针全程不发 prompt → detail
  // 应回读为 null；模型/thinking 的持久化在文件真实生成后由 pi 自己维护。
  const piSessionFile = detail.session?.piSessionFile;
  check(
    "首条消息前 detail 不暴露 piSessionFile（惰性落盘，计划路径不落盘）",
    piSessionFile === null || piSessionFile === undefined,
    JSON.stringify(piSessionFile ?? null),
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

/** 弹层项内按「label span 全等」精确定位目标命令：整行 textContent 把 label 与描述
 *  粘连（"llama"+描述无分隔），子串/前缀判定都会被同前缀命令骗过；label span 是纯
 *  `item.label`。label 可能是 `/name`（formatter 侧）或 `name`（adapter 侧），两种都认。 */
async function rowLabelMatches(row, name) {
  const spans = row.locator("span");
  const count = await spans.count();
  for (let i = 0; i < count; i += 1) {
    const text = ((await spans.nth(i).textContent()) ?? "").trim();
    if (text === name || text === `/${name}`) return true;
  }
  return false;
}
