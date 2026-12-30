import { useT } from "../../i18n";
import { chatEntryPaddingClasses } from "../shell/shell-primitives";
import { CollapsibleSection } from "./collapsible-section";
import { ToolHead, type ToolHeadStatus } from "./tool-head";

// HookCard — one hook_started + hook_response pair (matched by hook_id in
// normalizeChatStream) rendered as a single default-collapsed card. Mirrors
// compact-block's density: a ToolHead header carries the hook identity and
// status (brightness scheme), the collapsed body hides the hook's JSON output,
// which is usually internal state (often `suppressOutput`).
//
// Status is derived inline (not via the routes-layer deriveStatus) so this
// component stays self-contained: outcome pending → running, "success" →
// completed, anything else → error.
function formatHookOutput(output: string | undefined): string | null {
  if (output == null || output === "") return null;
  try {
    return JSON.stringify(JSON.parse(output), null, 2);
  } catch {
    return output;
  }
}

export function HookCard({ custom }: { custom?: Record<string, unknown> }) {
  const { t } = useT();

  const hookName = (custom?.hookName as string | undefined) ?? "hook";
  const outcome = custom?.outcome as string | undefined;
  const output = formatHookOutput(custom?.output as string | undefined);
  const stderr = (custom?.stderr as string | undefined) || null;

  const status: ToolHeadStatus =
    outcome == null ? "running" : outcome === "success" ? "completed" : "error";

  const header = (
    <div className="flex items-center gap-1.5 text-caption min-w-0">
      <ToolHead
        icon="hook"
        status={status}
        badge={t("claude.hook.title")}
        badgeClassName="bg-assistant/15 text-assistant-soft"
        detail={hookName}
        detailClassName="font-mono text-micro font-normal text-on-surface-muted"
      />
    </div>
  );

  const body =
    output || stderr ? (
      <div className="space-y-2">
        {output ? (
          <pre className="max-h-48 overflow-x-auto whitespace-pre-wrap break-all text-caption text-on-surface-soft">
            {output}
          </pre>
        ) : null}
        {stderr ? (
          <pre className="max-h-32 overflow-x-auto whitespace-pre-wrap break-all text-caption text-error-text">
            {stderr}
          </pre>
        ) : null}
      </div>
    ) : null;

  // No body while running (hook_started only, no output yet) → render the
  // header plain, without a collapsible toggle that would expand to nothing.
  return (
    <div className="w-full rounded-input border border-assistant-deep/30 bg-assistant-deep/10">
      {body ? (
        <CollapsibleSection padded defaultExpanded={false} header={header}>
          {body}
        </CollapsibleSection>
      ) : (
        <div className={`flex min-w-0 items-center touch:min-h-11 ${chatEntryPaddingClasses}`}>
          {header}
        </div>
      )}
    </div>
  );
}
