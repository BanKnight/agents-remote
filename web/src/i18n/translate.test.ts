import { describe, expect, test } from "bun:test";

import { en } from "./en";
import { resolveTranslation } from "./translate";
import { zh } from "./zh";

// 插值只认 {{name}}（translate.ts 的正则）；单花括号不报错、不匹配，运行期原样渲染成
// 字面量（如 `${cost}`、`第 {attempt}/3 次`）——类型系统完全看不见，必须用字典扫描兜底。
const SINGLE_BRACE_PLACEHOLDER = /(?<!\{)\{[A-Za-z0-9_]+\}(?!\})/;

describe("i18n 占位符", () => {
  for (const [lang, dict] of [
    ["zh", zh],
    ["en", en],
  ] as const) {
    test(`${lang}: 所有占位符都是 {{name}} 形式`, () => {
      const offenders = Object.entries(dict)
        .filter(([, value]) => SINGLE_BRACE_PLACEHOLDER.test(value))
        .map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
      expect(offenders).toEqual([]);
    });
  }

  test("resolveTranslation 替换双花括号占位符", () => {
    expect(resolveTranslation("pi.retry.attempt", { attempt: 2, maxAttempts: 5 }, "zh")).toBe(
      "第 2/5 次",
    );
    expect(resolveTranslation("pi.stats.costValue", { cost: "0.1234" }, "en")).toBe("$0.1234");
  });
});
