// 探针：批 6 项目管理移动端接入（spec §3.2 项目行长按菜单 → 重命名/删除流转）断言。
// PASS/FAIL 入库版；全 mock API（删除/重命名只记录请求，无真实数据变更）；密码自读不打印。
// 断言清单：
//   A0 overview mock 生效：proj-a 项目行唯一渲染（2 实例 · 1 running）
//   A1 触屏长按（pointerType:touch 500ms 阈值，probe-inspector-row-menus 同法）→ ProjectRowMenu
//      浮层出现：三项 = 打开/重命名…/删除…，删除项 computed color = --c-danger
//      （2026-12-14 菜单统一批：ProjectRowMenu 基座换 glisse ContextMenu 卡片，
//       `.lg-context-menu-card[role=menu]` + `[role=menuitem]`；破坏红经 index.css
//       把 --lg-destructive 映射到 --c-danger，与全站一致）
//   A2 菜单几何：glisse 卡片锚定在长按点（top ≈ 长按点 y，容差 12）+ 宽 200–320
//      （min-width 200 / max-width 320）；点击页面空白处 (20,20) → 菜单关闭
//   A3 重命名流转（running>0）：菜单重命名 → 影响提醒两行文案在场 →「继续」→ RenameDialog
//      输入框预填 proj-a
//   A4 删除确认：菜单删除 → 居中 Dialog（[data-slot=dialog-content]，2026-12-08 起不再用贴底
//      sheet：破坏性确认属「一问一答」）+ checkbox 行在场 + 磁盘路径提示行（getProject 回填）+
//      主按钮初始「移出项目（保留文件）」→ 勾选后文案升级「删除项目（含磁盘文件，不可恢复）」
//      且 class 含 bg-error
//   A5 确认执行：DELETE /api/projects/proj-a 带 deleteFiles=true searchParam + mock 响应体
//      {deleted,projectName,filesDeleted} + invalidate → GET /api/overview 重新拉取（本页活跃
//      数据源；["projects"] 在移动项目页无活跃观察者，不产生 GET /api/projects —— 契约现状）。
//      注：overview 有 10s refetchInterval，断言窗口取 DELETE 后 3s，正常 invalidate 为毫秒级。
//   A6 重命名提交：POST /api/projects/proj-a/rename body {"name":"proj-a2"}
// 用法：bun scripts/probe-projects-home-row-menu.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj-a";
const PROJECT_PATH = "/srv/projects/proj-a";
const PROJECT_NAMES = ["proj-a", "proj-b"];

let allPass = true;
function ok(cond, label) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}`);
  if (!cond) allPass = false;
}

function json(body) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

/** "#ff453a" → "rgb(255, 69, 58)"（对齐 getComputedStyle().color 输出形制）。 */
function hexToRgbStr(hex) {
  const n = Number.parseInt(hex.replace("#", ""), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

const iso = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();
// proj-a 2 个 agent 候选（1 working 1 idle）→ 行聚合 instanceCount=2 / runningCount=1；
// **agent 的「运行中」= turn 在飞（working/blocked），running 是 terminal 的进程语义**
// （countsAsRunning 单源）——写过 "running" 则 runningCount=0、影响提醒不弹、A3 恒挂。
// 无 subtitle 字段 → 活动行不出项目 chip，保证「proj-a」文本只在项目行出现。
const CANDIDATES = [
  {
    sessionId: "pa-1",
    projectName: PROJECT,
    displayName: "A 跑动中",
    status: "working",
    provider: "claude",
    type: "agent",
    createdAt: iso(60_000),
    updatedAt: iso(60_000),
  },
  {
    sessionId: "pa-2",
    projectName: PROJECT,
    displayName: "A 闲置",
    status: "idle",
    provider: "claude",
    type: "agent",
    createdAt: iso(120_000),
    updatedAt: iso(120_000),
  },
];

const recorded = {
  /** DELETE /api/projects/proj-a：{search, overviewCountAtDelete} */
  deletes: [],
  /** POST /api/projects/proj-a/rename：{body} */
  renames: [],
  /** GET /api/projects/proj-a（删除菜单取磁盘路径）。 */
  projectDetailGets: 0,
};
let overviewCalls = 0;
let projectsListCalls = 0;

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();

  await page.route(/\/api\/overview\/subtitles(?:\?.*)?$/, (r) =>
    r.fulfill(json({ subtitles: {} })),
  );
  await page.route(/\/api\/overview(?:\?.*)?$/, (r) => {
    overviewCalls += 1;
    return r.fulfill(json({ projectNames: PROJECT_NAMES, candidates: CANDIDATES }));
  });
  await page.route(/\/api\/projects\/proj-a\/rename(?:\?.*)?$/, (r) => {
    const body = r.request().postDataJSON();
    recorded.renames.push({ body });
    const name = typeof body?.name === "string" ? body.name : PROJECT;
    return r.fulfill(
      json({
        project: { agentSessionCount: 2, name, path: PROJECT_PATH, terminalSessionCount: 0 },
      }),
    );
  });
  await page.route(/\/api\/projects\/proj-a(?:\?.*)?$/, (r) => {
    if (r.request().method() === "DELETE") {
      const search = Object.fromEntries(new URL(r.request().url()).searchParams);
      recorded.deletes.push({ overviewCountAtDelete: overviewCalls, search });
      return r.fulfill(json({ deleted: true, filesDeleted: true, projectName: PROJECT }));
    }
    recorded.projectDetailGets += 1;
    return r.fulfill(
      json({
        project: {
          agentSessionCount: 2,
          name: PROJECT,
          path: PROJECT_PATH,
          terminalSessionCount: 0,
        },
      }),
    );
  });
  await page.route(/\/api\/projects(?:\?.*)?$/, (r) => {
    if (r.request().method() === "GET") {
      projectsListCalls += 1;
      return r.fulfill(
        json({
          projects: [
            { agentSessionCount: 2, name: PROJECT, path: PROJECT_PATH, terminalSessionCount: 0 },
          ],
        }),
      );
    }
    return r.fulfill(json({ ok: true }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals(?:\?.*)?$/, (r) => r.fulfill(json({ approvals: [] })));
  // approvals WS 不连（保持 inert）：审批态全走上面 REST mock，真实服务端帧不进探针。
  await page.routeWebSocket(/\/api\/approvals\/stream/, () => {});
  // sessions-stream WS 必须 mock 且与 REST 同源（verification.md 铁律）：use-session-shells
  // 的 applyShellsFrame 用服务端帧**整体覆盖** ["overview"] 缓存——不 mock 则真实实例快照
  // 顶掉探针 candidates，项目行聚合 instances/running 归零，影响提醒不弹（A3 恒挂）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
  });

  // 项目段默认收起（2026-11-05「查看全部」收起 + localStorage 记忆，默认值 false）——
  // 不先展开则 proj-a 行不渲染、A0 恒挂。探针只动自己这个 key（同
  // probe-projects-home-collapse 的口径），登录前 seed。
  await page.addInitScript(() => {
    localStorage.setItem("projectsHome.projectsExpanded", JSON.stringify(true));
  });
  // 登录（真实 dev api，密码自读不打印）→ 进移动项目 Tab。
  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator("input[type='password']").fill(await readAppPassword());
  await page.locator("button[type='submit']").click();
  await page.waitForTimeout(1500);
  await page.goto(`${WEB_ORIGIN}/projects`);

  const row = page.locator("button").filter({ hasText: PROJECT }).first();
  await row.waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(400);
  ok(
    (await page.locator("button").filter({ hasText: PROJECT }).count()) === 1,
    "A0 proj-a 项目行唯一渲染（overview mock）",
  );

  // glisse ContextMenu 卡片（2026-12-14 菜单统一批；原自绘 Popover）。
  const menu = page.locator(".lg-context-menu-card[role='menu']");
  const menuItems = () => menu.locator("[role='menuitem']");

  /** 触屏长按项目行（合成 pointerType:touch pointerdown 过 500ms 阈值）→ 等菜单浮层。 */
  async function longPressRow() {
    const box = await row.boundingBox();
    if (!box) throw new Error("proj-a 行无 boundingBox");
    const seq = {
      bubbles: true,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
      isPrimary: true,
      pointerId: 7,
      pointerType: "touch",
    };
    await row.dispatchEvent("pointerdown", seq);
    await page.waitForTimeout(650);
    await row.dispatchEvent("pointerup", seq);
    await menu.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    return { x: seq.clientX, y: seq.clientY };
  }

  // ── A1 长按开菜单：三项 + 删除项 error 色 ──
  const press1 = await longPressRow();
  const menuOpen = await menu.isVisible().catch(() => false);
  ok(menuOpen, "A1a 长按项目行 → 行操作菜单浮层出现");
  const items = (await menuItems().allTextContents()).map((s) => s.trim());
  ok(
    items.join("/") === "打开/重命名…/删除…",
    `A1b 菜单三项 = 打开/重命名…/删除…（实际 ${items.join("/") || "无"}）`,
  );
  const dangerVar = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--c-danger").trim(),
  );
  const deleteColor = await menuItems()
    .filter({ hasText: "删除…" })
    .evaluate((el) => getComputedStyle(el).color);
  ok(
    deleteColor === hexToRgbStr(dangerVar),
    `A1c 删除项 computed color = --c-danger（实际 ${deleteColor} vs var ${dangerVar}）`,
  );

  // ── A2 菜单几何 + 点空白关闭 ──
  await page.waitForTimeout(450); // glisse 入场 spring（600/46）收敛后再取几何
  const menuBox = await menu.boundingBox();
  ok(
    menuBox !== null && Math.abs(menuBox.y - press1.y) <= 12,
    `A2a glisse 卡片锚定长按点（top ${menuBox?.y.toFixed(1)} vs 长按点 y ${press1.y.toFixed(1)}，容差 12）`,
  );
  ok(
    menuBox !== null && menuBox.width >= 200 && menuBox.width <= 320,
    `A2b glisse 卡片宽 200–320（实际 ${menuBox?.width.toFixed(1)}）`,
  );
  await page.mouse.click(20, 20);
  // glisse 关闭 = 退场 spring 播完才卸载；断言「页面里已无 [role=menu]」（含 leaving 态）。
  await page
    .waitForFunction(() => !document.querySelector("[role='menu']"), { timeout: 3000 })
    .catch(() => {});
  ok(
    await page.evaluate(() => !document.querySelector("[role='menu']")),
    "A2c 点击页面空白处 (20,20) → 菜单关闭",
  );

  // ── A3 重命名流转：running>0 → 影响提醒 → 继续 → RenameDialog 预填 ──
  await longPressRow();
  await menuItems().filter({ hasText: "重命名…" }).click();
  const impactLine1 = "将关闭全部会话实例（2 个 · 其中 1 个运行中）。";
  const impactLine2 = "会话历史保留，项目归属将更新为新名称。";
  await page
    .getByText(impactLine1)
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  const t1 = await page
    .getByText(impactLine1)
    .isVisible()
    .catch(() => false);
  const t2 = await page
    .getByText(impactLine2)
    .isVisible()
    .catch(() => false);
  ok(t1 && t2, "A3a 影响提醒两行文案在场（2 实例 · 1 运行中 + 历史保留归属更新）");
  await page.getByRole("button", { name: "继续" }).click();
  // 影响提醒（Radix）退场动画期间 DismissableLayer 仍挂着 document keydown capture，会把
  // 紧随的 Escape 吃掉（preventDefault，原生 <dialog> 收不到 cancel）——等它真正卸载再继续。
  await page
    .locator('[data-slot="dialog-content"]')
    .waitFor({ state: "detached", timeout: 3000 })
    .catch(() => {});
  const input = page.locator("input[aria-label='重命名']");
  await input.waitFor({ state: "visible", timeout: 5000 });
  ok(
    (await input.inputValue()) === PROJECT,
    `A3b 「继续」→ RenameDialog 预填（实际 ${(await input.inputValue()) || "空"}）`,
  );
  await page.keyboard.press("Escape");
  await input.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(350); // Radix exit + DismissableLayer 清理序（SHEET_UNMOUNT_DELAY 同级）

  // ── A4 删除确认：居中 Dialog（2026-12-08 浮层对齐批把移动端贴底 sheet 删除——破坏性
  // 确认属「一问一答」，按规范不用 sheet；实现保留仓库既有 Radix Dialog 形制，即
  // `[data-slot=dialog-content]` + 内层卡片 div）+ checkbox + 路径行 + 主按钮随勾选升级。
  // 几何改断「居中、宽 = max-w-sm 且留 1rem 缝、卡片圆角 = radius-dialog 26」。
  await longPressRow();
  await menuItems().filter({ hasText: "删除…" }).click();
  const dialogContent = page.locator('[data-slot="dialog-content"]');
  await dialogContent.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(450); // enter 弹簧收敛后再取几何
  const card = dialogContent.locator("> div");
  const geo = await card.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      top: r.top,
      bottom: r.bottom,
      height: r.height,
      vh: window.innerHeight,
      vw: window.innerWidth,
      width: r.width,
      centerX: r.left + r.width / 2,
      radius: getComputedStyle(el).borderRadius,
    };
  });
  ok(
    Math.abs(geo.centerX - geo.vw / 2) <= 1 && geo.top > 40 && geo.bottom < geo.vh - 40,
    `A4a 删除确认居中（centerX ${geo.centerX.toFixed(1)} vs ${(geo.vw / 2).toFixed(1)}，top ${geo.top.toFixed(1)} / bottom ${geo.bottom.toFixed(1)}）`,
  );
  ok(
    geo.width <= 384 && geo.vw - geo.width >= 24,
    `A4b 卡片宽 = max-w-sm 且两侧留缝（实际 ${geo.width.toFixed(1)} vs 视口 ${geo.vw}）`,
  );
  ok(
    geo.radius === "26px",
    `A4b2 卡片圆角 = glisse --lg-dialog-radius 默认 26（实测 ${geo.radius}）`,
  );
  const checkbox = dialogContent.locator('[role="checkbox"]');
  ok((await checkbox.count()) === 1, "A4c checkbox 行在场（整行点按切换）");
  ok(
    (await checkbox.getAttribute("aria-checked")) === "false",
    "A4d checkbox 初始未勾选（默认磁盘保留）",
  );
  ok(
    ((await checkbox.textContent()) ?? "").includes("同时删除磁盘上的项目文件"),
    "A4e checkbox 文案「同时删除磁盘上的项目文件」在场",
  );
  ok(
    ((await dialogContent.textContent()) ?? "").includes(PROJECT_PATH),
    `A4f 磁盘路径提示行在场（getProject 回填 ${PROJECT_PATH}）`,
  );
  const mainBtn = dialogContent.locator("button.rounded-input");
  const initialText = ((await mainBtn.textContent()) ?? "").trim();
  ok(
    initialText === "移出项目（保留文件）",
    `A4g 主按钮初始文案「移出项目（保留文件）」（实际 ${initialText}）`,
  );
  const initialHasError = ((await mainBtn.getAttribute("class")) ?? "")
    .split(/\s+/)
    .includes("bg-error");
  ok(!initialHasError, "A4h 初始主按钮非 bg-error（保留文件档）");
  await checkbox.click();
  const checkedText = ((await mainBtn.textContent()) ?? "").trim();
  ok(
    checkedText === "删除项目（含磁盘文件，不可恢复）",
    `A4i 勾选后主按钮文案升级（实际 ${checkedText}）`,
  );
  const checkedClass = (await mainBtn.getAttribute("class")) ?? "";
  ok(
    checkedClass.split(/\s+/).includes("bg-error"),
    `A4j 勾选后主按钮 class 含 bg-error（实际 ${checkedClass.slice(0, 80)}…）`,
  );

  // ── A5 确认执行：DELETE 带 deleteFiles + invalidate 拉取 ──
  await mainBtn.click();
  const deleteDeadline = Date.now() + 5000;
  while (recorded.deletes.length === 0 && Date.now() < deleteDeadline) {
    await page.waitForTimeout(50);
  }
  const del = recorded.deletes[0];
  ok(
    del !== undefined && del.search.deleteFiles === "true",
    `A5a DELETE /api/projects/proj-a 发出且带 deleteFiles=true（实际 searchParams ${JSON.stringify(del?.search ?? null)}）`,
  );
  if (del) {
    const refetchDeadline = Date.now() + 3000;
    while (overviewCalls <= del.overviewCountAtDelete && Date.now() < refetchDeadline) {
      await page.waitForTimeout(50);
    }
    ok(
      overviewCalls > del.overviewCountAtDelete,
      `A5b mutation 后 invalidate → GET /api/overview 重新拉取（本页活跃源；DEL 时计数 ${del.overviewCountAtDelete} → 现 ${overviewCalls}；GET /api/projects 计数 ${projectsListCalls}，["projects"] 无活跃观察者）`,
    );
  }
  await dialogContent.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(350);

  // ── A6 重命名提交：POST rename body {"name":"proj-a2"} ──
  await longPressRow();
  await menuItems().filter({ hasText: "重命名…" }).click();
  await page
    .getByText(impactLine1)
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  await page.getByRole("button", { name: "继续" }).click();
  await page
    .locator('[data-slot="dialog-content"]')
    .waitFor({ state: "detached", timeout: 3000 })
    .catch(() => {});
  const input2 = page.locator("input[aria-label='重命名']");
  await input2.waitFor({ state: "visible", timeout: 5000 });
  await input2.fill("proj-a2");
  // RenameDialog 已迁 glisse（原生 <dialog open>），不再是 Radix data-slot 容器。
  const renameDialog = input2.locator("xpath=ancestor::dialog[@open]");
  await renameDialog.getByRole("button", { name: "重命名", exact: true }).click();
  const renameDeadline = Date.now() + 5000;
  while (recorded.renames.length === 0 && Date.now() < renameDeadline) {
    await page.waitForTimeout(50);
  }
  const rename = recorded.renames[0];
  ok(
    rename !== undefined && JSON.stringify(rename.body) === JSON.stringify({ name: "proj-a2" }),
    `A6 POST /api/projects/proj-a/rename body = {"name":"proj-a2"}（实际 ${JSON.stringify(rename?.body ?? null)}）`,
  );

  // 探针自清理只关浏览器；mock 之下无任何真实数据变更（删除/重命名均为内存 mock）。

  // ── Part B：iPad 竖屏宽度档（768–1023px，review P1-2 回归锁）——max-sm 命中 = 移动形态
  //（菜单 250px；本仓 sm = 1024 覆写，默认 md=768 会把 iPad 竖屏错落桌面 176px 档）。
  {
    const context = await browser.newContext({
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      viewport: { width: 820, height: 1180 },
    });
    const page = await context.newPage();
    await page.route(/\/api\/overview\/subtitles(?:\?.*)?$/, (r) =>
      r.fulfill(json({ subtitles: {} })),
    );
    await page.route(/\/api\/overview(?:\?.*)?$/, (r) =>
      r.fulfill(json({ projectNames: PROJECT_NAMES, candidates: CANDIDATES })),
    );
    await page.route(/\/api\/projects\/proj-a\/rename(?:\?.*)?$/, (r) =>
      r.fulfill(
        json({
          project: {
            agentSessionCount: 2,
            name: PROJECT,
            path: PROJECT_PATH,
            terminalSessionCount: 0,
          },
        }),
      ),
    );
    await page.route(/\/api\/projects\/proj-a(?:\?.*)?$/, (r) =>
      r.fulfill(
        json({
          project: {
            agentSessionCount: 2,
            name: PROJECT,
            path: PROJECT_PATH,
            terminalSessionCount: 0,
          },
        }),
      ),
    );
    await page.route(/\/api\/projects(?:\?.*)?$/, (r) =>
      r.fulfill(
        json({
          projects: [
            { agentSessionCount: 2, name: PROJECT, path: PROJECT_PATH, terminalSessionCount: 0 },
          ],
        }),
      ),
    );
    await page.route(/\/api\/state\/overview\/pinned-sessions(?:\?.*)?$/, (r) =>
      r.fulfill(json({ sessions: [] })),
    );
    await page.route(/\/api\/approvals(?:\?.*)?$/, (r) => r.fulfill(json({ approvals: [] })));
    await page.routeWebSocket(/\/api\/approvals\/stream/, () => {});
    await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
      ws.send(JSON.stringify({ type: "sessions", sessions: CANDIDATES }));
    });
    // 同 Part A：项目段默认收起（localStorage 记忆）→ 登录前 seed 展开；缺它 B1 恒挂。
    await page.addInitScript(() => {
      localStorage.setItem("projectsHome.projectsExpanded", JSON.stringify(true));
    });

    await page.goto(`${WEB_ORIGIN}/`);
    await page.locator("input[type='password']").fill(await readAppPassword());
    await page.locator("button[type='submit']").click();
    await page.waitForTimeout(1500);
    await page.goto(`${WEB_ORIGIN}/projects`);

    const row = page.locator("button").filter({ hasText: PROJECT }).first();
    await row.waitFor({ state: "visible", timeout: 15000 });
    const menu = page.locator(".lg-context-menu-card[role='menu']");
    const box = await row.boundingBox();
    if (!box) throw new Error("proj-a 行无 boundingBox");
    const seq = {
      bubbles: true,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
      isPrimary: true,
      pointerId: 9,
      pointerType: "touch",
    };
    await row.dispatchEvent("pointerdown", seq);
    await page.waitForTimeout(650);
    await row.dispatchEvent("pointerup", seq);
    await menu.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(450);
    const menuBox = await menu.boundingBox();
    // glisse 卡片宽度与视口无关（min-width 200 / max-width 320）；iPad 竖屏回归锁的语义
    // 由「长按 → 卡片」本身承接（视觉档不再按设备分 250/176 两套）。
    ok(
      menuBox !== null && menuBox.width >= 200 && menuBox.width <= 320,
      `B1 iPad 竖屏（820px）长按 → glisse 卡片宽 200–320（实际 ${menuBox?.width.toFixed(1) ?? "未开"}）`,
    );
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(allPass ? "\nALL PASS" : "\nFAILED");
process.exit(allPass ? 0 : 1);
