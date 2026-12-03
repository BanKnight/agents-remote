import { describe, expect, test } from "bun:test";

import { PHOSPHOR_ICONS } from "../../../assets/icons";
import { phosphorKey, TO_PHOSPHOR } from "./index";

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
