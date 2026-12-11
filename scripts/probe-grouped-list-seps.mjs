// 分组列表分隔线探针（2026-12-04 全站统一，iOS grouped list 惯例）。
//
// 规则（用户拍板）：分隔线只走内容区——行首图标列不参与分隔，右端不贴卡缘：
//   有图标行 ::before left = 16（行内边距）+ 29（sicon）+ 12（间距）= 57px；
//   无图标行更长 = 16px；右端止于内容尾缘（= 卡内距，2026-12-05 用户反馈）。
// 覆盖三处消费面：设置 sgroup / 项目页两张卡（活动行 24、项目行 40）/ 插件 sgroup 行。
//
// 只读探针（全 mock，无数据创建/删除）。密码自读，不打印值。
// 用法：bun scripts/probe-grouped-list-seps.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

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

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(800);
}

const CANDIDATES = [
  {
    sessionId: "s-aaa",
    projectName: "proj1",
    displayName: "AAA-running",
    status: "running",
    provider: "claude",
    type: "agent",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:10:00.000Z",
  },
  {
    sessionId: "s-bbb",
    projectName: "proj2",
    displayName: "BBB-running",
    status: "running",
    provider: "claude",
    type: "agent",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:05:00.000Z",
  },
];

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["proj1", "proj2"], candidates: CANDIDATES })),
  );
  // WS 帧与 REST 同源（verification.md 铁律）：壳帧整体覆盖 overview 缓存。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/mcp$/, (r) =>
    r.fulfill(
      json({ servers: [{ name: "demo-server", type: "stdio", command: "uvx", args: [] }] }),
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
            description: "Demo skill.",
            source: "probe/demo-slug",
          },
          {
            name: "demo-skill-2",
            path: "/tmp/demo-skill-2/SKILL.md",
            scope: "global",
            agents: ["claude"],
            description: "Demo skill 2.",
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/skills\/sources(?:\?.*)?$/, (r) => r.fulfill(json({ sources: [] })));
  await page.route(/\/api\/skills\/updates(?:\?.*)?$/, (r) => r.fulfill(json({ updates: [] })));
  // 市场条目形状（McpMarketEntry，2026-12-12 修）：旧 fixture 是「已装 server」形状、缺
  // registryName，搜索态市场行 mcpMarketSource(registryName) 直接崩页（indexOf of undefined）。
  await page.route(/\/api\/mcp\/search(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        query: r.request().url(),
        count: 1,
        servers: [
          {
            registryName: "io.github.demo/demo-market-server",
            name: "demo-market-server",
            title: "Demo Market Server",
            version: "1.0.0",
            remote: { transport: "http", url: "https://demo.example/mcp", requiredHeaders: [] },
            package: null,
          },
          {
            // 第二条：分隔线伪元素只挂在 `.setrow + .setrow`（非首行），单行组无分隔
            // ——搜索态每组独立、组内两行才有分隔样本（2026-12-12 搜索分组重构后）。
            registryName: "io.github.demo/demo-market-server-2",
            name: "demo-market-server-2",
            title: "Demo Market Server 2",
            version: "1.0.0",
            remote: { transport: "http", url: "https://demo2.example/mcp", requiredHeaders: [] },
            package: null,
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/skills\/search(?:\?.*)?$/, (r) => r.fulfill(json({ skills: [] })));
}

const browser = await chromium.launch();
try {
  const css = await verifyCssFlushed({
    origin: ORIGIN,
    expectClasses: ["border-sep-row"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);

  // ── Part 1: 设置 sgroup（图标行 57 / 无图标行 16） ───────────────────────
  console.log("Part 1: 设置分组行分隔线 inset");
  await page.goto(`${ORIGIN}/settings`);
  await page.waitForSelector(".sgroup .setrow", { timeout: 10000 });
  const sSeps = await page.evaluate(() =>
    [...document.querySelectorAll(".sgroup .setrow")]
      .map((el) => {
        const s = getComputedStyle(el, "::before");
        return {
          hasIcon: Boolean(el.querySelector(":scope > .sicon")),
          left: s.left,
          right: s.right,
          height: s.height,
        };
      })
      .filter((x) => x.height === "1px"),
  );
  const sIcon = sSeps.filter((x) => x.hasIcon);
  const sPlain = sSeps.filter((x) => !x.hasIcon);
  ok(
    sIcon.length > 0 && sIcon.every((x) => x.left === "57px"),
    `设置图标行分隔 57（${sIcon.length} 行）`,
  );
  // 设置组当前全部行都有行首图标（无图标样本由插件市场行覆盖）。
  ok(
    sPlain.every((x) => x.left === "16px"),
    `设置无图标行分隔 16（${sPlain.length} 行）`,
  );
  ok(
    sSeps.length > 0 && sSeps.every((x) => x.right === "16px"),
    `设置行分隔右端不贴卡缘 16（实测 ${sSeps.map((x) => x.right).join(" / ")}）`,
  );
  // 行规格零变化（tokens size.page）：设置 = grouped 单行，高固定 44、零垂直内距。
  // 双行副行规格（size.subtitle）只对含 .d2/.st 的行生效，见 Part 3。
  const setGeo = await page.evaluate(() =>
    [...document.querySelectorAll(".sgroup .setrow")].map((el) => {
      const s = getComputedStyle(el);
      return {
        h: +el.getBoundingClientRect().height.toFixed(1),
        pt: s.paddingTop,
        pb: s.paddingBottom,
        twoLine: Boolean(el.querySelector(".d2, .st")),
      };
    }),
  );
  ok(
    setGeo.length > 0 &&
      setGeo.every((r) => !r.twoLine && r.h === 44 && r.pt === "0px" && r.pb === "0px"),
    `设置单行行 = 44 / 0 垂直内距（实测 ${setGeo.map((r) => `${r.h}/${r.pt}/${r.pb}`).join(" / ")}）`,
  );

  // ── Part 2: 项目页两张卡（左 = 文字列 41；右端止于内容尾缘，不贴卡缘） ────
  console.log("Part 2: 项目页活动/项目行分隔线");
  await page.goto(`${ORIGIN}/projects`);
  // 就绪信号 = 折叠控件在场（活动段/项目段标题行）。
  await page.locator("[data-list-collapse]").first().waitFor({ timeout: 10000 });
  // 活动段与项目段默认都收起（行/分隔线 DOM 在但 visibility:hidden）——两段都展开再量。
  for (let i = 0; i < 2; i++) {
    const collapse = page.locator('[data-list-collapse][aria-expanded="false"]').first();
    if ((await collapse.count()) === 0) break;
    await collapse.click();
    await page.waitForTimeout(400);
  }
  await page
    .locator("div.border-t.border-sep-row")
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 10000 });
  const pSeps = await page.evaluate(() =>
    [...document.querySelectorAll("div.border-t.border-sep-row")].map((el) => {
      const s = getComputedStyle(el);
      const card = el.closest(".mx-4");
      return {
        ml: s.marginLeft,
        right: el.getBoundingClientRect().right,
        // 行内容右缘 = 紧邻的行盒右缘（分隔线应与内容对齐、不贴卡缘）。
        rowRight: el.nextElementSibling?.getBoundingClientRect().right ?? null,
        cardRight: card ? card.getBoundingClientRect().right : null,
      };
    }),
  );
  // 批⑥：活动行与项目行统一「设置同规格」`.sicon` 29 + gap 12 = 41。
  const iconSeps = pSeps.filter((x) => x.ml === "41px");
  ok(iconSeps.length > 0, `项目页行分隔 ml=41（${iconSeps.length}）`);
  ok(
    pSeps.every((x) => x.ml === "41px"),
    `项目页两类行分隔线一致（${pSeps.length} 条）`,
  );
  ok(
    pSeps.length > 0 &&
      pSeps.every((x) => x.rowRight !== null && Math.abs(x.rowRight - x.right) < 0.5),
    `项目页分隔线止于内容尾缘（与行内容右缘对齐，实测 ${pSeps
      .map((x) => `${x.right}/${x.rowRight}`)
      .join(" / ")}）`,
  );
  ok(
    pSeps.length > 0 && pSeps.every((x) => x.cardRight !== null && x.cardRight - x.right >= 8),
    `项目页分隔线右端不贴卡缘（实测内缩 ${pSeps
      .map((x) => (x.cardRight !== null ? (x.cardRight - x.right).toFixed(2) : "?"))
      .join(" / ")}px）`,
  );

  // ── Part 3: 插件 sgroup（行盒贴组缘；图标行 57 / 市场无图标行 16） ───────
  console.log("Part 3: 插件分组行");
  await page.goto(`${ORIGIN}/plugins`);
  await page.waitForSelector(".sgroup .pcard.setrow", { timeout: 10000 });
  const flush = await page.evaluate(() => {
    const group = document.querySelector(".sgroup");
    const row = group?.querySelector(".pcard.setrow");
    if (!group || !row) return null;
    const g = group.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return { dl: r.left - g.left, dr: g.right - r.right, w: r.width };
  });
  ok(
    flush !== null && Math.abs(flush.dl) < 0.5 && Math.abs(flush.dr) < 0.5,
    `插件行盒贴组缘（Δleft ${flush?.dl?.toFixed(2)} / Δright ${flush?.dr?.toFixed(2)}）`,
  );
  const pRowSeps = await page.evaluate(() =>
    [...document.querySelectorAll(".sgroup .setrow")]
      .map((el) => {
        const s = getComputedStyle(el, "::before");
        return {
          hasIcon: Boolean(el.querySelector(":scope > .sicon")),
          left: s.left,
          right: s.right,
          height: s.height,
        };
      })
      .filter((x) => x.height === "1px"),
  );
  ok(
    pRowSeps.length > 0 && pRowSeps.filter((x) => x.hasIcon).every((x) => x.left === "57px"),
    `插件图标行分隔 57（${pRowSeps.filter((x) => x.hasIcon).length} 行）`,
  );
  ok(
    pRowSeps.every((x) => x.right === "16px"),
    `插件行分隔右端不贴卡缘 16（实测 ${pRowSeps.map((x) => x.right).join(" / ")}）`,
  );
  // 双行行规格（tokens size.subtitle，2026-12-05 真机「插件页两个列表非常拥挤」）：
  // 含副行的插件卡自适应到 ≥60 + 上下 8 内距，标题与副行间距 3——两行文本不贴分隔线。
  const twoLineGeo = await page.evaluate(() => {
    const row = document.querySelector(".sgroup .pcard.setrow");
    const d2 = row?.querySelector(".d2");
    if (!row || !d2) return null;
    const s = getComputedStyle(row);
    return {
      h: +row.getBoundingClientRect().height.toFixed(1),
      pt: s.paddingTop,
      pb: s.paddingBottom,
      gap: getComputedStyle(d2).marginTop,
      twoLines: Boolean(row.querySelector(".r1")),
    };
  });
  ok(
    twoLineGeo !== null &&
      twoLineGeo.twoLines &&
      twoLineGeo.h >= 60 &&
      twoLineGeo.pt === "8px" &&
      twoLineGeo.pb === "8px" &&
      twoLineGeo.gap === "3px",
    `插件双行卡 = 副行规格（高 ${twoLineGeo?.h} ≥ 60 / 内距 ${twoLineGeo?.pt}/${twoLineGeo?.pb} / 行距 ${twoLineGeo?.gap}）`,
  );

  // 市场命中行（无图标）与已装技能同行组 → 线更长。
  await page.locator(".obtn.srch").click();
  // AppSearchField 迁 glisse 后原生 input 无类名（.app-search 在 glisse 内部结构上），
  // 旧选择器 `.app-search input` / 新式 `input.app-search` 都恒匹配 0（2026-12-12 修）——
  // 按角色定位（与 probe-v2-m6-plugins 同口径）。
  await page.getByRole("searchbox").first().fill("demo");
  // 市场骨架行（MarketRowsSkeleton）同样渲染在 `.sgroup` 内且行结构同为 `.mrow.setrow`——
  // 按内容锁定真实第二行（骨架行无文本），不靠 nth 位置。分隔伪元素只挂
  // `.setrow + .setrow`（组首行无分隔，2026-12-12 修）。
  const mrow = page.locator(".sgroup .mrow").filter({ hasText: "demo-market-server-2" });
  await mrow.waitFor({ state: "visible", timeout: 10000 });
  const mrowSep = await mrow.evaluate((el) => {
    const s = getComputedStyle(el, "::before");
    return {
      hasIcon: Boolean(el.querySelector(":scope > .sicon")),
      left: s.left,
      right: s.right,
      height: s.height,
    };
  });
  ok(
    !mrowSep.hasIcon &&
      mrowSep.height === "1px" &&
      mrowSep.left === "16px" &&
      mrowSep.right === "16px",
    `市场命中行（无图标）分隔 16/16（实际 ${mrowSep.height} / ${mrowSep.left} / ${mrowSep.right}）`,
  );
  // 单行行不受副行规格影响：市场命中行仍 44（一行内容 = 标准行高）。
  const mrowH = await mrow.evaluate((el) => +el.getBoundingClientRect().height.toFixed(1));
  ok(mrowH === 44, `市场命中行 = 单行规格 44（实测 ${mrowH}）`);

  const pass = failCount === 0;
  console.log(`\n${pass ? "ALL PASS" : "FAIL"}（${passCount}/${passCount + failCount}）`);
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
