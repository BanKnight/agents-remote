# frontend-notes

前端平台 / CSS / 移动端 / PWA 的经验沉淀。每条 =「现象 → 机制 → 标准做法 → 来源」极简四段式。

> ⚙️ 本文件独立维护以便迭代，由 `CLAUDE.md` 的 `## 前端实现约定` import。**§N 编号是外部引用锚点**（DESIGN.md、代码注释、探针脚本均按号引用）——永不删除条目、永不复用/重排编号，新条目按编号追加。2026-09-07 起压缩为极简四段式，多轮迭代细节/来源 URL/探针实现在 git history 与 DESIGN.md。

## 1. iOS 26 standalone PWA 下 dvh vs vh（视口单位与 home indicator）

**现象**（真机实测）：本项目 PWA（`standalone` + `viewport-fit=cover`）下，`dvh/svh/lvh` 都**扣**底部 home indicator chin（~34px），`100vh` 不扣（=物理全高）；顶部不扣、底部扣——不对称。

**机制**：WebKit intentional 哲学（视口单位反映"安全可见区"，常驻系统 UI 被排除；bug 141832 官方确认 intentional）；W3C css-values-4 视口变体留 UA-dependent。standalone 无动态地址栏 → `svh=lvh=dvh` 收敛。

**三大坑**：① chin gap（dvh 容器底部永远差 34px）；② 高度链 `vh`/`dvh` 混用，父 `overflow:hidden` 裁掉多出的 34px；③ 已用 dvh 再消费 `env(safe-area-inset-bottom)` = 68px 双倍。

**标准做法（vh + env 单层避让）**：根链高度（`html/body/#root`/`main`）统一 `100vh`，**不混 dvh**；`env(safe-area-inset-bottom)` 只在底部交互元素 `padding-bottom` 单点消费（背景/材质继续延伸进 chin）；顶部用 `env(safe-area-inset-top)` 避刘海。**铁律：同一方向同一元素，`dvh/svh/lvh` 与 `env(safe-area-inset-*)` 二选一，不叠加**。探测法：main 改 `h-screen` 看底部缝，桌面/Playwright 不暴露差异，必须真机。

**来源**：WebKit bug 141832、css-values-4 §6.1.2.1、Stack Overflow 79902310；DESIGN.md Safe-area 条目为本约定权威。

## 2. 色阶收敛工作流（散写 → DESIGN token）

**现象**：散写裸 Tailwind 色阶（`bg-cyan-300`、`text-slate-400`）绕过 DESIGN token，色相漂移难维护（累计 ~250 处）。

**机制**：DESIGN.md 是唯一权威源，`styles/index.css` `@theme inline` 把 token 物化为 utility；散写 = 未被设计系统管理的色相，累积即走歪。

**标准做法**：① 新代码一律 token（`surface*`/`on-surface*`/`neutral-line`/`primary`/`success`/`warning`/`error` + 角色色），禁裸色阶；② 遇散写先查 DESIGN.md 三张映射表再改；③ **分批按色族**收敛（每批独立门禁 + CSS 落盘 + DOM computed 验证 + commit）；④ **灰度按上下文**分桶（`bg→surface 档 / text→on-surface 档 / border→neutral-line`），不能机械按档位 sed；⑤ 验证视觉零变化用 `getComputedStyle` 对比 token hex（oklab 需换算）。

**CSS 落盘硬闸（强制）**：web DOM 探针必须先跑 `node scripts/ar-verify-css.mjs`（或 import `verifyCssFlushed`）三道闸（stylesheet link + content-type text/css + utility 选择器落正文）——DOM 结构断言对 CSS 完全盲，且 mtime/文件存在 ≠ 内容对；不过则整体 fail。

**来源**：DESIGN.md L243-285 映射表 + L385 禁散写；§10 为落盘问题构建层治本。

## 3. 结构关系是 state，不是渲染结构（UI = f(state) 的运用）

**现象**：布局变化（split / 跨容器移动）时，本应不受影响的元素被 React 卸载重建，WebSocket/xterm 等副作用全重连。

**机制**：React 实例身份 = **父 + key**；`key` 只在同父同类型下生效，跨父/跨类型必 unmount+mount。把树/嵌套直接当渲染结构递归，组件的父就绑死结构路径，结构一变必重建。`createPortal` 绕不开——`container` 变化仍卸载重挂子树（实测失败）。

**标准做法（扁平化）**：**结构关系收敛成 state（唯一真相），表现层用纯函数投影成扁平数组**（各带稳定 key + rect）再 `.map` 渲染——组件父固定为扁平容器，永不换父。**铁律**：凡结构变化中「会跨容器移动」或「父会换」的对象，必须提到扁平层用稳定 key。**适用**：元素有副作用生命周期（WS/播放器/canvas）或布局模型递归嵌套且需保实例稳定；纯展示、重建廉价的元素不必。

**来源**：工作台 n 叉树布局 `flattenLayout`（workbench-views.md §7.8）；反例 portal 顶层常驻方案实测失败；与 state-sync-principles.md「上下文充分性」同源。

## 4. modal scrim overlay 与 portal fiber 冒泡（统一走 Radix Dialog）

**现象**：移动端 ⋯ sheet 打开后点 scrim 会误导航打开下方卡片；迁移到 Radix Dialog 后仍复现。

**机制（真根因）**：**不是 DOM 穿透，是 React `createPortal` 合成事件按 fiber 树冒泡**——portal content DOM 在 body，但 fiber 嵌在带 `onClick` 的祖先内，scrim click 冒泡到祖先 `onClick`。探针铁证：卡片 DOM 零事件、composedPath 不含卡片，navigate 仍发生。**Radix Dialog modal=true 也同病**——body pointer-lock 挡 DOM 事件，挡不住 fiber 合成冒泡。

**标准做法（两层）**：① modal 语义统一走共享 `ui/dialog.tsx`（Radix `modal=true`），scrim/Esc/focus trap/body-lock 交 Radix，形态靠 `className` 覆盖，`onOpenChange` 是关闭统一入口；② 调用方在带 `onClick` 的祖先加 **DOM `contains` 判断**：`if (e.target !== e.currentTarget && !e.currentTarget.contains(e.target)) return;`——portal click 的 target 在 body，被忽略。**⚠️ 不能用 Overlay/Content `onClick stopPropagation` 兜底**：实测同时阻断 Radix scrim dismiss（navigate 与 dismiss 共享同一事件）。非 modal（锚定 popover、hover popover）用裸 `createPortal`，不锁。

**补充（pointer sequence 路径）**：fiber 冒泡不只走 click——`DragSourceCard` 的 `onPointerDown`→window `pointerup` 激活路径同样被 portal menuitem 的 pointerdown 穿透（Radix menuitem 渲染 `<div role="menuitem">` 非 button，`closest("button")` 判断失效）；凡 pointer sequence 激活的卡片，`onPointerDown` 首行同样加 contains 判断。

**来源**：memory `react-portal-fiber-click-bubbling`；DESIGN.md `dialog` 条目为本约定权威。

## 5. Radix `asChild` 包裹组件必须透传 props/ref（Trigger 不生效真根因）

**现象**：SettingsDialog 内嵌的 `OptionMenu`（`DropdownMenuTrigger asChild`）点击毫无反应；一度误查嵌套 modal pointer-lock / z-index 都不中。

**机制**：Radix `asChild` 用 `Slot` clone **直接子元素**并 merge props/ref。直接子是原生 DOM → props 直接落地；直接子是**自定义组件** → props 进组件 props，组件若**不展开 `{...rest}` 且不转发 `ref`** 就被吞——原生 button 拿不到 `onClick`/`aria-expanded`，Trigger 永不挂（现象：`aria-expanded`/`data-state` 均 null）。这是 `asChild` API 固有契约，非 Radix bug。

**标准做法**：asChild 直接子若是组件，必须 `forwardRef` 转发 ref + `{...rest}` 展开落 props（自身显式 `type`/`disabled`/`className` 与 rest 不冲突）。**判定**：`aria-expanded`/`data-state` 双 null → Trigger 未挂 → 查直接子是否组件未透传。build chunk 搜 `modal:!1` 只证编译产物对，证不了运行时挂载，必须探针查 DOM。

**来源**：`settings-dialog.tsx` `SelectorTrigger` 改 `forwardRef` 修复；`ui/option-menu.tsx` trigger 类型契约。

## 6. 移动端触摸滚动 = tmux copy-mode（手动发 SGR 鼠标滚轮序列）

**现象**：移动 terminal 触摸滚动要能看 attach 前的 scrollback 历史。

**机制**：桌面滚轮就是 tmux copy-mode——`tmux mouse on` + root `WheelUpPane → copy-mode -e`，xterm 鼠标模式自动转 SGR 序列（无需 JS handler；**grep 无 handler ≠ 无机制**，先查 `tmux show-options -g mouse`）。tmux `attach` 不重放 scrollback，本地 buffer 只有当前屏 ~24 行，滚 server scrollback（copy-mode）才含历史。移动 touch 是 dead path（xterm Gesture preventDefault + scrollbar 只处理 wheel），**必须手动发**同款 SGR 序列。SGR mode 1006：`\x1b[<64;1;1M`（WheelUp）/`\x1b[<65;1;1M`（Down），按帧 `M` 结尾不粘连。

**标准做法**：applyScroll 位移累加 → `Math.trunc(accum / PIXELS_PER_WHEEL)` 算序列数（`PIXELS_PER_WHEEL = LINE_HEIGHT_PX * 5`，tmux copy-mode 一次滚 5 行）；手指上滑 = WheelUp、下滑 = WheelDown；滚到底自动退出回 live。单帧连发上限 `MAX_WHEELS_PER_FRAME = 50` 防惯性刷屏。服务端零改动（tmux 自带）。

**勿再走**（每条付过代价）：滚 xterm 本地 buffer（attach 不重放）；键盘 M-Up 触发 + 超时强制退出；capture-pane 半态快照（用户否决，永不再提）；编造"服务端区分桌面/移动"解释。

**来源**：commit `089a6f7` + `4e5ecc3`；memory `web-terminal-tmux-attach-research`；`SessionDetailRoute.tsx` 触摸滚动实现。

## 7. 触屏能力（pointer）与视口宽度（viewport）是正交维度（hover 显隐 / 点击区错绑断点）

**现象**：iPad 横屏（≥1024px 触屏）这类「宽屏 + 触屏」复合设备上，操作按钮（⋯/✕）永久不可见（`sm:opacity-0` + hover 唤不醒）或点击区不放大（`max-sm:h-11` 不命中）。

**机制**：**指针能力与视口宽度正交，不能互相代理**。判定交互能力用 `(hover: hover)` / `(pointer: coarse)` 或运行时 `event.pointerType`；视口断点（`sm:/max-sm:/lg:`）只管布局结构。Tailwind v4 已把 `hover:` 包进 `@media (hover: hover)`，但 **`opacity-0`「默认隐藏」基线不在守卫内**——触屏宽屏隐藏生效、hover 唤不醒 = 永久不可见。

**标准做法（`@custom-variant` + 渐进增强）**：`index.css` 定义 `hover-capable (@media (hover:hover) and (pointer:fine))` 与 `touch (@media (hover:none) and (pointer:coarse))`。默认（触屏/未知）= 常显 + 大点击区（可达优先），`hover-capable` 才降级 hover 显隐 + 紧凑尺寸（取无害方向：误报环境只是按钮常显的视觉噪音，不是功能失效）。**边界**：hover 显隐→`hover-capable`；点击区→`touch`；菜单 popover/sheet 分流→视口 `useIsMobile`（不改）；拖放→运行时 `pointerType`（不改）。

**自动化局限**：Chromium/Playwright **无法模拟 hover/pointer media feature**——iPad 横屏场景自动化复现不了；只能桌面运行时验证 + 静态分析 CSS 包裹的 media query，触屏真机最终验证交用户。

**来源**：`composer-enter.ts` 双条件范例；DESIGN.md `action-menu` 条目 Do's/Don'ts；`scripts/probe-pointer-variants.mjs` 混合验证。

**补充（2026-12-27 混合设备鼠标拖选）**：`(pointer: coarse)` / `(hover: none)` 描述**主指针**，iPad 接触控板/鼠标后仍匹配（`any-hover: hover` 才变）。用媒体查询一刀切禁选会把鼠标拖选也禁掉（真机「桌面端鼠标选不了聊天气泡」）。标准做法 = **按最近一次指针事件（`pointerdown` + `pointermove`/`pointerover`）的 `pointerType` 写 `:root[data-pointer-kind="touch"|"fine"]`**（`lib/pointer-kind.ts`），CSS base 规则消费它（touch 禁选、fine/mouse 放行），媒体查询仅兜底首帧；hover move 让鼠标在按压前就切 fine（WebKit 按压同时改样式可能赶不上选区判定），混合设备触屏按下仍禁选（长按不触发原生选字），鼠标划入/按下恢复原生拖选。探针用 `hasTouch:true` + `page.mouse` 复现（`probe-bubble-input-modes` D5）。

## 8. flex 高度链：`flex-1` 子要滚，父必须是 flex container（overflow 只裁不传约束）

**现象**：工作台左栏文件树/git/历史列表内容超高时**裁掉且不滚**；同位置 overview 能滚（它用 `h-full` 直接取父高，不依赖 flex）。

**机制**：滚动三要素=① `overflow-y-auto` ② 确定且被约束的高度 ③ 内容超高。父是 flex item（被约束）但**内部不是 flex container** 时，子的 `flex-1` 是死属性，按内容高撑开，父 `overflow-hidden` 只裁剪——**overflow 给不了高度约束，传约束靠 flex（`flex-1` + `min-h-0`）**。`min-h-0` 是 flex item 可收缩前提（默认 `min-height:auto`=内容高不可压缩）。

**标准做法**：① 承载不同主体的父改 `flex min-h-0 flex-1 flex-col overflow-hidden`（`flex-1` 子与 `h-full` 子两类都对，一处修复覆盖全部 tab）；② 列表根 = `flex h-full min-h-0 flex-col` + header `shrink-0` + 列表区 `min-h-0 flex-1 overflow-y-auto`；③ **判定铁律**：想内部滚动，从该元素沿父链上溯到确定高度源逐层核对——每层 flex item 有 `min-h-0`、每个要约束子高的容器自身是 flex container（或子改 `h-full`）。

**诊断**：Playwright 取滚动容器 `scrollHeight`/`clientHeight` + 设 `scrollTop=80` 读回实测可滚性，再遍历父链打印每层 `display`/`flex`/高度——一眼看出断在哪层。内容不足时需造 fixture 才能触发溢出验证。

**来源**：commit `fix(web): 工作台左栏…补齐高度链`；与 §1（高度链混用单位）同属「整条链逐层核对」家族。

## 9. CSS animation `fill-mode: none` 导致退出动画结束回原位闪动（exit 动画要 fill-mode-forwards）

**现象**：移动端全屏浮窗关闭动画播完滑出屏幕后，闪现一帧原位（满屏可见）才消失；进入动画无此现象。

**机制**：`tw-animate-css` 的 `.animate-out` 默认 `--tw-animation-fill-mode:none`——动画结束元素**回未动画初始态**（`translateY(0)`、可见）。时序断裂：动画播完在屏幕外 → fill-mode:none 瞬间回原位 → `animationend` → React 重渲染切 `hidden` 在**下一帧**——中间那帧 paint 出「回原位可见态」→ 闪。进入动画终态恰等于原位，无回弹差，无此问题。

**标准做法**：**退出**动画 className 追加 `fill-mode-forwards`（`animate-out … fill-mode-forwards`），结束保持终态（屏幕外不可见）直到 React 切 hidden；进入动画不需 forwards。`both` = backwards+forwards，exit 只需 forwards。**排查要点**：凡「动画播完闪一下/跳回/鬼影」先查 `animation-fill-mode`——默认 none 与 React unmount 时序差叠加即闪；DevTools 临时加 forwards 验证消失即确认。fill-mode 独立于 dismiss 同路径（DESIGN.md `overlay-dismiss-symmetry`）维度。

**来源**：commit `fix(web): 移动浮窗关闭闪动…`（`file-browser.tsx` + `git-diff-viewer.tsx`）；`tw-animate-css` 源码。

## 10. vite build --watch 漏 CSS 落盘治本：`cssCodeSplit: false`（build-watch-css-not-flushed）

**现象**：`ar-dev-web.sh` 的增量 build 偶发只写 JS 漏写 CSS——preview 把 404 SPA fallback 成 `index.html`（`Content-Type: text/html`），浏览器把 HTML 当 CSS 解析 → **排版全乱但 console 无 JS 报错**，极易误判业务回归。

**机制**：vite 8（rolldown）增量 build 对「内容/hash 未变的 CSS chunk」跳过重 emit，产物被清后增量再不补（rolldown CSS watch 依赖跟踪仍在 RFC #8403，无上游 config 修复）。另有并发污染独立根因：多个 `build --watch` **孤儿进程**并发写 dist 竞态吞 CSS。**诊断看命令全名**（`ps -eo pid,args | grep "vite build --watch" | grep -v grep`）：正常态 2 个 vite 进程（1 build --watch + 1 preview 同脚本拉起），2 个都是 build --watch 才是污染；别用 `pgrep -cf` 计数（grep 快照竞态假阳性）。**漏 emit 不止 CSS，JS chunk 同病**（2026-10-19 实证）：改 i18n zh 值后所属 chunk 未重 emit——产物里 JSX 的 key 字面量在（WorkbenchRoute chunk 重 emit 了）而字典值不在（icons chunk 没动），页面渲染空文本；rg 中文搜产物不可靠（esbuild charset 默认转 `\uXXXX` 转义），判定产物新旧用 ASCII 标识符（i18n key 名）。

**标准做法**：① **治本 `build.cssCodeSplit: false`**（`web/vite.config.ts`）——CSS 作单一入口副作用每次 build 必 emit；单页 SPA 无副作用（precache 25→24）。② **改 vite.config 后必须重启 dev web**：watch 启动时只加载一次 config，增量不重新评估。③ 兜底 `touch web/src/main.tsx` 触发完整 rebuild；**绝不 `touch web/src/index.css`**（文件不存在，会建 0 字节孤儿）。④ **硬闸**：改 web 包内任何文件后必跑 `node scripts/ar-verify-css.mjs`（与 format/lint/typecheck/test 同级，无条件跑）——见 §2。⑤ **交付 checklist（commit/push 后交用户前）**：`curl -sI localhost:43012/assets/<css> | grep content-type` 必须 `text/css`；`text/html` 则 touch main.tsx + 轮询到 text/css 再交付。**clean build 验证 ≠ dev 交付验证，两者都要**。增量两面：保留废弃 utility（色阶验证须 clean build 才反映真实集合）、缺新 utility（新 utility 验证前 touch main.tsx）。

**来源**：commit `89b3a45`；本条目自包含（跟 git 走跨机器不丢），机器本地 memory 已废弃。

## 11. 返回 class 字符串的 helper 必须过 twMerge（纯拼接被 Tailwind v4 生成顺序覆盖）

**现象**：`actionButtonClasses()` 纯字符串拼接 className，两个独立症状：调用方传 `size-14 rounded-full` 被 base 的 `h-auto`/`rounded-xl` 覆盖（FAB 变矩形）；传 `hidden lg:inline-flex` 被 base 的 `inline-flex` 覆盖（按钮永不隐藏）——都「看起来像调用方没生效」。

**机制**：Tailwind v4 同属性多个 utility 冲突时按 **CSS 源顺序（生成顺序）定胜负**，与 className 字符串拼接先后无关——Tailwind 内部 utility 排序决定，纯拼接无法保证覆盖方向。包装 `<Button>`（内部有 `cn`=twMerge）的封装层恰好掩盖问题，原生 `<button>` 直接用 helper 才暴露。

**标准做法**：任何「接受 className prop 拼进返回串」的 helper（`actionButtonClasses`、variants 函数、图标 wrapper），返回前必须 `cn(base, className)` 收尾——twMerge 按传入靠后覆盖靠前合并同属性 utility。**判定**：className 传了但样式不生效时，先确认目标元素是否经 helper 拼串而非组件内 `cn`。

**来源**：commit `f4fd557`；与 §5 同族「封装/拼接层悄悄吞掉调用方意图」，根因在机制层不在调用方。

## 12. 底部 nav 按内容条件让位：`group-has-[marker]`（已下线，范式保留）

> ⚠️ **场景已下线（2026-08-16）**：FAB 全量迁 header 右上角，`MobileFab` 已删、让位 CSS 已清理（见 DESIGN.md `floating-action-button`）。**本条目保留 `:has()` 条件让位通用范式**，未来「按内容条件让位」场景（浮动工具条/角标）整体复用。

**范式**：① marker class 挂条件对象底座（机械标记名如 `mobile-fab`，不被业务引用）；`group` 加在实际渲染被让位元素的祖先上；条件规则 `group-has-[.marker]:…`。② **让位 = 被让位元素自身收窄居中**（capsule `max-w-[calc(100vw-…)]` + `mx-auto`），优于 padding 左推（整体平移、出现/消失突兀），远优于永久让位（污染无 FAB 页）。③ **max-width 只设上限不设宽度——`width:fit-content/auto` 的元素只会缩到内容宽、不会主动撑到 max-width；要拉满必须配 `w-full`**（Tailwind v4 中 `.w-fit`/`.w-full` 是独立 utility，切换只改 width 来源）。④ 测通三态：有/无条件对象 + 切换时位置零跳变（center 恒定是核心价值）。

**来源**：迭代史 `f4fd557`→`c40522f`→`f0476c3`→`6b78b7b`（收窄居中→calc 自适应→居中拉满→w-full 真根因），细节 git log；DESIGN.md `floating-action-button`。

## 13. 移动端文件树 cwd 记忆：`atomWithLocalOnlyStorage` 按 key 持久化 + error 触发回退

**现象**：移动文件树进 A→B→C→D 后 PWA 放后台较久/刷新，重开回到根目录。

**机制**：cwd 原是组件内 `useState`，reload 即丢；`atomWithLocalOnlyStorage`（`workbench-model.ts`，= `atomWithStorage` 但不带 `storage.subscribe`，不跨窗口同步、纯 localStorage 落盘）实现持久化。`FilesPanel` 契约：`currentPath = controlledPath ?? internalPath`——调用方传 `currentPath`+`onPathChange` 即受控模式（可跨卸载保活），不传退内部 state。

**标准做法**：① 原子按域分组：`Record<string,string>` key = projectKey/scope.key——切项目天然隔离不串项目，**取代 derived-state 重置**；② 组件受控化（读 `atom[key] ?? ""`、写 spread），未传受控 prop 的调用方零改动；③ **路径不存在回退（仅受控模式）**：effect 依赖 `files.error`——持久化目录被删时 `listProjectFiles` 抛错 → `goToPath("")` 清记忆回根目录并同步清 atom；`queryKey` 变化时新查询 pending、error 归零不误触发。**判定**：受控 prop 是「跨卸载/刷新保活」开关；桌面左栏无此诉求不引入。

**来源**：`scripts/probe-files-cwd-memory.mjs`（6 断言）；与 §3 同族「状态该进持久化层就进，别留在渲染层随生命周期丢失」。

## 14. Radix Portal 子树的 DOM 挂载晚于宿主组件的 useEffect（ref callback 作 state 才可靠）

**现象**：MobileSheet 的拖拽交互 effect（`useEffect` + `useRef` 判 `if (!ref.current) return`）线上从未生效——探针全绿但真机行为不变，用户三轮反馈「拖不动」。诊断实锤 effect 跑时 `contentRef.current` 仍为 null，且此后依赖（`[open]`）不再变化 = **永不重绑**。

**机制**：Radix Dialog 的 Portal/Content 挂载由内部 Presence 状态驱动，**晚于宿主组件同一轮的 `useEffect`**——「ref 一定先于 effect 赋值」的 React 保证只覆盖**同一 commit 内已渲染的 DOM**，Portal 子树晚一个 effect 刷时 ref 仍为 null。effect 依赖里没有「DOM 就绪」信号，就不会有第二次机会。

**标准做法**：**需要挂 DOM 的副作用，DOM 就绪信号用 state ref callback**（React 官方模式）：`const [node, setNode] = useState(null)` + `ref={setNode}`，effect 依赖 `[node]`——挂载时 setState 触发重跑、卸载时 React 先置 null 再跑 cleanup（顺序安全）。`useRef` 只适合「effect 必然晚于 DOM 就绪」或不需要在 effect 里用 DOM 的场景。**判定**：effect 里 `if (!ref.current) return` 且依赖不含 DOM 信号 = 潜在永不生效，逐个排查。诊断法：`getEventListeners`（CDP `Runtime.evaluate` + `includeCommandLineAPI`）直接列 DOM 上已注册 listener，对比「应注册」清单即知绑没绑上。

**来源**：§6.12p 三轮真机反馈（`52af7aa` preventDefault 空转 → `1c50d91` 修绑定 + touch events 直驱）；redesign-v2.md §6.12p-③。

**勿再走（第四轮真机实证，`5e56d71`）**：「iOS pointer events 派生层不可控 → 改 touch events 直驱」的推断被真机否定——**pointer events 驱动在 iOS 有效，原生 touch events 直驱反而完全无效**（机制未定论）。iOS 拖拽手势的正确组合 = **pointer events 驱动 + non-passive touchmove preventDefault 防滚动抢占**（prevent 判断读 dragRef，绑定修好后才真正生效）；真机「拖动有回弹/不跟手」= pointercancel 中断拖拽走回弹分支，Chromium 探针不复现 cancel，勿据探针推断真机手势行为。

## 15. 图标单轨 Phosphor 双字重：ShellIcon 名契约不变、源全量换代（Lucide 轨已退役）

**现象**：v1.4 图标系统换代（设计包 spec §10.3）曾双轨并存——新图标走 Lucide 管线、存量 29+ 手绘 SVG 面图标（20 网格 stroke2 圆头）继续消费；2026-09-29 真机反馈②「图标理应都采用 Lucide 标准」后**手绘轨全量退役**，双轨收口。

**机制**：现单轨 = Lucide 管线：`scripts/build-icons.mjs` ICONS 白名单（38 个 lucide 名）生成 `web/src/assets/icons.ts`（24 网格 stroke-2 圆头，源 lucide-static，生成物进 git、runtime 零依赖）。`<ShellIcon name>` 保持 SF 名契约（调用点零改动），内部 `TO_LUCIDE` 映射（SF 名→lucide 名）+ `<LucideIcon>` 同源消费；`data-icon` 水合器仅供非 React 静态 DOM 场景。**同名不并存**（sparkles 曾两轨都有）已随换代消除。品牌件（2026-11-02 品牌件批）= 同脚本品牌白名单生成 `web/src/assets/brand-icons.ts`（源 `@lobehub/icons-static-svg` devDep，构建期抽取 runtime 零依赖）+ `<ProviderIcon>` 单源消费（provider→品牌件映射表在 provider-icon.tsx）——**彩色件 fill 落 path attr、单色件 fill:currentColor 经生成器转 inline style + svg `stroke:none`**：容器层 `.dicon svg`/`.tile svg`/`.tticn svg` 是 Lucide stroke 型规格（fill:none + stroke:currentColor），CSS 规则胜 presentation attribute（单色件 fill 会被抹、彩色 path 会经继承吃到描边），inline style 永胜 CSS 规则——品牌件在任何容器免疫（fill:none 抹不到 path attr 自带的品牌 fill；stroke 继承链被 inline stroke:none 阻断）。

**标准做法**：① 新图标一律 Lucide 管线（`build-icons.mjs` ICONS 白名单加名 → 重跑生成 → `<LucideIcon>`）；② ShellIcon 消费点加新图标 = TO_LUCIDE 加映射 + 白名单加名，不新增 `.svg`；③ 禁止手写 SVG path 模仿 Lucide 风格（网格规格不同，改了未来也是两不像）；④ **品牌件（provider logo）走 brand-icons.ts + ProviderIcon 管线**（不手绘、不引 React 组件包——peer 拖入问题；新增品牌件 = BRAND_ICONS 白名单加行重跑脚本）；⑤ **svg 必须显式定尺寸**（`className="size-4"` 等 utility 或消费方 CSS 如 `.iicn svg`）——`LucideIcon`/`ShellIcon`/`ProviderIcon` 渲染的 svg 无 width/height 属性、尺寸全靠消费方给，**裸用时 Chromium flex 收缩给非零默认值、WebKit 收缩到 0×0**（按钮占位可点但图形隐形；真机 PWA 实锤，Chromium 探针复现不了该差异，只能断 `getBoundingClientRect` 锁「显式尺寸」契约）。ActionMenu 的 item.icon 容器有 `[&_svg:not([class*='size-'])]:size-4` 兜底。

**2026-12-03 换代 = 单族双字重 Phosphor（Lucide 全量退役）**：用户真机反馈「项目页/文件页图标样式和苹果不一致」——根因是 Lucide 全站单字重 stroke-2 线性，而 Apple 在**导航 / 身份位用实心 symbols**、只在控件位用线性。现管线：`scripts/build-icons.mjs` 从 `@phosphor-icons/core@2.1.1`（`assets/<weight>/<name>.svg`，viewBox 0 0 256 256）按 `{ name, weight }` 白名单抽取 → `web/src/assets/icons.ts`（生成物进 git，运行时零依赖）；`ShellIcon` 仍收 SF 名，经 `TO_PHOSPHOR` 映射（值含字重：身份位 `fill`、控件位 `regular`）。**判据是「表达什么」不是「多大」**：表示「这是什么」（tab bar / 侧栏 nav / 会话类型 / 文件树行首 / 设置行）用 fill；表示「按它会怎样」（工具按钮 / 菜单项 / composer / 终端 aux / 折叠）用 regular。品牌件仍走 brand-icons.ts + ProviderIcon，不动。回退粒度 = `TO_PHOSPHOR` 单行（某个字形观感差只改那一行，不动管线）。渲染 svg 的 `fill`/`stroke` 由生成物按字重决定（fill 件 `fill=currentColor stroke=none`，regular 件 `fill=none stroke=currentColor`），消费方只给颜色（currentColor）与尺寸。

**2026-12-14 笔画校准 = regular 路径 + 7 单位圆头描边**：真机反馈胶囊图标「比苹果细、不够圆润」，换图标集（Tabler / Remix / Hugeicons）真机否证后回到同族字重。Phosphor regular 是 16/256 填充路径（20px 约 1.25px），SF 约 7.66% em（≈1.53px）。合成档 = **同一 regular 路径外加 7 单位描边**：笔画 16+7 = 23 单位（20px 约 1.80px），round join/linecap 带圆转角，保留 regular 比例（bold 24/256 是按字重重画的几何，比例会变）。落点 = 渲染层单点：`ShellIcon` 解析字重为 regular 时给注入 svg 加三属性（常量 `PHOSPHOR_CONTROL_STROKE_WIDTH = 7` 在 icons/index.tsx 单源导出），`PhosphorIcon` 按 `name.endsWith("-fill")` 同口径；**fill 身份位不加**（实心面加描边整体涨大变形）。**算术提醒**：描边两侧各外扩 stroke/2，笔画增量 = 整个 stroke-width（16+7），不是单侧 3.5——算线宽别只加一侧。**2026-12-14 第二轮**：7 单位（1.80px）在真机「孤立比较」中被判无感——相对旧版 1.25px 的差只有 0.55px，逼近感知阈值；用户要求直接看最重档 → `PHOSPHOR_CONTROL_STROKE_WIDTH = 13`（16+13 = 29 单位 ≈2.27px，比 bold 24 单位还重）。**教训：笔画档位的真机验收要用样张同屏并排（site/icon-compare 第 3 节），别指望用户跨版本凭记忆比较 0.5px 级差异。**

**来源**：v1.4 拍板④（§6.13）；批1（`62cb980`）管线落地；第四批反馈②全量换代（`f93b2b6`，§6.13）；⑤（2026-10-05）composer 发图批真机反馈——PWA 里 + 图标隐形而按钮可点（Chromium 探针全绿测不出，WebKit flex 收缩差异）；品牌件批（2026-11-02）：用户拍板彩色 + 全面接入，会话行标 v1.5 §6.2 去品牌化决策同日推翻（接入扩容后身份辨识价值反超抽象纯度），tokens 机检生成物白名单（品牌原色是品牌资产非 UI token）；Phosphor 双字重换代（2026-12-03，redesign-v2 §6.29，真机反馈⑥之⑤）；笔画校准（2026-12-14，redesign-v2 §6.58，真机选型样张 `site/icon-compare/`）；frontend-notes §N 编号契约。

## 16. tw-animate-css 的 timing 只能靠自定义属性注入（shorthand 会重置长属性）

**现象**：给弹层 `.animate-in` 换 spring 缓动时，直写 `[animation-timing-function:var(--spring-standard)]` 或 `[animation-duration:525ms]` 都无效——computed 仍是 `ease` / 默认时长，弹层看起来没换动画。

**机制**：`.animate-in` 是 **animation shorthand**（`enter var(--tw-animation-duration,var(--tw-duration,.15s)) var(--tw-ease,ease)`）。CSS 规范里 shorthand 会**重置其未写出的长属性为初始值**，而 shorthand 声明与长属性声明的胜负按 **cascade 源序**（而非属性粒度）判定——所以同在 `data-[state=open]:` 变体下，谁在后谁赢，长属性写法不可靠。**自定义属性不参与 shorthand 重置**：往 `--tw-ease` / `--tw-animation-duration` 里塞值，shorthand 消费时就取到你的值。

**标准做法**：timing/duration 一律走变量注入 arbitrary 类——`data-[state=open]:[--tw-ease:var(--spring-standard)] data-[state=open]:[--tw-animation-duration:var(--spring-standard-duration)]`。**注意 Tailwind 会把三处写同一串的 arbitrary 合并成一条共用规则**（popover/dropdown/mobile-sheet 实测只有 1 条），断言产物规则数时别按消费点计数。不支持 `linear()` 的引擎在使用点 IACVT → 回退 initial(ease)，与改造前持平。

**动效单源 = `web/src/styles/index.css`**：本批（批A）曾按此注释的预留引入 JS 侧 `motion/tokens.ts` 镜像 + motion 库，**review 后整体摘除**——实施下来五批动效全走纯 CSS、零 JS 消费方，而 LazyMotion 与静态 import 同属一个 barrel 导出导致树摇失效（115KB min = 29% entry chunk 死重，摘除后 entry 397KB→292KB）。曲线/时长 token 现只此一处 CSS 定义，**不再有 JS 镜像**（故也不存在两处漂移问题）；reduced-motion 兜底亦纯 CSS（下文 §14 站点级 media query），MotionConfig 双保险一并消失。

**来源**：批B 弹层 spring（`4683116`）；motion 摘除 = `4d4772c`（perf review P0-1），详见 `docs/design/redesign-v2.md` 动效段「motion 库摘除」小节；DESIGN.md overlay 动效条目。

## 17. 列表入场交错用纯 CSS nth-child（高频 re-render 区零运行时）

**现象**：想给会话/文件列表加「首次挂载交错淡入」时，若用 JS 驱动 variants（motion stagger），列表行会随 WS 状态点/hover/追加高频 re-render——每帧跑 JS 编排，开销白付。

**机制**：**CSS animation 只在元素创建时播一次**，同 key 的行复用 DOM 不重播（React 更新属性不触发 animation 重跑）；而数据追加产生新 key = 新 DOM = 自然获得同款淡入，语义恰与「新消息进入」一致。代价为零运行时。stagger 用纯 CSS `nth-child(n)` 递增 delay 表达，delay 规则 `calc(var(--stagger-step) * n)`（步进 token 挂容器，改值只动一处）。

**⚠️ 但 `insertBefore` 移动 keyed DOM 会重播**（批C review P1 实锤）：React 重排一个已存在 key 的行（不是新建）会把它**从文档摘除再插回**，浏览器视作**新元素** → CSS animation 从头重播，backwards 填充的 `opacity:0` 阶段会**闪一下**。**判定**：列表按**动态字段**排序（如 `lastActivityAt`，WS 活动让行前移）= 有真实重播面，**不能挂 stagger**；只挂**排序稳定**的列表（服务端排序口径全用稳定字段，如项目名 localeCompare → 类型 → createdAt 升序 / 文件树名字序）。history-list 因此撤除。

**标准做法**：容器挂 `.animate-stagger-rows`，行组件零改动（不传 props、不包 m）。**fill 必须 `backwards` 不能用 `both`**——`forwards`/`both` 会在播完后以动画终态**持续压过后续 transform**（拖拽行跟手位移被 `translateY(0)` 锁死）；`backwards` 只覆盖 delay 期间的 from 态，播完释放。delay 递增到第 8 行后用 `nth-child(n + 9)` cap（实测 28ms×8 = 224ms 封顶），防长列表尾部行等太久。配套 reduced-motion 兜底：站点级 `@media (prefers-reduced-motion: reduce)` 把 `animation-delay` 压 0s、duration 压 0.01ms。

**来源**：批C（`dc8a2ff`）+ 撤 history-list（`4d4772c`）；`scripts/probe-stagger-entry.mjs` 11 断言（含 `animationFillMode === "backwards"` 防回退 + history-list 无 stagger 防回归）；DESIGN.md 动效段。

## 18. grid 轨道 transition 做布局开合动画（拖拽期间必须摘 transition）

**现象**：右栏折叠/展开想要滑动动画，但同一个列宽同时被 gutter 拖拽 1:1 改——直接给容器加 transition，拖拽就变成「以 280ms 追指针」，完全不跟手。

**机制**：`grid-template-columns` 的轨道列表里，**同值轨道不插值、长度轨道才插值**——`250px minmax(0,1fr) 22rem ↔ 250px minmax(0,1fr) 0px` 只有第三轨在动，前两轨静止，所以 `transition: grid-template-columns` 是干净的。列宽用 CSS 变量承载（`var(--workbench-right-col)`，模板裸引用——**再包 `minmax(var(...))` 会嵌套非法、整条声明被丢→退化成单列全宽**，探针实测过）。

**标准做法**：宿主用 state 记录「是否连续改宽中」（gutter 的 `pointerdown`/`pointerup`+`pointercancel` 经 `onResizeStart`/`onResizeEnd` 通知），期间摘掉动画类。**键盘长按方向键同属「连续改宽」**（perf review P2-6 修正：keydown 20–30 次/秒连续重定目标，不摘则每帧全 grid 重排 + 280ms 追指针）——`onKeyDown` 摘类、`onKeyUp` + `onBlur` 恢复（**漏恢复会让下一次程序化开合丢过渡**）；单击步进随之变为即时到位（键盘 = 精确调整语义，可接受）。折叠方向不必自己做退出动画：让中栏 `minmax(0,1fr)` 的扩张自然承接（同时保住「收起态 aside 不渲染 = 零 query」的优化），符合「离开快」取向。

**⚠️ 可聚焦 separator 契约**：`role="separator"` + `tabIndex={0}` 是键盘方向键通道**可达的前提**——只写 `onKeyDown` 而 div 不可聚焦 = 键盘通道死路（本仓 gutter 曾如此：M13c 补了键盘逻辑但两个属性一直缺，直到批D 探针实抓才修）。`aria-valuenow/min/max` 报告当前栏宽。

**来源**：批D（`fbd789a`）+ 键盘摘类（`4d4772c`）；`scripts/probe-grid-panel.mjs` 14 断言（展开/折叠 `transitionrun` 事件 / 拖拽与键盘摘类跟手 / ← 键 +1rem 步进 / reduced-motion）。**中间值采样断言有竞态**——Node↔页面往返可慢于 280ms 过渡窗口，只能读到终态 = 假 fail；改 `transitionrun` 事件断言（**只有真过渡才派发**，瞬切无事件）。

**⚠️ 全屏入场动画期间的几何断言（移动端动效批新增）**：元素带 `translateY(100%)` 级入场（如 mobile-sheet 全程升起）时，**动画播完前元素在视口外**——`boundingBox()` 落屏外（实测 sheet 内 menuitem y=845.8 > 视口 844），`mouse.down` 不命中任何元素 = 无 `:active` = 按压断言恒 none，且无 `transitionrun`。**先等 enter 时长 + 余量再取几何**（`waitForTimeout(450ms + 200ms)`）。小位移浮起（16px）不踩此坑，改大位移入场时要回头检查既有几何断言。

## 19. Tailwind v4 的 `scale-*` 生成独立 `scale` 属性（不是 transform）

**现象**：断言 button `active:scale-[0.97]` 生效时读 `getComputedStyle(el).transform` 是 `none`，以为没生效；实际反馈效果正确。

**机制**：Tailwind v4 的 `scale-*` / `translate-*` / `rotate-*` utility 生成**独立的 CSS `scale`/`translate`/`rotate` 属性**（W3C individual transform properties），不再拼进 `transform`。**好处**：与 `transform` 并存互不覆盖（弹层 enter 的 keyframes `transform` 与定位 `translate` 可叠加）。**坑**：验证脚本/断言必须读对应的独立属性，读 `transform` 恒 `none`。

**标准做法**：断言 `scale` 读 `getComputedStyle(el).scale`。**transition-property 必须列 `scale` 而非 `transform`**——transition-property 的 `transform` 对独立 `scale` 属性**零作用**（探针实测按下瞬切：中段采样即得终值 0.5，无插值）；要按压动画必须显式列入 `scale`（本仓 `transition-[scale,background-color,box-shadow]`）。测 press 态要等过渡播完（默认 150ms）再采终值，并**加一条中段采样读中间值**的断言（实测 0.979116）——这是「过渡真实在插值」的证据，专防退化成瞬切。

**来源**：批E（`fbd789a`）；`scripts/probe-button-press.mjs` 6 断言（含中间值插值防护）。

## 20. 封装 helper 的裸 `transition` 会经 twMerge 覆盖组件 base 的收窄值

**现象**：把 `ui/button.tsx` 的 `transition-all` 收窄成三属性后，弹层按钮的 computed `transitionProperty` 仍是 **23 属性大表**（含 display/content-visibility/overlay/pointer-events），收窄完全没生效。

**机制**：`actionButtonClasses()`（shell-primitives.tsx）的 base 串里有**裸 `transition`**（= transition-all 的 23 属性表）。它作为 `className` 后传给 `<Button>`，组件内 `cn(base, className)` 走 twMerge——**后传者覆盖前者的同属性 utility**，于是 helper 的裸 `transition` 盖掉了 cva base 里刚收窄的三属性 arbitrary。与 §11 同族：封装/拼接层悄悄吞掉调用方意图。

**标准做法**：收窄/替换 transition 时，**全局搜同族 helper 的 transition 写法一起改**（`rg -n "transition-all|[^-]transition[ \"\`]"`），不要只改组件定义。**属性列表要写 `scale` 而非 `transform`**（§19 机制）。判定：改了组件 base 但 computed 无变化 → 查调用链上有没有经 helper 拍串的后传 className。

**来源**：批E（`fbd789a`）review 自查发现；与 §11 同族。

## 21. CSS 动画 cancel 后按样式匹配重建：手势接管入场动画须摘类断匹配（WebKit 分歧行为）

> 「打开即下拉」的**修复假设之一（动画层）**：机制真实存在、摘类修复保留为防线，但**真机实测未解决该 bug**——根因另有其处，见 §22 的证据纪律。

**现象**：mobile-sheet「打开即下拉」真机必然失败（450ms 全程升起 enter 播放中按住 grab 下拉，sheet 不跟手，动画播完才跳到手指位）；Chromium 探针与诊断脚本全绿（动画中拖 t=100ms inline=`translateY(40px)` 跟手、`getAnimations()=[]`），复现不了。

**机制**：`element.getAnimations().cancel()` 取消 CSS 生成的动画后，若 `animation-name` 仍在样式上匹配，**下次样式更新时浏览器立即重建动画实例从头重播**（CSS Animations + Web Animations 规范语义；Chromium 不重建——引擎行为分歧，WebKit 侧 results.webkit.org 294899@main 2025-05 变更佐证）。拖拽用 inline `style.transform` 跟手，但重建实例的 keyframes transform 压过 inline（animation 层级高于普通声明）→ sheet 按动画轨迹走 = 拖不动。cancel 只在 Chromium 有效。

**标准做法**：手势接管入场动画时，**cancel 之外必须让样式失配**——React state（`enterKilled`）驱动 className 条件摘掉 `animate-in` 类串（`animation-name` 不再匹配 = 动画死亡且任何引擎不可重建），cancel 保留（Chromium 即时生效）；动画不可能再播的时机重置 state（closed 态下 `data-[state=open]` 变体失配，重置无重启面；exit 类串独立不动）。**否决** inline `animation: none`：回弹（清空→重建重播升起 / 不清→压死 `animate-out` 退出）与 dismiss（恢复→enter 重建闪烁）三路径死结。**探针法（WAAPI 定格）**：验证「动画运行期手势接管」时，自然时序窗口（~17px 薄热区 × spring 升速）下 Playwright `boundingBox` 往返必 race 输（down 落点错过热区、inline 恒空，实锤）——**页内 `getAnimations()` 后 `a.pause(); a.currentTime = 中段时刻` 把动画定格成确定性 fixture**，手势对静止元素执行；cancel+摘类对 paused 动画同样生效。与 §18「等 enter 播完再取几何」同族：把不可重复的动画时序变成可断言的确定态。

**来源**：commit `6aa7c27`；MDN getAnimations；results.webkit.org 294899@main；redesign-v2.md 动效段「打开即下拉」修复小节。**注意**：此修复经真机实测**未解决**该 bug（用户否证），保留为防线而非根因。

## 22. 手势 bug 的证据纪律：真机数据优先于推理修复（「打开即下拉」两轮假设均被否证）

**现象**：mobile-sheet「打开即下拉」真机必然失败，前后修了近十轮仍失败；两轮「根因」修复（`6aa7c27` 摘类、`bdce488` 热区分档）探针全绿但真机均无效。

**教训（两轮错误推导的代价）**：①动画层假设（§21 WebKit cancel 重建）——机制真实但非此 bug 根因；②事件层假设（手指落点赶不上热区升起 → pending 从未建立）——**在无任何真机证据下把用户的手势落点写进失败链，是越界推测**，用户明确其测试操作没有问题。两条失败链都被「探针全绿」的假象支撑：Chromium 探针复现不了 WebKit 真机行为，探针只能证「修复在该路径上生效」，不能证「它命中真机断点」。

**标准做法**：**真机反复失败的 bug，停止基于推理的第 N+1 轮修复，先把断点定位交给真机第一手数据**——埋诊断通道（本项目 `sheet-debug.ts`：默认常开的浮层——PWA standalone 注入不了 URL 参数，flag 通道不可靠；打手势事件链：down 热区/pending → take 接管 base → chk inline-vs-视觉一致性（不一致 = 动画压制实锤）→ up·PCANCEL 判定），用户复现一次即读出断在哪一层，再按层修复。辅助修复（不依赖根因）可同时交付：接管视觉续接（base = cancel 前后视觉顶差，inline 写 base+dy，消「从升起中段瞬跳到手指位」）。判定口诀仍有效：**手势 bug 先问「pending 到底建没建立」，再问「建了之后跟不跟手」——两问分属事件层与动画层**；但答案要从事件链数据来，不从推理来。**用户的测试操作不是变量**——把「手指落点不准」类推断当根因 = 质疑测试能力，绝对禁止。

**取证结果（2026-10-03，根因实锤并修复）**：用户真机日志「第一次下拉完美，后续全部 `down zone=content play=0 pend=NO`」——第一次成功 = 恰好赶上升起动画 450ms 窗口（`play=1` 宽热区分支）；后续被拒 = 动画播完（`play=0`）+ 手指自然落在内容区 → 走「播完后窄热区拒绝」分支。**人的「打开→看到→按下拖」反应必然超过 450ms = 必拒**——这才是「必然失败」的真根因，前两轮修复（摘类/升起期分档）都没碰这个分支所以全部无效。修复（`e1ae5a6`）= 播完后按内容可滚性分档（`hasScrollableContent`：不可滚整面可拖、可滚保窄热区）+ 上滑放弃手势 + pending 失联清理（§23）。教训补全：**埋点日志的字段要为「切分候选空间」设计**（zone/play/pend 三个字段恰好完成五层候选空间的切分）。

**来源**：commit `6aa7c27`/`bdce488`（两轮被否证修复）+ `1fcadbe`（视觉续接 + sheet-debug 通道）+ `e1ae5a6`（根因修复）；与 §14（拖拽绑定四轮调优）、§21（动画层机制）、§23（pending 失联）同链。

## 23. 手势 pending 的失联清理：未 capture 的 pending 必须在指针离开时放弃

**现象**：mobile-sheet 起手面扩到内容区后，探针 Part 1 按压测试后的「取消」点击必挂——sheet 被瞬间拖下 73px 再回弹，Playwright retry 56 次到超时；真人操作中同类残留会把「点击其它按钮时的前置移动」判成拖拽把 sheet 拖走。

**机制**：pending 阶段**未 `setPointerCapture`**（capture 推迟到越过起步阈值的接管时刻，以保住热区按钮的小位移 click 合成）——指针移出元素后 pointermove/pointerup 的 target 在元素外，React `onPointerMove/Up` 收不到，**pending 在 ref 里残留**。后续任何 move（哪怕来自完全无关的点击前置移动）都被判成「down 点 → 当前位置」的拖拽起点，以全程位移瞬间接管。此前 content 区从不建 pending，缺陷潜伏；起手面扩大后常态化暴露。

**标准做法**：**capture 前的 pending 手势，指针离开元素边界即放弃**（`onPointerLeave` 判 `phase === "pending"` 清回 idle）；dragging 期有 capture（leave 被抑制）不受影响。通用式：**手势状态机的每个非终态都必须有失活路径**——down 与 up/cancel 组不成对时（指针移出元素是最常见的失联），状态必须能自愈。

**pending 丢失窗口的结构性消除（2026-11-05 DiagFab 补全）**：小尺寸拖拽目标（44px 悬浮球类）**capture 推迟到「越过阈值的 move」会造死锁**——快速拖动第一步就跨出元素边界，未捕获阶段收不到界外 pointermove → **永远到不了接管阈值**（探针实抓：慢步进每步恰好留在元素内才偶发接管，快速拖必死；`onPointerLeave` 放弃反而把慢速拖也掐死在第一步出界）。**判定**：tap 判定若走 `pointerup` 的 phase 分支（不依赖 click 合成），`pointerdown` 就该立即 `setPointerCapture`——capture 后 leave 被 API 抑制，无残留窗口；若 tap 依赖元素 click 合成（小位移热区按钮），才保留「阈值时刻 capture + leave 放弃」组合（§23 原式）。两种模式按「tap 是否依赖 click」二选一，不可混用。

**来源**：commit `e1ae5a6`（起手面分档修复的伴生回归，探针 Part 1 实抓）；与 §14（绑定）、§22（取证纪律）同链。

## 24. 手势松手的速度继承：回弹用弹簧 rAF 积分，固定时长 ease-out 无速度信息必然假

**现象**：sheet 拖拽回弹无论松手速度（慢拖收回 vs 快甩未达 dismiss 阈值）都是同一条固定 `200ms ease-out`——「无论什么速度都一样的回弹，感觉很假」。

**机制**：CSS transition/animation **没有初速度通道**——`transition: transform 200ms ease-out` 从起点到终点的曲线形状与「手指此刻多快」无关；velocity handoff（松手动画必须以手指速度继续）只有 JS 驱动才做得到。参数：response 300ms 临界阻尼（k=(2π/T)²，c=2√k，单位制 px/ms），半隐式欧拉 rAF 积分，初速度 = 最新 pointermove 的瞬时速度。

**标准做法**：①**积分抽成导出纯函数**（`springStep`/`simulateSpringBack`），运行时 rAF 与单测共用同一份代码——**CDP 输入节流做不出高松手速度**（Playwright 4 步快甩只派发 2 个 pointermove，实测 v0=0.17px/ms；浏览器有输入合并），速度继承的数值验证（v0=1.2 → 峰值>x0+6 的下冲过冲）在单测，浏览器探针只断言「回弹发生且逐帧收敛、inline 清空」；②弹簧 rAF 句柄在**拖拽再接管/关闭/DOM 卸载**三处取消，防旧弹簧跟新手势或 exit 动画抢 transform；③起点读 computed transform 的 m42（presentation value）。

**来源**：commit `f1f99ed`（用户反馈「回弹很假」）；apple-design §5 velocity handoff；与 §22（取证纪律）、§23（pending 失联）同链。

**速度测量的另一半（`e7fb156`，apple-design §2 审查补正）**：velocity handoff 的「速度」必须是**窗口净速度**（从松手时刻回看 ~100ms：位移 ÷ 时间），不是最后一次 `pointermove` 的瞬时值——真实手指慢拖停停走走，停顿期没有 move 事件，旧瞬时速度会被当作松手速度注入弹簧 → sheet 先向下冲一截再回弹（用户「慢拖回弹好奇怪」的真相）。iOS `UIPanGestureRecognizer.velocity()` 同款语义：停顿自然计入分母（停住 300ms 松手 = 0 ÷ 300ms = 0）。判定的速度（dismiss 投影）与动画的速度（弹簧初速）必须共用同一值，否则「看起来该收起却弹回」或「弹回却带甩劲」。

## 25. motion `stop()` 的「最后一写」：已在 rAF 队列的回调仍执行一次，同步接管后必须同帧 rAF 矫正

**现象**：mobile-sheet enter 升起中被拖拽接管——moveDrag 接管分支顺序正确（读 frozenY → `stop()` → 写 inline = frozenY+dy），但下一帧 inline 被 motion 改写回自己的轨迹值（升起方向倒退 ~14px），探针 trail 逐帧实抓：接管写入 60.24 → 下一帧 46.47。

**机制**：motion（13.4.4 实测）的 `controls.stop()` **同步置停止标志、阻止后续帧注册，但阻止不了「stop 调用时已在 rAF 队列中的回调」**——该回调仍执行一次并写 inline。接管事件（pointermove 任务层）与 motion 的已排队 rAF 常落在同一帧：任务先跑（接管写入），帧内 motion 回调后跑（覆盖）。**不是 bug**，是 rAF 驱动动画库的固有时序面；CSS 时代 `cancel()` 语义（回未变换位置）与之根本不同。

**标准做法**：接管分支 stop 后**注册同帧 rAF 矫正写入**（重写 `translateY(base + visualDragY(最新 dy))`）——矫正回调注册序晚于 motion 已排队回调 → 同帧执行序在后 → **paint 前最后写入生效，同帧矫正零跳变**。执行条件 = phase 仍是 dragging 且无回弹/exit controls（松手/关闭的 transform 已归其它路径管，不抢）。**禁 Node 侧定时采样**的老规矩在此失效变体：探针 waitStillTop 的「1 帧静止」可能是慢速尾段误判（帧差 <0.5px ≠ 速度为 0），必须配**硬数值断言兜底**（visShift = 手指位移 ±0.5）——误判时基准偏移必偏出容差。

**来源**：弹层近瞬时档批（2026-10-04）调试实锤；与 §21（动画接管）、§22（取证纪律）、§24（速度继承）同链。

## 26. playwright 对 fixed+transform 弹层的 in-viewport 判定：动画期误判 + 弹层可随输入序列漂移

**现象**：右键菜单 menuitem `click()` 恒「element is outside of the viewport」重试循环至超时（153 次 retry）；`waitForTimeout`/`force: true` 都不能稳定修复，失败点还会在多条 menuitem 间漂移。

**机制**：Radix 弹层 = portal body + `position:fixed` + `transform` 定位（inline matrix）。playwright click 的 in-viewport 判定走 CDP quads（非 evaluate 的 getBoundingClientRect）——enter 动画（zoom spring）期间 quads 是动画中间态，判定不稳；且失败现场 dump 实锤弹层会**随自动化输入序列漂移出视口**（menuRect x=1869 vs 初位 x=1104，scroll 0,0，视口外 589px）——evaluate dump「几何健康」与 click「判视口外」可以同时为真（dump 在 scrollIntoView/输入序列之前）。基线 commit 同挂（非当批改动引入），机器时序决定从偶发变恒定。

**标准做法**：锚定弹层（menu/popover）内的菜单项点击，凡 click 反复「outside of the viewport」且 evaluate 几何证明健康 → 三步排除法：① 隔离环境复刻（自起同拓扑服务）分辨「产品缺陷 vs 测试语境」；② 失败现场 try/catch dump（scroll 位置 + 弹层 rect）分辨「弹层真漂移 vs 引擎误判」；③ 确认测试语境问题后菜单项 click 换 `dispatchEvent("click")`（跳过全部几何判定，语义等价 Radix menuitem 的 onSelect；force 仍会被 quads 判定卡住）。**勿再走**：固定 sleep 等动画（时序敏感，等了照样挂）；`force: true`（quads 判定仍在，弹层真漂移时同样抛错）。

**来源**：批 13 e2e batch-4 排障（2026-10-08，27/27 复绿）；`e2e/file-browser.spec.ts` 三处 dispatchEvent 注释。

## 27. 键盘 inset：visualViewport JS 是 iOS 唯一路径（单源观察器 + 两种消费形态）

**现象**（真机实测）：文件编辑态底部 `.aux` 工具条被软键盘挡住；键盘弹起后辅助条需随键盘切换样式（safe-area chin 避让不再需要）。

**机制**：iOS 键盘是 overlay——只缩 visual viewport、不动 layout viewport（WebKit 141832 intentional）。因此 `100vh/dvh`、`env()`、`interactive-widget` meta（WebKit 259770 未实现）、VirtualKeyboard API（230225 未实现）对键盘**全线失效**；`window.visualViewport` JS（iOS 13+）是唯一可靠路径。iOS 26 另有收起残留回归（`offsetTop` 不归零，26.1 已修复，JS gate 兜底）。Android Chrome 108+ 默认只缩 visual（`resizes-visual`），可用 meta 让 layout 跟缩。

**标准做法**：①监听单源 `web/src/lib/keyboard-inset.ts` 的 `observeKeyboardInset`（resize+scroll 双事件、rAF 同帧、`visible = vv.height < innerHeight` 关闭强制归零 gate、`pointer: coarse` guard、dispose cancel rAF），消费方各自写 CSS 变量；②消费形态二选一：**流内全高面板用 padding 缩链**（`pb-[var(--kb-offset,0px)]`——translateY 会把顶部推出视口），**浮动卡片用 translateY**（composer `--composer-keyboard-offset` 先例）；③辅助条样式联动用系数 `env(safe-area-inset-bottom) * (1 - var(--kb-active, 0))`，**`--kb-active` 勿作显隐消费**（iOS 26 键盘动画瞬态误判曾致工具栏不稳定，composer hook 已废弃过该用法）；④~~Android 治本 = viewport meta `interactive-widget=resizes-content`~~ **已回退（2026-11-26 Android pad 真机取证）**：外接键盘下 IME 随焦点进出 editable 仍**瞬时占位 ~59px（不可见）**，resizes-content 让 layout viewport/`100vh` 基线跟着缩 → 整页布局收窄、底部露白数秒（诊断通道实锤：cvh/ih/main 同步 805→746→805）。回退到默认 `resizes-visual`（layout viewport 恒定），Android 与 iOS 同走 JS 路径——keyboard-inset 的**焦点门闩恰好拦住瞬时占位**（`ae=body` 时 offset 强制 0），双路径收敛为单路径；勿再因「Android 让位」加回此 meta（`overlays-content` 同证伪，2026-11-30 真机：诊断 iw 字段确认 meta 已生效、vk API 在场，IME ghost 期 ih/cvh/vv/out 仍同步 805→746——**OS 窗口层就缩了，页面级 meta 全族管不住**；视口外残余 ~59px 只能被 Canvas 根背景染色处理——内容进不去，洋红探针法可证）；⑤**focus 目标自身的 padding 骤减会 layout shift 致 iOS ~50% 取消键盘触发**（composer `focus-within:pb-` 前车之鉴）——键盘联动样式避免作用于 focus 目标所在盒。验证边界：Chromium 对键盘 vv 行为结构性失明（同 §1 env 教训），探针只证接线（页内 defineProperty mock + dispatchEvent，`probe-keyboard-inset.mjs`），真实键盘行为必须真机。

**来源**：commit `215d390`（批 17）；证伪表与 iOS 26 回归调研 `docs/research/claude-ios-keyboard-viewport.md`；composer hook 与 `ClaudeSessionDetailRoute` 内注释（两处历史教训）；④回退 = 2026-11-26 layout-geometry-diag 真机取证（Android pad 外接键盘 IME 瞬时占位）；overlays-content 证伪与根背景染色 = `e9410bf0`（2026-11-30 洋红探针 + iw/vk 诊断字段）。

## 28. 滚动容器「全高 + 自身 padding-bottom 让位」的窗口死角（净区 < 内容 < 容器高 → 零滚量 + 尾行被浮层遮挡）

**现象**：移动 /files 进内容适中（~680px）的项目目录：列表最后 1-2 行被底部 nav/safe-area 遮住，且怎么滑都不动（手势位移有值、scrollTop 恒 0）；内容更多的项目能滚、Safari 视口矮 47px 同一目录能滚——「该页不能滚」呈项目选择性与浏览器形态选择性，极易误判为 iOS WebKit 滚动引擎 bug。

**机制**：滚动容器 `flex-1` 全高延伸到屏幕底（底缘 = 视口底）+ 自身 `padding-bottom` 让位 fixed 底部 nav——净内容区 = clientHeight − pb；而「要不要滚」的判定是「内容底缘 > clientHeight」（scrollHeight = max(内容底缘, clientHeight)，**容器自身的 padding-bottom 不叠加进内容底缘**）。内容高落入 (clientHeight−pb, clientHeight) 窗口时：溢出净区的尾行物理排进 nav 覆盖区（padding 不剪裁内容），但引擎判定无溢出 → 零滚动量——「引擎认为放得下、视觉上放不下」的死角。窗口宽度 = pb 值（104px），内容高恰好落内的项目即触发。

**标准做法**：底部 fixed 浮层（nav/composer）的避让**不要用「容器全高 + 自身 padding」模式**——滚动链在浮层上缘截断（滚动链某父层吃 `pb-[var(--shell-mobile-bottom-nav-space,0px)]`，容器底 = nav 顶）：任何超量内容都是真溢出、滚到底尾行完整可见，窗口死角结构性消失。滚动容器自身的 pb 只作内容尾部小余量（pb-3）。存量同款模式候选：mobile-projects-home:198 / mobile-plugins-*（L1 三页同壳），触发条件同为窗口命中，待统一治理批次推广。

**来源**：v1.6 真机取证（2026-10-10）——取证浮层四轮迭代（v1 选最大容器 → v2 全列容器 → v3 全文档扫描+pointer 对照+localStorage 持久化 → v4 容器/nav 几何）+ 用户截图几何定案；修复 `d067ba8`、通道摘除 `9e073cb`。§22 证据纪律的成功实例：Chromium 全健康的「iOS 专属 bug」实为布局死角，真机第一手数据（pb=104px 生效）一步否证「让位失效」假设。

## 29. 手势探针两坑：CDP 合成 touch 不可靠（用真实鼠标+滚轮）与「预置假设漂移」假挂

**现象**：①sheet 手势探针（M22：下滑是否被浮层拖走）首版用 CDP `dispatchTouchEvent` 派发 touch 序列，断言全挂——插桩证明事件逐帧送达（pointermove ptr=touch 到位），但 touchstart hit-test 命中行内手柄、原生滚动不触发、列表在顶部时下滑也不被手势接管。②probe-mobile-motion 1b7「慢拖过阈值收起」恒挂——拖拽跟踪完好（inline 逐帧到位、回弹逻辑对），却总差一点收不回去。

**机制**：①CDP 合成 touch 与真实触控在浏览器内部 hit-test / 滚动引擎路径上不一致（本环境实证：合成 touchstart 的命中与原生滚动行为均异常），**不能作为手势端到端断言的输入**；而 `page.mouse` 走 `Input.dispatchMouseEvent` 真实管线，pointer 序列（down→move×N→up）与滚轮（wheel）行为与真指针一致。②1b7 的拖距 70px 是编写时刻按「sheet h≈214 → 阈值 = max(64, 214×25%) = 64」的**预置假设**取的；菜单加长后 sheet h=390 → 阈值变 97.5 > 70 → 拖距永远够不到判定阈值 → 恒回弹。断言没变、产品没坏，是**环境几何漂移把预置数值变成了过期假设**（与 §10 同族：探针也是软件，会过期）。

**标准做法**：①**手势类断言的输入一律 `page.mouse`**（move→down→6 步拖每步 ~40ms 逐帧采 inline→up），滚动断言用 `page.mouse.wheel`；wheel 一步可滚很远，断言带别卡「部分滚动」（如「滚回量 < 起始值」而非「落在区间内」）。起手点要落在目标元素上：button 行从 padding 条起（`r.left+6`），别按内容估中心。②**探针里的拖距/阈值/尺寸类数值不得取自编写时刻的几何**，按运行时实测自适应（如拖距 = `max(90, sheetH×0.4)`）——UI 内容增删是常态，几何必然漂移；写死数值的探针是定时炸弹。排查假挂先问「断言的预置假设还成立吗」（`git stash` 基线对照分辨当批引入 vs 既有过期）。

**来源**：2026-10-11 sheet 下滑分档批（`canScrollBack`）M22 探针 + probe-mobile-motion 1b7 排障；redesign-v2.md sheet 手势链段。

## 30. grid item 条件渲染 + auto-placement：唯一 item 塌进 0px 轨道（显式 col-start 钉位）

**现象**：三栏 grid（`grid-cols-[250px_minmax(0,1fr)_0px]`）左栏、右栏都收起（两侧 aside 条件渲染移除）后，**中栏整个消失**——中栏内 `left-0` 的唤出钮 hit-test 全哑（`elementsFromPoint` 栈里无按钮、无 section，栈首是 grid 自身背景）；收在另一侧的 `right-0` 唤出钮 `getBoundingClientRect` 报 **x=-24**（右缘落在 x=0）。

**机制**：**CSS Grid auto-placement 按 item 出现顺序填充轨道，条件渲染移除 item 后剩余 item 自动重排进靠前轨道**——三 item 齐时 [aside, section, aside] 恰好各归各位（auto-placement 与显式布局同结果，**掩盖了依赖**）；双收态只剩 section 一个 item，被塞进第 1 轨（side-col `0px`）→ section 宽 0 + `overflow-hidden` 裁掉 paint（`getBoundingClientRect` 照报塌缩几何）。`left-0` 按钮恰在 x=0「看起来贴左缘」，位置断言全被这个塌缩巧合骗过；`right-0` 按钮 x=-24 露馅。历史场景左栏恒驻 → items 恒 ≥2 → 从未踩中。

**标准做法**：①**grid item 会被条件渲染增删时，槽位必须显式钉位**（`lg:col-start-1/2/3`），不依赖 auto-placement 顺序——「谁在场谁入座」，出现/消失不重排他者；②断言布局用**容器量度**（section 宽 == 视口宽）而非按钮位置（按钮贴缘不能区分「真贴缘」与「容器塌缩后随迁」）；③诊断口诀：`right-0` 元素 rect 右缘出现在错位处 + `elementsFromPoint` 栈首是容器自身 → 先查该元素的实际 containing block（宽 0 的定位父级），再查父级为何塌。

**来源**：2026-10-13 桌面三栏批（左栏折叠）探针实锤（右栏唤出钮 x=-24 对照 + 命中栈无 section）；与 frontend-notes §3「结构关系是 state」同族——渲染结构（几个 item 在场）变化会改变布局语义，槽位契约要显式化。

## 31. 伪元素扩热区会被祖先 `overflow` 裁剪：命中区必须按「未被裁的实际量度」验收

**现象**（2026-10-13 可点性批实测）：RailButton（栏收起后贴中栏边缘的唤出钮）声明「`touch:after:-inset-x-2` 左右各 +8px → 40px 热区」，真机 iPad 上用户「点很多次都没反应，只有中间一小块能点响」；实测该伪元素被 section/grid/main 三层 `overflow:hidden` 裁掉**外侧**一半——声明 40px、实际 32px。同批折叠钮更甚：裸文字字形当钮（「‹」4.67×19.59px、「»」7.8×19.59px）。

**机制**：`overflow:hidden` 祖先**既裁绘制也裁命中测试**——被裁区域的伪元素（乃至元素自身）对 `elementFromPoint`/点击不可见。伪元素扩热区在「按钮贴容器边缘」场景必然裁掉向外的半边；且 Tailwind 声明的是意图（-inset-x-2），不是实际命中量度。另有叠加因素：`hover:text-on-surface` 与常态 `text-on-surface-soft` 在浅色主题下同物化 `var(--ink-1)` = hover 反馈空操作，「看得见但点了像没点」。

**标准做法**：①**命中区 ⊇ 视觉**：要么把真实盒做到目标尺寸（本批定案 22×56 实底小舌——初拍 44×56 命中=视觉后经真机复核「宽度太离谱，至少剪一半」；44px 是 HIG 档但宽度以用户真机复核为准），要么扩区只朝**内侧**（内容侧）——贴容器边缘时外侧必被裁；②验收断言用 `elementFromPoint` 采样**实际命中**（四边中点全命中自身 + 框外若干 px 不命中），不能只读 `getBoundingClientRect`（rect 证的是盒、不是可点区）；③icon 按钮（如 `.clps`）用「容器式热区」：button 尺寸走 utilities（`h-5 w-5`）+ 内嵌小图标（消费方 CSS 定尺寸，§15⑤），裸文字字形（无 padding 的 span/button）可点区=字形宽，是伪钮；④hover 反馈以 computed 实测为准，与常态同物化即视为无反馈（换 `hover:bg-on-surface/5`）。

**来源**：commit 桌面三栏可点性批（RailButton 22×56 + `.clps` 图标化 20×20 热区）；与 §7（点击区口径 touch variant）、§30（auto-placement 塌缩同样靠命中栈实锤）同族。

## 32. xterm 6 滚动条真身是内置 vscode 浮层滚动条：`.xterm-viewport` 不是滚动发生地

**现象**（2026-10-14 真机反馈「terminal 很容易出现上下滚动条，折叠 composer 使屏幕变化后不出现」）：终端输出区出现纵向滚动条；初步归因到 composer 输入框的 sub-pixel 行高（前批）被诊断实证**否定**。诊断探针量 `.xterm-viewport` 滚动量恒 0、`.xterm-rows`/`.xterm-scroll-area` 均不存在——按旧版 xterm DOM 找滚动机制全部扑空。

**机制**：xterm 6 重构了滚动——DOM 是 `.xterm > .xterm-viewport（遗留层，内部空）+ .xterm-scrollable-element（vscode ScrollableElement 移植，真实滚动发生地）+ canvas`；滚动条 = **内置浮层 `.scrollbar.vertical > .slider`**（有滚动量时浮现，slider 背景色由 xterm **运行时注入 `<style>`**（theme scrollbarSliderBackground），非 xterm.css 静态规则）。`.xterm-viewport` 的 `overflow-y: scroll` 只是遗留（overlay 滚动条环境不可见）。「折叠 composer 后消失」= 区域变高 → customFit rows 变多 → 消化少量 scrollback 溢出 → 滚动量归 0（数值巧合不稳定，scrollback 多时仍会出）。

**标准做法**：①**量对元素**——xterm 6 滚动几何量 `.xterm-scrollable-element`（clientHeight/scrollHeight），别量 `.xterm-viewport`（恒等于容器）；②隐藏指示器 = `.xterm .xterm-scrollable-element > .scrollbar { display: none }`（与注入 style 的 slider background 是**不同属性，无源序竞争**——注入 style 永远在文档最后，同属性 CSS 对抗必输）+ `.xterm-viewport` `scrollbar-width: none` / `::-webkit-scrollbar` none（Linux/Win 经典滚动条环境兜底）；③内部滚动机制不动（overflow-y 保持，非 mouse-mode 滚轮兜底仍在）。本项目语义：滚轮/触摸全走 tmux copy-mode（§6），本地 buffer 滚动条纯视觉噪音。守卫：probe-v15-batch7-skeleton P1-12b（computed display/scrollbar-width）。

**来源**：2026-10-14 终端滚动条批（v2-primitives 终端段 + `_diag-xterm-scrollbar.mjs` 一次性诊断：se roll=128px / slider 14×89 → 修复后 rect=0×0）；与 §6（tmux copy-mode 滚动语义）同链。

## 33. Radix 浮层关闭回焦 × WebKit `:focus-visible`：关闭后 trigger 出浏览器默认蓝环

**现象**（2026-10-14 真机反馈）：移动工作台 ▾ 切换浮层关闭后，标题行出现**整行蓝色选中框**，点空白才消失；Chromium 桌面/探针无此现象。同机制面：⋯ sheet 关闭后 ⋯ 按钮同款（环小未报）。

**机制**：三层叠加——① Radix 关闭默认 `onCloseAutoFocus` 程序化 focus 回 trigger（键盘 a11y 默认：关菜单后焦点不丢）；② WebKit 对「tap 后的脚本 focus」仍判 `:focus-visible`（Chromium 按最后输入 modality 判定，pointer tap 后脚本 focus 不匹配）→ 浏览器默认 focus ring（iOS 系统蓝）显示；③ trigger 是 `h-full w-full` 整行裸 button（无 outline 处理）→ 环包整行。「点空白消失」= 焦点移走环即消失，与机制吻合。项目 CSS 6 处 focus 规则均不覆盖 trigger → 排除项目样式来源。

**标准做法**：浮层组件（DropdownMenuContent / Dialog Content）加 `onCloseAutoFocus={(e) => e.preventDefault()}`——无聚焦元素即无环，**结构性免疫引擎分歧**（同 §7/§32 家族：WebKit 视觉 Chromium 复现不了，探针断 `document.activeElement` 证接线，视觉交真机）。本项目落点：InstanceSwitchMenu + **MobileSheet 基座**（全移动 sheet 统一，含 ActionMenu 移动形态/⋯/AddMenu）；桌面 Dialog/DropdownMenu **不拦**（键盘焦点返还是正确 a11y 行为，Chromium 无环）。**勿用 CSS `outline-none` 压制**——症状端修复且扑灭键盘焦点指示。取舍 = 关闭后焦点落 body：触屏无键盘焦点诉求零感知；该默认在桌面键盘场景才有价值。

**来源**：2026-10-14 浮层关闭回焦批（mobile-project-header.tsx + mobile-sheet.tsx + probe-sheet-focus-policy.mjs A/B 关闭断言）；「点空白消失」用户观察佐证链。

## 34. CSS 变体类名撞裸原型类：`.dot.done` 被 03c 完成横幅 `.done{display:flex}` 拉成椭圆

**现象**（2026-10-15 真机）：移动项目页 done 状态圆点是 26×22 大椭圆；探针 14 断言全绿（只断 class 字符串 + computed 背景色）假绿放行。

**机制**：CSS 类名全局作用域。新加 `.dot` 原语变体取短语义词（`done`）时，与 v2-primitives.css 里**既有裸原型类**（03c 完成横幅 `.done{display:flex;padding;border;border-radius:12px}`）撞名——两条规则同落在 dot span 上，横幅盒模型覆盖 7px 圆点几何。JSX 侧 `className` 字符串断言与 computed 背景色断言都对**盒模型污染**完全盲（背景色恰与横幅 tint-green 语义接近还互相印证）。

**标准做法**：①**新增 CSS 变体类名落盘前先查撞名**：`rg "^\s*\.NAME\s*\{|[^-\w]\.NAME[ ,{:.]"` 扫 v2-primitives.css + components.css（含裸类、`.x .NAME` 后代选择器），无命中才用；②**几何断言是 class 断言的必备补集**——凡新增/改名字体类/圆点类/徽章类，探针必须量 `getBoundingClientRect`（7×7 正圆这类硬数值），只断 className 与背景色会放过盒模型污染；③**命名冲突改消费面小的那一方**（无论新旧）：首版改新变体名（`done→finished`）被用户否决——状态名（OSC 7501）是协议层单源，CSS 变体跟随它才命名统一，「done 成最奇怪的那个」是大忌；改存量方（横幅 `.done→.complete`，全仓仅 1 个消费点）才是正解，判定依据 = `rg` 数清两方消费点再裁决。

**来源**：commit `443118f`（`.dot.finished` 改名 + 探针 2b 几何断言）；`scripts/_diag-dot-geometry.mjs` 一次性诊断实锤（done 26×22/flex、working 7×7/block）。

## 35. dev preview 的 SPA fallback 会把 404 HTML 毒化进 SW precache（坏 asset 链接必须真 404）

**现象**（2026-11-07 发版窗口真机）：用户端 PWA 完全打不开，`'text/html' is not a valid JavaScript MIME type`，懒加载 chunk 恒白屏，只能重装 PWA 恢复。

**机制**：毒化链四环——① `vite preview`（`appType:"spa"`）对**一切** 404（含含扩展名的 asset 链接）SPA fallback 成 `index.html`（200 text/html）；② 用户设备上的旧 SW precache 持旧 hash 懒 chunk 引用，dist 重建清掉旧 hash → 动态 import 404 → 拿到 fallback HTML；③ **workbox `precacheAndRoute` install 逐条 fetch 时对 200 一律缓存、不校验 content-type** → HTML 毒化进 precache，此后新 SW 接管 → MIME 死锁；④ 唯一出路重装（清缓存）。生产形态 `api/src/static-web.ts` 早已做对（末段含扩展名 → 404 不 fallback），病只在 dev preview 形态。

**标准做法**：① preview 中间件语义对齐 static-web：末段含扩展名且 dist 无此文件 → 真 404（`web/vite.config.ts` `previewBadAsset404` 挂 `configurePreviewServer`，先于 vite 内部中间件；`/api`、`/p/` 代理前缀放行；`relative` 判越界防 traversal）——**404 后 install 失败 → 旧 SW 保持 → dist 稳定后刷新自愈**，这是自愈语义的关键；② 验证矩阵：坏 asset 404 空 body / 真 asset 200 正确 content-type / SPA 路由 200 text/html / 代理前缀穿透；③ **Playwright 结构性盲区**：每次全新 context（无持久 SW、无旧 precache），测不出「发版窗口 + 旧 SW 客户端」路径——该路径只能靠语义对齐生产（static-web 先例）防御，不能靠探针兜底；④ 重装 PWA 后的冷启动黑屏变长是 install 后遗症（3.4MB precache 走 tunnel 从零下载，install 未完成期间页面无 SW 控制、全资源走网络），install 完成后恢复——用户实证（2026-11-08）：重装后连续几次冷启动恒 ~5 秒黑屏（≈首帧依赖 ~1.2MB 走网络的耗时），之后自愈恢复正常，非代码回归。

**来源**：commit `476d7a0`（previewBadAsset404）；用户重装实证；api/src/static-web.ts L44/L124-126 参照。

## 36. iOS 26 浮动 tab bar 的底距是固定值，不是「safe-area + 间隙」（浮动层不叠加 env）

**现象**：移动端底部浮动玻璃胶囊（glisse TabBar）真机位置比 iOS 原生 App 的浮动 tab bar 高约半个胶囊；用户明确对比锚点是苹果原生 app。

**机制**：原实现 = `absolute bottom-0` + `pb = calc(8px + env(safe-area-inset-bottom))`，真机 env≈34 → **42px**，即「整段 safe-area 垫在胶囊下再加 8px」。iOS 26 浮动 tab bar 的规则是**浮动层距屏幕物理底固定 ≈21pt、不参与 safe-area 布局**——home indicator 本身只占 ~13pt，落在胶囊下方留白内；只要底距 > 13pt 就不可能压到指示条，再叠加 `env()` 就是**双重避让**（与 §1「同一方向 dvh/env 二选一」同源）。两个独立复刻印证：FabBar（faithful recreation）`.padding(.bottom, 21)` + `.ignoresSafeArea(.container, edges: .bottom)`；codefronts CSS 复刻 `bottom: 22px`（Apple HIG 只写「floats above content」，不公开数值）。

**标准做法**：① 浮动层底距用固定 token `space.floatingBottomInset = 21px`（tokens.json）→ `--shell-floating-bottom-inset`（index.css `:root`），**不叠加 env**；② 需要落在 nav 之上的元素（composer / 输入抽屉）用 `max(固定底距, calc(var(--shell-mobile-bottom-nav-space,0px) + 间隙))`——nav 测高已含其自身底距，不要再加 env 抵消项（旧 `--composer-gap` 公式因此退役）；③ 贴底通栏 / 全屏层 / 内容尾部留白（`max(env, 0.75rem)`）仍必须用 `env()`，不在本条范围；④ 无 safe-area 设备（iPhone SE / 横屏 / Android）env=0 时固定 21px 仍成立——原生在这些形态同样是固定边距，不会贴到 0。

**来源**：2026-12-01 真机反馈（用户对比苹果原生，多轮纠偏后要求查规范）；redesign-v2 §6.21；FabBar / codefronts；`scripts/probe-v2-m11-mobile-nav.mjs`（胶囊底距 21px + composer 21px 断言）。

## 37. tailwind-merge 不识别 `@theme` 自定义字号：`cn()` 会静默丢掉 `text-title/text-large-title`

**现象**（2026-12-01 顶部导航批次探针实抓）：`LargeTitleHeading` 用 `cn("text-large-title … text-ink-title")` 渲染出的 h1 className 里**没有 `text-large-title`**，大标题退化成继承字号（探针断言 class 在场失败）；`cn("text-subhead font-semibold text-primary")` 同样丢 `text-subhead`。

**机制**：`tailwind-merge` 只认识内建字号表（xs/sm/base/…），`@theme` 里自定义的 `--text-title` / `--text-large-title` 等不在表内，`text-{未知值}` 被归入 **text-color 组**；与随后的真实文字色（`text-ink-*` / `text-primary`）同组冲突 → 后者胜、字号类被丢。纯字符串拼接（不经过 cn）不受影响，所以问题只在「字号 + 颜色同时经 cn」的组件上静默潜伏。

**标准做法**：`web/src/lib/utils.ts` 用 `extendTailwindMerge({ extend: { classGroups: { "font-size": [{ text: ["large-title","title","body","callout","subhead","footnote","caption","micro","chip"] }] } } })` 注册全部自定义字号到 font-size 组；`utils.test.ts` 回归断言「字号与颜色共存 + 同组覆盖语义不变」。**新增 `--text-*` token 时同步加进该白名单**。判定：className 传了字号但 computed fontSize 是继承值 → 先查该调用是否走 `cn()`。

**来源**：commit `94294da0`；探针 `probe-mobile-nav-header.mjs` 实抓（h1 className 缺类）；与 §11/§20/§34 同族「封装/合并层悄悄吞掉调用方意图」。

## 38. glisse 样式表无 layer:覆盖其几何必须 unlayered(@layer 内规则永远输)

**现象**:想用 CSS 把 glisse `SearchField` 校到 Apple 度量(36/r10/17),把 `.lg-input.app-search { --lg-control-size: 36px }` 写进 `v2-primitives.css` 的 `@layer components`——完全无效,高度仍是 glisse 默认 40。

**机制**:glisse 样式表(`import "glisse"` 自动注入,**无 layer**),而项目组件样式主体在 `@layer components`。CSS 规范:**layered 规则永远输给 unlayered,无论 specificity**——哪怕写 `.lg-input.app-search[data-foo]` 三重选择器,只要在 layer 里就赢不了 glisse 的裸 `.lg-input`。

**标准做法**:覆盖 glisse 几何的规则放 **unlayered 区**(index.css 顶部 token 区附近,`.lg-input.app-search` 现例);且**只声明与 glisse 冲突的属性**(尺寸变量 `--lg-control-size/pad/font` / `border-radius` / `max-width`),不声明 width/flex/margin——unlayered 会赢过 utilities,声明即吞掉调用方的布局类;唯一 width 例外 = 显式 `width:auto` 覆写 glisse 自带 `width:100%`(它不减 margin,与调用方 margin 并存即溢出)。glisse `Input` 尺寸派生链:高 = `--lg-control-size`、圆角 = size/2、字体在 input 上 = `--lg-control-font`;`size` prop 生成 `[data-size]`(0,2,0)——与 `.lg-input.app-search`(0,2,0)同特异性、源序在先,compact 场景需显式写 `[data-size="sm"]` 覆盖(现例)。

**glisse 固定几何速查(可替换性判定,读 `web/node_modules/glisse/dist` 源码)**:1 `.lg-switch` 元素 160×67 × scale → 实为 62×26,长宽比 2.52(Apple 1.65)、thumb 行程 JS/CSS 常量——**任何主题化都到不了 Apple 51×31,开关保留自绘**;2 `.lg-segmented` 每段宽 = `--lg-tab-width` 固定、thumb 位移 = 宽×index、`role=radiogroup`——**不支持满宽等分、不支持段内子按钮**,只适合固定宽度少段场景(消费方要满宽等分仍走自绘 `.segc`);3 `.lg-input`(SearchField)全几何由 `--lg-control-*` 派生 + `max-width:360px`——**可主题化**,但覆写必须 unlayered。控件度量本体见 spec §7.7 / redesign-v2 §6.24。

**来源**:2026-12-02 控件度量批(redesign-v2 §6.24);index.css `.lg-input.app-search` unlayered 区为现例;与 §11/§20 同族「层叠/封装层悄悄吞掉意图」。

## 39. glisse ScrollEdges 在 WebKit 把 SVG filter 挂滚动容器祖先：触摸惯性滚动被吞

**现象**(2026-12-02 真机):换 glisse `ScrollArea` 后,有 MobileNavBar 的 L1 页(PWA standalone/Safari)滚动**完全无惯性**(rubber-band/动量消失,像安卓原生非弹性滚动);Chromium 桌面/探针完全无感。

**机制**:glisse `ScrollEdges`(styles.js)按 `boxUnits()`(UA 判定,与 `IS_WEBKIT` 同式)分流——WebKit 走 `within` 模式:把整片 SVG progressive-blur `filter`(软边效果)挂在**滚动容器的祖先**上(`around.style.filter = url(#…)`);WebKit 里 filter 祖先会创建新的合成层上下文并**吞掉后代触摸滚动的原生惯性**(Chromium 的 filter 祖先不受此影响)。`.lg-scroll-view` 本身是原生 `overflow:auto`,scroller(自绘滚动条)不是问题——**问题只在 WebKit 的 filter-祖先**。

**标准做法**:组件层按 UA 分支(Webkit 回退原生)——`IS_WEBKIT`(UA 正则,与 glisse 同式)时渲染裸 `div.overflow-y-auto`(穿透 `bleed` 负边距 + `pt` 栏深手动补齐,替代 glisse 的 `bar`+`.lg-scroll-view` padding),Chromium 才走 `ScrollArea`;栏下过渡由导航行玻璃材质本体承担(iOS 标准形态,无软边但原生惯性完整)。**代价**:WebKit 无 progressive-blur 软边(玻璃材质下缘硬边被 iOS 导航栏惯例掩盖,可接受);**探针法**:A/B UA 断言——改 `navigator.userAgent` 前后断 DOM 结构分支(Chromium → `.lg-scroll` 在场;WebKit UA → 原生容器 + `overflow-y: auto`),不需要真 WebKit 引擎。

**来源**:2026-12-02 真机反馈①惯性滚动批(`mobile-nav-bar.tsx` `MobileNavScrollArea` IS_WEBKIT 回退);与 §38 同族「glisse 基础设施改变环境」(§3 家族)。

## 40. iOS 26 字阶 / 层次：HIG 固定行高 + tracking，桌面档必须显式双写（@theme inline 内联值）

**现象**：段标题（页面二级）只有 13px 全大写，全站被 12–15px 主导；同一「段标题」在项目页 / 插件页 / 设置页三套实现三种视觉；标题到列表 14px、上一内容到标题 32px（头重脚轻）。用户判词：「token 化没有符合苹果设计规范」。

**机制**：`tokens.typography` 缺 HIG 的 Title 1/2/3（28/22/20），档位间没有「页面二级」角色；所有档位行高统一 1.4 而非 HIG 固定 leading（41/34/28/25/22/22/21/20/18/16/13）；iOS 26 已把 list title 改为 **sentence case + 更大字号**。另：`@theme inline` 会把 token 值**内联**进 utility（编译产物 `font-size:1.0625rem` 而非 `var(--text-body)`），所以不能靠 `@media (min-width:1024px){:root{--text-body:13px}}` 全局切换桌面档。

**标准做法**：① 字阶 11 档 + 每档 HIG 固定行高 + tracking（15px −0.016em / 17px −0.024em / 20px −0.023em / 22px −0.012em）；② 标题角色二分——**SectionTitle** 20/600 sentence case（页面级二级，共享组件单源）vs **GroupLabel** 13/400 ink-2（卡内小标题），都不用全大写；③ 段节奏 token：标题上 24 / 标题→首行 8 / 段间 24；④ **桌面紧凑档显式双写** `text-body sm:text-body-compact`（`sm`=1024px），桌面专属面直接 `text-*-compact`，禁止 media query 改 `--text-*`；⑤ 新字号 token 必须同步注册进 `utils.ts` 的 `extendTailwindMerge` font-size 组（§37）。

**来源**：2026-12-02 真机反馈④；`docs/design/redesign-v2.md` §6.27；`docs/design/design_spec.md` §7.1；designfornative「iOS 26 list titles → sentence case + increased size」。

## 41. 圆角：数字档重映射是最小风险的全站迁移（+ corner-shape 支持矩阵）

**现象**：圆角被反复要求「更圆、符合苹果」，但每次只改了几个散点，用户感知「毫无变化」；实测 `v2-primitives.css` 109 处 `border-radius` 15 种值约 26% 离档，TSX ~379 处 raw `rounded-*`，同一语义跨档（卡片 16 vs 12、按钮 999 vs 13、菜单 14 vs 弹窗 16）。

**机制**：圆角档在 `@theme inline` 里以 `--radius-*` 暴露，Tailwind 生成 `border-radius` 时取该变量值——**改 token 值 = 全站同档 utility 同时变化**，无需逐点改调用方；而逐点改写 265 处 TSX 才是回归风险最大、又最容易漏的路径。`corner-shape: superellipse()`（连续圆角 / squircle）目前仅 Chromium 139+，Safari / iOS 26 不支持。

**标准做法**：① 先**重映射数字档**（sm/md/lg/xl/2xl → thumb/segmented/input/card/sheet 的新值，2026-12 起 = 10/12/14/20/28），全站立即生效；② 新代码按角色用语义类 `rounded-card/-input/-menu/-sheet/-segmented/-thumb/-pill`（twMerge rounded 组注册）；③ 同心规则：内层 = 外层 − 内边距（卡片 20 内输入 14、弹层 28 内卡片 20）；④ 连续圆角只做 `@supports (corner-shape: superellipse(2))` 渐进增强，Safari 靠更圆的值档承担观感，不引 JS squircle；⑤ glisse 浮层自带半径在 unlayered 区覆写其 `--lg-*-radius`（§38 层叠规则）；⑥ **数字档 `rounded-lg` 已全仓收口**（2026-12-15，14 档 → `rounded-input`、圆形/胶囊 → `rounded-pill`），`scripts/ar-verify-tokens.mjs` strict 规则守护（**含方向写法** `rounded-t-lg` 等——裸写不是它的子串，正则要带方位段；方向语义类还须在 `lib/utils.ts` twMerge 方向组注册，否则 `cn()` 合并不互斥），别再写回数字档。

**来源**：2026-12-02 真机反馈④；`docs/design/tokens.json` radius；`docs/design/design_spec.md` §7.8；MDN / caniuse `corner-shape`（2026-12）。

## 42. 搜索框材质 = 平铺填充，不是 Liquid Glass（glisse `--lg-field-*` 覆写清单）

**现象**：搜索框几何已对（36 高 / r10 / input 17），但真机看上去「和苹果的不一样」——发虚、有磨砂轮廓与描边，而 Apple 的搜索框是一块安静的实色圆角矩形。

**机制**：glisse `SearchField` 的 `.lg-input` 默认吃 Liquid Glass 材质——`--lg-field-glass`（半透明）、`--lg-field-saturate`（1.95）、`--lg-field-gain`、`--lg-field-shine`（rim 背景图）、`.lg-glass` 的 inset 高光 + 0.5px 描边 + 投影，再加 `backdrop-filter: blur(3px)`。玻璃在实底页面上没有可折射的内容，只剩「灰雾 + 边框」= 与 Apple 平铺填充明显不同。更深一层：`.lg-input.lg-glass[data-rim]` 的 box-shadow 规则 specificity 0,3,0，且 glisse 样式表 unlayered（§38）。

**标准做法**：几何不动，只把材质拉平——在 index.css unlayered 区给 `.lg-input.app-search` 设 `--lg-field-glass` / `--lg-field-glass-active: var(--fill-search)`、`--lg-field-saturate/gain: 1`、`--lg-field-shine: 0`、`--lg-field-outline/-shade/-inner` 与 `--lg-drop` 透明、`background-image: none`、`-webkit-backdrop-filter/backdrop-filter: none`；再以同层更高 specificity 的 `.lg-input.app-search.lg-glass[data-rim] { box-shadow: none }` 压掉 0,3,0 那条。**判定**：搜索框「看起来不像苹果」但几何断言全过 → 先量 computed 的 `background-color / backdrop-filter / box-shadow`，不要改尺寸。深色下平铺填充（#1c1c1e）与背景反差小是原生形态，不加回阴影。

**来源**：2026-12-03 真机反馈「为什么搜索框看起来和苹果的不一样」；`docs/design/redesign-v2.md` §6.28；token `--fill-search`（浅 #e9e9eb / 深 #1c1c1e）。

## 43. 同构组件必须按面分档：page / panel / compact（尺寸也有层次）

**现象**：桌面工作台侧栏「整体偏小」；L1「文件」页因复用同构组件，根层是 17px 大行、进入子目录却掉成 13px 小行，同屏两种密度——用户判词「层次不对劲」。

**机制**：字阶有档，组件尺寸却没有档——没有「面（surface）→ 行高 / 字号 / 图标 / 字段高」的映射，各组件各写各的。而同构（一套组件多端复用）会把某个面的尺寸带到另一个面：L1 根层是页面档，子目录行却沿用了桌面面板的 13/36。HIG `sidebars.md` 明确 sidebar 的行高、文字与字形随其整体尺寸档变化，即尺寸本就该跟面走。

**标准做法**：① tokens `size` 组三档——page（行 ≥44 / 17 / 13 / 图标 22 / 字段 36）、panel（36 / 15 / 12 / 20 / 32）、compact（31 / 13 / 11 / 17 / 28）；② **按面的角色选档，不按设备**：根容器挂 `data-density="page"`（L1 全屏页、手机全屏面、桌面 `/files` 主页面），桌面侧栏 / 面板默认 panel，检视器 `[data-desktop-inspector]` 保持 compact；③ **同一屏禁止跨档混排**——根层、子目录、散文件必须同档，否则同构组件会把层次撕裂；④ 档内保留二级（侧栏 15 主文本 / 13 实例行 / 12 live / 13 组头），层次不等于全部拉大；⑤ 档位值进 token，真机觉得大只改一处（`size.panel.label` / `size.page.label`），不改页面结构。

**来源**：2026-12-03 真机反馈②③；`docs/design/tokens.json` `size`；`docs/design/design_spec.md` §7.9；`docs/design/redesign-v2.md` §6.28；HIG `sidebars.md`。

## 44. token 覆盖不到三方控件变量时，字面量必须回到 token 层（否则 token 调整不传导）

**现象**：搜索框圆角是 `radius` 档调整的「目标用户」，token 全站重映射（10→14）后它仍停在 10px；用户追问「为什么 token 化了还会漏」。同类存量：`index.css` 2 处、`v2-primitives.css` 94 处 `border-radius: Npx` 字面量。

**机制**：token 只有两条物化路径——`@theme inline` 生成的 `rounded-*` utility，与 `var(--radius-*)` 变量；**直接写字面量的地方两条都不经过**。本项目高发点在 glisse 覆写块：三方样式表 unlayered、必须用 unlayered 区高 specificity 覆盖（§38），而那里的规则天然是手写 CSS，最容易顺手写 `border-radius: 10px`。机检（`ar-verify-tokens.mjs`）当时只查散落 HEX 与裸色阶，**px 字面量不在检查面** → 静默漏网，用户观感先发现。

**标准做法**：① 所有几何值落 `var(--radius-*)` / `var(--size-*)` / `var(--setting-icon-tile)` 等 token 变量，即使当前值写死也先建变量（变量是未来调整的唯一抓手）；② 机检补规则：`border-radius:\s*\d+px` 与 `rounded-\[\d+px\]` 判违例（token 声明区白名单除外），先 report-only 再收紧为硬闸；③ **判据**：改 token 后逐一实测「目标消费点」的 computed 值——token 变了而目标点没变，就是某处字面量/别名绕过了 token；④ 三方组件几何（glisse `--lg-control-*` 派生链）优先覆写其变量，变量不存在（如圆角由 size/2 派生）才写变量化的兜底属性。

**来源**：2026-12-03 真机反馈⑥之①（搜索圆角 10 未随 token 重映射）+ 用户追问「token 化了不应该遗漏」；redesign-v2 §6.29；与 §38（unlayered 覆盖）、§42（glisse 材质变量覆写清单）同族。

## 45. glisse 浮层是原生 `<dialog>`：没有 `role` 属性，且关闭后元素常驻（探针定位必须按类名 + `[open]`）

**现象**：桌面 confirm/prompt/rename 迁 glisse `Dialog` 后，`page.locator('[role="dialog"]')` 5s 超时；同一批探针里 `overlayCount() === 0`（断「无浮层」）反而恒假——刚关掉的对话框被判成还在。

**机制**：glisse `Dialog` 渲染的是**原生 `<dialog class="lg-dialog">`**，`role` 只在 `dismissible={false}` 时才显式写 `alertdialog`（默认 `undefined`，靠 `<dialog>` 的隐式 dialog role）。CSS 属性选择器 `[role="dialog"]` 匹配不到；而 `getByRole("dialog")` 走可访问性树，能命中。第二个坑：**关闭只是移除 `open` 属性，元素本身常驻**（不 unmount），所以「有没有浮层」必须数 `dialog.lg-dialog[open]`，数元素总数恒 ≥1。

**标准做法**：① 探针定位 glisse 浮层用 `page.locator("dialog.lg-dialog[open]")`（需要限定内层时配 `.filter({ has: … })`——嵌套在 Radix 浮层里时外层浮层也含同名按钮）；② 关闭断言用 `waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"))` 或 `waitFor({ state: "detached" })` 不可用时轮询 `[open]`；③ `getByRole("dialog")` 在只有一层时可用，多层嵌套会 strict violation；④ **迁移任何共享弹窗组件后，先 `rg '\[role="dialog"\]' scripts/ e2e/` 逐个核**——用属性选择器的是受影响面，用 `getByRole` 的不受影响。

**来源**：2026-12-08 glisse 优先第一批（`probe-settings-pi-dialog.mjs` 81/81、`probe-checkpoint.mjs` 17/17 修复）；`glisse/dist/index.js` Dialog 渲染函数。

## 46. 浮层几何统一取 glisse 值：dialog 26 / menu 20 / sheet 36 / scrim .2

**现象**：桌面三处 glisse `Dialog`（confirm / prompt / rename）与同页其余浮层观感不一套——卡片 26px、遮罩 `.2`；项目侧 sheet / modal / dialog 28、遮罩浅 .4 / 深 .45，菜单 18。

**机制**：glisse 侧 `border-radius: var(--lg-dialog-radius, 26px)`、`background: var(--lg-scrim, rgb(0 0 0 / 0.2))`、`.lg-sheet-panel` 半径 36（`[data-full-width]` 28）、菜单卡 20——**都是 `var(--x, fallback)` 兜底消费，glisse 自身不声明这些变量**，项目在祖先声明即继承；样式表 unlayered，覆写必须进 `index.css` unlayered 区（§38）。反向思路更好：**项目自己的档位直接对齐 glisse 数值**，两侧天然一致，不必覆写三方默认。

**标准做法（2026-12-08 浮层对齐批，用户拍板「全部按 glisse 取值」）**：tokens.json `color.scrim` 0.40/0.45 → **0.20/0.20**（浅深同值）、`radius.sheet` 28 → **36**、`radius.menu` 18 → **20**、新增 `radius.dialog` **26**；`index.css` 物化 `--radius-dialog` + `.rounded-dialog`，桌面 `DialogContent` 表面 14 处 `rounded-2xl` → `rounded-dialog`；`lib/utils.ts` 的 twMerge rounded 组同步加 `"dialog"`（§37 同族）。**glisse `Dialog` 自身无需覆写**（26 / .2 与项目新档一致）；`--lg-scrim-over`（已有浮层时的 .36）项目单层场景用不到。若真机仍见差异，覆写 = `.lg-dialog { --lg-dialog-radius: var(--radius-dialog); --lg-scrim: var(--scrim) }` + computed 硬断言（只断「dialog 打开」会放过这两个值）。

**来源**：2026-12-08 浮层对齐批（用户第 5 点「其他浮层的圆角和遮罩，向 glisse 对齐」）；`glisse/dist/styles.css`；与 §38 / §42 同族「三方控件默认值要么覆写、要么让项目档位与之同值」。

## 47. glisse Dialog 的自定义 children 没有间距（标题↔内容贴着，必须统一 body 包裹）

**现象**：桌面「新建会话 / 恢复会话」输入弹窗里标题与输入框紧贴（用户 2026-12-08 反馈「不符合规范，其他的框也有类似问题」）；rename 同病。

**机制**：glisse `.lg-dialog-card` 是 flex column，只给**自己的三个槽位**设了间距——`title` margin `0 4px`、`description` margin `8px 4px 0`、`actions` margin-top 16；**自定义 children 原样插入，没有任何包裹与间距**。所以把 `.kfield` 直接当 children 传进去就贴在标题下沿。这不是样式 bug，是 glisse 对 children 不做排版约定。

**标准做法**：`shell-primitives.tsx` 导出 `glisseDialogBodyClassName = "mt-2"`（8px，与 description 下边距同档），**所有** glisse `Dialog` 的业务 children 都包一层 `<div className={glisseDialogBodyClassName}>`（2026-12-09 起三个输入弹窗 prompt / rename / new-item 的字段统一 glisse `Input` 原生形制 40/20——glisse Input 同样直接作 children，仍需 body 包裹；新增消费点默认照做）。判定：Dialog 打开后量 `input.top - title.bottom`，≥8px 才算合规（探针 N4 的硬断言口径）。`confirm-dialog` 只有 description 无 children，不涉及。

**来源**：2026-12-08 浮层对齐批（用户第 1 点）；探针 `probe-desktop-tri-column-firstline` N4（实测 16px）。

## 48. glisse Sheet 接入的四个实测差异（拖拽物理 / 滚动容器 / 聚焦 / 手势尾巴 click）

**现象**：`MobileSheet` 基座由 Radix + 自研手势物理换成 glisse `Sheet` 后，24 处消费点不改代码，但行为语义有四处变化，排查时会误以为是回归。

**机制与做法**：
- **拖拽物理**：glisse 用 `createSpring(0, 380, 39)` rAF 弹簧 + 原生 `<dialog>` top layer；任意处起拖、内容滚动容器回到顶部后接力、flick 收起、越界软边界全部自带。自研的 velocity window / 橡皮筋 / `touchmove` preventDefault 已退役（§21–§25 只剩历史价值）。
- **滚动容器**：`.lg-sheet-body` 静止态（`data-top`）自带 `overflow-y: auto` + 原生惯性，且自带 16/20/20 内距。消费方**不要再套固定 `max-height` 的滚动容器**，也不要再补容器级水平 padding——否则出现双层滚动或双倍内距。
- **打开聚焦**：glisse 走 `showModal()`，浏览器按「对话框聚焦步骤」聚焦首个可聚焦元素 → 移动端会跟着弹软键盘。基座在打开后一帧把焦点从内容里摘掉、聚焦 dialog 本体（§14 的 ref-callback 就绪信号）。关闭时原生 `dialog.close()` 会把焦点还给打开前元素 → 基座在退场后 blur 带 `aria-haspopup="dialog"` 的 trigger，避免 WebKit 蓝环（§33）。
- **打开手势的尾巴 click**：触屏长按菜单时 pointerdown 发生在 sheet 打开之前，松手浏览器仍按手指坐标补发 click——落点可能是 scrim（刚升起就关）或面板（误点菜单项）。glisse 的 scrim **只挂裸 click**，没有 Radix DismissableLayer 那层「pointerdown 早于挂载则不算 outside」判断。基座 capture 阶段拦下「打开后没出现过新 pointerdown」的 click。
- **卸载时机**：关闭是约 260–300ms 的 rAF 弹簧，`SHEET_UNMOUNT_DELAY_MS = 360` 保留——消费方提前卸载会截断滑出动画（§9）。

**来源**：2026-12-08 浮层对齐批；`web/src/components/shell/mobile-sheet.tsx` 注释；探针 `.lg-sheet-panel` 定位改口径。

## 49. Radix 浮层退场期仍吞 Escape（紧随的 Esc 到不了原生 dialog）

**现象**：探针点「重命名」菜单项 → 等 glisse Dialog 出现 → 按 Escape，Dialog 不关；随后点击被 `.lg-dialog-scrim` 拦截，整段超时。手工操作看不出来（人手间隔长）。

**机制**：Radix 菜单关闭时内容还会播退场动画，**退场期间 `DismissableLayer` 仍挂 document keydown capture** 并 `preventDefault` 掉 Escape——glisse `Dialog` 是原生 `<dialog>`，靠 `cancel` 事件关闭，事件被吞就收不到。同理，Dialog 退场弹簧（约 1.9s）期间 scrim 仍在 top layer，`elementFromPoint` 仍命中它。

**标准做法**：探针 / e2e 在「点完菜单项 → 与下一个浮层交互」之间显式等菜单真正卸载（`waitForFunction(() => document.querySelectorAll("[role='menu']").length === 0)`），再按 Esc；关闭断言用 `waitForFunction(() => !document.querySelector("dialog.lg-dialog[open]"))`（§45：关闭只移除 `open`，元素常驻）。该等待模式同 `probe-projects-home-row-menu` A3。

**来源**：2026-12-08 浮层对齐批 N 段探针排障（trace 实证 esc+2.5s 仍 `open:true, hit=DIV.lg-dialog-scrim`）。

## 50. `<a download>` 对 data: URL 在 WebKit 失效：同源 raw 端点 + fetch→blob，触屏走 Web Share

**现象**（2026-12-09 真机）：图片查看器「另存为」**总是不行**；standalone PWA 下无任何保存路径。Chromium 探针测不出（data URL download 在 Chromium 生效）。

**机制**：`<a download href={dataUrl}>` 的 download 属性只对**同源**资源生效——WebKit 不视 `data:` URL 为同源，属性被忽略（点击等同导航）；而 standalone PWA 没有标签页概念，「新开标签打开再手动保存」的去处都不存在。桌面 Chromium 有下载管理器兜底，掩盖了该分歧——又一个「Chromium 探针全绿、WebKit 真机坏」家族。

**标准做法**：① **下载语义走同源字节流**：服务端项目级 raw 端点（`/api/projects/:name/files/raw/<path>`，HttpOnly cookie 同源 fetch/a[download] 自动带）+ `downloadFile` 单源双路径（`web/src/lib/download-file.ts`）——触屏（`pointer: coarse` + `canShare({files})` true）→ `navigator.share({ files: [File] })` 弹 iOS 系统分享面板（「存储图像/存储到文件」，AbortError 取消静默）；否则 fetch→blob→`createObjectURL`→`a[download]`（objectURL 用后 10s revoke）；fetch 失败兜底 `a[download]` 直指原 URL（浏览器原生下载器处理同源 URL）。② **URL 编码契约跟服务端切分器走**：raw 路由把 filePath 整段 `decodeURIComponent` 一次 → 客户端必须段逐 `encodeURIComponent`、`/` 保持字面量，否则含 `/` 的编码段被错切分。③ **bun:test 环境坑**（本批实测）：Bun 的 JSDOM **无 `window.matchMedia`**（undefined，调用即 throw→ 误入 catch 兜底分支，`??= () => ({matches:false})` 补桩）；**DOMException 跨 realm instanceof 失败**——`dom.window.DOMException` 与全局类不同 realm，断言/分支用的类必须与实现同源（用全局 `new DOMException(...)`）。

**来源**：2026-12-09 文件功能批（redesign-v2 §6.44）；`download-file.test.ts` 7 断言 + `probe-files-download-crumb.mjs`；WebKit「download attribute 同源限制」规范行为。

## 51. iOS 26/27 已安装 PWA 顶部系统模糊：系统层画在 DOM 之上，页面侧只能「让开」（不可消除）

**现象**（2026-12-10 真机）：iPhone 更新 iOS 后，**主屏已安装 PWA 窄屏**顶部出现一条渐变 / 磨砂覆盖层，压住项目页 / 规划页顶部玻璃胶囊；同一页面 **Safari 网页打开无此现象**；更新前没有。

**机制（Apple 官方口径 + WebKit bug 实录）**：
- WebKit **bug 301994**（`REGRESSION (iOS 26.1)`，2025-11 报，**至 2026-11 的 iOS 27.2.1 仍 REOPENED**）——真机实测（comment 20，iPhone 13 Pro / iOS 27.2.1，inset 47px）：「模糊带从屏顶向下延伸到 **inset+≈20px**（67px 处），Safari 同页清晰、只有主屏安装态模糊」；`backdrop-filter` 无关，也无 CSS 可关。正是「胶囊体被盖一部分」。
- WebKit **bug 317153**（Apple 工程师 comment 2，已 RESOLVED FIXED）：「`black-translucent` 状态栏模式**已废弃多版**（语义上无法与暗色模式 / 跨页面样式共存）；**请删除该 key**，状态栏会自动与网页同色。**Home Screen web app 不支持在状态栏下方绘制任意内容**。」
- 故它**不是页面 CSS 能消除的层**（`backdrop-filter: none` / 改 status-bar meta / 改 `theme-color` 全无效，ojapp 真机实验三方印证）。

**标准做法（本项目 2026-12-10 定案）**：别的框架靠「推开 / 留净空」（opencode 给标题栏加 16px clearance），本项目同走这一条：
- **让开 = 顶部避让加余量（唯一手段）**：`index.css` 在 `@media (display-mode: standalone)` 内再套 `@supports (-webkit-touch-callout: none)`，把 `--shell-safe-area-top` 改为 `calc(env(safe-area-inset-top, 0px) + 1.25rem)`。所有 `pt-[var(--shell-safe-area-top)]` 消费点（各全屏页根容器 + `MobileNavBar` 材质层上延）随之下移，导航行从模糊带下沿起步、胶囊不再被压。**门控必须双保险**：Android / 桌面 PWA 无此系统层，少了 `@supports` 白丢 1.25rem。余量 20px 取自 comment 20 实测最深渗入；更深机型改这一处。

**真机 A/B 定稿（2026-12-10，两轮）**：曾同时实现「让开 + 最顶 fixed 实底状态栏」双修（后者寄望 iOS 采样到实底而染色，modernwebweekly #80 / Frigate `f17c1d8` 的路子）。
- 实验 1（只留实底条、撤让开）→ **胶囊仍被盖**：实底条单独无效。
- 实验 2（只留让开 20px、停用实底条）→ **正常**：让开单独即有效。
- ⇒ 定稿最简：**只做让开**，`#status-bg` 实底条整块已删除（元素 + 样式 + 探针断言）。

**⚠️ 历史踩坑**：第一版给 `#status-bg` 加 `background-clip: text` 想「不占可见像素」→ 背景不被绘制 → iOS 采样不到实底、开关不触发 → 真机「还是一样」。这条踩坑本身也说明「实底条」这条路不可靠——它是整个双修方案被 A/B 否证的前奏。

**验证边界**：Chromium 模拟不了 `display-mode`（CDP `setEmulatedMedia` 前后 `matchMedia` 恒 false）、Linux 无 WebKit 依赖。探针 `scripts/probe-ios-pwa-top-clearance.mjs` 只锁可自动化的回归面：**非 standalone 下 `--shell-safe-area-top` 解析为 0px 原样（视觉零回归）**、规则挂在 `@media (display-mode: standalone) > @supports (-webkit-touch-callout: none) > :root` 双门控之下、补量 ≥20px、且已无残存 `#status-bg` 元素（防回潮）。真机效果必须交用户。

**来源**：2026-12-10 iOS 顶部模糊批（redesign-v2 §6.47）；WebKit bug **301994**（REOPENED，comment 20 真机量化）与 **317153**（Apple：「删掉 black-translucent」）；opencode #56969（`mobileTopClearance` 让开先例）；ojapp「iOS 27 PWA top blur workaround」（真机：CSS 可绕，status-bar meta 无效）；`background-clip: text` 失效纠偏。**（「最顶 fixed 实底染色」一路——modernwebweekly #80 / Frigate `f17c1d8`——经本项目真机 A/B 否证，仅作历史参考。）**

## 52. 主屏 PWA「发版静默生效」：运行中的页面永不 reload，必须冷启动才换构建（构建标识 meta 排查法）

**现象**：发版后用户在主屏 PWA 里看不到任何 UI 变化（2026-12-14 图标笔画校准「产品没变」），而新开浏览器 / 样张页都是新版；公网 HTML、bundle 属性、sw.js precache 三层核对全是最新构建。

**机制**：`registerSW({ onNeedReload() {} })`（main.tsx，2026-11-10 决定）拦截了 autoUpdate 的自动整页刷新（避免抹掉会话输入/预览/终端）；新 SW 照常 `skipWaiting + clientsClaim` 立即接管、precache 已换新，但**正在运行的页面继续跑已加载的旧 JS**。iOS 主屏 PWA 从挂起态恢复通常不发生导航（tap 图标 = 恢复进程），所以旧代码可以无限期存活；只有进程被杀后的冷启动才会从新 precache 取 index.html + 新 chunk。样张页（`/p/...`）被 SW 的 NavigationRoute denylist 排除、每次走网络，永远是新版——「样张能分辨、产品没变」正是此机制的指纹。

**标准做法**：① 排查口径：先 `curl -s <origin>/ | grep 'name="app-build"'` 看服务端构建号，再让用户在设置页底部看「构建 xxx」——两号不一致 = 设备侧旧 precache；修复 = 彻底杀进程重开（必要时连开两次：第一次让新 SW 接管，第二次冷启动换构建），兜底删掉主屏图标重装。② 构建标识单源 = `web/vite.config.ts` 插件 `appBuildStamp` 在 `transformIndexHtml` 注入 `<meta name="app-build" content="<commit> · MM-DD HH:mm">`（每次 build 现算），`lib/build-info.ts readBuildStamp()` 读取、设置页底部 caption 行展示；**不要用 virtual module**——bun 单测不经过 vite，虚拟模块会破坏测试解析。③ 改 `vite.config.ts` 后必须 `respawn-pane -k` 重启 ar-dev:web（watch 只在启动时读一次 config）。④ **构建号 = 构建时刻的 `git HEAD`，不是「现在部署的 commit」**：dev 交付前先 commit 再重建（`touch web/src/main.tsx` 触发全量 rebuild）才有意义；反过来，向用户宣布「构建号应为 X」之前必须确认重建已发生且 `curl` 出来就是 X——否则会看到「内容已是新的、构建号还停在上一 commit」的假异常（2026-12-14 pages 预览批实证：16:28 构建、17:00 提交，用户按说明核对时构建号少一个 commit）。

**来源**：2026-12-14 图标笔画校准排障（redesign-v2 §6.59）；`web/src/main.tsx` registerSW 注释；与 §35（旧 SW precache 毒化）、§10（watch 配置只读一次）同链。

## 53. iframe 页面缩放 = 视觉视口模型（`translate`/`scale`，布局不重排；首版重排模型已真机否证）；捏合只能挂同源子文档

> ⚠️ **2026-12-17 更正：本条正文的「`width/height 100/z %` 重排」模型已被真机否证并推翻**——现行为**视觉视口模型**（布局盒恒 100%、永不重排，纯 `translate`/`scale`），理由与边界见本条末尾「2026-12-17 更正」段。正文其余机制段（同源子文档挂捏合、视觉间距比、`origin 0 0` 映射公式、top layer 浮层）仍然有效。

**现象**：PWA 内嵌预览要「页面内容支持缩放」（2026-12-14 pages 预览批）。三种做法里 CSS `zoom` 语义随引擎分化、只 `transform: scale()` 是位图拉伸会糊、只改 `width/height` 没有缩放视觉。

**机制**：`transform: scale(z)` 的 iframe 是**合成层位图放大**（内容模糊，且视觉超出容器）；把 iframe 布局盒同时缩成 `100/z %` 再 `scale(z)`，两个效果相乘 = 视觉铺满容器，而 iframe 的**内部 viewport 宽度真实变成 容器宽/z**（Chromium 实测内层 `innerWidth` 随 width 重算）→ 页面按窄视口重新排版 = 真正的「页面缩放」，文字清晰、可滚动。**手势面**：iframe 是一个独立 browsing context，其内部指针事件**不冒泡到父文档**——捏合必须挂到 `iframe.contentWindow.document`（同源才可达，跨源抛 SecurityError 只能退回按钮档位），并配 non-passive `touchmove` preventDefault 防原生滚动抢占（§14 同一范式）。**父层 `touch-action` 不跨文档**：glisse panel 的 `touch-action: none`（自绘拖拽）不会阻止 iframe 内滚动，因为判定沿同一文档的祖先链。**top layer 浮层**：`<dialog>`（glisse Sheet/MobileSheet）在 top layer，**任何 body portal 的浮层（Radix 全部）都会被压在它下面**——dialog 内的菜单必须用 glisse 内联 `Menu`（`position: relative` 包裹 + absolute 卡片）。

**标准做法**：① 缩放 state 存档位值 + 平移量；**落档态** iframe 写 `style.width/height = 100/z %` + `transform: translate(pan) scale(z)`（origin 恒 `0 0`，平移量按锚点反解，见下段），**手势期只写 transform、不动 width/height**（纯视觉缩放）；② 手势期 rAF 节流**直写 DOM**（不走 React setState），松手 snap 到最近档位、切回 reflow 几何再落 state；③ pinch 在 iframe `load` 后挂到子文档（`pointerdown/move/up` 维护两指间距 + `touchmove` non-passive capture preventDefault），文档重建（站内导航/刷新）时随 `onLoad` 重挂；④ 探针用**物理手指跨帧模拟**——页内合成 PointerEvent 序列，每帧把**物理坐标按当前已应用视图**换算回子文档 client 坐标（`(Q − pan)/z`）再派发，而不是直接发固定 child 坐标；真机手感交用户。

**手势期双坑（2026-12-14 真机第二轮，两条互为因果）**：① **间距必须在舞台视觉坐标里比**——子文档 client 坐标随缩放收缩（同一物理点在 z 变大后 child 间距按 1/z 缩小），用 `distance()/startDistance` 的裸 child 比会把 zoom 拉回起点 → 手指停住画面自己跳回、移动时忽大忽小；正确式 `zoom = startZoom × (distance() × currentZoom / startVisualDistance)`（`startVisualDistance = 起始间距 × 起始 zoom`，即比例恒等于物理间距比）。② **每帧改 width/height = 每帧整页重排**：响应式断点来回切（桌面/移动版式跳变）+ 元素坐标系随重排漂移（锚点失准）——手势期布局宽必须冻结，只在落档时重排一次（文字清晰度来自落档后的 reflow，不来自手势中）。**探针回归锁**：手势中 `width` 不变、停住同一物理点再报 move 时 zoom 不回退、松手后 width = 100/档位。③ **iframe 吞掉「点空白关菜单」**：页面内的 pointerdown 到不了父 document，glisse `Menu` 注册在父 document 的 outside 判定永远收不到 → 舞台加一个默认 `pointer-events: none` 的接管层，菜单卡片在场（`.lg-menu-card`，含退场期）时用 `:has()` 打开 `pointer-events`，点按落回父文档即正常 dismiss（卡片卸载即恢复透传，页面交互不受影响）。

**缩放锚点（2026-12-14 真机反馈③）**：origin 恒 `0 0` 时舞台坐标映射恒为 `视觉点 = z × 元素点 + pan`，锚点可精确控制——手势开始时把两指中点换算成元素坐标 `p = (Q0 − pan0) / z0` 冻结，任意帧 `pan = Qnow − z × p`（`Qnow` 用「已应用」视图从子文档 client 坐标换算：`z × client + pan`，与 iframe 重排无关）。效果 = 缩放围绕手指进行且页面随手指平移；按钮步进用舞台中心作 `Q`，重置回 `pan 0 z 1`。**勿用「`transform-origin` 写锚点 + translate 写 pan」**：CSS 里 origin 与 translate 叠加，实际映射是 `z×p + t + (1−z)×origin`，origin 项并不相消，直接照公式写会偏——pan 一个自由度就够表达任意锚点。

**两个真机坑（同一批实证）**：① **大面板入场动画 + backdrop-filter = 卡顿**：glisse sheet 面板是 `.lg-glass`（`--lg-blur: 16px`），960px 高面板在弹簧动画期每帧整屏模糊；iframe 铺满后玻璃无视觉价值——覆写 `--lg-glass: var(--lg-surface)` + `backdrop-filter: none`（圆角/scrim 不动）。② **深色主题玻璃叠浅色网页 = 白对白**：`--lg-glass` 深色是半透明深灰、前景白色，叠在白底页面上两样都看不清（真机截图：✕/⋯/地址几乎隐形）；chrome 与工具条改用**平铺实底 `--fill-search`**（字段类材质，§42 同族），双态前景 token 自动给出对比。

**2026-12-17 更正（重排模型 → 视觉视口模型）**：真机两轮否证后确认「落档把布局宽缩成 `100/zoom %`」模型有两个结构性缺陷：① **横向锚点物理上无解**——流体页面重排后文档宽 = viewport 宽，横向没有可滚量，`scrollTo` 的 x 恒被 clamp 到 0，靠近中部缩放必然水平跳回文档左缘（不是公式错，是模型表达不了）；② **纵向补偿依赖异步时序**——WebKit iframe 的重排后 rect 异步生效（读到旧布局 rect）+ 响应式断点在重排时来回切换导致坐标系漂移，`scrollTo` 会把页面滚到完全错误的位置。现模型 = **视觉视口缩放**（Safari 双指同款语义）：布局盒恒 100%×100%、永不重排，只写**独立属性** `translate: panXpx panYpx` + `scale: z`（origin `0 0`；§19 独立属性要按名字进 transition/读取），舞台坐标映射恒为 `视觉点 = zoom × 元素点 + pan`。落档（吸附档位）= **纯解析几何**：`client = (视觉点 − pan)/zoom` → 新 `pan = 视觉点 − 新 zoom × client` → clamp（zoom ≥ 1 视觉盒覆盖舞台 `[−(z−1)W, 0]`；zoom < 1 落在舞台内 `[0, (1−z)W]`），松手即所见即所得，无滚动、无重排、无时序依赖。上段「手势期双坑②（每帧改 width/height）」与「落档切回 reflow 几何」**均已作废**（手势期与落档都只写 translate/scale）；其余机制（同源子文档挂捏合、`touchmove` non-passive preventDefault、视觉间距比、`origin 0 0` 映射公式、top layer 菜单）继续有效。文字清晰度改为依赖浏览器按合成缩放重新栅格化（WebKit 真机清晰度待用户确认）。

**2026-12-17 打磨（缩放下限 1× + 放大态单指拖动平移）**：视觉视口模型获用户确认后补两条 Safari 原生语义。① **下限 = 实际大小**：档位砍成 `[1, 1.25, 1.5, 2, 2.5, 3]`，双指收拢被钳在 1×（zoom 钳 1 后 clampPan 自然归 0），100% 时菜单「缩小」disabled；clampPan 的 zoom<1 分支只留作兜底公式。② **单指拖动 = 平移视图**：zoom>1 时单指按下建平移候选（起步阈值 8 client px 保 tap），`视觉位移 = client 位移 × zoom`——**iframe 被 scale 时浏览器不换算指针坐标**，不乘 zoom 会跟不动/漂移；pan 先吸收位移，撞 clamp 边界后余量 `rest` 转给子文档 `scrollLeft/Top -= rest/zoom`（拖到边继续拖 = 滚页面，Safari 同款衔接）；两指落下清 panDrag（捏合优先），`touchmove` preventDefault 条件扩为 `pinching || panDrag`。全程 1:1 跟手、布局盒不动——**平移是 pan 的事，滚动只在边界余量接手**。

**松手惯性（2026-12-17 真机「拖动的速度不如 Safari 的感觉」）**：拖动期 1:1 跟手 ≠ Safari 手感——差在**松手后的甩动**。做法 = 拖动全程记速度采样（按下点也进采样），松手取**窗口净速度**（回看 100ms 位移 ÷ 时间；停顿期计入分母，停住再松手 = 0 = 不滑，§24 同口径），超过起滑阈值（0.06 视觉 px/ms）后 rAF 积分滑行，速度按 iOS normal `decelerationRate = 0.998`/ms 指数衰减，低于 0.02 px/ms 或 `panByVisual` 返回未移动（pan 与子文档滚动都到头）即收手。积分走与拖动同一条 `panByVisual`（边界余量转子文档滚动天然继承）。**掐断点必须全覆盖**：新手势 `isPrimary` 落下、第二指转捏合、菜单步进/实际大小（`commitView`）、手势 cleanup——少一个就会出现「菜单点了缩放、视图又被惯性拖走」。探针坑：单 move + 停顿再松手**天然是「停住松手」样本**，测惯性必须连续多帧 move 紧随松手（输入时序也是会过期的预置假设，§29 同族）。

**为什么 zoom=1 有原生惯性、zoom>1 没有（2026-12-17 用户质询）**：不是平台「只接管一部分」——zoom=1 时拖动交给子文档**原生滚动**（滚动视图自带惯性/回弹，系统全接管）；zoom>1 时拖动被我们接管为 `translate` 平移，**transform 不在滚动链上**，引擎的惯性只附着 scroll offset，所以无惯性可用。原生滚动也表达不了放大态平移：流体页面文档宽 = viewport 宽、**横向可滚量为 0**，且 iframe 没有独立 visual viewport（那是顶层外壳 UIScrollView 的能力）。放大态一旦换成 transform，物理必须自造；边界余量转子的 `scrollTop/Left` 是**程序赋值**，同样不走原生 scroll 手势、无惯性无橡皮筋——已知边界，2026-12-17 用户确认接受（「那就保持目前情况吧，算符合了」），不再自造边界惯性。

**来源**：2026-12-14 pages 预览批（redesign-v2 §6.60；`pages-preview-layer.tsx`）；2026-12-17 第四轮模型推翻（redesign-v2 §6.66 第四轮，真机「错的更离谱」→ 视觉视口模型）；2026-12-17 第五轮打磨（redesign-v2 §6.66 第五轮「没错，就是目前这种缩放，还有可以打磨的地方」）+ 惯性滑行（§6.66 第五轮补充「拖动的速度不如 Safari 的感觉」）；与 §14（pointer+touchmove 范式）、§19（独立 transform 属性）、§38/§42（glisse 层叠）、§3（结构/上下文）同族。

## 54. 全站菜单单源 = glisse `ContextMenu` 卡片（`Menu` 是例外项，不是通用件）

**现象**（2026-12-14 真机反馈③）：pages 预览右上 ⋯ 的弹出动画「非常接近苹果」，其余所有呼出菜单都没有这个动画；用户要求统一且「glisse 提供的就基于 glisse」。审计：glisse `Menu` 仅 1 处、`ContextMenu` 0 处，而 `ActionMenu` 26 处 / `OptionMenu` 5 处 / 行菜单 2 处全是 Radix DropdownMenu、自绘 Popover 或移动 action sheet。

**机制**：`glisse Menu` 的触发器写死为自带 40px 圆玻璃钮（`icon` 只换图标）、无受控 open、无 trailing —— 只能服务 pages ⋯ 这一处。`ContextMenu` 才是可复用的通用件：任意 children 作触发区、`onOpenChange` 受控、`items: MenuEntry[]`（`label: ReactNode` / `icon` / `destructive` / `disabled` / `"separator"`）、卡片 `createPortal` 到 `area.closest("dialog") ?? body` + `popover="manual"`（**top layer，不被滚动容器裁剪**，替代 Radix 锚定浮层），展开 = spring(600,46) 从触发点 seed 长出（scale + clip-path + blur），内置 ↑↓/Home/End/typeahead/Esc/Tab + 点外 / 滚动 / resize 关闭。**`ContextMenu` 的打开判据是 `event.button === 2`**：非右键时它按「键盘」路径处理（聚焦首行、`keys=true`），这是事件桥分叉的依据。本项目**恒派发 `button: 2` + 显式坐标**（area 为 `display:contents`、rect 恒 0，键盘路径会把卡片落到视口左上角）；键盘激活时焦点送首行由打开后 `focusFirstRow` 补（限域取最后一张 open 卡，多卡同开不聚焦错卡）。

**标准做法**（共享原语 `web/src/components/ui/glisse-menu.tsx`：`GlisseMenuCard` 锚定触发器 / `GlissePointMenu` 坐标受控）：
- **事件桥**：锚定卡片的 wrapper 用 `className="contents"`（display:contents 不改布局）包触发区，在 `click` 捕获里派发合成事件——指针点击与键盘激活（`detail === 0`）**一律** `new MouseEvent("contextmenu", { button: 2, clientX, clientY, bubbles, cancelable })` + 显式坐标（`triggerPoint` 按可用空间定方向：下方放不下取 `trigger.top − 估高`，开后 `correctCardTop` 量真卡高校正 top/`data-y`/`transform-origin`——恒取 trigger 下沿在贴底时会整钮盖住触发器，design-reviewer P2-1）；键盘路径独有动作 = 打开后 `focusFirstRow` 送焦点到首行。不 `stopPropagation`（保留触发器自身 onClick）、只 `preventDefault`。
- **二次点击守卫**：wrapper 的 `pointerdown` 捕获记 `openRef.current`；卡片开着时再点触发器，glisse 的 document pointerdown-outside 会先关，`click` 据该标记不再重开（否则闪一下又开）。
- **受控 open**：坐标模式 effect 依赖 `[open, point.x, point.y]` **原始值**（父组件每次渲染重建 point 对象，依赖对象身份会重复派发、反复重启动画）。
- **常驻挂载**：坐标卡片不随 `point=null` 卸载（父组件无条件渲染零尺寸 area），否则 glisse 的退场 spring 被截断（§9 同族，退场 ≈150ms）。消费方范式 = 保留「最后一次命中条目」ref（`shown = hit ?? lastRef.current`），关闭态传 `point=null` 仍渲染同一组件、卡不再重开——避免「延迟清 point」带来的触发行 ring 残留与时序魔数。落点：`history-list.tsx`、`project-tool-panels.tsx` ×3（git / wiki 搜索 / wiki 列表）、`instance-area.tsx` TabContextMenu（关闭项集随保留锚点读，不消失）。
- **触发器属性**：`cloneElement(trigger, { "aria-haspopup": "menu", "aria-expanded": open, "data-state": open ? "open" : "closed" })`——CreateSessionBar 的 chevron 依赖 `group-data-[state=open]:rotate-180`，不注入就丢了。
- **触屏行度量 / 图标**：glisse 桌面档 32px 对触屏偏小 → index.css **unlayered 区**（§38）`@media (hover: none) and (pointer: coarse) { .lg-menu-card .lg-menu-item { min-height:44px; padding-block:10px; font-size:15px } }`；`ShellIcon` 渲染的是 span 不是 svg，glisse 的 `.lg-menu-icon > svg` 管不到，必须补 `.lg-menu-card .lg-menu-icon [data-shell-icon] { width:17px; height:17px }`。
- **Radix modal 冲突**：Radix modal Dialog 的 body pointer-lock + focus trap 会吞掉 body-portaled 卡片（点菜单项 = 关闭对话框）→ 需要菜单的对话框改用 glisse `Dialog`（native `<dialog>`，ContextMenu 自动 portal 进最近 dialog）。
- **例外清单**：移动项目头 ▾ 实例切换分区菜单保留 Radix（容器语义，用户拍板）；pages 预览 ⋯ 保留 glisse `Menu`（触发器形变，用户点名的参照）；`keepOpen` 退役（即点即关，用户拍板）。

**来源**：2026-12-14 菜单统一批（redesign-v2 §6.61；design_spec §5.0/§7.13）；`scripts/probe-glisse-menu-card.mjs`；与 §38（unlayered 覆写）、§45（glisse 浮层探针定位）、§47（glisse Dialog children）、§48（glisse Sheet 差异）同族。

## 55. 长按即菜单的行必须禁选（iOS 长按与 500ms 计时并行）；编程选区先切可选、caret 在触发瞬间捕获

**现象**（2026-12-15 真机反馈①）：项目行长按出菜单的同时文字被选中、放大镜出现。**机制**：iOS 长按在 pointerdown 后**立即并行**发起原生选字/放大镜，`useLongPressActions` 的 500ms 计时到点才 `preventDefault`——撤不回已开始的系统选区。

**标准做法（绑定即禁选，结构上不可能漏）**：`useLongPressActions.bind(key)` 返回对象带 `"data-long-press-row": ""`，`index.css` **`@layer base`** 的 `@media (hover:none) and (pointer:coarse)` 下 `[data-long-press-row], [data-long-press-row] * { user-select:none; -webkit-touch-callout:none }`。所有 bind 调用点自动生效，不逐行补 class。**必须在 base 层**：气泡选区态要用 `select-text` utility 覆盖它——utilities 层晚于 base 胜出；放 unlayered 会反赢 utility（§38 同族）。桌面鼠标选字不受影响（媒体条件）。

**编程选区（气泡「选取文字」）**：`user-select:none` 下程序化选区**不显示**——菜单项点击先把气泡切 `select-text`（state），effect + rAF 再 `getSelection().removeAllRanges() + addRange()`。位置 → 内容的映射三级：① markdown 块级元素（`TEXT_BLOCK_SELECTOR`：p/li/pre/blockquote/h*/td/th/dd/dt）选整块；② 块内 `\n\n` 分隔多段（assistant-ui 纯文本气泡 = `<p><span>段\n\n段</span></p>`）时按 `\n\n` 扩到 caret 所在段——**块内先查 `\n\n` 再决定整块还是扩段**，否则 `<p>` 命中就把整条全选了；③ 整条气泡兜底。

**三个时序/机制坑**：① **caret 必须在长按触发瞬间捕获**（`caretRangeFromPoint`）——菜单卡在按压点展开、退场 spring（≈150ms）仍盖住按压点，点菜单项后再 hit-test 会命中卡片（`root.contains` 校验后丢弃）；② Range 可能因流式 re-render 失效 → 应用前校验 `bubble.contains(range.startContainer)`，逐级退（caret 块 → 段落 → 按压元素 → 整气泡，try/catch）；③ **交互模式互斥**：选区模式 = 切 `select-text` + 摘掉长按绑定（`bind` 不展开），长按/拖动交还 WebKit 原生选区手柄与系统编辑菜单；`selectionchange` 中选区空/坍缩/`anchorNode` 不在气泡内 → 退出选区模式、长按恢复。**退出判定要有「已应用」闸**（`appliedRef`）：WebKit 可能在 rAF 写入选区之前因菜单项点击派发一次坍缩的 `selectionchange`，直接按坍缩退出会抢跑（cleanup 取消 rAF → 永无选区，真机表现为「点了选取文字没反应」，Chromium 探针结构性失明）。

**选区写入后的 settle 窗口（真机「选区一闪而过」）**：菜单卡是 focusable 的 popover（打开时 `card.focus()`），点击菜单项 → `close()` 把焦点还给打开前的元素，卡片退场后被卸载——WebKit 在焦点回落/卸载期间会**清掉刚写入的选区**，而我们的坍缩即退出把「系统清理」误判成「用户清除」，视觉上就是选区闪一帧。做法：保存写入的 Range（`rangeRef`），**写入后 settle 窗口（600ms）内、且用户没亲手操作过**（`pointerdown`/`keydown` 捕获监听置 `gestureRef`）的坍缩一律视为系统清理 → 用保存的 Range 补写（另在 180/360ms 定时补写，防「清理不派发 selectionchange」）；用户手势之后坍缩才退出选区模式——**用户意图优先，补写不抢用户操作**。两个配套硬约束：① **定时补写同样先查 `gestureRef`**（否则会把用户窗口内正在拖拽的选区拽回旧范围）；② 补写失败（Range 已被流式 re-render 换掉）→ 直接退出选区模式，否则残留「无选区但 `select-text`、长按被摘」的卡死态。探针用「无手势 `removeAllRanges()` → 选区自动恢复」与「窗口内手势清空 → 退出且不被定时补写拉回」两条断言锁住。

**来源**：2026-12-15 长按批（redesign-v2 §6.62；design_spec §7.13）；`text-selection.ts` + `text-selection.test.ts`（12 断言）、`scripts/probe-long-press-selection.mjs`（23 断言）；与 §7（pointer media）、§38（base/unlayered 层序）同族。

## 56. 玻璃材质层必须是负 z-index：绝对定位层默认压过流内 static 内容，display:contents 包裹的触发器抬不了层

**现象**（2026-12-16 真机反馈）：桌面 tab 栏右端 ⋯ 图标「看不见」（按钮能点、无图形）；移动端同款 ⋯ 正常；12→16px 尺寸修复后**仍然看不见**（尺寸假设被真机否证）。

**机制**：玻璃材质层 `.glass-edge` 是 `position:absolute`，按 CSS 2.1 绘制顺序（同一 stacking context 内）**画在所有流内非定位内容之上**；而该触发器经 `ActionMenu` → `GlisseMenuCard` 的**两级 `display:contents`** 包裹（无盒 → 对包装层写 `position:relative/z-index` 形同虚设），按钮自身仍 `position:static` → 被 4 层 `backdrop-filter: blur(2/3/5/7px)` + wash 糊掉 2px 级的三点。DOM 一手数据：按钮 `position:static` + `display:contents` 祖先 + 玻璃 `absolute/z-auto`。同为「封装层悄悄吞掉意图」家族（§11/§20/§34），但这次吞的是**绘制层序**而非 className 合并。

**标准做法**：材质层按**背景层语义**下沉——宿主已是 stacking context 时给材质层 `z-index:-1`（本仓 `.tabstrip > .glass-edge { z-index: -1 }`，`.tabstrip` 自身 `position:relative; z-index:20`）；负 z-index 子元素画在宿主根背景之上、一切流内内容（含 static）之下，**不依赖每个消费点自己抬层、`display:contents` 包裹天然免疫**。判定：玻璃/遮罩/背板层出现「部分子元素被糊、部分正常」→ 先量玻璃 `z-index` 与被盖元素 `position`，别查尺寸/颜色；给内容抬 z-index 是症状修复且对 `display:contents` 失效。回归断言 = 玻璃 computed `z-index:-1` + 宿主 `relative/z-index`（`probe-desktop-instance-info`）。

**来源**：2026-12-16 桌面真机反馈批（redesign-v2 §6.64）；与 §11/§20/§34（封装层吞意图）、§30（auto-placement 塌缩同属「层/序契约要显式化」）同族。

## 57. Radix Dialog 无 `DialogTrigger` 直接受控 open：关闭焦点落 BODY（默认 onCloseAutoFocus 清掉归还）

**现象**：`ContentZoomDialog`（条件渲染 + 直接受控 `<Dialog open>`，放大按钮在 Dialog 外）点关闭按钮/Esc 关闭后，`document.activeElement` 是 `BODY` 而不是打开它的放大按钮（探针 D1 实抓）。

**机制**：Radix `DialogContentModal` 给 `FocusScope` 的 `onCloseAutoFocus` 是组合处理器：默认逻辑先 `event.preventDefault()` 再 `context.triggerRef.current?.focus()`。无 `DialogTrigger` 时 `triggerRef.current` 恒 null。关闭走条件卸载时，FocusScope 卸载 cleanup 派发 unmount auto-focus 事件——`defaultPrevented` 为 true，跳过「聚焦 previouslyFocusedElement」分支，结果两边都没有焦点。有 Trigger 时默认逻辑聚焦 trigger 所以看不出问题。

**标准做法**：无 Trigger 的受控 Dialog 自己负责归还焦点——挂载时（`useLayoutEffect`，早于 Radix FocusScope 的 passive effect）记录 `document.activeElement`，给 `DialogContent` 传 `onCloseAutoFocus={(e) => { e.preventDefault(); saved?.isConnected && saved.focus(); }}`（必须先 preventDefault，否则 Radix 默认逻辑仍覆写）。探针断言关闭后 `activeElement.hasAttribute("data-content-expand")`。

**来源**：2026-12-26 局部放大查看器批（redesign-v2 §6.73）；`content-zoom-dialog.tsx`；Radix `react-dialog` `DialogContentModal` + `react-focus-scope` unmount auto-focus 源码。
