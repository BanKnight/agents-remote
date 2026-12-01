import { useEffect, useRef } from "react";

/**
 * iOS 边缘手势返回（design_spec §7.6）：左缘起手 + 水平主导 + 位移过阈值 → 触发一次
 * onBack（pop-first 语义由调用方的 useWorkbenchBack 提供，本 hook 只做手势判定）。
 *
 * 参数与互斥（redesign-v2 §6.22 形态决策；code/design review P1 消化）：
 * - 起手点 x ≤ 20px（iOS 屏幕左缘热区；root 容器即全屏，容器内坐标=视口坐标）。
 * - pointerType === "mouse" 直接跳过（frontend-notes §7 正交契约：指针能力不走视口代理；
 *   桌面深链 /chat/$id、/settings 鼠标从左缘拖拽不触发返回）。
 * - 不调 setPointerCapture（两份 review P1 共识，design 侧探针实证）：capture 后 click 按
 *   Pointer Events 规范 retarget 到 root——左缘 20px 内列表行/返回钮的 tap 全被吞。触发式
 *   手势不需要 capture（root 全屏、指针全程在内，move/up 冒泡到 root）；§23 的「capture
 *   推迟/即时」二选一只针对 tap 走 pointerup 分支的目标，本场景 tap 全依赖 click 合成。
 *   指针离开 root（横扫出屏/系统接管）由 pointerleave 清 pending（§23 失联清理原式）。
 * - 水平位移 > 64px 且 |dx| > |dy|（水平主导）→ 触发。触发在 move 中判定，触发后本手势
 *   终结（不重复触发、不再消费后续 move）。
 * - 起手点位于可横向滚动祖先内（scrollWidth > clientWidth 且 overflow-x 滚动）→ 本次手势
 *   直接放弃（diff 横滚 / tab 横滚优先，不抢）。
 * - `touch-action: pan-y`（挂载期单点设置、卸载恢复）：水平分量不触发浏览器滚动/手势，
 *   防止原生滚动抢占产生 pointercancel（frontend-notes §14 真机契约的 CSS 半；纵向滚动
 *   不受影响）。
 * - 无跟手动画（触发式，非拖拽式）：reduced-motion 无关。
 *
 * DOM 就绪信号用 state ref callback（frontend-notes §14）：首参收 node state 而非 ref
 * 对象——keyed 容器随 scope.key 变化重挂时（跨项目切换），setNode(null→新 el) 驱动
 * effect 重跑，监听器不残留在 detached 节点上（code review P1-2）。
 * 调用方式：`const [node, setNode] = useState<HTMLElement | null>(null); useSwipeBack(node, back);
 * <div ref={setNode}>`。
 */

/** 左缘起手热区宽度（px，redesign-v2 §6.22 拍板值）。 */
const SWIPE_BACK_EDGE = 20;
/** 触发阈值：水平位移（px）。 */
const SWIPE_BACK_THRESHOLD = 64;

export function useSwipeBack(node: HTMLElement | null, onBack: () => void, enabled = true): void {
  // onBack 进 ref：手势回调不因调用方闭包变化重绑（effect 依赖只有 node/enabled）。
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!enabled || !node) return;

    type Pending = { pointerId: number; startX: number; startY: number; done: boolean };
    let pending: Pending | null = null;
    // 挂载期禁水平轴浏览器手势（见 JSDoc）；卸载恢复原值。
    const prevTouchAction = node.style.touchAction;
    node.style.touchAction = "pan-y";

    /** 起手点在可横向滚动祖先内 → 本手势放弃（横滚容器优先消费）。 */
    const insideHorizontallyScrollable = (start: EventTarget | null): boolean => {
      let el = start instanceof Element ? start : null;
      while (el && el !== node) {
        if (
          el.scrollWidth > el.clientWidth + 1 &&
          /(auto|scroll)/.test(getComputedStyle(el).overflowX)
        ) {
          return true;
        }
        el = el.parentElement;
      }
      return false;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse") return;
      if (pending) return;
      // 容器内坐标 = 视口坐标（root 全屏铺满；root 相对偏移做修正以防嵌套定位）。
      const rect = node.getBoundingClientRect();
      const x = event.clientX - rect.left;
      if (x > SWIPE_BACK_EDGE) return;
      if (insideHorizontallyScrollable(event.target)) return;
      pending = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        done: false,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!pending || event.pointerId !== pending.pointerId || pending.done) return;
      const dx = event.clientX - pending.startX;
      const dy = event.clientY - pending.startY;
      if (Math.abs(dx) > SWIPE_BACK_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
        pending.done = true;
        onBackRef.current();
      }
    };

    const clear = (event: PointerEvent) => {
      if (pending && event.pointerId === pending.pointerId) pending = null;
    };
    // 指针离开 root（未 capture 的 pending 的唯一失联路径）→ 放弃本次手势（§23）。
    const onLeave = () => {
      pending = null;
    };

    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointermove", onPointerMove);
    node.addEventListener("pointerup", clear);
    node.addEventListener("pointercancel", clear);
    node.addEventListener("pointerleave", onLeave);
    return () => {
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerup", clear);
      node.removeEventListener("pointercancel", clear);
      node.removeEventListener("pointerleave", onLeave);
      node.style.touchAction = prevTouchAction;
    };
  }, [node, enabled]);
}
