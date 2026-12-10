// 探针：文件功能批三件事（2026-12-09 用户反馈）
//  1. 二层加载骨架缩进 == 真行缩进（曾双重内距：骨架外包 px-[var(--row-inset)] 与
//     行原语自身 padding 叠加，比真行多缩一档——用户报「第一/二层加载态缩进不一致」）。
//  2. 桌面地址栏不撑满（.crumb 曾 flex:1 拉满 ~1200px 整页宽）。
//  3. 行菜单「下载」：文件行有 / 目录行无；点击命中同源 raw URL（rawProjectFileUrl）。
// 密码自读不打印。用法：bun scripts/probe-files-download-crumb.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const EXEC =
  "/home/deploy/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell";

let allPass = true;
function record(ok, label) {
  if (!ok) allPass = false;
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  return ok;
}

async function setup(page, { delayMs = 0 } = {}) {
  // 登录走真实后端；仅 mock 项目数据（overview / root listing / 目录树 / raw 下载）。
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ projectNames: ["proj1"], candidates: [] }),
    }),
  );
  // root listing：延迟注入「骨架态」观察窗（根层骨架 = globalCard 分支裸 ListRowSkeleton）。
  await page.route(/\/api\/root\/files$/, async (r) => {
    if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectName: "",
        path: "",
        parentPath: null,
        rootPath: "/srv/mock-projects",
        entries: [{ name: "proj1", path: "proj1", type: "directory", hidden: false, size: null }],
      }),
    });
  });
  // 项目目录树：proj1 根 = 目录 A + 文件 file1.ts；A 内 = nested.ts。
  await page.route(/\/api\/projects\/[^/]+\/files(?:\?.*)?$/, async (r) => {
    const m = new URL(r.request().url()).pathname.match(/^\/api\/projects\/([^/]+)\/files$/);
    const project = m ? decodeURIComponent(m[1]) : "";
    const p = new URL(r.request().url()).searchParams.get("path") ?? "";
    if (project !== "proj1") return r.fulfill({ status: 404, body: "{}" });
    if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
    const entries =
      p === ""
        ? [
            { name: "A", path: "A", type: "directory" },
            { name: "file1.ts", path: "file1.ts", type: "file" },
          ]
        : p === "A"
          ? [{ name: "nested.ts", path: "A/nested.ts", type: "file" }]
          : [];
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        projectName: "proj1",
        path: p,
        parentPath: p === "" ? null : p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "",
        entries,
      }),
    });
  });
  // raw 下载端点：记录请求路径，回 200 字节体（downloadFile fetch → blob 路径）。
  const rawHits = [];
  await page.route(/\/api\/projects\/[^/]+\/files\/raw\//, (r) => {
    rawHits.push(new URL(r.request().url()).pathname);
    return r.fulfill({ status: 200, contentType: "text/plain", body: "raw-bytes" });
  });
  // preview 端点（第 6/7 段：预览 ⋯ 菜单）：任意 proj1 文本文件 → text 形态（含 content）。
  // 通吃路径 = rename 跟随断言需要新路径 file2.ts 也能取到预览（同容器换身份）。
  await page.route(/\/api\/projects\/[^/]+\/files\/preview/, (r) => {
    const url = new URL(r.request().url());
    const m = url.pathname.match(/^\/api\/projects\/([^/]+)\/files\/preview$/);
    const path = url.searchParams.get("path") ?? "";
    if (!m || decodeURIComponent(m[1]) !== "proj1" || path === "") {
      return r.fulfill({ status: 404, body: "{}" });
    }
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        type: "text",
        projectName: "proj1",
        path,
        name: path.split("/").pop(),
        size: 9,
        content: "raw-bytes",
      }),
    });
  });
  // rename 端点（第 7 段：交互式重命名 → 预览跟随新路径）。按请求体 name/targetDir 归一
  // 新相对路径（语义同服务端：targetDir 缺省 = 原父目录）。
  const renameHits = [];
  await page.route(/\/api\/projects\/[^/]+\/files\/rename$/, async (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const oldPath = String(body.path ?? "");
    const name = String(body.name ?? "");
    const parent = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
    const dir = body.targetDir !== undefined ? String(body.targetDir) : parent;
    const newPath = dir === "" ? name : `${dir}/${name}`;
    renameHits.push({ from: oldPath, to: newPath, targetDir: body.targetDir });
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        entry: { name, path: newPath, type: "file", hidden: false, size: 9 },
      }),
    });
  });
  return { rawHits, renameHits };
}

/** 骨架行（.setrow 内含 skeleton-shimmer）的横向内距。加载窗口内骨架在场、真行不在。 */
async function readSkeletonInset(page) {
  return await page.evaluate(() => {
    const skel = Array.from(document.querySelectorAll(".sgroup .setrow")).find((row) =>
      row.querySelector(".skeleton-shimmer"),
    );
    return skel ? getComputedStyle(skel).paddingLeft : null;
  });
}

/** 真数据行的横向内距（.tt 文本行，排除骨架行）。 */
async function readRealRowInset(page) {
  return await page.evaluate(() => {
    const real = Array.from(document.querySelectorAll(".sgroup .setrow")).find(
      (row) => !row.querySelector(".skeleton-shimmer") && row.querySelector(".tt"),
    );
    return real ? getComputedStyle(real).paddingLeft : null;
  });
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  const { rawHits, renameHits } = await setup(page, { delayMs: 500 });
  await page.goto(`${WEB_ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(700);

  console.log("\n===== 1. 根层加载骨架缩进 == 真行（第一层） =====");
  await page.goto(`${WEB_ORIGIN}/files`);
  // 延迟 500ms 的 root listing：骨架窗口可观。首批 .setrow = globalCard 分支裸骨架。
  await page.waitForSelector(".sgroup .setrow .skeleton-shimmer", { timeout: 8000 });
  const rootSkeletonInset = await readSkeletonInset(page);
  await page.waitForSelector('.sgroup .setrow .tt:has-text("proj1")', { timeout: 8000 });
  const rootRealInset = await readRealRowInset(page);
  record(
    rootSkeletonInset !== null && rootRealInset !== null && rootSkeletonInset === rootRealInset,
    `根层骨架 padding-left == 真行（骨架=${rootSkeletonInset} 真=${rootRealInset}）`,
  );
  const rootSkelGone = await page.evaluate(
    () => !document.querySelector(".sgroup .setrow .skeleton-shimmer"),
  );
  record(rootSkelGone, "根层数据到达后骨架退场（防骨架常驻误判）");

  console.log("\n===== 2. 桌面地址栏跟随行宽 + 左右内距（2026-12-11 贴屏缘修复） =====");
  const crumbGeo = await page.evaluate(() => {
    const crumb = document.querySelector(".crumb");
    if (!crumb) return null;
    const row = crumb.parentElement;
    const c = crumb.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return {
      crumbW: c.width,
      rowW: r.width,
      ratio: c.width / r.width,
      leftInset: c.left - r.left,
      rightGap: r.right - c.right,
    };
  });
  record(
    crumbGeo && crumbGeo.ratio > 0.85,
    `crumb 宽 ${Math.round(crumbGeo?.crumbW ?? -1)}px / 行宽 ${Math.round(
      crumbGeo?.rowW ?? -1,
    )}px（ratio=${(crumbGeo?.ratio ?? 0).toFixed(3)} > 0.85，跟随行宽、仅让出搜索钮位；2026-12-10 撤销 12-09「按内容收宽」）`,
  );
  record(
    crumbGeo && crumbGeo.leftInset >= 19 && crumbGeo.rightGap >= 0,
    `地址栏不贴屏幕左缘（左内距 ${Math.round(crumbGeo?.leftInset ?? -1)}px ≈ 面档 --row-inset；2026-12-11 用户报「都贴着屏幕的左右边缘」）`,
  );

  console.log("\n===== 3. 二层骨架缩进 == 真行（修复核心：曾双重内距 32px） =====");
  await page.locator('.sgroup .setrow:has-text("proj1")').first().click();
  await page.waitForSelector(".sgroup .setrow .skeleton-shimmer", { timeout: 8000 });
  const innerSkeletonInset = await readSkeletonInset(page);
  await page.waitForSelector('.sgroup .setrow:has-text("file1.ts")', { timeout: 8000 });
  const innerRealInset = await readRealRowInset(page);
  record(
    innerSkeletonInset !== null && innerRealInset !== null && innerSkeletonInset === innerRealInset,
    `二层骨架 padding-left == 真行（骨架=${innerSkeletonInset} 真=${innerRealInset}；双重内距旧值为 32px）`,
  );

  console.log("\n===== 4. 行菜单「下载」：文件行有 / 目录行无 =====");
  // 右键文件行 → context 菜单（FileTreeRows contextMenuPoint）。
  const fileRow = page.locator('.sgroup .setrow:has-text("file1.ts")').first();
  const box = await fileRow.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await page.waitForSelector("[role='menuitem']", { timeout: 6000 });
  const fileItems = await page.evaluate(() =>
    Array.from(document.querySelectorAll("[role='menuitem']")).map((el) =>
      (el.textContent ?? "").trim(),
    ),
  );
  record(fileItems.includes("下载"), `文件行菜单含「下载」（items=${JSON.stringify(fileItems)}）`);
  // 点击「下载」→ fetch 命中同源 raw URL。
  rawHits.length = 0;
  const rawReq = page.waitForRequest((req) => req.url().includes("/files/raw/"));
  await page
    .locator("[role='menuitem']:has-text('下载')")
    .first()
    .click()
    .catch(async () => {
      // 锚定弹层 menuitem 的 in-viewport 判定竞态兜底（frontend-notes §26）：语义等价。
      await page
        .locator("[role='menuitem']:has-text('下载')")
        .first()
        .evaluate((el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    });
  // 事件驱动等真实网络请求（不靠固定 sleep：慢环境假挂、快环境浪费）。
  await rawReq;
  record(
    rawHits.length === 1 && rawHits[0] === "/api/projects/proj1/files/raw/file1.ts",
    `下载请求命中 raw URL（hits=${JSON.stringify(rawHits)}）`,
  );

  console.log("\n===== 5. 目录行菜单无「下载」（raw 端点仅文件） =====");
  // 此刻仍在 proj1 根层（第 4 段未导航）——目录行 A 在场，直接右键。
  await page.waitForSelector('.sgroup .setrow:has-text("A")', { timeout: 8000 });
  const dirRow = page.locator('.sgroup .setrow:has-text("A")').first();
  const dbox = await dirRow.boundingBox();
  await page.mouse.click(dbox.x + dbox.width / 2, dbox.y + dbox.height / 2, { button: "right" });
  await page.waitForSelector("[role='menuitem']", { timeout: 6000 });
  const dirItems = await page.evaluate(() =>
    Array.from(document.querySelectorAll("[role='menuitem']")).map((el) =>
      (el.textContent ?? "").trim(),
    ),
  );
  record(!dirItems.includes("下载"), `目录行菜单无「下载」（items=${JSON.stringify(dirItems)}）`);

  console.log("\n===== 6. 预览右上角 ⋯ 菜单 = 下载 + 管理动作（2026-12-09 用户裁决） =====");
  // 收起第 5 段残留的右键菜单，左键点文件行进推入预览态（mainPage 推入，view=preview）。
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelectorAll("[role='menuitem']").length === 0);
  await page.locator('.sgroup .setrow:has-text("file1.ts")').first().click();
  // 推入态顶栏 ⋯ 触发钮（FilePreviewNavMenu aria-label）。
  const trigger = page.getByRole("button", { name: "更多操作" });
  await trigger.waitFor({ state: "visible", timeout: 8000 });
  await trigger.click();
  await page.waitForSelector("[role='menuitem']", { timeout: 6000 });
  const previewItems = await page.evaluate(() =>
    Array.from(document.querySelectorAll("[role='menuitem']")).map((el) =>
      (el.textContent ?? "").trim(),
    ),
  );
  for (const label of ["下载", "重命名", "移动到…", "删除"]) {
    record(
      previewItems.includes(label),
      `预览 ⋯ 菜单含「${label}」（items=${JSON.stringify(previewItems)}）`,
    );
  }
  // 预览菜单「下载」同样命中同源 raw URL（downloadFile 单源）。
  rawHits.length = 0;
  const previewRawReq = page.waitForRequest((req) => req.url().includes("/files/raw/"));
  await page
    .locator("[role='menuitem']:has-text('下载')")
    .first()
    .click()
    .catch(async () => {
      await page
        .locator("[role='menuitem']:has-text('下载')")
        .first()
        .evaluate((el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    });
  await previewRawReq;
  record(
    rawHits.length === 1 && rawHits[0] === "/api/projects/proj1/files/raw/file1.ts",
    `预览菜单下载命中 raw URL（hits=${JSON.stringify(rawHits)}）`,
  );

  console.log("\n===== 7. 预览 ⋯ 重命名 → 预览跟随新路径（onRenamed 通道） =====");
  // 关闭下载后残留态：菜单已随点击关闭；重开 ⋯，点「重命名」→ prompt 对话框（glisse Dialog）。
  await trigger.click();
  await page.waitForSelector("[role='menuitem']", { timeout: 6000 });
  const renameItem = page.locator("[role='menuitem']:has-text('重命名')").first();
  await renameItem.click().catch(async () => {
    await renameItem.evaluate((el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  });
  // Radix 菜单退场期仍吞 Escape（frontend-notes §49）：先等菜单真正卸载再操作 Dialog。
  await page.waitForFunction(() => document.querySelectorAll("[role='menuitem']").length === 0);
  const renameDialog = page.locator("dialog.lg-dialog[open]");
  await renameDialog.waitFor({ state: "visible", timeout: 8000 });
  const renameInput = renameDialog.getByLabel("重命名");
  await renameInput.fill("file2.ts");
  const renameResponse = page.waitForResponse((resp) => resp.url().includes("/files/rename"));
  await renameDialog.getByRole("button", { name: "重命名", exact: true }).click();
  await renameResponse;
  record(
    renameHits.length === 1 && renameHits[0].from === "file1.ts" && renameHits[0].to === "file2.ts",
    `rename 请求语义正确（hits=${JSON.stringify(renameHits)}）`,
  );
  // 预览跟随 = URL/预览请求切到新路径（同一推入容器换身份，旧路径不入栈）。
  await page.waitForFunction(() => window.location.pathname.includes("file2.ts"), null, {
    timeout: 8000,
  });
  const followed = await page.evaluate(() => window.location.pathname.endsWith("/file2.ts"));
  record(followed, "重命名后推入预览 URL 跟到新路径 file2.ts");

  await browser.close();
  console.log(allPass ? "\nALL PASS" : "\nFAIL");
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
