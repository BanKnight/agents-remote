// probe-pi-packages.mjs — pi 扩展（npm 包）管理段 UI + API 接线探针（M5）。
//
// 覆盖单测（api/src/pi-packages.test.ts）测不到的真实浏览器/HTTP 行为：
//   - GET /api/pi/packages 走真实 API 进程返回全量用户级列表；
//   - 设置页 Pi detail 的「扩展」段在场（安装输入行 + 安装钮 + 列表行与 GET 一致）；
//   - 来源白名单错误经 UI 安装钮透传（git: 来源 → 错误文案落界面，不写任何盘）；
//   - 空输入时安装钮 disabled；列表行数与 API 列表一致（每个可见行有卸载钮）。
//
// 全程只读 + 一次注定失败的 POST（400 白名单拒绝，无 side effect）——**不做真实 npm
// 安装**（会改写共享 ~/.pi/agent/settings.json 与全局 npm root；真实安装/卸载交用户
// 手动 checklist）。locale=en-US 对齐稳定文案。密码自读不打印。
// 用法：bun scripts/probe-pi-packages.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const API = process.env.API_ORIGIN ?? "http://127.0.0.1:43011";
const WEB = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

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

async function run() {
  const css = await verifyCssFlushed({
    origin: WEB,
    expectClasses: ["text-error", "text-caption"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  // API 层：登录 → GET 列表 + 一次白名单拒绝 POST（无 side effect）。
  const pw = await readAppPassword();
  const login = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: pw }),
  });
  if (!login.ok) throw new Error(`login failed: ${login.status}`);
  const { token } = await login.json();
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  const listRes = await fetch(`${API}/api/pi/packages`, { headers: auth });
  ok(listRes.status === 200, `GET /api/pi/packages 200（实测 ${listRes.status}）`);
  const listBody = await listRes.json();
  ok(Array.isArray(listBody.packages), "响应 packages 为数组");
  ok(
    listBody.packages.every((p) => p.scope === "user" && typeof p.source === "string"),
    "所有条目 scope=user 且带 source",
  );

  const badRes = await fetch(`${API}/api/pi/packages`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ source: "git+https://example.com/x.git" }),
  });
  const badBody = await badRes.json();
  ok(
    badRes.status === 400 && badBody?.error?.code === "PI_PACKAGE_SOURCE_INVALID",
    `非 npm: 来源被拒（${badRes.status} ${badBody?.error?.code}）`,
  );

  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: "en-US",
    });
    const page = await ctx.newPage();
    await page.goto(`${WEB}/`);
    await page.getByLabel("Access password").fill(pw);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForSelector("nav[aria-label]", { timeout: 10_000 });

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Provider" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "Provider" }).click();
    ok(((await page.locator("h1").textContent()) ?? "").trim() === "Pi runtime", "Pi detail 在场");

    // 扩展段：段标题 + 安装输入行 + 安装钮（空输入 disabled）。
    // `> div.sect` 直子限定内层 section——页面根布局 section 也包着这段，宽匹配会 strict 冲突。
    const section = page.locator('section:has(> div.sect:has-text("Extensions"))');
    await section.waitFor({ timeout: 5_000 });
    ok((await section.count()) === 1, "扩展段在场（sect 标题 Extensions）");
    const input = page.getByRole("textbox", { name: "Install extension" });
    ok((await input.count()) === 1, "安装输入行在场");
    const installBtn = section.getByRole("button", { name: "Install", exact: true });
    ok(
      (await installBtn.count()) === 1 && (await installBtn.isDisabled()),
      "空输入时安装钮 disabled",
    );

    // 列表行与 API GET 一致：每个 source 文本可见、每行一个 Remove 钮。
    const sources = listBody.packages.map((p) => p.source);
    let visibleSources = 0;
    for (const source of sources) {
      if ((await section.getByText(source, { exact: true }).count()) === 1) visibleSources++;
    }
    ok(
      visibleSources === sources.length,
      `列表行与 API 一致（${visibleSources}/${sources.length}）`,
    );
    const removeButtons = section.getByRole("button", { name: "Remove", exact: true });
    ok(
      (await removeButtons.count()) === sources.length,
      `每行一个卸载钮（${await removeButtons.count()}/${sources.length}）`,
    );
    if (sources.length === 0) {
      ok(await section.getByText("No extensions installed yet.").isVisible(), "空列表空态文案在场");
    }
    ok(
      await section
        .getByText("User-level pi extensions (npm packages)", { exact: false })
        .isVisible(),
      "段脚注（新会话生效说明）在场",
    );

    // 白名单错误经 UI 透传：输 git: 来源 → 安装 → 服务端文案落界面，无写盘。
    await input.fill("git+https://example.com/x.git");
    ok(!(await installBtn.isDisabled()), "非空输入后安装钮可用");
    await installBtn.click();
    const errorLine = section.getByText("npm:<package>[@version]", { exact: false });
    await errorLine.waitFor({ timeout: 8_000 }).catch(() => {});
    ok((await errorLine.count()) === 1, "白名单拒绝文案落界面（透传服务端消息）");

    // 安装失败后列表仍与 API 一致（未被污染）。
    const after = await (await fetch(`${API}/api/pi/packages`, { headers: auth })).json();
    ok(
      after.packages.length === sources.length,
      `失败安装未改配置（${after.packages.length} == ${sources.length}）`,
    );
  } finally {
    await browser.close();
  }

  console.log(`\n${passCount} pass / ${failCount} fail`);
  process.exit(failCount === 0 ? 0 : 1);
}

run().catch((error) => {
  console.error("PROBE ERROR", error);
  process.exit(1);
});
