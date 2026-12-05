import { expect, test, type Locator } from "@playwright/test";

const password = process.env.E2E_PASSWORD ?? "secret";
const projectName = process.env.E2E_PROJECT_NAME ?? "demo";

test("authenticated user can inspect Git worktree and staged diffs", async ({ page }) => {
  await page.goto("/");

  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  // Desktop workbench: enter the project, then drive the Git inspection tab via
  // the URL-visible ?rightTab=git state. §6.12j 批次 3 检视 IA 收敛：左栏 middle tab
  // [Git] 已删，Git 检视归右栏 Inspector。2026-12 Git 结构化（design_spec §4.4）：
  // 右栏 git tab = 以「查看分支」为根——分支行 → 工作区（改动 + 提交动作 + 上游摘要）→
  // 历史（最近提交 + 全部历史）。点改动行 → 栏内 diff 详情态（data-role="l3-git-diff"）。
  // §6.12k 合并 side 项目行（title 属性 = 项目名，项目行独有）进项目。
  const projectRow = page.locator(`nav.side .srow2[title="${projectName}"]`);
  await expect(projectRow).toBeVisible();
  await projectRow.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  await page.goto(`/projects/${projectName}?rightTab=git`);
  // 深链映射（v1.4 批3）：?rightTab=git 渲染期一次性映射为「面板展开 + git 标签激活」
  //（不写回 URL，右栏自动展开无需点 RailButton）——aside 直接出现（DOM 第 2 个
  // complementary），ptabs「Git」标签激活。
  const files = page.getByRole("complementary").nth(1);
  await expect(files.getByRole("tab", { name: "Git", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // .setrow 查询限定 git 叠层容器：ptabs 叠层保活下 files 标签的同名树行（README.md 等）
  // 仍在 DOM（invisible）——不限定的多匹配会 strict violation。
  const gitRows = files.locator('[data-panel-tab-body="git"] .setrow');
  await expect(gitRows.filter({ hasText: /README\.md/ })).toBeVisible();
  await expect(gitRows.filter({ hasText: /src\/index\.ts/ })).toBeVisible();
  await expect(gitRows.filter({ hasText: /notes\.txt/ })).toBeVisible();

  await gitRows.filter({ hasText: /README\.md/ }).click();
  const diff = files.locator('[data-role="l3-git-diff"]');
  await expect(diff).toContainText("README.md");
  await expect(diff).toContainText("+git-diff-e2e-worktree-ok");

  // 栏内详情态独占列表位（非旧 GitDiffPanel inline 并存）：返回列表再点下一行。
  // 结构化根：分支行 + 工作区 + 上游 + 历史段——「全部历史」行 → 栏内历史（03t）→
  // 点 commit → 栏内 commit 详情（03u），返回逐级弹栈。
  // 先退出上方 diff 详情态（详情独占列表位）再断言列表态的段。
  await files.getByRole("button", { name: "Back to Git" }).click();
  await expect(gitBody(files).locator("[data-git-branch-row]").first()).toBeVisible();
  await expect(gitBody(files).locator("[data-git-all-history]")).toBeVisible();
  await gitBody(files).locator("[data-git-all-history]").click();
  const history = files.locator('[data-role="l3-git-history"]');
  await expect(history).toBeVisible();
  await history.locator("[data-commit-row]").first().click();
  await expect(files.locator('[data-role="l3-git-commit"]')).toBeVisible();
  await files.getByRole("button", { name: "Back to history" }).click();
  await expect(history).toBeVisible();
  await files.getByRole("button", { name: "Back to Git" }).click();
  await expect(gitRows.filter({ hasText: /README\.md/ })).toBeVisible();

  // 查看分支上下文（不 checkout）：选非检出分支 e2e-view → 工作区隐藏、分支预览行副行
  // 提示「Checked out: main」、历史跟随该分支；选回 main 恢复工作区。
  await gitBody(files).locator("[data-git-branch-all]").click();
  await expect(files.locator('[data-role="l3-git-branches"]')).toBeVisible();
  await files.locator('[data-branch-row="e2e-view"]').click();
  const branchRow = gitBody(files).locator('[data-git-branch-row][aria-pressed="true"]');
  await expect(branchRow.locator(".tt")).toHaveText("e2e-view");
  await expect(branchRow.locator(".st")).toContainText("main");
  await expect(gitBody(files).locator("[data-git-commit-action]")).toHaveCount(0);
  await expect(gitRows.filter({ hasText: /README\.md/ })).toHaveCount(0);
  await expect(gitBody(files).locator("[data-git-upstream-ahead]")).toHaveCount(0);
  await branchesBackToMain(files);
  await expect(gitRows.filter({ hasText: /README\.md/ })).toBeVisible();
});

/** Git 工具面板主体（右栏 tab body）。 */
function gitBody(files: Locator) {
  return files.locator('[data-panel-tab-body="git"]');
}

/** 从分支页选回检出分支 main（查看上下文复位，后续用例不受影响）。 */
async function branchesBackToMain(files: Locator) {
  await gitBody(files).locator("[data-git-branch-all]").click();
  await files.locator('[data-branch-row="main"]').click();
  await expect(gitBody(files).locator('[data-git-branch-row][aria-pressed="true"] .tt')).toHaveText(
    "main",
  );
}

test("authenticated user can commit selected changes from the worktree panel", async ({ page }) => {
  await page.goto("/");

  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  const projectRow = page.locator(`nav.side .srow2[title="${projectName}"]`);
  await expect(projectRow).toBeVisible();
  await projectRow.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectName}`));

  await page.goto(`/projects/${projectName}?rightTab=git`);
  const files = page.getByRole("complementary").nth(1);
  const gitRows = files.locator('[data-panel-tab-body="git"] .setrow');
  await expect(gitRows.filter({ hasText: /notes\.txt/ })).toBeVisible();

  // 提交入口 = 工作区卡下方的 filled 主操作按钮（有工作区改动才显）。glisse Button
  // 会在内部附一份 aria-hidden 的 understudy 副本，锚点须排除它（strict mode）。
  await gitBody(files).locator('[data-git-commit-action]:not([aria-hidden="true"])').click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  // 03m2 编号②：M/A/D/R 默认勾、untracked 默认不勾（防密钥误提交）——README.md
  //（worktree M）与 src/index.ts（staged M）勾选、notes.txt（untracked）不勾。
  const rows = sheet.locator(".crow2");
  await expect(rows.filter({ hasText: /README\.md/ }).locator(".cb.on")).toHaveCount(1);
  await expect(rows.filter({ hasText: /src\/index\.ts/ }).locator(".cb.on")).toHaveCount(1);
  await expect(rows.filter({ hasText: /notes\.txt/ }).locator(".cb:not(.on)")).toHaveCount(1);
  // 信息必填：空信息提交钮禁用；勾选计数联动按钮文案（untracked 默认不勾不计入）。
  const commitBtn = sheet.locator("button.cbtn");
  await expect(commitBtn).toHaveText("Commit (2 files)");
  await expect(commitBtn).toBeDisabled();
  await rows.filter({ hasText: /README\.md/ }).click();
  await expect(commitBtn).toHaveText("Commit (1 files)");
  await rows.filter({ hasText: /README\.md/ }).click();
  await expect(commitBtn).toHaveText("Commit (2 files)");

  // 填信息提交 → sheet 关 → 勾选行（README.md + staged src/index.ts）变更清零、
  // untracked notes.txt（默认不勾 = 不提交）保留；invalidate 生效即时反映。
  await sheet.locator("textarea.cmsgin").fill("e2e: commit all pending changes");
  await commitBtn.click();
  await expect(sheet).toBeHidden();

  await expect(gitRows.filter({ hasText: /README\.md/ })).toHaveCount(0);
  await expect(gitRows.filter({ hasText: /src\/index\.ts/ })).toHaveCount(0);
  await expect(gitRows.filter({ hasText: /notes\.txt/ })).toBeVisible();

  // 历史 +1：initial + 本次提交 = 2 行（03t 历史列表 = 列表单源提交行）。
  await gitBody(files).locator("[data-git-all-history]").click();
  const history = gitBody(files).locator('[data-role="l3-git-history"]');
  await expect(history).toBeVisible();
  await expect(history.locator("[data-commit-row]")).toHaveCount(2);
});
