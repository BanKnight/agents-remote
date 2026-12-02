# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-02 15:10（**插件域反馈③ 全部收口**：批A 30babbe7、批B a039dd79、
> review 收尾 46dfe211；全门禁 + 两探针 32 断言绿；三条真机清单已交用户待验。）

## 一句话状态

用户真机反馈③（插件页字号无层次、圆角不符苹果规范）拆两批全部落地：批 A 字号/字重/颜色
层次（行主标题 15/600、副行 13、组头 13/400 uppercase、徽章 11.5、chevron ink-3），批 B
圆角按 tokens.json 归族（卡片 16、徽章/按钮/chips pill 999、输入 12、`.kbtns .c` 36h）；
新增两个只读探针共 32 断言全绿。反馈①②已在前两个 commit 完成。

## 本 session 焦点（插件域反馈③）

1. **批 A（30babbe7）**：`v2-primitives.css` 插件段散值收敛 + `mobile-plugins-detail/
   market/home.tsx` 字号档替换；新增 `probe-plugin-type-scale.mjs` 20 断言。
2. **批 B（a039dd79）**：卡片 14/12→16、徽章 9/10→999、chips 15→999、按钮 pill、
   输入 10→12、`.kbtns .c` 34h→36h；新增 `probe-plugin-radii.mjs` 12 断言。
3. **review 修复（46dfe211 已提交）**：`.dsect.plain`（SKILL.md 文件名免 uppercase）、
   `.addsrc` 13.5→15、`.cta/.rm` r22→999、`.spop .newp/.ar` 与 `.klabel` 12→13、
   `.kbtns` 44 命中区（伪元素 ±4 + `.p` min-height）、更新链探针改 role 定位、
   插件域 error 文案 text-caption→text-footnote（17 处）；docs §6.25/§6.26 口径修正。
   早前批内 review 修复：`.psect .r` text-transform:none、`.mrow .c` 新增规则、
   `.mcard .r1` overflow-wrap、颜色断言改页面内解析 CSS 变量等值比对。

## 关键决策（不可丢）

1. **字号档**：行主标题 15/600、副行/元信息 13、组头 13/400 + uppercase、徽章 chip
   11.5、按钮 15/600。toggle 行主标题 15/400（iOS 列表行不加重）；`.mrow .ar` 保留
   ink-3（chevron = tertiaryLabel，不是正文）。
2. **圆角档**（tokens.json radius）：card 16 / menu 14 / input 12 / segmented 10 /
   thumb 8 / pill 999。例外记档：`.obtn` r9、`.dcode` r10（0 消费）、`.awarn` r8、
   `.cb` r5、详情 toggle 行 rounded-lg=12。
3. **探针颜色断言**必须页面内建临时 span 解析 CSS 变量再与 computed color 等值比对；
   写死 rgb 会随主题漂移 = 恒真。
4. **CSS 新鲜度**：改 `v2-primitives.css` 后先 `touch web/src/main.tsx` 触发完整 rebuild
   再跑探针——增量 watch 漏 emit 时 computed 仍是旧值（本轮首发读数 9px/15px 实锤）；
   `ar-verify-css` 只验落盘/content-type，不验新鲜度。
5. **详情页探针导航**用「卡片点入」，直链 `/plugins/skill/<name>` 依赖路由 param 解析。
6. **`.cfg/.scope` 在 MCP 详情**，不在技能详情（批B 探针已按此修正）。

## 进度 / 下一步

- 三个 commit 均已提交（30babbe7 / a039dd79 / 46dfe211），工作区干净。
- design review 报告 P2/P3 全部消化完毕；两探针复跑 20/20 + 12/12 全绿。
- **真机验证清单已交付用户（PWA 双跳两次后）**，等待用户反馈：
  ① 反馈①：有一级导航的页面滚动恢复惯性（WebKit 回退原生滚动，b46a9bd7）；
  ② 反馈②：项目页两个列表整行点击可展开/折叠 + 段标题 13/400 灰；
  ③ 反馈③：插件页行主标题/副行/徽章层次、卡片 16 圆角、徽章与按钮胶囊、组头大写灰。
- 挂账：`probe-m10-feedback-fixes.mjs` 仍因缺 sessions-stream WS mock 被真实会话顶掉
  （基线同败，非本批引入；A 段置顶断言看到真实项目，B 段点击被遮挡）；存量探针退役选择
  器债同前（m8/batch3/m4/batch13/cwd-memory/tree-bugs）。

## 阻塞 / 风险

- 无阻塞。真机观感（15 副行密度、13 组头大写、pill 徽章、16 卡片）待用户确认。

## 易丢的关键上下文

- web 跑 prod preview（ar-dev-web.sh，端口 43012）；api dev 43011。
- 门禁：format/lint/typecheck/test（cgroup 2G）；e2e 4G；改 web 后 `ar-verify-css`；
  tokens 机检 0 违例。
- 探针 `bun scripts/X.mjs`；密码自读不打印；串行跑。
- commit 标准 `git add && git commit`，尾行 Co-Authored-By。
- 基线对照法：`git stash push` → touch main.tsx → 跑探针 → `git stash pop` → 重建。
- 用户三条反馈原文见下（防丢）：「1 有一级导航组件的页面，滚动效果被改了，竟然没有
  惯性效果了 2 项目页的两个列表，标题字体样式不符合苹果设计规范，颜色也不对，然后理应
  是点击整一行都可以切换展开和折叠。3 像2中，这种组件/字体大小没有按层次变化问题，在
  插件那里非常明显，再就是，很多组件的圆角矩形半径很明显也不符合苹果设计的规范。」

最后更新：2026-12-02 15:10 / 触发原因：review 收尾 46dfe211 提交，三条真机清单交付用户。
