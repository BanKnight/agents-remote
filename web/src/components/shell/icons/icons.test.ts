import { describe, expect, test } from "bun:test";

import { PHOSPHOR_ICONS } from "../../../assets/icons";
import { PHOSPHOR_CONTROL_STROKE_WIDTH, phosphorKey, ShellIcon, TO_PHOSPHOR } from "./index";

/**
 * 图标映射闭合性（spec §7.4）：ShellIcon 的每个 SF 名都必须解析到生成物里的真实字形
 * （fill / regular 双字重各一条注册 key），否则渲染空白且无编译期错误。
 */
describe("ShellIcon 映射闭合", () => {
  test("每个 SF 名解析到存在的 Phosphor 字形", () => {
    for (const [sfName, entry] of Object.entries(TO_PHOSPHOR)) {
      const key = phosphorKey(entry.name, entry.weight);
      expect(PHOSPHOR_ICONS[key], `${sfName} → ${key}`).toBeDefined();
      expect(PHOSPHOR_ICONS[key].body.length, `${sfName} → ${key} body`).toBeGreaterThan(0);
    }
  });
});

/** regular 字形的圆头描边校准（2026-12-13 真机并排对照后拍板），fill 字形不得带描边。 */
describe("ShellIcon 笔画校准", () => {
  const svgHtml = (name: Parameters<typeof ShellIcon>[0]["name"]) =>
    (ShellIcon({ name }) as unknown as { props: { dangerouslySetInnerHTML: { __html: string } } })
      .props.dangerouslySetInnerHTML.__html;

  test("regular 字形带圆头描边", () => {
    const html = svgHtml("plus");
    expect(html).toContain(`stroke-width="${PHOSPHOR_CONTROL_STROKE_WIDTH}"`);
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('stroke-linejoin="round"');
    expect(html).toContain('stroke-linecap="round"');
  });

  test("fill 字形不带描边", () => {
    expect(svgHtml("file")).not.toContain("stroke-width=");
  });

  test("weight 覆写为 fill 时同样不带描边", () => {
    const html = (
      ShellIcon({ name: "settings", weight: "fill" }) as unknown as {
        props: { dangerouslySetInnerHTML: { __html: string } };
      }
    ).props.dangerouslySetInnerHTML.__html;
    expect(html).not.toContain("stroke-width=");
  });
});
