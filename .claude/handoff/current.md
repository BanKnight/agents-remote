# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-04 17:35（**Pi 预设编辑真机文字堆叠修复** commit `50e787e2` 已 push；
> 批⑤ 4 commit 早前已 push，门禁 / 单测 1115 / 探针全绿。）

## 一句话状态

Pi 预设编辑真机文字堆叠已修复并 push（`50e787e2`）：provider/api 两行值行漏 `h-auto`，
`.setrow` 基类 44px 固定高、窄列 hint 换行溢出压相邻行；两处补 `h-auto` + 探针加移动
390 窄列 Part（行生长 / 零溢出 / 卡内相邻子元素无重叠，81 pass）。批⑤三点反馈
（`32e45719` `3cbff4c0` `dfee06e6` `f3531179`）均已 push。下一批 = 用户新布置的三点：
①项目页会话列表图标改独立图标列（跟随标题 → 参考既有做法）；②工作台右上角侧边栏
图标方向反了（右侧出侧边栏）；③push 页缺 Apple 滑入动画。

## 本 session 焦点（真机反馈批⑤，已收口）

1. **卡内裸输入单源**：激活段 5 处 + quick-commands 3 处 → `settingsBareInputClasses`；
   `settingsInputClasses` 常量删除。
2. **分隔线规则 `--row-lead` + `:has(> .sicon)`**：图标行 57 / 无图标行 16 / 右端贴卡缘；
   `.gfrow` 42、项目页 24/40。插件卡壳退化块只碰 margin-bottom/top、border-radius、
   gap、border——出血三分量（margin-inline/width/padding-inline）绝不能声明。
3. **插件四页卡→行**：`setrow h-auto` + `.sgroup` 包裹；`.updrow` 壳撑到卡缘 +
   壳内行 `width:100%`；非首行显式 `row-sep`（相邻选择器跨壳失效）。

## 关键决策（不可丢）

1. **分隔线只跟随内容区（iOS grouped list）**：图标列不参与分隔，无图标行更长。
   CSS 单源 `.sgroup .setrow`；项目页两类行同规则换算（活动 24 / 项目 40）。
2. **首/尾行圆角必须长属性分写**：单行组同时命中 :first/:last，shorthand 互清
   （探针实抓 `0 0 20 20`）。
3. **同特异性源序相撞要显式归位**：`.setrow .ar`(ink-2) 压过 `.mrow .ar`(ink-3) →
   `.sgroup .mrow .ar` 显式归位（frontend-notes §11/§20 家族）。
4. **`.updrow-in` overflow 裁出血** → 壳撑到卡缘 + 壳内行不额外出血 + 卡角给整组首末行。
5. 下一批三点已排队（见一句话状态）；`probe-m10-feedback-fixes` 为历史探针，多数断言
   已被后续设计变更取代（h1 34/700、card 20、badge 10、搜索 36/r10 等），本批只修了
   探针环境漂移（WS 同源/活动段展开/pin 图标），**过期断言待单独翻新批次**。

## 进度（已完成）

- 4 个 commit 已 push（批⑤全部内容 + 文档 + 探针跟随）+ Pi 堆叠修复 `50e787e2` 已 push。
- 门禁：format / lint 0/0 / typecheck / 单测 1115 pass（cgroup 2G）/ CSS 落盘闸通过。
- 探针：`probe-grouped-list-seps` 8（新）、`probe-v2-m7-settings-auth` 81、
  `probe-plugin-radii` 15、`probe-plugin-type-scale` 20、`probe-v2-m6-plugins` 131、
  `probe-v2-m6c-mcp-market` 53、`probe-surface-density` 36、`probe-project-plugins` 28、
  `probe-settings-acp-dialog` 12、`probe-settings-pi-dialog` 76、`probe-control-metrics` 38、
  `probe-settings-boot` 11、`probe-mobile-nav-header` 70+、`probe-quick-keys-editor` 44 全绿。
- e2e：mobile-nav 6 + desktop-side 6 全绿（4G cgroup）。
- 文档：spec §7.8 铁律 + §3.6 hairline + §3.5 插件列表形态；redesign-v2 §6.34 + §6.33 更正。

## 待办

1. 真机验证清单（下）交用户。
2. **下一批（用户已布置）**：①项目页会话列表图标独立列；②侧边栏图标方向；③push 页
   滑入动画。

### 真机验证清单（批⑤ + Pi 修复）

⓪ 设置 → Pi → New preset：Provider / API protocol 两行值行的说明文字换行后**不再与
   相邻行重叠**（行高随内容生长）；
① 设置 → RUNTIME 段：ACP/Codex/Firecrawl 的 API Key / Base URL 输入在**白卡内裸输入**
   （无边框、无底色，hint 在输入下方）；
② 任意带图标分组列表（设置 RUNTIME / 插件主页）：分隔线**从文字列起**（图标列不被线
   覆盖），市场命中行（无图标）分隔线**更长**；
③ 项目页：活动行分隔线缩到标记列右侧、项目行分隔线缩到图标列右侧，右端贴卡缘；
④ 插件主页 / 市场 / 来源 / 更新清单：卡片消失、变分组列表行（组圆角、行间细线、
   按压整行高亮）；更新清单就地进度/完成 tint/塌缩动画不回归；
⑤ 快捷命令表单（设置内）：三个输入也应是卡内裸输入。

## 需要留意的回归面（下一批摸文件时先想这些）

- `.sgroup .setrow` 出血规则对**所有** sgroup 行生效（含 ACP/Codex/Firecrawl 消费点）。
- 插件行退化块**只碰安全长属性**，出血三分量绝不能在覆盖块声明。
- 探针写新断言时：icon 样本可能为 0（设置组全带图标）——every 空数组恒真，别加
  `length>0` 前置（lint no-useless-length-check 会被 --deny-warnings 拦）。

## 阻塞 / 风险

- 无阻塞。`probe-m10-feedback-fixes` 仍红（历史过期断言，非本批回归），待翻新批次。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后必跑
  `scripts/ar-verify-css.mjs`；CSS 改后 `touch web/src/main.tsx` 等产物含特征串再验证。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证（DOM 几何/computed）。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By: Claude Opus 5.5。

最后更新：2026-12-04 17:35 / 触发原因：Pi 预设编辑文字堆叠修复收口（`50e787e2` push + 探针 81 pass）。
