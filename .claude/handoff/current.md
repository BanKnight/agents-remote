# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-07 11:27（**五点复看反馈（桌面左栏分组重构 / 按钮限宽 / 加载态标题 /
> 返回箭头）+ 双 reviewer 收口全部落地**；门禁 / 1130 单测 / 12 套探针 / 6 套 e2e 全绿；本轮
> 改动**待提交**，push 待用户点头。）

## 一句话状态

完成用户复看桌面与移动后的 5 点反馈：桌面提交/推送按钮限宽居中、Git 加载态补两段真实标
题、移动项目页加载态用真实段标题、深层页返回换玻璃箭头、桌面左栏改为「项目可折叠分组 +
会话按项目分组（去 seg4）+ 组头 glisse Toolbar（历史/新建）」。双 reviewer 报告全部消化
（含 glisse understudy 克隆导致菜单锚点错位这一真实缺陷），全门禁/探针/e2e 复绿。

## 本 session 焦点（五点反馈，已收口）

1. **桌面按钮限宽居中**（`project-tool-panels.tsx` 提交/推送两处 wrapper）：
   `mx-auto mt-3 w-full max-w-[calc(100%-2rem)] shrink-0 sm:max-w-80`（`sm:`=1024px 才收紧，
   移动维持全宽；桌面 320 = 面板−32）。内层 glisse `Button` 仍 `w-full`。
2. **Git 加载态节奏**（`diff.isPending`）：`SectionTitle 工作区改动` + 3 行骨架、
   `SectionTitle 历史` + 2 行骨架；分支段仍等 `headName`。段间距实测 26.5px。
3. **移动项目页加载态**（`mobile-projects-home.tsx`）：伪灰条换真实
   `SectionHeader interactive={false}`（全局活动 / 项目），外层 `aria-hidden`；`onToggle`
   改可选，非交互不产生按钮。
4. **深层页返回 = 玻璃箭头**：`MobileNavBackButton` 从 `mobile-nav-bar.tsx` 导出，
   `DetailBackBar` 复用之（44 命中 + 40 胶囊 + `size-5 chevron-left`），文案走 `aria-label`
   （`git.backToRoot` 等 i18n 不变 → e2e role+name 定位不动）。实测 44×44 / 40×40 / 无文字。
5. **桌面左栏重构**（`workbench-side.tsx` + `instance-area.tsx`）：
   - 删 seg4（项目/全部）、`scopeSegment`/`historyScope`/`historyOpen`、「实例 · X」单组头、
     `SideInstanceRow`、`historyBackHint`、`#side-instance-panel` 的 `role=tabpanel`。
   - 会话区恒为 `AllSessionsGroupedList`：组头 `.ghead my-1`（36 高、13/600 ink-2）+
     glisse `Toolbar`（clock 历史 / plus 新建）；标题区独立折叠 button（`aria-expanded`）；
     `CollapsibleRows` + `inert`；组间 `pb-1`。
   - 历史视图：`historyProject` state → `HistoryList projectName` +「会话历史 · {{name}}」+
     Toolbar 返回箭头；跨项目历史入口随 seg4 退役（已记录）。
   - 顶部项目段保留 + 可折叠（`CollapsibleRows` 在滚动容器**内部**，`max-h-[40%]` 基准不破）。

## 关键决策（不可丢）

1. **组头控件 = glisse Toolbar 原生几何**（36 胶囊，不覆写；frontend-notes §38/§42）；
   item 视觉高 28、触屏命中靠 36 胶囊外沿——**已知取舍，不改**。
2. **新建菜单锚点 = 「＋」按钮 rect 右下角 + `contextMenuAlign="end"`**（组头右缘 = 栏右
   边界，从那里展开会压到中栏）。`ActionMenu` 新增 `contextMenuAlign`（默认 `start`，行右键
   行为不变）。
3. **glisse Toolbar understudy 陷阱（本轮实抓）**：glisse 给组内 append 一个
   `aria-hidden` + inert 的克隆（预热玻璃抬起绘制），克隆按钮同样命中 `.lg-toolbar-item`。
   **按钮定位一律限定 `.lg-toolbar-group > .lg-toolbar-item` 直接子级**（产品 + 探针 + e2e
   同口径）；否则「＋」锚到隐藏克隆、断言数到 4 个按钮。
4. **ToolbarItem 不接受 aria props** → `useLayoutEffect` 渲染后给「＋」注入
   `aria-haspopup="menu"` / `aria-expanded`；菜单关闭若焦点落空（坐标锚点是不可聚焦零尺寸
   div）则 rAF 回焦「＋」，**不抢对话框焦点**（判 `document.activeElement === body`）。
5. **历史视图是临时态**：scope / leftMode / mode 变化、项目从列表消失时复位；chat 模式优先；
   进入历史清 `workbenchCreateMenuOpenAtom`（否则返回时残留脉冲自弹菜单）。
6. **⌘N = 布尔 atom + `createMenuTarget` 派生认领**（每组不能都 `open={createMenuOpen}`）。
7. Git 第三轮决策继续有效：HEAD 单源 `diff.branch`、「切换分支」= 仅查看、push 只做主路径、
   退出期旧层/下层双 inert、动画复用 VT 体系不引新库。

## 进度

- 已完成（本轮，工作区未提交）：
  - 产品：`workbench-side.tsx`、`instance-area.tsx`（`SideGroupHeader` / `AllSessionsGroupedList`）、
    `action-menu.tsx`（`contextMenuAlign`）、`mobile-projects-home.tsx`、`project-tool-panels.tsx`、
    `workbench-tab-plugin.tsx`、`mobile-nav-bar.tsx`、i18n zh/en、`v2-primitives.css`。
  - 文档：`design_spec.md` §3.2 / §4.4 / §4.9（新增）；`redesign-v2.md` §6.42（含 review 收口小节）。
  - 探针：`probe-desktop-tri-column-firstline` G0–G10（菜单右缘/左展/aria/回焦）、
    `probe-v2-m9-b` / `e2e/desktop-side` 折叠钮定位改 `.first()`（「＋」也带 aria-expanded）。
  - e2e：`desktop-side` 6/6、`codex-history` 2/2、`drag-source` 1/1、`terminal-session` 1/1、
    `git-diff` 2/2（均 4G cgroup）。
- 本轮验证（最终）：format:check / lint（0 warning）/ typecheck 全过；单测 **1130 pass**（2G）；
  `ar-verify-css` 通过 + `ar-verify-tokens` 0 违例；探针 apple 88/0、m8 86/0、
  inspector-row-menus ALL PASS、side-projects-scroll 20/0、control-metrics 38/0、
  multi-device 27/0、m9-b 21/0、m9-d 68/0、m9-e 14/0、stagger-entry 11/0、
  desktop-tri-column 全 PASS、push-transition 40/0。

## 待办

1. **提交本轮改动**（`git add` 指定路径，排除未跟踪 `.claude/skills/gen-ui/`）。
2. **交用户真机验收**；push 需用户明确点头（此前 4 个 commit 均未 push）。
3. 已知遗留（记录不阻断）：`DetailBackBar` 桌面走 page 档 44 热区（非 compact）；glisse
   Toolbar item 视觉高 28、触屏命中靠胶囊外沿；组头 chevron 与项目段 chevron 旋转语义不同
   （折叠方向）；`shadow-black/40` 存量裸色阶；动效时长散值；移动面板 nav h1 与内容 h1 并存；
   检视器 compact 面卡外边距 / SectionTitle 高度仍按 page 档。
4. 批A 存量探针 `.frow` 选择器过期（probe-files-* 系列），后续统一治理。
5. MoveSheet `.mvrow` 迁入单源（待 sheet 面内距契约）。

### 真机验收清单（本轮 · 五点）

① 桌面 Git 页提交/推送按钮：限宽约 320 居中（面板拖宽时不再拉满），移动端仍全宽。
② Git 页加载态：两段标题（工作区改动 / 历史）间距正常，不再「两列表无距离」。
③ 移动项目页加载态：出现「全局活动」「项目」两段真实标题 + 骨架。
④ 桌面 Git 深层页左上角：玻璃圆胶囊箭头返回（无文字），点击可返回。
⑤ 桌面左栏：项目段可折叠；会话按项目分组、每组 0 行；组头右侧时钟/加号两钮；
   点时钟进该项目历史、点箭头返回；点加号菜单向左下展开不越栏；⌘N 只弹当前项目组菜单。

（Git 第三轮 ①–⑧ 沿用快照 `20261206-2331.md`；批A/批B 沿用 `20261206-0247.md`。）

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；`run-e2e.ts` 只接受一个 spec 路径位置参数。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- **glisse 内部 aria-hidden understudy 克隆**：Button textContent 翻倍、Toolbar 按钮计数翻倍
  ——定位一律限定直接子级或 `:not([aria-hidden="true"])`。
- reduced-motion 兜底只把 animation-duration 压到 0.01ms（动画实例仍在）——探针断
  `duration <= 0.01`，不要断言「无动画」。
- Radix modal 打开时会给外部挂 aria-hidden：**菜单开启后按 role 定位「＋」会判不可见**，
  改 CSS 选择器定位。
- commit 标准 `git add <paths> && git commit`；**不含**未跟踪 `.claude/skills/gen-ui/`；
  尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-07 11:27 / 触发原因：五点 UI 反馈 + 双 reviewer 收口，全门禁/探针/e2e
复绿，待提交与真机验收。
