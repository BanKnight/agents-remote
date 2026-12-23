# Pi 批次 11：memory（跨会话持久记忆）

> 2026-12-23。承接 [pi-plan-mode-question.md](./pi-plan-mode-question.md)（批次 10）与 [pi-code-config-migration.md](./pi-code-config-migration.md)（批次 8 的 pi rpc 启动与配置迁移）。本文记录「pi 会话具备 Claude Code 风格跨会话持久记忆」的载体选择、store 布局、设置链、注入机制、权限处置与实证。

## 1. 目标与结论

给 pi 会话补 Claude Code 风格的**跨会话持久记忆**：模型把用户偏好 / 反馈 / 项目决策写成 markdown 条目，索引（`MEMORY.md`）每轮注入系统提示，新会话无需重新告知。

| 能力 | 载体 | 理由 |
| --- | --- | --- |
| 记忆实现 | **pi-code@1.10.3 的 `extensions/memory.ts`**（从 `~/.pi/agent/settings.json` 黑名单启用） | pi 本体（1.10.0）**没有 memory**：内建工具仅 8 个（read/bash/powershell/edit/write/grep/find/ls）、无 `autoMemory*` 设置键、无 `/memory` 命令；pi-code 是唯一真实实现，启用手法与批次 7/10 启用 `todo`/`question` 完全同构 |
| store | **独立 pi store**：`<agentDir>/memory/<project-slug>/` | 用户拍板 11.1-B；`autoMemoryStorage` 缺省即 `"pi"`，**零配置** |
| 管理 UI | **无**（11.2/11.3） | 模型经 `memory` 工具读写；人要看/改走现有文件浏览与编辑器 |
| 权限 | keeper `readOnlyTools` 加 `memory` | default / auto / plan 三模式免审批，否则功能不可用 |

用户拍板（不可再问）：**11.1 选 B（独立 pi store）**；**11.2/11.3 不做管理 UI、按项目（git 仓库根）聚合 store**。

本批**零仓库代码改动**：启用扩展 + keeper 白名单 + 真实 pi 冒烟 + 文档。

## 2. 载体与 store 布局

- **store 根** = `getAgentDir()/memory/`；本仓示例 `~/.pi/agent/memory/-home-deploy-workspace-agents-remote-<8hex>/`（当前尚未创建，首次 save 时生成）。
- **project slug**（`projectSlug`）：规范化路径把分隔符换成 `-`（去掉前导多余 `-`），再拼 `-<sha256(realpath).slice(0,8)>`——可读部分便于人眼辨认，digest 保证「同名不同路径」不碰撞（injective）。
- **按仓库根聚合**（`memoryProject(cwd) = repoRoot(cwd) ?? cwd`）：在仓库子目录、worktree 里起的会话共享同一 store。
- **legacy 迁移**（`migrateLegacyStore`，仅 pi 模式）：当前 slug 目录不存在时，依次尝试「同一仓库根 slug」与「无 digest 的旧版 slug」并把旧目录重命名为新名；失败只 warn，不阻断 session_start。
- **claude 模式对照**（`autoMemoryStorage: "claude"`，本批不启用）：读写的正是 Claude Code 的 store（`<claude config>/projects/<slug>/memory/`，slug 规则为 `[^a-zA-Z0-9]→-` + 超 200 字符截断加 hash），两侧共享同一套记忆。

## 3. 设置链与三个键

**读的是 Claude 的设置链**（`claudeSettingsChain`：用户 `settings.json` → `--settings` 快照 → 项目 `.claude/settings.json` / `settings.local.json`，managed policy 最后覆盖），**不是** `~/.pi/agent/settings.json`。三个键（`readMemorySettings`）：

| 键 | 语义 |
| --- | --- |
| `autoMemoryEnabled` | 默认 **true**；`false` 关闭。环境变量 `CLAUDE_CODE_DISABLE_AUTO_MEMORY` 优先：`1`/`true` 强制关，`0`/`false` 强制开（连设置里的 false 也压过） |
| `autoMemoryDirectory` | 覆盖 store 根，仅接受绝对路径或 `~/` 开头；相对值忽略、回落到按 storage 的默认目录 |
| `autoMemoryStorage` | **只有小写 `"claude"`**（trim + lowercase 后精确匹配）切 Claude store；缺省、拼错一律保持 `"pi"`——拼错不会把既有 store「静默流放」 |

**结论：本批零设置写入。** 默认 `"pi"` 即 11.1-B 目标；Claude 链里也没有任何 `autoMemory*` 键。

## 4. 注入机制与上限

- `session_start`：读设置 → 设 `enabled` / `storage` →（pi 模式）迁移 legacy store → 索引条目数 > 0 时 `ctx.ui.notify("Memory: N memories loaded")`。
- `before_agent_start`：`PI_CODE_SUBAGENT` 在场或 disabled 时返回；索引非空则经 `addPromptSection(event, 'memory', text)` 注入（走 `systemPromptOptions.sections`；失败回退拼 `systemPrompt`）。文本：

  ```
  Persistent memories from earlier sessions (index):

  <索引内容（截到限内）>
  Use the memory tool with action "read" to load a memory's full content when relevant.
  ```

- **上限**：`INDEX_MAX_LINES = 200` 行 / `INDEX_MAX_BYTES = 25_000` 字节（按「加载内容」计，frontmatter 与注释先剥掉）。
  - **写入侧**（`indexWouldOverflow`）：**新增**条目会让索引超限 → save 返回错误「rewrite MEMORY.md now」，但文件仍写出（提示模型自行整理）；**更新已有条目永远允许**——否则索引已满的用户无法修订回限内。
  - **读取侧**：注入前按 `capIndexForPrompt` 截到限内（先按行、再按码点裁字节）。
- **每轮代价 = 一次 stat**：索引缓存以 mtime+size 为 token，外部编辑能被发现；save/delete 直接清缓存（同一 mtime tick 内等长 rename 会骗过 token）。

## 5. 工具与命令

**工具 `memory`**（`action` 四值）：

| action | 参数 | 行为 |
| --- | --- | --- |
| `save` | `name` + `description` + `content`（**三者必填**） | 写 `<store>/<stem>.md` + upsert 索引行，全程 `withFileMutationQueue(indexPath)` 串行化 |
| `read` | `name` | 返回正文 |
| `delete` | `name` | 删文件 + 移除索引行 |
| `list` | — | 返回索引文本 |

- `name` 经 `slugifyName` 消毒后作为文件名；已存在的索引条目按 `indexedStem` 匹配复用 stem（含大小写不敏感文件系统的 realpath 归一）。
- **pi 模式不生成 frontmatter**：`content` 原样落盘，仅当内容**已有** frontmatter 块时由 `stampModified` 把 `modified:` 时间戳写进去（替换已有字段，或插进 `metadata:` 块）；无 frontmatter 的文件一个字节都不加。claude 模式才由扩展补 `name` / `description`（JSON 字符串形式的 YAML 双引号标量）并把 `type:` 收进 `metadata`。
- 索引行格式（pi 模式实测）：`- [<name>](<stem>.md): <description>`，索引首行为 `# Memory index`。

**命令 `/memory`**：

- 裸命令 → `ctx.ui.notify` 列 store / 索引路径 / 四个 CLAUDE.md 位置（用户 `CLAUDE.md`、项目 `CLAUDE.md`、`CLAUDE.local.md`、`.claude/CLAUDE.md`）与开关状态；
- `/memory on|off` → 写**用户级** `settings.json`（`CLAUDE_CONFIG_DIR` 可迁移）的 `autoMemoryEnabled`，**下一 session 生效**；
- `/memory edit` → `ctx.ui.select` 选文件 + `ctx.ui.custom` 编辑器。**RPC 下 `custom()` 直接返回 `undefined`**（不发请求）→ 实测降级为 notify `The editor (nano) exited with code undefined`，指令正常结束、不挂起。

## 6. 权限处置（keeper）

`memory` 只写自己的 store（`<agentDir>/memory/<slug>/`，`name` 经消毒无法指向任意路径），不碰 workspace、不跑命令，性质与 `todo`（同样写外部状态）同类。故 `~/.pi/agent/pi-keeper.json` 的 `readOnlyTools` 追加 `"memory"`（19 → 20 项）。

- 不列入的后果：default 模式每步 `ask`（弹审批卡），plan 模式 `fallback:"deny"` 直接拒绝——记忆功能实际不可用。
- 取舍：三模式（**含 plan**）都允许写该 store。plan 模式的写门只对「项目文件」收紧（实测 write 项目文件仍被拒、`Plan mode is active: only the plan file…`），记忆属于会话外部状态，与 plan 语义不冲突；若要收紧只需从白名单删这一行。
- `NEVER_READ_ONLY_TOOLS`（bash/edit/write/exit_plan_mode/mcp…）与 `NEVER_LISTED_TOOLS`（mcp/subagent/…）都不含 `memory`，可安全列入。

## 7. 实证（真实 pi + mock provider，27/27）

`scripts/_diag-pi-batch11-memory.mjs`（一次性诊断，不入库）：沿用批次 10 骨架——全新临时项目 + 隔离 `PI_CODING_AGENT_DIR`（复制 settings / pi-keeper.json、symlink npm、自建 mock `openai-completions` provider、预置 `trust.json=true`）+ **隔离 HOME**（Claude 设置链为空 = 纯默认值，且绝不触碰真实 `~/.claude/settings.json`），RPC 直连。

| 段 | 断言 | 结果 |
| --- | --- | --- |
| A | `get_commands` 含 `/memory`；provider 请求 tools 含 `memory`；空 store 不注入索引 | PASS ×4 |
| B | 模型调 save（type=project）→ 无审批卡、结果非错误；`<agentDir>/memory/<slug>/<name>.md` 存在且 frontmatter 带 type/description；`MEMORY.md` 含索引行 | PASS ×6 |
| C | list 返回索引；read 返回正文；delete 后文件消失、索引行移除 | PASS ×3 |
| D | 同 cwd 新 session → 系统提示含 `Persistent memories from earlier sessions` 与索引条目 | PASS ×3 |
| E | `/mode auto` / `/mode plan` 生效（状态行）；两种模式下 save 均无审批卡且成功；plan 模式写项目文件仍被拒 | PASS ×7 |
| F | 裸 `/memory` notify 含 store 与 CLAUDE.md 位置；`/memory edit` 降级 notify、无 pending select 残留（不挂起） | PASS ×3 |
| G | 全程无 `extension_error` | PASS ×1 |

排障记录：**扩展命令（`/mode auto`、`/memory`）不产生 agent run → 没有 `agent_settled`**，用「等 settled」的驱动会白等满超时；此类命令用固定等待取帧的 `runCommand`，并对「命令真生效」做正向断言（状态行出现 `» auto` / `≡ plan`）。

## 8. 边界与风险

- **`/memory edit` 在 RPC 下不可用**：`ctx.ui.custom()` 返回 undefined，只降级 notify；编辑记忆文件走现有文件浏览/编辑能力。`select` / `confirm` / `input` / `editor` / `notify` / `setStatus` / `setTitle` / `set_editor_text` 均可用，`setWidget` 只支持字符串数组。
- **`/memory on|off` 写的是 Claude 的 `settings.json`**：pi 与 Claude 共用该键的语义面，会同时影响两侧；不在 UI 暴露。
- **子 agent 共享项目 store**：memory.ts 的子 agent 守卫依赖 `PI_CODE_SUBAGENT` 标记，而 pi-subagents **不设**该 env → 子 agent 与主会话共享可写 store。若日后需要隔离，再评估在 pi-subagents 子进程注入该 env。
- **索引上限需模型自查**：超限时 save 报错并要求重写 `MEMORY.md`（本批不做管理 UI）。
- **升级重核**：pi-code 升级 → 重核 memory.ts 的 store/slug 算法、三键语义、索引上限、`/memory` 形态与注入文本；pi-keeper 升级 → 重核 `DEFAULT_READ_ONLY_TOOLS`（`pi-keeper.json` **整体替换**语义）并重跑本批冒烟。
- **已在运行的会话不加载新扩展**：配置改完后新开 pi 会话才生效。
- 本机配置（不入库）：`~/.pi/agent/settings.json` 移除 pi-code `-extensions/memory.ts` 黑名单（17 → 16 项）、`~/.pi/agent/pi-keeper.json` 的 `readOnlyTools` 加 `memory`（20 项）；备份 `settings.json.bak-batch11` / `pi-keeper.json.bak-batch11`。

## 9. Out of scope

记忆管理 UI（浏览/编辑/删除页面，11.2）、ar-hub memory 能力域（[memory-solutions-survey.md](./memory-solutions-survey.md) 的更大方向，与 11.1-B 不同层）、`/memory on|off` 的 Web 入口、CLAUDE.md 编辑入口、批次 12（审批中心）。
