import { PHOSPHOR_ICONS, type PhosphorIconName } from "../../../assets/icons";

export type PhosphorWeight = "regular" | "fill";

/**
 * 手绘 SF 名 → Phosphor 名映射（2026-12-03 真机反馈⑤「图标样式要和苹果一致」：单族双字重
 * Phosphor，viewBox 0 0 256 256，两者都是填充路径）。调用点保持 SF 名契约零改动。
 *
 * 字重判据是「表达什么」不是「多大」（design_spec §7.4）：
 * - `fill`（身份位）：表示「这是什么」——底部 tab / 侧栏 nav / 会话类型 tab 标 / 文件树行首 /
 *   设置行。Apple 在这类位置用实心 symbols。
 * - `regular`（控件位）：表示「按它会怎样」——工具按钮 / 菜单项 / composer / 终端 aux / 折叠。
 *
 * 同一 name 在两种语境都出现时（settings），调用点传 `weight` 覆写默认。
 */
export const TO_PHOSPHOR = {
  archive: { name: "archive", weight: "regular" }, // 菜单项「归档」
  "arrow-up": { name: "arrow-up", weight: "regular" }, // 推送主按钮
  bag: { name: "shopping-bag", weight: "regular" }, // 市场安装 chip
  book: { name: "book-open", weight: "fill" }, // wiki tab 标识
  bug: { name: "bug", weight: "regular" }, // 诊断（设置行 weight 覆写 fill）
  chat: { name: "chat-circle-dots", weight: "fill" }, // chat tab 标识
  canvas: { name: "shapes", weight: "regular" }, // 画布卡（几何形状组）
  check: { name: "check", weight: "regular" },
  "chevron-left": { name: "caret-left", weight: "regular" }, // 左栏唤出 / 推入态返回
  // 项目页段标题折叠钮（展开时 rotate-90 = 向下）
  "chevron-right": { name: "caret-right", weight: "regular" },
  "chevron-down": { name: "caret-down", weight: "regular" }, // 移动 header 实例切换锚
  clock: { name: "clock", weight: "regular" },
  close: { name: "x", weight: "regular" },
  "doc-text": { name: "file-text", weight: "regular" }, // 插件菜单「查看详情」
  "doc.on.doc": { name: "copy", weight: "regular" }, // pages 根行「复制链接」
  download: { name: "download-simple", weight: "regular" },
  edit: { name: "pencil-simple", weight: "regular" },
  ellipsis: { name: "dots-three", weight: "regular" }, // 行菜单
  expand: { name: "arrows-out-line-vertical", weight: "regular" }, // 终端「展开输入」
  eye: { name: "eye", weight: "regular" },
  file: { name: "file", weight: "fill" },
  "files-nav": { name: "file", weight: "fill" }, // 与 file 同族（文件树行首 / tab 标识）
  "folder-plus": { name: "folder-plus", weight: "regular" },
  "git-nav": { name: "git-branch", weight: "fill" },
  "git-commit": { name: "git-commit", weight: "fill" }, // Git 面板「提交…」动作行
  // SF clock.arrow.circlepath（⋯ 菜单「会话历史」导航行）
  "clock.arrow.circlepath": { name: "clock-counter-clockwise", weight: "regular" },
  info: { name: "info", weight: "regular" },
  magnifyingglass: { name: "magnifying-glass", weight: "regular" },
  maximize: { name: "arrows-out", weight: "regular" },
  minus: { name: "minus", weight: "regular" },
  "pages-nav": { name: "squares-four", weight: "fill" }, // 页面插件 tab
  pause: { name: "pause", weight: "regular" }, // 插件菜单「停用」
  pin: { name: "push-pin", weight: "regular" },
  play: { name: "play", weight: "regular" }, // 插件菜单「启用」
  plus: { name: "plus", weight: "regular" },
  project: { name: "folder", weight: "fill" },
  puzzlepiece: { name: "puzzle-piece", weight: "fill" }, // 插件 nav
  refresh: { name: "arrow-clockwise", weight: "regular" },
  "arrow-clockwise": { name: "arrow-clockwise", weight: "regular" }, // 设置行 weight 覆写 fill
  restore: { name: "arrows-in", weight: "regular" }, // 与 maximize 配对
  rotate: { name: "arrow-clockwise", weight: "regular" }, // 重开
  // 侧栏 nav 用 fill（weight 覆写），工具栏齿轮按钮保持 regular
  settings: { name: "gear", weight: "regular" },
  share: { name: "export", weight: "regular" }, // pages 预览 ⋯ 菜单「分享」（iOS 分享字形）
  shrink: { name: "arrows-in-line-vertical", weight: "regular" }, // 终端「收回输入」
  sparkles: { name: "sparkle", weight: "regular" }, // 模型标识 / 工具图标
  split: { name: "columns", weight: "regular" }, // 分屏按钮
  terminal: { name: "terminal-window", weight: "regular" },
  // 气泡长按菜单「选取文字」：虚线选区框（选中区域语义，非 I-beam 光标）
  "text.select": { name: "selection", weight: "regular" },
  trash: { name: "trash", weight: "regular" },
  upload: { name: "upload-simple", weight: "regular" },
  "warning-triangle": { name: "warning", weight: "regular" },
  "zoom-in": { name: "magnifying-glass-plus", weight: "regular" }, // pages 预览工具条
  "zoom-out": { name: "magnifying-glass-minus", weight: "regular" }, // pages 预览工具条
  // 设置 / 插件行图标方块（design_spec §7.10：身份位 fill，白色字形浮于彩色底）
  palette: { name: "palette", weight: "fill" }, // 外观
  translate: { name: "translate", weight: "fill" }, // 语言
  key: { name: "key", weight: "fill" }, // Firecrawl 密钥
  plugs: { name: "plugs", weight: "fill" }, // ACP（无自有品牌件）
  timer: { name: "timer", weight: "fill" }, // 自动重试延时
  "chat-text": { name: "chat-text", weight: "fill" }, // 自动重试消息
  "hard-drives": { name: "hard-drives", weight: "fill" }, // 服务器地址（phosphor server 无 fill 变体）
  "device-mobile": { name: "device-mobile", weight: "fill" }, // PWA
  bell: { name: "bell", weight: "fill" }, // 通知
  sparkle: { name: "sparkle", weight: "fill" }, // 插件行「技能」
  storefront: { name: "storefront", weight: "fill" }, // 插件市场行
  link: { name: "link", weight: "fill" }, // 插件来源行
} as const satisfies Record<string, { name: string; weight: PhosphorWeight }>;

export type ShellIconName = keyof typeof TO_PHOSPHOR;

/** 解析注册表 key：fill 字重用 phosphor 文件名形制（name-fill）。 */
export function phosphorKey(name: string, weight: PhosphorWeight): PhosphorIconName {
  return (weight === "fill" ? `${name}-fill` : name) as PhosphorIconName;
}

/**
 * 控件位（regular）笔画校准（2026-12-13 真机反馈「胶囊图标比苹果细、线条不够圆润」）。
 * 真机并排对照四档样张（site/icon-compare/）后用户拍板「regular 路径 + 圆头描边」。
 * 2026-12-14 第二轮：7 单位（16+7 = 23 单位，20px ≈1.80px）真机孤立比较无感
 *（差 0.55px 逼近感知阈值），用户要求直接看最重档——13 单位：16+13 = 29 单位，
 * 20px ≈2.27px（比 bold 的 24 单位还重，但保留 regular 字形比例 + round join 圆转角）。
 * fill 字重（身份位实心 glyph）不加描边（实心形加描边会整体涨大变形）。
 * 观感回退粒度 = 只改本常量（样张页第 3 节有 7/10/13 三档）。
 */
export const PHOSPHOR_CONTROL_STROKE_WIDTH = 13;

/** ShellIcon 注入 svg 用的描边属性串（单位 = 256 网格用户单位）。 */
const PLAIN_SVG_STROKE_ATTRS = ` stroke="currentColor" stroke-width="${PHOSPHOR_CONTROL_STROKE_WIDTH}" stroke-linejoin="round" stroke-linecap="round"`;

export function ShellIcon({
  className = "size-4",
  name,
  weight,
}: {
  className?: string;
  name: ShellIconName;
  /** 覆写映射表默认字重（同一 name 跨身份位 / 控件位时用）。 */
  weight?: PhosphorWeight;
}) {
  // 给注入的 svg 标 size-full：class 含 "size-" 才能绕过 shadcn Button base 的
  // `[&_svg:not([class*='size-'])]:size-4`——否则 Button 内的 ShellIcon svg 被强制 16px，
  // 调用方传的尺寸失效（IconMarker sm 的 h-3.5=14px 被覆盖成 16）。svg size-full 跟随
  // 外层 span（span 由 className 定尺寸），全栈 Button>ShellIcon 的 icon 尺寸由此可靠。
  // data-shell-icon = 菜单 icon 兜底锚点（index.css 的 `.lg-menu-card .lg-menu-icon
  // [data-shell-icon]` 定 17px，frontend-notes §54）：glisse 的 `.lg-menu-icon > svg` 管不到
  // 本组件渲染的 span，内嵌 svg 的 size-full 又绕过 svg 兜底——裸传（默认 size-4=16px）
  // 在菜单里靠 span 锚点被提升到 17px 标准档。
  const entry = TO_PHOSPHOR[name];
  const resolved = weight ?? entry.weight;
  const icon = PHOSPHOR_ICONS[phosphorKey(entry.name, resolved)];
  const stroke = resolved === "regular" ? PLAIN_SVG_STROKE_ATTRS : "";
  const html = `<svg viewBox="${icon.viewBox}" fill="currentColor" aria-hidden="true" class="size-full"${stroke}>${icon.body}</svg>`;
  return (
    <span
      className={"inline-flex items-center justify-center " + className}
      data-shell-icon=""
      dangerouslySetInnerHTML={{ __html: html }}
      aria-hidden="true"
    />
  );
}
