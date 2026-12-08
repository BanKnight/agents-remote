import { useCallback, useRef, useState } from "react";
import { Button, Dialog as GlisseDialog } from "glisse";

import { useIsMobile } from "@/lib/use-is-mobile";

import { shellSurfaceClasses } from "./shell-primitives";
import { MobileSheet, SHEET_UNMOUNT_DELAY_MS } from "./mobile-sheet";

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
  // 受控值提升到组件层（原实现由 hook 在确认时 querySelector 读 DOM）：桌面 `.kfield`
  // 与移动 raw input 共用同一份值，回车/按钮都直接回传，不再依赖 data-prompt-input。
  // 重开时用渲染期状态调整同步预填值（同 RenameDialog）：若等 useEffect 才填，autoFocus 的
  // onFocus select() 会落在空值上，预填值不再全选。
  const [value, setValue] = useState(initialValue ?? "");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setValue(initialValue ?? "");
  }
  const inputClassName =
    "mt-3 w-full rounded-lg border border-neutral-line bg-surface-inset px-3 py-2 text-sm text-on-surface placeholder:text-on-surface-muted/60 focus:border-primary focus:outline-none";

  if (isMobile) {
    // iOS 底部 sheet with input：shd 标题（对齐 03 原型，§6.12n）+ 输入 + 竖排全宽按钮。
    const confirmToneText = tone === "accent" ? "text-primary" : "text-on-surface-soft";
    return (
      <MobileSheet onOpenChange={(next) => !next && onCancel()} open={open} title={title}>
        <div className="flex flex-col gap-2">
          {/* 移动面不 autoFocus（MobileSheet 基座统一拦 initial focus：键盘与升起动画
              同时唤起打架，2026-10-04 用户拍板「输入是用户的行为」）；桌面面保留 autoFocus
              （无键盘推挤，表单惯例）。 */}
          <input
            // aria-label 与桌面 `.kfield` 输入同口径（title 即本 prompt 的语义标签）：
            // 既是 a11y 标签，也是探针/测试的稳定锚点（不随 i18n placeholder 文案漂移）。
            aria-label={title}
            className={inputClassName}
            placeholder={placeholder}
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter") onConfirm(value);
            }}
          />
          <button
            className={`mt-2 flex min-h-[48px] w-full items-center justify-center rounded-xl text-sm font-semibold transition active:bg-on-surface/5 ${shellSurfaceClasses.workspace} ${confirmToneText}`}
            onClick={() => onConfirm(value)}
            type="button"
          >
            {confirmLabel}
          </button>
          <button
            className={`flex min-h-[48px] w-full items-center justify-center rounded-xl text-sm font-semibold transition active:bg-on-surface/5 ${shellSurfaceClasses.workspace} text-on-surface-muted`}
            onClick={onCancel}
            type="button"
          >
            {cancelLabel}
          </button>
        </div>
      </MobileSheet>
    );
  }

  // 桌面 = glisse Dialog（原生 top layer + 玻璃材质）+ 项目 `.kfield` 字段；
  // 移动端仍是 MobileSheet + raw input（键盘推挤与升起动画的既有处理不动）。
  // 字段不用 glisse Input：其圆角由 size/2 派生（40 高 → 20 胶囊），无法对齐项目
  // input 档 14（design_spec §7.7/§7.8）；`.kfield` 与 RenameDialog 同源。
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
      title={title}
    >
      <div className="kfield text-left">
        <input
          aria-label={title}
          autoComplete="off"
          autoFocus
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") onConfirm(value);
          }}
          placeholder={placeholder}
          type="text"
          value={value}
        />
      </div>
    </GlisseDialog>
  );
}
