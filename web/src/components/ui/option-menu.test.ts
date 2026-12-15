import { describe, expect, test } from "bun:test";

import { optionActiveTextClasses } from "./option-menu";

describe("optionActiveTextClasses", () => {
  test("角色色分流：user / permission / assistant", () => {
    expect(optionActiveTextClasses("user")).toBe("text-user");
    expect(optionActiveTextClasses("permission")).toBe("text-permission");
    expect(optionActiveTextClasses("assistant")).toBe("text-assistant");
  });

  test("缺省 = user", () => {
    expect(optionActiveTextClasses()).toBe("text-user");
  });
});
