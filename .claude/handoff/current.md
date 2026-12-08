# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-08 06:20（**组头去 Toolbar + glisse 优先第一批**代码完成、
> 全门禁 / 1130 单测 / 探针 / e2e 全绿；改动**待提交**，push 待用户点头。）

## 一句话状态

用户两条诉求收口：① 桌面左栏会话组头的 glisse `Toolbar`（36px 玻璃胶囊）换成两个
**20×20 无底图标按钮**，「＋」直接作 `ActionMenu` trigger（Radix 原生锚定/aria/回焦，
手工坐标锚点与 DOM 注入全删）；② 建立「glisse 优先」规范（`design_spec §4.10` 映射表 +
例外清单 + Button 档位映射），完成第一批试点：桌面 `confirm / prompt` → glisse
`Dialog` + `Button`（prompt 另用 `Input`），`rename` 双端 → glisse `Dialog`。
glisse 1.0.1 → 1.0.2（用户指定新版本）。

## 本 session 焦点（第三轮复看 + glisse 优先第一批，已收口）

1. **组头**：`instance-area.tsx` `SideGroupHeader` 去 `Toolbar`/`toolbarRef`/`plusButton()`/
   `useLayoutEffect` 锚点/隐藏 trigger/rAF 手动回焦；两个原生 button 共用
   `groupHeaderIconButtonClasses`（`shell-primitives.tsx` 新导出）；「＋」`disabled={create.isCreating}`
   另缀 `disabled:opacity-50`。`workbench-side.tsx` 历史视图返回箭头同款。
2. **对话框**：`confirm-dialog` / `prompt-dialog` 桌面分支 glisse `Dialog`；`prompt` 的 value
   受控化（删 `document.querySelector("[data-prompt-input]")`），预填用渲染期状态调整
   （`wasOpen` 模式，否则 autoFocus 的 `select()` 落在空值）；`rename-dialog` 双端 glisse
   `Dialog`，移动端聚焦 shim 改 ref callback 作 state（frontend-notes §14）。
3. **按钮档位**：`accent` = `filled` + `tint="var(--primary)"`；`default` = 玻璃默认（无
   tint/variant）；`danger` = 只传 `destructive` 不叠 tint。
4. **分支语义未破**：`tone="default"` 的中性确认（`files.discard`、MCP follow-up「发送」）
   保持中性玻璃按钮，不是主蓝。
5. **规范文档**：`design_spec §4.9`（组头 20×20）+ **§4.10 新增**（映射表 + 禁项 + Button
   档位映射）；`redesign-v2` §6.42 新增「组头 Toolbar 修正」+「同批 code review 收口」；
   `.claude/rules/frontend.md` 首条「glisse 优先」。

## 关键决策（不可丢）

1. **Toolbar 不用于侧栏组内动作**：Toolbar 是 macOS 窗口工具栏语义（36px 共享玻璃胶囊），
   会把 20px 组头撑高、视觉重量压过 13px 组标题。HIG `sidebars.md`：组头 = 小标题 + 留白 +
   贴行轻量字形按钮；20×20 = HIG desktop 控件最小档（对齐 `.clps` 先例 frontend-notes §31）。
2. **「＋」直接作 ActionMenu trigger**：桌面 Radix `align="end"`（右缘对齐、向左展开、不越栏）；
   移动 MobileSheet。⌘N 布尔 atom + `createMenuTarget` 派生认领零改动。
3. **glisse 优先 ≠ 全量替换**：例外清单已登记（富选择器 OptionMenu / 满宽就分段 `.segc` /
   侧栏导航 / 行原语 `.srow2` / MobileSheet 手势物理 / 20–24px 密集图标按钮）。
4. **主蓝单源**：glisse `--lg-fill` 是 #08f，app `--primary` 是 #007aff → filled 主按钮必须
   显式 `tint="var(--primary)"`；danger 不叠 tint（否则变「玻璃底 + 红字」）。
5. **glisse 1.0.2 豁免依据 = 用户显式指令**（`supply-chain.md` 七天窗口），不是「成熟库常规
   迭代」；运行时改动已逐项核对（corner-shape 默认 round / `--lg-off` 项目未用 Switch /
   squircle 折射已回归）。
6. 前几轮决策继续有效：行原语不迁 `ListRow`、组头在行列表外、选中 = `.selrow` 胶囊、
   侧栏不加分组卡、移动端组头与移动 sheet 形态不动。

## 进度

- 已完成（工作区未提交）：
  - 产品：`instance-area.tsx`、`workbench-side.tsx`、`shell-primitives.tsx`、
    `confirm-dialog.tsx`、`prompt-dialog.tsx`、`rename-dialog.tsx`、`mcp-app-card.test.tsx`、
    `action-menu.tsx`（仅注释）。
  - 依赖：`web/package.json` + `bun.lock`（glisse 1.0.2）。
  - 文档：`design_spec.md`（§4.9 / §4.10）、`redesign-v2.md`（§6.42）、`rules/frontend.md`。
  - 探针/e2e：`probe-desktop-tri-column-firstline`（G1/G3/G5/G6–G10 + G19 时序加固）、
    `probe-v2-m9-c-shortcuts-approval`（Esc 后等菜单清零）、`probe-v2-m5-sheets`（prompt
    改 `input[aria-label="恢复会话"]`）、`probe-*` 六套定位更新、`e2e` 四套注释/定位。
- 验证（本轮最终）：
  - `format:check` 599 files 全过；`lint` 0 warning / 0 error；`typecheck` api+shared+web 全过。
  - 单测 **1130 pass / 0 fail**（3487 expect，64 files，22.7s，cgroup 2G）。
  - `ar-verify-css` ✓（CSS link 1、215438 bytes、`text/css`，新 utility 已落盘）；
    `ar-verify-tokens` 0 违例（HEX / 裸色阶 / 字号 / 圆角散值全 0）。
  - 探针：`desktop-tri-column` ALL PASS ×3（含 G19 0.983）、`m5-sheets` 94/94、
    `m9-c` 17/17、`project-row-menu` ALL PASS、`spring-overlays` 19/19、
    `button-press` 7/7、`m9-b` 21/21、`chat-focus-header` ALL PASS、
    `session-meta-sync` 8/8。
  - e2e（4G）：`desktop-side` 6/6、`file-browser` 2/2、`drag-source` 1/1、
    `terminal-session` 1/1、`codex-history` 2/2（首跑失败是并发时段性问题，复跑绿）。
  - **补充回归（2026-12-08 收尾）**：glisse `Dialog` 渲染原生 `<dialog>`、**默认不写
    `role` 属性** → 所有用 CSS 属性选择器 `[role="dialog"]` 定位确认框的探针命中不到。
    已修两处：`probe-settings-pi-dialog.mjs`（`overlayCount` + Part 8 → `dialog.lg-dialog[open]`，
    81/81）、`probe-checkpoint.mjs`（嵌套确认框 → `dialog.lg-dialog[open]` 限定内层，17/17）。
    逐一核过其余 `[role="dialog"]` 用法均指向未迁移的 Radix 浮层（PagesRootDialog /
    ImageViewer / PushDialog / RuntimeConfigDialog / MobileSheet），不受影响。
- **design review 收口（2026-12-08）**：design-reviewer 报告 12 条，逐条核证后落地 5 项，
  1 项按用户要求撤回：
  - **已撤回（用户指示）**：`index.css` 的 `.lg-dialog { --lg-dialog-radius / --lg-scrim }`
    覆写——glisse 默认圆角 26 / 遮罩 .2 与项目 28 / .4-.45 的差异**先保留默认值**，
    等用户看过真机再决定是否覆写；对应 computed 断言一并撤除，spec §7.8 / redesign-v2 /
    frontend-notes §46 均改为「待用户确认」。
  - **已落地**：① prompt 桌面 glisse `Input`（40/20）→ `.kfield`（38/14，与 rename 同源）
    **← 用户尚未批准，待解释后决定去留**；② `tone="danger"` 传 `dismissible={false}`
    （HIG alerts + `role="alertdialog"`）；③ 组头触屏热区四向 4px → 纵向 4 / 横向 2
    （`.ghead` gap 6 下相邻钮原重叠 2px）；④ 20×20 控件 `rounded-md`(12) → `rounded-thumb`(10)；
    ⑤ 过期注释（Radix exit 动画）改述。
  - **记录不改**：hover 轻底保留（`.clps` 无底为历史遗留）；会话段 plus = Phosphor、项目段
    `.plus` = CSS 字形但同为 ink-2（review「颜色不同」不成立）；裸串导出不包 cn。
  - 探针 `probe-settings-pi-dialog` 只保留 `role=alertdialog` 一条新断言；
    连带修正 `e2e/file-browser` 删除确认定位（danger → alertdialog，改 `dialog.lg-dialog[open]`）；
    `probe-replay-cache-cleanup` 是移动视口（MobileSheet）**不改**。

## 待办

1. **提交本轮改动**（`git add` 指定路径，排除未跟踪 `.claude/skills/gen-ui/`；尾行
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`）——**需用户点头**。
2. **交用户真机验收**；push 需用户明确点头（此前 5 个 commit 均未 push）。
4. 已知遗留（记录不阻断）：`contextMenuAlign` 零消费（待后续批统一清理）；
   `DetailBackBar` 桌面 page 档 44 热区；组头 chevron 旋转语义不同；`shadow-black/40`
   存量裸色阶；移动面板 nav h1 与内容 h1 并存；批A 存量探针 `.frow` 选择器过期；
   MoveSheet `.mvrow` 迁入单源；`utils.ts` twMerge rounded 组未含 `"tile"`
   （`--radius-tile` 已存在，`mobile-projects-home` 有 `rounded-tile` 消费）。

### 真机验收清单（本轮）

① 桌面左栏组头：两个小图标（时钟 / ＋）贴在 13px 组名右侧，**无玻璃胶囊、无 36px 高**，
   行高比上一轮明显收窄；历史视图返回箭头同款大小。
② 点「＋」：菜单从按钮右缘向左展开、不越出侧栏；按 Esc 关闭后键盘焦点回到「＋」。
③ 桌面确认框（删文件 / 放弃未保存改动 / 重命名）：玻璃材质弹窗，两个并排按钮；删除 = 红，
   「放弃改动」= 灰色中性（**不是蓝主按钮**）。
④ 桌面「新建会话 / 恢复会话」输入框弹窗：自动聚焦且**原有名字全选**，回车确认。
⑤ 移动端 rename 弹窗：**不自动弹软键盘**；移动 prompt / confirm 仍是底部 sheet。
⑥ 深浅两态下三处对话框材质与主蓝观感正常。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；`run-e2e.ts` 只接受一个 spec 路径位置参数。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- **mock 完备性**：mock `/api/overview` 必须同时 mock `/api/sessions/stream` WS（同源帧）。
- **glisse 内部**：`.lg-button[data-tint]` 只拿 tint 当文字色、背景仍玻璃；`filled` 才把
  tint 当底色；`[data-destructive]:not([data-tint])` 才吃危险红；`.lg-dialog-actions > *{flex:1}`
  两个按钮等宽并排；`Dialog` 的 `dismissible` 决定 role 是否 `alertdialog`。
- glisse 样式表 unlayered：覆写几何/材质必须进 index.css unlayered 区（§38/§42）。
- 聚焦会话行也带 `.selrow`（探针断「非选中行透明」须排除 `.selrow`）。
- commit 标准 `git add <paths> && git commit`；**不含**未跟踪 `.claude/skills/gen-ui/`。

最后更新：2026-12-08 09:40 / 触发原因：design review 收口——glisse Dialog 圆角/遮罩对齐项目
浮层档、prompt 字段统一 `.kfield`、danger 确认改 alertdialog、组头热区去重叠；全门禁 /
1130 单测 / 探针（settings-pi 84、checkpoint 17、m5 94、tri-column ALL PASS、
replay-cache 4/4）/ e2e（file-browser 2/2 抖动后复绿、codex-history 2/2）全绿；
等用户点头提交。

## 提醒
- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。
