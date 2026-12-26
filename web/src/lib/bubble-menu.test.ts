import { describe, expect, it } from "bun:test";

import { buildBubbleMenuActions } from "./bubble-menu";

describe("buildBubbleMenuActions", () => {
  it("触屏有文本时给选取文字 + 复制", () => {
    expect(buildBubbleMenuActions("touch", { copyable: true, checkpoint: false })).toEqual([
      "selectText",
      "copy",
    ]);
  });

  it("触屏无文本时不提供选区/复制，只剩 checkpoint", () => {
    expect(buildBubbleMenuActions("touch", { copyable: false, checkpoint: true })).toEqual([
      "checkpoint",
    ]);
  });

  it("桌面右键不含选取文字（原生选取保留）", () => {
    expect(buildBubbleMenuActions("desktop", { copyable: true, checkpoint: false })).toEqual([
      "copy",
    ]);
  });

  it("桌面有 checkpoint 时追加在复制之后", () => {
    expect(buildBubbleMenuActions("desktop", { copyable: true, checkpoint: true })).toEqual([
      "copy",
      "checkpoint",
    ]);
    expect(buildBubbleMenuActions("desktop", { copyable: false, checkpoint: true })).toEqual([
      "checkpoint",
    ]);
  });

  it("无可用动作返回空（调用方不应开应用菜单）", () => {
    expect(buildBubbleMenuActions("desktop", { copyable: false, checkpoint: false })).toEqual([]);
    expect(buildBubbleMenuActions("touch", { copyable: false, checkpoint: false })).toEqual([]);
  });

  it("任何来源都不含整条展开动作", () => {
    const all = buildBubbleMenuActions("touch", { copyable: true, checkpoint: true });
    expect(all).not.toContain("expand");
  });
});
