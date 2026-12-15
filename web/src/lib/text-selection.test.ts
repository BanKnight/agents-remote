import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";

import {
  expandRangeToParagraph,
  findTextBlock,
  rangeFromPoint,
  rangeWithinBlock,
  resolveSelectableBlock,
  TEXT_BLOCK_SELECTOR,
} from "./text-selection";

function setup(html: string): { doc: Document; root: HTMLElement } {
  const dom = new JSDOM(`<body>${html}</body>`);
  const doc = dom.window.document;
  const root = doc.querySelector<HTMLElement>("#root");
  if (!root) throw new Error("fixture 缺 #root");
  return { doc, root };
}

function textNode(el: Element): Text {
  const node = el.firstChild;
  if (!node || node.nodeType !== 3) throw new Error("fixture 首子不是文本");
  return node as Text;
}

describe("resolveSelectableBlock", () => {
  it("文本节点向上解析到最近的块级容器（p）", () => {
    const { doc, root } = setup(`<div id="root"><p id="p1">第一段</p><p id="p2">第二段</p></div>`);
    const p2 = doc.querySelector("#p2")!;
    expect(resolveSelectableBlock(textNode(p2), root)).toBe(p2);
  });

  it("无块级祖先时退到最近的元素（纯文本 span）", () => {
    const { doc, root } = setup(`<div id="root"><span id="s">纯文本段落</span></div>`);
    const span = doc.querySelector("#s")!;
    expect(findTextBlock(textNode(span), root)).toBeNull();
    expect(resolveSelectableBlock(textNode(span), root)).toBe(span);
  });

  it("按在气泡根 padding 上返回 null（调用方兜底整条）", () => {
    const { root } = setup(`<div id="root"><p>段落</p></div>`);
    expect(resolveSelectableBlock(root, root)).toBeNull();
  });

  it("节点不在 root 内返回 null", () => {
    const { doc, root } = setup(`<div id="root"><p>段落</p></div><p id="out">外部</p>`);
    expect(resolveSelectableBlock(doc.querySelector("#out")!, root)).toBeNull();
  });

  it("块级选择器覆盖代码块 / 列表 / 标题", () => {
    const { doc, root } = setup(
      `<div id="root"><pre id="pre">code</pre><ul><li id="li">条目</li></ul><h2 id="h">标题</h2></div>`,
    );
    for (const id of ["pre", "li", "h"]) {
      const el = doc.querySelector(`#${id}`)!;
      expect(el.matches(TEXT_BLOCK_SELECTOR)).toBe(true);
      expect(resolveSelectableBlock(textNode(el), root)).toBe(el);
    }
  });
});

describe("expandRangeToParagraph", () => {
  const text = "第一段\n\n第二段内容\n\n第三段";
  function caretAt(offset: number): { doc: Document; range: Range } {
    const dom = new JSDOM(`<body><div id="root"><span id="s">${text}</span></div></body>`);
    const doc = dom.window.document;
    const node = textNode(doc.querySelector("#s")!);
    const range = doc.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    return { doc, range };
  }

  it("caret 在第二段 → 只选第二段（去空白边界）", () => {
    const { doc, range } = caretAt(text.indexOf("第二段") + 2);
    const expanded = expandRangeToParagraph(range)!;
    expect(expanded.toString()).toBe("第二段内容");
    expect(expanded.startContainer.ownerDocument).toBe(doc);
  });

  it("caret 在第一段 / 第三段 → 对应段落", () => {
    expect(expandRangeToParagraph(caretAt(1).range)!.toString()).toBe("第一段");
    expect(expandRangeToParagraph(caretAt(text.length - 1).range)!.toString()).toBe("第三段");
  });

  it("非文本节点 caret 返回 null", () => {
    const { doc, root } = setup(`<div id="root"><p>段落</p></div>`);
    const range = doc.createRange();
    range.selectNodeContents(root);
    expect(expandRangeToParagraph(range)).toBeNull();
  });
});

describe("rangeWithinBlock", () => {
  it("块内 \\n\\n 分隔多段（纯文本气泡 p）→ 只选 caret 所在段", () => {
    const { doc, root } = setup(
      `<div id="root"><p id="p"><span id="s">第一段\n\n第二段内容</span></p></div>`,
    );
    const node = textNode(doc.querySelector("#s")!);
    const range = doc.createRange();
    range.setStart(node, 5);
    range.collapse(true);
    const p = doc.querySelector("#p")! as HTMLElement;
    expect(rangeWithinBlock(range, p)!.toString()).toBe("第二段内容");
    expect(root.contains(p)).toBe(true);
  });

  it("块内无换行（markdown p）→ 整块内容", () => {
    const { doc } = setup(`<div id="root"><p id="p"><b>粗</b>体段落</p></div>`);
    const node = textNode(doc.querySelector("b")!);
    const range = doc.createRange();
    range.setStart(node, 1);
    range.collapse(true);
    const p = doc.querySelector("#p")! as HTMLElement;
    const out = rangeWithinBlock(range, p)!;
    expect(out.toString()).toBe("粗体段落");
    expect(out.startContainer).toBe(p);
  });
});

describe("rangeFromPoint", () => {
  it("caretRangeFromPoint 命中 root 外 → null（菜单卡遮住按压点场景）", () => {
    const { doc, root } = setup(`<div id="root"><p>段落</p></div><div id="overlay">卡</div>`);
    const overlay = doc.querySelector("#overlay")!;
    (doc as unknown as Record<string, unknown>).caretRangeFromPoint = () => {
      const r = doc.createRange();
      r.selectNodeContents(overlay);
      return r;
    };
    expect(rangeFromPoint(doc, 10, 10, root)).toBeNull();
  });

  it("caretPositionFromPoint fallback：节点在 root 内 → 生成 caret Range", () => {
    const { doc, root } = setup(`<div id="root"><p id="p">段落文字</p></div>`);
    const node = textNode(doc.querySelector("#p")!);
    (doc as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({
      offsetNode: node,
      offset: 2,
    });
    const range = rangeFromPoint(doc, 10, 10, root)!;
    expect(range.startContainer).toBe(node);
    expect(range.startOffset).toBe(2);
    expect(range.collapsed).toBe(true);
  });
});
