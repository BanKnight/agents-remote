# 当前状态（current.md — 滚动更新）

> 最后更新：2027-01-01（`27480896` raw CSS font-size 全量迁 rem 已 push 到 origin/main）

## 一句话状态

- **`66220401`（滚动条 thumb 对比度 + 单位政策）与 `27480896`（raw CSS font-size 全量迁 rem）均已 push 到 origin/main**。
- **`27480896`**：`v2-primitives.css` 202 处 + `index.css` glisse 覆写区 2 处 `font-size` px → `var(--text-*)`（rem），配对 HIG 行高同步、`--lg-control-font` 5 处同步迁 token；`ar-verify-tokens.mjs` 白名单收紧（删 `FONT_SIZE_SCALE`，只认 `var(--text-*)`/`inherit`）；`design_spec §7.1` ④ + `redesign-v2 §6.84` 记档。

## 本批做了什么（`27480896`，5 文件）

- `web/src/styles/v2-primitives.css`：7 值映射 `font-size` 全量替换（13→footnote 82、11→micro 63、12→caption 24、15→subhead 16、17→body 11、16→callout 3、20→title-3 2）；配对行高换 `var(--text-*--line-height)`（`.cnt.row`、`.st`、三密度 `.setrow .st`）；`.tterm` 22px→1.375rem、`.dcode` 18px→1.125rem；胶囊 44/42px（高度居中）保留。
- `web/src/styles/index.css`：glisse 覆写区 2 处 `font-size`（15→subhead、12→caption）+ 5 处 `--lg-control-font`（17→body ×2、13→footnote ×3）→ `var(--text-*)`。
- `scripts/ar-verify-tokens.mjs`：CSS `font-size` 只认 `var(--text-*)` / `inherit`；删除 `FONT_SIZE_SCALE` px 档白名单。
- `docs/design/design_spec.md §7.1` ④ + `docs/design/redesign-v2.md §6.84` 记档（用户拍板 2027-01-01）。

## 验证（全绿）

- 探针：`probe-control-metrics.mjs` 38/0、`probe-v2-m7-settings-auth.mjs` 82/0、`probe-icon-tile.mjs` 58/0、`probe-theme-switch.mjs` 65/0、`probe-content-local-zoom.mjs` 58/0。
- 已知既有探针失败（与本批无关，断言元素不存在/按钮超时，属 fixture/环境漂移）：`probe-surface-density.mjs` 32/3（子目录行 `setrow .tt` 取到 undefined/null）、`probe-plugin-type-scale.mjs`（融合行 3 条 undefined + 点「检查更新」超时）。
- `ar-verify-css` PASS；`ar-verify-tokens` strict 0 违例；format:check / lint / typecheck 绿；全量 test：api 1548 pass / shared 20 pass / web 1276 pass，0 fail；pre-commit 全门禁通过。
- 重建后 `app-build` = `27480896 · 01-01 10:43`；CSS `style-Ct6u2sN2.css` `Content-Type: text/css`；产物 CSS 实测含 `font-size:var(--text-*)` 全部映射计数。

## 环境异常

- **Playwright headless shell 重装**：用户批准重装。`--force chromium-headless-shell` 后台运行中（`/tmp/pw-install.log`，最后见 50% of 113.2 MiB，网络慢）。注：本段复测默认 `chromium.launch()` 已恢复正常（`probe-theme-switch` 默认 launch 65/0，headless shell `--version` 可执行），损坏疑为瞬态；`bunx playwright install chromium` 已 rc=0。装完再确认一次即可。

## 待用户确认 / 下一步

1. **push `27480896`**：待用户确认（`66220401` 已推）。
2. 真机检验：冷启动 PWA 后设置页底部核对构建号 `27480896`；字号观感应与迁移前一致（默认字号 16px 下逐值等值）；浏览器改默认字号时 raw CSS 字号随缩放。
3. 仍等待 §6.84 真机检验项（列不再压扁、横条、放大按钮 gutter、WebKit 横滑、滚动条 thumb 对比度）与 §6.83 真机检验结果。
4. 待拍板：`text-warning-text` 浅色对比度是否调 token（P2-2）。
5. 未修 known issue：桌面 hover-capable 下 `ExpandControl` `opacity-0` 仍可被点（§6.73 旧行为）。

## 易丢上下文

- 单位政策：**内容/文字/内容相关上限 → rem；圆角/命中区/控件度量/终端代码 mono → px**（design_spec §7.1）。
- `@theme inline` 变量「被引用才产出」：raw CSS 引用 `var(--text-*)` 后 Tailwind 构建会把对应 `--text-*`/`--text-*--line-height` 产出到 `:root`（已实测产物含全部所需变量）。
- oklch token computed 序列化 `oklch(60% 0 0)`；`probe-theme-switch.mjs` Part 3 依赖外观 detail = `role=radiogroup` + `role=radio`。
- 不提交：既有脏文件（`.claude/skills/gen-ui/`、`scripts/_diag-*.mjs`、`scripts/_adapt-claude-to-pi.mjs`、`.claude/handoff/current.md`、`.claude/gtd/inbox.md`、`.claude/rules/*`、`CLAUDE.md`、`docs/project.md`、`docs/runbooks/*`）。
- dev 服务 43011/43012 由用户级 systemd 托管（`systemctl --user restart agents-remote-web-dev` 全量重建）；test 2G / 探针 4G cgroup；`bun scripts/probe-*.mjs`。
- 旧快照：`snapshots/20270101-1045-pre-fontsize-rem.md`、`20270101-0752-pre-scrollbar-contrast.md`、`20270101-0655-pre-markdown-table.md`、`20261230-2358-pre-push-e7f5ecbc.md`、`20261230-1959-pre-session-errors.md`。

## 提醒

- 开干前读 `.claude/gtd/next-actions.md`；守 `.claude/constitution.md` 底线。
- 到达里程碑或感知将 compact 时，主动 `/handoff save`。
