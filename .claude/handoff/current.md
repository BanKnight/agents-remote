# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-12（审批/关注类推送补缺：auto 分类器不可用 + 复杂审批，已推送）

## 一句话状态

上一批「▾ 菜单钉底动作格」已 commit+push（`73889424`）。本 session 诊断并修复
「审批通知长期收不到 / 项目页审批条消失」：根因是新建会话默认 `permissionMode:"auto"`、
分类器正常时根本不产生审批请求（无卡可推、审批条自然为空）；**按用户拍板不改默认模式**，
改为补「auto 分类器不可用」与「复杂审批」两类真实需要关注的推送。改动已实现、门禁全绿、
已推送（`72d3b561`）；且常驻 API 跑旧代码（`bun --watch` 未重启），需重启后生效。

## 本 session 焦点（通知补缺）

1. `api/src/claude-runtime.ts`：新增 `captureAutoModeUnavailableFromLine` +
   `setOnAutoModeUnavailable`，挂进 `processStdoutLine`。识别顶层
   `tool_result_meta[].non_execution_kind === "automode-unavailable"`（不解析文案）。
2. `api/src/index.ts`：装配推送——同会话 5 分钟冷却（`AUTO_UNAVAILABLE_PUSH_COOLDOWN_MS`），
   复用 blocked 族 + `reason:"auto_unavailable"`，受同一 settings 开关管。
3. `api/src/approval-center.ts`：`registerFromRuntime` 撤销 push 的
   `isOneClickApprovable` 过滤（复杂审批也推）；**中心快照过滤保持不变**。
4. `api/src/push-notifier.ts`：`PushNotifyInfo.reason`；文案分流——auto 不可用 /
   ExitPlanMode「等待你确认计划」/ AskUserQuestion「等待你的回答」。
5. 文档：`docs/research/claude-cli-stream-protocol.md` 新增 `tool_result_meta` 小节；
   `docs/design/redesign-v2.md` 修复① 条目加 2026-12-12 修订。
6. 测试：claude-runtime +1、approval-center 断言反转、push-notifier +1。

## 关键决策（不可丢）

- **不改默认权限模式**（用户明确否决改 manual）：审批类通知必须与初始模式无关地覆盖
  「真的需要人」的事件。
- auto 正常自动放行 = 不需要通知；只有**分类器不可用导致工具被拒**才发（静默失败）。
- 复杂审批不进审批中心 UI（respond 语义错误），但**要推送**——推送只要求「有人来看会话」。
- auto-unavailable 与审批推送共用 blocked 开关与 kind（不新增第 4 类，避免设置 UI 扩面）。

## 验证

- 目标测试 114 pass（claude-runtime / approval-center / push-notifier）。
- `format:check` ✓、`lint` 0 warning ✓、全仓 typecheck ✓、全量 `bun run test`
  （systemd-run 2G，api + shared + web 1123 pass）✓。
- 未触 web 包文件 → 无需 ar-verify-css / tokens 机检。
- **未做真机推送验证**：需要分类器真实故障才会触发；文案/触发条件由单测锁定。

## 待办 / 遗留

1. ~~本批 commit~~ 已推送 `72d3b561`（api + docs，未触 web）。
2. **常驻 API 需重启才生效**（当前 `bun --watch src/index.ts` 自 Dec 11 15:10 未重启，
   跑旧代码）。本 session 的 CLI 由该 API 拉起，**不能自行重启**（会断当前会话）。
3. 真机观察（用户）：manual 会话审批推送、计划确认/提问推送；auto 分类器故障时的提醒。
4. 边界：TUI（terminal 形态）会话的 auto-unavailable 仍无信号面（hooks 不发该事件）——
   如需要，另批评估从 JSONL/hooks 补。

## 阻塞 / 风险

- 无代码阻塞。
- **本 session 是 API 拉起的 CLI（tmux `ar-agent`）**——绝不 `respawn-pane -k -t ar-dev:0`，
  也不要重启 ar-dev api（会终止本会话）。
- 上一批遗留：其余探针 `.nav` 存量迁移（m10-feedback-fixes / retry-config /
  files-cwd-memory / files-live-refresh），记档待统一迁移。

## 易丢的关键上下文

- 常驻：web prod preview 43012、api dev 43011，tmux `ar-dev`。
- 探针 `bun scripts/X.mjs`；禁截图/vision；test 2G / e2e 4G cgroup（systemd-run）。
- 提交：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`；不提交
  untracked `.claude/skills/gen-ui/`。
- commit message 结尾：`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。

最后更新：2026-12-12 / 触发原因：通知补缺已推送（`72d3b561`），待 API 重启生效与真机验证。
