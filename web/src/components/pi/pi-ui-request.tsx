import { useState } from "react";
import { Button, Dialog as GlisseDialog, Input as GlisseInput, Modal as GlisseModal } from "glisse";
import type { PiAgentUiPlan, PiAgentUiRequest } from "@agents-remote/shared";

import { splitUiRequestTitle } from "@/lib/pi-ui-title";
import { useIsMobile } from "@/lib/use-is-mobile";

import { useT } from "../../i18n";
import { MarkdownString } from "../markdown/MarkdownString";
import { ConfirmDialog as SharedConfirmDialog } from "../shell/confirm-dialog";
import { useMobileDialogFocus } from "../shell/dialog-focus";
import { MobileSheet } from "../shell/mobile-sheet";
import { glisseDialogBodyClassName } from "../shell/shell-primitives";

/** 选项行（select 请求）：触屏 44 高 + 按压反馈（§31：只有 hover 的触屏零反馈）。 */
const piUiOptionClasses =
  "min-h-11 w-full cursor-pointer rounded-input px-3 py-2 text-left text-subhead text-on-surface transition-colors hover:bg-on-surface/5 active:bg-on-surface/10";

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
  const isMobile = useIsMobile();
  const { t, dialogRef, cancel } = useRequestShell(open, request, onRespond);
  // pi-keeper 的权限卡 / 模式选择把「标题 + 命令预览 + 提示」塞进多行 title：
  // 第一行作弹窗标题，余下按原格式（缩进/换行有意义）落正文 pre 块（HTML 普通节点折叠换行）。
  const { title: titleLine, detail } = splitUiRequestTitle(request.title);
  const title = titleLine || t("pi.uiRequestPending");
  // 容器按内容复杂度分流（design review P2，批次 10 扩为「带计划正文也算复杂内容」）：
  // ≤3 个短选项 = 一问一答 Alert；更长列表（pi-kit 审批/选择器）或 plan 审批（长 Markdown
  // 正文，Alert 恒 300px 装不下）走 Modal（桌面）/ Sheet（移动），操作行固定不随滚。
  const wide = Boolean(request.plan) || request.options.length > 3;
  const detailBlock = detail ? (
    <pre className="mb-2 max-h-52 overflow-y-auto rounded-input bg-on-surface/5 px-2.5 py-2 text-footnote whitespace-pre-wrap break-words text-on-surface-soft leading-relaxed">
      {detail}
    </pre>
  ) : null;
  // plan 批准（pi-keeper exit_plan_mode）：正文在计划文件里、服务端随请求补读（api
  // attachPlan），不补则用户只能看见选项 = 盲批。MarkdownString 与 Claude 计划卡同源。
  // 带 plan 的请求恒走宽容器（见上 `wide`）→ 正文随容器整体滚动，不套内层 max-height
  // （frontend-notes §48：Sheet body 自带 overflow，双层滚动互卡）。
  const planBlock = request.plan ? (
    <PlanBlock plan={request.plan} truncatedLabel={t("pi.uiRequestPlanTruncated")} />
  ) : null;
  // 选项行 = 原生 button 列表（逐项 Tab / Enter 可达；触屏 44 高 + 按压反馈）。
  const options = (
    <div className="flex flex-col gap-1" data-pi-ui-options="true">
      {request.options.map((option) => (
        <button
          key={option}
          type="button"
          className={piUiOptionClasses}
          onClick={() => onRespond({ id: request.id, value: option })}
        >
          {option}
        </button>
      ))}
    </div>
  );
  if (wide) {
    const footer = <Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>;
    if (isMobile) {
      return (
        <MobileSheet onOpenChange={(next) => !next && cancel()} open={open} title={title}>
          <div className="pb-2">
            {detailBlock}
            {planBlock}
            {options}
            <div className="kbtns">
              <button className="c cursor-pointer" onClick={cancel} type="button">
                {t("pi.uiRequestCancel")}
              </button>
            </div>
          </div>
        </MobileSheet>
      );
    }
    return (
      <GlisseModal
        closeButton={false}
        footer={footer}
        onOpenChange={(next) => !next && cancel()}
        open={open}
        title={title}
      >
        {detailBlock}
        {planBlock}
        {options}
      </GlisseModal>
    );
  }
  return (
    <GlisseDialog
      actions={<Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>}
      onOpenChange={(next) => !next && cancel()}
      open={open}
      ref={dialogRef}
      title={title}
    >
      <div className={glisseDialogBodyClassName}>
        {detailBlock}
        {options}
      </div>
    </GlisseDialog>
  );
}

/** 计划正文区：路径 caption + Markdown 正文 + 截断提示（只出现在宽容器里，
 *  滚动由 Sheet/Modal 容器承担，见 SelectDialog 的 `wide`）。 */
function PlanBlock({ plan, truncatedLabel }: { plan: PiAgentUiPlan; truncatedLabel: string }) {
  return (
    <div className="mb-2" data-pi-ui-plan="true">
      <div className="mb-1 text-caption break-all text-on-surface-muted">{plan.path}</div>
      <div className="rounded-input bg-on-surface/5 px-2.5 py-2">
        <MarkdownString text={plan.content} />
      </div>
      {plan.truncated ? (
        <div className="mt-1 text-caption text-on-surface-muted">{truncatedLabel}</div>
      ) : null}
    </div>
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
  // 共享 ConfirmDialog 单源（design review P2）：协议无 danger 标记 → 中性档。
  return (
    <SharedConfirmDialog
      cancelLabel={t("pi.uiRequestCancel")}
      confirmLabel={t("pi.uiRequestConfirm")}
      dialogRef={dialogRef}
      // 协议里 confirm 的 message 可缺省（只有标题的场景）：空串让 glisse 省掉描述行。
      message={request.message ?? ""}
      onCancel={cancel}
      onConfirm={() => onRespond({ id: request.id, confirmed: true })}
      open={open}
      title={title}
      tone="default"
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
  const { t, cancel, title } = useRequestShell(open, request, onRespond);
  const [value, setValue] = useState(request.prefill ?? "");
  const submit = () => onRespond({ id: request.id, value });
  // 多行编辑 = 复杂内容（design review P1）：Alert 的 300px 装不下；移动 Sheet /
  // 桌面 Modal 分流（同一表单容器先例见添加 MCP）。字段走 `.kfield` 单源（复杂表单
  // 字段档，不再用搜索框填充色 `bg-fill-search`）。
  const field = (
    <textarea
      aria-label={title}
      autoFocus={!isMobile}
      className="kfield mono plain h-auto min-h-40 cursor-text items-start py-2"
      onChange={(e) => setValue(e.target.value)}
      rows={8}
      value={value}
    />
  );
  const footer = (
    <>
      <Button onClick={cancel}>{t("pi.uiRequestCancel")}</Button>
      <Button onClick={submit} tint="var(--primary)" variant="filled">
        {t("pi.uiRequestSubmit")}
      </Button>
    </>
  );
  if (isMobile) {
    return (
      <MobileSheet onOpenChange={(next) => !next && cancel()} open={open} title={title}>
        <div className="pb-2">
          {field}
          <div className="kbtns">
            <button className="c cursor-pointer" onClick={cancel} type="button">
              {t("pi.uiRequestCancel")}
            </button>
            <button className="p cursor-pointer" onClick={submit} type="button">
              {t("pi.uiRequestSubmit")}
            </button>
          </div>
        </div>
      </MobileSheet>
    );
  }
  return (
    <GlisseModal
      closeButton={false}
      footer={footer}
      onOpenChange={(next) => !next && cancel()}
      open={open}
      title={title}
    >
      {field}
    </GlisseModal>
  );
}
