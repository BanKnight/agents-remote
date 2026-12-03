# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-04 01:21（**设置 push 化批次收口**：4 个 commit 落地，门禁 /
> 单测 1115 / 相关探针 / e2e 12 全绿，待真机确认与推送决策。）

## 一句话状态

用户 2 点真机反馈（预设编辑页动作区 / 设置页 push 化去底部导航）已全部实现并提交，
代码侧无待办；本批 4 commit 未 push，等真机确认。

## 本 session 焦点（设置 push 化批次）

1. **① 预设编辑页动作区**（`73e43d1f`）：两个编辑器（Claude `PresetEditorPage` / Pi
   `PiPresetEditorPage`）的 [取消 + 小保存] → 单个 **全宽实心 44px 保存钮**
   （`settingsPrimaryBlockButtonClasses` 新单源）；取消语义由推入页头部返回承担；
   删除行仍独占 `sgroup` 放表单最底。
2. **② 设置改 push 页**（`d5146502`）：
   - 移动 `/settings` root 也渲染「玻璃返回胶囊 + 居中标题『设置』」，大标题收缩链路退役；
   - 底部 `MobilePrimaryNav` 移除，不再消费 `--shell-mobile-bottom-nav-space`；
   - 返回单一入口 `handleBack`：栈内 `nav.back()`；root 退出设置 →
     `useWorkbenchBack(() => navigate({to:"/projects"}))`（推入来路 pop 回原页、
     深链 fallback 项目页）；左缘右滑 root 也启用。
3. **③ 文档**（`950ee42f`）：design_spec §3.6 / §7.6 + redesign-v2 §6.31 决策日志。
4. **④ 探针跟随**（`950ee42f` / `f871d1eb`）。

## 关键决策（不可丢）

1. **设置 = push 页，不是 tab 根**：入口 = 项目页 ⚙（history push），root 与 detail 同一
   头部形态（返回 + 居中标题）；底部一级导航在设置内一律不挂。
2. **返回 pop-first**：`nav.canBack ? nav.back() : useWorkbenchBack(fallback)`；
   `__TSR_index > 0` 走 `history.back()`（不堆历史记录），深链直达 fallback `/projects`。
3. **表单主操作 = 全宽实心 44px**；破坏性动作独占一组放最底；无取消钮（推入页返回即取消）。
4. 决策 49（设置导航栈）/ 页面自持原则 / 挂载 + hidden 语义不变（见 §6.30）。
5. 桌面 `SettingsMainPage`（左栏 footnav 内）不变；本批只动移动外壳与编辑器动作区。

## 进度（已完成）

- 4 个 commit：`73e43d1f`（动作区）→ `d5146502`（push 化）→ `950ee42f`（文档 + 探针/e2e）
  → `f871d1eb`（control-metrics 就绪锚修正）。均在 main，**未 push**。
- 门禁：format:check / lint 0/0 / typecheck / 单测 1115 pass（cgroup 2G）；CSS 落盘闸通过。
- 探针：`probe-mobile-nav-header` 74（新增 root 返回/居中标题/无大标题/无一级导航 +
  ⚙ 推入返回回原页 + 深链 fallback + 长滑回 root）、`probe-settings-pi-dialog` 68
  （无取消钮 + 保存 44px 撑满内容列 + 头部返回）、`probe-v2-m11-mobile-nav` 26
  （设置无一级导航；Part 6 修 glisse `.lg-scroll-view` 载体选择器——顺带修掉既存失败）、
  `probe-v2-m7-settings-auth` 77、`probe-settings-boot` 11、`probe-control-metrics` 33。
- e2e：`mobile-nav` 6/6、`desktop-side` 6/6。
- 移动 390 实测（一次性诊断）：编辑器无 Cancel；Save 高 44、宽 358 = 390 − 2×16。

## 待办

1. 交用户真机验证清单（见下）；用户确认后推送本批 4 commit。
2. 可选后续：`/settings` 在 ≥1024 视口也走 `SettingsRoute`（非 `SettingsMainPage`），
   桌面用户直链看到的也是 push 形态——若产品上希望桌面直链用 mhead 形态，需另立
   容器分流（当前与既有行为一致，未改）。

### 真机验证清单

① 项目页 ⚙ 进入设置：左上返回胶囊 + 居中「设置」，底部无一级导航；
② 设置内返回：先回上一级（分区/推入页），root 再返回回到进入前的页面（项目/文件/插件）；
③ 深链直开 `/settings`（或 PWA 还原）后返回 → 项目页；
④ 左缘右滑：设置内逐级返回，root 右滑退出设置；
⑤ 预设编辑页（Claude / Pi）：只有全宽「保存」+ 底部「删除」一组，没有取消钮；
   保存钮高 44、通栏；
⑥ 编辑后未保存直接返回：不写盘、上屏不影响。

## 阻塞 / 风险

- 无阻塞。回退点：SettingsRoute 分态分支（root 大标题 + 底部 nav）可整体恢复；
  动作区回退 = 还原两处 `justify-end` 行。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后必跑 `scripts/ar-verify-css.mjs`。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证 UI（DOM 几何/computed）。
- commit 标准 `git add && git commit`（禁 `--git-dir` / 路径限定 `--only`），尾行 Co-Authored-By。
- 探针坑（本批实证）：设置 push 化后 `/settings` 全视口无 h1，就绪锚改用 `.sgroup`；
  文件页滚动载体 = glisse `.lg-scroll-view`（Chromium）/ 原生 `overflow-y-auto`（WebKit UA）。

最后更新：2026-12-04 01:21 / 触发原因：设置 push 化批次 4 commit 收口（探针 + e2e 全绿），保存待真机确认。
