# Deployment Runbook — Docker / docker compose / systemd 三形态

> 2026-10-27 部署形态批。三种形态共用同一个前提：**api 内置静态 serve**（`WEB_DIST_DIR`）——单进程单端口承载 web 静态 + `/api`（HTTP+WS）+ `/p/` 短路径，无需独立 web 服务器或反代层。Cloudflare Tunnel 留在应用管理之外（`docs/specs/service-access-boundary/spec.md`），只需把流量指向这一个端口。

## 形态一：docker compose（推荐，别人开箱即用）

```bash
git clone https://github.com/BanKnight/agents-remote.git
cd agents-remote
cp .env.example .env      # 唯一必填：APP_PASSWORD（登录密码）
docker compose up -d      # 拉取 ghcr.io 镜像并启动
# 浏览器开 http://<host>:8080
```

| 项 | 值 |
|---|---|
| 入口端口 | `${PORT:-8080}` → 容器内 4311（web 静态 + /api + /p/ 同端口） |
| 自动重启 | `restart: unless-stopped` + healthcheck（`/api/health`，免鉴权） |
| 资源约束 | `MEM_LIMIT`（默认 4g，罩住 claude/tmux 子进程树）+ `PIDS_LIMIT`（默认 512） |
| 升级 | `docker compose pull && docker compose up -d` |
| 本地构建 | 注释 compose 里 `image:`、启用 `build: .`，`docker compose up -d --build` |

### 会话记录落点（容器场景的「指定目录」）

三个 bind mount 收口到 `./data/`，**备份 = 备份整个 `./data/`**：

| 宿主目录 | 容器内 | 内容 |
|---|---|---|
| `./data/home` | `/home/agent` | `~/.claude/`（Claude OAuth 登录态 + `projects/<项目>/<会话>.jsonl` 权威历史）、`~/.codex/`、`~/.agents-remote/`（config.yaml、用户设置含 API key preset、chat 元数据、pi 历史 `chat-sessions/pi-jsonl/`、push 密钥） |
| `./data/state` | `/data/state` | 持久状态：`token-secret`（登录 token 签名密钥）+ `sessions/*.json`（实例/会话元数据，跨重启恢复的权威）+ `queues/` + `codex-home/` |
| `./data/run` | `/data/run` | 易失运行时：`*-stderr/` 日志 + `agent-settings/` / `agent-status/`（pane 级派生，可随时丢） |
| `./data/projects` | `/data/projects` | 项目工作区（`PROJECTS_ROOT`，agent 操作的真实文件） |

> **存量 docker 部署升级（2026-12-11 目录拆分）**：旧版把持久数据放在 `./data/run/`。新版
> state 是独立卷，且容器内 legacy 路径（home）与 `/data/run` 无关，自动迁移不覆盖 docker 卷——
> 升级前手工搬一次（容器停止时执行）：
>
> ```bash
> mkdir -p data/state
> mv data/run/token-secret data/run/sessions data/run/queues data/run/codex-home data/state/ 2>/dev/null || true
> ```

### 镜像体积构成（~1.05GB）

镜像只含 runtime 真正需要的东西；web/api 的构建期依赖（vite/tailwind/mermaid/lucide 等）只存在于 builder 阶段，不进产物镜像。

| 构件 | 体积 | 为什么在 |
|---|---|---|
| node:24-slim 基座（debian bookworm + node v24.x） | ~190MB | skills CLI 以 `node` spawn（engines ≥22.20.0）；基座跟随官方安全补丁（2026-10-20 全线安全发布） |
| bun | 107MB | api 运行时 + healthcheck |
| claude 原生二进制 | 254MB | Agent 进程本体（自包含 ELF，不依赖 node） |
| codex CLI（npm 官方 vendor 形态） | ~411MB | Agent 进程本体（codex + code-mode-host + voice 官方分发件） |
| apt：tmux / git / gosu | ~96MB | terminal 实例 / 项目 git 操作 / root→agent 降权 |
| api/dist + web/dist | ~59MB | 构建产物（api 为全 bundle） |
| skills CLI 树（含 tar/yaml） | ~20MB | skills 工具链 |

体积大头是 codex 的官方 vendor（411MB）与 claude 二进制（254MB），两者都是功能本体，不裁。

### 迁移到新机器（换宿主）

会话记录全在 `./data/`，迁移三步：

```bash
docker compose down                            # ① 旧机：停容器后打包
tar czf agents-remote-data.tgz data/

# ② 新机：clone 仓库 → cp .env.example .env（填 APP_PASSWORD）→ 解包到仓库根
tar xzf agents-remote-data.tgz

# ③ 起服务
docker compose up -d
```

bind mount 目录的属主须为容器内 agent（uid/gid 1000）——打包/解包常丢或改变属主，必要时 `sudo chown -R 1000:1000 data/`。

### 已知取舍

- **容器重启丢容器内 tmux 会话**：运行中的 agent/terminal 实例进程随容器消亡（与「API 重启丢进行中 turn」同语义，Gen 3 刻意取舍）。元数据已持久（`data/state/sessions/`），重启后在 UI 重新拉起即可。
- **公开 pages 根 = 同源任意 HTML/JS**（pre-existing 语义，本批随 `/p/` rewrite 与单端口部署被固化）：被配成公开根的目录内容同源可达，登录用户一访问即以本人身份可调任意 `/api/*`（`SameSite=Strict` 挡跨站不挡同源）。**只把可信内容配为公开根**；agent 写入的 HTML 未经审查不要配公开根。
  **默认根 default-on（2026-11-07 拍板）**：无 pages 配置的项目，`site/` 目录自动以公开身份 serve 在 `/p/{project}/`；Pages 面板删除默认根即固化为显式关闭（`roots:[]`）。警告语义随之升级——不是「只把可信内容配为公开根」，而是「不配也有 `site/` 公开根」：**agent 写入的未审查 HTML 落在 `site/` 即对外可达**。
- **token-secret 丢失 = 所有已登录设备掉线**（可接受，重新登录即可）。
- 镜像内置 claude CLI（随 node_modules）与 codex CLI（npm 全局装）；**omp/ACP 未内置**——`docker exec -it agents-remote bash` 自装（装进 `data/home` 的部分随卷持久）。

## 形态二：裸镜像 docker run（自定义拓扑）

```bash
docker run -d --name agents-remote \
  -p 8080:4311 \
  -e APP_PASSWORD=... \
  -v "$PWD/data/home:/home/agent" \
  -v "$PWD/data/state:/data/state" \
  -v "$PWD/data/run:/data/run" \
  -v "$PWD/data/projects:/data/projects" \
  ghcr.io/banknight/agents-remote:latest
```

## 形态三：systemd 系统 service（裸机自托管）

```bash
cd /home/deploy/workspace/agents-remote
bun run build          # 产出 api/dist/index.js + web/dist/
sudo cp deploy/agents-remote.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now agents-remote
systemctl status agents-remote
```

- 配置走既有 `~/.agents-remote/config.yaml`（无需 env；env 覆盖仍可用）。
- 资源约束：`MemoryMax=4G` + `TasksMax=512`（罩住整棵 agent 子进程树）。
- 自动重启：`Restart=always` + `RestartSec=3`。
- 与本机 ar-dev dev 服务并存时改 `config.yaml` 的 `api_port` 错开（dev 43011/43012）。
- **环境项三件套（unit 模板已内置，2026-11-27 部署实测沉淀）**：
  1. `WEB_DIST_DIR` → web/dist——缺它 api 不 serve 静态页（页面 404/白屏但 /api 正常）。
  2. `PATH` 前置 workspace `node_modules/.bin` + `~/.bun/bin`——claude/tmux 是裸名 spawn
     走 PATH，系统服务默认 PATH 只有 `/usr/bin` 族：不前置会 ENOENT 或落 `.npm-global`
     旧版 claude（实测落到 2.1.212 旧版；修复后解析依赖版 ✓）。docker 形态无此坑
     （镜像层 `ENV PATH=/runtime:...` 已解决）。
  3. 目录语义拆分（2026-12-11）——持久与易失两目录分离，unit 模板显式钉死
     `AGENTS_REMOTE_STATE_DIR=/home/deploy/.local/share/agents-remote/state`
     （持久、重启不丢 token/会话清单、无 `/run/user/1000` 存在性前置条件）。
     `AGENTS_REMOTE_RUN_DIR` 收窄为易失运行时（stderr / pane 派生文件），不设时默认
     `$XDG_RUNTIME_DIR/agents-remote`，系统服务无 XDG 则退 `os.tmpdir`（`PrivateTmp=true`）。
     旧部署升级时，首次启动会把 legacy `~/.local/share/agents-remote/run` 里的持久项
     自动迁移进 stateDir（幂等、不覆盖）；也可显式设置两个变量自行指定。

## 国内网络补充

### 部署侧：拉取 GHCR 镜像慢/失败

ghcr.io 国内直连通常可用但可能偏慢。镜像仓库（GHCR）不走 Docker Hub，daemon 的 `registry-mirrors` 配置对它**不生效**——用公开代理前缀替换拉取后 tag 回标准名（以代理实际可用性为准，如 `ghcr.nju.edu.cn`）：

```bash
docker pull ghcr.nju.edu.cn/banknight/agents-remote:latest \
  && docker tag ghcr.nju.edu.cn/banknight/agents-remote:latest ghcr.io/banknight/agents-remote:latest
docker compose up -d
```

### 构建侧：本机验证 build 拉基础镜像

Docker Hub 直连可能被重置；本机既有惯例是 mirror 前缀拉取后 tag 回标准名（Dockerfile 保持标准名，不进 git 污染）。CI（GitHub Actions 海外 runner）构建不受此影响：

```bash
docker pull docker.1ms.run/library/node:24-slim && docker tag docker.1ms.run/library/node:24-slim node:24-slim
docker pull docker.1ms.run/oven/bun:1 && docker tag docker.1ms.run/oven/bun:1 oven/bun:1
docker build -t agents-remote:local .
```

构建时镜像内 `npm install`（装 codex）走 npmjs 官方源，国内慢/卡可传镜像源（同源镜像，产物一致）：

```bash
docker build --build-arg NPM_REGISTRY=https://registry.npmmirror.com -t agents-remote:local .
```

## CI 镜像发布流程

- `git tag v<semver> && git push origin v<semver>` → `.github/workflows/docker-image.yml` → `ghcr.io/banknight/agents-remote:{semver, major.minor, latest}`（linux/amd64）。
- 推 tag 是外发动作，执行前确认。
- 首次发布后 GHCR 包默认 private，公开化在 GitHub 仓库 → Packages → 该包 → Package settings → change visibility（想公开分发时做一次）。

## Troubleshooting

| 症状 | 排查 |
|---|---|
| 启动即退，日志 `CONFIG_REQUIRED` | 容器：确认传了 `APP_PASSWORD`（entrypoint 首启引导 config.yaml）；裸机：填 `~/.agents-remote/config.yaml` |
| healthcheck 不通过 | `docker logs agents-remote` 看启动错误；确认 4311 在监听（`docker exec agents-remote bun -e "fetch('http://127.0.0.1:4311/api/health').then(r=>r.text()).then(console.log)"`） |
| 页面 404 / 白屏但 /api 正常 | 确认 `WEB_DIST_DIR=/app/web/dist` 在（compose/unit 已带）；`docker exec agents-remote ls /app/web/dist` |
| 项目目录写不进（权限） | bind mount 宿主目录属主须与容器内 agent（uid 1000）一致：`chown 1000:1000 <dir>` |
| claude 登录态丢失 | 检查 `./data/home/.claude` 挂载是否生效（`docker exec agents-remote ls /home/agent/.claude`） |
