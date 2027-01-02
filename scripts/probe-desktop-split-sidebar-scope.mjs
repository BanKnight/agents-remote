// 桌面多窗格：激活 tab → 侧边栏跟随该 tab 的项目 scope（redesign-v2 §6.86）。
//
// 用户反馈：单屏激活会话 tab 侧栏跟项目，多屏激活第二窗格 tab 侧栏不跟。
// 断言（DOM 几何 / aria-current / URL 硬数据，禁截图）：
//   A. 多窗格点第二窗格会话 tab → URL 切 /projects/proj2/session/<id>、侧栏 proj2；
//      A3b 同 tabId 双挂（两 leaf 各挂一份等值 session ref 字面量、tabId === focusId）从 proj1
//      scope 点第二窗格 tab 仍跟随 proj2 且 activeGroupId 落第二窗格。
//   B. global scope（/projects/session/<id>）点项目会话 tab → 切项目 scope、侧栏 proj2。
//   C. C1 跨项目 file tab（proj2/README.md）从 proj1 scope 点 → /projects/proj2/file/README.md、
//      侧栏 proj2；C2 global scope file tab → /projects/proj1/file/README.md；C3 render tab 从
//      真实 chat（CodeBlock 渲染预览按钮）打开不导航，点 render chip → 清 focus 保当前 scope。
//   D. D1 关掉 focus tab → 新活动 tab 的项目成为 scope；D2 prune（WS 帧去掉非 focus 会话）
//      删 stale tab、focus tab 保留（`t.sessionId === focusId` guard）不跟随；D3 URL 无 focus
//      （scope 根页）时关活动 leaf 的 active tab → 同样跟随新活动 tab 的项目（wasActive 判据）。
//   E. ⌘1/⌘2 聚焦第二窗格 + 侧栏跟随（⌘2 从 proj1 scope 切到 proj2，⌘1 切回）。
//   F. 回归：F1 同项目重复点 tab 零 history 导航（patch pushState/replaceState 计数）、点跨
//      文件 tab 才导航；F2 /files 推入预览 view=preview 不变、在工作台打开切项目 scope（且
//      粘性 leftMode=files 残留进项目 URL）；F3 侧栏项目行点击回归；F4 侧栏全局会话行点击回归。
//   G. 真实分屏按钮（proj1 会话 tab）：分屏后 activeGroupId 落新窗格、URL 仍指 proj1 会话、
//      分屏本身零 history 导航（新窗格激活 tab 与 focus 同项目 atTarget）；而后关掉新窗格活动
//      tab（同 tabId 双挂 → 关的是活动窗格的活动 tab）→ 跟随源窗格剩余 tab。
//
// mock 铁律：overview 与 sessions-stream WS **同源**（§6.85/探针 mock 完备性）；两项目
// proj1/proj2 各一会话；approvals/stream abort 隔离真实 WS。
// 用法：systemd-run --scope --user -p MemoryMax=4G -- bun scripts/probe-desktop-split-sidebar-scope.mjs
import { chromium } from "@playwright/test";
import { mockAgentProviders } from "./lib/agent-provider-mock.mjs";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";

const HB_AGENT = {
  type: "agent",
  sessionId: "agent_hb-1",
  projectName: "proj1",
  provider: "claude",
  displayName: "Probe Alpha",
  status: "running",
  createdAt: "2026-07-26T00:00:00.000Z",
  updatedAt: "2026-07-26T00:00:00.000Z",
};
const HB_AGENT2 = {
  type: "agent",
  sessionId: "agent_hb-2",
  projectName: "proj2",
  provider: "claude",
  displayName: "Probe Beta",
  status: "idle",
  createdAt: "2026-07-26T01:00:00.000Z",
  updatedAt: "2026-07-26T01:00:00.000Z",
};
const HB_AGENT_S = { ...HB_AGENT, id: HB_AGENT.sessionId, mode: "chat" };
const HB_AGENT2_S = { ...HB_AGENT2, id: HB_AGENT2.sessionId, mode: "chat" };

const PREVIEWS = {
  "proj1/README.md": {
    type: "text",
    projectName: "proj1",
    path: "README.md",
    name: "README.md",
    size: 64,
    mtimeMs: 1_700_000_000_000,
    content: "# proj1\n\nhello\n",
  },
  "proj1/index.ts": {
    type: "text",
    projectName: "proj1",
    path: "index.ts",
    name: "index.ts",
    size: 64,
    mtimeMs: 1_700_000_000_000,
    content: "export const a = 1;\n",
  },
  "proj1/src/index.ts": {
    type: "text",
    projectName: "proj1",
    path: "src/index.ts",
    name: "index.ts",
    size: 64,
    mtimeMs: 1_700_000_000_000,
    content: "export const a = 1;\n",
  },
  "proj2/README.md": {
    type: "text",
    projectName: "proj2",
    path: "README.md",
    name: "README.md",
    size: 64,
    mtimeMs: 1_700_000_000_000,
    content: "# proj2\n\nhello\n",
  },
};

const FILE_ENTRIES = {
  "proj1/": [
    { name: "README.md", path: "README.md", type: "file", hidden: false, size: 64 },
    { name: "index.ts", path: "index.ts", type: "file", hidden: false, size: 64 },
    { name: "src", path: "src", type: "directory", hidden: false, size: 0 },
  ],
  "proj1/src": [{ name: "index.ts", path: "src/index.ts", type: "file", hidden: false, size: 64 }],
  "proj2/": [{ name: "README.md", path: "README.md", type: "file", hidden: false, size: 64 }],
};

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

const CANDIDATES = [HB_AGENT, HB_AGENT2];

async function setupMocks(page, state) {
  await mockAgentProviders(page);
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(
      json([
        { name: "proj1", path: "/srv/projects/proj1" },
        { name: "proj2", path: "/srv/projects/proj2" },
      ]),
    ),
  );
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: ["proj1", "proj2"],
        candidates: state.candidates ?? CANDIDATES,
      }),
    ),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/state\/overview\/pinned-sessions.*$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/mcp(\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
  await page.route(/\/api\/skills\/installed\?.*$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/updates\?.*$/, (r) => r.fulfill(json({ updates: [] })));

  const agentDetail = (s) => (r) =>
    r.fulfill(json({ session: s, availableModels: ["opus"], availablePermissionModes: ["plan"] }));
  await page.route(/\/api\/projects\/proj1\/agent-sessions\/agent_hb-1$/, agentDetail(HB_AGENT_S));
  await page.route(/\/api\/projects\/proj2\/agent-sessions\/agent_hb-2$/, agentDetail(HB_AGENT2_S));
  await page.route(/\/api\/projects\/proj[12]\/agent-sessions\/[^/]+\/auto-retry\/status$/, (r) =>
    r.fulfill(json({ scheduled: false })),
  );
  await page.route(/\/api\/projects\/proj[12]\/agent-sessions\/[^/]+\/skill-slash-catalog$/, (r) =>
    r.fulfill(json({ commands: [] })),
  );
  await page.route(/\/api\/projects\/proj[12]\/mcp-ui-resource\?/, (r) =>
    r.fulfill(
      json({
        mimeType: "text/html;profile=mcp-app",
        html: "<!doctype html><html><body><div>probe mcp app</div></body></html>",
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [HB_AGENT_S] })),
  );
  await page.route(/\/api\/projects\/proj2\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [HB_AGENT2_S] })),
  );
  await page.route(/\/api\/projects\/proj[12]\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj[12]\/agent-history\?.*$/, (r) =>
    r.fulfill(json({ entries: [] })),
  );
  await page.route(/\/api\/projects\/(proj[12])\/files\/preview\?path=([^&]+)$/, (r) => {
    const m = r
      .request()
      .url()
      .match(/\/api\/projects\/(proj[12])\/files\/preview\?path=([^&]+)/);
    const key = `${m?.[1]}/${decodeURIComponent(m?.[2] ?? "")}`;
    return r.fulfill(json(PREVIEWS[key] ?? PREVIEWS["proj1/README.md"]));
  });
  await page.route(/\/api\/projects\/(proj[12])\/files(?:\?.*)?$/, (r) => {
    const m = r
      .request()
      .url()
      .match(/\/api\/projects\/(proj[12])\/files(?:\?path=([^&]*))?/);
    const project = m?.[1] ?? "proj1";
    const path = decodeURIComponent(m?.[2] ?? "");
    const parentPath = path ? path.split("/").slice(0, -1).join("/") : "";
    return r.fulfill(
      json({
        projectName: project,
        path,
        parentPath,
        entries: FILE_ENTRIES[`${project}/${path}`] ?? [],
      }),
    );
  });
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        parentPath: null,
        entries: [
          { name: "proj1", path: "proj1", type: "directory", mtimeMs: 0 },
          { name: "proj2", path: "proj2", type: "directory", mtimeMs: 0 },
        ],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj[12]\/git\/(diff|branches)(\?.*)?$/, (r) =>
    r.fulfill(json({ files: [], branches: [] })),
  );
  await page.route(/\/api\/projects\/proj[12]\/wiki.*$/, (r) =>
    r.fulfill(json({ pages: [], matches: [] })),
  );

  // 会话流 WS（chat 形态走 claude-stream）：mock 空流，保存最新句柄供 render 测试喂帧。
  state.claudeStreamConnects = 0;
  state.chatWs = null;
  await page.routeWebSocket(/(claude-stream|agent-sessions\/[^/]+\/stream)(\?|$)/, (ws) => {
    state.claudeStreamConnects++;
    state.chatWs = ws;
    ws.onMessage(() => {});
  });
  // sessions-stream WS：同源帧（overview mock 同步，见 state.candidates）；保存句柄供 prune
  // 测试推帧。
  state.sessionsWs = null;
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    state.sessionsWs = ws;
    ws.send(
      JSON.stringify({
        type: "sessions",
        sessions: state.candidates ?? CANDIDATES,
      }),
    );
  });
}

function pushSessions(state, sessions) {
  state.candidates = sessions;
  state.sessionsWs?.send(JSON.stringify({ type: "sessions", sessions }));
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

const readLayout = (page) =>
  page.evaluate(() => {
    try {
      const raw = localStorage.getItem("workbenchLayoutV4");
      if (!raw) return null;
      const walk = (n, out) => {
        if (!n) return;
        if (n.kind === "leaf") {
          out.push({ id: n.id, activeTabId: n.activeTabId, tabs: n.tabs });
          return;
        }
        for (const c of n.children ?? []) walk(c, out);
      };
      const v = JSON.parse(raw);
      const leaves = [];
      walk(v.root, leaves);
      return { activeGroupId: v.activeGroupId, leaves };
    } catch {
      return null;
    }
  });

const readSidebar = (page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll("nav.side .srow2")];
    return rows.map((el) => ({
      name: el.getAttribute("title"),
      current: el.getAttribute("aria-current"),
      selected: el.classList.contains("selrow"),
    }));
  });

const sidebarSelected = (sidebar, name) => {
  const row = sidebar.find((r) => r.name === name);
  return !!row && row.current === "page" && row.selected;
};

async function waitUrl(page, pred, timeout = 4000) {
  try {
    await page.waitForFunction(pred, null, { timeout });
    return true;
  } catch {
    return false;
  }
}

/** Node 侧轮询 layout（localStorage workbenchLayoutV4）直到 pred 为真（不抛错）。 */
async function waitLayout(page, pred, timeout = 4000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const layout = await readLayout(page);
    if (layout && pred(layout)) return layout;
    await page.waitForTimeout(100);
  }
  return (await readLayout(page)) ?? null;
}

/** Node 侧轮询 state 上的异步句柄（WS 连接）就绪；frame 重载后旧句柄需手动置 null。 */
async function waitNode(pred, timeout = 4000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !!pred();
}

// 与 probe-chat-ui-polish.mjs 同帧形（render tab 走真实 chat CodeBlock）。
function sendUser(send, uuid, id, text) {
  send({
    type: "user",
    uuid,
    message: { id, role: "user", content: [{ type: "text", text }] },
  });
}
function sendAssistantText(send, uuid, id, text) {
  send({
    type: "assistant",
    uuid,
    message: { id, role: "assistant", content: [{ type: "text", text }] },
  });
}
function sendResult(send, uuid, { terminalReason = "completed", numTurns = 1 } = {}) {
  send({
    type: "result",
    uuid,
    terminal_reason: terminalReason,
    subtype: terminalReason === "completed" ? "success" : "error_during_execution",
    num_turns: numTurns,
    total_cost_usd: 0.01,
    duration_ms: 1000,
    usage: { input_tokens: 10, output_tokens: 10 },
  });
}

/** 注入 layout + 全量重载到指定 URL（layout atom 首值读 storage）。 */
async function loadLayout(page, layout, url) {
  await page.evaluate((value) => {
    localStorage.setItem("workbenchLayoutV4", JSON.stringify(value));
  }, layout);
  await page.goto(url);
}

(async () => {
  const browser = await chromium.launch();
  let ctx = null;
  try {
    console.log("§6.86 桌面多窗格：激活 tab → 侧栏跟随项目 scope");
    ctx = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      locale: "zh-CN",
    });
    const page = await ctx.newPage();
    const state = { candidates: CANDIDATES, claudeStreamConnects: 0 };
    await setupMocks(page, state);
    await login(page);

    // 预置：两项目各一 session + file tab（proj1 scope 下的 proj2/README.md 文件 tab）+
    // 直入 /projects/proj1（侧栏 proj1 选中）——覆盖多窗格与单屏两态。
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(1200);
    const side0 = await readSidebar(page);
    ok(
      sidebarSelected(side0, "proj1") && !sidebarSelected(side0, "proj2"),
      "初始 /projects/proj1 侧栏选中 proj1",
    );
    ok(
      (await page.locator("[data-drop-group]").count()) <= 1,
      "初始单窗格（空 layout 无残留分屏）",
    );

    // ── A. 多窗格：proj1 会话 tab + proj2 会话 tab，分屏后第二窗格点 proj2 tab ──
    console.log("A. 多窗格 tab 激活 → 侧栏跟随");
    // 直接注入 layout：左 leaf = proj1 session，右 leaf = proj2 session，activeGroupId 在左 leaf
    //（模拟用户聚焦第一窗格时第二窗格已开着 proj2 会话），再点第二窗格 proj2 tab。
    await page.evaluate(() => {
      const layout = {
        root: {
          kind: "split",
          id: "split-probe-a",
          direction: "horizontal",
          children: [
            {
              kind: "leaf",
              id: "leaf-a1",
              tabs: [{ kind: "session", projectName: "proj1", sessionId: "agent_hb-1" }],
              activeTabId: "agent_hb-1",
            },
            {
              kind: "leaf",
              id: "leaf-a2",
              tabs: [{ kind: "session", projectName: "proj2", sessionId: "agent_hb-2" }],
              activeTabId: "agent_hb-2",
            },
          ],
          sizes: { "leaf-a1": 1, "leaf-a2": 1 },
        },
        activeGroupId: "leaf-a1",
        maximized: null,
      };
      localStorage.setItem("workbenchLayoutV4", JSON.stringify(layout));
    });
    // scope 切到 proj1 并聚焦 proj1 session（A1）；再按 ⌘2 激活第二窗格（proj2 会话）→
    // 侧栏应跳 proj2。
    await page.goto(`${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`);
    await page.waitForTimeout(900);
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1/session/agent_hb-1"),
      "A1 进入 proj1 会话 scope",
    );
    ok(
      (await page.locator("[data-drop-group]").count()) === 2,
      "A1 双窗格渲染（注入 layout 生效）",
    );
    // 第二窗格 tab 被选中（现有 focus effect 保留 activeGroupId 边界：scope 变化不把 activeGroupId
    // 回写第一窗格）。直接点第二窗格 tab chip（同 proj2 session）。
    const secondLeaf = page.locator('[data-drop-group="leaf-a2"]');
    ok((await secondLeaf.count()) === 1, "A2 第二窗格 leaf-a2 在场");
    // 点第二窗格的 proj2 会话 tab（标签 = displayName / sessionId 前缀），不应因 tabId ===
    // focusId 早退（同 ref 双挂场景）。先确认第二窗格 active 为 proj2 会话。
    const lhs = await readLayout(page);
    ok(
      lhs?.leaves.length === 2,
      `A2 双 leaf（${lhs?.leaves.map((l) => `${l.id}:${l.activeTabId}`).join(" | ")}）`,
    );
    // 第一窗格点 proj2 会话 tab（跨项目 tab 激活）：proj1 scope 下激活 proj2 →
    // URL 切 /projects/proj2/session/agent_hb-2、侧栏 proj2。
    await page.locator('[data-drop-group="leaf-a2"] .tb button').first().click();
    await page.waitForTimeout(700);
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `A3 点第二窗格 proj2 tab → URL ${page.url()}`,
    );
    const sideA = await readSidebar(page);
    ok(
      sidebarSelected(sideA, "proj2") && !sidebarSelected(sideA, "proj1"),
      "A3 侧栏选中 proj2（proj1 取消）",
    );
    // A3b：同 tabId 双挂（两窗格各挂一份等值 session ref 字面量，与 splitLeafWithActiveTab
    // 复制同 ref 等价）→ 从 proj1 scope 点第二窗格同 tabId 的 tab（tabId === focusId 早退曾
    // 命中）仍须跟随。两 leaf active 均为 proj2 会话。
    await page.evaluate(() => {
      const dup = { kind: "session", projectName: "proj2", sessionId: "agent_hb-2" };
      const layout = {
        root: {
          kind: "split",
          id: "split-probe-a3b",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "leaf-b1", tabs: [dup], activeTabId: "agent_hb-2" },
            { kind: "leaf", id: "leaf-b2", tabs: [dup], activeTabId: "agent_hb-2" },
          ],
          sizes: { "leaf-b1": 1, "leaf-b2": 1 },
        },
        activeGroupId: "leaf-b1",
        maximized: null,
      };
      localStorage.setItem("workbenchLayoutV4", JSON.stringify(layout));
    });
    // 先在 proj1 scope 打开（同 tabId 双挂 + scope=proj1 偏离 tab 项目），点第二窗格同 tabId tab。
    // focusId 必须在双挂 leaf 中（found=leaf-b1 且其 activeTabId===focusId → focus effect 不动布局，
    // activeGroupId 留 leaf-b1、URL 留 proj1 scope）。
    await page.goto(`${WEB_ORIGIN}/projects/proj1/session/agent_hb-2`);
    await page.waitForTimeout(900);
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1/session/agent_hb-2"),
      "A3b 回到 proj1 scope（同 tabId 双挂 setup）",
    );
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(
        sidebarSelected(s, "proj1") && l?.activeGroupId === "leaf-b1",
        "A3b setup：侧栏 proj1、activeGroupId 留 leaf-b1",
      );
    }
    await page.locator('[data-drop-group="leaf-b2"] .tb button').first().click();
    await page.waitForTimeout(700);
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `A3b 同 tabId 双挂：点第二窗格 tab（tabId === focusId）→ URL ${page.url()}`,
    );
    const sideA3b = await readSidebar(page);
    ok(
      sidebarSelected(sideA3b, "proj2") && !sidebarSelected(sideA3b, "proj1"),
      "A3b 侧栏选中 proj2（早退已移除）",
    );
    ok(
      (await readLayout(page))?.activeGroupId === "leaf-b2",
      `A3b 第二窗格成为 activeGroupId（${(await readLayout(page))?.activeGroupId}）`,
    );

    // ── B. global scope 激活项目会话 tab → 切到项目 scope ──
    console.log("B. global scope 点 tab → 切到项目 scope");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-b0",
          tabs: [{ kind: "session", projectName: "proj2", sessionId: "agent_hb-2" }],
          activeTabId: "agent_hb-2",
        },
        activeGroupId: "leaf-b0",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/session/agent_hb-2`,
    );
    await page.waitForTimeout(900);
    ok(
      await waitUrl(page, () => location.pathname === "/projects/session/agent_hb-2"),
      "B setup：global scope /projects/session/agent_hb-2",
    );
    {
      const s = await readSidebar(page);
      ok(
        !sidebarSelected(s, "proj1") && !sidebarSelected(s, "proj2"),
        "B setup：global scope 无项目选中",
      );
    }
    await page.locator('[data-drop-group="leaf-b0"] .tb button').first().click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `B global scope 点项目会话 tab → 切项目 scope（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"), "B 侧栏选中 proj2");
      ok(
        l?.activeGroupId === "leaf-b0" && l?.leaves[0]?.tabs.length === 1,
        "B 单 leaf 不变、tabs 仍 1",
      );
    }

    // ── C1. 跨项目 file tab（proj1 scope 激活 proj2/README.md）→ 切 proj2 scope ──
    console.log("C1. 跨项目 file tab → 切项目 scope");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-c",
          tabs: [
            { kind: "session", projectName: "proj1", sessionId: "agent_hb-1" },
            { kind: "file", path: "proj2/README.md" },
          ],
          activeTabId: "agent_hb-1",
        },
        activeGroupId: "leaf-c",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`,
    );
    await page.waitForTimeout(900);
    await page
      .locator('[data-drop-group="leaf-c"] .tb', { hasText: "README.md" })
      .locator("button")
      .first()
      .click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/file/README.md"),
      `C1 跨项目 file tab → URL ${page.url()}`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(
        sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"),
        "C1 侧栏选中 proj2（proj1 取消）",
      );
      ok(
        l?.leaves[0]?.activeTabId === "file_proj2/README.md",
        `C1 activeTabId = file_proj2/README.md（${l?.leaves[0]?.activeTabId}）`,
      );
      ok(
        (await page
          .locator('[data-drop-group="leaf-c"] .tb.on', { hasText: "README.md" })
          .count()) === 1,
        "C1 活动 tab chip 为 README.md",
      );
    }

    // ── C2. global scope 激活 file tab（proj1/README.md）→ 切 proj1 scope ──
    console.log("C2. global scope file tab → 切项目 scope");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-c2",
          tabs: [
            { kind: "session", projectName: "proj2", sessionId: "agent_hb-2" },
            { kind: "file", path: "proj1/README.md" },
          ],
          activeTabId: "agent_hb-2",
        },
        activeGroupId: "leaf-c2",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/session/agent_hb-2`,
    );
    await page.waitForTimeout(900);
    await page
      .locator('[data-drop-group="leaf-c2"] .tb', { hasText: "README.md" })
      .locator("button")
      .first()
      .click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1/file/README.md"),
      `C2 global scope file tab → URL ${page.url()}`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj1") && !sidebarSelected(s, "proj2"), "C2 侧栏选中 proj1");
      ok(
        l?.leaves[0]?.activeTabId === "file_proj1/README.md",
        `C2 activeTabId = file_proj1/README.md（${l?.leaves[0]?.activeTabId}）`,
      );
    }

    // ── C3. render tab：chat CodeBlock 渲染预览打开（不导航）→ 点 render chip 清 focus 保 scope ──
    console.log("C3. render tab 不跟随项目（清 focus 保当前 scope）");
    state.chatWs = null;
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-cr",
          tabs: [{ kind: "session", projectName: "proj1", sessionId: "agent_hb-1" }],
          activeTabId: "agent_hb-1",
        },
        activeGroupId: "leaf-cr",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`,
    );
    ok(await waitNode(() => state.chatWs !== null), "C3 chat WS 已连接");
    {
      const send = (d) => state.chatWs.send(JSON.stringify(d));
      send({ type: "session_init", resume: false });
      sendUser(send, "u-render", "m-u-render", "渲染 html 示例");
      sendAssistantText(
        send,
        "a-render",
        "m-a-render",
        '示例：\n\n```html\n<div id="probe">hi</div>\n```\n',
      );
      sendResult(send, "r-render", { terminalReason: "completed", numTurns: 1 });
    }
    const renderBtn = page.getByRole("button", { name: "渲染预览" }).first();
    await renderBtn.waitFor({ timeout: 8000 });
    await renderBtn.click();
    await page.waitForTimeout(600);
    {
      const l = await readLayout(page);
      ok(
        l?.leaves[0]?.tabs.length === 2 && String(l?.leaves[0]?.activeTabId).startsWith("render_"),
        `C3 渲染预览开 render tab（${l?.leaves[0]?.activeTabId}）`,
      );
      ok(
        new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1",
        "C3 打开 render tab 不导航（focus 不变）",
      );
    }
    await page
      .locator('[data-drop-group="leaf-cr"] .tb', { hasText: "HTML 渲染" })
      .locator("button")
      .first()
      .click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1"),
      `C3 点 render chip → 清 focus 保 proj1 scope（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj1"), "C3 侧栏仍选中 proj1");
      ok(String(l?.leaves[0]?.activeTabId).startsWith("render_"), "C3 activeTabId 仍为 render tab");
      ok(
        (await page
          .locator('[data-drop-group="leaf-cr"] .tb.on', { hasText: "HTML 渲染" })
          .count()) === 1,
        "C3 活动 chip 为 HTML 渲染",
      );
    }

    // ── D1. 关掉 focus tab → 跟随新活动 tab（跨项目）──
    console.log("D1. 关 focus tab → 跟随新活动 tab 的项目");
    const D_LAYOUT = {
      root: {
        kind: "leaf",
        id: "leaf-d",
        tabs: [
          { kind: "session", projectName: "proj1", sessionId: "agent_hb-1" },
          { kind: "session", projectName: "proj2", sessionId: "agent_hb-2" },
        ],
        activeTabId: "agent_hb-1",
      },
      activeGroupId: "leaf-d",
      maximized: null,
    };
    await loadLayout(page, D_LAYOUT, `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`);
    await page.waitForTimeout(900);
    await page.locator('[data-drop-group="leaf-d"] .tb.on button[aria-label="最小化"]').click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `D1 关 proj1 会话 tab → 跟随 proj2 会话（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"), "D1 侧栏选中 proj2");
      ok(
        l?.leaves[0]?.tabs.length === 1 &&
          l?.leaves[0]?.tabs[0]?.sessionId === "agent_hb-2" &&
          l?.leaves[0]?.activeTabId === "agent_hb-2" &&
          l?.activeGroupId === "leaf-d",
        `D1 剩余 agent_hb-2 且 active（${JSON.stringify(l?.leaves[0])}）`,
      );
    }

    // ── D2. prune（WS 帧去掉非 focus 会话）→ 删 stale tab，focus 保留不跟随 ──
    console.log("D2. prune：删 stale tab、focus tab 保留不跟随");
    state.sessionsWs = null;
    await loadLayout(page, D_LAYOUT, `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`);
    ok(await waitNode(() => state.sessionsWs !== null), "D2 sessions WS 已连接");
    await page.waitForTimeout(600);
    pushSessions(state, [HB_AGENT]);
    {
      const l = await waitLayout(
        page,
        (x) => x.leaves[0]?.tabs.length === 1 && x.leaves[0]?.tabs[0]?.sessionId === "agent_hb-1",
      );
      ok(
        l?.leaves[0]?.tabs.length === 1 && l?.leaves[0]?.tabs[0]?.sessionId === "agent_hb-1",
        "D2 prune 掉 proj2 stale tab（剩 agent_hb-1）",
      );
    }
    await page.waitForTimeout(500);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(
        new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1",
        `D2 focus tab 保留不跟随（${page.url()}）`,
      );
      ok(sidebarSelected(s, "proj1"), "D2 侧栏仍 proj1");
      ok(l?.leaves[0]?.activeTabId === "agent_hb-1", "D2 activeTabId 仍 agent_hb-1");
    }
    pushSessions(state, []);
    await page.waitForTimeout(700);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(
        new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1" &&
          l?.leaves[0]?.tabs.length === 1 &&
          sidebarSelected(s, "proj1"),
        "D2 空会话帧：focus tab 仍保留（prune guard 跳过 focusId）、scope 不变",
      );
    }
    pushSessions(state, CANDIDATES);

    // ── D3. URL 无 focus（scope 根页）时关活动 leaf 的 active tab → 同样跟随新活动 tab ──
    // code review §6.86 P2-4：onCloseTab 判据要看 layout 活动 leaf 的 activeTabId（wasActive），
    // 不能只看 focusId —— scope 根页 URL 无 focus，关活动 tab 后新活动 tab 的项目应成为 scope。
    console.log("D3. 无 focus（scope 根页）关活动 tab → 跟随新活动 tab 的项目");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-d3",
          tabs: [
            { kind: "session", projectName: "proj2", sessionId: "agent_hb-2" },
            { kind: "session", projectName: "proj1", sessionId: "agent_hb-1" },
          ],
          activeTabId: "agent_hb-1",
        },
        activeGroupId: "leaf-d3",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1`,
    );
    await page.waitForTimeout(900);
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1"),
      "D3 setup：proj1 scope 根页（无 focus）",
    );
    await page.locator('[data-drop-group="leaf-d3"] .tb.on button[aria-label="最小化"]').click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `D3 关活动 tab（无 focus）→ 跟随新活动 tab proj2（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"), "D3 侧栏选中 proj2");
      ok(
        l?.leaves[0]?.tabs.length === 1 && l?.leaves[0]?.activeTabId === "agent_hb-2",
        `D3 剩余 agent_hb-2 且 active（${JSON.stringify(l?.leaves[0])}）`,
      );
    }

    // ── D3b. 非活动 tab 关闭不动 focus/scope ──
    console.log("D3b. 关非活动 tab 不动 focus/scope");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-d3b",
          tabs: [
            { kind: "session", projectName: "proj1", sessionId: "agent_hb-1" },
            { kind: "session", projectName: "proj2", sessionId: "agent_hb-2" },
          ],
          activeTabId: "agent_hb-1",
        },
        activeGroupId: "leaf-d3b",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`,
    );
    await page.waitForTimeout(900);
    // 非活动 tab chip（.tb:not(.on)）的 ✕ 在 hover-capable 环境默认 opacity-0（仍可点）。
    await page
      .locator('[data-drop-group="leaf-d3b"] .tb:not(.on)')
      .locator('button[aria-label="最小化"]')
      .click();
    await page.waitForTimeout(600);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(
        new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1",
        `D3b 关非活动 tab URL 不变（${page.url()}）`,
      );
      ok(sidebarSelected(s, "proj1"), "D3b 侧栏仍 proj1");
      ok(
        l?.leaves[0]?.tabs.length === 1 &&
          l?.leaves[0]?.tabs[0]?.sessionId === "agent_hb-1" &&
          l?.leaves[0]?.activeTabId === "agent_hb-1",
        `D3b 非活动 tab 已移除、agent_hb-1 仍 active（${JSON.stringify(l?.leaves[0])}）`,
      );
    }

    // ── E. ⌘1/⌘2 聚焦窗格 + 侧栏跟随 ──
    console.log("E. ⌘1/⌘2 聚焦第二窗格 + 侧栏跟随");
    await loadLayout(
      page,
      {
        root: {
          kind: "split",
          id: "split-probe-e",
          direction: "horizontal",
          children: [
            {
              kind: "leaf",
              id: "leaf-e1",
              tabs: [{ kind: "session", projectName: "proj1", sessionId: "agent_hb-1" }],
              activeTabId: "agent_hb-1",
            },
            {
              kind: "leaf",
              id: "leaf-e2",
              tabs: [{ kind: "session", projectName: "proj2", sessionId: "agent_hb-2" }],
              activeTabId: "agent_hb-2",
            },
          ],
          sizes: { "leaf-e1": 1, "leaf-e2": 1 },
        },
        activeGroupId: "leaf-e1",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`,
    );
    await page.waitForTimeout(900);
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press("Control+2");
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `E ⌘2 → 第二窗格 proj2（${page.url()}）`,
    );
    await page.waitForTimeout(500);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"), "E ⌘2 侧栏选中 proj2");
      ok(l?.activeGroupId === "leaf-e2", `E ⌘2 activeGroupId=leaf-e2（${l?.activeGroupId}）`);
    }
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press("Control+1");
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1/session/agent_hb-1"),
      `E ⌘1 → 第一窗格 proj1（${page.url()}）`,
    );
    await page.waitForTimeout(500);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      ok(sidebarSelected(s, "proj1") && !sidebarSelected(s, "proj2"), "E ⌘1 侧栏选中 proj1");
      ok(l?.activeGroupId === "leaf-e1", `E ⌘1 activeGroupId=leaf-e1（${l?.activeGroupId}）`);
    }

    // ── F1. 同项目重复点 tab 零 history 导航；点跨文件 tab 才导航 ──
    console.log("F1. 重复点当前 tab 不导航；跨文件 tab 才导航");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-f",
          tabs: [
            { kind: "session", projectName: "proj1", sessionId: "agent_hb-1" },
            { kind: "file", path: "proj1/src/index.ts" },
          ],
          activeTabId: "agent_hb-1",
        },
        activeGroupId: "leaf-f",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`,
    );
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      window.__navCount = 0;
      const origPush = history.pushState;
      const origReplace = history.replaceState;
      history.pushState = function (...a) {
        window.__navCount++;
        return origPush.apply(this, a);
      };
      history.replaceState = function (...a) {
        window.__navCount++;
        return origReplace.apply(this, a);
      };
    });
    await page.locator('[data-drop-group="leaf-f"] .tb.on button').first().click();
    await page.waitForTimeout(500);
    {
      const nav = await page.evaluate(() => window.__navCount);
      ok(nav === 0, `F1 重复点当前 tab 零 history 导航（__navCount=${nav}）`);
      ok(new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1", "F1 URL 不变");
    }
    await page
      .locator('[data-drop-group="leaf-f"] .tb', { hasText: "index.ts" })
      .locator("button")
      .first()
      .click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1/file/src/index.ts"),
      `F1 点跨文件 tab → /projects/proj1/file/src/index.ts（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      const l = await readLayout(page);
      const nav = await page.evaluate(() => window.__navCount);
      ok(nav >= 1, `F1 跨文件 tab 有导航（__navCount=${nav}）`);
      ok(sidebarSelected(s, "proj1"), "F1 侧栏选中 proj1");
      ok(
        l?.leaves[0]?.activeTabId === "file_proj1/src/index.ts",
        `F1 activeTabId = file_proj1/src/index.ts（${l?.leaves[0]?.activeTabId}）`,
      );
      ok(
        (await page
          .locator('[data-drop-group="leaf-f"] .tb.on', { hasText: "index.ts" })
          .count()) === 1,
        "F1 活动 chip 为 index.ts",
      );
    }

    // ── F2. /files mainPage 推入预览 view=preview 不变；在工作台打开切项目 scope ──
    console.log("F2. /files 推入预览不变 + 在工作台打开切项目 scope");
    state.chatWs = null;
    state.sessionsWs = null;
    await page.evaluate(() => localStorage.removeItem("workbenchLayoutV4"));
    await page.goto(`${WEB_ORIGIN}/files`);
    await page.waitForTimeout(1000);
    await page.locator("nav.side .srow2[title='proj1']").waitFor({ timeout: 5000 });
    {
      const scopeSeg = page.locator(".seg4").getByText("proj1", { exact: true });
      if ((await scopeSeg.count()) > 0) {
        await scopeSeg.click();
        await page.waitForTimeout(800);
      }
      await page.getByText("index.ts", { exact: true, timeout: 5000 }).first().click();
    }
    await page.waitForTimeout(900);
    {
      const u = new URL(page.url());
      ok(u.pathname === "/files/file/proj1/index.ts", `F2 点文件 → 推入预览（${u.pathname}）`);
      ok(u.searchParams.get("view") === "preview", `F2 view=preview（${u.search}）`);
      ok(
        (await page.locator("header button", { hasText: "全局文件" }).count()) === 1,
        "F2 header 显示全局文件（推入态在场）",
      );
      ok(
        (await page.locator("h1.font-mono").textContent()) === "index.ts",
        "F2 推入预览页标题 index.ts",
      );
      ok((await page.locator(".tabstrip").count()) === 0, "F2 推入预览无 tabstrip");
    }
    await page.locator("header").locator('[aria-label="更多操作"]').click();
    await page.waitForTimeout(400);
    await page.locator('[role="menu"]').getByText("在工作台打开").click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj1/file/index.ts"),
      `F2 在工作台打开 → /projects/proj1/file/index.ts（${page.url()}）`,
    );
    await page.waitForTimeout(700);
    {
      const s = await readSidebar(page);
      ok(sidebarSelected(s, "proj1"), "F2 在工作台打开后侧栏选中 proj1");
      // §6.86 边界：leftMode=files 粘性残留进项目 URL（project scope 下不派生 mainPage UI，无害）。
      ok(
        new URL(page.url()).searchParams.get("leftMode") === "files",
        `F2 粘性 leftMode=files 残留（${new URL(page.url()).search}）`,
      );
      ok((await page.locator(".tabstrip").count()) === 1, "F2 tabstrip 在场（进入工作台）");
      ok(
        (await page.locator(".tabstrip .tb", { hasText: "index.ts" }).count()) >= 1,
        "F2 tabstrip 含 index.ts tab",
      );
      ok((await page.locator("h1.font-mono").count()) === 0, "F2 推入预览页已退出");
    }

    // ── F3. 侧栏项目行点击回归 ──
    console.log("F3. 侧栏项目行点击回归");
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(700);
    await page.locator("nav.side .srow2[title='proj2']").click();
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2"),
      `F3 侧栏点 proj2 → /projects/proj2（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      ok(sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"), "F3 侧栏选中 proj2");
    }

    // ── F4. 侧栏全局会话行点击回归 ──
    console.log("F4. 侧栏会话行点击回归");
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(700);
    {
      const row = page.locator("nav.side .srow2.inst", { hasText: "Probe Beta" }).first();
      await row.waitFor({ timeout: 5000 });
      await row.click();
    }
    ok(
      await waitUrl(page, () => location.pathname === "/projects/proj2/session/agent_hb-2"),
      `F4 侧栏点 Probe Beta → proj2 会话（${page.url()}）`,
    );
    await page.waitForTimeout(400);
    {
      const s = await readSidebar(page);
      ok(sidebarSelected(s, "proj2") && !sidebarSelected(s, "proj1"), "F4 侧栏选中 proj2");
    }

    // ── G. 真实分屏按钮：分屏后新窗格激活 tab 与 focus 同项目 → atTarget 零二次导航；
    //       而后关掉新窗格活动 tab（同 tabId 双挂）→ 走 onCloseTab wasActive + 跟随 ──
    console.log("G. 真实分屏按钮（atTarget 零导航）+ 关新窗格活动 tab 跟随");
    await loadLayout(
      page,
      {
        root: {
          kind: "leaf",
          id: "leaf-g",
          tabs: [{ kind: "session", projectName: "proj1", sessionId: "agent_hb-1" }],
          activeTabId: "agent_hb-1",
        },
        activeGroupId: "leaf-g",
        maximized: null,
      },
      `${WEB_ORIGIN}/projects/proj1/session/agent_hb-1`,
    );
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      window.__navCount = 0;
      const origPush = history.pushState;
      const origReplace = history.replaceState;
      history.pushState = function (...a) {
        window.__navCount++;
        return origPush.apply(this, a);
      };
      history.replaceState = function (...a) {
        window.__navCount++;
        return origReplace.apply(this, a);
      };
    });
    await page.getByRole("button", { name: "分屏" }).first().click();
    {
      const l = await waitLayout(page, (x) => x.leaves.length === 2);
      ok(
        l?.leaves.length === 2,
        `G 分屏按钮产生双窗格（${l?.leaves.map((x) => x.id).join(" | ")}）`,
      );
      ok(
        l?.activeGroupId === l?.leaves[1]?.id && l?.leaves[1]?.activeTabId === "agent_hb-1",
        `G 新窗格 active 且 activeGroupId 落新窗格（${l?.activeGroupId}）`,
      );
    }
    await page.waitForTimeout(600);
    {
      const nav = await page.evaluate(() => window.__navCount);
      const s = await readSidebar(page);
      ok(
        new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1",
        `G 分屏后 URL 仍 proj1 会话（${page.url()}）`,
      );
      ok(nav === 0, `G 分屏同项目 atTarget 零 history 导航（__navCount=${nav}）`);
      ok(sidebarSelected(s, "proj1"), "G 侧栏选中 proj1");
    }
    // 关掉新窗格（活动 leaf）的活动同 tabId → 源窗格仍留着同 tab（同 tabId 双挂）→ 新活动 tab 同项目
    await page
      .locator(
        `[data-drop-group="${(await readLayout(page))?.activeGroupId}"] .tb.on button[aria-label="最小化"]`,
      )
      .click();
    await page.waitForTimeout(600);
    {
      const l = await readLayout(page);
      const s = await readSidebar(page);
      ok(
        l?.leaves.length === 1 && l?.leaves[0]?.activeTabId === "agent_hb-1",
        `G 关新窗格活动 tab 后剩源窗格 agent_hb-1（${JSON.stringify(l?.leaves.map((x) => x.id))}）`,
      );
      ok(
        new URL(page.url()).pathname === "/projects/proj1/session/agent_hb-1" &&
          sidebarSelected(s, "proj1"),
        "G 关新窗格活动 tab 后 URL/侧栏仍 proj1",
      );
    }
  } catch (err) {
    failCount++;
    console.error(`  ✗ 异常：${err?.stack ?? err}`);
  } finally {
    await ctx?.close().catch(() => {});
    await browser.close();
    console.log(`\n${passCount} pass, ${failCount} fail`);
    if (failCount > 0) process.exit(1);
  }
})();
