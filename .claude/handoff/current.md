# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-06 02:50（**Git 面板结构化重构落地并提交** `c896dad3`；
> 门禁 / 1128 单测 / 5 探针 / git-diff e2e 全绿；**本地 3 个未 push commit**，
> 待交用户真机验收。）

## 一句话状态

批⑧ 批A（列表单源）+ 批B（Git/Wiki/Pages Apple 列表化）+ **Git 结构化（以「查看的分支」为根）**
三块实现均已完成并提交（`c896dad3` / `73c9d36f` / 批A 两 commit）。Git 面板从「平铺」改为
分支为根：分支选择行 → 工作区三件套（改动 + 提交动作 + 上游差异）→ 历史；分支页是视图
选择器（**只看不 checkout**，零写接口）。

## 本 session 焦点（Git 结构化，已收口）

1. **IA**：分支行为根上下文（查看非检出分支时副行「本地在 X」）；工作区三件套只在查看
   检出分支时出现；上游差异从属工作区（两行摘要 + 内联展开 `.gitsub`）；历史属于查看分支
   （最近 3 条 + 全部历史）；非检出分支只给一行说明，不伪造空态。
2. **状态**：`workbenchGitViewedBranchAtom`（plain，不持久化）+ `useViewedGitBranch`；
   深链 `?branch=` 单向种入；删除分支 → 历史查询失败触发 branches 失效 → 自动回退 HEAD。
3. **数据**：上游数字取 `/git/diff` 的 `branch`（10s 轮询，单一来源）；`/git/ahead-behind`
   仅展开时请求。提交/放弃按 git 前缀 + `gitDiffListQueryKey` 双失效。
4. **两端**：桌面右栏 GitToolTab 栈 / 移动 L3 路由（`githistory` / `gitbranches` /
   `gitcommit_<hash>`）共用同一份 `GitToolPanel`；返回文案统一「返回 Git」。

## 关键决策（不可丢）

1. **「切换分支」= 仅查看**（用户明确）——不 checkout、不加写接口；刷新回 HEAD。
2. **上游差异从属工作区**：不设独立 `.sect`，摘要/明细并入工作区容器；数字以 diff.branch
   为单一管道，明细走 ahead-behind 且按需请求。
3. **错误不是空数据**：diff/log/branches/上游展开四处的失败态都不投影成 0 条。
4. **列表单源**：三面板全用 `ListGroup plain` + `ListRow`；「全部历史」行无行首图标（与
   提交行同列）。
5. 批B 决策继续有效：Git 状态字母徽章双编码、Wiki `.tgrp` 保留交互语义、底部动作 = grouped
   行、MoveSheet `.mvrow` 推迟。

## 进度（已完成）

- commit（本地 main，**未 push**，累计 3 个）：
  - `c896dad3` feat(web): Git 面板以「查看的分支」为根重构
  - `73c9d36f` feat(web): Git / Wiki / Pages 三面板改 Apple 列表形态（批B）
  - 批A 两 commit（列表单源 + 文件列表 plain）
- 本轮验证：format:check / lint 0/0 / typecheck / 单测 **1128 pass**（cgroup 2G）/
  `ar-verify-css.mjs` / `ar-verify-tokens.mjs` 0 违例。
- 探针：`probe-tool-panels-apple` 65/0、`probe-git-branch-context` 28/0、
  `probe-v2-m4-tools-l3` 80/0、`probe-v2-m8-gaps` 69/0、`probe-inspector-row-menus` ALL PASS。
- e2e（4G）：`git-diff` 2/2。

## 待办

1. **交用户真机验收**（批A + 批B + Git 结构化，清单见下）；push 需用户点头。
2. 已知遗留（记入 redesign-v2 §6.40 范围外）：header gitchip 与面板根在查看非 HEAD 时
   两个分支名并存；`onOpenBranches` 可选但行恒可聚焦；上游 commit 列表无 limit。
3. 批A 存量探针 `.frow` 选择器过期（probe-files-* 系列），后续统一治理。
4. MoveSheet `.mvrow` 迁入单源（待 sheet 面内距契约）。

### 真机验收清单（Git 结构化 · 重点）

① 桌面右栏 Git 根：分支行 → 工作区（改动/提交动作/上游两行）→ 历史，四块节奏是否
   读得出层级（上游不应看起来像并列段）；上游 ↑/↓ 行点开明细、再点收起，展开时
   骨架/失败文案是否自然。
② 分支页选一个非检出分支：工作区与上游消失、只留一行「仅在已检出的 X 上显示」、历史
   跟随；点回检出分支恢复；刷新后回 HEAD。
③ 移动 L3 同链路（Git tab → 分支页 → 选分支 → 回根），返回文案「返回 Git」。
④ 右栏窄宽下：分支行 ↑N↓N、上游行 chevron、全部历史行对齐是否拥挤/错位。

（批A / 批B 验收清单沿用上一版快照 `20261206-0247.md`。）

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；`run-e2e.ts` 只接受一个 spec 路径位置参数。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- commit 标准 `git add <paths> && git commit`；**不含**未跟踪 `.claude/skills/gen-ui/`；
  尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-06 02:50 / 触发原因：Git 结构化重构提交完成 + 全门禁/探针/e2e 复绿，
待真机验收与 push。
