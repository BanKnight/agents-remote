#!/usr/bin/env bun
// probe-pages-anchor-row.mjs — pages 行交互探针（2026-11-09 预览层批；2026-11-10
// standalone gate 批重排：预览层只在移动安装的 PWA 打开——standalone + 触屏（
// isMobileStandaloneDisplay），非移动 PWA 平台（桌面浏览器/桌面 Chrome PWA）点行放行
// 原生 target=_blank 新标签跳出浏览器（2026-11-10 用户拍板「桌面端跳出浏览器更合适」）。
//
// 单测验不到的面：真浏览器内行点击行为链——
//  普通浏览器段：行根是真链接（href/target/rel 正确）、左键点行 = 原生新标签（popup，
//    预览层不出现）、FAB「添加根」开 PagesRootDialog（pages tab 的 ＋）、行内操作按钮
//    点击不触发导航（actions 容器 preventDefault 防线）。
//  移动 PWA 段（mock navigator.standalone + 触屏能力 matchMedia）：点行开 app 内预览层
//    （iframe src 正确、不导航、不开新页）、chrome 流内行 + 舞台铺满不裁剪（缩放 =
//    视觉视口模型：布局盒恒 100%、落档保留锚点 pan 且舞台完整覆盖——不跳回左上角）、
//    底栏两端分置（左随历史 / 右分享+刷新）、
//    地址栏点击编辑 → 导航 404 自然呈现 + 顶栏跟随、iframe 内点站内链接地址跟随、刷新
//    原地重载当前 entry 且保留历史栈（后退钮仍在）、关闭后重开回入口页、Ctrl+click 交
//    浏览器原生开新页。
//  桌面 PWA 段（mock navigator.standalone、无触屏 mock）：点行放行原生新标签跳出浏览器，
//    预览层不出现——桌面 Chrome/Edge PWA 的 Chromium _blank 能正常开新标签。
// 跑法：bun scripts/probe-pages-anchor-row.mjs（dev api 43011 + web 43012 在跑）。
// 注意：右栏各 tab 面板 DOM 常驻 + hidden 切换，凡「查面板内元素」的断言必须限定在
// 具体面板容器内或按可见性过滤，否则会命中隐藏面板的残留 DOM；预览层关闭钮 aria-label
// =「关闭」（session.close）是全 app 通用文案，必须限定 [data-pages-preview] 作用域。
// 密码自读不打印。
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = "http://127.0.0.1:43012";
const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator("input[type='password']").fill(await readAppPassword());
  await page.locator("button[type='submit']").click();
  await page.waitForTimeout(600);
  await page.goto(`${WEB_ORIGIN}/projects/agents-remote?v=2`);
  await page.waitForSelector("nav.side", { timeout: 15000 });

  const aside = page.locator("main > div > aside").nth(1);
  await aside.getByRole("tab", { name: "页面" }).click();
  await page
    .waitForFunction(
      () => {
        const a = document.querySelectorAll("main > div > aside")[1];
        return a?.querySelector('[aria-label="页面静态根"] a') != null;
      },
      { timeout: 8000 },
    )
    .catch(() => {});

  // 1) 行根是真 <a>：href/target/rel 正确。
  const anchor = await page.evaluate(() => {
    const a = document.querySelectorAll("main > div > aside")[1];
    const el = a?.querySelector('[aria-label="页面静态根"] a');
    if (!(el instanceof HTMLAnchorElement)) return null;
    return {
      href: el.getAttribute("href"),
      target: el.getAttribute("target"),
      rel: el.getAttribute("rel"),
      cls: el.className,
    };
  });
  record(
    "row root is <a target=_blank rel=noopener>",
    anchor != null &&
      anchor.href === "/p/agents-remote/" &&
      anchor.target === "_blank" &&
      (anchor.rel ?? "").includes("noopener"),
    JSON.stringify(anchor),
  );

  // 2) 左键点击行（普通浏览器 = 非 standalone）→ 放行原生 target=_blank 新标签；
  //    预览层不出现、页面自身不导航（2026-11-10 用户拍板「其他平台跳转浏览器打开」）。
  //    race 5s 兜底（同 2e）：gate 回归成 preventDefault 时 popup 永不开 → 记 FAIL
  //    而非裸 TimeoutError 死亡（诊断质量）。
  const before = context.pages().length;
  const rowPopupPromise = context.waitForEvent("page");
  await page.locator('[aria-label="页面静态根"] a').first().click();
  const rowPopup = await Promise.race([
    rowPopupPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  if (rowPopup) await rowPopup.waitForLoadState();
  await page.waitForTimeout(400); // 预览层若有也应挂出（exit 桥 300ms 量级，宽限观察）
  const previewAfterRow = await page.evaluate(
    () => document.querySelector("[data-pages-preview]") != null,
  );
  record(
    "row click opens native new tab without preview",
    rowPopup != null &&
      rowPopup.url().includes("/p/agents-remote/") &&
      !previewAfterRow &&
      page.url().includes("/projects/agents-remote") &&
      context.pages().length === before + 1,
    `popup=${rowPopup ? rowPopup.url() : "none"} preview=${previewAfterRow} pages=${context.pages().length}`,
  );
  if (rowPopup) await rowPopup.close();

  // 2b) FAB「添加根」（pages tab 的 ＋，2026-11-10 FAB 扩展批）→ PagesRootDialog 在场。
  await page.locator('[data-desktop-inspector] button[aria-label="添加根"]').click();
  await page.waitForSelector('[role="dialog"]', { timeout: 8000 });
  const fabDialogOpen = await page.evaluate(
    () => document.querySelectorAll('[role="dialog"]').length >= 1,
  );
  record("panel FAB opens add-root dialog", fabDialogOpen);
  await page.keyboard.press("Escape");
  await page.waitForSelector('[role="dialog"]', { state: "detached", timeout: 8000 });

  // 2z) 复制链接按钮（首位 action）：写剪贴板的是「当前 origin + 相对 serve 路径」的
  //     绝对 URL（AI 需要公网域名时的取用通道）；点击后 aria-label 切「已复制」防误触
  //     反馈，且不触发导航/预览。按 aria-label 定位（行内三个按钮，禁位置猜测）。
  const row = page.locator('[aria-label="页面静态根"] a').first();
  await row.hover();
  const copyButton = row.getByRole("button", { name: "复制链接" });
  await copyButton.click();
  // 反馈是 clipboard promise 落地后才置位（写失败不冒充已复制）——等标签翻转而非取快照。
  const copiedFlipped = await row
    .getByRole("button", { name: "已复制" })
    .waitFor({ state: "visible", timeout: 6000 })
    .then(() => true)
    .catch(() => false);
  const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
  record(
    "copy button writes absolute page URL and flips label",
    clipboardText === `${WEB_ORIGIN}/p/agents-remote/` && copiedFlipped,
    `clipboard=${clipboardText} copiedLabel=${copiedFlipped}`,
  );
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="页面静态根"] a button[aria-label="复制链接"]') != null,
    { timeout: 6000 },
  );

  // 3) 行内编辑按钮点击 → 不导航、dialog 在场（actions preventDefault 防线）。
  await row.getByRole("button", { name: "编辑" }).click();
  await page.waitForTimeout(400);
  const dialogOpen = await page.evaluate(() => document.querySelector("[role='dialog']") != null);
  const stillOnProject = page.url().includes("/projects/agents-remote");
  record(
    "row action button edits without navigating",
    dialogOpen && stillOnProject,
    `dialog=${dialogOpen} url=${page.url()}`,
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[role="dialog"]', { state: "detached", timeout: 8000 });

  // ── 移动 PWA 段：mock navigator.standalone + 触屏**能力**（平板/iPhone PWA 语义——
  //    gate = isMobileStandaloneDisplay = standalone + (any-pointer: coarse | maxTouchPoints)
  //    按设备而非 primary pointer，2026-12-17 用户拍板「平板也是宽屏，但应走移动端预览」）。
  //    mock **只**打开 `(any-pointer: coarse)`、hover/pointer 主指针保持桌面值——这正是
  //    「iPad 接键盘/触控板后 primary pointer 变 fine」的场景，视口又是 1440 宽屏：能开
  //    预览层即证明 gate 走的是能力轴不是主指针/宽度轴。addInitScript 对后续导航生效；
  //    matchMedia mock 用 defineProperty 覆盖 MediaQueryList.matches（getter 不可直接赋值）。
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
    const orig = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      const mql = orig(query);
      if (query === "(any-pointer: coarse)") {
        Object.defineProperty(mql, "matches", { value: true, configurable: true });
      }
      return mql;
    };
  });
  await page.goto(`${WEB_ORIGIN}/projects/agents-remote?v=3`);
  await page.waitForSelector("nav.side", { timeout: 15000 });
  await page.locator("main > div > aside").nth(1).getByRole("tab", { name: "页面" }).click();
  await page.locator('[aria-label="页面静态根"] a').first().waitFor({ timeout: 8000 });

  // 2c) 点行 → 预览层在位（iframe src 正确、不导航、不开新页）。
  const beforeStandalone = context.pages().length;
  await page.locator('[aria-label="页面静态根"] a').first().click();
  const frame = page.locator("[data-pages-preview] iframe");
  await frame.waitFor({ timeout: 8000 });
  const frameSrc = await frame.getAttribute("src");
  const topbarUrl = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? "",
  );
  const origUrl = page.url();
  record(
    "standalone row click opens in-place preview layer",
    frameSrc === "/p/agents-remote/" &&
      topbarUrl.startsWith(`${WEB_ORIGIN}/p/agents-remote`) &&
      origUrl.includes("/projects/agents-remote") &&
      context.pages().length === beforeStandalone,
    `src=${frameSrc} topbar=${topbarUrl} url=${origUrl} pages=${context.pages().length}`,
  );

  // 2c2) 应用内浏览器 sheet 几何（2026-12-14 重做；2026-12-16 三 bug 修后：chrome 改流内行、
  //      底栏两端分置）。全部 DOM 几何硬数据（禁截图，design_spec §7.12）。
  //      glisse sheet 用 rAF 弹簧升起（无 CSS animation 可等），先轮询面板 y 连续两次
  //      稳定再取几何——否则读到半途位移（frontend-notes §18 同族）。
  await page.evaluate(() => {
    delete window.__arSheetY;
  });
  await page.waitForFunction(
    () => {
      const panel = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
      if (!panel) return false;
      const y = Math.round(panel.getBoundingClientRect().y);
      // 落位目标 = top 覆写值 36px（Chromium 无 safe-area）；要求**弹簧已真正归位**：
      // y 附近 + 面板自身 transform 是单位阵。只看 y 稳定会踩弹簧尾段——尾巴还剩 ~2px
      // 时相邻采样相等（frontend-notes §18/§25 同族），舞台底/底栏会整体偏 2px。
      const t = getComputedStyle(panel).transform;
      const placed = t === "none" || t === "matrix(1, 0, 0, 1, 0, 0)";
      const stable = window.__arSheetY === y && y >= 30 && y <= 44 && placed;
      window.__arSheetY = y;
      return stable;
    },
    { polling: 150, timeout: 5000 },
  );
  const chrome = await page.evaluate(() => {
    const panel = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
    const root = document.querySelector("[data-pages-preview]");
    const stage = document.querySelector("[data-pages-preview-stage]");
    const frame = stage?.querySelector("iframe");
    const closeBtn = root?.querySelector("button[aria-label='关闭']");
    const addressBtn = root?.querySelector("button[title^='http']");
    const reloadBtn = root?.querySelector("button[aria-label='刷新']");
    // 底栏两端分置：刷新钮所在组 = 右组（分享 + 刷新），其父 = 底部两端容器。
    const group = reloadBtn?.parentElement ?? null;
    const toolbar = group?.parentElement ?? null;
    // chrome 行 = 关闭钮所在行（流内行，舞台在其下）。
    const chromeRow = closeBtn?.parentElement ?? null;
    const rect = (el) => (el ? el.getBoundingClientRect() : null);
    const round = (r) =>
      r
        ? {
            x: Math.round(r.x),
            y: Math.round(r.y),
            w: Math.round(r.width),
            h: Math.round(r.height),
            bottom: Math.round(r.bottom),
          }
        : null;
    const glassStyle = (el) => (el ? getComputedStyle(el.querySelector(".lg-glass") ?? el) : null);
    const closeGlassEl = closeBtn?.querySelector(".lg-glass") ?? null;
    const addressGlassEl = addressBtn?.parentElement ?? null;
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      panel: round(rect(panel)),
      panelRadius: panel ? getComputedStyle(panel).borderTopLeftRadius : "",
      // 材质（2026-12-14 真机反馈①②）：面板关 backdrop-filter、**且背景不透明**
      // （2026-12-17 反馈①「预览层顶部不需要透明」——glisse --lg-surface 自带 0.86
      // alpha，顶部 chrome 区会透出下方工作台）；chrome/工具条平铺实底。
      panelBackdrop: panel ? getComputedStyle(panel).backdropFilter : "",
      panelBg: panel ? getComputedStyle(panel).backgroundColor : "",
      closeGlassBg: closeGlassEl ? getComputedStyle(closeGlassEl).backgroundColor : "",
      closeGlassBackdrop: closeGlassEl ? getComputedStyle(closeGlassEl).backdropFilter : "",
      addressGlassBg: addressGlassEl ? getComputedStyle(addressGlassEl).backgroundColor : "",
      groupGlassBg: glassStyle(group) ? glassStyle(group).backgroundColor : "",
      menuTriggerBg: glassStyle(root?.querySelector("button[aria-label='更多操作']"))
        ? glassStyle(root?.querySelector("button[aria-label='更多操作']")).backgroundColor
        : "",
      stage: round(rect(stage)),
      stageBottom: stage ? Math.round(stage.getBoundingClientRect().bottom) : null,
      chromeRow: round(rect(chromeRow)),
      frame: round(rect(frame)),
      close: round(rect(closeBtn)),
      closeGlass: round(rect(closeBtn?.querySelector(".lg-glass"))),
      menu: (() => {
        const el = root?.querySelector("button[aria-label='更多操作']");
        const r = el?.getBoundingClientRect();
        return r
          ? {
              w: Math.round(r.width),
              h: Math.round(r.height),
              radius: getComputedStyle(el).borderTopLeftRadius,
            }
          : null;
      })(),
      address: round(rect(addressBtn)),
      group: round(rect(group)),
      toolbar: round(rect(toolbar)),
      buttons: group
        ? [...group.querySelectorAll("button")].map((b) => {
            const r = b.getBoundingClientRect();
            return { w: Math.round(r.width), h: Math.round(r.height) };
          })
        : [],
      backCount: root ? root.querySelectorAll("button[aria-label='后退']").length : 0,
      forwardCount: root ? root.querySelectorAll("button[aria-label='前进']").length : 0,
    };
  });
  record(
    "preview sheet is edge-to-edge full-width panel",
    chrome.panel != null &&
      chrome.panel.w === chrome.vw &&
      chrome.panel.y >= 35 &&
      chrome.panelRadius === "28px" &&
      Math.abs(chrome.stageBottom - chrome.vh) <= 1,
    JSON.stringify({
      panel: chrome.panel,
      vw: chrome.vw,
      vh: chrome.vh,
      radius: chrome.panelRadius,
      stageBottom: chrome.stageBottom,
    }),
  );
  // 顶栏遮挡回归锁（2026-12-16 真机「顶部是内容区无法滚入的」）：chrome 是流内行，
  // 舞台（iframe 顶）必须从 chrome 行下沿开始——覆层方案下 frame 顶会小于 chrome 底。
  record(
    "stage starts below the chrome row (page top is not occluded)",
    chrome.chromeRow != null &&
      chrome.stage != null &&
      chrome.stage.y >= chrome.chromeRow.bottom &&
      chrome.frame != null &&
      chrome.frame.y >= chrome.chromeRow.bottom,
    JSON.stringify({ chromeRow: chrome.chromeRow, stage: chrome.stage, frame: chrome.frame }),
  );
  record(
    "corner chrome: 44 hit-area close / 40px circle / 40px address capsule",
    chrome.close?.w >= 44 &&
      chrome.close?.h >= 44 &&
      chrome.closeGlass?.w === 40 &&
      chrome.closeGlass?.h === 40 &&
      chrome.address?.h === 40 &&
      chrome.address?.w > 120,
    JSON.stringify({ close: chrome.close, closeGlass: chrome.closeGlass, address: chrome.address }),
  );
  record(
    "corner ⋯ menu is a 40px circle",
    chrome.menu?.w === 40 && chrome.menu?.h === 40 && chrome.menu?.radius === "20px",
    JSON.stringify(chrome.menu),
  );
  // 底栏形态（2026-12-16 用户拍板，Safari 形态）：右组 = 分享 + 刷新（2×40，底距 21）；
  // 左组随历史出现——无历史（入口页首次打开）时后退/前进都不渲染。
  record(
    "bottom bar: right group share + reload (2 × 40px) floated 21px",
    chrome.buttons.length === 2 &&
      chrome.buttons.every((b) => b.w === 40 && b.h === 40) &&
      chrome.group != null &&
      Math.abs(chrome.vh - chrome.group.bottom - 21) <= 1,
    JSON.stringify({ buttons: chrome.buttons, groupBottom: chrome.group?.bottom, vh: chrome.vh }),
  );
  record(
    "bottom bar: back/forward hidden with no history",
    chrome.backCount === 0 && chrome.forwardCount === 0,
    JSON.stringify({ back: chrome.backCount, forward: chrome.forwardCount }),
  );
  // 2c2b) 材质（2026-12-14 真机反馈①②）：面板不跑 backdrop blur（入场弹簧卡顿），
  //      chrome / 工具条是平铺实底（不透明），不靠半透明玻璃叠在任意页面底色上。
  const isOpaque = (color) => {
    const m = /^rgba?\(([^)]+)\)$/.exec(color ?? "");
    if (!m) return false;
    const parts = m[1].split(/[,/]/).map((part) => part.trim());
    return parts.length >= 3 && (parts[3] == null || Number(parts[3]) === 1);
  };
  record(
    "panel glass disabled + chrome/toolbar are flat opaque fills",
    chrome.panelBackdrop === "none" &&
      isOpaque(chrome.panelBg) &&
      chrome.closeGlassBackdrop === "none" &&
      isOpaque(chrome.closeGlassBg) &&
      isOpaque(chrome.addressGlassBg) &&
      isOpaque(chrome.groupGlassBg),
    JSON.stringify({
      panelBackdrop: chrome.panelBackdrop,
      panelBg: chrome.panelBg,
      closeBg: chrome.closeGlassBg,
      closeBackdrop: chrome.closeGlassBackdrop,
      addressBg: chrome.addressGlassBg,
      groupBg: chrome.groupGlassBg,
    }),
  );
  // 胶囊统一材质（2026-12-17 反馈④「四角按钮不像苹果胶囊了」）：chrome 圆形与胶囊
  // 全部吃 `--fill-capsule` token（浅 #E9E9EB / 深 #2C2C2E）——深色档 panel 底
  // = #1C1C1E 时须比它亮一档才看得见（旧值直接复用 fill-search，深色同值 → 融进面板）。
  // 胶囊形状 = rounded-full（computed 是超大 px 值，按 ≥ 半高判圆形，Chromium 序列化量级
  // 因版本而异不再写死）。
  const fillCapsule = "rgb(233, 233, 235)";
  const closeRadius = await page.evaluate(
    () =>
      getComputedStyle(
        document.querySelector("[data-pages-preview] button[aria-label='关闭'] .lg-glass"),
      ).borderTopLeftRadius,
  );
  const closeRadiusPill = Number.parseFloat(closeRadius) >= 20;
  record(
    "capsule chrome uses fill-capsule token with pill radius",
    chrome.closeGlassBg === fillCapsule &&
      chrome.addressGlassBg === fillCapsule &&
      chrome.groupGlassBg === fillCapsule &&
      chrome.menuTriggerBg === fillCapsule &&
      closeRadiusPill,
    JSON.stringify({
      fillCapsule,
      closeRadius,
      bg: chrome.closeGlassBg,
      menuTriggerBg: chrome.menuTriggerBg,
    }),
  );

  // 2c3) 缩放：⋯ 菜单「放大」按档步进 → 捏合（同源子文档内合成双指 pointer 序列）→
  //      菜单「实际大小」复位并验 disabled 态。几何 = **布局盒恒 100%×100%（视觉视口
  //      模型：不重排）** + 独立属性 `translate: λpx λpx` / `scale: z`（origin 0 0；
  //      §19：独立属性要按名字读/进 transition，`transform` 简写对它们零作用）。
  //      落档保留锚点 pan（不再归零——旧重排模型横向无解，2026-12-17 第四轮真机否证）；
  //      **视觉盒必须完整覆盖舞台**（zoom ≥ 1；被 overflow 裁掉 = 真机「缩小后内容被
  //      裁剪」回归）。布局宽用 offsetWidth 量（getBoundingClientRect 含 transform）。
  const readZoom = () =>
    page.evaluate(() => {
      const f = document.querySelector("[data-pages-preview] iframe");
      const stage = document.querySelector("[data-pages-preview-stage]");
      // CSSOM 会把 `translate: 0px 0px` 序列化成 `0px`（第二项默认 0 可省），所以按
      // token 解析，缺省 y 记 0。
      const tokens = (f?.style.translate ?? "").split(/\s+/).filter(Boolean);
      const r = stage?.getBoundingClientRect();
      const fr = f?.getBoundingClientRect();
      const near = (a, b) => Math.abs(a - b) <= 1;
      return {
        layoutW: f?.offsetWidth ?? 0,
        layoutH: f?.offsetHeight ?? 0,
        translate: f?.style.translate ?? "",
        scaleRaw: f?.style.scale ?? "",
        panX: tokens.length > 0 ? Number.parseFloat(tokens[0]) : null,
        panY: tokens.length > 1 ? Number.parseFloat(tokens[1]) : tokens.length === 1 ? 0 : null,
        zoom: f?.style.scale ? Number(f.style.scale) : null,
        stageW: r?.width ?? 0,
        stageH: r?.height ?? 0,
        // 视觉盒完整覆盖舞台（zoom ≥ 1 时内容不裁剪的必要条件）。
        covers:
          r != null &&
          fr != null &&
          fr.left <= r.left + 0.5 &&
          fr.top <= r.top + 0.5 &&
          fr.right >= r.right - 0.5 &&
          fr.bottom >= r.bottom - 0.5,
        // 视觉盒与舞台重合（identity 态 / 复位后的铺满判据）。
        matchesStage:
          r != null &&
          fr != null &&
          near(fr.left, r.left) &&
          near(fr.top, r.top) &&
          near(fr.right, r.right) &&
          near(fr.bottom, r.bottom),
      };
    });
  const openMoreMenu = async () => {
    await page.locator("[data-pages-preview] button[aria-label='更多操作']").click();
    await page.waitForFunction(() => document.querySelector(".lg-menu-card") != null, {
      timeout: 3000,
    });
  };
  const clickMenuItem = async (label) => {
    await page.locator(".lg-menu-card .lg-menu-item", { hasText: label }).click();
  };
  // 记下当前舞台中心处的子文档元素——按钮步进是「围绕视口中心缩放」，放大后同一元素
  // 必须仍在舞台中心（2026-12-17 第二轮同源修复的按钮侧回归锁）。
  await page.evaluate(() => {
    const f = document.querySelector("[data-pages-preview] iframe");
    const doc = f.contentDocument;
    window.__centerAnchorEl = doc?.elementFromPoint(f.clientWidth / 2, f.clientHeight / 2) ?? null;
  });
  await openMoreMenu();
  await clickMenuItem("放大");
  await page.waitForTimeout(300);
  const stepped = await readZoom();
  // 锚点 = 舞台中心：identity 下 client 中心 = 舞台中心，pan = 中心 − 1.25 × 中心。
  const stepExpectX = (-(stepped.zoom - 1) * stepped.stageW) / 2;
  const stepExpectY = (-(stepped.zoom - 1) * stepped.stageH) / 2;
  record(
    "zoom-in steps to 1.25 keeping layout box full-stage and the stage covered",
    stepped.zoom === 1.25 &&
      stepped.layoutW === Math.round(stepped.stageW) &&
      stepped.layoutH === Math.round(stepped.stageH) &&
      Math.abs((stepped.panX ?? NaN) - stepExpectX) <= 1 &&
      Math.abs((stepped.panY ?? NaN) - stepExpectY) <= 1 &&
      stepped.covers,
    JSON.stringify({ stepped, stepExpectX, stepExpectY }),
  );
  const stepCenter = await page.evaluate(() => {
    const f = document.querySelector("[data-pages-preview] iframe");
    const tokens = (f.style.translate ?? "").split(/\s+/).filter(Boolean);
    const zoom = Number(f.style.scale);
    const panX = tokens.length > 0 ? Number.parseFloat(tokens[0]) : 0;
    const panY = tokens.length > 1 ? Number.parseFloat(tokens[1]) : 0;
    const doc = f.contentDocument;
    const x = (f.clientWidth / 2 - panX) / zoom;
    const y = (f.clientHeight / 2 - panY) / zoom;
    const hit = doc?.elementFromPoint(x, y) ?? null;
    const el = window.__centerAnchorEl;
    return {
      hitIsAnchor:
        hit != null && el != null && (hit === el || el.contains(hit) || hit.contains(el)),
      scrollTop: (doc?.scrollingElement ?? doc?.documentElement)?.scrollTop ?? 0,
    };
  });
  record(
    "menu zoom-in keeps the viewport-center content in place (no snap to top-left)",
    stepCenter.hitIsAnchor,
    `hitIsAnchor=${stepCenter.hitIsAnchor} scrollTop=${stepCenter.scrollTop}`,
  );

  // 捏合：按**物理手指**跨帧模拟（真机等价）——手指固定在舞台视觉坐标上，每一帧把
  // 物理点按**当前已应用视图**换算回子文档 client 坐标再派发。子文档坐标随缩放收缩
  // （同一物理点 = child × zoom），因此捏合实现必须用视觉间距比，用原生 child 间距比
  // 会把 zoom 拉回起点（真机「内容忽大忽小」的回归锁，2026-12-14 第二轮）。
  // 视觉视口模型下布局盒全程恒等舞台（不重排），手势与落档都只写 translate/scale。
  await page.evaluate(() => {
    const doc = document.querySelector("[data-pages-preview] iframe")?.contentDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return;
    const view = () => {
      const f = document.querySelector("[data-pages-preview] iframe");
      const stage = document.querySelector("[data-pages-preview-stage]");
      const tokens = (f.style.translate ?? "").split(/\s+/).filter(Boolean);
      const r = stage.getBoundingClientRect();
      return {
        zoom: Number(f.style.scale),
        panX: Number.parseFloat(tokens[0]),
        panY: tokens.length > 1 ? Number.parseFloat(tokens[1]) : 0,
        r,
      };
    };
    window.__pinch = (type, id, px, py) => {
      const v = view();
      const x = (px - v.r.left - v.panX) / v.zoom;
      const y = (py - v.r.top - v.panY) / v.zoom;
      doc.body.dispatchEvent(
        new win.PointerEvent(type, {
          bubbles: true,
          pointerId: id,
          pointerType: "touch",
          isPrimary: id === 1,
          clientX: x,
          clientY: y,
        }),
      );
    };
  });
  const stageBox = await page.locator("[data-pages-preview-stage]").boundingBox();
  const cx = stageBox.x + stageBox.width / 2;
  const cy = stageBox.y + stageBox.height / 2;
  // 起始两指：中心左右各 100（物理间距 200，视觉中点 = 舞台中心）。
  await page.evaluate(
    ({ x1, y1, x2, y2 }) => {
      window.__pinch("pointerdown", 1, x1, y1);
      window.__pinch("pointerdown", 2, x2, y2);
    },
    { x1: cx - 100, y1: cy, x2: cx + 100, y2: cy },
  );
  await page.waitForTimeout(80);
  // 第二指外移到中心右 300 → 物理间距 400 = 2× → zoom 应由 1.25 变 2.5。
  await page.evaluate(({ x, y }) => window.__pinch("pointermove", 2, x, y), { x: cx + 300, y: cy });
  await page.waitForTimeout(80); // 等 rAF flush 落 DOM
  const midGesture = await readZoom();
  // 锚点 = 手势开始时两指中点处的 client 坐标：起始态 zoom 1.25 + 上一步落档 pan，
  // 舞台中心映射回 client = (舞台中心 − pan)/zoom（= 720/401，视觉上正是舞台中心）。
  // zoom 2.5 时该点钉在当前手指中点（物理中点右移 100 到 820）。pan = 中点视觉 − 2.5 × 锚点。
  const startZoom = stepped.zoom;
  const anchorX = (midGesture.stageW / 2 - stepped.panX) / startZoom;
  const anchorY = (midGesture.stageH / 2 - stepped.panY) / startZoom;
  const gesturePanX = midGesture.stageW / 2 + 100 - 2.5 * anchorX;
  const gesturePanY = midGesture.stageH / 2 - 2.5 * anchorY;
  record(
    "pinch-zoom applies visual-distance ratio (1.25 → 2.5) with a fixed layout box",
    midGesture.zoom === 2.5 &&
      midGesture.layoutW === Math.round(midGesture.stageW) && // 布局盒恒等舞台 = 不重排
      Math.abs((midGesture.panX ?? NaN) - gesturePanX) <= 1 &&
      Math.abs((midGesture.panY ?? NaN) - gesturePanY) <= 1 &&
      midGesture.covers,
    JSON.stringify({ midGesture, gesturePanX, gesturePanY }),
  );
  // 停住：同一物理点再报一次 move——child 间距已随 zoom 收缩，若按 child 间距比
  // 计算 zoom 会回落到 1.25（旧 bug）；正确实现应保持 2.5。
  await page.evaluate(({ x, y }) => window.__pinch("pointermove", 2, x, y), { x: cx + 300, y: cy });
  await page.waitForTimeout(80);
  const held = await readZoom();
  record(
    "pinch holds steady while fingers rest (no zoom oscillation)",
    held.zoom === 2.5 && held.layoutW === Math.round(held.stageW) && held.covers,
    JSON.stringify(held),
  );
  // 松手前记下**手指中点下的元素**（物理中点 = cx+100：两指 cx-100 / cx+300）——落档后
  // 同一元素必须仍在同一视觉点（2026-12-17 第三轮真机「靠近中心缩放，松手跳到左上角」
  // 的回归锁：落档吸附档位必须按同一锚点重算 pan，不归零、不碰子文档滚动）。
  await page.evaluate(
    ({ px, py }) => {
      const f = document.querySelector("[data-pages-preview] iframe");
      const stage = document.querySelector("[data-pages-preview-stage]");
      const r = stage.getBoundingClientRect();
      const tokens = (f.style.translate ?? "").split(/\s+/).filter(Boolean);
      const zoom = Number(f.style.scale);
      const panX = tokens.length > 0 ? Number.parseFloat(tokens[0]) : 0;
      const panY = tokens.length > 1 ? Number.parseFloat(tokens[1]) : 0;
      const doc = f.contentDocument;
      const x = (px - r.left - panX) / zoom;
      const y = (py - r.top - panY) / zoom;
      window.__releaseAnchorEl = doc.elementFromPoint(x, y) ?? null;
    },
    { px: cx + 100, py: cy },
  );
  // 松手：手势 zoom 恰为 2.5（档位原值）→ 落档吸附是恒等变换，pan 原样保留。
  await page.evaluate(
    ({ x1, y1, x2, y2 }) => {
      window.__pinch("pointerup", 1, x1, y1);
      window.__pinch("pointerup", 2, x2, y2);
    },
    { x1: cx - 100, y1: cy, x2: cx + 300, y2: cy },
  );
  // 吸附过渡窗（120ms）+ 余量后再量终态 + 锚点是否仍在松手点。
  await page.waitForTimeout(350);
  const pinched = await readZoom();
  record(
    "pinch release keeps the anchored pan at 2.5 (stage stays covered, no crop)",
    pinched.zoom === 2.5 &&
      pinched.layoutW === Math.round(pinched.stageW) &&
      Math.abs((pinched.panX ?? NaN) - gesturePanX) <= 1 &&
      Math.abs((pinched.panY ?? NaN) - gesturePanY) <= 1 &&
      pinched.covers,
    JSON.stringify({ pinched, gesturePanX, gesturePanY }),
  );
  const anchorCheck = await page.evaluate(
    ({ px, py }) => {
      const f = document.querySelector("[data-pages-preview] iframe");
      const stage = document.querySelector("[data-pages-preview-stage]");
      const r = stage.getBoundingClientRect();
      const tokens = (f.style.translate ?? "").split(/\s+/).filter(Boolean);
      const zoom = Number(f.style.scale);
      const panX = tokens.length > 0 ? Number.parseFloat(tokens[0]) : 0;
      const panY = tokens.length > 1 ? Number.parseFloat(tokens[1]) : 0;
      const doc = f.contentDocument;
      const el = window.__releaseAnchorEl;
      const x = (px - r.left - panX) / zoom;
      const y = (py - r.top - panY) / zoom;
      const hit = doc.elementFromPoint(x, y);
      const scroller = doc.scrollingElement ?? doc.documentElement;
      return {
        hitIsAnchor:
          hit != null && el != null && (hit === el || el.contains(hit) || hit.contains(el)),
        scrollTop: scroller?.scrollTop ?? 0,
        scrollLeft: scroller?.scrollLeft ?? 0,
      };
    },
    { px: cx + 100, py: cy },
  );
  record(
    "pinch release keeps the content under the fingers (no snap to document top-left)",
    anchorCheck.hitIsAnchor && anchorCheck.scrollTop === 0 && anchorCheck.scrollLeft === 0,
    `hitIsAnchor=${anchorCheck.hitIsAnchor} scroll=${anchorCheck.scrollLeft},${anchorCheck.scrollTop}`,
  );

  await page.locator("[data-pages-preview] button[aria-label='更多操作']").click();
  await page.waitForTimeout(400);
  const menuLabels = await page.evaluate(() =>
    [...document.querySelectorAll(".lg-menu-card .lg-menu-item")].map((el) =>
      el.textContent?.trim(),
    ),
  );
  record(
    "⋯ menu lists share / copy / zoom out / zoom in / actual size",
    menuLabels.length === 5 &&
      ["分享", "复制链接", "缩小", "放大", "实际大小"].every((l) => menuLabels.includes(l)),
    JSON.stringify(menuLabels),
  );
  // 复审 P1 回归锁：胶囊材质规则不得扫掉 ⋯ 菜单卡——`.lg-menu-surface` 是卡内可见
  // 玻璃面（`.lg-menu-card` 只是包外壳），必须保留 glisse 的模糊与投影（--lg-blur 12 /
  // 0 12px 40px）。旧规则没排除它，实底规则把菜单一起拉平。
  const menuMaterial = await page.evaluate(() => {
    const face = document.querySelector(".lg-menu-surface");
    if (!face) return null;
    const s = getComputedStyle(face);
    return { backdrop: s.backdropFilter, shadow: s.boxShadow, bg: s.backgroundColor };
  });
  record(
    "⋯ menu surface keeps glisse glass (blur + lifted shadow)",
    menuMaterial != null &&
      menuMaterial.backdrop.includes("blur(") &&
      menuMaterial.shadow.includes("40px"),
    JSON.stringify(menuMaterial),
  );
  await page.locator(".lg-menu-card .lg-menu-item", { hasText: "实际大小" }).click();
  await page.waitForTimeout(300);
  const reset = await readZoom();
  record(
    "actual-size menu item resets zoom to 100% and fills the stage",
    reset.zoom === 1 &&
      reset.panX === 0 &&
      reset.panY === 0 &&
      reset.scaleRaw === "1" &&
      reset.layoutW === Math.round(reset.stageW) &&
      reset.layoutH === Math.round(reset.stageH) &&
      reset.matchesStage,
    JSON.stringify(reset),
  );

  // 缩放下限 = 实际大小（2026-12-17 真机打磨①「缩放不能比原始大小更小」）：identity 态
  // 反向捏合（两指收拢）应被 clamp 在 1×，不能变成 0.5/0.75；zoom<1 的视觉盒会小于舞台。
  await page.evaluate(
    ({ x1, y1, x2, y2 }) => {
      window.__pinch("pointerdown", 3, x1, y1);
      window.__pinch("pointerdown", 4, x2, y2);
    },
    { x1: cx - 100, y1: cy, x2: cx + 100, y2: cy },
  );
  await page.waitForTimeout(60);
  await page.evaluate(({ x, y }) => window.__pinch("pointermove", 4, x, y), { x: cx + 30, y: cy });
  await page.waitForTimeout(80);
  const zoomFloor = await readZoom();
  record(
    "pinch cannot zoom below actual size (clamped at 100%, stage-filling)",
    zoomFloor.zoom === 1 &&
      zoomFloor.panX === 0 &&
      zoomFloor.panY === 0 &&
      zoomFloor.layoutW === Math.round(zoomFloor.stageW) &&
      zoomFloor.matchesStage,
    JSON.stringify(zoomFloor),
  );
  await page.evaluate(
    ({ x1, y1, x2, y2 }) => {
      window.__pinch("pointerup", 3, x1, y1);
      window.__pinch("pointerup", 4, x2, y2);
    },
    { x1: cx - 100, y1: cy, x2: cx + 30, y2: cy },
  );
  await page.waitForTimeout(80);

  // 2c3b) 放大态单指拖动 = 平移视图（2026-12-17 真机打磨②「Safari 放大后还可以拖动」）。
  // 先把视图放大到 2.5 并让 pan 处中段（identity 起 4 步真菜单「放大」会给中心锚点 pan），
  // 再按物理手指跨帧模拟单指拖动：(cx,cy) → (cx+60,cy+40)。子文档 client 位移 = 物理
  // 位移 / zoom，实现必须乘以 zoom 换算成视觉位移后加进 pan——断言 pan 精确增加 60/40。
  for (let i = 0; i < 4; i += 1) {
    await openMoreMenu();
    await clickMenuItem("放大");
    await page.waitForTimeout(300);
  }
  const beforeDrag = await readZoom();
  await page.evaluate(
    ({ px, py }) => {
      const f = document.querySelector("[data-pages-preview] iframe");
      const stage = document.querySelector("[data-pages-preview-stage]");
      const r = stage.getBoundingClientRect();
      const tokens = (f.style.translate ?? "").split(/\s+/).filter(Boolean);
      const zoom = Number(f.style.scale);
      const panX = tokens.length > 0 ? Number.parseFloat(tokens[0]) : 0;
      const panY = tokens.length > 1 ? Number.parseFloat(tokens[1]) : 0;
      window.__dragAnchorEl =
        f.contentDocument.elementFromPoint(
          (px - r.left - panX) / zoom,
          (py - r.top - panY) / zoom,
        ) ?? null;
      window.__pinch("pointerdown", 7, px, py);
    },
    { px: cx, py: cy },
  );
  await page.waitForTimeout(60);
  await page.evaluate(({ px, py }) => window.__pinch("pointermove", 7, px, py), {
    px: cx + 60,
    py: cy + 40,
  });
  await page.waitForTimeout(80);
  const dragged = await readZoom();
  record(
    "one-finger drag pans the zoomed view 1:1 (layout box untouched)",
    dragged.zoom === 2.5 &&
      dragged.layoutW === Math.round(dragged.stageW) &&
      Math.abs((dragged.panX ?? NaN) - ((beforeDrag.panX ?? NaN) + 60)) <= 1.5 &&
      Math.abs((dragged.panY ?? NaN) - ((beforeDrag.panY ?? NaN) + 40)) <= 1.5 &&
      dragged.covers,
    JSON.stringify({ beforeDrag, dragged }),
  );
  const dragFollow = await page.evaluate(
    ({ px, py }) => {
      const f = document.querySelector("[data-pages-preview] iframe");
      const stage = document.querySelector("[data-pages-preview-stage]");
      const r = stage.getBoundingClientRect();
      const tokens = (f.style.translate ?? "").split(/\s+/).filter(Boolean);
      const zoom = Number(f.style.scale);
      const panX = tokens.length > 0 ? Number.parseFloat(tokens[0]) : 0;
      const panY = tokens.length > 1 ? Number.parseFloat(tokens[1]) : 0;
      const hit = f.contentDocument.elementFromPoint(
        (px - r.left - panX) / zoom,
        (py - r.top - panY) / zoom,
      );
      const el = window.__dragAnchorEl;
      return hit != null && el != null && (hit === el || el.contains(hit) || hit.contains(el));
    },
    { px: cx + 60, py: cy + 40 },
  );
  record(
    "drag keeps the content under the finger (no lag)",
    dragFollow === true,
    `hitIsAnchor=${dragFollow}`,
  );
  await page.evaluate(({ px, py }) => window.__pinch("pointerup", 7, px, py), {
    px: cx + 60,
    py: cy + 40,
  });
  // 2c3c) 停住再松手不起惯性：这次拖动只有 1 个 move、且在松手前 80ms 就停了——速度
  // 窗口（100ms）里没有成对采样 → 视觉位移不继续（用户停在某处就是停在那里）。
  await page.waitForTimeout(220);
  const afterHoldUp = await readZoom();
  record(
    "holding still before release does not glide (windowed velocity)",
    Math.abs((afterHoldUp.panX ?? NaN) - (dragged.panX ?? NaN)) <= 1.5 &&
      Math.abs((afterHoldUp.panY ?? NaN) - (dragged.panY ?? NaN)) <= 1.5,
    JSON.stringify({
      dragged: [dragged.panX, dragged.panY],
      afterHoldUp: [afterHoldUp.panX, afterHoldUp.panY],
    }),
  );
  // 2c3d) 快速甩动松手 = 惯性滑行（Safari 甩感，2026-12-17 真机「拖动速度不如 Safari」）：
  // 4 个 ~16ms 间隔的连续 move（-30px 方向）后立刻松手 → 指针已离开，pan 仍继续走一段
  // 再停稳（iOS decelerationRate 0.998/ms 指数衰减）。
  const beforeFlick = await readZoom();
  await page.evaluate(({ px, py }) => window.__pinch("pointerdown", 7, px, py), {
    px: cx,
    py: cy,
  });
  for (let i = 1; i <= 4; i += 1) {
    await page.evaluate(({ px, py }) => window.__pinch("pointermove", 7, px, py), {
      px: cx - i * 15,
      py: cy,
    });
    await page.waitForTimeout(16);
  }
  await page.evaluate(({ px, py }) => window.__pinch("pointerup", 7, px, py), {
    px: cx - 60,
    py: cy,
  });
  await page.waitForTimeout(150);
  const afterFlick = await readZoom();
  let glideSettled = afterFlick;
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(130);
    const probe = await readZoom();
    const stable =
      Math.abs((probe.panX ?? NaN) - (glideSettled.panX ?? NaN)) <= 1 &&
      Math.abs((probe.panY ?? NaN) - (glideSettled.panY ?? NaN)) <= 1;
    glideSettled = probe;
    if (stable) break;
  }
  record(
    "release velocity carries into an inertial glide, then decays to rest",
    (afterFlick.panX ?? 0) < (beforeFlick.panX ?? 0) - 80 &&
      Math.abs((afterFlick.panY ?? NaN) - (beforeFlick.panY ?? NaN)) <= 1.5 &&
      (glideSettled.panX ?? 0) <= (afterFlick.panX ?? 0) + 1 &&
      (glideSettled.panX ?? 0) >= (afterFlick.panX ?? 0) - 400 &&
      glideSettled.covers,
    JSON.stringify({
      beforeFlick: [beforeFlick.panX, beforeFlick.panY],
      afterFlick: [afterFlick.panX, afterFlick.panY],
      glideSettled: [glideSettled.panX, glideSettled.panY],
    }),
  );
  // 回归 identity：后续 2c4 / 菜单态断言都基于 100%（拖动测试把视图放大到了 2.5）。
  await openMoreMenu();
  await clickMenuItem("实际大小");
  await page.waitForTimeout(300);

  // 2c4) ⋯ 菜单「点页面空白关闭」（2026-12-14 真机反馈②）：iframe 是独立 browsing
  //      context，页面里的 pointerdown 到不了父 document——靠 `.pages-preview-dismiss`
  //      接管层（`:has(.lg-menu-card)` 时打开 pointer-events）把点击落到父文档，
  //      glisse Menu 的 outside 判定才收得到。点舞台中心（页面空白，不在菜单上）。
  await page.locator("[data-pages-preview] button[aria-label='更多操作']").click();
  await page.waitForTimeout(400);
  const menuOpenBeforeDismiss = await page.evaluate(
    () => !!document.querySelector(".lg-menu-card"),
  );
  const dismissBox = await page.locator("[data-pages-preview-stage]").boundingBox();
  await page.mouse.click(dismissBox.x + dismissBox.width / 2, dismissBox.y + dismissBox.height / 2);
  const menuDismissed = await page
    .waitForFunction(() => !document.querySelector(".lg-menu-card"), { timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  record(
    "tapping the page area closes the ⋯ menu (dismiss overlay)",
    menuOpenBeforeDismiss && menuDismissed,
    JSON.stringify({ menuOpenBeforeDismiss, menuDismissed }),
  );
  await page.waitForTimeout(200);

  await page.locator("[data-pages-preview] button[aria-label='更多操作']").click();
  await page.waitForTimeout(400);
  const menuStateAt100 = await page.evaluate(() => {
    const find = (label) =>
      [...document.querySelectorAll(".lg-menu-card .lg-menu-item")].find(
        (el) => el.textContent?.trim() === label,
      );
    const disabled = (el) => el?.disabled === true || el?.getAttribute("aria-disabled") === "true";
    return { zoomOut: disabled(find("缩小")), actual: disabled(find("实际大小")) };
  });
  record("actual-size item is disabled at 100%", menuStateAt100.actual === true);
  // 2026-12-17 真机打磨①：档位下限 = 实际大小，100% 时「缩小」也必须是 disabled。
  record(
    "zoom-out is disabled at 100% (cannot go below actual size)",
    menuStateAt100.zoomOut === true,
    JSON.stringify(menuStateAt100),
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // 2f) 地址栏编辑（2026-11-10 用户反馈「非 PWA 下可以自由输入地址」）：点只读地址 →
  //     input 在场 → 输入不存在路径回车 → iframe src 变 + 我们 serve 的 404 错误页
  //     自然呈现（不 clamp 路径的诚实语义）+ 顶栏跟随新路径（onLoad 同步）。
  await page.locator("[data-pages-preview] button[title^='http']").click();
  const addressInput = page.locator("[data-pages-preview] input[aria-label='站点地址']");
  await addressInput.waitFor({ timeout: 8000 });
  await addressInput.fill("/p/agents-remote/no-such-page.html");
  await addressInput.press("Enter");
  await page.waitForFunction(
    () =>
      document
        .querySelector("[data-pages-preview] iframe")
        ?.getAttribute("src")
        ?.includes("no-such-page.html") === true,
    { timeout: 8000 },
  );
  await page.waitForFunction(
    () =>
      document
        .querySelector("[data-pages-preview] iframe")
        ?.contentDocument?.body?.textContent.includes("页面不存在") === true,
    { timeout: 8000 },
  );
  const topbar404 = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? "",
  );
  record(
    "address bar navigates and follows frame location",
    topbar404.includes("no-such-page.html"),
    `topbar=${topbar404}`,
  );

  // 2g) 地址跟随（iframe 内点站内链接 → 顶栏同步）：向 404 页注入相对链接并真点击
  //     （frameLocator 走原生 hit-test 导航链路）。
  await page.evaluate(() => {
    const doc = document.querySelector("[data-pages-preview] iframe")?.contentDocument;
    const a = doc?.createElement("a");
    if (!a || !doc) return;
    a.href = "deeper.html";
    a.textContent = "go-deeper";
    doc.body.appendChild(a);
  });
  await page.frameLocator("[data-pages-preview] iframe").locator("a").click();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? ""
      ).includes("deeper.html"),
    { timeout: 8000 },
  );
  record("address bar follows in-frame link navigation", true);

  // 2h) 同文档导航跟随——hash 锚点（不触发 iframe load，靠 load 时挂的 hashchange 监听）：
  //     注入锚点链接并真点击 → 顶栏 hash 跟随（2026-11-10 用户提醒「页面间跳转地址栏也要更新」）。
  await page.evaluate(() => {
    const doc = document.querySelector("[data-pages-preview] iframe")?.contentDocument;
    const a = doc?.createElement("a");
    if (!a || !doc) return;
    a.href = "#anchor-2h";
    a.textContent = "go-hash";
    doc.body.appendChild(a);
  });
  await page.frameLocator("[data-pages-preview] iframe").locator("a").last().click();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? ""
      ).includes("#anchor-2h"),
    { timeout: 8000 },
  );
  record("address bar follows in-frame hash navigation", true);

  // 2i) 同文档导航跟随——SPA pushState（不触发 load，靠 currententrychange）：注入按钮
  //     调 history.pushState → 顶栏路径跟随（Navigation API 单一事件源覆盖）。闭包里
  //     history 必须显式取 doc.defaultView——evaluate 的函数对象携带宿主 realm，裸
  //     history 会解析到宿主页（pushState 打错对象，iframe 顶栏自然不动）。
  await page.evaluate(() => {
    const doc = document.querySelector("[data-pages-preview] iframe")?.contentDocument;
    const win = doc?.defaultView;
    const b = doc?.createElement("button");
    if (!b || !doc || !win) return;
    b.id = "spa-push";
    b.textContent = "push-state";
    b.onclick = () => win.history.pushState(null, "", "/p/agents-remote/spa-view");
    doc.body.appendChild(b);
  });
  await page.frameLocator("[data-pages-preview] iframe").locator("#spa-push").click();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? ""
      ).includes("spa-view"),
    { timeout: 8000 },
  );
  record("address bar follows in-frame pushState navigation", true);

  // 2j) 前进/后退：此刻 iframe 历史栈 = 404 → deeper.html → #anchor-2h → spa-view（栈顶）。
  //     后退钮 enabled、前进钮 disabled；后退两步地址回退到 #anchor-2h、再回 deeper.html；
  //     前进回 #anchor-2h。Navigation API 的 canGoBack/canGoForward 经 currententrychange
  //     同步到按钮态（design_spec §7.12 导航行）。
  const navBtn = (label) => page.locator(`[data-pages-preview] button[aria-label='${label}']`);
  const addressText = () =>
    page.evaluate(
      () => document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? "",
    );
  // 2j) 前进/后退：底栏**左组随历史条件渲染**（2026-12-16 用户拍板，不用 disabled 占位）——
  //     栈顶 = 后退在场、前进不渲染；后退后前进出现；前进回栈顶后前进再次消失。
  //     Navigation API 的 canGoBack/canGoForward 经 currententrychange 同步（§7.12 导航行）。
  await navBtn("后退").waitFor({ timeout: 8000 });
  const forwardAbsentAtTop = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[aria-label='前进']") === null,
  );
  record(
    "history buttons: back appears with history, forward absent at stack top",
    forwardAbsentAtTop,
  );
  await navBtn("后退").click();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? ""
      ).includes("#anchor-2h"),
    { timeout: 8000 },
  );
  const forwardPresentAfterBack = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[aria-label='前进']") !== null,
  );
  record(
    "back rewinds address to the hash entry and reveals forward",
    forwardPresentAfterBack,
    await addressText(),
  );
  await navBtn("前进").click();
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? ""
      ).includes("spa-view"),
    { timeout: 8000 },
  );
  record("forward returns to the pushState entry", true, await addressText());
  const forwardAbsentAgain = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[aria-label='前进']") === null,
  );
  record("forward disappears again at stack top", forwardAbsentAgain);

  // 2k) 刷新 = **原地重载且保留历史栈**（2026-12-17 用户判定「刷新后返回钮消失不合理」）：
  //     实现走 `contentWindow.location.replace(当前 href)`（同 URL 导航 = reload 语义，
  //     替换当前 entry、不换历史栈；`location.reload()` 在 WebKit top layer 无反应已被
  //     真机否证）；marker 写在 iframe window 上，重载后消失 = 文档确实换新。地址保持
  //     站内导航后的 entry（不回退到入口）；**src prop 不回写**（display state 不回流，
  //     防双导航）；**后退钮仍在**（旧实现的 key remount 会清栈，已被用户否决）。
  await page.evaluate(() => {
    const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
    if (w) w.__arProbeMarker = 1;
  });
  await navBtn("刷新").click();
  await page.waitForFunction(
    () => {
      const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
      return !!w && w.__arProbeMarker === undefined && w.document.readyState === "complete";
    },
    { timeout: 8000 },
  );
  const reloadSrc = await page.locator("[data-pages-preview] iframe").getAttribute("src");
  record(
    "reload rebuilds the frame document and keeps the current address",
    (await addressText()).includes("spa-view"),
    `address=${await addressText()} src=${reloadSrc}`,
  );
  record(
    "reload leaves the src prop at the entry (no display→state writeback)",
    (reloadSrc ?? "").includes("no-such-page.html"),
    `src=${reloadSrc}`,
  );
  const backKeptAfterReload = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[aria-label='后退']") !== null,
  );
  record("reload keeps the in-frame history (back button still present)", backKeptAfterReload);

  // 2k2) 第二次刷新（当前位置 == src 之外的相同 URL 分支）：同样必须真重载且不换历史
  //      栈——3s 兜底 remount 会清栈，若走了兜底这条断言就红。
  await page.evaluate(() => {
    const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
    if (w) w.__arProbeMarker = 2;
  });
  await navBtn("刷新").click();
  await page.waitForFunction(
    () => {
      const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
      return !!w && w.__arProbeMarker === undefined && w.document.readyState === "complete";
    },
    { timeout: 8000 },
  );
  const backKeptAfterSameSrcReload = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[aria-label='后退']") !== null,
  );
  record(
    "same-src reload really reloads without remount (history kept)",
    backKeptAfterSameSrcReload,
  );

  // 2k3) **仅 hash 不同**时刷新也必须真重载（复审 P1 回归锁）：先同文档导航加 hash，
  //      再刷新——旧实现把「当前地址」写回 src，hash 差异被引擎判成 fragment 导航、
  //      页面根本不重载，700ms 后兜底 remount 清栈（用户投诉原样复现）。
  await page.evaluate(() => {
    const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
    if (!w) return;
    w.location.hash = "#reload-hash";
  });
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-pages-preview] button[title^='http']")?.textContent ?? ""
      ).includes("#reload-hash"),
    { timeout: 8000 },
  );
  await page.evaluate(() => {
    const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
    if (w) w.__arProbeMarker = 3;
  });
  await navBtn("刷新").click();
  const hashReloaded = await page
    .waitForFunction(
      () => {
        const w = document.querySelector("[data-pages-preview] iframe")?.contentWindow;
        return !!w && w.__arProbeMarker === undefined && w.document.readyState === "complete";
      },
      { timeout: 5600 },
    )
    .then(
      () => true,
      () => false,
    );
  const backKeptAfterHashReload = await page.evaluate(
    () => document.querySelector("[data-pages-preview] button[aria-label='后退']") !== null,
  );
  record(
    "hash-only refresh still reloads the document (no 700ms remount fallback)",
    hashReloaded && backKeptAfterHashReload,
    JSON.stringify({ hashReloaded, backKeptAfterHashReload, address: await addressText() }),
  );

  // 2k4) 深色主题胶囊/面板对比（复审 P2）：浅色档 fill-capsule 值与旧 fill-search 相同，
  //      只断浅色的话「深色同值融进面板」这个原始 bug 不会被这条断言抓到——切深色再断
  //      面板 = elevated #1C1C1E (rgb 28,28,30)、胶囊 = fill-capsule #2C2C2E (rgb 44,44,46)，
  //      两者必须不同。探针结束后由关闭流程直接销毁页面，无需切回浅色。
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.waitForTimeout(150);
  const darkChrome = await page.evaluate(() => {
    const root = document.querySelector("[data-pages-preview]");
    const panel = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
    const glassOf = (el) => (el ? getComputedStyle(el.querySelector(".lg-glass") ?? el) : null);
    const closeBtn = root?.querySelector("button[aria-label='关闭']");
    const addressBtn = root?.querySelector("button[title^='http']");
    const reloadBtn = root?.querySelector("button[aria-label='刷新']");
    return {
      panelBg: panel ? getComputedStyle(panel).backgroundColor : "",
      closeBg: glassOf(closeBtn)?.backgroundColor ?? "",
      addressBg: glassOf(addressBtn?.parentElement)?.backgroundColor ?? "",
      groupBg: glassOf(reloadBtn?.parentElement)?.backgroundColor ?? "",
    };
  });
  const darkPanel = "rgb(28, 28, 30)";
  const darkCapsule = "rgb(44, 44, 46)";
  record(
    "dark theme: capsule fill stays a step above the panel",
    darkChrome.panelBg === darkPanel &&
      darkChrome.closeBg === darkCapsule &&
      darkChrome.addressBg === darkCapsule &&
      darkChrome.groupBg === darkCapsule &&
      darkPanel !== darkCapsule,
    JSON.stringify(darkChrome),
  );

  // 2d) 关闭钮 → 预览层卸载（exit 动画 + 300ms 桥，detached 等待天然容忍时长）。
  await page.locator("[data-pages-preview] button[aria-label='关闭']").click();
  await page.waitForSelector("[data-pages-preview]", { state: "detached", timeout: 8000 });
  record(
    "close dismisses preview without navigation",
    page.url().includes("/projects/agents-remote"),
    `url=${page.url()}`,
  );

  // 2d2) 关闭后重开 → 回入口页（导航地址是预览层内部 state，关闭即弃——「浏览器
  //      新开标签」语义，不污染父级 previewing）。
  await page.locator('[aria-label="页面静态根"] a').first().click();
  await page.locator("[data-pages-preview] iframe").waitFor({ timeout: 8000 });
  const reopenSrc = await page.locator("[data-pages-preview] iframe").getAttribute("src");
  record("reopen returns to entry url", reopenSrc === "/p/agents-remote/", `src=${reopenSrc}`);
  await page.locator("[data-pages-preview] button[aria-label='关闭']").click();
  await page.waitForSelector("[data-pages-preview]", { state: "detached", timeout: 8000 });

  // 2e) Ctrl+click 行 → 修饰键守卫放行浏览器原生开新页，预览层不出现（桌面安装的
  //     Chrome PWA 同为 standalone 形态，守卫仍必要）。
  const ctrlPopupPromise = context.waitForEvent("page");
  await page
    .locator('[aria-label="页面静态根"] a')
    .first()
    .click({ modifiers: ["Control"] });
  const ctrlPopup = await Promise.race([
    ctrlPopupPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  if (ctrlPopup) await ctrlPopup.waitForLoadState();
  const previewAfterCtrl = await page.evaluate(
    () => document.querySelector("[data-pages-preview]") != null,
  );
  record(
    "ctrl+click opens native new page without preview",
    ctrlPopup != null && ctrlPopup.url().includes("/p/agents-remote/") && !previewAfterCtrl,
    `popup=${ctrlPopup ? ctrlPopup.url() : "none"} preview=${previewAfterCtrl}`,
  );
  if (ctrlPopup) await ctrlPopup.close();
  await context.close();

  // ── 段 3：桌面安装的 PWA（standalone 无触屏——Chromium context 默认 pointer:fine）
  //    点行放行原生 target=_blank 跳浏览器开新标签，预览层不出现（2026-11-10 用户拍板
  //    「桌面端跳出浏览器更合适」）。新 context：mock 集与移动 PWA 段互不污染。
  const desktopCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const dPage = await desktopCtx.newPage();
  await dPage.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));
  await dPage.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", {
      value: true,
      configurable: true,
    });
  });
  await dPage.goto(`${WEB_ORIGIN}/`);
  await dPage.locator("input[type='password']").fill(await readAppPassword());
  await dPage.locator("button[type='submit']").click();
  await dPage.waitForTimeout(600);
  await dPage.goto(`${WEB_ORIGIN}/projects/agents-remote?v=4`);
  await dPage.waitForSelector("nav.side", { timeout: 15000 });
  await dPage.locator("main > div > aside").nth(1).getByRole("tab", { name: "页面" }).click();
  await dPage.locator('[aria-label="页面静态根"] a').first().waitFor({ timeout: 8000 });
  const desktopBefore = desktopCtx.pages().length;
  const desktopPopupPromise = desktopCtx.waitForEvent("page");
  await dPage.locator('[aria-label="页面静态根"] a').first().click();
  const desktopPopup = await Promise.race([
    desktopPopupPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  if (desktopPopup) await desktopPopup.waitForLoadState();
  const desktopPreview = await dPage.evaluate(
    () => document.querySelector("[data-pages-preview]") != null,
  );
  record(
    "desktop PWA row click opens native new tab (no preview)",
    desktopPopup != null &&
      desktopPopup.url().includes("/p/agents-remote/") &&
      !desktopPreview &&
      desktopCtx.pages().length === desktopBefore + 1,
    `popup=${desktopPopup ? desktopPopup.url() : "none"} preview=${desktopPreview}`,
  );
  if (desktopPopup) await desktopPopup.close();
  await desktopCtx.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length > 0 ? 1 : 0);
