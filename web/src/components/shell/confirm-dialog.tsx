import { useCallback, useRef, useState } from "react";
import { Button, Dialog as GlisseDialog } from "glisse";

import { SHEET_UNMOUNT_DELAY_MS } from "./mobile-sheet";

export type ConfirmTone = "danger" | "accent" | "default";

export type ConfirmConfig = {
  cancelLabel: string;
  confirmLabel: string;
  message: string;
  title: string;
  tone: ConfirmTone;
};

type PendingConfirm = ConfirmConfig & {
  resolve: (value: boolean) => void;
  /** 本轮 confirm 序号：延迟卸载只清同一轮，窗口期内重开新 confirm 不误删。 */
  seq: number;
};

export function useConfirm() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [open, setOpen] = useState(false);
  const resolveRef = useRef<((value: boolean) => void) | null>(null);
  const seqRef = useRef(0);

  const confirm = useCallback((config: ConfirmConfig) => {
    return new Promise<boolean>((resolve) => {
      seqRef.current += 1;
      resolveRef.current = resolve;
      setPending({ ...config, resolve, seq: seqRef.current });
      setOpen(true);
    });
  }, []);

  const settle = useCallback((value: boolean) => {
    resolveRef.current?.(value);
    resolveRef.current = null;
    setOpen(false);
    const seq = seqRef.current;
    // 延迟清 pending：glisse Dialog 走原生 <dialog>，关闭是 rAF 弹簧退场（SHEET_UNMOUNT_DELAY_MS
    // 覆盖两端），等它收起再卸载。
    setTimeout(() => {
      setPending((p) => (p?.seq === seq ? null : p));
    }, SHEET_UNMOUNT_DELAY_MS);
  }, []);

  const handleConfirm = useCallback(() => settle(true), [settle]);
  const handleCancel = useCallback(() => settle(false), [settle]);

  const holder = pending ? (
    <ConfirmDialog
      cancelLabel={pending.cancelLabel}
      confirmLabel={pending.confirmLabel}
      message={pending.message}
      open={open}
      title={pending.title}
      tone={pending.tone}
      onCancel={handleCancel}
      onConfirm={handleConfirm}
    />
  ) : null;

  return { confirm, holder };
}

/**
 * 受控确认框壳（浮层单源）：`useConfirm` 的命令式路径与外部受控场景（如 pi 扩展 UI 的
 * confirm 请求）共用同一形制，关闭策略/材质/危险档只此一份（design review P2）。
 * `dialogRef` 供移动端 focus shim（`useMobileDialogFocus`）使用。
 */
export function ConfirmDialog({
  cancelLabel,
  confirmLabel,
  dialogRef,
  message,
  onCancel,
  onConfirm,
  open,
  title,
  tone,
}: ConfirmConfig & {
  onCancel: () => void;
  onConfirm: () => void;
  open: boolean;
  dialogRef?: (node: HTMLDialogElement | null) => void;
}) {
  // 双端同款 = glisse Dialog（原生 top layer + 玻璃材质，一问一答的 alert 语义）。
  // 2026-12-08 浮层对齐批：移动端的底部 action sheet 分支删除——「除非承载复杂内容，
  // 否则不用 sheet」，确认框是最纯粹的「一问一答」（HIG alerts：iOS 的确认也是居中）。
  // 破坏性确认不可被动关闭（HIG alerts：Esc / 点遮罩不消弹，必须显式选一个按钮）——
  // glisse `dismissible={false}` 同时给出 `role="alertdialog"`；普通确认保留默认（可 Esc 取消）。
  return (
    <GlisseDialog
      actions={
        <>
          <Button onClick={onCancel}>{cancelLabel}</Button>
          <Button
            destructive={tone === "danger"}
            onClick={onConfirm}
            // 三档语义与旧 ActionButton 对齐：accent = 主操作（filled 主蓝）；default = 中性
            // 确认（玻璃默认档，对应旧 tone="default" 的灰底）；danger = destructive 红。
            // 主蓝走 app token（--c-primary #007aff），不吃 glisse 自带的 --lg-fill
            // #0088ff——与仓库其余 glisse 主按钮（Git 提交/推送）同一口径，全站只有一个主蓝。
            // 危险档交给 `destructive`（glisse 自带红 #ff383c 与 --c-danger #ff3b30 肉眼无差），
            // 不叠 tint，避免两个红源并存。
            tint={tone === "accent" ? "var(--primary)" : undefined}
            variant={tone === "accent" ? "filled" : undefined}
          >
            {confirmLabel}
          </Button>
        </>
      }
      description={message}
      dismissible={tone === "danger" ? false : undefined}
      onOpenChange={(next) => !next && onCancel()}
      open={open}
      ref={dialogRef}
      title={title}
    />
  );
}
