import { type CSSProperties, useState } from "react";
import { Button, Dialog as GlisseDialog, Input as GlisseInput } from "glisse";

import { useT } from "../../i18n";
import { useIsMobile } from "@/lib/use-is-mobile";
import { useMobileDialogFocus } from "../shell/dialog-focus";
import { glisseDialogBodyClassName } from "../shell/shell-primitives";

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
  // 打开时重置为当前名（同一挂载实例二次打开不残留上次输入）。用渲染期状态调整而非
  // useEffect：受控 input 若在挂载那一帧仍为空、effect 之后才填值，autoFocus 的 onFocus
  // select() 会落在空值上（实测 selection=[9,9] 只是光标挪到末尾，不再是「预填全选」）。
  // 渲染期 setState 让 dialog 首次渲染就带完整预填值，select() 才选得中。
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setValue(initialName);
  }
  // 移动端不得自动聚焦输入框——键盘不随浮层升起一起弹（2026-10-04 用户拍板）。
  // 与 prompt / new-item 同源，统一走 `useMobileDialogFocus`（shim 单点维护）。
  const dialogRef = useMobileDialogFocus(open);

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
      ref={dialogRef}
      title={t("files.rename")}
    >
      <div className={glisseDialogBodyClassName}>
        {/* 2026-12-09 用户裁决：Dialog 内单行输入统一 glisse Input 原生形制（40/20 胶囊 +
            玻璃），与 prompt 同款。文件名沿用 mono 字号 13（--lg-control-font 变量注入，
            glisse 的 input font: inherit 吃到）。 */}
        <GlisseInput
          aria-label={t("files.rename")}
          autoFocus={!isMobile}
          className="font-mono"
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          onValueChange={setValue}
          style={{ "--lg-control-font": "var(--text-footnote)" } as CSSProperties}
          value={value}
        />
        <div className="mt-1 min-h-4 text-left text-footnote">
          {conflict ? (
            <span className="text-error">{t("files.nameExists")}</span>
          ) : canSubmit ? (
            <span className="text-success">{t("files.nameOk")}</span>
          ) : null}
        </div>
      </div>
    </GlisseDialog>
  );
}
