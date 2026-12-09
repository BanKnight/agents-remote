# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-09 19:40（pages 域名供给批后续修正（code review 消化）**已落盘待提交**：
> H1 学习只认 Host / M1 空 env 不覆盖 / M2 报错不回显凭据 / M4 路径拼接提 shared
> `pagesServePath` / L1 复制失败不冒充成功 / L2 私网拒绝补全 / L3 行按钮类抽常量 /
> M3+P15/P16 探针修复。全门禁 + 单测 api 1538 / shared 19 / web 1119 0 fail，
> 探针 14/14 与 88/88（连跑 4 次稳定）。**

## 一句话状态

`pages_list` / `pages_set_roots` 现在返回 `publicOrigin` / `publicBaseUrl` / `urls[]`，
AI 拼外发绝对链接不再缺域名（配置 `public_origin` 优先，未配置时从 Cloudflare Tunnel
请求头学习）；Pages 面板行加「复制链接」按钮。

## 本 session 焦点（pages 域名供给批）

1. 配置：`api/src/config.ts` 新增可选 `publicOrigin`（yaml `public_origin` / env
   `PUBLIC_ORIGIN`）；归一化在 `validateConfig`（只收裸 http(s) origin，path/query/hash/
   凭据一律 `CONFIG_INVALID`；返回 `new URL(raw).origin`）。模板与 `stringifyConfigYaml`
   同步。
2. 学习：新 `api/src/public-origin.ts`——只认带 `X-Forwarded-Proto` 的请求；host **只取
   `Host`**（不取 `X-Forwarded-Host`，可被客户端伪造 = code review H1）；本机 / 私网 /
   未指定地址一律不学（localhost 含尾点与 `*.localhost`、IPv4 10/127/169.254/172.16-31/
   192.168、IPv6 `::1`/`::`/`::ffff:*`/`fe80::`）；模块级缓存不持久化，变化时打一行日志。
   `api/src/index.ts` 把 `Bun.serve` 的 fetch 包一层：`recordPublicOrigin(req)` 后交既有
   纯函数 `createFetchHandler`。
3. 优先级与注入：`config.publicOrigin ?? getLearnedPublicOrigin()` 经
   `StartMcpHubServerOptions.getPublicOrigin` 透传 `buildRequestServer` → `registerPagesTools`。
4. MCP 输出：`pagesLinks()` helper（绝对 URL 语义与 web `pagesServeUrl` 逐字对齐，根 `/`
   带尾斜杠；两处注释互指防漂移）；两工具都附带三字段；note 重写含 null 时的引导。
5. 指南：`PAGES_GUIDE` 新增 `## Absolute links` 段。
6. UI：`useCopyFeedback` 抽为 `web/src/hooks/use-copy-feedback.ts`（project-tool-panels
   两处改用）；Pages 面板行 actions 首位加复制按钮（复制 `window.location.origin +
   pagesServeUrl`，图标切 check、aria-label 切「已复制」、2s 恢复）；i18n zh/en 加
   `pages.copyLink` / `pages.copied`；图标管线加 `copy`(regular) + `TO_PHOSPHOR` 映射
   `"doc.on.doc"`。
7. 文档：runbook `personal-deployment-configuration.md`（配置 + env 清单）、
   `design_spec.md` §4.4 Pages 行（2×28 → 3×28）、`redesign-v2.md` §6.46。

## 关键决策（不可丢）

1. 域名优先级 = **显式配置 > 学习值**；学习值不持久化（域名变更自愈；重启后首个公网请求
   前为 null，note 已引导）。
2. 只学带反代证据（`X-Forwarded-Proto`）的请求——本机直连不污染；本机 / 私网一律拒绝。
   host 取 `Host`（CF 路由依据，不可伪造），不取 `X-Forwarded-Host`。
3. `createFetchHandler` 保持纯函数，学习在 serve 入口做（单测不受模块状态影响）。
4. UI 复制用「当前访问 origin + 相对路径」，不新增 API 端点（与 wiki 复制链接先例一致）；
   显式配置了不同域名时以 MCP 的 `publicOrigin` 为准。
5. 绝对 URL 语义单源 = shared `pagesServePath`（`packages/shared/src/index.ts`），
   web `pagesServeUrl` 与 api `pagesLinks` 都调它（code review M4 消除两处手抄）。

## 进度

### 批一（已提交推送 a0a3f95f）

a0a3f95f：配置 / 学习 / MCP 三字段 / PAGES_GUIDE / UI 复制按钮 / 文档 / 单测 / 探针。

### 批二（code review 消化，**已落盘、门禁全绿、待用户批准提交**）

- H1：`public-origin.ts` 学习改 **Host 优先**（不认 XFH）+ 私网/尾点/IPv4-mapped 全拒；
  单测改「uses Host, not a client-supplied X-Forwarded-Host」。
- M1：`config.ts` `applyEnvOverrides` 的空/空白 `PUBLIC_ORIGIN` 不覆盖 yaml；补用例。
- M2：`optionalPublicOrigin` 报错改 `describeOriginShape`（只描述形态），补「凭据不回显」用例。
- M4：新增 shared `pagesServePath` + 用例；api `pagesLinks` 与 web `pagesServeUrl` 共用。
- L1：`useCopyFeedback` 只在 `writeText` 成功后显示「已复制」。
- L2：私网判定补全（见上）。
- L3：`pages-panel.tsx` 抽 `ROW_ACTION_CLASS` 常量（三个行按钮共用）。
- M3/L5+时序：`probe-tool-panels-apple` P9 改断 3 按钮；并把 P15/P16 偶发假 FAIL 的根因
  定位为「右栏 grid 轨道 280ms 过渡期间取几何」——加「行宽两帧稳定」等待，连跑 4 次稳定。
  `probe-pages-anchor-row` 2z 段改 `waitFor` 等标签翻转，不再取 count 快照。
- 文档：runbook 补「学习要求反代注入 `X-Forwarded-Proto`」；redesign-v2 §6.46 同步新语义。

- 验证：typecheck 三包 ✓；format:check 605 ✓；lint 0 warning；单测 api **1538** /
  shared **19** / web **1119** 全 0 fail（2G cgroup）；`ar-verify-css` ✓（214010 bytes
  text/css）；`ar-verify-tokens` 0 违例；`probe-pages-anchor-row` 14/14；
  `probe-tool-panels-apple` 88/88（连跑 4 次）。
- 学习链路实测（新语义）：`curl -H 'Host: agents.example.com' -H 'X-Forwarded-Proto:
  https' -H 'X-Forwarded-Host: evil.example.net'` → 学到 `https://agents.example.com`
  （XFH 被忽略）+ api 日志一行；`Host: 192.168.1.9:43011` 不学；重启后回 null。

## 待办

1. **批二提交**：待用户批准后 `git add` 上列文件并 commit（不含 `.claude/skills/gen-ui/`）。
2. 真机验收（交用户）：
   - 经公网域名打开一次 web → 让 Agent 调 `pages_list`，确认返回真实域名 + 可点绝对链接。
   - Pages 面板行「复制链接」→ 粘贴得到 `https://<域名>/p/<project>/`。
   - 未配置时重启 api，首个公网请求前 MCP 返回 null（note 引导）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （api = window 0 / web = window 1，name 稳定用 name 作 target）。**respawn-pane 有时
  返回 exit 137（外层 shell 被杀）但 pane 已重启成功**——用 `/api/health` 与
  `ps -o etime` 复核后再判断。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- 门禁 test 用 cgroup 2G、e2e 4G；探针 `bun scripts/X.mjs`；禁截图/vision（DOM 几何）。
- 探针定位：getByRole/aria-label；glisse Dialog 用 `dialog.lg-dialog[open]`。
- 提交纪律：`git add <paths> && git commit`；不含未跟踪 `.claude/skills/gen-ui/`。

最后更新：2026-12-09 19:45 / 触发原因：批二（code review 消化）全绿待提交，随后交真机验收。
