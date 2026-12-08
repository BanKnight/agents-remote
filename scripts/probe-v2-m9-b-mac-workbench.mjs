// M9 批次 b 探针：Mac 工作台四件（redesign-v2 §6.10-3/4/6/7）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）：
//   Part 1（1600×1000 桌面）：
//     - 状态栏 sbar（§6.10-4）：28px 横贯底部 + 「已连接 · N 实例运行中」+「N 项待审批 ›」。
//     - 左栏 seg4 作用域（§6.10-7）：「项目/全部」两段，全部 = 跨项目实例平铺。
//     - Inspector 三段（2026-09-24 拍板：右栏无历史，与 iPhone focus 工具同构）：文件/Git/Wiki。
//     - 分屏按钮（§6.10-3）：GroupHeader icon → 新建终端 ref → dropIntoLeaf right 双窗格
//       + URL 聚焦新终端；SplitGutter 中点 .grip 手柄视觉。
//   Part 2（820×1180 中档移动形态）：无 sbar（桌面专属件，移动端 StatusBar return null）。
//
// mock 数据（不污染真环境、无真会话）；密码自读，不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-v2-m9-b-mac-workbench.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";

// overview candidate 形状（shared OverviewCandidate：sessionId/type 字段）与项目内
// AgentSession/TerminalSession 形状（id 字段）不同，分开构造防止互相污染。
const AGENT_A_OV = {
  type: "agent",
  sessionId: "agent_m9b-1",
  projectName: "proj1",
  provider: "claude",
  displayName: "Probe Agent A",
  status: "running",
  createdAt: "2026-07-26T00:00:00.000Z",
  updatedAt: "2026-07-26T00:00:00.000Z",
};
const AGENT_B_OV = {
  type: "agent",
  sessionId: "agent_m9b-2",
  projectName: "proj2",
  provider: "codex",
  displayName: "Probe Agent B",
  status: "running",
  createdAt: "2026-07-26T01:00:00.000Z",
  updatedAt: "2026-07-26T01:00:00.000Z",
};
const TERM_T_OV = {
  type: "terminal",
  sessionId: "term_m9b-1",
  projectName: "proj1",
  displayName: "probe-term",
  status: "running",
  createdAt: "2026-07-26T02:00:00.000Z",
  updatedAt: "2026-07-26T02:00:00.000Z",
};
const AGENT_A_S = { ...AGENT_A_OV, id: "agent_m9b-1" };
const TERM_T_S = { ...TERM_T_OV, id: "term_m9b-1" };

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

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: ["proj1", "proj2"],
        candidates: [AGENT_A_OV, AGENT_B_OV],
      }),
    }),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ subtitles: {} }),
    }),
  );
  await page.route(/\/api\/approvals$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ approvals: [{ id: "a1" }, { id: "a2" }] }),
    }),
  );
  // approvals-stream WS 一并隔离（真环境空快照会整体覆盖 REST mock → chip 偶发消失）。
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  // sessions-stream WS 同理（use-session-shells applyShellsFrame 用服务端帧**整体覆盖**
  // ["overview"] 缓存）：不 mock 则真实会话顶掉探针 candidates → sbar 实例数 / 「全部」平铺
  // 断言偶发失败。帧与 REST mock 同源。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [AGENT_A_OV, AGENT_B_OV] }));
  });
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [AGENT_A_S] }),
    }),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${AGENT_A_S.id}$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session: AGENT_A_S,
        availableModels: ["sonnet"],
        availablePermissionModes: ["default"],
      }),
    }),
  );
  // GET 列表 / POST 创建（分屏按钮）同 URL，按 method 分流；POST 后 GET 忠实含新终端
  //（真实后端行为——prune refs 依赖此追上，不然新终端 tab 靠 focusId 保护才存活）。
  const createdTerminals = [];
  await page.route(new RegExp(`/api/projects/proj1/terminal-sessions(?:\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      createdTerminals.push(TERM_T_S);
      return r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ session: TERM_T_S }),
      });
    }
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [...createdTerminals] }),
    });
  });
  await page.route(/\/api\/projects\/proj1\/agent-history\?.*$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ entries: [] }),
    }),
  );
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

(async () => {
  const browser = await chromium.launch();
  try {
    console.log("Part 1: 1600×1000 桌面 → sbar / seg4 作用域 / Inspector 三段 / 分屏按钮");
    const ctx = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      locale: "zh-CN",
    });
    const page = await ctx.newPage();
    await setupMocks(page);
    await login(page);
    await page.goto(`${WEB_ORIGIN}/projects/proj1`);
    await page.waitForTimeout(1500);

    // ── sbar ──
    // 审批 chip 等待就绪再读（2026-09-24：死 sleep 1500 在负载时段不够——chip 渲染晚于
    // 读取，连续误报；waitForFunction 目标态等待取代加固断言时序）。
    await page.waitForFunction(
      () => document.querySelector("main > .sbar")?.textContent.includes("待审批") ?? false,
      { timeout: 8000 },
    );
    const sbar = await page.evaluate(() => {
      const el = document.querySelector("main > .sbar");
      if (!el) return null;
      return { h: el.getBoundingClientRect().height, text: el.textContent };
    });
    ok(sbar !== null, "sbar 在（main 直属底部状态栏）");
    if (sbar) {
      ok(Math.abs(sbar.h - 28) <= 1, `sbar 高 28px（实际 ${sbar.h}）`);
      ok(
        sbar.text.includes("已连接") && sbar.text.includes("2 实例运行中"),
        `连接态 + 运行实例数（实际 ${JSON.stringify(sbar.text)}）`,
      );
      ok(
        sbar.text.includes("2 项待审批"),
        `待审批计数在（warning chip，实际 ${JSON.stringify(sbar.text)}）`,
      );
    }

    // ── 左栏会话区：按项目分组（2026-12-07 反馈⑤：seg4 项目/全部退役，恒全部 + 分组） ──
    const sideAside = page.locator("main > div > aside").nth(0);
    ok(
      (await sideAside.locator('[role="tablist"]').count()) === 0,
      "侧栏无 seg4 作用域切换（项目/全部 退役）",
    );
    const groupHeaders = await sideAside
      .locator("[data-side-group-header]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-side-group-header")));
    ok(
      groupHeaders.join(",") === "proj1,proj2",
      `会话按项目分组（组头 = proj1,proj2；实际 ${JSON.stringify(groupHeaders)}）`,
    );
    const sideText = await sideAside.evaluate((el) => el.textContent ?? "");
    ok(sideText.includes("Probe Agent A"), "proj1 组含本项目实例 Probe Agent A");
    ok(sideText.includes("Probe Agent B"), "proj2 组含其他项目实例 Probe Agent B（恒全部）");
    // 组头折叠：proj2 收起 → 行不可见；再展开恢复。
    // 标题区折叠钮 = 组头内第一个带 aria-expanded 的 button（Radix trigger「＋」也带
    // aria-expanded，DOM 序里标题钮在前）。
    const proj2Toggle = sideAside
      .locator('[data-side-group-header="proj2"] button[aria-expanded]')
      .first();
    await proj2Toggle.click();
    await page.waitForTimeout(400);
    ok(
      (await sideAside.locator('[data-side-group="proj2"] [inert]').count()) === 1,
      "proj2 组头可折叠（收起态 inert）",
    );
    await proj2Toggle.click();
    await page.waitForTimeout(400);
    ok(
      (await sideAside.locator('[data-side-group="proj2"] [inert]').count()) === 0,
      "proj2 组头再展开恢复",
    );

    // ── 右栏 ptabs（v1.4 批3：Inspector 分段 .seg4 退役，换 PanelTabBar 动态标签条
    //    （05:99，div[role=tab]）；默认仅「文件」基础标签，「＋」菜单（03ob2）可加
    //    Git/Wiki——三段语义由菜单覆盖，行菜单覆盖见 probe-inspector-row-menus）──
    await page.getByRole("button", { name: "展开右栏" }).click();
    await page.waitForFunction(() => document.querySelectorAll("main > div > aside").length === 2, {
      timeout: 5000,
    });
    const panelTabs = () =>
      page.evaluate(() => {
        const aside = document.querySelectorAll("main > div > aside")[1];
        if (!aside) return null;
        return [...aside.querySelectorAll('[role="tab"]')].map((b) => b.getAttribute("aria-label"));
      });
    const rightTabs = await panelTabs();
    ok(
      rightTabs !== null && rightTabs.join(",") === "文件,Git,页面,Wiki",
      `右栏 ptabs 默认 = [文件,Git,页面,Wiki]（四基础常驻，pages 2026-11-07 平级接入；实际 ${JSON.stringify(rightTabs)}）`,
    );
    // ＋ 菜单四项（文件/Git/页面/Wiki）→ 点「Git」新增并激活（已开 = 激活幂等）。
    await page
      .locator("main > div > aside")
      .nth(1)
      .getByRole("button", { name: "新建标签" })
      .click();
    await page.waitForTimeout(300);
    const newTabItems = await page.evaluate(() =>
      [...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent.trim()),
    );
    ok(
      newTabItems.join(",") === "文件,Git,页面,Wiki",
      `＋ 菜单四项 = 文件/Git/页面/Wiki（实际 ${JSON.stringify(newTabItems)}）`,
    );
    await page.getByRole("menuitem", { name: "Git" }).click();
    await page.waitForTimeout(300);
    const tabsAfterGit = await panelTabs();
    ok(
      tabsAfterGit !== null && tabsAfterGit.join(",") === "文件,Git,页面,Wiki",
      `开 Git = 激活常驻 Git（仍 [文件,Git,页面,Wiki]；实际 ${JSON.stringify(tabsAfterGit)}）`,
    );
    ok(
      (await page
        .locator("main > div > aside")
        .nth(1)
        .getByRole("tab", { name: "Git" })
        .getAttribute("aria-selected")) === "true",
      "Git 标签激活（新增即激活）",
    );
    await page.locator("main > div > aside").nth(1).getByRole("tab", { name: "文件" }).click();

    // ── 分屏按钮 ──
    const leafCount = () =>
      page.evaluate(() => document.querySelectorAll("[data-drop-group]").length);
    // 新 context 无持久化 layout（root=null → EmptyInstanceArea 无 GroupHeader）：
    // 先点左栏实例卡片开第一个窗格，再测分屏。
    await page.locator("main > div > aside").nth(0).getByText("Probe Agent A").click();
    await page.waitForFunction(() => document.querySelectorAll("[data-drop-group]").length === 1, {
      timeout: 5000,
    });
    ok(true, "聚焦实例 → 单窗格（focus effect ensureTab）");
    ok((await leafCount()) === 1, "分屏前单窗格");
    // 分屏按钮语义已变（批 13 反馈⑥ 用户拍板「分屏仅分屏」，WorkbenchRoute onSplitLeaf
    // = splitLeafWithActiveTab 复制激活 tab 开右侧 split，不再新建终端）。
    await page.getByRole("button", { name: "分屏" }).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-drop-group]").length === 2, {
      timeout: 5000,
    });
    ok(true, "分屏后双窗格（splitLeafWithActiveTab 复制激活 tab）");
    await page.waitForTimeout(600);
    ok(
      page.url().includes(`/session/${AGENT_A_S.id}`),
      `URL 保持聚焦原激活实例（无新终端；实际 ${page.url()}）`,
    );
    // 两窗格几何：左右并排（horizontal split），各占约一半宽。
    const splitGeo = await page.evaluate(() => {
      const groups = [...document.querySelectorAll("[data-drop-group]")];
      const rects = groups.map((g) => g.getBoundingClientRect());
      return { sideBySide: rects[0].x < rects[1].x, count: rects.length };
    });
    ok(splitGeo.sideBySide, "分屏为左右并排（horizontal）");
    ok(
      (await page.evaluate(() => document.querySelectorAll(".grip").length)) >= 1,
      "gutter grip 手柄在",
    );
    await ctx.close();

    console.log("Part 2: 820×1180 中档移动形态 → 无 sbar");
    const mobile = await browser.newContext({
      viewport: { width: 820, height: 1180 },
      locale: "zh-CN",
    });
    const mp = await mobile.newPage();
    await setupMocks(mp);
    await login(mp);
    await mp.goto(`${WEB_ORIGIN}/projects`);
    await mp.waitForTimeout(1200);
    ok(
      (await mp.evaluate(() => document.querySelector("main > .sbar"))) === null,
      "移动形态无 sbar（桌面专属件）",
    );
    await mobile.close();

    await browser.close();
    console.log(`\n${passCount} pass, ${failCount} fail`);
    if (failCount > 0) process.exit(1);
  } finally {
    await browser.close();
  }
})();
