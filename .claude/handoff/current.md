# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-02 05:20（**四轮优化点已实现并提交推送**：顶部边缘渐进模糊带 + 项目页
> **完全折叠** chevron。探针 65/65、collapse 14/14、session-status 15/15、e2e mobile-nav 6/6
> 全绿；全门禁绿。等用户真机一次性验证，PWA 需双跳两次。）

## 一句话状态

四轮优化落地：①顶部导航栏底 24px **同材质 + mask 渐隐**的 scroll edge 过渡带（修「边缘没有过渡、
很清晰」）；②项目页两段列表折叠入口收进段标题行右侧**蓝色 chevron**（向下=展开中 / 向右=折叠中，
删统计、删底部文字按钮），**折叠 = 完全折叠**（用户纠正「折叠是完全折叠，而不是目前的部分折叠」：
整卡收起、一行不留），grid 0fr↔1fr 动画。

## 本 session 焦点（四轮优化）

1. **顶部边缘过渡**（`mobile-nav-bar.tsx` `data-nav-edge-fade`）：上一版纯色渐变带只淡颜色、模糊在
   边界仍 16px→0 突变 → 改为与栏同配方材质（bg + backdrop-blur 16 + saturate 1.5）+ `mask-image:
   linear-gradient(to bottom, black, transparent)`，高 16→24px，随材质 opacity 同步浮现。
2. **项目页折叠**（`mobile-projects-home.tsx`）：
   - 段标题行右侧 `CollapseToggle`（`data-list-collapse`；32 视觉 + ::after 44 命中；`chevron-right`
     rotate-90 展开；aria-expanded + aria-label 查看全部/收起）；标题行统计与卡片底部文字按钮全删。
   - `CollapsibleRows`（`data-collapsible-rows`，grid-template-rows 0fr↔1fr 300ms）包**整卡**；
     折叠态一行不留（不再是预览 3 行）。
   - 活动卡外层 `expanded = activityExpanded || approvals.length > 0`：无审批时收起=整卡（含边框）
     完全消失；有 pending 审批时审批行常驻（不随列表折叠隐藏），仅列表行折叠。
   - 搜索命中 / 空态强制展开（`searching` → 展开且不出钮）；展开态沿用持久化 atom。
3. **探针等待策略**：headless Chromium 帧调度延迟 ~300ms（类已打上、过渡等下一帧起跑）→ 展开/收起
   断言改 `waitForFunction` 轮询终态（aria-expanded + 高度 + rotate），不写死 sleep。
4. **探针语义迁移**：`probe-projects-home-collapse` 重写为完全折叠 + reload 记忆 14 断言；
   `probe-session-status` 展开入口改 chevron，计数断言从已删统计行改到项目行 chip（● 3/6）。

## 验证（全绿）

- `probe-mobile-nav-header` **65/65**（edge 带 h=24 / blur16 saturate1.5 / linear-gradient / alpha 0.432 同栏）；
  `probe-projects-home-collapse` **14/14**；`probe-session-status` **15/15**；e2e `mobile-nav.spec.ts` 6/6。
- CSS 硬闸 text/css；tokens 机检 0 违例；format/lint/typecheck 0；单测 1113 pass（cgroup 2G）。

## 关键决策（不可丢）

1. scroll edge effect = **progressive blur 语义**：同材质 + mask 渐隐，不是纯色渐变（后者模糊仍突变）。
2. **折叠是完全折叠**（2026-12-02 用户明确纠正）：折叠态一行不留；持久化 atom 默认折叠。
3. 审批行属 action-required 警报，**不随列表折叠隐藏**（外层 expanded 含 approvals>0）。
4. 搜索中强制展开、不出折叠钮（否则关键词命中不可见）。
5. 探针不写死过渡时序：等终态（headless 帧调度延迟 ~300ms，固定 sleep 会假挂）。

## 进度 / 下一步

- **已完成**：`94294da0` → `64768e9d` → `bb4342d4` → `7f1eb494` → `f09bf7eb` → `78a5e428` → 本批（四轮优化点）。
- **待办：真机一次性验证（交用户，PWA 双跳两次）**：
  1. 滚动 L1 页时栏下缘内容逐渐虚化（不再是硬边过渡）；材质模糊可见内容。
  2. 项目页：两段标题右侧蓝色 chevron；点开列表整体滑出（300ms）、再点整卡收起；默认折叠（一行不留）；
     有 pending 审批时审批行常驻；桌面端无回归。
- **挂账（非本批）**：MobileSheet/Dialog 玻璃化（按需）；存量探针引退役 `.nav/.nv-t/.back` 选择器的一批；
  m7 分组行数 / m8 创建 sheet 段数 / v15「收起键盘」断言过期；项目/插件 L1 滚动死角统一治理；hub 写面接口（等发令）。

## 阻塞 / 风险

- 无阻塞。
- 已知折扣：glisse 背景折射仅 Chromium；真机行为（mask 渐隐观感、折叠动画手感）只能真机验。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`（只吃第一个 spec）；bun test 用 cgroup 2G。
- web 跑 prod preview（ar-dev-web.sh），api dev；改 web 后必跑 `node scripts/ar-verify-css.mjs`；watch 漏 emit 先 `touch web/src/main.tsx`。
- 新增 Tailwind 自定义字号要同步 `utils.ts` extendTailwindMerge 白名单（frontend-notes §37）。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准 `git add && git commit`（禁 `--git-dir` / `git commit <paths>`）。
- 探针用 `bun scripts/X.mjs` 跑（勿 node）；密码自读 `readAppPassword()` 不打印。

最后更新：2026-12-02 05:20 / 触发原因：四轮优化点实现 + 全量验证绿，阶段收尾。
