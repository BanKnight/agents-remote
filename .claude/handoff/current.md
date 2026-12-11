# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-11 08:54（UI Review 首轮实审完成：a2533c14 报告 P0/P1 零、P2 三条；
> ui-review skill 第一轮迭代沉淀落盘；**待用户批准提交 skill + CLAUDE.md**）

## 一句话状态

`a2533c14`（文件地址栏内距 + 源卡双行档 + 技能复合身份/市场详情 + 详情双端重做）已提交推送并
完成 UI Review 首轮实审（报告已交，P0/P1 零、P2 三条、真机移交三项）；审查过程暴露的 3 处
skill 缺口已迭代写回 `.claude/skills/ui-review/SKILL.md`（未提交）。

## 本 session 焦点

1. **ui-review skill 创建与来源校验**（已完成）：用户要求把多轮 UI 优化沉淀成 UI Review 技能；
   质疑提炼来源后补做三重校验——git 549 提交 + 16 哈希实锚、1.6GB 转录 906 条用户原话提取
   比对，4 个遗漏补进（防回潮断言、多入口同形态、布局解释、按钮限宽）。
2. **UI Review 首轮实审**（已完成）：`/ui-review a2533c14` 十维度过完，报告已交。
3. **skill 迭代第一轮**（已完成）：3 处沉淀——「标尺冲突裁决」节（原型 vs spec §7 冲突时 spec
   胜；沿用全仓惯例不单点判罚记全仓收口项）+ C 维度断点项（`sm:` 语义依赖
   `--breakpoint-sm:1024px` 覆写）。

## 关键决策（不可丢）

1. **skill 迭代机制**（用户拍板）：「之后我们就用迭代的方式来沉淀以及优化这个技能」——每轮
   实审后把暴露的缺口写回 SKILL.md，skill 是活文档。
2. **标尺冲突裁决**（本轮新沉淀）：原型 HTML 显式值与 spec §7 已重建体系（字阶 §7.1 / 圆角
   §7.8 / 密度 §7.9 / 度量 §7.7）冲突时 **spec §7 胜**（原型是 2026-12-02 前示意值，§9 已
   备案）；沿用全仓既有惯例 vs spec 新倾向 → 不单点判罚，记 P2 全仓收口项。
3. **previewMarketSkill**：skills.sh 无详情端点，正文唯一来源 = 源仓库 SKILL.md（GitHub
   trees 定位 → raw 直连）；候选 `<...>/<skillId>/SKILL.md` 取路径段最少；512KB 上限；
   sanitize 后拼接防路径逃逸。
4. **源卡双行档**：新增副行类（`.d`/`.url`）必须同步加进 grouped 双行 `:has()` 选择器——
   漏了静默退化单行 44。

## 进度

### 已完成

- 四项 UI 优化批 → `a2533c14` 提交推送。
- `api/src/skill-update.test.ts`：setGithub mock 扩 raw 分支 + previewMarketSkill 8 用例。
- 机器负载清理（只清本项目残留；22router 高负载未动）。
- ui-review skill 创建 + 三重来源校验 + 首轮实审迭代（`.claude/skills/ui-review/SKILL.md`）。
- CLAUDE.md skills 索引行加 `/ui-review`。

### 待办

1. **提交待用户批准**：`.claude/skills/ui-review/SKILL.md`（新）+ `CLAUDE.md`（索引行），
   attribution `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`；不含未跟踪
   `.claude/skills/gen-ui/`。
2. **P2 待办**（本轮审查产出，非阻塞）：
   - desc 行高真机观感（13/16 偏密 → 改 text-footnote 13/18）；
   - error 段落 `rounded-lg` 全仓收口（语义类统一，单独批次）；
   - `ar-verify-tokens` 从 report-only 收紧为硬闸。
3. **真机移交**（a2533c14）：市场详情真实 GitHub 拉取渲染；desc 行高观感；深色态新卡。

## 阻塞 / 风险

- 无阻塞。模型已切 opus[1m]，新 attribution = Opus 5.5（handoff 里旧条目写 Sonnet 5.5 的
  已作废）。

## 易丢的关键上下文

- 常驻：web prod preview 43012（`scripts/ar-dev-web.sh`）、api dev 43011，tmux `ar-dev`。
- 探针用 `bun scripts/X.mjs`；禁截图/vision（DOM 几何硬数据）；门禁 test 2G / e2e 4G cgroup。
- 提交纪律：`git add <paths> && git commit`；禁 `--git-dir` / `git commit <paths>`。
- 改 web 包内文件后跑 `ar-verify-css` + `ar-verify-tokens`；build-watch 漏 emit 时
  `touch web/src/main.tsx`。
- ui-review skill 用法：`/ui-review`（审未提交 diff）或 `/ui-review <范围>`；委托
  design-reviewer 时把相关维度附进 prompt。
- 转录提取的用户原话临时文件 `/tmp/ar-ui-user-msgs.txt`（906 条）——skill 来源校验材料，
  会话结束可清理。

最后更新：2026-12-11 08:54 / 触发原因：UI Review 首轮实审完成 + skill 第一轮迭代落盘。

## 提醒
- 开干前读 .claude/gtd/next-actions.md；守 .claude/constitution.md 底线。
- 到达里程碑或感知将 compact 时，主动 /handoff save。
