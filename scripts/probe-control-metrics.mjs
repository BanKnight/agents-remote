// 控件 Apple 度量探针(2026-12-02 控件度量批,redesign-v2 §6.24 / spec §7.7)。
//
// 覆盖单测验不到的真实浏览器 DOM 几何(禁截图,getComputedStyle/getBoundingClientRect 硬数据):
//   Part 1  设置页开关(自绘,Apple 实测档):轨 51×31 / r15.5、knob 27;点行翻转
//           aria-checked;on 态 knob 位移 20(51−27−2×2)。本地态开关(诊断日志)翻转后复原。
//   Part 2  项目页搜索(.app-search = glisse SearchField 单源):高 36 / r14 / input 字号 17、
//           宽 = 视口 − 32(mx-4);输入后 glisse 自带 Clear 钮出现;点击清空受控 value 复位。
//   Part 3  桌面 1280:.app-search 高 32 / 字号 13;.crumb 地址栏 r14(与搜索框同档,2026-12-03
//           真机反馈①);.seg4 两档(32 / mini 28)就在 /files 列表页,容器 r12 / 滑块 r10;
//           列表页(进 /files/file 后消失,须在导航前量);README.md 中栏 file tab 预览
//           RenderModeToggle = .lg-segmented(glisse)高 28、role=radiogroup;点「源码」出
//           CodeMirror 画布。档位真相:桌面中栏/检视预览与移动面板同属 FilePreviewPane
//           (v1.5 双端同一主体,mini → sm 28 紧凑档);md 32 档只由 MobileL3FilePreview
//           (移动 session focus 栏内预览)与 FilesPanel 检视预览消费——勿在此断 32。
//   Part 4  移动文件预览 .fmeta:.lg-segmented 高 28(紧凑档)、两段文案 = 渲染|源码。
//   Part 5  外观 detail 勾选列表(2026-12-04 换代,Apple Settings 原生形态):radiogroup
//           3 行 / 选中行 aria-checked / 点暗黑 data-theme 真实切换 + ✓ 移动 / 复原;
//           设置内 .segc = 0;.lg-switch 全仓 0(明示未换 glisse 开关)。
//
// 只读探针(Part 1 本地态开关翻转后复原,无数据创建/删除)。
// 密码自读(config.yaml → api environ),不进 agent 上下文、不打印值。
// 用法:bun scripts/probe-control-metrics.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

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

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);
}

/** 文件域 mock(m8/m9-d 模式):proj1 = README.md(预览断言目标)。sessions-stream WS
 *  与 REST overview 同源(空会话)——真实帧会整体覆盖 overview 缓存(verification.md 铁律)。 */
async function setupFileMocks(page) {
  const json = (body, status = 200) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: ["proj1"], candidates: [] })),
  );
  await page.routeWebSocket(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [] }));
  });
  await page.route(/\/api\/projects\/proj1\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(?:\/[^/]+)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/proj1\/files(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        parentPath: null,
        entries: [
          { name: "README.md", path: "README.md", type: "file", mtimeMs: 0 },
          { name: "src", path: "src", type: "directory", mtimeMs: 0 },
        ],
      }),
    ),
  );
  await page.route(/\/api\/projects\/proj1\/files\/preview(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        type: "text",
        projectName: "proj1",
        path: "README.md",
        name: "README.md",
        size: 21,
        content: "# probe title\n\nprobe body\n",
        mtimeMs: 0,
      }),
    ),
  );
  await page.route(/\/api\/root\/files(?:\?.*)?$/, (r) =>
    r.fulfill(
      json({
        parentPath: null,
        entries: [{ name: "proj1", path: "proj1", type: "directory", mtimeMs: 0 }],
      }),
    ),
  );
  // 工作台检视面板(Part 3 desktop)的伴生接口。
  await page.route(/\/api\/projects\/proj1\/git\/diff$/, (r) =>
    r.fulfill(json({ repository: false, projectName: "proj1", files: [] })),
  );
  await page.route(/\/api\/skills\/installed\?.*$/, (r) => r.fulfill(json({ skills: [] })));
  await page.route(/\/api\/skills\/updates\?.*$/, (r) => r.fulfill(json({ updates: [] })));
  await page.route(/\/api\/mcp(\?.*)?$/, (r) => r.fulfill(json({ servers: [] })));
}

const browser = await chromium.launch();

// ── 移动 context(390×844):Part 1 / 2 / 4 ──────────────────────────────────
const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
const page = await mobile.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 300)));
await login(page);

console.log("Part 1: 设置页开关(Apple 实测档 51×31 / knob 27 / 行程 20)");
await page.goto(`${ORIGIN}/settings`);
// 移动设置 2026-12-04 起是 push 页（无大标题 h1），以分组容器为就绪锚。
await page.waitForSelector(".sgroup", { timeout: 15000 });
// 诊断开关在「诊断」详情段(root 只读行点入)——推送段开关 disabled 取决于真实
// push 订阅态且点击会真实订阅/退订(副作用),不用。
await page.getByText("诊断日志").first().click();
await page.waitForTimeout(400);
const sw = page.getByRole("switch", { name: /诊断日志/ });
ok((await sw.count()) === 1, "诊断日志开关行在(role=switch,本地态可安全翻转)");
const sw1 = sw.first();
const before = await sw1.evaluate((row) => {
  const track = row.querySelector("span.ml-auto");
  const knob = track?.firstElementChild;
  if (!track || !knob) return null;
  const tr = track.getBoundingClientRect();
  const kr = knob.getBoundingClientRect();
  return {
    tw: Math.round(tr.width),
    th: Math.round(tr.height),
    radius: getComputedStyle(track).borderRadius,
    kw: Math.round(kr.width),
    kh: Math.round(kr.height),
    kcx: kr.left + kr.width / 2,
    checked: row.getAttribute("aria-checked"),
    translate: getComputedStyle(knob).translate,
  };
});
ok(before?.tw === 51 && before?.th === 31, `轨 51×31(实测 ${before?.tw}×${before?.th})`);
// pill = rounded-full:Chromium 把 9999px clamp 报成 3.35544e+07px,等价 r15.5(=h/2)。
ok(
  before?.radius === "15.5px" || Number.parseFloat(before?.radius ?? "0") >= 15.5,
  `轨圆角 pill(渲染 clamp 到 15.5;实测 ${before?.radius})`,
);
ok(before?.kw === 27 && before?.kh === 27, `knob 27×27(实测 ${before?.kw}×${before?.kh})`);
await sw1.click();
await page.waitForTimeout(250);
const after = await sw1.evaluate((row) => {
  const knob = row.querySelector("span.ml-auto")?.firstElementChild;
  const kr = knob?.getBoundingClientRect();
  return {
    kcx: kr ? kr.left + kr.width / 2 : null,
    checked: row.getAttribute("aria-checked"),
    translate: knob ? getComputedStyle(knob).translate : "",
  };
});
ok(
  before && after && before.checked !== after.checked,
  `点行翻转 aria-checked(${before?.checked} → ${after?.checked})`,
);
const shift = before && after ? Math.abs(after.kcx - before.kcx) : 0;
ok(Math.round(shift) === 20, `knob 行程 20px(实测 ${shift.toFixed(1)})`);
ok(
  after?.translate === "20px",
  `on 态 knob translate = 20px(Tailwind v4 独立属性;实测 ${after?.translate})`,
);
// 复原本地态(探针只动自己的数据)。
await sw1.click();
await page.waitForTimeout(200);
const restored = await sw1.getAttribute("aria-checked");
ok(restored === before?.checked, `翻转复原(${restored} = 初态 ${before?.checked})`);

console.log("Part 2: 项目页搜索 .app-search(36 / r14 / 17,glisse 单源)");
await page.goto(`${ORIGIN}/projects`);
await page.waitForSelector(".app-search", { timeout: 15000 });
const searchMetrics = await page.evaluate(() => {
  const el = document.querySelector(".app-search");
  const input = el?.querySelector("input");
  if (!el || !input) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    h: Math.round(r.height),
    radius: cs.borderRadius,
    font: getComputedStyle(input).fontSize,
    w: Math.round(r.width),
    vw: document.documentElement.clientWidth,
  };
});
ok(searchMetrics?.h === 36, `.app-search 高 36(Apple 搜索实测档;实测 ${searchMetrics?.h})`);
ok(
  searchMetrics?.radius === "14px",
  `.app-search 圆角 14（radius.input，实测 ${searchMetrics?.radius}）`,
);
ok(searchMetrics?.font === "17px", `input 字号 17(iOS 正文;实测 ${searchMetrics?.font})`);
ok(
  searchMetrics?.w === searchMetrics?.vw - 32,
  `宽 = 视口 − 32(mx-4;${searchMetrics?.w} = ${searchMetrics?.vw} − 32)`,
);
const input2 = page.locator(".app-search input");
await input2.fill("probe-ctl");
await page.waitForTimeout(300);
// fill = 程序化 focus:glisse 会挂 [data-focus-ring],本批消环保持替换前零环行为。
const ringOff = await page.evaluate(() => {
  const root = document.querySelector(".lg-input.app-search");
  return {
    ring: root?.hasAttribute("data-focus-ring") ?? false,
    outline: root ? getComputedStyle(root).outlineStyle : "",
  };
});
ok(
  ringOff.outline === "none",
  `程序化 focus 零 outline(消环;data-focus-ring=${ringOff.ring} outline=${ringOff.outline})`,
);
ok(
  (await page.locator(".app-search button.lg-input-clear").count()) === 1,
  "有词 → glisse Clear 钮出现(type=search 原生取消键已被 glisse 隐藏)",
);
await page.locator(".app-search button.lg-input-clear").click();
await page.waitForTimeout(300);
ok((await input2.inputValue()) === "", "点 Clear 清空(受控 value 复位,onValueChange 通路)");

console.log("Part 4: 移动文件预览 .fmeta 分段(.lg-segmented 紧凑档 28)");
await setupFileMocks(page);
await page.goto(`${ORIGIN}/projects/proj1?tab=files`);
await page.waitForSelector('[data-mobile-tool="files"]', { timeout: 15000 });
const readmeRow = page.getByText("README.md", { exact: true }).first();
await readmeRow.click();
await page.waitForSelector(".fmeta .lg-segmented", { timeout: 8000 });
const miniSeg = await page.evaluate(() => {
  const seg = document.querySelector(".fmeta .lg-segmented");
  if (!seg) return null;
  const r = seg.getBoundingClientRect();
  const radios = [...seg.querySelectorAll('button[role="radio"]')];
  return {
    h: Math.round(r.height),
    role: seg.getAttribute("role"),
    labels: radios.map((b) => b.textContent?.trim() ?? ""),
  };
});
ok(miniSeg?.h === 28, `.fmeta 紧凑分段高 28(实测 ${miniSeg?.h})`);
ok(miniSeg?.role === "radiogroup", `role = radiogroup(实测 ${miniSeg?.role})`);
ok(
  JSON.stringify(miniSeg?.labels) === JSON.stringify(["渲染", "源码"]),
  `两段 = 渲染|源码(实测 ${JSON.stringify(miniSeg?.labels)})`,
);

// ── 桌面 context(1280×800):Part 3 / 5 ─────────────────────────────────────
const desktop = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
});
const dpage = await desktop.newPage();
dpage.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 300)));
await login(dpage);

console.log("Part 3: 桌面搜索 32/13 + seg4 两档 + 中栏预览分段 28(紧凑档,双端同主体)");
await setupFileMocks(dpage);
await dpage.goto(`${ORIGIN}/files`);
await dpage.waitForSelector(".app-search", { timeout: 15000 });
const dSearch = await dpage.evaluate(() => {
  const el = document.querySelector(".app-search");
  const input = el?.querySelector("input");
  if (!el || !input) return null;
  const r = el.getBoundingClientRect();
  return { h: Math.round(r.height), font: getComputedStyle(input).fontSize };
});
ok(dSearch?.h === 32, `桌面 .app-search 高 32(实测 ${dSearch?.h})`);
ok(dSearch?.font === "13px", `桌面 input 字号 13(macOS 正文;实测 ${dSearch?.font})`);
// 地址栏与搜索框同档（2026-12-03 真机反馈①）：.crumb = radius.input 14。
const crumbGeo = await dpage.evaluate(() => {
  const el = document.querySelector(".crumb");
  if (!el) return null;
  return {
    radius: getComputedStyle(el).borderRadius,
    h: Math.round(el.getBoundingClientRect().height),
  };
});
ok(crumbGeo !== null, "/files 地址栏 .crumb 在场");
ok(
  crumbGeo?.radius === "14px",
  `.crumb 圆角 14（输入档，与同排搜索框同档；实测 ${crumbGeo?.radius}）`,
);
ok(crumbGeo?.h === 34, `.crumb 高 34 未被圆角改动带偏（实测 ${crumbGeo?.h}）`);
// seg4 两档就在 /files 列表页;进 /files/file 后整页换路由会消失,必须在导航前量。
const seg4H = await dpage.evaluate(() => {
  const seg = document.querySelector(".seg4:not(.mini)");
  return seg ? Math.round(seg.getBoundingClientRect().height) : null;
});
ok(seg4H === 32, `.seg4 32(实测 ${seg4H})`);
// 分段档（design_spec §7.8）：容器 12 / 滑块 10（12 − 内缩 2 = 同心）。
const seg4R = await dpage.evaluate(() => {
  const seg = document.querySelector(".seg4:not(.mini)");
  const thumb = seg?.querySelector("span");
  if (!seg || !thumb) return null;
  return {
    container: getComputedStyle(seg).borderRadius,
    thumb: getComputedStyle(thumb).borderRadius,
  };
});
ok(
  seg4R?.container === "12px" && seg4R?.thumb === "10px",
  `.seg4 容器 12 / 滑块 10（实测 ${seg4R?.container} / ${seg4R?.thumb}）`,
);
// 侧栏 seg4.mini（项目/全部）2026-12-07 反馈⑤ 退役——/files mainPage 的 side 不再渲染。
const seg4MiniCount = await dpage.evaluate(
  () => document.querySelectorAll("nav.side .seg4.mini").length,
);
ok(seg4MiniCount === 0, `侧栏 seg4.mini 已退役(实测 ${seg4MiniCount})`);
// 中栏 file tab 预览(FilePreviewPane desktop 档,mini → sm 28):/files 根 → proj1 → README.md。
await dpage.locator("main .setrow", { hasText: "proj1" }).first().click();
await dpage.waitForTimeout(900);
await dpage.getByText("README.md", { exact: true }).first().click();
await dpage.waitForSelector(".lg-segmented", { timeout: 8000 });
const dSeg = await dpage.evaluate(() => {
  const seg = document.querySelector(".lg-segmented");
  if (!seg) return null;
  const r = seg.getBoundingClientRect();
  return {
    h: Math.round(r.height),
    role: seg.getAttribute("role"),
    size: seg.getAttribute("data-size"),
  };
});
ok(dSeg?.h === 28, `桌面中栏预览分段高 28(紧凑档 sm;实测 ${dSeg?.h})`);
ok(dSeg?.role === "radiogroup", `桌面分段 role = radiogroup(实测 ${dSeg?.role})`);
const cmBefore = await dpage.locator(".cm-editor").count();
ok(cmBefore === 0, "渲染态无源码画布");
await dpage.locator(".lg-segmented button[role=radio]", { hasText: "源码" }).first().click();
await dpage.waitForSelector(".cm-editor", { timeout: 8000 });
ok(true, "点「源码」→ CodeMirror 只读画布(切换通路)");

console.log("Part 5: 外观 detail 勾选列表(2026-12-04 换代) + .lg-switch = 0");
// 外观 detail(root 行点入):设置值勾选列表(Apple Settings 原生形态);seg4 两档已在
// Part 3 量过——子视图切换器保留自绘,设置内不再有 .segc(满宽三段分段退役)。
await dpage.goto(`${ORIGIN}/settings`);
// 设置 push 化后（2026-12-04）该路由全视口无大标题 h1，以分组容器为就绪锚。
await dpage.waitForSelector(".sgroup", { timeout: 15000 });
await dpage.getByText("外观跟随系统").first().click();
await dpage.waitForTimeout(500);
const themeGroup = dpage.locator('[aria-label="外观"][role="radiogroup"]');
ok((await themeGroup.count()) === 1, "外观 detail = 勾选列表(radiogroup 在场)");
ok(
  (await themeGroup.locator("button[role=radio]").count()) === 3,
  "外观勾选列表 = 3 行(跟随系统/明亮/暗黑)",
);
const checkedCount = await themeGroup.locator("button[role=radio][aria-checked=true]").count();
ok(checkedCount === 1, `恰 1 行勾选(实测 ${checkedCount})`);
// 点「暗黑」→ data-theme 真实切换 + ✓ 移动(即时生效,留页);探针只动浏览器本地态,复原。
const beforeTheme = await dpage.evaluate(() => document.documentElement.getAttribute("data-theme"));
await themeGroup.locator("button[role=radio]", { hasText: "暗黑" }).click();
await dpage.waitForTimeout(400);
const afterTheme = await dpage.evaluate(() => document.documentElement.getAttribute("data-theme"));
ok(beforeTheme !== afterTheme, `点暗黑 → data-theme 真实切换(${beforeTheme} → ${afterTheme})`);
ok(
  (await themeGroup
    .locator("button[role=radio]", { hasText: "暗黑" })
    .getAttribute("aria-checked")) === "true",
  "✓ 移动到暗黑行(aria-checked,留页不返回)",
);
ok((await dpage.locator(".segc").count()) === 0, "设置内 .segc = 0(勾选列表取代满宽分段)");
await themeGroup.locator("button[role=radio]", { hasText: "跟随系统" }).click();
await dpage.waitForTimeout(300);
const restoredTheme = await dpage.evaluate(() =>
  document.documentElement.getAttribute("data-theme"),
);
ok(restoredTheme === beforeTheme, `复原 data-theme(${restoredTheme} = 初态 ${beforeTheme})`);
const lgSwitch = await dpage.evaluate(() => document.querySelectorAll(".lg-switch").length);
ok(lgSwitch === 0, `.lg-switch 全仓 0(glisse 开关明示未换,实测 ${lgSwitch})`);

await browser.close();
console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
process.exit(failCount > 0 ? 1 : 0);
