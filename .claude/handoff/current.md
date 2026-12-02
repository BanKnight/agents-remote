# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-03 02:30（**面密度档 + 搜索框材质 + 侧栏与 L1 文件页修正**：
> 5 个 commit 已提交，门禁 + 1114 单测 + 相关 e2e 全绿，待真机确认。）

## 一句话状态

用户三点疑问（搜索框不像苹果 / 组件尺寸无层次 / 工作台侧栏偏小 + L1 文件页层次不对）
已落地为「面密度档 page / panel / compact」+ 搜索框平铺材质；代码与文档全部提交，
只剩真机观感确认。

## 本 session 焦点（面密度批）

1. **`b16f3baa`** 设计层：tokens.json `size` 组（page 44/17/13/22/36、panel 36/15/12/20/32、
   compact 31/13/11/17/28，label/meta 引用 typography 档名）；component.sidebarRow 34→36；
   design_spec §7.9；redesign-v2 §6.28；components.css 同步；frontend-notes §42/§43。
2. **`1374643b`** 搜索框：`.lg-input.app-search` 拉平 glisse Liquid Glass →
   `--fill-search` 平铺（saturate/gain 1、shine 0、outline/shade/inner/drop 透明、
   background-image/backdrop-filter none、同层更高 specificity 压掉 `[data-rim]` box-shadow）；
   `:root` 物化 `--size-row/-pad/-icon/-field` 三档。几何 36/r10/17 不变。
3. **`b1c22c83`** 侧栏 panel 档：`.srow2` 15/36、live 12、inst 13、glabel/ghead 13、
   microlabel/otherlbl 12；ListRow `size="sm"` 标题 15 / 副行 12；新增
   `[data-density="page"]` 原语块（.frow/.crow/.tgrp/.wsearch/.gfrow/.gfile）。
4. **`ac317d97`** page 档应用：GlobalFilesOverview 根（桌面 /files 主页面 + 移动 L1）与
   手机工作台根挂 `data-density="page"`；新增 `probe-surface-density.mjs`（移动 390 /
   桌面 1440 / 深色，29 断言）。
5. **`fd0f6943`** 存量探针跟上上一批 token 重建：projects-home（36/r10、radius 20、
   SectionTitle role=heading 20/600、button[aria-expanded] 折叠、tchip pill）、
   m8（aria-label 返回 / [data-nav-title] / 三段 setup）。

## 关键决策（不可丢）

1. **按面的角色选档，不按设备**：`[data-density="page"]` 语义属性挂根容器；桌面侧栏 /
   面板默认 panel；`[data-desktop-inspector]` 保持 compact（本批不动）。
2. **同一屏禁止跨档混排**：L1 `/files` 根层卡、子目录行、散文件行必须同档（正是用户
   「层次不对劲」的根因）。桌面 `/files` 主页面也是 page 档；桌面左栏 panel 态不挂。
3. **侧栏取 15 不是设计包旧 14**：14 不在 HIG 字阶（13 footnote / 15 subhead 之间无档）；
   回退点 = `size.panel.label` → footnote。page 档回退点 = `size.page.label` → 15。
4. **搜索框只换材质不改几何**：Apple 搜索框 = 平铺 `--fill-search`（浅 #e9e9eb / 深 #1c1c1e），
   不是 Liquid Glass；深色反差小是原生形态，不加回阴影（边界弱只补 0.5px 边框）。
5. **glisse 覆写必须在 unlayered 区且 specificity 更高**（§38）：
   `.lg-input.app-search.lg-glass[data-rim] { box-shadow: none }` 压 0,3,0。

## 进度 / 下一步

- 工作区干净；5 个 commit 已提交（未推送）。
- 验证全绿：format:check / lint 0/0 / typecheck；单测 1114 pass（cgroup 2G）；
  `ar-verify-css` 通过；`ar-verify-tokens` 0 违例（report 模式）。
- e2e：file-browser 2/2、file-nav 1/1、desktop-side 6/6、mobile-nav 6/6、
  drag-source 1/1（4G cgroup）全绿。
- 探针：surface-density 29/29、mobile-projects-home 23/23、mobile-motion 43/43、
  ia-skeleton 20/20、m6-plugins 128/128、m8 67/67、m9-b 19/19、m9-d 68/68、
  v15-batch4 60/60。
- **下一步 = 交用户真机验证清单**：
  ① 搜索框（浅/深）：应是安静的实色圆角块，无磨砂/描边/投影；
  ② 桌面工作台侧栏：行 15 / 行高 36，组头 13，与正文 17 形成层次（过长项目名会更早截断）；
  ③ L1「文件」页：根层卡、进子目录、散文件三处同一档（17 / 13 / 图标 22 / 行高 ≥44）；
  ④ 手机工作台「文件 / Git / Wiki」页：同一 page 档；
  ⑤ 桌面右栏检视器应保持 compact（不变小也不变大）。
- 若真机觉得侧栏仍小/过大：只改 `size.panel.label`（footnote ↔ subhead），不改页面结构。

## 阻塞 / 风险

- 无阻塞。风险 = 观感：侧栏 15/36 与 L1 17/44 都是明显变化，需真机确认；
  桌面 `/files` 主页面行从 13 拉到 17 最显眼，回退单 token。

## 易丢的关键上下文

- web 跑 prod preview（ar-dev-web.sh，43012）；api dev 43011。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后 `ar-verify-css`；
  tokens 机检。探针 `bun scripts/X.mjs` 串行跑；密码自读不打印。
- commit 标准 `git add && git commit`（禁 --git-dir / 路径限定），尾行 Co-Authored-By。
- 上一批（字阶/圆角 token 重建）5 commit：a14fd38e / fb2dde62 / 5477c4a1 / 5e0f2553 / b1ac2ad0。

最后更新：2026-12-03 02:30 / 触发原因：面密度批 5 commit 收口 + 全门禁/e2e/探针绿，
保存 handoff 并准备真机验证清单。
