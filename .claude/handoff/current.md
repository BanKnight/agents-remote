# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-03 17:10（**Apple 观感对齐批**：8 个功能 commit + 探针跟随 commit，
> 门禁/单测/探针/e2e 全绿，待真机确认。）

## 一句话状态

用户 6 点真机反馈（搜索圆角 / 组件外边框 / 设置与插件缺行图标 / 图标不像苹果 /
打开设置全黑）已全部落地并提交；只剩 e2e 全套收尾与真机观感确认。

## 本 session 焦点（Apple 观感对齐批）

1. **设计层**（commit 1）：tokens.json 新增 `radius.tile`、`size.settingIconTile`、
   `color.appIcon` 十色；design_spec §7.8/§7.10；redesign-v2 §6.29；frontend-notes §15
   追加 Phosphor 双字重、§44 新增「token 覆盖不到三方控件变量」。
2. **radius 字面量收敛 + 机检**（commit 2）：`v2-primitives.css` 94 处 + `index.css`
   按语义改 `var(--radius-*)`（值不变，`.spop` 14→18 有意）；`ar-verify-tokens.mjs`
   新增 px 字面量规则。
3. **搜索框 14 + 去发丝边**（commit 3）：`.lg-input.app-search` 圆角 `var(--radius-input)`、
   `.lg-glass` 基础态 box-shadow 压平。
4. **列表容器去外边框**（commit 4）：`.sgroup`/`.pcard`/`.gfcard`/`.mcard`/`.scard`/`.acard`
   与移动项目行卡去外边框，保留行间 inset 分隔线。
5. **图标管线换 Phosphor 双字重**（`56029fe9`）：`build-icons.mjs` 从
   `@phosphor-icons/core@2.1.1` 抽取（fill/regular），`icons.ts` 生成物进 git；
   `ShellIcon` 保持 SF 名契约 + `weight` 覆写；判据 = 表达什么（身份位 fill / 控件 regular）。
6. **设置行彩色图标方块**（`08ba3494`）：29px `.sicon` 方块 + 白 fill 字形，
   provider 行用品牌件（claude/omp/codex），ACP 用 plugs(blue)。
7. **插件行类型图标**（`2db4eea4`）：`plugin-tile.tsx` 单源（技能紫 sparkle / MCP 蓝 plugs /
   市场绿 storefront / 来源青 link / 更新橙 arrow-clockwise）；`.pbody` 文本列。
8. **首帧启动壳 + 设置入口预取**（`c39afb24`）：`index.html` 静态 `#boot`（深 #000 / 浅
   #f2f2f7，跟随 data-theme），`main.tsx` 根节点有内容后移除；⚙ `pointerdown`
   `router.preloadRoute`（触屏无 hover）。

## 收尾进展

- 新增探针：`probe-icon-pipeline`（27 断言）、`probe-settings-boot`（11 断言）。
- 存量探针跟随：`probe-control-metrics` / `probe-v2-m8-gaps` 搜索圆角 10→14；
  `probe-v2-m9-d-desktop-pages` F12b 接受 caret-double-left/right。
- **`probe-v2-m9-c-shortcuts-approval` 3 个存量失败已定性并修正**（非本批回归）：
  ①「⌘\ = POST 新终端」是 606fb1ae「分屏仅分屏」后的过期断言（现为复制激活 tab）；
  ② ⌘2 断言依赖 term_m9c-1，改读 localStorage `workbenchLayoutV4` 的 `activeGroupId`
  （两窗格同 ref，URL 不可区分）；③ ⌘R 旧断言靠真实 404 退避竞态偶然通过，改用
  `routeWebSocket` mock 会话 WS（`/(claude-stream|agent-sessions/<id>/stream)(\?|$)/`）
  首帧送 error 帧，确定性进 error 态；mock 数据补 `mode:"terminal"`
  （SessionDetailRoute 是 ⌘R 信号唯一消费方，chat 形态走 ChatPanel 不消费）。
  现 17 pass / 0 fail。
- 回归探针全绿：mobile-projects-home 23、m7 77、control-metrics 28、m8 67、
  mobile-motion 43、ia-skeleton 20、m9-e 14、m6-plugins 128、surface-density 35、
  m9-b 19、m9-d 68、v15-batch7 46、v16 8、v15-batch4 60、icon-pipeline 27、settings-boot 11。
- 门禁（每 commit 前）：format:check / lint 0/0 / typecheck / 单测 1115 pass（cgroup 2G）/
  `ar-verify-css` / `ar-verify-tokens` 0 违例。
- **e2e 全套**：44/44 通过（`systemd-run --scope --user -p MemoryMax=4G bun run e2e`）。
  首轮 acp-session#125 挂（34.3s，assistant chunk 气泡 5s 内未出）→ 单跑该 spec 2/2 绿、
  全套重跑 44/44 绿，判定为既有 WS mock 时序 flake（2026-11-20 / PVE 宿主负载漂移先例），
  非本批回归。同轮 pre-commit 全量单测在 e2e 并发下 1 fail（settings-notifications），
  单跑与重跑均 1115 pass/0 fail，同属资源争用 flake。

## 关键决策（不可丢）

1. **图标单族双字重 = Phosphor**，判据「表达什么」不是「多大」：身份位（tab bar / 侧栏 nav /
   会话类型 / 文件树行首 / 设置行 / 插件卡）`fill`；控件位（工具按钮 / 菜单项 / composer /
   终端 aux / 折叠）`regular`。回退粒度 = `TO_PHOSPHOR` 单行。
2. **搜索框圆角 = 14px（radius.input）**，材质 = 平铺 `--fill-search`，无描边无投影。
3. **列表容器无外边框**，靠容器填充 + 行间 inset hairline 分隔（苹果 inset grouped list）。
4. **启动壳只在 React 首绘前存在**：`#boot` 静态骨架，根节点出现内容即移除（提前摘壳会退回纯黑）；
   900 帧兜底。回退 = 删 `#boot` + main.tsx 一处调用。
5. **token 遗漏根因**（回答用户「token 化了为什么还漏」）：radius token 只物化成 utilities 与
   CSS 变量；glisse 覆写块手写 `border-radius: 10px` 字面量既不经过 utilities 也不经过变量，
   机检只查 HEX/裸色阶不查 px → 漏网。现机检补 px 规则（frontend-notes §44）。

## 阻塞 / 风险

- 无阻塞。风险 = 观感：图标换代是全站视觉变更（逐页回归已做）；去边框在深色下反差小是
  苹果原生形态。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后必跑 `scripts/ar-verify-css.mjs`；
  tokens 机检。探针 `bun scripts/X.mjs`；密码自读不打印。
- commit 标准 `git add && git commit`（禁 `--git-dir` / 路径限定 `--only`），尾行 Co-Authored-By。
- 本批 commit（未 push）：设计层 → radius 收敛 → 搜索框 → 去边框 → `56029fe9` → `08ba3494`
  → `2db4eea4` → `c39afb24`。

## 待办

1. 交用户真机验证清单（见下）——代码侧已全部收口（`cf38532d` 探针跟随提交）。

### 真机验证清单

① 搜索框（浅/深）：安静实色圆角块，圆角 14、无描边无磨砂无投影；
② 设置页：行首 29px 彩色图标方块（外观蓝 / 语言蓝 / 诊断灰 / Claude·Pi·Codex 品牌件 /
   Firecrawl 黄 / ACP 蓝 / 重试橙 / 服务器·PWA 灰 / 通知红），登出仍纯文字红；
③ 插件主页 / 市场 / 来源 / 更新：卡片类型图标（紫/蓝/绿/青/橙）与文本列布局；
④ 项目页 / 文件页图标观感（Phosphor：导航实心、控件线性）；
⑤ 冷启动或重开设置：首屏不再全黑，先出与主题同色的骨架壳再切真实内容；
⑥ 列表容器（设置组 / 插件卡 / 文件组）：无外边框，只有行间分隔线。

最后更新：2026-12-03 16:20 / 触发原因：Apple 观感对齐批 8 commit 收口，探针存量失败
定性并修正，保存 handoff 待 e2e 与真机确认。
