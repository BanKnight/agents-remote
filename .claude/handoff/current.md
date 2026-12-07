# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-07 16:19（**桌面左栏按「最贴合苹果」定案：撤回分组卡外壳**；
> 全门禁 / 1130 单测 / 相关探针 / e2e 复绿；改动**待提交**，push 待用户点头。）

## 一句话状态

用户二次复看先要求「项目 / 会话列表带分组卡父容器」，当日实现后经追问「苹果怎么做」
「如果我想要最贴合」明确改选**最贴合苹果**：桌面左栏**不加分组卡**——项目行与各组会话行
直接铺在侧栏材质（`--bg-sidebar`）上，靠组小标题 + 组间留白分组，选中 = `.selrow` 胶囊；
卡壳 CSS 段、`--bg-sidebar-card` 变量与 `bgSidebarCard` token 全部撤回，文档与探针同步改写。

## 本 session 焦点（反馈⑤二轮 → 最贴合回退，已收口）

1. **组件**：`workbench-side.tsx` 项目行、`instance-area.tsx` 置顶组 / 每组会话 / 已了结
   子列表均移除 `ListGroup variant="grouped"` 包裹，行恢复裸行；`animate-stagger-rows`
   挂回组内行容器 `div`；组头、空组引导文案、`ProjectRowMenu`、折叠全部保留。
2. **CSS**：`v2-primitives.css` 删除整段 `.sgroup:not(.plain):has(> .srow2)`（卡壳几何、
   卡底、分隔线、`.selrow` 圆角 0、按压不缩放、hover overlay）；`index.css` 删两行
   `--bg-sidebar-card`；`tokens.json` 删 `color.neutral.bgSidebarCard`。
3. **文档**：`design_spec.md` §4.9 两条卡方案 bullet 换为「侧栏不加分组卡（最贴合苹果）」
   决策（依据 HIG `sidebars.md`）；`redesign-v2.md` §6.42 末尾改为「二次复看补拍与回退」
   （过程 + 当前实现 + 保留项 + 探针）。
4. **探针**：`probe-desktop-tri-column-firstline` G11–G21 改写为无卡结构断言——G11 无
   `.sgroup` 外壳 / G12 项目行不被卡包裹 / G13 行与栏内容同列 / G14 会话行裸铺 /
   G15 组头在行外 / G16 非选中行透明（注意：当前聚焦会话行同样是 `.selrow`，要挑
   `:not(.selrow)` 的行）/ G17 选中 = `--fill-selected` 胶囊（圆角 `--radius-tile`）/
   G18 无 `::before` 分隔线 / G19 按压缩放恢复 scale ≈ 0.98。

## 关键决策（不可丢）

1. **HIG 依据**：`sidebars.md` —— 侧栏靠组小标题 + 组间留白分组、选中为持久胶囊；
   grouped 卡属于内容区（内容区底比卡暗），侧栏不是内容区 → 不加卡。
2. **行原语不迁 `ListRow`**：仍是 `.srow2`（保住 70 处 e2e/探针锚点与面板档 15/36 行高）。
3. **组头在行列表外**（`.ghead` / microlabel）；空组只渲染引导文案。
4. **选中 = 胶囊**：`.selrow`（`--fill-selected` + `--radius-tile` 10px），不缩放/不变形。
5. 前一轮五点反馈决策继续有效（glisse Toolbar 原几何、understudy 克隆限定直接子级、
   ⌘N 布尔 atom + 目标派生、历史视图临时态、按钮限宽居中 `sm:` 断点）。
6. **回退不是推翻分组**：项目可折叠、会话按项目分组、组头历史/新建按钮全部保留；
   撤掉的只是「圆角卡父容器 + 行间分隔线」这层外壳。

## 进度

- 已完成（工作区未提交）：
  - 产品：`workbench-side.tsx`、`instance-area.tsx`、`v2-primitives.css`、`index.css`。
  - 设计源：`tokens.json`（删 `bgSidebarCard`）。
  - 文档：`design_spec.md` §4.9、`redesign-v2.md` §6.42。
  - 探针：`probe-desktop-tri-column-firstline`（G 段重写 + G5 understudy 过滤保留）；
    同轮过期修复保留：`probe-desktop-project-row-menu`（外部点击落点 / mock working /
    WS 同源 mock / P4 玻璃材质）、`probe-icon-tile`（等骨架退场）、`probe-settle`
    （移动段选择器/展开态）。
- 验证（最终）：
  - `format` / `format:check` 0；`lint` 0 warning / 0 error；`typecheck` 全过。
  - 单测 **1130 pass / 0 fail**（cgroup 2G）。
  - `ar-verify-css` ✓（CSS link 1、content-type text/css、utility 落盘）；`ar-verify-tokens`
    0 违例；线上 CSS 无 `bg-sidebar-card` / `has(>.srow2)` 残留（curl 实测）。
  - 探针：desktop-tri-column **ALL PASS**（G11–G19 新断言全绿）、project-row-menu 22/22、
    side-projects-scroll 20/20、stagger-entry 11/11、m9-b 21/21。
  - e2e（4G）：desktop-side 6/6、codex-history 2/2。

## 待办

1. **reviewer**：此前 code/design reviewer 因 API 网络错误未产出；本轮为回退 + 文档/探针
   调整，已按同口径人工自审（结构与 HIG 依据一致、无新增样式）。网络允许时可补跑。
2. **提交本轮改动**（`git add` 指定路径，排除未跟踪 `.claude/skills/gen-ui/`）。
3. **交用户真机验收**；push 需用户明确点头（此前 4 个 commit 均未 push）。
4. 已知遗留（记录不阻断）：`DetailBackBar` 桌面 page 档 44 热区；glisse Toolbar item
   视觉高 28；组头 chevron 旋转语义不同；`shadow-black/40` 存量裸色阶；动效时长散值；
   移动面板 nav h1 与内容 h1 并存；检视器 compact 面卡外边距 / SectionTitle 高度仍按 page 档。
5. 批A 存量探针 `.frow` 选择器过期（probe-files-* 系列），后续统一治理。
6. MoveSheet `.mvrow` 迁入单源（待 sheet 面内距契约）。

### 真机验收清单（本轮 · 最贴合苹果）

① 桌面左栏项目行 / 会话行直接贴在侧栏材质上：**无圆角分组卡、无行间分隔线**。
② 分组靠组小标题（项目组名 / 置顶 / 已了结）+ 组间留白识别，层级靠 chevron 与缩进。
③ 当前项目 / 当前会话 = 圆角胶囊高亮（浅蓝底），其余行无底色。
④ 行按压有轻微缩放反馈；深色 / 浅色两态侧栏材质与胶囊观感正常。
⑤ 折叠 / 展开、stagger 入场、右键菜单、组头历史/新建按钮行为与上一轮一致。

（上一轮卡方案验收清单见快照 `20261207-1619.md`；五点反馈与 Git 第三轮见
`20261207-1127.md` / `20261206-2331.md`。）

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；`run-e2e.ts` 只接受一个 spec 路径位置参数。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- **mock 完备性**：mock `/api/overview` 必须同时 mock `/api/sessions/stream` WS（同源帧），
  否则真实帧整体覆盖 overview 缓存，运行数 / 候选列表被真实数据替换。
- **agent「运行中」= working/blocked**（`countsAsRunning` 单源）；`running` 是 terminal 语义。
- **浮层材质** = `--lg-glass` 玻璃 + blur（popover.tsx），不是 `--menu` 实色。
- glisse 内部 aria-hidden understudy 克隆：Toolbar 按钮定位限定直接子级。
- reduced-motion 兜底只压 duration 到 0.01ms；探针断 `duration <= 0.01`。
- 聚焦会话行也带 `.selrow`（探针断「非选中行透明」须排除 `.selrow`）。
- commit 标准 `git add <paths> && git commit`；**不含**未跟踪 `.claude/skills/gen-ui/`；
  尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-07 16:19 / 触发原因：用户拍板「最贴合苹果」→ 撤回分组卡外壳、
改写文档与探针并复跑门禁/探针/e2e，待提交与真机验收。
