# 当前状态（current.md — 滚动更新）

> 最后更新：2026-11-30 22:10（**IME 占位黑块问题收口**：视口外区域染状态栏色
> `e9410bf0`，真机日志证实生效，用户拍板形态 A 收口；overlays-content meta
> 真机证伪回退。下一项 = hub 同类接口，等用户明确发令。）

## 一句话状态

Android pad「状态栏抬高/黑块」问题链**收口**（e9410bf0 已提交 main）：占位
窗口期视口外 ~59px 染状态栏同色，黑块消失；`interactive-widget=overlays-
content` 经 iw/vk 诊断字段真机证伪后整体回退（meta + VK API 路径）。**下一项
= hub 同类接口**（git 写面 commit/discard 进 hub + files 写/删/列目录）——
⚠️ 用户明确发令才能开工（本 session 曾因未等指令开工被严厉纠正）。

## 本 session 焦点（IME 占位黑块收口全记录）

- **机制定案（日志 + 洋红探针，不再有开放问题）**：Android pad PWA + 外接键盘
  下，IME 随 composer editable 焦点进出**瞬时占位 ~59px**（不可见、十几秒自愈
  或下次交互恢复），且 `ih/cvh/vv/out` 四值同步缩（如 805/806→746）——**OS 窗口
  层就缩了，页面级管不住**。视口外区域只能被 Canvas 根背景染色（内容进不去，
  洋红探针实锤），根底 #000 在深色主题下即「黑色长方形」。
- **证伪记录（勿再试）**：`interactive-widget=overlays-content`——诊断 iw 字段
  确认设备已生效 + vk=yes（Virtual Keyboard API 在场），占位收缩照旧发生
  （20:44 与 21:37 两轮日志同值）。已回退 meta 与配套 VK geometrychange 代码
  （无收益、给 Android 软键盘路径添未验证分支）。
- **最终修法（用户拍板形态 A）**：布局钉住不变（viewport-shrink.ts 补偿）+
  `.viewport-shrink-active` 期根背景染 `--bg-inspector`（深 #101013/浅 #fafafb，
  !important 压 index.html 启动脚本 inline 色）→ 黑块与状态栏连成一条色带，
  「已连接」全程可见。已知代价（用户接受）：状态栏视觉短暂加高 ~59px、composer
  底部 59px 短暂被裁、自愈即恢复。形态 B（不钉住、布局跟随 746、整页跳 59px）
  用户此前明确反感，未选。
- **诊断通道现状**：layout-geometry-diag 七字段 + `iw=`（viewport meta 实际
  生效值）/`vk=`（virtualKeyboard 在场）两个新字段；本轮 `iw=none` 同时证明了
  回退生效。**摘除条件**：用户确认现象不再困扰（观察期结束）后按 sheet-debug
  先例整体摘除。

## 关键决策（不可丢）

1. **「照理来说不需要问我」**（用户 2026-11-30 反馈）：日志已能证明形态的确认，
   直接按日志收口，不再来回问；用户拍板过的取向（形态 A）不再重议。
2. **页面级 viewport meta 全族对 OS 窗口层收缩无效**（resizes-content 与
   overlays-content 双证伪）——已沉淀 frontend-notes §27 ④。
3. **视口外区域唯一可操作面 = Canvas 根背景染色**；补丁只到「不显眼」为止，
   不再叠新形态（用户：「问题是变着花样的出现」——收敛即止）。
4. composer/键盘抬高领域仍是雷区：iPhone 好状态是底线；本轮全部改动对 iOS
   是死代码（cvh 永不缩）。

## 下一步

- **hub 同类接口**（用户排定）：git 写面 commit/discard 进 hub + files 写/
  删/列目录——**等用户明确发令**；开工前先摸 hub 域现状（MCP capability 布局、
  git/files 域只读面）再提案。
- 挂账观察：IME 占位染色形态（观察期）；诊断通道摘除等观察期结束。
- 挂账保留（更早批次）：#11 队列重物化真机清单 6 条、prompt 队列 v1+v2 真机
  验证、渐进披露 + pages/mcp 管理真机清单、#7 wiki（用户「待会再说」）、#4
  trust、#10 回流编排、#3 checkpoint/settle（用户自测中）。

## 阻塞 / 风险

- 无阻塞。工作区干净（e9410bf0），dev web 产物含染色规则（style-CWiot7vF.css，
  特征串已验证），SW 预缓存一致。

## 易丢的关键上下文

- **PWA SW 双跳**：给用户布置真机验证必须提醒重开两次；本轮用户已完成（iw=
  none + 新 bg 值均为证）。
- **诊断字段**：`iw=` 是判定「设备 HTML 是否新版」的一手判据（省掉猜 SW 缓存）；
  `vk=` 判定 VK API 可用性。
- Android pad 测试形态：ih=805=横屏、709=竖屏；`fit` 日志出自 SessionDetailRoute
  xterm 适配，container 是格子宽非窗口宽。
- `.sbar` = WorkbenchShell 底部 28px「已连接」，≥1024 桌面布局渲染。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 全量单测 checkpoint-service 偶发超时 = 时序抖动（隔离跑绿即收口）。

## 提醒

- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。

最后更新：2026-11-30 22:10 / 触发原因：IME 占位黑块收口（e9410bf0 提交 +
frontend-notes §27 沉淀），下一项 hub 同类接口待用户发令。
