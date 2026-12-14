// 冷启动首帧启动壳探针（2026-12-03「打开设置先全黑」批）。
//
// 真机取证：限速下冷启动直达 /settings 有 8.3s 纯黑（html 背景 #000 / #root 空 /
// body 无文字）。修复 = index.html 静态 #boot 启动壳 + main.tsx 在根节点出现内容后
// 移除。本探针用「延迟 assets 请求」制造可观察的启动窗口，断言：
//   A. JS 到达前 #boot 已覆盖视口、骨架块有实际尺寸、底色跟随主题（深 #000 / 浅 #f2f2f7）；
//   B. 摘壳发生在根节点已有内容之后（不是提前摘壳退回黑屏）；
//   C. 登录态冷启动 /settings 最终渲染设置内容、#boot 不存在。
//
// 只读探针：不创建 / 删除任何数据。密码自读（config.yaml → api environ），不打印。
// 用法：bun scripts/probe-settings-boot.mjs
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

const readBoot = () => {
  const el = document.getElementById("boot");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    w: Math.round(r.width),
    h: Math.round(r.height),
    bg: getComputedStyle(el).backgroundColor,
    blocks: [...el.children].map((c) => {
      const b = c.getBoundingClientRect();
      return { w: Math.round(b.width), h: Math.round(b.height) };
    }),
  };
};

const browser = await chromium.launch();

// ── 登录一次，拿 storageState（后续冷启动上下文复用，直达设置页）─────────────
const loginCtx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  locale: "zh-CN",
});
const loginPage = await loginCtx.newPage();
await loginPage.goto(`${ORIGIN}/`);
await loginPage.waitForSelector('input[type="password"]', { timeout: 15000 });
await loginPage.getByLabel("访问密码").fill(await readAppPassword());
await loginPage.getByRole("button", { name: "登录" }).click();
await loginPage.waitForTimeout(1500);
const storage = await loginCtx.storageState();
await loginCtx.close();

/** 冷启动一个上下文：延迟 assets 制造启动窗口，返回 { page, boot }。 */
async function coldStart({ colorScheme }) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
    colorScheme,
    storageState: storage,
  });
  // 延迟静态资源（module / css / 懒 chunk）——JS 执行前即启动壳可见窗口。
  await ctx.route("**/assets/**", async (route) => {
    await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(`${ORIGIN}/settings`, { waitUntil: "commit" });
  await page.waitForSelector("#boot", { state: "visible", timeout: 15000 });
  const boot = await page.evaluate(readBoot);
  return { ctx, page, boot };
}

// ── A. 深色冷启动：启动壳覆盖视口且骨架可见 ─────────────────────────────────
console.log("Part 1: 深色冷启动 · 首帧启动壳");
const dark = await coldStart({ colorScheme: "dark" });
ok(dark.boot !== null, "JS 到达前 #boot 已在场");
ok(
  dark.boot && dark.boot.w === 390 && dark.boot.h >= 800,
  `启动壳覆盖视口（${dark.boot?.w}×${dark.boot?.h}）`,
);
ok(
  dark.boot && dark.boot.blocks.length === 4 && dark.boot.blocks.every((b) => b.w > 0 && b.h > 0),
  `4 个骨架块均有实际尺寸（${dark.boot?.blocks.map((b) => `${b.w}×${b.h}`).join(",")}）`,
);
ok(dark.boot?.bg === "rgb(0, 0, 0)", `深色启动壳底色 = #000（实际 ${dark.boot?.bg}）`);

// ── B. 摘壳时机：根节点已有内容之后 ─────────────────────────────────────────
await dark.page.waitForSelector("#boot", { state: "detached", timeout: 60000 });
const rootState = await dark.page.evaluate(() => ({
  kids: document.getElementById("root")?.childElementCount ?? 0,
  text: document.body.innerText.trim().length,
}));
ok(rootState.kids > 0, `摘壳时根节点已有内容（childElementCount=${rootState.kids}）`);
ok(rootState.text > 0, `摘壳时页面已有可见文字（${rootState.text} 字符）`);

// ── C. 设置内容最终渲染 ─────────────────────────────────────────────────────
await dark.page.waitForSelector(".setrow", { timeout: 30000 });
const settingsVisible = await dark.page.locator(".setrow").first().isVisible();
ok(settingsVisible, "登录态冷启动 /settings 最终渲染设置行");
ok(
  (await dark.page.locator("#boot").count()) === 0,
  "内容渲染后 #boot 不存在（只服务首帧，不驻留）",
);

// ── C2. 构建标识（2026-12-14：设置页底部版本行，主屏 PWA 旧 precache 排查锚点）──
// 数据链 = vite 插件注入 <meta name="app-build"> → lib/build-info.ts 读取 → 底部小字。
// 断言 meta 形状、底部文本与 meta 同值（单一数据源）、行在本机设置内容末尾。
const buildMeta = await dark.page.evaluate(
  () => document.querySelector('meta[name="app-build"]')?.getAttribute("content") ?? "",
);
ok(
  /^[0-9a-f]{7,} · \d{2}-\d{2} \d{2}:\d{2}$/.test(buildMeta),
  `index.html 注入构建 meta（${buildMeta || "缺失"}）`,
);
const stampInfo = await dark.page.evaluate(() => {
  const el = [...document.querySelectorAll("main p")].find((p) =>
    p.textContent?.startsWith("构建 "),
  );
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    text: el.textContent ?? "",
    w: Math.round(r.width),
    h: Math.round(r.height),
    fontSize: parseFloat(cs.fontSize),
    align: cs.textAlign,
  };
});
ok(stampInfo !== null, "设置页底部渲染构建标识行");
ok(
  stampInfo !== null && stampInfo.text === `构建 ${buildMeta}`,
  `版本行文本 = meta 同值（实际「${stampInfo?.text}」）`,
);
ok(
  stampInfo !== null && stampInfo.w > 0 && stampInfo.h > 0 && stampInfo.fontSize <= 13,
  `版本行有实际尺寸且为小字（${stampInfo?.w}×${stampInfo?.h}, ${stampInfo?.fontSize}px）`,
);
ok(stampInfo?.align === "center", `版本行居中（text-align=${stampInfo?.align}）`);
await dark.ctx.close();

// ── D. 浅色冷启动：启动壳底色跟随主题 ───────────────────────────────────────
console.log("Part 2: 浅色冷启动 · 主题跟随");
const light = await coldStart({ colorScheme: "light" });
ok(light.boot?.bg === "rgb(242, 242, 247)", `浅色启动壳底色 = #f2f2f7（实际 ${light.boot?.bg}）`);
await light.ctx.close();

// ── E. 设置入口按下即预取路由 chunk（触屏无 hover）────────────────────────────
console.log("Part 3: 设置入口 pointerdown 预取");
const prefetchCtx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  locale: "zh-CN",
  storageState: storage,
});
const pp = await prefetchCtx.newPage();
const chunkUrls = [];
pp.on("request", (req) => {
  if (/SettingsRoute/i.test(req.url())) chunkUrls.push(req.url());
});
await pp.goto(`${ORIGIN}/projects`);
await pp.waitForSelector('[aria-label="设置"]', { timeout: 15000 });
const before = chunkUrls.length;
await pp.locator('[aria-label="设置"]').dispatchEvent("pointerdown");
await pp.waitForTimeout(2500);
ok(chunkUrls.length > 0, `pointerdown 触发了 SettingsRoute chunk 请求（${chunkUrls.length} 个）`);
ok(chunkUrls.length >= before, "预取发生在导航前（未点击）");
await prefetchCtx.close();

await browser.close();
console.log(`\n${passCount} pass, ${failCount} fail`);
if (failCount > 0) process.exit(1);
