import type { TranslationKey } from "../i18n/types";

// Pi 会话错误分类（批次 12.3）：pi 的失败以自由文本到达（pi_error / auto_retry_end
// finalError / message_end stopReason=error / compaction_end errorMessage），用户
// 需要按类型看到「是什么错 + 怎么办」。分类只看错误文本（纯函数，可单测）。

export type PiErrorKind =
  | "auth"
  | "rate_limit"
  | "context"
  | "network"
  | "service"
  | "extension"
  | "unknown";

const RULES: ReadonlyArray<{ kind: PiErrorKind; pattern: RegExp }> = [
  {
    kind: "auth",
    pattern:
      /\b(401|403)\b|unauthori[sz]ed|forbidden|invalid[ _-]?(api[ _-]?key|token|credential)|api key|authentication|not authenticated|credential/i,
  },
  {
    kind: "rate_limit",
    pattern:
      /\b(429|529)\b|rate[ _-]?limit|too many requests|overloaded|quota exceeded|resource[ _-]?exhausted|throttl/i,
  },
  // 扩展错误先于 network：`extension ui request timed out` 含 timed out，应归扩展。
  { kind: "extension", pattern: /\bextension\b/i },
  {
    kind: "network",
    pattern:
      /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNABORTED|EAI_AGAIN)\b|fetch failed|network|socket|dns|timed? ?out|offline/i,
  },
  {
    kind: "service",
    pattern:
      /\b(500|502|503|504)\b|internal server error|bad gateway|service unavailable|upstream/i,
  },
  // context 置尾：`Compaction failed: ...` 尾随的真实原因（503 / fetch failed）应归
  // service / network；裸 `compaction` 关键词留给无其它线索的压缩失败兜底。
  {
    kind: "context",
    pattern:
      /context[ _-]?(window|length|limit)|maximum context|too many tokens|token limit|prompt (is )?too long|exceeds?.*(token|context)|maximum.*tokens|compaction/i,
  },
];

export function classifyPiError(message: string): PiErrorKind {
  for (const rule of RULES) {
    if (rule.pattern.test(message)) return rule.kind;
  }
  return "unknown";
}

/** 分类 → 标题/建议文案（i18n key 显式映射，避免动态拼接 key 逃过类型检查）。 */
export const PI_ERROR_COPY: Record<PiErrorKind, { title: TranslationKey; hint: TranslationKey }> = {
  auth: { title: "pi.error.title.auth", hint: "pi.error.hint.auth" },
  rate_limit: { title: "pi.error.title.rate_limit", hint: "pi.error.hint.rate_limit" },
  context: { title: "pi.error.title.context", hint: "pi.error.hint.context" },
  network: { title: "pi.error.title.network", hint: "pi.error.hint.network" },
  service: { title: "pi.error.title.service", hint: "pi.error.hint.service" },
  extension: { title: "pi.error.title.extension", hint: "pi.error.hint.extension" },
  unknown: { title: "pi.error.title.unknown", hint: "pi.error.hint.unknown" },
};

/** `message_end` 的 assistant 错误消息 → 可展示错误文本（非错误消息返回 null）。 */
export function assistantErrorMessage(event: Record<string, unknown>): string | null {
  if (event.type !== "message_end") return null;
  const message = event.message;
  if (!message || typeof message !== "object") return null;
  const m = message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown };
  if (m.role !== "assistant" || m.stopReason !== "error") return null;
  return typeof m.errorMessage === "string" && m.errorMessage.trim()
    ? m.errorMessage
    : "LLM request failed";
}
