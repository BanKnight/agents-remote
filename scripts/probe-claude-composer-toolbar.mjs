// 探针：验证 claude composer 卡片内 Stop/Send 的 isEmpty 同步、send 点击不丢焦、selectors
// 留卡片内（H1/H2/H3/H4 的 React/DOM 部分）。iOS 软键盘行为 Playwright 模拟不了，归真机；
// 本探针只验桌面可复现的 DOM 行为。
//
// 密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
// 用法：node scripts/probe-claude-composer-toolbar.mjs
import { chromium } from "@playwright/test";
import { readAppPassword, readAppPasswordSource } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = process.env.PROBE_PROJECT ?? "test";
const fakeSessionId = "agent_probe-composer-toolbar";

async function setupMocks(page) {
  const session = {
    id: fakeSessionId,
    projectName,
    provider: "claude",
    displayName: "Probe Agent",
    status: "idle",
    permissionMode: "default",
    createdAt: new Date().toISOString(),
  };
  const detail = {
    session,
    availableModels: ["sonnet", "opus", "haiku"],
    availablePermissionModes: ["default", "bypassPermissions"],
  };
  await page.route(
    new RegExp(`/api/projects/${projectName}/agent-sessions/${fakeSessionId}$`),
    (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(detail) }),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [session] }),
    }),
  );
  await page.route(new RegExp("/api/overview$"), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectNames: [projectName],
        candidates: [
          {
            type: "agent",
            projectName,
            sessionId: fakeSessionId,
            displayName: "Probe Agent",
            status: "idle",
            provider: "claude",
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    }),
  );
  // WS 全 mock（无 connectToServer）：fake session 不存在于真实 server（upgrade → 404），
  // 7c2f975 起 composer disconnected 时禁用输入——与 e2e claude-windowing 同款：全 mock 使
  // socket open（→ connected → composer enabled），回 pong 防 half-open 自愈关连接。
  await page.routeWebSocket(/claude-stream/, (ws) => {
    ws.onMessage((data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* 非 JSON 帧忽略 */
      }
    });
  });
}

async function probe(browser, label, contextOptions) {
  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  await setupMocks(page);
  const sentFrames = [];
  page.on("websocket", (ws) => {
    ws.on("framesent", (f) => sentFrames.push(String(f.payload)));
  });

  const pw = await readAppPasswordSource(); // 只用 source 标记，不取 value 进日志
  await page.goto(`${WEB_ORIGIN}/`);
  await page.getByLabel("Password").fill(await readAppPassword());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.goto(`${WEB_ORIGIN}/projects/${projectName}/agent-sessions/${fakeSessionId}/claude`);

  const textarea = page.locator("[data-composer-float] textarea").first();
  await textarea.waitFor({ state: "visible", timeout: 15000 });

  const coarse = await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
  console.log(`[${label}] (pointer: coarse) = ${coarse}  (密码源: ${pw})`);

  await textarea.focus();
  await page.waitForTimeout(120);
  const boxBefore = await textarea.boundingBox();
  await textarea.fill("hi");
  await page.waitForTimeout(180);
  const boxAfter = await textarea.boundingBox();
  const jump = Math.abs((boxAfter?.y ?? 0) - (boxBefore?.y ?? 0));
  console.log(
    `[${label}] 输入"hi"前后 textarea Y 跳变 = ${jump.toFixed(1)}px (before=${boxBefore?.y.toFixed(1)} after=${boxAfter?.y.toFixed(1)})`,
  );

  const sendBtn = page.locator(
    '[data-composer-float] button[aria-label="Send"], [data-composer-float] button[aria-label="发送"]',
  );
  const sendCount = await sendBtn.count();
  console.log(`[${label}] focus+输入"hi"后 sendButton count = ${sendCount}`);

  // 卡片内底行 selectors 计数：selectors 恒留卡片内底行（不再移出到外部工具栏）。
  // 卡内 trigger = 附件＋ + 权限 + 模型 + 深度 = 4（2026-11-01 校准：cc8534d 曾重校准
  // 4→3，其后 effort/attach 演进回到 4；usage 无数据时 trigger 不渲染不计数）。
  // 卡片根 = `.composer-card`（容器查询标记，shell-primitives COMPOSER_CARD_CLASS）；
  // 旧 `div.rounded-xl` 定位器随圆角 token 重映射（rounded-xl → rounded-card）失效。
  const floatRoot = page.locator("[data-composer-float]");
  const cardBorder = floatRoot.locator(".composer-card").first();
  const cardSelectorCount = await cardBorder
    .locator("button[aria-haspopup]")
    .count()
    .catch(() => 0);
  const triggerLabels = await cardBorder
    .locator("button[aria-haspopup]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? "?"))
    .catch(() => []);
  console.log(
    `[${label}] 获焦后 卡片内 selector trigger 数 = ${cardSelectorCount}（4=留卡片内：${triggerLabels.join(" / ")}）`,
  );

  // .send2 几何在「输入态」测（send 可见时）；点 send 后输入清空 .send2 即 unmount，
  // v14 段（点击后）只能拿到 null。按钮两端统一（2026-10-14）后桌面输入态也有 .send2。
  // 2026-12 圆角 token 重映射后 .send2 圆角 = radius-pill（28×28 正圆，iOS 发送键形态）。
  const send2Box = await page
    .locator(".send2")
    .first()
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, radius: cs.borderRadius };
    })
    .catch(() => null);
  const send2Ok =
    send2Box === null ||
    (Math.abs(send2Box.w - 28) < 0.6 &&
      Math.abs(send2Box.h - 28) < 0.6 &&
      parseFloat(send2Box.radius) >= 14);
  console.log(
    `[${label}] send2 几何: ${send2Ok ? "PASS" : "FAIL"} (${send2Box ? `${send2Box.w.toFixed(0)}x${send2Box.h.toFixed(0)} r${send2Box.radius}` : "无 .send2（desktop idle 无 Stop/Send = 产品行为）"})`,
  );

  let focusedAfterClick = null;
  let sendCountAfterClick = null;
  let userFrameSent = null;
  if (sendCount > 0) {
    await sendBtn.first().click();
    await page.waitForTimeout(200);
    sendCountAfterClick = await sendBtn.count();
    focusedAfterClick = await page.evaluate(
      () => !!document.activeElement && document.activeElement.tagName === "TEXTAREA",
    );
    userFrameSent = sentFrames.some((f) => f.includes('"type":"user"'));
    console.log(
      `[${label}] 点send后: textarea保焦=${focusedAfterClick}  sendButton仍在=${sendCountAfterClick}  WS user帧已发=${userFrameSent}`,
    );
  }

  // ── v1.4 控制行形态断言（03a/04）：窄端 .iicn 彩图标 / 宽端 .ipill pill / anchored
  // 菜单原位上方 / .send2 28×28 r12。窄宽断言按 composer 卡宽分派（2026-11-01 CSS
  // 容器查询切换；单 pane 下卡宽随视口，desktop=展开 / mobile=收起两分支不变）。
  // count=4：附件＋ + 权限 + 模型 + 深度（usage 无数据时 trigger 不渲染）。
  const v14 = {};
  const permBtn = page.locator(
    'button[aria-label="权限模式"], button[aria-label="Permission mode"]',
  );
  const iicnCount = await page.locator(".iicn").count();
  const ipillCount = await page.locator(".ipill").count();
  const iicnVisible = await page
    .locator(".iicn")
    .first()
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      // 圆角跟 token 走（--radius-tile，2026-12 重映射后 12 → 10），不写死档位。
      const token = getComputedStyle(document.documentElement)
        .getPropertyValue("--radius-tile")
        .trim();
      return { display: cs.display, w: r.width, h: r.height, radius: cs.borderRadius, token };
    })
    .catch(() => null);
  const ipillDisplay = await page
    .locator(".ipill")
    .first()
    .evaluate((el) => getComputedStyle(el).display)
    .catch(() => null);
  const wide = await page.evaluate(() => window.innerWidth >= 1024);
  v14.wide = wide;
  v14.iicnCount = iicnCount;
  v14.ipillCount = ipillCount;
  v14.narrowFormOk =
    !wide &&
    iicnCount === 4 &&
    ipillDisplay === "none" &&
    !!iicnVisible &&
    Math.abs(iicnVisible.w - 28) < 0.6 &&
    Math.abs(iicnVisible.h - 28) < 0.6 &&
    Number.isFinite(parseFloat(iicnVisible.token)) &&
    Math.abs(parseFloat(iicnVisible.radius) - parseFloat(iicnVisible.token)) < 0.6;
  v14.wideFormOk =
    wide && ipillCount === 4 && ipillDisplay !== "none" && iicnVisible?.display === "none";
  console.log(
    `[${label}] v1.4 控制行: wide=${wide} iicn=${iicnCount}(${iicnVisible ? `${iicnVisible.w.toFixed(0)}x${iicnVisible.h.toFixed(0)} r${iicnVisible.radius}` : "n/a"}) ipill=${ipillCount}(${ipillDisplay})`,
  );

  // iicn 三色语义（perm 紫 / model 蓝 / eff 橙 tint；排除 .usage / .gear 非彩家族）
  if (!wide && iicnCount === 4) {
    const tints = await page.evaluate(() =>
      [...document.querySelectorAll(".iicn:not(.usage):not(.gear)")].map((el) => {
        const cs = getComputedStyle(el);
        return { color: cs.color, bg: cs.backgroundColor };
      }),
    );
    const distinct = new Set(tints.map((t) => `${t.color}|${t.bg}`));
    v14.iicnTints = distinct.size === 3;
    console.log(
      `[${label}] iicn 三色语义: distinct=${distinct.size} ${v14.iicnTints ? "PASS" : "FAIL"}`,
    );
  }

  // anchored 菜单：窄端点权限 iicn → 菜单弹在图标上方（03a 原位上方，不落底部 sheet）
  if (!wide && (await permBtn.count()) === 1) {
    await permBtn.first().click();
    const menu = page.locator('[role="menu"]').first();
    const menuShown = await menu.waitFor({ state: "visible", timeout: 4000 }).then(
      () => true,
      () => false,
    );
    if (menuShown) {
      // 菜单统一批（frontend-notes §54）：OptionMenu 基座 = glisse 浮动卡片，原 `.mh` 标题行
      // 退役（触发器自身显示当前值，信息不丢）；等入场 spring 落定再取几何。
      await page.waitForTimeout(450);
      const geo = await page.evaluate(() => {
        const trigger = document.querySelector(
          'button[aria-label="权限模式"], button[aria-label="Permission mode"]',
        );
        const icon = trigger?.querySelector(".iicn") ?? trigger;
        const content = [...document.querySelectorAll('[role="menu"]')].find(
          (el) => el.getBoundingClientRect().height > 0,
        );
        const tr = icon?.getBoundingClientRect();
        const cr = content?.getBoundingClientRect();
        return tr && cr
          ? {
              card: content.classList.contains("lg-context-menu-card"),
              menuTop: cr.top,
              menuBottom: cr.bottom,
              iconTop: tr.top,
              menuInViewport: cr.top >= 0 && cr.bottom <= innerHeight,
            }
          : null;
      });
      // glisse 贴底上翻语义：卡片底边对齐锚点（= 触发器底边），向上长出——卡体会覆盖
      // 触发器本体（ContextMenu 的锚点语义，同 iOS 弹出菜单覆盖按钮）。断言改锁
      // 「卡片是 glisse 卡片 + 整卡入视口 + 卡顶在图标顶之上（向上展开，不是向下掉出）」。
      v14.anchoredAbove = !!geo && geo.card && geo.menuTop < geo.iconTop && geo.menuInViewport;
      console.log(
        `[${label}] anchored 菜单在图标上方: ${v14.anchoredAbove ? "PASS" : "FAIL"} (menuTop=${geo?.menuTop?.toFixed(1)} menuBottom=${geo?.menuBottom?.toFixed(1)} iconTop=${geo?.iconTop?.toFixed(1)})`,
      );
      await page.keyboard.press("Escape");
      await page.waitForTimeout(120);
    } else {
      v14.anchoredAbove = false;
      console.log(`[${label}] anchored 菜单未出现: FAIL`);
    }
  }

  // .send2 几何已在输入态（send 点击前）测过（send2Ok）；此处只记录进 v14 结果。
  v14.send2Ok = send2Ok;

  await ctx.close();
  return {
    label,
    coarse,
    sendCount,
    cardSelectorCount,
    focusedAfterClick,
    sendCountAfterClick,
    userFrameSent,
    jump,
    v14,
  };
}

(async () => {
  const browser = await chromium.launch();
  try {
    const desktop = await probe(browser, "desktop", {});
    const mobile = await probe(browser, "mobile", {
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });

    console.log("\n=== 判定 ===");
    // H3: 桌面 coarse=false 且输入后有独立 Send（按钮两端统一 2026-10-14，宽度不再区分显隐）
    const h3 = desktop.coarse === false && desktop.sendCount === 1;
    console.log(
      `H3 桌面有输入时 Send 在（按钮两端统一）: ${h3 ? "PASS" : "FAIL"} (coarse=${desktop.coarse}, sendCount=${desktop.sendCount})`,
    );
    // H2: mobile coarse=true 且 focus+输入后卡片内 sendButton 渲染（hasInput && isCoarsePointer → showSend）
    const h2 = mobile.coarse === true && mobile.sendCount === 1;
    console.log(
      `H2 mobile hasInput 触发卡片内 Send: ${h2 ? "PASS" : "FAIL"} (coarse=${mobile.coarse}, sendCount=${mobile.sendCount})`,
    );
    // H1: 点 send 后 textarea 保焦（onMouseDown preventDefault 阻止焦点转移→键盘不收）+ sendButton
    // 消失（composer.send() → onNew → 清空输入 → isEmpty=true → hasInput=false → showSend=false）。
    const h1 = mobile.focusedAfterClick === true && mobile.sendCountAfterClick === 0;
    console.log(
      `H1 send点击不丢焦点+send触发清空: ${h1 ? "PASS" : "FAIL"} (保焦=${mobile.focusedAfterClick}, 点后sendCount=${mobile.sendCountAfterClick})`,
    );
    // H1b: 输入时发送按钮出现，textarea Y 位置不变（卡片底行恒渲染，高度稳定，不顶起底部锚定的 float）
    const h1b = mobile.jump < 1;
    console.log(
      `H1b 发送按钮出现不导致textarea跳变: ${h1b ? "PASS" : "FAIL"} (跳变=${mobile.jump.toFixed(1)}px)`,
    );
    // H4: selectors 恒留卡片内底行（不再移出到外部工具栏）——附件＋ + 权限 + 模型 + 深度
    // = 4 个 selector trigger 在卡片边框内（2026-11-01 校准：cc8534d 曾记 3，其后控件
    // 组合演进出 4；usage badge 无数据时 trigger 不渲染不计）。
    const h4 = mobile.cardSelectorCount === 4;
    console.log(
      `H4 selectors 留卡片内: ${h4 ? "PASS" : "FAIL"} (卡片内selector=${mobile.cardSelectorCount})`,
    );
    if (mobile.userFrameSent !== null) {
      console.log(
        `   (链路) onNew→sendToSocket→WS user帧: ${mobile.userFrameSent ? "PASS" : "未捕到（WS 可能未 open，不影响 H1 DOM 判定）"}`,
      );
    }

    // v1.4 控制行换代断言（03a/04）：窄端 iicn 彩图标（perm/model/eff 三色语义）+ anchored
    // 菜单原位上方；宽端 ipill pill 常驻；send2 28×28 r12。
    const v14n = mobile.v14;
    const v14d = desktop.v14;
    const h5 =
      v14n.narrowFormOk === true &&
      v14n.iicnTints === true &&
      v14n.anchoredAbove === true &&
      v14n.send2Ok === true;
    console.log(
      `H5 窄端 .iicn 形态+三色+anchored菜单+send2几何: ${h5 ? "PASS" : "FAIL"} (narrowFormOk=${v14n.narrowFormOk}, tints=${v14n.iicnTints}, anchored=${v14n.anchoredAbove}, send2=${v14n.send2Ok})`,
    );
    const h6 = v14d.wideFormOk === true && v14d.send2Ok === true;
    console.log(
      `H6 宽端 .ipill 形态+send2几何: ${h6 ? "PASS" : "FAIL"} (wideFormOk=${v14d.wideFormOk}, send2=${v14d.send2Ok})`,
    );
    if (!h5 || !h6) process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
