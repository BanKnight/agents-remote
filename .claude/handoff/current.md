# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-02 03:48（**顶部导航四条优化点已实现并提交 `f09bf7eb`**，全门禁 /
> 探针 46/46 / CSS 硬闸绿。等用户真机一次性验证，PWA 需双跳两次。）

## 一句话状态

移动顶部导航四条优化点落地：①L1 页滚动穿透到导航行背后（玻璃材质可见内容流动）+ 材质/标题双阈值（8px / 44px）；②全部返回 icon-only + 正常色（无文字、非主题蓝）；③工作台行 1 中间切换触发器改 40px 玻璃胶囊、紧跟返回左对齐（间距 4px）；④锚定类小浮层（Dropdown/Popover/.spop）统一 glisse `--lg-glass` 玻璃面。工作区干净。

## 本 session 焦点（四条优化点 `f09bf7eb`）

1. **穿透滚动（优化点①）**：各 L1 页滚动容器 `-mt-11 pt-11` 上延 44px 穿到导航行背后——材质下可见内容滚过 = iOS 透视感；`pt-11` 保内容起点仍在行底（零跳变）。落点：/projects、/files、/plugins 根态、设置 root 态；detail 态不穿透。**双阈值**：`NAV_BAR_MATERIAL_AT = 8px`（材质浮现）与 `navBarCollapseAt = 44px`（inline 标题淡入）分离——微滚只出材质不切标题。
2. **返回 icon-only（优化点②）**：`MobileNavBackButton` 删文字 label，仅 `chevron-left`；前景 `text-primary` → `text-ink-title`；`MobileNavBack` 类型删 `label` 字段，可访问名由 `aria-label` 承担。覆盖行 1 / L3 / 设置 detail / 插件深页 / 检视面板 / 会话详情。
3. **行 1 胶囊（优化点③）**：`InstanceSwitch` 触发器由裸文字行改 glisse `Glass` regular 40px 胶囊（类型标 / 标题 truncate / 状态点 / ▾），`w-fit max-w-full` 紧跟返回胶囊左对齐（间距 4px），右侧动作玻璃组贴右不变——左中右三段语义保留。
4. **浮层玻璃（优化点④，用户「不太确定」）**：Radix `DropdownMenuContent` / `PopoverContent`、`.spop`（含 `::before` 箭头）底色改 `var(--lg-glass)`，blur/saturate 走新 token `component.overlayMaterialBlur(16px)` / `overlayMaterialSaturate(1.5)` → `:root --shell-overlay-material-*`。`MobileSheet` 模态与桌面 Dialog **不玻璃化**（模态底需独立不透明面），若真机后需要可下一轮。

## 验证（全绿）

- `probe-mobile-nav-header` **46/46**（双阈值：小滚 20px 材质已现 / 未切标题；200px 切标题；穿透：scroller top 0 + h1 top = nav bottom；胶囊 40px / 间距 4px / 宽度不撑满；浮层玻璃 rgba(255,255,255,0.6) + blur(16px) saturate(1.5)；icon-only 返回正常色）。
- `probe-side-projects-scroll` **20/20**（含 ChatOverview 跨语境 fallback）。
- CSS 硬闸 `text/css` 正常；tokens 机检 0 违例；format/lint 0 warning；typecheck 0；单测 1113 pass。

## 关键决策（不可丢）

1. 导航条通栏材质 = glisse `--lg-glass` 同源（blur/saturate 走 `--shell-nav-material-*`）；`Glass` 组件只用于胶囊（通栏 rim = 可见边框）。
2. 双阈值常量分开：材质 8px、标题 44px（`NAV_BAR_MATERIAL_AT` / `tokens.space.navBarCollapseAt`）。
3. 穿透滚动 = 滚动容器 `-mt-11 pt-11`；只用于有材质的 L1 根态，detail 态不穿透。
4. 返回 = icon-only 玻璃胶囊单源 `MobileNavBackButton`（`aria-label` 承担可访问名）。
5. 浮层材质数值单源 `tokens.component.overlayMaterial*` → `:root --shell-overlay-material-*`；bg 直接引用 glisse。
6. 探针属性锚点 `data-nav-title` / `data-nav-material` / `data-nav-bar`；手势返回 capture 策略沿用 `94294da0`。

## 进度 / 下一步

- **已完成**：`94294da0`（顶部导航单源化）→ `64768e9d`（三条真机反馈）→ `bb4342d4`（review 修订）→ 二轮真机反馈 `7f1eb494` → **`f09bf7eb`（四条优化点）**。
- **待办：真机一次性验证（交用户，PWA 双跳两次）**：
  1. 滚动 L1 页（项目/文件/插件/设置 root）时内容从顶部玻璃背后穿过（透视感）；微滚即见材质、大标题滚过才切标题；滚回恢复。
  2. 各页返回：仅图标、正常色（非蓝）、40px 胶囊手感与 44px 热区。
  3. 工作台行 1：返回贴左、切换胶囊紧跟其后左对齐、右侧动作组贴右；切换浮层为玻璃（深浅两态）。
  4. Dropdown/Popover 小浮层玻璃质感；`MobileSheet`（modal）保持不透明（预期）。
  5. 桌面端无回归（侧栏滚动条贴缘不变）。
- **挂账（非本批）**：MobileSheet/Dialog 玻璃化（按需下一轮）；存量探针仍引退役 `.nav/.nv-t/.back` 选择器的一批；m7 分组行数 / m8 创建 sheet 段数 / v15「收起键盘」断言过期；项目/插件 L1 滚动死角统一治理（spacer 推广）；hub 写面接口（等发令）。

## 阻塞 / 风险

- 无阻塞，工作区干净（`f09bf7eb`）。
- 已知折扣：glisse 背景折射仅 Chromium；手势 pointercancel / 滚动抢占只能真机验；WebKit flex 对无尺寸 svg 收缩到 0（已全部显式 size）。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`（只吃第一个 spec，逐个跑）；bun test 用 cgroup 2G（不用 ulimit -v）。
- web 跑 prod preview（ar-dev-web.sh），api dev；改 web 后必跑 `node scripts/ar-verify-css.mjs`。
- 新增 Tailwind 自定义字号要同步 `utils.ts` extendTailwindMerge 白名单（frontend-notes §37）。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准 `git add && git commit`（禁 `--git-dir` / `git commit <paths>`）。
- 探针用 `bun scripts/X.mjs` 跑（勿 node）；密码自读 `readAppPassword()` 不打印。

最后更新：2026-12-02 03:48 / 触发原因：四条优化点实现 + 全量验证 + 提交完成，阶段收尾。
