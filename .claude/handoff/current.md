# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-06 09:40（**Git 面板第三轮反馈（上游分组改版 / 推送按钮 + 确认弹层 /
> 深层页转场补全）+ 两轮 reviewer 遗留全部落地**；门禁 / 1130 单测 / 6 套探针 / git-diff e2e
> 全绿；本轮改动**待提交**，push 待用户点头。）

## 一句话状态

在「Git 版式重做」之上完成用户第三轮 3 点反馈：上游分组统计上标题行、折叠进标题行右侧；
推送按钮独立全宽 + 确认弹层后执行（api 新增 push 写服务）；深层页转场查漏补缺（路由深度档
补 git/plugins，桌面右栏三栈与移动面板 inner diff 补元素级 `.stack-page` 转场）。review
遗留 12 条一并收口，全部门禁/探针/e2e 绿。

## 本 session 焦点（第三轮反馈，已收口）

1. **上游分组改版**（`project-tool-panels.tsx`）：`SectionTitle` 行右侧放 `↑N ↓N` +
   chevron（展开 rotate-90）；`upstreamExpanded: boolean` 单卡同时承载 ahead/behind，
   卡内「子标签行（13/ink-2，非交互）+ 提交行」；`CollapsibleRows` 从
   `mobile-projects-home.tsx` 提升到 `shell-primitives.tsx` 共享。
2. **推送按钮**：上游卡下方独立全宽 glisse `Button variant="filled" size="lg"`；
   条件 `viewingHead && upstream && ahead > 0`；`data-git-push-action`。
3. **推送全链路**：shared `GitPushResponse` + `PROJECT_GIT_NO_UPSTREAM`/`PROJECT_GIT_PUSH_FAILED`；
   `ProjectGitWriteService.push()`（rev-parse 分支/upstream → rev-list ahead → `git push`
   argv + 60s 超时 + `GIT_TERMINAL_PROMPT=0`；**错误 message 不回显 URL/stderr**）；
   路由 `/git/push` POST gate；client 60s；`web/src/components/git/push-dialog.tsx` 确认弹层
   （ahead 提交列表 + 错误码 i18n，失败不关层）。
4. **转场补全**：`view-transition.ts` 深度档 —— git commit/diff → 3、`/plugins/{skill,mcp}/…`
   → 2；`web/src/lib/use-stack-exit.ts`（`STACK_EXIT_MS=160`，返回 `{begin,cancel,phase,push,settle}`）
   + `.stack-page` 元素级动画（enter `stack-page-in` / exit `stack-page-out` forwards，
   `--stack-page-shift` 24px、`[data-stack-variant="full"]`=100%）。接入：桌面临检器三栈
   （Files/Git/Wiki）+ 移动 `panelDiff`。
5. **退出期可交互性（探针实抓的定案）**：退出动画 + 延迟 pop 期间旧层与露出的下层都不可
   交互——旧层 `inert` + `pointer-events-none`；下层 `aria-hidden` + `inert` +
   `pointer-events-none`（锚点 `data-stack-underlay`）。**用 `inert` 不用裸 `aria-hidden`**
   ——点返回钮后焦点仍在旧层内，Chrome 会拦截「祖先仍持有焦点」的 aria-hidden。

## 关键决策（不可丢）

1. **「切换分支」= 仅查看**（用户明确）——不 checkout、不加写接口；刷新回 HEAD。
2. **HEAD 身份单源 = `gitDiffListQueryKey` 的 `diff.branch`**（10s 轮询）；`isCurrent` 退出
   身份判断，`branches.current` 仅首载兜底。
3. **错误不是空数据**：diff/log/branches/上游展开/push 失败都显式报错，不投影成空。
4. **push 只做「有 upstream + ahead>0」的主路径**：无 upstream 报 `NO_UPSTREAM`（交用户手动
   `git push -u`）；`behind>0`（分叉）前端阻断按钮；不做 force / 选远端。
5. **动画形态 = 复用既有 VT 体系查漏补缺**（iOS push/pop），桌面不整窗滑动，面板内用元素级
   `.stack-page`；不引入新动效库。
6. **退出期只认正在离开的那一页**：旧层 inert + 下层 inert，160ms 内任何点击都不落到
   「即将出现/消失」的页面（G10 探针实抓的真实缺陷）。
7. 版式重做决策继续有效：grouped 卡 / 标题层次 / glisse 主按钮 / 分支预览 ≤3 / HEAD 单源。
8. 批B 决策继续有效：Git 状态字母徽章双编码、Wiki `.tgrp`、底部动作 = grouped 行、
   MoveSheet `.mvrow` 推迟。

## 进度

- 已完成（本轮，工作区未提交）：
  - `project-tool-panels.tsx`：上游标题统计 + 折叠、展开卡子标签 + 提交行、推送按钮 + 弹层；
    review 修复（branch row 行高、`GitDiffCounts` 共用、骨架 chevron、空态移出 radiogroup、
    `dateGroupOf` 单次 `new Date()`、「全部分支」失败保底）。
  - `mobile-l3.tsx`：分支页空态/键盘（roving tabIndex + `arrowSelect`）/counts 共用/骨架。
  - `mobile-workbench.tsx` + `inspection-panel.tsx`：`panelDiff` 延迟关闭 + `l3State`。
  - `workbench-tab-plugin.tsx`：三个桌面栈接 `useStackExit` + `.stack-page` + inert 隔离。
  - `shell-primitives.tsx`：导出 `CollapsibleRows`；`ListRowSkeleton action="chevron"`；`RowCheck` 定尺寸。
  - 新建：`web/src/components/git/push-dialog.tsx`、`web/src/lib/use-stack-exit.ts`。
  - api：`project-git-write.ts` push + `git-runner.ts` 追加 env/超时；`index.ts` 路由；
    `project-git-write.test.ts` / `git-runner.test.ts`（新）。
  - `view-transition.ts` / `.test.ts`；`push-dialog` 相关 i18n；`icons/index.tsx` `arrow-up`。
  - CSS：`.setrow-host` 首末行圆角、`.csub` 收敛、`.stack-page` 动画与 reduced-motion。
  - 文档：`design_spec.md` §4.4 / §7.11.b；`redesign-v2.md` §6.40.b / §6.41 / §6.41.b。
- 本轮验证（最终）：format:check / lint（0 warning）/ typecheck 全过；单测 **1130 pass**
  （cgroup 2G）；`ar-verify-css` 通过 + `ar-verify-tokens` 0 违例；探针 apple 88/0、
  branch-context 32/0、m4 81/0、m8 86/0、inspector-row-menus ALL PASS、
  push-transition 36/0（含新增 Part 2.6 桌面栈）；e2e git-diff 2/2（4G）。

## 待办

1. **提交本轮改动**（`git add` 指定路径，排除未跟踪 `.claude/skills/gen-ui/`）。
2. **交用户真机验收**；push 需用户明确点头（此前 3 个 commit 也未 push）。
3. 已知遗留（记录不阻断）：`shadow-black/40` 存量裸色阶；动效时长散值；逃逸 L2 焦点接管；
   L4 enter 期不渲染下层；移动面板 nav h1 与内容 h1 并存；选中态无 checkmark；
   检视器 compact 面卡外边距 / SectionTitle 高度仍按 page 档。
4. 批A 存量探针 `.frow` 选择器过期（probe-files-* 系列），后续统一治理。
5. MoveSheet `.mvrow` 迁入单源（待 sheet 面内距契约）。

### 真机验收清单（第三轮 · 重点）

① 上游分组标题行：右侧 `↑N ↓N` + chevron；点标题行展开/收起，chevron 旋转 90°。
② 展开后卡内：两个子标签行（「N 个待推送提交」/「N 个待拉取提交」）+ 提交行（点进详情）。
③ 上游卡下方独立全宽「推送 N 个提交…」按钮；按下有 glisse 高光、44 命中。
④ 点推送 → 确认弹层（提交列表 + 取消/推送）；推送中 loading；失败留在弹层并显错误。
⑤ 深层页转场：git 根 → 历史 → 提交详情（有 push 动画）、返回（pop）；文件预览 → diff。
⑥ 桌面右栏：Git / Files 预览 / Wiki 阅读进入与返回有面板内滑动；退出期间连点不会误触。
⑦ 插件市场 → 插件详情有 push/pop。
⑧ reduced-motion 开启时转场瞬时完成、不闪。

（Git 版式重做 ①–⑦ 清单沿用快照 `20261206-0715.md`；批A / 批B 沿用 `20261206-0247.md`。）

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；`run-e2e.ts` 只接受一个 spec 路径位置参数。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- glisse Button 内部有 aria-hidden understudy 副本：textContent 翻倍（用 startsWith），
  选择器用 `:not([aria-hidden="true"])`。
- reduced-motion 兜底只把 animation-duration 压到 0.01ms（动画实例仍在）——探针断
  `duration <= 0.01`，不要断言「无动画」。
- commit 标准 `git add <paths> && git commit`；**不含**未跟踪 `.claude/skills/gen-ui/`；
  尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-06 09:40 / 触发原因：第三轮反馈（上游分组 / 推送 / 转场）+ review
遗留收口，全门禁/探针/e2e 复绿，待提交与真机验收。
