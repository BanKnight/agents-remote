import { useState } from "react";
import { Button, Dialog as GlisseDialog, Input as GlisseInput } from "glisse";
import type { PiAgentUiRequest } from "@agents-remote/shared";

import { useIsMobile } from "@/lib/use-is-mobile";

import { useT } from "../../i18n";
import { useMobileDialogFocus } from "../shell/dialog-focus";
import { glisseDialogBodyClassName } from "../shell/shell-primitives";

export type PiUiResponse = {
  id: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
};

/**
 * 阻塞型扩展 UI 请求的应答面（M3）：`select` / `confirm` / `input` / `editor` → glisse
 * Dialog（双端同一形制，iOS 居中 alert 语义）。一次只呈现队首：pi 的扩展 UI 是阻塞
 * 语义（扩展在前一条 resolved 后才发下一条），重连时服务端一次补发全部 pending。
 * 关闭（Esc / 点遮罩）= cancelled——扩展收到 cancelled 自行处理，取消永远在安全侧。
 */
export function PiUiRequestDialog({
  requests,
  onRespond,
}: {
  requests: PiAgentUiRequest[];
  onRespond: (response: PiUiResponse) => void;
}) {
  // 常驻挂载：队列空即卸载会截断 glisse Dialog 的原生 <dialog> 退场 spring
  // （frontend-notes §9/§54 同族）。保留最后一条，open 跟随队列是否非空。
  const [lastShown, setLastShown] = useState<PiAgentUiRequest | null>(null);
  const head = requests[0] ?? null;
  if (head && head.id !== lastShown?.id) setLastShown(head);
  const shown = head ?? lastShown;
  if (!shown) return null;
  // key = 请求 id：换请求即重挂，表单值随新请求的 prefill 重建。
  return (
    <RequestDialog key={shown.id} open={Boolean(head)} request={shown} onRespond={onRespond} />
  );
}

function RequestDialog({
  open,
  request,
  onRespond,
}: {
  open: boolean;
  request: PiAgentUiRequest;
  onRespond: (response: PiUiResponse) => void;
}) {
  switch (request.method) {
    case "select":
      return <SelectDialog open={open} request={request} onRespond={onRespond} />;
    case "confirm":
      return <ConfirmDialog open={open} request={request} onRespond={onRespond} />;
    case "input":
      return <InputDialog open={open} request={request} onRespond={onRespond} />;
    case "editor":
      return <EditorDialog open={open} request={request} onRespond={onRespond} />;
  }
}

/** Dialog 外壳的共用件：取消语义 + 标题兜底（扩展可能不给 title）。 */
function useRequestShell(
  open: boolean,
  request: PiAgentUiRequest,
  onRespond: (r: PiUiResponse) => void,
) {
  const { t } = useT();
  const dialogRef = useMobileDialogFocus(open);
  const cancel = () => onRespond({ id: request.id, cancelled: true });
  const title = request.title.trim() || t("pi.uiRequestPending");
  return { t, dialogRef, cancel, title };
}

function SelectDialog({
  open,
  request,
  onRespond,
}: {
  open: boolean;
  request: Extract<PiAgentUiRequest, { method: "select" }>;
  onRespond: (response: PiUiResponse) => void;
}) {
  const { t, dialogRef, cancel, title } = useRequestShell(open, request, onRespond);
  return (
    <GlisseDialog
      actions={<Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>}
      onOpenChange={(next) => !next && cancel()}
      open={open}
      ref={dialogRef}
      title={title}
    >
      <div className={glisseDialogBodyClassName}>
        {/* 选项行 = 原生 button 列表（逐项 Tab / Enter 可达；触屏 44 高）。 */}
        <div className="flex flex-col gap-1" data-pi-ui-options="true">
          {request.options.map((option) => (
            <button
              key={option}
              type="button"
              className="min-h-11 w-full rounded-input px-3 py-2 text-left text-body text-on-surface transition-colors hover:bg-on-surface/5"
              onClick={() => onRespond({ id: request.id, value: option })}
            >
              {option}
            </button>
          ))}
        </div>
      </div>
    </GlisseDialog>
  );
}

function ConfirmDialog({
  open,
  request,
  onRespond,
}: {
  open: boolean;
  request: Extract<PiAgentUiRequest, { method: "confirm" }>;
  onRespond: (response: PiUiResponse) => void;
}) {
  const { t, dialogRef, cancel, title } = useRequestShell(open, request, onRespond);
  return (
    <GlisseDialog
      actions={
        <>
          <Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>
          <Button
            onClick={() => onRespond({ id: request.id, confirmed: true })}
            tint="var(--primary)"
            variant="filled"
          >
            {t("pi.uiRequestConfirm")}
          </Button>
        </>
      }
      description={request.message}
      onOpenChange={(next) => !next && cancel()}
      open={open}
      ref={dialogRef}
      title={title}
    />
  );
}

function InputDialog({
  open,
  request,
  onRespond,
}: {
  open: boolean;
  request: Extract<PiAgentUiRequest, { method: "input" }>;
  onRespond: (response: PiUiResponse) => void;
}) {
  const isMobile = useIsMobile();
  const { t, dialogRef, cancel, title } = useRequestShell(open, request, onRespond);
  const [value, setValue] = useState("");
  const submit = () => onRespond({ id: request.id, value });
  return (
    <GlisseDialog
      actions={
        <>
          <Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>
          <Button onClick={submit} tint="var(--primary)" variant="filled">
            {t("pi.uiRequestSubmit")}
          </Button>
        </>
      }
      onOpenChange={(next) => !next && cancel()}
      open={open}
      ref={dialogRef}
      title={title}
    >
      <div className={glisseDialogBodyClassName}>
        <GlisseInput
          aria-label={title}
          autoFocus={!isMobile}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          onValueChange={setValue}
          placeholder={request.placeholder}
          value={value}
        />
      </div>
    </GlisseDialog>
  );
}

function EditorDialog({
  open,
  request,
  onRespond,
}: {
  open: boolean;
  request: Extract<PiAgentUiRequest, { method: "editor" }>;
  onRespond: (response: PiUiResponse) => void;
}) {
  const isMobile = useIsMobile();
  const { t, dialogRef, cancel, title } = useRequestShell(open, request, onRespond);
  const [value, setValue] = useState(request.prefill ?? "");
  const submit = () => onRespond({ id: request.id, value });
  return (
    <GlisseDialog
      actions={
        <>
          <Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>
          <Button onClick={submit} tint="var(--primary)" variant="filled">
            {t("pi.uiRequestSubmit")}
          </Button>
        </>
      }
      onOpenChange={(next) => !next && cancel()}
      open={open}
      ref={dialogRef}
      title={title}
    >
      <div className={glisseDialogBodyClassName}>
        <textarea
          aria-label={title}
          autoFocus={!isMobile}
          className="min-h-40 w-full resize-y rounded-input bg-fill-search px-3 py-2 text-body text-on-surface outline-none placeholder:text-on-surface-muted"
          onChange={(e) => setValue(e.target.value)}
          rows={8}
          value={value}
        />
      </div>
    </GlisseDialog>
  );
}
