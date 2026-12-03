# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-04 02:35（**真机反馈批②③：token 圆角归位 + 外观/语言勾选列表**
> 2 个 commit 落地，门禁 / 单测 1115 / 探针 6 套全绿，未 push。）

## 一句话状态

用户 3 点真机反馈已全部落地：①按钮同宽 + 圆角语义档（`306776bc`）②外观/语言换
勾选列表（`d9d70f0b`）③全项目 .segc 盘点完成（其余 4 处 = 子视图切换器，用户拍板
保留）；本批 2 commit 未 push，等真机确认。

## 本 session 焦点（真机反馈批②③）

1. **① 表单语义圆角 + 删除组同宽**（`306776bc`）：settings-form-classes 按钮 →
   `rounded-pill`（999）、输入 → `rounded-input`（14，spec §7.8）；预设编辑器删除组
   `.sgroup mx-0`（根 px-4 + sgroup margin 16 双重内缩是「一长一短」根因）；
   probe-settings-pi-dialog +5 断言（73 pass）。
2. **② 外观/语言 → 勾选列表**（`d9d70f0b`）：`SegmentedDetail`（满宽 .segc tablist）→
   `ChoiceListDetail`（.sgroup radiogroup + radio 行 aria-checked + 选中行 ✓ RowCheck）
   + kfoot 保留。即时生效设置 = 留页勾选移动；与 SettingsChoicePage（编辑器字段取值，
   选中即返回）分工写进 JSDoc。设置内 .segc = 0 上探针守卫。
3. **③ 全项目盘点**：.segc 5 处——设置外观/语言唯一误用（已换）；其余 4 处
   （new-item-sheet 文件|文件夹 / project-setup 创建|接管 / quick-keys 快捷键|命令 /
   PluginsScopeSegmented 全局|本项目▾）= HIG「closely related subviews」子视图切换器，
   用户拍板保留。自绘 Switch 51×31 明示保留（glisse Switch 62×26 不可达，§38）。
4. **文档**：spec §3.6（外观/语言 detail 形态）+ §7.7 例外清单（设置详情退出）+
   redesign-v2 §6.32 决策日志（含「token 化漏网」自省）。

## 关键决策（不可丢）

1. **设置值（即时生效型）勾选列表 ≠ SettingsChoicePage（取值返回型）**：前者留页
   勾选移动（外观/语言），后者选中即提交并返回（provider/tier/effort/active preset）。
2. **圆角严格语义档**：按钮 = pill、输入 = input、卡片 = card、分段容器/滑块 =
   segmented/thumb——数字档（rounded-md 等）只是重映射中间产物，单源类文件也要用语义档。
3. **glisse 不是答案时明示保留自绘**：glisse SegmentedControl 段宽固定不支持满宽等分
   （§38）、RadioGroup 玻璃材质与平铺设置页冲突；glisse Switch 长宽比 2.52 到不了
   Apple 51×31。
4. 决策 49 / 设置 push 页 / 表单全宽主钮（§6.31）不变。

## 进度（已完成）

- 2 个 commit：`306776bc`（token 圆角 + 同宽）→ `d9d70f0b`（勾选列表）。均在 main，
  **未 push**（连同前批 4 commit，共 6 个待推送——等真机确认）。
- 门禁：format / lint 0/0 / typecheck / 单测 1115 pass（cgroup 2G）/ CSS 落盘闸通过。
- 探针：`probe-settings-pi-dialog` 73、`probe-control-metrics` 38（Part 5 换代断言）、
  `probe-v2-m7-settings-auth` 78、`probe-settings-acp-dialog` 10、`probe-settings-boot` 11、
  `probe-mobile-nav-header` 74。
- 尚未跑：本批改动面 e2e（settings 深链形态没变，mobile-nav/desktop-side 前批已绿；
  收口时可再跑一遍 mobile-nav 确认）。

## 待办

1. 真机验证清单（下）交用户；确认后 push（连同前批共 6 commit）。
2. 里程碑收尾：全套探针回归 + `bun run e2e`（mobile-nav + desktop-side）。

### 真机验证清单

① 预设编辑页：保存钮与删除组**同宽同位**；保存钮圆角 = 胶囊（pill），输入框圆角 14；
② 设置 → 外观：三行勾选列表（跟随系统/明亮/暗黑，选中行蓝 ✓），点选即时切主题、
   留在页面、勾选移动；语言同构（跟随系统/中文/English，点选即切文案）；
③ 其余分段不变：文件新建 sheet / 首页创建|接管 / 快捷键编辑器 / 插件作用域切换
   仍是分段形态（保留项，确认观感即可）。

## 阻塞 / 风险

- 无阻塞。回退点：勾选列表 = git 历史恢复 SegmentedDetail；圆角 = 还原
  settings-form-classes 数字档（不建议，语义档才是正确形态）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后必跑
  `scripts/ar-verify-css.mjs`。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证 UI（DOM 几何/computed）。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By。
- 「设置全视口无 h1」→ 探针就绪锚用 `.sgroup`；文件页滚动载体 = glisse
  `.lg-scroll-view`（Chromium）/ 原生 `overflow-y-auto`（WebKit UA）。

最后更新：2026-12-04 02:35 / 触发原因：真机反馈批②③收口（token 圆角 + 勾选列表），
探针全绿待真机确认。
