# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-06 07:15（**Git 版式重做（grouped / 标题层次 / glisse 主按钮）+
> design review + code review 修复全部落地**；门禁 / 1128 单测 / 5 探针 / git-diff e2e
> 全绿；本轮改动**待提交**，push 待用户点头。）

## 一句话状态

Git 页面在「以查看的分支为根」的 IA 之上完成版式重做：iOS inset grouped 分组卡 +
移动 large title / SectionTitle 标题层次 + 提交改 glisse filled 主按钮 + 分支预览 ≤3 行
+「全部分支」入口；分支页同步升级。两轮 review 的修复（HEAD 单源、预览保底、命中区、
探针时序等）已消化，全部门禁与回归绿。

## 本 session 焦点（Git 版式重做，已收口）

1. **分组列表**：分支 / 工作区 / 历史 = `SectionTitle` + `ListGroup variant="grouped"`；
   分支页本地 / 远程两张 grouped 卡；检视器面压回 compact 档（13 / min-height 31）。
2. **标题层次**：移动面板 `LargeTitleHeading`「Git」34/41 700；SectionTitle 20/25 600；
   检视器隐藏内容 h1（已有 Inspector 标题 + 标签条）。
3. **提交 = glisse** `Button variant="filled" size="lg" tint=--primary`：40 高、全宽、
   `::before` 上下外扩 2px = 44 命中；page 17/600、检视器 13/600（unlayered 覆写）。
4. **分支预览 ≤3**：查看中 → HEAD → 本地 → 远程，去重截 3；「全部分支」行带总数；
   点预览行就地切换查看，不导航、不 checkout。
5. **上游仍从属工作区**：独立卡但无独立 SectionTitle，顺序 = 改动卡 → 提交按钮 → 上游卡。

## 关键决策（不可丢）

1. **「切换分支」= 仅查看**（用户明确）——不 checkout、不加写接口；刷新回 HEAD。
2. **HEAD 身份单源 = `gitDiffListQueryKey` 的 `diff.branch`**（10s 轮询）：根面板与分支页
   的「已检出 / 选回 HEAD」都读它，`branches.current` 只作首载兜底；避免外部 checkout 后
   快照冻结出现双「已检出」/ 点 A 高亮 B。`isCurrent` 退出身份判断。
3. **错误不是空数据**：diff/log/branches/上游展开的失败态都显式报错，不投影成 0 条；
   分支失败仍保留 seeded HEAD / viewed 行与「全部分支」入口。
4. **预览必须包含查看中的分支**：branches 未到 / 失败时 seed `viewedRef`，否则「查看分支
   是根」的上下文会在根页消失。
5. **列表单源 + 骨架同形**：面板全用 `ListGroup` + `ListRow`；首载骨架 `embedded` 直接进
   grouped 卡（不嵌 plain 组）。
6. 批B 决策继续有效：Git 状态字母徽章双编码、Wiki `.tgrp`、底部动作 = grouped 行、
   MoveSheet `.mvrow` 推迟。

## 进度

- 已完成（本轮，工作区未提交）：
  - `project-tool-panels.tsx`：GitToolPanel 版式重写、分支预览、glisse 提交按钮、
    HEAD 单源副行、预览 seed、骨架 embedded。
  - `mobile-l3.tsx`：L3GitBranches grouped + SectionTitle；diff.branch authoritative HEAD
    （同 key 缓存 + 轮询）。
  - `shell-primitives.tsx`：`ListRowSkeleton` 增 `embedded`。
  - `v2-primitives.css` / `index.css`：grouped 双行 / 检视器 compact / `.gitsub` 缩进 /
    large title 隐藏 / glisse 按钮字号字重与命中区。
  - i18n `git.pageTitle`；design_spec §4.4 / §7.9；redesign-v2 §6.40.b（含两轮 review 记录）。
  - 探针：apple / branch-context / m4 / m8 / inspector-row-menus 全部更新并通过；
    e2e git-diff 更新并通过。
- 本轮验证（最终）：format:check 通过 / lint 0 warning / typecheck 通过 /
  单测 **1128 pass**（cgroup 2G）/ `ar-verify-css` + `ar-verify-tokens` 0 违例 /
  apple **68/0**、branch-context **31/0**、m4 **80/0**、m8 **87/0**、
  inspector-row-menus **ALL PASS** / e2e git-diff **2/2**（4G）。

## 待办

1. **提交本轮改动**（`git add` 指定路径，排除未跟踪 `.claude/skills/gen-ui/`）。
2. **交用户真机验收**；push 需用户明确点头（此前 3 个 commit 也未 push）。
3. 已知遗留（redesign-v2 记录、本轮不改）：移动面板 nav h1（项目名）与内容 h1「Git」
   并存；选中态只有底色、无 checkmark（`aria-pressed` 待随单选组规范化）；检视器
   compact 面卡外边距 / SectionTitle 高度仍按 page 档。
4. 批A 存量探针 `.frow` 选择器过期（probe-files-* 系列），后续统一治理。
5. MoveSheet `.mvrow` 迁入单源（待 sheet 面内距契约）。

### 真机验收清单（Git 版式重做 · 重点）

① 移动 Git 根：large title「Git」→ 分支 / 工作区改动 / 历史 三段 20/600 标题 + grouped
   卡的节奏是否像项目页；卡间留白、圆角是否与设置页一致。
② 分支卡：最多 3 行 +「全部分支 · 4 ›」；查看中的分支在首位且有底色；点其它行就地切换、
   不跳页；切到远程分支后上下文仍在。
③ 工作区：改动卡 → 全宽蓝色「提交 N 项更改…」按钮 → 上游 ↑/↓ 卡；按钮按下去是否有
   glisse 高光、44 高命中是否好按；上游展开明细 / 收起是否自然。
④ 查看非检出分支：工作区与上游消失、只留一行说明；历史跟随；点回检出分支恢复。
⑤ 分支页：本地 / 远程 SectionTitle + 两张卡；「已检出 / 已合并」副行；底部只读说明。
⑥ 桌面右栏：内容 h1 不出现；行高仍紧凑（13 / 31）；提交按钮 13/600、宽度贴合面板 −32。
⑦ 外部 checkout 后停留分支页：不应出现两行「已检出」；选回 HEAD 的高亮应落在新 HEAD。

（批A / 批B / Git 结构化验收清单沿用快照 `20261206-0247.md`。）

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；`run-e2e.ts` 只接受一个 spec 路径位置参数。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- glisse Button 内部有 aria-hidden understudy 副本：textContent 翻倍（用 startsWith），
  选择器用 `:not([aria-hidden="true"])`。
- commit 标准 `git add <paths> && git commit`；**不含**未跟踪 `.claude/skills/gen-ui/`；
  尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-06 07:15 / 触发原因：Git 版式重做 + design/code review 修复收口，
全门禁/探针/e2e 复绿，待提交与真机验收。
