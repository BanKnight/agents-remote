// 探针：Git 面板「查看分支」上下文（2026-12 结构化改版的行为面）。
//
// 结构单源见 design_spec §4.4 / redesign-v2 §6.40：Git 根以「查看的分支」为根上下文——
// 切换分支只是视图切换（不 checkout），工作区与上游差异只属于实际检出的 HEAD。
//
// 覆盖：
//   Part 1 HEAD 视图：分支行无副行；工作区改动 + 上游两行摘要（↑2 / ↓1）在场；
//     最近提交 = HEAD 历史。
//   Part 2 上游展开：↑ 行展开 2 条 .gitsub；↓ 行展开 1 条（同刻只展开一段）；
//     再点收起。
//   Part 3 查看其它分支：分支页选 feature → 回根后分支行副行「本地在 main」、
//     工作区 / 提交动作 / 上游段隐藏、只读说明出现、历史跟随 feature（log?branch=feature）。
//   Part 4 选回检出分支：工作区 / 上游恢复、副行消失。
//   Part 5 分支被删除：外部 checkout + branches 列表变化（轮询失效）→ 查看上下文回退 HEAD，
//     分支行跟随新 HEAD，工作区恢复。
//
// 全 mock（proj1 不依赖真实项目数据）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-git-branch-context.mjs

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = "proj1";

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

const commit = (hash, message) => ({
  hash,
  message,
  author: "tester",
  relativeTime: "2 小时前",
  isoDate: "2026-12-04",
});

// ── 可变 mock 状态（Part 5 用于模拟外部 checkout + 分支删除）──────────────────
let headBranch = "main";
// 8 个分支（>6）→ 根页截前 5 +「全部分支」入口出现，03v 分支页可达（本探针覆盖 L3 选择）；
// 小仓库「全部内联、无入口」的断言在 probe-tool-panels-apple（2 分支）。
let branches = [
  { name: "main", type: "local", isCurrent: true, upstream: "origin/main", ahead: 2, behind: 1 },
  {
    name: "feature",
    type: "local",
    isCurrent: false,
    upstream: "origin/feature",
    ahead: 1,
    behind: 0,
  },
  ...["alpha", "beta", "gamma", "delta", "epsilon", "zeta"].map((name) => ({
    name,
    type: "local",
    isCurrent: false,
    upstream: null,
    ahead: 0,
    behind: 0,
  })),
];
const logCalls = [];

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(800);
}

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [projectName], candidates: [] })),
  );
  // WS 帧与 REST 同源（verification.md 铁律）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [] }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/mcp$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/projects\/proj1\/agent-sessions\?.*$/, (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions\?.*$/, (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/projects\/proj1\/files(\?.*)?$/, (r) =>
    r.fulfill(json({ entries: [], path: "" })),
  );
  await page.route(/\/api\/projects\/proj1\/files\/search(?:\?.*)?$/, (r) =>
    r.fulfill(json({ matches: [], truncated: false })),
  );
  await page.route(/\/api\/projects\/proj1\/git\/diff$/, (r) =>
    r.fulfill(
      json({
        repository: true,
        projectName,
        branch: { name: headBranch, upstream: "origin/main", ahead: 2, behind: 1 },
        files: [
          {
            path: "src/index.ts",
            status: "modified",
            scope: "worktree",
            addedLines: 4,
            removedLines: 1,
          },
          {
            path: "src/new.ts",
            status: "added",
            scope: "staged",
            addedLines: 6,
            removedLines: null,
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/git\/log(?:\?.*)?$/, (r) => {
    const branch = new URL(r.request().url()).searchParams.get("branch") ?? "";
    logCalls.push(branch);
    const isFeature = branch === "feature";
    r.fulfill(
      json({
        branch: branch || headBranch,
        total: 2,
        commits: isFeature
          ? [commit("fff2222", "feature 分支提交"), commit("eee3333", "feature 早期提交")]
          : [commit("aaa1111", "HEAD 最新提交"), commit("bbb4444", "HEAD 早期提交")],
      }),
    );
  });
  await page.route(/\/api\/projects\/proj1\/git\/ahead-behind$/, (r) =>
    r.fulfill(
      json({
        branch: headBranch,
        upstream: "origin/main",
        ahead: 2,
        behind: 1,
        aheadCommits: [commit("aaa1111", "待推送一"), commit("aaa2222", "待推送二")],
        behindCommits: [commit("bbb1111", "待拉取一")],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/git\/branches(?:\?.*)?$/, (r) =>
    r.fulfill(json({ current: headBranch, branches })),
  );
  await page.route(/\/api\/projects\/proj1\/wiki$/, (r) => r.fulfill(json({ pages: [] })));
  await page.route(/\/api\/projects\/proj1\/wiki\/search(?:\?.*)?$/, (r) =>
    r.fulfill(json({ matches: [], truncated: false })),
  );
  await page.route(/\/api\/projects\/proj1\/pages\/config$/, (r) =>
    r.fulfill(json({ config: { schemaVersion: 1, roots: [] } })),
  );
}

// 桌面检视器面（`[data-desktop-inspector]` 限定）：路由切换瞬间移动工作台也可能短暂
// 挂载同名 tab body，不限定会命中两份。
const panel = (page) => page.locator('[data-desktop-inspector] [data-panel-tab-body="git"]');
// 根页分支列表里「查看中的分支」= aria-checked 的 radio 行（2026-12-06 第二轮：设置式
// 勾选列表；>6 个分支时截前 5 + 「全部分支」入口）。
const branchRow = (page) => panel(page).locator('[data-git-branch-row][aria-checked="true"]');
const readBranchRow = async (page) => {
  // 0 匹配时 locator.evaluate 抛异常会吞掉 FAIL 诊断，先判空。
  if ((await branchRow(page).count()) === 0) return null;
  return branchRow(page).evaluate((el) => ({
    title: el.querySelector(".tt")?.textContent?.trim() ?? null,
    subtitle: el.querySelector(".st")?.textContent?.trim() ?? null,
  }));
};

async function openBranches(page) {
  await panel(page).locator("[data-git-branch-all]").click();
  await panel(page).locator('[data-role="l3-git-branches"]').waitFor({ timeout: 5000 });
}

async function selectBranch(page, name) {
  await panel(page).locator(`[data-branch-row="${name}"]`).click();
  await panel(page)
    .locator(`[data-git-branch-row="${name}"][aria-checked="true"]`)
    .waitFor({ timeout: 5000 });
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  await setupMocks(page);
  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await login(page);

  await page.goto(`${ORIGIN}/projects/${projectName}?rightTab=git`);
  await panel(page).locator("[data-git-branch-row]").first().waitFor({ timeout: 15000 });
  // 首条可能是 diff.branch 合成的 HEAD 行；等 branches 完整列表到齐（≥2）再断言预览。
  await page.waitForFunction(
    () => {
      const body = document.querySelector('[data-desktop-inspector] [data-panel-tab-body="git"]');
      return body && body.querySelectorAll("[data-git-branch-row]").length >= 2;
    },
    undefined,
    { timeout: 15000 },
  );

  // ── Part 1: HEAD 视图 ────────────────────────────────────────────────────
  console.log("Part 1: HEAD 视图（分支预览 / 工作区 / 上游两行）");
  let row = await readBranchRow(page);
  ok(row?.title === "main", `查看中的分支 = 检出分支（${row?.title}）`);
  ok(row?.subtitle === null, `查看 HEAD 时无「本地在」副行（${row?.subtitle}）`);
  const previewNames = await panel(page)
    .locator("[data-git-branch-row]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-git-branch-row")));
  ok(
    previewNames.length === 5 && previewNames[0] === "main" && previewNames.includes("feature"),
    `8 分支 → 截前 5 行、查看中的分支在首位（实际 ${JSON.stringify(previewNames)}）`,
  );
  ok((await panel(page).locator("[data-git-branch-all]").count()) === 1, "「全部分支 ›」入口在场");
  ok(
    ((await panel(page).locator("[data-git-branch-all] .v").textContent()) ?? "").trim() === "8",
    "「全部分支」行尾 = 分支总数 8",
  );
  // glisse 会在按钮内附一份 aria-hidden 的 understudy 副本（玻璃抬升预绘），锚点须排除它。
  const commitBtns = await panel(page)
    .locator('[data-git-commit-action]:not([aria-hidden="true"])')
    .count();
  ok(commitBtns === 1, `工作区有改动 → 提交按钮在场（实际 ${commitBtns}）`);
  const sects = await panel(page).locator('[role="heading"][aria-level="2"]').allTextContents();
  ok(
    sects.map((s) => s.trim()).join("|") === "分支|工作区改动|上游|历史",
    `HEAD 视图段标题顺序（上游独立成组；实际 ${JSON.stringify(sects.map((s) => s.trim()))}）`,
  );
  // 上游统计进段标题右侧的 action 槽（2026-12-06 反馈①）：↑2 ↓1 同一个串。
  const upstreamStats = (
    await panel(page).locator("[data-list-collapse] .text-subhead").textContent()
  )?.trim();
  ok(upstreamStats === "↑2 ↓1", `上游段标题统计 ↑2 ↓1（${upstreamStats}）`);
  ok(
    (await panel(page).locator("[data-list-collapse]").getAttribute("aria-expanded")) === "false",
    "上游明细默认收起",
  );
  const headCommits = await panel(page).locator("[data-commit-row]").allTextContents();
  ok(
    headCommits.some((t) => t.includes("HEAD 最新提交")),
    "最近提交 = HEAD 历史（HEAD 最新提交）",
  );

  // ── Part 2: 上游明细展开 ──────────────────────────────────────────────────
  console.log("Part 2: 上游明细展开（一张卡两个方向）");
  await panel(page).locator("[data-list-collapse]").click();
  // 明细走 /git/ahead-behind（展开才请求）——等 mock 响应回来再读，不靠固定 sleep。
  await panel(page)
    .locator(".gitsub")
    .nth(2)
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  let subs = await panel(page).locator(".gitsub").allTextContents();
  ok(subs.length === 3, `两方向共 3 条明细（↑2 + ↓1；实际 ${subs.length}）`);
  ok(
    subs.filter((t) => t.includes("待推送")).length === 2 &&
      subs.some((t) => t.includes("待拉取一")),
    "明细含 ↑ 待推送 ×2 + ↓ 待拉取一",
  );
  const subLabels = await panel(page)
    .locator(".gitsub")
    .evaluateAll((els) =>
      els
        .map((el) => el.previousElementSibling)
        // 方向子标签 = 非交互 div（commit 行本身是 div.setrow，必须排除）。
        .filter((el) => el && el.tagName === "DIV" && !el.classList.contains("setrow"))
        .map((el) => el.textContent.trim()),
    );
  ok(
    subLabels.join("|") === "2 个提交待推送|1 个提交待拉取",
    `方向子标签（实际 ${JSON.stringify(subLabels)}）`,
  );
  ok(
    (await panel(page).locator("[data-list-collapse]").getAttribute("aria-expanded")) === "true",
    "标题行 aria-expanded=true",
  );
  await panel(page).locator("[data-list-collapse]").click();
  // 收起后内容常驻（grid 0fr 过渡需要可动画对象，design review H2）：断高度归零 + inert。
  await page.waitForFunction(
    () => {
      const wrap = document.querySelector('[data-panel-tab-body="git"] [data-collapsible-rows]');
      return wrap !== null && wrap.getBoundingClientRect().height < 1;
    },
    undefined,
    { timeout: 5000 },
  );
  ok(true, "再点收起 → 折叠高度归零（内容常驻、inert 摘焦点）");

  // ── Part 3: 查看其它分支 ─────────────────────────────────────────────────
  console.log("Part 3: 查看其它分支（视图上下文，不 checkout）");
  await openBranches(page);
  ok(
    ((await panel(page).locator('[data-branch-row="main"] .st').textContent()) ?? "").includes(
      "已检出",
    ),
    "分支页检出分支副行「已检出」",
  );
  await selectBranch(page, "feature");
  row = await readBranchRow(page);
  ok(row?.title === "feature", `分支行切换到 feature（${row?.title}）`);
  ok(
    row?.subtitle?.includes("本地在 main") === true,
    `非检出分支副行「本地在 main」（${row?.subtitle}）`,
  );
  ok(
    (await panel(page).locator('[data-git-commit-action]:not([aria-hidden="true"])').count()) === 0,
    "查看非检出分支 → 提交动作隐藏",
  );
  const fileRows = await panel(page).locator(".setrow > .sicon").count();
  ok(fileRows === 0, `查看非检出分支 → 工作区改动隐藏（实际 ${fileRows}）`);
  ok(
    (await panel(page).locator("[data-list-collapse]").count()) === 0,
    "查看非检出分支 → 上游差异隐藏",
  );
  const caption = (await panel(page).locator(".text-footnote").first().textContent())?.trim();
  ok(caption?.includes("仅在已检出的 main") === true, `非检出说明出现（${caption}）`);
  const featureCommits = await panel(page).locator("[data-commit-row]").allTextContents();
  ok(
    featureCommits.some((t) => t.includes("feature 分支提交")),
    "历史跟随查看分支（feature 分支提交）",
  );
  ok(logCalls.includes("feature"), `log 请求带 branch=feature（实际 ${JSON.stringify(logCalls)}）`);

  // ── Part 4: 预览行直接选回检出分支（不导航）──────────────────────────────
  console.log("Part 4: 预览行直接选回检出分支 → 工作区恢复");
  // 查看 feature 时预览首位 = feature，实际 HEAD main 次之；点预览行 = 就地切视图。
  await panel(page).locator('[data-git-branch-row="main"]').click();
  ok(
    (await panel(page).locator('[data-role="l3-git-branches"]').count()) === 0,
    "点预览行不导航（仍在 Git 根页）",
  );
  row = await readBranchRow(page);
  ok(row?.title === "main" && row?.subtitle === null, "回到 HEAD 视图（无「本地在」副行）");
  ok(
    (await panel(page).locator('[data-git-commit-action]:not([aria-hidden="true"])').count()) === 1,
    "工作区提交动作恢复",
  );
  ok((await panel(page).locator("[data-list-collapse]").count()) === 1, "上游段标题行恢复");

  // ── Part 5: 查看分支被删除 → 回退 HEAD ──────────────────────────────────
  console.log("Part 5: 分支删除兜底（外部 checkout + 轮询失效）");
  await openBranches(page);
  await selectBranch(page, "feature");
  ok((await readBranchRow(page))?.title === "feature", "先查看 feature");
  // 模拟外部 checkout 到 release，且 feature 已被删除：diff 轮询（10s）发现 HEAD 变化后
  // 失效 branches；branches 新列表无 feature → 查看上下文回退 HEAD。
  headBranch = "release";
  branches = [
    { name: "main", type: "local", isCurrent: false, upstream: "origin/main", ahead: 2, behind: 1 },
    {
      name: "release",
      type: "local",
      isCurrent: true,
      upstream: "origin/release",
      ahead: 0,
      behind: 0,
    },
  ];
  await page
    .waitForFunction(
      () =>
        document
          .querySelector(
            '[data-desktop-inspector] [data-panel-tab-body="git"] [data-git-branch-row][aria-checked="true"] .tt',
          )
          ?.textContent?.trim() === "release",
      undefined,
      { timeout: 25000 },
    )
    .catch(() => {});
  row = await readBranchRow(page);
  ok(row?.title === "release", `删除兜底：查看上下文回退新 HEAD release（${row?.title}）`);
  ok(row?.subtitle === null, "回退后不再显示「本地在」副行");
  ok(
    (await panel(page).locator('[data-git-commit-action]:not([aria-hidden="true"])').count()) === 1,
    "回退后工作区恢复可见",
  );
} finally {
  await browser.close();
}

console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
if (failCount > 0) process.exitCode = 1;
