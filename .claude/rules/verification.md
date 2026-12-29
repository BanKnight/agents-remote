# 验证纪律

> 来源：原 CLAUDE.md「开发准则」中测试/门禁规则的操性提炼（2026-09-19 harness 改造）。

## 每增量 self-check

- 触发：每次实现改动（写完功能/修复后）。
- 动作：跑与改动层级匹配的最小验证（对应包的 `test` / `typecheck`）；不攒到 commit 才跑。
- 改动分层：shared 协议 → `bun run --filter @agents-remote/shared test`；api → 对应 `api/src/*.test.ts`；web → 相关 `web/src/**/*.test.ts` + 浏览器验证 golden path。

## format 写入必须用项目脚本（2026-09-22 oxfmt 全仓误伤教训）

- **触发**：format 违例需要写入修复时。
- **动作**：只用 `bun run format`（范围限定 package.json + tsconfigs + scripts/e2e/api/packages/web）；**禁 `bunx oxfmt --write .`**——全仓模式会重排 .claude/、docs/（含 116 页原型 HTML）等 200+ 非门禁文件，违反 surgical 原则，只能 git checkout 救回。
- **门禁范围 vs 全仓**：`format:check` 只查 339 个门禁文件，md/html 不在内；全仓写入不影响门禁通过但污染工作区。

## commit 前全门禁（pre-commit hook 自动跑，不豁免）

```bash
bun run format:check && bun run lint && bun run typecheck && bun run test
```

- lint 使用 `--deny-warnings`，0 warning 0 error 才算通过。
- test 必须全部 pass，不允许以"基线就有问题"为由跳过修复。
- 改动影响端到端用户路径时，加 `bun run e2e`。
- **快速通道（2026-09-30 用户拍板「提速」，hook 自动判定）**：staged 文件全部为纯文档面（.md / .claude/** / docs/** 等非代码文件）→ 只跑 format:check + lint（~3s），跳过 typecheck/test；任一文件命中代码面（`web/ api/ packages/ scripts/ e2e/` 前缀或代码扩展名）→ 全门禁。反向判定、宁可漏放行；混合 commit 一律全门禁（见 `scripts/githooks/pre-commit`）。

## 回归验证按改动面裁剪（2026-09-30 用户拍板「提速」）

- **触发**：小批次功能改动后的回归验证。
- **动作**：探针/e2e 只跑与改动面直接相关的（改动文件被哪些 probe/e2e 覆盖就跑哪些）；全套回归留到里程碑收尾统一查漏补缺。
- **边界**：裁剪只针对「与改动无关的面」的回归；每增量 self-check（对应包单测/typecheck）与 CSS 硬闸、tokens 机检不裁剪——那是改动自身的正确性验证，不是回归面。

## 探针定位写法（2026-09-30 用户拍板「提速」，减少返工轮次）

- **触发**：写/改 Playwright 探针涉及按钮点击或 lazy 挂载组件。
- **动作**：① 按钮交互一律 `getByRole("button", { name: "…" })` 精确定位——禁 `locator(容器, { hasText })` 后 click：容器 click 落几何中心会误触同容器另一按钮（实证：m4 探针「编辑 + 查看 diff ›」容器，误触打开 diff 让位预览，返工一轮）。② lazy 挂载（CodeEditor/CodeMirror 等）用 `.waitFor()` 等在场，不用固定 sleep——固定延时短了挂、长了浪费。

## 现行 DOM 定位契约（2026-12-16，harness 债务清理沉淀）

- **原则**：断言只认**契约锚点**（稳定 class / data-attr / role / `aria-label`），不认装饰类与写死几何——探针也是软件，会随 UI 换代无声过期（frontend-notes §29 判例：`.frow` 行原语退役后一批探针全绿变全红）。产品能力退役的段改为**反向锁（旧形态计数 === 0）+ 新形态正向断言**，不删覆盖（只删覆盖 = 回归基线静默缺失）。
- **定位表**：

| 面 | 契约锚点 | 备注 |
| --- | --- | --- |
| 列表行（单源） | `.sgroup` / `.sgroup.plain`（组）、`.setrow`（行；button 或 div role=button）、`.tt`（主标题，文件为 `.tt.mono`）、`.st`（副行）、`.v`（值列）、`.sicon`（行首图标 29/20/17 三档） | `.frow` / `.gfrow` / `.p` 已退役（2026-12-05 列表单源） |
| 卡行 / 段标题 | `.pcard`（可点卡=role=button）、`.psect`（段标题 20/25/600）、`.psect .r`（文字动作，无 svg）、`.mrow`（市场命中行，搜索态） | 插件/全局文件页 |
| 顶栏 / 返回 | `[data-nav-bar]`；返回钮 icon-only，语义在 `aria-label`（父目录名）——**不读 textContent** | spec §7.6 |
| 检视面板 | `[data-inspection-panel="open"\|"closed"]`；桌面右栏 `[data-desktop-inspector]`；面板页体 `[data-panel-tab-body="files\|git\|pages\|wiki"]` | |
| glisse 浮层 | `dialog.lg-sheet[open]` / `dialog.lg-dialog[open]`（原生 dialog **无 role**；关闭只移除 `open` 属性、元素常驻） | frontend-notes §45 |
| glisse 菜单 | `.lg-menu-card`（`[data-phase]` open/leaving）+ `role=menuitem`（`[data-destructive]`）；任何 scroll 即 dismiss | frontend-notes §54 |
| 图标 | `[data-shell-icon]`（span 包 svg）；svg 尺寸由消费方 CSS 给 | frontend-notes §15 |
| 字阶 | large title 34/41/700；桌面紧凑档显式 `text-*-compact` | tokens.json |

- **一句话判定**：断言目标在换代后不存在 / 从绿变红 → 先查契约锚点表与 spec，别按「现在碰巧是什么」改断言；值一律取 spec/token。
- 配套 Playwright 坑：`filter({ has })` 内层 locator **必须相对定位**（传别处 root 的 locator 恒 0 匹配，静默）；菜单打开用 `dispatchEvent("click")`（真实点击会因 focus→scroll 触发 glisse scroll dismiss，瞬开瞬关，见 m10 G2 探针注释）；拖距/阈值按运行时实测自适应（§29）。
- 上传/下载面：上传 = `POST …/files/upload-chunk` + `…/upload-complete?path=`（旧 `/files/upload` 单请求端点已退役）；下载 = `lib/download-file.ts` 单源（**无 `a[download]` 常驻元素**，frontend-notes §50）。

## 探针 mock 完备性：overview 与 sessions-stream WS 必须同源（2026-11-07）

- **触发**：探针 mock 了 REST `/api/overview`（或依赖 mock 的实例列表/持久化 tab 存活）。
- **动作**：必须同时 mock `/api/sessions/stream` WebSocket，帧内容与 REST mock **同源**（`{type:"sessions", sessions:[...]}`）。`use-session-shells.applyShellsFrame` 会用服务端帧**整体覆盖** `["overview"]` 缓存——探针把 `/stream/` 透传真实后端时，真实会话列表顶掉 mock candidates，stale-tab prune 把 mock 会话 tab 判 stale 摘除（v15-batch4 Part6 ⑦ 假 FAIL 实锤：pruneRefs 变真实 6 会话）。WS 帧与 REST mock 不一致同病。
- **判定**：探针断言在「页面打开数秒后」从绿变红、且 mock 会话从列表消失 → 先查 sessions-stream 是否透传了真实后端。

## CSS 落盘硬闸（改 web 包内任何文件后必跑）

```bash
node scripts/ar-verify-css.mjs
```

- 与 format/lint/typecheck/test 同级，无条件跑——DOM 结构断言对 CSS 完全盲（详见 `frontend-notes.md` §2、§10）。
- 交付 checklist：`curl -sI localhost:43012/assets/<css> | grep content-type` 必须 `text/css`；`text/html` 则 touch `web/src/main.tsx` + 轮询到 text/css 再交付。

## 散落 token 机检（UI v2 起）

```bash
bun scripts/ar-verify-tokens.mjs
```

- 触发：UI v2 重构（`docs/design/redesign-v2.md` M1 换底后）改 web 包内任何 UI 文件后跑；M0 落地脚本，落地前此条 pending。
- 检查：web/src 中散落 HEX（`#0A84FF` 等）与裸 Tailwind 色阶（`bg-cyan-300`、`text-slate-400`）——UI 样式只能走 tokens.json 语义 token；白名单限 `styles/index.css`（token 物化层）等声明文件。
- 模式：**默认 strict 硬闸**（有违例即 fail，2026-12-11 收紧——M1 换底完成后全仓 0 违例试跑验证再翻转），`--report` 仅排查/过渡用；已集成 pre-commit 全门禁分支（快速通道 docs-only 不跑）。

## 验证证据

- CSS/布局视觉改动用 `getComputedStyle`/`getBoundingClientRect` 硬数据验证，不靠 vision 读截图（用户禁止截图/vision 验证 UI）。
- 消息/协议类问题把客户端日志、服务端日志、原始 JSONL 作为验收材料的一部分（见 `claude-debugging.md`）。
- 仅实时流出现的行为（需 mock WS 帧）不写浏览器探针，交付说明列手动验证 checklist 交用户。

## agent-browser 收尾纪律（2026-11-03 残留实证）

- **触发**：每次用 agent-browser 做浏览器验证结束时（含会话收尾）。
- **动作**：收尾必跑 `agent-browser close`（多 session 用 `close --all`）。CLI 是 daemon 架构——命令跑完 daemon 与 Chrome 常驻后台，**不会随会话/终端退出而关闭**（官方设计「browser stays running across commands」）；曾实证 10-16 一次调用残留 Chrome 全家 17.8 天、212MB swap。
- **机制边界**：`AGENT_BROWSER_IDLE_TIMEOUT_MS`（空闲自动退出 daemon，默认禁用）**只回收 daemon 不杀 Chrome**——daemon 退后 Chrome 变孤儿（ppid=1）。孤儿判定：Chrome 主进程（cmdline 不含 `--type=`）ppid=1 且 etime 分钟级以上；发现即杀主进程（子进程随之退出）。清理时 pkill -f 模式用 `chrome[-]151` 转义防自匹配。
- **临时 dev 进程同理**：tmux 外手动拉的验证进程（如 `bun run dev --port <临时端口>`）shell 退出即孤儿，用完必须显式杀；常驻 web 服务走 tmux `ar-*`，常驻 api 由用户级 systemd service `agents-remote-api-dev` 托管（见 dev-environment.md）。

## 文件编辑一律用内置工具（2026-09-24 用户拍板，取代旧「python 锚点」纪律）

- **规则**：编辑文件一律用内置 Read/Edit/Write 工具；不用 python/shell 脚本做文件写入或整段替换。
- **背景**：旧规则（UI v2 M3 实战）曾因 Edit 乱码前科要求 ≥15 行替换走 python 锚点脚本；2026-09-24 用户明确「编辑文件还是要使用内置工具才好」，废除此做法。
- **判定**：Edit 报「old_string not found」或写入后行为怪异时，先 Read 实际内容再动手；连续两次写入同一文件失败就停，恢复（`git checkout --`）后再试，不硬试第三次。
- **兜底**：大段替换后照常 Read 回读 + typecheck 验证内容正确。
