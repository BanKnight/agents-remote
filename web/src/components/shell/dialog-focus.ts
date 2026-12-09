import { useCallback, useEffect, useState } from "react";

import { useIsMobile } from "@/lib/use-is-mobile";

/**
 * 移动端 glisse `Dialog` 的「打开不弹软键盘」shim（2026-10-04 用户拍板：输入是用户的
 * 主动行为，键盘不与浮层升起抢视口）。
 *
 * glisse Dialog 走原生 `<dialog>.showModal()`，浏览器按「对话框聚焦步骤」聚焦首个可聚焦
 * 元素——内容里有输入框时它会被聚焦、立刻弹出键盘。做法：输入框本身 `autoFocus={!isMobile}`，
 * 这里在「DOM 就绪 + 打开」后的下一帧把焦点从输入类元素上摘掉、落到 dialog 本体。
 *
 * 节点用 ref callback 作 state（frontend-notes §14）：dialog 由 glisse 渲染，若上游改成
 * 延迟挂载/portal，固定 setTimeout 会静默失效且没有断言会红；节点就绪后 effect 才跑。
 * 桌面端不做任何事（无键盘推挤，表单惯例 = 聚焦输入框）。
 */
export function useMobileDialogFocus(open: boolean) {
  const isMobile = useIsMobile();
  const [dialogEl, setDialogEl] = useState<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!open || !isMobile || !dialogEl) return;
    const id = window.setTimeout(() => {
      // 先摘掉浏览器在 showModal 聚焦步骤里投给输入框的焦点（软键盘在此刻尚未合成），
      // 再把焦点落到 dialog 本体——顺序与 MobileSheet 基座一致。
      const active = document.activeElement;
      if (active instanceof HTMLElement && dialogEl.contains(active) && active !== dialogEl) {
        active.blur();
      }
      dialogEl.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(id);
  }, [open, isMobile, dialogEl]);

  const ref = useCallback((node: HTMLDialogElement | null) => setDialogEl(node), []);

  return ref;
}
