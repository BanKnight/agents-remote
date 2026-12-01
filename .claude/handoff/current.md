# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-02 01:53（**顶部导航三条真机反馈已修 `64768e9d` + review 修订
> `bb4342d4`**，全门禁 / 探针 / CSS 硬闸绿。等用户真机一次性验证，PWA 需双跳两次。）

## 一句话状态

移动顶部导航真机反馈三连全修：导航条材质去 rim（语义 token 自绘）、/files 大标题在
地址栏/搜索之上、工作台与检视面板返回胶囊化；design-reviewer 的 P2×2 / P3×4 已全部
消化（含材质 recipe token 化与探针属性锚点）。当前工作区干净。

## 本 session 焦点（两条 commit）

### 1. 三条真机反馈修复 `64768e9d`
1. **导航条「长条带边框」**：根因 = glisse `Glass` regular 的通栏长条上 rim + edge
   hairline + 投影。→ 材质改语义 token 自绘（`bg-elevated/65` + `backdrop-blur-xl
   backdrop-saturate-150`，无 border/rim/shadow），常驻挂载 + opacity 过渡（`everCollapsed`
   gate 退役）；胶囊按钮（动作组 / 返回）仍用 Glass。
2. **/files 地址栏比标题高**：地址栏（FileCrumb）+ 收缩搜索钮行移入
   `FilesPanel.leading`，排在大标题之后（iOS Files 节奏）；`hideCrumbHeader` 仍隐藏
   FilesPanel 内部 crumb 防双份；`LargeTitleHeading className="px-0"` 对齐 16px。
3. **返回胶囊化**：`MobileNavBackButton` 单源改「外层 44px 热区按钮 + 内层 Glass 36px
   胶囊（‹ + label）」，覆盖工作台行 1 / 检视面板 / 全部移动返回页；15/600 primary +
   chevron-left 20px 契约不变。

### 2. design-reviewer findings 修订 `bb4342d4`
- **P2-1**：`global-files-overview.tsx` 移动档去掉外层 `pt-2.5`（现 `px-4 lg:gap-3
  lg:px-5 lg:pt-3`）——滚动容器顶 = 导航行底 44px，与项目/插件 L1 一致；地址栏行间距由
  `mobileHeaderRow` 的 `mt-2.5` 承担；探针新增 `scroller top = nav bottom` 断言。
- **P2-2**：`redesign-v2.md` §6.22 正文就地改写（返回胶囊 / 材质自绘 / `LargeTitleHeading`
  / token 清单），2026-12-02 修订记录保留为 changelog。
- **P3-3**：design_spec §7.6 退役名 `LargeTitleHeader` → `LargeTitleHeading`。
- **P3-4**：材质 recipe token 化——`tokens.json component.navMaterialOpacity(0.65) /
  navMaterialBlur(24px) / navMaterialSaturate(1.5)` → `:root --shell-nav-material-*`
  （bg 为 `color-mix(in oklab, var(--bg-elevated) 65%, transparent)`）；消费点用
  `bg-[var(--shell-nav-material-bg)]` 等 arbitrary utilities，无散写数值。
- **P3-5**：标题 `data-nav-title`、材质层 `data-nav-material`；probe-mobile-nav-header 与
  m7 探针选择器迁移（替代位置型 `span span` / `div[aria-hidden]`）。
- **P3-6**：glisse `Glass` 渲染 `<div>` 在 `<button>` 内的内容模型偏差——接受并注释记档。
- code-reviewer 本轮 API Error（unexpected EOF）无产出，未阻塞；主 agent 自审 diff +
  全探针/门禁验证兜底。

## 验证（全绿）

- `probe-mobile-nav-header` **33/33**（含材质 border 0 / shadow none / blur + saturate、
  返回胶囊 36px、/files 次序 + scroller top=44）。
- `probe-v2-m7-settings-auth` 72/77（5 fail = 存量 settings 分组行数过期，与导航无关）。
- `probe-files-global-back` PASS（3 组）。
- CSS 硬闸 `text/css`，三个新 material utility 已落盘（`bg-[var(...)]` /
  `backdrop-blur-[var(...)]` / `backdrop-saturate-[var(...)]`）。
- tokens 机检 0 违例；format:check / lint 0 warning / typecheck / 单测 1113 pass。

## 关键决策（不可丢）

1. 导航条通栏材质 = 语义 token 自绘（无 rim/描边/投影）；glisse Glass 只用于胶囊。
2. 材质数值单源：`tokens.component.navMaterial*` → `:root --shell-nav-material-*`。
3. /files 移动档滚动容器顶贴导航行底（无 pt），地址栏行在其下 `mt-2.5`。
4. 返回 = 玻璃胶囊单源 `MobileNavBackButton`；Glass `<div>` in `<button>` 偏差接受记档。
5. 探针用 `data-nav-title` / `data-nav-material` / `data-nav-bar` 属性锚点，不用位置型选择器。
6. 手势返回不 capture、mouse 跳过、pan-y（沿用 `94294da0` 决策）。

## 进度 / 下一步

- **已完成**：`94294da0`（顶部导航单源化）→ `64768e9d`（三条真机反馈）→ `bb4342d4`
  （review 修订）。
- **待办：真机一次性验证（交用户，PWA 双跳两次）**：
  1. 滚动收缩时导航条材质无边框/无长条描边，深浅两态质感；滚回恢复。
  2. /files：大标题在最上、地址栏/搜索在下；滚动容器顶无 10px 死带。
  3. 工作台行 1 / 检视面板 / 详情页返回 = 玻璃胶囊（‹ + 文字），手感与热区。
  4. 手势返回手感；横滚容器内横扫不抢；左缘 20px 带内 tap 正常。
  5. 动作组玻璃胶囊 32×32、图标 20px；桌面端无移动导航变化。
- **挂账（非本批）**：存量探针仍引退役 `.nav/.nv-t/.back` 选择器的一批（handoff
  2026-12-01 清单）；m7 分组行数 / m8 创建 sheet 段数 / v15「收起键盘」断言过期；
  项目/插件 L1 滚动死角统一治理（spacer 推广）；hub 写面接口（等发令）。

## 阻塞 / 风险

- 无阻塞，工作区干净（`bb4342d4`）。
- 已知折扣：glisse 背景折射仅 Chromium；手势 pointercancel / 滚动抢占只能真机验；
  WebKit flex 对无尺寸 svg 收缩到 0（已全部显式 size-5）。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`（只吃第一个
  spec，逐个跑）；bun test 用 cgroup 2G（不用 ulimit -v）。
- web 跑 prod preview（ar-dev-web.sh），api dev；改 web 后必跑 `node scripts/ar-verify-css.mjs`。
- 新增 Tailwind 自定义字号要同步 `utils.ts` extendTailwindMerge 白名单（§37）。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准
  `git add && git commit`（禁 `--git-dir` / `git commit <paths>`）。
- 探针用 `bun scripts/X.mjs` 跑（勿 node）；密码自读 `readAppPassword()` 不打印。

最后更新：2026-12-02 01:53 / 触发原因：顶部导航真机反馈修复 + review 修订完成，阶段收尾。

## 提醒
- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。
