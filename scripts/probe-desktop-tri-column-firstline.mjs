// 探针：桌面三栏第一行同一水平线 + 左栏历史态（05c 批5 规模化）断言（PASS/FAIL，入库版）。
// 2026-09-29 真机反馈：① 三栏第一行同线（.side pt 6 + 组头热区 20px → 首行中心 16）；
// ② dsep→内容间距（组头热区 28→20 + microlabel 页私 mt）；③ 历史态批5：segc 三段内嵌计数
//（服务端 filter 聚合）+ 按名搜索 + 五档组头 + 底部「没有更多」+ 行右键菜单（恢复/删除…）。
// 断言：F0-F5 三栏第一行几何；H1-H14 历史态（segc/行数/搜索/组头/尾态/尾注/链/过滤/菜单/字号）。
// tabstrip 用 route mock（m9-d 同法：mock 一个 running session）。
// 密码自读不打印。用法: bun scripts/probe-desktop-tri-column-firstline.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = "proj1";

let allPass = true;
function ok(cond, label) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}`);
  if (!cond) allPass = false;
}

/** 当前打开的行菜单（role=menu portal 在 body 末尾，inspector-row-menus 同法）。 */
async function readMenu(page) {
  return page.evaluate(() => {
    const menus = [...document.querySelectorAll("[role='menu']")].filter((el) => {
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden";
    });
    const menu = menus[menus.length - 1];
    if (!menu) return { open: false, items: [] };
    return {
      open: true,
      items: [...menu.querySelectorAll("[role='menuitem']")].map((el) => el.textContent.trim()),
    };
  });
}

/** 行菜单 open 目标态等待（超时不抛——readMenu 返回 open:false 走断言 FAIL，不崩探针）。 */
async function waitMenuOpen(page) {
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll("[role='menu']")].some((el) => {
          const s = getComputedStyle(el);
          return s.display !== "none" && s.visibility !== "hidden";
        }),
      { timeout: 5000 },
    )
    .catch(() => {});
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();

  // 2026-12-07 侧栏按项目分组后，会话行数据源 = overview candidates（不再是项目
  // agent-sessions 查询）——candidates 必须含该会话，否则组内只显示「暂无活跃会话」。
  const TRI_CANDIDATE = {
    type: "agent",
    projectName: projectName,
    sessionId: "agent_tri-sess-1",
    displayName: "tri 会话",
    status: "running",
    provider: "claude",
    createdAt: "2026-09-29T00:00:00.000Z",
    updatedAt: "2026-09-29T00:00:00.000Z",
  };
  // 第二个会话：G11+ 分组卡分隔线断言需要组内 ≥2 行（名称刻意不与「tri 会话」互含，
  // 防 F 段 getByText 子串命中两行触发 strict violation）。
  const TRI_CANDIDATE_2 = {
    ...TRI_CANDIDATE,
    sessionId: "agent_tri-sess-2",
    displayName: "tri 另一个会话",
    status: "idle",
    createdAt: "2026-09-29T01:00:00.000Z",
    updatedAt: "2026-09-29T01:00:00.000Z",
  };
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: [projectName],
        candidates: [TRI_CANDIDATE, TRI_CANDIDATE_2],
      }),
    }),
  );
  // sessions-stream WS 与 REST 同源（verification.md：真实帧会整体覆盖 overview 缓存）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [TRI_CANDIDATE, TRI_CANDIDATE_2] }));
  });
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [] }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sessions: [
          {
            id: "agent_tri-sess-1",
            type: "agent",
            provider: "claude",
            projectName: "proj1",
            displayName: "tri 会话",
            status: "running",
            createdAt: "2026-09-29T00:00:00.000Z",
            updatedAt: "2026-09-29T00:00:00.000Z",
          },
        ],
        total: 1,
      }),
    }),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [], total: 0 }),
    }),
  );
  // 历史态 mock：1 活跃 + 6 已结束（全部=7/进行中=1/已结束=6），lastActivityAt 倒序自造。
  const histEntry = (i, active) => ({
    claudeSessionId: `tri-hist-${i}`,
    provider: "claude",
    title: `tri 历史 ${i}`,
    firstMessage: `tri 历史 ${i} 首条消息`,
    hasActiveSession: active,
    activeSessionId: active ? "agent_tri-sess-1" : undefined,
    lastActivityAt: new Date(Date.now() - i * 86_400_000).toISOString(),
    startedAt: new Date(Date.now() - i * 86_400_000).toISOString(),
    fileSize: 4096,
  });
  const historyEntries = [
    histEntry(0, true),
    ...Array.from({ length: 6 }, (_, i) => histEntry(i + 1, false)),
  ];
  // 批5 契约 mock：filter 切片 + search 按名过滤 + counts（search 后 filter 前聚合）+
  // nextCursor=null（无下页 → 底部「没有更多」态）。
  await page.route(/\/api\/projects\/proj1\/agent-history(?:\?.*)?$/, (r) => {
    const url = new URL(r.request().url());
    const search = url.searchParams.get("search") ?? "";
    const filter = url.searchParams.get("filter") ?? "all";
    const matched = historyEntries.filter((e) => !search || (e.title ?? "").includes(search));
    const entries =
      filter === "active"
        ? matched.filter((e) => e.hasActiveSession)
        : filter === "ended"
          ? matched.filter((e) => !e.hasActiveSession)
          : matched;
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entries,
        counts: {
          all: matched.length,
          active: matched.filter((e) => e.hasActiveSession).length,
          ended: matched.filter((e) => !e.hasActiveSession).length,
        },
        nextCursor: null,
        filter,
      }),
    });
  });

  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator("input[type='password']").fill(await readAppPassword());
  await page.locator("button[type='submit']").click();
  await page.waitForTimeout(1500);
  await page.goto(`${WEB_ORIGIN}/projects/${projectName}?v=1`);
  await page.waitForSelector("nav.side", { timeout: 15000 });
  // 点实例行进 tab 视图（m9-d F 段同法：GroupShell data-drop-group 出现 = tabstrip 渲染）。
  await page.locator("nav.side").getByText("tri 会话").click();
  await page
    .waitForFunction(() => document.querySelectorAll("[data-drop-group]").length >= 1, {
      timeout: 5000,
    })
    .catch(() => {});
  await page.waitForSelector(".tabstrip", { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(500);

  const data = await page.evaluate(() => {
    const centerOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return +(r.top + r.height / 2).toFixed(1);
    };
    const boxOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: +r.top.toFixed(1), h: +r.height.toFixed(1) };
    };
    const side = document.querySelector("nav.side");
    return {
      sideTt: centerOf(side?.querySelector(".ghead .tt")),
      tabstrip: boxOf(document.querySelector(".tabstrip")),
      tabTb: centerOf(document.querySelector(".tabstrip .tb")),
      inspector: centerOf(document.querySelector("[data-desktop-inspector] .glabel2")),
    };
  });

  ok(data.tabstrip !== null, "F0 tabstrip 渲染（mock session）");
  ok(data.tabstrip?.h === 32, `F1 tabstrip 高 32px（实际 ${data.tabstrip?.h}）`);
  ok(data.tabstrip?.top === 0, `F2 tabstrip 顶格 y=0（实际 ${data.tabstrip?.top}）`);
  ok(
    data.tabTb !== null && Math.abs(data.tabTb - 16) <= 0.5,
    `F3 中栏 tab 文字中心 = 16（实际 ${data.tabTb}）`,
  );
  ok(
    data.sideTt !== null && data.tabTb !== null && Math.abs(data.sideTt - data.tabTb) <= 1,
    `F4 左栏首行「项目」中心 = tab 中心（实际 side ${data.sideTt} vs tab ${data.tabTb}）`,
  );
  ok(
    data.inspector !== null && data.tabTb !== null && Math.abs(data.inspector - data.tabTb) <= 1,
    `F5 右栏首行「检视」中心 = tab 中心（实际 inspector ${data.inspector} vs tab ${data.tabTb}）`,
  );

  // ── G 段：分组会话列表组头（2026-12-07 反馈⑤：项目分组 ghead，去 glisse Toolbar） ──
  // 组头 = 20 高行（panel 密度，frontend-notes §43）：标题区可折叠 button（aria-expanded）
  // + 两个 20×20 无底 icon 按钮（clock / plus）。Toolbar 是 macOS 窗口级控件、不进侧栏
  // 组内动作位（HIG sidebars.md；glisse 最小 28px 玻璃胶囊也重于组头语境）。
  const ginfo = await page.evaluate(() => {
    const header = document.querySelector("nav.side [data-side-group-header]");
    if (!header) return null;
    const r = header.getBoundingClientRect();
    const cs = getComputedStyle(header);
    const titleBtn = header.querySelector("button[aria-expanded]");
    const iconButtons = [...header.querySelectorAll("button[aria-label]")];
    return {
      h: Math.round(r.height),
      mt: cs.marginTop,
      mb: cs.marginBottom,
      hasToolbar: header.querySelector(".lg-toolbar-group") !== null,
      expanded: titleBtn?.getAttribute("aria-expanded") ?? null,
      btnLabels: iconButtons.map((b) => b.getAttribute("aria-label")),
      btnSizes: iconButtons.map((b) => {
        const br = b.getBoundingClientRect();
        return [Math.round(br.width), Math.round(br.height)];
      }),
    };
  });
  ok(ginfo !== null, "G0 侧栏项目分组组头在场（data-side-group-header）");
  ok(ginfo?.h === 20, `G1 组头行高 20（panel 档，去 Toolbar 胶囊；实际 ${ginfo?.h}）`);
  ok(
    ginfo?.mt === "4px" && ginfo?.mb === "4px",
    `G2 组头上下 4px（my-1；实际 ${ginfo?.mt} / ${ginfo?.mb}）`,
  );
  ok(
    ginfo?.hasToolbar === false &&
      JSON.stringify(ginfo?.btnSizes) ===
        JSON.stringify([
          [20, 20],
          [20, 20],
        ]),
    `G3 组头两个 20×20 无底 icon 按钮、无 glisse Toolbar（实际尺寸 ${JSON.stringify(
      ginfo?.btnSizes,
    )} / toolbar=${ginfo?.hasToolbar}）`,
  );
  ok(
    ginfo?.expanded === "true",
    `G4 标题区折叠按钮默认展开（aria-expanded；实际 ${ginfo?.expanded}）`,
  );
  ok(
    JSON.stringify(ginfo?.btnLabels) === JSON.stringify(["查看历史会话", "新建会话"]),
    `G5 组头 = 历史/新建两个 icon 按钮（aria-label 承载；实际 ${JSON.stringify(ginfo?.btnLabels)}）`,
  );

  // ── G6-G10 组头「新建会话」菜单：锚定 plus 自身（glib 坐标卡向右铺准 / aria / 点外关闭）──
  // 2026-12-14 菜单统一批（§54）：ActionMenu 桥改为 glisse ContextMenu 卡，侧栏内无空间向左的
  // align=end 不再适用——卡自触发点向右打开（触发器在侧栏右端）。触发器 aria 由
  // GlisseMenuCard 的事件桥注入（aria-haspopup/aria-expanded，detail===0 键盘路径补首行焦点）。
  // 按 aria-label 定位而非 role：菜单打开后 glisse 卡为 top-layer popover，role 查询仍可见，
  // 但 aria-label 定位不受浮层挂载顺序影响，沿用原口径。
  const plusBtn = page
    .locator("nav.side [data-side-group-header]")
    .first()
    .locator('button[aria-label="新建会话"]');
  const plusBox = await plusBtn.boundingBox();
  await plusBtn.click();
  // 真实点击可能因容器焦点补派的 scroll 触发 glisse scroll-dismiss（§54 已知面），故如探测
  // 没出现则改用合成 click 派发（与原 gtd/m10 探针同口径）。
  // waitMenuOpen 内部吞异常恒返回 undefined，故用显式存在性检查兜底（避免二次点击关掉已开菜单）。
  const menuPresent = async () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".lg-menu-card")].some((el) => {
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden";
      }),
    );
  await page.waitForTimeout(200);
  if (!(await menuPresent())) {
    await page.evaluate(() => {
      document
        .querySelector('button[aria-label="新建会话"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await waitMenuOpen(page);
  }
  const openMenuGeo = await page.evaluate(() => {
    const menus = [...document.querySelectorAll(".lg-menu-card")].filter((el) => {
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden";
    });
    const menu = menus[menus.length - 1];
    if (!menu) return null;
    const r = menu.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right) };
  });
  ok(openMenuGeo !== null, "G6 「新建会话」→ 菜单弹出");
  ok(
    openMenuGeo !== null &&
      plusBox !== null &&
      Math.abs(openMenuGeo.left - Math.round(plusBox.x + plusBox.width)) <= 6,
    `G7 菜单左缘贴「＋」按钮右缘（glisse 坐标卡从触发点向右打开；菜单 ${openMenuGeo?.left} vs 按钮右缘 ${
      plusBox ? Math.round(plusBox.x + plusBox.width) : "?"
    }）`,
  );
  ok(
    openMenuGeo !== null && plusBox !== null && openMenuGeo.left >= Math.round(plusBox.x),
    `G8 菜单不盖触发行（菜单左缘 ${openMenuGeo?.left} ≥ 按钮左缘 ${
      plusBox ? Math.round(plusBox.x) : "?"
    }）`,
  );
  const plusAria = await plusBtn.evaluate((b) => ({
    haspopup: b.getAttribute("aria-haspopup"),
    expanded: b.getAttribute("aria-expanded"),
  }));
  ok(
    plusAria.haspopup === "menu" && plusAria.expanded === "true",
    `G9 「＋」按钮 aria-haspopup/aria-expanded（事件桥注入；实际 ${JSON.stringify(plusAria)}）`,
  );
  await page.keyboard.press("Escape");
  // glisse 卡的关闭：Esc 由 ContextMenu 监听，卡元素退场后 display:none 先行；轮询等退场再读。
  await page
    .waitForFunction(
      () =>
        ![...document.querySelectorAll(".lg-menu-card")].some((el) => {
          const s = getComputedStyle(el);
          return (
            s.display !== "none" &&
            s.visibility !== "hidden" &&
            el.getAttribute("data-phase") === "open"
          );
        }),
      { timeout: 3000 },
    )
    .catch(() => {});
  await page.waitForTimeout(300);
  const menuClosed = await page.evaluate(
    () =>
      ![...document.querySelectorAll(".lg-menu-card")].some((el) => {
        const s = getComputedStyle(el);
        return (
          s.display !== "none" &&
          s.visibility !== "hidden" &&
          el.getAttribute("data-phase") === "open"
        );
      }),
  );
  ok(menuClosed, "G10 Esc 关闭新建会话菜单（glisse 卡退场）");

  // ── G11-G19 侧栏不加分组卡（2026-12-07 用户拍板「最贴合苹果」）────────────────
  // HIG sidebars：侧栏靠小标题 + 组间留白分组、选中为持久胶囊；grouped 卡属于内容区。
  // 项目行 / 各组会话行直接铺在侧栏材质上（.srow2 面板档原语），组头留在行列表外。
  // 同日曾按「带父容器」实现 grouped 卡（--bg-sidebar-card / 卡内分隔线），经用户确认改回。
  const layout = await page.evaluate(() => {
    const side = document.querySelector("nav.side");
    const navRect = side.getBoundingClientRect();
    const sideCs = getComputedStyle(side);
    const padLeft = parseFloat(sideCs.paddingLeft);
    const padRight = parseFloat(sideCs.paddingRight);
    const borderRight = parseFloat(sideCs.borderRightWidth);
    const contentLeft = navRect.left + padLeft;
    const contentRight = navRect.right - borderRight - padRight;
    const projectRow = side.querySelector("button.srow2[title]");
    const group = side.querySelector("[data-side-group]");
    const sessionRows = group ? [...group.querySelectorAll(".srow2.inst")] : [];
    const header = side.querySelector("[data-side-group-header]");
    const selected = side.querySelector(".srow2.selrow");
    const rowRect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        leftDelta: +(r.left - contentLeft).toFixed(1),
        rightDelta: +(r.right - contentRight).toFixed(1),
      };
    };
    const tokenBg = (name) => {
      const probe = document.createElement("div");
      probe.style.background = `var(${name})`;
      document.body.append(probe);
      const v = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return v;
    };
    const sep = sessionRows[1] ? getComputedStyle(sessionRows[1], "::before") : null;
    // 当前聚焦会话行同样带 .selrow —— 「非选中行」要挑真正没有选中态的会话行。
    const plainRow = sessionRows.find((r) => !r.classList.contains("selrow"));
    return {
      cardCount: side.querySelectorAll(".sgroup:not(.plain)").length,
      projectInCard: projectRow ? projectRow.closest(".sgroup") !== null : null,
      project: rowRect(projectRow),
      sessionCount: sessionRows.length,
      sessionInCard: sessionRows.length > 0 ? sessionRows[0].closest(".sgroup") !== null : null,
      headerHasRow: header ? header.querySelector(".srow2") !== null : null,
      plainRowBg: plainRow ? getComputedStyle(plainRow).backgroundColor : null,
      selectedBg: selected ? getComputedStyle(selected).backgroundColor : null,
      selectedRadius: selected ? parseFloat(getComputedStyle(selected).borderTopLeftRadius) : null,
      fillSelected: tokenBg("--fill-selected"),
      radiusTile: parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--radius-tile"),
      ),
      sepContent: sep ? sep.content : null,
    };
  });
  ok(layout.cardCount === 0, `G11 侧栏无分组卡外壳（实际 ${layout.cardCount} 张；HIG sidebars）`);
  ok(layout.projectInCard === false, "G12 项目行直接铺在侧栏材质上（不被 .sgroup 包裹）");
  ok(
    layout.project !== null &&
      Math.abs(layout.project.leftDelta) <= 0.5 &&
      Math.abs(layout.project.rightDelta) <= 0.5,
    `G13 项目行与栏内容同列（左Δ ${layout.project?.leftDelta} / 右Δ ${layout.project?.rightDelta}）`,
  );
  ok(
    layout.sessionCount === 2 && layout.sessionInCard === false,
    `G14 每组会话行裸铺（${layout.sessionCount} 行、无卡包裹）`,
  );
  ok(layout.headerHasRow === false, "G15 组头留在行列表外（section header 不包行）");
  ok(
    layout.plainRowBg === "rgba(0, 0, 0, 0)",
    `G16 非选中行无底色（透明铺在侧栏上；实际 ${layout.plainRowBg}）`,
  );
  ok(
    layout.selectedBg !== null &&
      layout.selectedBg === layout.fillSelected &&
      layout.selectedRadius !== null &&
      Math.abs(layout.selectedRadius - layout.radiusTile) <= 0.5 &&
      layout.selectedRadius > 0,
    `G17 选中 = 胶囊（bg ${layout.selectedBg} = --fill-selected；圆角 ${layout.selectedRadius} = --radius-tile ${layout.radiusTile}）`,
  );
  ok(layout.sepContent === "none", `G18 行间无分隔线（::before content ${layout.sepContent}）`);
  // 卡内「按压不缩放」规则随卡退役——.srow2:active 恢复 scale 0.98（frontend-notes §19）。
  const pressRow = page.locator("nav.side .srow2.inst").first();
  const pressBox = await pressRow.boundingBox();
  if (pressBox) {
    await page.mouse.move(pressBox.x + 40, pressBox.y + pressBox.height / 2);
    await page.mouse.down();
    // 等按压过渡真正落到 0.98 再采（transition scale 120ms）——固定 sleep 会与上一段
    // 菜单退场/Radix pointer-events 还原赛跑，实测首跑读到 1、复跑读到 0.98。
    await page
      .waitForFunction(
        () => {
          const el = document.querySelector("nav.side .srow2:active");
          // 阈值取 0.985：只等「已越过 0.99」会采到过渡中段（实测 0.987，容差边缘）。
          return el ? parseFloat(getComputedStyle(el).scale) <= 0.985 : false;
        },
        undefined,
        { timeout: 2000 },
      )
      .catch(() => {});
  }
  const press = await page.evaluate(() => {
    const el = document.querySelector("nav.side .srow2:active");
    if (!el) return null;
    return { scale: getComputedStyle(el).scale };
  });
  if (pressBox) {
    await page.mouse.move(10, 500); // 移出行再松手：不触发 click 导航
    await page.mouse.up();
  }
  ok(
    press !== null && Math.abs(parseFloat(press.scale) - 0.98) <= 0.01,
    `G19 行按压恢复缩放（scale ${press?.scale} ≈ 0.98；卡内不缩放规则已退役）`,
  );

  // ── N 段：重命名两条路径统一（2026-12-08 浮层对齐批，用户诉求第 2 点） ──
  // 左栏会话行菜单与中栏 tabstrip ⋯ 都走 useInstanceRowActions.rename → useRenameSession
  // → usePromptDialog → glisse Dialog。锁定「结果一致」：两处入口都打开同一个居中 `dialog
  // .lg-dialog[open]`（标题「重命名会话」+ 预填当前名），且左栏行内**不出现**行内 input
  //（曾经的「原地输入」形态）。glisse 浮层定位约定见 frontend-notes §45。
  const sideRow = page
    .locator("nav.side")
    .locator("button.srow2")
    .filter({ hasText: "tri 会话" })
    .first();
  await sideRow.click({ button: "right" });
  await waitMenuOpen(page);
  const renameMenu = await readMenu(page);
  ok(
    renameMenu.open && renameMenu.items.includes("重命名"),
    `N1 会话行菜单含「重命名」（实际 ${renameMenu.items.join("/") || "未开"}）`,
  );
  // 浮层几何（用户第 5 点：圆角与遮罩向 glisse 对齐，2026-12-08 批）——菜单圆角 = 20
  // （tokens radius.menu 取 glisse 菜单卡值）。取 menu 容器 computed，不用 token 变量。
  const menuGeo = await page.evaluate(() => {
    const menus = [...document.querySelectorAll("[role='menu']")].filter((el) => {
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden";
    });
    const menu = menus[menus.length - 1];
    return menu ? getComputedStyle(menu).borderRadius : null;
  });
  ok(menuGeo === "20px", `N0a 菜单圆角 = glisse 20（实测 ${menuGeo}）`);
  await page.getByRole("menuitem").filter({ hasText: "重命名" }).click();
  // Radix 菜单退场动画期间 DismissableLayer 仍挂 document keydown capture，会把紧随的
  // Escape 吃掉（probe-projects-home-row-menu A3 同类等待）——先等菜单真正卸载。
  await page
    .waitForFunction(() => document.querySelectorAll("[role='menu']").length === 0, {
      timeout: 5000,
    })
    .catch(() => {});
  const renameDialog = page.locator("dialog.lg-dialog[open]");
  await renameDialog.waitFor({ timeout: 5000 }).catch(() => {});
  const renameInput = renameDialog.locator('input[aria-label="重命名会话"]');
  await renameInput.waitFor({ timeout: 5000 }).catch(() => {});
  // §18：glisse Dialog 的入场是 scale 弹簧，动画中段卡片 scale<1 会把 8px 间距量成 7.7px
  //（N4 实锤）——等入场播完再取几何。
  await page.waitForTimeout(700);
  const renameState = await page.evaluate(() => {
    const dlg = document.querySelector("dialog.lg-dialog[open]");
    const title = dlg?.querySelector(".lg-dialog-title");
    const input = dlg?.querySelector('input[aria-label="重命名会话"]');
    if (!dlg || !title || !input) return null;
    return {
      role: dlg.getAttribute("role"),
      title: title.textContent?.trim() ?? null,
      value: input.value,
      // 用户诉求①：标题与输入框不得相贴——glisse Dialog children 无内建间距，
      // 统一由 glisseDialogBodyClassName（mt-2 = 8px）包裹。
      gap: +(input.getBoundingClientRect().top - title.getBoundingClientRect().bottom).toFixed(1),
      // 「行内 input」口径 = 会话列表行（.srow2）内部；对话框自身的输入在 top layer，
      // 但 DOM 仍挂侧栏容器内，裸数 #side-instance-panel input 会把它算进来（假失败）。
      inlineInputs: document.querySelectorAll("#side-instance-panel .srow2 input").length,
    };
  });
  ok(
    renameState !== null && renameState.title === "重命名会话" && renameState.role === null,
    `N2 行菜单「重命名」→ glisse 居中 Dialog（title=重命名会话，role=${renameState?.role ?? "?"}）`,
  );
  ok(
    renameState?.value === "tri 会话",
    `N3 Dialog 预填当前 displayName（实际 ${JSON.stringify(renameState?.value)}）`,
  );
  ok(
    renameState !== null && renameState.gap >= 8,
    `N4 标题↔输入框间距 ≥ 8px（实际 ${renameState?.gap ?? "未取到"}px）`,
  );
  ok(renameState?.inlineInputs === 0, "N5 左栏行列表内无行内 input（列表项不原地编辑）");
  // Dialog 卡片圆角 = 26（glisse --lg-dialog-radius 默认）+ 遮罩 = rgba(0,0,0,0.2)
  //（glisse --lg-scrim；项目 --scrim 同值，桌面 Radix 浮层与 glisse 浮层观感一致）。
  const dialogGeo = await page.evaluate(() => {
    const dlg = document.querySelector("dialog.lg-dialog[open]");
    const card = dlg?.querySelector(".lg-dialog-card");
    const scrim = dlg?.querySelector(".lg-dialog-scrim");
    if (!dlg || !card || !scrim) return null;
    return {
      cardRadius: getComputedStyle(card).borderRadius,
      scrimBg: getComputedStyle(scrim).backgroundColor,
    };
  });
  ok(dialogGeo?.cardRadius === "26px", `N4a Dialog 卡片圆角 = 26（实测 ${dialogGeo?.cardRadius}）`);
  ok(
    dialogGeo?.scrimBg === "rgba(0, 0, 0, 0.2)",
    `N4b Dialog 遮罩 = rgba(0,0,0,0.2)（实测 ${dialogGeo?.scrimBg}）`,
  );
  await page.keyboard.press("Escape");
  await page
    .waitForFunction(() => document.querySelector("dialog.lg-dialog[open]") === null, {
      timeout: 5000,
    })
    .catch(() => {});
  const afterEsc = await page.evaluate(() => ({
    openDialogs: document.querySelectorAll("dialog.lg-dialog[open]").length,
    inlineInputs: document.querySelectorAll("#side-instance-panel .srow2 input").length,
  }));
  ok(
    afterEsc.openDialogs === 0 && afterEsc.inlineInputs === 0,
    `N6 Esc 关闭后无残留（open=${afterEsc.openDialogs}，行内 input=${afterEsc.inlineInputs}）`,
  );

  // 路径二：中栏 tabstrip ⋯ → 重命名，必须落到同一个 glisse Dialog（同标题 + 同预填）。
  await page.locator('.tabstrip button[aria-label="更多操作"]').click();
  await waitMenuOpen(page);
  await page.getByRole("menuitem").filter({ hasText: "重命名" }).click();
  // 同上：菜单 DismissableLayer 退场前会吞 Escape，等它卸载再继续（N7 之后要按 Esc）。
  await page
    .waitForFunction(() => document.querySelectorAll("[role='menu']").length === 0, {
      timeout: 5000,
    })
    .catch(() => {});
  await page
    .locator("dialog.lg-dialog[open]")
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  const tabRename = await page.evaluate(() => {
    const dlg = document.querySelector("dialog.lg-dialog[open]");
    const input = dlg?.querySelector('input[aria-label="重命名会话"]');
    return dlg && input
      ? {
          title: dlg.querySelector(".lg-dialog-title")?.textContent?.trim() ?? null,
          value: input.value,
        }
      : null;
  });
  ok(
    tabRename !== null && tabRename.title === "重命名会话" && tabRename.value === "tri 会话",
    `N7 tabstrip ⋯「重命名」→ 同一 glisse Dialog（title=${tabRename?.title ?? "无"} / value=${JSON.stringify(tabRename?.value ?? null)}）`,
  );
  await page.keyboard.press("Escape");
  await page
    .waitForFunction(() => document.querySelector("dialog.lg-dialog[open]") === null, {
      timeout: 5000,
    })
    .catch(() => {});

  // ── H 段：左栏历史态（批5 规模化：segc 三段计数/搜索/五档组头/底部三态/行右键菜单） ──
  // 2026-12-07 反馈⑤：历史入口 = 项目分组组头右侧「查看历史会话」20×20 图标按钮
  //（原实例组头时钟 aria-pressed 已退役）。
  const historyBtn = page.getByRole("button", { name: "查看历史会话" }).first();
  await historyBtn.click();
  await page
    .locator("#side-instance-panel [data-list-row-title]")
    .first()
    .waitFor({ timeout: 8000 });
  const h = await page.evaluate(() => {
    const side = document.querySelector("nav.side");
    const panel = side.querySelector("#side-instance-panel");
    const segBtns = [...panel.querySelectorAll('[role="tablist"] > [role="tab"]')].map((b) =>
      b.textContent?.trim(),
    );
    const rowsInPanel = panel.querySelectorAll("[data-list-row-title]").length;
    // 字号档（2026-12-05 ListRow 单源：历史行 size="sm" = .setrow.panel，panel 密度
    // 15px / 副文本 12px；旧 .srow2.inst 13/10.5 随列表统一已退役）。
    const firstTitle = panel.querySelector("[data-list-row-title]");
    const titleFs = firstTitle ? getComputedStyle(firstTitle).fontSize : null;
    const subtitleEl = firstTitle?.parentElement?.querySelector(":scope > span:last-child");
    const subtitleFs =
      subtitleEl && subtitleEl !== firstTitle ? getComputedStyle(subtitleEl).fontSize : null;
    // 状态点（2026-11-11 起全状态实心 .dot2，活跃会话 = instanceDot2 绿点 bg-success）。
    // 行内标题 → 行根 .setrow → 行尾簇 .dot2。
    const dotClassOf = (title) => {
      const el = [...panel.querySelectorAll("[data-list-row-title]")].find(
        (n) => n.textContent?.trim() === title,
      );
      return el?.closest(".setrow")?.querySelector(".dot2")?.className ?? null;
    };
    // microlabel = 五档组头（尾注「没有更多」是 text-micro，不在 microlabel 内，不参与）。
    const labels = [...panel.querySelectorAll(".microlabel")].map((el) => el.textContent?.trim());
    const searchAria = panel.querySelector('input[type="search"]')?.getAttribute("aria-label");
    // 历史视图标题行（会话历史 · proj1）+ HistoryList 内部 seg4 的间距。
    const seg4 = panel.querySelector(".seg4.mini");
    const ghead = panel.querySelector(".ghead");
    const chain = (() => {
      const seg4r = seg4?.getBoundingClientRect();
      const gr = ghead?.getBoundingClientRect();
      if (!seg4r || !gr) return null;
      return +(seg4r.top - gr.bottom).toFixed(1);
    })();
    const backAria = [...side.querySelectorAll("button")]
      .map((b) => b.getAttribute("aria-label"))
      .find((v) => v === "返回分组列表");
    return {
      segBtns,
      rowsInPanel,
      groupHeads: labels,
      backAria: backAria ?? null,
      searchAria,
      hasEndMark: (panel.textContent ?? "").includes("没有更多"),
      activeDot: dotClassOf("tri 历史 0"),
      chain,
      titleFs,
      subtitleFs,
    };
  });
  ok(
    h.segBtns?.join(",") === "全部7,进行中1,已结束6",
    `H1 segc 三段内嵌服务端计数（实际 ${JSON.stringify(h.segBtns)}）`,
  );
  ok(
    h.rowsInPanel === 7,
    `H2 服务端分页首屏全量 7 行（客户端折叠窗口已退役；实际 ${h.rowsInPanel}）`,
  );
  ok(
    h.searchAria === "搜索历史会话",
    `H3 搜索框在场（aria-label = placeholder；实际 ${JSON.stringify(h.searchAria)}）`,
  );
  ok(
    h.groupHeads?.join(",") === "今天,昨天,7 天内",
    `H4 五档组头（实际 ${JSON.stringify(h.groupHeads)}）`,
  );
  ok(h.hasEndMark, "H5 底部「没有更多」尾态在场（nextCursor=null）");
  ok(h.backAria !== null, "H6 历史视图返回箭头在场（aria-label=返回分组列表）");
  // 标题行 .ghead 带 my-1（下边距 4px）+ HistoryList 内 seg4 mt-3.5（14px）= 18。
  ok(
    h.chain !== null && Math.abs(h.chain - 18) <= 3,
    `H7 历史标题行底→HistoryList seg4 顶 = 18（ghead my-1 4 + seg4 mt-3.5 14；实际 ${h.chain}）`,
  );
  ok(
    h.activeDot !== null && h.activeDot.includes("bg-success"),
    `H8 活跃行状态点 = 实心绿（instanceDot2 bg-success；实际 ${JSON.stringify(h.activeDot)}）`,
  );
  ok(
    h.titleFs === "15px" && h.subtitleFs === "12px",
    `H9 历史行字号 panel 档 15px / 副文本 12px（ListRow 单源；实际 ${h.titleFs} / ${h.subtitleFs}）`,
  );

  // 「进行中」段：服务端 filter 切片 → 1 行（活跃行）。
  await page
    .locator('#side-instance-panel [role="tablist"] > [role="tab"]')
    .filter({ hasText: "进行中" })
    .click();
  await page.waitForFunction(
    () => document.querySelectorAll("#side-instance-panel [data-list-row-title]").length === 1,
    { timeout: 8000 },
  );
  ok(true, "H10 「进行中」段 → 1 行（服务端 filter 切片）");

  // 「已结束」段：6 行 + 无活跃绿点（已结束行状态点 = 灰 bg-ink-2）。
  await page
    .locator('#side-instance-panel [role="tablist"] > [role="tab"]')
    .filter({ hasText: "已结束" })
    .click();
  await page.waitForFunction(
    () => document.querySelectorAll("#side-instance-panel [data-list-row-title]").length === 6,
    { timeout: 8000 },
  );
  const endedDots = await page.evaluate(() => {
    const panel = document.querySelector("#side-instance-panel");
    return {
      total: panel.querySelectorAll(".dot2").length,
      success: panel.querySelectorAll(".dot2.bg-success").length,
    };
  });
  ok(
    endedDots.total === 6 && endedDots.success === 0,
    `H11 「已结束」段 → 6 行且无活跃绿点（实际点 ${endedDots.total} / 绿点 ${endedDots.success}）`,
  );

  // 搜索（服务端按名过滤 + 300ms 防抖）：命中 1 行；清空恢复（已结束段仍 6 行）。
  await page.locator('#side-instance-panel input[type="search"]').fill("tri 历史 3");
  await page.waitForFunction(
    () => document.querySelectorAll("#side-instance-panel [data-list-row-title]").length === 1,
    { timeout: 8000 },
  );
  ok(true, "H12 搜索「tri 历史 3」→ 1 行（300ms 防抖 + 服务端 search）");
  await page.locator('#side-instance-panel input[type="search"]').fill("");
  await page.waitForFunction(
    () => document.querySelectorAll("#side-instance-panel [data-list-row-title]").length === 6,
    { timeout: 8000 },
  );

  // 行右键菜单（05c pin④）：已结束行 = 恢复/删除…；活跃行 = 仅恢复（无删除，服务端 409）。
  await page
    .locator("#side-instance-panel [role='button']")
    .filter({ hasText: "tri 历史 1" })
    .first()
    .click({ button: "right" });
  await waitMenuOpen(page);
  const endedMenu = await readMenu(page);
  ok(
    endedMenu.open && endedMenu.items.join("/") === "恢复/删除…",
    `H13 已结束行右键菜单 = 恢复/删除…（实际 ${endedMenu.items.join("/") || "未开"}）`,
  );
  // 「删除…」= 双重确认（05c pin④）：菜单项点开 Radix danger confirm，取消不删。
  await page.getByRole("menuitem").filter({ hasText: "删除…" }).click();
  await page
    .getByText("删除历史会话")
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  const confirmShown = await page
    .getByText("删除历史会话")
    .isVisible()
    .catch(() => false);
  ok(confirmShown, "H13b 「删除…」→ 二次确认对话框在场（05c pin④ double confirm）");
  await page.getByRole("button", { name: "取消" }).click();
  await page.keyboard.press("Escape");
  // 回「全部」段再右键活跃行（已结束切片无活跃行——上一段 H11 的过滤语境）。
  await page
    .locator('#side-instance-panel [role="tablist"] > [role="tab"]')
    .filter({ hasText: /^全部/ })
    .click();
  await page.waitForFunction(
    () => document.querySelectorAll("#side-instance-panel [data-list-row-title]").length === 7,
    { timeout: 8000 },
  );
  await page
    .locator("#side-instance-panel [role='button']")
    .filter({ hasText: "tri 历史 0" })
    .first()
    .click({ button: "right" });
  await waitMenuOpen(page);
  const activeMenu = await readMenu(page);
  ok(
    activeMenu.open && activeMenu.items.length === 1 && activeMenu.items[0] === "恢复",
    `H14 活跃行右键菜单仅恢复（实际 ${JSON.stringify(activeMenu.items)}）`,
  );
  await page.keyboard.press("Escape");
} finally {
  await browser.close();
}
console.log(allPass ? "\nALL PASS" : "\nFAILED");
process.exit(allPass ? 0 : 1);
