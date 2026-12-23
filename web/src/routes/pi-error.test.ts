import { describe, expect, test } from "bun:test";
import { assistantErrorMessage, classifyPiError } from "./pi-error";

describe("classifyPiError", () => {
  test("按错误文本分类", () => {
    expect(classifyPiError("401 Unauthorized: invalid api key")).toBe("auth");
    expect(classifyPiError("No API key found for provider")).toBe("auth");
    expect(classifyPiError("529 overloaded")).toBe("rate_limit");
    expect(classifyPiError("rate limit exceeded, retry later")).toBe("rate_limit");
    expect(classifyPiError("context length exceeded: maximum context length")).toBe("context");
    expect(classifyPiError("Compaction failed: summary call failed")).toBe("context");
    expect(classifyPiError("Compaction failed: 503 Service Unavailable")).toBe("service");
    expect(classifyPiError("Compaction failed: fetch failed")).toBe("network");
    expect(classifyPiError("extension ui request timed out (auto-cancelled)")).toBe("extension");
    expect(classifyPiError("Extension error: boom")).toBe("extension");
    expect(classifyPiError("TypeError: fetch failed")).toBe("network");
    expect(classifyPiError("connect ECONNREFUSED 127.0.0.1:8080")).toBe("network");
    expect(classifyPiError("503 Service Unavailable")).toBe("service");
    expect(classifyPiError("something entirely unexpected")).toBe("unknown");
  });
});

describe("assistantErrorMessage", () => {
  test("只取 message_end 的 assistant 错误消息", () => {
    expect(
      assistantErrorMessage({
        type: "message_end",
        message: { role: "assistant", stopReason: "error", errorMessage: "500 boom" },
      }),
    ).toBe("500 boom");
    expect(
      assistantErrorMessage({
        type: "message_end",
        message: { role: "assistant", stopReason: "error" },
      }),
    ).toBe("LLM request failed");
    expect(
      assistantErrorMessage({
        type: "message_end",
        message: { role: "assistant", stopReason: "stop" },
      }),
    ).toBeNull();
    expect(
      assistantErrorMessage({
        type: "message_end",
        message: { role: "user", stopReason: "error", errorMessage: "x" },
      }),
    ).toBeNull();
    expect(assistantErrorMessage({ type: "turn_end" })).toBeNull();
  });
});
