# Pi 批次 8：Claude 配置 / hooks 迁移（pi-code 扩展启用 + 项目信任闸）

> 2026-12-21。承接 [pi-access-options.md](./pi-access-options.md)（pi 接入路线）与 [pi-long-task-extensions.md](./pi-long-task-extensions.md)（批次 7 选型）。本文记录「pi 会话读取并执行项目 `.claude` 配置」的落地形态：启用哪些 pi-code 扩展、项目信任如何决定、以及为什么不走「pi-code 自带 confirm」路径。

## 1. 目标与结论

pi 会话（web 端 RPC 形态）要获得与 Claude Code 会话一致的项目配置能力：

- 项目 `CLAUDE.md` 的 `@path` import、`CLAUDE.local.md`、`.claude/CLAUDE.md`；
- `.claude/rules/*.md` 注入；
- `.claude/skills` → pi skill 系统（`/skill:name`）；
- `.claude/commands` → slash 命令 + `slash_command` 工具；
- `.claude/settings*.json` 的 Claude hooks（SessionStart / PreToolUse / PostToolUse / Stop / PreCompact 等）在 pi 会话中执行。

落地 = ① 启用 pi-code@1.10.3 的对应扩展（本机 `~/.pi/agent/settings.json` 黑名单裁剪，不入库）；② 在 **api spawn 前**完成项目信任决定并写入 pi 的 `~/.pi/agent/trust.json`（rpc 下 pi-code 自带 confirm 必然死锁，见 §3）。

**验证**：api 单测 43 项（runtime 38 + stream 5）+ 真实 pi 冒烟：批次 8 基础 20/20 + 新建临时项目 fixture 28/28（真实 hooks 全链 / PreCompact / `.mcp.json`，见 §6）。

## 2. 启用集合

pi-code 以 `npm:pi-code@1.10.3` 包条目挂在 `~/.pi/agent/settings.json`，其 `extensions` 字段是 **`-pattern` 黑名单**（列出的不加载；升级新增顶层资源默认启用，升级前必须重核）。

| 扩展 | 本批 | 理由 |
| --- | --- | --- |
| `hooks/index.ts` | **启用** | 执行 `.claude/settings*.json` 的 Claude hooks（`sh -c` 读 stdin JSON；`ask` 走 `ctx.ui.confirm`，命中现有权限审批通道） |
| `claude-rules.ts` | **启用** | 注入 `.claude/rules/*.md`（全局 + 已批准项目；带 `paths:` 的按文件匹配附加） |
| `context-imports.ts` | **启用** | 解析 `CLAUDE.md` 的 `@path` import（递归 ≤4 层、预算 256KB/50 文件）+ 加载 `CLAUDE.local.md`、`.claude/CLAUDE.md`、用户 `~/.claude/CLAUDE.md`、managed 文件 |
| `commands.ts` | **启用** | `.claude/commands` → slash 命令 |
| `skills.ts` | **启用** | `.claude/skills` → pi skill 系统 |
| `mcp/index.ts` | 启用（可选面） | 读 Claude MCP 配置（`~/.claude.json` 用户级、项目 `.mcp.json` 仅已批准）；与本项目 ar-hub 注入不撞名 |
| `todo.ts`、`background-bash.ts` | 启用（批次 7） | 长任务能力 |
| `env-settings.ts` | **不启用** | 会把用户 `~/.claude/settings.json` 的 `env` 无条件注进 pi 进程（含 provider token / 代理地址），改变 provider 路由与安全面；且与 `piSpawnEnv` 白名单冲突。未来要启用须先把 env 来源拆分/白名单化 |
| `status-line.ts` | 不启用 | 用户 statusline 命令 1s 级刷新，web 侧无消费物、纯开销 |
| `output-styles.ts` | 不启用 | 当前无消费物 |
| `plugins.ts` | 不启用 | Claude marketplace plugins 面大，后续单独批次 |
| `subagent/*` | 不启用 | 用户要求另行商量 |
| 其余（`memory`/`question`/`session-title`/`thinking`/`web`/`plan-mode`/`git-checkpoint`/`goal`/`init`/`context-usage`/`monitor`/`notify`/`version-floor`/`settings-flags`） | 不启用 | 其他功能批次，维持黑名单 |

配置备份：`~/.pi/agent/settings.json.bak-batch8`。核对启用集合：`GET /api/pi/packages` 的 `enabled` 列表应为 `todo` + `background-bash` + 上表启用项。

## 3. 项目信任闸：为什么不能交给 pi-code 的 confirm

### 3.1 rpc 启动期 UI 请求必然死锁（pi 1.10 实测时序）

`runRpcMode` 的执行顺序是：

1. `await rebindSession()` —— 串行执行所有扩展的 `session_start`；
2. **之后**才 `attachJsonlLineReader(process.stdin, …)`。

pi-code 的 `project-approval.isProjectApproved` 在 `session_start` 期间、发现无信任决定且 `ctx.hasUI` 时调用 `ctx.ui.confirm("Trust this project?")`，该 confirm 以 `extension_ui_request` 形式发到 stdout 等待应答——但此时 stdin 读取器尚未 attach，**应答永远读不到**，confirm promise 永不 resolve；无活跃 handle 时进程 `beforeExit` code 0 退出。即：rpc 下「首次打开项目」必然卡死在信任弹窗，除非 spawn 前就已有 `trust.json` 决定或传了 `--no-approve`。

扩展事件侧同样无解：`project_trust` 事件由 pi 在 `--no-approve` 或缺省 `ask` 时发出，但事件处理同样在 stdin attach 之前，扩展内 confirm 同样死锁。因此**任何「启动期向 web 要答案」的方案都不可用**，信任必须在 spawn 前定。

### 3.2 落点：api spawn 前预检 + 复用现有 `pi_ui_request` 通道

信任决定落在 pi 自己的 `~/.pi/agent/trust.json`（`ProjectTrustStore`，与终端 pi / pi-code 共用；父目录条目会被最近祖先继承，路径 realpath 化，写入带 `proper-lockfile` 同步锁）。

| `readPiProjectTrust(projectPath)` | 行为 |
| --- | --- |
| `true` | 正常 spawn（pi-code `savedDecision=true`，不弹窗；pi 自身闸 trusted） |
| `false` | 正常 spawn（pi trusted=false、pi-code 不加载项目资源、不弹窗） |
| `null`（无决定） | 流控制器 `open()` 先经本 socket 发 `pi_ui_request`（`method:"confirm"`）询问；**确认** → 写 `true` 再 spawn；**取消 / 60s 超时 / socket 关闭** → 不写文件，本次 spawn 传 `--no-approve`（不加载项目配置、无弹窗），下次打开再问 |

- 前端零新 UI：`pi_ui_request` 已由 `PiUiRequestDialog`（共享 `ConfirmDialog`）消费，确认发 `{id, confirmed:true}`，取消 / Esc / 遮罩发 `{id, cancelled:true}`；服务端 `respond_ui` 先结算信任请求（请求 id 不在 runtime 的 `pendingUi` 里），回 `pi_ui_resolved` 清卡片。
- 结算路径完整：确认 / 取消 / **60s 超时 / 发起 socket 关闭**都会结算；超时也补发 `pi_ui_resolved`（否则确认卡永久留在界面上）。只认**发起询问的那个 socket** 的回答，多端并发时别的 tab 不能代答。
- 无决定时**无条件询问**（不按 `hasClaudeShapedConfig` 精确判定）：避免 pi-code 升级新增配置类型漏判时再次死锁；代价 = 每项目首次打开多一次确认。
- 结构性兜底：`doEnsureRunning` 里 `projectTrusted = readPiProjectTrust(...) === true`，`noApprove = !projectTrusted`——**任何非 true 都强制 `--no-approve`**，即使 `ensureProjectTrust` 因异常没跑成，也不会走启动期 confirm 死锁路径。
- 未信任进程按决定切换：`restartForTrustChange(runtimeKey, desiredTrusted)` 是唯一入口——运行中 entry 的 `projectTrusted` 与目标决定不一致时 kill → `await proc.exited` → 若 entry 仍在 `sessions` 表则手动 `handleExit`（身份守卫幂等）→ 调用方随后的 `ensureRunning` 重拉。**确认 TRUE** 与 **已有决定但进程形态不一致**（同项目另一会话确认 / 外部撤销）两条路径都走它，即双向同步：外部把 trust 改成 false、下次 `open()` 也会把仍以已信任形态运行的进程重启为未信任。**回合在飞（`status` 为 `working` / `blocked`）时不重启**：kill 会丢未落盘的 turn 输出；决定已落盘，当前进程保持原形态跑完，下次进程启动自然按新决定加载。
- 写盘失败不静默：`ensureProjectTrust` 返回 `{asked, approved, persisted, restarted}`；`persisted=false` 时流控制器发 `SESSION_TRUST_PERSIST_FAILED` 错误帧，明确「本次仍以未信任形态运行」，不让确认卡消失被误解为配置已加载。
- 多端并发：`ensureProjectTrust` 入口即按 `runtimeKey` 单飞（`trustAsks` map，覆盖询问 + 落盘 + 重启整段），同一会话两个 tab 不会弹两张卡（另一个 tab 的 `open` 复用同一次询问结果）。

### 3.3 与 pi-code 终端语义的刻意差异

pi-code 终端「取消/拒绝均写 false」（永久记住）。web 端 API 只在**确认**时写 `true`；取消/超时**不落盘**——web 用户取消可能只是没空看，不应被永久记住为「拒绝本项目配置」。未信任形态仍可正常对话（只是不加载项目 Claude 配置）。

### 3.4 信任闸管不到的那一层：pi 原生上下文文件

pi 文档明确：`AGENTS.md` / `CLAUDE.md` 等上下文文件**不受项目信任约束**（`docs/security.md`「Context files … load regardless of project trust」）。因此：

- 项目 `CLAUDE.md` 原文与其中 `@path` import 在 **untrusted 会话里同样会进入 system prompt**（import 解析由 pi-code `context-imports` 完成，它对 pi 原生块的 import 不做批准门控——与 Claude Code 行为一致）；
- 信任闸真正管控：`.claude/rules`、`.claude/skills`、`.claude/commands`、`.claude/settings*.json` hooks、`CLAUDE.local.md`、`.claude/CLAUDE.md`、`.mcp.json`、`.pi/*` 资源。

这条边界已由冒烟 B 分支实证（untrusted：`SMOKE-ONBOARDING` / `SMOKE-RULE-MARKER` / `SMOKE-LOCAL-MARKER` / `SMOKE-DOTCLAUDE-MARKER` 全不在，`PROJECT-CLAUDE-MARKER` 与 `SMOKE-IMPORT-MARKER` 在）。安全含义：untrusted 项目的 `CLAUDE.md` 文本仍进上下文，但不会触发 hooks 执行与规则/技能/命令加载；「文本注入」与「执行」两条面分开。

### 3.5 重置信任

- 终端在该项目目录跑 `pi`，用其信任交互重新决定（与 web 共用同一份 `trust.json`）；
- 或删 `~/.pi/agent/trust.json` 里对应路径的条目（键 = realpath 后的项目路径）；
- 注意父目录条目会被继承（在 `PROJECTS_ROOT` 顶层批准过一次，其子项目都视为已信任）。

## 4. 改动文件

| 文件 | 改动 |
| --- | --- |
| `api/src/pi-agent-runtime.ts` | 新增 `piAgentDir()` / `readPiProjectTrust()` / `writePiProjectTrust()`（`ProjectTrustStore` 薄封装）；`buildPiRpcSpawnArgs` 增加 `{ noApprove?: boolean }`（追加 `--no-approve`）；`PiSessionEntry.projectTrusted`；`doEnsureRunning` 按 trust 决定 noApprove；新增 `ensureProjectTrust` / `doEnsureProjectTrust`（返回 `{asked, approved, persisted, restarted}`；**入口单飞**；确认 → 写 true → `restartForTrustChange`；已有决定但运行进程形态不一致同样走 `restartForTrustChange`，双向；在飞回合延后） |
| `api/src/pi-agent-stream.ts` | `open()` spawn 前 `ensureProjectTrust`（复用 socket 弹 confirm）+ `closedSockets` 多次守卫 + 询问后复查会话是否仍存在；写盘失败发 `SESSION_TRUST_PERSIST_FAILED`；`askProjectTrust`（60s 超时补发 `pi_ui_resolved`、socket 关闭按取消结算、send 失败即取消）；`respond_ui` 先结算信任请求（校验发起 socket）并回 `pi_ui_resolved`；构造函数第 3 参 `{ trustPromptTimeoutMs?: number }`（测试注入超时） |
| `api/src/pi-agent-runtime.test.ts` | args 断言（默认不含 `--no-approve`；`noApprove` 追加）；`trust.json` 读写与父目录继承；`piAgentDir` 环境变量优先级；确认后重启未信任进程（fake pi 记录 pid，验证新旧进程不同）；**外部决定同步**（无决定 spawn → 外部写 trust=true → `ensureProjectTrust` 返回 `restarted:true` 且不再询问、新 pid；再外部写 false → 同样重启、仍不询问） |
| `api/src/pi-agent-stream.test.ts`（新，5 用例） | 无决定 → 弹卡 → 确认写 true 且继续拉起；取消不落盘仍拉起；确认期间 socket 关闭 → 按取消结算且不拉起；**确认超时 → 补发 `pi_ui_resolved`、不落盘、仍以未信任拉起**；**确认但写盘失败 → 发 `SESSION_TRUST_PERSIST_FAILED`、会话仍拉起** |
| `~/.pi/agent/settings.json`（本机配置，不入库） | 黑名单移除启用项；备份 `.bak-batch8` |

不改：pi-code 源码、pi-keeper / codemode、批次 1–7 的 UI/帧逻辑、`buildPiTerminalArgs`（终端形态信任交互交 CLI，仍不带 `--no-approve`）。

## 5. 影响面与成本

- **`@import` 体积**：本仓 `CLAUDE.md` import 了 `GUIDLINES.md`（2.4KB）、`state-sync-principles.md`（3.3KB）、`frontend-notes.md`（130KB）；启用 `context-imports` 后约 130KB+ 进入每条 pi 会话 system prompt（预算 256KB 内不截断）。这是与 Claude 会话一致性的代价，用户已拍板接受。
- **hooks 执行面**：项目 hooks 以 `sh -c` 执行（`PostToolUse` 的 format 脚本等），安全边界 = 首次确认 + `trust.json`。
- **用户级 hook**：`~/.claude/settings.json` 的 `UserPromptSubmit`（`codegraph prompt-hook`）在 pi 会话每个 prompt 都会跑。
- **MCP**：项目 `.mcp.json`（本仓 = Cloudflare docs MCP）仅已批准项目加载。
- **env 不漏**：`env-settings` 未启用，pi 子进程 env 仍由 `piSpawnEnv` 白名单构造（冒烟实证不含用户 Claude env 键）。

## 6. 验证证据

- `api/src/pi-agent-runtime.ts` / `pi-agent-stream.ts` 单测：**43 pass**（runtime 38 + stream 5；含信任读写、父目录继承、确认/取消/socket 关闭/超时/写盘失败、确认后重启未信任进程、外部决定双向同步重启）。
- 真实 pi + pi-code@1.10.3 冒烟（一次性诊断脚本，临时项目 + mock OpenAI provider；`~/.pi/agent` 三文件逐字节还原）：
  - **A（trust=true，12 项）**：无启动期 `extension_ui_request`；`get_commands` 含 `.claude/skills` 的 smoke-skill 与 `.claude/commands` 的 smoke-cmd；provider 请求含 SessionStart hook stdout（`SMOKE-ONBOARDING`）、`@import`（`SMOKE-IMPORT-MARKER`）、`.claude/rules`（`SMOKE-RULE-MARKER`）、`CLAUDE.local.md`（`SMOKE-LOCAL-MARKER`）、`.claude/CLAUDE.md`（`SMOKE-DOTCLAUDE-MARKER`）；pi 进程 env 不含用户 Claude `settings.env` 键；无 `extension_error`。
  - **B（trust=false，8 项）**：同样无启动期 confirm；`get_commands` 不含 smoke-skill / smoke-cmd；hooks / rules / `CLAUDE.local.md` / `.claude/CLAUDE.md` 全部不加载；无 `extension_error`；`CLAUDE.md` 与其 import 按 pi 原生语义仍在（见 §3.4）。
- 真实 hooks + MCP fixture（A3/A4，一次性诊断脚本；**全新临时项目 + 隔离 `PI_CODING_AGENT_DIR`**，不触碰任何已有项目或 `~/.pi/agent`；**28/28**）：
  - 预置 trust=true 时无启动期 confirm；PreToolUse `ask` 运行期弹 `pi-code` 确认卡（title `Allow write?`、message 为 hook 的 reason），payload `tool_name=Write`、`file_path` 为绝对路径、`CLAUDE_PROJECT_DIR` 指向 fixture；pi-keeper 默认模式权限门（`extension_ui_request method:"select"`，title 前缀 `Permission required`）与 pi-code confirm 两条 UI 通道分别应答，放行后 PreToolUse 才继续执行。
  - PostToolUse 对 `.ts` 运行真实 `.claude/hooks/posttooluse-format.sh`，fixture `node_modules/.bin/oxfmt`（symlink 本仓真实二进制）把写入内容格式化为 `export const x = { a: 1, b: 2 };\n`；拒绝分支确认卡弹出且目标文件未创建。
  - UserPromptSubmit `additionalContext` 经 `claude-hook-context` 注入并出现在 provider 请求；CLAUDE.md 与 marker 同样在场；全程无 `extension_error`。
  - PreCompact `precompact.sh` 被触发并输出 `<precompact-handoff>`；**但 pi-code `session_before_compact` 只用 PreCompact hooks 做 block 判定/通知，stdout 不注入压缩摘要**；压缩完成后 `SessionStart(source=compact)` 使真实 `session-start.sh` 重跑（`<onboarding>` 计数 +1），其 stdout 随 `claude-hook-context` 注入压缩后的 provider 请求（`FIXTURE-HANDOFF-MARKER` 复现）。fixture 隔离 agentDir `settings.json` 设 `compaction.keepRecentTokens: 1` 让小会话满足压缩准入。
  - MCP：已信任项目 `.mcp.json`（`alwaysLoad:true`）加载出 `mcp__fixmcp__echo`；未信任（`--no-approve`）时不加载任何 `mcp__fixmcp__*`；显式 `--extension ar-hub-mcp.mjs` 注册的 `mcp__ar_hub__ping` 在两种形态均在场（不受信任闸影响）。

## 7. 已知边界 / 后续

- **denylist 不封闭**：pi-code 升级若新增顶层资源会默认启用，升级前必须重核并更新黑名单（批次 7 security P2-2 同一债）。升级检查清单：`/check-deps` 核发布日 → 比对 `pi-code/extensions` 顶层资源与黑名单 → 新增项逐个判风险 → 启用集合回归（`GET /api/pi/packages`）→ security-review。
- **`hasClaudeShapedConfig` 未用于裁剪询问面**：当前无决定即问；若希望「无 Claude 配置的项目不问」，需要接受 pi-code 新增配置类型漏判的风险（会重新引入死锁面）。代价是每个项目首次打开多一次确认（审批疲劳）。
- **REST/创建入口先 spawn 未信任形态**：会话创建（`session-registry` → `startAgent`）会先以 `--no-approve` 拉起，首个 WS `open()` 才询问；确认后重启一次。用户可感知的代价 = 首次打开多一次进程冷启动（秒级）。无 WS 的纯 API 使用（如后台发消息）不会触发询问，保持未信任形态运行。该路径的 `metadata.projectPath` 来自创建时解析结果（不重新 resolve——项目改名后旧会话按旧路径判信任，属可接受边界）。
- **信任文件与 agent 同用户可写**：`trust.json` 对 pi 进程自身可写（agent 的 shell 工具同用户），理论上被 prompt injection 操控的 agent 可把别的项目写成已信任。这是 pi 与 pi-code 共用的原生模型（终端 pi 同样如此），本批未加写保护；高敏感部署可把 `~/.pi/agent` 置于独立用户/只读挂载。
- **canonical 路径的目录重建继承**：信任键是 realpath——先删除目录再重建同名目录，新目录仍继承旧 approve 决定。与 pi `ProjectTrustStore` 原生语义一致，未加 inode 校验。
- **审批发生在飞回合时延后重启**：见 §3.2——当前进程以未信任形态跑完，项目配置在下次进程启动才生效（用户可能在同会话内感觉「批准了但 hooks 还没生效」）。
- **单飞按 `runtimeKey`，跨会话通过 `trust.json` 同步**：同一会话多 tab 共享一次询问/落盘/重启。不同会话共享同一份 `trust.json`——已有决定但运行进程形态不一致（同项目另一会话确认 / 外部撤销）时 `restartForTrustChange` 按决定重启空闲进程；**无决定时**并发首次打开仍可能各自弹一张卡（尚无决定可读），任一落盘后其余会话的后续 `open()` 读到决定即按决定同步、不再询问。
- **PreCompact hook 的 stdout 不注入压缩上下文**：pi-code 的 `session_before_compact` 只执行 PreCompact hooks 用于 block 判定与通知；压缩后的上下文注入依赖 `SessionStart(source=compact)` 的 stdout（与 Claude Code 一致）。依赖 PreCompact stdout 向压缩摘要传话的脚本在 pi 下不会生效。
- **`env-settings` 未启用**：pi 会话看不到 `~/.claude/settings.json` 的 env（provider token 由本项目自己的 credential 层注入）。
- **状态行 `status-line.ts` 未启用**：pi 会话没有用户 statusLine 内容。
