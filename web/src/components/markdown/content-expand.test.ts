import { describe, expect, test } from "bun:test";
import { createElement } from "react";

import {
  LONG_PARAGRAPH_LINES_ENTER,
  LONG_PARAGRAPH_LINES_EXIT,
  LONG_PARAGRAPH_MIN_CHARS,
  markdownPlainText,
  shouldQualifyLongParagraph,
} from "./content-expand";

describe("shouldQualifyLongParagraph", () => {
  const lineHeight = 24;
  const enterHeight = lineHeight * LONG_PARAGRAPH_LINES_ENTER;
  const exitHeight = lineHeight * LONG_PARAGRAPH_LINES_EXIT;

  test("字符数低于门槛：即使超高也不放大", () => {
    expect(
      shouldQualifyLongParagraph({
        chars: LONG_PARAGRAPH_MIN_CHARS - 1,
        height: 2000,
        lineHeight,
        overflowX: true,
        currentlyQualified: false,
      }),
    ).toBe(false);
  });

  test("高度门槛：12 行进、10 行出，中间保持（滞回）", () => {
    expect(
      shouldQualifyLongParagraph({
        chars: 500,
        height: enterHeight - 1,
        lineHeight,
        overflowX: false,
        currentlyQualified: false,
      }),
    ).toBe(false);
    expect(
      shouldQualifyLongParagraph({
        chars: 500,
        height: enterHeight,
        lineHeight,
        overflowX: false,
        currentlyQualified: false,
      }),
    ).toBe(true);
    // 已进入：11 行仍保持
    expect(
      shouldQualifyLongParagraph({
        chars: 500,
        height: (enterHeight + exitHeight) / 2,
        lineHeight,
        overflowX: false,
        currentlyQualified: true,
      }),
    ).toBe(true);
    expect(
      shouldQualifyLongParagraph({
        chars: 500,
        height: exitHeight - 1,
        lineHeight,
        overflowX: false,
        currentlyQualified: true,
      }),
    ).toBe(false);
  });

  test("横向溢出直接达标（仍受字符门槛约束）", () => {
    expect(
      shouldQualifyLongParagraph({
        chars: LONG_PARAGRAPH_MIN_CHARS,
        height: 24,
        lineHeight,
        overflowX: true,
        currentlyQualified: false,
      }),
    ).toBe(true);
    expect(
      shouldQualifyLongParagraph({
        chars: 10,
        height: 24,
        lineHeight,
        overflowX: true,
        currentlyQualified: true,
      }),
    ).toBe(false);
  });
});

describe("markdownPlainText", () => {
  test("字符串/数字/数组/元素 children 递归拼接", () => {
    expect(markdownPlainText("abc")).toBe("abc");
    expect(markdownPlainText(123)).toBe("123");
    expect(markdownPlainText(["a", null, false, 0, "b"])).toBe("a0b");
    expect(
      markdownPlainText(createElement("p", null, "hello ", createElement("strong", null, "world"))),
    ).toBe("hello world");
    expect(markdownPlainText(undefined)).toBe("");
  });
});
