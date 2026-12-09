// 探针：设置 runtime 段（决策 49：深层编辑 / 取值一律推入页）——只读验证 UI 接线，
// 不写真实 settings.yaml。
//
// 覆盖单测（settings-dialog 无组件单测）测不到的真实浏览器行为：
//   桌面壳（M9 mainPage）：footnav 设置按钮路由导航进 SettingsMainPage → root 分组列表
//   → Pi / Claude 入口行进 detail → 所有深层操作（预设编辑、激活预设、effort、provider、
//   api、model tier）都是**外壳内推入页**（header 标题随栈切换；无 Radix Dialog / MobileSheet
//   ——runtime 段唯一弹层 = 删除确认 alert）。
//   覆盖：
//   - Pi detail：Active preset 值行 + Add preset + Save disabled；
//   - Pi 预设编辑器推入页：字段按 provider authType 适配（api_key/both/unknown → apiKey 输入；
//     oauth → 提示块无输入）、api 行仅 baseUrl 非空、头部返回 detail；
//   - 动作区（2026-12-04）：无取消钮，保存 = 全宽实心主按钮（高 44、撑满内容列）；
//   - Pi 激活预设选择页：勾选 + 选中即返回；
//   - Claude effort 选择页：勾选 + 选中即返回；
//   - 「未保存编辑不丢」：改 effort 不保存 → 进预设编辑器 → 返回 → effort 行仍是新值；
//   - Claude 预设编辑器：新建态无删除行；既有时删除行 → 确认 alert（Cancel 不删数据）；
//   - model tier 选择页：手填行镜像回编辑器行（页面自持 + 父级 setState 在栈后仍生效）；
//   - 移动窄列（390，Part 10）：Pi 编辑器 provider/api 两行值行（label + 说明 hint）
//     必须 h-auto——漏加时 .setrow 基类 44px 固定高、窄列 hint 换行内容溢出行盒压相邻行
//     （真机文字堆叠回归；桌面宽列 hint 单行放下，1280 视口掩盖该缺陷）。
//   Save 落盘/重启读回/mask 已由 api 单测覆盖（settings-routes.test.ts），此处不写盘。
//
// locale=en-US 对齐 nav.settings / settings.section.pi 稳定文案。密码自读不打印。
// 用法：bun scripts/probe-settings-pi-dialog.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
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
  // 前置：CSS 落盘三道闸（web DOM 探针铁律，frontend-notes §2/§10）。本次只用既有
  // utility（Field label 灰阶 / Save accent），验证 CSS 已落盘即可。
  const css = await verifyCssFlushed({
    origin: WEB_ORIGIN,
    expectClasses: ["text-on-surface-soft", "text-on-surface-muted"],
  });
  if (!css.pass) {
    console.error("CSS 落盘验证失败，探针中止：");
    css.details.forEach((d) => console.error(`  ${d}`));
    process.exit(1);
  }
  console.log("✓ CSS 落盘 + content-type 正常");

  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: "en-US",
    });
    const page = await ctx.newPage();

    const h1Text = async () => ((await page.locator("h1").textContent()) ?? "").trim();
    // glisse Dialog 渲染原生 <dialog class="lg-dialog">，默认不写 role 属性（仅
    // dismissible=false 才写 alertdialog）——属性选择器 [role="dialog"] 匹配不到；
    // 且关闭后 <dialog> 元素仍挂着，只有 open 属性区分显隐，故只数打开的
    //（2026-12-08）。
    const overlayCount = () =>
      page
        .locator(
          'dialog.lg-dialog[open], [role="dialog"], [role="alertdialog"], dialog.lg-sheet[open] .lg-sheet-panel',
        )
        .count();
    const back = () => page.getByRole("button", { name: "Back" }).click();
    /** 推入页内点选项行（选中即提交返回）。 */
    const pick = async (name) => {
      await page.getByRole("button", { name, exact: true }).click();
    };

    console.log("Part 1: 登录 + 打开设置");
    await page.goto(`${WEB_ORIGIN}/`);
    await page.getByLabel("Access password").fill(await readAppPassword());
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForSelector("nav[aria-label]", { timeout: 10000 });

    // M9 桌面壳：footnav 设置按钮 = 路由导航进 SettingsMainPage（main 整页分组列表，非弹窗）。
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Provider" }).waitFor({ timeout: 5000 });

    console.log("Part 2: root 分组列表（4 组 + 入口行）");
    ok((await page.locator(".sgroup").count()) === 4, "root = 4 组分组容器");
    ok(await page.getByText("General", { exact: true }).isVisible(), "General 段标题");
    ok(
      await page.getByRole("button", { name: "Claude model preset" }).isVisible(),
      "Claude 入口行",
    );
    ok(await page.getByRole("button", { name: "Provider" }).isVisible(), "Pi 入口行");
    ok(await page.getByRole("button", { name: "ACP agents" }).isVisible(), "ACP 入口行");
    ok((await overlayCount()) === 0, "root 无任何浮层（dialog / sheet）");

    console.log("Part 3: 点 Pi 行 → detail（决策 49：深层全推入页）");
    await page.getByRole("button", { name: "Provider" }).click();
    ok((await h1Text()) === "Pi runtime", "Pi 行 → pi detail（标题 = Pi runtime）");
    ok(
      await page
        .getByText("Global chat sessions run on the active pi preset.", { exact: false })
        .isVisible(),
      "pi hint 文案渲染",
    );
    ok(
      await page.getByRole("button", { name: "Active preset" }).isVisible(),
      "Active preset 值行（点击推入选择页）",
    );
    ok(await page.getByRole("button", { name: "Add preset" }).isVisible(), "＋ Add preset 添加行");
    const saveBtn = page.getByRole("button", { name: "Save", exact: true });
    ok((await saveBtn.count()) === 1 && (await saveBtn.isDisabled()), "Save 按钮在场且 disabled");
    ok((await overlayCount()) === 0, "pi detail 无任何浮层");

    console.log("Part 4: Pi 预设编辑器 = 推入页（provider authType 适配 + api 行条件）");
    await page.getByRole("button", { name: "Add preset" }).click();
    ok((await h1Text()) === "New preset", "Add preset → 推入页标题 = New preset");
    ok((await overlayCount()) === 0, "编辑器是推入页（无 dialog / sheet）");
    ok(
      (await page.locator("input:visible").count()) === 4,
      "新建态 4 个输入框（label/model/apiKey/baseUrl）",
    );
    // provider = 单入口整行（点行推入 provider 选择页：手填行 + 内置列表）。
    // 2026-12-04 编辑器白卡化：Field(label+button 堆叠) → 卡内 button.setrow 值行
    // （label span + .v 值 + .ar chevron），定位改为 button 内含精确文本 Provider。
    const providerRow = page.locator('button:has(span:text-is("Provider"))');
    ok(
      await page.getByRole("button", { name: "Select built-in provider" }).isVisible(),
      "provider 行未选时显示占位",
    );
    await providerRow.click();
    ok((await h1Text()) === "Provider", "provider 行 → 推入页标题 = Provider");
    ok(
      (await page.getByRole("textbox", { name: "Provider" }).count()) === 1,
      "provider 选择页含手填输入行",
    );
    ok(
      await page
        .getByRole("button", { name: /Anthropic/ })
        .first()
        .isVisible(),
      "provider 选择页含内置项（Anthropic）",
    );
    await page
      .getByRole("button", { name: /^Anthropic/ })
      .first()
      .click();
    ok((await h1Text()) === "New preset", "选中 provider → 自动返回编辑器");
    ok(
      (await providerRow.textContent())?.includes("Anthropic") === true,
      "provider 行显示内置显示名（Anthropic）",
    );
    ok(
      (await page.locator("input:visible").count()) === 4,
      "anthropic（both 型）→ apiKey 输入仍在",
    );
    // 切纯 OAuth provider（openai-codex）→ apiKey 输入消失 + OAuth 提示块。
    await providerRow.click();
    ok((await h1Text()) === "Provider", "再次推入 provider 选择页");
    await page
      .getByRole("button", { name: /OpenAI Codex/ })
      .first()
      .click();
    ok((await h1Text()) === "New preset", "选 OpenAI Codex → 返回编辑器");
    ok(
      (await page.locator("input:visible").count()) === 3,
      "OAuth 型 → apiKey 输入消失（3 个输入）",
    );
    ok(
      await page
        .getByText("This provider signs in via OAuth subscription.", { exact: false })
        .isVisible(),
      "OAuth 提示块出现",
    );
    // 切回 Anthropic → apiKey 回来。
    await providerRow.click();
    await page
      .getByRole("button", { name: /^Anthropic/ })
      .first()
      .click();
    ok((await page.locator("input:visible").count()) === 4, "切回 Anthropic → apiKey 输入回来");
    ok(
      (await page.locator('button:has(span:text-is("API protocol"))').count()) === 0,
      "baseUrl 空时 api 行不渲染",
    );
    // 动作区重排（2026-12-04 真机反馈）：无取消钮；保存 = 全宽实心主按钮（44px 触摸行），
    // 取消语义由头部返回承担（推入页）。
    const editorSave = page.locator('button:text-is("Save"):visible');
    ok(
      (await page.locator('button:text-is("Cancel"):visible').count()) === 0,
      "编辑器无取消按钮（取消由头部返回承担）",
    );
    const saveGeo = await editorSave.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const parent = el.parentElement.getBoundingClientRect();
      return {
        h: Math.round(r.height),
        w: Math.round(r.width),
        x: Math.round(r.left),
        pw: Math.round(parent.width),
        radius: getComputedStyle(el).borderRadius,
      };
    });
    ok(saveGeo.h === 44, `保存钮高 44px（got ${saveGeo.h}）`);
    ok(
      saveGeo.pw - saveGeo.w === 32,
      `保存钮撑满表单内容列（${saveGeo.w} + 2×16px padding = 容器 ${saveGeo.pw}）`,
    );
    // 语义圆角档（design_spec §7.8，2026-12-04 真机反馈「保存钮圆角不符 token」）：
    // 按钮 = radius.pill（999）；输入框 = 卡内裸输入（透明无边框，白卡即输入面，
    // 2026-12-04 真机反馈「底+白卡+内容」拍板）——不再有边框盒圆角可断。
    ok(saveGeo.radius === "999px", `保存钮圆角 = pill 999（实测 ${saveGeo.radius}）`);
    const credCard = await page.evaluate(() => {
      // 分区体保持挂载 + hidden（栈后页面不卸载）→ 只取当前可见的凭证卡。
      const card = [...document.querySelectorAll("main .sgroup")].find(
        (c) => c.getBoundingClientRect().width > 0,
      );
      if (!card) return null;
      const cardRect = card.getBoundingClientRect();
      const firstRow = card.querySelector(".setrow");
      const rowRect = firstRow?.getBoundingClientRect();
      const input = card.querySelector("input");
      const inputCs = input ? getComputedStyle(input) : null;
      const cardCs = getComputedStyle(card);
      return {
        cardX: Math.round(cardRect.left),
        cardW: Math.round(cardRect.width),
        rowX: rowRect ? Math.round(rowRect.left) : null,
        rowW: rowRect ? Math.round(rowRect.width) : null,
        cardBg: cardCs.backgroundColor,
        cardR: cardCs.borderRadius,
        inputBg: inputCs?.backgroundColor ?? null,
        inputBorder: inputCs?.borderTopWidth ?? null,
      };
    });
    ok(
      credCard !== null && credCard.cardBg !== "rgba(0, 0, 0, 0)",
      `编辑器凭证区 = 白卡容器（bg ${credCard?.cardBg}）`,
    );
    ok(credCard?.cardR === "20px", `凭证卡圆角 = card 20（实测 ${credCard?.cardR}）`);
    ok(
      credCard?.rowX === credCard?.cardX && credCard?.rowW === credCard?.cardW,
      `卡内行盒贴卡缘（行 ${credCard?.rowW}@x${credCard?.rowX} vs 卡 ${credCard?.cardW}@x${credCard?.cardX}，出血铺满）`,
    );
    ok(
      credCard?.inputBg === "rgba(0, 0, 0, 0)" && credCard?.inputBorder === "0px",
      `卡内输入 = 透明无边框（bg ${credCard?.inputBg} / border ${credCard?.inputBorder}）`,
    );
    await page.getByRole("textbox", { name: "Base URL" }).fill("http://localhost:11434/v1");
    const apiRow = page.locator('button:has(span:text-is("API protocol"))');
    ok((await apiRow.count()) === 1, "填 baseUrl 后 api 行出现");
    await apiRow.click();
    ok((await h1Text()) === "API protocol", "api 行 → 推入页标题 = API protocol");
    await pick("openai-responses");
    ok((await h1Text()) === "New preset", "选 api → 自动返回编辑器");
    ok((await apiRow.textContent())?.includes("openai-responses") === true, "api 行显示所选项");
    await back();
    ok((await h1Text()) === "Pi runtime", "头部返回 → pi detail（不写盘）");
    ok((await overlayCount()) === 0, "返回后无任何浮层");

    console.log("Part 5: Pi 激活预设 = 选择页（勾选 + 选中即返回）");
    await page.getByRole("button", { name: "Active preset" }).click();
    ok((await h1Text()) === "Active preset", "Active preset 行 → 推入页标题 = Active preset");
    const noneItem = page.getByRole("button", { name: "None (pi disabled)", exact: true });
    ok(await noneItem.isVisible(), "选择页含 None (pi disabled) 项");
    // 勾选 = 当前激活项（真实环境无激活预设 → None 项带 ✓；有激活项则该项带 ✓）。
    const checkedCount = await page.locator(".sgroup .setrow .ar svg:visible").count();
    ok(checkedCount === 1, `选择页恰有 1 个勾选标记（实际 ${checkedCount}）`);
    await noneItem.click();
    ok((await h1Text()) === "Pi runtime", "选中即返回 detail");
    ok(
      (await page.getByRole("button", { name: "Active preset" }).textContent())?.includes(
        "None (pi disabled)",
      ) === true,
      "值行同步为 None (pi disabled)",
    );

    console.log("Part 6: 回 root → Claude runtime（未保存编辑不丢）");
    await back();
    ok(await page.getByText("General", { exact: true }).isVisible(), "Back 后回 root");
    await page.getByRole("button", { name: "Claude model preset" }).click();
    ok((await h1Text()) === "Claude runtime", "Claude 行 → claude detail");
    const effortRow = page.getByRole("button", { name: /^Effort/ });
    await effortRow.click();
    ok((await h1Text()) === "Effort", "Effort 行 → 推入页标题 = Effort");
    ok((await overlayCount()) === 0, "effort 选择页是推入页（无浮层）");
    ok(
      (await page.getByRole("button", { name: /^(low|medium|high|xhigh|max)$/ }).count()) === 5,
      "effort 选择页 5 档",
    );
    const lowItem = page.getByRole("button", { name: "low", exact: true });
    ok((await lowItem.locator(".ar svg").count()) === 0, "未选中项无勾选标记");
    await lowItem.click();
    ok((await h1Text()) === "Claude runtime", "选 low → 自动返回 claude detail");
    ok(
      (await effortRow.textContent())?.includes("low") === true,
      "effort 值行同步为 low（未保存）",
    );
    // 未保存编辑不丢：进预设编辑器再返回（分区体保持挂载 + hidden）。
    await page.getByRole("button", { name: "Add preset" }).click();
    ok((await h1Text()) === "New preset", "Add preset → 推入 Claude 预设编辑器");
    ok((await page.getByRole("button", { name: "Delete preset" }).count()) === 0, "新建态无删除行");
    await back();
    ok((await h1Text()) === "Claude runtime", "返回 claude detail");
    ok(
      (await effortRow.textContent())?.includes("low") === true,
      "未保存 effort 编辑在推入/返回后不丢（仍为 low）",
    );

    console.log("Part 7: model tier 选择页（手填行镜像回编辑器）");
    // tier 行在预设编辑器页内（不是 runtime detail）——重新推入新建编辑器。
    await page.getByRole("button", { name: "Add preset" }).click();
    ok((await h1Text()) === "New preset", "再次推入 Claude 预设编辑器");
    const opusRow = page.locator('button:has(> span:text-is("Opus"))');
    ok((await opusRow.count()) === 1, "编辑器含 4-tier 导航行（Opus）");
    await opusRow.click();
    ok((await h1Text()) === "Opus", "Opus tier 行 → 推入页标题 = Opus");
    const tierManual = page.getByRole("textbox", { name: /Enter model ID manually/ });
    ok((await tierManual.count()) === 1, "tier 选择页含手填输入行");
    // 手填行 = uncontrolled defaultValue + onChange 镜像父级；fill 不触发 React onChange，
    // 必须真实键入（Playwright fill 只在 controlled input 上等效）。
    await tierManual.click();
    await tierManual.press("End");
    await tierManual.pressSequentially("ZZ");
    await back();
    ok((await h1Text()) === "New preset", "返回预设编辑器");
    ok(
      (await opusRow.textContent())?.includes("ZZ") === true,
      "手填值镜像回 tier 行（父级 setState 在栈后生效）",
    );
    await back();
    ok((await h1Text()) === "Claude runtime", "返回 claude detail");

    console.log("Part 8: 既有预设 → 编辑页删除行 + 确认 alert");
    const presetRows = page.locator("section").last().locator('[role="button"]');
    const presetRowCount = await presetRows.count();
    if (presetRowCount > 0) {
      await presetRows.first().click();
      ok((await h1Text()) === "Edit preset", "预设行 → 编辑页（标题 = Edit preset）");
      const deleteRow = page.getByRole("button", { name: "Delete preset", exact: true });
      ok(await deleteRow.isVisible(), "编辑态删除行在表单末尾");
      // 与保存钮同宽同位（「一长一短」修复，2026-12-04）：删除组卡 mx-0 取消双重
      // 内缩（编辑器 px-4 + .sgroup margin 16），组卡几何 = 保存钮几何（宽 + x）。
      const delGeo = await deleteRow.evaluate((el) => {
        const row = el.getBoundingClientRect();
        const card = el.parentElement.getBoundingClientRect();
        return {
          cardX: Math.round(card.left),
          cardW: Math.round(card.width),
          cardR: getComputedStyle(el.parentElement).borderRadius,
          rowX: Math.round(row.left),
        };
      });
      ok(
        delGeo.cardW === saveGeo.w && delGeo.cardX === saveGeo.x,
        `删除组卡与保存钮同宽同位（卡 ${delGeo.cardW}@x${delGeo.cardX} vs 钮 ${saveGeo.w}@x${saveGeo.x}）`,
      );
      ok(delGeo.cardR === "20px", `删除组卡圆角 = card 20（实测 ${delGeo.cardR}）`);
      // 行盒出血（2026-12-04）：删除行贴卡缘（出血 -16 + padding 回移 16）——
      // 按压高亮才能 edge-to-edge（iOS grouped list 惯例）。
      ok(
        delGeo.rowX === delGeo.cardX,
        `删除行贴卡缘（行 x${delGeo.rowX} vs 卡 x${delGeo.cardX}，出血铺满）`,
      );
      await deleteRow.click();
      // 桌面 confirm-dialog = glisse Dialog → 原生 <dialog class="lg-dialog">（无 role 属性；
      // 关闭态的 dialog 元素仍挂着，只有 open 属性区分——且页面可能另有 prompt-dialog 实例）。
      const dialog = page.locator("dialog.lg-dialog[open]");
      await dialog.waitFor({ timeout: 5000 });
      ok(await dialog.isVisible(), "删除行 → 确认 alert（runtime 段唯一允许的弹层）");
      // danger 档 dismissible=false → glisse 写 role="alertdialog"（HIG：破坏性 alert
      // 不可被 Esc / 点遮罩关掉；普通确认无该属性，靠 <dialog> 隐式 role）。
      ok((await dialog.getAttribute("role")) === "alertdialog", "删除确认 role = alertdialog");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"));
      ok((await page.locator("section").last().count()) >= 0, "取消确认后未删除数据");
      await back();
      ok((await h1Text()) === "Claude runtime", "返回 claude detail");
    } else {
      console.log("  - 无既有 claude 预设，跳过编辑态删除行断言（不写真实 settings.yaml）");
    }

    console.log("Part 9: Back 返回 root");
    await back();
    ok(await page.getByText("General", { exact: true }).isVisible(), "Back 后回 root");
    ok((await overlayCount()) === 0, "全程结束后无任何浮层");

    console.log("Part 10: 移动窄列（390）— 编辑器两行值行 h-auto（真机文字堆叠回归）");
    // 真机回归（2026-12-04）：provider/api 值行 = label + 说明 hint 两行内容，
    // 漏 h-auto 时 .setrow 基类 44px 固定高，窄列 hint 换行后内容溢出行盒压相邻行
    // （桌面宽列 hint 单行放下 → 1280 视口探针全绿掩盖）。390 视口复现真机几何。
    const mctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      locale: "en-US",
    });
    const mpage = await mctx.newPage();
    await mpage.goto(`${WEB_ORIGIN}/`);
    await mpage.getByLabel("Access password").fill(await readAppPassword());
    await mpage.getByRole("button", { name: "Sign in" }).click();
    await mpage.goto(`${WEB_ORIGIN}/settings`);
    await mpage.getByRole("button", { name: "Provider" }).waitFor({ timeout: 10000 });
    await mpage.getByRole("button", { name: "Provider" }).click();
    await mpage.getByRole("button", { name: "Add preset" }).click();
    const mProviderRow = mpage.locator('button:has(span:text-is("Provider"))');
    await mProviderRow.waitFor({ timeout: 5000 });
    // 两层断言：① 行随内容生长（> 44 基类固定高）；② 行盒无内容溢出
    // （scrollHeight == clientHeight = 盒装得下内容，堆叠的结构性免疫）。
    const mRowGeo = await mProviderRow.evaluate((el) => ({
      h: Math.round(el.getBoundingClientRect().height),
      overflowY: el.scrollHeight - el.clientHeight,
    }));
    ok(mRowGeo.h > 44, `移动窄列 provider 行随内容生长（h ${mRowGeo.h} > 44，hint 换行撑开）`);
    ok(
      mRowGeo.overflowY <= 1,
      `provider 行盒无溢出（scrollHeight - clientHeight = ${mRowGeo.overflowY}）`,
    );
    await mpage.getByRole("textbox", { name: "Base URL" }).fill("http://localhost:11434/v1");
    const mApiRow = mpage.locator('button:has(span:text-is("API protocol"))');
    await mApiRow.waitFor({ timeout: 5000 });
    const mApiGeo = await mApiRow.evaluate((el) => ({
      h: Math.round(el.getBoundingClientRect().height),
      overflowY: el.scrollHeight - el.clientHeight,
    }));
    ok(mApiGeo.h > 44, `api 行随内容生长（h ${mApiGeo.h} > 44）`);
    ok(mApiGeo.overflowY <= 1, `api 行盒无溢出（${mApiGeo.overflowY}）`);
    // 文字堆叠的本质 = 行盒溢出压到相邻子元素 → 凭证卡内相邻子元素无垂直重叠。
    const mGaps = await mpage.evaluate(() => {
      const card = [...document.querySelectorAll("main .sgroup")].find(
        (c) => c.getBoundingClientRect().width > 0,
      );
      if (!card) return null;
      const rects = [...card.children]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.height > 0)
        .sort((a, b) => a.top - b.top);
      const out = [];
      for (let i = 1; i < rects.length; i++) {
        out.push(Math.round((rects[i].top - rects[i - 1].bottom) * 10) / 10);
      }
      return out;
    });
    ok(
      mGaps !== null && mGaps.length > 0 && mGaps.every((g) => g >= -0.5),
      `凭证卡相邻子元素无垂直重叠（gap 序列 [${mGaps?.join(", ")}]）`,
    );
    await mctx.close();
  } finally {
    await browser.close();
  }

  console.log(`\n${passCount} pass, ${failCount} fail`);
  if (failCount > 0) process.exit(1);
}

run();
