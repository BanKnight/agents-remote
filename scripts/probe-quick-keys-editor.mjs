// 键位编辑面板探针（2026-10-11 真机反馈⑤「内容 + 顺序编排」+ 两域分离 v2）：覆盖单测
// 测不到的浏览器行为（DOM 几何硬数据，禁截图）。断言：
//   Part 1（移动 390×844 zh）：⚙ 开 MobileSheet 键盘 tab → 8 行（switch + grip）→ 行点按
//     toggle 显隐（hidden 落盘 + track 变灰 + sheet 不关）→ grip 拖拽排序（grip 带
//     data-lg-no-drag，glisse 面板的原生 pointerdown 不接管）→ order 落盘 + 关面板后
//     .qkey 条渲染序 = 新序
//     → 双 tab（SegmentedControl）+「可用按键」启用 Tab 预置键 → 条上出现 + 点按发 \t
//     （mock WS input 帧断言）→ 命令 tab 新建（含分组）→ tap 行 = 执行（script+\n 帧 +
//     面板关）→ 长按菜单四项 → 仅插入（script 无 \n 帧）→ 存量自定义键迁移（旧 custom
//     localStorage → commands 默认组渲染 + custom atom 清空）→ glisse Sheet 集成行为：
//     长列表在 .lg-sheet-body 内滚（滚轮 scrollTop 增长、面板不位移）+ handle 拖拽越过
//     收起阈值能关面板。
//   Part 2（桌面 1280×900 en）：⚙ 开 Dialog → ⚙ 形态（28×28 无衬底）→ 拖拽行跟手中段
//     断言（transform = dy）+ 落位 + order 落盘 + 重开面板序保持 → Commands tab 同构
//     新建 + 右键菜单 Run → script+\n 帧。
//
// mock 照 probe-v15-batch7-skeleton（终端会话纯 mock WS——不开真实 tmux，铁律③）。
// 用法：bun scripts/probe-quick-keys-editor.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

const TERM = {
  id: "terminal_qke-1",
  projectName: "proj1",
  displayName: "probe-term",
  status: "running",
  createdAt: "2026-10-06T01:00:00.000Z",
};

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${msg}`);
  } else {
    fail++;
    console.error(`  ✗ ${msg}`);
  }
}

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

/** 持久化清理（探针基线：order/hidden/custom/命令/预置启用集不受上次运行污染）。 */
function clean(page) {
  return page.addInitScript(() => {
    localStorage.removeItem("workbench.terminalQuickKeysHidden");
    localStorage.removeItem("workbench.terminalQuickKeysOrder");
    localStorage.removeItem("workbench.terminalQuickKeysCustom");
    localStorage.removeItem("workbench.terminalPresetKeysEnabled");
    localStorage.removeItem("workbench.terminalQuickCommands");
  });
}

/** 会话域公共 mock（照 batch7）：overview / pinned / approvals。 */
async function setupShellMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["proj1"], candidates: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
}

/** mock WS：onopen 即 connected（客户端可发），页面 send 的帧进 sentFrames 供断言。 */
async function setupTerminalMocks(page, sentFrames) {
  await setupShellMocks(page);
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(json([{ name: "proj1", path: "/srv/projects/proj1" }])),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [TERM] })),
  );
  await page.route(/\/api\/projects\/proj1\/terminal-sessions\/terminal_qke-1$/, (r) =>
    r.fulfill(json({ session: TERM })),
  );
  // 纯 mock（不 connectToServer）：xterm 空白渲染但不开真实终端进程；捕获上行帧。
  await page.routeWebSocket(/\/stream/, (ws) => {
    ws.onMessage((data) => sentFrames.push(String(data)));
  });
}

/** 上行 input 帧的 data 序列（过滤心跳 ping 等）。 */
const inputDataOf = (sentFrames) =>
  sentFrames
    .map((f) => {
      try {
        return JSON.parse(f);
      } catch {
        return null;
      }
    })
    .filter((m) => m?.type === "input")
    .map((m) => m.data);

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page
    .getByLabel("访问密码")
    .or(page.getByLabel("Access password"))
    .fill(await readAppPassword());
  await page
    .getByRole("button", { name: "登录" })
    .or(page.getByRole("button", { name: "Sign in" }))
    .click();
  await page.waitForTimeout(1200);
}

/** 面板主列表行序 → label 文本数组（主列表 ul = select-none；「可用按键」区 ul 不带）。 */
const rowLabels = (page) =>
  page.evaluate(() =>
    [...(document.querySelector("ul.select-none")?.querySelectorAll("li") ?? [])].map(
      (li) => li.querySelector("button > span:first-child")?.textContent.trim() ?? "",
    ),
  );

(async () => {
  const browser = await chromium.launch();
  try {
    console.log("\n=== Part 1: 移动 390×844（sheet 分流 + toggle + 拖拽 + 渲染序）===");
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
    });
    const page = await ctx.newPage();
    page.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 300)));
    const sentFrames = [];
    await clean(page);
    await setupTerminalMocks(page, sentFrames);
    await login(page);
    await page.goto(`${ORIGIN}/projects/proj1/session/terminal_qke-1`);
    await page.waitForSelector(".qkey", { timeout: 10000 });

    // ⚙ 入口 + sheet 分流（⚙ 在展开态控制行——先展开输入抽屉）
    await page.getByRole("button", { name: "展开输入" }).click();
    await page.getByRole("button", { name: "键位自定义" }).click();
    await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
    await page.waitForTimeout(500); // sheet enter 弹簧 + 余量（frontend-notes §18）
    ok((await rowLabels(page)).length === 8, "M1 sheet 开 + 8 行（shift+esc+ctrl+c/d+四向）");

    // 行结构：role=switch + track/knob + grip 手柄（li 内唯一含 svg 的 span）
    const rowShape = await page.evaluate(() => {
      const li = document.querySelector("ul.select-none li");
      const sw = li?.querySelector('button[role="switch"]');
      const grip = li?.querySelector("span.touch-none");
      return {
        sw: sw != null,
        track: sw?.querySelector("span > span") != null,
        gripSvg: grip?.querySelector("svg") != null,
      };
    });
    ok(
      rowShape.sw && rowShape.track && rowShape.gripSvg,
      "M2 行 = switch + track/knob + grip(svg)",
    );

    // 行点按 toggle：hidden 落盘 + track 变灰 + sheet 不关（断 track 自身：toggle 前 success
    // 绿 → toggle 后 elevated3 灰；knob 恒白不可作判据）。
    const trackBgOf = (page) =>
      page.evaluate(() => {
        const li = [...document.querySelectorAll("ul.select-none li")].find((n) =>
          n.textContent.includes("Ctrl+C"),
        );
        return getComputedStyle(li.querySelector('button[role="switch"] > span[aria-hidden]'))
          .backgroundColor;
      });
    const trackBefore = await trackBgOf(page);
    const rowBtn = page.locator("ul li button", { hasText: "Ctrl+C" }).first();
    await rowBtn.click();
    // track 换色有 transition，且实测落定时刻抖动（150ms–500ms，CSS 落盘/调度差异）——
    // 轮询到变色再断言，不做固定 sleep（frontend-notes §18 同族：等终态不等猜测）。
    await page
      .waitForFunction(
        (prev) => {
          const li = [...document.querySelectorAll("ul.select-none li")].find((n) =>
            n.textContent.includes("Ctrl+C"),
          );
          const bg = getComputedStyle(
            li.querySelector('button[role="switch"] > span[aria-hidden]'),
          ).backgroundColor;
          return bg !== prev;
        },
        trackBefore,
        { timeout: 3000 },
      )
      .catch(() => {});
    const trackAfter = await trackBgOf(page);
    const hiddenState = await page.evaluate(() => ({
      cls: [...document.querySelectorAll("ul.select-none li")]
        .find((n) => n.textContent.includes("Ctrl+C"))
        ?.querySelector('button[role="switch"] > span[aria-hidden]')?.className,
      ls: JSON.parse(localStorage.getItem("workbench.terminalQuickKeysHidden") ?? "[]"),
      qkeys: [...document.querySelectorAll(".qkey")].map((el) => el.textContent.trim()),
    }));
    ok(
      hiddenState.ls.includes("interrupt") && trackBefore !== trackAfter,
      `M3 行点按 → hidden 落盘 + track 变色（${trackBefore} → ${trackAfter}）`,
    );
    ok(
      !hiddenState.qkeys.includes("Ctrl+C") && hiddenState.qkeys.length === 7,
      `M4 关面板前快捷键条已少 Ctrl+C（${hiddenState.qkeys.join(" ")}）`,
    );

    // 拖拽排序：grip down → move 2.2 格 → up（shift=+2）
    const unit = await page.evaluate(() => {
      const lis = [...document.querySelectorAll("ul.select-none li")];
      return lis[1].getBoundingClientRect().top - lis[0].getBoundingClientRect().top;
    });
    const grip0 = page.locator("ul.select-none li").nth(0).locator("span.touch-none").first();
    // 上一步 toggle 的点击会给行按钮抢焦点，浏览器把该行滚进可视区（首行被顶出
    // .lg-sheet-body 裁剪区 → grip boundingBox y<0，mouse.down 落不到手柄）。拖前先滚回首行。
    await grip0.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    const gb = await grip0.boundingBox();
    // glisse 面板的 inline transform 由弹簧每帧写（静止态 = translateY(0px)，不会是 "none"）——
    // 「sheet 不动」的判据取拖前 y 基线 + 无 data-dragging。
    const panelBeforeDrag = await page.evaluate(() => {
      const p = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
      return {
        y: Number.parseFloat(getComputedStyle(p).transform.split(",").pop() ?? "0"),
        dragging: p.hasAttribute("data-dragging"),
      };
    });
    await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
    await page.mouse.down();
    await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2 + unit * 2.2, { steps: 10 });
    const midDrag = await page.evaluate(() => {
      const li = document.querySelector("ul.select-none li");
      return {
        transform: getComputedStyle(li).transform,
        sheetY: Number.parseFloat(
          getComputedStyle(document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel"))
            .transform.split(",")
            .pop() ?? "0",
        ),
        sheetDragging: document
          .querySelector("dialog.lg-sheet[open] .lg-sheet-panel")
          ?.hasAttribute("data-dragging"),
      };
    });
    const m5Expected = unit * 2.2;
    const m5Actual = Number.parseFloat(midDrag.transform.split(",").pop() ?? "0");
    ok(
      Math.abs(m5Actual - m5Expected) < 1,
      `M5 拖拽行跟手（transform=${midDrag.transform}，期望≈${m5Expected.toFixed(1)}）`,
    );
    ok(
      !midDrag.sheetDragging && Math.abs(midDrag.sheetY - panelBeforeDrag.y) < 1.5,
      `M6 拖 grip 期间 sheet 不动（y=${panelBeforeDrag.y}→${midDrag.sheetY}，data-dragging=${midDrag.sheetDragging}）`,
    );
    await page.mouse.up();
    await page.waitForTimeout(250);
    const after = await rowLabels(page);
    ok(
      after[2] === "Shift+Tab" && after.length === 8,
      `M7 落位 shift=+2（序=${after.slice(0, 4).join(" ")}…）`,
    );
    const orderLs = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("workbench.terminalQuickKeysOrder") ?? "[]"),
    );
    ok(
      orderLs[0] === "escape" && orderLs[1] === "interrupt" && orderLs[2] === "shifttab",
      `M8 order 落盘（${JSON.stringify(orderLs.slice(0, 3))}…）`,
    );
    ok(
      (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count()) === 1,
      "M9 拖完 sheet 仍开（未被拖走）",
    );

    // 关面板 → .qkey 条渲染序 = 新序（单一管道终验）
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const barOrder = await page.evaluate(() =>
      [...document.querySelectorAll(".qkey")].map((el) => el.textContent.trim()),
    );
    ok(
      barOrder[0] === "Esc" && barOrder[1] === "Shift+Tab",
      `M10 .qkey 条渲染序 = 新序（${barOrder.slice(0, 3).join(" ")}）`,
    );
    ok(!barOrder.includes("Ctrl+C"), "M11 hidden 过滤在渲染序之后（Ctrl+C 保持隐藏）");

    // ===== 双 tab + 预置键启用（两域分离 v2）：M10 已关面板，重开后继续 =====
    await page.getByRole("button", { name: "键位自定义" }).click();
    await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
    await page.waitForTimeout(500); // sheet enter 弹簧 + 余量

    // 双 tab SegmentedControl：键盘默认激活 + 命令 tab 存在
    const tabs = await page.evaluate(
      () =>
        [...document.querySelectorAll("dialog.lg-sheet[open] .lg-sheet-panel button")].filter(
          (b) => b.textContent === "键盘" || b.textContent === "命令",
        ).length,
    );
    ok(tabs === 2, "M12 双 tab SegmentedControl（键盘/命令）在场");

    // 键盘 tab「可用按键」分区（语义分组 v2）：3 张分组卡（div.sect 标题 + ul.sgroup）
    // 合计 24 预置键全默认停用（主列表 ul 带 select-none，排除）
    const avail = await page.evaluate(() => {
      const groups = [
        ...document.querySelectorAll("dialog.lg-sheet[open] .lg-sheet-panel div.sect"),
      ].filter((n) => n.textContent.startsWith("可用按键")).length;
      const rows = [...document.querySelectorAll("dialog.lg-sheet[open] .lg-sheet-panel ul.sgroup")]
        .filter((u) => !u.classList.contains("select-none"))
        .reduce((n, u) => n + u.querySelectorAll("li").length, 0);
      return { groups, rows };
    });
    ok(
      avail.groups === 3 && avail.rows === 24,
      `M13「可用按键」3 张语义分组卡 24 预置键全停用（组=${avail.groups} 行=${avail.rows}）`,
    );

    // 启用 Tab 预置键 → 主列表 9 行（尾补）+ enabled 落盘 + 条上出现
    await page
      .locator("dialog.lg-sheet[open] .lg-sheet-panel ul.sgroup:not(.select-none) button", {
        hasText: /^Tab/,
      })
      .first()
      .click();
    await page.waitForTimeout(200);
    const enabledState = await page.evaluate(() => ({
      ls: JSON.parse(localStorage.getItem("workbench.terminalPresetKeysEnabled") ?? "[]"),
      rows: document.querySelector("ul.select-none")?.querySelectorAll("li").length,
      qkeys: [...document.querySelectorAll(".qkey")].map((el) => el.textContent.trim()),
    }));
    ok(
      enabledState.ls.includes("preset-tab") &&
        enabledState.rows === 9 &&
        enabledState.qkeys.includes("Tab"),
      `M14 启用 Tab → 主列表 9 行 + enabled 落盘 + 条上出现（行=${enabledState.rows}）`,
    );

    // 关面板 → 点条上 Tab 键 → WS input 帧 = \t（mock 帧断言）
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    sentFrames.length = 0;
    await page.locator(".qkey", { hasText: /^Tab$/ }).first().click();
    await page.waitForTimeout(200);
    const tabFrames = inputDataOf(sentFrames);
    ok(
      tabFrames.length === 1 && tabFrames[0] === "\t",
      `M15 条上 Tab 点按 → input 帧 = \\t（${JSON.stringify(tabFrames)}）`,
    );

    // ===== 命令 tab（命令域 CRUD + 双发送行为）=====
    await page.getByRole("button", { name: "键位自定义" }).click();
    await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
    await page.waitForTimeout(500); // sheet enter 弹簧 + 余量
    await page.getByRole("tab", { name: "命令", exact: true }).click();
    await page.waitForTimeout(200);
    const emptyState = await page.evaluate(() =>
      [...document.querySelectorAll("dialog.lg-sheet[open] .lg-sheet-panel p")].some((n) =>
        n.textContent.includes("暂无命令"),
      ),
    );
    ok(emptyState, "M16 命令 tab 切换 + 空态文案");

    // 新建命令（含分组）：表单展开 → 填名称/分组/脚本 → 保存 → 分区标题渲染
    await page.getByRole("button", { name: "新建命令" }).click();
    await page.waitForTimeout(200);
    await page.locator("#qc-form-label").fill("部署检查");
    await page.locator("#qc-form-group").fill("部署");
    await page.locator("#qc-form-script").fill("systemctl status app");
    await page.getByRole("button", { name: "保存" }).click();
    await page.waitForTimeout(200);
    const cmdRendered = await page.evaluate(() => {
      // 分组标题 = div.sect（语义分组换代后）；p 兜底空态文案
      const ps = [
        ...document.querySelectorAll(
          "dialog.lg-sheet[open] .lg-sheet-panel p, dialog.lg-sheet[open] .lg-sheet-panel div.sect",
        ),
      ].map((n) => n.textContent);
      const rows = [
        ...document.querySelectorAll(
          "dialog.lg-sheet[open] .lg-sheet-panel ul li button > span:first-child",
        ),
      ].map((n) => n.textContent.trim());
      return { groupTitle: ps.includes("部署"), row: rows.some((r) => r.includes("部署检查")) };
    });
    ok(
      cmdRendered.groupTitle && cmdRendered.row,
      "M17 新建命令（分组「部署」）→ 分区标题 + 行渲染",
    );

    // tap 行 = 执行：input 帧 = script + \n + 面板关闭（用户要看终端输出）
    sentFrames.length = 0;
    await page
      .locator("dialog.lg-sheet[open] .lg-sheet-panel ul li button", { hasText: "部署检查" })
      .first()
      .click();
    await page
      .waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", {
        state: "detached",
        timeout: 5000,
      })
      .catch(() => {});
    await page.waitForTimeout(200);
    const runFrames = inputDataOf(sentFrames);
    const sheetsAfterRun = await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count();
    ok(
      runFrames.length === 1 && runFrames[0] === "systemctl status app\n",
      `M18 tap 命令行 → 帧 = script+\\n（${JSON.stringify(runFrames)}）`,
    );
    ok(
      sheetsAfterRun === 0,
      `M18b 执行后面板关闭（dialog.lg-sheet[open] .lg-sheet-panel 残留=${sheetsAfterRun}）`,
    );

    // 长按（触屏 500ms 阈值 + 合成 pointerType:touch pointerdown）→ 菜单四项
    await page.getByRole("button", { name: "键位自定义" }).click();
    await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
    await page.waitForTimeout(500);
    await page.getByRole("tab", { name: "命令", exact: true }).click();
    await page.waitForTimeout(200);
    const cmdRow = page
      .locator("dialog.lg-sheet[open] .lg-sheet-panel ul li button", { hasText: "部署检查" })
      .first();
    await cmdRow.dispatchEvent("pointerdown", {
      pointerType: "touch",
      clientX: 190,
      clientY: 400,
      bubbles: true,
      pointerId: 7,
    });
    await page.waitForTimeout(800);
    const menuItems = await page.evaluate(() =>
      [...document.querySelectorAll('[role="menuitem"]')].map((n) => n.textContent.trim()),
    );
    ok(
      ["执行", "仅插入", "编辑命令", "删除命令"].every((m) => menuItems.includes(m)),
      `M19 长按 → 菜单四项（${menuItems.join("/")}）`,
    );

    // 仅插入：input 帧 = script 无 \n（可补参数再跑）；主面板同关
    sentFrames.length = 0; // 清掉 M18 的 run 帧，只看本步
    await page
      .getByRole("menuitem", { name: "仅插入" })
      .dispatchEvent("click")
      .catch(async () => {
        await page.getByRole("button", { name: "仅插入" }).first().dispatchEvent("click");
      });
    await page.waitForTimeout(600);
    const insertFrames = inputDataOf(sentFrames);
    const sheetsLeft = await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count();
    ok(
      insertFrames.length === 1 && insertFrames[0] === "systemctl status app",
      `M20 仅插入 → 帧 = script 无 \\n（${JSON.stringify(insertFrames)}）`,
    );
    ok(
      sheetsLeft === 0,
      `M21 仅插入后主面板同关（dialog.lg-sheet[open] .lg-sheet-panel 残留=${sheetsLeft}）`,
    );

    // ===== 滚动 + 拖拽收起（2026-12-08 基座换 glisse Sheet 后的集成断言）=====
    // 自研「起手面分档 / hasScrollableContent / 根自身内滚」随基座整体退役：glisse 的滚动
    // 容器是 `.lg-sheet-body`（停在最高 snap 时 overflow-y:auto），panel 本身不滚；拖拽
    // 接管走 glisse 自带规则（触摸时收集祖先滚动容器、内容未回顶则放弃接管）。
    // 断言改为：长列表确实在 `.lg-sheet-body` 内滚 + 滚轮滚动有效 + 拖拽越过阈值能收起。
    console.log("Part 1 M22: 长列表在 .lg-sheet-body 内滚 + 面板拖拽收起");
    await page.getByRole("button", { name: "键位自定义" }).click();
    await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-body", { timeout: 5000 });
    await page.waitForTimeout(500); // 升起弹簧 + 余量（§18）
    const bodyGeom = await page.evaluate(() => {
      const panel = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
      const body = panel.querySelector(".lg-sheet-body");
      return {
        panelOverflow: getComputedStyle(panel).overflowY,
        panelScrollable: panel.scrollHeight > panel.clientHeight + 4,
        bodyOverflow: getComputedStyle(body).overflowY,
        bodyScrollable: body.scrollHeight > body.clientHeight + 100,
      };
    });
    ok(
      bodyGeom.bodyOverflow === "auto" && bodyGeom.bodyScrollable,
      `M22a 长列表滚动容器 = .lg-sheet-body（overflow-y=${bodyGeom.bodyOverflow}，可滚=${bodyGeom.bodyScrollable}）`,
    );
    ok(
      bodyGeom.panelOverflow === "visible" || !bodyGeom.panelScrollable,
      `M22a2 面板根自身不承担滚动（panel overflow-y=${bodyGeom.panelOverflow}，可滚=${bodyGeom.panelScrollable}）`,
    );
    // 原生滚动通道：指针悬列表上滚轮，scrollTop 变化、面板不位移。
    const bodyRect = await page.evaluate(() => {
      const r = document
        .querySelector("dialog.lg-sheet[open] .lg-sheet-body")
        .getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    });
    // 升起弹簧在 open 后仍会微调（y 从 13px 收到 0），等它静止再取基线——
    // 否则「滚动不推动面板」的差值会把弹簧尾段误算成滚动位移。
    const panelY = () =>
      page.evaluate(
        () =>
          Number.parseFloat(
            document
              .querySelector("dialog.lg-sheet[open] .lg-sheet-panel")
              .style.transform.slice(11) || "0",
          ) || 0,
      );
    let panelYBefore = await panelY();
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(100);
      const next = await panelY();
      // 静止判定 = 「相邻差小」且「已回到原点」：弹簧尾段以极小速度逼近 0 时，单看相邻差
      // 会把 3px 残差当成静止（M22c 假 FAIL 实锤：基线 3.15 被算成滚动位移）。
      if (Math.abs(next - panelYBefore) < 0.3 && Math.abs(next) < 0.5) {
        panelYBefore = next;
        break;
      }
      panelYBefore = next;
    }
    await page.mouse.move(bodyRect.x, bodyRect.y);
    await page.mouse.wheel(0, 200);
    // 合成滚轮的默认滚动是异步落到滚动容器的（实测本机可达数百 ms）——等终态，不睡固定值。
    await page
      .waitForFunction(
        () => (document.querySelector("dialog.lg-sheet[open] .lg-sheet-body")?.scrollTop ?? 0) > 0,
        null,
        { timeout: 3000 },
      )
      .catch(() => {});
    const wheeled = await page.evaluate(() => {
      const body = document.querySelector("dialog.lg-sheet[open] .lg-sheet-body");
      const panel = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
      const t = panel.style.transform;
      return {
        scrollTop: body.scrollTop,
        m42: t.startsWith("translateY") ? Number.parseFloat(t.slice(11)) : 0,
        open: !!document.querySelector("dialog.lg-sheet[open]"),
      };
    });
    ok(wheeled.scrollTop > 0, `M22b 滚轮滚动列表（scrollTop → ${wheeled.scrollTop}）`);
    ok(
      Math.abs(wheeled.m42 - panelYBefore) < 1.5 && wheeled.open,
      `M22c 滚动不推动面板（y=${panelYBefore}→${wheeled.m42}、sheet 仍开）`,
    );
    // 打点处拖拽：从 handle 条起拖越过收起阈值 → 关闭（glisse CLOSE 0.25 × closed 距离）。
    const handleBox = await page.locator("dialog.lg-sheet[open] .lg-sheet-handle").boundingBox();
    const panelBox = await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").boundingBox();
    const hx = handleBox.x + handleBox.width / 2;
    const hy = handleBox.y + handleBox.height / 2;
    const dragBy = Math.round(panelBox.height * 0.62);
    await page.mouse.move(hx, hy);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(hx, hy + (dragBy * i) / 6);
      await page.waitForTimeout(40);
    }
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
      timeout: 3000,
    });
    ok(true, "M22d 拖拽越过收起阈值 → sheet 关闭");

    // ===== 存量自定义键一次性迁移（两域分离 v2）=====
    const ctxM = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
    });
    const pageM = await ctxM.newPage();
    pageM.on("pageerror", (err) => console.error("PAGEERROR:", err.message.slice(0, 300)));
    await clean(pageM);
    // 预置旧版 custom 数据（第三轮遗留形态）→ 进页面挂载即迁移
    await pageM.addInitScript(() => {
      localStorage.setItem(
        "workbench.terminalQuickKeysCustom",
        JSON.stringify([{ id: "custom-x", label: "旧键", sequence: "echo old" }]),
      );
    });
    await setupTerminalMocks(pageM, []);
    await login(pageM);
    await pageM.goto(`${ORIGIN}/projects/proj1/session/terminal_qke-1`);
    await pageM.waitForSelector(".qkey", { timeout: 10000 });
    await pageM.waitForTimeout(400);
    const migrated = await pageM.evaluate(() => ({
      commands: JSON.parse(localStorage.getItem("workbench.terminalQuickCommands") ?? "[]"),
      custom: localStorage.getItem("workbench.terminalQuickKeysCustom"),
      bar: [...document.querySelectorAll(".qkey")].map((el) => el.textContent.trim()),
    }));
    ok(
      migrated.commands.length === 1 &&
        migrated.commands[0].id === "custom-x" &&
        migrated.commands[0].script === "echo old" &&
        migrated.commands[0].group === "",
      `TM1 旧 custom → commands（id 复用 + sequence→script + 默认组）`,
    );
    ok(
      (migrated.custom === "[]" || migrated.custom === null) && !migrated.bar.includes("旧键"),
      "TM2 custom atom 清空 + 条上不再显示自定义键",
    );
    // 迁移条目在命令 tab「默认分组」分区可见（渲染层终验）
    await pageM.getByRole("button", { name: "展开输入" }).click();
    await pageM.getByRole("button", { name: "键位自定义" }).click();
    await pageM.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
    await pageM.waitForTimeout(500);
    await pageM.getByRole("tab", { name: "命令", exact: true }).click();
    await pageM.waitForTimeout(200);
    const migratedRendered = await pageM.evaluate(() => {
      // 分组标题 = div.sect（语义分组换代后）；p 兜底空态文案
      const ps = [
        ...document.querySelectorAll(
          "dialog.lg-sheet[open] .lg-sheet-panel p, dialog.lg-sheet[open] .lg-sheet-panel div.sect",
        ),
      ].map((n) => n.textContent);
      const rows = [
        ...document.querySelectorAll(
          "dialog.lg-sheet[open] .lg-sheet-panel ul li button > span:first-child",
        ),
      ].map((n) => n.textContent.trim());
      return { def: ps.includes("默认分组"), row: rows.some((r) => r.includes("旧键")) };
    });
    ok(migratedRendered.def && migratedRendered.row, "TM3 迁移条目命令 tab「默认分组」分区渲染");
    await ctxM.close();
    await ctx.close();

    {
      console.log("\n=== Part 2: 桌面 1280×900（Dialog 分流 + 跟手几何 + 重开保持）===");
      const ctx2 = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        locale: "en-US",
      });
      const page = await ctx2.newPage();
      // 合成 pointerdown 的 setPointerCapture 抛 InvalidPointerId（合成指针非 active）——
      // 手势仍由后续合成 move/up 驱动（D3-D5 全绿），已知噪声非回归信号。
      page.on("pageerror", (err) => {
        if (err.message.includes("setPointerCapture")) return;
        console.error("PAGEERROR:", err.message.slice(0, 300));
      });
      const sentFrames2 = [];
      await clean(page);
      await setupTerminalMocks(page, sentFrames2);
      await login(page);
      await page.goto(`${ORIGIN}/projects/proj1/session/terminal_qke-1`);
      await page.waitForSelector(".qkey", { timeout: 10000 });

      // Dialog 分流（桌面 = 居中卡，无 .lg-sheet-panel；桌面 terminal 输入抽屉同默认收起——先展开）
      await page.getByRole("button", { name: "Expand input" }).click();
      // ⚙ 恒显形态（第三轮反馈③：.iicn.gear 例外类——桌面 28×28 无衬底，不被
      //   min-width:1024 的 .iicn{display:none} 吞掉；本轮探针曾实抓 display:none 回归）
      const gearShape = await page.evaluate(() => {
        const el = document.querySelector(".iicn.gear");
        const r = el?.getBoundingClientRect();
        const cs = el ? getComputedStyle(el) : null;
        return { w: r?.width, h: r?.height, bg: cs?.backgroundColor };
      });
      ok(
        gearShape.w === 28 && gearShape.h === 28 && gearShape.bg === "rgba(0, 0, 0, 0)",
        `D0 ⚙ = 28×28 无衬底恒显（w=${gearShape.w} h=${gearShape.h} bg=${gearShape.bg}）`,
      );
      await page.getByRole("button", { name: "Customize keys" }).click();
      await page.waitForSelector('div[data-slot="dialog-content"]', { timeout: 5000 });
      ok(
        (await page.locator("dialog.lg-sheet[open] .lg-sheet-panel").count()) === 0,
        "D1 桌面分流 = Dialog（dialog.lg-sheet[open] .lg-sheet-panel 不在场）",
      );
      ok((await rowLabels(page)).length === 8, "D2 Dialog 内 8 行");

      // D2b 桌面卡片内滚（max-h-[85vh] 修复回归）：键盘 tab 32 行内容远超视口——
      // 无内滚则卡片居中定位溢出视口顶，底部行不可达（本批实抓的真 bug）。
      const scrollShape = await page.evaluate(() => {
        const card = document.querySelector('div[data-slot="dialog-content"] > div');
        const scroller = card?.querySelector('[class*="overflow-y-auto"]');
        if (!card || !scroller) return null;
        scroller.scrollTop = 99999;
        const reached = scroller.scrollTop;
        scroller.scrollTop = 0;
        return {
          cardH: card.getBoundingClientRect().height,
          scrollH: scroller.scrollHeight,
          clientH: scroller.clientHeight,
          reached,
        };
      });
      ok(
        scrollShape != null && scrollShape.cardH <= 900 * 0.85 + 1,
        `D2b 卡片高 ≤ 85vh（cardH=${scrollShape?.cardH.toFixed(0)}）`,
      );
      ok(
        scrollShape != null && scrollShape.scrollH > scrollShape.clientH && scrollShape.reached > 0,
        `D2c 内滚生效（scrollH=${scrollShape?.scrollH} > clientH=${scrollShape?.clientH}，scrollTop 可达 ${scrollShape?.reached}）`,
      );

      // 拖拽行跟手（桌面鼠标）：dy = 1.4 格 → shift=+1
      const unit2 = await page.evaluate(() => {
        const lis = [...document.querySelectorAll("ul.select-none li")];
        return lis[1].getBoundingClientRect().top - lis[0].getBoundingClientRect().top;
      });
      const grip02 = page.locator("ul.select-none li").nth(0).locator("span.touch-none").first();
      const gb2 = await grip02.boundingBox();
      // 合成 pointer 序列驱动拖拽（CDP 真实指针会触发 Radix Dialog 焦点链副作用把面板
      // 关掉——已实测 dialogOpen 在 move 期间翻 false；合成事件直接命中 handler，绕开
      // hit-test 焦点副作用，手势状态机/transform 投影/落位断言面不变）。
      const gx = gb2.x + gb2.width / 2;
      const gy = gb2.y + gb2.height / 2;
      await grip02.dispatchEvent("pointerdown", {
        bubbles: true,
        pointerId: 3,
        pointerType: "mouse",
        clientX: gx,
        clientY: gy,
      });
      const dragUl = page.locator("ul.select-none").first();
      for (let i = 1; i <= 8; i++) {
        await dragUl.dispatchEvent("pointermove", {
          bubbles: true,
          pointerId: 3,
          pointerType: "mouse",
          clientX: gx,
          clientY: gy + (unit2 * 1.4 * i) / 8,
        });
      }
      const midDrag2 = await page.evaluate(() => {
        const li = document.querySelector("ul.select-none li");
        return {
          transform: getComputedStyle(li).transform,
          cls: li.className,
          gripCursor: getComputedStyle(li.querySelector("span.touch-none")).cursor,
        };
      });
      const dyExpected = unit2 * 1.4;
      const dyActual = Number.parseFloat(midDrag2.transform.split(",").pop() ?? "0");
      ok(
        Math.abs(dyActual - dyExpected) < 1,
        `D3 拖拽行跟手（transform=${midDrag2.transform}，期望≈${dyExpected.toFixed(1)}）`,
      );
      ok(
        midDrag2.cls.includes("bg-elevated2") && midDrag2.cls.includes("shadow-lg"),
        "D4 拖拽行提升态（bg-elevated2 + shadow）",
      );
      // 绘制层级：拖拽行 translateY(1.4u) 与静止第三行交叠（[2u, 2.4u] 带）——
      // elementFromPoint 须返回拖拽行（z-index 在 static 元素上不生效，li 必须 relative）。
      const paintOrder = await page.evaluate(() => {
        const lis = [...document.querySelectorAll("ul.select-none li")];
        const dragged = lis[0].getBoundingClientRect();
        const hit = document.elementFromPoint(
          dragged.left + dragged.width / 2,
          dragged.bottom - dragged.height * 0.2,
        );
        return lis[0].contains(hit);
      });
      ok(paintOrder, "D4b 重叠带绘制层级 = 拖拽行在上（relative + z-1 生效）");
      await dragUl.dispatchEvent("pointerup", {
        bubbles: true,
        pointerId: 3,
        pointerType: "mouse",
        clientX: gx,
        clientY: gy + unit2 * 1.4,
      });
      await page.waitForTimeout(250);
      const after2 = await rowLabels(page);
      ok(after2[1] === "Shift+Tab", `D5 落位 shift=+1（序=${after2.slice(0, 3).join(" ")}…）`);
      const orderLs2 = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("workbench.terminalQuickKeysOrder") ?? "[]"),
      );
      ok(
        orderLs2[0] === "escape" && orderLs2[1] === "shifttab",
        `D6 order 落盘（${JSON.stringify(orderLs2.slice(0, 2))}…）`,
      );

      // 重开面板序保持（order atom → localStorage → 重挂载归一化消费）
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      await page.getByRole("button", { name: "Customize keys" }).click();
      await page.waitForSelector('div[data-slot="dialog-content"]', { timeout: 5000 });
      const afterReopen = await rowLabels(page);
      ok(
        afterReopen[0] === "Esc" && afterReopen[1] === "Shift+Tab",
        `D7 重开面板序保持（${afterReopen.slice(0, 2).join(" ")}）`,
      );

      // ===== Commands tab 同构（多端同构：Dialog 容器内同一套命令域内容）=====
      await page.getByRole("tab", { name: "Commands", exact: true }).click();
      await page.waitForTimeout(200);
      await page.getByRole("button", { name: "New command" }).click();
      await page.waitForTimeout(200);
      await page.locator("#qc-form-label").fill("Run tests");
      await page.locator("#qc-form-group").fill("ops");
      await page.locator("#qc-form-script").fill("bun run test");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.waitForTimeout(200);
      const savedCmd = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("workbench.terminalQuickCommands") ?? "[]"),
      );
      ok(
        savedCmd.some((c) => c.label === "Run tests" && c.group === "ops"),
        "D8 Commands tab 同构：新建命令（含分组）→ localStorage 落盘",
      );
      // 右键命令行 → 菜单四项（Run/Insert only/Edit command/Delete command）→ Run → 帧。
      // 必须用页内 MouseEvent（button:2 + 坐标）：Playwright 的 locator.dispatchEvent 对
      // "contextmenu" 不保证坐标（实测 clientX/clientY 为 undefined），坐标菜单因缺坐标显式
      // 早退不开——旧 Radix 锚定实现不感知坐标，迁移到指针锚定卡片后才暴露。
      const cmdRow2 = page
        .locator('div[data-slot="dialog-content"] ul li button', { hasText: "Run tests" })
        .first();
      await cmdRow2.evaluate((el) =>
        el.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: 640,
            clientY: 400,
          }),
        ),
      );
      await page.waitForFunction(
        () => document.querySelectorAll("[role='menu']").length > 0,
        null,
        {
          timeout: 5000,
        },
      );
      await page.waitForTimeout(300); // 入场 spring（600/46）落定再取内容
      const menuItems2 = await page.evaluate(() =>
        [...document.querySelectorAll('[role="menuitem"]')].map((n) => n.textContent.trim()),
      );
      ok(
        ["Run", "Insert only", "Edit command", "Delete command"].every((m) =>
          menuItems2.includes(m),
        ),
        `D9 桌面右键 → 菜单四项（${menuItems2.join("/")}）`,
      );
      await page.getByRole("menuitem", { name: "Run" }).first().dispatchEvent("click");
      await page.waitForTimeout(300);
      const runFrames2 = inputDataOf(sentFrames2);
      ok(
        runFrames2.includes("bun run test\n"),
        `D10 右键 Run → input 帧 = script+\\n（${JSON.stringify(runFrames2)}）`,
      );
      await ctx2.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n总计: PASS ${pass} / FAIL ${fail} — ${fail === 0 ? "ALL PASS" : "有 FAIL"}`);
  process.exit(fail === 0 ? 0 : 1);
})();
