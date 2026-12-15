/**
 * 气泡「选取文字」的选区工具（长按菜单 → 按位置选中合适的内容）。
 *
 * 位置 → 内容的映射分三级（调用方按序 fallback）：
 *   1. 块级文本容器：markdown 的 `<p>/<li>/<pre>/<blockquote>/<h*>/<td>/<dd>…` —— 选整块；
 *   2. 纯文本段落：用户气泡是 assistant-ui 默认文本（`<p>` + pre-line span，两段用 `\n\n`
 *      分隔），块内出现 `\n\n` 时按 `\n\n` 把 caret 扩到所在段落（`rangeWithinBlock`）；
 *   3. 整条气泡内容（调用方兜底）。
 *
 * 时序坑：菜单卡在按压点展开，点「选取文字」后卡片退场 spring 仍盖住按压点——此时
 * caretRangeFromPoint 会命中卡片。所以本模块不做「事后 hit-test」，由调用方在**长按触发
 * 瞬间**（菜单尚未挂载）用 pointerdown 坐标调用 `rangeFromPoint` 捕获 Range。
 */

/** 块级文本容器选择器（markdown / 表格 / 定义列表的文本单元）。 */
export const TEXT_BLOCK_SELECTOR = "p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, dd, dt";

type CaretDocument = Document & {
  /** WebKit / Chromium 非标准但长期支持。 */
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  /** 标准草案（Firefox）。 */
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
};

/**
 * 坐标 → caret Range；Range 不在 `root` 内（命中菜单卡 / 别的气泡 / 背景）返回 null。
 */
export function rangeFromPoint(
  doc: Document,
  x: number,
  y: number,
  root: HTMLElement,
): Range | null {
  const caretDoc = doc as CaretDocument;
  const fromPoint = caretDoc.caretRangeFromPoint?.(x, y);
  if (fromPoint) {
    return root.contains(fromPoint.startContainer) ? fromPoint : null;
  }
  const pos = caretDoc.caretPositionFromPoint?.(x, y);
  if (!pos || !root.contains(pos.offsetNode)) return null;
  const range = doc.createRange();
  range.setStart(pos.offsetNode, pos.offset);
  range.collapse(true);
  return range;
}

/** 向上找第一个块级文本容器（只认 TEXT_BLOCK_SELECTOR，不做元素兜底）。 */
export function findTextBlock(node: Node | null, root: HTMLElement): Element | null {
  if (!node || !root.contains(node)) return null;
  let el: Element | null = node.nodeType === 1 ? (node as Element) : node.parentElement;
  for (; el && el !== root; el = el.parentElement) {
    if (el.matches(TEXT_BLOCK_SELECTOR)) return el;
  }
  return null;
}

/**
 * 从按压节点向上找可选容器：优先块级文本容器；无块级祖先时退到最近的元素本身
 * （如纯文本的 span）；节点就是气泡根（按在 padding 上）返回 null，由调用方兜底整条。
 */
export function resolveSelectableBlock(node: Node | null, root: HTMLElement): Element | null {
  const block = findTextBlock(node, root);
  if (block) return block;
  if (!node || !root.contains(node)) return null;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return el && el !== root ? el : null;
}

/**
 * 纯文本段落扩展：caret 在文本节点内时，按 `\n\n` 切出所在段落（去掉段首尾空白）。
 * 非文本节点 / 空段落返回 null。
 */
export function expandRangeToParagraph(range: Range): Range | null {
  const start = range.startContainer;
  if (start !== range.endContainer || start.nodeType !== 3) return null;
  const text = start.textContent ?? "";
  const offset = Math.max(0, Math.min(range.startOffset, text.length));
  const prevBreak = text.lastIndexOf("\n\n", Math.max(0, offset - 1));
  const nextBreak = text.indexOf("\n\n", offset);
  let from = prevBreak === -1 ? 0 : prevBreak + 2;
  let to = nextBreak === -1 ? text.length : nextBreak;
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  if (from >= to) return null;
  const doc = start.ownerDocument;
  if (!doc) return null;
  const expanded = doc.createRange();
  expanded.setStart(start, from);
  expanded.setEnd(start, to);
  return expanded;
}

/**
 * 块内选区：块用 `\n\n` 分隔多段（assistant-ui 纯文本气泡的 `<p>` + pre-line span）时
 * 选 caret 所在段，否则选整块（markdown `<p>` 无换行，整块 = 段落且保住行内元素）。
 */
export function rangeWithinBlock(range: Range, block: Element): Range | null {
  if (block.tagName === "P" && (block.textContent ?? "").includes("\n\n")) {
    return expandRangeToParagraph(range);
  }
  return contentsRange(block);
}

/** 整元素内容 Range（兜底）。 */
export function contentsRange(el: Element): Range | null {
  const doc = el.ownerDocument;
  if (!doc) return null;
  const range = doc.createRange();
  range.selectNodeContents(el);
  return range;
}

/**
 * 应用选区。调用前目标元素必须已切到可选（`select-text`）——`user-select: none` 下
 * 程序化选区不会显示（frontend-notes §55）。
 */
export function applySelection(doc: Document, range: Range): void {
  const selection = doc.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}
