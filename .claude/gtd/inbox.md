# Inbox（捕获箱）

> 任何新需求 / 想法先进这里，不评估、不开干，只捕获。`/gtd process` 时再拆解。

## 2026-11-23 pages 报告 feed（用户想法：「利用 pages 生成报告，首页就是 feed 的入口」）

> ✅ 最小演示已落地（同日）：`agents-remote` 项目 `site/` 升级为报告 feed 站——首页 = feed 入口（两张报告卡），`reports/t3code-v2.html`（t3code 调研 v2 报告页）+ `reports/2026-11-10-progress.html`（旧进度页归档），经 `/p/agents-remote/` 公开 serve，GET 验证 200 全通。后续产品化方向待拍板：① agent 生成报告的工作流化（命令/技能：报告模板 + 落 `site/reports/` + 自动更新 feed 首页卡片）；② feed 元数据结构化（日期/标签/摘要的 machine-readable 源，便于 UI 内嵌 feed 视图而非仅 HTML）。

## 2026-10-13 桌面三栏反馈（用户口述三条，待 plan）

> ✅ 已实施完成（三栏批，全套验证绿 + 双 reviewer 消化 + 记档）——三条全部落地；附加发现并修复 grid auto-placement 真 bug（双收态中栏塌缩，frontend-notes §30）。
> 🔄 真机验收反转（2026-10-13）：把手钮遮挡视线被否 → 折叠钮行内化反转批（右栏恢复 glabel2 行内钮 / 左栏项目组 ghead 行尾钮，其余三栏批成果全保留）；同日第二轮真机反馈（图标非规范形制 + 可点区仅 4.7px / 展开钮点不准）→ 可点性修批：折叠钮图标化 + 20×20 热区、RailButton 命中=视觉实底小舌；同日第三轮复核三条（展开钮宽度剪半 → 22×56 / 两栏折叠钮贴中栏镜像对称 → 右栏移行首 / 图标形制 → panel-left/right-close 侧栏面板+折叠方向箭头）。待本版真机验收通过后删除本节。
> ✅ 终端 composer 修（2026-10-14 真机反馈两条，均针对输入框）：①宽度对齐 agent——快捷键条 + composer 卡整组限宽 `max-w-2xl`（672px）居中，不再横跨全宽；②输入框纵向滚动条口径修——textarea 补 `min-h-[2.5rem]` 基线 + 删 `leading-[1.35]`（18.9px 非整数行高是 1px 级滚动量的首要嫌疑，agent 侧整数行高无此现象），随批消除。诊断探针改后实测：card=672 居中、lh=20px、正常步骤滚动量全 0（600 字符 roll=32px 为 max-h 封顶预期）；WebKit 真机复验交用户。
> ✅ 滚动条归因修正 + xterm 滚动条隐藏（2026-10-14 用户指出上批第②条理解错了——滚动条在 **xterm 区域**非输入框）：诊断实证滚动条真身 = xterm 6 内置 vscode 浮层滚动条（`.xterm-scrollable-element > .scrollbar`，se roll=128px/slider 14×89 实锤；折叠消失 = rows 消化溢出的数值巧合），非输入框 sub-pixel（frontend-notes §32）；修复 = CSS 双隐藏（scrollbar display:none + viewport scrollbar-width:none，内部滚动机制不动），守卫 batch7 P1-12b。
> ✅ 发送按钮两端统一（2026-10-14「不做两套规则」）：agent composer（claude/pi/acp）showSend 删 `isMobileComposer` 条件——桌面也有输入即显示 Send（`hasInput && !inputDisabled`）；isMobileComposer 保留驱动 Enter 键分族（移动换行/桌面发送）。探针 D4/C2/H3 反转 + H4 口径校准 3→4（批 8 附件菜单为基线遗留第 4 个 trigger）。**真机验收通过（2026-10-14 用户复核）**。
> ✅ 终端 composer 空隙结构同构 agent（2026-10-14 复核「终端高度明显比 agent 高」）：min-h 数值前批已逐字同款，但空隙结构不同构——agent 72px 含 textarea 自带 14px 纵向 padding、终端 72px 纯内容区，空态卡高 120 vs 108px；修正 = 卡去 `px-3 py-2`、空隙移交 textarea（`px-3.5 pt-2.5 pb-1`）+ 底行（`h-9` + `px-2.5 pb-2 pt-0.5`），卡高 108/76 两端一致。守卫 batch7 P1-9b。**卡形制随批全对齐 agent（用户拍板「除快捷键条外全对齐」）**：rounded-xl 圆角 12 / 描边+浮起衬底+毛玻璃+focus 亮边 = agent 卡骨架逐字同款，原 rounded-2xl / code 面描边 / font-mono 退役；快捷键条常驻保留（整区高 40px 是功能行）。
> ✅ 浮层关闭回焦蓝环修复（2026-10-14「关掉后标题行多出蓝色选中框，点空白消失」）：成因 = Radix 关闭默认 onCloseAutoFocus 程序化回焦 trigger（键盘 a11y 默认）× WebKit 对 tap 后脚本 focus 仍判 :focus-visible（Chromium 不判，桌面无现象）× ▾ trigger 是整行裸 button → 浏览器默认蓝环包整行；点空白焦点移走即消失 = 机制吻合。修法 = InstanceSwitchMenu + MobileSheet 基座统一 `onCloseAutoFocus` preventDefault（结构性免疫引擎分歧，⋯/AddMenu 同机制面随之覆盖）；桌面浮层不拦（键盘回焦是正确 a11y 且无视觉 bug）。守卫 probe-sheet-focus-policy A/B 关闭断言；成因四段式入 frontend-notes §33、spec §5.0「关闭不回焦」成文。**真机验收通过（2026-10-14 用户确认）**。
> ✅ claude-code CLI 升级 2.1.268 → 2.1.299（2026-10-14，用户点名两大能力：插件 Mods + 状态协议）：插件主线 = Claude Mods（2.1.287 引入 hooks 拦 prompt/tool/UI + $.state，mod API 成熟期 288–299）；状态主线 = OSC 7501 Program Status Protocol（2.1.295，working/waiting/done 三态）。headless 消费方协议无破坏性变更（零 SDK 类型 import，解析器按 type 分发且 ping 已处理）。探查实证：**OSC 7501 在 headless pipe（stdout/stderr）下不可达**（两轮一致）——状态能力接线需 PTY 或等 CLI 流内状态事件；**CLI alias 解析表随版本升级**（sonnet→claude-sonnet-5-5，网关不认），但项目 modelMapping（ANTHROPIC_DEFAULT_*_MODEL 注入）实测免疫（带映射 env → result success ok）。后续功能批候选：PTY + OSC 7501 状态权威源 / 插件管理 UI。供应链 <7 天豁免：用户显式指定 + 官方日更 CLI + 消费面窄。
> ✅ **会话标量统一管道 P0——上下文占用显示**（2026-10-14，`c8de11e`；用户两方向讨论定调：①agent 双模式 ②上下文占用）：解析 stream-json assistant 消息 usage（input + cache_creation + cache_read，真实 CLI 2.1.299 字段实证一致）→ api 会话标量 → `context_usage` 广播帧（broadcast-only）+ `seed_init.contextTokens`（回放恢复）→ composer 控制行显示（`128.4k` 形制，桌面/移动同组件）。全门禁绿（单测 1718 / 探针 4/4 / CSS+tokens 闸）。**架构共识（指导后续状态批）**：采集层（per-agent × per-mode）→ 统一 api 标量 → WS 单管道 → 前端统一组件；mod 不写入 stream-json 流（无此 API，走旁路收敛进同一广播）；终端模式状态不用 OSC（tmux 吞未知序列）而靠同一 bridge mod（terminal 下 hooks 照跑）；pi/acp 未来同管道接入。自查抓到并修复真 bug：`normalizeChatStream` system fallback 会把 `context_usage` 渲染成噪音气泡（补 continue 短路 + 单测）。**下一步候选**：双模式切换批（idle-only 可逆视角切换 + 终端模式审批让位 + UI 入口）/ mod 采集批 / 插件管理 UI。未完成验证：真实 WS 端到端诊断被 auto-mode 分类器拦（创建会话负载）——建议真机手动复核一次完整链路。
> ✅ **上下文占用指示重做批**（2026-10-14，`6904d94`；用户反馈 P0「光秃秃没设计感」点名 ZCode 同构）：环形仪表（SVG 弧、环心留空、百分比环外旁注）+ 三档变色（≤70 ok / >70 warn / >85 danger）+ Popover 浮层（进度条/已用窗口汇总/明细四行）+ 控制行右组成组。协议扩 `ClaudeContextUsage` 明细（seed 嵌套/帧平铺双形态）；api `resolveContextWindow`（[1m] ⇒ 1M）+ 切模型补发帧。双 reviewer 消化 7 项（design P1 浮层档位接线断线等）全修。探针 6 断言含档位色继承链 + 右组几何（防双 auto margin 均分回归）。真机清单见 handoff。
> ✅ **Agent 会话双模式（GUI 对话 ↔ TUI 终端）**（2026-10-15，用户 2026-10-15 拍板下一步）：同一 claudeSessionId / runtimeKey 在 chat（headless stream-json pipe）↔ terminal（tmux pane 交互式 CLI）两形态间接力，JSONL 唯一权威。语义基准（均用户拍板）：**严格 idle-only 切换**（working/blocked → 409，绝不丢 turn）、**TUI = CLI 原生形态纯 argv 零 env**（凭证走 CLI 自身配置；用户两次质疑塑造）、**spawn 形态判定 = JSONL 存在性**（`--session-id` 仅全新 id / `--resume` 对不存在 id 硬失败，2.1.299 实测）、**TUI 状态 = hooks 写状态文件旁路**（`--settings` 挂 UserPromptSubmit/Stop/Notification → 纯 shell printf token；api fs.watch 复用 `nextAgentSessionStatus`，关键三态 working/done/blocked，error 态覆盖不到为接受取舍）、**审批让位零代码**（argv 不带 `--permission-prompt-tool`）。落地面：新 `api/src/agent-tui.ts`（切换编排 + watcher + `hydrate` API 重启重挂 + 起 pane 失败回滚）+ runtime 分发按 mode + claude-stream 双守卫（terminal 形态拒拉 headless）+ 路由 `POST /mode` + web 双端 ⋯ 入口（AgentPanelRouter 按 mode 分流，零新组件）。验证：门禁全绿（api 950 / shared 10 / web 803）、`probe-session-mode` 18/18（含 pane 内真实 CLI TUI 状态行实证 argv 全链被接受）、`probe-agent-tui-hydrate` 6/6（真实 API 重启 → watcher 重挂）、新 e2e `session-mode.spec.ts` 2/2 + 既有 27 全绿。（commit `26b0450`）**真机清单待验收**（见 handoff）；**reviewer 面因环境 subagent API 故障（unexpected EOF ×6）未能跑，改主 agent 自审 + fork 自审，建议下 session 补跑**。

1. **左栏桌面端可折叠**：左栏（sidebar）目前在桌面端不能折叠，希望与右栏同款支持。
2. **右栏折叠按钮挪位**：右栏（inspector）折叠按钮现在在其右侧，希望挪到右栏**左侧**——与左栏折叠按钮在其右侧形成左右对称。
3. **右栏↔中栏交界双线**：右栏非折叠态与中栏交界处有两条线叠在一起（视觉过粗）；左栏↔中栏交界无此问题——疑似 border 重复叠加，需定位两线来源并收敛为一条。

## 2026-10-13 五联修 review 挂起项

1. ~~**git 写路径的 NOT_CHANGED 空态**~~ ✅ 2026-10-16 P3 清理批收口（中性空态 + invalidate 列表 + 勾选剪枝；`PROJECT_GIT_IDENTITY_MISSING` 专属文案仍待后续，记档 redesign-v2.md）。

## 2026-10-15 agent 状态点 5 态化 review 挂起项(P3,低频)

1. ~~**effort 确认门双数据源不一致**(code-review P3-10)~~ ✅ 2026-10-16 P3 清理批收口（bridge `getSessionStatus` getter，零 prop 透传，与会话页同源）。
2. ~~**config 读改写并发窗口**(code-review P3-11,既有)~~ ✅ 2026-10-16 P3 清理批收口（两 registry patchMetadata 同步段原子 + persistQueue 串行化，全量原子化，并发不变量测试护住）。

## 2026-10-17 PWA Web Push 通知批 ✅ 完成（commit `75890b2` + `591da88`，未 push；真机清单待验）

用户需求：PWA 在「会话状态变更且需要人关注」时发系统通知。已拍板：Web Push 服务端推送（iOS 16.4+ standalone）；三类触发（等待审批/turn 完成/出错）；设置页逐类开关（偏好存服务端 settings.yaml）。计划文件 `~/.claude/plans/toasty-sprouting-star.md`。顺序：Spike 1（web-push Bun 兼容）/ Spike 2（injectManifest 迁移）→ shared 类型 → api 全链 → web SW+设置 UI → e2e → 真机清单。不做/记档：逐会话开关、badge、pi/acp 推送等（见计划）。双 review 消化与 injectManifest 排障见 `docs/design/redesign-v2.md` 本批记档；真机清单见 handoff/current.md（需 HTTPS tunnel）。

## 2026-10-22 生成式 UI（Gen UI）完整版立项

用户拍板：**不做 MVP，按完整版做**——ZCode Gen UI 契约全能力面：①visualize 型 skill（agent 生成单文件 HTML 到会话专用输出目录，标记引用）②标记扫描 live/回放同管道（单一管道原则）③McpAppCard 基座沙箱变体（无 MCP Apps 握手，注入迷你桥；CSP `default-src 'none'` 硬前提不放松）④迷你桥四能力：`widgetState` 读 / `setWidgetState({modelContent, privateContent})` 双槽（合计 ≤16KiB 硬闸，只有 modelContent 进下轮上下文）/ `sendFollowUpMessage` 确认闸（无有效用户操作须确认，失效/只读会话拒发）/ `zcode:set_globals` 主题状态事件 ⑤状态回流（活页 modelContent 组装进下一轮 prompt）⑥回放恢复（标记在 JSONL + 文件在会话目录 + widgetState 按会话存）。ZCode 防线照抄：体积上限、输出目录路径校验（禁 symlink/穿越）、能力收窄（生成页无 callTool/资源/Node/文件）。Tweak 宿主控件体系 = 显式决策点（建议后续增量，依赖页面注册控件协议）。一手材料与契约细节：`docs/research/mcp-apps-hosting.md` §11（visualize 源码精读）+ §12（官方契约 + 立项决策）。

## 2026-10-22 画布式能力（Excalidraw 型「画布⇄对话」循环）立项

两批推进（2026-10-22 讨论定案，可行性结论：可以复现、代价中等、每段有存量先例）：
- **批 1 画布最小闭环**：ar-hub 四工具照抄 ZCode Excalidraw 工具表（create_diagram / read_scene / apply_operations / export_diagram，`expectedRevision` 版本冲突 + `operationId` 幂等语义）+ 文档存储（api 数据目录，revision 计数）+ excalidraw 富模板（消费 structuredContent 渲染，用户编辑经页面提交）+ callServerTool 代理（ar-hub 进程内 → iframe→postMessage→api 直调链，比外部 server 架构短）。**前置实验（半天）**：excalidraw standalone 单文件打包验证（体积 / 无 React 环境 / 中文字体 fallback）。
- **批 2 选区引用循环**：协议新方法 updateModelContext（页面→宿主选区上下文）+ composer「插件上下文」chip（可见可删）+ 发送时序列化进 CLI stdin prompt 的格式设计（我们上游 Claude CLI 非自控 loop，须 prompt 注入）。
- 架构决策：MVP 流内卡片形态（每次 apply 新版本刷新），侧栏常驻面板（工作台右栏）留升级路径；**明确绕开 registerTool**（模型反调页面工具，反向调用链高成本；迂回 = agent 直调 ar-hub 工具 + 页面随工具结果刷新，ZCode 官方流程 agent 本就只调服务端工具）。
- 一手材料：`docs/research/mcp-apps-hosting.md` §12.2 工具表全录 + §12.5 决策记录。

## 2026-10-31 跨项目维护能力（agent 侧项目管理/会话管理 + 审批闸）立项讨论

用户提出缺一类功能：**项目管理、会话管理（管理类，需审批）+ 查看会话输出/输入（观察类，读）**，两部分结合 = 跨项目维护（一个 agent 会话管理/观察其它项目与会话，OPC 多 agent 编排的基石）。现状盘点：审批基建已有（M5-b ApprovalRegistry 审批中心 + approvals-stream 推送 + push 通知三类触发含「等待审批」）；数据源已有（ProjectService 项目 CRUD/会话列表/关闭、agent-history JSONL 读取、GET /api/overview 聚合）；缺的是 ar-hub 工具面（现在只有 session_overview/project_settings 单项目只读）+ hub 工具调用挂起等审批的机制。待拍板：读类是否免审批、「会话输入」语义（查看 vs 发送）、跨项目范围（全部可管 vs 白名单）、capability 开关命名。

**✅ 2026-11-01 已交付（三批次全部完成）**：拍板 = 查看+发送 / 全部项目审批即授权 / 读免审批；capability 开关命名 `admin`。批次 1 `6667d8f`（观察三工具 + hub 基座）→ 批次 2 `2f93a58`（审批基建 + 管理 5 工具 + origin 身份注入 + CLI 超时链）→ 批次 3 `d939f33`（真实链路探针 10/10 + web 卡 e2e + spec 记档 + origin 传参 bug 修复）。行为契约单源：`docs/specs/mcp-hub-admin/spec.md`。剩余：真机端到端（浏览器点卡 + PWA push）交用户清单；本地 8 commits 待 push（等用户确认）。

## 2026-11-13 settle 搜索可达（v1 挂账）

> ✅ 2026-11-26 已实施（见 next-actions @settle 段）：移动项目首页活动列表按设计稿 §3.3 形态补齐（有 query 才纳入 + 弱标 + 排活跃之后）；切换 sheet 实核后无此缺口（会话行分支仅被 projectOnly 消费，搜索只按项目名）。探针 23/23。

settle 批（学习点②）v1 的「已了结」会话在本地筛选（移动项目首页实例搜索 / 移动项目切换 sheet）里零命中：两处都在 query 匹配前先 `!isSettledView` 过滤，且没有行内「已了结」弱标。设计稿 §3.3 已标注为 v1 未实现。补齐形态（设计稿已写死方向）：**有 query 才纳入 settled + 行内弱标**，不要改成全局包含（避免活跃搜索结果被已了结淹没）。

## 2026-11-16 Pages 域接入 MCP + 同类缺口盘点（用户拍板 Pages 全做）

用户发现 Pages 发布功能（`project-pages.ts`：项目静态站点 serve，`.agents-remote/pages.json` roots 配置，默认 site/ → / 公开）完全不在 MCP 面——`McpCapability` 从未含 pages，agent 经 ar-hub 看不到它、查不了状态、帮不了配置。用户拍板：**Pages 域全做**（渐进披露四层同款：L0 菜单行 + `guide://pages` + 状态/配置工具 + auth 敏感面的审批档待定）。

**同类缺口盘点（2026-11-16 扫 api 全服务面对照 hub 注册面）**，用户拍板：**#2 与本批同做（已完成，2026-11-17），#1/#3 挂账**：

1. **git 写面**（`project-git-write`：commit/discard）——hub 只有 git_status/git_log 读；web git 面有提交/放弃。agent 有 shell git 但走 hub = 受 PROJECTS_ROOT resolver + argv 封装保护，且对无 shell 的 provider（omp/pi 类）是唯一通道。
2. **外部 MCP server 管理**（`mcp-management`：list/add/remove/update/disable/enable，user/project 两 scope）——归 admin 域扩展；agent 帮用户装/管第三方 server 是真实场景，现在只能用户在插件页手动。变更敏感 → 全挂审批。
3. **files 写/删**（`project-files`：saveFile/deleteFile；listFiles 也没进 hub，hub 只有 read_file）——对有 shell 的 provider 边际价值低，对无 shell provider 有价值。低优先候选。
4. **明确不做**：checkpoint/settle/pin（会话生命周期 UI 语义）、审批卡 respond（审批是人的通道）、全局 settings/provider profiles（含密钥）、push（系统内部）。

## 2026-12-01 iOS 顶部导航质感 ✅ 已完成（2026-12-02 顶部导航批，非本条目直接记录）

用户观察：iOS 下顶部同样有自己的系统风格——返回按钮（‹ 背字 + 手势返回）、胶囊体按钮（导航栏内的玻璃 pill 按钮组）等。与底部 glisse TabBar 同一诉求：PWA 拿不到 iOS 原生控件，但要呈现 iOS 质感。下一步优化 = 移动端顶部导航（工作台行 1 的 ‹ 项目 返回、右端图标按钮组、大标题行等）对齐 iOS 风格。待拍板：复用 glisse（其有 Glass/Button 组件面）还是自绘；范围（全部顶部行 vs 先工作台行 1）；导航栏滚动收缩（large title → inline）是否要。**前置：等底部 TabBar 收口提交后再提案**（design-docs-before-code：先写设计文档再动）。

**收口（2026-12-15 核实）**：已由 2026-12-02 顶部导航批落地并合并进 redesign-v2——`MobileNavBar`
（44px 行 + 统一玻璃胶囊返回 + 1–3 动作共享胶囊 + 滚动浮现材质）与 `LargeTitleHeading`
统一全部顶栏，5 种顶栏形态收敛为 1 个 primitive；证据 `probe-mobile-nav-header.mjs`、
spec §7.6、frontend-notes §40/§51。本条由 GTD 移出待办。

## 2026-12-04 真机反馈三点（用户布置，批⑤ push 后开）✅ 当天完成（批⑥，`8072e2a0` `343c725b` `5b019d7d` `87875f4a` 已 push；门禁/单测 1124/探针/e2e 全绿；真机清单见 handoff）

1. **项目页会话列表图标列**：项目页（/projects）会话行的图标跟着标题走，不符合规范；
   应参考其他已有做法（设置/插件行的独立图标列），图标单独成列。
2. **侧边栏图标方向**：工作台右上角的侧边栏图标看起来反了——我们的侧边栏从**右侧**
   出，图标应表达「向右展开」。
3. **push 页滑入动画**：很多页面是 push 进入的，但缺乏类似苹果的滑入动画（从右滑入 +
   前页微移视差）。

## 2026-12-16 探针迁移发现：＋ 菜单在可滚动 tab 条上「瞬开瞬关」（glisse scroll dismiss）

m10 探针 G2 实抓事件链：点「＋」→ glisse 卡入场并把焦点移入卡片 → Chromium 对 `.ptabs`
（横向可滚动：scrollWidth 443 > clientWidth 361）补派一次 scroll → glisse ContextMenu 的
document 级 `scroll` capture 监听**一律 dismiss** → 菜单 open→leaving 约 20ms 内关闭（探针
表现为 menuitem 永远不可点）。真实点击同样走该路径（探针复现），溢出 tab 的桌面工作台即
风险面。迁移批按 surgical **不修产品**，探针改用 `dispatchEvent("click")` 绕开（无指针/焦点
序列）。产品侧候选修复 = glisse 侧重载：忽略「由焦点/布局调整引发」的 scroll（或打开时不把
焦点移入卡），待用户拍板后单独立项。

**2026-12-16 更新（真机证伪）**：用户在桌面端真机点测 ＋ 菜单「测试下来没发现有问题」
（菜单开在中栏、真机无浏览器补派 scroll 的路径）。引用上一条「真实点击同样走该路径」的估计
作废——风险面仅限 Chromium 探针语境。本条降级为「产品无问题，一致性留作背景」：不再作真实
风险面引用；如后续真机复现再重启立项。

## 2026-12-16 平板两 bug（用户与「间距全局 token 化」条目一并布置，同日已修复）

✅ 已修复 `1b6b2525`，构建号 `1b6b2525 · 12-16 17:26`，待真机验收：
1. **平板接硬件键盘 composer 无法换行**：触屏判定按设备（`maxTouchPoints > 0 &&
   (pointer|any-pointer: coarse)`）与视口宽度解耦；触屏模式显式接管 Enter
   （`handleTouchEnter`：Enter/Shift+Enter 换行、⌘/Ctrl+Enter 发送），四 route 单源。
2. **平板宽屏中栏 tab 拖不动、只出菜单**：`TabChip` 开 `allowTouch` +
   `touchIntent="any"`（横拖跨窗格 / 纵拖入内容区）；静止长按仍出 TabContextMenu。

## 2026-12-16 composer 第三方输入法「前面已输入内容会变」（取证通道已落地，待用户偶发复现）

> ✅ 2026-12-16 被动取证通道 + 草稿落盘防抖已落地（`0f731aa9`）：`composer-ime-watch.ts`
> 组合期比对前缀 / preedit 丢失，经 `recordDiag("ime", …)` 进诊断悬浮球（agent 四 route +
> 终端 composer 共用）；`useComposerDraft` 改 300ms 防抖（清空立即生效）。仍未修根因——
> 等用户开诊断开关偶发复现后拿 `[ime]` 行再定位（§22 证据纪律：勿先推理修）。

**现象**：中文等第三方输入法在 composer 连续输入到后段时，**前面已经提交的字符会被改写**。

**代码层定位（静态核对）**：`@assistant-ui/react@0.15.27` 的 `ComposerPrimitive.Input`
（`dist/primitives/composer/ComposerInput.js`）onChange 里**组合期也写受控值**——
`flushTapSync(() => aui.composer.setText(e.target.value))` 之后才 `if (isComposing) return`；
textarea 是受控的（`value = s.composer.text`），React 19 每次 re-render 强制
`node.value === props.value`。组合串若不在 `target.value` 内 / 与 React 提交时序错位
（iOS 第三方 IME 常见），写回的旧值会把「已提交前缀 + preedit」整体挪位 → 用户看到
「前面的字变了」。**最新 0.15.40 同一段逻辑未变**（已下载比对），升级不解。

**注意**：不能简单「组合期跳过 setText」——state 落后 DOM 后，任何父级 re-render
（流式消息 / isRunning / 草稿 effect）都会让 React 把旧值写回 DOM，组合破坏更重。

**下一步（需用户拍板）**：① 真机取证——composer 埋 compositionstart/update/end +
`textarea.value`/selectionStart 快照（§22 证据纪律，勿先改）；② 修复候选 = `bun patch`
让组合期 textarea 临时非受控、compositionend 再交还控制权；或自封装 input 组件。

**用户补充（2026-12-16）**：偶发、按需取证难；印象里 **agent 类 composer 出问题最多，
terminal 类不确定**。代码核对：终端 composer（`SessionDetailRoute.tsx:1331`
`SessionInputDrawer`）同样是受控 textarea（本地 `useState` + `value`/`onChange`），
**结构上不免疫**；差异 = ①agent 侧走 assistant-ui 外部 store（`flushTapSync` + 
`useAuiState` 订阅，多个组件订阅 composer.text，草稿 hook 每次按键同步写 localStorage）
→ 每次按键牵动的重渲染面比终端大；②终端中文输入场景天然少。低成本判别实验 = 桌面端
在终端输入框连续打一段中文做 A/B；若同样出问题 → 通用受控回写面，若不出 → 聚焦 agent
侧额外重渲染源（草稿落盘 debounce / 订阅面收缩）。取证做成**常开轻量异常检测**（组合期
检测值异常改写即 dump 环形缓冲），不依赖「当场复现」。

## 2026-12-11 rounded-lg 全仓语义类收口（UI Review P2，用户拍板「记 GTD 独立批次」）

## 2026-12-16 间距全局 token 化收口（用户引用「4 倍数全局间距体系 + 格式塔按关系赋值」后拍板进 GTD）

**现状核查结论（2026-12-16 实测）**：我们是 HIG 锚定体系，不完全守 4 网格——
`tokens.json space` 13 条其中 7 条物化 `--spacing-*` 单源（段节奏 24/8、卡间距 12、
卡内距 16）；但 TSX 1762 处间距全走裸 Tailwind 数字档（16 个取值），CSS 486 处含 px
（28 个取值），机检
`ar-verify-tokens` 不覆盖间距→散写无人管、不跟随 token 变化（与圆角 §44
「字面量绕过 token」同族，圆角已治、间距未治）。24.3% 用半步 2/6/10/14px，
CSS 15% 奇数 px。

**要建立的规则**（待拍板细节，未实现）：
1. 全局间距 token 化：以 4 为基数建关系阶梯（如组内小间距 / 组间 / 段间按嵌套层级
   赋值），spec 新增成文的阶梯表；
2. TSX/CSS 散写间距收口到 token 类（类 `rounded-lg` 收口批手法：先零视觉机械替换，
   值修正逐处判角色）；
3. 机检补间距规则（`border-radius` strict 同法，先 report 再硬闸）。

**有意例外（不强迫 4 倍数，锚 HIG 度量）**：`rowPaddingY` 11（44 = 22 + 2×11 派生）、
compact 行高 31/pad 7（行高 18 派生）、`floatingBottomInset` 21（iOS 26 浮动 tab bar
实测）。Apple 本身不用纯 4 网格，锚点是字阶（17-22/15-20/13-18）与控件尺寸
（44/36/28）——强迫 4 倍数会与系统设置列表对不齐。

**用户拍板了「先进 inbox 立项」（2026-12-16），未定优先级**——按真机清单之外的后续项
排，与「遗留批次」（上一轮：触屏图标钮变圆 / 幽灵 chip / 悬浮面板 20 / ℹ 浮层下钻 /
菜单动效 / 长按禁选与选区 settle）同队排候选，择一或合并拍板。

## 2026-12-11 rounded-lg 全仓语义类收口（UI Review P2，用户拍板「记 GTD 独立批次」）

> 全仓 100+ 处 `rounded-lg`（数字档，@theme inline 重映射后 = 14px = input 档值，走 token
> 体系会传导，非缺陷）语义类化，分两步：① **零视觉机械替换**——语义属「输入框/内容盒」档
> （值 14 恰好=input）的 `rounded-lg` → `rounded-input`，渲染零变化；error 段落家族
> `rounded-lg bg-error/10 px-3 py-2 …` 在 plugins 系 5 文件 22 处字面一致，优先整族处理；
> 其余须逐处判断角色。② **值档修正**——菜单项/卡片位（现 14px vs 语义档 menu/card 20px）
> 改语义类会**变渲染值**，属设计决策，逐处判断 + 全量视觉回归。来源：`/ui-review a2533c14`
> 首轮实审 P2-2。

## 2026-12-18 Pi M2 review 挂起项（shared 债，未本批修）

> 来源：M2 的 code-reviewer + design-reviewer 报告（PI provider 配置/命令批）。已修：横幅反馈面（design P1）、
> 措辞统一（design P2-1）、选择器第三次手抄收敛（design P2-2，`ConfigSelector` 入 `ui/composer-controls`）、
> 探针断言质量（design P2-4 / code P1-1/P2-2/P2-3/P2-4/P3-10）、Enter 提交时间窗（code P2-5 pi 侧）。

1. **slash 弹层行密度（design P2-3，共享债）**：`composer-trigger.tsx` label+description 同行 flex-wrap +
   面板 `max-h-56`，pi 的 skill 描述是整句散文（行高 32–96px），19 条目录只能看到 2–3 条。claude/codex 同病。
   候选修：description `line-clamp-2` / 只取首句 / 「仅高亮行显示描述」。
2. **`ToolIcon` 未走 Phosphor 单轨（design P2-5，存量共享债）**：`tool-head.tsx` `skill`/`command` 是手绘
   24 网格 stroke-1.5 路径；选择器图标已走 Phosphor。同屏两套字形。附带 `ToolIcon` className 纯拼接非 `cn()`
   （frontend-notes §11 家族，当前未踩中）。同批 slash 弹层把两套字形放进同屏。
3. **`lastKeyRef` 残留缺陷（code P2-5，claude/codex 同病）**：claude/codex composer 的 slash 项仍用
   「keydown 置 key、onExecute 消费」裸 ref——Shift+Enter 换行 / IME 上屏 / 粘贴 / 草稿回填后无 keydown
   即点项 → 误发送。pi 已改时间窗方案（`slashEnterAtRef` + 400ms），建议照抄两处。
4. **`chat-idle-recycler > 定时扫描…下轮重试` 全量并行下时序 flaky**（2026-12-18 实测：全仓 test 并行 +
   web 同时跑时 1 fail；api 包单跑 / 单文件 5 连跑稳定绿）。60ms 睡眠窗口在负载下错过第二轮扫描，与代码回归无关；
   若后续频繁复现再调窗口。
