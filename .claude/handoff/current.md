# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-14（pages 预览真机反馈第一轮修复）

## 一句话状态

pages 预览（移动 PWA 内嵌浏览器）真机反馈三项已修复：四角 chrome 材质拉平为实底
（深色主题玻璃叠白页 = 白对白）、面板关 backdrop-filter（入场弹簧卡顿）、缩放锚点从
左上角改为捏合中点 / 舞台中心。探针 **29/29**（含新增材质与锚点断言），门禁全绿；
待按 §52④ 先 commit 再重建、交用户真机复验。

## 本 session 焦点（真机反馈三项）

用户真机截图 + 描述：

1. **四角组件融在背景里看不清** → 根因：应用深色主题 + 内嵌白底页面，glisse 玻璃深色态
   （半透明深灰 + 白前景）叠白底 = 白对白。落点：`index.css` unlayered 区把
   `.pages-preview-sheet` 内 chrome / 工具条玻璃全部拉平为**平铺实底 `--fill-search`**
   （字段类材质，frontend-notes §42 同族），双态前景 token 自动给出对比；⋯ 菜单卡片不在内。
2. **sheet 弹起动画非常卡顿** → 根因：面板 `.lg-glass` `--lg-blur: 16px`，960px 高面板在
   glisse 入场弹簧动画期每帧整屏 backdrop blur。落点：面板覆写
   `--lg-glass: var(--lg-surface)` + `backdrop-filter: none`（iframe 铺满后玻璃无视觉价值）。
3. **缩放中心是左上角、反直觉** → 根因：`transform-origin: 0 0` + 纯 `scale`，无平移反解。
   落点：`pages-preview-layer.tsx` 引入 `ZoomView = { zoom, panX, panY }`，
   `transform: translate(pan) scale(zoom)`（origin 恒 0 0）；`pan = 锚点视觉坐标 − zoom × 锚点元素坐标`。
   捏合锚点 = 手势起始两指中点（元素坐标冻结），按钮锚点 = 舞台中心，「实际大小」回 identity。

## 关键决策（不可丢）

- **锚点公式只用一个 pan 自由度**：origin 恒 `0 0` 时映射 `视觉 = zoom × 元素 + pan`；
  **不要**「transform-origin 写锚点 + translate 写 pan」——CSS 实际是
  `z×p + t + (1−z)×origin`，origin 项并不相消（本轮推导纠偏，已记入 frontend-notes §53）。
- 捏合每帧用「已应用视图」把子文档 client 坐标换算成舞台视觉坐标（`z × client + pan`），
  与 iframe 重排无关；松手落最近档时按同一中点保持锚点不动。
- chrome / 工具条平铺实底 = 字段类材质（§42）；面板保留 glisse 圆角 / scrim / 阴影（§46）。
- ⋯ 菜单仍必须 glisse 内联 `Menu`（`<dialog>` top layer 下 body portal 会被压住，§53）。
- 桌面零改动：pages 行原生 `<a target=_blank>`，gate 只在 `pages-panel.tsx`（移动 standalone）。

## 验证

- 探针 **29/29**：新增「panel backdrop none + chrome/工具条不透明实底」（closeBg /
  addressBg / groupBg = rgb(233,233,235) 浅色 fill-search）、「zoom-in 锚在舞台中心」
  （pan = −180/−108 = −0.25×中心）、「捏合锚点跟随两指中点」（pan = 旧 pan −125/−375）、
  「实际大小回 translate(0,0) scale(1)」。
- 门禁：format:check / lint 0 warning / typecheck / 全量 test（web 1126 pass）/ tokens strict
  0 违例 / CSS 落盘 text/css 全绿。
- 产物核对：`WorkbenchRoute-*.js` 已含 `translate(${p.panX}px …) scale(${p.zoom})`。

## 阻塞 / 风险

- 无代码阻塞。
- design-reviewer subagent 仍反复 `API Error: unexpected EOF`；本轮继续由主 agent 按
  ui-review 十维清单自审（材质 / 几何 / 锚点均有探针断言）。
- 主屏 PWA 旧 precache 会遮蔽新构建：**真机判断前先在设置页底看「构建 xxx」**，应与本次
  commit hash 一致（§52④：构建号 = 构建时刻 HEAD，先 commit 再重建）。

## 待办 / 遗留

1. **真机复验清单（用户）**：① 四角 ✕ / 地址 / ⋯ / 工具条在深色主题 + 任意页面底色下可读；
   ② 弹起动画顺滑；③ 捏合缩放围绕两指中点、按钮围绕屏幕中心、无左上角跳动；④ 分享面板 /
   拖拽收起 / 顶部让开 / iframe 内滚动惯性。
2. 探针 `.nav` 存量迁移（m10-feedback-fixes / retry-config / files-cwd-memory /
   files-live-refresh），记档待统一迁移。
3. `site/` 目录不在 git 内，pages 改动只落盘不随 commit；不提交 untracked `.claude/skills/gen-ui/`。

## 易丢的关键上下文

- 常驻：web prod preview 43012、api dev 43011，tmux `ar-dev`（重启 = `respawn-pane -k`，
  先读 runbook；绝不 kill tmux server）。
- 探针 `bun scripts/X.mjs`；禁截图/vision；test 2G / e2e 4G cgroup（systemd-run）。
- 提交：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`。
- commit message 结尾：`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。
- 图标笔画校准仍是 13 单位（`PHOSPHOR_CONTROL_STROKE_WIDTH`，`3ce6a4fb`）。

最后更新：2026-12-14 17:40 / 触发原因：pages 预览真机反馈三项修复完成、待提交重建交付。
