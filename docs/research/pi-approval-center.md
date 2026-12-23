# Pi 批次 12 落地记录：审批中心 pi 接入 + 列表待审批徽章 + 错误分类/手动重试

> 2026-12-24。批次 12 三块：12.1 keeper 权限审批接入统一审批中心；12.2 会话列表行/侧栏待审批数徽章；12.3 pi 会话错误分类展示 + 手动重试。不做规则持久化 UI（用户取舍）。

## 1. 12.1 keeper 权限审批 → ApprovalCenter

### 1.1 识别判据

pi-keeper 权限弹窗（default 模式越权命令/写文件、plan 升级询问等）的非 TUI 路径是 `dialog.ts permissionDialog` → `ctx.ui.select(title.plain + preview, options)` → RPC `extension_ui_request{method:"select", title(stripAnsi), options}`：

- 标题首行固定：`Permission required (<mode> mode)` 或 `Permission required (subagent, <mode> mode)`；后台子 agent 请求带 `Background subagent <label>: ` 前缀（remote-asks.ts）。
- primary options 恒含精确 `"Yes"`（ALLOW_ONCE）与 `"No"`（REJECT），另有 `"More…"` 次级项。

判据 `isKeeperPermissionRequest`（`api/src/pi-agent-runtime.ts`）：`method === "select"` + options 同时含精确 `Yes`/`No` + 标题首行匹配

```text
/^(?:Background subagent .+: )?Permission required \((?:subagent, )?[a-z][a-z-]* mode\)$/
```

已逐一核对 keeper / pi-code 的其它 select 调用点（plan 批准、`/mode`、`/permissions`、ladder、scope、rulebook / project review 等）不会同时命中。plan 批准继续走会话内专用 `pi_ui_request` 卡片，不进审批中心。

摘要 `parseKeeperPermissionSummary`（安全边界）：取标题首个非空描述行（`bash: <cmd>` / `powershell: <cmd>` / `<key> (<agent>): <task>` / `<tool> <path|args>`）→ `toolName`（subagent 形态归一为 `subagent_launch`）；`inputSummary` = 规范化首行 + **其后所有行完整保留**（多行命令续行、hints、非 TUI 预览块——`(full command shown below)` 的完整命令 / write+edit diff 预览——均不截断，只去尾部空行）。审批人看到的必须与实际执行内容一致：首行摘要吞掉续行会被安全 review 判为隐瞒（`bash: echo hi` 续行 `rm -rf` 的例子）。卡片 `.acard .cmd` 相应改为多行：`white-space: pre-wrap; overflow-wrap: anywhere; max-height: 96px; overflow-y: auto`；`isHotTool` 对完整 `inputSummary` 匹配 `rm|git push`，续行里的危险命令同样高亮。

### 1.2 装配（`api/src/index.ts`）

镜像 codex provider 化范式：

| 环 | 落点 |
| --- | --- |
| 登记 | `piAgentRuntime.setOnApprovalRequest` → `approvalCenter.registerFromTransport`，`controlRequestId = "pi:" + requestId`，`provider: "pi"` |
| 应答 | `registerTransport("pi", { listAliveRuntimeKeys, deliverResponse })`：`allow → respondUi(..., { value: "Yes" })`，`deny → { value: "No" }`；`respondUi` 返回 boolean（是否消费 pending），false 时 `deliverResponse` 抛错 → 中心走失败分支（不把并发重复应答当成功） |
| 任意路径应答清理 | `setOnApprovalResponded` → `unregisterForwarded(runtimeKey, "pi:" + requestId)`（会话内 UI / 审批中心 / 超时自动取消三路径统一）；只在 `registry.unregister` 真正删除记录时 `notifySettledIfEmpty`（非审批 UI 应答不触发 settled；`respond` 对 pi 也不重复通知） |
| 会话终态清理 | `approvalRuntimeSettled = (rk) => approvalCenter.clearRuntime(rk)`（`close` / 进程退出） |
| 快照投影 | `ApprovalCenter.snapshot()` 的 `isOneClickApprovable` 过滤：pi 工具名（bash/write/edit/permission/subagent_launch…）均在可一键批准集内，不排除 |

审批卡 `sessionId` 为 agents-remote 会话 id（与历史条目 `activeSessionId`、`OverviewCandidate.sessionId` 同源）。

`handleUiRequest` 稳健性：5 分钟兜底定时器在 `onApprovalRequest` 回调与广播**之前**登记（回调 try/catch）——审批中心异常不得拖垮扩展 UI 主链路，且 pending 必有超时清理；`respondUi` 先 `conn.write` + `pi_ui_resolved` 再调 `onApprovalResponded`（try/catch），外部通知失败不中断状态回落与队列 flush。

## 2. 12.2 列表行待审批数徽章

- 聚合单源：`web/src/hooks/use-approvals.ts` 新增 `approvalSessionKey(projectName, sessionId)`、`countApprovalsBySession(approvals)`、`useApprovalCounts()`。`useApprovals` 模块级 refCount 保证多消费方只共享一条 `/api/approvals/stream`。
- 展示单源：`InstanceRowTrail`（`shell-primitives.tsx`）新增 `pendingCount` / `pendingLabel`，渲染 `.cnt.row`（micro 字阶 11/13、600、`--c-warning-text`、`--tint-orange`、pill；紧凑 padding `1px 6px` 不撑行高）。可访问名结构 = `aria-hidden` 数字 + `sr-only` 文案（`approvals.nPending`，zh `{{count}} 待审批` / en `{{count}} pending`）+ `title`。
- 消费面：桌面侧栏历史行（history-list）、桌面侧栏活跃实例三组（instance-area）、移动切换 sheet、移动历史 sheet、移动项目头 ▾ 实例切换菜单四组（mobile-project-header）、移动首页活动行（mobile-projects-home）。键 = `projectName:sessionId`，跨项目同 session id 不串。**已了结行恒不显示徽章**（与无状态点同口径：instance-area settled 组、mobile-projects-home settled 行、mobile-project-header settle 行）；instance-area 行内徽章 count/label 一次求值（`pendingTrailProps`）。

## 3. 12.3 错误分类 + 手动重试

### 3.1 错误信号来源（adapter）

`streamError` 汇聚四类信号（重连 `session_init` / 用户新发 prompt / 成功的 assistant `message_end` 清）：

1. assistant `message_end` 且 `stopReason === "error"` → `errorMessage`（retry 禁用时的唯一终态信号；retry 启用时先于 `auto_retry_start` 到达，被其清掉）；assistant `message_end` 成功（`stopReason !== "error"`）→ 清旧错误（历史回放旧错→后续成功消息、超时恢复后继续对话，横幅不得常驻；非 assistant role 的 `message_end` 不清）。
2. `auto_retry_start` 清横幅（重试条自带 errorMessage）；`auto_retry_end(success=false)` 的 `finalError` 落横幅，但 `"Retry cancelled"`（用户点停止）不落。
3. `compaction_end` 的 `errorMessage`（压缩失败）；压缩成功（无 `errorMessage` 且 `aborted !== true`）且当前错误分类为 `context` → 清错误并置 `compactionRecovered` 恢复态。
4. `pi_error` 帧（prompt RPC 失败、extension_error、扩展 UI 超时、compact/clear_queue 失败）与 `error` 帧（非 `SESSION_STATE_CONFLICT`）。

所有写入经 `updateStreamError`（同步 ref 镜像 + 新错误清 `compactionRecovered`）。

### 3.2 分类（`web/src/routes/pi-error.ts`）

纯函数 `classifyPiError(message)` 按文本顺序匹配：auth → rate_limit → extension → network → service → context → unknown（`context` 置尾：`Compaction failed: 503 …` / `fetch failed` 归 service / network，裸 `compaction` 关键词留给无其它线索的压缩失败兜底；`extension` 保持先于 network 以认领 `extension ui request timed out`）。

路由 `PiErrorBanner` 用 `PI_ERROR_COPY`（i18n key 显式映射）展示：分类标题 + 原始错误文本（限高 24 内滚）+ 处置建议 `text-footnote` 字阶；容器 `bg-error/5` + `border-error/20`，标题/图标 `text-error-text`（浅底对比 #D70015），hint `text-on-surface-soft`；`role="alert"` 只包文本块。窄屏动作列落到正文下方（`flex-col sm:flex-row`）。上下类文只给主操作「压缩上下文」（`.btn.blue`，禁中 disabled 态可见），其余类在有可重试 prompt 且空闲时给主操作「重试」（`.btn.blue`）；按钮触屏 `touch:min-h-11`。错误条带 `data-pi-error={kind}` 便于探针/回归。`.btn` 单源补按压/禁用态：`:active:not(:disabled) scale .97`（transition 显式列 `scale`）、`:disabled opacity .5 + cursor default`。

恢复态 `PiCompactedBanner`（`data-pi-compacted="true"`，`role="status"`）：压缩成功后显示「上下文已压缩 / 现在可以重试上一条请求」+ 重试按钮（`canRetry` 仍成立，直接清错会丢重试按钮）。

### 3.3 手动重试

pi RPC 无「重试上一轮」命令（只有 `set_auto_retry` / `abort_retry`），等价语义 = **重发最后一条用户 prompt**：

- 文本来源：`lastPiUserPromptText(rawMessages)` 从 raw 日志尾部扫最近 echo / user 消息（重连后仍可用）；图片附件由本轮 `onNew` 的 `lastPromptRef` 记忆补齐（文本匹配才带上）。
- `canRetry = (streamError !== null || compactionRecovered) && !isRunning && retry === null && compaction === null && 有上一条 prompt`——仅在错误/恢复态在场且空闲时扫 raw（条件 `useMemo`，不进正常流式热路径）。
- `manualRetry()`：清错误/恢复态、置 running、发 `{ type: "user", text, uuid, images? }`（服务端 `write` 合成 echo → 入队 → prompt）。运行中/压缩中/重试中禁用。

## 4. 测试与验证

- `api/src/pi-agent-runtime.test.ts`：keeper 判据/摘要单测（含多行 bash 续行、>300 占位符 + 预览全文、diff 预览保留用例）+ runtime 集成测试（`/ask-permission` → onApprovalRequest → respondUi → onApprovalResponded → close → approvalRuntimeSettled），47 pass。
- `web/src/routes/pi-error.test.ts`：分类规则（含 `Compaction failed: 503` → service / `fetch failed` → network）+ `assistantErrorMessage` 提取。
- `web/src/routes/pi-agent-adapter.test.ts` / `pi-agent-adapter.hook.test.ts`：`lastPiUserPromptText`、错误信号汇流（message_end / auto_retry / compaction / pi_error / session_init 清）、成功 `message_end` 清旧错（非 assistant 不清）、上下文错误压缩成功 → `compactionRecovered` + 可重试、手动重试与运行中禁重试。
- 审阅修复（security / code / design / perf 四份 reviewer 报告）：完整审批摘要 + 多行 `.cmd`；`updateStreamError`/`compactionRecovered`；错误条字阶/对比/窄屏布局/主操作按钮；`.btn` disabled/active 单源；徽章 sr-only + 已了结 0 + 双求值收敛；`respondUi` boolean + 回调安全 + `unregister` 条件通知；perf 轮询/条件 memo 等。
- `web/src/hooks/use-approvals.test.ts`：`countApprovalsBySession` 聚合与缺失键。
- 门禁：format:check / lint(0 warning) / typecheck / 全量 test；`ar-verify-css.mjs` + `ar-verify-tokens.mjs` 通过。

## 5. 真机清单与边界

- 真机：pi 会话触发 keeper 权限弹窗 → 审批中心出现会话卡（多行命令/长命令预览完整可见、可滚）→ 一键允许/拒绝 → pi 侧收到 `Yes`/`No` 继续；列表行显示待审批数徽章，应答后归零，已了结行不显徽章；制造错误（如坏 key / 限流 / 上下文超限）看分类标题/配色/动作布局（窄屏按钮在正文下方）；上下文超限点「压缩上下文」→ 成功出现「上下文已压缩」条并点「重试」；失败后点「重试」重发上一条 prompt。
- 边界：重连后手动重试只带文本（图片记忆随内存 ref 丢失）；`pi_error` 无结构化 code，分类基于文本启发式（未知错误归 unknown）；审批判据依赖 keeper 标题格式，keeper 升级需重核 `PI_KEEPER_PERMISSION_TITLE_RE` 与 options 精确值 `Yes`/`No`。
