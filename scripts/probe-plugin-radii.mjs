// 插件域圆角半径探针（2026-12-02 真机反馈③批B，redesign-v2 §6.26）。
//
// 覆盖单测验不到的 DOM computed border-radius（禁截图），标尺 = docs/design/tokens.json
// radius：card 16 / input 12 / pill 999 / segmented 10 / segmentedThumb 8 / menu 14。
//   Part 1  /plugins 主页：.pcard 16、.pcard .upd pill、.quick .q pill、搜索融合行 .mrow 16
//   Part 2  /plugins/sources：.scard 16、.scard .tag pill、.addsrc 16
//   Part 3  /plugins/skill/$ 详情：.cfg 16、.dchip pill、.cta 22、.rm 22
//   Part 4  /plugins/mcp/$ 详情：.scope 16（注入范围卡）
//
// 只读探针（全 mock，无数据创建/删除）。密码自读，不打印值。
// 用法：bun scripts/probe-plugin-radii.mjs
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
 *  1 个 MCP server + 1 个带来源 slug 的已装技能（详情页/主页卡断言目标）。 */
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
  // 更新检测任务链：POST 秒回 taskId → SSE 终态帧（.cta/.dchip 仅 hasUpdate=true 渲染）。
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
  // 搜索融合行（.mrow）只在市场命中时渲染——给一条 MCP 市场结果（query=demo）。
  await page.route(/\/api\/mcp\/search(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        // registryName 必填：市场行的来源 chip 走 mcpMarketSource(registryName)（.indexOf，
        // 2026-12-11 加来源 chip 后缺它整页渲染报错、.mrow 不出现）。
        servers: [
          {
            name: "demo-market-server",
            registryName: "io.github.probe/demo-market-server",
            type: "stdio",
            command: "uvx",
            args: ["mkt"],
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/skills\/search(?:\?.*)?$/, (r) => r.fulfill(json({ skills: [] })));
}

const radiusOf = async (locator, prop = "borderRadius") =>
  locator.evaluate((el, key) => (el ? getComputedStyle(el)[key] : null), prop);

/** 分组列表行圆角语义（2026-12-04 全站统一）：行自身不再整卡圆角，所在 .sgroup 持
 * card 档圆角，行只承担组首（上两角）/组末（下两角），中间行为 0。单行组两条件同时命中
 * → 四角均为 card。 */
const rowSemantics = async (locator, label) => {
  const r = await locator.evaluate((el) => {
    const group = el.closest(".sgroup");
    const s = getComputedStyle(el);
    const corner = (key) => parseFloat(s[key]);
    return {
      inGroup: Boolean(group),
      groupRadius: group ? getComputedStyle(group).borderRadius : null,
      first: group ? group.firstElementChild === el : false,
      last: group ? group.lastElementChild === el : false,
      tl: corner("borderTopLeftRadius"),
      tr: corner("borderTopRightRadius"),
      bl: corner("borderBottomLeftRadius"),
      br: corner("borderBottomRightRadius"),
    };
  });
  ok(
    r.inGroup && r.groupRadius === "20px",
    `${label}：所在 .sgroup radius 20（got ${r.groupRadius}）`,
  );
  const topOk = r.first ? r.tl === 20 && r.tr === 20 : r.tl === 0 && r.tr === 0;
  const bottomOk = r.last ? r.bl === 20 && r.br === 20 : r.bl === 0 && r.br === 0;
  ok(
    topOk && bottomOk,
    `${label}：行角随组首尾（first=${r.first} last=${r.last}；${r.tl}/${r.tr}/${r.bl}/${r.br}）`,
  );
};

const PILL = "999px";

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

  console.log("Part 1: /plugins 主页圆角");
  await page.goto(`${ORIGIN}/plugins`);
  const card = page.locator(".pcard", { hasText: "demo-skill" }).first();
  await card.waitFor({ state: "visible", timeout: 10_000 });
  await rowSemantics(card, "技能行");

  const upd = card.locator(".upd").first();
  // .upd 只在 hasUpdate 渲染——先触发更新链（home 手动检测入口）。
  await page.getByRole("button", { name: "检查更新" }).click();
  await upd.waitFor({ state: "visible", timeout: 10_000 });
  const updR = await radiusOf(upd);
  ok(updR === PILL, `更新徽章 pill（got ${updR}）`);

  const quickR = await radiusOf(page.locator(".quick .q").first());
  ok(quickR === PILL, `市场 chips pill（got ${quickR}）`);

  await page.locator(".obtn.srch").click();
  await page.locator(".app-search input").fill("demo");
  const mrow = page.locator(".mrow").first();
  await mrow.waitFor({ state: "visible", timeout: 10_000 });
  await rowSemantics(mrow, "搜索融合行");

  console.log("Part 2: /plugins/sources 圆角");
  await page.goto(`${ORIGIN}/plugins/sources`);
  const scard = page.locator(".scard").first();
  await scard.waitFor({ state: "visible", timeout: 10_000 });
  await rowSemantics(scard, "来源行");
  const tagR = await radiusOf(scard.locator(".tag").first());
  ok(tagR === PILL, `源卡徽章 pill（got ${tagR}）`);
  const addsrcR = await radiusOf(page.locator(".addsrc").first());
  ok(addsrcR === "20px", `添加源虚线卡 radius 20（card 档）（got ${addsrcR}）`);

  console.log("Part 3: 技能详情圆角");
  // 卡片点入（直达 URL 依赖路由 param 解析，点入 = 真实用户路径且探针已在 type-scale 验证过）。
  await page.goto(`${ORIGIN}/plugins`);
  await page.locator(".pcard", { hasText: "demo-skill" }).first().click();
  await page.waitForURL(/plugins\/skill/, { timeout: 10_000 });
  const cta = page.locator(".cta").first();
  await cta.waitFor({ state: "visible", timeout: 10_000 });
  const ctaR = await radiusOf(cta);
  ok(ctaR === PILL, `主钮 capsule pill（got ${ctaR}）`);
  const dchipR = await radiusOf(page.locator(".dchip").first());
  ok(dchipR === PILL, `详情徽章 pill（got ${dchipR}）`);
  const rmR = await radiusOf(page.locator(".rm").first());
  ok(rmR === PILL, `危险钮 capsule pill（got ${rmR}）`);

  console.log("Part 4: MCP 详情注入范围卡");
  await page.goto(`${ORIGIN}/plugins`);
  await page.locator(".pcard", { hasText: "demo-server" }).first().click();
  await page.waitForURL(/plugins\/mcp/, { timeout: 10_000 });
  const cfg = page.locator(".cfg").first();
  await cfg.waitFor({ state: "visible", timeout: 10_000 });
  const cfgR = await radiusOf(cfg);
  ok(cfgR === "20px", `MCP 配置卡 radius 20（card 档）（got ${cfgR}）`);
  const scope = page.locator(".scope").first();
  await scope.waitFor({ state: "visible", timeout: 10_000 });
  const scopeR = await radiusOf(scope);
  ok(scopeR === "20px", `注入范围卡 radius 20（card 档）（got ${scopeR}）`);

  const pass = failCount === 0;
  console.log(`\n${pass ? "ALL PASS" : "FAIL"}（${passCount}/${passCount + failCount}）`);
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
