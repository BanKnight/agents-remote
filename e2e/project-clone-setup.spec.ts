import { type Page, expect, test } from "@playwright/test";

/**
 * 新建项目 GitHub clone 导入（第三个 tab）——不跑真 clone（真网全流程交一次性手动验证）。
 * 覆盖：弹层打开 → 三个 tab 在 → 切 clone tab 表单可见 + 名称预填 → 非法 URL 提交出红框
 * （服务端 400 分类文案）。
 */

const password = process.env.E2E_PASSWORD ?? "secret";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
});

/** 打开「新建/采用/克隆」弹层并切到 clone tab。 */
async function openCloneTab(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: /创建或采用项目|Create or adopt Project/ })
    .first()
    .click();
  const tablist = page.getByRole("tablist");
  await expect(
    tablist.getByRole("tab", { name: /从 GitHub 克隆|Clone from GitHub/ }),
  ).toBeVisible();
  await tablist.getByRole("tab", { name: /从 GitHub 克隆|Clone from GitHub/ }).click();
}

test("clone tab 可达：表单可见 + URL 输入预填项目名", async ({ page }) => {
  await openCloneTab(page);
  await expect(page.getByText(/GitHub 仓库链接|GitHub repository URL/)).toBeVisible();
  const nameInput = page.locator('input[id$="-clone-name"]');
  await expect(nameInput).toHaveValue("");
  // URL 输入 → 名称自动预填（guessRepoName，name 未手动编辑时）
  const urlInput = page.locator('input[id$="-clone-url"]');
  await urlInput.fill("https://github.com/anthropics/claude-code");
  await expect(nameInput).toHaveValue("claude-code");
});

test("非法 URL 提交 → 服务端 400 红框（不跑真 clone）", async ({ page }) => {
  await openCloneTab(page);
  const urlInput = page.locator('input[id$="-clone-url"]');
  await urlInput.fill("git@github.com:o/r.git");
  await page.getByRole("button", { name: /克隆并进入|Clone and enter/ }).click();
  // 断言服务端分类文案原文（SSH 拒绝）：不能用含 "GitHub" 的宽正则——clone tab 恒可见的
  // label/hint 就含 GitHub，宽正则会让断言恒真（400 红框回归静默漏检）。
  await expect(page.getByText(/SSH clone URLs are not supported/i)).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("tablist")).toBeVisible();
});
