// 气泡菜单动作集：触屏长按与桌面右键共用同一菜单卡，但动作语义不同。
// 桌面端保留浏览器原生鼠标选取/复制，右键只提供「复制整条」与 checkpoint，
// 不出现「选取文字」（那是触屏长按的选区模式入口）；气泡整条全屏已移除。
export type BubbleMenuSource = "touch" | "desktop";

export type BubbleMenuAction = "selectText" | "copy" | "checkpoint";

export interface BubbleMenuAvailability {
  copyable: boolean;
  checkpoint: boolean;
}

export function buildBubbleMenuActions(
  source: BubbleMenuSource,
  availability: BubbleMenuAvailability,
): BubbleMenuAction[] {
  const actions: BubbleMenuAction[] = [];
  if (availability.copyable) {
    if (source === "touch") actions.push("selectText");
    actions.push("copy");
  }
  if (availability.checkpoint) actions.push("checkpoint");
  return actions;
}
