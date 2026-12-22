# Pi 批次 9：子 agent（pi-subagents@0.90.0）+ monitor

> 2026-12-23。承接 [pi-long-task-extensions.md](./pi-long-task-extensions.md)（批次 7 选型，子 agent 当时只比较未实现）与 [pi-code-config-migration.md](./pi-code-config-migration.md)（批次 8 的 rpc 启动时序与信任闸）。本文记录「pi 会话获得子 agent 与 monitor 能力」的载体选择、权限桥机制、web 渲染口径与实证。

## 1. 目标与结论

pi 会话（web 端 rpc 形态）要具备：

- **子 agent**：父会话派生子会话做独立任务，前台/后台均可，子会话的工具审批必须能回到 web 用户；
- **monitor**：长命令输出分批回传为会话事件，可用 `task_stop` 停止。

载体结论：

| 能力 | 载体 | 理由 |
| --- | --- | --- |
| 子 agent | **pi-subagents@0.90.0**（nicobailon） | 本项目权限门 pi-keeper **只与它集成**（前台 ui-relay / 后台 ask-mailbox）；生态头部（780k/月、★4379） |
| monitor | **pi-code@1.10.3 的 `monitor.ts`**（从黑名单启用） | 与批次 7 的 background-bash 共享注册表，`task_stop` 可直接停 |

验证：真实 pi + mock provider 冒烟 **18/18**（§6）。web/api **零代码改动**。

## 2. 为什么不用 pi-code 自带 subagent（已否证）

pi-code `extensions/subagent/` 的子进程形态（`child.ts` 实证）：

```
argv = pi --mode json -p --no-session --model … --thinking … --tools … --exclude-tools … --no-context-files
env  = { ...process.env, PI_CODE_SUBAGENT: "1" }   // 仅自标识，无 keeper 桥接
```

- 子进程**没有 UI**，也**没有** pi-keeper 的 child 扩展入口 → keeper 在无 UI 时 `ask-server.ts` / 自身权限门 fail-closed（`reply(entry,"deny","no-ui")`），凡需审批的 bash/write 一律被拒 → 子 agent 实际只能做只读任务，且用户无法批准。
- 没有「把子会话的审批冒泡到父会话」的机制。

结论：pi-code subagent 与我们的权限模型不兼容，弃用（settings 里 `-extensions/subagent/index.ts` 保持禁用）。

## 3. pi-subagents 0.90.0 与 pi-keeper 的集成契约

pi-keeper 0.2.2 内置 `subagents-bridge.ts` / `ui-relay.ts` / `ask-mailbox.ts` / `ask-server.ts`，把 pi-subagents 的子会话接入同一套权限门：

- **注册**：`REGISTRY_KEY = Symbol.for("pi-subagents.required-child-extensions.v1")`，按 `sessionId` 注册 `child-default.ts` / `child-auto.ts` / `child-plan.ts` 作为子会话扩展入口（registry 版本不匹配即 fail closed）。
- **模式继承** `childModeFor(mode, subagentsFollowAuto)`：父 plan → 子 plan（只读）；父 auto 且 `subagentsFollowAuto`（默认 true）→ 子 auto；否则 default（每步问）。
- **前台子 agent**（父进程内运行）：子会话的 dialogs 经 `ui-relay.ts` 转发为父 `ctx.ui.select` → RPC `extension_ui_request(select)` → web `PiUiRequestDialog`（批次 1 通道，无需新 UI）。
- **后台子 agent**（detached runner 进程，`PI_SUBAGENT_CHILD=1`）：子会话 ask 写 `ask-mailbox` → 父 `ask-server` 每 ~500ms 轮询，父空闲且无其他 dialog 时弹同款 select 卡；`backgroundAsks` 默认 true，`backgroundAutoFallback` 默认 false（父不在即 deny，fail-closed）。
- **模式语义**（`relaylessChildMode`）：后台子会话在 `backgroundAsks` 开启时跟随上述继承模式；关闭时 default（或 `backgroundAutoFallback` 时 auto）。

配置不改（`~/.pi/agent/extensions/subagent/config.json` 不存在即全默认）。

## 4. 安装与启用（本机配置，不入库）

1. 备份：`cp ~/.pi/agent/settings.json ~/.pi/agent/settings.json.bak-batch9`。
2. 加包：`pi install npm:pi-subagents@0.90.0` → `packages` 数组增 `"npm:pi-subagents@0.90.0"`（验证装的确实是 0.90.0）。
3. 从 `npm:pi-code@1.10.3` 的 `extensions` 黑名单移除 `-extensions/monitor.ts`（启用集合 9 启用 / 18 禁用）。
4. keeper 配置不改。

**供应链**：0.90.0 发布 2026-11-22（装日 2026-12-23，31 天，≥7 天合规）；0.91.0 发布 2026-12-20（3 天，不合规，未采用）。依赖 5 个（`@js-temporal/polyfill` / `acorn` / `jiti` / `undici` / `yaml`）；要求 Pi ≥1.2.0，本机 pi 1.10.0。

**工具面**：`subagent` / `bg_wait` / `subagent_supervisor` / `contact_supervisor` / `subagents_enable`。`toolActivation` 默认 `auto`——支持 mid-conversation 工具的模型先只暴露 loader `subagents_enable`，调用后下一请求才出现其余 schema（保护 prompt cache）；不支持者直接暴露 `subagent`。不改配置。

**后台 runner 定位 pi**：`src/runs/shared/pi-spawn.js` 先按父进程 `argv[1]` 解析 Pi 包根，失败才用 `PI_CODING_AGENT_PACKAGE_ROOT`；本项目 pi CLI 是 `api/node_modules/@earendil-works/pi-coding-agent/dist/cli.js`，argv1 解析即可（冒烟实测 detached runner 正常拉起，脚本里另设 `PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT` 作兜底）。

## 5. monitor（pi-code）

- 工具 `monitor`：`command` / `description` / `timeout_ms`（deadline 默认 5 分钟、上限 30 分钟；触发 deadline 后结束并有一次收尾）。
- 输出回传：`sendMessage({customType:'monitor', content, display:true}, {triggerTurn})`，每批行数受 flood 抑制（`FLOOD_BURST=10` / 2s 补充）、单行 500 字符、单批 3000 字符。
- 与 background-bash 共享 `background-shells` 注册表 → `task_stop` 停任意后台命令（含 monitor）。
- 已实证帧：`custom` 消息 `customType:"monitor"`、`display:true`；`task_stop` 工具结果 `Stopped background command <id>.`。

## 6. 真实冒烟（一次性诊断脚本，临时项目 + 隔离 agentDir，18/18）

`scripts/_diag-pi-batch9-subagent-monitor.mjs`（untracked，不入库）：mkdtemp 全新项目 + 隔离 `PI_CODING_AGENT_DIR`（复制 settings、symlink npm 包目录、自建 mock `openai-completions` provider、预置 `trust.json=true`），RPC 直连驱动，不触碰任何已有项目或 `~/.pi/agent`。

| 段 | 断言 | 结果 |
| --- | --- | --- |
| A 在场性 | 工具列表含 `monitor` / `task_stop` / `subagent`（本机模型直接暴露） | PASS |
| B 前台子 agent + 审批 | 子 `write` 冒泡为父 `select`：title `Permission required (subagent, default mode)`，正文含待写路径与 diff；应答 Yes → 写盘成功、父会话收到 subagent 结果（`SUBAGENT-DONE`、非错误）；应答 No → 文件不存在、父会话可继续 | PASS ×7 |
| D monitor | monitor 启动 → `custom` 消息 `customType:"monitor"`、`display:true`；`task_stop` 结果 `Stopped background command m418f4172.` | PASS ×3 |
| C 后台子 agent | detached runner → 子 `write` 审批经 mailbox 回到父会话（自动应答 Yes）→ `subagent-async.txt` 写入；完成通知 `custom` 消息 `customType:"subagent-notify"` 到达（**display=false**，见 §7） | PASS ×3 |
| E | 全程无 `extension_error` | PASS |

> 帧层注意（本轮实证）：pi rpc 的 stdout 是**裸 `AgentSessionEvent`**，没有 `{type:"event", event:{…}}` 包裹。消息在 `message_end.message`；custom 消息可同时从 `entry_appended.entry`（`type:"custom_message"`）观察；工具结果在 `message_end`（role `toolResult`）或 `tool_execution_end`（`toolName` / `result` / `isError`）。

## 7. web 渲染口径（零代码改动）

- `pi-frames.ts` 把 `role:"custom"` 且 `display:true` 的消息投影为 system 消息，`metadata.custom.systemMessageType = customType`；`MessageRouter` 未知类型回落通用 `SystemChatBubble`（`monitor` 走此路，符合决策 9.4「通用气泡」）。
- 子 agent 工具调用走 `GenericToolUI`（决策 9.3「通用工具卡」）；`task_stop` 已有 `TaskStopToolUI`。
- **`subagent-notify` 的 display 规则**（0.90.0 源码 `notify.js`）：`display = 前台来源 || 状态非 completed || 带 scheduleOrigin`。即**正常完成的后台任务通知 display=false**——web 不显示气泡，但消息仍带 `triggerTurn` 唤醒模型，用户会看到模型随后的助手消息汇报。失败/暂停/前台完成才显示。这是产品语义，不是渲染缺口，不在本批改。
- 子 agent 审批卡复用 `pi_ui_request` select 通道（批次 1），移动/桌面同 UI。

## 8. 边界与风险

- **后台子 agent 审批依赖父会话进程存活**：父不在时 `backgroundAutoFallback=false` → deny（fail-closed，符合预期）。
- **子 agent 继承父 keeper 模式**：父 plan → 子只读；父 auto → 子 auto（`subagentsFollowAuto`）；default → 每步弹审批（web 上就是更多 select 卡）。
- **`subagents_enable` 首调多一轮模型往返**；不设 eager 是为省每请求 schema token。
- **detached runner 的 pi 解析**依赖父进程 argv1 或 `PI_CODING_AGENT_PACKAGE_ROOT`；本项目 CLI 是 node 脚本形态，已验证可用。若未来 pi 以独立二进制运行，需按 pi-spawn.js 顺序核对。
- **升级必须重核契约版本**：pi-subagents / pi-keeper 任一升级都可能改 `REGISTRY_KEY` / `RELAY_KEY` 或 ask 协议；不匹配时 keeper fail closed（表现为子 agent 审批全部被拒或桥接不生效）。升级检查清单：`/check-deps` → 重跑本批冒烟脚本 → security-review。
- **monitor 高频输出**已有 flood 抑制 + deadline；若真机仍刷屏，考虑专用通知行（当前通用气泡足够，未做）。
- 不影响批次 1–8：pi-code 自带 subagent 仍禁用；信任闸、hooks、codemode、长任务路径未改。

## 9. 安全边界核查（security review，2026-12-23）

security-reviewer subagent 因 API 错误未能完成，改为直接读源码核查（`pi-subagents@0.90.0` 源码 + `pi-keeper@0.2.2` 源码）。**结论：无 P0/P1 阻断项**。

### 9.1 命令执行面（workflow host 命令不可达）

- `runs.host` 命令走 `spawn(quoteExecutableForShell(cmd), { shell: true, env: process.env })`（`src/workflows/host-command.js:158`），但 `workflowHost` 只在「配置资源 + `authority.host` 已授权」时可用；对模型驱动的工具调用（`publicExecution`）**恒为 undefined**（`src/runs/foreground/subagent-executor.js` 多处：`workflowHost = workflowResource ? (authority.host ? run : undefined) : publicExecution ? undefined : run`）。即**模型无法通过子 agent tool 触发裸 shell 命令**，与工具描述「raw scripts cannot use runs.host」一致。
- 模型驱动的 raw workflow 脚本在沙箱里执行：`fork(workflow-script-process.cjs)` + Node `--permission --allow-worker`，只读挂 acorn / worker / process 相关文件，**空 env**、无 `NODE_OPTIONS`（`src/workflows/workflow-script-worker.js`）。

### 9.2 子会话权限不可提权（keeper 侧）

- **模式派生单向**：`childModeFor(mode, subagentsFollowAuto)` 只从父模式派生（plan→plan、auto→auto 仅当 `subagentsFollowAuto`、否则 default），子会话无法请求比父更高的模式（`subagents-bridge.ts:62`）。
- **判定取更严格者 + fail-closed**：后台 ask-server 的 `judgement` 用「更严格的两模式」（plan > default > auto），子会话声称的模式被 clamp；judge 抛错 → `deny`（`ask-server.ts:90-94/329-334`）。
- **ui-relay fail-closed**：registry 读不到 / 形状不对 / relay 调用抛错 → 视作 no relay → 子会话 deny（`ui-relay.ts:1-19`）；前台子会话找不到 relay、后台 runner 找不到父即 deny。

### 9.3 ask mailbox 文件面（后台子 agent 审批）

- 目录 = `~/.pi/agent/pi-keeper/asks/<sha256(parentSessionId)>`，**0700 目录链 + owner uid 校验 + 拒 symlink**（逐级创建，绝不建在 symlink 之后），文件 **0600 原子写**（`O_EXCL|O_NOFOLLOW` 随机名 tmp + rename）。
- 请求/回复做严格校验：`nonce`（16 字节随机）、`id` 白名单正则、**plain-JSON**（禁原型污染键、限制深度与键数）、字段白名单、大小上限（`ask-mailbox.ts::parseRequest/parseReply`、`secure-file.ts`）。
- 心跳文件 `<askDir>/alive` 同样走 `writeFileAtomic`（0600），`HEARTBEAT_STALE_MS` 过期即视为父不在 → 子会话 deny。

### 9.4 已知边界（同用户进程信任）

- ask mailbox 与 `trust.json` 同为本用户可写——**同 uid 的恶意进程**理论上可读取/伪造 mailbox 请求或回复。这是「同用户进程互信」的固有属性，与 pi-keeper 既有边界一致（批次 8 已记录「agent 同用户可写 trust.json」）。本批不新增更大暴露面。
- 后台子 agent 是 detached runner 独立进程，但其 write/bash 仍经同一套 keeper 权限门（冒烟实证：`subagent-async.txt` 需审批才写入）。

### 9.5 未启用即无面

pi-subagents 的 `subagent_supervisor` / `contact_supervisor` / worktree / missions / schedules 本批均未启用（默认配置），不构成攻击面。

## 10. 与其它能力的边界

| 面 | 本批 | 说明 |
| --- | --- | --- |
| 子 agent 审批 | ✓ 前台 relay + 后台 mailbox | 同一套 select 通道 |
| 子 agent 完成通知 | 帧流有、web 仅失败/前台显示 | display=false 语义见 §7 |
| monitor 事件 | ✓ 通用 system 气泡 | 决策 9.4 |
| 子 agent worktree / missions / schedules | 未启用 | pi-subagents 自带，按需后续批次 |
| pi-code subagent | 保持禁用 | §2 否证 |
