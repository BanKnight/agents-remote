# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-02 07:45（**HIG 审查全部维度落地**：字阶/圆角/错误文案/模态标题定档 +
> 边距与光学对齐审查合规。`e5de0408` → `d79fb4dc` 共 7 个 commit 已推送。全门禁绿、探针绿。）

## 一句话状态

apple-design + glisse 审查落地的排版收敛批次完成：**子 11pt 字号全部清零**（87 处 → text-micro
11px）、**离档裸字号归 HIG 字阶 token**、**Tailwind 默认字号 token 化**（text-xs→caption /
text-base→callout）、**圆角档收敛 + menu 14px 补 token**、chip 11.5 档转正 + AskUser 内联卡
可交互文本升 caption。design-reviewer 审查 1 High + 5 Medium + 3 Low 全部消化（修 2、记债 7）。

## 本 session 焦点（HIG 审查修正，接四轮优化）

1. **字号三批**（`e5de0408` / `0320a5f5` / `3e98cb11`）：
   - 子 11pt：0.55–0.7rem、9/10/10.5/11px → `text-micro`；11.5px/0.72rem → `text-chip`。
     注意：**这是可见放大**（+0.6~2.2px），commit 信息「等价替换」自述不准（reviewer Low-7），以
     redesign-v2 §6.23 记档为准。
   - 离档裸值：12.5/13/13.5px、0.8/0.82rem → footnote；12px → caption；15px → subhead；
     17px 页标题 → title；14px 面包屑/紧凑搜索 → subhead。保留：22px 品牌字、＋⟲▾ 装饰字形、9px
     aria-hidden 字形。
   - Tailwind 默认：text-xs（201 处）→ caption、text-base（22 处）→ callout，等值；行高统一 1.4。
     **text-sm（102 处）暂留**为字号债。
2. **圆角一批**（`cdf11aae`）：`--radius-menu: 14px` 新 token（此前 tokens.json 有 menu 14 但无
   utility）+ `rounded-menu`；utils.ts extendTailwindMerge 注册 `rounded` 组 + utils.test.ts 回归
   断言（cn("rounded-xl rounded-menu") 必须去重，防 CSS 源序随机胜出）；rounded-[20px]→2xl、
   [10px]→md 等值。9px 徽章/18px 品牌角保留待裁决。
3. **review 修复批**（`c9e1295a`）：chip 11.5px 档转正（tokens.json typography.chip + design_spec
   §7.1，限徽标/chips/紧凑辅助元数据，正文/错误/可交互项禁用）；AskUserQuestionCard 内联卡问题/
   选项行 micro→caption（描述留 micro）；其余 reviewer 发现记入 redesign-v2 §6.23 剩余字号债。

## 验证（全绿）

- 全门禁（format/lint/typecheck/test 1113 pass）随 6 个 commit 的 pre-commit 全过；CSS 落盘硬闸、
  tokens 机检 0 违例。
- 探针：probe-mobile-nav-header 67/67、probe-mobile-projects-home 22/22、probe-session-status
  15/15、probe-projects-home-collapse 14/14、probe-v2-m9-b-mac-workbench 19/19。
- utils.test 3 pass（字号共存 + rounded-menu 合并）。
- design-reviewer 审查报告已消化：未发现行高裁字、双主题回归、twMerge 副作用。

## 关键决策（不可丢）

1. chip 11.5 = **正式档**但限徽标类短文本；错误文案下限 = footnote 13（spec §7.1 已写）。
2. text-sm 14px 暂留：桌面密集区与移动共用，14 在两端 HIG 档位间取舍需逐面裁决，不机械批改。
3. **glisse 替换面结论**：自绘开关 / RenderModeToggle / 搜索框**不换玻璃**——实底卡片上玻璃无依托
   （glisse 技能原则「Glass needs something behind it」）；TabBar / ScrollArea / 菜单 `--lg-glass`
   已覆盖该用的位置。
4. 剩余字号债（redesign-v2 §6.23）：~~模态标题~~（已修）、~~错误文案~~（已修）、~~FilesPushPreview
   mono~~（已修）——`d79fb4dc` 收尾批落地；仍留：输入控件档位（触屏表单 ≥16 防聚焦缩放）、主操作
   按钮档位、text-sm 102 处、markdown h1/h3 混档。
5. **边距/光学对齐已审查且实测全合规**（`d79fb4dc` 新增 probe-optical-alignment 13 断言）：L1 四页
   边距一致 16px、搜索框跨页统一、段标题/chevron/行徽标/badge 居中零偏差。

## 进度 / 下一步

- **已推送**：`56f0629c..d79fb4dc`（7 commits，含 handoff 快照 `48fef0bd`）。
- **待办：真机一次性验证（交用户，PWA 双跳两次）**：
  1. 会话详情等密集区的小字（badge / 时间戳 / 工具卡元数据）从 8.8–10.4px 升到 11px 后是否仍够
     紧凑、无换行破版（可见放大，真机才见真实观感）。
  2. AskUser 提问卡内联形态：问题/选项 12px 可读性。
  3. 菜单浮卡圆角 14px 不变（类名换了，确认无视觉回归）。
  4. `d79fb4dc` 收尾批：模态标题 17px（+1px）、错误文案 13px、RenderModeToggle 段 13px、
     ApprovalTray 按钮 13px、FilesPushPreview 文件名 mono 14px、插件空态 12px。
- **挂账**：redesign-v2 §6.23 剩余字号债 7 项（需用户对档位拍板后逐面收口）；9px 徽章 pill 化裁决；
  MobileSheet/Dialog 玻璃化（按需）；存量探针引退役 `.nav/.nv-t/.back` 选择器的一批。

## 阻塞 / 风险

- 无阻塞。
- 已知折扣：真机观感（11px 放大后的密度取舍）只能真机验；Chromium 探针证接线。

## 易丢的关键上下文

- **PWA SW 双跳**：真机验证前提醒用户重开两次。
- e2e：`systemd-run --scope --user -p MemoryMax=4G bun run e2e <spec>`（只吃第一个 spec）；bun test
  用 cgroup 2G。
- web 跑 prod preview（ar-dev-web.sh），api dev；改 web 后必跑 `node scripts/ar-verify-css.mjs`；
  watch 漏 emit 先 `touch web/src/main.tsx`。
- 新增 Tailwind 自定义字号/圆角要同步 utils.ts extendTailwindMerge 白名单（frontend-notes §37；
  rounded 组已注册 menu）。
- commit 尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；标准 `git add && git
  commit`（禁 `--git-dir` / `git commit <paths>`）。
- 探针用 `bun scripts/X.mjs` 跑（勿 node）；密码自读 `readAppPassword()` 不打印。

最后更新：2026-12-02 07:45 / 触发原因：HIG 审查全维度收尾（`d79fb4dc` 修复批 + 边距光学审查）。

## 提醒
- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。
