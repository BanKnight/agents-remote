# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-10 16:05（顶栏渐进模糊共享组件 + 桌面 tab 栏玻璃化 + composer/快捷键盘回 glisse 玻璃，
> **全门禁 + 探针 + 全量 e2e 绿、待用户批准提交**）

## 一句话状态

移动导航行与桌面工作台 tab 栏改共用 `GlassEdgeMaterial`（glisse ScrollEdges 同款 4 层 backdrop 渐进模糊，
顶部最强 → 下缘完全清晰）；composer 卡与终端快捷键盘改回 glisse 玻璃（`Glass` / `Button`）；
上一批 5 点（行高 52 / 完整穿透 / 地址栏宽度）保持。

## 本 session 焦点（用户二轮 3 点纠正）

1. 「顶栏没有模糊过渡，苹果的是越靠近顶部越模糊，越靠近下边缘越清晰」→ 单层 blur + 20px mask 渐隐带
   **否证**，改 4 层递减 mask 的 backdrop 渐进模糊；`edgeFade` prop / `--shell-nav-edge-fade` /
   `tokens.component.navEdgeFade` 全部退役（`navEdgeFade` 已从 tokens 删除）。
2. 「工作台的顶栏也要遵守 1，而且应该和 1 是同一个组件」→ `.tabstrip` 从 32px 实底条改**浮层玻璃**
   （`absolute inset-x-0 top-0 z-20`、透明、无 border），首子 = 同一 `GlassEdgeMaterial`；面板从组顶
   开始、wrapper 声明 `--shell-nav-overlay-inset: var(--workbench-tab-bar-height)`，正文按变量下让。
3. 「没看出玻璃材质，只有 glisse 才能提供」→ composer 卡 = `ComposerCard`（glisse `Glass` regular +
   `data-glisse-refraction="off"`，5 路由单源）；快捷键盘 `.qkey` / 展开钮 `.xbtn` = glisse `Button`
   （`size="md"` / `variant="glass"`，icon-only 自动 32×32 圆钮）。

## 关键决策（不可丢）

1. **渐进模糊配方 = glisse ScrollEdges 同款**：4 个 `<i>`，`blur 2/4/6/10px`，各层
   `mask linear-gradient(to bottom, #000 calc(end−40%), transparent end)`，end = 100/92/82/70%，
   顶层 `::after` wash（`--glass-edge-wash` = `--shell-nav-material-bg`）。配方在
   `v2-primitives.css` `.glass-edge`，值照抄 glisse（升级需核对）；**只用 backdrop 分支**（WebKit 的
   祖先 SVG filter 会吞触摸惯性，frontend-notes §39）。共享组件 `shell/glass-edge.tsx`。
2. **桌面 tab 栏与移动导航行同组件**（用户原话「应该是同一个组件」）；定位元素画在流内内容之上，
   故 `.tabstrip > :not(.glass-edge){position:relative;z-index:1}`。
3. **composer / 快捷键盘必须用 glisse 玻璃**（推翻上一批「字段=平铺填充」的类比——composer 是浮在
   内容上的卡，不是表单字段）。项目侧只校几何/字面，材质交 `.lg-glass`。
4. glisse 样式表 **unlayered 且 prepend 在 head 首**（源码 `insertStyles`），app CSS 在后 → 同特异性
   平局 app 胜；但 glisse 的 `:is(...)[data-size=md]` 是 0,2,0，故 `.qkey` 覆写要带 `[data-size]`
   （0,3,0），见 `index.css` unlayered 区。
5. 上一批已定的：行高 52 / 完整穿透 / safe-area 只在 main 单点消费 / 地址栏跟随行宽——全部保留。

## 进度

### 已落盘（29 个文件，**未提交**）

- web：`glass-edge.tsx`（新）、`mobile-nav-bar.tsx`、`shell-primitives.tsx`（`ComposerCard` / `Glass`）、
  `instance-area.tsx`（GroupHeader 玻璃 + 面板 inset）、`mobile-workbench.tsx`、`mobile-project-header.tsx`、
  `inspection-panel.tsx`、`mobile-l3.tsx`、`pinned-sessions-bar.tsx`、`flatten-layout.ts`、
  Claude/Codex/Chat/Acp/`SessionDetailRoute.tsx`（ComposerCard + glisse Button）、`git-diff-viewer.tsx`、
  `plugins-shared.tsx`、`styles/index.css`、`styles/v2-primitives.css`。
- docs：`design_spec.md`（§7.6 渐进模糊 + tab 栏玻璃 + composer glisse）、`tokens.json`
  （删 `navEdgeFade`、改 `navMaterialBlur/Saturate` 描述、新增 `space.workbenchTabBarHeight=32`）、
  `redesign-v2.md`（§6.48 标旧方案被否证 + 新增 **§6.49** 二轮决策）。
- 探针：`probe-mobile-nav-header.mjs`（4 层 blur/mask + wash alpha + 浮层几何；Part 5 加 400ms 稳定等待，
  修既有 flaky）、`probe-v2-m9-d-desktop-pages.mjs`（F3/F4 = 浮层透明 + 4 层玻璃）、
  `probe-workbench-tab-overlap.mjs`（改写为「面板从组顶 + tabstrip 浮层 z 在上」）、
  `probe-v15-batch7-skeleton.mjs`（P1-5b/5c glisse 玻璃 + tile 圆角/mono 字面）。
- 删除一次性诊断脚本 `scripts/_diag-top-bars.mjs`（未入库）。

### 验证（全绿）

- format:check / lint（0 warning）/ typecheck 三包 ✓
- 单测（2G cgroup）：api 1538 / shared 19 / web 1119，0 fail
- `ar-verify-css` ✓（`style-DR2JUtPv.css` 217122B，content-type text/css）
- `ar-verify-tokens` 0 违例
- 探针：`probe-mobile-nav-header` 81/0、`probe-v2-m9-d-desktop-pages` 68/0、
  `probe-workbench-tab-overlap` 3/3、`probe-quick-keys-editor` 44/0、`probe-composer-container` 3/3、
  `probe-v15-batch7-skeleton` 45 pass / 3 fail（失败 = P2-2/3/6 `.dicon` 桌面侧栏行，**未跟踪文件改动
  前即过期**：侧栏行形重构后 `.dicon` 只存在于 footnav，与本批无关，待裁决）
- e2e 全量 **44 passed (6.6m)**

## 待办

1. **提交待用户批准**：`git add` 上述 29 文件（含新 `web/src/components/shell/glass-edge.tsx`；不含未跟踪
   `.claude/skills/gen-ui/`），message 末尾加 `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。
2. 真机验收（交用户）：
   - 移动项目页/会话页：滚内容 → 导航行玻璃**顶部最糊、向下渐清晰、下缘完全透明**（无整段硬边）。
   - 桌面工作台：tab 栏也是同款渐进玻璃，内容从其后穿过；tab chips 始终可见可点。
   - terminal 与全部 agent 会话：输入卡是 glisse 玻璃卡；快捷键盘是玻璃键块（32 高、tile 圆角、mono）。
3. 既有探针过期（与本批无关，待裁决）：`probe-v15-batch7-skeleton` P2-2/3/6（`.dicon` 桌面侧栏行）、
   `probe-mobile-project-header.mjs`（`.nav h1` 已不存在）、`probe-claude-composer-toolbar`（`.send2` r999 vs r12）。

## 运行服务（2026-12-10 系统重启后已核实）

- 跑在 tmux `ar-dev`：window0 `bun run --filter @agents-remote/api dev`（api 43011；env 带
  `AGENTS_REMOTE_RUN_DIR=/home/deploy/.local/share/agents-remote/run`）；window1 `scripts/ar-dev-web.sh`
  （vite preview 43012 + `build --watch`）——正是 runbook 的 dev 形态，**适合当前开发方式**。
- 无 systemd unit / crontab 自启：重启后需按 `docs/runbooks/dev-services.md` 手动起（`respawn-pane -k`）。
- 噪音：tmux session `agents-remote-0`（pane `bash[dead]`，非 `ar-*` 命名）——无害，未确认归属前不 kill。
- cloudflared 是 systemd 服务（remote-managed token），与本批无关。

## 风险 / 说明

- reviewer subagent 本轮仍因 API 错误未产出报告；已自行静态自审 + 探针实抓（glisse 层叠特异性、wash
  取样口径、probe 既有 flaky 均实锤确认）。
- `.glass-edge` 的 4 层数值是 glisse 配方的手抄副本（与 `.lg-input.app-search` 同族先例）；glisse 升级时
  需对照 `dist/styles.css` 2407–2448。

## 易丢的关键上下文

- 常驻：web prod preview 43012（`scripts/ar-dev-web.sh`）、api dev 43011，tmux `ar-dev`。
- 探针用 `bun scripts/X.mjs`；禁截图/vision（DOM 几何）；门禁 test 2G / e2e 4G cgroup。
- 提交纪律：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`。
- glisse 浮层定位 `dialog.lg-dialog[open]`；glisse 样式 unlayered 覆盖必须进 `index.css` unlayered 区。
- 改 web 包内文件后跑 `ar-verify-css` + `ar-verify-tokens`。

最后更新：2026-12-10 16:05 / 触发原因：二轮 UI 纠正全绿、待用户批准提交。
