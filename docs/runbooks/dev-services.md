# Dev Services Runbook

ar-dev 服务的启动、重启与关闭流程。**web 长期跑生产构建（`vite preview` + `build --watch`），api 跑 dev**，固定端口 API `43011` / Web `43012`。

> **2026-12-28 起 api 由用户级 systemd service 托管**（`agents-remote-api-dev`，unit 在
> `~/.config/systemd/user/agents-remote-api-dev.service`）：`bun --watch src/index.ts` 开发体验不变，
> 另获 `Restart=always`（OOM/crash 后 3s 自动拉起，起因见 12-28 api 被 OOM killer 杀）与 cgroup 护栏
> `MemoryHigh=3.6G` / `MemoryMax=5.4G`（按物理内存 18GiB 的 20% / 30%；写绝对值——容器内
> systemd 的 `%` 按宿主总内存折算，与 `free` 看到的 18G 不一致）。已 `enable-linger`（开机自启）。
> 日志：`journalctl --user -u agents-remote-api-dev -f`；tmux `ar-dev:api` window 只是 tail 日志。
> **不要再在 tmux 里起 api**（43011 / runtimeDir 冲突）。web 仍在 tmux `ar-dev:web`。
>
> 改 unit 文件后：`systemctl --user daemon-reload` 再 `restart`（只改代码不用 reload，`bun --watch` 自己热重启）。

## 为什么 api 用 systemd 托管（开发体验 + OOM 自动复活）

两个需求要同时满足：

1. **开发体验**：改源码保存即生效（`bun --watch`），手动重启一条命令（`systemctl --user restart agents-remote-api-dev`）。
2. **OOM / crash 自动复活**：此前 tmux pane 形态下 api 被 OOM killer 杀掉或崩溃后 pane 变 dead、**不会自己起来**（要人工发现再 respawn），且 api 与整机共享内存、没有护栏——12-28 就发生过 api 被 OOM killer 杀导致服务中断。

systemd 用户级 service 同时兜住两条：

- `ExecStart=bun --watch src/index.ts` —— 热重启开发体验不变；工作目录 `api/`，`PATH` 前置 `node_modules/.bin` + `~/.bun/bin`（与 `deploy/agents-remote.service` 同源，裸名 spawn claude/tmux 要走 PATH）。
- `Restart=always` + `RestartSec=3` —— 进程退出（OOM 被杀 / crash / 正常退出）3s 后自动拉起。**只有显式 `systemctl --user stop`（或 `disable`）才阻止复活**。
- `MemoryHigh=3.6G`（软限，超出开始回收） / `MemoryMax=5.4G`（硬限，撞上 OOM 只发生在自家 cgroup：api + 全部 agent 子进程树）—— 主进程被杀后由 `Restart=always` 拉起，不拖垮整机。
- `enable-linger`（`loginctl enable-linger`）—— 用户 manager 在未登录时也常驻，配合 `WantedBy=default.target` 开机自启。

与生产形态的关系：生产部署（裸机自托管）用**系统级** service `deploy/agents-remote.service`（同样 `Restart=always` / `RestartSec=3`，`MemoryMax=4G`），见 [Deployment Runbook](./deployment.md) 形态三。这里的用户级 service 是同一思路的本地 dev 版（不需要 root，unit 在 `~/.config/systemd/user/`）。

## 为什么 web 跑 prod build

web 的 service worker（precache、`navigateFallback`、`registerSW`）**只在生产构建产物里真实存在**。dev 模式的 HMR 与生产 PWA 行为不一致——splash、缓存、后台恢复 reload 这类问题只在 prod 才暴露，过去多次出现「dev 正常、prod 出问题」的偏差。

因此本地开发也用 prod build 跑 web（`vite preview` 服务 `dist/`，`vite build --watch` 保存即重建），让本地行为对齐生产。api 不涉及 SW，保留 dev（HMR、快速重启）保住 DX。

代价：web 失去 HMR，每次改动要重建（~1s）+ 手动刷新，组件状态丢失。可接受；若某次需要大量纯 UI 迭代，可临时用 `bun run --filter @agents-remote/web dev` 回 dev 模式作为逃生口（但不要用它验证 PWA 行为）。

## 端口与代理

- API dev：`43011`。
- Web preview：`43012`（`vite.config.ts` 的 `preview.port`）。
- MCP hub：`43013`（默认，可被 `config.yaml mcp_port` 或 `MCP_PORT` env 覆盖）。api 进程内独立 `Bun.serve` 绑 `127.0.0.1`，只给本机 agent 用，**不暴露于 Cloudflare Tunnel**（tunnel 只转发 43012，不转发 43013）。定位见 `docs/research/mcp-hub-positioning.md`。
- preview 的 `proxy` 把 `/api`（含 WebSocket）转发到 api dev，与 dev 模式一致；Cloudflare Tunnel 指向 `43012` 不变。
- preview 绑定 `host: true`（0.0.0.0）+ `allowedHosts`，tunnel 域名可达。

## 启动

```bash
# api —— 用户级 systemd service（bun --watch，Restart=always，cgroup 内存护栏）
systemctl --user enable --now agents-remote-api-dev
# 日志窗口（不托管进程）：tmux ar-dev:api window 跑 journalctl --user -u agents-remote-api-dev -f

# web —— tmux session ar-dev 的 web window
scripts/ar-dev-web.sh
```

无需设置目录环境变量：api 默认持久状态落 `~/.local/share/agents-remote/state`、易失运行时落
`$XDG_RUNTIME_DIR/agents-remote`——dev 与 systemd 形态同源（启动日志分别打印 state/runtime 两行）。
注：当前 user unit 显式设了 `AGENTS_REMOTE_RUN_DIR=/home/deploy/.local/share/agents-remote/run`
（与切换前的 tmux dev 形态保持一致）。

`scripts/ar-dev-web.sh` 做三件事：
1. 阻塞式 `vite build`（让 preview 启动即有 `dist/`）。
2. 后台 `vite build --watch`（保存即重建 `dist/`）。
3. 前台 `vite preview`（服务 `dist/`，端口/代理来自 `vite.config.ts` 的 `preview` 块）。

退出脚本（`C-c`）会自动 kill 后台 watch 进程。

## 重启

### 人在 tmux 内手动重启

- **api**：不在 tmux 里——`systemctl --user restart agents-remote-api-dev`（OOM/crash 也会被 `Restart=always` 3s 自动拉起）。
- **web**：window 的 pane 进程**无 shell 包裹**（创建 window 时命令直接作为 pane 进程跑），`C-c` 杀掉进程后 pane 变 dead——里面没有 shell 可以再输入命令。因此人工重启同样走 `respawn-pane`（在任意 tmux 提示符，或 `C-b :` 命令提示符内执行）：`respawn-pane -k -t ar-dev:web 'scripts/ar-dev-web.sh'`。强制重建 web 也是 respawn web（脚本首步就是全量 build）。

### 从外部通过 tmux 重启（脚本 / agent）

> 🔴 **红线：只重启目标 window 内的服务进程，绝不杀 tmux 本身。**
> 禁止 `tmux kill-server`、`tmux kill-session -t ar-dev`、`kill <tmux-server-pid>`，也不要把 `tmux kill-window` 当作重启手段——它只该用于清理已 dead 的堆积 window（见第 5 步）。**重启 = 让目标进程重新跑起来，不是 = 摧毁 window/session。**

背景（2026-09-08 起）：`~/.tmux.conf` 已持久化 `set -g remain-on-exit on`——服务进程退出后 window **保留为 dead pane**（`dead=1`，可继续 `capture-pane` 看退出前日志），不再自动关闭。此前「进程退出 → window 自动关闭」是 `remain-on-exit off`（tmux 默认）时代的行为，runbook 曾据此以 `send-keys C-c` 为标准重启方式；**现已废弃**——dead pane 里没有 shell，`send-keys` 无处落地，必须 `respawn-pane`。

脆弱点（踩过的坑）：window **index 会变**（增删 window、renumber），硬编码 `ar-dev:0` 作 target 会在「list 完到 respawn 之间」的任意时刻失效，报 `can't find window: 0`。因此：

1. **用 window name 作 target，不用 index**。name（`api`/`web`）稳定；启动 window 时务必用 `tmux new-window -n api` / `-n web` 固定 name。

2. **操作前即时确认 target 状态**，不要复用几步之前的旧 list 结果（中间隔真实等待时间，状态可能已变）。`dead=0` 活、`dead=1` 死，两者都可 `respawn-pane`：

   ```bash
   tmux list-windows -t ar-dev -F '#{window_name} #{pane_current_command} dead=#{pane_dead}'
   # 应能看到 api / web
   ```

3. **标准重启**：api 走 `systemctl --user restart agents-remote-api-dev`（unit 重载后先 `daemon-reload`）；web 走 `respawn-pane -k`（一步完成：杀旧进程 + 同 window 重跑新命令；cwd 继承 window 创建时的 `-c`）：

   ```bash
   systemctl --user restart agents-remote-api-dev
   tmux respawn-pane -k -t ar-dev:web 'scripts/ar-dev-web.sh'
   ```

4. **target window 不存在时**（tmux server 重启过 / session 整个没了）→ `new-session` / `new-window` 重建，不要 kill 任何东西（api window 只是 journal tail，api 进程本身由 systemd 管）：

   ```bash
   tmux new-session -d -s ar-dev -n api -c /home/deploy/workspace/agents-remote \
     'journalctl --user -u agents-remote-api-dev -f -n 80'
   tmux new-window -t ar-dev -n web -c /home/deploy/workspace/agents-remote 'scripts/ar-dev-web.sh'
   ```

   `respawn-pane`/`send-keys` 报 `can't find window: api` 本身是无害信号——它说明 tmux 找不到 target 而拒绝执行，**没有**真正发出；此时按本步重建即可。

5. **dead window 堆积清理**：`remain-on-exit on` 的代价是死 window 会保留堆积。确认 pane 已 dead（`dead=1`）后才可 `tmux kill-window -t ar-dev:<name>` 清理；活 window 仍走第 3 步 respawn。

## 关闭 / 清理孤儿

- **api**：`systemctl --user stop agents-remote-api-dev`（停止后 `Restart=always` 不再拉起；需要再起来时 `start`）。
- **web / 临时验证进程**：必须在 tmux 内管理。如果某进程变孤儿（`PPID=1`，tmux 外残留），只能 `kill <pid>` 清理后再在 tmux 内重启：

```bash
ps -ef | grep -E 'vite|bun' | grep -v grep
kill <pid>
```

> ⚠️ 这里 `kill` 的是**孤儿服务进程**（命令列为 `bun run src/index.ts` / `vite` 等）。**绝不 kill `tmux` server**——它的命令列为 `tmux: server`（`/usr/bin/tmux`），杀掉会让 `ar-dev` 等所有 session 连同 web/api 一起没。拿不准时先看命令列再 kill。

按 `ar-<purpose>` 命名 tmux session（`ar-dev`、`ar-e2e`、`ar-debug`），便于 `tmux list-sessions | grep '^ar-'` 搜索与复用。

## 验证 PWA 行为

只有 prod build（preview）下 SW 才真实工作。验证项：

- Application → Service Workers：`sw.js` 已注册、activated。
- Application → Cache Storage：`workbox-precache-v2` 含 `index.html` + 所有 chunk + 图标 + 字体（23 entries）。
- reload 应瞬开（index.html + 资源走 precache，无网络等待）。
- 后台放置较长时间后回前台：无卡顿，直接显示深色背景 → React 渲染。

dev 模式（`vite` dev server）下不要验收这些——SW 行为不代表生产。
