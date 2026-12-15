// 探针：批B 三工具面板 Apple 列表语义（Git / Wiki / Pages，桌面右栏检视器面）。
//
// 覆盖批B（用户反馈「侧栏 Git / Wiki / Pages 没采用苹果设计组件」）的落地契约：
//   ① 三面板共用列表单源 `.sgroup/.setrow`（无 `.gacts/.crow/.wpg/.frow` 旧原语残留）；
//   ② 语义元素在场：段标签 .sect（13/400 ink-2）、状态徽章 .mk .badge、mono 路径、
//      +N/−M 增删计数 .gcount、披露箭头 .ar、副行 .st、值列 .v、行图标 .sicon；
//   ③ 几何跟面档：检视器 = compact（行 31 min / 内距 14 / 图标 17）；
//   ④ 分隔线只走内容区：::before left = row-inset(14) + row-lead(图标 17+12)、right = 14；
//   ⑤ Wiki 组头可折叠（aria-expanded 翻转、行数联动）；Pages 行 = 真链接 + 行内操作按钮
//      不触发行导航；
//   ⑥ Git 根结构 = 查看分支为根：分支行 → 工作区（改动 → 提交动作 → 上游段标题行）→
//      历史（最近提交 + 全部历史）；上游统计在段标题右侧、折叠明细在卡内默认收起，
//      推送 = 独立全宽 filled 主按钮 + 确认弹层（2026-12-06 反馈①②）。
//
// 只读探针（全 mock，无数据创建/删除）。密码自读不打印。
// 用法：bun scripts/probe-tool-panels-apple.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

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

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(800);
}

// git 数据：3 个改动文件（M/A/D，覆盖 +N −M / 单侧 / 另一侧三形态）+ 2 条提交。
const GIT_DIFF = {
  repository: true,
  projectName,
  branch: { name: "main", upstream: "origin/main", ahead: 1, behind: 0 },
  files: [
    {
      path: "src/index.ts",
      status: "modified",
      scope: "worktree",
      addedLines: 12,
      removedLines: 3,
    },
    { path: "src/new.ts", status: "added", scope: "staged", addedLines: 8, removedLines: null },
    {
      path: "old/notes.md",
      status: "deleted",
      scope: "worktree",
      addedLines: null,
      removedLines: 5,
    },
  ],
};
const GIT_LOG = {
  branch: "main",
  total: 2,
  commits: [
    {
      hash: "abc1234",
      message: "最新提交",
      author: "tester",
      relativeTime: "2 小时前",
      isoDate: "2026-12-04",
    },
    {
      hash: "def5678",
      message: "早期提交",
      author: "tester",
      relativeTime: "1 天前",
      isoDate: "2026-12-03",
    },
  ],
};
// wiki：core 组 2 页（行间分隔线样本）+ 未分组 1 页（组头折叠样本）。
const WIKI_INDEX = {
  pages: [
    { slug: "index-1", title: "架构总览", tags: ["core"], updated: "2026-12-04" },
    { slug: "guide", title: "开发指南", tags: ["core"], updated: "2026-12-03" },
    { slug: "intro", title: "介绍", tags: [], updated: "2026-12-02" },
  ],
};
// pages：public + token 两根（徽章两态 / mono URL / → fsDir）。第二根 URL 刻意超长：
// 窄右栏里 URL 必须截断（title 留全文）而徽章 shrink-0 完整可见——防「长 URL 把徽章裁掉」回归。
const LONG_URL_PATH = "/documentation/getting-started/installation-guide";
const PAGES_CONFIG = {
  config: {
    schemaVersion: 1,
    roots: [
      { urlPath: "/", fsDir: "site", auth: "public" },
      { urlPath: LONG_URL_PATH, fsDir: "site/dist", auth: "token" },
    ],
  },
};

// 推送成功后的世界：ahead 归零 → 上游段整段消失、推送按钮消失（断言不靠 mock 吐假数据，
// 而是模拟真实后端状态变化，让「成功后按钮自然消失」这条契约被真正走到）。
const pushState = { pushed: false };

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [projectName], candidates: [] })),
  );
  // WS 帧与 REST 同源（verification.md 铁律）：壳帧整体覆盖 overview 缓存。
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
  // 文件 tab（右栏常驻挂载）：空目录即可。
  await page.route(/\/api\/projects\/proj1\/files(\?.*)?$/, (r) =>
    r.fulfill(json({ entries: [], path: "" })),
  );
  await page.route(/\/api\/projects\/proj1\/files\/search(?:\?.*)?$/, (r) =>
    r.fulfill(json({ matches: [], truncated: false })),
  );
  await page.route(/\/api\/projects\/proj1\/git\/diff$/, (r) =>
    r.fulfill(
      json({
        ...GIT_DIFF,
        branch: { ...GIT_DIFF.branch, ahead: pushState.pushed ? 0 : 1 },
      }),
    ),
  );
  // 推送写接口：只允许 POST（与 commit/discard 同级 gate）。
  await page.route(/\/api\/projects\/proj1\/git\/push$/, (r) => {
    if (r.request().method() !== "POST") return r.fulfill({ status: 404, body: "" });
    pushState.pushed = true;
    return r.fulfill(json({ branch: "main", upstream: "origin/main", ahead: 0 }));
  });
  await page.route(/\/api\/projects\/proj1\/git\/log(?:\?.*)?$/, (r) => r.fulfill(json(GIT_LOG)));
  // 上游差异单一来源（HEAD）：ahead 1 / behind 0，commit 明细供展开态断言。
  await page.route(/\/api\/projects\/proj1\/git\/ahead-behind$/, (r) =>
    r.fulfill(
      json({
        branch: "main",
        upstream: "origin/main",
        ahead: pushState.pushed ? 0 : 1,
        behind: 0,
        aheadCommits: pushState.pushed
          ? []
          : [
              {
                hash: "aaa1111",
                message: "待推送提交",
                author: "tester",
                relativeTime: "3 小时前",
                isoDate: "2026-12-04",
              },
            ],
        behindCommits: [],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/git\/branches(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        current: "main",
        branches: [
          {
            name: "main",
            type: "local",
            isCurrent: true,
            upstream: "origin/main",
            ahead: pushState.pushed ? 0 : 1,
            behind: 0,
          },
          { name: "feature", type: "local", isCurrent: false, upstream: null, ahead: 0, behind: 0 },
        ],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/wiki$/, (r) => r.fulfill(json(WIKI_INDEX)));
  await page.route(/\/api\/projects\/proj1\/wiki\/search(?:\?.*)?$/, (r) =>
    r.fulfill(json({ matches: [], truncated: false })),
  );
  await page.route(/\/api\/projects\/proj1\/pages\/config$/, (r) => r.fulfill(json(PAGES_CONFIG)));
}

const browser = await chromium.launch();
try {
  const css = await verifyCssFlushed({
    origin: ORIGIN,
    expectClasses: ["setrow", "sgroup", "sicon", "gcount", "wref"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  // 右栏默认展开（收起态持久化默认 true）；深链 ?rightTab= 映射激活标签。
  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await login(page);

  // ── Part 1: Git 面板（工作区改动 / 最近提交 / 底部动作组）────────────────
  console.log("\nPart 1: Git 面板");
  await page.goto(`${ORIGIN}/projects/${projectName}?rightTab=git`);
  await page.waitForSelector('[data-panel-tab-body="git"] .setrow', { timeout: 15000 });
  // branches 查询依赖 diff 成功、至少晚一个往返；首条分支行可能是 diff.branch 合成的
  // HEAD 行。等完整列表（mock = main + feature）到齐再读预览 / 计数 / 行序。
  await page.waitForFunction(
    () => {
      const body = document.querySelector('[data-panel-tab-body="git"]');
      return body && body.querySelectorAll("[data-git-branch-row]").length >= 2;
    },
    undefined,
    { timeout: 15000 },
  );
  const git = await page.evaluate(() => {
    const cs = (el, pseudo) => getComputedStyle(el, pseudo);
    const body = document.querySelector('[data-panel-tab-body="git"]');
    const rows = [...body.querySelectorAll(".setrow")];
    const readRow = (row) => {
      const rect = row.getBoundingClientRect();
      const sep = cs(row, "::before");
      const title = row.querySelector(".tt");
      const sicon = row.querySelector(":scope > .sicon");
      return {
        text: row.textContent.trim(),
        height: +rect.height.toFixed(1),
        padLeft: cs(row).paddingLeft,
        padRight: cs(row).paddingRight,
        borderTopWidth: cs(row).borderTopWidth,
        radiusTop: cs(row).borderTopLeftRadius,
        radiusBottom: cs(row).borderBottomLeftRadius,
        title: title ? title.textContent.trim() : null,
        titleMono: title ? title.classList.contains("mono") : null,
        titleFont: title ? cs(title).fontFamily : null,
        titleColor: title ? cs(title).color : null,
        subtitle: row.querySelector(".st") ? row.querySelector(".st").textContent.trim() : null,
        subtitleColor: row.querySelector(".st") ? cs(row.querySelector(".st")).color : null,
        value: row.querySelector(".v") ? row.querySelector(".v").textContent.trim() : null,
        valueIcon: Boolean(row.querySelector(".v svg")),
        chevron: Boolean(row.querySelector(":scope > .ar svg")),
        iconW: sicon ? +sicon.getBoundingClientRect().width.toFixed(1) : null,
        iconH: sicon ? +sicon.getBoundingClientRect().height.toFixed(1) : null,
        sep:
          sep.content === "none"
            ? null
            : { left: sep.left, right: sep.right, height: sep.height, bg: sep.backgroundColor },
      };
    };
    // 改动行 / 提交详情行 = 独立图标列（IconTile → :scope > .sicon），徽章在 .mt 尾槽。
    const fileRows = rows.filter((r) => r.querySelector(":scope > .sicon"));
    const commitRows = rows.filter((r) => r.hasAttribute("data-commit-row"));
    const branchRows = [...body.querySelectorAll("[data-git-branch-row]")];
    const branchGroup = branchRows[0]?.closest('[role="radiogroup"]');
    const allBranchesRow = body.querySelector("[data-git-branch-all]");
    const actionBtn = body.querySelector('[data-git-commit-action]:not([aria-hidden="true"])');
    const upstreamToggle = body.querySelector("[data-list-collapse]");
    const pushBtn = body.querySelector('[data-git-push-action]:not([aria-hidden="true"])');
    const historyRow = body.querySelector("[data-git-all-history]");
    const pageTitle = body.querySelector(".git-page-title");
    const kindOf = (row) => {
      if (branchRows.includes(row)) return "branch";
      if (row === allBranchesRow) return "all-branches";
      if (row === historyRow) return "all-history";
      if (row.hasAttribute("data-commit-row")) return "commit";
      if (row.querySelector(":scope > .sicon")) return "file";
      return "other";
    };
    const cards = [...body.querySelectorAll(".sgroup:not(.plain)")];
    const bodyRect = body.getBoundingClientRect();
    // 主色 token 的实际 rgb（glisse filled 按钮背景 = var(--primary)）。
    const probe = document.createElement("div");
    probe.style.background = "var(--primary)";
    body.appendChild(probe);
    const primary = cs(probe).backgroundColor;
    probe.remove();
    return {
      title: pageTitle
        ? { display: cs(pageTitle).display, text: pageTitle.textContent.trim() }
        : null,
      sectionTitles: [...body.querySelectorAll('[role="heading"][aria-level="2"]')].map((el) => ({
        text: el.textContent.trim(),
        size: cs(el).fontSize,
        weight: cs(el).fontWeight,
        color: cs(el).color,
        padLeft: cs(el.parentElement).paddingLeft,
      })),
      bodyRect: { left: bodyRect.left, right: bodyRect.right, width: bodyRect.width },
      cards: cards.map((card) => {
        const r = card.getBoundingClientRect();
        return {
          left: +r.left.toFixed(1),
          right: +r.right.toFixed(1),
          width: +r.width.toFixed(1),
          radius: cs(card).borderTopLeftRadius,
        };
      }),
      primary,
      rowOrder: rows.map(kindOf),
      branches: branchRows.map((r) => ({
        ...readRow(r),
        checked: r.getAttribute("aria-checked"),
        role: r.getAttribute("role"),
        checkMark: Boolean(r.querySelector(":scope > .ar svg")),
        checkColor: r.querySelector(":scope > .ar svg")
          ? cs(r.querySelector(":scope > .ar svg")).color
          : null,
      })),
      branchGroupRole: branchGroup ? branchGroup.getAttribute("role") : null,
      allBranches: allBranchesRow ? readRow(allBranchesRow) : null,
      files: fileRows.map((r) => ({
        ...readRow(r),
        badge: r.querySelector(".mt .badge")
          ? r.querySelector(".mt .badge").textContent.trim()
          : null,
        badgeBg: r.querySelector(".mt .badge")
          ? cs(r.querySelector(".mt .badge")).backgroundColor
          : null,
        add: r.querySelector(".v .gcount .add")
          ? r.querySelector(".v .gcount .add").textContent.trim()
          : null,
        del: r.querySelector(".v .gcount .del")
          ? r.querySelector(".v .gcount .del").textContent.trim()
          : null,
        countFont: r.querySelector(".v .gcount")
          ? cs(r.querySelector(".v .gcount")).fontFamily
          : null,
      })),
      commits: commitRows.map((r) => ({
        ...readRow(r),
        // hash 的 mono 落在 .v 内层 span（value={<span className="font-mono">…}）。
        valueFont: r.querySelector(".v > *")
          ? cs(r.querySelector(".v > *")).fontFamily
          : r.querySelector(".v")
            ? cs(r.querySelector(".v")).fontFamily
            : null,
      })),
      action: actionBtn
        ? {
            text: actionBtn.textContent.trim(),
            tag: actionBtn.tagName,
            height: +actionBtn.getBoundingClientRect().height.toFixed(1),
            width: +actionBtn.getBoundingClientRect().width.toFixed(1),
            left: +actionBtn.getBoundingClientRect().left.toFixed(1),
            bg: cs(actionBtn).backgroundColor,
            color: cs(actionBtn).color,
            radius: cs(actionBtn).borderTopLeftRadius,
            fontSize: cs(actionBtn).fontSize,
            fontWeight: cs(actionBtn).fontWeight,
            icon: actionBtn.querySelector("svg")
              ? +actionBtn.querySelector("svg").getBoundingClientRect().width.toFixed(1)
              : null,
          }
        : null,
      upstream: upstreamToggle
        ? (() => {
            const rect = upstreamToggle.getBoundingClientRect();
            const stats = upstreamToggle.querySelector(".text-subhead");
            // rotate-90 落在 ShellIcon 外层 span（内层 svg 只有 size-full），量 span。
            const svg = upstreamToggle.querySelector("[data-shell-icon]");
            return {
              text: upstreamToggle.textContent.trim(),
              tag: upstreamToggle.tagName,
              height: +rect.height.toFixed(1),
              padLeft: cs(upstreamToggle).paddingLeft,
              expanded: upstreamToggle.getAttribute("aria-expanded"),
              // 统计在标题行右侧（action 槽），不是列表第一行。
              stats: stats ? stats.textContent.trim() : null,
              statsSize: stats ? cs(stats).fontSize : null,
              statsColor: stats ? cs(stats).color : null,
              chevron: svg
                ? {
                    w: +svg.getBoundingClientRect().width.toFixed(1),
                    transform: cs(svg).transform,
                    // 与标题行右缘的距离：应只差标题行自身右内距（控件贴右）。
                    rightGap: +(rect.right - svg.getBoundingClientRect().right).toFixed(1),
                  }
                : null,
              subCount: body.querySelectorAll(".gitsub").length,
            };
          })()
        : null,
      push: pushBtn
        ? {
            text: pushBtn.textContent.trim(),
            tag: pushBtn.tagName,
            height: +pushBtn.getBoundingClientRect().height.toFixed(1),
            width: +pushBtn.getBoundingClientRect().width.toFixed(1),
            left: +pushBtn.getBoundingClientRect().left.toFixed(1),
            bg: cs(pushBtn).backgroundColor,
            color: cs(pushBtn).color,
            radius: cs(pushBtn).borderTopLeftRadius,
            fontSize: cs(pushBtn).fontSize,
            fontWeight: cs(pushBtn).fontWeight,
            icon: pushBtn.querySelector("svg")
              ? +pushBtn.querySelector("svg").getBoundingClientRect().width.toFixed(1)
              : null,
          }
        : null,
      allHistory: historyRow ? readRow(historyRow) : null,
      groupedCards: cards.length,
      // 2026-12-16：行原语单源 `.setrow` 反向锁的配套正向断言（旧原语 0 之外，
      // 现行原语必须在场——否则「旧形态没了」也可能只是「什么都没有」）。
      setrow: body.querySelectorAll(".setrow").length,
      legacy: {
        gacts: body.querySelectorAll(".gacts").length,
        crow: body.querySelectorAll(".crow").length,
        wpg: body.querySelectorAll(".wpg").length,
        frow: body.querySelectorAll(".frow").length,
        githead: body.querySelectorAll(".githead").length,
        gitsub: body.querySelectorAll(".gitsub").length,
      },
    };
  });

  ok(
    git.title === null,
    `G1 面板无页级 large title（2026-12-06 反馈④；实际 ${JSON.stringify(git.title)}）`,
  );
  ok(
    git.sectionTitles.length === 4 &&
      git.sectionTitles.map((s) => s.text).join("|") === "分支|工作区改动|上游|历史",
    `G2 四个段标题 = 分支 / 工作区改动 / 上游 / 历史（反馈⑤：上游独立成组；实际 ${JSON.stringify(
      git.sectionTitles.map((s) => s.text),
    )}）`,
  );
  ok(
    git.sectionTitles.every((s) => s.size === "15px" && s.weight === "600"),
    `G3 段标题 15/600（桌面 title-3-compact；实际 ${git.sectionTitles
      .map((s) => `${s.size}/${s.weight}`)
      .join(" ")}）`,
  );
  ok(
    git.sectionTitles.length === 4 &&
      git.files.length > 0 &&
      git.sectionTitles.every((s) => s.padLeft === "16px") &&
      git.sectionTitles.every((s) => s.color === git.sectionTitles[0].color),
    `G4 段标题左缘 16、四段同色（实际 ${git.sectionTitles.map((s) => s.padLeft).join(" / ")}）`,
  );
  ok(
    git.sectionTitles.length > 0 &&
      git.files.length > 0 &&
      git.sectionTitles[0].color === git.files[0].titleColor,
    "G5 段标题与行标题同为主 ink（层级靠字号/字重，不靠降色）",
  );
  ok(
    git.groupedCards === 4,
    `G6 四个分组卡（分支 / 改动 / 上游 / 历史；实际 ${git.groupedCards}）`,
  );
  ok(
    git.cards.every((c) => Math.abs(c.left - (git.bodyRect.left + 16)) < 1) &&
      git.cards.every((c) => Math.abs(git.bodyRect.right - c.right - 16) < 1) &&
      git.cards.every((c) => c.radius !== "0px"),
    `G7 分组卡左右外边距 16 + 圆角（实际 left=${git.cards
      .map((c) => c.left)
      .join("/")} right=${git.cards.map((c) => c.right).join("/")}）`,
  );

  // 根上下文 = 查看的分支（默认 HEAD）：≤6 个分支全部内联（反馈②，mock = 2 个）。
  ok(git.branches.length === 2, `G8 分支全内联（≤6 不截断；实际 ${git.branches.length}）`);
  ok(
    git.branches[0]?.title === "main" &&
      git.branches[0]?.checked === "true" &&
      git.branches[0]?.value === "↑1 ↓0",
    `G9 首行 = 查看中的 main + aria-checked + ↑1 ↓0（实际 ${git.branches[0]?.title} / checked ${git.branches[0]?.checked} / ${git.branches[0]?.value}）`,
  );
  ok(
    git.branchGroupRole === "radiogroup" &&
      git.branches.every((b) => b.role === "radio") &&
      git.branches.filter((b) => b.checked === "true").length === 1,
    `G10a 分支 = 设置式单选列表（radiogroup + role=radio + 单一 checked；实际 group ${git.branchGroupRole} / rows ${git.branches
      .map((b) => `${b.role}:${b.checked}`)
      .join(" ")}）`,
  );
  ok(
    git.branches[0]?.checkMark === true &&
      git.branches[0]?.checkColor === git.primary &&
      git.branches[1]?.checkMark === false,
    `G10b 选中行 accent ✓、未选中无 ✓（实际 ${git.branches[0]?.checkMark}/${git.branches[0]?.checkColor} / ${git.branches[1]?.checkMark}）`,
  );
  ok(
    git.allBranches === null,
    `G10c 小仓库（2 个分支）不出现「全部分支」行（实际 ${git.allBranches?.title ?? "null"}）`,
  );

  ok(git.files.length === 3, `G11 工作区改动 3 行（实际 ${git.files.length}）`);
  ok(
    git.files.every((r) => r.iconW === 17 && r.iconH === 17),
    `G11b 改动行独立图标列（检视器 compact 17；实际 ${git.files
      .map((r) => `${r.iconW}×${r.iconH}`)
      .join(" ")}）`,
  );
  ok(
    git.files.every((r) => r.badge !== null),
    `G12 每行状态徽章在场（M/A/D；实际 ${JSON.stringify(git.files.map((r) => r.badge))}）`,
  );
  ok(
    git.files.every((r) => r.titleMono && r.titleFont.toLowerCase().includes("mono")),
    "G13 路径列 mono（.tt.mono + 等宽字体）",
  );
  ok(
    git.files[0]?.add === "+12" && git.files[0]?.del === "−3",
    `G14 增删计数 +12/−3（实际 ${git.files[0]?.add} / ${git.files[0]?.del}）`,
  );
  ok(git.files[1]?.add === "+8" && git.files[1]?.del === null, "G15 新增文件仅 +N（无 − 计数）");
  ok(git.files[2]?.add === null && git.files[2]?.del === "−5", "G16 删除文件仅 −M（无 + 计数）");
  ok(
    git.files.every((r) => r.countFont !== null && r.countFont.toLowerCase().includes("mono")),
    "G17 增删计数 mono（.gcount）",
  );
  ok(
    git.files.every((r) => r.chevron),
    "G18 改动行披露箭头 .ar svg 在场",
  );
  ok(
    git.files.every((r) => r.padLeft === "16px" && r.padRight === "16px"),
    `G19 grouped 卡内行内距 16（卡自身承担，不再叠面档 14；实际 ${git.files
      .map((r) => r.padLeft)
      .join(" / ")}）`,
  );
  ok(
    git.files.every((r) => r.height >= 31 && r.height <= 34),
    `G20 检视器 grouped 单行行高 = compact 31 档（实际 ${git.files.map((r) => r.height).join(" / ")}）`,
  );
  ok(
    git.files.slice(1).every((r) => r.sep !== null) && git.files[0]?.sep === null,
    "G21 仅第 2 行起有分隔线（首行无线）",
  );
  ok(
    git.files.slice(1).every((r) => r.sep.height === "1px"),
    "G22 分隔线 1px 发丝线",
  );
  // 有图标列的行，分隔线起点 = 行内距 + 图标列 + 12 间隔（v2-primitives
  // `.setrow:has(> .sicon)` 的 --row-lead；与文件树 / 设置式列表同款）。数值按运行时
  // 量度推导，不写死档位（frontend-notes §29：预置几何会随面档漂移）。
  ok(
    git.files.every((r) => {
      if (!r.sep) return true;
      const lead = parseFloat(r.padLeft) + (r.iconW ?? 0) + 12;
      return Math.abs(parseFloat(r.sep.left) - lead) < 0.5 && r.sep.right === r.padRight;
    }),
    `G23 分隔线起点 = 行内距 + 图标列 + 12、右端 = 行内距（左 ${git.files
      .slice(1)
      .map((r) => r.sep.left)
      .join("/")} 右 ${git.files
      .slice(1)
      .map((r) => r.sep.right)
      .join("/")}）`,
  );
  ok(
    git.files.every((r) => r.borderTopWidth === "0px"),
    "G24 分隔线不再走 border-top（伪元素单源）",
  );

  // 提交是工作区关键操作：glisse filled 主按钮（不是列表行）。glisse 空闲时会把按钮
  // clone 成 aria-hidden understudy 追加进按钮内部，textContent 因此翻倍 → 用 startsWith。
  ok(
    git.action?.tag === "BUTTON" && git.action?.text.startsWith("提交 3 项更改…"),
    `G25 提交 = 真按钮「提交 3 项更改…」（实际 ${git.action?.tag} / ${git.action?.text}）`,
  );
  ok(
    git.action?.height === 40 &&
      Math.abs(git.action.width - Math.min(git.bodyRect.width - 32, 320)) < 1 &&
      Math.abs(
        git.action.left - (git.bodyRect.left + (git.bodyRect.width - git.action.width) / 2),
      ) < 1,
    `G26 提交按钮 glisse lg = 40 高、宽度 = min(面板−32, 320) 且居中（实际 ${git.action?.height} / ${git.action?.width} / left ${git.action?.left}）`,
  );
  ok(
    git.action?.bg === git.primary &&
      git.action?.color !== git.action?.bg &&
      git.action?.icon === 20 &&
      git.action?.radius !== "0px" &&
      git.action?.fontSize === "13px" &&
      git.action?.fontWeight === "600",
    `G27 filled = primary 背景 + 对比文字 + 20 图标 + 检视器 13/600（实际 bg ${git.action?.bg} / ${git.primary} / icon ${git.action?.icon} / ${git.action?.fontSize} ${git.action?.fontWeight}）`,
  );

  // 上游差异（反馈①）：统计进段标题、折叠控件在标题行右侧、卡内明细默认收起。
  ok(
    git.upstream?.tag === "BUTTON" &&
      git.upstream?.text.includes("上游") &&
      git.upstream?.stats === "↑1 ↓0",
    `G28 上游段标题 = 可点标题行 + 右侧统计 ↑1 ↓0（实际 ${git.upstream?.tag} / ${git.upstream?.text} / ${git.upstream?.stats}）`,
  );
  ok(
    git.upstream?.statsSize === "15px" &&
      git.upstream?.statsColor !== null &&
      git.upstream?.statsColor !== git.sectionTitles[0].color,
    `G28b 统计 = subhead 15 且弱于标题 ink（实际 ${git.upstream?.statsSize} / ${git.upstream?.statsColor} vs ${git.sectionTitles[0].color}）`,
  );
  ok(
    git.upstream?.chevron?.w === 16 && git.upstream?.chevron?.rightGap <= 16.5,
    `G28c 折叠 chevron 16 且贴标题行右缘（实际 ${git.upstream?.chevron?.w} / gap ${git.upstream?.chevron?.rightGap}）`,
  );
  ok(
    git.upstream?.expanded === "false" && git.upstream?.subCount === 0,
    `G29 默认收起（aria-expanded=${git.upstream?.expanded}，.gitsub=${git.upstream?.subCount}）`,
  );
  ok(
    git.legacy.gitsub === 0 && git.groupedCards === 4,
    `G30 收起态无明细行、仍是四张分组卡（sub=${git.legacy.gitsub} / cards=${git.groupedCards}）`,
  );

  ok(git.commits.length === 2, `G31 历史段 2 行（实际 ${git.commits.length}）`);
  ok(
    git.commits[0]?.title === "最新提交" &&
      git.commits[0]?.subtitle === "tester · 2 小时前" &&
      git.commits[0]?.value === null,
    `G32 提交行 = 信息 + 作者·时间，无短 hash（反馈⑥；实际 ${git.commits[0]?.title} / ${git.commits[0]?.subtitle} / ${git.commits[0]?.value}）`,
  );
  ok(
    git.commits.every((r) => r.chevron),
    "G33 提交行仍带披露箭头（hash 已移除）",
  );
  ok(
    git.commits.every((r) => r.height > 36 && r.height < 52),
    `G34 双行提交行按内容增高（compact 13 双行；实际 ${git.commits.map((r) => r.height).join(" / ")}）`,
  );
  ok(
    git.allHistory?.title === "全部历史" &&
      git.allHistory?.chevron &&
      git.allHistory?.iconW === null,
    `G35 历史段收尾「全部历史 ›」无行首图标（与提交行同列；实际 ${git.allHistory?.title} / icon ${git.allHistory?.iconW}）`,
  );

  // 结构顺序：分支（全内联）→ 工作区（改动 → 提交按钮 → 上游段）→ 历史。
  // 上游展开明细是卡内子行，默认收起故不在行序里（反馈①：统计/折叠不再占列表行）。
  ok(
    git.rowOrder.join(",") === "branch,branch,file,file,file,commit,commit,all-history",
    `G36 行顺序 = 查看分支为根 + grouped 结构（实际 ${JSON.stringify(git.rowOrder)}）`,
  );
  ok(
    Object.values(git.legacy).every((n) => n === 0),
    `G37 旧原语零残留（gacts/crow/wpg/frow/githead = ${JSON.stringify(git.legacy)}）`,
  );
  ok(git.setrow > 0, `G37b 现行行原语 .setrow 在场（反向锁配套正向断言；实际 ${git.setrow} 行）`);

  // 推送 = 独立全宽 filled 主按钮（反馈②：与提交按钮同构，不进卡片、不塞列表行）。
  ok(
    git.push?.tag === "BUTTON" && git.push?.text.startsWith("推送 1 个提交…"),
    `G38 推送 = 真按钮「推送 1 个提交…」（实际 ${git.push?.tag} / ${git.push?.text}）`,
  );
  ok(
    git.push?.height === 40 &&
      Math.abs(git.push.width - Math.min(git.bodyRect.width - 32, 320)) < 1 &&
      Math.abs(git.push.left - (git.bodyRect.left + (git.bodyRect.width - git.push.width) / 2)) < 1,
    `G39 推送按钮 glisse lg = 40 高、宽度 = min(面板−32, 320) 且居中（实际 ${git.push?.height} / ${git.push?.width} / left ${git.push?.left}）`,
  );
  ok(
    git.push?.bg === git.primary &&
      git.push?.icon === 20 &&
      git.push?.radius !== "0px" &&
      git.push?.fontSize === "13px" &&
      git.push?.fontWeight === "600",
    `G40 推送 filled = primary 背景 + 20 图标 + 检视器 13/600（实际 ${git.push?.bg} / icon ${git.push?.icon} / ${git.push?.fontSize} ${git.push?.fontWeight}）`,
  );

  // 展开上游：标题行 aria-expanded 翻转、chevron rotate-90、卡内出两个方向子标签 + 提交行。
  await page.locator('[data-panel-tab-body="git"] [data-list-collapse]').click();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-panel-tab-body="git"] .gitsub').length > 0,
    undefined,
    { timeout: 15000 },
  );
  // chevron 的 rotate-90 走 200ms transition：点完立刻读 computed 还是 none（t=0 起始值）。
  await page.waitForTimeout(300);
  const upstreamOpen = await page.evaluate(() => {
    const cs = (el) => getComputedStyle(el);
    const body = document.querySelector('[data-panel-tab-body="git"]');
    const toggle = body.querySelector("[data-list-collapse]");
    const svg = toggle.querySelector("[data-shell-icon]");
    const labels = [...body.querySelectorAll(".gitsub")]
      .map((row) => row.previousElementSibling)
      .filter((el) => el && el.tagName === "DIV");
    return {
      expanded: toggle.getAttribute("aria-expanded"),
      // Tailwind v4 的 rotate-* 生成独立 `rotate` 属性（frontend-notes §19），读 transform 恒 none。
      rotate: cs(svg).rotate,
      label: labels[0]?.textContent.trim() ?? null,
      labelSize: labels[0] ? cs(labels[0]).fontSize : null,
      labelColor: labels[0] ? cs(labels[0]).color : null,
      subCommits: [...body.querySelectorAll(".gitsub .tt")].map((el) => el.textContent.trim()),
      subCount: body.querySelectorAll(".gitsub").length,
    };
  });
  ok(
    upstreamOpen.expanded === "true" && upstreamOpen.rotate !== "none",
    `G41 点标题行展开：aria-expanded=true + chevron 旋转（实际 ${upstreamOpen.expanded} / ${upstreamOpen.rotate}）`,
  );
  ok(
    upstreamOpen.label === "1 个提交待推送" &&
      upstreamOpen.labelSize === "13px" &&
      upstreamOpen.labelColor !== null,
    `G42 卡内方向子标签「1 个提交待推送」13 号弱色（实际 ${upstreamOpen.label} / ${upstreamOpen.labelSize} / ${upstreamOpen.labelColor}）`,
  );
  ok(
    upstreamOpen.subCount === 1 && upstreamOpen.subCommits[0] === "待推送提交",
    `G43 展开出 ahead 提交行（实际 ${JSON.stringify(upstreamOpen.subCommits)}）`,
  );
  await page.locator('[data-panel-tab-body="git"] [data-list-collapse]').click();
  // 收起后内容常驻（grid 0fr 折叠要有可过渡对象，design review H2）——断可见性而非
  // DOM 计数：折叠容器高度归零 + 内层 inert（摘掉 Tab / 读屏）。300ms 过渡后取。
  await page.waitForFunction(
    () => {
      const wrap = document.querySelector('[data-panel-tab-body="git"] [data-collapsible-rows]');
      return wrap !== null && wrap.getBoundingClientRect().height < 1;
    },
    undefined,
    { timeout: 15000 },
  );
  const collapsedState = await page.evaluate(() => {
    const wrap = document.querySelector('[data-panel-tab-body="git"] [data-collapsible-rows]');
    const inner = wrap?.firstElementChild;
    return {
      h: +(wrap?.getBoundingClientRect().height ?? -1).toFixed(1),
      inert: inner?.hasAttribute("inert") ?? false,
      rows: document.querySelectorAll('[data-panel-tab-body="git"] .gitsub').length,
    };
  });
  ok(
    collapsedState.h < 1 && collapsedState.inert,
    `G44 再点标题行收起（高度归零 + inert；实际 h=${collapsedState.h} inert=${collapsedState.inert} rows=${collapsedState.rows}）`,
  );

  // 推送确认弹层：列表 = 待推送提交；确认 → POST → 关层 → ahead 归零后按钮消失。
  await page.locator("[data-git-push-action]").first().click();
  await page.waitForSelector("[data-git-push-dialog]", { timeout: 15000 });
  // 弹层 enter 是 zoom spring（起始 scale 0.96）：不等动画播完，按钮几何会读到 38.4。
  await page.waitForTimeout(400);
  const dialog = await page.evaluate(() => {
    const root = document.querySelector("[data-git-push-dialog]");
    const confirm = root.querySelector('[data-git-push-confirm]:not([aria-hidden="true"])');
    const title = document.querySelector('[role="dialog"] [role="heading"], [role="dialog"] h2');
    return {
      text: root.textContent.trim(),
      confirmText: confirm ? confirm.textContent.trim() : null,
      confirmHeight: confirm ? +confirm.getBoundingClientRect().height.toFixed(1) : null,
      title: title ? title.textContent.trim() : null,
    };
  });
  ok(
    dialog.text.includes("待推送提交") && dialog.title?.includes("origin/main"),
    `G45 确认弹层列出待推送提交 + 目标 upstream（实际 title=${dialog.title} / 含提交=${dialog.text.includes("待推送提交")}）`,
  );
  ok(
    dialog.confirmText?.startsWith("推送 1 个提交") && dialog.confirmHeight === 40,
    `G46 弹层确认按钮为 filled 主操作（实际 ${dialog.confirmText} / ${dialog.confirmHeight}）`,
  );
  await page.locator("[data-git-push-confirm]").first().click();
  await page.waitForFunction(
    () =>
      !document.querySelector("[data-git-push-dialog]") &&
      !document.querySelector("[data-git-push-action]"),
    undefined,
    { timeout: 15000 },
  );
  ok(true, "G47 推送成功：弹层关闭、按钮随 ahead=0 消失");

  // ── Part 1b: 面板内栈的元素级转场（2026-12-06 反馈③）────────────────────
  console.log("\nPart 1b: 面板内栈转场（进入 / 返回）");
  await page.locator('[data-panel-tab-body="git"] [data-git-all-history]').click();
  await page.waitForSelector('[data-role="l3-git-history"]', { timeout: 15000 });
  const enterAnim = await page.evaluate(() => {
    const el = document.querySelector('[data-panel-tab-body="git"] .stack-page');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      state: el.getAttribute("data-stack-state"),
      name: cs.animationName,
      fill: cs.animationFillMode,
      duration: cs.animationDuration,
      // 转场进行中必然有活动动画（340ms 窗口内）。
      running: el.getAnimations().length > 0,
    };
  });
  ok(
    enterAnim?.state === "enter" &&
      enterAnim?.name === "stack-page-in" &&
      enterAnim?.fill === "both" &&
      enterAnim?.duration === "0.34s" &&
      enterAnim?.running,
    `T1 进栈播放 stack-page-in（实际 ${enterAnim?.state} / ${enterAnim?.name} / ${enterAnim?.duration} / running ${enterAnim?.running}）`,
  );
  // 动画播完 settle：属性摘除（否则返回时从 exit 切回 enter 会反向重播）。
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-panel-tab-body="git"] .stack-page');
      return el != null && el.getAttribute("data-stack-state") === null;
    },
    undefined,
    { timeout: 5000 },
  );
  ok(true, "T2 animationend 后收成 idle（data-stack-state 摘除）");

  await page
    .locator('[data-panel-tab-body="git"]')
    .getByRole("button", { name: "返回 Git" })
    .click();
  const sawExit = await page
    .waitForFunction(
      () => {
        const el = document.querySelector('[data-panel-tab-body="git"] .stack-page');
        return el != null && el.getAttribute("data-stack-state") === "exit";
      },
      undefined,
      { timeout: 1000 },
    )
    .then(() => true)
    .catch(() => false);
  const exitAnim = await page.evaluate(() => {
    const el = document.querySelector('[data-panel-tab-body="git"] .stack-page');
    const cs = getComputedStyle(el);
    return {
      name: cs.animationName,
      fill: cs.animationFillMode,
      // 退出期间下层（变更列表）已渲染在旧层之下。
      underlying: document.querySelectorAll('[data-panel-tab-body="git"] [data-git-all-history]')
        .length,
      history: document.querySelectorAll('[data-role="l3-git-history"]').length,
    };
  });
  ok(
    sawExit &&
      exitAnim.name === "stack-page-out" &&
      exitAnim.fill === "forwards" &&
      exitAnim.underlying === 1 &&
      exitAnim.history === 1,
    `T3 返回先播 stack-page-out（forwards）+ 下层列表已在旧层之下（实际 ${exitAnim.name} / ${exitAnim.fill} / 下层 ${exitAnim.underlying} / 旧层 ${exitAnim.history}）`,
  );
  await page.waitForFunction(
    () => document.querySelectorAll('[data-role="l3-git-history"]').length === 0,
    undefined,
    { timeout: 5000 },
  );
  ok(
    (await page.locator('[data-panel-tab-body="git"] [data-git-all-history]').count()) === 1,
    "T4 160ms 后弹栈回变更列表",
  );

  // reduced-motion：站点级兜底把动画压到 0.01ms（同一元素同一规则）。
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => {
    const el = document.createElement("div");
    el.className = "stack-page";
    el.setAttribute("data-stack-state", "enter");
    document.body.appendChild(el);
    const cs = getComputedStyle(el);
    const value = { name: cs.animationName, duration: cs.animationDuration };
    el.remove();
    return value;
  });
  ok(
    reduced.name === "stack-page-in" && Number.parseFloat(reduced.duration) < 0.001,
    `T5 reduced-motion 下动画时长压到 0.01ms（实际 ${reduced.duration}）`,
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await page.goto(`${ORIGIN}/projects/${projectName}?rightTab=wiki`);

  // ── Part 2: Wiki 面板（组头 + 页行 + 折叠）─────────────────────────────
  console.log("\nPart 2: Wiki 面板");
  await page.goto(`${ORIGIN}/projects/${projectName}?rightTab=wiki`);
  await page.waitForSelector('[data-panel-tab-body="wiki"] .setrow', { timeout: 15000 });
  const wiki = await page.evaluate(() => {
    const cs = (el, pseudo) => getComputedStyle(el, pseudo);
    const body = document.querySelector('[data-panel-tab-body="wiki"]');
    const readRow = (row) => {
      const rect = row.getBoundingClientRect();
      const sep = cs(row, "::before");
      const title = row.querySelector(".tt");
      const sicon = row.querySelector(":scope > .sicon");
      return {
        text: row.textContent.trim(),
        height: +rect.height.toFixed(1),
        padLeft: cs(row).paddingLeft,
        title: title ? title.textContent.trim() : null,
        titleColor: title ? cs(title).color : null,
        subtitle: row.querySelector(".st") ? row.querySelector(".st").textContent.trim() : null,
        subtitleColor: row.querySelector(".st") ? cs(row.querySelector(".st")).color : null,
        value: row.querySelector(".v") ? row.querySelector(".v").textContent.trim() : null,
        chevron: Boolean(row.querySelector(":scope > .ar svg")),
        iconW: sicon ? +sicon.getBoundingClientRect().width.toFixed(1) : null,
        iconH: sicon ? +sicon.getBoundingClientRect().height.toFixed(1) : null,
        sep:
          sep.content === "none" ? null : { left: sep.left, right: sep.right, height: sep.height },
      };
    };
    return {
      headers: [...body.querySelectorAll(".tgrp")].map((el) => ({
        text: el.textContent.trim(),
        size: cs(el).fontSize,
        weight: cs(el).fontWeight,
        color: cs(el).color,
        expanded: el.getAttribute("aria-expanded"),
        caret: Boolean(el.querySelector(".tw svg")),
        count: el.querySelector(".c") ? el.querySelector(".c").textContent.trim() : null,
      })),
      rows: [...body.querySelectorAll(".setrow")].map(readRow),
      wpg: body.querySelectorAll(".wpg").length,
      tgrpIsButton: [...body.querySelectorAll(".tgrp")].every((el) => el.tagName === "BUTTON"),
    };
  });

  ok(wiki.headers.length === 2, `W1 组头 2 个（core / 未分组；实际 ${wiki.headers.length}）`);
  ok(
    wiki.headers.every((h) => h.size === "13px" && h.weight === "400"),
    `W2 组头 13/400 与段标签同档（实际 ${wiki.headers.map((h) => `${h.size}/${h.weight}`).join(" ")}）`,
  );
  ok(
    wiki.headers.every((h) => h.expanded === "true" && h.caret),
    "W3 组头可折叠（button + aria-expanded + 披露箭头）",
  );
  ok(
    wiki.headers.map((h) => h.count).join(",") === "2 页,1 页",
    `W4 组头计数保留（实际 ${JSON.stringify(wiki.headers.map((h) => h.count))}）`,
  );
  ok(
    wiki.headers.length > 0 &&
      wiki.rows.length > 0 &&
      wiki.headers[0].color === wiki.rows[0].subtitleColor &&
      wiki.headers[0].color !== wiki.rows[0].titleColor,
    "W5 组头 = 次级 ink（同副行色、异于行标题主 ink）",
  );

  ok(wiki.rows.length === 3, `W6 页行 3 条（实际 ${wiki.rows.length}）`);
  ok(
    wiki.rows.every((r) => r.iconW === 17 && r.iconH === 17),
    `W7 页行图标 = compact 17（实际 ${wiki.rows.map((r) => r.iconW).join("/")}）`,
  );
  ok(
    wiki.rows[0]?.title === "架构总览" && wiki.rows[0]?.subtitle === "index-1",
    `W8 页名 + slug 双行信息保全（实际 ${wiki.rows[0]?.title} / ${wiki.rows[0]?.subtitle}）`,
  );
  ok(
    wiki.rows.every((r) => r.value !== null && /^2026-12-0\d$/.test(r.value)),
    `W9 页行值列（更新时间）在场（实际 ${JSON.stringify(wiki.rows.map((r) => r.value))}）`,
  );
  ok(
    wiki.rows.every((r) => r.chevron),
    "W10 页行披露箭头在场",
  );
  ok(
    wiki.rows.every((r) => Math.abs(r.height - 47) < 2),
    `W11 双行页行按内容增高（compact 17/13 + padding；实际 ${wiki.rows.map((r) => r.height).join("/")}）`,
  );
  ok(
    wiki.rows[1]?.sep?.left === "43px" && wiki.rows[1]?.sep?.right === "14px",
    `W12 组内分隔线 = 内距 14 + 图标列 29 → 43（实测 ${JSON.stringify(wiki.rows[1]?.sep)}）`,
  );
  ok(wiki.wpg === 0 && wiki.tgrpIsButton, "W13 旧 .wpg 零残留、组头是真按钮");

  // 折叠：core 组 2 行 → 收起后剩 1 行；再展开恢复 3 行。
  const wikiBody = page.locator('[data-panel-tab-body="wiki"]');
  await wikiBody.locator(".tgrp").first().click();
  await page.waitForTimeout(250);
  const collapsed = await wikiBody.evaluate((body) => ({
    expanded: body.querySelector(".tgrp").getAttribute("aria-expanded"),
    rows: body.querySelectorAll(".setrow").length,
  }));
  ok(
    collapsed.expanded === "false" && collapsed.rows === 1,
    `W14 组头点击折叠（aria-expanded=false、行 3→1；实际 ${JSON.stringify(collapsed)}）`,
  );
  await wikiBody.locator(".tgrp").first().click();
  await page.waitForTimeout(250);
  ok((await wikiBody.locator(".setrow").count()) === 3, "W15 再点展开恢复 3 行");

  // ── Part 3: Pages 面板（真链接行 + 徽章 + 行内操作）─────────────────────
  console.log("\nPart 3: Pages 面板");
  await page.goto(`${ORIGIN}/projects/${projectName}?rightTab=pages`);
  await page.waitForSelector('[data-panel-tab-body="pages"] .setrow', { timeout: 15000 });
  // 右栏 grid 轨道带 280ms transition（收起/展开时 0px ↔ 22rem）：行已挂载但列宽可能仍在
  // 过渡中间态，此时取几何会把行量窄 → P15/P16 假 FAIL（实测复现 1/3 概率）。等行宽在
  // 两帧内稳定再读。
  await page.waitForFunction(
    () => {
      const row = document.querySelector('[data-panel-tab-body="pages"] .setrow');
      if (!row) return false;
      const w = row.getBoundingClientRect().width;
      const prev = window.__pagesRowW;
      window.__pagesRowW = w;
      return prev !== undefined && Math.abs(prev - w) < 0.5 && w > 300;
    },
    undefined,
    { polling: "raf", timeout: 15000 },
  );
  const pages = await page.evaluate(() => {
    const cs = (el, pseudo) => getComputedStyle(el, pseudo);
    const body = document.querySelector('[data-panel-tab-body="pages"]');
    const readRow = (row) => {
      const rect = row.getBoundingClientRect();
      const sep = cs(row, "::before");
      const sicon = row.querySelector(":scope > .sicon");
      const badge = row.querySelector(".tt .rounded-full");
      const tt = row.querySelector(".tt");
      const urlSpan = row.querySelector(".tt .truncate");
      return {
        height: +rect.height.toFixed(1),
        // 徽章可见性（长 URL 回归防护）：徽章必须完整落在标题盒内（不得被 `.tt` 裁掉），
        // 且 URL 自身按 scrollWidth > clientWidth 截断（title 属性留全文）。
        badgeRight: badge ? +badge.getBoundingClientRect().right.toFixed(1) : null,
        ttRight: tt ? +tt.getBoundingClientRect().right.toFixed(1) : null,
        urlTruncated: urlSpan ? urlSpan.scrollWidth > urlSpan.clientWidth + 1 : null,
        urlTitle: urlSpan ? urlSpan.getAttribute("title") : null,
        tag: row.tagName,
        href: row.getAttribute("href"),
        target: row.getAttribute("target"),
        rel: row.getAttribute("rel"),
        badge: badge ? badge.textContent.trim() : null,
        badgeColor: badge ? cs(badge).color : null,
        // mono 落在副行内层 span（subtitle={<span className="font-mono">→ …}）。
        subtitleMono: row.querySelector(".st > *")
          ? cs(row.querySelector(".st > *")).fontFamily
          : row.querySelector(".st")
            ? cs(row.querySelector(".st")).fontFamily
            : null,
        subtitle: row.querySelector(".st") ? row.querySelector(".st").textContent.trim() : null,
        title: row.querySelector(".tt") ? row.querySelector(".tt").textContent.trim() : null,
        iconW: sicon ? +sicon.getBoundingClientRect().width.toFixed(1) : null,
        iconH: sicon ? +sicon.getBoundingClientRect().height.toFixed(1) : null,
        sep:
          sep.content === "none" ? null : { left: sep.left, right: sep.right, height: sep.height },
        actions: [...row.querySelectorAll(":scope > .ac button")].map((b) => ({
          label: b.getAttribute("aria-label"),
          w: +b.getBoundingClientRect().width.toFixed(1),
          h: +b.getBoundingClientRect().height.toFixed(1),
        })),
      };
    };
    return [...body.querySelectorAll(".setrow")].map(readRow);
  });

  ok(pages.length === 2, `P1 页面根 2 行（实际 ${pages.length}）`);
  ok(
    pages.every((r) => r.tag === "A" && r.target === "_blank" && r.rel.includes("noopener")),
    "P2 行根 = 真链接（a + target=_blank + rel=noopener）",
  );
  ok(
    pages[0]?.href === "/p/proj1/" && pages[1]?.href === `/p/proj1${LONG_URL_PATH}`,
    `P3 href = 服务 URL（实际 ${pages.map((r) => r.href).join(" / ")}）`,
  );
  ok(
    pages[0]?.badge === "公开" && pages[1]?.badge === "需登录",
    `P4 鉴权徽章两态（实际 ${pages.map((r) => r.badge).join(" / ")}）`,
  );
  ok(
    pages[0]?.badgeColor !== pages[1]?.badgeColor,
    "P5 徽章颜色区分 public / token（文案同时在场）",
  );
  ok(
    pages.every(
      (r) => r.subtitleMono.toLowerCase().includes("mono") && r.subtitle.startsWith("→ "),
    ),
    `P6 副行 = mono「→ fsDir」（实际 ${pages.map((r) => r.subtitle).join(" / ")}）`,
  );
  ok(
    pages.every((r) => r.iconW === 17 && r.iconH === 17),
    `P7 行图标 = compact 17（实际 ${pages.map((r) => r.iconW).join("/")}）`,
  );
  ok(
    pages.every((r) => Math.abs(r.height - 47) < 2),
    `P8 双行行高按内容（实际 ${pages.map((r) => r.height).join("/")}）`,
  );
  ok(
    pages.every(
      (r) =>
        r.actions.length === 3 &&
        r.actions.map((a) => a.label).join("/") === "复制链接/编辑/删除" &&
        r.actions.every((a) => a.w >= 28 && a.h >= 28),
    ),
    `P9 行内复制链接/编辑/删除按钮在场且点击区 ≥28（实际 ${JSON.stringify(pages[0]?.actions)}）`,
  );
  ok(
    pages[1]?.sep?.left === "43px" && pages[1]?.sep?.right === "14px",
    `P10 分隔线 = 内距 14 + 图标列 29 → 43（实测 ${JSON.stringify(pages[1]?.sep)}）`,
  );
  // 长 URL 行：徽章完整可见（右缘不越出标题盒）+ URL 自身截断且 title 留全文。
  ok(
    pages.every(
      (r) => r.badgeRight !== null && r.ttRight !== null && r.badgeRight <= r.ttRight + 1,
    ),
    `P15 徽章不被长 URL 裁掉（badge.right ≤ 标题盒右缘；实际 ${JSON.stringify(pages.map((r) => [r.badgeRight, r.ttRight]))}）`,
  );
  ok(
    pages[1]?.urlTruncated === true &&
      pages[1]?.urlTitle === `/p/proj1${LONG_URL_PATH}` &&
      pages[0]?.urlTruncated === false,
    `P16 长 URL 截断且 title 留全文（truncated=${pages[1]?.urlTruncated} / title=${pages[1]?.urlTitle}）`,
  );

  // 行内操作不触发行导航（ListRow .ac 拦截 click 冒泡 + 默认动作）：
  const beforeUrl = page.url();
  await page
    .locator('[data-panel-tab-body="pages"] .setrow')
    .first()
    .getByRole("button", { name: "编辑" })
    .click();
  const editOpen = await page
    .getByRole("dialog")
    .filter({ hasText: "编辑页面根" })
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  ok(editOpen, "P11 编辑按钮打开编辑根弹层（行内操作可用）");
  ok(page.url() === beforeUrl, "P12 行内操作不触发行导航（click 拦截生效）");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // 删除：确认弹层（不确认，取消后行数不变）。
  await page
    .locator('[data-panel-tab-body="pages"] .setrow')
    .first()
    .getByRole("button", { name: "删除" })
    .click();
  const confirmOpen = await page
    .getByText("删除页面根？")
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  ok(confirmOpen, "P13 删除按钮弹确认层");
  if (confirmOpen) {
    await page.getByRole("button", { name: "取消" }).last().click();
    await page.waitForTimeout(400);
  }
  ok(
    (await page.locator('[data-panel-tab-body="pages"] .setrow').count()) === 2,
    "P14 取消删除后行数不变（探针不改数据）",
  );
} finally {
  await browser.close();
}

console.log(`\n${passCount} pass / ${failCount} fail`);
process.exit(failCount === 0 ? 0 : 1);
