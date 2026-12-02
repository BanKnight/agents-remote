# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-03 00:05（**iOS 26 字阶 / 间距 / 圆角 token 重建全部收口**：
> 5 个 commit 已提交，门禁 + 1114 单测 + 12 组探针 + e2e 44/44 全绿，待真机确认。）

## 一句话状态

用户真机反馈「token 化本身不符合苹果规范 + 圆角强调多次毫无变化 + /files 无惯性」
三件事全部落地：`/files` WebKit 回退原生滚动；字阶/层次间距/圆角按 iOS 26 重建并
全站应用；相关探针与 e2e 已对齐并通过。只剩真机观感确认。

## 本 session 焦点（token 重建 + harness 对齐）

1. **`a14fd38e`**（此前提交）：`/files` 移动端 WebKit 回退原生滚动（glisse ScrollEdges
   filter 吞惯性，frontend-notes §39）+ 双 UA 探针 6/6。
2. **`fb2dde62`** token 层：tokens.json 字阶（Title 1/2/3 + compact 档 + HIG 固定行高/
   tracking）、space 语义档 24/8、圆角 10/12/14/18/20/28/999 + glyph；index.css 物化；
   utils.ts twMerge 注册；spec §7.1 / redesign-v2 §6.27 / frontend-notes §40 §41；
   ar-verify-tokens 收紧。
3. **`5477c4a1`** 共享原语：新增 SectionTitle 单源（20/600 sentence case，44px 触控行，
   间距扣 9.5px 半行距）；ListRow 17/15/13；v2-primitives 236 条 font-size 归 10 档、
   109 处 radius 归 7 档；导航标题 17/600；popover 18；设置弹窗对齐。
4. **`5e0f2553`** 页面应用：项目页 SectionTitle + 活动行 17、插件市场语义圆角、
   AuthGate、聊天/终端散写圆角归族。
5. **`b1ac2ad0`** 探针迁移：plugin 字号/圆角期待值、projects-home 折叠、mobile-motion
   换 /files 文件行 ActionMenu sheet 夹具 + sessions-stream 同源 mock + glisse TabBar 契约、
   ia-skeleton 修 logo/底 nav/返回胶囊、m6 骨架计数与正文滚动时序竞态。

## 关键决策（不可丢）

1. **段标题 ≠ 组内标签**：SectionTitle 20/600 sentence case（页面级二级，整行可点）；
   GroupLabel 13/400（卡内小标题，如 SKILL.md）。禁止全大写、禁止第四套实现。
2. **间距扣半行距**：44px 触控行内文字 25px 行高 → 上下各 9.5px，外边距按
   `calc(token - 9.5px)` 扣，否则「标题到列表」视觉变 17.5px（用户反馈的根因）。
3. **圆角靠重映射数值档**（sm/md/lg/xl/2xl → 10/12/14/20/28），不逐个改写 TSX 的
   ~379 处 raw `rounded-*`；机检禁的是任意值/离档值，不是数字档位类。
4. **桌面 compact 档显式双写**（`text-body sm:text-body-compact`）：`@theme inline`
   会把值内联进 utility，media query 改 `--text-*` 无效。新增 `--text-*` 必须同步进
   utils.ts 的 extendTailwindMerge font-size 白名单（§37）。
5. **glisse TabBar 有 aria-hidden 预热替身**（understudy：bar 内整棵 inert 克隆，锚点
   同文案）——探针读数会翻倍，必须 `closest('[aria-hidden="true"]')` 过滤；同理源列表
   加载骨架是 `.scard[aria-hidden=true]`，等它 detached 再数真实卡。
6. **探针等稳定态**：异步正文/分段列表不能只等首个元素（会读到中间态）——等溢出
   （scrollHeight > clientHeight）或目标数量/骨架退场再断言。
7. Safari 不支持 `corner-shape`：只做 `@supports` 渐进增强，不引 JS squircle。

## 进度 / 下一步

- 工作区干净；5 个 commit 全部提交（`git log`：a14fd38e / fb2dde62 / 5477c4a1 /
  5e0f2553 / b1ac2ad0）。
- 验证全绿：format/lint/typecheck；单测 1114 pass（cgroup 2G）；CSS 落盘闸；
  token 机检 0 违例；e2e 44/44（4G）；探针 12 组全绿（含 m6 连跑两次 128/128）。
- 报告页已更新：`site/reports/2026-12-02-ios26-tokens.html`（feed 同步），状态改为
  「5 commit 已提交 / e2e 44/44 / 待真机验证」。site/ 在 .gitignore 内，不需提交。
- **下一步 = 真机验证清单交用户（PWA 双跳两次后）**：
  ① 项目页：「全局活动 / 项目」段标题应为 20/600 稍大黑字（非 13 灰大写）、标题到
     首行间距变紧、整行可点折叠；
  ② 插件页：组标题层次、卡片 20 圆角、输入 14、按钮胶囊；
  ③ 设置页密度与段标题；
  ④ /files 惯性滚动（iOS 上应与工作台侧栏一致）。
- 挂账（与本次无关的存量探针退役债）：m8 / batch3 / m4 旧选择器、cwd-memory、
  tree-bugs、m10-feedback（缺 sessions-stream mock）——未在本轮触碰。

## 阻塞 / 风险

- 无阻塞。风险 = 真机观感（20px 段标题、17px 行文本、更圆档位）需用户确认；
  若用户认为行密度过高，只需调 SectionTitle/ListRow 的档位 token，不需改页面结构。

## 易丢的关键上下文

- web 跑 prod preview（ar-dev-web.sh，43012）；api dev 43011。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后 `ar-verify-css`；
  tokens 机检。探针 `bun scripts/X.mjs`，串行跑；密码自读不打印。
- commit 标准 `git add && git commit`（禁 --git-dir / 路径限定），尾行 Co-Authored-By。
- 基线对照法：`git stash push` → touch main.tsx → 跑探针 → pop → 重建。
- 用户三条反馈原文：①有一级导航的页面滚动没惯性；②项目页两个列表标题字体样式不
  符合苹果规范、颜色也不对、应整行点击折叠；③插件页字号层次问题明显，很多组件圆角
  不符合苹果规范。

最后更新：2026-12-03 00:05 / 触发原因：token 重建 5 commit 收口 + 全门禁/e2e/探针绿，
更新报告页并保存 handoff。
