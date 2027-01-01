# Dev 环境纪律

> 来源：原 CLAUDE.md / docs/project.md 中开发态规则的操性提炼（2026-09-19 harness 改造）；完整流程见 `docs/runbooks/dev-services.md`。

## 常驻 dev 服务

- **固定端口**：API `43011`、Web `43012`；不要反复启动新端口验证问题。
- **web 长期跑生产构建，api 跑 dev**：web 的 SW precache / navigateFallback 只在 prod build 真实存在；web 启动脚本 = `scripts/ar-dev-web.sh`（`vite preview` + `build --watch`）。
- **api 由用户级 systemd service 托管（2026-12-28 起）**：`agents-remote-api-dev`（unit 在 `~/.config/systemd/user/agents-remote-api-dev.service`，`bun --watch src/index.ts`，`Restart=always`/`RestartSec=3`，`MemoryMax=15G` 硬限（18GiB 开发机从宽；**不设 `MemoryHigh`**），已 `enable-linger` 开机自启）。**为什么**：同时满足「开发体验」（`bun --watch` 热重启 + 一条命令 restart）与「OOM/crash 自动复活」（`Restart=always` 3s 拉起 + cgroup 护栏，12-28 api 被 OOM killer 杀过；tmux pane 形态死了不会自己起来）；**只有 `systemctl --user stop`/`disable` 才阻止复活**。重启 = `systemctl --user restart agents-remote-api-dev`；日志 `journalctl --user -u agents-remote-api-dev -f`（tmux `ar-dev:api` window 只是 tail 日志）；改 unit 文件先 `daemon-reload` 再 restart（只改代码不用）。**不要再在 tmux 里起 api**（43011 / runtimeDir 冲突）。内存约束写绝对值不写 `%`（容器内 systemd 的 `%` 按宿主总内存 32G 折算，与 `free` 的 18G 不一致）；**不设 `MemoryHigh`**：本机虚拟 swap 仅 512M，匿名内存超软限换不出去 → 内核 direct reclaim 抖动锁死、进程全卡 `mem_cgroup_handle_over_high`（12-30 实证 API 2h 无响应，宿主 `free` 却还有 11G）；恢复优先 `systemctl --user set-property <unit> MemoryMax=…` 热解锁（不杀会话）。详见 `docs/runbooks/dev-services.md`「MemoryHigh 抖动事故」。
- **web 同样由用户级 systemd service 托管（2026-12-30 起）**：`agents-remote-web-dev`（`ExecStart=scripts/ar-dev-web.sh`，`Restart=always`/`RestartSec=3`，`MemoryMax=4G`，同样不设 `MemoryHigh`）。**为什么**：机器重启后 tmux server 不会回来 → 43012 无监听 → tunnel 全断（api 有 linger 自启但 web 在 tmux 里没人拉起，12-30 实证）；**tmux `ar-dev` 的 api/web window 从此只是 `journalctl -f` 日志窗口，不托管进程**。重启 = `systemctl --user restart agents-remote-web-dev`；日志 `journalctl --user -u agents-remote-web-dev -f`。
- **tmux 命名**：开发/验证用 tmux session 统一 `ar-<purpose>` 命名（如 `ar-dev`、`ar-e2e`、`ar-debug`）；不要用 `agents-remote-*`，便于 `tmux list-sessions | grep '^ar-'` 搜索复用。
- **进程必须在 tmux 内启动**（api / web 例外：均由上述 user service 托管，配合 linger 开机自启）：外面跑会变孤儿（PPID=1），只能 `kill` 再在 tmux 内重启；重启前先读 `docs/runbooks/dev-services.md`。
- **kill 前确认归属**：同机多项目跑形态相似的 dev 进程，必须确认 cwd/端口归属本项目，不能仅凭命令形态 + PPID=1 就当孤儿清理。

## 常见坑

- **bun --watch / vite build --watch 偶发不重启**：dev 进程跑旧代码但能响应；改源码后行为像没改时先查 `ps etime` vs 源码 mtime（现在进程由 systemd 用户 service 直管，`ps` 查到的就是真实进程树，不再有 tmux wrapper 误导）。判旧代码要用行为标记（argv 内容、新日志行）或直接 `systemctl --user restart agents-remote-api-dev` / `agents-remote-web-dev` 重启后再验证（2026-10-16 实证：--settings 断链修复落地后探针假 FAIL，根因是 api 跑旧 argv）。**产物/真机疑似旧代码时，第一动作 = 直接 `systemctl --user restart agents-remote-web-dev` 全量重建**（脚本首步阻塞式全量 build）——watch 假死时 `touch main.tsx` 无效，长轮询验证 touch 是纯浪费；touch 仅限 watch 确认存活但漏 emit 个别 chunk 的兜底（2026-10-25 实证：web watch 假死致 138bf39 起新代码从未进产物，用户真机「多图一直转圈」即旧并发版症状；验证产物特征串别只扫 index.html 引用的 entry，懒加载 chunk 不在其中，`rg "特征串" web/dist/` 直查最可靠）。
- **vite build --watch 漏 CSS/JS chunk 落盘**：治本方案与交付 checklist 见 `frontend-notes.md` §10（含 JS 变体：改源码后行为像没改先 touch main.tsx 完整 rebuild，再排查）；改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs`（见 `verification.md`）。
- **测试内存上限用 cgroup 不用 ulimit -v**：跑 `bun test`（含 `bun run test` 全量）用 `systemd-run --scope --user -p MemoryMax=2G`；`ulimit -v 2097152` 对 bun/JSC 过紧（JIT/GC 要保留大量虚拟地址空间，物理内存没超但虚拟地址先爆）——2026-11-12 实证：全量 test 在 ulimit -v 2G 下 `RangeError: Out of memory` 连锁假 fail 一批用例后 bun JIT SIGILL 崩溃（crash 报告指向 bun bug，实为内存约束方式错），换 cgroup（只算物理内存，虚拟地址保留不占额）2G 稳定全绿。**判定：OOM 连锁假 fail 群 + SIGILL 崩溃先查内存约束方式，不是测试回归**（单文件/少文件 bun test 在 ulimit -v 2G 下尚可跑，统一走 systemd-run 免分叉）。renderHook 绝不进 waitFor 回调。
- **e2e 内存限制用 cgroup 不用 ulimit -v**：`bun run e2e` 自起 vite（rolldown WASM 要 reserve 数 GB 虚拟地址），`ulimit -v` 2G/4G 都会 `WebAssembly.instantiate` OOM；用 `systemd-run --scope --user -p MemoryMax=4G bun run e2e`。**上限经验值要跟测试规模走**：2026-09-20 实测 29 测试 2G 绿；2026-11-03 涨到 42 测试后 2G 被顶爆（journal `2G memory peak` → OOM kill → systemd 停 scope 给余下进程发 SIGTERM，bun 报「Polite quit request」——**e2e 中途集体 SIGTERM 先查 OOM journal，不是 timeout**），4G 稳定通过。机器 18G / available ~7G，4G 安全。
- **验证用测试项目**：验证别在 agents-remote 正式项目创建 session，用 `PROJECTS_ROOT` 下的 test 项目。
