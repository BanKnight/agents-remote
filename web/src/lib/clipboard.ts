/**
 * 复制文本单源：async Clipboard API 优先，失败回退 `document.execCommand("copy")`。
 *
 * `navigator.clipboard` 只在安全上下文（https / localhost）存在且在部分环境会被拒；
 * assistant-ui 的 ActionBarCopy 与本仓多处历史实现都直接依赖它 → 非安全上下文下复制
 * **静默失败**（用户点「复制」毫无反应）。execCommand 回退在用户手势内调用仍然有效，
 * 覆盖这些场景。返回是否真正写入成功（调用方只在 true 时显示「已复制」）。
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 权限拒绝 / 非安全上下文 → 走 execCommand 兜底
  }
  return execCommandCopy(text);
}

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const prevFocus = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  // 不能用 display:none / visibility:hidden——那样不可选中、execCommand 无效。
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  textarea.remove();
  // 兜底 textarea 会抢走焦点（composer 输入中复制会丢光标 / 键盘）——恢复原焦点。
  // 用可选调用而非 instanceof（跨 realm / 测试环境 HTMLElement 不一定在全局）。
  (prevFocus as { focus?: () => void } | null)?.focus?.();
  return ok;
}
