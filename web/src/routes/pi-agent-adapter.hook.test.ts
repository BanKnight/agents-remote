// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { JSDOM } from "jsdom";
import type { PiAgentStreamServerMessage } from "@agents-remote/shared";
import { createMemReplayStore } from "../lib/replay-cache-store";
import { setPiAgentReplayCacheStoreForTests } from "../lib/pi-agent-replay-cache";
import { usePiAgentSession } from "./pi-agent-adapter";

// bun:test 的 afterEach 不是裸全局，RTL auto-cleanup 不注册（同 codex/claude hook test）。
afterEach(() => cleanup());

class MockSocket {
  static instances: MockSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;

  readyState = MockSocket.CONNECTING;
  sent: string[] = [];
  onopen: null | (() => void) = null;
  onmessage: null | ((event: { data: ArrayBuffer | string }) => void) = null;
  onclose: null | (() => void) = null;
  onerror: null | ((event: unknown) => void) = null;

  constructor(public url: string) {
    MockSocket.instances.push(this);
  }

  send(raw: string) {
    this.sent.push(raw);
  }

  close() {
    this.readyState = MockSocket.CLOSED;
    this.onclose?.();
  }

  open() {
    this.readyState = MockSocket.OPEN;
    this.onopen?.();
  }

  emit(data: PiAgentStreamServerMessage) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

beforeEach(() => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document as unknown as Document;
  globalThis.navigator = dom.window.navigator as unknown as Navigator;
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: dom.window.location,
  });
  globalThis.WebSocket = MockSocket as unknown as typeof WebSocket;
  MockSocket.instances = [];
  globalThis.fetch = vi.fn(
    async () => new Response("{}", { status: 200 }),
  ) as unknown as typeof fetch;
  setPiAgentReplayCacheStoreForTests(createMemReplayStore());
});

afterEach(() => setPiAgentReplayCacheStoreForTests(null));

const statsFrame = (): PiAgentStreamServerMessage => ({
  type: "pi_session_stats",
  stats: {
    totalMessages: 7,
    toolCalls: 3,
    cost: 0.0123,
    tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, total: 100 },
    contextUsage: { tokens: 55, contextWindow: 200_000, percent: 0.0275 },
  },
});

const event = (seq: number, value: Record<string, unknown>): PiAgentStreamServerMessage => ({
  type: "pi_event",
  seq,
  event: value,
});

function lastSent(socket: MockSocket): Record<string, unknown> | undefined {
  const raw = socket.sent[socket.sent.length - 1];
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
}

describe("usePiAgentSession 批次1 标量/瞬态帧", () => {
  test("stats / queue / retry / compaction 帧进入 state，settled 清理瞬态", async () => {
    const { result } = renderHook(() => usePiAgentSession("demo", "s1"));
    await waitFor(() => expect(MockSocket.instances).toHaveLength(1));
    const socket = MockSocket.instances[0];
    act(() => socket.open());

    act(() => socket.emit(statsFrame()));
    expect(result.current.stats?.totalMessages).toBe(7);
    expect(result.current.stats?.contextUsage?.contextWindow).toBe(200_000);

    act(() => socket.emit({ type: "pi_queue", steering: ["s1"], followUp: ["f1", "f2"] }));
    expect(result.current.queue).toEqual({ steering: ["s1"], followUp: ["f1", "f2"] });

    act(() =>
      socket.emit(
        event(1, {
          type: "auto_retry_start",
          attempt: 2,
          maxAttempts: 5,
          delayMs: 4000,
          errorMessage: "overloaded",
        }),
      ),
    );
    expect(result.current.retry).toEqual({
      attempt: 2,
      maxAttempts: 5,
      delayMs: 4000,
      errorMessage: "overloaded",
    });
    expect(result.current.isRunning).toBe(true);

    act(() => socket.emit(event(2, { type: "auto_retry_end", success: true, attempt: 2 })));
    expect(result.current.retry).toBeNull();

    act(() => socket.emit(event(3, { type: "compaction_start", reason: "threshold" })));
    expect(result.current.compaction).toEqual({ reason: "threshold" });
    act(() => socket.emit(event(4, { type: "compaction_end" })));
    expect(result.current.compaction).toBeNull();

    // settled = 队列排空 + 瞬态清理（不依赖 queue_update 恰好缺席/在场）。
    act(() => socket.emit({ type: "pi_queue", steering: ["s"], followUp: ["f"] }));
    act(() => socket.emit(event(5, { type: "agent_settled", messages: [], aborted: false })));
    expect(result.current.queue).toEqual({ steering: [], followUp: [] });
    expect(result.current.isRunning).toBe(false);
  });

  test("运行中 onNew 走 follow_up；空闲走 user", async () => {
    const { result } = renderHook(() => usePiAgentSession("demo", "s1"));
    await waitFor(() => expect(MockSocket.instances).toHaveLength(1));
    const socket = MockSocket.instances[0];
    act(() => socket.open());

    const onNew = result.current.storeAdapter.onNew;
    const append = { content: [{ type: "text", text: "hello" }] } as never;

    await act(async () => {
      await onNew(append);
    });
    expect(lastSent(socket)?.type).toBe("user");

    act(() => socket.emit({ type: "pi_state", state: {}, status: "working" }));
    expect(result.current.isRunning).toBe(true);
    // 重新取回调：onNew 的 isRunning 依赖来自当次 render（storeAdapter 每渲染重建）。
    const runningOnNew = result.current.storeAdapter.onNew;
    await act(async () => {
      await runningOnNew({ content: [{ type: "text", text: "again" }] } as never);
    });
    expect(lastSent(socket)?.type).toBe("follow_up");
  });

  test("clearQueue / abortRetry / compact 发送对应客户端帧", async () => {
    const { result } = renderHook(() => usePiAgentSession("demo", "s1"));
    await waitFor(() => expect(MockSocket.instances).toHaveLength(1));
    const socket = MockSocket.instances[0];
    act(() => socket.open());

    act(() => result.current.clearQueue());
    expect(lastSent(socket)).toEqual({ type: "clear_queue" });
    act(() => result.current.abortRetry());
    expect(lastSent(socket)).toEqual({ type: "abort_retry" });
    act(() => result.current.compact());
    expect(lastSent(socket)).toEqual({ type: "compact" });
  });
});
