// probe-pi-packages.mjs — pi 扩展（npm 包）管理段 UI + API 接线探针（M5）。
//
// 覆盖单测（api/src/pi-packages.test.ts）测不到的真实浏览器/HTTP 行为：
//   - GET /api/pi/packages 走真实 API 进程返回全量用户级列表；
//   - 设置页 Pi detail 的「扩展」段在场（安装输入行 + 安装钮 + 列表行与 GET 一致）；
//   - 来源白名单错误经 UI 安装钮透传（git: 来源 → 错误文案落界面，不写任何盘）；
//   - 空输入时安装钮 disabled；列表行与 API 列表一致（行 = 推入详情页按钮，卸载钮在详情页）；
//   - 详情页（只读断言）：标题 / 版本 / 逐资源开关 aria-checked 与 API 一致 / 卸载钮 / Back 回退。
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
    // root Pi 行按钮（label + 值同钮），按子串定位。
    const piRow = page.locator("button.setrow", { hasText: "Pi runtime" });
    await piRow.waitFor({ timeout: 5_000 });
    await piRow.click();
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

    // 列表行与 API GET 一致：每个 source 文本可见（行 = 推入详情页的按钮，行内不再有卸载钮）。
    // 整行主文本 `.tt` 精确匹配（防 `npm:foo` / `npm:foo-bar` 子串冲突）。
    const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rowFor = (source) =>
      section
        .locator("button.setrow")
        .filter({ has: page.locator(".tt", { hasText: new RegExp(`^${escapeRegExp(source)}$`) }) });
    const sources = listBody.packages.map((p) => p.source);
    // 等列表查询落定（骨架期行尚未渲染，立即 count 会假 0）。
    if (sources.length > 0) await rowFor(sources[0]).waitFor({ timeout: 5_000 });
    let visibleSources = 0;
    for (const source of sources) {
      if ((await rowFor(source).count()) === 1) visibleSources++;
    }
    ok(
      visibleSources === sources.length,
      `列表行与 API 一致（${visibleSources}/${sources.length}）`,
    );
    ok(
      (await section.getByRole("button", { name: "Remove", exact: true }).count()) === 0,
      "卸载钮不再在列表行内（移入详情页）",
    );
    if (sources.length === 0) {
      ok(await section.getByText("No extensions installed yet.").isVisible(), "空列表空态文案在场");
    }

    // 详情页（只读断言：不点开关/卸载，避免改动用户真实 settings.json）：
    // 点行 → 标题 = source、版本行 + 逐资源开关（aria-checked 与 API 一致）+ 卸载钮；Back 回 Pi runtime。
    const firstPkg = listBody.packages[0];
    if (firstPkg) {
      await rowFor(firstPkg.source).click();
      await page.getByRole("button", { name: "Back" }).waitFor({ timeout: 5_000 });
      ok(
        ((await page.locator("h1").textContent()) ?? "").trim() === firstPkg.source,
        "详情页标题 = 包 source",
      );
      const versionText = firstPkg.installed
        ? firstPkg.version
          ? `v${firstPkg.version}`
          : null
        : "Not installed";
      if (versionText) {
        // 推入页栈保留上一层 DOM（隐藏）——列表行也带版本副行，须 filter visible 取当前页。
        ok(
          await page
            .getByText(versionText, { exact: true })
            .filter({ visible: true })
            .first()
            .isVisible(),
          `详情页版本行在场（${versionText}）`,
        );
      }
      const switches = page.getByRole("switch");
      ok(
        (await switches.count()) === firstPkg.resources.length,
        `逐资源开关数 = API resources（${await switches.count()}/${firstPkg.resources.length}）`,
      );
      let enabledMatch = 0;
      for (const r of firstPkg.resources) {
        const sw = page
          .locator(`[role="switch"][data-resource-pattern=${JSON.stringify(r.pattern)}]`)
          .filter({ visible: true });
        if (
          (await sw.count()) === 1 &&
          (await sw.getAttribute("aria-checked")) === String(r.enabled)
        ) {
          enabledMatch++;
        }
      }
      ok(
        enabledMatch === firstPkg.resources.length,
        `开关 aria-checked 与 API enabled 一致（${enabledMatch}/${firstPkg.resources.length}）`,
      );
      ok(
        (await page.getByRole("button", { name: "Remove", exact: true }).count()) === 1,
        "详情页有卸载钮",
      );
      // 卸载行几何：整行按钮（与卡同宽）、红字居中（dangerText token #D70015）、44px 高。
      const removeBtn = page
        .getByRole("button", { name: "Remove", exact: true })
        .filter({ visible: true });
      const removeMetrics = await removeBtn.evaluate((el) => {
        const cs = getComputedStyle(el);
        const group = el.closest(".sgroup");
        let groupContentWidth = 0;
        if (group) {
          const gcs = getComputedStyle(group);
          groupContentWidth =
            group.clientWidth - parseFloat(gcs.paddingLeft) - parseFloat(gcs.paddingRight);
        }
        return {
          width: el.getBoundingClientRect().width,
          height: el.getBoundingClientRect().height,
          groupWidth: groupContentWidth,
          justify: cs.justifyContent,
          color: cs.color,
        };
      });
      ok(
        Math.abs(removeMetrics.width - removeMetrics.groupWidth) <= 1 &&
          removeMetrics.justify === "center" &&
          removeMetrics.height >= 44 &&
          removeMetrics.color === "rgb(215, 0, 21)",
        `卸载行全宽居中红字（宽 ${Math.round(removeMetrics.width)}/${Math.round(removeMetrics.groupWidth)}，高 ${Math.round(removeMetrics.height)}，色 ${removeMetrics.color}）`,
      );
      await page.getByRole("button", { name: "Back" }).click();
      await section.waitFor({ timeout: 5_000 });
      ok(
        ((await page.locator("h1").textContent()) ?? "").trim() === "Pi runtime",
        "Back 回 Pi runtime",
      );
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
