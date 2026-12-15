#!/usr/bin/env node
/**
 * 图标管线（v1.4 spec §10.3 / v1.5 spec §7.4）：从 @phosphor-icons/core 白名单生成
 * web/src/assets/icons.ts（注册表 + 静态水合器）。生成物进 git，运行时零图标包依赖、
 * bundle 只含白名单图标。
 *
 * 2026-12-03 换代：单族双字重 Phosphor（viewBox 0 0 256 256）。身份位（导航 / tab /
 * 会话类型 / 文件树行首 / 设置行）用 fill，控件位（工具按钮 / 菜单项 / composer /
 * 终端 aux / 折叠）用 regular——判据是「表达什么」不是「多大」（design_spec §7.4）。
 * 两个字重都是填充路径：生成 svg 一律 `fill="currentColor"`、无 stroke。
 *
 * 用法：bun scripts/build-icons.mjs
 * 新增图标：把 `{ name, weight }`（phosphor 名 kebab-case，无 -fill 后缀）加入 ICONS 后重跑；
 * 升级 @phosphor-icons/core 后同步 PHOSPHOR_VERSION（走 /check-deps，发布 ≥7 天）。
 *
 * 同脚本第二段：Provider 品牌件白名单 → web/src/assets/brand-icons.ts（2026-11-02 起
 * 品牌件单源，替代手绘 BRAND_SVG；源 @lobehub/icons-static-svg devDep，消费端
 * <ProviderIcon>）。同哲学：生成物进 git、运行时零依赖、bundle 只含白名单件。
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const PHOSPHOR_VERSION = "2.1.1"; // 与根 package.json 一致
// bun workspace hoist 不确定（lobehub 落在 web/node_modules 的先例）——双位置探测。
const PHOSPHOR_DIR = ["../node_modules", "../web/node_modules"]
  .map((base) => new URL(`${base}/@phosphor-icons/core/assets`, import.meta.url))
  .find((url) => existsSync(url.pathname));
if (!PHOSPHOR_DIR) {
  console.error("build-icons: 找不到 @phosphor-icons/core（根与 web/node_modules 均无）");
  process.exit(1);
}
const OUT_FILE = new URL("../web/src/assets/icons.ts", import.meta.url);

/** 消费白名单：`{ name, weight }`——name = phosphor 名（kebab-case，无 -fill 后缀），
 *  weight = "regular"（控件位）| "fill"（身份位）。注释 = 引入批次与消费点。
 *  同一 name 两个字重都登记时，注册表 key 分别为 name 与 name-fill（对齐 phosphor 文件名）。 */
const ICONS = [
  // ── 身份位（fill）──
  { name: "folder", weight: "fill" }, // ShellIcon project（项目行 / 底部 nav / 侧栏 nav）
  { name: "file", weight: "fill" }, // ShellIcon file / files-nav（文件树行首 / tab 标识）
  { name: "git-branch", weight: "fill" }, // ShellIcon git-nav（git 标签 / 导航）
  { name: "git-commit", weight: "fill" }, // ShellIcon git-commit（Git 面板「提交…」动作行）
  { name: "squares-four", weight: "fill" }, // ShellIcon pages-nav（页面插件 tab，2x2 方格）
  { name: "puzzle-piece", weight: "fill" }, // ShellIcon puzzlepiece（插件 nav）
  { name: "chat-circle-dots", weight: "fill" }, // ShellIcon chat（chat 面板 tab 标识）
  { name: "book-open", weight: "fill" }, // ShellIcon book（wiki tab 标识）
  { name: "gear", weight: "fill" }, // 桌面侧栏 nav「设置」
  { name: "gear", weight: "regular" }, // 设置齿轮按钮（工具栏 / 项目页头）
  // 设置 / 插件行图标方块（design_spec §7.10：身份位 fill，白色字形浮于彩色底）
  { name: "palette", weight: "fill" }, // 外观
  { name: "translate", weight: "fill" }, // 语言
  { name: "bug", weight: "fill" }, // 诊断日志
  { name: "key", weight: "fill" }, // Firecrawl 密钥
  { name: "plugs", weight: "fill" }, // ACP（无自有品牌件）
  { name: "arrow-clockwise", weight: "fill" }, // 自动重试上限 / 插件更新
  { name: "timer", weight: "fill" }, // 重试延时
  { name: "chat-text", weight: "fill" }, // 重试消息
  { name: "hard-drives", weight: "fill" }, // 服务器地址（phosphor server 无 fill 变体，用机架组）
  { name: "device-mobile", weight: "fill" }, // PWA
  { name: "bell", weight: "fill" }, // 通知
  { name: "sparkle", weight: "fill" }, // 插件行「技能」
  { name: "storefront", weight: "fill" }, // 插件市场行
  { name: "link", weight: "fill" }, // 插件来源行
  { name: "folder", weight: "regular" }, // 与 fill 同族（无 fill 消费点，登记以保映射闭合）
  { name: "sparkle", weight: "regular" }, // ShellIcon sparkles（模型标识）+ 附件/工具图标
  { name: "magnifying-glass", weight: "regular" }, // ShellIcon magnifyingglass + 搜索钮
  { name: "magnifying-glass-minus", weight: "regular" }, // ShellIcon zoom-out（pages 预览工具条）
  { name: "magnifying-glass-plus", weight: "regular" }, // ShellIcon zoom-in（pages 预览工具条）
  { name: "sidebar-simple", weight: "regular" }, // ShellIcon split / panel-right（分屏 / 侧栏面板钮）
  { name: "columns", weight: "regular" }, // ShellIcon split（分屏，两栏）
  // ── 身份位之外沿用 regular（控件位）──
  { name: "archive", weight: "regular" }, // ShellIcon archive（菜单项「归档」）
  { name: "arrows-in", weight: "regular" }, // ShellIcon restore（还原，与 maximize 配对）
  { name: "arrows-in-line-vertical", weight: "regular" }, // 终端「收回输入」（与 expand 配对）
  { name: "arrows-out", weight: "regular" }, // ShellIcon maximize（最大化，双角向外）
  { name: "arrows-out-line-vertical", weight: "regular" }, // 终端「展开输入」
  { name: "arrow-clockwise", weight: "regular" }, // ShellIcon refresh / rotate（刷新 / 重开）
  { name: "arrow-u-up-left", weight: "regular" }, // 文件编辑 .aux「撤销」
  { name: "arrow-u-up-right", weight: "regular" }, // 文件编辑 .aux「重做」
  { name: "arrow-up", weight: "regular" }, // composer 发送键
  { name: "brain", weight: "regular" }, // 推理深度图标
  { name: "bug", weight: "regular" }, // DiagFab 诊断悬浮球
  { name: "camera", weight: "regular" }, // composer 附件菜单「相机」（仅触屏项）
  { name: "caret-double-left", weight: "regular" }, // 左栏折叠钮（面板+左指箭头）
  { name: "caret-double-right", weight: "regular" }, // 右栏折叠钮（面板+右指箭头）
  { name: "caret-down", weight: "regular" }, // ShellIcon chevron-down（实例切换锚）
  { name: "caret-left", weight: "regular" }, // 左栏唤出 / 推入态返回
  { name: "caret-right", weight: "regular" }, // 右栏唤出 / 段标题折叠（展开时 rotate-90）
  { name: "check", weight: "regular" },
  { name: "clock", weight: "regular" },
  { name: "clock-counter-clockwise", weight: "regular" }, // 会话历史（⋯ 菜单导航行 / ShellIcon）
  { name: "clock-counter-clockwise", weight: "fill" }, // Git 面板操作行 IconTile（历史）
  { name: "copy", weight: "regular" }, // pages 根行「复制链接」
  { name: "dots-six-vertical", weight: "regular" }, // 键位编辑面板行拖拽手柄
  { name: "dots-three", weight: "regular" }, // ShellIcon ellipsis（行菜单）
  { name: "download-simple", weight: "regular" },
  { name: "eye", weight: "regular" },
  { name: "export", weight: "regular" }, // ShellIcon share（pages 预览 ⋯ 菜单「分享」，iOS 分享字形）
  { name: "file-text", weight: "regular" }, // 插件菜单「查看详情」
  { name: "folder-plus", weight: "regular" },
  { name: "image", weight: "regular" }, // composer 附件菜单「图片」
  { name: "info", weight: "regular" },
  { name: "minus", weight: "regular" },
  { name: "paperclip", weight: "regular" }, // composer 附件菜单「文件」
  { name: "pause", weight: "regular" }, // 插件菜单「停用」
  { name: "pencil-simple", weight: "regular" }, // ShellIcon edit（重命名 / 编辑）
  { name: "play", weight: "regular" }, // 插件菜单「启用」
  { name: "plus", weight: "regular" },
  { name: "plus-circle", weight: "fill" }, // 实例切换菜单钉底动作格（iOS activity action row = fill symbols；plus-fill 实为圆角方块挖空加号，与圆形 clock 失衡）
  { name: "push-pin", weight: "regular" }, // ShellIcon pin（固定）
  { name: "selection", weight: "regular" }, // ShellIcon text.select（气泡菜单「选取文字」）
  { name: "shapes", weight: "regular" }, // 画布卡（几何形状组）
  { name: "shield-check", weight: "regular" }, // 权限模式图标
  { name: "shopping-bag", weight: "regular" }, // 市场安装 chip
  { name: "terminal-window", weight: "regular" }, // ShellIcon terminal
  { name: "terminal-window", weight: "fill" }, // 项目页活动行终端图标（身份位 fill）
  { name: "trash", weight: "regular" },
  { name: "upload-simple", weight: "regular" },
  { name: "warning", weight: "regular" }, // ShellIcon warning-triangle
  { name: "x", weight: "regular" }, // ShellIcon close
];

const entries = [];
for (const { name, weight } of ICONS) {
  const file = weight === "fill" ? `${name}-fill.svg` : `${name}.svg`;
  const raw = await readFile(join(PHOSPHOR_DIR.pathname, weight, file), "utf8");
  const open = raw.match(/<svg[^>]*>/);
  const viewBox = open?.[0].match(/viewBox="([^"]+)"/)?.[1];
  const inner = raw.match(/<svg[^>]*>([\s\S]*?)<\/svg>/)?.[1];
  if (!viewBox || !inner) {
    console.error(`build-icons: 无法解析 ${weight}/${file}（viewBox 或 inner 缺失）`);
    process.exit(1);
  }
  // 压缩：每元素一行 → 单行，自闭合标签去空格（<path d="..." /> → <path d="..."/>）
  const body = inner
    .trim()
    .split("\n")
    .map((line) => line.trim().replace(/\s+\/>$/, "/>"))
    .join("");
  const key = weight === "fill" ? `${name}-fill` : name;
  if (entries.some((e) => e.key === key)) {
    console.error(`build-icons: 白名单重复 ${key}`);
    process.exit(1);
  }
  // 两个字重都是填充路径：fill="currentColor" 由消费端 svg 承载（body 内无 stroke）。
  entries.push({ key, viewBox, body });
}

/** 序列化字符串：与 oxfmt 输出风格一致（最少转义——body 含双引号时用单引号包裹）——
 *  使生成物直接过 format:check，免去事后 format 覆盖（否则每次重跑生成器都破门禁）。 */
const quote = (s) => (s.includes('"') && !s.includes("'") ? `'${s}'` : JSON.stringify(s));
/** 对象 key：合法标识符去引号（oxfmt quoteProps: as-needed），否则加双引号。 */
const keyOf = (name) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name));

const typeUnion = entries.map((e) => `  | ${JSON.stringify(e.key)}`).join("\n");
const registry = entries
  .map(
    (e) =>
      `  ${keyOf(e.key)}: {\n    viewBox: ${quote(e.viewBox)},\n    body: ${quote(e.body)},\n  },`,
  )
  .join("\n");

const out = `/* 由 scripts/build-icons.mjs 生成 — 勿手改（改脚本内 ICONS 白名单后重跑生成）。
 * 图标源 @phosphor-icons/core@${PHOSPHOR_VERSION}（MIT，https://phosphoricons.com）。
 * 单族双字重：fill（身份位）/ regular（控件位），均为填充路径；React 消费用
 * <PhosphorIcon>（components/shell/phosphor-icon.tsx）与 <ShellIcon>（SF 名契约）；
 * data-icon 水合器仅供非 React 静态 DOM 场景（spec §7.4 图标系统）。
 */

export const PHOSPHOR_VERSION = "${PHOSPHOR_VERSION}" as const;

export type PhosphorIconName =
${typeUnion};

/** 256 网格填充路径（Phosphor 规格）；body 为 svg inner 内容，消费端给 fill="currentColor"。 */
export const PHOSPHOR_ICONS = {
${registry}
} as const satisfies Record<PhosphorIconName, { viewBox: string; body: string }>;

/** 静态 DOM 水合：把 root 内 <i data-icon="<name>"></i> 占位填充为图标 svg（已填充跳过）。 */
export function hydrateIcons(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-icon]")) {
    const name = el.dataset.icon as PhosphorIconName;
    const icon = PHOSPHOR_ICONS[name];
    if (!icon || el.firstElementChild) continue;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", icon.viewBox);
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = icon.body;
    el.replaceChildren(svg);
  }
}
`;

await writeFile(OUT_FILE, out, "utf8");
console.log(
  `build-icons: 生成 ${OUT_FILE.pathname}（${entries.length} 图标：${entries.map((e) => e.key).join(", ")}）`,
);

// ── Provider 品牌件白名单（2026-11-02，用户拍板彩色 + 全面接入）──
const LOBE_ICONS_VERSION = "1.101.0"; // 与 web/package.json 一致
// bun workspace hoist 不确定（本机落在 web/node_modules）——双位置探测。
const BRAND_ICONS_DIR = ["../node_modules", "../web/node_modules"]
  .map((base) => new URL(`${base}/@lobehub/icons-static-svg/icons`, import.meta.url))
  .find((url) => existsSync(url.pathname));
if (!BRAND_ICONS_DIR) {
  console.error("build-icons: 找不到 @lobehub/icons-static-svg（根与 web/node_modules 均无）");
  process.exit(1);
}
const BRAND_OUT_FILE = new URL("../web/src/assets/brand-icons.ts", import.meta.url);
/** provider → 品牌件：file = @lobehub/icons-static-svg icons/ 下文件名（去 .svg）。
 *  claude/codex 用彩色变体（品牌 fill 在 path 上）；omp 用 pi 单色（fill=currentColor
 *  在 svg 开标签上，提取进 attrs，消费端染 warning——lobe 无 omp 专属件，π 贴 Oh My Pi）。 */
const BRAND_ICONS = [
  { name: "claude", file: "claude-color" }, // Claude 主品牌星芒彩色
  { name: "codex", file: "codex-color" }, // Codex CLI 渐变前景彩色（自带白底方块）
  { name: "omp", file: "pi" }, // π 单色件（消费端 ProviderIcon 染色）
];

// ── 第二段：Provider 品牌件（@lobehub/icons-static-svg → web/src/assets/brand-icons.ts）──
// svg 开标签上需保留的呈现属性 → 转 inline style（消费端注入 style 属性）。为什么 inline：
// 容器层 `.dicon svg` / `.tile svg` / `.tticn svg` / `.tb svg` 等规则可能按字号/描边定制——
// CSS 规则胜 presentation attribute，会把单色件的
// fill="currentColor" 抹成 none、给彩色 path 继承描边；inline style 永胜 CSS 规则，
// 品牌件在任何容器免疫。height/width/style/xmlns 不搬（消费端重建 svg 标签定尺寸）。
const KEEP_ATTRS = [
  "fill",
  "fill-rule",
  "clip-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
];

const brandEntries = [];
for (const { name, file } of BRAND_ICONS) {
  const raw = await readFile(join(BRAND_ICONS_DIR.pathname, `${file}.svg`), "utf8");
  const openTag = raw.match(/<svg([^>]*)>/)?.[1] ?? "";
  const viewBox = openTag.match(/viewBox="([^"]+)"/)?.[1];
  const inner = raw.match(/<svg[^>]*>([\s\S]*?)<\/svg>/)?.[1];
  if (!viewBox || !inner) {
    console.error(`build-icons: 无法解析品牌件 ${file}.svg（viewBox 或 inner 缺失）`);
    process.exit(1);
  }
  const style = KEEP_ATTRS.map((a) => {
    const m = openTag.match(new RegExp(`\\s${a}="([^"]*)"`));
    return m ? `${a}:${m[1]}` : "";
  })
    .filter(Boolean)
    .join(";");
  const body = inner
    .trim()
    .split("\n")
    .map((line) => line.trim().replace(/\s+\/>$/, "/>"))
    .join("");
  brandEntries.push({ name, viewBox, style, body });
}

// 单行 union：oxfmt 会把多行 `| "a"\n| "b"` 折成单行——生成器直出格式化后形状，重跑与
// 提交物字节一致（否则「改白名单→重跑」必破 pre-commit 的 format:check）。
const brandTypeUnion = brandEntries.map((e) => JSON.stringify(e.name)).join(" | ");
const brandRegistry = brandEntries
  .map(
    (e) =>
      `  ${keyOf(e.name)}: {\n    viewBox: ${quote(e.viewBox)},\n    style: ${quote(e.style)},\n    body: ${quote(e.body)},\n  },`,
  )
  .join("\n");

const brandOut = `/* 由 scripts/build-icons.mjs 生成 — 勿手改（改脚本内 BRAND_ICONS 白名单后重跑生成）。
 * 品牌件源 @lobehub/icons-static-svg@${LOBE_ICONS_VERSION}（MIT，https://github.com/lobehub/lobe-icons）。
 * React 消费用 <ProviderIcon>（components/shell/icons/provider-icon.tsx）——provider →
 * 品牌件映射单源。style = svg 开标签呈现属性转 inline style（压过容器层 X svg 规则，
 * 见脚本第二段注释）；彩色件 fill 在 body path 上；单色件 fill:currentColor 由消费端染色。
 */

export const LOBE_ICONS_VERSION = "${LOBE_ICONS_VERSION}" as const;

export type ProviderIconName = ${brandTypeUnion};

/** 品牌 svg 数据：style = 开标签呈现属性的 inline style 串；body = inner 内容。 */
export const BRAND_ICONS_SVG = {
${brandRegistry}
} as const satisfies Record<ProviderIconName, { viewBox: string; style: string; body: string }>;
`;

await writeFile(BRAND_OUT_FILE, brandOut, "utf8");
console.log(
  `build-icons: 生成 ${BRAND_OUT_FILE.pathname}（${brandEntries.length} 品牌件：${brandEntries.map((e) => e.name).join(", ")}）`,
);
