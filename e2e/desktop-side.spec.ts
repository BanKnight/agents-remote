import { expect, test, type Page } from "@playwright/test";

/**
 * §6.12k 合并 side（第十一轮问题 2：4 列 → 3 列，05/04 原型恒定 side 单栏）桌面结构断言。
 *
 * side 自上而下：项目组（ghead「Projects」可折叠：标题 + chevron 是 button、右侧 plus 与
 * 折叠左栏；srow2 项目行）→ 会话区 = 按项目分组的可折叠列表（2026-12-07 反馈⑤：去「项目/
 * 全部」seg4 切换，只保留全部；组头 = `<name> · <count>` 标题 button + glisse Toolbar
 * 的历史 / 新建两个 icon 按钮）→ footnav 三项（All Files / Plugins / Settings，active =
 * .on class，无 aria-current）。
 * 组头「历史」= 该项目历史（05c）：标题行切 `Session history · <name>`，右侧 Toolbar
 * 单项返回箭头回分组列表。
 *
 * 已退役断言对象（勿复活）：middle tab bar（Overview/History/Plugins 切左栏主体）、4 目的地
 * 活动栏（Projects/Workbench/Files/Plugins 按钮列）、左栏 seg4「项目/全部」作用域切换。
 */

const password = process.env.E2E_PASSWORD ?? "secret";
const projectName = process.env.E2E_PROJECT_NAME ?? "demo";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
});

// §6.12k side nav（aria-label = nav.primaryAria = "Primary navigation"，aria 语义沿用）。
const side = (page: Page) => page.locator("nav.side");

// 项目行定位器：title 属性 = 项目名，项目行独有（会话行/组头无 title）。
const projectRow = (page: Page) => page.locator(`nav.side .srow2[title="${projectName}"]`);
// 项目组头（会话区）：data-side-group-header = 项目名。
const groupHeader = (page: Page, name = projectName) =>
  page.locator(`nav.side [data-side-group-header="${name}"]`);
// 项目段标题 button（可折叠）：组头行内第一个 button（标题 + chevron）。
const projectsToggle = (page: Page) => page.getByRole("button", { name: "Projects", exact: true });

test("project scope: side 结构（项目行选中 + 会话组头 Toolbar + footnav 三项）", async ({
  page,
}) => {
  await projectRow(page).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  // 项目行选中态：aria-current="page"（selrow 视觉由 class 承载，aria 语义这里断）。
  await expect(projectRow(page)).toHaveAttribute("aria-current", "page");

  // 会话组头：按项目分组（`<name> · <count>`），标题 button 可折叠 + Toolbar 两按钮。
  await expect(groupHeader(page)).toBeVisible();
  await expect(groupHeader(page).locator(".tt")).toHaveText(new RegExp(`^${projectName} · \\d+$`));
  await expect(
    groupHeader(page).getByRole("button", { name: "View session history" }),
  ).toBeVisible();
  await expect(groupHeader(page).getByRole("button", { name: "New session" })).toBeVisible();
  // 直接子级限定：Toolbar 的「New session」也带 aria-expanded（aria-haspopup 菜单）。
  await expect(groupHeader(page).locator("button[aria-expanded]").first()).toHaveAttribute(
    "aria-expanded",
    "true",
  );

  // footnav 三项存在；工作台态 0 项 active（原型 05）。
  const footnav = side(page).locator(".footnav button");
  await expect(footnav.filter({ hasText: "All Files" })).toBeVisible();
  await expect(footnav.filter({ hasText: "Plugins" })).toBeVisible();
  await expect(footnav.filter({ hasText: "Settings" })).toBeVisible();
  const activeCount = await footnav.evaluateAll(
    (els) => els.filter((el) => el.className.includes("on")).length,
  );
  expect(activeCount).toBe(0);

  // 退役对象不在：middle tab 三钮、活动栏 [Workbench] / seg4 tablist 均不在 side。
  await expect(side(page).getByRole("button", { name: "Overview", exact: true })).toHaveCount(0);
  await expect(side(page).getByRole("button", { name: "History", exact: true })).toHaveCount(0);
  await expect(side(page).getByRole("button", { name: "Workbench", exact: true })).toHaveCount(0);
  await expect(side(page).getByRole("button", { name: "Files", exact: true })).toHaveCount(0);
  await expect(side(page).getByRole("tablist")).toHaveCount(0);
});

test("分组折叠：项目段与会话组头都可折叠（aria-expanded 翻转 + 收起态 inert）", async ({
  page,
}) => {
  await projectRow(page).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  // ── 会话组头折叠 ──
  const toggle = groupHeader(page).locator("button[aria-expanded]").first();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // 收起态：CollapsibleRows 内层 = 0fr → visibility hidden + inert（不可达）。
  await expect(page.locator(`nav.side [data-side-group="${projectName}"] [inert]`)).toHaveCount(1);
  await expect(page.locator(`nav.side [data-side-group="${projectName}"] .srow2`)).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(`nav.side [data-side-group="${projectName}"] [inert]`)).toHaveCount(0);

  // ── 项目段折叠（组头行高 20 不破第一行同线，折叠状态同 CollapsibleRows） ──
  await expect(projectsToggle(page)).toHaveAttribute("aria-expanded", "true");
  await projectsToggle(page).click();
  await expect(projectsToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(projectRow(page)).toBeHidden();
  await projectsToggle(page).click();
  await expect(projectsToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(projectRow(page)).toBeVisible();
});

test("组头历史：该项目历史视图 + Toolbar 返回箭头回分组列表", async ({ page }) => {
  await projectRow(page).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  // 组头「历史」= 该项目历史（明确取舍：非全局）。
  await groupHeader(page).getByRole("button", { name: "View session history" }).click();
  await expect(side(page).getByText(`Session history · ${projectName}`)).toBeVisible();
  // 返回 = Toolbar 单项箭头（aria-label = workbench.historyBackAria）。
  const back = side(page).getByRole("button", { name: "Back to session groups" });
  await expect(back).toBeVisible();
  // 历史视图与分组列表互斥：组头（历史 / 新建）不在。
  await expect(groupHeader(page)).toHaveCount(0);

  await back.click();
  await expect(groupHeader(page)).toBeVisible();
  await expect(side(page).getByRole("button", { name: "Back to session groups" })).toHaveCount(0);
});

test("footnav 三项导航 + active .on 跟随（All Files→/files、Plugins→/plugins、Settings→leftMode）", async ({
  page,
}) => {
  const footnav = side(page).locator(".footnav button");

  // All Files → /files，.on 跟随。§6.12k review P2③：mainPage 态 side 恒定（07m/09m/10m
  // 「side 仅遮盖主区」）——由 workbenchLastProjectAtom 驱动，会话分组列表仍在。
  await footnav.filter({ hasText: "All Files" }).click();
  await expect(page).toHaveURL(/\/files$/);
  await expect(footnav.filter({ hasText: "All Files" })).toHaveClass(/on/);
  await expect(groupHeader(page)).toBeVisible();

  // Plugins → /plugins。
  await footnav.filter({ hasText: "Plugins" }).click();
  await expect(page).toHaveURL(/\/plugins$/);
  await expect(footnav.filter({ hasText: "Plugins" })).toHaveClass(/on/);

  // Settings → /projects?leftMode=settings（mainPage 07m）。
  await footnav.filter({ hasText: "Settings" }).click();
  await expect(page).toHaveURL(/leftMode=settings/);
  await expect(footnav.filter({ hasText: "Settings" })).toHaveClass(/on/);
});

test("scope 优先级：/files mainPage 点项目行回工作台（scope 优先，树消失）", async ({ page }) => {
  // footnav 进 /files mainPage：树在 main 区（side 外）。
  await side(page).locator(".footnav button", { hasText: "All Files" }).click();
  await expect(page).toHaveURL(/\/files$/);
  const tree = page.getByLabel("Project files");
  await expect(tree).toBeVisible();

  // 点 side 项目行 → /projects/demo（scope 优先），mainPage 退出、rootBrowse 树消失。
  await projectRow(page).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));
  await expect(tree).toHaveCount(0);
  await expect(projectRow(page)).toHaveAttribute("aria-current", "page");
});

test("project ↔ /files: WorkbenchShell <main> stays mounted (no WS reconnect)", async ({
  page,
}) => {
  await projectRow(page).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  // 在 WorkbenchShell 根 <main> 上打 marker。DOM 节点若被 React 卸载重建，marker 丢失。
  await page.evaluate(() => {
    const main = document.querySelector("main");
    if (main) main.setAttribute("data-e2e-shell-persist", "1");
  });

  // project → /files（footnav All Files）→ 点项目行回工作台。同一 <main> DOM 节点存活
  //（marker 仍在）→ WorkbenchShell 从未卸载 → InstanceArea（含终端 WS/xterm）保活。
  await side(page).locator(".footnav button", { hasText: "All Files" }).click();
  await expect(page).toHaveURL(/\/files$/);
  await projectRow(page).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  const survived = await page.evaluate(
    () => document.querySelector("main")?.getAttribute("data-e2e-shell-persist") === "1",
  );
  expect(survived).toBe(true);
});
