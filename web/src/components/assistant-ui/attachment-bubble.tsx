import { type ReactNode } from "react";
import { useT } from "../../i18n";
import type { TranslationKey } from "../../i18n/types";
import { CollapsibleSection } from "./collapsible-section";
import { ToolHead } from "./tool-head";

// ── Config map ──────────────────────────────────────────────────────────
//
// Each subtype maps to an icon + i18n label key, with optional
// badge (inline text next to label) and body (expandable content).
// When body is null, the bubble renders as a single non-collapsible line.
// accent signals an error subtype (badge renders red instead of cyan).

export type AttachmentBubbleConfig = {
  icon: string;
  labelKey: TranslationKey;
  badge?: (raw: Record<string, unknown>) => string | null;
  body?: (raw: Record<string, unknown>) => ReactNode | null;
  accent?: string;
};

// queued_command.prompt (and potentially other attachment text fields) can arrive
// as either a plain string or a Claude content-block array. Coerce to a single
// string before rendering badges / snippets.
function attachmentTextValue(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const block of value as Array<Record<string, unknown>>) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (typeof block.content === "string") {
      parts.push(block.content);
    } else if (typeof block.content === "object" && block.content !== null) {
      const nested = attachmentTextValue(block.content);
      if (nested) parts.push(nested);
    }
  }
  return parts.length ? parts.join(" ") : null;
}

function fileBody(raw: Record<string, unknown>): ReactNode | null {
  const content = raw.attachment as Record<string, unknown> | undefined;
  const inner = content?.content as Record<string, unknown> | undefined;
  const fileData = inner?.file as Record<string, unknown> | undefined;
  const text = fileData?.content as string | undefined;
  if (!text) return null;
  const numLines = (fileData?.numLines as number) ?? (fileData?.totalLines as number);
  return (
    <div className="space-y-1">
      {numLines != null && (
        <div className="text-micro text-assistant-soft/50 font-mono">{numLines} lines</div>
      )}
      <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
        {text}
      </pre>
    </div>
  );
}

function editedTextBody(raw: Record<string, unknown>): ReactNode | null {
  const content = (raw.attachment as Record<string, unknown> | undefined)?.snippet as
    | string
    | undefined;
  if (content) {
    return (
      <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
        {content}
      </pre>
    );
  }
  // CLI 2.1.299+ 新形态：snippet 为空（无差异内容），语义信息移到顶层 rendered
  // 注入块（「文件在磁盘上被外部修改」提示）→ 降级消费 rendered。
  return renderedBody(raw);
}

function planFileBody(raw: Record<string, unknown>): ReactNode | null {
  const content = raw.attachment as Record<string, unknown> | undefined;
  const planContent = content?.planContent as string | undefined;
  if (!planContent) return null;
  return (
    <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
      {planContent}
    </pre>
  );
}

function hookStdioBody(raw: Record<string, unknown>): ReactNode | null {
  const content = raw.attachment as Record<string, unknown> | undefined;
  const stdout = (content?.stdout as string) ?? "";
  const stderr = (content?.stderr as string) ?? "";
  if (!stdout && !stderr) return null;
  return (
    <div className="space-y-1">
      {stdout && (
        <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-32">
          {stdout}
        </pre>
      )}
      {stderr && (
        <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-32 text-error-text">
          {stderr}
        </pre>
      )}
    </div>
  );
}

function hookContextBody(raw: Record<string, unknown>): ReactNode | null {
  const content = raw.attachment as Record<string, unknown> | undefined;
  const items = content?.content as string[] | undefined;
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className="space-y-1">
      {items.map((item, i) => (
        <pre
          key={`${item.slice(0, 40)}-${i}`}
          className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-32"
        >
          {item}
        </pre>
      ))}
    </div>
  );
}

function diagnosticsBody(raw: Record<string, unknown>): ReactNode | null {
  const content = raw.attachment as Record<string, unknown> | undefined;
  const files = content?.files as
    | Array<{
        uri?: string;
        diagnostics?: Array<{
          message?: string;
          severity?: string;
          range?: {
            start?: { line?: number; character?: number };
            end?: { line?: number; character?: number };
          };
          source?: string;
          code?: string;
        }>;
      }>
    | undefined;
  if (!files || files.length === 0) return null;
  const withDiagnostics = files.filter((f) => f.diagnostics && f.diagnostics.length > 0);
  if (withDiagnostics.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {withDiagnostics.map((file, fi) => {
        const fileKey = file.uri ?? `unknown-${fi}`;
        const filePath = file.uri?.replace(/^file:\/\//, "") ?? null;
        return (
          <div key={fileKey} className="space-y-0.5">
            {filePath && (
              <div className="text-micro text-assistant-soft/50 font-mono truncate">{filePath}</div>
            )}
            {file.diagnostics!.map((d, di) => (
              <div
                key={`${d.severity ?? "diag"}-${d.message?.slice(0, 30) ?? di}`}
                className="text-caption pl-1"
              >
                {d.severity && (
                  <span
                    className={
                      d.severity === "Error" ? "text-error-text" : "text-assistant-soft/60"
                    }
                  >
                    [{d.severity}]
                  </span>
                )}{" "}
                {d.range?.start?.line != null && (
                  <span className="opacity-50">
                    L{d.range.start.line}
                    {d.range.start.character != null ? `:${d.range.start.character}` : ""}:
                  </span>
                )}{" "}
                {d.message}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function selectedLinesBody(raw: Record<string, unknown>): ReactNode | null {
  const content = raw.attachment as Record<string, unknown> | undefined;
  const lines = content?.content as string | undefined;
  if (!lines) return null;
  return (
    <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
      {lines}
    </pre>
  );
}

// remote_session_change / environment（CLI 2.1.299+）的 rendered 注入块
//（envelope.rendered: {content:string}[]，CLI 渲染给模型的 system-reminder 文本）。
function renderedBody(raw: Record<string, unknown>): ReactNode | null {
  const rendered = raw.rendered as Array<{ content?: string }> | undefined;
  if (!Array.isArray(rendered)) return null;
  const text = rendered
    .map((block) => (typeof block?.content === "string" ? block.content : ""))
    .filter(Boolean)
    .join("\n\n");
  if (!text) return null;
  return (
    <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
      {text}
    </pre>
  );
}

// ── Config entries（每 subtype 一条）─────────────────────────────────────

export const ATTACHMENT_CONFIG: Record<string, AttachmentBubbleConfig> = {
  // Mode transitions — simple system bubble, no body
  plan_mode: { icon: "plan", labelKey: "claude.attachment.plan_mode" },
  plan_mode_exit: { icon: "plan", labelKey: "claude.attachment.plan_mode_exit" },
  plan_mode_reentry: { icon: "plan", labelKey: "claude.attachment.plan_mode_reentry" },
  auto_mode: { icon: "auto", labelKey: "claude.attachment.auto_mode" },
  auto_mode_exit: { icon: "auto", labelKey: "claude.attachment.auto_mode_exit" },

  // Files — collapsible bubbles
  file: {
    icon: "file",
    labelKey: "claude.attachment.file",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      return ((a?.displayPath as string) || (a?.filename as string)) ?? null;
    },
    body: fileBody,
  },
  edited_text_file: {
    icon: "edit",
    labelKey: "claude.attachment.edited_text_file",
    badge: (raw) => ((raw.attachment as Record<string, unknown>)?.filename as string) ?? null,
    body: editedTextBody,
  },
  compact_file_reference: {
    icon: "file",
    labelKey: "claude.attachment.compact_file_reference",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      return ((a?.displayPath as string) || (a?.filename as string)) ?? null;
    },
  },
  plan_file_reference: {
    icon: "plan",
    labelKey: "claude.attachment.plan_file_reference",
    badge: (raw) => ((raw.attachment as Record<string, unknown>)?.planFilePath as string) ?? null,
    body: planFileBody,
  },

  // Hooks — collapsible bubbles
  hook_success: {
    icon: "hook",
    labelKey: "claude.attachment.hook_success",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const name = (a?.hookName as string) ?? "";
      const exit = a?.exitCode != null ? `exit ${a.exitCode}` : "";
      const dur = a?.durationMs != null ? `${a.durationMs}ms` : "";
      return [name, exit, dur].filter(Boolean).join(" ") || null;
    },
    body: hookStdioBody,
  },
  hook_non_blocking_error: {
    icon: "hook",
    labelKey: "claude.attachment.hook_non_blocking_error",
    accent: "text-error-text",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const name = (a?.hookName as string) ?? "";
      const exit = a?.exitCode != null ? `exit ${a.exitCode}` : "";
      return [name, exit].filter(Boolean).join(" ") || null;
    },
    body: hookStdioBody,
  },
  hook_additional_context: {
    icon: "hook",
    labelKey: "claude.attachment.hook_additional_context",
    badge: (raw) => ((raw.attachment as Record<string, unknown>)?.hookName as string) ?? null,
    body: hookContextBody,
  },

  // Environment — single-line or collapsible
  date_change: {
    icon: "calendar",
    labelKey: "claude.attachment.date_change",
    badge: (raw) => ((raw.attachment as Record<string, unknown>)?.newDate as string) ?? null,
  },
  queued_command: {
    icon: "queue",
    labelKey: "claude.attachment.queued_command",
    badge: (raw) => {
      const prompt = (raw.attachment as Record<string, unknown>)?.prompt;
      const text = attachmentTextValue(prompt);
      return text ? text.slice(0, 60) : null;
    },
  },
  opened_file_in_ide: {
    icon: "file",
    labelKey: "claude.attachment.opened_file_in_ide",
    badge: (raw) => ((raw.attachment as Record<string, unknown>)?.filename as string) ?? null,
  },
  selected_lines_in_ide: {
    icon: "edit",
    labelKey: "claude.attachment.selected_lines_in_ide",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const start = a?.lineStart;
      const end = a?.lineEnd;
      return start != null ? (end != null ? `L${start}-L${end}` : `L${start}`) : null;
    },
    body: selectedLinesBody,
  },
  diagnostics: {
    icon: "search",
    labelKey: "claude.attachment.diagnostics",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const files = a?.files as Array<unknown> | undefined;
      return files ? `${files.length} files` : null;
    },
    body: diagnosticsBody,
  },
  goal_status: {
    icon: "goal",
    labelKey: "claude.attachment.goal_status",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const met = a?.met;
      const condition = a?.condition as string | undefined;
      if (met === false) {
        return condition ? `incomplete: ${condition}` : "incomplete";
      }
      return condition ? `condition: ${condition}` : null;
    },
  },

  // Remote session / environment（CLI 2.1.299+）— collapsible rendered 注入内容
  remote_session_change: {
    icon: "globe",
    labelKey: "claude.attachment.remote_session_change",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const attribution = (a?.pr as string) ?? (a?.commit as string) ?? (a?.url as string);
      return attribution ? attribution.slice(0, 60) : null;
    },
    body: renderedBody,
  },
  environment: {
    icon: "terminal",
    labelKey: "claude.attachment.environment",
    badge: (raw) => {
      const a = raw.attachment as Record<string, unknown>;
      const snapshot = a?.snapshot as { workingDirectory?: string } | undefined;
      const cwd = snapshot?.workingDirectory;
      return cwd ? cwd.split("/").pop() || cwd : null;
    },
    body: renderedBody,
  },

  // 注入类（CLI 2.1.299+ 真实会话高频帧，2026-11-04 逐个收编——此前落裸 ToolHead
  // 「未处理」形态，把默认气泡的区分信号淹没）
  agent_listing_delta: {
    icon: "task",
    labelKey: "claude.attachment.agent_listing_delta",
    badge: (raw) => {
      const types = (raw.attachment as { addedTypes?: string[] })?.addedTypes;
      return Array.isArray(types) && types.length ? `${types.length} types` : null;
    },
    body: (raw) => {
      const lines = (raw.attachment as { addedLines?: string[] })?.addedLines;
      if (!Array.isArray(lines) || lines.length === 0) return null;
      return (
        <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
          {lines.join("\n")}
        </pre>
      );
    },
  },
  read_truncation_notice: {
    icon: "search",
    labelKey: "claude.attachment.read_truncation_notice",
    body: (raw) => {
      const banner = (raw.attachment as { banner?: string })?.banner;
      return banner ? (
        <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
          {banner}
        </pre>
      ) : null;
    },
  },
  model: {
    icon: "sparkles",
    labelKey: "claude.attachment.model",
    badge: (raw) => {
      const a = raw.attachment as {
        identity?: { marketingName?: string; modelId?: string };
      };
      return a?.identity?.marketingName ?? a?.identity?.modelId ?? null;
    },
    body: (raw) => {
      const text = (raw.attachment as { text?: string })?.text;
      return text ? (
        <pre className="text-caption whitespace-pre-wrap break-all overflow-x-auto max-h-48">
          {text}
        </pre>
      ) : null;
    },
  },
  language: {
    icon: "message-square",
    labelKey: "claude.attachment.language",
    badge: (raw) => (raw.attachment as { language?: string })?.language ?? null,
  },
  instructions: {
    icon: "book-open",
    labelKey: "claude.attachment.instructions",
    badge: (raw) => {
      const files = (raw.attachment as { files?: unknown[] })?.files;
      return Array.isArray(files) && files.length ? `${files.length} files` : null;
    },
    body: (raw) => {
      const files = (
        raw.attachment as {
          files?: Array<{ path: string; type?: string }>;
        }
      )?.files;
      if (!Array.isArray(files) || files.length === 0) return null;
      return (
        <div className="space-y-0.5">
          {files.map((f, i) => (
            <div
              key={`${f.path}-${i}`}
              className="text-micro text-assistant-soft/50 font-mono truncate"
            >
              {f.type ? `[${f.type}] ` : ""}
              {f.path}
            </div>
          ))}
        </div>
      );
    },
  },
  session_context: {
    icon: "info",
    labelKey: "claude.attachment.session_context",
    badge: (raw) => {
      const ctx = (raw.attachment as { context?: Record<string, unknown> })?.context;
      return ctx ? Object.keys(ctx).join(" · ") : null;
    },
    body: renderedBody,
  },
  date: {
    icon: "calendar",
    labelKey: "claude.attachment.date",
    badge: (raw) => (raw.attachment as { date?: string })?.date ?? null,
  },
  prompt_snapshot: {
    icon: "file-text",
    labelKey: "claude.attachment.prompt_snapshot",
    badge: (raw) => {
      const segs = (raw.attachment as { systemPrompt?: string[] })?.systemPrompt;
      return Array.isArray(segs) && segs.length ? `${segs.length} segments` : null;
    },
    // systemPrompt 是完整系统提示词（数万字符）——无阅读价值不进 body，badge 报段数
  },
};

// ── Component ───────────────────────────────────────────────────────────

export function AttachmentBubble({
  subtype,
  raw,
}: {
  subtype: string;
  raw: Record<string, unknown>;
}) {
  const { t } = useT();
  const config = ATTACHMENT_CONFIG[subtype];
  if (!config) {
    return (
      <div className="flex items-center gap-1.5">
        <ToolHead
          icon="task"
          badge={subtype}
          badgeClassName="bg-user/15 text-user-soft"
          status={null}
        />
      </div>
    );
  }

  const badgeText = config.badge?.(raw) ?? null;
  const bodyContent = config.body?.(raw) ?? null;
  // accent now only signals an error subtype → badge renders red instead of cyan.
  const isError = config.accent?.includes("error") ?? false;
  const badgeClassName = isError ? "bg-error/15 text-error-text" : "bg-user/15 text-user-soft";

  const header = (
    <div className="flex items-center gap-1.5 text-caption min-w-0">
      <ToolHead
        icon={config.icon}
        badge={t(config.labelKey)}
        badgeClassName={badgeClassName}
        detail={badgeText}
        detailClassName="font-mono text-micro font-normal text-on-surface-muted"
        status={null}
      />
    </div>
  );

  if (!bodyContent) {
    return <div className="flex items-center gap-1.5">{header}</div>;
  }

  return (
    <CollapsibleSection className="min-w-0" dividerClassName="border-user-deep/20" header={header}>
      {bodyContent}
    </CollapsibleSection>
  );
}
