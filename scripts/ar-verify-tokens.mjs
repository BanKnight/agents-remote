// 散落 token 机检（redesign-v2.md §附录 / verification.md「散落 token 机检」）。
//
// 背景：UI v2（docs/design/redesign-v2.md）起 tokens.json 是唯一数值源，UI 样式只能走
// 语义 token（v2 语义 var / @theme inline 物化的 utility）。散写裸 HEX 或裸 Tailwind 色阶
// （bg-cyan-300、text-slate-400）= 未被设计系统管理的色相，会绕过双主题换底——v1 时代
// 累计 ~250 处的教训（frontend-notes §2）。
//
// 检查四类违例：
//   1. 散落 HEX：源码里的 #RGB/#RRGGBB(AA)（组件类名、样式字符串、svg fill 等）；
//   2. 裸 Tailwind 色阶：{bg,text,border,...}-{色名}-{档位}（含 /透明度 后缀）；
//   3. 字阶/圆角散值（2026-12-02 iOS 26 字阶与圆角重建；2027-01-01 字阶全量迁 rem 收紧）：
//      - web/src 全部 CSS 的 font-size 只认 var(--text-*) / inherit（px 字面量不再放行——
//        raw CSS 204 处 px 已迁 var(--text-*)，见 design_spec §7.1 单位政策 / redesign-v2 §6.84）；
//      - border-radius 必须是 var(--radius-*)，只额外放行 {0, 50%, inherit}
//        （**不留 px 字面量白名单**——2026-12-03 搜索框圆角漏网教训，frontend-notes §44）；
//        （--radius-glyph 专供 ≤20px 内嵌字形，不属 surface 阶梯）；
//      - TSX 禁止 text-[NNpx] / rounded-[NNpx] 任意值（走 text-title-3 / rounded-card 语义档）；
//      - 全仓禁止数字档 rounded-lg（2026-12-15 收口：14 档统一 rounded-input，圆形/胶囊控件
//        用 rounded-pill；行尾 `token-ok` 可豁免历史注释引用）。
//
// 白名单：web/src/styles/（token 物化层，HEX 的唯一合法驻地）、*.test.*（测试断言
// getComputedStyle 对比 token HEX 是合法用途）、brand-icons.ts（生成物：品牌件原色是品牌
// 资产非 UI token，2026-11-02 品牌件批）、行级 `token-ok` 后缀注释（合法字面色：
// PWA theme-color meta、terminal 256 色调色板映射等「数据非 UI 样式」场景，v1.4 批2 起）。
//
// 模式（2026-12-11 默认收紧为硬闸：M1 换底早已完成，strict 试跑全仓 0 违例后翻转默认；
// 并集成进 pre-commit 全门禁分支，verification.md 同步）：
//   bun scripts/ar-verify-tokens.mjs            # strict：有违例 exit 1（硬闸，默认）
//   bun scripts/ar-verify-tokens.mjs --report   # report：打印违例 exit 0（排查/过渡用）

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// 以脚本自身位置锚定仓库根，不受调用 cwd 影响。
const REPO_ROOT = join(import.meta.dir, "..");
const WEB_SRC = join(REPO_ROOT, "web", "src");
const WHITELIST_DIRS = [join(WEB_SRC, "styles")];
/** 生成物文件级白名单：品牌件原色（lobehub SVG 的 fill 值）是品牌资产非 UI token。 */
const WHITELIST_FILES = [join(WEB_SRC, "assets", "brand-icons.ts")];

// #RRGGBB / #RRGGBBAA / #RGB / #RGBA（\b 防止吃进更长的标识符）。
const HEX_RE = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{3,4}\b/g;

// 裸 Tailwind 色阶 utility（色名-档位，透明度后缀一并算）。边框族带可选 side 段
// （border-x/-t/…、divide-x/y、ring-offset），漏掉会让 side 变体（border-x-cyan-300）
// 静默绕闸。white/black/transparent/current 不拦——transparent/current 真中性；
// white/black 在双主题下同样会绕过换底，列入 M1 启用 --strict 时的收紧清单。
// 色名后必须跟档位或边界（负向前瞻 (?![\w-])）：避免把 v1 语义 utility
// （如 border-neutral-line）误判成裸色阶。
const SCALE_RE =
  /\b(?:bg|text|fill|stroke|from|to|via|shadow|decoration|accent|caret|placeholder|border(?:-[trblxyse])?|divide(?:-[xy])?|ring(?:-offset)?|outline)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?(?:\/\d{1,3})?(?![\w-])/g;

// 字阶 / 圆角散值检查（tokens.json typography / radius）。
// 2027-01-01 起 CSS font-size 只认 var(--text-*) / inherit（rem token）；原 px 档白名单
// （11/12/13/15/16/17/20/22/28/34px）随 raw CSS 全量迁 rem 一并删除，px 字面量不再放行。
/** border-radius 只接受变量与真中性值——**不留 px 档白名单**。
 *
 * 2026-12-03 教训（frontend-notes §44）：上一版把 10/12/14/18/20/28/999px 当合法档，
 * 于是任何直接写字面量的规则（尤其 glisse unlayered 覆写区）都能静默通过；token 重映射
 * 后这些点不跟随，用户先于机检发现（搜索框圆角停在 10px）。改为只认 var(--radius-*)，
 * 几何值必须经过 token 层，token 调整才传导。 */
const RADIUS_NEUTRAL = new Set(["0", "50%", "inherit"]);
const FONT_SIZE_RE = /font-size:\s*([^;]+);/g;
const RADIUS_RE = /border-radius:\s*([^;]+);/g;
// TSX 任意值（px）绕过语义档：text-[13px] / rounded-[18px] 一律报。
const TSX_FONT_ARBITRARY_RE = /\btext-\[\d+(?:\.\d+)?px\]/g;
const TSX_RADIUS_ARBITRARY_RE = /\brounded-\[\d+(?:\.\d+)?(?:px|rem)\]/g;
/** 已收口的数字档（2026-12-15）：14 档一律 rounded-input，圆形/胶囊控件 rounded-pill。
 * 数字档与语义档是两条独立线（--radius-lg 是字面量，不随 radius.input 调整传导），
 * 收口后不再允许新增；历史注释引用用行尾 `token-ok` 豁免。
 * 方向/逻辑角长写（rounded-t-lg 等）必须一并命中——`rounded-lg` 不是它们的子串，
 * 只查字面会假绿（design review 2026-12-15 P1-1：13 处方位写法漏网）。 */
const LEGACY_RADIUS_RE = /\brounded(?:-(?:s|e|t|r|b|l|ss|se|es|ee|tl|tr|br|bl))?-lg\b/g;

function* walkFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // 无权限/已消失的目录：跳过，不让机检裸栈崩溃。
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue; // 不追 symlink（循环/坏链防护）。
    const p = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkFiles(p);
    else if (/\.(ts|tsx|css)$/.test(entry.name) && !/\.test\./.test(entry.name)) yield p;
  }
}

function isWhitelisted(file) {
  if (WHITELIST_FILES.includes(file)) return true; // 生成物品牌原色豁免（文件级）。
  return WHITELIST_DIRS.some((d) => file.startsWith(d + sep)); // sep 防前缀误伤（styles2 ≠ styles）。
}

/** CSS 文件的字阶 / 圆角散值检查——覆盖 web/src 下**全部** CSS（含 index.css 的
 * unlayered glisse 覆写区）。该区因色值白名单被主循环跳过，且正是 2026-12-03 漏网的驻地
 * （frontend-notes §44），必须单列一遍。 */
function scanScaleValues(file, rel, violations) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith("/*") || t.startsWith("*")) return; // 块注释续行不查
    for (const m of line.matchAll(FONT_SIZE_RE)) {
      const v = m[1].trim();
      if (v.startsWith("var(--text-") || v === "inherit") continue;
      violations.push({
        file: rel,
        line: i + 1,
        kind: "字号散值",
        text: `font-size: ${v}`,
        snippet: t.slice(0, 100),
      });
    }
    for (const m of line.matchAll(RADIUS_RE)) {
      const v = m[1].trim();
      if (v.startsWith("var(--radius-") || RADIUS_NEUTRAL.has(v)) continue;
      violations.push({
        file: rel,
        line: i + 1,
        kind: "圆角散值",
        text: `border-radius: ${v}`,
        snippet: t.slice(0, 100),
      });
    }
  });
}

/** 数字档 rounded-lg 全仓检查（含 CSS 类选择器与注释；白名单目录同样覆盖——
 * token 物化层也应是 0，保持 `rg rounded-lg web/src` 归零的可验证性）。 */
function scanLegacyNumericRadius(file, rel, violations) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (/\btoken-ok\b/.test(line)) return;
    for (const m of line.matchAll(LEGACY_RADIUS_RE))
      violations.push({
        file: rel,
        line: i + 1,
        kind: "圆角散值",
        text: `${m[0]}（用 rounded-input/-card/-menu/-pill 语义类）`,
        snippet: line.trim().slice(0, 100),
      });
  });
}

function scan() {
  const violations = [];
  let scanned = 0;
  for (const file of walkFiles(WEB_SRC)) {
    scanned++;
    // CSS 先过字阶 / 圆角档位（白名单目录也要查——unlayered 覆写区就在 index.css）。
    if (file.endsWith(".css")) scanScaleValues(file, relative(process.cwd(), file), violations);
    scanLegacyNumericRadius(file, relative(process.cwd(), file), violations);
    if (isWhitelisted(file)) continue;
    const rel = relative(process.cwd(), file);
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      // 整行注释豁免（文档注释引用 HEX 不是样式违例；JSX {/* */} 与块注释 * 续行同豁免）。
      // 注意：豁免仅限行首标记——行尾注释内的 HEX 仍会报， strict 前如有误伤再升级为剥行内注释。
      const t = line.trim();
      if (t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("{/*"))
        return;
      // 行级豁免标记：行尾 `// token-ok …` 注释 = 合法字面色（meta/调色板等数据场景）。
      if (/\btoken-ok\b/.test(t)) return;
      for (const m of line.matchAll(HEX_RE))
        violations.push({
          file: rel,
          line: i + 1,
          kind: "HEX",
          text: m[0],
          snippet: line.trim().slice(0, 100),
        });
      for (const m of line.matchAll(SCALE_RE))
        violations.push({
          file: rel,
          line: i + 1,
          kind: "色阶",
          text: m[0],
          snippet: line.trim().slice(0, 100),
        });
      // TSX/TS 任意像素值绕过语义档（CSS 文件走 scanScaleValues 的档位集合）。
      for (const m of line.matchAll(TSX_FONT_ARBITRARY_RE))
        violations.push({
          file: rel,
          line: i + 1,
          kind: "字号散值",
          text: m[0],
          snippet: line.trim().slice(0, 100),
        });
      for (const m of line.matchAll(TSX_RADIUS_ARBITRARY_RE))
        violations.push({
          file: rel,
          line: i + 1,
          kind: "圆角散值",
          text: m[0],
          snippet: line.trim().slice(0, 100),
        });
    });
  }
  return { scanned, violations };
}

const strict = !process.argv.includes("--report");
if (!existsSync(WEB_SRC)) {
  console.error(`✗ 未找到 ${WEB_SRC}——请在仓库根目录运行（或检查 web/src 是否存在）`);
  process.exit(1);
}
const { scanned, violations } = scan();
const hexCount = violations.filter((v) => v.kind === "HEX").length;
const scaleCount = violations.filter((v) => v.kind === "色阶").length;
const sizeCount = violations.filter((v) => v.kind === "字号散值").length;
const radiusCount = violations.filter((v) => v.kind === "圆角散值").length;

console.log(
  `${strict && violations.length ? "✗" : "✓"} 散落 token 机检（mode: ${strict ? "strict" : "report"}）`,
);
console.log(`  扫描: web/src ${scanned} 文件（白名单: web/src/styles/、*.test.*、brand-icons.ts）`);
console.log(
  `  违例: HEX ${hexCount} 处 / 裸色阶 ${scaleCount} 处 / 字号散值 ${sizeCount} 处 / 圆角散值 ${radiusCount} 处`,
);
const byFile = new Map();
for (const v of violations) {
  if (!byFile.has(v.file)) byFile.set(v.file, []);
  byFile.get(v.file).push(v);
}
for (const [file, list] of byFile) {
  console.log(`  ${file} (${list.length})`);
  for (const v of list) console.log(`    :${v.line} [${v.kind}] ${v.text} — ${v.snippet}`);
}
if (violations.length && !strict) {
  console.log("  ⚠️ --report 排查模式不计 fail；默认 strict 将以此清单 exit 1（硬闸）。");
  console.log(
    "  → 修复方向：改用 tokens.json 语义 var / @theme inline utility（见 redesign-v2.md 附录映射表）。",
  );
}
process.exit(strict && violations.length ? 1 : 0);
