# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-03 23:15（**真机复核第三批收口**：6 个 commit 全部落地，
> 门禁 / 单测 1115 / 相关探针 / e2e 44 全绿，待真机确认与推送决策。）

## 一句话状态

用户 3 点真机反馈（地址栏圆角 / 插件卡图标错行 / 设置 runtime 深层浮层）已全部修正并提交，
代码侧无待办；等用户真机确认后决定是否推送（6 commit 全部未 push）。

## 本 session 焦点（真机复核第三批）

1. **① 地址栏圆角**（`450c28fe`）：`.crumb` `radius-tile`(10) → `radius.input`(14)，
   与同排搜索框同档；同批全量圆角审计——4 族分段容器（`.seg4` / `.segc` / `.tabseg` /
   `.stabseg`）10 → `radius.segmented`(12)，滑块保持 10；`.popb`（tooltip）明确不改。
2. **② 插件卡布局**（`3fba3200`）：`mobile-plugins-home.tsx` 两处 `pcard block` 去掉
   `block`（Tailwind utility 压过 `.pcard{display:flex}`，图标方块独占一行）。
3. **③ 设置深层全部改推入页**（4 个 commit）：
   - `ebe35128` 导航栈基础设施 `settings-nav.tsx`（`useSettingsNav` / `useSettingsScrollOnDepth`，
     决策 49）+ 两外壳（SettingsMainPage / SettingsRoute）接入；
   - `4c35de12` 两个预设编辑器 + 模型列表 → 推入页，删除入口收进编辑页底部；
   - `162f03b9` 7 处 OptionMenu + ProviderSelect → `SettingsChoicePage`（选中即提交返回）；
   - `fe752bb8` 文档（redesign-v2 §6.30 / design_spec §7.6 §7.10）+ 探针重写。

## 关键决策（不可丢）

1. **决策 49 设置导航栈**：设置内「深层编辑 / 多值取值」一律 push 推入页，不用
   dialog / sheet / popover；HIG「Avoid switching views to show a picker」的例外边界 =
   设置内的多值选择 + 深层编辑；行内二值开关仍留清单页。
2. **分区体与栈内页全部保持挂载 + `hidden`**（非栈顶）：返回后未保存的分区局部 state
   （effort / 激活预设编辑）不丢——Apple 原生导航保留上一屏 view controller。
3. **页面自持原则**：`SettingsSubPage.node` 是 push 时刻的 React element（初值 + 回调快照），
   页面渲染时不读父级活值；手填行 `defaultValue` + `onChange` 镜像回父级（父级在栈后仍挂载）。
4. **选择页零 state**：`isActive` 是 push 时刻快照（✓ 勾选），`onSelect(); onClose()` 选中即返回。
5. **runtime 段唯一弹层 = 删除确认 alert**（Apple 允许），其余深层操作全推入页。
6. 圆角档：input=14 / segmented 容器=12（滑块 10）/ card=20 / menu=18 / sheet=28。

## 进度（已完成）

- 6 个 commit 全部落地：`450c28fe` → `3fba3200` → `ebe35128` → `4c35de12` → `162f03b9`
  → `fe752bb8`（均在 main，**未 push**）。
- 门禁每 commit 前全绿：format:check / lint 0/0 / typecheck / 单测 1115 pass（cgroup 2G）。
- 探针：重写 `probe-settings-pi-dialog`（65 断言，含「未保存 effort 编辑不丢」+ tier 手填镜像 +
  编辑态删除行确认）；回归 `probe-v2-m7-settings-auth` 77、`probe-settings-boot` 11、
  `probe-control-metrics` 33（含 `.crumb` 14 / `.segc` 12）全绿。
- **e2e 全套 44/44 通过**（`systemd-run --scope --user -p MemoryMax=4G bun run e2e`，6.8m）。

## 待办

1. 交用户真机验证清单（见下）；用户确认后推送。
2. 推送后可考虑：`.setrow` 内隐形 `div` 行（PiPresetRow 用 div+role=button，其余行用 button）
   属既有形态，未在本批统一。

### 真机验证清单

① 文件页 / 工作台侧栏地址栏：圆角与同排搜索框一致（14，输入档）；
② 分段控件（工作台作用域切换 / 插件市场双段 / 文件页分段）：容器 12、滑块 10；
③ 插件页 MCP 卡与技能卡：类型图标与文本列同一行（不再图标独占一行）；
④ 设置 → Claude / Pi runtime：激活预设、Effort、Provider、API protocol、model tier、
   预设编辑、模型列表**全部是推入页**（标题 + 返回），无下拉 / 弹窗 / 底部 sheet；
⑤ 推入页返回后：未保存的 effort / 激活预设编辑仍在（不丢）；
⑥ 预设编辑页底部删除行 → 确认 alert（唯一弹层），取消不删。

## 阻塞 / 风险

- 无阻塞。风险 = 圆角 10→12 是 2px 视觉变化（与 spec 一致、满足同心规则，回退 = 4 行改回）。
- 删除入口从 ⋯ 菜单移到编辑器底部是交互变更（Apple 原生范式），如用户不接受可单点恢复。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后必跑 `scripts/ar-verify-css.mjs`。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证 UI（DOM 几何/computed）。
- commit 标准 `git add && git commit`（禁 `--git-dir` / 路径限定 `--only`），尾行 Co-Authored-By。
- 探针坑（本批实证）：隐藏分区仍挂载 → 数量断言一律 `:visible`；`SettingsChoicePage` 手填行是
  uncontrolled `defaultValue`，Playwright `fill()` 不触发 React onChange，必须真实键入
  （`click` + `press("End")` + `pressSequentially`）。

最后更新：2026-12-03 23:15 / 触发原因：真机复核第三批 6 commit 收口（e2e 44/44 绿），保存待真机确认。
