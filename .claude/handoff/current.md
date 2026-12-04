# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-05 04:17（**批⑦ 四点反馈 + 同日两点补正** 共 5 commit 已完成：
> `aab38cca` `4175ac01` `2cc3df5a` `d3bdb0b2` `2dfae702`；门禁 / 单测 1127 / 探针 /
> e2e / CSS+tokens 机检全绿。**未 push**。）

## 一句话状态

批⑦收口：①`/files` 两类行 + 桌面项目/会话列表统一 Apple 列表图标列（信息零丢弃）；
②工作台返回改 pop-first + 转场升级「深度档 + 栈方向」双条件（进入左滑、返回右滑）；
③图标四份重复实现收口为 `IconTile` / `InstanceTile` 单源（规格一套、尺寸跟面分档
page 29 / panel 20 / compact 17）；④桌面设置/文件/插件一级标题 26/32。同日补正两点：
**图标独立成列跨行型对齐**（含「..」行占图标槽）+ **分隔线右端内缩**。门禁全绿，
**下一步 = push + 交用户真机验证清单**（见下）。

## 本 session 焦点（批⑦，已收口）

1. **图标单源**：新增 `web/src/components/shell/icons/icon-tile.tsx`（`IconTile` 具名色 +
   图标 / `InstanceTile` 会话类型 → 图标底色唯一映射）。删除 settings-dialog 的
   `rowIcon`/`providerTile`、plugin-tile 内联块、mobile-projects-home 的 `activityRowIcon`、
   桌面侧栏 `.dicon` 裸图标四份实现。
2. **三档自适应**：`.sicon` 用 `--sicon-size` / `--radius-sicon` 局部变量 + `[data-density]`
   覆写；`.frow .sicon` 默认 panel，`[data-density="page"]` → page，`[data-desktop-inspector]`
   → compact。字形按比例派生（线性 0.586 / 品牌件 0.655），不逐档写死。
3. **`/files` 列表**：`.gfrow` / `.gfile` 统一 29px 白字方块；删 `.ic.off` 状态色（运行态归
   `.live`）；项目名 / 统计副行 / `● x/y` / 文件名 / mtime / hidden / git badge / 箭头 /
   行菜单 / 只读根语义全部保留。
4. **桌面两列**：侧栏项目行/会话行、`instance-area`「全部」列表 = panel 20；检视器文件树 =
   compact 17；文字列零位移。
5. **返回方向**：`mobile-workbench.tsx` header 与边缘手势从 `navigate({to:"/projects"})`
   （push）改 `backNav(...)`（`useWorkbenchBack` pop-first）。`lib/view-transition.ts` 的
   `isDeepPagePath` → `pageDepth` 0/1/2，方向 = 栈索引变化，深度方向一致才播。
6. **桌面大标题**：`MainPageShell` + `SettingsMainPage` h1 → `text-large-title-compact`（26/32）。
7. **图标独立一列（同日补正①）**：根层卡行 `.gfrow`/`.gfile` 与子目录树行 `.frow` 统一
   「行内距 16 + 图标 + gap 12」→ 图标/文字跨行型同 x（桌面 286/327、移动 32/73）；
   `ParentDirRow` 补 `IconTile color="blue" icon="project"`（「..」占图标槽）；文件树 page 档
   通栏 `border-top` 改 `::before`（57/16）。
8. **分隔线右端内缩（同日补正②）**：iOS grouped list 线只走内容区、两端不贴边——
   项目页行分隔 div 去掉 `-mr-3`（止于内容尾缘，距卡缘 12）；`.sgroup .setrow::before`
   右端 `0 → 16`；`/files` 桌面右端 `0 → 16`、移动卡行 `-16 → 0`（卡自身 padding 16）。

## 关键决策（不可丢）

1. **图标规格一套、尺寸跟面分档**（用户拍板）：不做全站 29px；page 29/10、panel 20/7、
   compact 17/6，字形比例派生。默认 page = `.sicon` 原行为，设置/插件/项目页零变化。
2. **图标只表达类别，不携带状态**：`.gfrow` 删 `.off` 灰底；状态归副行 + `.live` 计数/徽章。
3. **图标是独立一列，跨行型对齐**（用户原话「图标理应是单独列的」）：同页不同结构的行必须
   同图标 x / 同文字 x；「..」上一级行仍占目录图标槽，不得裸文字起头。
4. **分隔线两端都不贴边**（用户原话「苹果规范中，分割线是不会触碰到右边缘才对的」）：
   左 = 内容内距（+ 图标列），右 = 内容尾缘；`.sgroup` 与 `/files` 同口径。
5. **返回 = pop 不是 push**：动画层没问题，是历史栈语义错。深链 index=0 fallback push 时，
   深度档守卫保证不误播 forward。
6. **方向判定双条件**：栈方向（`__TSR_index`）与深度方向（`pageDepth`）必须一致；同档横切 /
   方向冲突一律瞬切。`/projects/$key` 现在是 level 1（此前瞬切 → 现 forward，用户原观察即此）。
7. **`.frow` 行高不改**（与计划的偏离）：图标在行内居中，行高仍由面密度档决定；只有检视器
   compact 17 方块无需变。已记 redesign-v2 §6.36。

## 进度（已完成）

- 5 commit（本地 main，**未 push**）：
  - `aab38cca` feat(web): IconTile 共享图标原语（按面分档）+ 文件与桌面列表统一图标列
  - `4175ac01` fix(web): 工作台返回改 pop-first + 转场深度档模型
  - `2cc3df5a` feat(web): 桌面一级页大标题 26px
  - `d3bdb0b2` docs+test: 设计规格 + 探针跟随（图标三档 / 深度转场 / 桌面大标题）
  - `2dfae702` fix(web): 文件图标独立成列 + 分组列表分隔线右端内缩
- 门禁：format / lint 0/0 / typecheck / 单测 **1127 pass**（cgroup 2G）/ tokens 0 违例 /
  CSS 落盘闸通过（每 commit 均跑）。
- 探针：`probe-icon-tile` **50**（含两跳子目录对齐 + 树行分隔 57/16）、
  `probe-grouped-list-seps` **11**（设置/插件 right 16、项目页线止于行内容右缘且距卡缘 ≥8）、
  `probe-push-transition` 21、`probe-mobile-projects-home` 26、`probe-surface-density` 36、
  `probe-v2-m9-d-desktop-pages` 68、`probe-optical-alignment` 13、`probe-mobile-motion` 43、
  `probe-v15-batch4-desktop` 60、`probe-inspector-row-menus` 全通过。
- e2e：`file-browser.spec.ts` 2 + `mobile-nav.spec.ts` 6（4G cgroup）。
- 文档：design_spec §7.8/§7.10（+ line 113 推入页表单条目）/§7.1/§7.9/§7.11 更新；
  redesign-v2 §6.36 决策日志 + 同日「追加反馈」小节。

## 待办

1. **push 5 个 commit 到 origin/main**（用户此前流程：收口后 push；**外发动作，需用户确认**）。
2. **真机验证清单（下）交用户**——通过后收口本批。
3. `.claude/skills/gen-ui/` 未跟踪、非本任务文件，未提交（保持现状）。

### 真机验证清单（批⑦）

① `/files`（桌面 + 移动）：项目目录行与散文件行行首都是 **29px 彩色圆角方块 + 白色实心
   图标**（项目蓝 / 文件灰）；**图标与文字各自成一列，进入子目录后图标 x / 文字 x 不跳**，
   「..」上一级行行首也有图标；分隔线从图标列右侧起、**右端内缩不贴卡缘**；**项目统计副行、
   `● x/y` 计数、文件名、相对 mtime、hidden 标记、git 徽章、箭头、行菜单一个都不能少**。
② 桌面左栏：项目行与会话行行首 **20px** 彩色方块；检视器文件树 **17px**；文字位置不跳。
③ 移动端：**点项目行进入工作台 = 新页从右滑入**；**返回（左上「项目」钮与左缘右滑手势
   一致）= 新页向右滑出、上一页从左侧回来**。工作台内进会话仍为进入方向。
④ 桌面设置 / 文件 / 插件：左上角一级标题明显大于行文本（26px），三页标题高度一致。
⑤ 深链直接打开工作台后返回：正常回到项目页（无反向动画错乱）。
⑥ 项目页两张卡 + 插件页两个列表 + 设置页列表：**分隔线右端都不触碰卡/组右缘**。

## 需要留意的回归面

- `pageDepth` 取代 `isDeepPagePath`：新增 push 页路由时必须同步档位表（`lib/view-transition.ts`），
  否则该页不播转场或误判同档。
- `IconTile` 只在非 page 档落 `data-density`；新消费点若要 page 默认档不要传 density。
- `.sicon > .tile-glyph{,-brand}` 定尺寸 + `flex:none`（WebKit 无显式尺寸会收缩到 0）。
- 文件树依赖祖先选择器分档：新容器若既无 `[data-density="page"]` 也无
  `[data-desktop-inspector]`，会落默认 panel 档。
- 文件树 page 档分隔线已从 `border-top` 改 `::before`（依赖 `position: relative`）：新增相邻
  组合（再包一层 host）时要同步补四种选择器组合，否则线丢失。

## 阻塞 / 风险

- 无阻塞。真机未验证的残余风险：`/projects → /projects/$key` 由瞬切变 forward 的观感；
  VT 快照在长文件列表的开销；Radix 浮层退场瞬间被快照定格一帧（沿用批⑥ 记档）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G 且 **run-e2e 只接受 spec 路径
  位置参数**（`bun run e2e mobile-nav.spec.ts`），`--grep` 不支持；改 web 后必跑
  `scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证（DOM 几何/computed）。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By: Claude Opus 5.5。

最后更新：2026-12-05 04:17 / 触发原因：批⑦ 四点反馈 + 同日两点补正收口（5 commit + 门禁/探针/e2e 全绿，待 push 与真机验证）。
