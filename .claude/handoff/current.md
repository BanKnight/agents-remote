# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-02 12:40（**控件 Apple 度量批落地**：Switch 51×31 + RenderModeToggle/
> 搜索换 glisse + 文档三件套同步 + 新探针 28/28。全门禁绿。真机反馈 3 条已记录待下批。）

## 一句话状态

控件 Apple 度量批完成：自绘开关 51×31/r15.5/knob27/行程20、`RenderModeToggle` 换 glisse
`SegmentedControl`（radiogroup，md 32 / sm 28 两档）、8 处页面级搜索壳换 glisse
`SearchField`（`.app-search`，移动 36/r10/17、桌面 32/13，unlayered 覆写）；glisse Switch
长宽比 2.52 不可主题化 → 明示不换（自绘按 Apple 档重做）。design/code 双 reviewer 审查全部
消化（P1 漏迁移 3 探针已补 + P2 触屏扩热/focus ring + P3 注释文档 8 项）。

## 本 session 焦点（控件度量批，接 HIG 排版批）

1. **实施 A**：`shell-primitives.tsx` `toggleSwitchTrack/KnobClasses` 重写（51×31、pill=
   rounded-full、knob 27、行程 20）；11 调用点收 helper（含 mobile-plugins-detail 两处手写
   开关）；`instance-area` 32×32 图标钮例外未动。
2. **实施 B**：`render-mode-toggle.tsx` → glisse `SegmentedControl`（`--lg-tab-width`
   56/52px、i18n `files.renderModeAria`）；`.segc.mini` 退役；`.seg4` 32 / `.seg4.mini` 28、
   标签 13、`em.n` 11。
3. **实施 C**：新 `shell/app-search-field.tsx`（forwardRef 受控包装）替换 8 站点搜索壳；
   `.psearch`/`.msearch` 删除；`index.css` unlayered 区 `.lg-input.app-search` 几何 + sm 档 +
   桌面 media + **触屏伪元素 ±6px 扩热** + **程序化 focus 消环**。
4. **文档**：tokens.json `component` 组 5 度量、spec §7.7、redesign-v2 §6.24、frontend-notes
   §38（glisse 无 layer / 固定几何速查 / width 例外）。
5. **验证**：新 `probe-control-metrics.mjs` 28/28（开关几何/翻转/复原、三页搜索、两档分段、
   例外守卫、focus 零环）；迁移探针 optical 13/13、m9-d 68/68；design/code reviewer 报告消化。

## 关键决策（不可丢）

1. **档位真相**：桌面中栏 file tab / 检视面板 / 移动面板预览共用 `FilePreviewPane`
   （v1.5 双端同一主体）→ 一律 `mini` → **紧凑档 sm 28**；md 32 档只由
   `MobileL3FilePreview`（移动 session focus 栏内预览）与 FilesPanel 检视预览消费。
   探针按真实档位断言（计划「桌面 32」前提与实现不符，已按实现修正）。
2. **glisse 可替换性判定**（读 dist 源码实锤）：Switch 长宽比 2.52 不可主题化 → 自绘；
   Segmented 固定段宽/无满宽/无段内子按钮 → 只换 RenderModeToggle；SearchField 全几何
   `--lg-control-*` 派生 → 可主题化。满宽 `.segc` / 插件 ▾ 段明示保留自绘。
3. **unlayered 纪律**：glisse 无 layer，覆盖必须 unlayered（frontend-notes §38）；
   唯一 width 例外 = `width:auto` 覆写 glisse `width:100%`（文档已写明防误删）。
4. **glisse 分段 lens 副本**带同类名 `.lg-segmented`（aria-hidden、无 role）——探针选择器
   必须带 `[role=radiogroup]` 排除；触屏扩热 ±6px 伪元素（`.lg-tab` position:relative 核实）。
5. **rounded-full pill**：51×31 轨用 `rounded-full`（clamp 渲染 = 15.5），不走
   `rounded-[15.5px]` 散写（圆角档收敛纪律）；探针断言接受 pill 的 3.35544e+07px 计算值。

## 进度 / 下一步

- 本批一个 commit 待提交（全门禁 + 探针已绿）。
- **用户真机反馈 3 条（2026-12-02，待下批处理）**：
  1. 有一级导航（MobileNavBar）的页面**滚动无惯性**——疑似 L1 穿透滚动容器改挂 glisse
     `MobileNavScrollArea`（ScrollArea）后吞掉原生惯性滚动，需诊断（最高优先）。
  2. 项目页两个列表：标题字体/颜色不符苹果规范，且应**点击整行切换展开/折叠**。
  3. 插件页层次字号/圆角不符苹果规范最明显（与 HIG 字号债 text-sm 102 处 + 圆角债相关）。
- **挂账：存量探针退役选择器债**（基线同败已核验两次，非本批引入）：m8×2（nav 断言/sheet
  段数）、batch3×4（nav back×2/fact 字号旧档/emeta 工具条）、m4+batch13+cwd-memory（`.nav
  .back`/`.crumb` 双实例崩溃）、m10（置顶断言过期）、tree-bugs（滚动容器锚点查空）。

## 阻塞 / 风险

- 无阻塞。
- 真机观感（36 搜索密度 / 28 分段热度 / 51×31 开关）待用户 PWA 双跳验证。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`；bun test cgroup 2G。
- web 跑 prod preview（ar-dev-web.sh）；改 web 后必跑 `node scripts/ar-verify-css.mjs`；
  watch 漏 emit 先 `touch web/src/main.tsx`。
- 探针用 `bun scripts/X.mjs`；密码自读 `readAppPassword()` 不打印；探针串行跑（并发干扰时序）。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准
  `git add && git commit`（禁 `--git-dir` / `git commit <paths>`）。
- 基线对照法（本批两次使用）：`git stash push` → touch main.tsx → 等 ar-verify-css →
  基线跑探针 → `git stash pop` → 重建——判定「既有债 vs 本批引入」的唯一硬手段。

最后更新：2026-12-02 12:40 / 触发原因：控件度量批收尾（reviewer 消化 + 探针 28/28 + 真
机反馈 3 条记录）。
