# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-01 03:20（**新建项目 GitHub clone 导入功能落地**：`71b74993`
> 已提交 main，双 reviewer 审查 + 全门禁绿。待用户真网一次性手动验证。下一项
> = hub 同类接口，等用户明确发令。）

## 一句话状态

「新建项目：GitHub 链接 clone 导入」**全流程完成并 commit**（71b74993）：
URL 八条白名单 → registry 去重（409）→ 全局并发上限 2（429）→ git clone
（LC_ALL=C + 产物校验防 bun #46142 假成功）→ 纳管。双 reviewer（code 2 P1 +
security 无 P0/P1）发现全部消化。**等用户真网一次性手动验证**（清单见下）。
下一项 = hub 同类接口，⚠️ 等用户明确发令。

## 本 session 焦点（clone 导入功能全记录）

- **实现**（9 步计划全完成）：shared 类型 → runCliTool env 选项 → URL 归一化
  → CloneTaskRegistry/Service → 真 git 轨道测试 → 路由挂载 → web client →
  前端第三 tab → e2e。
- **bun #46142**（本功能最深的坑）：bun 1.3.14 高负载下 async spawn 假成功
  （exit 0 + 空输出、命令未执行）。产品级防御 = `cloneResultWithArtifactCheck`
  （exit 0 但 `.git` 缺失 → 按失败清理）；测试层 = 真 git 测试注入 spawnSync
  executor。勿在 bun 1.3.14 上信任 async spawn 的 exit 0 + 空输出。
- **reviewer 消化**（12 条采纳 11 条）：
  - code P1×2：LC_ALL=C（already-exists stderr 分类防 git gettext 本地化漂移，
    否则非英文 locale 会误删并发他者目录）；e2e 断言恒真（宽正则含 GitHub 命中
    常驻 label）→ 改断言服务端原文。
  - 断言恒真的背后是真断链：**fetchJson 非 2xx 一律丢弃服务端 message** →
    修复 = fetchJson 加第 5 参 `passthroughServerMessage`（默认 false 全局行为
    不变，仅 cloneProject 启用）——服务端分类文案才真正直通 UI 红框。
  - code P2：env 合并对齐 git-runner（undefined=删除变量；注意 Bun.spawn 缺
    PATH 会补默认值，PATH 不能作删除探针）；cleanupPartialClone best-effort +
    lstat 拒 symlink；JSDoc 移正；clone pending 中允许关闭弹层（SSE 后台继续、
    成功仍 navigate）；stage 类型收敛 shared ProjectCloneStage 单源。
  - security P2：全局并发上限 MAX_CONCURRENT_CLONES=2 + 429
    PROJECT_CLONE_BUSY——**429 必须 registry.discard 回滚**（否则孤儿任务永
    running，后续同名请求 join 它永不启动 runner，此坑测试实抓）。
  - security P3：SSE 畸形 percent taskId try/catch 落 NOT_FOUND 帧；SSE 401
    测试补齐。跳过：`-` 前缀名（与既有 create 平价，surgical）。

## 关键决策（不可丢）

1. 只支持公开仓库（私有+token 后续）；完整 clone（保留 origin/历史）。
2. 目标目录已存在报 409 不自动改名；createProject 失败保留目录并提示「采用」tab。
3. clone pending 中弹层可关（registry 去重保证不双跑；重开见「正在克隆…」disabled）。
4. 服务端错误文案直通 UI（clone 域），不走 i18n——分类文案单源在服务端。
5. 验证一律 `bun run e2e <spec>`（run-e2e 自起服务）；**裸 `bunx playwright test`
   会打 4173 无服务全挂**（本次踩过：白跑两轮）。

## 下一步

- **真网一次性手动验证**（交用户，dev 服务 tmux ar-* 43011/43012 + PWA SW 双跳）：
  1. 真实公开小仓库（octocat/Hello-World）粘贴 URL → 进度（克隆中/注册中）→
     自动导航进项目；git log 有历史、origin 指回 GitHub。
  2. 私有仓库 URL → 立即报错文案（不挂 5min）。
  3. 目标名冲突（已存在同名目录）→ 409 红框文案。
  4. 同一 URL 双击提交 → 复用任务不重复 clone。
  5. SSH 形态 URL → 「SSH clone URLs are not supported」文案。
- 下一项（用户排定）：**hub 同类接口**（git 写面 commit/discard + files 写/删/
  列目录）——**等用户明确发令**，开工前先摸 hub 域现状再提案。
- 挂账保留：#11 队列重物化真机清单、prompt 队列真机验证、#7 wiki、#4 trust、
  #10 回流编排、#3 checkpoint/settle（用户自测中）；IME 诊断通道观察期。

## 阻塞 / 风险

- 无阻塞。工作区干净（71b74993）。
- bun 1.3.14 async spawn 高负载假成功（#46142）是已知运行时风险：clone 已防御；
  skill install 同样走 async spawn 路径但未加产物校验（暂不动，出问题再说）。

## 易丢的关键上下文

- **e2e 正确姿势**：`systemd-run --scope --user -p MemoryMax=4G bun run e2e
  <spec>`（自起 api+web+tmux 清理）；playwright.config 无 webServer。
- **PWA SW 双跳**：给用户布置真机验证必须提醒重开两次。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 全量单测偶发超时（agent-auto-retry / checkpoint-service）= 时序抖动，隔离跑
  绿即收口。
- runCliTool env 语义：undefined = 删除变量（git-runner 同款）；fetchJson 第 5
  参透传服务端 message 是 clone 专属开关，勿全局开启。

## 提醒

- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。

最后更新：2026-12-01 03:20 / 触发原因：clone 导入功能 commit（71b74993）+
双 reviewer 消化完毕，里程碑收尾。
