# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-05 21:15（**批B 收口**：三面板 Apple 列表化 + review 修复全落地；
> 门禁 / 1127 单测 / e2e / CSS+tokens / 探针 64 断言全绿，**待 commit、未 push**。
> 下一步 = commit 批B → 交用户真机验收批A+批B。）

## 一句话状态

批⑧ 两批实现均已完成：**批A** 列表全站单源 + 文件列表 plain + 双行行规格（已 commit）；
**批B** Git / Wiki / Pages 三面板迁入同一套 `ListGroup/ListRow`（本轮 review 修复完成，
待 commit）——Git 底部 `.gacts` 工具条改 grouped 动作组，Wiki `.wpg` 页行改 plain 行
（`.tgrp` 折叠组头保留交互语义），Pages 行改 IconTile + 完整 URL + auth 徽章 + fsDir 副行。
文档：design_spec §4.4/§4.6/§7.9/§7.10 + redesign-v2 §6.39。

## 本 session 焦点（批B，实现 + review 修复已完成）

1. **B1 Git**：改动行 = 状态字母徽章 + mono 路径 + `.gcount` + ›；提交行 = 信息 / 作者·时间 /
   短 hash + ›；底部 = `ListGroup grouped` 三行（历史 gray clock、提交… blue `git-commit`
   字形、分支 (N) purple git；提交行仅工作区有改动时出现）。
2. **B2 Wiki**：`.wpg` → `ListRow`（purple book + 页名 + slug + 更新时间 + ›）；`.wref` ✦
   留行尾 meta；`.tgrp` 保留为可折叠按钮（`aria-expanded` + 计数 + 箭头），排版对齐 `.sect`。
3. **B3 Pages**：`ListRow` + gray IconTile；标题 = 完整 URL mono（可截断，title 留全文）+
   auth 徽章 shrink-0 inline；副行 `→ fsDir` mono；行尾编辑 / 删除 2×28（`touch:` 44）。
4. **B4**：`scripts/probe-tool-panels-apple.mjs` **64 断言**（几何 / 分隔线 / 双行增高 /
   信息保全 / 长 URL 徽章不被裁 / 折叠交互 / 弹层 / 旧类零残留）；design_spec + redesign-v2。

## 关键决策（不可丢）

1. **Git 状态保留字母徽章，不改成纯色 IconTile**——颜色不能是唯一信息载体（apple-design
   accessibility）；M/A/D/R 字母 + 颜色双编码。
2. **Wiki 组头保留 `.tgrp` 元素**：它是可折叠按钮（`aria-expanded` / 计数 / 箭头），静态
   `.sect` 无交互语义；只统一排版规格（13/400 ink-2 sentence case）。
3. **底部动作 = grouped 列表行**：导航行（历史 / 分支）带 ›，着色动作行（提交…）不带 ›；
   信息与门控零变化；plain 容器内嵌 grouped 卡补首/尾行圆角（特异性覆盖）。
4. **MoveSheet `.mvrow` 推迟**：sheet 不是 page/panel/compact 任一现有面，需先定 sheet 面内距契约。
5. 批A 决策继续有效：文件列表 plain、同一面一个横向内距、列表一份实现、双行是内容第二维。

## review 修复（code + design，本轮已落地）

- 提交图标 `plus-fill` 是实心方块 → 新增 `git-commit-fill`（横线+圆点字形）白名单生成，
  `plus` fill 白名单行移除（`TO_PHOSPHOR` 同步）。
- 底部动作卡首/尾行圆角丢失（plain 归零规则特异性 0,4,0 压过 0,3,0）→ 补
  `.sgroup.plain .sgroup:not(.plain) > .setrow:first/last-child`。
- 动作组空卡 → `hasActions` 门（三个行条件取或，与渲染条件一致）。
- `.meta` 字面量 16 → `var(--row-inset)`；`GitCommitRow` 死 prop `className` 删除；注释漂移全修。
- **Pages 长 URL 裁徽章（P1）**：title 内层改 `flex min-w-0`，URL `truncate` + `title`，
  徽章 `shrink-0`；探针加长 URL fixture + P15/P16 几何断言。
- `.gcount .del` → `--c-danger-text`；`.tgrp` page 面 `min-height:44px`、`.tw` ink-3 → ink-2；
  `.dlg` / `.rel` 对齐 GroupLabel 13/400 ink-2；`ListGroup` 有 ariaLabel 时 `role="group"`；
  `.wref` `role="img"`；Pages 空态补 `px-[var(--row-inset)]`；Pages 行内按钮 `touch:h-11 w-11`；
  `ListRowSkeleton` 占位条改 CSS 面档（page 24/16、panel 20/16、compact 18/13）。
- 原型退役标注：tool-git / ipad-tool-git / mac-tool-git / tool-wiki 顶部注释 +
  components.css `.gacts` 注释（完整原型重绘不在本批）。

## 进度（已完成）

- commit（本地 main，**未 push**）：
  - `fb6a22e3` docs(handoff): 批⑧ 批A 收口状态 + 真机验收清单
  - `757eafac` fix(web): 返回栈 replace + 一级导航玻璃 + 骨架同形 + 技能卡来源 chip
  - `e3e2d1e3` fix(web): TabBar 材质回归 glisse 实现，仅注入 regular 档 blur
  - `1ea5eb90` / `a16360d9` 批A 列表单源两 commit
- 批B 门禁（2026-12-05 21:05 实测）：format:check / lint 0/0 / typecheck / 单测 **1127 pass**
  （cgroup 2G）/ CSS 落盘闸 / tokens 0 违例。
- 批B 探针：`probe-tool-panels-apple` **64 pass / 0 fail**；`probe-loading-states` 17/0；
  `probe-v2-m4-tools-l3` 76/0；`probe-inspector-row-menus` ALL PASS。
- e2e（4G cgroup）：`git-diff` 2/2、`file-browser` 2/2。

## 待办

1. **commit 批B**（标准 `git add && git commit`；**不含** `.claude/skills/gen-ui/` 未跟踪目录）。
2. **交用户真机验收批A + 批B**（清单见下）；push 需用户点头（当前累计 5 个本地 commit）。
3. MoveSheet `.mvrow` 迁入单源（待 sheet 面内距契约）。
4. 原型 HTML 的 Git / Wiki 面板为历史参考（已加退役注释），完整视觉重绘另开批次。

### 真机验收清单（批⑧ 批A，沿用）

① 插件页两列表行明显更高（~61px），设置行仍 44。② `/files` 根层无卡、根层/子目录/侧栏
图标 x 与文字 x 一致。③ 市场/来源/更新清单双行变高、单行仍 44。④ 桌面侧栏 / 检视器密度
36 / 31 不变。⑤ 行按下背景高亮不缩放。⑥ 底部一级导航玻璃为 glisse 材质（blur 16）。
⑦ 会话间切换一次返回直落项目页。⑧ 技能卡 chip 无「来源:」前缀，详情页保留。⑨ 插件加载
骨架与真实行同高同列。

### 真机验收清单（批⑧ 批B）

① **桌面右栏 Git**：工作区改动行 = 字母徽章 + 路径 + `+N/−M` + ›；最近提交两行（信息 /
作者·时间 / 短 hash）；底部三行动作（历史 / 提交… / 分支）呈分组卡而非三个小按钮；无改动
时「提交…」行消失；分支行数字与分支页一致。
② **移动 Git（L3）**：同一份组件的 page 面形态——行更高（44+）、图标 29，信息同上；
日期分组 / 提交文件数 / 分支标题等段标签为新 13/400 档。
③ **Wiki**：组头可点击折叠/展开（44 高触摸目标、箭头翻转、计数在右）；页行书图标 + 页名 +
slug + 更新时间；注入过的页行尾 ✦ 可辨；搜索态 / 空态 / 错误态不再像「裸文案」。
④ **Pages**：每行完整 URL（mono，长 URL 截断）+ 公开/需登录徽章完整可见 + `→ 目录`；
行尾编辑/删除可点（触屏 44）且不触发行跳转；桌面点击新标签、iPhone PWA 内预览层行为不变。
⑤ 三面板分隔线都从内容列起、右端不贴边；行按下高亮不缩放。

## 需要留意的回归面

- 三面板在桌面 = compact 面（14 / 31 / 17），移动 L3 = page 面；**容器不得再加水平 padding**。
- `ListRow` 双行靠 `.st` 触发副行规格；Git 提交行 / Wiki / Pages 都是双行。
- 图标：`IconTile` 强制 fill 字重——新增图标必须同时登记 `-fill` 变体到 `scripts/build-icons.mjs`
  并重跑生成（本批新增 `git-commit-fill`；`plus-fill` 已移除）。
- 底部动作组用 grouped 变体：单行固定 44、行不出现出血；新增动作行别塞双行内容。
- 骨架占位条高度由 `.setrow .sk-title/.sk-sub/.sk-line` 按面档决定，别再手写 `h-*`。

## 阻塞 / 风险

- 无阻塞。真机未验证：Git 行「徽章 + 计数 + 箭头」在窄右栏是否过密；Wiki `.tgrp` 与页行
  之间的节奏；Pages URL + 徽章在窄右栏的截断观感。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- build-watch 疑似漏 emit → `touch web/src/main.tsx`（禁 touch index.css）。
- 门禁 test 用 cgroup 2G、e2e 4G；**run-e2e 只接受一个 spec 路径位置参数**。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision（DOM 几何/computed）。
- commit 标准 `git add && git commit`；尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-05 21:15 / 触发原因：批B code+design review 修复完成、全门禁与探针 64
断言复绿，待提交与真机验收。

## 提醒
- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。
