# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-04 22:43（**批⑥ 三点反馈** 4 commit 已 push：`8072e2a0` `343c725b`
> `5b019d7d` `87875f4a`；门禁 / 单测 1124 / 探针 / e2e 全绿。）

## 一句话状态

批⑥收口并 push：①全站 push 页 View Transitions（新页右滑入 + 旧页视差左移 + 返回反向，
TabBar 静止）；②移动项目页项目行/会话行图标统一设置 29px `.sicon` 规格（独立图标列）；
③工作台检视面板图标镜像为右侧栏形制。门禁全绿，e2e mobile-nav 6 通过，全部受影响探针
通过。**下一步 = 交用户真机验证清单**（见下），通过后再排下一批。

## 本 session 焦点（批⑥，已收口）

1. **push/pop 转场**：`lib/view-transition.ts`（typed VT 双判 + 深度页集合 + 方向纯函数 +
   runViewTransition）；router `defaultViewTransition` 仅在支持 typed VT 时挂载（否则 UA
   默认 crossfade 会忽略 types 的 false）；设置内存栈 go/push/pop/back 同一条转场；底部浮动
   TabBar 独立 group `mobile-tab-bar` 恒 static；`::view-transition { pointer-events:none }`。
2. **项目页图标列**：29px `.sicon` + 17px 白色 fill（`--appicon-blue` project /
   `--appicon-purple` sparkles / `--appicon-gray` terminal-window）；provider 白底
   `.sicon.app` + 19px 品牌件；分隔线统一 `ml-[41px]`（29 + 12）。
3. **面板图标**：`sidebar-simple` + `-scale-x-100`（Tailwind v4 独立 scale 属性）。

## 关键决策（不可丢）

1. **typed VT 必须在配置层 gate**：TanStack 只在 `CSS.supports("selector(:active-
   view-transition-type(a))")` 为真时传 types；否则照样跑 UA 250ms 无类型 crossfade。
   不支持 → 整个 `defaultViewTransition` 不挂载（不是靠 types 返回 false）。
2. **只有「恰好一侧是深度页」才动画**：to 深 = forward，from 深 = back，两侧同深 = 瞬切
   （会话间横切、git 页间切换）。一级 tab 与 `/projects/$key` 不算深度页；桌面 ≥1024px 与
   reduced-motion 一律 false；`!fromLocation`（冷启动/深链）与 replace 也 false。
3. **`::view-transition` 根伪元素必须 pointer-events:none**：UA 默认 auto 铺满视口，
   漏掉则转场期整页不可点（Playwright actionability 全挂）。这是本方案最易漏的 P0。
4. **TabBar 独立 group 且 old/new/group 全 animation:none**：否则被 root 整页快照带着滑走，
   而 iOS tab bar 在 push/pop 期间静止。
5. **图标列语义**：图标只表达「这一行属于哪类 / 是哪个 provider」，不携带状态（状态在
   dot / trail）；同页两类行同规格，分隔线只跟随内容区。
6. **动效数值单源在 index.css**：`--duration-page: 340ms` / `--ease-page:
   cubic-bezier(0.32,0.72,0,1)`；tokens.json 无 motion 段，不建第二处镜像（与计划的偏离，
   已记 redesign-v2 §6.35）。

## 进度（已完成）

- 4 个 commit 已 push 到 origin/main（`71d8a8f6..87875f4a`）。
- 门禁：format / lint 0/0 / typecheck / 单测 **1124 pass**（cgroup 2G）/ tokens 0 违例 /
  CSS 落盘闸通过。
- e2e：`mobile-nav.spec.ts` 6 passed（4G cgroup；VT 未影响 actionability）。
- 探针全绿：`probe-push-transition` 16（新）、`probe-grouped-list-seps` 8、
  `probe-mobile-projects-home` 26、`probe-optical-alignment` 13、`probe-mobile-motion` 43、
  `probe-v16-batch16` 9、`probe-settings-pi-dialog` 81、`probe-settings-acp-dialog` 12、
  `probe-v2-m7-settings-auth` 81、`probe-mobile-nav-header` 74、`probe-grid-panel` 15、
  `probe-v2-m9-d-desktop-pages` 68。
- 文档：design_spec §7.11（push/pop 转场）+ §7.10 行图标规格 + §7.6 镜像说明；
  redesign-v2 §6.35（决策日志，含推翻「页面切换动效不做」旧决策）。

## 待办

1. **真机验证清单（下）交用户**——通过后收口本批。
2. `probe-m10-feedback-fixes` 仍为历史过期断言（非本批回归），待单独翻新批次。
3. `.claude/skills/gen-ui/` 未跟踪、非本任务文件，未提交（保持现状）。

### 真机验证清单（批⑥）

① 项目页：活动行/项目行行首都是 **29px 彩色圆角方块 + 白色实心图标**（agent 紫、
   terminal 灰、项目蓝；provider 白底品牌 logo）；分隔线从图标列右侧起，右端贴卡缘。
② 工作台右上角「检视面板」钮：图标竖线在**右**（右侧栏形制）。
③ 设置深层页 / 插件详情 / 插件市场 / 文件预览 / 会话详情：push 后**新页从右滑入、
   旧页左移约 30% 视差**；返回时新页右滑出、上一页从左侧回来。
④ **底部浮动 tab bar 全程静止**，不随页面滑动。
⑤ 一级 tab 切换（项目/文件/插件）与同一会话列表内横切**不播动画**（瞬切）。
⑥ 系统开启「减少动态效果」后无转场。
⑦ 桌面（≥1024px）不整窗滑动；Firefox 等不支持 VT 的浏览器正常瞬切。

## 需要留意的回归面

- `useSettingsNav` 的 go/push/pop/back 全部包了 runViewTransition：新增消费点别绕过；
  `back` 的栈空判定用 `stack.length`（闭包依赖已补）。
- `useSettingsScrollOnDepth` 现在靠 scroll 事件缓存最后位置（push 时旧页已 hidden，
  当场读会被 clamp 0）。
- 项目页行结构变了：探针按 `:has(span.text-subhead)` 定位活动行；**"任意 29px 方块"**
  会命中活动卡（骨架/图标同尺寸），选择器要限定作用域。
- 新增 push 页路由时必须同步 `DEEP_PAGE_PATTERNS`（lib/view-transition.ts），否则新页
  不播转场（或同深规则误判）。

## 阻塞 / 风险

- 无阻塞。真机未验证的残余风险：VT 快照在长列表页的开销、Radix 浮层退场瞬间被快照
  定格一帧（计划里记为可接受，真机观察到再议）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G 且 **run-e2e 只接受 spec 路径
  位置参数**（`bun run e2e mobile-nav.spec.ts`），`--grep` 不支持；改 web 后必跑
  `scripts/ar-verify-css.mjs`。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证（DOM 几何/computed）。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By: Claude Opus 5.5。

最后更新：2026-12-04 22:43 / 触发原因：批⑥三点反馈收口（4 commit push + 门禁/探针/e2e 全绿）。
