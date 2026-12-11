---
name: ui-review
description: UI Review——按 Apple HIG + 本项目设计包三件套审查 UI 改动与重设计。汇总 2026-09~12 多轮真机反馈迭代沉淀的检查清单、高频错误判例与验证纪律。UI 实现/修改完成后、重设计定稿前用。
---

# ui-review — UI 审查（多轮迭代沉淀）

本项目 2026-09 起经历 v1.4 / v1.5 设计包换代、iOS 26 HIG 重建（字阶 / 圆角 / 密度 / 材质 / 图标）、glisse 接入与 53 轮真机反馈修复。本 skill 把这些迭代的**审查方法**沉淀下来：审什么、按什么尺、怎么验、哪些坑不会再犯。设计事实本体不在这里——在标尺文件里，本 skill 只放「审查动作」与「判例锚点」。

## 用法

- `/ui-review`（无参数）：审查当前未提交的 UI diff。
- `/ui-review <文件/页面/范围>`：审查指定面。
- 委托 design-reviewer subagent 时：把本清单相关维度附进委托 prompt（agent-workflow.md 触发表：UI/交互/视觉改动 → design-reviewer）。
- 重设计 / 新页面设计定稿前：同清单过一遍设计稿与原型（设计文档先行——先更新设计文档再写代码）。

## 一、审查标尺（先定尺，再审物）

权威源层次（冲突时上位胜）：

1. `docs/design/design_spec.md` — 规格 + 九铁律（§1）+ 设计语言（§7）+ 验收清单（§9）
2. `docs/design/tokens.json` — 唯一数值源（颜色 / 字阶 / 圆角 / 间距 / 密度 / 控件度量）
3. `docs/design/assets/components.css` — 共享组件单源；116 页原型 HTML（`docs/design/*.html`）= 像素级视觉标准
4. `docs/design/redesign-v2.md` §6.x — 决策日志（**每个已拍板的点都有条目**）
5. `frontend-notes.md` §N — 机制层教训（编号是外部引用锚点，永不重排）

**审前必做——决策查重**：本次改动涉及的点，先在 redesign-v2.md 搜关键词。大量返工源于重新发明已否证方案（判例见本 skill「勿再走」清单）。方向性新决策 → 落 redesign-v2 条目；工程教训 → `/evolve` 或 frontend-notes。

**标尺冲突裁决**（2026-12-11 首轮实审沉淀）：
- 原型 HTML 的显式值与 spec §7 已重建体系（字阶 §7.1 / 圆角 §7.8 / 密度 §7.9 / 度量 §7.7）冲突时，**spec §7 胜**——原型是 2026-12-02 之前的示意值（如 dmeta 11.5px 已退役、desc 行高 1.7 非 HIG 固定档），§9 明文「示意值与 tokens 差异已备案」。
- 沿用全仓既有惯例 vs spec 新倾向（如 error 段落 `rounded-lg` vs 语义类倾向）：**沿用惯例不单点判罚**，记 P2 全仓收口项——surgical 原则优先于单点洁化。

## 二、审查流程

1. **圈范围**：diff / 指定文件 → 识别涉及的面（哪个页面档位？哪类容器？哪些浮层形态？触不触移动端？）。
2. **对标**：找对应原型页 + spec 章节 + 既有决策条目。
3. **过清单**（下节十个维度，按改动面裁剪——纯逻辑改动不碰视觉维度）。
4. **验证**：DOM 几何硬数据 + 机检 + 探针（见「验证纪律」）。
5. **输出**：severity 分级报告 + 真机移交清单（见「输出格式」）。

## 三、检查清单（十维度）

### A. 信息架构与导航

- [ ] 导航深度 ≤3；工作台内切换不加深度；Tab 平级、Tab 内不放内容展开（spec §1.1/§1.4）
- [ ] 深层编辑 / 多值选择走**推入页**（Apple 设置范式，决策 49），不是 sheet / dialog / 下拉
- [ ] 返回 = pop-first；移动返回钮 = 40×40 正圆 icon-only 胶囊、无文字、`ink-title` 色非主题蓝、热区 ≥44（spec §7.6）
- [ ] 三端同名同图标，只换容器（spec §1.5）；移动与桌面共用组件层，容器/布局层才允许不同（rules/frontend.md 多端同构）
- [ ] **让布局解释，不是文字解释**：可见文字只留数据与错误；已有字段承载的信息不在别处重复出现（副行/徽章/标签不再复述同源数据——用户判例「既然有了 url，其他类似信息就没必要重复了」）
- [ ] 按钮 / 输入 / 动作宽度有上限，不随容器无限拉伸（桌面判例「提交/推送按钮跟着容器走显得太宽」→ 限宽或 fit-content）
- [ ] 界面零 emoji；图标走 Phosphor 双字重管线——「表达这是什么」（导航/身份位）用 fill，「按它会怎样」（控件位）用 regular；svg 必须显式定尺寸（WebKit 裸 svg 收缩 0×0）（spec §7.4、frontend-notes §15⑤）

### B. 布局几何与贴边（历史最高频）

- [ ] 所有内容与屏幕缘 / 卡缘有内距，且**同一条面档内距源**（`--row-inset` / `--side-pad-x` / `cardPadding`）——「跟随行宽 ≠ 贴屏缘」（2026-12-11 地址栏判例，spec §7.6）
- [ ] 内距**单点承担**：滚动器统一给（如 `FilesPanel scrollerClassName="px-4"`），行/标题不再自加 → 双重内距是高频回归（spec §7.6 滚动容器贴缘）
- [ ] 滚动容器通铺贴缘（overlay 滚动条在 border-box 右缘），内容边距移到滚动内容侧（spec §7.6）
- [ ] 高度链：想内部滚动的区域，从该元素沿父链上溯到高度源逐层核对——flex item 有 `min-h-0`、要约束子高的容器自身是 flex container（frontend-notes §8）
- [ ] grid item 会被条件渲染增删 → 槽位显式 `col-start` 钉位，不依赖 auto-placement（frontend-notes §30）
- [ ] `absolute` 包含块是父级 **padding box**；穿透页（overlay 浮层导航）的 safe-area 让位挂 `main` 单点，父容器 padding-top 推不开浮层（spec §7.6）
- [ ] safe-area 单层避让：同方向 `dvh/svh/lvh` 与 `env(safe-area-inset-*)` 二选一（frontend-notes §1）；浮动层底距 = 固定 21px token，**不叠 env**（§36）；standalone PWA 顶部让开 ≥20px（§51）
- [ ] 底部 fixed 浮层避让不用「容器全高 + 自身 padding」模式（窗口死角：净区 < 内容 < 容器高 → 零滚量 + 尾行被遮）（frontend-notes §28）

### C. 字阶与层次

- [ ] 档位在 HIG 11 档表内（large-title 34 → micro 11），每档固定 leading + tracking；字重只用 400/600/700；micro 11px 是下限（spec §7.1）
- [ ] 标题角色二分：**SectionTitle** 20/600 sentence case（页面级二级）≠ **GroupLabel** 13/400 ink-2（卡内小标题）；都不用全大写（spec §7.1）
- [ ] 桌面紧凑档**显式双写** `text-body sm:text-body-compact`（sm=1024px）；禁 media query 改 `--text-*`（@theme inline 已内联）（frontend-notes §40）
- [ ] 经 `cn()` 的「字号 + 颜色」组合：自定义字号已注册进 `utils.ts` extendTailwindMerge font-size 组——否则字号被颜色挤掉（frontend-notes §37）
- [ ] 响应式 `sm:` 前缀的语义 = 桌面档（1024px），依赖 index.css `--breakpoint-sm: 1024px` 覆写成立——动断点配置 = 全站 `sm:` 语义漂移，改动前先核实覆写在场（2026-12-11 首轮实审：file-browser 地址栏 `sm:px` 依赖此覆写）

### D. 密度与行形

- [ ] 按**面的角色**选密度档 page/panel/compact（不按设备）；**同一屏禁止跨档混排**（spec §7.9）
- [ ] 双行行（带副行）走双行档（min-height 60 / padding-block 8）；**新增副行类必须同步加进 grouped 双行 `:has()` 选择器**——漏了就静默退化成单行 44，内容压分隔线（2026-12-11 源卡判例，spec §7.9）
- [ ] 分隔线：行首图标列不参与（有图标从 57 起）、右端止于内容尾缘不贴卡缘（spec §7.8）
- [ ] 行首图标方块三档 29/20/17，fill 白字形，字形尺寸按边长比例派生不逐档写死（spec §7.10）
- [ ] 加载骨架与真实行**逐层同形**（图标列 / `.r1` / `.d2` / 动作位全 mirror，行高 ±1px）——缺层 = 数据到达时跳变（spec §7.9）

### E. 颜色与材质

- [ ] 零散落 HEX / 裸色阶 / 圆角字面量（机检 `ar-verify-tokens` 必过）
- [ ] 双主题两态成立，语义 token 深浅同名（spec §7.3）
- [ ] 材质判定：**字段类 = 平铺填充**（搜索框 / composer 卡 / 表单——`--fill-search` / `bg-elevated`，无玻璃无投影）；**导航 / tab bar / 胶囊 / 锚定小浮层 = glisse 玻璃**（frontend-notes §42、redesign-v2 §6.48）
- [ ] 顶栏穿透页用 `GlassEdgeMaterial` 渐进模糊（4 层 blur + mask），**不自绘单层 blur 带**（双影 / 硬边已被真机否证多轮）（spec §7.6）
- [ ] glisse 纪律：浮层几何**取 glisse 值不覆写**（dialog 26 / menu 20 / sheet 36 / scrim 0.2）；确需覆写材质变量时进 index.css **unlayered 区**（`@layer` 内永远输给 unlayered 的 glisse 表）（frontend-notes §38/§46）

### F. 圆角与控件度量

- [ ] 圆角在 7 档 + full/pill 内，按角色用语义类 `rounded-card/-input/-menu/-dialog/-sheet/-segmented/-thumb/-pill`（tokens.json radius；frontend-notes §41）
- [ ] 同心规则：内层 = 外层 − 内边距（卡 20 内输入 14、弹层内卡 20）；禁平行圆角（spec §7.8）
- [ ] 「一列行」去边框靠 inset 分隔线，「一个盒」留边框靠轮廓（判定口诀，spec §7.8）
- [ ] 控件度量对 Apple 实测档：Switch 51×31（自绘，glisse 2.52 长宽比不可主题化）、Search 移动 36/桌面 32、Segmented 32/28；glisse 能力缺口例外清单见 spec §4.10/§7.7
- [ ] 命中区 ≥44×44；**声明热区 ≠ 实际命中**——伪元素扩区贴容器边缘会被祖先 overflow 裁掉外侧，按 `elementFromPoint` 四边中点采样验收（frontend-notes §31）

### G. 浮层形态与几何

- [ ] 形态分流按**内容复杂度**（不按设备）：简单一问一答（确认/单行输入/破坏性确认）→ 双端 glisse `Dialog`，**禁 sheet**；复杂表单 → 移动 `Sheet` / 桌面 `Modal`（rules/frontend.md、§6.43）
- [ ] glisse `Dialog` 业务 children 包 `glisseDialogBodyClassName`（否则标题与内容贴着，frontend-notes §47）
- [ ] Radix 已知坑逐条核对：`asChild` 直子组件必须透传 ref+props（§5）；portal fiber 冒泡——带 onClick 祖先加 `contains` 判断，禁 Overlay stopPropagation 兜底（§4）；移动浮层关闭回焦 `onCloseAutoFocus preventDefault` 防 WebKit 蓝环（§33）；Radix 退场期吞 Esc——探针里先等菜单卸载再操作下一浮层（§49）；glisse 定位用 `dialog.lg-dialog[open]`、关闭断言数 `[open]`（§45）
- [ ] **同一动作多入口 = 同一形态**（用户判例「重命名一个入口原地输入、一个弹对话框，应统一」）；**同一对象的多菜单入口内容集合一致**（判例「文件右上角 ⋯ 菜单远比右键菜单内容少，不合理」）
- [ ] 动作成功后浮层**自动关闭**，不留给用户点空白消除（判例「切换成功后菜单浮层还在」）

### H. 交互态与手势 / 动效

- [ ] 指针能力与视口宽度正交：hover 显隐 → `hover-capable`；点击区 → `touch`；默认（触屏/未知）常显 + 大点击区（frontend-notes §7）
- [ ] `:active` / hover 反馈 **computed 实测存在**（与常态同物化 = 无反馈）（frontend-notes §31④）
- [ ] 手势状态机每个非终态有失活路径（未 capture 的 pending 指针出界即放弃）；tap 判定依赖 click 合成才用「阈值时刻 capture」，否则 pointerdown 即 capture（frontend-notes §23）
- [ ] 松手动画 = velocity handoff（**窗口净速度** ~100ms，非瞬时值）驱动弹簧，固定时长 ease-out 必假（frontend-notes §24）
- [ ] 列表入场 stagger 只挂**排序稳定**列表（动态字段排序会 insertBefore 重播闪烁）；fill 用 `backwards` 不用 `both`（frontend-notes §17）
- [ ] 退出动画 `fill-mode-forwards`（否则播完闪回原位一帧）（frontend-notes §9）
- [ ] 连续改宽（拖拽/键盘长按）期间摘 grid 轨道 transition；可聚焦 separator 契约（tabIndex + aria-valuenow）（frontend-notes §18）
- [ ] 动效参数走 CSS 自定义属性注入（shorthand 会重置长属性）；`scale-*` 是独立 CSS 属性——transition-property 列 `scale` 不列 `transform`（frontend-notes §16/§19）

### I. 状态完备性

- [ ] 加载态分层标准 + `LoadingBlock` 单源；页面自管加载，禁路由/全局层叠加 pending 动画（redesign-v2 §6.12o）
- [ ] 空态 / 错误态在场；错误文案 ≥ footnote；断线/离线提示形态已定（悬浮胶囊/全宽实底条，§6.15）
- [ ] 数据缺失不伪造：无数据不渲染占位假数据；能力边界诚实（能力/日志/文件不存在就如实说）（rules/frontend.md）
- [ ] 每个新 UI 状态问一句：这个状态在**深色主题**下成立吗？在**触屏**下成立吗？

### J. 封装层与 token 完整性（静默吞意图家族）

- [ ] 返回 className 串的 helper 以 `cn(base, className)` 收尾（纯拼接被 Tailwind 生成顺序覆盖）（frontend-notes §11）
- [ ] 全局搜同族 helper 的 `transition` 写法一起改（helper 裸 `transition` 经 twMerge 盖掉组件收窄值）（§20）
- [ ] 几何值一律落 token 变量（`var(--radius-*)` / `var(--size-*)`）——字面量绕过 token，token 调整不传导（§44）
- [ ] 新增 `--text-*` token 同步注册 twMerge font-size 组（§37）

## 四、验证纪律

- **一律 DOM 几何硬数据**：`getComputedStyle` / `getBoundingClientRect` / `elementFromPoint` 命中采样。**禁止截图 + vision 判断**（用户明令）。几何断言是 class 断言的必备补集——新增圆点/徽章/字号类必须量 rect（盒模型污染 class 断言看不见，frontend-notes §34）。
- **机检必跑**（改 web 包内文件）：`bun scripts/ar-verify-tokens.mjs` + `node scripts/ar-verify-css.mjs`。
- **探针按改动面裁剪**（回归验证裁剪规则见 rules/verification.md）：`bun scripts/X.mjs`；断言几何自适应不取编写时刻数值（§29）；过渡断言用 `transitionrun` 事件不用中间值采样（§18）；动画期几何先等 enter 播完（§18）。
- **交付 checklist**：`curl -sI localhost:43012/assets/<css>` 必须 `text/css`（否则 touch main.tsx 重建）。
- **防回潮断言**：每个 P1 修复落地必须带回归断言（探针/单测锁住修复值），否则后续改动会**无声回退**——历史真实代价：「以前改的那么辛苦，现在就被你改回来了」（iPad 状态栏抬高家族、iPhone 滚动回归均多轮反复）。§51 的 probe 断言防 `#status-bg` 回潮即此范式。
- **真机边界声明**：Chromium/Playwright 对以下面**结构性失明**，审查报告必须单列「真机移交清单」——
  - hover/pointer media feature 模拟（§7）
  - WebKit 视觉分歧：dvh/env、`:focus-visible` 蓝环、filter 祖先吞惯性滚动、svg 收缩、`<a download>` data: URL（§1/§33/§39/§15⑤/§50）
  - iOS 键盘 visualViewport 行为（§27）
  - standalone PWA：display-mode 模拟不了、顶部系统模糊（§51）、发版窗口旧 SW precache（§35）
  - 手势真机行为（pointercancel 分歧，§14/§22）

## 五、勿再走（已否证方案清单）

重新设计时**不得**重新提出以下方案——每条都付过真机代价：

| 已否证 | 否证方式 | 锚点 |
| --- | --- | --- |
| 地址栏按内容收宽 | 用户判定理解错误，恢复 flex:1 跟随行宽 | redesign-v2 §6.48/§6.53 |
| iOS PWA 顶部「实底状态栏染色」 | 真机 A/B 否证（只做让开有效） | frontend-notes §51 |
| dvh 与 env 同向叠加 | 双倍避让 68px | §1 |
| viewport meta `resizes-content` / `overlays-content` | Android 真机证伪（OS 窗口层就缩） | §27 |
| 顶部带内补画同款面（穿透页） | 五轮真机否证 → 根层上穿 | spec §7.6 |
| 自绘单层 blur 带替代渐进模糊 | 双影/硬边，glisse ScrollArea / GlassEdgeMaterial 单源 | spec §7.6 |
| capture-pane 半态快照做终端 | 用户否决，永不再提（tmux attach 单源） | §6 |
| 滚动容器「全高 + 自身 padding-bottom 让位」 | 窗口死角零滚量 | §28 |
| motion/JS 动效库 | 摘除（纯 CSS 单源，115KB 死重） | §16 |
| 手势 bug 推理修复第 N+1 轮 | 先埋诊断通道取真机第一手数据 | §22 |
| `data:` URL download / 新开标签保存 | WebKit 同源限制 → 同源 raw + fetch→blob + Web Share | §50 |
| Overlay onClick stopPropagation 兜底 portal 穿透 | 同时阻断 scrim dismiss | §4 |
| 质疑用户测试操作（「手指落点不准」类归因） | 绝对禁止；证据从埋点数据来 | §22 |

## 六、输出格式

```markdown
## UI Review 报告（<范围>）

**P0 红线/功能**（阻塞，必须修）：散落 token / 单主题 / 伪造数据 / 功能坏 / 深度超限
**P1 规范偏差**（用户可感，本轮真机反馈的主体）：每条 = `文件:行` | 违反条目（锚点） | 实测值 → 应为值 | 修复建议
**P2 polish/隐患**：封装层吞意图、预置假设过期、自动化盲区标记

**真机移交清单**：自动化测不出、须真机确认的项（含验证方法）
**标尺引用**：本轮对照 spec §x / tokens / 原型页 / redesign-v2 §y
```

severity 判据：P1 的典型形态就是历史真机反馈——贴边、层次压平、几何不 Apple、材质走样、浮层选错、状态缺失。审查时自问「这条在真机上会被用户看出来吗」。

## 红线（一票否决，不进分级）

- 截图 / vision 验证 UI
- 伪造数据 / 日志 / 历史 / 文件能力 / 运行态输出
- 绕过 tokens.json 的颜色与几何字面量
- 只做单主题
- 未查决策日志就重新提出已否证方案
- 擅自批量重做（UI 优化按用户明确指令增量推进）
