# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-14（图标笔画校准 + 设置页构建标识行）

## 一句话状态

「控件位图标笔画校准：regular 路径 + 7 单位圆头描边」已落地推送（`bca3f98d`）。用户真机两轮
「产品没变」排查结论：服务端三层全是新构建（公网 HTML / bundle 含 stroke-width=7 / sw.js
precache 一致），主屏 PWA 仍被**旧 SW precache 伺候旧页面**——`registerSW onNeedReload() {}`
（2026-11-10 决策）让新 SW 立即接管但不 reload 运行中页面，iOS 从挂起态恢复不导航，必须冷启动
才换构建。为此本批追加「设置页构建标识行」（用户赞成）：构建期 `<meta name="app-build">`
（`bca3f98d · 12-14 09:39`）+ 设置 root 底部「构建 xxx」小字。

## 本 session 焦点（图标笔画校准）

1. `web/src/components/shell/icons/index.tsx`：导出常量 `PHOSPHOR_CONTROL_STROKE_WIDTH = 7`；
   `ShellIcon` 解析字重为 regular 时给注入 svg 加
   `stroke=currentColor / stroke-width=7 / stroke-linejoin=round / stroke-linecap=round`。
2. `web/src/components/shell/phosphor-icon.tsx`：同口径——`name.endsWith("-fill")` 不加描边，
   其余加（PhosphorIcon 直接渲染 svg，用 React 属性）。
3. `icons.test.ts` +3 断言（regular 带三属性 / fill 不带 / weight 覆写 fill 不带）。
4. `scripts/probe-icon-pipeline.mjs`：新增 DOM 回归——regular svg 属性命中且内层 path
   computed stroke-width 7px、stroke 非 none；fill 无 stroke；几何尺寸不变。
5. 文档：redesign-v2 §6.58（决策条目，含算术更正）、design_spec §7.4（regular 笔画校准
   bullet）、frontend-notes §15（2026-12-14 段落 + 来源）。
6. `site/icon-compare/index.html` + `site/index.html` 更正数字（1.52px → 1.80px，标注已采用）。
7. 构建标识行（本批追加）：`web/vite.config.ts` 插件 `appBuildStamp` → index.html
   `<meta name="app-build">`；`web/src/lib/build-info.ts readBuildStamp()`；设置 root 底部
   caption「构建 {{tag}}」；`probe-settings-boot` 扩到 16 断言（meta 形状 / 版本行同值 / 12px
   居中）。改 vite.config 后已按 runbook `respawn-pane -k` 重启 ar-dev:web，新构建
   `index-B96QMwyI.js`，公网/本地 meta 均为 `bca3f98d · 12-14 09:39`。
8. 文档：redesign-v2 §6.59（决策条目）、design_spec §3.6（构建标识行 bullet）、
   frontend-notes §52（主屏 PWA 发版静默生效 + 构建标识排查法）。

## 关键决策（不可丢）

- 字重判据不变：regular = 控件位，fill = 身份位；**描边只加 regular，fill 一律不加**。
- 合成档机制：同一 regular 填充路径外描边 7 单位 → 笔画 16+7 = 23 单位，20px ≈1.80px
  （SF ≈1.53px、bold ≈1.88px）；round join 带圆转角、保留 regular 比例。
- 算术铁律：描边两侧各外扩 stroke/2，笔画增量 = 整个 stroke-width，不是单侧。
- 换图标集方向已被真机否证，勿再提 Tabler / Remix / Hugeicons。

## 验证

- `format:check` ✓、`lint` 0 warning ✓、全仓 typecheck ✓、全量 test（systemd-run 2G）：
  api 1574 / shared 19 / web 1126 pass ✓。
- `bun scripts/ar-verify-tokens.mjs` strict 0 违例 ✓；`node scripts/ar-verify-css.mjs` ✓
  （43012 CSS content-type text/css）。
- `bun scripts/probe-icon-pipeline.mjs` 31/31 ✓（含新增 4 条笔画断言）。
- `bun scripts/probe-settings-boot.mjs` 16/16 ✓（含构建标识 5 条：meta 形状 / 版本行与 meta
  同值 / 12px 小字 / 居中）。
- **真机待确认（用户）**：胶囊图标粗细 / 圆润度观感是否达成。

## 待办 / 遗留

1. 用户真机确认观感；如偏粗/偏细，回退粒度 = `PHOSPHOR_CONTROL_STROKE_WIDTH` 一处数值。
   真机口径：先在设置页底看「构建 xxx」——≠ 最新 commit 说明 PWA 尚未冷启动（彻底杀进程
   重开，必要时连开两次）；构建号一致后才判断笔画观感。
2. ~~上一批通知补缺遗留：常驻 API 跑旧代码~~ 已于 2026-12-14 按用户指令重启 API
   （`respawn-pane -k -t ar-dev:api`，三层 200；本 session 的 CLI 在独立 tmux session
   `ar-agent-claude-…`，重启后无恙）。
3. 探针 `.nav` 存量迁移（m10-feedback-fixes / retry-config / files-cwd-memory /
   files-live-refresh），记档待统一迁移。
4. `site/` 目录不在 git 内（gitignored），pages 改动只落盘不随 commit。

## 阻塞 / 风险

- 无代码阻塞。
- **API 重启实测不会终止本会话**（2026-12-14 验证）：CLI 跑在独立 tmux session
  `ar-agent-claude-…`（pane 进程直接是 `claude`，父级为 tmux），API `respawn-pane -k` 后
  CLI 存活、重连后继续。此前 handoff「重启 api 会终止会话」的判断作废；仍绝不 kill tmux
  server / ar-dev session 本体。
- `site/` 为 gitignored：样张页后续改动不会出现在 git status，注意别误判「没改」。

## 易丢的关键上下文

- 常驻：web prod preview 43012、api dev 43011，tmux `ar-dev`。
- 探针 `bun scripts/X.mjs`；禁截图/vision；test 2G / e2e 4G cgroup（systemd-run）。
- 提交：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`；不提交
  untracked `.claude/skills/gen-ui/`。
- commit message 结尾：`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。
- 样张页入口：`/p/agents-remote/icon-compare/`（公网 = `https://service-agents-remote.8811156.xyz`；
  `service-axon.8811156.xyz` 是 model 网关域名，不是本应用）。

最后更新：2026-12-14 / 触发原因：图标笔画校准批已推送（`bca3f98d`），待真机确认。
