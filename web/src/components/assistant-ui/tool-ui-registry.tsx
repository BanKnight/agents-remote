import { useContext, useState, type ReactNode } from "react";
import { type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { isUnresolvedControlRequest } from "@agents-remote/shared";
import { ClaudeBridgeContext, type ExtractedImage } from "../../routes/claude-adapter";
import { useT, type TranslateFn, type TranslationKey } from "../../i18n";
import { ImageThumb } from "../ui/image-lightbox";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { ShellIcon } from "../shell/icons";
import { chatEntryBodyPaddingClasses, chatEntryPaddingClasses } from "../shell/shell-primitives";
import { formatDuration } from "../../lib/utils";
import { CollapsibleSection } from "./collapsible-section";
import { CodemodeToolUI } from "./codemode-tool-ui";
import { TodoToolUI } from "./todo-tool-ui";
import { ToolHead, type ToolHeadStatus, ToolIcon } from "./tool-head";
import {
  CANVAS_APP_URI,
  FILE_PREVIEW_APP_URI,
  GIT_LOG_APP_URI,
  GIT_STATUS_APP_URI,
  MARKDOWN_LITE_APP_URI,
  McpAppCard,
  SESSION_OVERVIEW_APP_URI,
  SETTINGS_PREVIEW_APP_URI,
  WIKI_PAGE_APP_URI,
  contentNeedsMermaid,
  isCanvasDocStructuredContent,
  isFilePreviewStructuredContent,
  isGitLogStructuredContent,
  isGitStatusStructuredContent,
  isSessionOverviewStructuredContent,
  isSettingsPreviewStructuredContent,
  isWikiPageStructuredContent,
} from "./mcp-app-card";

// 折叠摘要行单条 detail 的最大宽度（字符）——工具卡与 ticker 共用 describeToolCall。
const TOOL_DETAIL_MAX_CHARS = 96;

export type ToolDisplayMeta = {
  icon: string;
  typeLabel?: TranslationKey;
  detail?: (
    args: Record<string, unknown>,
    toolName: string,
    custom?: Record<string, unknown>,
  ) => string | null;
};

// Tool-call group summary（§6.68）需要从 toolName 反查图标/类型名：在 renderer 构造时
// 登记 WeakMap（组件函数身份为键），避免在展示元信息处再复制一份工具名→i18n 映射。
const toolDisplayMeta = new WeakMap<object, ToolDisplayMeta>();

function makeToolRenderer(config: {
  icon: string;
  typeLabel?: string; // i18n key for the badge (tool type). Falls back to toolName.
  detail?: (args: Record<string, unknown>, toolName: string) => string | null;
  badge?: (
    args: Record<string, unknown>,
    toolName: string,
    result: string,
    t: TranslateFn,
  ) => string | null;
  body?: (args: Record<string, unknown>) => ReactNode | null;
  footer?: (
    result: string,
    args: Record<string, unknown>,
    isError: boolean,
    t: TranslateFn,
  ) => ReactNode;
}): ToolCallMessagePartComponent {
  const { icon, typeLabel, detail, badge, body, footer } = config;
  const renderer: ToolCallMessagePartComponent = ({
    toolName,
    argsText,
    result,
    status,
    ...rest
  }) => {
    const { t } = useT();
    const isRunning = status.type === "running";
    const isError = (rest as Record<string, unknown>).isError === true;
    const isInterrupted = (rest as Record<string, unknown>).isInterrupted === true;
    const resultStr =
      typeof result === "string" ? result : result != null ? JSON.stringify(result, null, 2) : "";
    const resultImages = (rest as Record<string, unknown>).resultImages as
      | ExtractedImage[]
      | undefined;
    const hasImages = !isRunning && (resultImages?.length ?? 0) > 0;
    const hasResult = resultStr.length > 0 && !isRunning;
    const bridge = useContext(ClaudeBridgeContext);
    const metadata = (rest as Record<string, unknown>).metadata as
      | Record<string, unknown>
      | undefined;
    const controlRequestId = (metadata?.controlRequestId as string) ?? "";
    // 待批准金框态 = 未解决 control_request（shared isUnresolvedControlRequest 单源：
    // 曾漏 result 检查——result 到达后 isRunning 翻转前的窗口金框误显）+ part 级
    // status running。isRunning 此处是 part 数据派生（status.type），与会话级
    // computeRunningCount 是两个维度。
    const needsPermission =
      isRunning && isUnresolvedControlRequest({ controlRequestId, result, isInterrupted });
    const args = safeParseArgs(argsText);
    const detailText = detail ? detail(args, toolName) : null;
    // A dynamic badge (when defined) wins, but a null result must not erase the
    // pill — fall back to the i18n type label, then the raw tool name, so every
    // tool always shows a background badge.
    const dynamicBadge = badge ? badge(args, toolName, resultStr, t) : null;
    const badgeText = dynamicBadge ?? (typeLabel ? t(typeLabel as TranslationKey) : toolName);
    const hasArgs = argsText.length > 0 && argsText !== "{}";
    const skillContent =
      typeof metadata?.skillContent === "string" ? (metadata.skillContent as string) : "";
    const permissionDenied =
      typeof metadata?.permissionDenied === "object" && metadata.permissionDenied != null
        ? (metadata.permissionDenied as { reasonType?: string; reason?: string })
        : null;
    // tool_progress{heartbeat}: 运行中工具的已耗时（服务端每 30s 一帧覆盖更新）。
    // 只在 running 态显示——completed 后旧值无意义且会和 chars 计数抢同一个
    // trailing 槽位。
    const heartbeatElapsedSeconds =
      typeof metadata?.heartbeatElapsedSeconds === "number"
        ? (metadata.heartbeatElapsedSeconds as number)
        : undefined;

    const toolStatus: ToolHeadStatus | null = isRunning
      ? "running"
      : isInterrupted
        ? "interrupted"
        : isError
          ? "error"
          : null;
    const badgeBg = needsPermission
      ? "bg-assistant/15 text-assistant-soft"
      : "bg-user/15 text-user-soft";

    const accentColor = isError
      ? "text-error-text"
      : needsPermission
        ? "text-assistant"
        : "text-user";
    const accentDivider = isError
      ? "border-error/20"
      : needsPermission
        ? "border-assistant/20"
        : "border-neutral-line/50";

    const bodyNode = body ? body(args) : null;
    const primaryNode = bodyNode ? (
      <div>{bodyNode}</div>
    ) : hasArgs ? (
      <div>
        {Object.keys(args).length > 0 ? (
          <div className="space-y-1.5">
            {Object.entries(args).map(([key, value]) => (
              <div key={key} className="flex gap-2 text-caption">
                <span className="shrink-0 font-medium text-on-surface-muted">{key}:</span>
                <span className="text-on-surface-soft break-all">{formatArg(value)}</span>
              </div>
            ))}
          </div>
        ) : (
          <pre className="text-micro text-on-surface-muted whitespace-pre-wrap break-all leading-relaxed">
            {argsText}
          </pre>
        )}
      </div>
    ) : null;
    const hasPrimary = primaryNode !== null;
    const hasContent =
      hasPrimary ||
      Boolean(skillContent) ||
      hasResult ||
      hasImages ||
      isInterrupted ||
      Boolean(permissionDenied);
    const sectionDivider = `mt-2 border-t pt-2 ${accentDivider}`;

    return (
      <>
        <CollapsibleSection
          padded
          className={accentColor}
          dividerClassName={accentDivider}
          header={(expanded) => (
            <ToolHead
              icon={icon}
              badge={badgeText}
              badgeClassName={badgeBg}
              detail={detailText}
              status={toolStatus}
              trailing={
                isRunning && heartbeatElapsedSeconds !== undefined ? (
                  <span className="flex shrink-0 items-center gap-1 tabular-nums text-micro text-on-surface-muted">
                    <ToolIcon name="history" className="h-3 w-3" />
                    {formatDuration(heartbeatElapsedSeconds * 1000)}
                  </span>
                ) : !expanded && hasResult ? (
                  <span className="truncate text-micro text-on-surface-muted">
                    {resultStr.length > 1024
                      ? `${(resultStr.length / 1024).toFixed(1)}k`
                      : `${resultStr.length} chars`}
                  </span>
                ) : null
              }
            />
          )}
        >
          {hasContent ? (
            <>
              {primaryNode}
              {hasImages ? (
                <div className={hasPrimary ? sectionDivider : "mt-2 flex flex-col gap-2"}>
                  <div className="flex flex-wrap gap-2">
                    {resultImages!.map((img, i) => (
                      <ImageThumb alt={`${toolName} result ${i + 1}`} key={i} src={img.dataUrl} />
                    ))}
                  </div>
                </div>
              ) : null}
              {skillContent ? (
                <div className={hasPrimary ? sectionDivider : ""}>
                  <span className="text-micro font-semibold uppercase tracking-wide text-permission/70">
                    Skill
                  </span>
                  <pre className="mt-1 text-micro whitespace-pre-wrap break-all leading-relaxed text-permission-soft/80">
                    {skillContent}
                  </pre>
                </div>
              ) : null}
              {permissionDenied ? (
                <div className={hasPrimary || hasImages || skillContent ? sectionDivider : ""}>
                  <span className="text-micro leading-relaxed text-permission">
                    {t("claude.permissionDeniedHint")}
                    {permissionDenied.reason ? `：${permissionDenied.reason}` : ""}
                  </span>
                </div>
              ) : null}
              {isInterrupted ? (
                <div className={`${hasPrimary || hasImages || skillContent ? sectionDivider : ""}`}>
                  <span className="text-micro text-assistant">
                    {t("claude.toolInterruptedHint")}
                  </span>
                </div>
              ) : footer ? (
                <div className={hasPrimary || hasImages || skillContent ? sectionDivider : ""}>
                  {footer(resultStr, args, isError, t)}
                </div>
              ) : hasResult ? (
                <div
                  className={`max-h-48 overflow-y-auto ${hasPrimary || hasImages || skillContent ? sectionDivider : ""}`}
                >
                  <pre
                    className={`whitespace-pre-wrap break-all text-micro leading-relaxed ${isError ? "text-error-text" : "text-on-surface-soft"}`}
                  >
                    {resultStr}
                  </pre>
                </div>
              ) : null}
            </>
          ) : null}
        </CollapsibleSection>
        {needsPermission ? (
          <div className={chatEntryBodyPaddingClasses}>
            <div className="flex items-center gap-2 rounded-md bg-assistant/10 border border-assistant/25 px-3 py-2 mt-1">
              <span className="h-2 w-2 shrink-0 rounded-full bg-assistant animate-pulse" />
              <span className="text-caption font-medium text-assistant flex-1">
                {t("claude.permission.awaiting")}
              </span>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center justify-center rounded-md bg-assistant/10 px-3 py-1 text-caption font-semibold text-assistant hover:bg-assistant/15 active:bg-assistant/20 transition touch:min-h-11"
                onClick={() => bridge?.respondToControlRequest(controlRequestId, args)}
              >
                {t("claude.permission.allow")}
              </button>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center justify-center rounded-md bg-surface-raised/50 px-3 py-1 text-caption font-medium text-on-surface-muted hover:bg-surface-raised/50 hover:text-on-surface-soft transition touch:min-h-11"
                onClick={() => bridge?.cancelControlRequest(controlRequestId)}
              >
                {t("claude.permission.deny")}
              </button>
            </div>
          </div>
        ) : null}
      </>
    );
  };
  toolDisplayMeta.set(renderer, {
    icon,
    typeLabel: typeLabel as TranslationKey | undefined,
    detail,
  });
  return renderer;
}

// ── Edit diff view ───────────────────────────────────────────────────

export type DiffLine = { type: "same" | "add" | "del"; text: string };

// Line-level LCS diff. O(m*n) is fine — Edit blocks are small.
export function lineDiff(oldStr: string, newStr: string): DiffLine[] {
  const a = oldStr.length ? oldStr.split("\n") : [];
  const b = newStr.length ? newStr.split("\n") : [];
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => 0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: a[i] });
      i++;
    } else {
      out.push({ type: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ type: "del", text: a[i++] });
  while (j < n) out.push({ type: "add", text: b[j++] });
  return out;
}

function EditDiffView({ oldStr, newStr }: { oldStr: string; newStr: string }) {
  const lines = lineDiff(oldStr, newStr);
  return (
    <div className="rounded border border-neutral-line/60 bg-surface-inset/60 overflow-x-auto font-mono text-micro leading-relaxed">
      {lines.map((line, idx) => {
        const cls =
          line.type === "add"
            ? "bg-success/10 text-success"
            : line.type === "del"
              ? "bg-error/10 text-error-text"
              : "text-on-surface-muted";
        const sign = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
        return (
          <div key={idx} className={`flex px-2 whitespace-pre ${cls}`}>
            <span className="shrink-0 select-none opacity-60">{sign} </span>
            <span className="break-all">{line.text || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

// Renders the diff body for Edit (single old/new) and MultiEdit (edits[]).
function editDiffBody(args: Record<string, unknown>): ReactNode {
  const edits = Array.isArray(args.edits)
    ? (args.edits as Array<Record<string, unknown>>)
    : [{ old_string: args.old_string, new_string: args.new_string }];
  const pairs = edits
    .map((e) => ({
      oldStr: typeof e.old_string === "string" ? e.old_string : "",
      newStr: typeof e.new_string === "string" ? e.new_string : "",
    }))
    .filter((p) => p.oldStr || p.newStr);
  if (pairs.length === 0) return null;
  return (
    <div className="space-y-2">
      {pairs.map((p, idx) => (
        <EditDiffView key={idx} oldStr={p.oldStr} newStr={p.newStr} />
      ))}
    </div>
  );
}

// Footer for Agent tool: renders prompt collapsed + sub-agent response nested.
function agentFooter(
  result: string,
  args: Record<string, unknown>,
  isError: boolean,
  t: TranslateFn,
): ReactNode {
  const prompt = typeof args.prompt === "string" ? args.prompt : "";
  return (
    <div className="space-y-2">
      {prompt ? (
        <details className="text-caption text-on-surface-muted">
          <summary className="cursor-pointer">{t("claude.subagent.prompt")}</summary>
          <pre className="mt-1 text-micro text-on-surface-soft whitespace-pre-wrap break-all leading-relaxed">
            {prompt}
          </pre>
        </details>
      ) : null}
      <div className="rounded bg-surface/50 p-2">
        <div className="mb-1 text-micro font-semibold uppercase tracking-wide text-user/70">
          {t("claude.subagent.output")}
        </div>
        <pre
          className={`whitespace-pre-wrap break-all text-micro leading-relaxed ${isError ? "text-error-text" : "text-on-surface-soft"}`}
        >
          {result}
        </pre>
      </div>
    </div>
  );
}

// ── Tool-specific renderers ──────────────────────────────────────────

export const BashToolUI = makeToolRenderer({
  icon: "terminal",
  typeLabel: "claude.tool.bash",
  detail: (args) => {
    const desc = typeof args.description === "string" ? args.description.trim() : "";
    if (desc) return desc.slice(0, 80);
    const cmd = typeof args.command === "string" ? args.command : "";
    return cmd ? `$ ${cmd.slice(0, 80)}` : null;
  },
});

export const ReadToolUI = makeToolRenderer({
  icon: "read",
  typeLabel: "claude.tool.read",
  detail: (args) => {
    const path = typeof args.file_path === "string" ? args.file_path : "";
    return path ? (path.split("/").pop() ?? path) : null;
  },
});

export const WriteToolUI = makeToolRenderer({
  icon: "write",
  typeLabel: "claude.tool.write",
  detail: (args) => {
    const path = typeof args.file_path === "string" ? args.file_path : "";
    return path ? (path.split("/").pop() ?? path) : null;
  },
});

export const EditToolUI = makeToolRenderer({
  icon: "edit",
  typeLabel: "claude.tool.edit",
  detail: (args) => {
    const path = typeof args.file_path === "string" ? args.file_path : "";
    return path ? (path.split("/").pop() ?? path) : null;
  },
  body: editDiffBody,
});

export const SkillToolUI = makeToolRenderer({
  icon: "skill",
  typeLabel: "claude.tool.skill",
  detail: (args) => {
    const name = typeof args.skill === "string" ? args.skill : "";
    return name || null;
  },
});

// Shared body for the task tools — the explanatory description / prompt text.
// The header carries the type badge + identity (subject / #id); the body only
// elaborates, so a plain text line is enough (no nested ToolHead).
function TaskBody({ args }: { args: Record<string, unknown> }) {
  const desc =
    typeof args.description === "string"
      ? args.description
      : typeof args.prompt === "string"
        ? args.prompt
        : "";
  if (!desc) return null;
  return (
    <div className="text-caption text-on-surface-soft leading-relaxed break-words">{desc}</div>
  );
}

// Subagent Task tool — spawns a child agent. The subagent type is the
// meaningful "kind", shown as the badge; falls back to the generic Task label
// via makeToolRenderer's badge-null fallback when absent.
export const TaskToolUI = makeToolRenderer({
  icon: "task",
  typeLabel: "claude.tool.task",
  badge: (args) => {
    const subagent = typeof args.subagent_type === "string" ? args.subagent_type : undefined;
    return subagent ?? null;
  },
  detail: (args) => {
    const desc = typeof args.description === "string" ? args.description.trim() : "";
    return desc ? desc.slice(0, 80) : null;
  },
  body: (args) => {
    const hasContent = typeof args.description === "string" || typeof args.prompt === "string";
    return hasContent ? <TaskBody args={args} /> : null;
  },
});

// TaskCreate — adds a row to the todo list. Header shows the new task's
// subject; the body carries the longer description.
export const TaskCreateToolUI = makeToolRenderer({
  icon: "task",
  typeLabel: "claude.tool.taskCreate",
  detail: (args) => {
    const subject = typeof args.subject === "string" ? args.subject.trim() : "";
    return subject ? subject.slice(0, 80) : null;
  },
  body: (args) => (typeof args.description === "string" ? <TaskBody args={args} /> : null),
});

// TaskUpdate — mutates a todo row's status. Header shows the target task id.
export const TaskUpdateToolUI = makeToolRenderer({
  icon: "task",
  typeLabel: "claude.tool.taskUpdate",
  detail: (args) => {
    const taskId =
      (typeof args.taskId === "string" && args.taskId) ||
      (typeof args.task_id === "string" && args.task_id) ||
      (typeof args.id === "string" && args.id);
    return taskId ? `#${taskId}` : null;
  },
  body: (args) => (typeof args.description === "string" ? <TaskBody args={args} /> : null),
});

export const AgentToolUI = makeToolRenderer({
  icon: "agent",
  detail: (args) => {
    const desc = typeof args.description === "string" ? args.description.trim() : "";
    return desc ? desc.slice(0, 80) : null;
  },
  badge: (args) => {
    const type = typeof args.subagent_type === "string" ? args.subagent_type.trim() : "";
    return type || null;
  },
  footer: agentFooter,
});

export const WebSearchToolUI = makeToolRenderer({
  icon: "webSearch",
  typeLabel: "claude.tool.webSearch",
  detail: (args) => {
    const query = typeof args.query === "string" ? args.query : "";
    return query ? query.slice(0, 60) : null;
  },
});

export const WebFetchToolUI = makeToolRenderer({
  icon: "webFetch",
  typeLabel: "claude.tool.webFetch",
  detail: (args) => {
    const url = typeof args.url === "string" ? args.url : "";
    try {
      const host = url ? new URL(url).hostname : "";
      return host || (url ? url.slice(0, 60) : null);
    } catch {
      return url ? url.slice(0, 60) : null;
    }
  },
});

// ── pi 内置工具（小写名；read/ls 参数名 path，与 claude Read 的 file_path 不同）──

const PiReadToolUI = makeToolRenderer({
  icon: "read",
  typeLabel: "pi.tool.read",
  detail: (args) => {
    const path = typeof args.path === "string" ? args.path : "";
    return path ? (path.split("/").pop() ?? path) : null;
  },
});

const PiLsToolUI = makeToolRenderer({
  icon: "file",
  typeLabel: "pi.tool.ls",
  detail: (args) => {
    const path = typeof args.path === "string" ? args.path : "";
    return path || null;
  },
});

const PiGrepToolUI = makeToolRenderer({
  icon: "search",
  typeLabel: "pi.tool.grep",
  detail: (args) => {
    const pattern = typeof args.pattern === "string" ? args.pattern : "";
    return pattern ? pattern.slice(0, 60) : null;
  },
});

const PiFindToolUI = makeToolRenderer({
  icon: "file",
  typeLabel: "pi.tool.find",
  detail: (args) => {
    const pattern = typeof args.pattern === "string" ? args.pattern : "";
    return pattern || null;
  },
});

// pi bash（pi-code 扩展）：与 Claude "Bash" 分开注册——后台命令（显式
// run_in_background 或 pi-code 的后台提示文案）在徽章处标「后台」。
// 文案锚定行首（避免前台命令输出里出现同句被误标）；超时转后台文案只在尾部
// 扫描末 4KB，避开大输出整串扫描。
const PI_BACKGROUND_START_RE = /^Command running in background with ID:/;
const PI_MOVED_TO_BACKGROUND_RE =
  /(?:^|\n)Command did not complete within [^\n]* and was moved to the background \(ID:/;
const PI_BACKGROUND_SCAN_CHARS = 4096;
const isPiBackgroundResult = (result: string): boolean =>
  PI_BACKGROUND_START_RE.test(result.trimStart()) ||
  PI_MOVED_TO_BACKGROUND_RE.test(result.slice(-PI_BACKGROUND_SCAN_CHARS));

const PiBashToolUI = makeToolRenderer({
  icon: "terminal",
  typeLabel: "claude.tool.bash",
  detail: (args) => {
    const desc = typeof args.description === "string" ? args.description.trim() : "";
    if (desc) return desc.slice(0, 80);
    const cmd = typeof args.command === "string" ? args.command : "";
    return cmd ? `$ ${cmd.slice(0, 80)}` : null;
  },
  badge: (args, _toolName, result, t) =>
    args.run_in_background === true || isPiBackgroundResult(result)
      ? t("pi.bash.background")
      : null,
});

const TaskStopToolUI = makeToolRenderer({
  icon: "terminal",
  typeLabel: "pi.tool.taskStop",
  detail: (args) => {
    const taskId =
      typeof args.task_id === "string"
        ? args.task_id
        : typeof args.shell_id === "string"
          ? args.shell_id
          : "";
    return taskId || null;
  },
});

function mcpServerToolDetail(toolName: string): string {
  // 先还原本注册名（pi 归一化 `ar-hub`→`ar_hub`），副标题才显示真实的 server 名。
  return resolveMcpToolAlias(toolName)
    .replace(/^mcp__/, "")
    .replace(/__/g, "/");
}

export const MCPToolRenderer = makeToolRenderer({
  icon: "mcp",
  typeLabel: "claude.tool.mcp",
  detail: (_args, toolName) => mcpServerToolDetail(toolName),
});

export const GlobToolUI = makeToolRenderer({
  icon: "file",
  typeLabel: "claude.tool.glob",
  detail: (args) => {
    const pattern = typeof args.pattern === "string" ? args.pattern : "";
    return pattern || null;
  },
});

export const GrepToolUI = makeToolRenderer({
  icon: "search",
  typeLabel: "claude.tool.grep",
  detail: (args) => {
    const pattern = typeof args.pattern === "string" ? args.pattern : "";
    return pattern ? pattern.slice(0, 60) : null;
  },
});

export const NotebookEditToolUI = makeToolRenderer({
  icon: "notebook",
  typeLabel: "claude.tool.notebook",
  detail: () => null,
});

// ── Slash command output (non-compact) ────────────────────────────

const CommandOutputUI = makeToolRenderer({
  icon: "command",
  detail: (_args, toolName) => toolName,
});

const EnterPlanModeToolUI = makeToolRenderer({
  icon: "plan",
  typeLabel: "claude.tool.planMode",
  detail: () => null,
});

const GenericToolUI = makeToolRenderer({
  icon: "command",
  typeLabel: "claude.tool.generic",
  detail: (_args, toolName) => toolName,
});

// ── Registry ─────────────────────────────────────────────────────────

type ToolRenderer = ToolCallMessagePartComponent;

const toolRegistry = new Map<string, ToolRenderer>();

// Register known tools
toolRegistry.set("Bash", BashToolUI);
toolRegistry.set("Read", ReadToolUI);
toolRegistry.set("Write", WriteToolUI);
toolRegistry.set("Edit", EditToolUI);
toolRegistry.set("MultiEdit", EditToolUI);
toolRegistry.set("Skill", SkillToolUI);
toolRegistry.set("Task", TaskToolUI);
toolRegistry.set("TaskCreate", TaskCreateToolUI);
toolRegistry.set("TaskUpdate", TaskUpdateToolUI);
toolRegistry.set("Agent", AgentToolUI);
toolRegistry.set("WebSearch", WebSearchToolUI);
toolRegistry.set("WebFetch", WebFetchToolUI);
toolRegistry.set("Glob", GlobToolUI);
toolRegistry.set("Grep", GrepToolUI);
toolRegistry.set("NotebookEdit", NotebookEditToolUI);
toolRegistry.set("EnterPlanMode", EnterPlanModeToolUI);
toolRegistry.set("slash-command", CommandOutputUI);
// Codex equivalents (lowercase)
toolRegistry.set("agent", AgentToolUI);
// pi tools (lowercase；bash 为 pi-code 的 bash override，与 Claude/Codex 大写 "Bash"
// 分开注册；read/ls 参数名是 `path`)
toolRegistry.set("bash", PiBashToolUI);
toolRegistry.set("read", PiReadToolUI);
toolRegistry.set("ls", PiLsToolUI);
toolRegistry.set("grep", PiGrepToolUI);
toolRegistry.set("find", PiFindToolUI);
toolRegistry.set("codemode", CodemodeToolUI);
toolRegistry.set("todo", TodoToolUI);
toolRegistry.set("task_stop", TaskStopToolUI);

// ── MCP Apps display tool（SEP-1865）宿主卡片 ────────────────────────────────
// structuredContent 合法 → McpAppCard 沙箱 iframe（模板经 mcp-ui-resource 回源,
// postMessage 喂数据）;running/错误/中断/回放缺 envelope/未知 kind → 完全回退通用
// MCP 卡（复用既有 running/中断/错误语义）。renderer 壳放本文件避免 import 环
// （mcp-app-card 不得反向 import registry）。
const makeMcpAppCardToolUI = (config: {
  /** 固定 uri,或按 structuredContent 解析(轻/重模板分流:无 mermaid 走轻变体)。 */
  uri: string | ((sc: Record<string, unknown>) => string);
  /** tools/call 反向通道 allowlist（与 McpAppCard 的 allowedToolName 同值）。 */
  cardToolName: string;
  /** tools/call 白名单多名形态（画布卡：read_scene + commit_scene）。 */
  allowedToolNames?: string[];
  /** onLoad 后宿主预聚焦 iframe（仅画布卡,M2.0 首画失效修复）。 */
  autoFocusFrame?: boolean;
  /** 是否允许该模板发 ui/update-model-context（仅画布卡,默认关）。 */
  supportsModelContext?: boolean;
  kindGuard: (value: unknown) => boolean;
  icon: string;
  badgeKey: TranslationKey;
  /** ToolHead detail 行（wiki=slug,git=branch）。 */
  detail?: (sc: Record<string, unknown>, args: Record<string, unknown>) => string | null;
}): ToolCallMessagePartComponent => {
  const {
    uri,
    cardToolName,
    allowedToolNames,
    autoFocusFrame,
    supportsModelContext,
    kindGuard,
    icon,
    badgeKey,
    detail,
  } = config;
  const renderer: ToolCallMessagePartComponent = (props) => {
    const { argsText, status } = props;
    const { t } = useT();
    const bridge = useContext(ClaudeBridgeContext);
    const metadata = (props as Record<string, unknown>).metadata as
      | Record<string, unknown>
      | undefined;
    const structuredContent = metadata?.structuredContent;
    // 全屏放大态。须在 fallback return 之前（hook 规则）。
    const [fullscreen, setFullscreen] = useState(false);

    if (
      status.type === "running" ||
      (props as Record<string, unknown>).isError === true ||
      (props as Record<string, unknown>).isInterrupted === true ||
      !kindGuard(structuredContent)
    ) {
      return <MCPToolRenderer {...props} />;
    }

    const args = safeParseArgs(argsText);
    const sc = structuredContent as Record<string, unknown>;
    // 轻/重模板分流:主卡与全屏第二实例共用同一 uri(否则 queryKey 不同会二次回源)。
    const resolvedUri = typeof uri === "function" ? uri(sc) : uri;
    const detailText = detail ? detail(sc, args) : null;
    const projectName = bridge?.projectName ?? "";
    return (
      <div className={`my-1 ${chatEntryPaddingClasses}`}>
        <div className="flex items-center gap-1.5 text-caption min-w-0">
          <ToolHead
            icon={icon}
            badge={t(badgeKey)}
            badgeClassName="bg-user/15 text-user-soft"
            detail={detailText}
            status="completed"
          />
          {projectName ? (
            <button
              type="button"
              aria-label={t("claude.mcpApp.expand")}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-pill text-on-surface-muted transition hover:bg-on-surface/5 touch:h-10 touch:w-10"
              onClick={() => setFullscreen(true)}
            >
              <ShellIcon name="maximize" className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {projectName ? (
          <McpAppCard
            projectName={projectName}
            uri={resolvedUri}
            structuredContent={structuredContent}
            allowedToolName={cardToolName}
            allowedToolNames={allowedToolNames}
            autoFocusFrame={autoFocusFrame}
            sessionId={bridge?.sessionId}
            supportsModelContext={supportsModelContext}
            onSendPrompt={(text) => bridge?.sendMessage(text)}
          />
        ) : (
          <div className="px-1 py-2 text-caption text-on-surface-muted">
            {t("claude.mcpApp.unavailable")}
          </div>
        )}
        {projectName ? (
          <Dialog open={fullscreen} onOpenChange={(open) => !open && setFullscreen(false)}>
            <DialogContent
              // 全屏三件套照 FullscreenReader（inset-0 经 twMerge 干掉 left-1/2 top-1/2、
              // translate-x-0/y-0 中和 -translate-1/2、sm:max-w-none 解除桌面 512px 钳制）。
              // 唯独不设 z-[100]：本卡 ui/message 确认闸（ConfirmDialog/MobileSheet 均
              // z-50,后挂载）必须经 portal DOM 序压在本层上,设 z-100 会把确认框遮死;
              // 页面 chrome 最高 z-40,DOM 序兜得住。
              className="fixed inset-0 max-w-none sm:max-w-none w-full translate-x-0 translate-y-0 flex flex-col border-0 bg-surface-inset/95 backdrop-blur-sm"
              style={{
                paddingTop: "max(env(safe-area-inset-top, 0px), 0.75rem)",
                paddingBottom: "max(env(safe-area-inset-bottom, 0px), 0.75rem)",
                paddingLeft: "max(env(safe-area-inset-left, 0px), 0.75rem)",
                paddingRight: "max(env(safe-area-inset-right, 0px), 0.75rem)",
              }}
              aria-describedby={undefined}
            >
              <DialogTitle className="sr-only">{t(badgeKey)}</DialogTitle>
              <div className="flex items-center gap-2 rounded-t-input border-b border-neutral-line/60 bg-surface-raised/60 px-3 py-2 sm:px-5">
                <ToolIcon name={icon} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate text-caption font-medium text-on-surface-soft">
                  {t(badgeKey)}
                </span>
                {detailText ? (
                  <span className="min-w-0 truncate text-caption text-on-surface-muted">
                    {detailText}
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="ml-auto cursor-pointer rounded p-2 text-on-surface-muted transition hover:bg-neutral-line/60 hover:text-on-surface"
                  aria-label={t("session.close")}
                >
                  <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M4 4l8 8M12 4l-8 8"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>
              {/* 第二实例（第一个 iframe 不跨容器移动）：fillHeight 撑满 body、内容
                  iframe 文档内滚;同 props 同 queryKey,模板走缓存零二次回源。 */}
              <div className="flex-1 overflow-y-auto p-2 sm:p-3">
                <McpAppCard
                  fillHeight
                  heightClassName="block h-full"
                  projectName={projectName}
                  uri={resolvedUri}
                  structuredContent={structuredContent}
                  allowedToolName={cardToolName}
                  allowedToolNames={allowedToolNames}
                  autoFocusFrame={autoFocusFrame}
                  sessionId={bridge?.sessionId}
                  supportsModelContext={supportsModelContext}
                  onSendPrompt={(text) => bridge?.sendMessage(text)}
                />
              </div>
            </DialogContent>
          </Dialog>
        ) : null}
      </div>
    );
  };
  toolDisplayMeta.set(renderer, {
    icon,
    typeLabel: badgeKey,
    // 活动组 ticker 摘要与卡片头行同口径：有效结构化内容走 config.detail，
    // 运行中/错误/中断/非法 kind（回退 MCPToolRenderer）显示 server/tool。
    detail: (args, toolName, custom) => {
      const sc = custom?.structuredContent;
      const running = custom?.result == null && custom?.isError !== true;
      if (running || custom?.isError === true || custom?.isInterrupted === true || !kindGuard(sc)) {
        return mcpServerToolDetail(toolName);
      }
      return detail ? detail(sc as Record<string, unknown>, args) : null;
    },
  });
  return renderer;
};

const wikiReadToolUI = makeMcpAppCardToolUI({
  // 轻/重模板分流:无 mermaid 围栏的页走 markdown 轻变体(76KB,省 5.4MB)。
  uri: (sc) => (contentNeedsMermaid(sc) ? WIKI_PAGE_APP_URI : MARKDOWN_LITE_APP_URI),
  cardToolName: "wiki_read",
  kindGuard: isWikiPageStructuredContent,
  icon: "read",
  badgeKey: "claude.tool.wikiReadPage",
  detail: (_sc, args) => (typeof args.slug === "string" ? args.slug : null),
});
// 渐进式披露批改名(去 pages):wiki_read 为现名。旧键保留同一 renderer——
// 历史会话里的卡片工具名仍是 wiki_read_page,不降级。
toolRegistry.set("mcp__ar-hub__wiki_read", wikiReadToolUI);
toolRegistry.set("mcp__ar-hub__wiki_read_page", wikiReadToolUI);

toolRegistry.set(
  "mcp__ar-hub__git_status",
  makeMcpAppCardToolUI({
    uri: GIT_STATUS_APP_URI,
    cardToolName: "git_status",
    kindGuard: isGitStatusStructuredContent,
    icon: "edit",
    badgeKey: "claude.tool.gitStatus",
    detail: (sc) => (typeof sc.branch === "string" ? sc.branch : null),
  }),
);

toolRegistry.set(
  "mcp__ar-hub__git_log",
  makeMcpAppCardToolUI({
    uri: GIT_LOG_APP_URI,
    cardToolName: "git_log",
    kindGuard: isGitLogStructuredContent,
    icon: "history",
    badgeKey: "claude.tool.gitLog",
    detail: (sc) => (typeof sc.branch === "string" ? sc.branch : null),
  }),
);

toolRegistry.set(
  "mcp__ar-hub__session_overview",
  makeMcpAppCardToolUI({
    uri: SESSION_OVERVIEW_APP_URI,
    cardToolName: "session_overview",
    kindGuard: isSessionOverviewStructuredContent,
    icon: "agent",
    badgeKey: "claude.tool.sessionOverview",
    detail: (sc) => {
      const counts = sc.counts as Record<string, number>;
      const summary = Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(" · ");
      return summary || null;
    },
  }),
);

toolRegistry.set(
  "mcp__ar-hub__project_settings",
  makeMcpAppCardToolUI({
    uri: SETTINGS_PREVIEW_APP_URI,
    cardToolName: "project_settings",
    kindGuard: isSettingsPreviewStructuredContent,
    icon: "mcp",
    badgeKey: "claude.tool.projectSettings",
    detail: (sc) => {
      const servers = sc.mcpServers as unknown[];
      return servers.length > 0 ? `${servers.length} MCP` : null;
    },
  }),
);

toolRegistry.set(
  "mcp__ar-hub__read_file",
  makeMcpAppCardToolUI({
    // 轻/重模板分流:仅 md/markdown 且含 mermaid 围栏才升富模板(其余永远用不上
    // mermaid——非 md 文件被包进代码 fence,模板渲染层不会升级)。
    uri: (sc) => (contentNeedsMermaid(sc) ? FILE_PREVIEW_APP_URI : MARKDOWN_LITE_APP_URI),
    cardToolName: "read_file",
    kindGuard: isFilePreviewStructuredContent,
    icon: "read",
    badgeKey: "claude.tool.readFile",
    detail: (sc) => (typeof sc.path === "string" ? sc.path : null),
  }),
);

// ── 画布工具（M2.2）：三个有 face 的工具同一张画布卡，反向通道 = read_scene
// 刷新 + commit_scene 回存（allowedToolNames 多名形态）；autoFocusFrame 修
// excalidraw 首画失效（M2.0 实验实锤）。export_diagram 不注册——hub 不返回
// canvas-doc face（M2 只出 svg 文本），注册恒走通用卡回退 = 死代码。
const CANVAS_FACE_TOOLS = ["create_diagram", "read_scene", "apply_operations"] as const;
for (const tool of CANVAS_FACE_TOOLS) {
  toolRegistry.set(
    `mcp__ar-hub__${tool}`,
    makeMcpAppCardToolUI({
      uri: CANVAS_APP_URI,
      cardToolName: tool,
      kindGuard: isCanvasDocStructuredContent,
      icon: "canvas",
      badgeKey: "claude.tool.canvasDoc",
      detail: (sc) => (typeof sc.title === "string" ? sc.title : null),
      allowedToolNames: ["read_scene", "commit_scene"],
      autoFocusFrame: true,
      supportsModelContext: true,
    }),
  );
}

// pi（RPC 运行时）把 MCP server 名里的非 [A-Za-z0-9_] 字符归一为 `_`
// （`ar-hub` → `ar_hub`，docs/mcp.md「Tools are named mcp__<server>__<tool>」），
// 与 Claude/Codex 侧原样名字不一致。查表前按注册表里已知 server 的归一形式还原，
// 让 hub 专属卡片（wiki / git / canvas…）在 pi 会话同样命中；未命中仍走通用 MCP 卡。
let mcpServerAliases: Array<[normalized: string, original: string]> | null = null;

function resolveMcpToolAlias(toolName: string): string {
  if (!toolName.startsWith("mcp__")) return toolName;
  mcpServerAliases ??= (() => {
    const aliases: Array<[string, string]> = [];
    const seen = new Set<string>();
    for (const key of toolRegistry.keys()) {
      const match = /^mcp__(.+?)__/.exec(key);
      if (!match) continue;
      const original = match[1];
      const normalized = original.replace(/[^A-Za-z0-9_]/g, "_");
      if (normalized === original || seen.has(normalized)) continue;
      seen.add(normalized);
      aliases.push([normalized, original]);
    }
    return aliases;
  })();
  for (const [normalized, original] of mcpServerAliases) {
    const prefix = `mcp__${normalized}__`;
    if (toolName.startsWith(prefix)) return `mcp__${original}__${toolName.slice(prefix.length)}`;
  }
  return toolName;
}

export function getToolRenderer(toolName: string): ToolRenderer {
  const exact = toolRegistry.get(toolName) ?? toolRegistry.get(resolveMcpToolAlias(toolName));
  if (exact) return exact;
  if (toolName.startsWith("mcp__")) return MCPToolRenderer;
  return GenericToolUI;
}

// 工具展示元信息（tool 聚合摘要行用）：经 getToolRenderer 同口径解析 alias/回退，
// 未登记的 renderer（不该出现）兜底通用 command 图标。
export function getToolDisplayMeta(toolName: string): ToolDisplayMeta {
  return toolDisplayMeta.get(getToolRenderer(toolName)) ?? { icon: "command" };
}

// 光线摘要/ticker 的 detail 单源：与工具卡同一 argsText 解析口径（renderer 的 detail
// 函数也在 makeToolRenderer 里解析 argsText），做单行化 + 空白折叠 + 长度截断。
// MCP App 的 detail 同时需要 custom.structuredContent，故把 custom 一并传入。
// 无 detail 或解析失败返回 null。
export function describeToolCall(
  custom: Record<string, unknown> | undefined,
  toolName: string,
): string | null {
  const meta = getToolDisplayMeta(toolName);
  if (!meta.detail) return null;
  const args = safeParseArgs(typeof custom?.argsText === "string" ? custom.argsText : "");
  const raw = meta.detail(args, toolName, custom);
  if (typeof raw !== "string") return null;
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.length > TOOL_DETAIL_MAX_CHARS
    ? normalized.slice(0, TOOL_DETAIL_MAX_CHARS) + "…"
    : normalized;
}

// tool-card 运行态单源：与 buildToolCardToolProps 的 status 同口径（摘要/展开共用）。
export function isToolCardRunning(custom: Record<string, unknown> | undefined): boolean {
  return custom?.result == null && custom?.isError !== true;
}

// tool-card metadata.custom → renderer props 重建（SystemChatBubble 消费，单源于此）。
// custom 新增键且 renderer 需要消费时必须在此转发——漏转发 = renderer 侧恒 undefined
// （structuredContent 曾因 route 内联重建漏键导致整条卡片主路径不可达，2026-10-20
// code-review P0）。导出供单测断言键转发不回退。
export function buildToolCardToolProps(
  custom: Record<string, unknown> | undefined,
  toolName: string,
): Record<string, unknown> {
  const controlRequestId = custom?.controlRequestId as string | undefined;
  return {
    toolName,
    // 独立 tool-card 投影（Pi 拆分后恒走此路径）需要 args 对象与 artifact（codemode 的
    // { calls, fullOutputPath }、todo 详情等）——renderer 直接解构这两个顶层 prop。
    args: (custom?.args as Record<string, unknown> | undefined) ?? {},
    argsText: (custom?.argsText as string) ?? "{}",
    artifact: custom?.artifact,
    result: custom?.result as string | undefined,
    resultImages: custom?.resultImages as ExtractedImage[] | undefined,
    status: isToolCardRunning(custom)
      ? { type: "running" as const }
      : { type: "complete" as const },
    isError: custom?.isError === true,
    isInterrupted: custom?.isInterrupted === true,
    metadata: {
      skillContent: custom?.skillContent,
      controlRequestId,
      permissionDenied: custom?.permissionDenied,
      heartbeatElapsedSeconds: custom?.heartbeatElapsedSeconds as number | undefined,
      structuredContent: custom?.structuredContent,
    },
  };
}

function safeParseArgs(argsText: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argsText);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function formatArg(value: unknown): string {
  if (typeof value === "string") return value.length > 120 ? value.slice(0, 120) + "…" : value;
  return JSON.stringify(value).slice(0, 120);
}
