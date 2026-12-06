import { useCallback, useEffect, useRef, useState } from "react";

/** 退出位移时长（与 `.stack-page[data-stack-state="exit"]` 的 --duration-exit 同步；
 *  160ms 覆盖 150ms 动画并留一帧余量，保证 pop 发生在动画播完之后）。 */
export const STACK_EXIT_MS = 160;

export type StackPhase = "enter" | "exit" | "idle";

/** `.stack-page` 的 animationend 守卫：只认自身的 stack-page-* 动画——子内容（骨架
 *  shimmer 等）的 animationend 会冒泡到宿主，误收会在入栈动画中途把它摘掉。 */
export function settleStackAnimation(
  event: { animationName: string; currentTarget: EventTarget | null; target: EventTarget | null },
  settle: () => void,
): void {
  if (event.target !== event.currentTarget) return;
  if (!event.animationName.startsWith("stack-page-")) return;
  settle();
}

/**
 * 本地导航栈的转场相位（路由 View Transitions 覆盖不到的面板内栈：桌面右栏
 * Files/Git/Wiki 栈、移动面板内 diff）。
 *
 * - `push(fn)`：前进一层。先置 `enter`（驱动 `.stack-page` 播入栈动画）再执行状态更新；
 * - `begin()`：返回。先置 `exit`，等动画播完（`STACK_EXIT_MS`）再执行 `pop`——调用方在
 *   `closing` 期间保留旧层并渲染下层，退出才是 iOS 式「旧页右移、下层露出」；
 * - `settle()`：挂到 `.stack-page` 的 `onAnimationEnd`，把 `enter` 收成 `idle`，避免返回后
 *   属性从 exit 切回 enter 时反向重播。
 * - `cancel()`：取消待执行的退出（同层换页 / 清栈这类直接改 state 的导航用）——否则
 *   `begin()` 排下的 160ms timer 会在新内容挂上之后把用户刚打开的那一层弹掉。
 *
 * 卸载清 timer（切标签 / 关面板时不再调度 pop，避免卸载后 setState）。
 */
export function useStackExit(pop: () => void): {
  begin: () => void;
  cancel: () => void;
  phase: StackPhase;
  push: (update: () => void) => void;
  settle: () => void;
} {
  const [phase, setPhase] = useState<StackPhase>("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popRef = useRef(pop);
  popRef.current = pop;

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const cancel = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    setPhase("idle");
  }, []);

  const begin = useCallback(() => {
    // 连点 / 动画中再次触发 = 幂等，避免二次 pop 多弹一层。
    if (timerRef.current !== null) return;
    setPhase("exit");
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setPhase("idle");
      popRef.current();
    }, STACK_EXIT_MS);
  }, []);

  const push = useCallback((update: () => void) => {
    // 退出动画进行中又前进（如返回后立刻点开另一项）：必须撤掉待执行的 pop，
    // 否则 160ms 后它会把刚建立的那一层弹掉。
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPhase("enter");
    update();
  }, []);

  const settle = useCallback(() => {
    setPhase((current) => (current === "enter" ? "idle" : current));
  }, []);

  return { begin, cancel, phase, push, settle };
}
