# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-04 10:10（**真机反馈批④：编辑器白卡结构 + 行按压 edge-to-edge**
> 1 个 commit 落地，门禁 / 单测 1115 / 探针 7 套 / e2e 12 全绿，未 push。）

## 一句话状态

用户本轮 2 点真机反馈（预设编辑页「底+白卡+内容」结构盘点 + 勾选列表按压灰底/不铺满）
全部落地：CSS 出血与按压形态（`v2-primitives.css` `.sgroup .setrow`）+ 两个预设编辑器
结构化重写 + 12 处按压类串退役；文档（spec §3.6 + §7.7 手填行 + redesign-v2 §6.33）
同步。待真机确认后 push（连同前批共 7 commit）。

## 本 session 焦点（真机反馈批④）

1. **编辑器「底 + 白卡 + 内容」**：`PiPresetEditorPage` / `PresetEditorPage` 页体从
   平铺 Field 表单 → 凭证卡 `.sgroup mx-0`（`CardField` 堆叠行 + `settingsBareInputClasses`
   裸输入，用户拍板「透明无边框」）+ 卡内 `button.setrow` 值行（provider/api/tier，
   label + `.v` + `.ar`）+ 卡外测试连接/保存/删除组。旧 `Field` 组件（唯一消费方 = 两
   编辑器）随之删除。离去档 `rounded-md` 4 处清零（oauth 提示盒改 caption 文字）。
2. **行几何出血 + 按压**（`.sgroup .setrow`）：`width: calc(100% + 32px)` +
   `margin-inline: -16px` + `padding-inline: 16px`——按 edge-to-edge、内容位置不变。
   **width 必写 calc**（`.setrow` 基类 width:100% 不吸收负 margin，实测行 488 vs 卡 520）。
   按压 = `--active-overlay` 高亮不缩放；hover 只 `(hover: hover) and (pointer: fine)`
   （触屏粘滞）；首/尾行圆角贴卡角（不用 overflow clip——quick-keys 拖拽阴影不能被裁）；
   行间 hairline 迁 `::before`（左 16 右 0）；隔容器分隔 = `.row-sep` 类（添加行 ×2）。
3. **12 处按压类串退役**：`interactive-row active:scale-[0.98] transition-[scale,
   background-color]` 组合全删（CSS 统一接管），覆盖 py-2.5/py-3/删除行/role=button 行
   五种变体。
4. **SettingsChoicePage 手填行**：改 `CardField` + 裸输入（与编辑器同语言）。

## 关键决策（不可丢）

1. **卡内输入 = 裸输入（透明无边框）**：白卡即输入面（iOS 添加账户表单同款）——用户
   2026-12-04 拍板；带边框输入盒只保留在**无 sgroup 容器**的场景（弹窗表单）。
2. **按压 = 高亮不缩放**：iOS 列表行惯例，全 `button/[role=button].setrow` 在 sgroup
   内统一由 CSS 驱动，禁止在 TSX 里再写 `active:scale-*`/`interactive-row`。
3. **出血行盒不裁 overflow**：首尾行各自圆角贴合卡角，卡本身无 overflow:hidden——
   拖拽行阴影等溢出绘制保持可见。
4. **存量点名（下批候选）**：ACP / Codex / Firecrawl 激活段卡内输入 6 处仍是带边框
   `settingsInputClasses`——与裸输入语言不一致，本批按用户点名范围未动，下批统一。
5. 圆角语义档（pill 999 / input 14 / card 20 / segmented 12 / thumb 10）不变；
   设置 push 页 / 全宽保存钮（§6.31）/ 勾选列表（§6.32）不变。

## 进度（已完成）

- 1 个 commit（待建）：编辑器官重构 + CSS 出血 + 探针跟随 + 文档。
- 门禁：format / lint 0/0 / typecheck / 单测 1115 pass（cgroup 2G）/ CSS 落盘闸通过。
- 探针：`probe-settings-pi-dialog` 76（新增白卡/出血/裸输入断言 + 旧 Field 定位改值行）、
  `probe-v2-m7-settings-auth` 78（箭头断言随出血改「贴内容右缘 = 卡右−16」）、
  `probe-control-metrics` 38、`probe-settings-acp-dialog` 10、`probe-settings-boot` 11、
  `probe-mobile-nav-header` 74、`probe-quick-keys-editor` 44。
- e2e：mobile-nav 6 + desktop-side 6 全绿（4G cgroup）。
- 文档：spec §3.6（编辑器结构 + 按压形态）、§7.7（手填行裸输入）、redesign-v2 §6.33。

## 待办

1. 真机验证清单（下）交用户；确认后 push（连同前批共 7 commit）。
2. 下批候选：ACP/Codex/Firecrawl 激活段输入行统一为裸输入（存量盘点已记 §6.33）。

### 真机验证清单

① 预设编辑页（Claude / Pi 各一）：凭证字段在**白卡**里（名称/Base URL/API Key 等在
   同一张圆角卡内），输入无边框、点按行有整行浅灰高亮（贴卡缘、不缩窄）；provider/api/
   tier 是「label + 值 + ›」值行，按压同样整行高亮；保存钮全宽胶囊；删除行独占底部卡；
② 设置 → 外观/语言：点选某行时高亮**铺满整行**（贴卡缘）且**行不变窄**；松手后**不
   留灰底**（勾选 ✓ 仍移动、主题/语言即时生效）；
③ 预设列表「＋ 添加预设」行：与上方列表之间有 hairline（不是通栏线）；
④ 快捷键编辑器（quick-keys）拖拽行：起拖时阴影完整可见（未被圆角裁切）。

## 阻塞 / 风险

- 无阻塞。回退点：CSS 出血规则（`.sgroup .setrow` 三条）+ 编辑器结构（git 历史恢复
  Field 平铺）；不建议回退裸输入（用户拍板形态）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web window = index 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后必跑
  `scripts/ar-verify-css.mjs`；CSS 改后 `touch web/src/main.tsx` 等产物含特征串再验证。
- 探针 `bun scripts/X.mjs`；密码自读不打印；禁截图/vision 验证 UI（DOM 几何/computed）。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By。
- `.sgroup` 出血对**所有** sgroup 行生效（含 ACP/Codex/Firecrawl 段、quick 面板）——
  改 sgroup 内行几何时先想这条。

最后更新：2026-12-04 10:10 / 触发原因：真机反馈批④收口（编辑器白卡 + 按压形态），
探针/e2e 全绿待真机确认。
