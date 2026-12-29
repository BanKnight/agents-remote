// M7 设置与登录探针（v2 M7：07 设置页五组 / 06 登录页完整态 / 退出登录）。
//
// 覆盖单测验不到的真实浏览器行为（DOM 几何硬数据，禁截图）：
//   Part 1 07 设置 root：五组结构（.sect 组标题 ×4 + .sgroup ×4 + .logout）+ 值行内容
//     （外观/语言三态值、Claude 激活预设名、项目级 Pi 凭证数 ok 绿、自动重试真实默认值 3 次
//      60 秒 mono 文案、服务器 host mono）+ .setrow 几何 ≥44px + `.back` 返回文字「项目」。
//   Part 2 设置 detail：外观/语言行 → general detail（语言 = 勾选列表三态，2026-12-04
//     换代取代 .segc）→ 语言切 en → UI 文案变英文（真实语言切换）→ 切回中文；
//     Claude 行 → claude detail；`.back` 文字变「设置」→ 回 root。
//   Part 3 退出登录：点 .logout → useConfirm Alert（danger 红字 + 几何）→ 取消不登出 →
//     确认 → POST /api/auth/logout 恰 1 次 + 清 auth_ok + 回登录帧。
//   Part 4 06 登录页：密码错误 → 输入框 border-error 描红 + aria-invalid + 行内提示；
//     断网（auth/me 500）→ 错误帧 + 「重试连接」按钮 → 点后重试变成功进应用。
//
// 全 mock API（无真实数据创建/删除）；密码自读不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-v2-m7-settings-auth.mjs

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

function json(body, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

const SETTINGS = {
  settings: {
    runtimes: {
      claude: {
        presets: [
          {
            id: "p1",
            label: "Anthropic 官方",
            baseUrl: "https://api.anthropic.com",
            apiKeyMasked: "sk-ant-…abcd",
            modelMapping: { default: "sonnet", opus: "opus", sonnet: "sonnet", haiku: "haiku" },
          },
        ],
        activePresetId: "p1",
        enable1mContext: false,
        effort: "high",
        autoCompactWindow: "auto",
      },
      // 旧 runtimes.pi（全局聊天 Pi presets/firecrawl）已随 settings v6 退役，fixture 不再带。
      acp: {},
    },
    skills: { sources: [] },
  },
};

// 请求记录。
let logoutPosts = 0;
/** auth/me 首轮 500（模拟断网），点「重试连接」后转成功。 */
let authMeFail = false;
let authMeCalls = 0;
/** 登录态（auth/me 回显）：login 成功置 true、logout 置 false——真实登录帧流转。 */
let authed = false;
/** 登录密码错误一次（后续正确）——Part 4 描红断言用。 */
let loginShouldFail = false;
/** logout 500（失败路径）：行内错误提示 + 不清 auth_ok + 留在应用。 */
let logoutShouldFail = false;

async function setupMocks(page) {
  await page.route("**/api/projects", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill(json([{ name: "proj1", path: "/p/proj1" }]));
    return r.fulfill(json({ ok: true }));
  });
  await page.route("**/api/overview", (r) =>
    r.fulfill(json({ projectNames: ["proj1"], instances: [] })),
  );
  await page.route("**/api/settings", (r) => r.fulfill(json(SETTINGS)));
  await page.route("**/api/agent-providers", (r) => r.fulfill(json({ providers: [] })));
  // root Pi 行值位读项目级配置（Step 2）：1 个凭证 → 「1 个凭证」+ ok 绿。
  await page.route("**/api/pi/config", (r) =>
    r.fulfill(
      json({
        agentDir: "/tmp/probe-pi-agent",
        credentials: [{ providerId: "anthropic", type: "api_key" }],
        providers: [],
        models: {},
        modelsJsonValid: true,
      }),
    ),
  );
  await page.route("**/api/auth/me", (r) => {
    authMeCalls++;
    if (authMeFail) return r.fulfill(json({ error: { code: "X", message: "offline" } }, 500));
    return r.fulfill(json({ authenticated: authed }));
  });
  await page.route("**/api/auth/login", (r) => {
    if (loginShouldFail)
      return r.fulfill(json({ error: { code: "INVALID_PASSWORD", message: "密码错误" } }, 401));
    authed = true;
    return r.fulfill(
      json({ ok: true, token: "tok", expiresAt: new Date(Date.now() + 864e5).toISOString() }),
    );
  });
  await page.route("**/api/auth/logout", (r) => {
    logoutPosts++;
    if (logoutShouldFail) return r.fulfill(json({ error: { code: "X", message: "x" } }, 500));
    authed = false;
    return r.fulfill(json({ ok: true }));
  });
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
}

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(1200);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  locale: "zh-CN",
});
const page = await ctx.newPage();
await setupMocks(page);
await login(page);

// ── Part 1: 07 设置 root 五组 ──────────────────────────────────────────────
console.log("Part 1: 07 设置 root（五组结构 + 值行 + 几何）");
await page.goto(`${ORIGIN}/settings`);
await page.waitForSelector(".sgroup", { timeout: 10000 });
const sectTexts = await page.locator('span[role="heading"]').allTextContents();
ok(sectTexts.length === 4, `段标题 = 4（通用/RUNTIME/自动重试/服务器；实际 ${sectTexts.length}）`);
ok(sectTexts[0] === "通用", "① 通用");
ok(sectTexts[1].includes("RUNTIME 预设"), "② RUNTIME 预设");
ok(sectTexts[2].includes("自动重试默认"), "③ 自动重试默认");
ok(sectTexts[3] === "服务器", "④ 服务器");
ok((await page.locator(".sgroup").count()) === 4, ".sgroup 组容器 = 4");
ok((await page.locator(".logout").count()) === 1, "退出登录钮 = 1");

// 值行：外观/语言三态值（默认跟随系统）+ Claude 激活预设名 + 项目级 Pi 凭证数 + 自动重试真实默认值。
// 值文本统一去尾 ›（chevron 在 .v 内，07 原型同构）。
const stripAr = (s) => s.replace(/›\s*$/, "").trim();
const group1 = page.locator(".sgroup").nth(0);
ok((await group1.locator(".setrow").count()) === 3, "通用组 = 3 行（外观/语言/诊断日志）");
const g1v = (await group1.locator(".setrow .v").allTextContents()).map(stripAr);
ok(g1v[0] === "跟随系统" && g1v[1] === "跟随系统", "外观/语言默认值 = 跟随系统");
const group2 = page.locator(".sgroup").nth(1);
ok((await group2.locator(".setrow").count()) === 4, "RUNTIME 组 = 4 行（Claude/Pi/ACP/Codex）");
ok(
  (await page.locator(".setrow", { hasText: "Firecrawl" }).count()) === 0,
  "反向锁：root 无 Firecrawl 行（旧功能已删）",
);
const g2v = (await group2.locator(".setrow .v").allTextContents()).map(stripAr);
ok(g2v[0] === "Anthropic 官方", "Claude 行 = 激活预设名");
ok(g2v[1] === "1 个凭证", "Pi 行 = 项目级凭证数（mock 1 个凭证）");
ok(
  (await group2.locator(".setrow").nth(1).locator(".v").getAttribute("class"))?.includes("ok") ===
    true,
  "Pi 行有凭证 = ok 绿",
);
ok(g2v[2] === "未配置", "ACP 行 = 未配置（mock acp 无凭据）");
const group3 = page.locator(".sgroup").nth(2);
const g3v = await group3.locator(".setrow .v").allTextContents();
const g3labels = await group3.locator(".setrow").allTextContents();
ok(g3labels[0].includes("次数上限"), `首行标签 = 次数上限（07 原型；实际「${g3labels[0]}」）`);
ok(g3v[0] === "3 次", `次数上限 = 真实默认 3 次（实际「${g3v[0]}」）`);
ok(g3v[1].includes("60 秒"), `重试间隔 = 真实默认 60 秒（实际「${g3v[1]}」）`);
ok(g3v[1].includes("30 分钟"), `重试间隔含真实窗口 30 分钟（实际「${g3v[1]}」）`);
ok(g3v[1].includes("指数退避") === false, "禁编造「指数退避」字样（无此机制）");
ok(
  (await group3.locator(".setrow").nth(2).locator(".v").getAttribute("class"))?.includes("mono") ===
    true,
  "重发文案 = mono 值",
);
ok(g3v[2].includes("请继续"), "重发文案含真实默认文案");
const group4 = page.locator(".sgroup").nth(3);
// `.ar` › chevron：可进 detail 的行（通用/RUNTIME）有，静态行（自动重试/PWA/host）无——07 原型。
ok((await group1.locator(".setrow .ar").count()) === 3, "通用组 3 行均带 › chevron");
ok((await group2.locator(".setrow .ar").count()) === 4, "RUNTIME 组 4 行均带 › chevron");
ok((await group3.locator(".setrow .ar").count()) === 0, "自动重试组静态行无 ›");
ok(
  (await group4.locator(".setrow .ar").count()) === 0,
  "服务器组静态行无 ›（多服务器不做，§6.8-4）",
);
ok(
  (await group4.locator(".setrow").nth(0).textContent())?.includes(
    ORIGIN.replace("http://", ""),
  ) === true,
  "服务器行 = 当前 host",
);
// 几何：.setrow 高 ≥44px；.logout 高 ≥44px。
const rowBox = await page.locator(".setrow").first().boundingBox();
ok(rowBox !== null && rowBox.height >= 44, `.setrow 几何高 ≥44px（实际 ${rowBox?.height}）`);
const logoutBox = await page.locator(".logout").boundingBox();
ok(logoutBox !== null && logoutBox.height >= 44, `.logout 几何高 ≥44px`);
// chevron 列贴右缘对齐（2026-10-20 真机反馈「箭头位置五花八门」）：.ar 提出 .v 作 flex
// 尾部子元素后，所有带箭头行的 .ar 右缘必须全等（iOS grouped list 铁律）。
const arRights = await page.evaluate(() =>
  [...document.querySelectorAll(".sgroup .setrow .ar")].map(
    (el) => el.getBoundingClientRect().right,
  ),
);
ok(
  arRights.length >= 6 && Math.max(...arRights) - Math.min(...arRights) < 0.5,
  `chevron 列贴右缘对齐（${arRights.length} 行，right 极差 ${arRights.length ? (Math.max(...arRights) - Math.min(...arRights)).toFixed(2) : "n/a"}px < 0.5）`,
);
// 箭头 svg 垂直居中于行（span.ar display:flex 消 svg baseline 下沉）。
const arV = await page.evaluate(() => {
  const ar = document.querySelector(".sgroup .setrow .ar");
  const a = ar.getBoundingClientRect();
  const r = ar.closest(".setrow").getBoundingClientRect();
  return { arMid: a.y + a.height / 2, rowMid: r.y + r.height / 2 };
});
ok(
  Math.abs(arV.arMid - arV.rowMid) < 1,
  `箭头垂直居中于行（|Δmid| ${Math.abs(arV.arMid - arV.rowMid).toFixed(2)}px < 1）`,
);
// 分隔线规则（iOS grouped list，2026-12-04 全站统一）：行首图标列不参与分隔——
// 有图标行 ::before left = 16 + 29 + 12 = 57px；无图标行更长 = 16px（右端恒贴卡缘）。
const seps = await page.evaluate(() =>
  [...document.querySelectorAll(".sgroup .setrow")]
    .map((el) => {
      const s = getComputedStyle(el, "::before");
      return {
        hasIcon: Boolean(el.querySelector(":scope > .sicon")),
        left: s.left,
        height: s.height,
      };
    })
    .filter((x) => x.height === "1px"),
);
const iconSeps = seps.filter((x) => x.hasIcon);
const plainSeps = seps.filter((x) => !x.hasIcon);
ok(iconSeps.length > 0, `存在带图标行分隔线样本（${iconSeps.length}）`);
// 设置组当前全部行都有行首图标（无图标行样本由 probe-grouped-list-seps 的插件市场行覆盖）。
ok(
  iconSeps.every((x) => x.left === "57px"),
  `图标行分隔线左缩 57（图标列 29 + 间距 12 + 内边距 16；got ${[...new Set(iconSeps.map((x) => x.left))].join(",")}）`,
);
ok(
  plainSeps.every((x) => x.left === "16px"),
  `无图标行分隔线更长 = 16（got ${[...new Set(plainSeps.map((x) => x.left))].join(",")}）`,
);
// root 态无 header .back（2026-10-11 边距统筹：root = LargeTitleRow 一级 tab 大标题，
// 「‹ 项目」back 退役；.back 样式断言挪 Part 2 detail 态）。
// 几何/样式硬数据（design review 建议补）：.sgroup 圆角/底/描边、.sect 字号与墨色、
// .logout 圆角与 danger 色、.back 主色 15px。
const sgStyle = await page
  .locator(".sgroup")
  .first()
  .evaluate((el) => {
    const s = getComputedStyle(el);
    return { radius: s.borderRadius, bg: s.backgroundColor, border: s.borderTopColor };
  });
ok(sgStyle.radius === "20px", `.sgroup radius 20px（实际 ${sgStyle.radius}）`);
ok(sgStyle.border !== "rgba(0, 0, 0, 0)", ".sgroup 有描边色（--sep）");
// P1-1 真根因断言：组卡片底必须与滚动容器底**不同**（同色则卡片隐形只剩描边）。
const scrollerBg = await page
  .locator(".sgroup")
  .first()
  .evaluate((el) => {
    const scroller = el.closest(".overflow-y-auto");
    return scroller ? getComputedStyle(scroller).backgroundColor : "none";
  });
ok(sgStyle.bg !== scrollerBg, `组卡片底 ≠ 页面底（卡片 ${sgStyle.bg} vs 底 ${scrollerBg}）`);
const sectStyle = await page
  .locator('span[role="heading"]')
  .first()
  .evaluate((el) => {
    const s = getComputedStyle(el);
    return { size: s.fontSize, weight: s.fontWeight };
  });
ok(sectStyle.size === "20px", `段标题 20px（title-3）（实际 ${sectStyle.size}）`);
ok(sectStyle.weight === "600", "段标题字重 600");
const logoutStyle = await page.locator(".logout").evaluate((el) => {
  const s = getComputedStyle(el);
  return { radius: s.borderRadius, color: s.color, weight: s.fontWeight, size: s.fontSize };
});
ok(logoutStyle.radius === "999px", ".logout radius pill 999px");
ok(logoutStyle.weight === "600", ".logout 字重 600");
ok(logoutStyle.size === "15px", ".logout 字号 15px");
const dangerHex = await page.evaluate(() =>
  getComputedStyle(document.documentElement).getPropertyValue("--c-danger").trim(),
);
ok(logoutStyle.color !== "rgb(0, 0, 0)", `.logout 红字有实色（--c-danger=${dangerHex}）`);

// ── Part 2: 设置 detail（general 语言三态 + claude） ────────────────────────
console.log("Part 2: 设置 detail（通用语言三态真实切换 + back 文字）");
await group1.locator(".setrow").nth(1).click();
await page.waitForTimeout(500);
// 2026-12-04 真机反馈②：语言 detail = 勾选列表（Apple Settings 原生形态，取代满宽
// `.segc` 三段分段）——role=radiogroup + role=radio 行 + 选中行 ✓。
const langGroup = page.locator('[aria-label="语言"][role="radiogroup"]');
ok((await langGroup.count()) === 1, "语言 detail = 勾选列表（radiogroup，外观为独立 detail）");
ok(
  (await langGroup.locator("button[role=radio]").count()) === 3,
  "语言勾选列表 = 3 行（跟随系统/中文/English）",
);
ok(
  (await langGroup.locator("button[role=radio][aria-checked=true]").count()) === 1,
  "恰有 1 行勾选（aria-checked=true）",
);
ok((await page.locator(".segc").count()) === 0, "设置内已无 .segc 分段（勾选列表取代）");
// 顶部导航换代（2026-12-01）：iOS 文字返回 = MobileNavBar 内 button（aria-label「设置」）。
const settingsBack = page.locator('[data-nav-bar] button[aria-label="返回"]');
ok(
  (await settingsBack.textContent()) === "" && (await settingsBack.count()) === 1,
  "返回为 icon-only 胶囊（2026-12-01 导航换代，无文字）",
);
ok((await page.getByText("语言").count()) >= 1, "语言段标题可见");
// 语言三态：切 English → UI 文案变英文（真实切换，非仅状态）。
await langGroup.locator("button[role=radio]", { hasText: "English" }).click();
await page.waitForTimeout(400);
ok((await page.getByText("Language").count()) >= 1, "切 English 后文案变英文（真实语言切换）");
// 切回中文（localStorage 已写 en；显式切回）。
await page
  .locator('[aria-label="Language"][role="radiogroup"] button[role=radio]', { hasText: "中文" })
  .click();
await page.waitForTimeout(400);
ok((await page.getByText("语言").count()) >= 1, "切回中文生效");
// 回 root → 点 Claude 行进 claude detail。
await settingsBack.click();
await page.waitForTimeout(500);
await page.locator(".sgroup").nth(1).locator(".setrow").nth(0).click();
await page.waitForTimeout(500);
ok(
  (await page.locator("[data-nav-title]").first().textContent()) === "Claude 运行时",
  "Claude 行 → claude detail（标题 = Claude 运行时）",
);
// Claude 预设区几何（2026-10-20 iOS grouped 对齐批）：箭头 chevron SVG 14px（原字符「›」
// 12px 太弱难辨，真机反馈）+ 与值 6px 间距 + 值列 max-width 截断 + 行呼吸 py 12px。
const cta = await page.evaluate(() => {
  const rows = [...document.querySelectorAll(".sgroup .setrow")];
  const preset = rows.find((r) => r.textContent?.includes("激活预设"));
  const ar = preset?.querySelector(".ar");
  if (!preset || !ar) return null;
  const svg = ar.querySelector("svg");
  const sr = svg?.getBoundingClientRect();
  const v = preset.querySelector(".v");
  return {
    svgW: sr ? Math.round(sr.width) : 0,
    svgH: sr ? Math.round(sr.height) : 0,
    // .ar 已提出 .v（贴行右缘）；值-箭头间距 = .v 的 margin-right。
    vMr: getComputedStyle(v).marginRight,
    arRight: ar.getBoundingClientRect().right,
    // 出血行盒（2026-12-04）：行贴卡缘，内容右缘 = 卡右 - 行 padding-inline 16。
    cardRight: preset.closest(".sgroup")?.getBoundingClientRect().right ?? 0,
    vMaxW: getComputedStyle(v).maxWidth,
    py: getComputedStyle(preset.closest("button") ?? preset).paddingTop,
  };
});
ok(cta !== null, "Claude detail 激活预设行在场");
ok(
  cta?.svgW === 14 && cta?.svgH === 14,
  `箭头 chevron SVG 14×14（实测 ${cta?.svgW}×${cta?.svgH}）`,
);
ok(cta?.vMr === "6px", `值-箭头间距 = .v margin-right 6px（实测 ${cta?.vMr}）`);
// 箭头贴内容右缘（.ar flex 尾部子元素）。出血行盒贴卡缘后，内容右缘 = 卡右 - 16
// （行 padding-inline 回移；内容位置与出血前一致，变的只是行盒背景面）。
ok(
  cta !== null && Math.abs(cta.cardRight - cta.arRight - 16) < 0.5,
  `箭头贴内容右缘（卡右-箭头 right 差 ${cta ? Math.abs(cta.cardRight - cta.arRight - 16).toFixed(2) : "n/a"}px，应 0）`,
);
// computed max-width 百分比不解析成 px（返回指定值 "60%"），按百分比断言。
ok(cta?.vMaxW === "60%", `值列 max-width 60% 截断在场（实测 ${cta?.vMaxW}）`);
ok(cta?.py === "12px", `行呼吸 py 12px（实测 ${cta?.py}）`);
// 值列不被 flex 收缩压缩（2026-10-20 真机反馈「值很多被截断」：label 列 basis=hint
// max-content 曾把值压到 17px）——短值必须完整显示（scrollWidth == 宽度）。
const vClipped = await page.evaluate(() =>
  [...document.querySelectorAll(".sgroup .setrow .v")]
    .filter((v) => (v.textContent ?? "").trim().length > 0)
    .map((v) => ({
      text: (v.textContent ?? "").trim(),
      clipped: v.scrollWidth > v.getBoundingClientRect().width + 1,
    })),
);
ok(
  vClipped.length >= 2 && vClipped.every((x) => !x.clipped),
  `detail 值列无截断（${vClipped.map((x) => `${x.text}:${x.clipped ? "截断" : "完整"}`).join(" / ")}）`,
);
// 返回样式断言（样式规格不变；chevron 由 CSS ::before 伪元素改为 Lucide chevron-left svg，
// frontend-notes §15 单轨）。
const backStyle = await page.locator('[data-nav-bar] button[aria-label="返回"]').evaluate((el) => {
  const svg = el.querySelector("svg");
  return {
    h: Math.round(el.getBoundingClientRect().height),
    svgW: svg ? Math.round(svg.getBoundingClientRect().width) : null,
    svgStroke: svg ? getComputedStyle(svg).strokeWidth : null,
  };
});
ok(backStyle.h === 44, `返回命中高 44（实际 ${backStyle.h}）`);
ok(backStyle.svgW === 20, `返回 chevron svg 20px（实际 ${backStyle.svgW}）`);
await page.locator('[data-nav-bar] button[aria-label="返回"]').click();
await page.waitForTimeout(400);

// ── Part 3: 退出登录（确认 Alert + API 调用） ───────────────────────────────
// 2026-12-08 浮层对齐批起 useConfirm 双端同款 = glisse Dialog（原生 <dialog class="lg-dialog">，
// 默认不写 role、关闭只移除 open 属性——frontend-notes §45；danger 档 dismissible={false}
// 才得到 role="alertdialog"）。
console.log("Part 3: 退出登录（useConfirm Alert → POST /api/auth/logout）");
await page.locator(".logout").click();
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
ok(
  (await page.locator("dialog.lg-dialog[open] .lg-dialog-title").textContent())?.includes(
    "退出登录",
  ) === true,
  "退出确认 Alert 标题",
);
ok(
  (await page.locator("dialog.lg-dialog[open]").getAttribute("role")) === "alertdialog",
  "破坏性确认 = role=alertdialog（dismissible={false}）",
);
// glisse Button 在按钮内部还渲染一个装饰性 `<button inert aria-hidden>`（玻璃折射层），
// CSS `button` 选择器会双命中、textContent 也翻倍（"取消取消"）——一律 getByRole 定位
// （inert/aria-hidden 不进可访问性树）。语义注入 = `data-destructive`；非 filled 档 =
// 86% 红底 + 白字（不是红字，与旧 ActionButton 的「红字玻璃钮」不同）。
const confirmBtn = page.locator("dialog.lg-dialog[open]").getByRole("button", { name: "退出登录" });
const confirmStyle = await confirmBtn.evaluate((n) => ({
  destructive: n.hasAttribute("data-destructive"),
  bg: getComputedStyle(n).backgroundColor,
}));
// 色值按语义判定（红系：R≈1、G/B 远低于 R）——写死逐分量数值会在 glisse
// 透明度合成微漂时过期（0.2196→0.2314 基线 fail 实证，2026-12-19）。
const bgNums = confirmStyle.bg.match(/[\d.]+/g)?.map(Number) ?? [];
ok(
  confirmStyle.destructive &&
    bgNums.length >= 3 &&
    bgNums[0] > 0.9 &&
    bgNums[1] < 0.4 &&
    bgNums[2] < 0.4,
  `Alert 确认钮 = destructive 红系底（实测 ${confirmStyle.bg}）`,
);
ok(
  (await page.locator("dialog.lg-dialog[open]").textContent())?.includes("服务端数据") === true,
  "Alert 文案说明「服务端数据不受影响」",
);
// 取消：不登出。
await page.locator("dialog.lg-dialog[open]").getByRole("button", { name: "取消" }).click();
await page.waitForTimeout(700);
ok(logoutPosts === 0, "取消后未调 logout API");
ok(page.url().endsWith("/settings"), "取消后仍在设置页");
// 失败路径（security review P2）：登出 API 500 → 行内错误提示 + 不清 auth_ok + 留在应用。
logoutShouldFail = true;
await page.locator(".logout").click();
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
await page.locator("dialog.lg-dialog[open]").getByRole("button", { name: "退出登录" }).click();
await page.waitForTimeout(1200);
ok((await page.getByText("退出登录失败").count()) === 1, "登出失败: 行内错误提示可见");
ok(
  (await page.evaluate(() => localStorage.getItem("auth_ok"))) !== null,
  "登出失败: 保留 auth_ok（不清免登标记）",
);
ok((await page.locator(".logout").count()) === 1, "登出失败: 留在设置页（未回登录帧）");
logoutShouldFail = false;

// 确认：调 API + 回登录帧。
await page.locator(".logout").click();
await page.waitForSelector("dialog.lg-dialog[open]", { timeout: 5000 });
await page.locator("dialog.lg-dialog[open]").getByRole("button", { name: "退出登录" }).click();
await page.waitForTimeout(1200);
ok(logoutPosts === 2, `POST /api/auth/logout 失败+成功共 2 次（实际 ${logoutPosts}）`);
ok((await page.locator('input[type="password"]').count()) === 1, "登出后回登录帧（密码框可见）");
ok(
  (await page.evaluate(() => localStorage.getItem("auth_ok"))) === null,
  "登出清 auth_ok 免登标记",
);

// ── Part 4: 06 登录页完整态（描红 + 断网重试） ──────────────────────────────
console.log("Part 4: 06 登录页（密码描红 + 断网重试连接）");
loginShouldFail = true;
await page.getByLabel("访问密码").fill("wrong-password");
await page.getByRole("button", { name: "登录" }).click();
await page.waitForTimeout(900);
const pwInput = page.locator('input[type="password"]');
ok((await pwInput.getAttribute("aria-invalid")) === "true", "密码错: aria-invalid=true");
ok(
  (await pwInput.getAttribute("class"))?.includes("border-error") === true,
  "密码错: 输入框 border-error 描红",
);
ok((await page.getByText("登录失败").count()) >= 1, "密码错: 行内提示可见（客户端 i18n 文案）");
// 断网：auth/me 500 → **保留登录帧**、主按钮换「重试连接」（spec §3.1，非独立错误帧）。
loginShouldFail = false;
authMeFail = true;
const beforeRetry = authMeCalls;
await page.reload();
await page.waitForTimeout(1500);
const retryBtn = page.getByRole("button", { name: "重试连接" });
ok((await retryBtn.count()) === 1, "断网: 「重试连接」按钮出现");
ok((await page.getByText("无法验证访问权限").count()) === 1, "断网: 错误说明文案可见");
ok(
  (await page.locator('input[type="password"]').count()) === 1,
  "断网: 密码框仍在（登录帧保留，非独立错误帧）",
);
// 点重试前先放开 mock，验证重试真的恢复应用（非死页）。
authMeFail = false;
await retryBtn.click();
await page.waitForTimeout(1500);
ok(authMeCalls > beforeRetry, "点重试触发 auth/me 重查");
// 重试成功（authed=false → 正常登录帧）：重试按钮消失、回主按钮。
ok(
  (await page.getByRole("button", { name: "重试连接" }).count()) === 0,
  "重试成功后「重试连接」消失（回主按钮）",
);
ok((await page.getByRole("button", { name: "登录" }).count()) === 1, "重试成功后回登录主按钮");

// ── 汇总 ───────────────────────────────────────────────────────────────────
console.log(`\n${passCount} pass, ${failCount} fail`);
await browser.close();
process.exit(failCount > 0 ? 1 : 0);
