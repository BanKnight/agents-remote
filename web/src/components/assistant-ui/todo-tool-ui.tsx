import { useMemo } from "react";
import { type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { useT } from "../../i18n";
import { ShellIcon } from "../shell/icons";
import { CollapsibleSection } from "./collapsible-section";
import { ToolHead, type ToolHeadStatus } from "./tool-head";

// ── pi-code todo 工具卡 ─────────────────────────────────────────────────────
// todo 的 tool-call part：args = { action, text?, id?, activeForm? }，
// toolResult 的 details = { action, todos: [{ id, text, status, activeForm? }], nextId, error? }
// 经 pi-frames 投影到 part.artifact（序列化后的工具结果副本，不受后续变更影响）。
// 展开态 = 任务清单（状态图标 + 文本）+ 错误行；折叠头 detail = 进行中任务或首项，
// trailing = 完成 x/y。无 details（running / 旧会话 / 失败 details:{}）时降级为
// action 摘要 + 结果文本。
//
// artifact 来自模型产出（不可信输入）→ 解析时设硬上限（条目数 / 字段长度）。

export type TodoStatus = "pending" | "in_progress" | "completed";

export type TodoItem = {
  id: string;
  text: string;
  status: TodoStatus;
  activeForm?: string;
};

export type TodoDetails = {
  action?: string;
  todos: TodoItem[];
  error?: string;
  /** 超出渲染上限被折叠的任务条数（>0 时底部提示）。 */
  omittedTodos?: number;
};

const MAX_TODO_ITEMS = 100;
const MAX_TODO_TEXT_CHARS = 500;
const MAX_TODO_ID_CHARS = 16;
const MAX_TODO_ACTION_CHARS = 32;
const MAX_TODO_ERROR_CHARS = 500;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// 按码点截断（避免把代理对截半）。
const truncateText = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
};

// eslint-disable-next-line no-control-regex -- transcript 来源文本的 ANSI/控制字符剥离（与 api stripAnsi 同口径）
const ANSI_ESCAPE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>]|\x1b\][^\x07]{0,256}\x07|\x07/g;
const sanitizeText = (text: string): string => text.replace(ANSI_ESCAPE, "");
// 先切片再剥离再截断：上限约束清洗成本（2× 余量避免把 ANSI 序列拦腰截断留下残码）。
const sanitizeField = (text: string, max: number): string =>
  truncateText(sanitizeText(text.length > max * 2 ? text.slice(0, max * 2) : text), max);

const normalizeStatus = (raw: Record<string, unknown>): TodoStatus => {
  if (raw.status === "pending" || raw.status === "in_progress" || raw.status === "completed") {
    return raw.status;
  }
  // 旧版持久形状（done 布尔）仍可回放（与 pi-code normalizeTodo 同口径）。
  return raw.done === true ? "completed" : "pending";
};

/** details 来自协议 → 防御性归一。`todos` 缺席且无 error（如失败工具调用的 `{}`）
 *  返回 null（降级为普通结果文本）。 */
export function parseTodoDetails(artifact: unknown): TodoDetails | null {
  if (!isRecord(artifact)) return null;
  const hasTodosArray = Array.isArray(artifact.todos);
  const hasError = typeof artifact.error === "string" && artifact.error.length > 0;
  if (!hasTodosArray && !hasError) return null;
  const todos: TodoItem[] = [];
  let omittedTodos = 0;
  for (const raw of hasTodosArray ? (artifact.todos as unknown[]) : []) {
    if (!isRecord(raw) || typeof raw.text !== "string") continue;
    const text = sanitizeField(raw.text, MAX_TODO_TEXT_CHARS);
    if (!text) continue;
    if (todos.length >= MAX_TODO_ITEMS) {
      omittedTodos += 1;
      continue;
    }
    const rawId =
      typeof raw.id === "number" && Number.isFinite(raw.id)
        ? String(Math.trunc(raw.id))
        : typeof raw.id === "string"
          ? raw.id
          : "";
    const activeForm =
      typeof raw.activeForm === "string" && raw.activeForm.length > 0
        ? sanitizeField(raw.activeForm, MAX_TODO_TEXT_CHARS)
        : "";
    todos.push({
      id: sanitizeField(rawId, MAX_TODO_ID_CHARS),
      text,
      status: normalizeStatus(raw),
      ...(activeForm ? { activeForm } : {}),
    });
  }
  return {
    ...(typeof artifact.action === "string" && artifact.action.length > 0
      ? { action: sanitizeField(artifact.action, MAX_TODO_ACTION_CHARS) }
      : {}),
    todos,
    ...(hasError ? { error: sanitizeField(artifact.error as string, MAX_TODO_ERROR_CHARS) } : {}),
    ...(omittedTodos > 0 ? { omittedTodos } : {}),
  };
}

const TODO_ACTION_KEYS = {
  add: "pi.todo.action.add",
  start: "pi.todo.action.start",
  complete: "pi.todo.action.complete",
  delete: "pi.todo.action.delete",
  clear: "pi.todo.action.clear",
  list: "pi.todo.action.list",
} as const;

export const TodoToolUI: ToolCallMessagePartComponent = ({
  args,
  result,
  status,
  artifact,
  isError,
  ...rest
}) => {
  const { t } = useT();
  const isRunning = status.type === "running";
  const isInterrupted = (rest as Record<string, unknown>).isInterrupted === true;
  const resultStr =
    typeof result === "string" ? result : result != null ? JSON.stringify(result, null, 2) : "";
  const hasResult = resultStr.length > 0 && !isRunning;
  const details = useMemo(() => parseTodoDetails(artifact), [artifact]);
  const todos = details?.todos ?? [];
  const completed = todos.filter((todo) => todo.status === "completed").length;
  const inProgress = todos.find((todo) => todo.status === "in_progress");
  const action =
    details?.action ??
    (isRecord(args) && typeof args.action === "string" ? args.action : undefined);
  const actionLabel = action
    ? (Object.hasOwn(TODO_ACTION_KEYS, action) &&
        t(TODO_ACTION_KEYS[action as keyof typeof TODO_ACTION_KEYS])) ||
      action
    : null;
  const argSummary =
    isRecord(args) && typeof args.text === "string" && args.text.length > 0
      ? args.text
      : isRecord(args) && typeof args.id === "number"
        ? `#${args.id}`
        : null;
  const detail = details
    ? ((inProgress && (inProgress.activeForm || inProgress.text)) ??
      todos[0]?.text ??
      actionLabel ??
      null)
    : [actionLabel, argSummary].filter(Boolean).join(" ") || null;

  const toolStatus: ToolHeadStatus | null = isRunning
    ? "running"
    : isInterrupted
      ? "interrupted"
      : isError || details?.error
        ? "error"
        : null;
  const accentColor =
    toolStatus === "error" ? "text-error-text" : isInterrupted ? "text-assistant" : "text-user";
  const accentDivider =
    toolStatus === "error"
      ? "border-error/20"
      : isInterrupted
        ? "border-assistant/20"
        : "border-neutral-line/50";

  const hasBody = Boolean(details) || hasResult || isInterrupted;
  const sectionDivider = `mt-2 border-t pt-2 ${accentDivider}`;

  return (
    <CollapsibleSection
      padded
      className={accentColor}
      dividerClassName={accentDivider}
      header={(expanded) => (
        <ToolHead
          icon="task"
          badge={t("pi.tool.todo")}
          detail={detail}
          status={toolStatus}
          trailing={
            todos.length > 0 ? (
              <span className="truncate text-micro tabular-nums text-on-surface-muted">
                {t("pi.todo.summary", { completed, total: todos.length })}
              </span>
            ) : !expanded && hasResult && !details ? (
              <span className="truncate text-micro text-on-surface-muted">
                {t("pi.codemode.chars", {
                  count:
                    resultStr.length > 1024
                      ? `${(resultStr.length / 1024).toFixed(1)}k`
                      : String(resultStr.length),
                })}
              </span>
            ) : null
          }
        />
      )}
    >
      {hasBody ? (
        <>
          {details ? (
            todos.length > 0 ? (
              <div className="max-h-64 space-y-1 overflow-y-auto" data-todo-list="true">
                {todos.map((todo, i) => (
                  <div
                    key={`${todo.id}-${i}`}
                    data-todo-status={todo.status}
                    className="flex items-start gap-1.5 text-caption"
                  >
                    <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
                      {todo.status === "completed" ? (
                        <span
                          role="img"
                          aria-label={t("pi.todo.completed")}
                          className="flex size-3 items-center justify-center"
                        >
                          <ShellIcon name="check" className="size-3 text-success-text" />
                        </span>
                      ) : todo.status === "in_progress" ? (
                        <span
                          role="img"
                          aria-label={t("pi.todo.inProgress")}
                          className="inline-block size-3 animate-spin rounded-full border-2 border-user/40 border-t-user"
                        />
                      ) : (
                        <span
                          role="img"
                          aria-label={t("pi.todo.pending")}
                          className="inline-block size-3 rounded-full border border-neutral-line"
                        />
                      )}
                    </span>
                    {todo.id ? (
                      <span className="shrink-0 tabular-nums text-micro text-on-surface-muted">
                        #{todo.id}
                      </span>
                    ) : null}
                    <span
                      data-todo-text="true"
                      className={
                        todo.status === "completed"
                          ? "min-w-0 break-words text-on-surface-muted line-through"
                          : todo.status === "in_progress"
                            ? "min-w-0 break-words font-medium text-on-surface"
                            : "min-w-0 break-words text-on-surface-soft"
                      }
                    >
                      {todo.text}
                    </span>
                  </div>
                ))}
              </div>
            ) : !details.error ? (
              <div className="text-caption text-on-surface-muted">{t("pi.todo.empty")}</div>
            ) : null
          ) : null}
          {details?.error ? (
            <div
              data-todo-error="true"
              className={`text-footnote whitespace-pre-wrap break-all text-error-text ${todos.length > 0 ? "mt-1.5" : ""}`}
            >
              {details.error}
            </div>
          ) : null}
          {details?.omittedTodos ? (
            <div className="mt-1 text-micro text-on-surface-muted">
              {t("pi.todo.omitted", { count: details.omittedTodos })}
            </div>
          ) : null}
          {isInterrupted ? (
            <div className={sectionDivider}>
              <span className="text-micro text-assistant">{t("claude.toolInterruptedHint")}</span>
            </div>
          ) : !details && hasResult ? (
            <div className="max-h-48 overflow-y-auto">
              <pre
                className={`whitespace-pre-wrap break-all text-micro ${isError ? "text-error-text" : "text-on-surface-soft"}`}
              >
                {resultStr}
              </pre>
            </div>
          ) : null}
        </>
      ) : null}
    </CollapsibleSection>
  );
};
