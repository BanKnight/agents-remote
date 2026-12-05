# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-05 17:00（**批A 补正四点收口**：返回栈 replace / 一级导航玻璃 /
> 骨架同形 / 技能卡 chip；门禁 / 1127 单测 / 探针 / e2e / CSS+tokens 全绿，1 commit
> 待提交。**未 push**。下一步 = 交用户真机验收批A（含本批补正）；通过后才开批B。）

## 一句话状态

批⑧ 批A 完成并补正四点：**列表全站单源**（`.sgroup/.setrow` + `ListGroup/ListRow` 一套
实现）+ **文件列表统一 plain**（去卡、去双层内距、图标独立成列）+ **双行行规格**（插件页
两列表 45 → 61px）+ 补正：**会话间切换只 replace**（返回一步回项目页）、**底部一级导航
玻璃改工具栏配方**（blur 16 / saturate 1.5）、**加载骨架与真实行逐层同形**、**技能卡来源
chip 去「来源:」前缀**。批B（Git / Wiki / Pages Apple 化）待真机通过后开工。

## 本 session 焦点（批A，已收口）

1. **列表单源**：`ListGroup`（plain 默认 / grouped 设置插件）+ `ListRow`（icon/title/
   subtitle/value/meta/chevron/actions）内部渲染 `.sgroup/.setrow/.sicon`；12 处消费面
   迁入；文件专用三套样式删除。
2. **横向内距由「面」决定**：`--row-inset` 面层声明（panel 16 / page 移动 16 桌面 20 /
   compact 14），行 padding、分隔线两端、非行内容共用；容器零水平 padding——修移动
   `/files` 子目录「外层 px-4 16 + 行内 16 = 图标 x32 vs 侧栏 16」的双层内距。
3. **行高 = min-height + padding-block**（page 44/11、panel 36/8、compact 31/7）；按压 =
   背景高亮不缩放；hover 仅 hover-capable。
4. **双行行规格（用户追问「插件页两个列表非常拥挤 / 列表没有小中大规格」）**：
   tokens `size.subtitle`（下限 60 / 内距 8 / 行距 3），CSS `.sgroup:not(.plain)
   .setrow:has(.d2)` 按内容自算——插件 MCP / 技能卡 45 → 61px；单行行零变化
   （设置 44、市场命中行 44）。参考 Files app（大双行）vs App Store/设置（中单行）。
5. A5 探针全部跟随（见下）；`probe-loading-states` Part 5 的独立 LoadingBlock 断言
   过期 → 改断 ChatSkeleton（产品 2026-10-10 已换代）。

## 关键决策（不可丢）

1. **文件列表 = plain（无外围容器）**（用户拍板）：根层卡壳退役；根层 / 子目录 / 侧栏 /
   检视器同一种行形态。
2. **同一面一个横向内距**（用户原话「外边距做法参考苹果标准，不要变来变去」）：
   值由面档决定，不由列表决定；容器不得叠加 padding。
3. **列表只有一份实现**（用户原话「这些都是相同列表，理应只有一份实现」）：新列表一律
   `ListGroup`/`ListRow`，禁止再写一套 `.xxxrow`。
4. **行规格的第二维是内容形态**：面档只管单行行；双行（有副行）自适应增高，判据是内容
   （CSS `:has`），不是调用方传参。**禁止把双行内容压进单行固定高**。
5. **双行数值**：page 档双行 = 60 下限 / 8 内距 / 3 行距（Apple subtitle cell ≈ 60pt）；
   实测 61（17/23.8 + 3 + 13/18.2 + 16）。

## 进度（已完成）

- commit（本地 main，**未 push**）：
  - `1ea5eb90` feat(web): 列表原语单源 + 文件列表统一 plain + 双行行规格
  - `a16360d9` docs+test: 列表单源规格 + 探针/e2e 跟随
- 门禁：format / lint 0/0 / typecheck / 单测 **1127 pass**（cgroup 2G）/ tokens 0 违例 /
  CSS 落盘闸通过。
- 探针全绿：`probe-icon-tile` 58、`probe-grouped-list-seps` 14（新增：设置单行 44/0 零
  变化 + 插件双行 61/8/3 + 单行 44）、`probe-surface-density` 35、`probe-optical-alignment`
  13、`probe-loading-states` 13（Part 5 改断 ChatSkeleton）、`probe-v2-m9-d-desktop-pages`
  68、`probe-v15-batch4-desktop` 60、`probe-inspector-row-menus` ALL PASS、
  `probe-stagger-entry` 11、`probe-mobile-motion` 42、`probe-mobile-projects-home` 26。
- e2e：`file-browser.spec.ts` 2/2、`git-diff.spec.ts` 2/2、`mobile-nav.spec.ts` 6/6（4G cgroup）。
- 文档：design_spec §7.9 新增「行内容形态是第二维」；redesign-v2 §6.37 批A 决策日志。

### 批A 补正四点（2026-12-05 下午，待提交）

1. **返回栈**：`useWorkbenchNavigate` 按「当前是否在 `/session/`」决定 replace——会话间
   切换不再堆 history（探针：project → A → B → 一次返回直落项目页）。
2. **一级导航玻璃**：`index.css` unlayered 覆写 `.lg-tab-bar > .lg-tab-bar-glass.lg-glass`
   的 `--lg-glass/--lg-blur/--lg-saturate` = 工具栏配方（实测 blur 16 / saturate 1.5）。
3. **骨架同形**：插件 home / 市场 / 来源骨架补 `.sicon` / `.d2` / `.url` / `.r3`；
   `ListRowSkeleton` marker 改 `.sicon`；`probe-loading-states` Part 4b 断几何同形。
4. **技能卡 chip**：去「来源:」前缀（i18n `plugins.skillSourceChip`），详情页保留前缀。
- 探针新增断言：`probe-mobile-nav-header` 81 pass（含返回栈 + 玻璃）、
  `probe-v2-m11-mobile-nav` 28 pass（导航玻璃配方）、`probe-v2-m6-plugins` 131 pass
  （chip 纯值）、`probe-loading-states` 17 pass（骨架几何）。

## 待办

1. **交用户真机验收批A**（清单见下）——通过后才开工批B。
2. **push 待确认**（批⑦ 5 个 commit + 批A 2 个 + 补正 1 个，共 8 个；外发动作，需用户点头）。
3. 批B：B1 Git 面板 / B2 Wiki 面板（搜索框迁 AppSearchField）/ B3 Pages 面板（补移动
   添加入口）/ B4 文档 + `probe-tool-panels-apple.mjs`；MoveSheet `.mvrow` 迁入单源归批B
   （需先定 sheet 面内距契约）。

### 真机验收清单（批⑧ 批A）

① **插件页**（移动 + 桌面）：MCP 列表与技能列表每行明显更高（~61px），名称与副行之间
   有呼吸、不再贴着分隔线；行首 29px 图标、组卡圆角与分隔线不贴右缘。对比设置页：
   设置行仍是紧凑 44px（不该变高）。
② `/files`（移动 + 桌面）：根层无外围卡片；项目行 / 散文件行 / 进入子目录后的行 / 「..」
   上一级行，**图标 x 与文字 x 完全一致**（不再有侧栏与全局文件的错位）；分隔线从图标列
   右侧起、右端不贴边。
③ 插件市场 / 来源 / 更新清单页：卡片行同样变高、两行文本不挤；单行行（如「市场 · 安装」）
   仍是 44 紧凑。
④ 桌面侧栏与检视器：行密度不变（36 / 31），分隔线仍在内容区。
⑤ 任一列表行按下：背景高亮、不缩放。
⑥ **底部一级导航**：玻璃明显变「磨砂」——只能模糊看到下方内容色块，不再能看清文字；
   浅深两态都成立。
⑦ **工作台会话切换**：项目页 → 会话 A → 会话 B → 会话 C，点一次「‹ 项目」直接回项目页，
   不再逐个会话回退。
⑧ **技能卡右上角 chip**：只显示来源值（如 `anthropics/skills` / `本地`），无「来源:」；
   点进技能详情页，「来源:」标签仍保留。
⑨ **插件页加载**：刷新 /plugins 时骨架与真实行同高同列（图标方块 + 双行文本条），数据到达
   时零跳变。

## 需要留意的回归面

- `--row-inset` 是面层变量：新容器若既无 `[data-density="page"]` 也无
  `[data-desktop-inspector]`，落默认 panel 16；**容器加水平 padding 会再次造成双层内距**。
- 双行规格靠 `.d2`：新双行卡若副行不用 `.d2`（例如自造 `.desc`），不会自适应增高。
- `.sgroup:not(.plain) .setrow` 单行仍固定 44 + padding 0：新增 grouped 行若有副行必须用
  `.d2`，否则被压扁。
- 拖拽宿主打断兄弟链：分隔线依赖四种 `+ .setrow-host` 组合选择器，新增包裹层要补。

## 阻塞 / 风险

- 无阻塞。真机未验证的残余风险：插件行 61px 在窄屏 + 长副行（两行钳制）下的观感；
  双行规格目前只由 `.d2` 触发（`.st` 的 grouped 行罕见，未纳入）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内 CSS 后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`；
  build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；**run-e2e 只接受一个 spec 路径位置参数**。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By: Claude Opus 5.5。

最后更新：2026-12-05 17:00 / 触发原因：批A 补正四点收口（返回栈 / 导航玻璃 / 骨架同形 /
技能卡 chip；门禁 + 探针 + e2e 全绿，待提交与真机验收）。
