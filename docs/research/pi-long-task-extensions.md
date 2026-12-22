# Pi 长任务扩展调研（Todo / 后台任务 / 子 agent）

> 调研日期：2026-12-21。数据来源：awesome-pi.site 扩展月下载排行（2026-12-21 抓取）、pi.dev 包详情页、npm registry 下载统计（2026-11-20 ~ 2026-12-19）、GitHub API、扩展 README 与源码（main 分支）。
> 目的：为 Pi 运行时「批次 7 长任务候选」选型提供依据。**用户 2026-12-21 初选**：Todo 与后台任务倾向 `pi-code` 全家桶（需先评估权威性）；子 agent 三个候选（`pi-subagents` / `badlogic/pi-subagent` / `@tintinweb/pi-subagents`）全部列入比较；先落本文档，再进实现计划。

## 1. 结论摘要

- **创始人/官方组织面没有专门的 Todo 或后台任务扩展**。创始人 Mario Zechner（`badlogic`）与 `earendil-works` 的扩展集中在：`badlogic/pi-subagent`（★275，tmux 持久子 agent）、`pi-review`（★594）、`pi-review-loop`（★174）、`pi-voice`（★346）、`pi-claude-code`（★494）、`pi-durable-cloudflare`（★167）、`pi-extension-toolkit`。`badlogic/pi-skills`（★2703）只含 brave-search/browser-tools/gccli/gdcli/gmcli/transcribe/vscode/youtube-transcript，无 todo/background。
- **`pi-durable` 不是 Pi 扩展**，是 Earendil 官方在 Pi 1.0 同期发布的独立 durable agent harness（`@earendil-works/pi-durable`，10-01 发布，883 万次/月下载——被大量作为依赖安装），自带会话/任务持久化与后台任务模型，但不通过 `pi install` 装进 pi coding-agent，不能直接满足本项目「pi 会话内 Todo / 后台命令」需求。详见 §4。
- **`pi-code` 权威性评估**：中等偏上、可接受但非头部。作者 `ilovepixelart`（GitHub 2014 年注册，26 followers，20 个公开仓库）单人主导（475 commits），有 19 forks / 47 stars / 数个外部贡献者，含 SonarCloud 覆盖率门禁、biome + strict tsc + knip + vitest、CI e2e smoke，发版频繁（1.10.3，2026-12-12），月下载 15–17.7k。体量 1.2MB，1 个依赖（`@modelcontextprotocol/sdk`）。它是「Claude Code 体验全家桶」而非专注单点：todo / background bash / monitor / hooks / MCP / skills / subagents / goal / checkpoints / AskUserQuestion 等一包全带，需通过 `pi config` 逐资源开关。详见 §3。
- **头部单点方案**：Todo = `@juicesharp/rpiv-todo`（123.5k/mo）；后台任务 = `pi-background-tasks`（111k/mo）或轻量的 `pi-background`（11.8k/mo）；子 agent = `pi-subagents`（780k/mo，★4379）明显领先 `@tintinweb/pi-subagents`（185k/mo，★1562）与创始人 `badlogic/pi-subagent`（★275，最后推送 2026-09-30）。

## 2. 候选对比

### 2.1 Todo（任务清单）

| 候选 | 版本 / 许可 / 发布 | 月下载 | 核心机制 | 与本项目 rpc/web 适配 | 主要短板 |
| --- | --- | --- | --- | --- | --- |
| **pi-code 内 `todo`** | 1.10.3 / MIT / 2026-12-12 | 15.2k（整包） | 工具名 `todo`（action: add/start/complete/delete/clear/list；状态机 pending→in_progress→completed，同一时刻仅一个 in_progress）；变更快照写 **branch-local 自定义 session entries**（`session_start` / `session_tree` / `session_compact` 重放），兼容旧版 tool-result details；TUI 有 overlay widget（`ctx.hasUI` 才挂） | state 在 session branch，天然跟随 fork/rewind 与 compaction；无 UI 时工具照常工作；**web 需自写 todo 工具卡**（读取 toolResult.details / session entry） | 全家桶一条依赖链，启用 todo 也要装整个 pi-code；项目 `.claude` 有信任闸（headless 未信任不加载项目资源，全局件不受影响） |
| `@juicesharp/rpiv-todo` | 2.16.0 / MIT / 2026-11-26 | 123.5k | `todo` 工具 + `/todos` + live panel；每次变更完整快照记 session branch；`blockedBy` 依赖校验（dangling/self/cycle 拒绝）；按 session 隔离；9 locale | headless 仍有工具、无 UI；state 在 session branch，fork/compaction 兼容；web 需工具卡 | TUI panel 仅 TUI；体量小（121KB）单点更聚焦 |
| `@capdiem/pi-todo` | 0.3.2 / MIT / 2026-09-01 | 17k | 一次调用提交完整计划快照（key 身份、省略即删）、三状态、baseVersion 防陈旧写、至多一个 in_progress；状态存 tool-result details | 存 details → branch-aware；无 UI 照常工作 | **不处理 compaction**（丢 tool result 即计划重置）；无依赖校验；更新停在 9 月 |

### 2.2 后台任务

| 候选 | 版本 / 许可 / 发布 | 月下载 | 核心机制 | 与本项目 rpc/web 适配 | 主要短板 |
| --- | --- | --- | --- | --- | --- |
| **pi-code Background Bash + Monitor** | 1.10.3 / MIT / 2026-12-12 | 15.2k（整包） | 覆盖内置 `bash` 工具加 `run_in_background`、命令超时自动转后台（`sleep` 开头除外）、完成消息（`sendMessage` customType `bash-background`，`display: true`、`triggerTurn` 视会话有无 turn）、`task_stop`；`monitor` 工具把 stdout 行分批回传；后台注册表共享（`extensions/internal/background-shells.ts`）；`/reload` 与 session switch 保留运行中命令，quit 时全部停止 | 后台进程为 Pi 宿主子进程，存活 `/reload`；输出落文件供 `read` 读取；**web 需处理 customType `bash-background` 完成消息与 task_stop/monitor 工具卡**；Pi 无 UI 时 notice 走 session mailbox | 全家桶；进程寿命绑定 Pi 进程（API 重启会随 CLI 进程一起死，与现有 CLI 生命周期一致）；`/tasks` 只列不能停（停止靠 `task_stop`） |
| `pi-background-tasks` | 2.6.10 / ISC / 2026-10-13 | 111k | `bg_run`/`bg_status`/`bg_logs`/`bg_kill`，durable 输出文件、footer dock、终端态通知可唤醒 follow-up turn；另含 `bg_delegate`、Fusion 工作流、Anthropic attribution/sanitization 扩展 | 功能最重；attribution 扩展会改动父 Anthropic 路由请求（需评估是否要禁用）；5.8MB、Node ≥22.19 | 重依赖与额外行为面；是否适配 rpc settle 未见说明 |
| `pi-background` | 0.4.19 / MIT / 2026-12-17 | 11.8k | `bg_run`/`bg_status`/`bg_kill`；2 分钟自动转后台、ctrl+b、存活 `/reload`；`pi -p`/`--mode json` 退出前等 jobs；**`--mode rpc` 宿主设 `PI_BACKGROUND_SETTLE_WAIT=1` 也等待** | 65.9KB 0 deps；对 rpc 语义有明确开关 | 社区规模小；UI 行显示只在 TUI |
| `pi-patty-bg-tasks` | 1.1.6 / MIT / 2026-07-08 | 792 | Claude Code parity：bash override、`bash_bg`、`jobs`（list/output/kill/attach/search/cleanup/stats）、`job_decide`、`agent_bg`（detached `pi -p`）、`monitor`；16 job 上限；直接 Node `child_process.spawn` + fd 捕获到 `/tmp/pi-bg/<id>.log`；session restore 只恢复当前进程 job | 功能全；要求 Pi v0.37+ | 月下载不足 1k，最后发布 2026-07 |

### 2.3 子 agent（批次 7 只比较；批次 9 已落定 pi-subagents@0.90.0，见 [pi-subagent-monitor.md](./pi-subagent-monitor.md)）

| 候选 | 版本 / 许可 | 月下载 / ★ | 运行模型 | 备注 |
| --- | --- | --- | --- | --- |
| `pi-subagents`（nicobailon） | 0.90.0 / MIT / 2026-11-22 | 780k / ★4379 | foreground 子会话在父进程内流式；background 子会话在 detached runner 进程；`subagents_enable` 懒激活（先暴露 loader 再暴露 `subagent` schema，保护 prompt cache）；`bg_wait`、FleetView TUI、worktree、per-agent memory、missions/schedules | 生态头部，最近推送 2026-12-20 |
| `@tintinweb/pi-subagents` | 0.27.0 / MIT / 2026-12-13 | 185k / ★1562 | 第二大子 agent 包（待细读功能细节） | 最近推送 2026-12-17 |
| `badlogic/pi-subagent`（创始人） | GitHub only？/ 无 license 文件 | ★275，39 forks / 最后推送 2026-09-30 | `subagent spawn --name ... --prompt ...`：独立 tmux session + 独立 Pi JSONL session；父可 inspect/steer/queue follow-up/attach TUI；CLI 在 `~/.pi/agent/bin/subagent` | 创始人件，但 tmux 独立进程模型接入 web/rpc 需额外适配；半年未更新、无 license 文件需注意 |

## 3. `pi-code` 权威性评估（回答「3 的权威性如何」）

- **作者与社区**：GitHub `ilovepixelart`（Alex，2014 年注册，26 followers，20 public repos）；仓库 2026-07-17 创建，47 stars、19 forks、2 open issues，作者本人 475 commits，另有 dependabot 及约 8 位外部贡献者（最高 12 commits）。不是官方/创始团队件。
- **工程成熟度**：README 挂 SonarCloud 覆盖率/质量门禁/Reliability/Maintainability/Security 徽章；开发门禁 `npm run check`（biome + strict tsc + knip + vitest with coverage floors）；`scripts/e2e-smoke.sh` 无模型头less 冒烟 + tmux 真 TUI e2e + 全功能 e2e；tests/ 下 ~70 个测试文件（含 background-bash / todo 相关）。发版频繁：v1.9.0 → v1.10.3 在 2026-11-15 ~ 12-12 间 5 个版本。
- **下载量**：npm 11-20 ~ 12-19 共 15,248 次/月（pi.dev 显示 17.7k/mo、3,530/wk），在 awesome-pi.site 排行 17.7k 档，远低于单点头部（rpiv-todo 123.5k、pi-background-tasks 111k），但高于多数长尾扩展。
- **依赖面**：1 个运行时依赖 `@modelcontextprotocol/sdk ^1.30.0`，5 peers；包体 1.2MB；要求 pi ≥0.80.5（0.99.x 推荐）、Node ≥22.19。
- **安全/信任模型**：项目 `.claude` 视为不可信，用户确认后才加载项目 MCP/hooks/agents/rules/commands/skills；headless（`pi -p`）在未信任项目里不加载任何项目资源。全局 `~/.claude` 配置 scope 仍会被读取（`CLAUDE_CONFIG_DIR` 可重定位）。
- **定性**：个人维护但工程纪律扎实、发版活跃的中型扩展；不是官方件，也不如头部单点扩展流行。选它 = 用「全家桶 + 逐资源开关」换「一次覆盖批次 7 与批次 8（Claude 配置/hooks 迁移）」的潜力，代价是信任面更大（需要启用哪些资源要显式白名单，并逐文件过 security-review）。

## 4. `pi-durable` 是什么（回答「不是还有一个 pi-durable 吗」）

- `@earendil-works/pi-durable`（Earendil Works 官方，仓库 `earendil-works/pi` 的 `packages/durable`，1.10.0，2026-12-11）是 **Pi Durable**：一个独立的 durable agent harness（"Durable conversation, task, and document runtime for Pi"），与 Pi 1.0 同日发布，官方定位是为「长跑、可持久、可在任意运行时（Bun / Cloudflare Durable Object 等）运行的 agent 应用」提供框架。
- 能力：storage backend（memory/SQLite/JSONL + 一致性套件）、每步任务 checkpoint、崩溃后恢复、`submit` 幂等 requestId、**内建 background task 语义**（conversation 拥有但不属于当前 turn 的后台任务，abort 不杀后台任务；`/tasks` 面板）、工具经 ExecutionEnv（Node / remote SSH）执行、文档状态（`@earendil-works/chord`）。配套 `earendil-works/pi-durable-cloudflare`（★167）是 Cloudflare 上跑 Pi Durable 的样例。
- **不是 pi coding-agent 的扩展**：不通过 `pi install` 加载，使用方式是写代码 `Harness.open(...)` 自己搭 harness；`pi-durable` 月下载 883 万主要是被 `pi-ai`/SDK 等依赖链路作为依赖安装，不代表扩展使用量。
- 与本项目的关系：它是「如果我们要重写 api 侧 pi 运行时为持久化 harness」的候选方向，而不是「在现有 pi 会话里加 Todo / 后台命令」的扩展。本轮批次 7 不采用；可记入后续架构选项（本项目 pi 会话模型当前是 rpc spawn + JSONL session 文件 + relay）。

## 5. 结合本项目的适配性要点（实现计划前需验证）

1. **TUI-only 面不渲染**：本项目 pi 走 rpc，扩展的 `setWidget` / overlay / `/todos` 等交互面板在 web 不可见；工具本身照常注册并产生 `tool_call` / `tool_result` 事件，需要为 `todo`、`task_stop`、`monitor`（以及 pi-code 的后台完成消息）在 web 写专用工具卡 / 消息渲染。
2. **状态存放位置**：pi-code todo 的快照写 **branch-local 自定义 session entry**（旧版回退读 tool-result details），在 `session_start` / `session_tree` / `session_compact` 重放——与批次 4 fork/回滚、compaction 天然兼容，但需要确认我们的 `pi-frames` / JSONL 读取路径能识别自定义 entry 与 `details`（`details` 回填 artifact 已在批次 6 打通）。
3. **后台完成消息**：pi-code background-bash 用 `sendMessage({ customType: 'bash-background', display: true }, { triggerTurn })` 发完成通知；需确认 rpc 事件流里这类自定义消息的形状并在 relay / web 正确呈现（不依赖 TUI）。
4. **API 重启/会话生命周期**：后台 shell 是 Pi 进程子进程，`/reload` 与 session switch 保留，**Pi 进程退出（含 API 重启导致 CLI 结束）即全部停止**（quit 事件会主动停）；与现有 pi rpc spawn 生命周期一致，需在文档/UI 说明，避免用户误以为跨重启持久。
5. **工具集与模式交互**：pi-code 覆盖内置 `bash` 工具加 `run_in_background`；需确认与 pi-keeper 的权限/plan 模式钩子（`tool_call` 拦截、codemode 嵌套调用）兼容；codemode 内调用 bash 是否继承 `run_in_background` 需验证。
6. **pi-code 资源启用范围**：一包多扩展，需通过 `pi config` / settings 只启用本轮需要的资源（至少 `todo`、`background-bash.ts`、`monitor.ts`；其余 hooks/MCP/plugins/subagent 等默认关闭或按后续批次评估），否则会改变全局行为面（例：它读取 `~/.claude` 配置、注册 hooks、覆盖 bash 工具）。
7. **供应链与安全审查**：`pi-code` 1.10.3 发布于 2026-12-12（调研日 9 天，≥7 天合规），依赖 `@modelcontextprotocol/sdk ^1.30.0`；装前需读源码确认：文件写入路径（`~/.pi`、`~/.claude` 读取）、子进程 spawn 参数、网络访问（web 搜索/SSRF guard）、hooks 执行、project trust 存储位置；安装位置应走本项目 pi 插件管理（批次 5）或受控 settings，不默认改用户全局。

## 6. 用户初选与待决问题

- **Todo**：`pi-code` 的 `todo`（用户初选，待权威性结论确认后落定）。
- **后台任务**：`pi-code` 的 Background Bash（用户初选）。
- **子 agent**：`pi-subagents` / `badlogic/pi-subagent` / `@tintinweb/pi-subagents` 三者比较后，批次 9 已落定 **pi-subagents@0.90.0**（pi-code 自带 subagent 因与 pi-keeper 权限门不兼容而否证），见 [pi-subagent-monitor.md](./pi-subagent-monitor.md)。
- 待进 plan mode 时确认：是否同时启用 pi-code 的 `monitor`；pi-code 装全局还是会话/项目级；只启用 todo + background-bash 的资源裁剪方式；web 工具卡形态（todo 列表卡 / 后台任务卡 / 完成通知消息）；是否顺带评估 `rpiv-todo` 作为 todo 的备选（若 pi-code 全家桶信任面过大）。

### 6.1 落地结果（2026-12-21，批次 7 已拍板）

- **最终选型**：`npm:pi-code@1.10.3`（2026-12-12 发布，≥7 天合规），**只启用 `extensions/todo.ts` 与 `extensions/background-bash.ts`**；`monitor` 及其余 25 个扩展/目录项用 settings 对象形态的 `-pattern` 黑名单显式禁用（不用 plain allowlist——否则 toggle 会误启用其余资源）。安装经批次 5 的 `/api/pi/packages` 插件管理通道；`~/.pi/agent/settings.json` 改前字节备份 `.bak-batch7`。
- **api 历史回放**：`buildHistoryLines` 支持 `custom_message` 条目（合成 `role:"custom"` 的 `message_start`/`message_end` 帧，`customMessageFromEntry` 纯函数）；`custom`（todo 状态快照）条目继续跳过。
- **web 帧管道**：`pi-frames` 支持 custom role（`message_start`/`end` 去重、`display === true` 投影为 system 消息并带 `metadata.custom.systemMessageType = customType`）；`pi-agent-adapter` 状态行改为多 key map（`statusLines`，保留 `data-pi-status={key}`）。
- **web UI**：`TodoToolUI`（折叠头进度 x/y、展开状态图标/删除线/error 行/空态/上限 100 条与截断/无 details 降级）、`PiBashToolUI`（`run_in_background` 或结果文本判定 →「后台」徽章）、`TaskStopToolUI`、`bash-background` 完成通知轻量行（i18n 前缀「后台任务」+ pi 原文，不翻译）。
- **真实 pi 冒烟已验证**（一次性诊断脚本，本地 mock OpenAI provider）：todo add/start 卡与 details；后台 `sleep 4; echo done` → live 完成通知一条（`triggerTurn` 触发收尾）→ 刷新后历史回放仍恰好一条；`sleep 30` → `task_stop` 停止（状态行清除、不产生额外完成通知）；`background-shells` 与 `pi-keeper-mode` 状态行并存、ANSI 剥离；API 重启（respawn）后 pi 进程与其后台 shell（`sleep 40`）一并停止——**后台命令与 pi 进程同生共死，不跨重启持久**。
- **后续可选**（不在本批）：`monitor` 的 `-extensions/monitor.ts` 可从黑名单移除即可单独启用；子 agent 三者仍只比较未选。

## 7. 来源

- awesome-pi.site/extensions 排行（2026-12-21 抓取）
- pi.dev/packages/pi-code、pi.dev/packages/… 各包详情页（2026-12-21）
- npm registry 下载统计（last-month 2026-11-20 ~ 2026-12-19）
- GitHub API：`ilovepixelart/pi-code`、`nicobailon/pi-subagents`、`tintinweb/pi-subagents`、`badlogic/pi-subagent`、`earendil-works/pi-durable-cloudflare`
- pi-code 源码：`extensions/todo.ts`、`extensions/background-bash.ts`、`docs/*.md`（main 分支原始文件）
- Earendil blog《Pi Durable》（2026-10-01）与 `earendil-works/pi/packages/durable` README
