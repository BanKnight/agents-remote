# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-12 02:10（市场行换行增高修复完成、验证全绿，待用户确认提交）

## 一句话状态

「插件/技能搜索与市场详情重构」+「技能市场 404 批」两批改动在工作区未提交；code review
10 项修复已落地，`probe-v2-m6-plugins` **214/214**、全门禁（format/lint/typecheck /
api 1572 + shared 19 + web 1119）+ e2e（mcp-app-card 3/3、mobile-nav 6/6）+ CSS 落盘 +
token strict 全过，CSS content-type `text/css` 已核。

## 本 session 焦点

用户报的 5 个 plugins 搜索/市场问题 + 二次实测两条（搜索骨架与已装列表重叠、未安装市场行
不显示来源）+ 两份 code review 报告合并出的 10 项修复。已拍板：搜索态 = 同页专用结果分组；
未安装 MCP 新增市场详情页。

## 关键决策（不可丢）

- **搜索态 = 同页专用结果分组**：`searching`（trim>0）时主体替换为「搜索结果」+ 四组
  （已安装技能 / MCP 服务器 / 技能市场 / MCP 市场），只渲染非空组、计数 = 结果数；
  伞形标题 `.psect` 20/600，四组头 `.sect` 13/400（搜索层级只两层）；浏览态不渲染市场行。
- **市场数据结构性门控**：`marketReady`（`query.trim().length >= 2`）&& `isSuccess &&
  !isPlaceholderData`；`keepPreviousData` 不再泄漏；清空/缩词立即归零。
- **市场命中去重口径 = user scope**：市场条目本身是全局的，项目段已装不吞市场命中
  （`userInstalled` / `userServers`，全局段同 key 缓存复用）。
- **浮层按内容复杂度分流**：技能安装确认 = **双端** glisse `Dialog`；MCP 安装表单 =
  移动 `MobileSheet` / 桌面 glisse `Modal`。几何取 glisse 默认（dialog 26 / scrim .2）。
- **MCP 市场详情**：`GET /api/mcp/market-detail?name=` → registry
  `/v0/servers/{encoded}/versions/latest`（单对象 `{server}`）；路由
  `/plugins/mcp/$?marketRegistryName=`；同名已装时显示已装态。
- **市场行来源 chip**：技能 `entry.source`；MCP registry 名首段命名空间（`mcpMarketSource`
  落 plugins-shared 单源，市场页卡与搜索行同值）。
- **市场骨架单行化**：`MarketRowsSkeleton` = `.mrow setrow` + shimmer（`setrow` 必带——
  出血几何只由 `.sgroup:not(.plain) .setrow` 提供，裸 `.mrow` 窄 32px）。
- **市场技能文件路径基准（P1）**：清单 `files` 相对**技能目录**，raw URL 按**仓库根**拼 →
  `SkillPreviewResponse.skillDir` 随预览返回，market-file 请求带 `dir`，端点拼 `${dir}/${path}`。
  全链：shared → api preview/previewFile/路由 → client → hooks（target 进 queryKey）→ detail。
- 探针骨架断言必须落在**首次**查询（同 key 缓存命中时走后台刷新、不进 pending）。

## 进度

### 已完成

- api：mcp-market detail + skill-market / skill-update（404 批）+ skillDir 链路；shared 类型；
  web client / hooks；三页组件重构；workbench-model 白名单 + cast + 路由透传。
- design review 9 条 + 用户二次实测 2 条 + code review 10 项全部落地。
- 文档：`design_spec.md` §3.5（搜索态 / 来源 chip / 骨架同形 / 市场态路径基准）、
  `redesign-v2.md` §6.55（含 code review 消化段与 2 项记档不修）。
- 验证：探针 214 断言；全门禁；e2e 相关面全绿；CSS 新产物落盘（`style-DcD1me36.css`
  215493B，`.mrow .c` 已消失）+ token strict；content-type `text/css`。

### 待办 / 遗留

1. **已提交并 push**：主批 `9741fd07`（26 文件）、搜索保活小批 `22bb1d3a`。**本小批未提交**
   （市场行换行增高：`v2-primitives.css` `.sgroup:not(.plain) .setrow.mrow` auto 高 +
   `.mrow/.n` 收缩换行；探针长名 fixture + 4 断言；spec §3.5 / redesign §6.55 文档）——
   用户确认后 `git add && git commit`。
2. **2026-12-12 用户第四次实测已修**：搜索结果市场行（`.mrow`）长标题换行时行框恒 44、
   内容溢出拥挤 → grouped 覆盖改 auto + 44 下限 + 8 内距，单行仍恰 44。探针 221 断言全绿；
   全门禁 + CSS/token 机检通过。`probe-grouped-list-seps` 在项目页 Part 2 有**基线即有**的
   超时（`span.truncate.text-subhead` 不可见，stash 对照复现，与本批无关）。
2. 真机移交清单待交用户（双主题观感 / 桌面滚动 / iPad Dialog / 骨架与来源 chip / 禁用 CTA /
   1–2 字符边界 / WebKit 关闭回焦蓝环 / 多目录技能文件预览 / 跨一级导航搜索保活 /
   长标题市场行换行增高）。
3. 记档不修（reviews 提出）：全局 `retry: 1` 对确定性 404 重试；市场 tab 安装浮层
   project scope 安装后详情页仍按 user scope 判定已装；项目段市场搜索无探针覆盖
   （需真实项目 + 项目技能 fixture）。
4. P2 存量（与本批无关）：`tmux-runtime.ts` 过期默认值；ui-review skill 未提交。

## 阻塞 / 风险

- 无阻塞。
- **本 session 是 API 拉起的 CLI（tmux `ar-agent`）**——绝不 `respawn-pane -k -t ar-dev:0`
  （那是 api pane，会自杀）。已实证 watch 会漏 emit CSS：`touch web/src/main.tsx` 强制重建。

## 易丢的关键上下文

- 常驻：web prod preview 43012、api dev 43011，tmux `ar-dev`；本 session 不得重启 api pane。
- 探针 `bun scripts/X.mjs`；禁截图/vision；test 2G / e2e 4G cgroup。
- 提交：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`。
- 改 web 包内文件后 `ar-verify-css` + `ar-verify-tokens`（strict 硬闸）。

最后更新：2026-12-12 02:10 / 触发原因：市场行换行增高修复完成、全验证绿，待用户确认提交。
