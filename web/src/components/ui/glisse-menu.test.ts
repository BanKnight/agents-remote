import { describe, expect, test } from "bun:test";
import { isValidElement, type ReactElement } from "react";

import { toMenuEntries } from "./glisse-menu";

const noop = () => {};

describe("toMenuEntries", () => {
  test("普通项：字段一一映射，label 原样保留", () => {
    const icon = "icon";
    const [entry] = toMenuEntries([
      { label: "打开", icon, onSelect: noop, destructive: true, disabled: true },
    ]);
    if (entry === "separator") throw new Error("unexpected separator");
    expect(entry.label).toBe("打开");
    expect(entry.icon).toBe(icon);
    expect(entry.onSelect).toBe(noop);
    expect(entry.destructive).toBe(true);
    expect(entry.disabled).toBe(true);
  });

  test("trailing → label 包成 flex（主文 truncate + 行尾右对齐）", () => {
    const [entry] = toMenuEntries([{ label: "置顶", onSelect: noop, trailing: "✓" }]);
    if (entry === "separator") throw new Error("unexpected separator");
    const label = entry.label as ReactElement<{ className: string; children: unknown }>;
    expect(isValidElement(label)).toBe(true);
    expect(label.props.className).toContain("flex-1");
    const children = label.props.children as ReactElement<{ className: string }>[];
    expect(children[0].props.className).toContain("truncate");
    expect(children[1].props.className).toContain("flex-none");
    expect(children[1].props.children).toBe("✓");
  });

  test("className 含 mt-2 → 前置 separator（分组间距）", () => {
    const entries = toMenuEntries([
      { label: "a", onSelect: noop },
      { label: "b", onSelect: noop, className: "mt-2" },
    ]);
    expect(entries).toHaveLength(3);
    expect(entries[1]).toBe("separator");
  });

  test("首项带 mt-2 不产生前导 separator", () => {
    const entries = toMenuEntries([{ label: "a", onSelect: noop, className: "mt-2" }]);
    expect(entries).toHaveLength(1);
  });

  test("其余 className 退役（不落到 glisse 行上；glisse 行无 className 通道）", () => {
    const [entry] = toMenuEntries([
      { label: "a", onSelect: noop, className: "hidden touch:inline-flex" },
    ]);
    if (entry === "separator") throw new Error("unexpected separator");
    expect("className" in entry).toBe(false);
  });
});
