# Dev Services Runbook

ar-dev 服务的启动、重启与关闭流程。**web 长期跑生产构建（`vite preview` + `build --watch`），api 跑 dev**，固定端口 API `43011` / Web `43012`。

> **2026-12-28 起 api 由用户级 systemd service 托管**（`agents-remote-api-dev`，unit 在
> `~/.config/systemd/user/agents-remote-api-dev.service`）：`bun --watch src/index.ts` 开发体验不变，
> 另获 `Restart=always`（OOM/crash 后 3s 自动拉起，起因见 12-28 api 被 OOM killer 杀）与 cgroup 硬限
> `MemoryMax=15G`（18GiB 开发机从宽；写绝对值——容器内 systemd 的 `%` 按宿主总内存折算，与 `free`
> 看到的 18G 不一致）。**不设 `MemoryHigh`**：12-30 实证本机虚拟 swap 仅 512M，匿名内存超软限换不出去
> → 内核无限 direct reclaim 抖动、整组进程卡 D 态、API 2h 无响应（详见下文「MemoryHigh 抖动事故」）。
> 已 `enable-linger`（开机自启）。
> 日志：`journalctl --user -u agents-remote-api-dev -f`；tmux `ar-dev:api` window 只是 tail 日志。
> **2026-12-30 起 web 同样托管**（`agents-remote-web-dev`）：服务器重启后 tmux server 不会自己
> 回来 → `ar-dev:web` 消失 → 43012 无监听 → tunnel 全断（api 虽有 linger 自启但没人接 43012）。
> 改为用户级 service 托管 `scripts/ar-dev-web.sh`，`Restart=always` + 同 linger，内存硬限
> `MemoryMax=4G`（同样不设 MemoryHigh）。日志：`journalctl --user -u agents-remote-web-dev -f`；
> tmux `ar-dev:web` 也只是 tail 日志。**不要再在 tmux / 手动跑 api 或 web 本体**（端口/runDir 冲突）。
>
> 改 unit 文件后：`systemctl --user daemon-reload` 再 `restart`（只改代码不用 reload，`bun --watch` 自己热重启）。

## 为什么 api 用 systemd 托管（开发体验 + OOM 自动复活）

两个需求要同时满足：

1. **开发体验**：改源码保存即生效（`bun --watch`），手动重启一条命令（`systemctl --user restart agents-remote-api-dev`）。
2. **OOM / crash 自动复活**：此前 tmux pane 形态下 api 被 OOM killer 杀掉或崩溃后 pane 变 dead、**不会自己起来**（要人工发现再 respawn），且 api 与整机共享内存、没有护栏——12-28 就发生过 api 被 OOM killer 杀导致服务中断。

systemd 用户级 service 同时兜住两条：

- `ExecStart=bun --watch src/index.ts` —— 热重启开发体验不变；工作目录 `api/`，`PATH` 前置 `node_modules/.bin` + `~/.bun/bin`（与 `deploy/agents-remote.service` 同源，裸名 spawn claude/tmux 要走 PATH）。
- `Restart=always` + `RestartSec=3` —— 进程退出（OOM 被杀 / crash / 正常退出）3s 后自动拉起。**只有显式 `systemctl --user stop`（或 `disable`）才阻止复活**。
- `MemoryMax=15G`（硬限；18GiB 开发机从宽。撞上 OOM 只发生在自家 cgroup：api + 全部 agent 子进程树，杀组内最大进程；主进程被杀后由 `Restart=always` 拉起，不拖垮整机）。**不设 `MemoryHigh`**（原因见下节事故）。
- `enable-linger`（`loginctl enable-linger`）—— 用户 manager 在未登录时也常驻，配合 `WantedBy=default.target` 开机自启。

### 2026-12-30 MemoryHigh 抖动事故（为什么不设 MemoryHigh + 限值调整历史）

- **现象**：16:00 左右用户反馈「连不上」——web 静态页 200，但 `43011` 只 listen 不响应（health 超时 25s）。api 服务 `active`、未重启过，journal 最后一条 14:09:53（静默 2h）。
- **根因**：api cgroup 内存 4.1G 越过 `MemoryHigh=3.6G`，而本机虚拟 swap 仅 512M 且已满 → 匿名内存**换不出去**，内核在 high 上做无限 direct reclaim：`memory.events high` 2880 万次、`pgscan_direct` 70 亿页、`full` 压力 99%；bun + 两个 claude 全部卡 `D` 态、wchan=`mem_cgroup_handle_over_high`。**宿主 `free` 还有 11G——不是整机 OOM，是 cgroup 软限自锁**。吃满内存的是 claude 会话派生的进程：`python3 -` 把一个 28 万行 JSONL 转写 `open().read().split("\n")` 读进内存（RSS 2.3G）+ 同 cgroup 的 22router `vite dev`（0.9G）+ workerd（0.3G）。
- **恢复**：不需要 kill/重启——**上调 limits 即解锁**：`systemctl --user set-property agents-remote-api-dev MemoryHigh=infinity MemoryMax=15G`（热应用，不杀会话），cgroup 压力解除、API 立即 200。若在 `set-property` 前进程已卡 D 态很久，被卡住的 claude（Bun standalone）恢复瞬间可能 SIGSEGV 退出（本次两个会话 exit 139，interrupted 可在 UI resume）。
- **限值历史**：12-28 初设 `MemoryHigh=3.6G`/`MemoryMax=5.4G`（18GiB 的 20%/30%）→ 12-30 事故后**删 MemoryHigh**，`MemoryMax` 12G →（用户拍板「开发机从宽」）**15G**；web 同步删 `MemoryHigh=1.5G`、`MemoryMax` 3G → **4G**。教训：**swap 极小（512M）的机器上，对含大量不可换出匿名内存的 cgroup 设 `MemoryHigh` 是陷阱**——要么从宽设 high，要么干脆只留 `MemoryMax`（撞硬限 = cgroup OOM 杀最大进程 + `Restart=always`，不会整组锁死）。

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
# web —— 用户级 systemd service（scripts/ar-dev-web.sh，Restart=always，cgroup 内存护栏）
systemctl --user enable --now agents-remote-web-dev
# 日志窗口（不托管进程）：tmux ar-dev 的 api / web window 各跑一条 journalctl --user -u … -f
```

开机自启依赖 `loginctl enable-linger deploy`（两服务均 `WantedBy=default.target`）；tmux 只是人看的日志窗口，不托管任何服务进程。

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

### 手动重启（api / web 都走 systemctl）

- **api**：`systemctl --user restart agents-remote-api-dev`（OOM/crash 也会被 `Restart=always` 3s 自动拉起）。
- **web**：`systemctl --user restart agents-remote-web-dev`（脚本首步就是全量 build，等同强制重建；`vite build --watch` 与 `vite preview` 整个 cgroup 一起重启）。
- 改 unit 文件后先 `systemctl --user daemon-reload` 再 `restart`；只改代码不用 reload（api `bun --watch` 自己热重启，web `build --watch` 自己重建）。

### tmux 只是日志窗口（不再托管进程）

tmux `ar-dev` 的 `api` / `web` 两个 window 现在只跑 `journalctl --user -u <unit> -f`：
服务进程由 systemd 用户 manager 管，**tmux server 重启/消失不影响服务**。

- 若 tmux session 整个没了（如机器重启后），随时重建日志窗口（不要 kill 任何东西）：

  ```bash
  tmux new-session -d -s ar-dev -n api -c /home/deploy/workspace/agents-remote \
    'journalctl --user -u agents-remote-api-dev -f -n 80'
  tmux new-window -t ar-dev -n web -c /home/deploy/workspace/agents-remote \
    'journalctl --user -u agents-remote-web-dev -f -n 80'
  ```

- 若某次临时在 tmux 里手动起了 `scripts/ar-dev-web.sh` 或 api 本体，先停掉（`respawn-pane -k` 成日志命令或 `kill`）再让 systemd 服务接管，避免 43011/43012 端口冲突。
- 🔴 **红线（仍有效）：绝不杀 tmux 本身**——禁止 `tmux kill-server`、`tmux kill-session -t ar-dev`、`kill <tmux-server-pid>` 当作重启手段（那只影响日志窗口，重启服务用 systemctl）。

## 关闭 / 清理孤儿

- **api / web**：`systemctl --user stop agents-remote-api-dev` / `agents-remote-web-dev`（停止后 `Restart=always` 不再拉起；需要再起来时 `start`）。
- **临时验证进程**：必须在 tmux 内管理。如果某进程变孤儿（`PPID=1`，tmux 外残留），只能 `kill <pid>` 清理后再在 tmux 内重启：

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
