import { expect, test } from "bun:test";
import { createImeWatch } from "./composer-ime-watch";

function collect() {
  const lines: string[] = [];
  return { lines, emit: (text: string) => lines.push(text) };
}

test("IME 检测在诊断关闭时零输出（也不参与快照计算）", () => {
  const out = collect();
  const watch = createImeWatch({ enabled: () => false, emit: out.emit });

  watch.start({ value: "你好世界", selectionStart: 4 });
  watch.update({ value: "你呀世界ni", selectionStart: 5 }, "ni");
  watch.end({ value: "你呀世界ni", selectionStart: 6 });

  expect(out.lines).toEqual([]);
});

test("正常组合：preedit 在 value 内、前缀未变 → 只在结束时打一行摘要", () => {
  const out = collect();
  const watch = createImeWatch({ enabled: () => true, emit: out.emit });

  watch.start({ value: "你好世界", selectionStart: 4 });
  expect(out.lines).toEqual([]);
  watch.update({ value: "你好世界ni", selectionStart: 6 }, "ni");
  expect(out.lines).toEqual([]);
  watch.end({ value: "你好世界ni", selectionStart: 6 });

  expect(out.lines).toHaveLength(1);
  expect(out.lines[0]).toContain("end updates=1 preeditMissing=0 prefix=ok");
});

test("已提交前缀被改写：组合期内即报 prefixChanged，摘要标记 changed", () => {
  const out = collect();
  const watch = createImeWatch({ enabled: () => true, emit: out.emit });

  watch.start({ value: "你好世界", selectionStart: 4 });
  watch.update({ value: "你呀世界ni", selectionStart: 5 }, "ni");
  expect(out.lines).toHaveLength(1);
  expect(out.lines[0]).toContain("prefixChanged at=1");
  expect(out.lines[0]).toContain('was="好世界"');
  expect(out.lines[0]).toContain('now="呀世界"');
  expect(out.lines[0]).toContain('data="ni"');

  // 同一组合内后续与“改写后的前缀”一致 → 不重复逐帧报；摘要仍标记 changed。
  watch.update({ value: "你呀世界n", selectionStart: 5 }, "n");
  watch.end({ value: "你呀世界n", selectionStart: 5 });
  expect(out.lines).toHaveLength(2);
  expect(out.lines[1]).toContain("end updates=2 preeditMissing=0 prefix=changed");
});

test("组合串不在 value 里计入 preeditMissing（机制层证据）", () => {
  const out = collect();
  const watch = createImeWatch({ enabled: () => true, emit: out.emit });

  watch.start({ value: "", selectionStart: 0 });
  watch.update({ value: "ni", selectionStart: 2 }, "ni");
  watch.update({ value: "", selectionStart: 0 }, "n");
  watch.end({ value: "", selectionStart: 0 });

  expect(out.lines).toHaveLength(1);
  expect(out.lines[0]).toContain("end updates=2 preeditMissing=1");
});

test("update 的 data 缺失时不计数、不抛错", () => {
  const out = collect();
  const watch = createImeWatch({ enabled: () => true, emit: out.emit });

  watch.start({ value: "abc", selectionStart: 3 });
  watch.update({ value: "abc", selectionStart: 3 }, undefined);
  watch.end({ value: "abc", selectionStart: 3 });

  expect(out.lines).toHaveLength(1);
  expect(out.lines[0]).toContain("preeditMissing=0");
});
