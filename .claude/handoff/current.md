# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-01 19:43（**移动底部导航 glisse TabBar 换代 + 底部浮动底距
> 统一 21px，已提交 main `177e8fd7`**，全门禁绿。等用户真机一次性验证。下一项
> = iOS 顶部导航质感（inbox 已记录，待提案，design-docs-before-code）。

## 一句话状态

移动底部一级导航换 glisse TabBar（浮动玻璃胶囊）+ 文件页滚动链修复 + **底部浮动层
底距统一固定 21px**（tokens `space.floatingBottomInset`），批次 commit `177e8fd7`
（19 files，gate 全绿）。design-reviewer 三次 API 故障（unexpected EOF）→ 主 agent
自审替代。**等用户真机验证**（清单见下，PWA 需双跳）。

## 本 session 焦点（底部 TabBar 批次全记录）

### 1. 导航换代（glisse TabBar）
- `mobile-primary-nav.tsx` 重写：`<TabBar items value onValueChange link>`；
  link wrapper `({href,...rest}) => <Link to={href} {...rest} />` 保留 `<a>` 语义 +
  `aria-current="page"` + SPA 导航；图标 26px / label 10px；`role="none"` 消双层
  landmark。
- `shell-navigation.tsx`：旧 `ShellMobileBottomNavigation` / `ShellMobileNavItemContent`
  自产 orphan 清理（rg 确认无其它消费）。
- 供应链：glisse **1.0.1 exact**（2026-11-30 发布 <7 天）——用户拍板最新版，
  7 天规则豁免（commit message 已记录）；升级需显式决策。
- 已知折扣：`refractsBackdrop` 仅 Chromium（iPhone PWA WebKit 无背景折射）；
  rim 高光 / frost blur / spring / lift lens 全引擎可用。

### 2. 文件页玻璃透视（§28 变体）
- `file-browser.tsx` / `global-files-overview.tsx`：滚动容器改**全高** + 内容末尾
  spacer（`h-[var(--shell-mobile-bottom-nav-space,0px)]`）——内容可进入胶囊背后
  （玻璃透视，与项目/插件 L1 一致），长列表任何内容高都有滚动量（零滚量死角不复发）。

### 3. 底部浮动底距统一 21px（§6.21 / frontend-notes §36）
- 真机反馈：胶囊比 iOS 原生浮动 tab bar 高约半胶囊。根因：`pb=calc(8px + env)`
  真机 env≈34 → **42px**（整段 safe-area 垫在胶囊下再加 8px = 双重避让）。
- 规范（FabBar `.padding(.bottom, 21)` + `.ignoresSafeArea(.bottom)`；codefronts
  `bottom:22px`；HIG 不公开数值）：iOS 26 浮动层**固定贴屏幕物理底 ≈21pt、不参与
  safe-area**；home indicator ~13pt 落在胶囊下方留白内。
- 落地：token `space.floatingBottomInset=21px` → `--shell-floating-bottom-inset`；
  消费点统一 = nav 胶囊 pb + 4 个 session composer + `SessionInputDrawer`
  （`max(21px, navSpace + 0.25rem)` 结构）；`--composer-gap` env 抵消项退役；
  nav 测高 102 → 81px（Chromium env=0）。
- 保留 env 的边界（刻意）：`.msheet`（10+env）、内容尾部留白、AuthGate /
  文件预览全屏层。

### 4. 文档与探针
- `redesign-v2.md` §6.21 追加底距规范统一段；`design_spec.md` 移动 .tabbar 通栏
  规格退役；`frontend-notes.md` 新增 §36；`tokens.json` 新 token。
- `scripts/probe-v2-m11-mobile-nav.mjs`：胶囊底距 21px / composer 21px / 文件页
  滚动链四断言。26 pass。

## 验证（全绿）

- web 单测 1111 pass / 0 fail（pre-commit 内跑）
- typecheck（api/shared/web）绿；format:check / lint 0 warning
- 探针 26 pass；e2e mobile-nav 6 + file-browser 2 pass
- `node scripts/ar-verify-css.mjs`（206750 bytes，text/css 正常）；tokens 机检 0/0
- pre-commit 全门禁 passed

## 关键决策（不可丢）

1. **浮动层底距 = 固定 21px，不叠加 env**（单层避让，与 frontend-notes §1 同源铁律：
   同一方向 dvh/env 二选一；浮动层同理）。
2. 无 safe-area 设备同样 21px（原生在这些形态也是固定边距，不贴 0）。
3. 浮层之上的元素（composer）用 `max(固定底距, navSpace+间隙)`——nav 测高已含自身
   底距，不要再加 env 抵消项。
4. glisse 视觉主导移动 tab bar = 设计包通栏规格退役（文档已先行）。
5. design-reviewer API 故障三次 → 自审替代（已对照 rg 全仓核对消费点，遗漏 0）。

## 下一步

- **真机一次性验证（交用户，PWA 必须双跳两次）**：
  1. 玻璃质感（frost + rim 高光）深浅两态；Tab spring 滑动 / lift lens 按压。
  2. **胶囊底距与 iOS 原生浮动 tab bar 一致（约 21px）**，滚动避让空间随之收敛。
  3. 文件页可透视胶囊背景，滚到底尾行不被胶囊遮挡。
  4. project scope 会话现场 / 桌面端无 tabbar（不变）。
  5. composer 距底同口径 21px；键盘弹起间距正常；有 nav 时落 nav 顶上方 4px。
  6. 折射缺席（WebKit）确认为可接受折扣。
- **下一批次（已入 inbox，待用户发令后先写设计文档）**：iOS 顶部导航质感——返回
  按钮（‹ + 手势返回）、导航栏玻璃 pill 按钮组、大标题滚动收缩；复用 glisse
  `Glass`/`Button` 还是自绘待拍板；范围（全部顶部一次到位 vs 先工作台行 1）待定。
- 挂账：项目/插件 L1 页滚动死角统一治理（spacer 方案推广）；hub 写面接口
  （等用户发令）；clone 功能真网手动验证清单；IME 诊断通道观察期。

## 阻塞 / 风险

- 无阻塞，工作区干净（`177e8fd7`）。
- design-reviewer / code-reviewer subagent 本 session 三次 `API Error: unexpected EOF`
  ——环境故障，遇到时降级为主 agent 自审并记录。
- glisse 1.0.x 迭代快（三天两版）：exact 锁定，勿随意升级。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e 正确姿势：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`。
- web 跑 prod preview（ar-dev-web.sh），api dev；改 web 后必跑 CSS 硬闸。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准
  `git add && git commit`（禁 `--git-dir` / `git commit <paths>`）。
- 真机 env 值：iPhone safe-area-inset-bottom ≈34px；Chromium 探针 env=0（差异属
  预期，验证几何契约用探针，视觉/位置感受交真机）。

## 提醒

- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。

最后更新：2026-12-01 19:43 / 触发原因：底部 TabBar 批次 commit（177e8fd7）
完成，里程碑收尾。
