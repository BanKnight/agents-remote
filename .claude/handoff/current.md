# 当前状态（current.md — 滚动更新）

> 最后更新：2026-12-09 16:45（**预览 ⋯ 菜单补齐批（第二轮）**全部完成、全门禁 +
> 单测（api 1529 / shared 18 / web 1119，0 fail）+ 探针 15 断言 ALL PASS；改动**待提交**，
> push 待用户点头。上一批 1f8bb8f0 已 push。）

## 一句话状态

预览右上角 ⋯ 菜单从「仅图片下载」补齐为「下载（全部类型）+ 重命名 / 移动到… / 删除」
（与文件树行菜单同能力）；7 处容器各接「跟随新路径 / 退出预览」通道，审查后加固了
分屏死 tab、移动到根语义、invalidate 收窄与推入态 replace。

## 本 session 焦点（预览菜单补齐批，已收口）

1. `mobile-l3.tsx` `useFileManageActions`（prompt-dialog rename/move + confirm delete +
   `renameFile`/`deleteFile`；invalidate 谓词限定文件域三 scope：files / workbench-files /
   file-nav）；`FilePreviewNavMenu` 加 `onRenamed?/onDeleted?`。
2. 7 处容器接线：
   - 桌面中栏 file tab：`removeTabEverywhere` 关旧 + `onOpenFile` 开新；
   - 桌面推入态（FilesPushPreview）：`onOpenFile(..., { replace: true })` / `onBack`；
   - 移动 MobileFileFocus：navigate splat replace / back；
   - 移动面板 file tab：closePanelTab + openPanelFileTab / closePanelTab；
   - 移动 transient：removeTabFromLeaf + navigateWorkbench 新 focusId / closeTransientFocus；
   - 栏内预览 FilesToolTab：setPreviewPath / stack.begin。
3. `removeTabEverywhere` 纯函数（workbench-model）+ 五层 prop 穿透
   （WorkbenchRoute → InstanceArea → WorkspaceTree → GroupShell → GroupHeader）——
   分屏复制同 tab 多 leaf 时单 leaf 移除会留死 tab。
4. 服务端/client「移动到根」语义：client `targetDir !== undefined` 才省略 body；服务端
   空串 = 项目根（resolver）；`project-files.test.ts` 新增用例；跟随路径单源 `res.entry.path`。
5. 探针 `probe-files-download-crumb.mjs`：下载等待改 `waitForRequest` 事件驱动；新增
   第 7 段交互式重命名（⋯ → 重命名 → glisse Dialog 填 file2.ts → 断言 rename 请求 +
   推入预览 URL 跟随新路径）。**ALL PASS 15 断言**。
6. 文档：design_spec §4.5（⋯ 固定菜单：下载全类型 / 管理动作 / 删除恒压轴；tab 文件菜单
   同源）；redesign-v2 §6.45（含审查加固四条 + 验证记录）。

## 关键决策（不可丢）

1. 管理动作只在容器传了对应回调时渲染（未传 = 只有下载/复制类）。
2. 重命名/移动统一走 prompt 对话框（行内输入是文件树列表行语境专属）。
3. 失败静默 = 显式取舍（无 toast 通道；rename 失败文件未动、预览停在旧路径自洽）；
   行内校验留给 prompt 组件补 validate 能力后统一做。
4. 分屏复制死亡 tab：`removeTabEverywhere` 是唯一正确关旧 tab 路径；focus/URL 由随后的
   onOpenFile 在同一同步流程接管（无旧 focusId 渲染窗口）。
5. 探针假挂先疑旧构建 / watch 假死：本轮改完先 `respawn-pane -k -t ar-dev:1` 重启后再跑。

## 进度

- 已完成（工作区未提交）：上列文件全部 + `.claude/handoff/current.md`。
- 验证（本轮最终）：
  - typecheck 三包 ✓；format:check 602 files ✓；lint 0 warning 0 error。
  - 单测 api **1529** / shared 18 / web **1119** 全 0 fail（2G cgroup）。
  - `ar-verify-css` ✓（214010 bytes，text/css）；`ar-verify-tokens` 0 违例。
  - 探针 `probe-files-download-crumb` **ALL PASS 15**（骨架 20px×2 / crumb 0.139 /
    文件行菜单下载命中 raw / 目录行无下载 / 预览 ⋯ 四项 / 预览下载 / rename 请求语义 /
    URL 跟到 file2.ts）。

## 待办

1. **本批提交**（`git add` 指定路径：api/src/project-files.ts、api/src/project-files.test.ts、
   web/src/api/client.ts、file-preview-panel.tsx、instance-area.tsx、mobile-l3.tsx、
   mobile-workbench.tsx、workbench-tab-plugin.tsx、WorkbenchRoute.tsx、workbench-model.ts、
   scripts/probe-files-download-crumb.mjs、docs/design/design_spec.md、
   docs/design/redesign-v2.md、.claude/handoff/current.md；**排除**未跟踪
   `.claude/skills/gen-ui/`；尾行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`）
   ——**需用户点头**。
2. push 本批需用户再次点头。
3. 真机验收（清单见下）。
4. 已知遗留（记录不阻断）：`contextMenuAlign` 零消费；`DetailBackBar` 桌面 44 热区；
   twMerge rounded 组未含 `"tile"`；`probe-m10-feedback-fixes` 12 条过期基线；宽窄屏
   「坏的那种不同」待真机复核。

### 真机验收清单（预览菜单补齐批）

① 移动端文件预览右上角 ⋯：含 下载 / 重命名 / 移动到… / 删除（红色压轴）。
② 重命名后预览**跟着切到新文件名**（不报 404、不退出）；移动后同。
③ 删除后预览退出回到列表/上一屏；文件树相应行消失。
④ 「移动到…」输入空 = 移到项目根；输入子目录 = 移入该目录（尾斜杠不影响）。
⑤ 桌面中栏 file tab ⋯ 重命名：旧 tab 消失、新 tab 打开；**分屏复制过同一文件时两处 tab
   都不残留**。
⑥ 推入态重命名后返回键不回旧路径（replace，无 404 历史）。

## 易丢的关键上下文

- web 跑 prod preview（`scripts/ar-dev-web.sh`，43012）；api dev 43011；tmux `ar-dev`
  （web = window 1）；重启 = `respawn-pane -k -t ar-dev:1 'scripts/ar-dev-web.sh'`。
- 改 web 包内文件后必跑 `node scripts/ar-verify-css.mjs` + `bun scripts/ar-verify-tokens.mjs`。
- 门禁 test 用 cgroup 2G、e2e 4G；探针 `bun scripts/X.mjs`；禁截图/vision（DOM 几何）。
- **mock 完备性**：mock `/api/overview` 必须同时 mock `/api/sessions/stream` WS（同源帧）。
- 探针定位：getByRole/aria-label；glisse Dialog 用 `dialog.lg-dialog[open]`，关闭只移除
  `open` 属性（frontend-notes §45）；Radix 菜单退场期吞 Escape（§49）。
- 提交纪律：`git add <paths> && git commit`；不含未跟踪 `.claude/skills/gen-ui/`。

最后更新：2026-12-09 16:45 / 触发原因：预览 ⋯ 菜单补齐批收口（含审查加固 +
探针第 7 段 rename 跟随）——全门禁绿，等用户点头提交。
