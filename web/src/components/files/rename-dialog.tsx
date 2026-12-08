import { useEffect, useState } from "react";
import { Button, Dialog as GlisseDialog } from "glisse";

import { useT } from "../../i18n";
import { useIsMobile } from "@/lib/use-is-mobile";

/**
 * 03w2 重命名对话框单源（v1.4 批4）。iOS 居中 Alert 形制：两端同款居中（03w2 pin④
 * 「iPad/Mac = 同款居中 Alert」），不分流 MobileSheet——与 03y/03w3 的容器分流不同。
 * 预填全选 + 回车确认；重名即时行内提示（红字禁用 / 合法且已改名显示 ✓ 可用，pin③）。
 * mutation 留调用方（onSubmit(newName)——renameMutation + invalidate 在调用方已有）。
 */
export function RenameDialog({
  open,
  onOpenChange,
  initialName,
  siblings,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName: string;
  siblings: string[];
  onSubmit: (newName: string) => void;
}) {
  const { t } = useT();
  // 双端同款居中 Alert（不分流 MobileSheet）——键盘推挤只在移动端存在，isMobile 条件拦
  // initial focus（桌面保持聚焦输入框的表单惯例）。
  const isMobile = useIsMobile();
  const [value, setValue] = useState(initialName);
  // 「DOM 就绪」用 ref callback 作 state（frontend-notes §14）：glisse 的 <dialog> 当前由
  // Dialog 组件直接渲染、打开时同步在场，但若上游改成延迟挂载 / portal，固定 setTimeout 会
  // 静默失效（焦点留在输入框 → 弹软键盘），且没有任何断言会红。改为节点就绪后再聚焦。
  const [dialogEl, setDialogEl] = useState<HTMLDialogElement | null>(null);
  // 打开时重置为当前名（同一挂载实例二次打开不残留上次输入）。用渲染期状态调整而非
  // useEffect：受控 input 若在挂载那一帧仍为空、effect 之后才填值，autoFocus 的 onFocus
  // select() 会落在空值上（实测 selection=[9,9] 只是光标挪到末尾，不再是「预填全选」）。
  // 渲染期 setState 让 dialog 首次渲染就带完整预填值，select() 才选得中。
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setValue(initialName);
  }
  // 移动端不得自动聚焦输入框：glisse Dialog 用原生 <dialog>.showModal()，浏览器打开时会按
  // 「对话框聚焦步骤」聚焦首个可聚焦元素——输入框聚焦会立刻弹出软键盘、与升起动画抢位
  // （原 Radix 版靠 onOpenAutoFocus preventDefault 拦下）。移动面 input 用
  // `autoFocus={!isMobile}`（React 的 autoFocus = 挂载时直接 .focus()，与 HTML 的
  // autofocus 属性不是一回事），所以这里只需在 DOM 就绪后把焦点移到 dialog 本体——
  // 焦点离开 input 时软键盘尚未合成（实测有效）。dialogEl 是 glisse 转发的 <dialog>
  // 节点（ref callback 作 state，§14），节点尚未挂载时不启动。
  useEffect(() => {
    if (!open || !isMobile || !dialogEl) return;
    const id = window.setTimeout(() => {
      dialogEl.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(id);
  }, [open, isMobile, dialogEl]);

  const trimmed = value.trim();
  // 确认可用 = 已改名 + 不重名；未改名禁用（无语义操作，形制保持）。
  const canSubmit = trimmed.length > 0 && trimmed !== initialName && !siblings.includes(trimmed);
  const conflict = siblings.includes(trimmed);

  const submit = () => {
    if (!canSubmit) return;
    onOpenChange(false);
    onSubmit(trimmed);
  };

  // 双端居中 Alert = glisse Dialog（原生 top layer + 玻璃材质）；移动端只拦输入框 autoFocus
  //（键盘推挤与动画的既有处理），不再分流 MobileSheet（03w2 pin④ 形制不变）。
  return (
    <GlisseDialog
      actions={
        <>
          <Button onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
          <Button disabled={!canSubmit} onClick={submit} tint="var(--primary)" variant="filled">
            {t("files.rename")}
          </Button>
        </>
      }
      description={t("files.renameDesc")}
      onOpenChange={onOpenChange}
      open={open}
      ref={setDialogEl}
      title={t("files.rename")}
    >
      <div className="kfield mono text-left">
        <input
          aria-label={t("files.rename")}
          autoComplete="off"
          autoFocus={!isMobile}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          type="text"
          value={value}
        />
      </div>
      <div className="mt-1 min-h-4 text-left text-footnote">
        {conflict ? (
          <span className="text-error">{t("files.nameExists")}</span>
        ) : canSubmit ? (
          <span className="text-success">{t("files.nameOk")}</span>
        ) : null}
      </div>
    </GlisseDialog>
  );
}
