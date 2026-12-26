import { useMemo } from "react";
import { type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { useT } from "../../i18n";
import { formatDuration } from "../../lib/utils";
import { CollapsibleSection } from "./collapsible-section";
import { ToolHead, type ToolHeadStatus } from "./tool-head";

// ── pi codemode 工具卡 ───────────────────────────────────────────────────────
// codemode 的 tool-call part：args = { code }（raw JS 源码），toolResult 的
// details = { calls: CodemodeNestedCall[], fullOutputPath? } 经 pi-frames 投影到
// part.artifact；result 文本 = pi 生成的 `Script completed/failed ...` 输出。
// 展开态 = 脚本源码 + 嵌套工具调用清单 + 输出（+ 截断后的完整输出路径）。
// 无 artifact（running / 回放缺 details / 旧会话）时降级为脚本 + 输出。
// running / interrupted 为防御分支：pi 当前只在 toolResult 终态回传 details，不回传
// 嵌套调用的 partial details（api 丢弃高体积 tool_execution_update）。
//
// artifact 来自模型产出（不可信输入）→ 解析时设硬上限（条目数 / 字段长度），
// 防大脚本（N 条嵌套调用 / 超长 args）把 DOM 与内存放大；超出部分计数提示。

export type CodemodeNestedCall = {
  id: string;
  name: string;
  args: string;
  status: string;
  durationMs?: number;
  error?: string;
};

export type CodemodeDetails = {
  calls: CodemodeNestedCall[];
  fullOutputPath?: string;
  /** 超出渲染上限被折叠的嵌套调用条数（>0 时卡片底部提示）。 */
  omittedCalls?: number;
};

const MAX_CODEMODE_CALLS = 200;
const MAX_CODEMODE_ID_CHARS = 128;
const MAX_CODEMODE_NAME_CHARS = 120;
const MAX_CODEMODE_STATUS_CHARS = 32;
const MAX_CODEMODE_ARGS_CHARS = 200;
const MAX_CODEMODE_ERROR_CHARS = 500;
const MAX_CODEMODE_PATH_CHARS = 512;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const truncateText = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

// eslint-disable-next-line no-control-regex -- transcript 来源文本的 ANSI/控制字符剥离（与 api stripAnsi 同口径）
const ANSI_ESCAPE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>]|\x1b\][^\x07]*\x07|\x07/g;
const sanitizeText = (text: string): string => text.replace(ANSI_ESCAPE, "");

/** details 来自协议（pi 版本号变化/子集解码不设全信）→ 防御性归一，非法形状返回 null。 */
export function parseCodemodeDetails(artifact: unknown): CodemodeDetails | null {
  if (!isRecord(artifact)) return null;
  const rawCalls = Array.isArray(artifact.calls) ? artifact.calls : [];
  const calls: CodemodeNestedCall[] = [];
  let omittedCalls = 0;
  for (const raw of rawCalls) {
    if (!isRecord(raw) || typeof raw.name !== "string") continue;
    if (calls.length >= MAX_CODEMODE_CALLS) {
      omittedCalls += 1;
      continue;
    }
    const rawArgs =
      typeof raw.args === "string"
        ? raw.args
        : raw.args !== undefined
          ? (JSON.stringify(raw.args) ?? "")
          : "";
    // pi 写 performance.now() 差值（未取整浮点）→ 取整到毫秒（与 pi 自身 renderer 同口径）。
    const durationMs =
      typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs)
        ? Math.max(0, Math.round(raw.durationMs))
        : undefined;
    calls.push({
      id: truncateText(typeof raw.id === "string" ? raw.id : "", MAX_CODEMODE_ID_CHARS),
      name: truncateText(sanitizeText(raw.name), MAX_CODEMODE_NAME_CHARS),
      args: truncateText(sanitizeText(rawArgs), MAX_CODEMODE_ARGS_CHARS),
      status: truncateText(
        typeof raw.status === "string" ? raw.status : "",
        MAX_CODEMODE_STATUS_CHARS,
      ),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(typeof raw.error === "string"
        ? { error: truncateText(sanitizeText(raw.error), MAX_CODEMODE_ERROR_CHARS) }
        : {}),
    });
  }
  const fullOutputPath =
    typeof artifact.fullOutputPath === "string" && artifact.fullOutputPath.length > 0
      ? truncateText(sanitizeText(artifact.fullOutputPath), MAX_CODEMODE_PATH_CHARS)
      : undefined;
  if (calls.length === 0 && !fullOutputPath) return null;
  return {
    calls,
    ...(fullOutputPath ? { fullOutputPath } : {}),
    ...(omittedCalls > 0 ? { omittedCalls } : {}),
  };
}

const scriptDetailLine = (script: string): string | null => {
  const match = /^[ \t]*(\S.*)$/m.exec(script);
  const line = match?.[1]?.trim();
  return line ? line.slice(0, 80) : null;
};

export const CodemodeToolUI: ToolCallMessagePartComponent = ({
  args,
  argsText,
  result,
  status,
  artifact,
  isError,
  ...rest
}) => {
  const { t } = useT();
  const isRunning = status.type === "running";
  const isInterrupted = (rest as Record<string, unknown>).isInterrupted === true;
  const script = isRecord(args)
    ? typeof args.code === "string"
      ? args.code
      : args.code !== undefined && args.code !== null
        ? String(args.code)
        : argsText && argsText !== "{}"
          ? argsText
          : ""
    : argsText && argsText !== "{}"
      ? argsText
      : "";

  const resultStr =
    typeof result === "string" ? result : result != null ? JSON.stringify(result, null, 2) : "";
  const hasResult = resultStr.length > 0 && !isRunning;
  const details = useMemo(() => parseCodemodeDetails(artifact), [artifact]);
  const calls = details?.calls ?? [];
  const hasCalls = calls.length > 0;
  const hasBody =
    script.length > 0 || hasCalls || hasResult || Boolean(details?.fullOutputPath) || isInterrupted;

  const toolStatus: ToolHeadStatus | null = isRunning
    ? "running"
    : isInterrupted
      ? "interrupted"
      : isError
        ? "error"
        : null;
  const accentColor = isError ? "text-error-text" : isInterrupted ? "text-assistant" : "text-user";
  const accentDivider = isError
    ? "border-error/20"
    : isInterrupted
      ? "border-assistant/20"
      : "border-neutral-line/50";

  const callStatusLabel = (s: string): string => {
    switch (s) {
      case "running":
        return t("pi.codemode.callRunning");
      case "ok":
        return t("pi.codemode.callOk");
      case "error":
        return t("pi.codemode.callError");
      case "cancelled":
        return t("pi.codemode.callCancelled");
      default:
        return s;
    }
  };
  const callStatusClass = (s: string): string => {
    switch (s) {
      case "error":
        return "text-error-text";
      case "ok":
        return "text-on-surface-muted";
      case "running":
        return "text-user";
      default:
        return "text-on-surface-muted";
    }
  };

  const sectionDivider = `mt-2 border-t pt-2 ${accentDivider}`;

  return (
    <CollapsibleSection
      padded
      className={accentColor}
      dividerClassName={accentDivider}
      header={(expanded) => (
        <ToolHead
          icon="code"
          badge={t("pi.tool.codemode")}
          detail={scriptDetailLine(script)}
          status={toolStatus}
          trailing={
            hasCalls ? (
              <span className="truncate text-micro text-on-surface-muted">
                {calls.length === 1
                  ? t("pi.codemode.callOne")
                  : t("pi.codemode.calls", { count: calls.length })}
              </span>
            ) : !expanded && hasResult ? (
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
          {script ? (
            <div className="max-h-64 overflow-y-auto rounded-input border border-sep bg-codeblock">
              <pre className="p-2 font-mono text-micro whitespace-pre-wrap break-all text-on-surface-soft">
                {script}
              </pre>
            </div>
          ) : null}
          {hasCalls ? (
            <div className={script ? sectionDivider : ""}>
              <div className="space-y-1.5">
                {calls.map((call, i) => (
                  <div key={`${call.id || call.name}-${i}`} className="text-micro">
                    <div className="flex items-baseline gap-1.5">
                      <span className={`shrink-0 font-medium ${callStatusClass(call.status)}`}>
                        {callStatusLabel(call.status)}
                      </span>
                      <span className="shrink-0 font-mono text-on-surface-soft">{call.name}</span>
                      <span
                        title={call.args}
                        className="min-w-0 flex-1 truncate font-mono text-on-surface-muted touch:whitespace-normal touch:break-all"
                      >
                        {call.args}
                      </span>
                      {call.durationMs !== undefined ? (
                        <span className="shrink-0 tabular-nums text-on-surface-muted">
                          {formatDuration(call.durationMs)}
                        </span>
                      ) : null}
                    </div>
                    {call.error ? (
                      <div className="mt-0.5 whitespace-pre-wrap break-all text-error-text">
                        {call.error}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              {details?.omittedCalls ? (
                <div className="mt-1 text-micro text-on-surface-muted">
                  {t("pi.codemode.moreCalls", { count: details.omittedCalls })}
                </div>
              ) : null}
            </div>
          ) : null}
          {isInterrupted ? (
            <div className={script || hasCalls ? sectionDivider : ""}>
              <span className="text-micro text-assistant">{t("claude.toolInterruptedHint")}</span>
            </div>
          ) : hasResult ? (
            <div className={`max-h-48 overflow-y-auto ${script || hasCalls ? sectionDivider : ""}`}>
              <pre
                className={`whitespace-pre-wrap break-all text-micro ${isError ? "text-error-text" : "text-on-surface-soft"}`}
              >
                {resultStr}
              </pre>
            </div>
          ) : null}
          {details?.fullOutputPath ? (
            <div
              className={`text-micro break-all text-on-surface-muted ${script || hasCalls || hasResult ? sectionDivider : ""}`}
            >
              {t("pi.codemode.fullOutput")}
              <span className="font-mono">{details.fullOutputPath}</span>
            </div>
          ) : null}
        </>
      ) : null}
    </CollapsibleSection>
  );
};
