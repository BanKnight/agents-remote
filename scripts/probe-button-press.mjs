// 批E(动效体系)button press 微交互探针:ui Button(button.tsx)的
//   ① active 反馈 = scale(0.97)——按住读 computed `scale`(Tailwind v4 的
//     scale-* 生成**独立属性**,读 transform 恒 none);松手回 none;并且中途
//     采样须为**中间值**(证明过渡真的在插值,而非瞬切——transition-property
//     写 transform 时对独立 scale 零作用,探针实测跳变,此为回归防护点)。
//     aria-haspopup 的弹层 trigger 例外(锚点稳定,不缩)——DOM setAttribute
//     临时加属性验证 CSS 条件命中。
//   ② transition 收窄为 scale/background-color/box-shadow——computed
//     transitionProperty 精确三属性(不含 all,也不含 23 属性大表)。
//
// 样本 = 桌面右栏 Pages 标签 FAB「添加根」打开的 PagesRootDialog 内「取消」ActionButton
// (ui/button.tsx 的 data-slot button)。历史：原样本是 Wiki 错误态「重试」；2026-12-30
// §6.82 错误态重试钮迁到 glisse Button 后，改走仍由 ActionButton 渲染的 PagesRootDialog
// 取消钮（mock pages config 200 空根 + 点 FAB 打开），按 [role="dialog"] 作用域取样本。
// 密码自读,不进 agent 上下文、不打印值。
// 用法:bun scripts/probe-button-press.mjs

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
// overview mock:侧栏实例组头(「新建会话」钮的宿主)需要至少一个项目/会话在场。
const AGENT = {
  id: "agent_press-1",
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe Press 1",
  status: "idle",
  createdAt: "2026-07-26T00:00:00.000Z",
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
  // Pages 配置空根（200）→ 右栏 Pages 标签 FAB「添加根」可开 PagesRootDialog，
  // 其「取消」钮仍是 ActionButton（ui/button 样本）。
  await page.route(new RegExp(`/api/projects/${PROJECT}/pages/config$`), (r) =>
    r.fulfill(json({ config: { schemaVersion: 1, roots: [] } })),
  );
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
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

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  await setupMocks(page);
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);

  // 桌面右栏展开 → Pages 标签 → FAB「添加根」→ PagesRootDialog 的「取消」ActionButton。
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}`);
  await page.waitForSelector("nav[aria-label]", { timeout: 8000 });
  await page.getByRole("button", { name: "展开右栏" }).click();
  await page.waitForFunction(() => document.querySelectorAll("main > div > aside").length === 2, {
    timeout: 8000,
  });
  await page.getByRole("tab", { name: "页面" }).click();
  await page.getByRole("button", { name: "添加根" }).click();
  const sample = page
    .locator('[role="dialog"] [data-slot="button"]')
    .filter({ hasText: "取消" })
    .first();
  await sample.waitFor({ timeout: 15000 });

  // ── Part 1:transition 收窄断言 ──
  console.log("Part 1: transitionProperty 收窄为三属性");
  const tp = await sample.evaluate((el) => getComputedStyle(el).transitionProperty);
  const props = new Set(
    tp
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
  );
  ok(
    props.has("scale") && props.has("background-color") && props.has("box-shadow"),
    `transition 含 scale/background-color/box-shadow(实测 ${tp})`,
  );
  ok(!props.has("all"), `不含 all(实测 ${tp})`);

  // ── Part 2:active scale 0.97(skill §1 pointer-down 即反馈) ──
  console.log("Part 2: 按住 scale 0.97(中间值证明在插值),松手回 none");
  const box = await sample.boundingBox();
  // 页面内 rAF 采样器:中间值必须证明「过渡真的在插值」,而由 Node 定时往返采样
  // (down → waitForTimeout(60) → evaluate)在机器负载下往返可超 100ms 过渡时长 →
  // 只能读到终态 0.97 = 假 fail(实测)。rAF 逐帧采样不依赖往返延迟,transitionrun
  // 事件作机制在场证据(瞬切无事件——transition-property 写 transform 时对独立
  // scale 零作用,曾实测跳变)。
  await page.evaluate(() => {
    window.__pressSamples = [];
    window.__pressRun = false;
    const el = [...document.querySelectorAll('[data-slot="button"]')].find(
      (b) => b.closest('[role="dialog"]') !== null && b.textContent?.includes("取消"),
    );
    el?.addEventListener("transitionrun", (e) => {
      if (e.propertyName === "scale") window.__pressRun = true;
    });
    const t0 = performance.now();
    const tick = () => {
      window.__pressSamples.push(getComputedStyle(el).scale);
      if (performance.now() - t0 < 800) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(450); // 覆盖 100ms 过渡 + 余量(rAF 采样已在页内自持)
  const press = await page.evaluate(() => ({
    run: window.__pressRun,
    samples: window.__pressSamples,
  }));
  const mids = press.samples
    .map(Number.parseFloat)
    .filter((v) => Number.isFinite(v) && v > 0.97 && v < 1);
  ok(press.run, "按住派发 transitionrun(scale)(真过渡非瞬切)");
  ok(
    mids.length > 0,
    `过渡中间值 0.97 < scale < 1 存在(实测样本 ${mids.length} 个,峰值 ${Math.max(...mids, 0)} —— 瞬切会得 0 个)`,
  );
  const pressed = await sample.evaluate((el) => getComputedStyle(el).scale);
  ok(pressed === "0.97", `按住终态 scale = 0.97(实测 ${pressed})`);
  // 松手前把指针移开:down/up 异元素时 click 落最近公共祖先,避免 click 命中
  // 「取消」关掉对话框(down 在按钮上按住 450ms 已完成断言采样)。
  await page.mouse.move(box.x + box.width / 2, 10);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const released = await sample.evaluate((el) => getComputedStyle(el).scale);
  ok(released === "none", `松手 scale = none(实测 ${released})`);

  // ── Part 3:aria-haspopup trigger 例外(不缩,锚点稳定) ──
  console.log("Part 3: aria-haspopup trigger 按住不缩");
  const exempt = await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-slot="button"]')].find(
      (b) => b.closest('[role="dialog"]') !== null && b.textContent?.includes("取消"),
    );
    if (!el) return null;
    el.setAttribute("aria-haspopup", "menu"); // 纯 DOM 层验证 CSS 条件,不动 React props
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (exempt) {
    await page.mouse.move(exempt.x, exempt.y);
    await page.mouse.down();
    await page.waitForTimeout(60);
    const exPressed = await page.evaluate(() => {
      const el = document.querySelector('[data-slot="button"][aria-haspopup="menu"]');
      return getComputedStyle(el).scale;
    });
    ok(exPressed === "none", `haspopup trigger 按住 scale = none(实测 ${exPressed})`);
    await page.mouse.move(exempt.x, 10); // 同 Part 2:移开再松手,防 click 误触按钮
    await page.mouse.up();
  } else {
    console.error("  ✗ PagesRootDialog 无 ui Button 样本");
    failCount++;
  }

  await browser.close();
  console.log(`\n${passCount} pass, ${failCount} fail`);
  process.exit(failCount > 0 ? 1 : 0);
})();
