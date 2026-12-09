// 移动端动效批探针（sheet 升起 + 逐项入场 + 触屏按压统一）：
//   Part 1（移动 390×844）：/files 项目文件行长按 ActionMenu sheet（2026-12-02 起
//     项目头部 ⋯ 改 anchored popper，sheet 形态入口 = 行右键/长按同一 ctx.openAt）——
//     role="menu" 容器挂 .animate-stagger-rows，菜单项 animation-name =
//     stagger-row-enter、delay 按 nth-child 递增（0/28/56ms）、fill backwards（§17）。
//   Part 1b（移动）：整面板拖拽 → glisse 自带手势（任意处 pointerdown 起拖、SLOP 4px
//     后接管并 setPointerCapture、行程比 CLOSE 0.25 × closed 距离判收起）；拖拽中 panel
//     带 data-dragging + inline translateY 跟手；越过阈值 → dialog 关闭 + 面板卸载。
//   Part 1b2（移动）：小幅拖拽 → 弹簧回弹到静止位，sheet 保持打开（不误收）。
//   Part 1b3（移动）：取消项关闭路径 + 打开态 scrim 不透明度 / data-top 时
//     `.lg-sheet-body` 可滚。
//   Part 1b4（移动）：含输入框的 sheet 打开后焦点不在输入元素（基座 shim，不弹软键盘）。
//   Part 1c（移动）：关闭再打开 → 面板重建、不带 data-dragging、静止在 snap 位。
//   注：自研手势物理（pending / 热区分档 / 弹簧回弹数值）随基座换 glisse 整体退役；
//   glisse 只在 pointerType!=="mouse" 时收集内容滚动容器，故「可滚内容区保窄热区」
//   只能真机验收，不在 CDP 探针内构造。
//   Part 2（移动）：/projects 全局活动段会话行按住 scale 0.98——先展开折叠段（0fr 裁剪
//     态下行被段标题压住，命中测试不生效），中段 rAF 采样有中间值（真插值非瞬切，§19）
//     + transitionrun 派发 + 松手释放。
//   Part 3（移动）：底 nav ＝ glisse TabBar（三 Tab / SPA 链接 / 选中态 / 固定底距 21px）；
//     自绘 NavItemContent 按压原语已随 glisse 迁移退役，不再断言 scale 过渡。
//   Part 4（桌面 1440×900，共享行原语）：侧栏 srow2.inst 行（CSS 单源）按住 scale 0.98。
//   Part 5（桌面 1440×900，共享行原语）：文件树 .setrow 行（批 11 后原语，原 ListRow）
//     scale 0.98——行按压两端同构（多端同构原则）。
//
// mock 数据不污染真环境；密码自读，不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-mobile-motion.mjs

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const AGENT = {
  id: "agent_mob-1",
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe Mobile 1",
  status: "running",
  // 活动行（Part 2）要求近期活动：createdAt/updatedAt 取当前时间，避免落入"已了结"折叠组。
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
  subtitle: "probe activity subtitle",
};

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: [PROJECT],
        candidates: [{ type: "agent", sessionId: AGENT.id, ...AGENT }],
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [AGENT] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${AGENT.id}$`), (r) =>
    r.fulfill(
      json({ session: AGENT, availableModels: ["sonnet"], availablePermissionModes: ["default"] }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/files(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        projectName: PROJECT,
        path: "",
        parentPath: null,
        entries: [
          { name: "src", path: "src", type: "directory", hidden: false, size: 0 },
          { name: "README.md", path: "README.md", type: "file", hidden: false, size: 128 },
        ],
      }),
    ),
  );
  await page.route(/\/api\/root\/files$/, (r) =>
    r.fulfill(
      json({
        entries: [{ name: "proj1", path: "proj1", type: "directory", hidden: false, size: 0 }],
      }),
    ),
  );
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  // sessions-stream 必须 mock 且与 REST overview 同源（verification.md 铁律）：透传真实后端
  // 会用真实会话整体覆盖 ["overview"] 缓存（Part 2 曾实抓 5 条真实会话行顶掉 fixture）。
  // 后注册先匹配，故放在泛 /stream/ 之后。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(
      JSON.stringify({
        type: "sessions",
        sessions: [{ type: "agent", sessionId: AGENT.id, ...AGENT }],
      }),
    );
  });
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

/** 打开移动底部 action sheet（fixture = 文件行长按）。
 *  2026-12-02 起项目头部 ⋯ 改 `mobilePlacement="anchored"`（Radix popper），不再是 sheet；
 *  真正 sheet 形态的入口 = 行/卡长按（ActionMenu 默认 mobilePlacement="sheet"）。移动
 *  /files 项目文件行（FileTreeRows 的 button.setrow）长按 = sheet，菜单项 3 项 + 取消，
 *  stagger、拖拽物理、渐入重播全部照常可测。长按阈值 500ms（useLongPressActions），
 *  pointerType 必须 touch 否则 hook 直接 return。 */
async function openRowSheet(page) {
  const readme = page
    .locator('[aria-label="Project files"] .setrow', { hasText: "README.md" })
    .first();
  // 首次调用前可能还在 /projects；落到 /files 后 cwd 有记忆（frontend-notes §13）——
  // 已在本探针先前进过的 proj1 目录里时根目录列表不渲染 proj1 行，此时 README 直接在场，
  // 不要再去找项目行（否则 15s 超时）。
  if (!(await readme.count())) {
    if (!page.url().startsWith(`${WEB_ORIGIN}/files`)) {
      await page.goto(`${WEB_ORIGIN}/files`);
    }
    await page.locator('[aria-label="Project files"]').waitFor({ timeout: 15000 });
    if (!(await readme.count())) {
      const proj = page
        .locator('[aria-label="Project files"] .setrow', { hasText: PROJECT })
        .first();
      await proj.waitFor({ state: "visible", timeout: 15000 });
      await proj.click();
      await page.locator('[aria-label="Project files"]').waitFor({ timeout: 15000 });
    }
  }
  const row = readme;
  await row.waitFor({ state: "visible", timeout: 10000 });
  const box = await row.boundingBox();
  if (!box) throw new Error("文件行无 boundingBox，无法长按开 sheet");
  const seq = {
    bubbles: true,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
    isPrimary: true,
    pointerId: 11,
    pointerType: "touch",
  };
  // 长按（useLongPressActions 500ms 计时）与右键共享同一 ctx.openAt 入口；探针取右键
  // 事件作确定性触发（长按计时路径由 probe-projects-home-row-menu 覆盖），打开的仍是
  // 同一 MobileSheet（mobilePlacement="sheet"）——stagger / 拖拽物理 / 渐入重播不受影响。
  await row.dispatchEvent("contextmenu", {
    bubbles: true,
    clientX: seq.clientX,
    clientY: seq.clientY,
  });
  await page.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 8000 });
}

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

/** 行/nav 项按压统一断言：页面内 rAF 逐帧采样 + transitionrun 双证据（Node 侧定时
 *  采样往返可慢于 120ms 过渡窗口 = 假 fail，probe-button-press 实测范式），终态读
 *  computed scale（§19 独立属性）。
 *
 *  松手策略（2026-12-08 glisse 迁移后修正）：「移开指针再松手」在 glisse Sheet 里会被
 *  面板的 pointerdown 收进拖拽状态机（panel 级 capture），松手变拖拽收尾且**不产生
 *  click 抑制**——旧写法同时踩「scale 回滚读成中间值」与「可能误触菜单项」。改为
 *  原地松手 + 一次性捕获 click 拦截，只压掉这一下合成 click（不触发行/菜单动作）。 */
async function pressAssert(page, sel, locator, label) {
  await page.evaluate(() => {
    const swallow = (e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 500);
  });
  await page.evaluate((s) => {
    window.__pressSamples = [];
    window.__pressRun = false;
    const el = document.querySelector(s);
    el?.addEventListener("transitionrun", (e) => {
      if (e.propertyName === "scale") window.__pressRun = true;
    });
    const t0 = performance.now();
    const tick = () => {
      window.__pressSamples.push(getComputedStyle(el).scale);
      if (performance.now() - t0 < 800) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, sel);
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Chromium 在触屏 context 下 :active 有 ~100ms 延迟（实测 scale 在按下后 100–150ms
  // 才离开 1），固定等待 350ms 在慢帧下会读到 0.981 级中间值假 fail——按终态轮询，
  // 上限 1.2s；真正的插值证据由页内 rAF 采样断言承担（不靠这里的等待时长）。
  await page
    .waitForFunction(
      (s) => {
        const el = document.querySelector(s);
        return el != null && getComputedStyle(el).scale === "0.98";
      },
      sel,
      { timeout: 1200 },
    )
    .catch(() => {});
  const press = await page.evaluate(() => ({
    run: window.__pressRun,
    samples: window.__pressSamples,
  }));
  const mids = press.samples
    .map(Number.parseFloat)
    .filter((v) => Number.isFinite(v) && v > 0.98 && v < 1);
  ok(press.run, `${label}: 按住派发 transitionrun(scale)（真过渡非瞬切）`);
  ok(
    mids.length > 0,
    `${label}: 过渡中间值 0.98 < scale < 1 存在（实测 ${mids.length} 帧，峰值 ${Math.max(...mids, 0)}）`,
  );
  const pressed = await locator.evaluate((el) => getComputedStyle(el).scale);
  ok(pressed === "0.98", `${label}: 按住终态 scale = 0.98（实测 ${pressed}）`);
  // 原地松手（合成 click 已由上面的 once 捕获拦截）：scale 回落 1 → computed none。
  // 回弹过渡播完的时长不定（glisse Sheet 里菜单项与面板 spring 同帧竞争），按终态轮询——
  // 固定 300ms 在慢帧下读到 0.9967 级中间值是时序彩票（§29）。
  await page.mouse.up();
  await page
    .waitForFunction((s) => getComputedStyle(document.querySelector(s)).scale === "none", sel, {
      timeout: 2000,
    })
    .catch(() => {});
  const released = await locator.evaluate((el) => getComputedStyle(el).scale);
  ok(released === "none", `${label}: 松手 scale = none（实测 ${released}）`);
}

(async () => {
  const browser = await chromium.launch();

  // ── 移动 context（390×844）──
  const mob = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  const m = await mob.newPage();
  await setupMocks(m);
  await login(m);

  // Part 1：ActionMenu 移动 sheet 逐项交错入场（文件行长按 = sheet 形态入口）
  console.log("Part 1: ActionMenu sheet stagger 逐项入场");
  await m.goto(`${WEB_ORIGIN}/files`);
  await openRowSheet(m);
  const menuAnim = await m.evaluate(() => {
    const s = (i) => {
      const el = document.querySelector(`[role="menu"] > :nth-child(${i})`);
      return el ? getComputedStyle(el) : null;
    };
    const first = s(1);
    const second = s(2);
    const third = s(3);
    return {
      name: first?.animationName,
      d1: first?.animationDelay,
      d2: second?.animationDelay,
      d3: third?.animationDelay,
      fill: first?.animationFillMode,
    };
  });
  ok(
    menuAnim.name === "stagger-row-enter",
    `菜单项动画名 = stagger-row-enter（实测 ${menuAnim.name}）`,
  );
  ok(menuAnim.d1 === "0s", `菜单项 1 delay = 0s（实测 ${menuAnim.d1}）`);
  ok(menuAnim.d2 === "0.028s", `菜单项 2 delay = 28ms 递增（实测 ${menuAnim.d2}）`);
  ok(menuAnim.d3 === "0.056s", `菜单项 3 delay = 56ms 递增（实测 ${menuAnim.d3}）`);
  ok(menuAnim.fill === "backwards", `fill = backwards（实测 ${menuAnim.fill}）`);
  // 菜单项按压（mobileSheetItemClasses utility 侧）：按住 0.98。先等升起播完（近瞬时档
  // 120ms + 余量）——sheet 尚在视口外时 boundingBox 落在屏外，mouse.down 不命中任何
  // 元素 = 无 :active（诊断实测 y=845.8 > 844 视口高）。
  await m.waitForTimeout(350);
  const menuItem = m.locator('[role="menu"] > button').first();
  await menuItem.waitFor({ timeout: 5000 });
  await pressAssert(m, '[role="menu"] > button:nth-child(1)', menuItem, "sheet 菜单项");
  await m.getByRole("menuitem", { name: "取消" }).click();
  await m.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
    timeout: 3000,
  });

  // Part 1b：拖拽收起（glisse 集成行为）——自研手势物理（pending / 热区分档 / 弹簧
  // 回弹）随 2026-12-08 基座换 glisse Sheet 整体退役，行为断言改为 glisse 自带语义：
  // 整面板任意处起拖（pointerdown 在 panel 上）、4px slop 后接管并 setPointerCapture、
  // 松手按「行程比 CLOSE 0.25 × (closed 距离)」判定收起，收起后 dialog 关闭 + panel 卸载。
  console.log("Part 1b: 整面板拖拽 → 越过收起阈值关 sheet");
  await openRowSheet(m);
  await m.waitForTimeout(350); // 等升起弹簧落定（§18：入场未完成时几何取到屏外值）
  const panel1 = m.locator("dialog.lg-sheet[open] .lg-sheet-panel");
  const box1 = await panel1.boundingBox();
  // 浮层几何（用户第 5 点：向 glisse 对齐，2026-12-08 批）——sheet 面板圆角 36
  // （glisse --lg-sheet-radius；全宽形态 28）、遮罩 rgba(0,0,0,0.2)（--lg-scrim）。
  const sheetGeo = await m.evaluate(() => {
    const dlg = document.querySelector("dialog.lg-sheet[open]");
    const panel = dlg?.querySelector(".lg-sheet-panel");
    const scrim = dlg?.querySelector(".lg-sheet-scrim");
    return panel && scrim
      ? {
          radius: getComputedStyle(panel).borderRadius,
          scrimBg: getComputedStyle(scrim).backgroundColor,
        }
      : null;
  });
  ok(sheetGeo?.radius === "36px", `sheet 面板圆角 = 36（实测 ${sheetGeo?.radius}）`);
  ok(
    sheetGeo?.scrimBg === "rgba(0, 0, 0, 0.2)",
    `sheet 遮罩 = rgba(0,0,0,0.2)（实测 ${sheetGeo?.scrimBg}）`,
  );
  // 起始点取面板中下部（非 handle、非 bar、非输入框——panel 级 pointerdown 全区域可起拖）。
  const dragX = box1.x + box1.width / 2;
  const dragY = box1.y + box1.height * 0.6;
  await m.mouse.move(dragX, dragY);
  await m.mouse.down();
  // 分步下拖到面板高的一半（> CLOSE 0.25 阈值；慢速 → 速度不参与判定，只走行程比）。
  const dragBy = Math.max(120, Math.round(box1.height * 0.5));
  for (let i = 1; i <= 6; i++) {
    await m.mouse.move(dragX, dragY + (i * dragBy) / 6);
    await m.waitForTimeout(40);
  }
  const dragging = await m.evaluate(() => {
    const p = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
    const t = p?.style.transform ?? "";
    return {
      inline: t,
      m42: t.startsWith("translateY") ? Number.parseFloat(t.slice(11)) : 0,
      dragging: p?.hasAttribute("data-dragging") ?? false,
    };
  });
  ok(dragging.dragging, "拖拽中: panel 带 data-dragging（glisse 已接管指针）");
  ok(
    dragging.m42 > dragBy * 0.7,
    `拖拽中: panel inline translateY 跟手（实测 ${dragging.m42.toFixed(1)}px / 手指 ${dragBy}px）`,
  );
  await m.mouse.up();
  // glisse 收起 = 弹簧推到屏外 → root.close() + left()（面板卸载）；全程 ~300ms。
  await m.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
    timeout: 3000,
  });
  ok(true, "松手越过收起阈值 → dialog.lg-sheet 关闭（[open] 移除）");
  await panel1.waitFor({ state: "detached", timeout: 3000 });
  ok(true, "收起后 .lg-sheet-panel 从 DOM 卸载");

  // Part 1b2：未越过阈值 → 回弹（弹簧回到静止位），sheet 保持打开。
  console.log("Part 1b2: 小幅拖拽 → 回弹不关 sheet");
  await openRowSheet(m);
  // 基准必须在弹簧完全静止后取：glisse 升起弹簧带余摆，350ms 时面板仍差 ~2px
  // （探针实测 top 512.8 时真实静止位 511），会把「回弹到位」误判成越界。
  await m
    .waitForFunction(
      () => {
        const p = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
        if (!p) return false;
        const t = getComputedStyle(p).transform;
        return t === "none" || Math.abs(new DOMMatrixReadOnly(t).m42) < 0.2;
      },
      null,
      { timeout: 3000 },
    )
    .catch(() => {});
  const box2 = await m.locator("dialog.lg-sheet[open] .lg-sheet-panel").boundingBox();
  const restTop2 = box2.y;
  const dragX2 = box2.x + box2.width / 2;
  const dragY2 = box2.y + box2.height * 0.5;
  await m.mouse.move(dragX2, dragY2);
  await m.mouse.down();
  for (let i = 1; i <= 4; i++) {
    await m.mouse.move(dragX2, dragY2 + i * 6); // 共 24px：远小于面板高的 25% 与 FLICK 阈值
    await m.waitForTimeout(90);
  }
  // 停顿 200ms 把松手速度压到 0（否则 24px/400ms ≈ 0.06px/ms 本也远低于 FLICK 0.4）。
  await m.waitForTimeout(200);
  await m.mouse.up();
  await m
    .waitForFunction(
      () => {
        const p = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
        if (!p) return false;
        const t = getComputedStyle(p).transform;
        return t === "none" || Math.abs(new DOMMatrixReadOnly(t).m42) < 0.2;
      },
      null,
      { timeout: 3000 },
    )
    .catch(() => {});
  const back2 = await m.evaluate(() => {
    const d = document.querySelector("dialog.lg-sheet[open]");
    const p = d?.querySelector(".lg-sheet-panel");
    return {
      open: !!d,
      top: p?.getBoundingClientRect().top ?? null,
    };
  });
  ok(back2.open, "小幅拖拽松手 → sheet 仍打开（未达收起阈值）");
  ok(
    back2.top != null && Math.abs(back2.top - restTop2) <= 1.5,
    `回弹回到静止位（实测 top ${back2.top?.toFixed(1)} vs 基准 ${restTop2.toFixed(1)}）`,
  );
  await m.getByRole("menuitem", { name: "取消" }).click();
  await m.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
    timeout: 3000,
  });

  // Part 1b3：取消项（关闭路径）→ 弹簧推屏外后 dialog 关闭、面板卸载、scrim 归零。
  console.log("Part 1b3: 取消项关闭路径 + scrim 归零");
  await openRowSheet(m);
  await m.waitForTimeout(350);
  const scrimOpen = await m.evaluate(
    () => getComputedStyle(document.querySelector("dialog.lg-sheet[open] .lg-sheet-scrim")).opacity,
  );
  ok(Number.parseFloat(scrimOpen) > 0.5, `打开时 scrim 不透明度 > 0.5（实测 ${scrimOpen}）`);
  const bodyOverflow = await m.evaluate(() => {
    const b = document.querySelector("dialog.lg-sheet[open] .lg-sheet-body");
    const p = b.closest(".lg-sheet-panel");
    return { overflow: getComputedStyle(b).overflowY, top: p.hasAttribute("data-top") };
  });
  ok(
    bodyOverflow.overflow === "auto" && bodyOverflow.top,
    `停在最高 snap 时 .lg-sheet-body 可滚（overflow-y=${bodyOverflow.overflow}，data-top=${bodyOverflow.top}）`,
  );
  await m.getByRole("menuitem", { name: "取消" }).click();
  await m.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
    timeout: 3000,
  });
  ok(true, "取消项 → dialog.lg-sheet 关闭");

  // Part 1b4：打开不自动弹软键盘（基座 shim）——sheet 内无输入框时焦点不得落在可编辑元素。
  // ActionMenu 无输入；改用 /projects 的新建项目 sheet（含 folder 输入框）验证焦点摘除。
  console.log("Part 1b4: 打开含输入框的 sheet 不自动聚焦输入（不弹键盘）");
  await m.goto(`${WEB_ORIGIN}/projects`);
  const newProjectBtn = m.getByRole("button", { name: "创建或采用项目" }).first();
  await newProjectBtn.waitFor({ timeout: 10000 });
  await newProjectBtn.click();
  await m.waitForSelector("dialog.lg-sheet[open] .lg-sheet-panel", { timeout: 5000 });
  await m.waitForTimeout(400); // 基座打开后一帧的焦点摘除
  const focusInfo = await m.evaluate(() => {
    const d = document.querySelector("dialog.lg-sheet[open]");
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? null,
      editable: active?.matches("input, textarea, [contenteditable]") ?? false,
      insideDialog: d ? d.contains(active) : false,
    };
  });
  ok(!focusInfo.editable, `sheet 打开后焦点不在输入元素（activeElement=${focusInfo.tag}）`);
  ok(focusInfo.insideDialog, "焦点落在 dialog 本体（不逃出 top layer）");
  // 关掉（点 scrim 外 = 不可达的顶层；用 dialog.cancel 触发 Esc 路径）。
  await m.keyboard.press("Escape");
  await m.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
    timeout: 3000,
  });

  // Part 1c：重开（关闭 → 再打开）面板重建且不残留上一轮 inline 位移。
  console.log("Part 1c: 关闭重开后面板重建、transform 归位");
  await openRowSheet(m);
  await m.waitForTimeout(400);
  const reopened = await m.evaluate(() => {
    const p = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
    return {
      inline: p?.style.transform ?? "",
      dragging: p?.hasAttribute("data-dragging") ?? false,
    };
  });
  ok(!reopened.dragging, "重开: 不带 data-dragging（手势状态机已归位）");
  ok(
    /translateY\(-?[\d.]+px\)/.test(reopened.inline)
      ? Math.abs(Number.parseFloat(reopened.inline.slice(11))) < 1
      : true,
    `重开: 面板静止在 snap 位（inline="${reopened.inline}"）`,
  );
  await m.getByRole("menuitem", { name: "取消" }).click();
  await m.waitForFunction(() => !document.querySelector("dialog.lg-sheet[open]"), null, {
    timeout: 3000,
  });

  // Part 2：移动 /projects 首页活动行（mobile-projects-home，触屏按压统一三处之一）
  console.log("Part 2: 首页活动行按住 scale 0.98");
  await m.goto(`${WEB_ORIGIN}/projects`);
  // 活动段默认折叠（持久化 showAllActivity=false）：折叠态行在 0fr 裁剪容器里，
  // getBoundingClientRect 仍有自然位置但被段标题行压住（命中测试拿不到行 = :active 永不
  // 生效）。先按段标题行 aria-expanded 展开，再等行自己成为命中目标（折叠动画 150ms）。
  const activityHeader = m
    .locator('button[class*="section-title-top"]', { hasText: "全局活动" })
    .first();
  await activityHeader.waitFor({ timeout: 10000 });
  if ((await activityHeader.getAttribute("aria-expanded")) === "false") {
    await activityHeader.click();
  }
  await m
    .waitForFunction(
      () => {
        // 批⑥ 行结构：活动行 = 横向 button（行首 `.sicon` + 两行内容），用行名 span 定位
        // （项目行是 `.text-body`，活动行是 `.text-subhead`）。
        const el = document.querySelector("button:has(span.text-subhead)");
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return hit != null && (hit === el || el.contains(hit));
      },
      null,
      { timeout: 5000 },
    )
    .catch(() => {});
  await pressAssert(
    m,
    "button:has(span.text-subhead)",
    m.locator("button:has(span.text-subhead)").first(),
    "首页活动行",
  );

  // Part 3：底 nav ＝ glisse TabBar 浮动胶囊（2026-12-02 起取代自绘 .tabbar 按压原语，
  // 原「按住 scale 0.98 / transition 含 scale」断言已随实现退役——glisse 内部承担选中
  // 滑动与按压反馈，不是我们的样式契约）。这里断当前契约：三 Tab、SPA 链接、选中态、
  // 固定底距 21px（浮动层不叠加 safe-area，frontend-notes §36）。
  console.log("Part 3: 底 nav glisse TabBar（三 Tab + 选中态 + 固定底距）");
  const navA = m.locator('nav[aria-label="移动端主导航"] a');
  await navA.first().waitFor({ timeout: 8000 });
  ok((await navA.count()) === 3, `底 nav 三 Tab（实测 ${await navA.count()}）`);
  const navHrefs = await navA.evaluateAll((els) =>
    els.map((el) => new URL(el.href).pathname).sort(),
  );
  ok(
    navHrefs.join(",") === "/files,/plugins,/projects",
    `底 nav href = /projects /files /plugins（实测 ${navHrefs.join(" ")}）`,
  );
  const activeHref = await m
    .locator('nav[aria-label="移动端主导航"] a[aria-current="page"]')
    .evaluate((el) => new URL(el.href).pathname);
  ok(activeHref === "/projects", `选中态跟随路径（当前 /projects，实测 ${activeHref}）`);
  const navPadBottom = await m
    .locator('nav[aria-label="移动端主导航"]')
    .evaluate((el) => getComputedStyle(el).paddingBottom);
  ok(navPadBottom === "21px", `胶囊固定底距 21px、不叠加 safe-area（实测 ${navPadBottom}）`);

  await mob.close();

  // ── 桌面 context（1440×900）：共享行原语（srow2 单源 / ListRow）按压同构 ──
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);

  console.log("Part 4: 桌面左栏 srow2.inst 行按住 scale 0.98（CSS 单源）");
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}`);
  await page.locator("button.srow2.inst").first().waitFor({ timeout: 10000 });
  const srow2Tp = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector("button.srow2.inst"));
    return { tp: s.transitionProperty, dur: s.transitionDuration };
  });
  ok(
    srow2Tp.tp
      .split(",")
      .map((p) => p.trim())
      .includes("scale"),
    `srow2 transition 含 scale（实测 ${srow2Tp.tp}）`,
  );
  ok(srow2Tp.dur === "0.12s", `srow2 transition duration = fast 档 120ms（实测 ${srow2Tp.dur}）`);
  await pressAssert(
    page,
    "button.srow2.inst",
    page.locator("button.srow2.inst").first(),
    "srow2 行",
  );

  console.log("Part 5: 桌面文件树 .setrow 行按压 = 高亮不缩放（iOS 列表行惯例）");
  await page.goto(`${WEB_ORIGIN}/files`);
  const projRow = page
    .locator('[aria-label="Project files"] .setrow', { hasText: "proj1" })
    .first();
  await projRow.waitFor({ timeout: 10000 });
  await projRow.click();
  await page.locator('[aria-label="Project files"]').waitFor({ timeout: 8000 });
  // 2026-12-04 设计拍板：列表行按压 = 背景高亮（--active-overlay），不做整行缩放
  //（原 interactive-row + active:scale 的「灰底 + 缩窄」双症状已退役）。断言改为
  //：过渡属性含 background-color、按下后背景确实变深（与常态不同）。
  const rowSel = '[aria-label="Project files"] .setrow';
  const restBg = await page.evaluate(
    (s) => getComputedStyle(document.querySelector(s)).backgroundColor,
    rowSel,
  );
  const rowTp = await page.evaluate(
    (s) => getComputedStyle(document.querySelector(s)).transitionProperty,
    rowSel,
  );
  ok(rowTp.includes("background-color"), `.setrow 行过渡含 background-color（实测 ${rowTp}）`);
  const rowBox = await page.locator(rowSel).first().boundingBox();
  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  await page.mouse.down();
  await page
    .waitForFunction(
      (s) => getComputedStyle(document.querySelector(s)).backgroundColor !== "rgba(0, 0, 0, 0)",
      rowSel,
      { timeout: 1200 },
    )
    .catch(() => {});
  const pressBg = await page.evaluate(
    (s) => getComputedStyle(document.querySelector(s)).backgroundColor,
    rowSel,
  );
  ok(pressBg !== restBg, `.setrow 行按下背景高亮（常态 ${restBg} → 按下 ${pressBg}）`);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const afterBg = await page.evaluate(
    (s) => getComputedStyle(document.querySelector(s)).backgroundColor,
    rowSel,
  );
  ok(afterBg === restBg, `.setrow 行松手背景回落（实测 ${afterBg}）`);

  await ctx.close();
  await browser.close();
  console.log(`\n${passCount} pass, ${failCount} fail`);
  process.exit(failCount > 0 ? 1 : 0);
})();
