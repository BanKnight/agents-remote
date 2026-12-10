# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-11 00:10（七轮：顶栏模糊按「屏顶可透视」调参 + **桌面 tab 栏回退为流内
> 结构条**；门禁 / 单测 / 相关探针与 e2e 全绿、**待用户批准提交**）

## 一句话状态

移动端「导航浮层 + 内容穿到屏顶玻璃背后」规则（工作台五轮 + 聊天全屏 `/chat/$id` 六轮）已在
上一轮落地；本轮回合处理两件事：① 顶栏渐进模糊配方按用户「很接近屏顶时都要能模糊透视」重调
（`.glass-edge` 2/3/5/7px、mask 100/78/56/38%、wash 0.50）；② **桌面中栏 tab 栏回退为流内
结构条**（用户在轮间提醒「桌面端中栏的 tab，不应该可以让内容区滚动到这个位置」）。

## 本 session 焦点

1. 六轮（上轮已落盘）：`/chat/$id` 根层上穿；终端保持内容让位、聊天型同 L1 语义（用户拍板）。
2. 七轮 A：顶栏模糊梯度调参——用户「调整一下模糊的渐变参数应该就很像了…很接近屏顶时，都能够
   模糊透视到下一层，而现在的，还有一定距离就已经透视不了」。
3. 七轮 B：用户轮间提醒「桌面端中栏的 tab，不应该可以让内容区滚动到这个位置」——上一批
   （`72e506fc`）把桌面 tab 栏实现成「浮层玻璃 + 内容上穿」，属过度推广移动端语义，需回退。

## 关键决策（不可丢）

1. **safe-area 顶不在 `main` 消费**（移动工作台 + `/chat/$id`）：根层 y=0，导航行按
   `--shell-nav-overlay-top` 下移，材质层 `top:-safe` 铺满 0→行底；让位并入滚动内容 padding
   （`--shell-nav-overlay-inset`）。
2. **终端会话不穿透**（用户拍板「2」）：`MOBILE_NAV_OVERLAY_PAD` + `bg-codeblock`；聊天型
   穿到屏顶。
3. **桌面 tab 栏 = 流内结构条**（七轮 B，用户纠正）：`.tabstrip` `position: relative; flex:
   none`、高 32 占流；`rectStyle(r, WORKBENCH_TAB_BAR_PX=32)` 用 CSS calc 下推面板顶；
   面板 wrapper **不**声明 `--shell-nav-overlay-inset`（桌面各主体 `pt-[…,0px]` 退化为 0）。
   材质保留与移动导航行同一 `GlassEdgeMaterial`（玻璃视觉），只是不浮层化。
4. **移动端浮层穿透不受影响**：移动工作台 / `/chat/$id` 的 overlay 变量由各自根节点声明，
   与桌面 tab 栏无耦合。
5. **顶栏材质配方（单源 `.glass-edge`）**：4 层 blur 2/3/5/7px，mask end 100/78/56/38%，
   wash 渐变终点 58%，`component.navMaterialFill` 0.50（深浅 alpha ≈0.30/0.31）。实测条纹振幅
   retention：y=48 处 0.11 → 0.51（y=16：0.05→0.21，y=64：0.36→0.69，y=80：0.70→0.87）。
   wash-only 对照证明模糊层占主导，必须上移层结束位置。

## 进度

### 已落盘（21 文件，**未提交**）

- 六轮遗留（前轮）：`mobile-workbench.tsx`、`mobile-nav-bar.tsx`、`ChatSessionDetailRoute.tsx`、
  `SessionDetailRoute.tsx`、`ClaudeSessionDetailRoute.tsx`、`checkpoint-rollback.tsx`、
  `i18n/zh.ts` / `i18n/en.ts`、`e2e/chat-session.spec.ts`、`probe-mobile-nav-header.mjs`、
  `probe-pinned-bar.mjs`。
- 七轮 A（材质调参）：`web/src/styles/v2-primitives.css`（`.glass-edge` 四层 + `::after` 58%）、
  `web/src/styles/index.css`（`--shell-nav-material-bg` 0.50）、`docs/design/tokens.json`
  （`navMaterialFill` 0.50 / `navMaterialBlur` 7px + 描述）。
- 七轮 B（桌面 tab 栏回退）：`web/src/components/workbench/instance-area.tsx`
  （`WORKBENCH_TAB_BAR_PX` 恢复 + `rectStyle(r, inset)` + 面板去 overlay 变量）、
  `web/src/components/workbench/flatten-layout.ts`（注释恢复）、`v2-primitives.css`
  （`.tabstrip` `position: relative; flex: none`）、`index.css` / `tokens.json`
  （`workbenchTabBarHeight` 描述）。
- 探针同步：`probe-workbench-tab-overlap.mjs`（契约反转：panel.top = group.top+32、tabstrip
  流内、玻璃 4 层；H=900/750/600 全 PASS）、`probe-v2-m9-d-desktop-pages.mjs`（F3 改断
  `position: relative`）、`probe-mobile-nav-header.mjs`（blur `2/3/5/7`、wash alpha
  [0.27,0.35]）。
- 文档：`docs/design/design_spec.md` §7.6（材质调参 + 桌面流内条）、
  `docs/design/redesign-v2.md` §6.52（本批两个决策 + 实测表）。

### 验证（全绿）

- format:check ✓ / lint 0 warning ✓ / typecheck 三包 + e2e tsconfig ✓
- web 单测（2G cgroup）：1119 tests / 64 files，0 fail
- `ar-verify-css` ✓（217771B，text/css）/ `ar-verify-tokens` 0 违例
- 探针：`probe-mobile-nav-header` 83/0、`probe-workbench-tab-overlap` ALL PASS（3 档）、
  `probe-v2-m9-d-desktop-pages` 68/0、`probe-pinned-bar` 10/10、`probe-v15-batch4-desktop`
  60/0
- e2e（4G cgroup）：`chat-session` 2/2、`mobile-nav` 6/6、`file-browser` 2/2、
  `terminal-session` 1/1、`drag-source` 1/1
- 实测（临时脚本已删）：应用后 retention 16:0.21 / 32:0.36 / 48:0.51 / 64:0.69 / 80:0.87 /
  96+:0.98→1.00（与候选一致）。

## 待办

1. **提交待用户批准**：21 文件（含 handoff；不含未跟踪 `.claude/skills/gen-ui/`），message
   末尾 `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。建议 message 分两段：
   移动穿透（六轮）+ 材质调参 & 桌面 tab 栏回退（七轮）。
2. 真机验收（交用户）：
   - 移动聊天会话 `/chat/$id`：初始让位；滚起内容穿到屏顶玻璃背后、很近屏顶也能看出下一层。
   - 移动工作台 terminal / chat：顶部同一块玻璃、无实心贴片。
   - **桌面中栏**：tab 栏是结构条，内容滚动不会出现在 tab 栏背后；tab 材质仍是玻璃。
3. 上一批 29 文件已于 `72e506fc` 提交。

## 风险 / 说明

- 桌面 tab 栏回退后 `.tabstrip` 不再声明 `--shell-nav-overlay-inset`；若未来有桌面主体仍依赖
  该变量做让位，会是 0px（当前所有桌面主体本就按「0 = 无边距」设计）。
- 移动列表页 `/projects?mode=chat` 与全局深链 `/projects/session/$id` 仍不在穿透范围（上轮
  已记档）。

## 易丢的关键上下文

- 常驻：web prod preview 43012（`scripts/ar-dev-web.sh`）、api dev 43011，tmux `ar-dev`。
- 探针用 `bun scripts/X.mjs`；禁截图/vision（DOM 几何 + 像素采样只作硬数据）；门禁 test 2G /
  e2e 4G cgroup；e2e 单 spec 透传：`bun run scripts/run-e2e.ts <spec>`。
- 提交纪律：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`。
- glisse 浮层定位 `dialog.lg-dialog[open]`；glisse 样式 unlayered 覆盖进 `index.css` unlayered 区。
- 改 web 包内文件后跑 `ar-verify-css` + `ar-verify-tokens`；build-watch 漏 emit 时 `touch
  web/src/main.tsx` 触发全量重建。

最后更新：2026-12-11 00:10 / 触发原因：七轮（材质调参 + 桌面 tab 栏回退流内）落盘，整理提交前状态。
