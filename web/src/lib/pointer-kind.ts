/**
 * 当前活跃输入指针类型标记：`:root[data-pointer-kind="touch" | "fine"]`。
 *
 * 为什么不能只看 `@media (hover: none) and (pointer: coarse)`：该媒体查询描述**主指针**，
 * iPad 等触屏设备即使连着触控板/鼠标也仍可能匹配（frontend-notes §7）——用它一刀切禁选，
 * 会把鼠标拖选聊天气泡也禁掉（真机反馈「桌面端鼠标选不了聊天气泡」）。
 *
 * 规则：按最近一次 `pointerdown` 的实际 `pointerType` 标记——`touch` → 禁选（iOS 长按在
 * 500ms 计时期间并行发起原生选字/放大镜，只能样式源头禁掉）；mouse/pen → 明确放行原生拖选。
 * CSS 在 styles/index.css 的 base 层消费该属性（媒体查询仅兜底首帧尚无 pointerdown 时）。
 */
export const POINTER_KIND_ATTR = "data-pointer-kind";

export function installPointerKindTracking(doc: Document = document): () => void {
  const onPointerDown = (event: PointerEvent) => {
    const kind = event.pointerType === "touch" ? "touch" : "fine";
    const root = doc.documentElement;
    if (root.getAttribute(POINTER_KIND_ATTR) !== kind) {
      root.setAttribute(POINTER_KIND_ATTR, kind);
    }
  };
  doc.addEventListener("pointerdown", onPointerDown, true);
  return () => doc.removeEventListener("pointerdown", onPointerDown, true);
}
