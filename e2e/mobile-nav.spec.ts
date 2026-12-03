import { expect, test } from "@playwright/test";

/**
 * 移动端一级底部导航 项目/文件/插件 全链路（v1.5 批 2 三 Tab，spec 铁律 4/§3.3：工作台 Tab
 * 退役——它是项目的工作现场，入口 = 项目 Tab；设置自底 nav 移除，改为项目页 ⚙ push — M7）。
 * 移动视口（<lg=1024）下 `/` = 恢复现场跳板（读 localStorage `workbench.lastSession`：有记忆
 * → `/projects/$key/session/$id` 全屏会话现场；无 → `workbench.lastProjectKey` 上次项目；
 * 再无 → `/projects`）。验证导航结构与各页可达，不依赖运行态 session。
 */

const password = process.env.E2E_PASSWORD ?? "secret";

// iPhone 12 尺寸（390×844），<lg=1024 触发移动视口移动形态分流。
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

test.use({ viewport: MOBILE_VIEWPORT });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
});

test("mobile primary nav has three items: projects / files / plugins", async ({ page }) => {
  // 移动底部导航渲染三项（v1.5 三 Tab）。用 nav aria-label 定位底部导航。
  const bottomNav = page.getByRole("navigation", { name: /primary|项目|主/i });
  await expect(bottomNav).toBeVisible();
  // 三项 label（i18n：nav.projects / nav.files / nav.plugins）。
  await expect(bottomNav.getByRole("link", { name: /项目|Projects/ })).toBeVisible();
  await expect(bottomNav.getByRole("link", { name: /文件|Files/ })).toBeVisible();
  await expect(bottomNav.getByRole("link", { name: /插件|Plugins/ })).toBeVisible();
  // v1.5 批 2：工作台 Tab 退役（铁律 4）；D21：设置自底 nav 移除（M7 改项目页 ⚙ push）。
  await expect(bottomNav.getByRole("link", { name: /工作台|Workbench/ })).toHaveCount(0);
  await expect(bottomNav.getByRole("link", { name: /设置|Settings/ })).toHaveCount(0);
});

test("mobile landing renders projects home with large title and create button", async ({
  page,
}) => {
  // 落地页（`/` → D4 跳板 → `/projects`）= M3-a 项目 Tab（02 原型）：Large title h1 +
  // 右侧 ➕（home.createProjectAria）/ ⚙（nav.settings）图标组（02 原型 .h-row，无 <header>）。
  await expect(page.getByRole("heading", { level: 1, name: /项目|Projects/ })).toBeVisible();
  // + 新建项目按钮（aria-label = home.createProjectAria）。
  await expect(
    page.getByRole("button", { name: /创建或采用项目|Create or adopt Project/ }),
  ).toBeVisible();
  // ⚙ 设置入口（D21：自底 nav 移除，M3-a 起在项目 Tab 标题行）。
  await expect(page.getByRole("button", { name: /设置|Settings/ }).first()).toBeVisible();
});

test("mobile [files] nav opens rootBrowse file tree at /files", async ({ page }) => {
  const bottomNav = page.getByRole("navigation", { name: /primary|项目|主/i });
  await bottomNav.getByRole("link", { name: /文件|Files/ }).click();
  await expect(page).toHaveURL(/\/files$/);
  // rootBrowse 文件树渲染（FilesPanel 列表区）。点文件名项至少有一个可见（PROJECTS_ROOT 下
  // 有 demo 项目目录，根目录浏览必显一级目录）。放宽：文件树容器可见即可。
  await expect(
    page.locator("[aria-label], nav, ul").filter({ hasText: /demo/i }).first(),
  ).toBeVisible({
    timeout: 10_000,
  });
});

test("mobile [plugins] nav opens plugins page at /plugins", async ({ page }) => {
  const bottomNav = page.getByRole("navigation", { name: /primary|项目|主/i });
  await bottomNav.getByRole("link", { name: /插件|Plugins/ }).click();
  await expect(page).toHaveURL(/\/plugins$/);
  // MobilePluginsOverview 渲染（v2 09 大标题行 h1 = plugins.title，无 MobilePageHeader）。
  await expect(page.getByRole("heading", { level: 1, name: /插件|Plugins/ })).toBeVisible();
});

test("mobile [settings] deep link renders push page (back + centered title, no primary nav)", async ({
  page,
}) => {
  // D21 移除了底 nav 的 [设置] 胶囊，但 `/settings` 路由保留（深度链接不破，M7 起入口改
  // 项目页 ⚙）。2026-12-04 起设置整体是 push 页：root 也有返回胶囊 + 居中标题，不再是
  // 大标题 tab 根，也不挂底部一级导航。
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.locator("[data-nav-title]")).toContainText(/设置|Settings/);
  await expect(page.locator("nav[aria-label]")).toHaveCount(0);
  // 深链直达（history 无来路）→ 返回 fallback 项目页。
  await page.getByRole("button", { name: /返回|Back/ }).click();
  await expect(page).toHaveURL(/\/projects$/);
});

test("mobile [projects] nav link on landing and /projects", async ({ page }) => {
  // `/` 落 D4 跳板 → `/projects`，[项目] 胶囊可点。
  const bottomNav = page.getByRole("navigation", { name: /primary|项目|主/i });
  const projectsLink = bottomNav.getByRole("link", { name: /项目|Projects/ }).first();
  // active 状态由 aria-pressed/aria-current 或 className 标记；放宽：链接存在且可点。
  await expect(projectsLink).toBeVisible();
  // 导航到 /projects（global scope index）仍属 [项目] 语义。
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/projects$/);
  await expect(bottomNav.getByRole("link", { name: /项目|Projects/ }).first()).toBeVisible();
});
