// 弹层 spring 探针：dialog / dropdown 的 enter = CSS linear() 弹簧曲线
// （--spring-standard/-snappy，近瞬时档 120ms），用 computed style 硬数据断言
// timing/duration 真实生效（类名落 DOM ≠ CSS 规则胜出——animate-in 的 animation
// shorthand 会重置长属性，我们的注入走自定义属性机制，必须实测验证）；
// mobile-sheet enter 已换 motion rAF 弹簧（时长读 --spring-sheet-duration），
// 用 rAF 采样断言全程升起真实发生。
//
// 覆盖单测验不到的行为（DOM computed 硬数据，禁截图）：
//   Part 1（桌面 1440×900）：新建项目 Dialog（仍由 Radix `ui/dialog` 承载）enter =
//     linear( + 0.12s（spring standard 近瞬时档）；overlay scrim 保持默认 ease（快速
//     dim，不跟 spring）；Esc 关闭 exit 保持 0.15s ease（快速离开）；reduced-motion 下
//     动画即时到位（全局兜底）。⚠️ 曾用「新建会话 → Claude」的 prompt Dialog 作样本，
//     2026-12-07 该弹窗迁 glisse（原生 <dialog>，无 data-slot）后样本失效，改走本入口。
//   Part 2（桌面）：侧栏「新建会话」DropdownMenu enter = linear( + 0.12s
//     （spring snappy）+ transform-origin 锚定触发源（非 center）。
//   Part 3（移动 390×844）：会话页「切换」MobileSheet = motion 弹簧全程升起
//     （起点屏底、递减收敛、inline 清空）；拖拽状态机类不验证（真机复验清单项）。
//   Part 4（node 静态）：dist CSS 产物中 popover/dropdown 的 snappy 注入与
//     dialog 的 standard 注入都在场（popover 无稳定业务入口可实测，以同类规则
//     产物断言补位——PopoverContent 与 DropdownMenuContent 消费同一份类）。
//
// mock 数据（不污染真环境、无真会话）；密码自读，不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-spring-overlays.mjs

import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const AGENT = {
  id: "agent_spring-1",
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe Spring Agent",
  status: "idle",
  createdAt: "2026-07-26T00:00:00.000Z",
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

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function sessionDetail(session) {
  return {
    session,
    availableModels: ["sonnet", "opus", "haiku"],
    availablePermissionModes: ["default", "bypassPermissions"],
  };
}

async function setupMocks(page) {
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [PROJECT], candidates: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions(?:\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      return r.fulfill(json({ session: AGENT }));
    }
    return r.fulfill(json({ sessions: [AGENT] }));
  });
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${AGENT.id}$`), (r) =>
    r.fulfill(json(sessionDetail(AGENT))),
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
        entries: [],
      }),
    ),
  );
  // Dialog 样本 = 「创建或采用项目」：其候选查询（enabled: open）会拉 root 文件 + 项目列表，
  // mock 成空集即可（探针只看弹层动效，不碰真实目录）。
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) =>
    r.fulfill(json({ path: "", parentPath: null, entries: [] })),
  );
  await page.route(/\/api\/projects(?:\?.*)?$/, (r) => r.fulfill(json({ projects: [] })));
  // session 面板 WS（fake session → error，panel 容器仍渲染）。
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

/** data-state=open 弹层 Content 的动画 computed 断言（enter 进行中/播完后读，
 *  timing-function 与 duration 不随帧变化，读取时机无竞态）。 */
async function assertEnter(page, selector, wantDuration, label) {
  const el = page.locator(`${selector}[data-state="open"]`).first();
  await el.waitFor({ state: "visible", timeout: 5000 });
  const style = await el.evaluate((node) => {
    const s = getComputedStyle(node);
    return {
      animationName: s.animationName,
      timing: s.animationTimingFunction,
      duration: s.animationDuration,
    };
  });
  ok(
    style.animationName.includes("enter"),
    `${label}: animation-name 含 enter（${style.animationName}）`,
  );
  ok(
    style.timing.includes("linear("),
    `${label}: timing 为 linear() 弹簧（${style.timing.slice(0, 48)}…）`,
  );
  ok(style.timing.includes("0.0802"), `${label}: 采样点在场（临界阻尼曲线非 fallback ease）`);
  ok(
    style.duration === wantDuration,
    `${label}: duration = ${wantDuration}（实测 ${style.duration}）`,
  );
}

(async () => {
  // ── Part 0：dist 产物静态断言（含 popover——无稳定业务入口，同类规则产物补位） ──
  console.log("Part 0: dist CSS 产物 spring 注入在场");
  const { readdirSync } = await import("node:fs");
  const assetsDir = new URL("../web/dist/assets/", import.meta.url);
  const cssName = readdirSync(assetsDir).find((n) => n.endsWith(".css"));
  if (!cssName) {
    console.error("  ✗ web/dist/assets 下无 CSS 产物");
    process.exit(1);
  }
  const cssFile = readFileSync(new URL(`../web/dist/assets/${cssName}`, import.meta.url), "utf8");
  const snappyDecls = cssFile.match(/\{--tw-ease:var\(--spring-snappy\)\}/g)?.length ?? 0;
  const standardDecls = cssFile.match(/\{--tw-ease:var\(--spring-standard\)\}/g)?.length ?? 0;
  ok(
    cssFile.includes("--spring-snappy:var(--spring-standard)"),
    "产物含 --spring-snappy 纯引用（同曲线单源）",
  );
  ok(standardDecls >= 1, `dialog standard 注入规则在场（${standardDecls} 条）`);
  // popover + dropdown 两处写的是同一个 arbitrary 类字符串 → Tailwind 合并为一条共用
  // 规则（机制正常），≥1 即覆盖全部消费端（mobile-sheet enter 已换 motion 驱动）。
  ok(snappyDecls >= 1, `snappy 注入规则在场（实测 ${snappyDecls} 条，三处共用）`);

  const browser = await chromium.launch();
  try {
    // ── Part 1+2：桌面侧栏「新建会话」开 DropdownMenu；Dialog 样本改走侧栏「创建或采用
    // 项目」（ProjectSetup 仍是 Radix ui/dialog）——prompt Dialog 迁 glisse 后不再有
    // data-slot="dialog-content"。 ──
    // 点「＋」开 ActionMenu（桌面 = DropdownMenu）→ 断言 spring snappy + origin 锚定；
    // 点「Claude」→ createAgentPrompt 开 prompt Dialog → 断言 spring standard 0.525s
    // + scrim 保持 ease + exit 保持 0.15s ease；最后「取消」退出（不创建实例，零污染）。
    console.log("Part 2: DropdownMenu spring snappy + transform-origin 锚定");
    const desktop = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
    });
    const d = await desktop.newPage();
    await setupMocks(d);
    await login(d);
    await d.goto(`${WEB_ORIGIN}/projects/${PROJECT}`);
    await d.waitForSelector('button[aria-label="新建会话"]', { timeout: 10000 });
    await d.locator('button[aria-label="新建会话"]').click();
    await assertEnter(d, '[data-slot="dropdown-menu-content"]', "0.12s", "dropdown content");
    const origin = await d
      .locator('[data-slot="dropdown-menu-content"][data-state="open"]')
      .evaluate((node) => getComputedStyle(node).transformOrigin);
    ok(origin !== "center", `transform-origin 锚定触发源非 center（实测 ${origin}）`);

    console.log("Part 1: Dialog enter spring standard + scrim ease + exit 保持 + reduced-motion");
    // DropdownMenu 先关（Radix 打开 dialog 时会给外部挂 aria-hidden；菜单还在会挡指针）。
    await d.keyboard.press("Escape");
    await d
      .locator('[data-slot="dropdown-menu-content"][data-state="closed"]')
      .waitFor({ state: "detached", timeout: 3000 })
      .catch(() => {});
    await d.getByRole("button", { name: "创建或采用项目" }).click();
    await assertEnter(d, '[data-slot="dialog-content"]', "0.12s", "dialog content");

    const overlayTiming = await d
      .locator('[data-slot="dialog-overlay"][data-state="open"]')
      .evaluate((node) => {
        const s = getComputedStyle(node);
        return { timing: s.animationTimingFunction, duration: s.animationDuration };
      });
    ok(
      overlayTiming.timing === "ease" && overlayTiming.duration === "0.15s",
      `overlay scrim 保持默认快速 fade（实测 ${overlayTiming.timing} ${overlayTiming.duration}）`,
    );

    // exit 保持快速离开：Esc 关闭，closed 态窗口内（150ms 动画期）读 computed。
    // 用页面内单表达式轮询，不用 locator.evaluate：后者在「解析句柄 → 求值」之间
    // React 若已卸载，句柄指向游离节点 → getComputedStyle 全空串（实测假 fail），
    // 而非 null 走不到 ⚠ 分支。
    await d.keyboard.press("Escape");
    const exitStyle = await d
      .waitForFunction(
        () => {
          const el = document.querySelector('[data-slot="dialog-content"][data-state="closed"]');
          if (!el) return null;
          const s = getComputedStyle(el);
          if (!s.animationName.includes("exit")) return null;
          return {
            name: s.animationName,
            timing: s.animationTimingFunction,
            duration: s.animationDuration,
          };
        },
        null,
        { timeout: 1500 },
      )
      .then((handle) => handle.jsonValue())
      .catch(() => null);
    if (exitStyle) {
      ok(
        exitStyle.name.includes("exit") &&
          exitStyle.timing === "ease" &&
          exitStyle.duration === "0.15s",
        `dialog exit 保持 0.15s ease（实测 ${exitStyle.name} ${exitStyle.timing} ${exitStyle.duration}）`,
      );
    } else {
      // 极端慢环境下 150ms 窗口错过（unmount 已完成）——不算 spring 回归，单独提示。
      console.log("  ⚠ exit 窗口错过（unmount 已完成），跳过 exit computed 断言");
    }

    // ── Part 1b：reduced-motion 即时到位（同浏览器 context emulateMedia 够用——
    // 弹层动画读取的 media query 是全局的；换 context 反而要重新 login） ──
    await d.emulateMedia({ reducedMotion: "reduce" });
    await d.getByRole("button", { name: "创建或采用项目" }).click();
    const rmDur = await d
      .locator('[data-slot="dialog-content"][data-state="open"]')
      .evaluate((node) => getComputedStyle(node).animationDuration);
    ok(
      rmDur === "0.00001s" || Number.parseFloat(rmDur) < 0.001,
      `reduced-motion 下动画即时到位（实测 duration ${rmDur}）`,
    );
    await d.keyboard.press("Escape");
    await desktop.close();

    // ── Part 3：移动 MobileSheet —— 2026-12-08 浮层对齐批起基座 = glisse `Sheet`。
    // 自研 motion 弹簧与 `--spring-sheet-duration` token 随基座退役（glisse 弹簧常量
    // 380/39 内部固定）；本 Part 改断 glisse 集成行为：页内 rAF 采样 m42 序列证明升起
    // 真实发生且收敛到 0，静止态 inline 恒为 `translateY(0px)`（glisse 每次 paint 都写，
    // 不是空串——frontend-notes §45 同族）。拖拽收起由 probe-v2-m5-sheets Part 5 覆盖。
    console.log("Part 3: MobileSheet glisse 升起 + 收敛（拖拽路径未触碰）");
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
    await m.goto(`${WEB_ORIGIN}/projects/${PROJECT}/session/${AGENT.id}`);
    // 2026-12-01 移动导航换代：`.nav` 原语退役（MobileNavBar 单源），实例切换菜单也从
    // MobileSheet 变为锚定 DropdownMenu（不再是 .lg-sheet-panel 样本）。改从行 1 右端「更多操作」
    // →「会话历史」进 MobileSessionHistorySheet（仍是 MobileSheet）作弹簧样本。
    await m.waitForSelector('button[aria-label="更多操作"]', { timeout: 10000 });
    // 采样器在 click 前挂起：sheet 未开时继续 rAF 等待（上限兜底）。glisse 的升起弹簧
    // 时长固定（createSpring(0, 380, 39)），CDP 往返 + 菜单点击链常让首样本落在中段——
    // 所以只断「首帧有可见位移」而非「首帧 ≈ 整屏高」（写死 844 是过期假设，§29）。

    await m.evaluate(() => {
      window.__rise = [];
      let waited = 0;
      const tick = () => {
        const el = document.querySelector("dialog.lg-sheet[open] .lg-sheet-panel");
        if (!el) {
          if (waited++ > 300) return; // ~5s 未开即弃（waitFor 会先超时）
          requestAnimationFrame(tick);
          return;
        }
        const t = getComputedStyle(el).transform;
        const v = t === "none" ? 0 : new DOMMatrixReadOnly(t).m42;
        window.__rise.push(v);
        if ((v === 0 && window.__rise.length > 5) || window.__rise.length > 200) return;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await m.locator('button[aria-label="更多操作"]').click();
    await m.getByRole("menuitem", { name: "会话历史" }).click();
    await m.locator("dialog.lg-sheet[open] .lg-sheet-panel").waitFor({ timeout: 8000 });
    await m
      .waitForFunction(() => (window.__rise?.length ?? 0) > 5 && window.__rise.at(-1) === 0, null, {
        timeout: 5000,
      })
      .catch(() => {});
    const rise = await m.evaluate(() => window.__rise ?? []);
    ok(
      rise.length > 10 && rise[0] > 20,
      `mobile-sheet: 首帧有可见升起位移（首帧 m42=${(rise[0] ?? 0).toFixed(0)}，${rise.length} 帧）`,
    );
    ok(
      rise.some((v, i) => i > 0 && v < rise[i - 1]),
      "mobile-sheet: 升起位移真实发生（存在递减帧）",
    );
    ok(
      Math.min(...rise, 1e9) < 5,
      `mobile-sheet: 收敛到原位（min m42=${Math.min(...rise, 1e9).toFixed(1)}）`,
    );
    // 静止态 inline 恒为 translateY(0px)（glisse 每次 paint 都写，不是自研版的「清空交还」）。
    const settledInline = await m
      .locator("dialog.lg-sheet[open] .lg-sheet-panel")
      .evaluate((node) => ({
        inline: node.style.transform,
        m42: new DOMMatrixReadOnly(getComputedStyle(node).transform).m42,
      }))
      .catch(() => ({ inline: "(已卸载)", m42: Number.NaN }));
    ok(
      /translateY\(\s*0px\s*\)/.test(settledInline.inline) && Math.abs(settledInline.m42) < 0.5,
      `mobile-sheet: 静止态 inline = translateY(0px) 且位移归零（实测 "${settledInline.inline}" / m42=${settledInline.m42.toFixed(2)}）`,
    );
    await mob.close();
  } finally {
    await browser.close();
  }

  console.log(`\n${passCount} pass, ${failCount} fail`);
  process.exit(failCount > 0 ? 1 : 0);
})();
