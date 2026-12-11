import { describe, expect, test } from "bun:test";
import { shouldRetryQuery } from "./query-client";

// 2026-12-12 修复：全局 `retry: 1` 曾对确定性 4xx 也重试（404 重试 = 同一响应再来一遍 +
// 错误晚一次往返才呈现）。shouldRetryQuery 必须对 4xx 立即放弃、5xx/网络错误仍重试一次。
describe("shouldRetryQuery", () => {
  test("4xx（确定性错误）不重试", () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      const error = new Error(`api: ${status}`);
      (error as Error & { status?: number }).status = status;
      expect(shouldRetryQuery(0, error)).toBe(false);
    }
  });

  test("5xx / 网络错误 / 超时仍重试一次", () => {
    const err5xx = new Error("api: 502");
    (err5xx as Error & { status?: number }).status = 502;
    expect(shouldRetryQuery(0, err5xx)).toBe(true);
    // 无 status 的错误 = 网络失败 / AbortSignal 超时（fetchJson 之外抛出的），照旧重试。
    expect(shouldRetryQuery(0, new Error("network failure"))).toBe(true);
    expect(shouldRetryQuery(0, new DOMException("signal timed out", "TimeoutError"))).toBe(true);
  });

  test("重试上限：第二次失败（failureCount >= 1）不再重试", () => {
    expect(shouldRetryQuery(1, new Error("network failure"))).toBe(false);
  });

  test("status 非数值（异形错误对象）不误判 4xx", () => {
    expect(shouldRetryQuery(0, { status: "404" })).toBe(true);
    expect(shouldRetryQuery(0, { status: null })).toBe(true);
    expect(shouldRetryQuery(0, null)).toBe(true);
  });
});
