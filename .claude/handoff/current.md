# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-09 17:10（**pages 公网域名供给批**：实现完成 + 全门禁绿 + 探针 14/14
> + 学习链路 curl 实测通过；两位 reviewer 后台审查中。**未提交**。）

## 一句话状态

`pages_list` / `pages_set_roots` 现在返回 `publicOrigin` / `publicBaseUrl` / `urls[]`，
AI 拼外发绝对链接不再缺域名（配置 `public_origin` 优先，未配置时从 Cloudflare Tunnel
请求头学习）；Pages 面板行加「复制链接」按钮。

## 本 session 焦点（pages 域名供给批）

1. 配置：`api/src/config.ts` 新增可选 `publicOrigin`（yaml `public_origin` / env
   `PUBLIC_ORIGIN`）；归一化在 `validateConfig`（只收裸 http(s) origin，path/query/hash/
   凭据一律 `CONFIG_INVALID`；返回 `new URL(raw).origin`）。模板与 `stringifyConfigYaml`
   同步。
2. 学习：新 `api/src/public-origin.ts`——只认带 `X-Forwarded-Proto` 的请求；host 取
   `X-Forwarded-Host ?? Host` 首段；拒 loopback；模块级缓存不持久化。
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
2. 只学带反代证据（`X-Forwarded-Proto`）的请求——本机直连不污染；loopback 一律拒绝。
3. `createFetchHandler` 保持纯函数，学习在 serve 入口做（单测不受模块状态影响）。
4. UI 复制用「当前访问 origin + 相对路径」，不新增 API 端点（与 wiki 复制链接先例一致）；
   显式配置了不同域名时以 MCP 的 `publicOrigin` 为准。
5. 绝对 URL 语义单源对齐 web `pagesServeUrl`，两处注释互指。

## 进度

- 已完成（工作区未提交）：上列文件全部（含新文件 `api/src/public-origin.ts`、
  `api/src/public-origin.test.ts`、`web/src/hooks/use-copy-feedback.ts`）。
- 验证：
  - typecheck 三包 ✓；format:check 605 files ✓；lint 0 warning 0 error。
  - 单测 api **1538** / shared 18 / web **1119** 全 0 fail（2G cgroup）。
  - `ar-verify-css` ✓（214010 bytes，text/css）；`ar-verify-tokens` 0 违例。
  - 探针 `probe-pages-anchor-row` **14/14**（新增 2z 段：复制按钮写剪贴板 ==
    `http://127.0.0.1:43012/p/agents-remote/`、aria-label 切「已复制」）。
  - 学习链路实测：`curl -H 'Host: example.com' -H 'X-Forwarded-Proto: https'
    http://127.0.0.1:43011/api/health` 后经 MCP `pages_list` 得
    `https://example.com` / `.../p/agents-remote/`；`respawn-pane -k` 重启后回到 null。

## 待办

1. 消化 code / design reviewer 报告（后台运行中），按需修。
2. 用户点头后提交（不带未跟踪 `.claude/skills/gen-ui/`）。
3. 真机验收（交用户）：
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

最后更新：2026-12-09 17:10 / 触发原因：pages 域名供给批实现收口（全门禁绿 + 探针
14/14 + 学习链路实测），等 reviewer 报告与用户点头。
