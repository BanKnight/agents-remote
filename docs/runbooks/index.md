# runbooks 索引

本层用于沉淀可重复执行的运维、故障、迁移、发布或人工操作手册。

## 子目录

- （无）

## 文档

- [claude-client-debugging.md](./claude-client-debugging.md) — 说明 Claude session 客户端两个运行时调试开关（socket 日志、调试按钮，均默认关闭）的控制范围与浏览器控制台切换方法。
- [deployment.md](./deployment.md) — Docker / docker compose / systemd 三形态部署手册：开箱 compose 上手、会话记录落点（./data/ 卷映射）、资源约束与升级流程、CI 镜像发布、troubleshooting。
- [dev-services.md](./dev-services.md) — ar-dev 服务启动/重启/关闭流程：api 跑 dev（`bun --watch`）、web 长期跑生产构建（`scripts/ar-dev-web.sh` = preview + build --watch），两者均由用户级 systemd service 托管（`agents-remote-api-dev` 43011 / `agents-remote-web-dev` 43012：`Restart=always` + cgroup 护栏 + linger 开机自启，OOM/crash/机器重启后自动拉起；tmux `ar-dev` 只是 journal tail 窗口），固定端口 43011/43012。
- [e2e-quality-baseline.md](./e2e-quality-baseline.md) — 说明如何运行、验证和排查登录到 Terminal Session 的自动化 E2E quality baseline。
- [personal-deployment-configuration.md](./personal-deployment-configuration.md) — 说明个人私有部署下首次配置、环境变量覆盖、启动失败修正和 runtime dir 权限处理流程。
