// 探针：M10 用户反馈修复回归（2026-09-22 起，8 问题批次①③④）。
// **2026-12-16 harness 债务清理**：断言整体迁到现行 DOM 契约（v1.5 设计包 / HIG 字阶 /
// 列表单源 / glisse 浮层）。断言值一律取 spec/token，不取「现在碰巧是什么」；已退役形态
// 改为反向锁（旧形态计数 === 0），不删覆盖。
// 断言：
//   A 问题① 置顶真正置顶——/projects 活动段展开后首行 = 被置顶会话（rank 序让位于置顶）
//     + 行尾 pin 图标可见。
//   B 问题③ 聚焦态 nav 右上两图标——独立「关闭」✕ 不在；⋯ 菜单含「实例信息」与
//     destructive「关闭会话…」（glisse menuitem [data-destructive]，色 = --c-danger）。
//   C 问题⑤ info sheet（03k）——grab 36×5（glisse `.lg-sheet-handle`）/ 标题 17px-600 /
//     状态行 12px-600 含● / krow 行间分隔（dl.divide-y → 非末行 border-bottom 1px、末行 0）；
//     `.acts` footer 已退役
//     （动作上收 ⋯ 菜单）→ 反向锁 0 个 + 无重命名/置顶文案。
//   D 问题⑦⑧ 插件页——h1 34px-700（HIG large title）/ 搜索框展开后 36px r14（--radius-input）
//     / segc 32px / d2 overflow-wrap:anywhere / 长命令 fixture 下 document 无横向溢出。
//   E 问题⑥ 全局文件——列表单源 `.sgroup.plain` + `.setrow` + `.sicon`（page 档 29/17/11）+
//     `.tt` / `.st` / `.mt .live`；退役的 gfcard/gfrow 卡形态 = 反向锁 0。
//   F 问题⑨⑩⑪⑬ 项目工作台——chips 恒不渲染 / 取消工具回原 tab / file L3 预览 /
//     检视钮 NavActionButton 40（svg 20）。
//   G 第三轮（预览 back=上一层 / 历史浮层加载态 / 下拉收起）：
//     G1 file 预览 back → ?tab=files + crumb 在父目录层（03q back 语义）
//     G2 git 预览 back = 「Git 检视」→ 点后 ?tab=git（03r back 语义）
//     G3 历史 sheet 打开先见加载骨架（[role=status]）再见数据行
//     G4 sheet 下拉越过 glisse 收起阈值即关闭；慢速小位移回弹不关闭（拖距按 sheet 高
//        运行时自适应，frontend-notes §29）
//   H 第四轮（git 溢出 / 移动到图标 / 插件卡宽度 / 搜索图标 / 段标题动作 / 行高基准）。
// 密码由脚本自读（readAppPassword），不进 agent 上下文。用法：bun scripts/probe-m10-feedback-fixes.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

const MOBILE_CTX = { viewport: { width: 393, height: 852 }, locale: "zh-CN" };

const PINNED_ID = "agent_pin";
const AGENTS = [
  {
    id: "agent_a",
    projectName: "proj1",
    provider: "claude",
    displayName: "AAA-running",
    // 2026-12-16 迁移：agent 活跃态 = working/blocked（`isTurnActive`，shell-primitives
    // 单源）；旧 fixture 的 "running" 是 terminal 态，agent 上恒不计入运行数。
    status: "working",
    createdAt: "2026-09-22T00:00:00.000Z",
    model: "opus",
    permissionMode: "plan",
    claudeSessionId: "uuid-aaaa",
  },
  {
    id: "agent_b",
    projectName: "proj1",
    provider: "claude",
    displayName: "BBB-running",
    status: "working",
    createdAt: "2026-09-22T01:00:00.000Z",
    model: "opus",
    permissionMode: "plan",
    claudeSessionId: "uuid-bbbb",
  },
  {
    id: PINNED_ID,
    projectName: "proj1",
    provider: "claude",
    displayName: "PINNED-idle",
    status: "idle",
    createdAt: "2026-09-22T02:00:00.000Z",
    model: "opus",
    permissionMode: "plan",
    claudeSessionId: "uuid-cccc",
  },
];

let allPass = true;
function record(ok, label) {
  if (!ok) allPass = false;
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  return ok;
}

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: ["proj1"],
        candidates: AGENTS.map((a) => ({
          sessionId: a.id,
          projectName: a.projectName,
          displayName: a.displayName,
          status: a.status,
          provider: a.provider,
          type: "agent",
          createdAt: a.createdAt,
          updatedAt: a.createdAt,
        })),
      }),
    }),
  );
  // sessions-stream WS 必须与 REST mock 同源（verification.md 铁律）：壳帧会整体覆盖
  // ["overview"] 缓存，透传真实后端会把 mock 候选清空（活动行消失）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(
      JSON.stringify({
        type: "sessions",
        sessions: AGENTS.map((a) => ({
          sessionId: a.id,
          projectName: a.projectName,
          displayName: a.displayName,
          status: a.status,
          provider: a.provider,
          type: "agent",
          createdAt: a.createdAt,
          updatedAt: a.createdAt,
        })),
      }),
    );
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [PINNED_ID] }),
    }),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions\/[^/]+$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [PINNED_ID] }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: AGENTS }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [] }),
    }),
  );
  for (const a of AGENTS) {
    await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${a.id}$`), (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          session: a,
          availableModels: ["opus"],
          availablePermissionModes: ["plan"],
        }),
      }),
    );
  }
  // 插件页：长命令 stdio MCP + 长路径技能（问题⑦ 溢出 fixture）。
  await page.route(/\/api\/mcp(\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        servers: [
          {
            name: "probe-long-cmd",
            type: "stdio",
            command: "/usr/local/share/global-path/very/deep/runtime/dir/bin/node-exec",
            args: [
              "--experimental-loader=/usr/local/share/cache/loader/ts-loader.mjs",
              "--max-old-space-size=8192",
              "server.js",
            ],
          },
          {
            name: "probe-very-long-server-name-without-any-spaces-for-overflow",
            type: "http",
            url: "https://mcp.example.com/very/long/path/segment/that/keeps/going/on/endpoint",
          },
        ],
      }),
    }),
  );
  await page.route(/\/api\/skills\/installed\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        skills: [
          {
            name: "probe-skill",
            path: "/srv/projects/agents-remote/.claude/skills/probe-skill/SKILL.md",
            description: "probe",
          },
        ],
      }),
    }),
  );
  await page.route(/\/api\/skills\/updates\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ updates: [] }),
    }),
  );
  // 市场搜索（插件页搜索态 fixture）：`.mrow` 市场命中行只在 query ≥2 时渲染（v1.6 搜索
  // 态专用分组）——H3 的 `.mrow` 宽度断言需要一个确定性命中。
  await page.route(/\/api\/skills\/search\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        query: "probe",
        skills: [
          {
            id: "probe/repo/probe-market-skill",
            skillId: "probe-market-skill",
            name: "probe-market-skill",
            installs: 1,
            source: "probe/repo",
          },
        ],
        count: 1,
      }),
    }),
  );
  await page.route(/\/api\/mcp\/search\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        query: "probe",
        servers: [
          {
            registryName: "io.probe/market-server",
            name: "market-server",
            remote: null,
            package: null,
          },
        ],
        count: 1,
      }),
    }),
  );
  // 全局文件（问题⑥）：根层 /api/root/files 列项目目录；子层项目文件列表。
  await page.route(/\/api\/root\/files$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entries: [{ name: "proj1", path: "proj1", type: "directory", hidden: false, size: null }],
      }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/files(\?.*)?$/, (r) => {
    // 动态分流：根层 = src 目录 + index.ts；src 子层 = src/deep.ts（F 组路径断言 fixture）。
    const path = new URL(r.request().url()).searchParams.get("path") ?? "";
    const entries =
      path === "src"
        ? [
            {
              name: "deep.ts",
              path: "src/deep.ts",
              type: "file",
              hidden: false,
              size: 12,
              mtimeMs: Date.now() - 3600000,
            },
          ]
        : [
            { name: "src", path: "src", type: "directory", hidden: false, size: null },
            {
              name: "index.ts",
              path: "index.ts",
              type: "file",
              hidden: false,
              size: 12,
              mtimeMs: Date.now() - 86400000,
            },
          ];
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entries,
        parentPath: path ? path.split("/").slice(0, -1).join("/") || null : null,
      }),
    });
  });
  // file 预览（v1.4 批3 file 标签：面板点文件 → MobileL3FilePreview 发 preview 请求；
  // 无 mock 请求会落到真实 api 404 → l3-file-preview 不渲染）。
  await page.route(/\/api\/projects\/proj1\/files\/preview(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        type: "text",
        projectName: "proj1",
        path: new URL(r.request().url()).searchParams.get("path") ?? "",
        name: new URL(r.request().url()).searchParams.get("path")?.split("/").pop() ?? "",
        size: 24,
        content: "deep file content",
        // ProjectTextFilePreview 契约必填（mobile-l3.tsx 直接 new Date(mtimeMs)）——缺了
        // RangeError → React 树崩溃卸载，探针面板直接消失。
        mtimeMs: Date.now() - 60000,
      }),
    }),
  );
  // git diff（G2）：repository + worktree 改动 src/deep.ts（badge M 行 fixture）。
  await page.route(/\/api\/projects\/proj1\/git\/diff$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        repository: true,
        projectName: "proj1",
        branch: { name: "main", ahead: 0, behind: 0 },
        files: [
          {
            path: "src/deep.ts",
            status: "modified",
            scope: "worktree",
            addedLines: 1,
            removedLines: null,
          },
        ],
      }),
    }),
  );
  // git log/branches（H1）：超长 commit message fixture（crow 溢出回归）。
  const LONG_MSG =
    "fix(web): 超长提交消息回归 fixture——中文与英文 mixed with long-path words like web/src/components/workbench/mobile-project-tools.tsx 需要在移动端 ellipsis 而不是横向撑破面板";
  await page.route(/\/api\/projects\/proj1\/git\/log$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        branch: "main",
        total: 3,
        commits: [
          { hash: "abc1234", message: LONG_MSG, author: "probe", relativeTime: "5小时前" },
          { hash: "def5678", message: LONG_MSG, author: "probe", relativeTime: "1天前" },
          { hash: "ghi9012", message: LONG_MSG, author: "probe", relativeTime: "3天前" },
        ],
      }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/git\/branches$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        current: "main",
        branches: [{ name: "main", type: "local", isCurrent: true }],
      }),
    }),
  );
  // agent-history（G3/G4）：延迟 400ms 返回 1 条（加载窗口内可断言加载骨架）。
  // v1.5 批5 规模化契约：filter/search/cursor 查询 + counts 聚合 + nextCursor 游标
  // （ListAgentHistoryResponse 全形；range 口径已退役）。
  await page.route(/\/api\/projects\/proj1\/agent-history(?:\?.*)?$/, async (r) => {
    await new Promise((res) => setTimeout(res, 400));
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entries: [
          {
            provider: "claude",
            claudeSessionId: "uuid-aaaa",
            title: "probe-history-entry",
            firstMessage: null,
            startedAt: "2026-09-22T03:00:00.000Z",
            lastActivityAt: new Date().toISOString(),
            fileSize: 123,
            hasActiveSession: true,
            activeSessionId: "agent_a",
          },
        ],
        counts: { all: 1, active: 1, ended: 0 },
        nextCursor: null,
        filter: "all",
      }),
    });
  });
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page
    .getByLabel("密码")
    .or(page.getByLabel("Password"))
    .fill(await readAppPassword());
  await page.getByRole("button", { name: /登录|Sign in/ }).click();
  await page.waitForTimeout(700);
}

async function run() {
  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    const ctx = await browser.newContext(MOBILE_CTX);
    const page = await ctx.newPage();
    await setupMocks(page);
    await login(page);

    // ── A 问题①：置顶恒排最前 ──────────────────────────────────────
    console.log("A. 置顶排序（/projects 活动段）");
    await page.goto(`${WEB_ORIGIN}/projects`);
    await page.waitForTimeout(900);
    // 全局活动段默认收起（CollapsibleRows grid-rows-[0fr] + invisible，行在 DOM 但 0 高）——
    // 展开后行才可见（pin 图标 isVisible 断言依赖此步，2026-12-16 迁移）。
    await page.locator('[data-list-collapse][aria-expanded="false"]').first().click();
    await page.waitForTimeout(500);
    const rowTitles = await page.evaluate(() => {
      // 活动行 title = text-subhead font-semibold 行内 truncate span；无专用类，按类签名定位。
      const titles = [...document.querySelectorAll("span.truncate.text-subhead")];
      return titles.map((el) => el.textContent?.trim() ?? "");
    });
    if (
      record(
        Array.isArray(rowTitles) && rowTitles.length >= 3,
        `活动行渲染 ≥3（got ${rowTitles?.length}）`,
      )
    ) {
      record(rowTitles[0] === "PINNED-idle", `首行 = 置顶会话（got "${rowTitles[0]}"）`);
      const rankTail = rowTitles.slice(1);
      record(
        rankTail.join(",") === "AAA-running,BBB-running",
        `置顶组后保持 rank 序（got "${rankTail.join(",")}"）`,
      );
      // 紫底「置顶」文字徽章已退役（§4.8 统一行形）：置顶标识 = 行尾 pin 图标
      // （InstanceRowTrail → ShellIcon name="pin" className="size-3 text-pin"）。
      const pinChip = await page
        .locator("span.text-pin")
        .first()
        .isVisible()
        .catch(() => false);
      record(pinChip, "置顶行 pin 图标可见");
    }

    // ── B 问题③：聚焦态 nav 两图标 + ⋯ 菜单关闭项 ──────────────────
    console.log("B. 聚焦态 header（问题③）");
    // 全局活动段默认收起（行在 DOM 但 0 高，点击会落在标题行上）——先展开再点行。
    const collapse = page.locator('[data-list-collapse][aria-expanded="false"]').first();
    if (await collapse.count()) {
      await collapse.click();
      await page.waitForTimeout(400);
    }
    await page
      .getByRole("button", { name: /AAA-running/ })
      .first()
      .click();
    await page.waitForTimeout(900);
    const closeInHeader = await page.getByRole("button", { name: "关闭", exact: true }).count();
    record(closeInHeader === 0, "独立「关闭」✕ 不在 nav");
    await page.getByRole("button", { name: "更多操作" }).click();
    await page.waitForTimeout(400);
    // v1.5 批1：独立 ℹ 钮退役（MobileFocusActions）→ 实例信息入口合并进 ⋯ 菜单。
    const infoItem = page.getByRole("menuitem", { name: "实例信息" });
    record(await infoItem.isVisible().catch(() => false), "⋯ 菜单含「实例信息」");
    // 2026-12-16 迁移（语义反转）：v6.3 动作上收 ⋯ 菜单——关闭会话… 现在是 ⋯ 菜单的
    // destructive 项（glisse menuitem 渲染 [data-destructive]，色 = --lg-destructive →
    // --c-danger：浅 #ff3b30 / 深 #ff453a）。旧断言「关闭不在 ⋯ 菜单（收进 .acts）」已退役。
    const closeItem = page.getByRole("menuitem", { name: "关闭会话…" });
    const closeVisible = await closeItem.isVisible().catch(() => false);
    record(closeVisible, "⋯ 菜单含「关闭会话…」");
    if (closeVisible) {
      const closeMeta = await closeItem.evaluate((el) => ({
        destructive: el.hasAttribute("data-destructive"),
        color: getComputedStyle(el).color,
      }));
      record(closeMeta.destructive, "关闭会话… 标记 destructive（[data-destructive] 在场）");
      record(
        closeMeta.color === "rgb(255, 59, 48)" || closeMeta.color === "rgb(255, 69, 58)",
        `关闭会话 danger 色（--c-danger；got ${closeMeta.color}）`,
      );
    }

    // ── C 问题⑤：info sheet 对齐 03k ─────────────────────────────
    console.log("C. info sheet 几何（03k）");
    await infoItem.click();
    await page.waitForTimeout(600);
    const sheet = page.locator("dialog.lg-sheet[open]");
    record(await sheet.isVisible().catch(() => false), "sheet 挂载");
    const geo = await page.evaluate(() => {
      // 2026-12-08 基座换 glisse Sheet：容器 = 原生 dialog.lg-sheet[open]（无 role 属性，
      // frontend-notes §45），抓手 = .lg-sheet-handle（36×5），标题 = .lg-sheet-title。
      const dialog = document.querySelector("dialog.lg-sheet[open]");
      if (!dialog) return null;
      const grab = dialog.querySelector(".lg-sheet-handle");
      const h2 = dialog.querySelector(".lg-sheet-title");
      const statusLine = [...dialog.querySelectorAll("p")].find((p) =>
        p.textContent?.includes("●"),
      );
      const rows = [...dialog.querySelectorAll("dl > div")];
      // `.acts` footer 已退役（v6.3 动作上收 ⋯ 菜单，info sheet = 纯展示）——反向锁：
      // 面板内不得再出现该容器，也不得再出现下行动作文案。
      const style = (el) => (el ? getComputedStyle(el) : null);
      return {
        grab: grab
          ? { w: grab.getBoundingClientRect().width, h: grab.getBoundingClientRect().height }
          : null,
        h2Text: h2?.textContent ?? "",
        rowsText: rows.map((r) => r.textContent ?? "").join("|"),
        h2: style(h2),
        status: style(statusLine),
        statusText: statusLine?.textContent ?? "",
        // krow 分隔 = dl.divide-y（2026-12-16 迁移口径：Tailwind v4 的 divide-y 落在
        // 非末行的 border-bottom 上 → 行间分隔 = 前几行 1px、末行 0）。
        rowBorders: rows.map((r) => getComputedStyle(r).borderBottomWidth),
        actsCount: dialog.querySelectorAll(".acts").length,
      };
    });
    if (record(geo !== null, "sheet 几何可读")) {
      record(
        geo.grab && Math.abs(geo.grab.w - 36) < 2 && Math.abs(geo.grab.h - 5) < 2,
        `grab 36×5（glisse handle；got ${geo.grab?.w}×${geo.grab?.h}）`,
      );
      record(
        geo.h2?.fontSize === "17px" && geo.h2?.fontWeight === "600",
        `h2 17px/600（got ${geo.h2?.fontSize}/${geo.h2?.fontWeight}）`,
      );
      record(
        geo.statusText.includes("●") &&
          geo.status?.fontSize === "12px" &&
          geo.status?.fontWeight === "600",
        `状态行 12px/600 含●（got "${geo.statusText}" ${geo.status?.fontSize}/${geo.status?.fontWeight}）`,
      );
      record(
        geo.rowBorders.length >= 2 &&
          geo.rowBorders.slice(0, -1).every((w) => w === "1px") &&
          geo.rowBorders[geo.rowBorders.length - 1] === "0px",
        `krow 行间分隔线 = dl.divide-y（分隔只在行间、末行无；got ${geo.rowBorders.join("/")}）`,
      );
      // 2026-12-16 迁移：`.acts` footer 退役（v6.3 动作上收 ⋯ 菜单，info sheet 纯展示，
      // info-sheet.tsx:67）——能力整体退役，覆盖改反向锁，正向断言在 B 段（⋯ 菜单项）。
      record(
        geo.actsCount === 0,
        `info sheet 无 .acts footer（footer 退役反向锁；got ${geo.actsCount}）`,
      );
      record(
        !geo.rowsText.includes("重命名") && !geo.rowsText.includes("置顶"),
        `info sheet 不含下行动作文案（重命名/置顶 已上收 ⋯ 菜单）`,
      );
      // 第八轮批次 2a：标题 = 会话 displayName（03k:61 h2=会话名），名称不进 krow；effort 行存在
      //（mock 无 effort 字段 → 兜底 "high"，与 EffortSelector 同口径；值不 i18n，CLI 标识符直通）。
      record(geo.h2Text === "AAA-running", `h2 = displayName（got "${geo.h2Text}"）`);
      record(!geo.rowsText.includes("名称"), "krow 无「名称」行（displayName 已上移标题位）");
      record(
        geo.rowsText.includes("推理 effort") && geo.rowsText.includes("high"),
        "effort 行存在（label 推理 effort，值兜底 high）",
      );
      // 第八轮批次 2b：三设置行可点下钻（role=button + › chevron affordance，03k:65-67）。
      const chev = await page.evaluate(() => {
        const dialog = [...document.querySelectorAll("dialog.lg-sheet[open]")].pop();
        const rows = [...(dialog?.querySelectorAll("dl > div[role=button]") ?? [])];
        return rows.map((r) => ({
          label: r.querySelector("dt")?.textContent ?? "",
          chevron: r.querySelector("dd svg") !== null,
        }));
      });
      record(
        chev.length === 3 &&
          chev[0]?.label === "模型" &&
          chev[1]?.label === "权限" &&
          chev[2]?.label === "推理 effort" &&
          chev.every((r) => r.chevron),
        `模型/权限/effort 三行 role=button + chevron（got ${JSON.stringify(chev)}）`,
      );
      // 点模型行 → RuntimeConfigDialog 叠出（Radix 嵌套第二层 dialog，h2=字段名 + 选项行）。
      await page.locator("dialog.lg-sheet[open] dl > div[role=button]").first().click();
      await page.waitForTimeout(400);
      const cfg = await page.evaluate(() => {
        const dialogs = [...document.querySelectorAll("dialog.lg-sheet[open]")];
        const top = dialogs[dialogs.length - 1];
        if (!top) return null;
        return {
          layers: dialogs.length,
          h2: top.querySelector("h2")?.textContent ?? "",
          opts: [...top.querySelectorAll("button")].map((b) => ({
            text: b.textContent?.trim(),
            check: b.querySelector("svg") !== null,
          })),
        };
      });
      record(
        cfg !== null && cfg.layers === 2 && cfg.h2 === "模型",
        `点模型行 → 选择面叠出（dialog 层数 ${cfg?.layers}，h2="${cfg?.h2}"）`,
      );
      record(
        (cfg?.opts ?? []).some((o) => o.text === "Opus" && o.check),
        `选项行 Opus 带 check 选中态（got ${JSON.stringify(cfg?.opts)}）`,
      );
      // 点选即收起（切换无 spinner 状态机，值由 detail 刷新回填）→ 回到 info sheet 层。
      await page
        .locator("dialog.lg-sheet[open]")
        .last()
        .getByRole("button", { name: "Opus" })
        .click();
      await page.waitForTimeout(400);
      const after = await page.evaluate(
        () => [...document.querySelectorAll("dialog.lg-sheet[open]")].length,
      );
      record(after === 1, `点选后选择面收起（dialog 层数 ${after}）`);
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // ── D 问题⑦⑧：插件页几何 + 溢出 ───────────────────────────────
    // 2026-12-16 迁移：h1 = LargeTitleHeading（HIG large title 34/41 700）；
    // 搜索框 = glisse SearchField `.app-search`（36 高 / --radius-input 14）——v1.6 域行
    // 默认收起（.obtn.srch 展开），须先点开展开态 CollapsibleSearchRow 才存在。
    console.log("D. 插件页几何（09）");
    await page.goto(`${WEB_ORIGIN}/plugins`);
    await page.waitForTimeout(900);
    const pgeo = await page.evaluate(() => {
      const h1 = document.querySelector("h1");
      const segc = document.querySelector(".segc");
      const d2 = document.querySelector(".pcard .d2");
      const style = (el) => (el ? getComputedStyle(el) : null);
      return {
        h1: style(h1),
        segc: style(segc),
        d2ow: style(d2)?.overflowWrap,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      };
    });
    if (record(pgeo.h1 !== null, "插件页元素可读")) {
      record(
        pgeo.h1.fontSize === "34px" &&
          pgeo.h1.fontWeight === "700" &&
          pgeo.h1.lineHeight === "41px",
        `h1 34/41/700（HIG large title；got ${pgeo.h1.fontSize}/${pgeo.h1.lineHeight}/${pgeo.h1.fontWeight}）`,
      );
      record(pgeo.segc?.height === "32px", `segc 32px（got ${pgeo.segc?.height}）`);
      record(pgeo.d2ow === "anywhere", `d2 overflow-wrap:anywhere（got ${pgeo.d2ow}）`);
      record(
        pgeo.scrollW <= pgeo.innerW + 1,
        `长命令 fixture 无横向溢出（scrollW ${pgeo.scrollW} ≤ ${pgeo.innerW}）`,
      );
    }
    // 搜索框度量（Apple 实测档：移动 36 / radius.input 14 / 17px；unlayered 覆写
    // index.css `.lg-input.app-search`）。
    await page.getByRole("button", { name: "搜索已安装与市场" }).first().click();
    await page.waitForTimeout(500);
    const psearch = await page.evaluate(() => {
      const el = document.querySelector(".app-search");
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        h: cs.height,
        r: cs.borderRadius,
        fs: cs.getPropertyValue("--lg-control-font").trim(),
      };
    });
    if (record(psearch !== null, "搜索框展开后 .app-search 在场")) {
      record(
        psearch.h === "36px" && psearch.r === "14px",
        `搜索框 36px / r14（--radius-input；got ${psearch.h}/${psearch.r}）`,
      );
      record(psearch.fs === "17px", `搜索框字号 17px（got ${psearch.fs}）`);
    }

    // ── E 问题⑥：全局文件列表（移动，列表单源）─────────────────────
    // 2026-12-16 迁移：gfcard/gfrow 卡形态 2026-12-05 退役 → 现 = `.sgroup.plain`（无外壳，
    // margin/padding/背景/圆角全 0）+ `.setrow` 行原语 + `.sicon` 图标方块（page 档 29/r10）
    // + `.tt` 主文本 17px（page 密度）+ `.st` 副行 + `.mt` 尾槽。退役形态改反向锁。
    console.log("E. 全局文件（/files）列表单源");
    await page.goto(`${WEB_ORIGIN}/files`);
    await page.waitForTimeout(900);
    const tree = page.getByLabel("Project files");
    record(await tree.isVisible().catch(() => false), "mainPage 全局文件区可见");
    const fgeo = await page.evaluate(() => {
      const h1 = document.querySelector("h1");
      const group = document.querySelector(".sgroup.plain");
      // 首行可能是目录返回行（如「..」），断言针对项目行 proj1 取证。
      const row = [...(group?.querySelectorAll(".setrow") ?? [])].find(
        (el) => (el.querySelector(".tt")?.textContent ?? "").trim() === "proj1",
      );
      const tt = row?.querySelector(".tt");
      const st = row?.querySelector(".st");
      const live = row?.querySelector(".mt .live");
      const icon = row?.querySelector(".sicon");
      const cs = (el) => (el ? getComputedStyle(el) : null);
      const rect = icon?.getBoundingClientRect();
      return {
        h1: cs(h1),
        groupRadius: cs(group)?.borderRadius,
        ttFs: cs(tt)?.fontSize,
        ttText: tt?.textContent?.trim() ?? "",
        stText: st?.textContent?.trim() ?? "",
        liveText: live?.textContent?.trim() ?? "",
        iconBox: rect ? `${Math.round(rect.width)}×${Math.round(rect.height)}` : null,
        iconRadius: cs(icon)?.borderRadius,
        gfcard: document.querySelectorAll(".gfcard").length,
        gfrow: document.querySelectorAll(".gfrow").length,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      };
    });
    if (record(fgeo.groupRadius !== null, "列表单源元素可读（.sgroup.plain 在场）")) {
      record(fgeo.gfcard === 0 && fgeo.gfrow === 0, "旧卡形态退役（.gfcard/.gfrow 计数 0）");
      record(fgeo.groupRadius === "0px", `plain 组无外壳（圆角 ${fgeo.groupRadius}）`);
      record(
        fgeo.ttText === "proj1" && fgeo.ttFs === "17px",
        `项目行 .tt = proj1 @17px（page 密度；got "${fgeo.ttText}" ${fgeo.ttFs}）`,
      );
      record(
        fgeo.iconBox === "29×29" && fgeo.iconRadius === "10px",
        `.sicon 29×29 r10（page 档；got ${fgeo.iconBox}/${fgeo.iconRadius}）`,
      );
      // 副行 = files.projectMetaActive「{{count}} 实例 · 最近 {{time}}」（有在飞会话时）；
      // 全部空闲则是 projectMetaIdle「空闲 · 最近」——按 mock（3 实例 / 2 在飞）断言活跃态文案。
      record(
        fgeo.stText.includes("3 实例") && fgeo.stText.includes("最近"),
        `副行统计（got "${fgeo.stText}"）`,
      );
      record(fgeo.liveText === "● 2/3", `尾槽 ● running/实例（got "${fgeo.liveText}"）`);
      record(fgeo.scrollW <= fgeo.innerW + 1, `无横向溢出（${fgeo.scrollW} ≤ ${fgeo.innerW}）`);
    }

    // ── E2 全局同构 review 批 A-3：全局文件页 ＋ 新建重名校验生效 ──────────
    // 此前 siblingNames 硬编码 []——输入既有项目名（proj1）应即时红字 + 创建禁用；
    // 现 hook 内置真实 files query（与页面列表同 key dedupe）。
    console.log("E2. 全局文件页 ＋ 新建重名校验（A-3 漂移修复）");
    // 根目录不可写（服务器根）——先点项目行进项目目录（cwd=proj1，＋ 才可写）。
    await page.locator(".sgroup.plain .setrow").filter({ hasText: "proj1" }).first().click();
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "添加" }).first().click();
    await page.waitForTimeout(500);
    await page.getByRole("menuitem", { name: "新建…" }).click();
    await page.waitForTimeout(700);
    const nameInput = page.locator("#new-item-name");
    // 重名源 = 目标目录（proj1 根）已有条目 index.ts（files mock 根层）——直接输入该名。
    await nameInput.fill("index.ts");
    await page.waitForTimeout(300);
    const conflict = await page.evaluate(() => {
      const dialog = document.querySelector("dialog.lg-dialog[open]");
      const alert = dialog?.querySelector('[role="alert"]');
      const createBtn = [...(dialog?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent.trim() === "创建",
      );
      return {
        alertText: alert?.textContent?.trim() ?? null,
        disabled: createBtn ? createBtn.disabled : null,
      };
    });
    record(conflict.alertText !== null, `重名红字行内提示（got "${conflict.alertText}"）`);
    record(conflict.disabled === true, `重名时创建钮禁用（got disabled=${conflict.disabled}）`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    // ── F 问题⑨⑩⑪⑬：项目工作台（chips 工具态/取消回 tab/路径/ticon 间距）─────────
    console.log("F. 项目工作台（问题⑨⑩⑪⑬）");
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(900);
    const ticon = page.getByRole("button", { name: "检视面板" });
    // F4 问题⑬：检视钮 = NavActionButton（40×40 视觉盒 + ::after 扩 44 热区，图标 20px，
    // frontend-notes §31：热区声明 ≠ 实际命中，断布局盒 + 图标显式尺寸）。
    const tgeo = await page.evaluate(() => {
      const btn = document.querySelector('button[aria-label="检视面板"]');
      if (!btn) return { count: 0, w: null, svg: null };
      const svg = btn.querySelector("svg");
      return {
        count: document.querySelectorAll('button[aria-label="检视面板"]').length,
        w: btn.getBoundingClientRect().width,
        svg: svg ? Math.round(svg.getBoundingClientRect().width) : null,
      };
    });
    if (record(tgeo.count === 1, `检视钮 ×1（got ${tgeo.count}）`)) {
      record(
        tgeo.w !== null && Math.abs(tgeo.w - 40) < 1,
        `检视钮视觉盒 40px（NavActionButton；got ${tgeo.w}）`,
      );
      record(tgeo.svg === 20, `检视钮图标 20px（svg 显式尺寸；got ${tgeo.svg}）`);
    }
    // F1 问题⑨：聚焦 agent 的 chips 行在进文件工具后隐藏（此前只 gate 聚焦实例类型漏 tool）。
    // v1.4（03f）退役语义：chips 行整体删除（2026-09-28 真机反馈连 terminal tmux chip 一并删），
    // 问题⑨⑩的「chips 隐藏/恢复」不再存在——恒不渲染即为正确态。
    await ticon.click();
    await page.waitForSelector('[data-inspection-panel="open"]', { timeout: 5000 });
    await page.waitForTimeout(400);
    record((await page.locator(".chips").count()) === 0, "开面板后 chips 恒不渲染（问题⑨）");
    // F2 问题⑩：关面板（‹ 工作台）→ URL 无 tab 维度（panelOpen 内存态，不写回）。
    await page.locator('[data-inspection-panel="open"] [data-nav-bar] button').first().click();
    await page.waitForTimeout(500);
    record(!page.url().includes("tab="), `关面板 URL 无 tab（got ${page.url()}）`);
    record((await page.locator(".chips").count()) === 0, "agent chips 行已退役（v1.4）");
    // F3 v1.4 批3（链接直达 03ab）：面板内点文件 = file 预览标签新增/激活——树点 src →
    // deep.ts，断言 file 标签「deep.ts」激活 + 叠层内 l3-file-preview（transient L3 旧体系退役）。
    // 2026-12-16 迁移：文件树行 = 列表单源 `.setrow`（FileTreeRows 原生 button.setrow）。
    await ticon.click();
    await page.waitForTimeout(500);
    await page.locator('[data-panel-tab-body="files"] .setrow', { hasText: "src" }).first().click();
    await page.waitForTimeout(500);
    await page
      .locator('[data-panel-tab-body="files"] .setrow', { hasText: "deep.ts" })
      .first()
      .click();
    await page.waitForTimeout(700);
    const f3 = await page.evaluate(() => {
      const panel = document.querySelector('[data-inspection-panel="open"]');
      const deepTab = panel?.querySelector('[role="tab"][aria-label="deep.ts"]');
      const preview = panel?.querySelector(
        '[data-panel-tab-body="file:proj1/src/deep.ts"] [data-role="file-preview-pane"]',
      );
      return {
        hasTab: deepTab != null,
        selected: deepTab?.getAttribute("aria-selected") === "true",
        preview: preview != null,
        backLabel:
          panel?.querySelector("[data-nav-bar] button")?.getAttribute("aria-label")?.trim() ?? "",
      };
    });
    record(f3.hasTab && f3.selected, `树点 deep.ts → file 标签激活（got ${JSON.stringify(f3)}）`);
    record(f3.preview, "file 标签叠层渲染 l3-file-preview");
    record(
      f3.backLabel === "工作台",
      `file 标签态面板 nav 仍为「工作台」（got "${f3.backLabel}"）`,
    );

    // ── G 第三轮：链接直达标签动线 + 历史浮层加载态（①）+ 下拉收起（③）──
    console.log("G. 第三轮（标签直达/加载态/下拉收起）");
    // G1 v1.4 批3：点回 files 标签 = 回树（内容保活：crumb 停在 src、deep.ts 标签不丢）。
    await page.locator('[data-inspection-panel="open"] [role="tab"][aria-label="文件"]').click();
    await page.waitForTimeout(500);
    const g1 = await page.evaluate(() => {
      const panel = document.querySelector('[data-inspection-panel="open"]');
      const filesTab = panel?.querySelector('[role="tab"][aria-label="文件"]');
      return {
        filesSelected: filesTab?.getAttribute("aria-selected") === "true",
        crumb: panel?.querySelector(".crumb")?.textContent ?? "",
        deepTabKept: panel?.querySelector('[role="tab"][aria-label="deep.ts"]') != null,
      };
    });
    record(g1.filesSelected, `点 files 标签回树（got ${JSON.stringify(g1)}）`);
    record(g1.crumb.includes("src"), `树保活 crumb 停在 src（got "${g1.crumb}"）`);
    record(g1.deepTabKept, "deep.ts file 标签保活不丢");

    // G2 问题⑭：git 变更行 → 面板内 diff（panelDiff 瞬态 L3）→ back = 「Git 检视」
    //（03r 原型）→ 点后回面板 Git 标签。
    // 2026-12-16 迁移：＋ 菜单用 DOM click 派发打开，不走 Playwright 真实点击。实测事件链：
    // 真实点击使焦点落到 ＋ 钮，glisse 卡入场时把焦点移入卡 → Chromium 对 `.ptabs`（可横向
    // 滚动的 tab 条）补派一次 scroll → glisse ContextMenu 的 document 级 `scroll` capture
    // 监听一律 dismiss（glisse/dist/index.js），菜单 open → leaving 约 20ms 内瞬开瞬关。
    // DOM 派发无指针/焦点序列，菜单内容与后续导航断言不受影响（同 rules §26 菜单项
    // dispatchEvent 先例）。
    await page.locator('button[aria-label="新建标签"]').dispatchEvent("click");
    await page.waitForTimeout(300);
    await page.getByRole("menuitem", { name: /Git/ }).click();
    await page.waitForTimeout(500);
    // 叠层保活（perf-review m1）后 files 面板 invisible 保活在 children——限定 Git 标签叠层。
    // 2026-12-16 迁移：git 变更行 = ListRow `.setrow`（行根 div role=button）。
    await page
      .locator('[data-panel-tab-body="git"] .setrow', { hasText: "deep.ts" })
      .first()
      .click();
    await page.waitForTimeout(700);
    const gitBack = await page.evaluate(() => {
      const panel = document.querySelector('[data-inspection-panel="open"]');
      return {
        back:
          panel?.querySelector("[data-nav-bar] button")?.getAttribute("aria-label")?.trim() ?? "",
        title: panel?.querySelector("[data-nav-bar] h1")?.textContent?.trim() ?? "",
      };
    });
    record(
      gitBack.back === "Git 检视" && gitBack.title === "deep.ts",
      `git diff L3 back =「Git 检视」+ title = deep.ts（got ${JSON.stringify(gitBack)}）`,
    );
    await page.locator('[data-inspection-panel="open"] [data-nav-bar] button').first().click();
    await page.waitForTimeout(500);
    const g2 = await page.evaluate(() => {
      const panel = document.querySelector('[data-inspection-panel="open"]');
      const on = panel?.querySelector('[role="tab"][aria-selected="true"]');
      return on?.getAttribute("aria-label") ?? null;
    });
    record(g2 === "Git", `git diff back 回面板 Git 标签（got ${g2}）`);

    // G3 问题①：历史 sheet 打开先见加载骨架（[role=status]）再见数据行。
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(900);
    // v1.5 批1：/projects/$key 直链即聚焦态（autoFocus 上次实例）——h1 内 AAA-running 是
    // ▾ 切换触发器，误点会开 Radix modal 菜单（外部 aria-hidden → ⋯ 移出 a11y tree）。
    await page.getByRole("button", { name: "更多操作" }).click();
    await page.waitForTimeout(300);
    await page.getByRole("menuitem", { name: "会话历史" }).click();
    await page.waitForTimeout(120); // mock 延迟 400ms 的加载窗口内
    const loadVisible = await page
      .locator("[role=status]")
      .last()
      .isVisible()
      .catch(() => false);
    record(loadVisible, "历史 sheet 加载骨架可见（问题①）");
    await page.waitForTimeout(700);
    // 2026-12-16 迁移：历史数据行 = `.hrow`（running 行根是 button.hrow，已结束行是 div.hrow）。
    const histRows = await page.locator(".hrow").count();
    record(histRows >= 1, `历史行渲染（got ${histRows}）`);

    // G4 问题③：sheet 下拉收起（越过 glisse 收起阈值 → 关闭）+ 慢速小位移回弹不关。
    // 2026-12-16 迁移：拖距按 sheet 高运行时自适应（frontend-notes §29 铁律——写死数值
    // 会随内容/几何漂移过期）；glisse 阈值 ≈ max(64, 面板高×25%)。
    const sheetH = await page
      .locator("dialog.lg-sheet[open] .lg-sheet-panel")
      .last()
      .evaluate((el) => el.getBoundingClientRect().height)
      .catch(() => 0);
    const dismissDrag = Math.max(90, Math.round(sheetH * 0.45));
    const reboundDrag = Math.max(40, Math.round(sheetH * 0.18));
    const grab = page.locator("dialog.lg-sheet[open] .lg-sheet-handle").last();
    const gb = await grab.boundingBox();
    if (record(gb !== null && sheetH > 0, `grab 条可定位（sheet 高 ${sheetH}px）`)) {
      const cx = gb.x + gb.width / 2;
      const cy = gb.y + gb.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx, cy + dismissDrag, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(500);
      record(
        (await page.locator("dialog.lg-sheet[open]").count()) === 0,
        `下拉 ${dismissDrag}px 越过阈值收起关闭`,
      );
      // 回弹：重开 sheet（mock history 已缓存，直出行），慢速拖 reboundDrag px
      //（v≈0.11px/ms < 阈值，宽度仍在阈值内）。
      await page.getByRole("button", { name: "更多操作" }).click();
      await page.waitForTimeout(300);
      await page.getByRole("menuitem", { name: "会话历史" }).click();
      await page.waitForTimeout(500);
      const gb2 = await page.locator("dialog.lg-sheet[open] .lg-sheet-handle").last().boundingBox();
      if (record(gb2 !== null, "重开 sheet grab 可定位")) {
        const cx2 = gb2.x + gb2.width / 2;
        const cy2 = gb2.y + gb2.height / 2;
        await page.mouse.move(cx2, cy2);
        await page.mouse.down();
        const steps = 5;
        for (let i = 1; i <= steps; i++) {
          await page.mouse.move(cx2, cy2 + (i * reboundDrag) / steps);
          await page.waitForTimeout(90);
        }
        await page.mouse.up();
        await page.waitForTimeout(500);
        record(
          (await page.locator("dialog.lg-sheet[open]").count()) > 0,
          `慢速 ${reboundDrag}px 回弹不关闭`,
        );
      }
    }

    // ── H 第四轮：git 面板溢出（crow 护栏）/ 移动到图标 / 插件页溢出 / 搜索图标 ──
    console.log("H. 第四轮（git 溢出/移动到图标/插件页/搜索图标）");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // H1：git 工具面板超长 commit message → 提交行被父约束、标题 ellipsis、doc 无溢出
    //（列表单源后行根 = 列表行 div；文本截断由 .tx min-width:0 + .tt ellipsis 承担）。
    await page.locator('button[aria-label="检视面板"]').click();
    await page.waitForSelector('[data-inspection-panel="open"]', { timeout: 5000 });
    await page.locator('[role="tab"][aria-label="Git"]').click();
    await page.waitForTimeout(700);
    const h1 = await page.evaluate(() => {
      const commit = document.querySelector("[data-commit-row]");
      const title = commit?.querySelector(".tt");
      return {
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        rowW: commit ? Math.round(commit.getBoundingClientRect().width) : null,
        titleEllipsis: title ? getComputedStyle(title).textOverflow : "",
        titleClip: title ? title.clientWidth < title.scrollWidth : false,
      };
    });
    if (record(h1.rowW !== null, "提交行渲染")) {
      record(h1.docOverflow <= 1, `git 面板无横向溢出（doc 溢出 ${h1.docOverflow}px）`);
      record(h1.rowW <= 393, `提交行被父约束 <=393（got ${h1.rowW}）`);
      record(h1.titleEllipsis === "ellipsis", `.tt ellipsis（got ${h1.titleEllipsis}）`);
      record(h1.titleClip === true, ".tt 实际截断生效（clientWidth < scrollWidth）");
    }
    // H2：文件行右键 → 03w 菜单「移动到…」图标 svg 存在（name="folder" 未注册渲染空白）。
    await page.locator('[role="tab"][aria-label="文件"]').click();
    await page.waitForTimeout(500);
    // （面板 open 态：上一步已开面板，此处切 files 标签）
    await page
      // G1 之后 files cwd 记忆停在 src（§13 持久化语义在探针进程内同样生效），src 下是 deep.ts。
      // 2026-12-16 迁移：行原语 `.frow` 已退役（列表单源 `.setrow`），定位走面板域作用域。
      .locator('[data-panel-tab-body="files"] .setrow')
      .filter({ hasText: "deep.ts" })
      .first()
      .click({ button: "right" });
    await page.waitForTimeout(400);
    const moveItem = page.locator("[role=menuitem]", { hasText: "移动到" }).first();
    record((await moveItem.locator("svg").count()) > 0, "「移动到…」菜单项 svg 图标可见");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // H3：插件页可点卡（button.pcard）宽度语义——此前 w-full(100%) 叠 .pcard 横向 margin
    // 右侧溢出 32px（用户 iPhone 真机「MCP 服务开始超出右边」），且溢出发生在内层滚动容器
    //（overflow-y:auto 连带 overflow-x:auto）内部，doc 层测不到——断言必须量滚动容器层。
    await page.goto(`${WEB_ORIGIN}/plugins`);
    await page.waitForTimeout(900);
    const h3 = await page.evaluate(() => {
      const vw = window.innerWidth;
      const r1 = [...document.querySelectorAll(".pcard .r1")].find((el) =>
        (el.textContent ?? "").includes("probe-very-long-server-name"),
      );
      // 2026-12-16 迁移：可点卡从 button.pcard 换成 div.pcard[role=button]（现行
      // 行原语 = `.pcard setrow`，行根 role=button，见 mobile-plugins-home.tsx）。
      const card = [...document.querySelectorAll("div.pcard")].find((el) =>
        (el.textContent ?? "").includes("probe-very-long-server-name"),
      );
      // 从卡向上找第一个 overflow 滚动容器，量其内部横向溢出（真溢出所在层）。
      let scroller = card;
      while (scroller && scroller !== document.body) {
        const ov = getComputedStyle(scroller).overflowY;
        if (ov === "auto" || ov === "scroll") break;
        scroller = scroller.parentElement;
      }
      return {
        r1Wrap: r1 ? getComputedStyle(r1).overflowWrap : null,
        cardRole: card ? card.getAttribute("role") : null,
        cardRight: card ? Math.round(card.getBoundingClientRect().right) : null,
        cardW: card ? Math.round(card.getBoundingClientRect().width) : null,
        scOverflow: scroller ? scroller.scrollWidth - scroller.clientWidth : null,
        vw,
      };
    });
    record(h3.r1Wrap === "anywhere", `pcard r1 anywhere（got ${h3.r1Wrap}）`);
    if (record(h3.cardRight !== null, "div.pcard 渲染")) {
      record(h3.cardRole === "button", `可点卡 role=button（got ${h3.cardRole}）`);
      record(h3.cardRight <= h3.vw + 1, `卡右缘不出屏（got ${h3.cardRight} / vw ${h3.vw}）`);
      record(h3.cardW <= h3.vw - 32 + 1, `卡宽被 margin 扣减（got ${h3.cardW}）`);
      record(h3.scOverflow <= 1, `滚动容器无横向溢出（got ${h3.scOverflow}px）`);
    }
    // H3b：/plugins/sources 的 button.addsrc 同族修正（fit-content → 撑满）。
    await page.goto(`${WEB_ORIGIN}/plugins/sources`);
    await page.waitForTimeout(700);
    const h3b = await page.evaluate(() => {
      const el = document.querySelector("button.addsrc");
      return el ? Math.round(el.getBoundingClientRect().width) : null;
    });
    if (record(h3b !== null, "button.addsrc 渲染")) {
      record(h3b <= h3.vw - 32 + 1, `addsrc 撑满非 fit-content（got ${h3b}）`);
    }
    // H4：搜索框放大镜 svg 存在（name="search" 未注册渲染空白，×3 处）。
    // H3b 停在 /plugins/sources（无搜索框），回 /plugins 再测。
    // 2026-12-16 迁移：v1.6 搜索框默认收起（`.obtn.srch` 触发展开 row），先展开再断言；
    // 搜索框本体 = glisse AppSearchField（根 div class 含 `app-search`）。
    await page.goto(`${WEB_ORIGIN}/plugins`);
    await page.waitForTimeout(700);
    await page.getByRole("button", { name: "搜索已安装与市场" }).first().click();
    await page.waitForTimeout(500);
    const h4 = await page.evaluate(() => {
      const box = document.querySelector(".app-search");
      return box ? box.querySelector("svg") !== null : false;
    });
    record(h4, "搜索框放大镜 svg 可见");
    // H5：MCP 组 ＋ = 20×20 图标（原型 .plus 形态），非 11px 文字「＋」。
    // 2026-12-16 迁移：组动作已改为**文字动作**（`.psect .r` = 15/600 primary，如「添加」），
    // `.plus` 20px 图标能力退役——反向锁 svg 不在场，正向锁文字动作档位。
    const h5 = await page.evaluate(() => {
      const el = document.querySelector(".psect .r");
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        text: (el.textContent ?? "").trim(),
        hasSvg: el.querySelector("svg") !== null,
        fs: cs.fontSize,
        fw: cs.fontWeight,
        color: cs.color,
      };
    });
    if (record(h5 !== null, "MCP 组右端动作渲染")) {
      record(h5.text.length > 0, `组动作是文字动作（got「${h5.text}」）`);
      record(h5.hasSvg === false, "组动作无 svg 图标（`.plus` 20px 图标形态退役反向锁）");
      record(h5.fs === "15px" && h5.fw === "600", `组动作 15/600（got ${h5.fs}/${h5.fw}）`);
      record(
        h5.color === "rgb(10, 132, 255)" || h5.color === "rgb(0, 122, 255)",
        `组动作为 primary 色（got ${h5.color}）`,
      );
    }
    // H6：行高基准 = tokens.json typography.line-height-ui 1.4（用户拍板方案 A）。
    // v2-primitives 裸字号类统一 var(--line-height-ui)；终端/代码区固定行高（.tterm 22px
    // 等 9 块）不参与，由 rg 机检保证未被覆盖。
    // 2026-12-16 迁移：r1 字阶已升到 17px（2026-12-02 字阶重建）；psect 绑定 HIG title-3
    // 固定行高 1.5625rem（25px），不再走 line-height-ui。
    const h6 = await page.evaluate(() => {
      const cs = (sel, prop) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el)[prop] : null;
      };
      return {
        r1Fs: cs(".pcard .r1", "fontSize"),
        r1Lh: cs(".pcard .r1", "lineHeight"),
        d2Lh: cs(".pcard .d2", "lineHeight"),
        psectLh: cs(".psect", "lineHeight"),
      };
    });
    if (record(h6.r1Lh !== null, "pcard r1 渲染")) {
      record(h6.r1Fs === "17px", `r1 字号 17px（subhead 行主标题档；got ${h6.r1Fs}）`);
      record(h6.r1Lh === "23.8px", `r1 行高 1.4→23.8px（got ${h6.r1Lh}）`);
      record(h6.d2Lh === "18.2px", `d2 行高 1.4→18.2px（13px 副行；got ${h6.d2Lh}）`);
      record(h6.psectLh === "25px", `psect 行高 title-3 固定 25px（got ${h6.psectLh}）`);
    }
    // H3-mrow（原 H3 的 mrow 断言）：市场命中行 `button.mrow setrow` 只在搜索态
    //（query ≥2）渲染——展开搜索 + 输入 "probe" 制造确定性命中后再量宽度（撑满非 fit-content）。
    await page.locator(".app-search input").first().fill("probe");
    await page.waitForTimeout(900);
    const h3mrow = await page.evaluate(() => {
      const el = document.querySelector("button.mrow");
      return el ? { w: Math.round(el.getBoundingClientRect().width), vw: window.innerWidth } : null;
    });
    if (record(h3mrow !== null, "button.mrow 渲染（搜索态市场命中行）")) {
      record(
        Math.abs(h3mrow.w - (h3mrow.vw - 32)) <= 2,
        `mrow 撑满非 fit-content（got ${h3mrow.w}，期望 ≈${h3mrow.vw - 32}）`,
      );
    }
  } finally {
    await browser.close();
  }
  console.log(allPass ? "\n全部断言通过" : "\n存在失败断言");
  process.exit(allPass ? 0 : 1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
