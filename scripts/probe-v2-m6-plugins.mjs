// M6 插件与市场探针（v2 M6：09 主页 / 12 技能详情 / 13 MCP 详情 / 14 添加 sheet / 15 源管理 /
// 18 市场 + 16 审计 sheet）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）：
//   Part 1 09 主页：h1 大标题 + .segc 作用域分段 + pcard 两组 + 市场段 + 搜索过滤 +
//     「本项目」空态引导（从未选项目）。
//   Part 2 12 技能详情：技能卡点入 → dtitle/dmeta/ddesc/SKILL.md 段 + rm 钮；卸载确认 sheet
//     （kbtns p solid danger）取消路径。
//   Part 3 13 MCP 详情：MCP 卡点入 → cfg 键值行 + env 脱敏（页面不含 env 真值——安全断言）+
//     注入范围 + rm。
//   Part 4 14 添加 sheet：＋ → stabseg 三段切换字段（stdio→SSE）→ stdio 提交 payload 断言
//     （env 多行解析 POST /api/mcp/add）。
//   Part 5 18 市场 + 16 审计：搜索 → mcard → 安装 → 审计 sheet（作用域行 + 实底确认）→
//     确认 → POST payload + done 帧后「✓ Installed」。
//   Part 6 15 源管理：scard 三态（builtin/official/自定义+移除钮）+ addsrc 展开。
//   Part 5b MCP 市场段：mcard 点入 MCP 市场详情（移动：meta/配置卡 + 安装审计 sheet）。
//   Part 11 桌面 MCP 市场详情 + 安装浮层分流（技能安装 = glisse Dialog 居中 /
//     MCP 安装 = glisse Modal；行点击不开安装框）。
//
// 全 mock API（无真实数据创建/删除）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-v2-m6-plugins.mjs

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

function json(body) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

const MCP_SERVERS = [
  {
    name: "context7",
    type: "stdio",
    command: "npx",
    args: ["-y", "context7-mcp"],
  },
  {
    name: "sentry",
    type: "stdio",
    command: "npx",
    args: ["-y", "sentry-mcp"],
    env: { SENTRY_TOKEN: "secret-value-123" },
  },
];

// MCP 官方 Registry 市场条目（/api/mcp/search 与 /api/mcp/market-detail 同源 fixture；
// remote 直连形态——详情页配置卡断言传输 + URL）。
const MCP_MARKET_SERVER = {
  registryName: "io.github.acme/docs-server",
  name: "docs-server",
  title: "Docs Server",
  description: "MCP server for documentation search",
  version: "1.4.2",
  repositorySource: "github",
  remote: { transport: "http", url: "https://mcp.acme.example/docs", requiredHeaders: [] },
  package: null,
};

const INSTALLED_SKILLS = [
  {
    name: "code-review",
    path: "/home/deploy/.claude/skills/code-review",
    scope: "global",
    agents: ["claude-code"],
    // description/source（2026-10-04 列表副行「描述 · 来源」对齐原型）：与 preview mock 同 slug 口径。
    description: "提交前自动审查代码变更",
    source: "anthropics/skills",
  },
  {
    name: "tdd",
    path: "/home/deploy/.claude/skills/tdd",
    scope: "global",
    agents: ["claude-code"],
    description: "测试驱动开发工作流",
    source: "anthropics/skills",
  },
];

const MARKET_SKILLS = [
  {
    id: "anthropics/skills/docs-writer",
    skillId: "docs-writer",
    name: "docs-writer",
    installs: 1234,
    source: "anthropics/skills",
  },
  // 长标题市场条目（仅 "long" 查询命中）：搜索结果行（.mrow）标题换行时行高必须跟随内容
  // 增长、不溢出行框（2026-12-12 用户反馈：标题换行但列表项恒 44 高、文字拥挤）。390px
  // 视口下此名必换行，断言行高 > 44；短名行（docs-writer 等）仍恰 44（零视觉回归）。
  {
    id: "anthropics/skills/very-long-market-skill-name-that-wraps-across-several-lines-inside-the-market-row",
    skillId: "very-long-market-skill-name-that-wraps-across-several-lines-inside-the-market-row",
    name: "very-long-market-skill-name-that-wraps-across-several-lines-inside-the-market-row",
    installs: 3,
    source: "anthropics/skills",
  },
  {
    id: "anthropics/skills/code-style",
    skillId: "code-style",
    name: "code-style",
    installs: 567,
    source: "anthropics/skills",
  },
  // 同名跨源（真实存在，2026-12-11 反馈③）：假想 repo 的 code-review——已装的
  // anthropics/skills/code-review 不应把本条投影成「已安装」（复合键过滤断言依赖）。
  {
    id: "acme-tools/skills/code-review",
    skillId: "code-review",
    name: "code-review",
    installs: 321,
    source: "acme-tools/skills",
  },
];

const SKILL_SOURCES = [
  { id: "src-1", type: "github", repo: "acme/skills", branch: "main", label: "Acme" },
];

// 项目作用域 MCP（Part 5c）：安装浮层选「本项目」→ 装进 /api/projects/proj1/mcp；可变数组
// 模拟服务端落盘，invalidate 后详情应翻已装（2026-12-12 修复：详情此前只查 user scope）。
const PROJECT_MCP_SERVERS = [];
const projectMcpAddPosts = [];

// 请求记录（payload 断言用）。
const mcpAddPosts = [];
const skillInstallPosts = [];
const disablePosts = [];
const mcpDisablePosts = [];
// 市场搜索 mock 的人工延迟（ms）：Part 1 用它把「市场加载骨架」定格成可断言的确定态；
// 0 = 正常即时返回。挂在同一 handler 上而非另注册一条 route——Playwright route 是 LIFO
// 且 continue() 直接走网络、不会落回先前 mock（曾 unroute 整体摘掉 mock 致 Part 5 假 FAIL）。
let skillSearchDelayMs = 0;

async function setupM6Mocks(page) {
  await page.route("**/api/projects", (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill(json([{ name: "proj1", path: "/srv/projects/proj1" }]));
    }
    return r.fulfill(json({ ok: true }));
  });
  await page.route("**/api/mcp", (r) => r.fulfill(json({ servers: MCP_SERVERS })));
  await page.route("**/api/mcp/add", (r) => {
    mcpAddPosts.push(JSON.parse(r.request().postData() ?? "{}"));
    return r.fulfill(json({ ok: true }));
  });
  await page.route("**/api/mcp/remove", (r) => r.fulfill(json({ ok: true })));
  // 项目作用域 MCP（Part 5c）：GET 读可变数组；add POST 入列（invalidate 后详情翻已装）。
  // 注意 glob 精确匹配路径——与 "**/api/projects" 列表路由互不吞并。
  await page.route("**/api/projects/proj1/mcp", (r) =>
    r.fulfill(json({ servers: PROJECT_MCP_SERVERS })),
  );
  await page.route("**/api/projects/proj1/mcp/add", (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    projectMcpAddPosts.push(body);
    PROJECT_MCP_SERVERS.push({
      name: body.name,
      type: body.type ?? "http",
      ...(body.url ? { url: body.url } : {}),
      ...(body.command ? { command: body.command, args: body.args ?? [] } : {}),
    });
    return r.fulfill(json({ ok: true }));
  });
  // MCP 官方 Registry 搜索/详情（2026-12-11 起搜索态与市场详情消费；此前无 mock 走真实
  // registry——确定性反例）。name 参数 URL 编码 reverse-domain 全名，searchParams 自动解码。
  await page.route("**/api/mcp/search*", (r) =>
    r.fulfill(json({ query: r.request().url(), servers: [MCP_MARKET_SERVER], count: 1 })),
  );
  await page.route("**/api/mcp/market-detail*", (r) => {
    const name = new URL(r.request().url()).searchParams.get("name") ?? "";
    if (name === MCP_MARKET_SERVER.registryName) {
      return r.fulfill(json({ server: MCP_MARKET_SERVER }));
    }
    return r.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "MCP_MARKET_NOT_FOUND", message: "no such registry server" },
      }),
    });
  });
  await page.route("**/api/skills/installed*", (r) =>
    r.fulfill(json({ skills: INSTALLED_SKILLS })),
  );
  await page.route("**/api/skills/preview*", (r) =>
    r.fulfill(
      json({
        name: "code-review",
        description: "提交前自动审查代码变更：风格、潜在缺陷、测试覆盖建议。",
        content:
          "---\nname: code-review\ndescription: 提交前自动审查代码变更\nlicense: MIT\n---\n\n# Code Review\n\n正文内容段落。\n\n参考文档：https://example.com/docs/very-long-path/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/cccccccccccccccccccccccccccccccc/dddddddddddddddddddddddddddddddd/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee。",
        // 拟真：preview.source 真实语义 = realpath（code-review P3-6——假 slug 会掩盖未来
        // 对 preview.source 的误消费；dmeta 已改走 installed.source，此处不再被消费）。
        source: "/home/deploy/.claude/skills/code-review",
        // 多目录技能文件清单（2026-12-11 批）：文本可点开、二进制只报大小。
        files: [
          { path: "SKILL.md", size: 2048 },
          { path: "references/api.md", size: 1280 },
          { path: "assets/logo.png", size: 4096 },
        ],
      }),
    ),
  );
  // 已装技能单文件正文（文件清单点开内联预览）。
  await page.route("**/api/skills/file*", (r) =>
    r.fulfill(json({ path: "references/api.md", content: "# API 参考\n\n本地文件内容。" })),
  );
  await page.route("**/api/skills/market-file*", (r) =>
    r.fulfill(json({ path: "references/market.md", content: "# 市场参考\n\n远端文件内容。" })),
  );
  // 更新检测已任务化（与 install/update 同链）：POST 秒回 taskId，updates 结果随 SSE done 帧
  // 带回（见下方 task/*/events mock 的 task-m6-upd 分支）。
  await page.route("**/api/skills/updates", (r) =>
    r.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ taskId: "task-m6-upd", status: "running" }),
    }),
  );
  // 按 query 区分命中（服务端语义）：docs→docs-writer、style→code-style。
  // Part 5 会真装 docs-writer（mock handler push 进 INSTALLED_SKILLS），Part 7 搜索融合段
  // 改用 code-style——已装项被去重是正确行为，场景不能自撞。
  await page.route("**/api/skills/search*", async (r) => {
    if (skillSearchDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, skillSearchDelayMs));
    }
    const q = new URL(r.request().url()).searchParams.get("q") ?? "";
    // review → 同名跨源条目（Part 7 复合键断言）；style → code-style；docs → docs-writer；
    // long → 长标题条目（Part 1 搜索行换行增高断言）。
    const hits = MARKET_SKILLS.filter((s) =>
      q.includes("review")
        ? s.id === "acme-tools/skills/code-review"
        : q.includes("style")
          ? s.name === "code-style"
          : q.includes("long")
            ? s.name.startsWith("very-long-market-skill")
            : s.name === "docs-writer",
    );
    return r.fulfill(json({ query: q, skills: hits, count: hits.length }));
  });
  // 市场远端预览（未装技能详情 = GitHub raw 代理）：固定正文，断言详情页市场态渲染。
  // code-style 用于「不可在线预览」降级（Part 7 搜索融合段消费）——404 + UNSUPPORTED 错误码。
  await page.route("**/api/skills/market-preview*", (r) => {
    const skillId = new URL(r.request().url()).searchParams.get("skillId") ?? "";
    if (skillId === "code-style") {
      return r.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "SKILL_PREVIEW_UNSUPPORTED", message: "SKILL.md not found" },
        }),
      });
    }
    return r.fulfill(
      json({
        name: "code-review",
        description: "来自市场的远端只读预览",
        content:
          "---\nname: code-review\ndescription: 来自市场的远端只读预览\n---\n\n# 市场版 Code Review\n\n远端正文段落。",
        source: "acme-tools/skills",
        files: [
          { path: "SKILL.md", size: 512 },
          { path: "references/market.md", size: 256 },
        ],
        // 技能目录相对仓库根（清单即相对它）：详情页点文件必须带着它请求 market-file，
        // 否则端点按仓库根拼 raw URL（错文件/404，code review P1）。
        skillDir: "skills/code-review",
      }),
    );
  });
  await page.route("**/api/skills/sources", (r) => r.fulfill(json({ sources: SKILL_SOURCES })));
  await page.route("**/api/skills/uninstall", (r) => r.fulfill(json({ ok: true })));
  // v1.4 批6：停用/启用（rename 语义）——成功后 mock 数据同步翻转（列表 chip 断言依赖）。
  await page.route("**/api/skills/disable", (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    disablePosts.push(body);
    const skill = INSTALLED_SKILLS.find((s) => s.name === body.name);
    if (skill) skill.disabled = true;
    return r.fulfill(json({ ok: true }));
  });
  await page.route("**/api/skills/enable", (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const skill = INSTALLED_SKILLS.find((s) => s.name === body.name);
    if (skill) skill.disabled = false;
    return r.fulfill(json({ ok: true }));
  });
  await page.route("**/api/mcp/disable", (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    mcpDisablePosts.push(body);
    const server = MCP_SERVERS.find((s) => s.name === body.name);
    if (server) server.disabled = true;
    return r.fulfill(json({ ok: true, name: body.name }));
  });
  await page.route("**/api/mcp/enable", (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const server = MCP_SERVERS.find((s) => s.name === body.name);
    if (server) server.disabled = false;
    return r.fulfill(json({ ok: true, name: body.name }));
  });
  await page.route("**/api/skills/install", (r) => {
    skillInstallPosts.push(JSON.parse(r.request().postData() ?? "{}"));
    // done 后已装列表应含 docs-writer（✓ Installed 态断言依赖）。
    INSTALLED_SKILLS.push({
      name: "docs-writer",
      path: "/home/deploy/.claude/skills/docs-writer",
      scope: "global",
      agents: ["claude-code"],
      description: "编写与维护项目文档",
      source: "anthropics/skills",
    });
    return r.fulfill(json({ taskId: "task-m6", status: "running" }));
  });
  // SSE 任务帧：fulfill 一次响应含 done 帧（EventSource onmessage 解析后 waitForSkillTask resolve）。
  // 按 taskId 分流：task-m6-upd = 更新检测（updates 随帧带回）；其余 = install。
  await page.route("**/api/skills/task/*/events", (r) => {
    const taskId = r
      .request()
      .url()
      .match(/\/api\/skills\/task\/([^/]+)\/events/)?.[1];
    const frame =
      taskId === "task-m6-upd"
        ? {
            taskId,
            status: "done",
            kind: "check",
            updates: [{ name: "code-review", hasUpdate: true, manageable: true }],
          }
        : { taskId: "task-m6", status: "done", kind: "install", skill: INSTALLED_SKILLS[0] };
    return r.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(frame)}\n\n`,
    });
  });
  // session 面板 WS（shell 登录后可能连接）。
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1500);
}

// ── 验证主体 ─────────────────────────────────────────────────────────────────
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  locale: "zh-CN",
});
const page = await ctx.newPage();
await setupM6Mocks(page);
await login(page);

// ── Part 1: 09 主页 ─────────────────────────────────────────────────────────
console.log("Part 1: 09 插件主页（v1.4 批6：大标题 → 搜索 → segc → 市场组 quick chips → 两组卡）");
await page.goto(`${ORIGIN}/plugins`);
await page.waitForSelector(".segc", { timeout: 10000 });
ok(
  (await page.getByRole("heading", { level: 1, name: "插件" }).textContent()) === "插件",
  "h1 大标题「插件」",
);
ok((await page.locator(".segc button").count()) === 2, "segc 作用域分段 = 2 段");
// 段序：域行在内容区之上（v1.6 plugins-tab ①改版：移动 = segc + 收缩搜索钮同行，常驻
// .psearch 已退役——探针旧断言按 10-04 前实现写的，已过期，§29）。
ok(
  (await page.evaluate(() => {
    const segc = document.querySelector(".segc");
    const srchBtn = document.querySelector(".obtn.srch");
    if (!segc || !srchBtn) return false;
    return (
      (srchBtn.compareDocumentPosition(segc) & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0 ||
      (segc.compareDocumentPosition(srchBtn) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    );
  })) === true,
  "段序：segc 与收缩搜索钮同域行（v1.6 展开式搜索）",
);
ok(
  (await page.locator(".segc button.on").textContent())?.includes("全局") === true,
  "默认作用域「全局」on",
);
await page.waitForSelector(".pcard", { timeout: 5000 });
ok((await page.locator(".pcard").count()) === 4, "pcard = 4（MCP 2 + 技能 2）");
// 卡片布局几何（2026-12-03 真机反馈②：「图标单独一行」）：可点卡 className 曾带 `block`，
// Tailwind utility 胜 @layer components 的 .pcard{display:flex}，卡变 block 后 .sicon 方块
// 独占一行（实测卡高 94/112/136）。断言三件事兜住回归：display=flex、图标与文本列首行同一行
// （y 区间相交）、卡高 < 90（两行文本卡的自然高约 60，出现换行综合即超阈值）。
{
  const cardGeo = await page.evaluate(() =>
    [...document.querySelectorAll(".pcard")].map((el) => {
      const icon = el.querySelector(".sicon");
      const body = el.querySelector(".pbody");
      const firstRow = body?.querySelector(".r1") ?? body?.firstElementChild;
      const ir = icon?.getBoundingClientRect();
      const rr = firstRow?.getBoundingClientRect();
      const br = body?.getBoundingClientRect();
      return {
        name: body?.querySelector(".r1")?.textContent?.trim() ?? "",
        display: getComputedStyle(el).display,
        h: Math.round(el.getBoundingClientRect().height),
        hasIcon: !!icon,
        // 图标纵向中心落在首行纵向区间内 = 同一行（block 布局时图标中心在首行上方，必不相交）
        iconOnFirstRow: ir && rr ? ir.top < rr.bottom && ir.bottom > rr.top : false,
        iconLeftOfBody: ir && br ? ir.right <= br.left + 1 : false,
      };
    }),
  );
  ok(
    cardGeo.length === 4 && cardGeo.every((c) => c.display === "flex"),
    `.pcard 全部 display:flex（实测 ${cardGeo.map((c) => c.display).join("/")}）`,
  );
  ok(
    cardGeo.every((c) => c.hasIcon && c.iconOnFirstRow && c.iconLeftOfBody),
    `类型图标与文本列首行同一行、在文本左侧（卡：${cardGeo.map((c) => c.name).join("/")}）`,
  );
  ok(
    cardGeo.every((c) => c.h < 90),
    `.pcard 高度 < 90（两行卡自然高；修复前 94–136；实测 ${cardGeo.map((c) => c.h).join("/")}）`,
  );
}
// 列表卡来源（2026-10-04 用户拍板「右上角标注来源」，当日二次演化：副行「描述 · 来源」
// → 右上角来源 chip + 副行纯描述；2026-12-05 用户反馈：chip 里「来源」两字不需要，直接展示
// 值）：code-review 有锁 slug → chip「anthropics/skills」+ d2 纯描述；tdd 同款。防 d2 回归成
// path / 回归挂来源，防 chip 前缀回归。
{
  const crCard = page.locator(".pcard", { hasText: "code-review" });
  const crD2 = await crCard.locator(".d2").textContent();
  ok(
    crD2?.includes("提交前自动审查代码变更") === true && !crD2.includes("来源:"),
    `技能卡 d2 = 纯描述（实测「${crD2?.trim()}」）`,
  );
  const crChip = await crCard.locator(".r1 .upd").textContent();
  ok(
    crChip?.trim() === "anthropics/skills" && !crChip.includes("来源"),
    `技能卡右上角 chip = 纯来源值（实测「${crChip?.trim()}」；不再带「来源」前缀）`,
  );
  const tddCard = page.locator(".pcard", { hasText: "tdd" });
  const tddD2 = await tddCard.locator(".d2").textContent();
  ok(
    tddD2?.includes("测试驱动开发工作流") === true && !tddD2.includes("来源:"),
    `技能卡 d2（tdd）= 纯描述（实测「${tddD2?.trim()}」）`,
  );
  const tddChip = await tddCard.locator(".r1 .upd").textContent();
  ok(
    tddChip?.trim() === "anthropics/skills",
    `技能卡 chip（tdd）= 纯来源值（实测「${tddChip?.trim()}」）`,
  );
  ok(
    (await page.locator(".pcard .d2", { hasText: "/home/deploy" }).count()) === 0,
    "列表 d2 不再显示安装路径（对齐原型）",
  );
}
ok(
  (await page.locator(".psect", { hasText: "MCP 服务器" }).textContent())?.includes(
    "MCP 服务器 · 2",
  ) === true,
  "MCP 组标题含计数",
);
// 市场组顶部化：第一组 = 「市场」+ .quick 两 chip（无计数 §6.12g）。
ok(
  (await page.locator(".psect").first().textContent())?.includes("市场") === true,
  "组头「市场」顶部化（第一组）",
);
await page.waitForSelector(".quick .q", { timeout: 5000 });
ok((await page.locator(".quick .q").count()) === 2, "quick chips = 2（MCP 市场 + 技能市场）");
// 搜索态 = 同页专用结果分组（2026-12-11 重构）：搜索「tdd」→ 已装组（tdd）+ 技能市场组
//（docs-writer）+ MCP 市场组（docs-server mock）三段独立；市场段 / 快捷 chips / 组头动作隐藏。
// v1.6 展开式搜索（5004c1a）后 searchbox 需先点 .obtn.srch 展开（§29 探针过期修复）。
await page.locator(".obtn.srch").click();
await page.getByRole("searchbox").first().fill("tdd");
await page.waitForSelector(".mrow", { timeout: 5000 });
ok(
  (await page.locator(".psect").first().textContent())?.includes("搜索结果") === true,
  "搜索态首段「搜索结果」（同页专用结果分组）",
);
ok((await page.locator(".quick .q").count()) === 0, "搜索态快捷 chips 隐藏");
ok((await page.locator(".psect button.r").count()) === 0, "搜索态组头动作按钮隐藏");
ok((await page.locator(".pcard").count()) === 1, "搜索「tdd」已装组 = 1（tdd）");
ok(
  (await page.locator(".mrow", { hasText: "docs-writer" }).count()) === 1,
  "技能市场组行 docs-writer（专用分组，不再混入已装组）",
);
ok(
  (await page.locator(".mrow", { hasText: "docs-server" }).count()) === 1,
  "MCP 市场组行 docs-server（专用分组）",
);
ok(
  (await page.locator(".sect", { hasText: "技能市场 · 1" }).count()) === 1,
  "技能市场组头计数 = 结果数（GroupLabel 档）",
);
ok(
  (await page.locator(".sect", { hasText: "MCP 市场 · 1" }).count()) === 1,
  "MCP 市场组头计数 = 结果数（GroupLabel 档）",
);
// 市场命中行必须带来源（同名多源时的唯一辨别维度，用户 2026-12-12 实测反馈）。
ok(
  (
    await page.locator(".mrow", { hasText: "docs-writer" }).locator(".src").textContent()
  )?.trim() === "anthropics/skills",
  "技能市场行显示来源（anthropics/skills）",
);
ok(
  (
    await page.locator(".mrow", { hasText: "docs-server" }).locator(".src").textContent()
  )?.trim() === "io.github.acme",
  "MCP 市场行显示来源命名空间（io.github.acme）",
);
// 清空关键字 → 立即回浏览态（反馈⑤回归：keepPreviousData 残留市场行须为 0）。
await page.getByRole("searchbox").first().fill("");
await page.waitForTimeout(400);
ok((await page.locator(".mrow").count()) === 0, `清空关键字后市场行归零（无残留）`);
ok((await page.locator(".quick .q").count()) === 2, "浏览态快捷 chips 复现");
ok((await page.locator(".pcard").count()) === 4, "浏览态 pcard = 4（数据归位）");
// 市场加载态骨架与真实市场行同形（spec §7.9）：单行 .mrow 骨架 + 本组组头，不再借
// .pcard 卡骨架——后者与已安装卡逐层同形，观感上像已安装列表重复出现（用户 2026-12-12）。
{
  skillSearchDelayMs = 1200;
  // 用此前未查过的关键字（"doc"）：同一 key 的缓存已存在时 React Query 走后台刷新、
  // 不进入 pending（直接渲染同 key 旧缓存 = 正确数据），骨架只会出现在首次查询。
  await page.getByRole("searchbox").first().fill("doc");
  const skeletonShown = await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll(".sgroup")].some((g) =>
          g.querySelector(".mrow .skeleton-shimmer"),
        ),
      null,
      { timeout: 5000 },
    )
    .then(() => true)
    .catch(() => false);
  const loadingHub = await page.evaluate(() => {
    const group = [...document.querySelectorAll(".sgroup")].find((g) =>
      g.querySelector(".mrow .skeleton-shimmer"),
    );
    if (!group) return null;
    const row = group.querySelector(".mrow");
    return {
      rowCount: group.querySelectorAll(".mrow").length,
      cardRows: group.querySelectorAll(".pcard").length,
      hasSicon: Boolean(row?.querySelector(".sicon")),
      groupLabel: group.previousElementSibling?.textContent?.trim() ?? "",
      // 同形硬数值（spec §7.9）：真实市场行带 setrow 出血（左右各 -16）→ 行宽 = 组宽；
      // 裸 .mrow 骨架会窄 32px（水平外边距未吸收）。
      rowWidth: Math.round(row?.getBoundingClientRect().width ?? 0),
      groupWidth: Math.round(group.getBoundingClientRect().width),
    };
  });
  ok(
    skeletonShown &&
      (loadingHub?.rowCount ?? 0) > 0 &&
      (loadingHub?.cardRows ?? 1) === 0 &&
      loadingHub?.hasSicon === false,
    `市场加载骨架 = 单行 .mrow、无图标列、不借用 .pcard（实测 ${JSON.stringify(loadingHub)}）`,
  );
  ok(
    Math.abs((loadingHub?.rowWidth ?? 0) - (loadingHub?.groupWidth ?? 0)) <= 1,
    `市场加载骨架贴满组宽（同形出血，实测行 ${loadingHub?.rowWidth} vs 组 ${loadingHub?.groupWidth}）`,
  );
  ok(
    (loadingHub?.groupLabel ?? "").startsWith("技能市场"),
    `加载骨架挂在市场组头下（实测「${loadingHub?.groupLabel ?? ""}」）`,
  );
  await page.waitForSelector(".mrow:not(:has(.skeleton-shimmer))", { timeout: 8000 });
  skillSearchDelayMs = 0;
  // 搜索框回浏览态（骨架段改变了后续段的起点，后续「1 字符」断言自此重新起）。
  await page.getByRole("searchbox").first().fill("");
  await page.waitForTimeout(400);
}
// 搜索态跨「一级导航切换」保活（2026-12-12 用户反馈）：query 存 jotai atom、组件卸载不丢，
// 但搜索行展开态原是组件内 state——切去别的 Tab 回来，结果是搜索态、搜索框却是收缩按钮。
// 展开态必须由 query 派生，二者恒同现。
{
  // 上一段结尾清空后搜索行仍展开（展开态 = 手动展开 || query 非空；清空不收）——searchbox
  // 已不在场时才点放大镜（此时 .obtn.srch 才是打开钮，展开态下它是 ✕）。
  if ((await page.getByRole("searchbox").count()) === 0) {
    await page.locator(".obtn.srch").click();
  }
  await page.getByRole("searchbox").first().fill("tdd");
  await page.waitForSelector(".mrow", { timeout: 5000 });
  const bottomNav = page.getByRole("navigation", { name: /primary|项目|主/i });
  await bottomNav.getByRole("link", { name: /文件|Files/ }).click();
  await page.waitForURL(/\/files$/, { timeout: 5000 });
  await bottomNav.getByRole("link", { name: /插件|Plugins/ }).click();
  await page.waitForURL(/\/plugins$/, { timeout: 5000 });
  await page.waitForSelector(".sgroup", { timeout: 5000 });
  ok(
    (await page.getByRole("searchbox").count()) === 1,
    "切一级导航再回插件页：搜索框保持展开（结果与搜索框同现，非收缩按钮）",
  );
  ok(
    (await page.getByRole("searchbox").first().inputValue()) === "tdd",
    "回来时搜索词仍在（跨卸载保活）",
  );
  ok(
    (await page.locator(".psect").first().textContent())?.includes("搜索结果") === true,
    "回来时主体仍是搜索结果分组（与展开的搜索框一致）",
  );
  await page.getByRole("searchbox").first().fill("");
  await page.waitForTimeout(400);
}
// 1 字符：市场查询结构性关闭（<2 门槛）→ 无市场行 + 明确提示行。
await page.getByRole("searchbox").first().fill("t");
await page.waitForTimeout(400);
ok((await page.locator(".mrow").count()) === 0, "1 字符无市场行（<2 字符市场不查询）");
ok(
  (await page.getByText("继续输入至少 2 个字符以搜索市场").count()) === 1,
  "1 字符提示行「继续输入至少 2 个字符以搜索市场」在场",
);
// 长标题市场行：标题换行 → 行高随内容增长且不溢出行框（2026-12-12 用户反馈「标题换行但
// 列表项没有自动增长高度、非常拥挤」；回归锁：`.sgroup:not(.plain) .setrow.mrow` 的 auto 高）。
await page.getByRole("searchbox").first().fill("long");
await page
  .locator(".mrow .n", { hasText: "very-long-market-skill-name" })
  .waitFor({ timeout: 5000 });
const wrapGeo = await page.evaluate(() => {
  const row = [...document.querySelectorAll(".mrow")].find((r) =>
    r.querySelector(".n")?.textContent?.includes("very-long-market-skill-name"),
  );
  if (!row) return null;
  const n = row.querySelector(".n");
  return {
    rowH: row.getBoundingClientRect().height,
    nameH: n?.getBoundingClientRect().height ?? 0,
    overflow: row.scrollHeight > row.clientHeight + 1,
  };
});
ok(wrapGeo !== null && wrapGeo.nameH > 22, "长标题市场行标题换行（名称高 > 单行 22）");
ok(wrapGeo !== null && wrapGeo.rowH > 44, `长标题市场行行高随内容增长（实测 ${wrapGeo?.rowH}px）`);
ok(wrapGeo !== null && !wrapGeo.overflow, "长标题市场行内容不溢出行框");
// MCP 市场行点入详情（2026-12-11 反馈②：行点击不再开安装框，一律进详情）。
await page.getByRole("searchbox").first().fill("tdd");
await page.locator(".mrow", { hasText: "docs-server" }).waitFor({ timeout: 5000 });
// 短名单行零视觉回归：单行市场行仍恰 44（自适应高只作用于换行行）。
ok(
  (await page
    .locator(".mrow")
    .first()
    .evaluate((el) => el.getBoundingClientRect().height)) === 44,
  "单行市场行行高仍恰 44（零视觉回归）",
);
await page.locator(".mrow", { hasText: "docs-server" }).click();
await page.waitForSelector(".cfg", { timeout: 5000 });
ok(
  page.url().includes("/plugins/mcp/docs-server") && page.url().includes("marketRegistryName="),
  `MCP 市场行点入市场详情（${page.url()}）`,
);
ok(
  (await page.locator("dialog[open]:has(.lg-sheet-panel), dialog.lg-dialog[open]").count()) === 0,
  "行点击不开安装浮层",
);
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);
// back 回 /plugins 后搜索词保留（同一 MobileWorkbench 树内分支切换，MobilePluginsOverview
// 不卸载；「pop 即重挂载复位」是过期假设，§29 实测纠正）。返回后搜索行已处展开态（展开态
// 初值跟 query 走，2026-12-12）——直接点行内 ✕ 关闭（onClose 同时清空关键字）回浏览态。
await page.locator('button[aria-label="关闭搜索"]').click();
await page.waitForTimeout(400);
ok((await page.locator(".pcard").count()) === 4, "返回后关闭搜索回浏览态（pcard = 4）");
await page.locator(".segc button").nth(1).click();
await page.waitForTimeout(300);
ok(
  (await page.getByText("去工作台选择项目").count()) === 1,
  "「本项目」空态引导（去工作台选择项目）",
);
await page.locator(".segc button").first().click();
await page.waitForTimeout(300);
// 手动「检查更新」→ 组头「1 个更新 ›」chip（updates mock 返回 code-review hasUpdate:true）。
await page.locator(".psect button.r", { hasText: "检查更新" }).click();
await page.waitForTimeout(600);
ok(
  (await page.locator(".psect button.r", { hasText: "个更新" }).count()) === 1,
  "手动检查更新后组头「1 个更新 ›」chip（技能组头）",
);
ok(
  (await page.locator(".pcard .upd", { hasText: "有更新" }).count()) === 1,
  "行内「有更新」chip 恰 1（code-review）",
);

// ── Part 2: 12 技能详情 + 卸载确认 ──────────────────────────────────────────
console.log("Part 2: 12 技能详情（dtitle/dmeta/SKILL.md + 卸载确认 sheet）");
await page.locator(".pcard", { hasText: "code-review" }).click();
await page.waitForSelector(".dtitle", { timeout: 5000 });
ok(page.url().includes("/plugins/skill/code-review"), `URL /plugins/skill/code-review`);
ok(
  (await page.locator(".dtitle").textContent())?.includes("code-review") === false,
  "dtitle 不含技能名（第七轮去重：name 归 nav h1 单点）",
);
ok((await page.locator(".dchip.up").count()) === 1, "「有更新」dchip 恰 1（检测缓存同源）");
// SKILL.md 正文段 FrontmatterCard：name/description 已排除（与 nav/ddesc 重复），license 保留。
const fmCard = (await page.locator("dl").textContent()) ?? "";
ok(fmCard.includes("license") && fmCard.includes("MIT"), "metadata 卡保留非重复键（license: MIT）");
ok(
  fmCard.includes("code-review") === false && fmCard.includes("提交前自动审查") === false,
  "metadata 卡不含 name/description（排除硬断言）",
);
ok(
  (await page.locator(".dmeta").textContent())?.includes("来源:anthropics/skills") === true,
  // 数据源 = installed.source（2026-10-04 对齐：preview.source 是 realpath 非来源语义，
  // 详情页 dmeta 与 09 列表副行统一走锁 slug）；锚「来源:」前缀（zh 半角冒号无空格，
  // 逐字符对齐原型「来源:官方」形态，防前缀回归）。
  "dmeta 含来源前缀 + slug（installed.source）",
);
ok(
  (await page.locator(".ddesc").textContent())?.includes("提交前自动审查") === true,
  "ddesc = frontmatter description",
);
ok((await page.locator(".dsect", { hasText: "SKILL.md" }).count()) === 1, "SKILL.md 正文段标题");
// 技能文件清单（2026-12-11 批）：多目录技能 = 扁平文件列表（mono 路径 + 大小），文本文件
// 可点开内联预览、二进制只报大小。
ok(
  (await page.locator(".dsect", { hasText: "技能文件" }).count()) === 1,
  "技能文件段标题（已装技能详情）",
);
const apiFileRow = page.getByRole("button", { name: "references/api.md" });
ok((await apiFileRow.count()) === 1, "文件清单行：references/api.md");
ok(
  (await apiFileRow.textContent())?.includes("1.3 KiB") === true,
  "文件行显示大小（1280B → 1.3 KiB）",
);
ok((await apiFileRow.locator(".ar").count()) === 1, "文本文件行带 chevron（可点开）");
const binaryFileRow = page.getByRole("button", { name: "assets/logo.png" });
ok(
  (await binaryFileRow.locator(".ar").count()) === 0,
  "二进制文件行无 chevron（只报大小不可预览）",
);
await apiFileRow.click();
await page.waitForFunction(() => document.body.textContent?.includes("本地文件内容"), null, {
  timeout: 5000,
});
ok((await page.locator(".setrow.sel").count()) === 1, "点开文本文件 → 行选中 + 内联预览内容出现");
await apiFileRow.click();
await page.waitForFunction(() => !document.body.textContent?.includes("本地文件内容"), null, {
  timeout: 5000,
});
ok((await page.locator(".setrow.sel").count()) === 0, "再点 → 收起内联预览");
ok((await page.locator(".cta").count()) === 1, "更新 CTA（hasUpdate 驱动）");
ok(
  (await page.locator("body").textContent())?.includes("secret-value-123") === false,
  "技能详情页不泄露 env 真值（安全基线）",
);
// 第九轮：正文超长 URL 不撑破容器（MARKDOWN_CLASS overflow-wrap:anywhere 断词）。
// 量滚动容器层不只 doc——§6.12e 教训（内层溢出 doc 层测不到）。
const mdOverflow = await page.evaluate(() => {
  const wide = [...document.querySelectorAll(".overflow-y-auto, .overflow-x-auto")].filter(
    (el) => el.scrollWidth > el.clientWidth + 1,
  );
  return {
    docSw: document.documentElement.scrollWidth,
    vw: window.innerWidth,
    wideCount: wide.length,
  };
});
ok(
  mdOverflow.docSw <= mdOverflow.vw && mdOverflow.wideCount === 0,
  `正文超长 URL 无横向溢出（doc ${mdOverflow.docSw} ≤ vw ${mdOverflow.vw}，宽滚动容器 ${mdOverflow.wideCount}）`,
);
// 行动钮并排（2026-11-12 Apple Store 式重排后）：更新 .cta + 卸载 .rm 各 flex-1 均分
// 操作行（容器 px-4 = 左右 16×2 + gap 8 → 每钮 (vw-40)/2）。原「整宽 vw-32」断言随
// 布局退役——两钮等宽且合计填满行宽才是现契约。
const btnGeo = await page.evaluate(() => {
  const geo = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  };
  const cta = document.querySelector(".cta");
  const row = cta?.parentElement;
  const rm = document.querySelector(".rm");
  const sameRow = row && rm && row.contains(rm);
  return {
    vw: window.innerWidth,
    cta: geo(".cta"),
    rm: geo(".rm"),
    ctaTop: cta ? Math.round(cta.getBoundingClientRect().top) : null,
    rmTop: rm ? Math.round(rm.getBoundingClientRect().top) : null,
    sameRow,
  };
});
// 两者 flex 声明相同（1 1 0%）+ gap 8 + 总宽 = vw-40 精确吻合，但 Chromium 分配为
// 174/176（±2px 引擎内部行为）——断言锁「各自落在均分值 ±2 内」而非严格相等；
// 同行比较用两钮自身 top（容器行带 pt-3，容器 top ≠ 按钮 top）；高度必须相等
//（reviewer P3：.rm 显式 height:42 挡住 items-stretch → 底缘差 2px，h-auto 放行拉平）。
ok(
  btnGeo.sameRow === true &&
    Math.abs(btnGeo.cta.w - (btnGeo.vw - 40) / 2) <= 2 &&
    Math.abs(btnGeo.rm.w - (btnGeo.vw - 40) / 2) <= 2 &&
    btnGeo.ctaTop === btnGeo.rmTop &&
    btnGeo.cta.h === btnGeo.rm.h,
  `.cta/.rm 并排均分等高 = (vw-40)/2±2（cta ${btnGeo.cta.w}×${btnGeo.cta.h} / rm ${btnGeo.rm.w}×${btnGeo.rm.h} / vw ${btnGeo.vw}）`,
);
// 卸载确认 Alert（spec §5：删除类确认走 useConfirm → glisse Dialog 双端同款；2026-12-08
// 浮层对齐批把移动端 action sheet 分支删除——「一问一答」不用 sheet，破坏性确认同时带
// `role="alertdialog"`（dismissible=false，Esc/遮罩不消）。
await page.locator(".rm").click();
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-dialog[open] .lg-dialog-title").textContent())?.includes(
    "卸载技能",
  ) === true,
  "卸载确认 Alert 标题",
);
await page.waitForTimeout(450); // glisse 退场/入场弹簧收敛
const alertDialog = page.locator("dialog.lg-dialog[open]");
ok(
  (await alertDialog.getAttribute("role")) === "alertdialog",
  "卸载确认 role=alertdialog（dismissible=false，不可被动关闭）",
);
const alertConfirm = alertDialog.getByRole("button", { name: "卸载", exact: true });
// glisse destructive（非 filled）= 红底白字（`[data-destructive]:not([data-variant=filled])`），
// 不是旧 action sheet 的「白底红字」——断属性 + 底色双证。
const alertStyle = await alertConfirm.evaluate((n) => ({
  destructive: n.hasAttribute("data-destructive"),
  bg: getComputedStyle(n).backgroundColor,
}));
ok(
  alertStyle.destructive && alertStyle.bg.startsWith("color(srgb 1 0.2196"),
  `Alert 确认钮 = destructive 红底（实测 ${alertStyle.bg}）`,
);
ok(
  (await page.locator(".rmnote").textContent())?.includes("重载") === true,
  "rmnote = uninstallNote（含「重载」，非 Alert 同文案）",
);
ok(
  (await page.locator(".rmnote").textContent())?.includes("卸载将删除") === false,
  "rmnote ≠ 卸载确认 Alert 文案（第七轮去重）",
);
// glisse 两钮并排等宽（`.lg-dialog-actions > *{flex:1}`），确认钮高 = 控件档 32。
const dangerBox = await alertConfirm.boundingBox();
ok(
  dangerBox !== null && dangerBox.height >= 28 && dangerBox.width >= 100,
  `Alert 确认钮几何（并排等宽档 ≥100×28，实测 ${dangerBox?.width.toFixed(0)}×${dangerBox?.height.toFixed(0)}）`,
);
await alertDialog.getByRole("button", { name: "取消", exact: true }).click();
await page.waitForTimeout(700); // SHEET_UNMOUNT_DELAY_MS 覆盖 glisse 退场弹簧
ok((await page.locator("dialog.lg-dialog[open]").count()) === 0, "取消后 Alert 关闭");
// 返回 09（.back 设计语言：‹ + 可见返回文字）。
ok(
  (await page.locator('[data-nav-bar] button[aria-label="已安装技能"]').count()) === 1,
  ".back 返回 = 已安装技能（icon-only aria-label）",
);
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);
ok(page.url().endsWith("/plugins"), "‹ 返回 /plugins");

// ── Part 3: 13 MCP 详情（env 脱敏） ────────────────────────────────────────
console.log("Part 3: 13 MCP 详情（cfg 键值 + env 脱敏 + 注入范围）");
await page.locator(".pcard", { hasText: "sentry" }).click();
await page.waitForSelector(".cfg", { timeout: 5000 });
ok(page.url().includes("/plugins/mcp/sentry"), "URL /plugins/mcp/sentry");
const cfgRows = await page.locator(".cfg .krow").count();
ok(cfgRows === 3, `cfg 键值行 = 3（类型/命令/env 键；实际 ${cfgRows}）`);
const cfgText = (await page.locator(".cfg").textContent()) ?? "";
ok(cfgText.includes("SENTRY_TOKEN"), "env 键名可见（SENTRY_TOKEN）");
ok(cfgText.includes("••••"), "env 值脱敏（•••• 圆点）");
ok(
  (await page.locator("body").textContent())?.includes("secret-value-123") === false,
  "页面任何位置不含 env 真值（脱敏硬断言）",
);
ok(
  (await page.locator(".scope").textContent())?.includes("全局 · 所有 Agent 会话") === true,
  "注入范围行（全局）",
);
ok(
  (await page.locator(".stcard, .trow").count()) === 0,
  "stcard 连接态/工具清单不画（§6.6 能力边界）",
);
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);

// ── Part 4: 14 添加 sheet ──────────────────────────────────────────────────
console.log("Part 4: 14 添加 MCP sheet（stabseg 切换 + 提交 payload）");
// 组头改 .r 文字钮「＋ 添加」（design review ⑤，原型 09 L72）——MCP/技能两组头同文案，
// 限定 MCP 段（hasText 组头标签）定位。
await page
  .locator(".psect", { hasText: "MCP 服务器" })
  .locator("button.r", { hasText: "＋ 添加" })
  .click();
await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
ok(
  (await page.locator(".lg-sheet-title").textContent())?.includes("添加 MCP") === true,
  "sheet 标题「添加 MCP 服务器」",
);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .stabseg button").count()) === 3,
  "stabseg = 3 段（stdio/sse/http）",
);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel input.kfield").count()) === 3,
  "stdio 字段：名称/命令/参数 = 3",
);
// 切 SSE：URL 字段出现、命令字段消失。
await page
  .locator("dialog.lg-sheet[open] .lg-sheet-panel .stabseg button", { hasText: "SSE" })
  .click();
await page.waitForTimeout(200);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel input.kfield").count()) === 2,
  "SSE 模式字段 = 名称 + URL",
);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel textarea").count()) === 0,
  "SSE 模式无 env textarea",
);
// 切回 stdio，填表提交。
await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .stabseg button").first().click();
await page.waitForTimeout(200);
await page.locator("dialog.lg-sheet[open] .lg-sheet-panel input.kfield").first().fill("docs-mcp");
// stdio 模式 kfield：名称 / 命令 / 参数。aria-label 定位（Radix 无关，业务标签定位）。
await page.locator('dialog.lg-sheet[open] .lg-sheet-panel input[aria-label="命令"]').fill("npx");
await page
  .locator('dialog.lg-sheet[open] .lg-sheet-panel input[aria-label="参数"]')
  .fill("-y docs-mcp");
await page
  .locator('dialog.lg-sheet[open] .lg-sheet-panel textarea[aria-label="环境变量"]')
  .fill("DOCS_TOKEN=abc123");
await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .kbtns .p").click();
await page.waitForTimeout(600);
ok(mcpAddPosts.length === 1, `POST /api/mcp/add 恰 1 次（实际 ${mcpAddPosts.length}）`);
if (mcpAddPosts.length === 1) {
  const body = mcpAddPosts[0];
  ok(body.name === "docs-mcp" && body.type === "stdio", "payload name/type 正确");
  ok(
    body.command === "npx" && JSON.stringify(body.args) === '["-y","docs-mcp"]',
    "command/args 正确",
  );
  ok(JSON.stringify(body.env) === '{"DOCS_TOKEN":"abc123"}', "env 多行解析（空行/无= 行忽略）");
}
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count()) === 0,
  "提交成功后 sheet 关闭",
);

// ── Part 5: 18 市场 + 16 审计 sheet ────────────────────────────────────────
console.log("Part 5: 18 技能市场 + 16 安装审计 sheet");
await page.locator(".quick .q", { hasText: "技能市场" }).click();
await page.waitForTimeout(600);
ok(page.url().endsWith("/plugins/market?marketTab=skill"), "URL /plugins/market?marketTab=skill");
ok(
  (await page.locator(".tabseg button", { hasText: "技能" }).getAttribute("class"))?.includes(
    "on",
  ) === true,
  "tabseg 默认选中「技能」段",
);
ok(
  (await page.locator(".mchips .chip2.on").textContent())?.includes("skills.sh") === true,
  "来源 chip「✓ 官方 skills.sh」恒 on",
);
// 市场 tab 切换 = 同页视图状态，走 replace 不污染历史栈（2026-10-24 bug③：此前每次切 tab
// 历史 +1，「返回」要多点 N 次才回 /plugins）。断言 history.length 零增长 + 一次 back 直达。
{
  const histBefore = await page.evaluate(() => window.history.length);
  await page.locator(".tabseg button", { hasText: "MCP" }).click();
  await page.waitForTimeout(400);
  await page.locator(".tabseg button", { hasText: "技能" }).click();
  await page.waitForTimeout(400);
  const histAfter = await page.evaluate(() => window.history.length);
  ok(histAfter === histBefore, `市场 tab 切换零历史增长（${histBefore} → ${histAfter}）`);
  ok(page.url().endsWith("/plugins/market?marketTab=skill"), "切回技能段 URL 仍 ?marketTab=skill");
}
// query <2 字符时 mcard 不渲染（emptyMarket 提示态）；填搜索框出结果。
// 搜索有防抖：等「恰 1 张卡且是 docs-writer」落定再断言——只先 waitForSelector(.mcard)
// 会让紧随的 .r1 断言撞上后续（重复）查询帧（实测偶发 strict violation 3 张卡）。
await page.getByRole("searchbox").first().fill("docs");
const searchSettled = await page
  .waitForFunction(
    () => {
      const cards = [...document.querySelectorAll(".mcard")];
      return cards.length === 1 && cards[0].textContent?.includes("docs-writer");
    },
    null,
    { timeout: 8000 },
  )
  .then(() => true)
  .catch(() => false);
ok(searchSettled, "搜索结果 mcard = 1 且名 docs-writer");
// 2026-12-11 反馈③：卡壳可点入详情（此前只有安装钮）。安装钮 stopPropagation 不导航。
// docs-writer 未装 → 市场态详情（远端预览 + 安装 CTA，无更新/停用/卸载）。
await page.locator(".mcard .pbody").click();
await page.waitForSelector(".dmeta", { timeout: 5000 });
ok(
  page.url().includes("marketSource=anthropics%2Fskills") &&
    page.url().includes("marketSkillId=docs-writer"),
  `市场卡点入详情（复合键 URL：${page.url()}）`,
);
ok(
  (await page.locator(".dmeta").textContent())?.includes("来源:anthropics/skills") === true,
  "市场态 dmeta 显示来源",
);
ok((await page.locator('[role="switch"]').count()) === 0, "市场态无停用开关");
ok((await page.locator(".rm").count()) === 0, "市场态无卸载钮（未安装——能力边界：仅安装 CTA）");
ok(
  (await page.locator(".cta").textContent())?.includes("安装") === true,
  "市场态唯一动作 = 安装 CTA",
);
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);
ok(page.url().includes("/plugins/market"), "详情返回市场页");
// 返回 = 路由 pop，市场页重挂载 → 搜索词（页内态）清空、mcard 不渲染；重新填回。
await page.getByRole("searchbox").first().fill("docs");
await page.waitForSelector(".mcard", { timeout: 5000 });
await page.locator(".mcard .btn2").click();
// 简单确认（安装）= 双端 glisse Dialog（design review 2026-12-12：此前移动也走底部
// sheet，桌面偏下即为同一形态；确认类浮层按内容复杂度选容器，不按设备）。
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-dialog[open] .lg-dialog-title").textContent())?.includes(
    "安装前请确认",
  ) === true,
  "16 审计 Dialog 标题「安装前请确认」",
);
ok(
  (await page.locator("dialog.lg-dialog[open] .skrow .v").textContent())?.includes("全局") === true,
  "审计作用域行（全局）",
);
ok(
  (await page.locator("dialog.lg-dialog[open]").textContent())?.includes("sha256") === false,
  "sha256 行不画（§6.6 无数据源）",
);
ok(
  (await page.locator("dialog.lg-sheet[open]").count()) === 0,
  "技能安装确认无底部 sheet（反馈③ 形态修正）",
);
await page
  .locator("dialog.lg-dialog[open]")
  .getByRole("button", { name: "安装", exact: true })
  .click();
await page.waitForTimeout(800);
ok(
  skillInstallPosts.length === 1,
  `POST /api/skills/install 恰 1 次（实际 ${skillInstallPosts.length}）`,
);
if (skillInstallPosts.length === 1) {
  const body = skillInstallPosts[0];
  ok(body.skillId === "docs-writer" && body.source === "anthropics/skills", "install payload 正确");
}
await page.waitForTimeout(600);
ok((await page.locator(".mcard .installed").count()) === 1, "done 帧后卡转「✓ 已安装」态");

// ── MCP 市场段（17 页）：搜索 → mcard → 卡壳点入 MCP 市场详情（2026-12-11 反馈②：
// 行可点进详情，安装钮 stopPropagation 不导航）；详情 meta/配置卡 + 安装 CTA → 审计 sheet。
console.log("Part 5b: MCP 市场段 + MCP 市场详情（移动）");
await page.locator(".tabseg button", { hasText: "MCP" }).click();
await page.waitForTimeout(400);
ok(page.url().includes("marketTab=mcp"), "切 MCP 段 URL ?marketTab=mcp");
await page.getByRole("searchbox").first().fill("docs");
{
  const mcpCardSettled = await page
    .waitForFunction(
      () => {
        const cards = [...document.querySelectorAll(".mcard")];
        return cards.length === 1 && cards[0].textContent?.includes("docs-server");
      },
      null,
      { timeout: 8000 },
    )
    .then(() => true)
    .catch(() => false);
  ok(mcpCardSettled, "MCP 市场搜索 mcard = 1 且名 docs-server");
}
// 同一对象两个入口（市场页卡 / 搜索结果行）的来源 chip 必须同源同值（mcpMarketSource）。
ok(
  (await page.locator(".mcard .src").first().textContent())?.trim() === "io.github.acme",
  "MCP 市场卡来源 chip = 注册表命名空间（与搜索行一致）",
);
await page.locator(".mcard .pbody").click();
await page.waitForSelector(".cfg", { timeout: 5000 });
ok(
  page.url().includes("/plugins/mcp/docs-server") &&
    page.url().includes("marketRegistryName=io.github.acme%2Fdocs-server"),
  `MCP 市场卡点入市场详情（${page.url()}）`,
);
ok(
  (await page.locator(".dmeta").textContent())?.includes("官方 Registry") === true,
  "MCP 市场详情 meta 含「官方 Registry」章",
);
{
  const mcpCfgText = (await page.locator(".cfg").textContent()) ?? "";
  ok(
    mcpCfgText.includes("http") && mcpCfgText.includes("https://mcp.acme.example/docs"),
    "市场详情配置卡 = remote 传输 + URL",
  );
}
ok((await page.locator('[role="switch"]').count()) === 0, "市场态无停用开关");
ok((await page.locator(".rm").count()) === 0, "市场态无移除钮");
ok(
  (await page.locator(".cta").textContent())?.includes("安装") === true,
  "市场态唯一动作 = 安装 CTA",
);
await page.locator(".cta").click();
await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
ok(
  (await page.locator(".lg-sheet-title").textContent())?.includes("安装前请确认") === true,
  "MCP 安装 CTA → 审计 sheet（移动 sheet）",
);
{
  const sheetText =
    (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").textContent()) ?? "";
  ok(
    sheetText.includes("http") && sheetText.includes("https://mcp.acme.example/docs"),
    "审计 sheet 目标行 = remote 传输 + URL（docs-server 无 npm 包）",
  );
}
await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .kbtns .c").click();
await page.waitForTimeout(400);
ok(
  (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count()) === 0,
  "取消后审计 sheet 关闭",
);
// ── Part 5c: 项目作用域安装回归（2026-12-12）─────────────────────────────
// 市场详情安装浮层选「本项目」→ 装进 /api/projects/proj1/mcp；详情必须翻已装态且作用域
// 行显示项目名（修复前只查 user scope：装完仍显示安装 CTA、作用域恒「全局」）。
console.log("Part 5c: 项目作用域安装后详情翻已装（移动）");
const mcpAddPostsBefore5c = mcpAddPosts.length;
await page.evaluate(() =>
  localStorage.setItem("workbench.lastProjectKey", JSON.stringify("proj1")),
);
// 5c-0（reviewer P1 回归）：workbench 记住的项目可能已被删除/改名 → project scope 列表 404。
// 该失败只降级为「此 scope 无条目」，不得把市场详情锁成错误态（只有 user scope 失败才否决）。
{
  const notFound = (r) => r.fulfill({ status: 404, body: JSON.stringify({ error: "not found" }) });
  await page.route("**/api/projects/proj1/mcp", notFound);
  await page.goto(
    `${ORIGIN}/plugins/mcp/docs-server?marketRegistryName=${encodeURIComponent(
      MCP_MARKET_SERVER.registryName,
    )}`,
  );
  const ctaShown = await page
    .waitForSelector(".cta", { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  ok(ctaShown, "5c-0 项目 scope 404 时市场详情仍渲染安装 CTA（不锁错误态）");
  await page.unroute("**/api/projects/proj1/mcp", notFound);
}
await page.goto(
  `${ORIGIN}/plugins/mcp/docs-server?marketRegistryName=${encodeURIComponent(
    MCP_MARKET_SERVER.registryName,
  )}`,
);
await page.waitForSelector(".cta", { timeout: 8000 });
ok((await page.locator(".rm").count()) === 0, "5c 前置：项目 scope 未装（市场态）");
await page.locator(".cta").click();
await page.waitForSelector("dialog.lg-sheet[open] .stabseg", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-sheet[open] .stabseg button").nth(1).textContent())?.includes(
    "proj1",
  ) === true,
  "安装浮层「本项目」段带项目名 proj1",
);
await page.locator("dialog.lg-sheet[open] .stabseg button").nth(1).click();
await page.locator("dialog.lg-sheet[open] .lg-sheet-panel .kbtns .p").click();
await page
  .waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, { timeout: 8000 })
  .catch(() => {});
ok(
  projectMcpAddPosts.length === 1 &&
    projectMcpAddPosts[0].name === "docs-server" &&
    projectMcpAddPosts[0].type === "http",
  `POST /api/projects/proj1/mcp/add 载荷正确（实际 ${projectMcpAddPosts.length} 次）`,
);
ok(
  mcpAddPosts.length - mcpAddPostsBefore5c === 0,
  `user scope /api/mcp/add 零新增（delta ${mcpAddPosts.length - mcpAddPostsBefore5c}）`,
);
{
  const flipped = await page
    .waitForFunction(
      () =>
        document.querySelectorAll(".cta").length === 0 &&
        document.querySelectorAll(".rm").length === 1,
      null,
      { timeout: 8000 },
    )
    .then(() => true)
    .catch(() => false);
  ok(flipped, "安装后详情翻已装态（无 .cta、有 .rm）");
}
ok(
  (await page.locator(".scope").textContent())?.includes("proj1") === true,
  "作用域行显示项目名（非「全局」）",
);
// 5c 复位「当前项目」记忆并回到市场页（重载清 atom 副作用）→ 技能段：Part 6 的「管理源」
// trailing 钮只在技能段在场（.tabseg 只在 /plugins/market，详情页没有）。
await page.evaluate(() => localStorage.removeItem("workbench.lastProjectKey"));
await page.goto(`${ORIGIN}/plugins/market`);
await page.locator(".tabseg button", { hasText: "技能" }).click();
await page.waitForTimeout(400);

// ── Part 6: 15 源管理 ──────────────────────────────────────────────────────
console.log("Part 6: 15 市场源管理（scard 三态 + addsrc 展开）");
await page
  .locator('header button[aria-label*="源"], header button[aria-label*="管理"]')
  .first()
  .click();
// 自定义源加载期垫 aria-hidden 骨架 .scard ×2（mobile-plugins-market 加载分支）；等骨架
// 退场再数真实卡，否则会把占位壳读成源卡。
await page
  .locator('.scard[aria-hidden="true"]')
  .first()
  .waitFor({ state: "detached", timeout: 8000 })
  .catch(() => {});
await page.locator(".scard").nth(2).waitFor({ timeout: 8000 });
ok(page.url().endsWith("/plugins/sources"), "URL /plugins/sources");
{
  const cards = await page
    .locator('.scard:not([aria-hidden="true"])')
    .evaluateAll((els) => els.map((el) => el.textContent.replace(/\s+/g, " ").trim().slice(0, 40)));
  ok(
    cards.length === 3,
    `scard = 3（精选 + skills.sh + 自定义；实际 ${cards.length}: ${cards.join(" | ")}）`,
  );
}
ok(
  (await page.locator(".scard .tag.builtin").count()) === 2,
  "builtin 章 = 2（精选 + 自定义章复用）",
);
ok((await page.locator(".scard .tag.official").count()) === 1, "official 章 = 1（skills.sh）");
// 源卡内容不得贴卡缘（2026-12-11 用户反馈「每个列表项里面的内容都贴边」）：副行是 `.url`
// / `.d`（非 `.d2`），此前没有双行口径 → height 46 = 内容高、padding-block 0，首末行文字
// 直接压卡缘。现 `.sgroup:not(.plain) .setrow:has(.d|.url)` 归位 8/60 双行档。
{
  const pad = await page.evaluate(() => {
    const card = [...document.querySelectorAll(".scard")].find((el) =>
      el.textContent?.includes("skills.sh"),
    );
    if (!card) return null;
    const cs = getComputedStyle(card);
    const r = card.getBoundingClientRect();
    const d = card.querySelector(".d");
    const dr = d?.getBoundingClientRect();
    return {
      padTop: parseFloat(cs.paddingTop),
      padBottom: parseFloat(cs.paddingBottom),
      minHeight: cs.minHeight,
      cardH: r.height,
      dBottomGap: dr ? r.bottom - dr.bottom : -1,
    };
  });
  ok(
    pad != null && pad.padTop >= 7 && pad.padBottom >= 7 && pad.dBottomGap >= 5,
    `源卡内容不贴卡缘（padding ${pad?.padTop}/${pad?.padBottom}px，末行距底 ${Math.round(pad?.dBottomGap ?? -1)}px，卡高 ${Math.round(pad?.cardH ?? -1)}）`,
  );
}
const customCard = page.locator(".scard", { hasText: "Acme" });
ok((await customCard.count()) === 1, "自定义源卡（Acme）");
ok((await customCard.locator("button", { hasText: "移除" }).count()) === 1, "自定义源卡含移除钮");
ok((await page.locator(".toggle").count()) === 0, "源 toggle 不画（§6.6 无 enabled 字段）");
await page.locator(".addsrc").click();
await page.waitForTimeout(300);
ok((await page.locator(".addsrc").count()) === 0, "addsrc 点击后切换为表单");
ok((await page.locator('input[aria-label="owner/repo"]').count()) === 1, "repo 字段可见");
// 返回层级（2026-10-24 bug③ 端到端）：切过市场 tab 后 sources ‹ → 市场页 ‹ → /plugins，各一层。
{
  await page.locator("[data-nav-bar] button[aria-label]").first().click();
  await page.waitForTimeout(500);
  ok(page.url().includes("/plugins/market"), "sources ‹ 返回市场页（一层）");
  await page.locator("[data-nav-bar] button[aria-label]").first().click();
  await page.waitForTimeout(500);
  ok(page.url().endsWith("/plugins"), "市场页 ‹ 返回 /plugins（切过 tab 仍只一层）");
}

// ── Part 7: 09b 长按菜单 + 停用闭环 + 搜索融合安装 + 09mb 作用域 Popover ──────
console.log("Part 7: 09b 长按菜单（查看详情/停用/卸载）+ 停用 chip + 审计 sheet 复用 + 09mb");
await page.goto(`${ORIGIN}/plugins`);
await page.waitForSelector(".pcard", { timeout: 10000 });
// 长按技能卡（pointerdown touch 持 600ms > LONG_PRESS_MS 500）→ action sheet。
const skillCard = page.locator(".pcard", { hasText: "code-review" });
await skillCard.dispatchEvent("pointerdown", {
  pointerId: 7,
  pointerType: "touch",
  isPrimary: true,
  clientX: 40,
  clientY: 40,
});
await page.waitForTimeout(650);
await skillCard.dispatchEvent("pointerup", { pointerId: 7, pointerType: "touch", isPrimary: true });
await page.waitForSelector('[role="menu"]', { timeout: 5000 });
ok(
  (await page.locator('[role="menuitem"]', { hasText: "查看详情" }).count()) === 1,
  "菜单项「查看详情」",
);
ok(
  (await page.locator('[role="menuitem"]', { hasText: "停用（停止注入）" }).count()) === 1,
  "菜单项「停用（停止注入）」",
);
ok(
  (await page.locator('[role="menuitem"]', { hasText: "卸载" }).count()) === 1,
  "菜单项「卸载…」（destructive）",
);
// 点停用 → POST /api/skills/disable → 列表刷新出「已停用」chip。
await page.locator('[role="menuitem"]', { hasText: "停用" }).click();
await page.waitForTimeout(800);
ok(disablePosts.length === 1, `POST /api/skills/disable 恰 1（实际 ${disablePosts.length}）`);
if (disablePosts.length === 1) {
  ok(
    disablePosts[0].name === "code-review" && disablePosts[0].agent === "claude-code",
    "disable payload name/agent 正确",
  );
}
ok(
  (await page
    .locator(".pcard", { hasText: "code-review" })
    .locator(".upd", { hasText: "已停用" })
    .count()) === 1,
  "停用后卡上「已停用」chip",
);
// 详情页「已启用」toggle：停用后 = 未选中；点击 = enable（payload disabled:false）。
await page.locator(".pcard", { hasText: "code-review" }).click();
await page.waitForSelector('[role="switch"]', { timeout: 5000 });
const enabledSwitch = page.locator('[role="switch"]').first();
ok(
  (await enabledSwitch.getAttribute("aria-checked")) === "false",
  "详情页「已启用」toggle 反映停用态（aria-checked=false）",
);
await enabledSwitch.click();
await page.waitForTimeout(800);
await page.goto(`${ORIGIN}/plugins`);
await page.waitForSelector(".pcard", { timeout: 10000 });
ok(
  (await page
    .locator(".pcard", { hasText: "code-review" })
    .locator(".upd", { hasText: "已停用" })
    .count()) === 0,
  "enable 后「已停用」chip 消失",
);

// MCP 卡长按停用（09b 同款闭环，/api/mcp/disable）。
const mcpCard = page.locator(".pcard", { hasText: "sentry" });
await mcpCard.dispatchEvent("pointerdown", {
  pointerId: 8,
  pointerType: "touch",
  isPrimary: true,
  clientX: 40,
  clientY: 40,
});
await page.waitForTimeout(650);
await mcpCard.dispatchEvent("pointerup", { pointerId: 8, pointerType: "touch", isPrimary: true });
await page.waitForSelector('[role="menu"]', { timeout: 5000 });
await page.locator('[role="menuitem"]', { hasText: "停用" }).click();
await page.waitForTimeout(800);
ok(mcpDisablePosts.length === 1, `POST /api/mcp/disable 恰 1（实际 ${mcpDisablePosts.length}）`);
ok(
  (await page
    .locator(".pcard", { hasText: "sentry" })
    .locator(".upd", { hasText: "已停用" })
    .count()) === 1,
  "MCP 停用后卡上「已停用」chip",
);
// MCP 详情页 toggle 同款（停用态 → aria-checked=false）。
await page.locator(".pcard", { hasText: "sentry" }).click();
await page.waitForSelector('[role="switch"]', { timeout: 5000 });
ok(
  (await page.locator('[role="switch"]').first().getAttribute("aria-checked")) === "false",
  "MCP 详情页「已启用」toggle 反映停用态",
);
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);

// 搜索命中市场行点入详情（2026-12-11 反馈③：此前行点击直接弹审计 sheet、无详情入口）。docs-writer
// 已在 Part 5 装过（已装去重是正确行为），换未安装的 code-style 验证行渲染 + 点行进详情（市场
// 态）+ 详情内安装 CTA 弹审计 sheet（与市场页同源）。返回主页后搜索词保留（同 MobileWorkbench
// 树内分支切换不卸载，非 pop 重挂载），需显式展开/关闭搜索进后续段（§29 探针过期修复）。
await page.locator(".obtn.srch").click();
await page.getByRole("searchbox").first().fill("style");
await page.waitForSelector(".mrow", { timeout: 5000 });
await page.locator(".mrow", { hasText: "code-style" }).click();
await page.waitForSelector(".dmeta", { timeout: 5000 });
ok(
  page.url().includes("marketSource=anthropics%2Fskills") &&
    page.url().includes("marketSkillId=code-style"),
  `搜索融合行点入详情（复合键 URL：${page.url()}）`,
);
ok(
  (await page.locator(".cta").textContent())?.includes("安装") === true,
  "搜索命中（未装）详情 = 安装 CTA",
);
// 不可在线预览（非 GitHub 源 / 仓内无 SKILL.md）→ 中性降级文案，安装入口保留（2026-12-11 批）。
await page.waitForFunction(
  () => document.body.textContent?.includes("该来源不提供在线预览"),
  null,
  {
    timeout: 5000,
  },
);
ok(
  (await page.locator(".cta").textContent())?.includes("安装") === true,
  "预览不可用 → 降级提示在场且安装 CTA 保留",
);
await page.locator(".cta").click();
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-dialog[open] .lg-dialog-title").textContent())?.includes(
    "安装前请确认",
  ) === true,
  "详情安装 CTA → 16 审计 Dialog（复用单源）",
);
await page
  .locator("dialog.lg-dialog[open]")
  .getByRole("button", { name: "取消", exact: true })
  .click();
await page.waitForFunction(
  () => document.querySelectorAll("dialog.lg-dialog[open]").length === 0,
  null,
  { timeout: 3000 },
);
ok(true, "取消后审计 Dialog 关闭");
// 返回插件主页（路由 pop；搜索页内态随之复位），重新展开搜索框进复合键段。
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);

// 反馈③ 复合键（同名跨源不误判）：搜 review → 市场命中行出现 acme-tools/skills/code-review
// （本地已装的是 anthropics/skills/code-review——裸名过滤会把它一并吞掉）。点行进详情 =
// 市场态（远端预览），而非误判已装。搜索行从详情页返回后已展开（展开态初值跟 query 走，
// 2026-12-12）——此时 .obtn.srch 是行内 ✕，click 会清词收行，故在场时直接填。
if ((await page.getByRole("searchbox").count()) === 0) {
  await page.locator(".obtn.srch").click();
}
await page.getByRole("searchbox").first().fill("review");
// 搜索有防抖：上一查询（code-style）的行可能仍在场，直接数会抢跑——等行内容换成新结果。
// （MCP 市场命中行同样是 .mrow 且走真实后端，不能要求「全部行都是 code-review」——只等
// 「出现了 code-review 行且上一查询的 code-style 行已退场」。）
await page.waitForFunction(
  () => {
    const rows = [...document.querySelectorAll(".mrow")];
    return (
      rows.some((el) => el.textContent?.includes("code-review")) &&
      rows.every((el) => !el.textContent?.includes("code-style"))
    );
  },
  null,
  { timeout: 8000 },
);
ok(
  (await page.locator(".mrow", { hasText: "code-review" }).count()) === 1,
  "同名跨源：已装 anthropics 的 code-review 不吞 acme-tools 市场命中行",
);
await page.locator(".mrow", { hasText: "code-review" }).click();
await page.waitForSelector(".dmeta", { timeout: 5000 });
ok(page.url().includes("marketSource=acme-tools%2Fskills"), `市场命中行点入详情（${page.url()}）`);
ok(
  (await page.locator(".dmeta").textContent())?.includes("来源:acme-tools/skills") === true,
  "详情市场态来源 = acme-tools/skills（非本地已装条目）",
);
ok(
  (await page.locator(".cta").textContent())?.includes("安装") === true,
  "同名跨源条目仍为未装态（安装 CTA）",
);
// 市场态技能文件清单（2026-12-11 批）：files 来自预览响应，文本文件点开走 market-file 端点。
ok(
  (await page.locator(".dsect", { hasText: "技能文件" }).count()) === 1,
  "技能文件段标题（市场详情）",
);
const marketFileRow = page.getByRole("button", { name: "references/market.md" });
ok((await marketFileRow.count()) === 1, "市场文件清单行：references/market.md");
// 市场文件请求必须带 dir=skillDir（清单相对技能目录，端点靠它还原仓库路径——P1 回归锁）。
const marketFileRequests = [];
page.on("request", (r) => {
  if (r.url().includes("/api/skills/market-file")) marketFileRequests.push(r.url());
});
await marketFileRow.click();
await page.waitForFunction(() => document.body.textContent?.includes("远端文件内容"), null, {
  timeout: 5000,
});
ok(
  marketFileRequests.length === 1 &&
    new URL(marketFileRequests[0]).searchParams.get("dir") === "skills/code-review",
  "market-file 请求携带 dir=skillDir（路径基准不错位）",
);
ok((await page.locator(".setrow.sel").count()) === 1, "点开市场文本文件 → 内联预览");
await marketFileRow.click();
await page.waitForFunction(() => !document.body.textContent?.includes("远端文件内容"), null, {
  timeout: 5000,
});
// 安装 CTA → 审计 Dialog（单源信任说明）→ 取消。
await page.locator(".cta").click();
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-dialog[open] .lg-dialog-title").textContent())?.includes(
    "安装前请确认",
  ) === true,
  "详情市场态安装 → 审计 Dialog（与市场页同源）",
);
await page
  .locator("dialog.lg-dialog[open]")
  .getByRole("button", { name: "取消", exact: true })
  .click();
await page.waitForFunction(
  () => document.querySelectorAll("dialog.lg-dialog[open]").length === 0,
  null,
  { timeout: 3000 },
);
await page.locator("[data-nav-bar] button[aria-label]").first().click();
await page.waitForTimeout(500);

// 09mb：桌面语境（hideTitle）▾ → .spop 作用域 Popover。
const desktopCtx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
const dpage = await desktopCtx.newPage();
await setupM6Mocks(dpage);
await login(dpage);
// 09mb ▾ 只在有 lastProject 时渲染（ScopeSwitchPopover 挂在 lastProject 条件下）——
// 预置 lastProjectKey（atomWithLocalOnlyStorage = JSON 序列化值）。
await dpage.addInitScript(() => {
  localStorage.setItem("workbench.lastProjectKey", JSON.stringify("proj1"));
});
await dpage.goto(`${ORIGIN}/plugins`);
await dpage.waitForSelector('[aria-label="切换项目"]', { timeout: 10000 });
await dpage.locator('[aria-label="切换项目"]').click();
await dpage.waitForSelector(".spop", { timeout: 5000 });
ok(
  (await dpage.locator(".spop .ttl").textContent())?.includes("切换作用域") === true,
  "09mb Popover 标题「切换作用域」",
);
ok((await dpage.locator(".spop .row.on").count()) === 1, "当前作用域行 on");
ok((await dpage.locator(".spop .ck").count()) === 1, "当前作用域行 ✓");
ok((await dpage.locator(".spop .newp").count()) === 1, "「＋ 新建项目」行");
await desktopCtx.close();

// ── Part 8: 桌面技能详情 mainPage（2026-11-12 回归：复用 MobileSkillDetail）──────
// 回归面：桌面 /plugins/skill/$ 原渲染 SkillTabPreview（tab 时代只读 Markdown）——长文不滚
// （section.flex-1 在 MainPageShell 非 flex children 容器下失效）、无返回钮、无单技能更新/
// 停用/卸载入口（用户真机报障）。现复用 MobileSkillDetail（与 MCP 详情复用 MobileMcpDetail
// 同构）。断言：返回钮 / 主页面标题 / 可滚动性（scrollTop 读回）/ 更新 CTA / 停用开关。
console.log("Part 8: 桌面 /plugins/skill/$ 详情（返回钮 + 滚动 + 更新 CTA + 停用开关）");
const detailCtx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
const dpage2 = await detailCtx.newPage();
await setupM6Mocks(dpage2);
// 长正文覆盖（后注册 route 优先）：滚动断言需要内容超出视口容器——基础 mock 正文仅一段。
const longBody = `# Code Review\n\n${Array.from(
  { length: 80 },
  (_, i) => `正文段落 ${i}：提交前审查要点、潜在缺陷与测试覆盖建议示例。`,
).join("\n\n")}`;
await dpage2.route("**/api/skills/preview*", (r) =>
  r.fulfill(
    json({
      name: "code-review",
      description: "提交前自动审查代码变更",
      content: longBody,
      source: "/home/deploy/.claude/skills/code-review",
      files: [
        { path: "SKILL.md", size: 4096 },
        { path: "references/api.md", size: 1280 },
      ],
    }),
  ),
);
// 更新端点：POST 秒回 taskId（json helper 恒 200，fetchJson 只查 res.ok；SSE 终态走
// setupM6Mocks 的 task/*/events mock，done 帧 resolve waitForSkillTask）。
await dpage2.route("**/api/skills/update", (r) => r.fulfill(json({ taskId: "t-update-1" })));
await login(dpage2);
await dpage2.goto(`${ORIGIN}/plugins`);
await dpage2.waitForSelector(".pcard", { timeout: 10000 });
// 不点列表「检查更新」直接进详情——验证 2026-11-12 新增的详情页自动检测（此前 hasUpdate
// 依赖手动检测，更新 CTA 看不到；用户实报「单个技能更新的按钮也没看到」）。
await dpage2.locator(".pcard", { hasText: "code-review" }).click();
// 新桌面布局（2026-12-11 重度重做）：MainPageShell mhead（mback 描边胶囊 + mono h1 技能名）
// + 单滚动限宽列（max-w 720 居中）；不再渲染移动 PluginNav，也没有 .dmeta 行。
await dpage2.waitForSelector("header h1", { timeout: 5000 });
ok(dpage2.url().includes("/plugins/skill/code-review"), "D1 桌面 URL /plugins/skill/code-review");
{
  const header = dpage2.locator("header").first();
  const mback = header.locator("button", { hasText: "插件" });
  ok((await mback.count()) === 1, "D2 mback 描边胶囊返回钮在场（原型 .mbk）");
  const h1Text = (await header.locator("h1").textContent())?.trim();
  ok(h1Text === "code-review", `D3 mainPage h1 = 技能名（${h1Text}）`);
  const h1Class = await header.locator("h1").getAttribute("class");
  ok(h1Class?.includes("font-mono") === true, "D3b h1 mono 等宽（原型 mhead h1）");
}
ok(
  (await dpage2.locator("[data-nav-bar]").count()) === 0,
  "D3c 桌面详情不渲染移动 PluginNav（双层头已消除）",
);
// 滚动锚点：桌面新布局 = 单滚动列内的限宽容器（mx-auto max-w-[720px]）。取 SKILL.md 正文卡
//（正文异步加载，先等它进场且滚动容器真溢出）。不断 .dsect——桌面段标题现为共享 SectionTitle
//（role=heading，见 D12），且新布局不再有固定头区，动作钮随列滚动（高频区在列顶，进入即见）。
await dpage2
  .waitForFunction(
    () => {
      const md = document.querySelector(".rounded-input.border-sep");
      if (!md) return false;
      let el = md.parentElement;
      while (el) {
        const oy = getComputedStyle(el).overflowY;
        if (oy === "auto" || oy === "scroll") break;
        el = el.parentElement;
      }
      return el != null && el.scrollHeight > el.clientHeight + 20;
    },
    null,
    { timeout: 8000 },
  )
  .catch(() => {});
const scrollGeo = await dpage2.evaluate(() => {
  const md = document.querySelector(".rounded-input.border-sep");
  if (!md) return { found: false, reason: "no skill md card" };
  let el = md.parentElement;
  while (el) {
    const overflowY = getComputedStyle(el).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") break;
    el = el.parentElement;
  }
  if (!el) return { found: false, reason: "no scroll ancestor" };
  // 限宽列几何：从正文卡向上找 mx-auto 列（width ≤ 720 + 左右内距）。
  let col = md.parentElement;
  while (col && getComputedStyle(col).maxWidth === "none") col = col.parentElement;
  const colRect = col ? col.getBoundingClientRect() : null;
  el.scrollTop = 240;
  const out = {
    found: true,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollTopAfter: el.scrollTop,
    colWidth: colRect ? Math.round(colRect.width) : -1,
  };
  el.scrollTop = 0;
  return out;
});
ok(
  scrollGeo.found && scrollGeo.scrollTopAfter >= 200,
  `D4 长正文可滚动（scrollHeight ${scrollGeo.scrollHeight} > clientHeight ${scrollGeo.clientHeight}，scrollTop 读回 ${scrollGeo.scrollTopAfter}${scrollGeo.reason ? `；${scrollGeo.reason}` : ""}）`,
);
ok(
  scrollGeo.colWidth > 400 && scrollGeo.colWidth <= 760,
  `D10 内容列限宽居中（宽 ${scrollGeo.colWidth}px ≤ 720+40 内距）`,
);
// 桌面技能文件清单（2026-12-11 批）：与移动同源组件；桌面段标题走共享 SectionTitle
//（title-3 20/600 + 桌面紧凑档，design review 2026-12-12 纠正原 .sect 13/400 低一档）。
ok(
  (await dpage2.getByRole("heading", { name: "技能文件", exact: true }).count()) === 1,
  "D12 技能文件段标题（桌面详情）",
);
const deskFileRow = dpage2.getByRole("button", { name: "references/api.md" });
ok((await deskFileRow.count()) === 1, "D12b 桌面文件清单行：references/api.md");
await deskFileRow.click();
await dpage2.waitForFunction(() => document.body.textContent?.includes("本地文件内容"), null, {
  timeout: 5000,
});
ok((await dpage2.locator(".setrow.sel").count()) === 1, "D12c 点开文件 → 内联预览");
await deskFileRow.click();
await dpage2.waitForFunction(() => !document.body.textContent?.includes("本地文件内容"), null, {
  timeout: 5000,
});
// 点行时 Playwright 会滚动容器到元素处——D11 的「距列顶」断言依赖列顶原位，先归零。
await dpage2.evaluate(() => {
  let sc = document.querySelector(".rounded-input.border-sep")?.parentElement;
  while (sc && !["auto", "scroll"].includes(getComputedStyle(sc).overflowY)) {
    sc = sc.parentElement;
  }
  if (sc) sc.scrollTop = 0;
});
// 频次分组契约（新布局）：身份/状态/动作（更新 CTA + 卸载）在列顶，进入页面即可见、不需先滚动；
// 停用开关与 SKILL.md 正文依次在后。三者同属唯一滚动列（Apple Store 式「先结论后长文」在
// 桌面转为单列阅读流，不再拆固定头区）。
const orderGeo = await dpage2.evaluate(() => {
  let sc = document.querySelector(".rounded-input.border-sep")?.parentElement;
  while (sc && !["auto", "scroll"].includes(getComputedStyle(sc).overflowY)) {
    sc = sc.parentElement;
  }
  const cta = document.querySelector(".cta");
  const sw = document.querySelector('button[role="switch"]');
  if (!sc || !cta || !sw) return { found: false };
  const ctaTop = cta.getBoundingClientRect().top;
  const scTop = sc.getBoundingClientRect().top;
  return {
    found: true,
    ctaOffsetFromTop: Math.round(ctaTop - scTop),
    ctaInsideScroll: sc.contains(cta),
    switchInsideScroll: sc.contains(sw),
  };
});
ok(
  orderGeo.found && orderGeo.ctaInsideScroll && orderGeo.ctaOffsetFromTop < 200,
  `D11 动作钮在列顶高频区（距列顶 ${orderGeo.ctaOffsetFromTop}px，进入即见）`,
);
ok(orderGeo.found && orderGeo.switchInsideScroll, "D11b 停用开关在滚动列内（单列阅读流）");
// D5：自动检测（详情页 mount 自发 refetch updates）后 CTA 出现——列表「检查更新」按钮仍在
//（Part 1 消费），本 Part 不点它，验证用户无需任何手动动作就能看到单技能更新入口。
const ctaAutoAppeared = await dpage2
  .locator(".cta")
  .waitFor({ timeout: 8000 })
  .then(() => true)
  .catch(() => false);
ok(ctaAutoAppeared, "D5 进详情自动检测 → 更新 CTA 自动出现（无需手动检查更新）");
ok((await dpage2.locator('button[role="switch"]').count()) === 1, "D6 停用开关在场（role=switch）");
// D7 先返回（更新流程放到最后——更新成功会乐观清掉 hasUpdate，列表 chip 断言依赖它在场）。
await dpage2.locator("header button", { hasText: "插件" }).first().click();
await dpage2.waitForTimeout(500);
ok(!dpage2.url().includes("/plugins/skill/"), `D7 返回钮回插件页（URL ${dpage2.url()}）`);
// 列表卡 chip 几何（2026-11-12 用户反馈「有更新标签出现在中间」）：.upd 每个 margin-left:auto
// 会均分剩余空间把「有更新」悬在卡中央；修复后相邻 chip 收拢（.upd + .upd margin-left:6px）
// 靠右成一簇。放在 D7 之后测——详情页自动检测（D5）已填充 updates 缓存且更新流程尚未执行
//（hasUpdate 仍 true），列表卡此刻才有「有更新」chip；Part 8 开头不点「检查更新」（那是 D5
// 自动检测的前提）。
const chipGeo = await dpage2.evaluate(() => {
  // 桌面 /plugins 左栏与 mainPage 都可能渲染 code-review 卡——取「chips ≥2」的那张
  //（mainPage 卡带「有更新」+「来源」两 chip；左栏卡结构不同）。
  const cards = [...document.querySelectorAll(".pcard")].filter((el) =>
    el.textContent?.includes("code-review"),
  );
  let card = null;
  let chips = [];
  for (const c of cards) {
    const r1 = c.querySelector(".r1");
    const found = r1 ? [...r1.querySelectorAll(".upd")] : [];
    if (found.length >= 2) {
      card = c;
      chips = found;
      break;
    }
  }
  if (!card || chips.length < 2)
    return { found: false, gap: -1, sameRow: false, updLeftOfSource: false, rightEdgeDelta: -1 };
  const rects = chips.map((c) => c.getBoundingClientRect());
  const cardRect = card.getBoundingClientRect();
  return {
    found: true,
    gap: rects[1].left - rects[0].right,
    sameRow: Math.abs(rects[0].top - rects[1].top) < 2,
    updLeftOfSource: rects[0].left < rects[1].left,
    rightEdgeDelta: cardRect.right - 16 - rects[rects.length - 1].right,
  };
});
ok(chipGeo.found && chipGeo.sameRow, "C1 卡上「有更新/来源」chip 同行成簇");
ok(
  chipGeo.updLeftOfSource && chipGeo.gap >= 2 && chipGeo.gap <= 12,
  `C2 相邻 chip 收拢（间距 ${chipGeo.gap}px，有更新在来源左侧——不再悬卡中央）`,
);
ok(
  Math.abs(chipGeo.rightEdgeDelta) <= 4,
  `C3 chip 簇右缘贴卡右 padding（偏差 ${chipGeo.rightEdgeDelta}px）`,
);
// D8/D9：更新终态反馈（用户实报「更新中→静默变回，什么结果都不知道」）。重进详情执行——
// 点 CTA → POST → SSE done 帧 → 成功后 hasUpdate 乐观 false，但新增的终态文案必须
// 常驻显示（「✓ 已更新到最新版本」），而不是 CTA 块整体消失留空白。
if (ctaAutoAppeared) {
  await dpage2.locator(".pcard", { hasText: "code-review" }).click();
  await dpage2.waitForSelector("header h1", { timeout: 5000 });
  await dpage2.locator(".cta").click();
  const doneNote = dpage2.getByText("已更新到最新版本");
  const doneShown = await doneNote
    .waitFor({ timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  ok(doneShown, "D8 更新成功显示终态文案（「✓ 已更新到最新版本」）");
  ok((await dpage2.locator(".cta").count()) === 0, "D9 更新成功后更新按钮退场（CTA 不残留）");
  // D12：更新成功返回列表，「有更新」chip 随乐观置 false 同步消失（列表与详情同一份缓存）。
  await dpage2.locator("header button", { hasText: "插件" }).first().click();
  await dpage2.waitForTimeout(500);
  const updChipGone =
    (await dpage2.evaluate(() =>
      [...document.querySelectorAll(".pcard .upd")]
        .filter((el) => !el.classList.contains("off"))
        .every((el) => !el.closest(".pcard")?.textContent?.includes("code-review")),
    )) || false;
  ok(updChipGone, "D12 更新成功返回列表，「有更新」chip 已从卡上消失");
} else {
  ok(false, "D8 更新成功显示终态文案（前置 D5 未通过，跳过点击）");
  ok(false, "D9 更新成功后更新按钮退场（前置 D5 未通过，跳过点击）");
  ok(false, "D12 更新成功返回列表 chip 消失（前置 D5 未通过，跳过）");
}
await detailCtx.close();

// ── Part 9: 可用更新清单页（2026-11-12：组头「n 个更新 ›」→ /plugins/updates 逐项/批量更新；
// 2026-11-13 §6.18 App Store 反馈范式：就地进度环 / 队列编排 / 完成出列过渡 / 检测 spinner）──
console.log("Part 9: /plugins/updates 清单页（黄提示 + 就地环 + 排队 + 出列过渡 + 检测 spinner）");
const updCtx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
// §6.18 mock：双项 {code-review, tdd}（顺序 = 服务端数组顺序）；检测帧延迟 800ms /
// 更新帧延迟 1200ms —— 给 spinner / 排队态 / 完成相位留观察窗（无延迟则一帧全绿、相位瞬逝，
// 断言全靠运气）。每项更新独立 taskId（task-upd-N）= 独立 EventSource，模拟真实逐项推进。
const M6_CHECK_DELAY_MS = 800;
const M6_UPDATE_DELAY_MS = 1200;
const M6_UPDATES_TWO = [
  { name: "code-review", hasUpdate: true, manageable: true },
  { name: "tdd", hasUpdate: true, manageable: true },
];
// setupM6Mocks 后注册（Playwright route LIFO 后注册优先）：检测帧延迟 + 双项；更新按
// POST 序发 task-upd-N；install 帧保持立即（Part 9 不装东西，仅兜住分流完整性）。
async function registerUpdMocksWith(page, updatePosts) {
  await setupM6Mocks(page);
  let updSeq = 0;
  await page.route("**/api/skills/task/*/events", (r) => {
    const taskId = r
      .request()
      .url()
      .match(/\/api\/skills\/task\/([^/]+)\/events/)?.[1];
    const fulfillFrame = (frame) =>
      r.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify(frame)}\n\n`,
      });
    if (taskId === "task-m6-upd") {
      return setTimeout(
        () =>
          fulfillFrame({
            taskId,
            status: "done",
            kind: "check",
            updates: M6_UPDATES_TWO,
          }),
        M6_CHECK_DELAY_MS,
      );
    }
    if (taskId?.startsWith("task-upd-")) {
      return setTimeout(
        () => fulfillFrame({ taskId, status: "done", kind: "update" }),
        M6_UPDATE_DELAY_MS,
      );
    }
    return fulfillFrame({
      taskId: "task-m6",
      status: "done",
      kind: "install",
      skill: INSTALLED_SKILLS[0],
    });
  });
  await page.route("**/api/skills/update", (r) => {
    updSeq += 1;
    updatePosts.push(JSON.parse(r.request().postData() ?? "{}"));
    return r.fulfill(json({ taskId: `task-upd-${updSeq}`, status: "running" }));
  });
}
const p3 = await updCtx.newPage();
const updatePosts = [];
await registerUpdMocksWith(p3, updatePosts);
await login(p3);
await p3.goto(`${ORIGIN}/plugins`);
await p3.waitForSelector(".pcard", { timeout: 10000 });
// U10 检测 spinner（§6.18④）：手动检测的 800ms 窗口内组头检查钮「检查中…」带旋转环
//（border-current 跟随按钮文字色，这里只断接线：.animate-spin 在场）。
await p3.locator(".psect button.r", { hasText: "检查更新" }).click();
const checkSpin = await p3
  .locator(".psect button.r", { hasText: "检查中" })
  .locator(".animate-spin")
  .waitFor({ timeout: 3000 })
  .then(() => true)
  .catch(() => false);
ok(checkSpin, "U10 检测中组头检查钮「检查中…」带 spinner");
const yellowChip = p3.getByRole("button", { name: "2 个更新 ›" });
const yellowShown = await yellowChip
  .waitFor({ timeout: 8000 })
  .then(() => true)
  .catch(() => false);
ok(yellowShown, "U1 检测出更新后组头出现黄色「2 个更新 ›」提示");
if (yellowShown) {
  await yellowChip.click();
  await p3.waitForURL(/\/plugins\/updates/, { timeout: 5000 });
  ok(p3.url().includes("/plugins/updates"), `U2 点击黄色提示进清单页（URL ${p3.url()}）`);
  ok(
    (await p3.getByRole("heading", { level: 1, name: "可用更新" }).count()) === 1,
    "U3 清单页标题「可用更新」",
  );
  const crBtn = p3.locator(".pcard", { hasText: "code-review" }).locator("button.upd");
  const tddBtn = p3.locator(".pcard", { hasText: "tdd" }).locator("button.upd");
  await crBtn.waitFor({ timeout: 5000 });
  // 可见面文字精确断言（textContent 含隐藏 sizer「更新中…」，子串 hasText 恒真不构成断言）：
  // 读非 .upd-s 的 face span。
  const faceOf = (btn) =>
    btn.evaluate((el) =>
      [...el.querySelectorAll("span:not(.upd-s)")].map((s) => s.textContent ?? "").join("|"),
    );
  ok(
    (await faceOf(crBtn)) === "更新" && (await tddBtn.count()) === 1,
    "U4 双项卡内单项「更新」钮在场（初始面文字「更新」）",
  );
  const backShown = (await p3.locator("[data-nav-bar] button[aria-label]").count()) === 1;
  ok(backShown, "U7 返回钮在场（PluginNav 单源）");
  // U8 就地进度环（§6.18①）：sizer 锁宽——点「全部更新」前后按钮宽度逐像素相等 +
  // 环（.animate-spin）在按钮内。（单项/批量共用同一 mutateAsync→markDone 相位链，
  // 环态就地性同源；单项点击路径由 U4 在场 + 真机验收覆盖。）
  const widthBefore = (await crBtn.boundingBox())?.width;
  await p3.getByRole("button", { name: "全部更新" }).click();
  await crBtn.locator(".animate-spin").waitFor({ timeout: 3000 });
  const widthDuring = (await crBtn.boundingBox())?.width;
  ok(
    widthBefore !== undefined &&
      widthDuring !== undefined &&
      Math.abs(widthDuring - widthBefore) < 0.5,
    `U8 进度环就地形变（点击前 ${widthBefore}px = 环态 ${widthDuring}px，逐像素相等）`,
  );
  // U9 队列编排（§6.18②）：批量中非当前项「排队中…」弱化（失败项排除语义由失败路径
  // 单测覆盖，此处验证常规队列展示）——直接等目标态（.queued + 排队中文字）。
  const queuedShown = await p3
    .locator("button.upd.queued", { hasText: "排队中" })
    .waitFor({ timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  ok(queuedShown, "U9 批量中非当前项「排队中…」+ .queued 弱化态");
  // U11 完成交叠（§6.18③）：第一项 done 后绿 tint + ✓ 持留窗内，第二项已转环、第二次
  // POST 已发（串行队列推进的交叠瞬间）。
  const doneShown = await p3
    .locator(".pcard.done", { hasText: "code-review" })
    .waitFor({ timeout: 4000 })
    .then(() => true)
    .catch(() => false);
  if (doneShown) {
    // computed bg 与 --tint-green 数值硬比对：token 计算值可能序列化为 #hex8（Chromium 对
    // 自定义属性的计算值序列化，#34c7591f = rgb(52 199 89 / 0.12)），与 computed rgba 写法
    // 不同但数值一致——归一为 "r,g,b,α" 比对（α toFixed(2) 吸收 1/255 量化差）。
    const parseColor = (s) => {
      const t = s.trim();
      const hex = t.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
      if (hex) {
        const a = hex[2] ? parseInt(hex[2], 16) : 255;
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
        return `${r},${g},${b},${(a / 255).toFixed(2)}`;
      }
      const n = t.match(/[\d.]+/g)?.map(Number) ?? [];
      return `${n[0]},${n[1]},${n[2]},${(n[3] ?? 1).toFixed(2)}`;
    };
    // tint 过渡（--duration-fast ≈120ms）期间读值是插值色 ≠ token——有界重试到过渡收敛
    //（相等即过，上限 ~300ms；exit 相位不动 bg，超 hold 窗仍成立）。
    const doneRow = p3.locator(".pcard.done", { hasText: "code-review" });
    const tintToken = await p3.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--tint-green"),
    );
    let doneBg = null;
    for (let i = 0; i < 20; i++) {
      doneBg = await doneRow.evaluate((el) => getComputedStyle(el).backgroundColor);
      if (parseColor(doneBg) === parseColor(tintToken)) break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    ok(
      doneBg !== null && parseColor(doneBg) === parseColor(tintToken),
      `U11a 完成行绿 tint computed 与 token 一致（${doneBg} vs ${tintToken.trim()}）`,
    );
    const doneBtn = p3.locator(".pcard.done", { hasText: "code-review" }).locator("button.upd");
    ok(((await doneBtn.textContent()) ?? "").includes("✓"), "U11b 完成行按钮显 ✓（持留窗内）");
    const tddSpinNow = (await tddBtn.locator(".animate-spin").count()) === 1;
    ok(tddSpinNow, "U11c 完成交叠：第二项同帧已转环（队列推进）");
    ok(
      updatePosts.length === 2 && updatePosts[1].name === "tdd",
      `U11d 完成交叠：第二次 POST 已发（实际 ${JSON.stringify(updatePosts.map((p) => p.name))}）`,
    );
  } else {
    ok(false, "U11a 完成行绿 tint（前置 .pcard.done 未出现，跳过）");
    ok(false, "U11b 完成行按钮显 ✓（前置未通过，跳过）");
    ok(false, "U11c 完成交叠第二项转环（前置未通过，跳过）");
    ok(false, "U11d 完成交叠第二次 POST（前置未通过，跳过）");
  }
  // U12 塌缩出列（§6.18③）：持留 400ms + 塌缩 150ms 后行 DOM 移除（硬闸）。
  const crGone = await p3
    .locator(".pcard", { hasText: "code-review" })
    .waitFor({ state: "detached", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  ok(crGone, "U12 完成行持留后塌缩出列（DOM 移除硬闸）");
  const emptied = await p3
    .getByText("没有待更新的技能")
    .waitFor({ timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  ok(emptied, "U5 全部更新完成后成功项出列（清单转空态）");
  ok(
    updatePosts.length === 2 &&
      updatePosts[0].name === "code-review" &&
      updatePosts[0].agent === "claude-code" &&
      updatePosts[1].name === "tdd" &&
      updatePosts[1].agent === "claude-code",
    `U6 批量更新请求恰 2 次、顺序 [code-review, tdd]、payload 正确（实际 ${JSON.stringify(updatePosts)}）`,
  );
} else {
  ok(false, "U2 点击黄色提示进清单页（前置 U1 未通过，跳过）");
  ok(false, "U3 清单页标题「可用更新」（前置 U1 未通过，跳过）");
  ok(false, "U4 双项卡内单项「更新」钮在场（前置 U1 未通过，跳过）");
  ok(false, "U7 返回钮在场（前置 U1 未通过，跳过）");
  ok(false, "U8 进度环就地形变（前置 U1 未通过，跳过）");
  ok(false, "U9 批量排队弱化态（前置 U1 未通过，跳过）");
  ok(false, "U11a 完成行绿 tint（前置 U1 未通过，跳过）");
  ok(false, "U11b 完成行按钮显 ✓（前置 U1 未通过，跳过）");
  ok(false, "U11c 完成交叠第二项转环（前置 U1 未通过，跳过）");
  ok(false, "U11d 完成交叠第二次 POST（前置 U1 未通过，跳过）");
  ok(false, "U12 完成行塌缩出列（前置 U1 未通过，跳过）");
  ok(false, "U5 全部更新完成清单转空态（前置 U1 未通过，跳过）");
  ok(false, "U6 批量更新请求恰 2 次顺序正确（前置 U1 未通过，跳过）");
}
// U13（§6.18④）深链：同 context 新 page（cookie 已共享，免 login）直达 /plugins/updates
// ——缓存空触发自动检测（useAutoCheckSkillUpdates），整页「检查中」分支带 spinner；帧回后
// 渲染双项清单（auto-check 链路完整闭合）。
const p4 = await updCtx.newPage();
await registerUpdMocksWith(p4, []);
await p4.goto(`${ORIGIN}/plugins/updates`);
const pageSpin = await p4
  .locator("p", { hasText: "检查中" })
  .locator(".animate-spin")
  .waitFor({ timeout: 3000 })
  .then(() => true)
  .catch(() => false);
ok(pageSpin, "U13 深链清单页自动检测时整页「检查中」带 spinner");
const deepList = await p4
  .locator(".pcard", { hasText: "tdd" })
  .waitFor({ timeout: 5000 })
  .then(() => true)
  .catch(() => false);
ok(deepList, "U13b 深链自动检测完成后渲染双项清单");
await updCtx.close();

// ── Part 10: 桌面添加 MCP = glisse Modal（2026-12-09 用户裁决容器分流）────────
// 同一 AddMcpServerDialog：移动 = 底部 sheet（Part 4），桌面 = Modal（表单/面板语义）。
// 断言：dialog.lg-modal[open] 在场 + 字段单源（stabseg/kfield 同 Part 4 口径）+
// footer 提交 payload。POST 计数取 delta（前面 Part 已消费过 mcpAddPosts）。
console.log("Part 10: 桌面添加 MCP = glisse Modal（字段单源 + footer 提交）");
const addModalCtx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
const dpage3 = await addModalCtx.newPage();
await setupM6Mocks(dpage3);
await login(dpage3);
await dpage3.goto(`${ORIGIN}/plugins`);
await dpage3.waitForSelector(".psect", { timeout: 10000 });
const mcpAddPostsBefore = mcpAddPosts.length;
await dpage3
  .locator(".psect", { hasText: "MCP 服务器" })
  .locator("button.r", { hasText: "＋ 添加" })
  .click();
await dpage3.waitForSelector("dialog.lg-modal[open] .lg-modal-card", { timeout: 5000 });
ok(
  (await dpage3.locator("dialog.lg-modal[open] .lg-sheet-title").textContent())?.includes(
    "添加 MCP",
  ) === true,
  "Modal 标题「添加 MCP 服务器」",
);
ok(
  (await dpage3.locator("dialog.lg-modal[open] .lg-modal-footer button").count()) === 2,
  "footer = 取消 / 添加两钮（无右上角 ✕）",
);
ok(
  (await dpage3.locator("dialog.lg-modal[open] .stabseg button").count()) === 3,
  "stabseg = 3 段（字段单源）",
);
ok(
  (await dpage3.locator("dialog.lg-modal[open] input.kfield").count()) === 3,
  "stdio 字段：名称/命令/参数 = 3",
);
await dpage3.locator("dialog.lg-modal[open] input.kfield").first().fill("docs-mcp");
await dpage3.locator('dialog.lg-modal[open] input[aria-label="命令"]').fill("npx");
await dpage3.locator("dialog.lg-modal[open] .lg-modal-footer button", { hasText: "添加" }).click();
await dpage3.waitForFunction(
  () => document.querySelectorAll("dialog.lg-modal[open]").length === 0,
  null,
  { timeout: 5000 },
);
ok(
  mcpAddPosts.length - mcpAddPostsBefore === 1,
  `POST /api/mcp/add 恰 +1（实际 delta ${mcpAddPosts.length - mcpAddPostsBefore}）`,
);
if (mcpAddPosts.length - mcpAddPostsBefore === 1) {
  const body = mcpAddPosts[mcpAddPosts.length - 1];
  ok(body.name === "docs-mcp" && body.type === "stdio", "桌面 payload name/type 正确");
}
await addModalCtx.close();

// ── Part 11: 桌面 MCP 市场详情 + 安装浮层分流（2026-12-11 反馈②③）──────────
// 同一 MobileMcpDetail：桌面 = MainPageShell 头 + 限宽列，无内层 PluginNav；市场态 =
// registry 详情 + 安装 CTA。安装浮层按内容复杂度分流（2026-12-12 定案）：技能安装
//（简单确认）= glisse Dialog 居中；MCP 安装（复杂表单）= glisse Modal；桌面全程
// 无 .lg-sheet。技能市场条目用 acme-tools/skills/code-review——docs-writer 已在 Part 5
// 装过（INSTALLED_SKILLS 模块级共享，复合键 source+name 判定已装会翻已装态）。
console.log("Part 11: 桌面 MCP 市场详情 + 安装浮层分流（Dialog/Modal 居中几何）");
const marketCtx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
const dpage4 = await marketCtx.newPage();
await setupM6Mocks(dpage4);
await login(dpage4);

// 桌面技能市场详情 → 安装确认 = glisse Dialog（居中，非底部 sheet）。
await dpage4.goto(
  `${ORIGIN}/plugins/skill/code-review?marketSource=acme-tools%2Fskills&marketSkillId=code-review`,
);
await dpage4.waitForSelector(".cta", { timeout: 10000 });
ok(
  (await dpage4.locator("[data-nav-bar]").count()) === 0,
  "D-M1 桌面技能市场详情无内层 PluginNav（MainPageShell 单头）",
);
await dpage4.locator(".cta").click();
await dpage4.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
{
  // glisse dialog 元素本身是全屏容器（rect = 视口），卡片是内层 .lg-dialog-card。
  const geo = await dpage4.evaluate(() => {
    const card = document.querySelector("dialog.lg-dialog[open] .lg-dialog-card");
    if (!card) return null;
    const r = card.getBoundingClientRect();
    return {
      cx: r.left + r.width / 2,
      height: r.height,
      top: r.top,
      vh: window.innerHeight,
      vw: window.innerWidth,
    };
  });
  ok(
    geo != null &&
      geo.top > geo.vh * 0.15 &&
      geo.top + geo.height < geo.vh * 0.9 &&
      Math.abs(geo.cx - geo.vw / 2) < 8,
    `D-M2 技能安装确认 = glisse Dialog 居中（top ${Math.round(geo?.top ?? -1)}px / 高 ${Math.round(
      geo?.height ?? -1,
    )}px / 水平偏差 ${geo ? Math.round(geo.cx - geo.vw / 2) : -1}px）`,
  );
  const dlgText = (await dpage4.locator("dialog.lg-dialog[open]").textContent()) ?? "";
  ok(dlgText.includes("acme-tools/skills"), "Dialog 含市场来源章（复合键未装条目）");
}
ok(
  (await dpage4.locator("dialog.lg-sheet[open]").count()) === 0,
  "D-M3 桌面技能安装无底部 sheet（反馈③ 形态修正）",
);
await dpage4.locator("dialog.lg-dialog[open]").getByRole("button", { name: "取消" }).click();
await dpage4.waitForFunction(
  () => document.querySelectorAll("dialog.lg-dialog[open]").length === 0,
  null,
  { timeout: 5000 },
);
ok(true, "D-M4 Dialog 取消后关闭");

// 桌面 MCP 市场详情：registry 详情 + 配置卡 + 安装 = glisse Modal。
await dpage4.goto(
  `${ORIGIN}/plugins/mcp/docs-server?marketRegistryName=${encodeURIComponent(
    "io.github.acme/docs-server",
  )}`,
);
await dpage4.waitForSelector(".cfg", { timeout: 10000 });
ok(
  (await dpage4.locator("[data-nav-bar]").count()) === 0,
  "D-M5 桌面 MCP 市场详情无内层 PluginNav",
);
ok(
  (await dpage4.locator("header h1").first().textContent())?.trim() === "docs-server",
  "D-M6 mainPage h1 = registry 条目名（mono）",
);
ok(
  (await dpage4.locator(".dchip", { hasText: "官方 Registry" }).count()) === 1,
  "D-M7 身份卡 Registry 章",
);
{
  const cfgText = (await dpage4.locator(".cfg").textContent()) ?? "";
  ok(
    cfgText.includes("http") && cfgText.includes("https://mcp.acme.example/docs"),
    "配置卡含 remote 传输 + URL",
  );
}
await dpage4.locator(".cta").click();
await dpage4.waitForSelector("dialog.lg-modal[open] .lg-modal-card", { timeout: 5000 });
{
  const geo = await dpage4.evaluate(() => {
    const card = document.querySelector("dialog.lg-modal[open] .lg-modal-card");
    if (!card) return null;
    const r = card.getBoundingClientRect();
    return {
      cx: r.left + r.width / 2,
      height: r.height,
      top: r.top,
      vh: window.innerHeight,
      vw: window.innerWidth,
    };
  });
  ok(
    geo != null && geo.top > geo.vh * 0.05 && Math.abs(geo.cx - geo.vw / 2) < 8,
    `D-M8 MCP 安装表单 = glisse Modal 居中（card top ${Math.round(geo?.top ?? -1)}px / 高 ${Math.round(
      geo?.height ?? -1,
    )}px）`,
  );
  ok(
    (await dpage4.locator("dialog.lg-modal[open] .lg-sheet-panel").count()) === 0 &&
      (await dpage4.locator("dialog.lg-sheet[open]").count()) === 0,
    "D-M9 桌面 MCP 安装无底部 sheet 容器",
  );
  ok(
    (await dpage4.locator("dialog.lg-modal[open] .stabseg button").count()) === 2,
    "Modal 作用域 stabseg = 2 段（全局｜本项目，字段单源）",
  );
}
await dpage4.locator("dialog.lg-modal[open] .lg-modal-footer button", { hasText: "取消" }).click();
await dpage4.waitForFunction(
  () => document.querySelectorAll("dialog.lg-modal[open]").length === 0,
  null,
  { timeout: 5000 },
);
ok(true, "D-M10 Modal 取消后关闭");
await marketCtx.close();

// ── 汇总 ───────────────────────────────────────────────────────────────────
console.log(`\n${passCount} pass, ${failCount} fail`);
await browser.close();
process.exit(failCount > 0 ? 1 : 0);
