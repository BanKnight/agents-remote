# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-12（▾ 实例切换菜单钉底动作格按 Apple activity 形态修正并全量验证）

## 一句话状态

工作台「标题 ▾ 实例切换菜单」末尾钉底的「新建实例 / 恢复历史」已按 iOS 分享面板 action row
落地，并按用户「不符合苹果规范」反馈完成形态修正（实心 symbols + 同色 15/400 短标签）。
组件 / i18n / 原型 / spec / 决策日志 / 探针全部同步，探针 105/105 + 56/0 + 6/6 全绿，
全门禁 + CSS 落盘 + token strict 通过。**改动未提交**（等用户指示是否 commit/push）。

## 本 session 焦点

1. **组件**：`mobile-project-header.tsx` `InstanceSwitchMenu` 钉底
   `grid grid-cols-2 gap-1 p-2` + 两格 `DropdownMenuItem`：`h-18 min-h-18`（72px）、
   `gap-2`、`rounded-thumb`（10px）焦点底、`px-0`、`font-normal text-subhead
   text-ink-title`；图标 `PhosphorIcon size-6`（`plus-circle-fill` /
   `clock-counter-clockwise-fill`，24px 实心）；历史格仍随
   `projectCandidates.length === 0` 条件显隐；空态占左半格。
2. **i18n**：`workbench.menuNewInstance` →「新建实例」/ "New instance"；
   `workbench.resumeHistory` →「恢复历史」/ "Resume history"（去省略号）。
3. **文档**：`workspace-instance-switch.html`（实心 path 与生成物同源、15/400 ink-title、
   72px、p-2）、`design_spec.md` §4.2/§9、`redesign-v2.md` **§6.57**（含 Apple 三处偏差
   与修正、验证数字、watch 漏 emit 记档）。
4. **探针**：`probe-v2-m5-sheets` Part 1 → **108/108**（图标 fill≠none 且 stroke=none /
   标签 15px/400 / 标签与图标同色 / 无省略号 / 圆角 10px / 列间距 4px / en 文案不超格宽；
   等高断言 72、图标 24）。

## 关键决策（不可丢）

- Apple activity 形态三要点：① 动作图标用 **fill 字重**（sf-symbols：fill 给动作视觉强调；
  这是 §7.4「控件位 regular」的语义例外——表达动作身份而非工具钮）；② 图标与标签**同色**
  `text-ink-title`（中性 label 色，非主色蓝）；③ 标签 15/400 `text-subhead`、简短动词短语、
  **不带省略号**（activity-views：prefer a single verb or a brief verb phrase）。
- 等宽用 `grid grid-cols-2`（空态单格占左半）；不用 `flex-1`（单格会拉满整行）。
- 结构不变：两格仍是 menuitem（roving focus / 键盘可达），菜单三分区保持。

## 顺带修复的探针存量

- `probe-mobile-project-header` 自 94294da0（MobileNavBar 单源）起未迁移 `.nav/.back/.nv-t`
  → 探针 2026-12-01 起不可运行。本批迁到 `data-nav-bar` 契约（back aria-label「项目」+
  chevron 20×20 / h1 17×600 / tticn 断 fill 字形），**56/0 复绿**。
- 其余探针仍有同款 `.nav` 存量（m10-feedback-fixes / retry-config / files-cwd-memory /
  files-live-refresh），未在本批范围，记档待后续统一迁移（redesign-v2 §6.57）。

## 进度

- 实现 + 文档 + 探针全部完成并验证。
- 门禁：`bun run format:check` ✓、`bun run lint`（0 warning）✓、web typecheck ✓、
  全量 test（web 1123 pass；systemd-run 2G）✓、`ar-verify-css` ✓、token strict 0 违例 ✓、
  CSS content-type `text/css` ✓。
- design-reviewer 重试成功：无 P0；P1 图标（plus-fill 实为方块挖空加号 → plus-circle-fill）
  与 P2 三条（rounded-thumb 10 / gap-1 / px-0 防 en 截断）全部采纳并复验；§7.4 补 fill
  例外。「动作标签 15 > 列表行 13」判断项保留 15（独立动作区，绝对 Apple 活动排字阶）。

## 待办 / 遗留

1. 本批 commit + push（用户 2026-12-12 已明确指示）。
2. 探针 `.nav` 存量统一迁移（记档，非本批）。
3. 真机观察：iPhone 菜单钉底两格的观感（实心图标大小 / 标签字重 / 焦点底）。

## 阻塞 / 风险

- 无阻塞。
- **本 session 是 API 拉起的 CLI（tmux `ar-agent`）**——绝不 `respawn-pane -k -t ar-dev:0`。

## 易丢的关键上下文

- 常驻：web prod preview 43012、api dev 43011，tmux `ar-dev`。
- 探针 `bun scripts/X.mjs`；禁截图/vision；test 2G / e2e 4G cgroup（systemd-run）。
- 改 i18n 值后 watch 可能只 emit 局部 chunk → 探针读到旧文案假 FAIL，`touch
  web/src/main.tsx` 完整重建（frontend-notes §10 JS 变体）。
- 提交：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`；不提交
  untracked `.claude/skills/gen-ui/`。
- 改 web 包内文件后 `ar-verify-css` + `ar-verify-tokens`（strict 硬闸）。
- commit message 结尾：`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-12 / 触发原因：Apple 形态修正完成，验证全绿，待用户指示提交。
