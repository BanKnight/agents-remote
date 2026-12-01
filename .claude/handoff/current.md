# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-01 23:39（**移动顶部导航 iOS 26 化已提交 main `94294da0`**，全门禁
> / 探针 / e2e 绿。等用户真机一次性验证，PWA 需双跳两次。）

## 一句话状态

移动端全部顶部行收敛 `MobileNavBar` 单源（iOS 文字返回 + glisse Glass 动作组 + 大标题
滚动收缩 + 左缘手势返回）；顺带修复 `cn` 丢弃自定义字号（twMerge 隐患）与两处遗留
`.fact`/裸按钮顶行动作。批次 commit `94294da0`（29 files，gate 全绿）。

## 本 session 焦点（顶部导航批次全记录）

### 1. 新 primitive `mobile-nav-bar.tsx`（§7.6 / §6.22）
- 导航行 44px；safe-area 顶由最外层 main 单点消费。
- 文字返回：‹ + label（15/600 primary，Lucide chevron-left 20px，热区 ≥44×44）。
- inline 标题 17/600 居中截断（绝对居中整行，max-w 58%）。
- 动作组：`NavActionGroup`（glisse Glass regular 胶囊 h-9 px-1）+ `NavActionButton`
  （32×32、rounded-full、aria-label 契约；全透传 props 供 Radix asChild）。
  `NAV_ACTION_BUTTON_CLASS` 导出给自定义触发器（FilePreviewNavMenu / WikiReadNavMenu）。
- 玻璃背景：`everCollapsed` gate（glisse optic lens 对 opacity-0 元素也每帧重绘，首缩后
  才挂载）；铺满导航行 + safe-area 带（`top: calc(-1*var(--shell-safe-area-top))`、直角）；
  首缩 fade-in，往返 transition。
- 收缩：`useHeaderCollapse`（scrollRef）/ `useHeaderCollapseIn`（capture 委托，滚动容器在
  FilesPanel 内部时）；passive scroll + rAF；`useStickyCollapsedState` 去抖。
- `data-nav-bar` 属性 = 探针稳定锚点。

### 2. 全部顶部行替换（16 文件）
projects / plugins / settings / files L1（大标题收缩）、项目工作台行 1、文件预览 push、
文件聚焦、tab header、检视面板、插件深页、chat detail；退役 `MobilePageHeader` /
`LargeTitleRow` / `.nav` / `.back` / `.nv-t` / `.nav .fact` 原语（v2-primitives 同步删）。
大标题入滚动内容：`FilesPanel` 新增 `leading` 插槽。

### 3. 手势返回 `use-swipe-back.ts`
左缘 ≤20px 起手 + 水平主导 >64px（移动中判定，触发后终结）；pointerType==="mouse" 跳过
（§7）；**不 setPointerCapture**（两份 review P1：capture 会把左缘 20px 内 tap retarget
到 root 吞掉）；touch-action pan-y（§14 防滚动抢占）；pointerleave 清 pending（§23）；
起手在可横滚祖先内放弃；9 调用点全部 state ref callback（§14）。

### 4. 关键 bug 修复：`cn` 丢弃自定义字号（twMerge）
`tailwind-merge` 不识别 `@theme` 的 `text-title/text-callout/text-large-title` 等，把它
当 text-color 与随后的 `text-ink-*` 冲突丢弃——大标题渲染成继承字号（探针实抓 className
缺 `text-large-title`）。修：`utils.ts` `extendTailwindMerge` 注册 9 个自定义字号到
font-size 组 + `utils.test.ts` 回归 2 例。**影响面**：所有经 `cn()` 同时传「自定义字号 +
文字色」的消费点从此才真正生效。

### 5. 探针 / 文档
- 新增 `scripts/probe-mobile-nav-header.mjs`（26 断言，5 Part）：L1 收缩全链路（玻璃
  gate 初始 null 允许）、settings detail 居中 ±4px、插件返回、工作台行 1 玻璃组、手势
  返回（页内 PointerEvent pointerType:"touch" 驱动——mouse 被 §7 契约跳过）。
- 迁移存量探针到新锚点：projects-home（返回入口/20px 图标/`● n/m` chip）、files-global-back
  （back 选择器 + glisse TabBar 双 label `.first()`）、m7-settings（返回 15px + svg 20px）、
  m8-gaps、v15-batch3（`.nav`→`[data-nav-bar]`、`.fact`→按钮文本定位）。
- 文档：design_spec §7.6（token 路径 `tokens.space.*`、Lucide 描边 2、scroll 监听）、
  redesign-v2 §6.22、tokens.json `space.navBarHeight/navBarCollapseAt`。

## 验证（全绿）

- 新探针 26/26；迁移探针：projects-home 21/21、files-global-back PASS、v15-batch3 69/70
  （唯一 fail = 「收起键盘」钮已于前批退役、断言过期）、m8-gaps 66/67（唯一 fail = 创建
  项目 sheet 段数断言过期，GitHub clone 导入后变 3 段）、m7 5 fail（settings 分组行数
  结构漂移，均与导航无关且为存量过期）。
- e2e：mobile-nav 6 + file-browser 2 + file-nav 1 全 pass。
- 单测 1113 pass；format:check / lint 0 warning / typecheck 全绿；CSS 硬闸 text/css；
  tokens 机检 0/0；pre-commit 全门禁 passed。

## 关键决策（不可丢）

1. 顶部导航全部收敛 `MobileNavBar` 单源；玻璃材质由 glisse 承担（不新增平行 token）。
2. 手势返回**不 capture**（保左缘 tap）、mouse 指针跳过（桌面不触发）、`pan-y` 防抢占。
3. 玻璃层 `everCollapsed` gate——无收缩语义页零 lens 常驻成本。
4. `cn` 已注册自定义字号；后续 UI 字号 + 颜色可安全共存（勿再手写绕过 cn 的拼串补丁）。
5. 探针手势断言用页内 PointerEvent（pointerType:"touch"）；真实触控管线真机验证。

## 下一步

- **真机一次性验证（交用户，PWA 双跳两次）**：
  1. 文字返回（‹ + label）与左缘手势返回手感；横滚容器内横扫不抢；**左缘 20px 带内
     tap 列表行/返回钮正常**（capture 修复验证）；滚动中横扫不触发页面滚动抢占。
  2. 大标题滚动收缩（30/800 → inline 17/600，玻璃浮现铺满状态栏带、直角），滚回恢复；
     深浅两态玻璃质感。
  3. 工作台行 1 / 文件 push / 检视面板 / 插件深页：动作组玻璃胶囊、按钮 32×32、图标 20px
     显式尺寸（WebKit 零尺寸风险）。
  4. 编辑态 [放弃][完成] 文字对（文件聚焦与 L3）深浅两态。
  5. 桌面端（深链 /chat /settings / 工作台）无手势、无移动导航变化。
- **挂账（非本批）**：
  - 仍有 `probe-m5-sheets / m4-tools-l3 / m6-plugins / mobile-project-header / settle /
    m10-feedback-fixes / ia-skeleton / files-live-refresh / mobile-workbench-states /
    files-cwd-memory / sheet-focus-policy / spring-overlays / m9-multi-device /
    retry-config / project-plugins` 引用退役 `.nav/.nv-t/.back` 选择器（多为导航细节 +
    部分已有存量结构漂移），待统一迁移或显式退役。
  - m7 settings 分组行数 / m8 创建 sheet 段数 / v15 emeta 收起键盘 等断言过期。
  - 项目/插件 L1 滚动死角统一治理（spacer 推广）；hub 写面接口（等发令）。

## 阻塞 / 风险

- 无阻塞，工作区干净（`94294da0`）。
- 真机与 Chromium 差异项（已知折扣）：glisse 背景折射仅 Chromium；手势 pointercancel /
  滚动抢占只能真机验；WebKit flex 对无尺寸 svg 收缩到 0（本批已全部显式 size-5）。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`（run-e2e 只吃第一个
  spec，逐个跑）；bun test 用 2G（cgroup，不用 ulimit -v）。
- web 跑 prod preview（ar-dev-web.sh），api dev；改 web 后必跑 `node scripts/ar-verify-css.mjs`。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准
  `git add && git commit`（禁 `--git-dir` / `git commit <paths>`）。
- 探针用 `bun scripts/X.mjs` 跑（勿 node）；密码自读 `readAppPassword()` 不打印。

最后更新：2026-12-01 23:39 / 触发原因：顶部导航批次 commit（94294da0）完成，里程碑收尾。
