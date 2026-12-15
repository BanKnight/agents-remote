// 探针：菜单统一批（frontend-notes §54）——全站菜单基座 = glisse `ContextMenu` 卡片。
// 覆盖面（plan §四.1）：
//   D1 桌面锚定卡：侧栏实例行 ⋯ → `.lg-context-menu-card[data-phase="open"]` 在 top layer
//      （portal 到 body + elementFromPoint 命中卡片自身，不被侧栏滚动容器裁剪）、
//      触发器几何不变（rect 前后一致）、行高 32。
//   D2 桌面三关闭：Esc / 点空白 / 选一项 三种关闭；关闭后 500ms 内卡片已卸载（无残留菜单）。
//   D3 桌面行右键：坐标模式卡片在指针处展开（card 左/上缘贴指针，非贴边翻转时）。
//   D4 OptionMenu：模型选择器有前导 ✓（角色色）+ 副行（resolved 模型 ID）+ 等宽占位对齐。
//   M1 触屏长按：移动 /files 文件行页内真实 PointerEvent（pointerType:touch）长按 500ms →
//      卡片而非 sheet（无 dialog.lg-sheet）、行高 44、点空白关。
// mock 数据不污染真环境；密码自读，不进 agent 上下文、不打印值。探针只关自己建的 fixture。
// 用法：bun scripts/probe-glisse-menu-card.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const AGENT = {
  id: "agent_glisse-menu-1",
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe GlisseMenu",
  status: "running",
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
};

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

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
    r.fulfill(
      json({
        projectNames: [PROJECT],
        candidates: [{ type: "agent", sessionId: AGENT.id, ...AGENT }],
      }),
    ),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  // 置顶（pinSession 是服务端写）：probe 自建 mock 会话在真实后端不存在 → mock 放行。
  await page.route(/\/api\/state\/overview\/pinned-sessions/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  // claude-stream：composer disconnected 时禁用输入，打开会话 tab 需 socket open（回 pong）。
  await page.routeWebSocket(/claude-stream/, (ws) => {
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {}
    });
  });
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [AGENT], total: 1 })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${AGENT.id}$`), (r) =>
    r.fulfill(
      json({
        session: AGENT,
        availableModels: ["sonnet", "opus"],
        availableModelResolved: { sonnet: "claude-sonnet-4-5-20250929", opus: "claude-opus-4-5" },
        availablePermissionModes: ["default"],
      }),
    ),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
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
  // sessions-stream 必须 mock 且与 REST 同源（verification.md 铁律）。
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(
      JSON.stringify({
        type: "sessions",
        sessions: [{ type: "agent", sessionId: AGENT.id, ...AGENT }],
      }),
    );
  });
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator("input[type='password']").fill(await readAppPassword());
  await page.locator("button[type='submit']").click();
  await page.waitForTimeout(600);
}

/** 等卡片几何稳定（3 帧矩形一致），替代固定 sleep——见 inspector 探针 waitMenuOpen 口径。 */
async function waitMenuOpen(page) {
  await page
    .waitForFunction(
      () => {
        const c = document.querySelector(".lg-context-menu-card[data-phase='open']");
        return !!c && getComputedStyle(c).display !== "none";
      },
      { timeout: 8000 },
    )
    .catch(() => {});
  await page
    .evaluate(
      () =>
        new Promise((resolve) => {
          let prev = "";
          let stable = 0;
          let frames = 0;
          const tick = () => {
            const card = document.querySelector(".lg-context-menu-card[data-phase='open']");
            frames++;
            if (!card) return resolve();
            const r = card.getBoundingClientRect();
            const sig = [r.x, r.y, r.width, r.height].map((v) => v.toFixed(1)).join(",");
            if (sig === prev) stable++;
            else {
              stable = 0;
              prev = sig;
            }
            if (stable >= 3 || frames > 90) resolve();
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    )
    .catch(() => {});
  await page.waitForTimeout(120);
}

async function waitMenuGone(page) {
  await page
    .waitForFunction(() => !document.querySelector(".lg-context-menu-card[data-phase='open']"), {
      timeout: 5000,
    })
    .catch(() => {});
  await page.waitForTimeout(300);
}

/** 当前处于 open 相的卡片数（多开回归哨兵：同一时刻只允许一张，code-reviewer P2）。 */
function openCardCount(page) {
  return page.evaluate(
    () => document.querySelectorAll(".lg-context-menu-card[data-phase='open']").length,
  );
}

function cardGeometry(page) {
  return page.evaluate(() => {
    // 取 rect 面积最大的 open 卡片（预演 aria-hidden 卡面积为 0/直接 chart 之外）
    const cards = [...document.querySelectorAll(".lg-context-menu-card[data-phase='open']")];
    let best = null;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (!best || r.width * r.height > best.rect.width * best.rect.height)
        best = { el: c, rect: r };
    }
    if (!best) return null;
    const { el, rect } = best;
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    const items = [...el.querySelectorAll("[role='menuitem']")].map((i) => {
      const r = i.getBoundingClientRect();
      return {
        text: i.textContent.trim(),
        h: r.height,
        x: r.x,
        hasCheck:
          !!i.querySelector("svg.lg-menu-icon, .lg-menu-icon svg, svg") &&
          i.textContent.includes("✓"),
      };
    });
    return {
      inViewport:
        rect.x >= -1 &&
        rect.y >= -1 &&
        rect.right <= innerWidth + 1 &&
        rect.bottom <= innerHeight + 1,
      centerHitSelf: !!hit && (hit === el || el.contains(hit)),
      parentIsBody: el.parentElement?.tagName === "BODY",
      x: rect.x,
      y: rect.y,
      w: rect.width,
      h: rect.height,
      items,
      phase: el.getAttribute("data-phase"),
    };
  });
}

async function desktop(browser) {
  console.log("D: 桌面锚定卡 / 三关闭 / 右键坐标 / OptionMenu");
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await setupMocks(page);
  await login(page);
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}`);
  await page.locator("button.srow2.inst").first().waitFor({ timeout: 15000 });

  // ⋯ 在会话 tab 的 tabstrip（SessionTabStripActions），不在侧栏行上——先点行开 tab。
  await page.locator("button.srow2.inst").first().click();
  const moreBtn = page.getByRole("button", { name: "更多操作" });
  await moreBtn.waitFor({ timeout: 8000 });
  await moreBtn.hover().catch(() => {});
  const rectBefore = await moreBtn.boundingBox();

  // D1 锚定打开
  await moreBtn.click();
  await waitMenuOpen(page);
  let g = await cardGeometry(page);
  ok(g?.phase === "open", `D1 卡片打开（phase=${g?.phase}）`);
  ok(g?.centerHitSelf === true, "D1 top layer：中心点 elementFromPoint 命中卡片自身");
  ok(g?.parentIsBody === true, "D1 portal 到 body（不被侧栏滚动容器裁剪）");
  ok(g?.inViewport === true, `D1 整卡入视口（${g?.w}x${g?.h} @ ${g?.x},${g?.y}）`);
  const itemH = g?.items?.[0]?.h ?? 0;
  ok(itemH >= 30 && itemH <= 34, `D1 桌面行高 32 档（实测 ${itemH.toFixed(1)}）`);
  ok((await openCardCount(page)) === 1, "D1 同一时刻仅一张 open 卡（多开哨兵）");
  const rectAfter = await moreBtn.boundingBox();
  const drift =
    rectBefore && rectAfter
      ? Math.max(Math.abs(rectAfter.x - rectBefore.x), Math.abs(rectAfter.y - rectBefore.y))
      : 999;
  ok(drift <= 0.6, `D1 触发器几何不变（漂移 ${drift.toFixed(2)}px）`);

  // D2a Esc 关闭
  await page.keyboard.press("Escape");
  await waitMenuGone(page);
  const afterEsc = await page.evaluate(
    () => !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
  );
  ok(!afterEsc, "D2a Esc 关闭且卡片已卸载");

  // D2b 点空白关闭（点击点须真空白：避开报告树/右栏顶栏；400,400 = 中栏空白区）
  await moreBtn.click();
  await waitMenuOpen(page);
  await page.mouse.click(400, 400);
  await waitMenuGone(page);
  const afterBlank = await page.evaluate(
    () => !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
  );
  ok(!afterBlank, "D2b 点空白关闭");

  // D2c 选一项关闭（置顶项）
  await moreBtn.click();
  await waitMenuOpen(page);
  const pinItem = page.getByRole("menuitem").filter({ hasText: "置顶" }).first();
  const pinCount = await pinItem.count();
  ok(pinCount >= 1, `D2c 菜单含置顶项（${pinCount}）`);
  if (pinCount >= 1) {
    await pinItem.click();
    await waitMenuGone(page);
    const afterSelect = await page.evaluate(
      () => !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
    );
    ok(!afterSelect, "D2c 选择后即点即关");
  }

  // D3 右键坐标展开
  const rowBox = await page.locator("button.srow2.inst").first().boundingBox();
  const px = Math.round(rowBox.x + rowBox.width * 0.5);
  const py = Math.round(rowBox.y + rowBox.height * 0.5);
  await page.evaluate(
    ({ x, y }) => {
      const el = document.querySelector("button.srow2.inst");
      el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: px, y: py },
  );
  await waitMenuOpen(page);
  g = await cardGeometry(page);
  ok(g?.phase === "open", `D3 右键开卡（phase=${g?.phase}）`);
  if (g) {
    const nearX = Math.abs(g.x - px) <= 4;
    const nearY = Math.abs(g.y - py) <= 4;
    ok(
      nearX && nearY,
      `D3 卡片在指针处展开（指针 ${px},${py}；卡 ${g.x.toFixed(0)},${g.y.toFixed(0)}）`,
    );
    ok(g.inViewport, "D3 整卡入视口");
  }
  ok((await openCardCount(page)) === 1, "D3 同一时刻仅一张 open 卡（多开哨兵）");
  // 退场保留回归（§9 同族）：Esc 后卡必须播完退场再卸载，而不是同步消失——退场期至少
  // 一帧能采到 data-phase="leaving"（instant 消失 = 挂载点截断了 spring）。
  const escAt = Date.now();
  await page.keyboard.press("Escape");
  const sawLeaving = await page
    .waitForFunction(
      () => !!document.querySelector(".lg-context-menu-card[data-phase='leaving']"),
      { timeout: 400 },
    )
    .then(() => true)
    .catch(() => false);
  ok(sawLeaving, `D3 退场保留：Esc 后退场 spring 播完（采到 leaving，${Date.now() - escAt}ms）`);
  await waitMenuGone(page);

  // D3b ChatRow 双卡哨兵（2026-12-15 UI 债批）：chat 会话行的 ⋯ 触发器包在 GlisseMenuCard
  // 的 `.lg-context-menu` area 内，行级 onContextMenu 同一时刻也收到冒泡——
  // useRowContextMenu.openAt 必须用 closest(".lg-context-menu") 守卫拦下「触发器自身右键 /
  // 长按」，否则锚定卡 + 坐标卡双开、onOpenChange 互相竞争（code-reviewer P2 修复的专用回归）。
  const CHAT_ROWS = [
    {
      id: "chat_probe_a",
      displayName: "探针会话 A",
      status: "idle",
      createdAt: new Date(Date.now() - 3600e3).toISOString(),
      updatedAt: new Date(Date.now() - 1800e3).toISOString(),
    },
    {
      id: "chat_probe_b",
      displayName: "探针会话 B",
      status: "idle",
      createdAt: new Date(Date.now() - 7200e3).toISOString(),
      updatedAt: new Date(Date.now() - 3000e3).toISOString(),
    },
  ];
  await page.route(/\/api\/chat-sessions$/, (r) => r.fulfill(json({ sessions: CHAT_ROWS })));
  await page.goto(`${WEB_ORIGIN}/projects?mode=chat`);
  // 定位必须 exact：行根 div[role=button] 的可访问名含子按钮 aria-label（contents 算法），
  // 模糊匹配会先命中行盒（205×44）→ 点击 = 点行导航（2026-12-15 实抓：pointerdown 落行根）。
  const chatMenuBtn = page.getByRole("button", { name: "对话操作", exact: true }).first();
  await chatMenuBtn.waitFor({ timeout: 15000 });
  ok((await chatMenuBtn.count()) >= 1, "D3b chat 模式会话行 ⋯ 在场");
  await chatMenuBtn.hover().catch(() => {});
  await chatMenuBtn.click();
  await waitMenuOpen(page);
  ok((await openCardCount(page)) === 1, "D3b ⋯ 锚定卡打开（1 张）");
  const chatBtnBox = await chatMenuBtn.boundingBox();
  if (chatBtnBox) {
    await page.evaluate(
      ({ x, y }) => {
        document.querySelector('button[aria-label="对话操作"]')?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x,
            clientY: y,
          }),
        );
      },
      {
        x: Math.round(chatBtnBox.x + chatBtnBox.width / 2),
        y: Math.round(chatBtnBox.y + chatBtnBox.height / 2),
      },
    );
    await page.waitForTimeout(450);
    ok((await openCardCount(page)) === 1, "D3b 触发器右键不开第二卡（closest 守卫）");
  } else {
    ok(false, "D3b ⋯ 触发器几何不可读");
  }
  await page.keyboard.press("Escape");
  await waitMenuGone(page);
  // 行体（非触发器区）右键 = 坐标模式正常路径：恰好一张、在指针处展开、整卡入视口。
  // 事件在页内构造 MouseEvent（Playwright dispatchEvent 对 contextmenu 不保证带
  // clientX/button——D3 同口径）。
  const chatTitle = page.locator("[data-list-row-title]").filter({ hasText: "探针会话 A" }).first();
  const titleBox = await chatTitle.boundingBox();
  if (titleBox) {
    const rx = Math.round(titleBox.x + 12);
    const ry = Math.round(titleBox.y + titleBox.height / 2);
    await page.evaluate(
      ({ x, y }) => {
        const el = [...document.querySelectorAll("[data-list-row-title]")].find((n) =>
          n.textContent.includes("探针会话 A"),
        );
        el?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x,
            clientY: y,
          }),
        );
      },
      { x: rx, y: ry },
    );
    await waitMenuOpen(page);
    const gc = await cardGeometry(page);
    ok(gc?.phase === "open", `D3b 行体右键开坐标卡（phase=${gc?.phase}）`);
    ok((await openCardCount(page)) === 1, "D3b 行体右键仅一张 open 卡");
    if (gc) {
      ok(
        Math.abs(gc.x - rx) <= 4 && Math.abs(gc.y - ry) <= 4,
        `D3b 卡在指针处展开（指针 ${rx},${ry}；卡 ${gc.x.toFixed(0)},${gc.y.toFixed(0)}）`,
      );
    }
  } else {
    ok(false, "D3b 行标题几何不可读");
  }
  await page.keyboard.press("Escape");
  await waitMenuGone(page);

  // D4 OptionMenu：composer 模型选择器（detail 路由，SelectorTrigger forwardRef 透传 §5）。
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}/agent-sessions/${AGENT.id}/claude`);
  await page.waitForTimeout(1500);
  // 卡片在场确认（有待提交输入时 composer 渲染）：明细页 composer textarea——读不到
  // 时 modelBtn 计数为 0 走 FAIL 分支（不伪造）。
  const modelBtn = page.getByRole("button", { name: "模型" }).first();
  const modelCount = await modelBtn.count();
  ok(modelCount >= 1, `D4 composer 模型触发器在场（${modelCount}）`);
  if (modelCount >= 1) {
    // P2-1 回归（design-reviewer 实测 175×26 重叠）：composer 底部选择器卡片必须上翻，
    // 底缘不越过触发器上沿。
    const btnRect = await modelBtn.boundingBox();
    await modelBtn.click();
    await waitMenuOpen(page);
    const opt = await page.evaluate(() => {
      const card = document.querySelector(".lg-context-menu-card[data-phase='open']");
      if (!card) return null;
      const cr = card.getBoundingClientRect();
      const items = [...card.querySelectorAll("[role='menuitem']")].map((i) => {
        const svg = i.querySelector("svg");
        const sr = svg?.getBoundingClientRect();
        return {
          text: i.textContent.trim(),
          checkW: sr ? sr.width : 0,
          checkH: sr ? sr.height : 0,
          svgs: i.querySelectorAll("svg").length,
          hasDescription: i.textContent.includes("claude-"),
        };
      });
      return { items, count: items.length, cardBottom: cr.bottom, cardTop: cr.top };
    });
    ok(opt?.count >= 2, `D4 OptionMenu 打开（${opt?.count} 项）`);
    // active 项 = 第一行含 sonnet/mapped…：at least one item mentions sonnet & has resolved desc
    const withDesc = opt?.items?.filter((i) => i.hasDescription).length ?? 0;
    ok(withDesc >= 1, `D4 副行（resolved 模型 ID）在场（${withDesc} 行含 claude-…）`);
    const checked = opt?.items?.filter((i) => i.svgs >= 1);
    ok((checked?.length ?? 0) >= 1, "D4 选中项前导 ✓ svg 在场");
    // P1-1 回归（design-reviewer 实测 0×0）：选中 ✓ svg 必须显式 17px（§15⑤）——断言
    // checkW 在 16–18，证 rect 而非仅存在性（§34 同型：class 断言对 0×0 盲）。
    const checkSizes = (opt?.items ?? []).filter((i) => i.svgs >= 1).map((i) => i.checkW);
    const checkOk = checkSizes.length > 0 && checkSizes.every((w) => w >= 16 && w <= 18);
    ok(checkOk, `D4 选中 ✓ svg 尺寸 ≈17px（${checkSizes.map((w) => w.toFixed(1)).join(",")}）`);
    // composer 在屏幕底部：卡片底缘应贴触发器上沿（上方翻转），不得盖住触发器。
    if (btnRect && opt) {
      ok(
        opt.cardBottom <= btnRect.y + 1,
        `D4 底部卡上翻不盖触发器（卡底 ${opt.cardBottom.toFixed(0)} ≤ 触发顶 ${btnRect.y.toFixed(0)}+1）`,
      );
      ok(opt.cardTop >= 0, `D4 卡片顶缘入视口（${opt.cardTop.toFixed(0)}）`);
    }
    ok((await openCardCount(page)) === 1, "D4 同一时刻仅一张 open 卡（多开哨兵）");
    await page.keyboard.press("Escape");
    await waitMenuGone(page);
  }

  await ctx.close();
}

async function mobile(browser) {
  console.log("M: 移动触屏长按 → 卡片非 sheet、行高 44");
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);
  await page.goto(`${WEB_ORIGIN}/files`);
  // 文件列表根：项目行
  await page.locator(".setrow").first().waitFor({ timeout: 15000 });
  const projRow = page.locator(".setrow").filter({ hasText: PROJECT }).first();
  await projRow.click();
  await page.waitForTimeout(600);
  const fileRow = page.locator(".setrow").filter({ hasText: "README.md" }).first();
  await fileRow.waitFor({ timeout: 10000 });
  const b = await fileRow.boundingBox();
  const cx = Math.round(b.x + b.width / 2);
  const cy = Math.round(b.y + b.height / 2);
  // 页内真实 PointerEvent 序列（touch）：pointerdown → 长按 600ms（>500 阈值）——
  // Playwright page.mouse 是 mouse 类型、不触发 useLongPressActions（pointerType==="touch" 守卫）。
  await page.evaluate(
    ({ x, y }) => {
      const row = [...document.querySelectorAll(".setrow")].find((el) =>
        el.textContent.includes("README.md"),
      );
      if (!row) return;
      const opts = {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        pointerType: "touch",
        isPrimary: true,
        pointerId: 42,
      };
      row.dispatchEvent(new PointerEvent("pointerdown", opts));
    },
    { x: cx, y: cy },
  );
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".setrow")].find((el) =>
      el.textContent.includes("README.md"),
    );
    row?.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        isPrimary: true,
        pointerId: 42,
      }),
    );
  });
  await waitMenuOpen(page);
  const g = await cardGeometry(page);
  ok(g?.phase === "open", `M1 长按开卡（phase=${g?.phase}）`);
  const sheetOpen = await page.evaluate(() => !!document.querySelector("dialog.lg-sheet[open]"));
  ok(!sheetOpen, "M1 是浮动卡片非 sheet（无 dialog.lg-sheet[open]）");
  const itemH = g?.items?.[0]?.h ?? 0;
  ok(itemH >= 42 && itemH <= 48, `M1 触屏行高 44 档（实测 ${itemH.toFixed(1)}）`);
  if (g) ok(g.inViewport, "M1 整卡入视口");

  // 点空白关
  await page.touchscreen.tap(30, 320).catch(() => page.mouse.click(30, 320));
  await waitMenuGone(page);
  const afterTap = await page.evaluate(
    () => !!document.querySelector(".lg-context-menu-card[data-phase='open']"),
  );
  ok(!afterTap, "M1 点空白关卡");
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await desktop(browser);
    await mobile(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n=== glisse-menu-card: ${passCount} pass / ${failCount} fail ===`);
  if (failCount > 0) process.exitCode = 1;
})();
