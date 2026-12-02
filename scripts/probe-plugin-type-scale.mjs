// 插件域字号层次探针（2026-12-02 真机反馈③批A，redesign-v2 §6.25；同日 iOS 26 字阶
// 重建后期待值迁移见 §6.27）。
//
// 覆盖单测验不到的 DOM computed 字号/字重/色（禁截图）：
//   Part 1  /plugins 主页：.psect 段标题 20/600 sentence case（uppercase 退役）、
//           .psect .r 动作链接 15/600 且不被 uppercase 级联；.pcard .r1 行主标题 17/600、
//           .pcard .d2 副行 13、.upd 徽章 11（caption-2）、.quick .q chips 13；
//           .mrow .n 17/600、.c = ink-2、.ar = ink-3；更新链出结果后段标题动作链接 =
//           --c-warning-text。
//   Part 2  /plugins/skill/$ 详情：.dtitle 600、.dmeta 13、.dsect.plain 13/400 保留
//           字面量大小写、toggle 行主标题 15/400 + 副行 13、.cta 主钮 15/600 44h capsule、
//           .rm 危险钮同族 15/600 44h/pill。
//
// 颜色断言一律「页面内解析 CSS 变量 → 与元素 computed color 等值比对」——写死 rgb
// 会随主题/调色板漂移，等于恒真。
//
// 只读探针（全 mock，无数据创建/删除）。密码自读，不打印值。
// 用法：bun scripts/probe-plugin-type-scale.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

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

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

/** 插件域 mock（overview 与 sessions-stream WS 同源，verification.md 铁律）：
 *  1 个 MCP server + 1 个带来源 slug 的已装技能（.upd chip 断言目标）。 */
async function setupPluginMocks(page) {
  const json = (body, status = 200) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["proj1"], candidates: [] })),
  );
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [] }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/mcp$/, (r) =>
    r.fulfill(
      json({
        servers: [{ name: "demo-server", type: "stdio", command: "uvx", args: ["demo"] }],
      }),
    ),
  );
  await page.route(/\/api\/skills\/installed(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        skills: [
          {
            name: "demo-skill",
            path: "/tmp/demo-skill/SKILL.md",
            scope: "global",
            agents: ["claude"],
            description: "Demo skill description line.",
            source: "probe/demo-slug",
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/skills\/preview(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        name: "demo-skill",
        description: "Demo skill description line.",
        source: "/tmp/demo-skill/SKILL.md",
        content: "# Demo skill\n\nProbe fixture body.\n",
      }),
    ),
  );
  await page.route(/\/api\/skills\/sources(?:\?.*)?$/, (r) => r.fulfill(json({ sources: [] })));
  // 更新检测走任务链：POST 秒回 taskId → SSE 终态帧（updates 随帧带回）。
  // 详情页 .cta 只在 hasUpdate=true 时渲染（showUpdateCta），故 SSE 帧必须带一条命中项。
  await page.route(/\/api\/skills\/updates(?:\?.*)?$/, (r) =>
    r.fulfill(json({ taskId: "probe-check", status: "running" })),
  );
  await page.route(/\/api\/skills\/task\/probe-check\/events$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify({
        taskId: "probe-check",
        status: "done",
        kind: "check",
        updates: [{ name: "demo-skill", hasUpdate: true, manageable: true }],
      })}\n\n`,
    }),
  );
  await page.route(/\/api\/mcp\/search(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        servers: [{ name: "demo-market-server", type: "stdio", command: "uvx", args: ["mkt"] }],
      }),
    ),
  );
  await page.route(/\/api\/skills\/search(?:\?.*)?$/, (r) => r.fulfill(json({ skills: [] })));
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupPluginMocks(page);
  await login(page);

  console.log("Part 1: /plugins 主页字号层次");
  await page.goto(`${ORIGIN}/plugins`);
  // 技能卡（demo-skill）是 .psect/.r1/.d2/.upd 断言的目标；MCP 卡先到，不能只等任意 .pcard。
  await page
    .locator(".pcard", { hasText: "demo-skill" })
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });

  const home = await page.evaluate(() => {
    const cs = (el) => (el ? getComputedStyle(el) : null);
    // CSS 变量解析成 rgb（Playwright 默认 light：ink-3 = #c7c7cc，硬编码深色值会恒真）。
    const varColor = (name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    const sect = [...document.querySelectorAll(".psect")].find((s) =>
      s.textContent.includes("MCP 服务器"),
    );
    const card = [...document.querySelectorAll(".pcard")].find((c) =>
      c.textContent.includes("demo-skill"),
    );
    return {
      sect: cs(sect),
      sectText: sect?.textContent?.trim() ?? null,
      sectAction: cs(sect?.querySelector(".r")),
      r1: cs(card?.querySelector(".r1")),
      d2: cs(card?.querySelector(".d2")),
      upd: cs(card?.querySelector(".upd")),
      quick: cs(document.querySelector(".quick .q")),
      ink2: varColor("--ink-2"),
      ink3: varColor("--ink-3"),
      primary: varColor("--c-primary"),
      warningText: varColor("--c-warning-text"),
    };
  });

  ok(
    home.sect && home.sect.fontSize === "20px" && home.sect.fontWeight === "600",
    `段标题 20/600（got ${home.sect?.fontSize}/${home.sect?.fontWeight}）`,
  );
  ok(
    home.sect?.textTransform === "none",
    `段标题 sentence case（2026-12-02 字阶重建，uppercase 退役；got ${home.sect?.textTransform}）`,
  );
  ok(
    home.sectAction?.fontSize === "15px" && home.sectAction?.fontWeight === "600",
    `段标题动作链接 15/600（got ${home.sectAction?.fontSize}/${home.sectAction?.fontWeight}）`,
  );
  ok(
    home.sectAction?.textTransform === "none",
    `动作链接不被 uppercase 级联（got ${home.sectAction?.textTransform}）`,
  );
  ok(
    home.r1?.fontSize === "17px" && home.r1?.fontWeight === "600",
    `行主标题 17/600（iOS 26 body 档；got ${home.r1?.fontSize}/${home.r1?.fontWeight}）`,
  );
  ok(home.d2?.fontSize === "13px", `副行 13（got ${home.d2?.fontSize}）`);
  ok(home.upd?.fontSize === "11px", `徽章 caption-2 11（got ${home.upd?.fontSize}）`);
  ok(home.quick?.fontSize === "13px", `市场 chips 13（got ${home.quick?.fontSize}）`);

  // 搜索融合行（.mrow）只在 query ≥2 字符的市场命中时渲染——输入触发后断 .n/.c/.ar。
  // 移动档搜索行默认收起（.obtn.srch 展开 → CollapsibleSearchRow / .app-search）。
  await page.locator(".obtn.srch").click();
  await page.locator(".app-search input").fill("demo");
  await page.locator(".mrow").first().waitFor({ state: "visible", timeout: 10_000 });
  const mrow = await page.evaluate(() => {
    const cs = (el) => (el ? getComputedStyle(el) : null);
    // CSS 变量按当前主题解析成 rgb，与元素 computed color 直接等值比对
    //（硬编码 rgb 会随主题/调色板漂移，等于恒真断言）。
    const varColor = (name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    return {
      n: cs(document.querySelector(".mrow .n")),
      c: cs(document.querySelector(".mrow .c")),
      ar: cs(document.querySelector(".mrow .ar")),
      ink2: varColor("--ink-2"),
      ink3: varColor("--ink-3"),
    };
  });
  ok(
    mrow.n?.fontSize === "17px" && mrow.n?.fontWeight === "600",
    `融合行主标题 17/600（got ${mrow.n?.fontSize}/${mrow.n?.fontWeight}）`,
  );
  ok(
    mrow.c?.fontSize === "13px" && mrow.c?.color === mrow.ink2,
    `融合行副标签 13 = ink-2（got ${mrow.c?.fontSize}/${mrow.c?.color} vs ${mrow.ink2}）`,
  );
  ok(
    mrow.ar?.fontSize === "13px" && mrow.ar?.color === mrow.ink3,
    `融合行 chevron 13 = ink-3（got ${mrow.ar?.fontSize}/${mrow.ar?.color} vs ${mrow.ink3}）`,
  );

  // 更新链（本批唯一颜色改动）：点「检查更新」→ POST taskId + SSE 终态帧（mock 见上）→
  // 技能组动作链接变「n 个更新」并带 warning 文本色。用 role 定位（不拿被断言的 class 当
  // 选择器——class 一改会先超时而非给出明确断言，review P3-7）。
  await page.getByRole("button", { name: "检查更新" }).click();
  const warnBtn = page.getByRole("button", { name: /个更新/ }).first();
  await warnBtn.waitFor({ state: "visible", timeout: 10_000 });
  const warn = await warnBtn.evaluate((el) => {
    const varColor = (name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    return {
      color: getComputedStyle(el).color,
      warningText: varColor("--c-warning-text"),
      primary: varColor("--c-primary"),
      hasWarningClass: el.classList.contains("text-warning-text"),
    };
  });
  ok(
    warn.color === warn.warningText && warn.color !== warn.primary && warn.hasWarningClass,
    `有更新时组头动作链接 = warning 文本色（got ${warn.color} vs ${warn.warningText}，class ${warn.hasWarningClass}）`,
  );

  console.log("Part 2: 技能详情页字号层次");
  await page.locator(".pcard", { hasText: "demo-skill" }).first().click();
  await page.waitForURL(/plugins\/skill/, { timeout: 10_000 });
  try {
    await page.locator(".dsect").first().waitFor({ state: "visible", timeout: 10_000 });
  } catch (err) {
    const dump = await page.evaluate(() => ({
      url: location.href,
      dsectCount: document.querySelectorAll(".dsect").length,
      text: document.body.innerText.slice(0, 400),
    }));
    console.error("[debug] 详情页现场:", JSON.stringify(dump));
    throw err;
  }

  const detail = await page.evaluate(() => {
    const cs = (el) => (el ? getComputedStyle(el) : null);
    const toggle = document.querySelector('[role="switch"]');
    return {
      dtitle: cs(document.querySelector(".dtitle")),
      dmeta: cs(document.querySelector(".dmeta")),
      dsect: cs(document.querySelector(".dsect")),
      toggleLabel: cs(toggle?.querySelector(".text-subhead")),
      toggleNote: cs(toggle?.querySelector(".text-footnote")),
      cta: cs(document.querySelector(".cta")),
      rm: cs(document.querySelector(".rm")),
    };
  });

  ok(detail.dtitle?.fontWeight === "600", `dtitle 字重 600（got ${detail.dtitle?.fontWeight}）`);
  ok(detail.dmeta?.fontSize === "13px", `dmeta 13（got ${detail.dmeta?.fontSize}）`);
  // 技能详情首个 .dsect = "SKILL.md"（字面量文件名）——13/400 但不 uppercase（review P2-1）。
  ok(
    detail.dsect?.fontSize === "13px" &&
      detail.dsect?.fontWeight === "400" &&
      detail.dsect?.textTransform === "none",
    `SKILL.md 组头 13/400 保字面量（got ${detail.dsect?.fontSize}/${detail.dsect?.fontWeight}/${detail.dsect?.textTransform}）`,
  );
  ok(
    detail.toggleLabel?.fontSize === "15px" && detail.toggleLabel?.fontWeight === "400",
    `toggle 行主标题 15/400（got ${detail.toggleLabel?.fontSize}/${detail.toggleLabel?.fontWeight}）`,
  );
  ok(
    detail.toggleNote?.fontSize === "13px",
    `toggle 行副标题 13（got ${detail.toggleNote?.fontSize}）`,
  );
  ok(
    detail.cta?.fontSize === "15px" && detail.cta?.fontWeight === "600",
    `主钮 15/600（got ${detail.cta?.fontSize}/${detail.cta?.fontWeight}）`,
  );
  ok(
    (detail.cta?.height ?? "").startsWith("44") && detail.cta?.borderRadius === "999px",
    `主钮 capsule 44h/pill（got ${detail.cta?.height}/${detail.cta?.borderRadius}）`,
  );
  ok(
    detail.rm?.fontSize === "15px" &&
      detail.rm?.fontWeight === "600" &&
      (detail.rm?.height ?? "").startsWith("44") &&
      detail.rm?.borderRadius === "999px",
    `危险钮 15/600 44h capsule 同族（got ${detail.rm?.fontSize}/${detail.rm?.fontWeight}/${detail.rm?.height}/${detail.rm?.borderRadius}）`,
  );

  const pass = failCount === 0;
  console.log(`\n${pass ? "ALL PASS" : "FAIL"}（${passCount}/${passCount + failCount}）`);
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
