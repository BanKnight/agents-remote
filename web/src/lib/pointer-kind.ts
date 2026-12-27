/**
 * 当前活跃输入指针类型标记：`:root[data-pointer-kind="touch" | "fine"]`。
 *
 * 为什么不能只看 `@media (hover: none) and (pointer: coarse)`：该媒体查询描述**主指针**，
 * iPad 等触屏设备即使连着触控板/鼠标也仍可能匹配（frontend-notes §7）——用它一刀切禁选，
 * 会把鼠标拖选聊天气泡也禁掉（真机反馈「桌面端鼠标选不了聊天气泡」）。
 *
 * 规则：按最近一次指针事件的实际 `pointerType` 标记——`touch` → 禁选（iOS 长按在
 * 500ms 计时期间并行发起原生选字/放大镜，只能样式源头禁掉）；mouse/pen → 明确放行原生拖选。
 * 除 `pointerdown` 外也跟踪 `pointermove`/`pointerover`：鼠标/触控板在按下前必然先划过页面，
 * 让属性在按压前就已是 `fine`（WebKit 真机上按压同时改样式可能赶不上选区判定）。
 * CSS 在 styles/index.css 的 base 层消费该属性（媒体查询仅兜底首帧尚无指针事件时）。
 */
export const POINTER_KIND_ATTR = "data-pointer-kind";

export function installPointerKindTracking(doc: Document = document): () => void {
  const recordKind = (event: PointerEvent) => {
    const kind = event.pointerType === "touch" ? "touch" : "fine";
    const root = doc.documentElement;
    if (root.getAttribute(POINTER_KIND_ATTR) !== kind) {
      root.setAttribute(POINTER_KIND_ATTR, kind);
    }
  };
  const events = ["pointerdown", "pointermove", "pointerover"] as const;
  for (const type of events) doc.addEventListener(type, recordKind, true);
  return () => {
    for (const type of events) doc.removeEventListener(type, recordKind, true);
  };
}
