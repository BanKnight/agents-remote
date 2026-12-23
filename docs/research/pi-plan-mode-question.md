# Pi 批次 10：plan 模式 + AskUserQuestion

> 2026-12-23。承接 [pi-subagent-monitor.md](./pi-subagent-monitor.md)（批次 9）与 [pi-code-config-migration.md](./pi-code-config-migration.md)（批次 8 的 rpc 启动时序与信任闸）。本文记录「pi 会话具备 plan 模式（先研究写计划、用户批准后执行）与中途提问」的载体选择、批准链路、计划正文缺口的修法与实证。

## 1. 目标与结论

| 能力 | 载体 | 理由 |
| --- | --- | --- |
| plan 模式 | **pi-keeper@0.2.2 自带**（`ModeName = default \| auto \| plan`） | 权限门已在本项目落地；plan 模式是它的同族模式，无需新增依赖 |
| 计划批准 UI | **复用现有 `extension_ui_request(select/input)` 通道** | `exit_plan_mode` 在 rpc 下就是 `ctx.ui.select` + `ctx.ui.input`，与 web `PiUiRequestDialog` 100% 对接 |
| AskUserQuestion | **pi-code@1.10.3 的 `extensions/question.ts`**（从黑名单启用）+ keeper `readOnlyTools` 白名单 | rpc 下 `question` 降级为「select + 可选 input」，同一通道 |
| 计划正文 | **api 侧补读**（`attachPlan`） | keeper 让模型不写文字总结，api 又丢弃 `tool_execution_update` → 不补读就是盲批 |

用户拍板的 4 项（不可再问）：

1. **10.1** plan 模式带 bash（只读命令仍走审批）；
2. **10.2** 不做模式切换 UI（`/mode` `/plan` 斜杠命令 + 状态行）；
3. **10.3** 复用现有 select 通道做 plan 批准；
4. **10.4** 接受 RPC 下 AskUserQuestion 多选降级为单选。

**不选 pi-code 的 `plan-mode/index.ts`**：启用会与 keeper 重复注册 `/plan`，且其受限工具集会摘掉 `exit_plan_mode`（与 keeper `fallback:deny` 互斥）。settings 中该项保持禁用。

## 2. 命令与模式

`/mode`、`/plan`、`/approvals` 由 `keeper/mode-commands.ts` 注册：

- `/mode` 无参 → 选模式；`/mode plan` → 直接切；
- `/plan` 无参 → 切 plan（已在 plan 则展示计划）；`/plan <text>` → **切 plan 后把 text 当用户消息发出**（busy 时 `deliverAs: "followUp"`）；`/plan open` → 打开计划文件；
- `/approvals` → 后台子 agent 的待审批队列（批次 9）。

web composer 的 `/` 开头文本经 `prompt` → `session.prompt` → `_tryExecuteExtensionCommand` 立即执行，无需 api 改动。

模式在 web 侧只体现在**状态行**：keeper `ctx.ui.setStatus(STATUS_KEY, "<icon> <badge>")` → rpc `extension_ui_request(method:"setStatus")` → 前端状态行（`≡ plan` / `» auto` / `● default`）。

### 权限表（`modes/table.ts`，实证）

| 模式 | fallback | 要点 |
| --- | --- | --- |
| default | `ask` | 只读工具 / 只读 bash 放行，其它问 |
| auto | `allow` | 危险命令、cwd 外、密钥文件、受保护路径仍问；`exit_plan_mode` deny |
| plan | **`deny`** | 白名单 + `readOnlyTool`（MCP 只读提示 + keeper `readOnlyTools` 配置）+ `readOnlyBash`；`dangerousBash` deny（先于一切 allow）；**非只读 bash → ask**；写工具仅 planFile / subagentArtifact / scratchFile 放行 |

plan 模式的拒绝文案（`keeper/denials.ts`）是排障的第一手锚点：

- 写非计划文件：`Plan mode is active: only the plan file (<path>) can be changed. "<描述>" was blocked; …`
- 危险命令：`Plan mode is active: "<描述>" is dangerous and is never run while planning. …`

## 3. 计划文件与批准链路

- `plansDir() = <agentDir>/plans`；文件名 `<project>-<YYYY-MM-DD>-<HHMMSS>-<rand>.md`。
- 计划路径持久化在会话 branch 的自定义 entry：`{ type:"custom", customType:"pi-keeper", data:{ mode, planFilePath } }`（`pi.appendEntry` → `sessionManager.appendCustomEntry`，字段名 `data` 已由 pi 源码核实）。
- 模式块把 `Plan file: <path>\nThis is the ONLY project file you may edit or write…` 注入模型上下文（`prompt-blocks.ts` `planFileLine`）。
- **批准**：模型调 `exit_plan_mode`（参数只有可选 `commands`，**不接收计划文本**，工具读文件）→ rpc 走 `selectPlanActionPlain`：

```
select(title = "Plan ready\n"The plan is ready. Start working on it?"" [+ 命令行],
       options = [PLAN_AUTO, PLAN_MANUAL, (预批准项)] + PLAN_KEEP)
```

常量（`plan-approval.ts`）：`PLAN_AUTO="Yes, in auto mode"`、`PLAN_MANUAL="Yes, approving each edit"`、`PLAN_KEEP="No, keep planning"`；选 `PLAN_KEEP` → `input("What should change in the plan?")`，空/取消 = 拒绝（回合终止）。

- **批准后**：选第一项 → `auto`，其余 → `default`（`applyMode(target,{announce:false})`）；工具结果把计划原文回显给模型（防压缩丢失），并提示按 checkbox 逐步执行。
- 空计划文件 / 非 plan 模式调用 → 工具返回错误（不会弹批准框）。

## 4. 计划正文缺口与修法（本批唯一代码改动）

**缺口**：keeper 的 plan 提示词要求模型「把计划写进文件、调 `exit_plan_mode`、结尾不要文字总结」；而 api 主动丢弃 `tool_execution_update`（其 `details` 里带 pending 快照）→ rpc 形态下批准弹层**只有选项**，用户盲批。

**修法**（`api/src/pi-agent-runtime.ts`，单文件）：

1. `PiSessionFileEntry` 增加 `data?: unknown`；
2. 阻塞 UI 分支在 `pendingUi.set` + `appendFrame` **之前** `await attachPlan(entry, request)`——只有 `method==="select"` 且 title 首行为 `Plan ready` 才处理；
3. `attachPlan`：`get_entries`（**3s 短超时**，见下）→ `parsePlanFilePathFromEntries`（倒序取最后一条 `custom/pi-keeper` 的 `data.planFilePath`）→ `readPiPlanFile`；
4. `readPiPlanFile`：`realpath` 必须落在 `<agentDir>/plans` 内（防逃逸）、上限 64 KiB（`PI_PLAN_FILE_MAX_BYTES`，超出截断并置 `truncated`）；**一次 `open(O_RDONLY|O_NOFOLLOW)` + `fstat` 校验普通文件 + 按 fd 有界读取**——`plans/` 内容由模型可写，整文件读入再截断会让超大文件/FIFO 吃住控制平面进程，而 realpath 与 open 之间换靶的 TOCTOU 由 `O_NOFOLLOW` 挡住；
5. 任何失败只 `console.warn` 并照常弹批准框——**计划正文失败绝不阻塞审批**；`get_entries` 先于登记 `pendingUi` 执行，故给它单独的 3s 超时（默认 rpc 60s 会把审批卡一起拖住）。

因为补强在登记 pending 之前完成，**重连补发（`pendingUi` 快照）同样带正文**。

前端（`web/src/components/pi/pi-ui-request.tsx`）：`request.plan` 在场时在选项上方渲染路径（caption）+ `MarkdownString` 正文（与 Claude 计划卡同源）+ 截断提示；`data-pi-ui-plan` 作探针锚点。**带 plan 的请求改走宽容器**（移动 `MobileSheet` / 桌面 `GlisseModal`）——`exit_plan_mode` 恰好 3 个选项时原本走 300px 居中 Alert，长 Markdown 在里面不可读；宽容器里正文随容器整体滚动，**不套内层 `max-height`**（frontend-notes §48：Sheet body 自带 overflow，双层滚动互卡）。

## 5. AskUserQuestion（`question`）

pi 1.10.0 **没有** `questionnaire` 工具；pi-code 的工具名是 **`question`**（`registerTool({ name:'question' })`）。

rpc 下的实现（`question.ts` `askViaDialogs`）：

- `ctx.ui.select(title = "[header] question", labels)`，`labels = ["1. <label>", …, "Type something."]`（multiSelect 时不加自由文本行）；
- 选自由文本行 → `ctx.ui.input(question, "Your answer")`；
- **多选自动降级单选**（只回第一个 index），与 10.4 拍板一致。

两条配置（不入库，属本机 `~/.pi/agent`）：

1. `settings.json`：pi-code 扩展黑名单移除 `-extensions/question.ts`（现 17 项禁用）。
2. `pi-keeper.json`（新建）：`readOnlyTools = [...DEFAULT_READ_ONLY_TOOLS(18 项), "question"]`。

为什么必须进 `readOnlyTools`：plan 模式 `fallback:"deny"`，`question` 不在 `READ_TOOLS`（keeper 只认 `questionnaire`/`ask_user_question` 这两个 pi 不存在或非本项目的名字），只有命中 `readOnlyTool` 规则才免审批；default 模式的 fallback 是 `ask`，同样要靠这条规则。`NEVER_READ_ONLY_TOOLS`（bash/powershell/edit/write/exit_plan_mode/mcp…）与 `NEVER_LISTED_TOOLS`（mcp/mcpScript/subagent/subagent_launch）都不含 `question`，可安全列入。

## 6. 实证（真实 pi + mock provider，23/23）

`scripts/_diag-pi-batch10-plan-question.mjs`（一次性诊断，不入库）：全新临时项目 + 隔离 `PI_CODING_AGENT_DIR`（复制 settings / pi-keeper.json、symlink npm、自建 mock `openai-completions` provider、预置 `trust.json=true`），RPC 直连。计划正文的解析/读取**直接调用 api 的真实实现**（`parsePlanFilePathFromEntries` / `readPiPlanFile`），保证验的是同一份代码。

| 段 | 断言 | 结果 |
| --- | --- | --- |
| A | `/mode` `/plan` `/approvals` 命令在场；`exit_plan_mode`、`question` 进入 provider 请求 | PASS |
| B | `/plan <text>` → 写计划 + `exit_plan_mode` → select `title` 首行 `Plan ready`，选项含 auto/manual/keep | PASS |
| C | 批准框时刻 `get_entries` → 真实解析 + 读取：正文 == 磁盘文件、路径在 plansDir 内、未截断 | PASS |
| D | 选第一项 → 模式 auto（`setStatus` 出现 `» auto`）→ 后续 write 无审批执行 | PASS |
| E | 选 keep planning → `input("What should change in the plan?")` → 反馈进模型上下文 → 再批准（manual）→ 状态行 `● default` | PASS |
| F | question 在 default / auto / plan 三种模式都**无权限审批卡**，直接弹 select（labels 形如 `1. alpha`） | PASS |
| G | plan 模式写非计划文件被拒（`Plan mode is active: only the plan file…`）、`git push` 被拒（`… is dangerous…`），文件未产生 | PASS |
| H | 全程无 `extension_error` | PASS |

排障时记下的一条判据：`rm -rf` **不在** keeper `DANGEROUS_COMMANDS` 里，plan 模式下它走 `unapprovedBash → ask`（弹审批）；要验「危险命令 deny」得用 `git push` / `npm publish` 这类清单内条目。

## 7. 边界与风险

- **`readOnlyTools` 列表存在即整体替换默认集**（`config.ts`）：升级 pi-keeper 后若 `DEFAULT_READ_ONLY_TOOLS` 变化，必须重新对齐 `pi-keeper.json`；漏抄会让原本免审批的只读工具退回「每步问」。升级流程：`/check-deps` → 重核默认表 → 重跑本批冒烟。
- **`questionnaire` 命名漂移**：keeper 提示词（`prompts/plan-mode.md`、`modes/tool-names.ts` 的 `READ_TOOLS`）仍写 `questionnaire`/`ask_user_question`，而实际工具名是 `question`；`modeInstructions` 配置只有 `"message"|"prompt"` 两个枚举值，无法追加自由文本纠正。当前依赖「工具列表里存在的 `question` 让模型自行选对」，接受该风险。若实测模型反复调用不存在的工具，再评估包内提示词补丁。
- **计划正文异步补强**：`get_entries` 在超长会话上偏重（单会话、单次调用，3s 超时）；超时/失败降级为「只有选项」，审批仍可完成。等待发生在登记 `pendingUi` 之前，故重连补发与首帧同源（要么都带正文、要么都没有）。
- **plan 模式带 bash**（10.1 已接受）：只读命令放行，非只读 `ask`，危险命令 `deny`。
- **`question` 的合法性前提**：它只询问、不写状态；若 pi-code 未来给 `question` 加副作用，需重新评估白名单。

## 8. Out of scope

`exit_plan_mode` 专属工具卡（现走通用权限/选择卡）、计划全屏阅读器、模式切换 UI（10.2）、多选 AskUserQuestion（10.4）、批次 11 memory。
