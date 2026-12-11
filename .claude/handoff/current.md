# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-12 04:16（b/a/c + review 收敛全部完成并验证；本次提交推送）

## 一句话状态

用户睡前拍板的三项收尾（b 跨作用域已装判定 / a 4xx 不重试 / c 分组分隔探针修复）已实现、
经 code-reviewer 审查并消化全部 findings（1 P1 + 2 P2）。全部验证通过：`probe-v2-m6-plugins`
**228/228**、`probe-grouped-list-seps` **14/14**、全门禁（api 1572 / shared 19 / web 1123，
0 fail）+ CSS 落盘 + token strict。**本 commit 提交推送**。

## 本 session 焦点

1. **b**：`MobileMcpDetail` 同时查 user + `workbenchLastProjectAtom` 对应 project scope；
   entry 命中任一即已装；停用/移除按命中 scope 走 API；作用域行显示真实 scope；
   `useMcpServers` 加 `enabled`（project 无项目名不查询，防 client 回落 user 端点）。
2. **a**：`shouldRetryQuery`——4xx 不重试、5xx/网络/超时重试 1 次；`ApiClientError` 补 `status`。
3. **c**：`probe-grouped-list-seps` 三处过期假设修复（折叠默认态 / glisse 搜索框 / 市场
   fixture+行定位）。

## review 收敛（code-reviewer 1 P1 + 2 P2，已全修）

- **P1**：project scope 查询失败（记住的项目已删/改名 → 404）曾一票否决 `marketMode` →
  详情锁错误态。现 `listFailed` 只由 user scope 失败构成；project 失败降级为「该 scope 无
  条目」。回归断言 = `probe-v2-m6-plugins` Part **5c-0**（project 列表 404 时仍渲染 CTA）。
- **P2**：移动端已装分支 toggle/移除补 `entry` 门控（同桌面）；mutation scope 由
  `installedProject ? "project" : "user"` 派生，杜绝对 `("project", undefined)` 的回落依赖。
- **P2**：`MarketRowsSkeleton` 确实渲染在 `.sgroup` 内（原探针注释说反）——市场行定位改
  `filter({ hasText: "demo-market-server-2" })`，不靠 nth 位置。

## 关键决策（不可丢）

- 已装作用域口径：同名两 scope 都有 → **user 优先**；作用域行 = 条目真正所在 scope。
- 市场态否决面：只有 user scope 失败才否决（project 失败 = 该 scope 未知/无条目）。
- 4xx 重试收窄只动全局 QueryClient `retry` 函数；mutations 不涉及。
- 探针旧假设失效属「探针随产品演进过期」（frontend-notes §29 同族），非产品回归。

## 进度

- 全部完成并验证；`redesign-v2.md` §6.56 已含 review 收敛记录与最终数字。
- GTD `next-actions.md` pages 域条目已勾（`0441a491` 早已提交推送，2026-12-12 记账）。
- 本批文件：`web/src/components/workbench/mobile-plugins-detail.tsx`、`web/src/hooks/mcp.ts`、
  `web/src/lib/query-client.ts`(+ `.test.ts`)、`web/src/api/client.ts`、
  `scripts/probe-v2-m6-plugins.mjs`、`scripts/probe-grouped-list-seps.mjs`、两份设计文档、
  handoff/GTD 记账。**未提交** `.claude/skills/gen-ui/`（用户本地 skill，保持 untracked）。

## 待办 / 遗留

1. 本 commit 提交推送后无待办。
2. 记档不修：项目段市场搜索无独立探针覆盖（需真实项目 + 项目技能 fixture）。

## 阻塞 / 风险

- 无阻塞。
- **本 session 是 API 拉起的 CLI（tmux `ar-agent`）**——绝不 `respawn-pane -k -t ar-dev:0`。

## 易丢的关键上下文

- 常驻：web prod preview 43012、api dev 43011，tmux `ar-dev`。
- 探针 `bun scripts/X.mjs`；禁截图/vision；test 2G / e2e 4G cgroup（systemd-run）。
- 提交：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`。
- 改 web 包内文件后 `ar-verify-css` + `ar-verify-tokens`（strict 硬闸）。
- commit message 结尾：`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-12 04:16 / 触发原因：b/a/c + review 收敛收尾，提交推送。
