import { useCallback, useRef, useState } from "react";
import { Button, Dialog as GlisseDialog, Input as GlisseInput } from "glisse";

import { useIsMobile } from "@/lib/use-is-mobile";

import { useMobileDialogFocus } from "./dialog-focus";
import { SHEET_UNMOUNT_DELAY_MS } from "./mobile-sheet";
import { glisseDialogBodyClassName } from "./shell-primitives";

type PromptConfig = {
  cancelLabel: string;
  confirmLabel: string;
  /** 预填值（如改名时填入当前 displayName）；缺失则空 input。 */
  initialValue?: string;
  placeholder?: string;
  title: string;
  tone?: "accent" | "default";
};

type PendingPrompt = PromptConfig & {
  resolve: (value: string | null) => void;
  /** 本轮 prompt 序号：延迟卸载只清同一轮，窗口期内重开新 prompt 不误删。 */
  seq: number;
};

export function usePromptDialog() {
  const [pending, setPending] = useState<PendingPrompt | null>(null);
  const [open, setOpen] = useState(false);
  const resolveRef = useRef<((value: string | null) => void) | null>(null);
  const seqRef = useRef(0);

  const prompt = useCallback((config: PromptConfig) => {
    return new Promise<string | null>((resolve) => {
      seqRef.current += 1;
      resolveRef.current = resolve;
      setPending({ ...config, resolve, seq: seqRef.current });
      setOpen(true);
    });
  }, []);

  const settle = useCallback((value: string | null) => {
    resolveRef.current?.(value);
    resolveRef.current = null;
    setOpen(false);
    const seq = seqRef.current;
    // 延迟清 pending：移动分支的 MobileSheet 卸载会截断退场动画（SHEET_UNMOUNT_DELAY_MS）；
    // 桌面分支 glisse Dialog 走原生 <dialog>，关闭由 open 属性驱动，同样等它收起再卸载。
    setTimeout(() => {
      setPending((p) => (p?.seq === seq ? null : p));
    }, SHEET_UNMOUNT_DELAY_MS);
  }, []);

  const handleConfirm = useCallback(
    (value: string) => {
      settle(value.trim());
    },
    [settle],
  );

  const handleCancel = useCallback(() => settle(null), [settle]);

  const holder = pending ? (
    <PromptDialog
      cancelLabel={pending.cancelLabel}
      confirmLabel={pending.confirmLabel}
      initialValue={pending.initialValue}
      open={open}
      placeholder={pending.placeholder}
      title={pending.title}
      tone={pending.tone}
      onCancel={handleCancel}
      onConfirm={handleConfirm}
    />
  ) : null;

  return { holder, prompt };
}

function PromptDialog({
  cancelLabel,
  confirmLabel,
  initialValue,
  onCancel,
  onConfirm,
  open,
  placeholder,
  title,
  tone = "accent",
}: PromptConfig & { onCancel: () => void; onConfirm: (value: string) => void; open: boolean }) {
  const isMobile = useIsMobile();
  // 受控值提升到组件层（原实现由 hook 在确认时 querySelector 读 DOM）：两端 `.kfield`
  // 共用同一份值，回车/按钮都直接回传，不再依赖 data-prompt-input。
  // 重开时用渲染期状态调整同步预填值（同 RenameDialog）：若等 useEffect 才填，autoFocus 的
  // onFocus select() 会落在空值上，预填值不再全选。
  const [value, setValue] = useState(initialValue ?? "");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setValue(initialValue ?? "");
  }
  // 移动端不得自动聚焦输入框：glisse Dialog 走原生 <dialog>.showModal()，浏览器打开时
  // 会聚焦首个可聚焦元素——输入框一聚焦就立刻弹软键盘、与升起动画抢位。shim 统一在
  // `useMobileDialogFocus`（同 RenameDialog，2026-10-04 用户拍板「输入是用户的行为」）。
  const dialogRef = useMobileDialogFocus(open);

  // 一端一问一答 = glisse Dialog（iOS 居中 Alert 语义，双端同款，不再分流底部 sheet）。
  // 字段 = glisse Input（2026-12-09 用户裁决：想看 glisse 原生形制——40 高 / 圆角 size/2
  // 派生的胶囊 + 玻璃材质；此前 `.kfield` 38/14 是为与 RenameDialog 对齐的过渡档）。
  // glisse Input 把剩余 props 透传到原生 input，onKeyDown/onFocus/aria-label 照常落。
  return (
    <GlisseDialog
      actions={
        <>
          <Button onClick={onCancel}>{cancelLabel}</Button>
          <Button
            onClick={() => onConfirm(value)}
            // 与 confirm-dialog 同口径：只有 accent 档才是主操作（filled 主蓝）；default 档保持
            // glisse 玻璃默认（对应旧 ActionButton tone="default" 的中性底）。
            tint={tone === "accent" ? "var(--primary)" : undefined}
            variant={tone === "accent" ? "filled" : undefined}
          >
            {confirmLabel}
          </Button>
        </>
      }
      onOpenChange={(next) => !next && onCancel()}
      open={open}
      ref={dialogRef}
      title={title}
    >
      <div className={glisseDialogBodyClassName}>
        <GlisseInput
          // aria-label 与 title 同口径：既是 a11y 标签，也是探针/测试的稳定锚点
          // （不随 i18n placeholder 文案漂移）。
          aria-label={title}
          autoFocus={!isMobile}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") onConfirm(value);
          }}
          onValueChange={setValue}
          placeholder={placeholder}
          value={value}
        />
      </div>
    </GlisseDialog>
  );
}
