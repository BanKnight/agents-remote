// pi agent 回放缓存的纪元（epoch）语义单测：seq 每次 runtime 进程从 0 重排，
// 锚必须与纪元绑定——load 还原 (anchorId, epoch)，无纪元旧缓存按 null 降级
//（恢复端不带 epoch → 服务端全量回放兜底，code review P2）。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  loadPiAgentReplayCache,
  piAgentReplayCacheKey,
  savePiAgentReplayCache,
  setPiAgentReplayCacheStoreForTests,
} from "./pi-agent-replay-cache";
import { createMemReplayStore } from "./replay-cache-store";

let store: ReturnType<typeof createMemReplayStore>;

beforeEach(() => {
  store = createMemReplayStore();
  setPiAgentReplayCacheStoreForTests(store);
});

afterEach(() => {
  setPiAgentReplayCacheStoreForTests(null);
});

const KEY = piAgentReplayCacheKey("proj", "sess");
const line = (text: string) => JSON.stringify({ kind: "echo", text, confirmed: true });

describe("pi-agent-replay-cache epoch", () => {
  test("save(epoch) → load 还原 anchorId 与 epoch", async () => {
    await savePiAgentReplayCache(KEY, [line("a")], "42", "runtime-epoch-1");
    const entry = await loadPiAgentReplayCache(KEY);
    expect(entry).not.toBeNull();
    expect(entry!.anchorId).toBe("42");
    expect(entry!.epoch).toBe("runtime-epoch-1");
  });

  test("旧形态（无纪元）→ epoch=null、anchorId 原样（降级为全量回放）", async () => {
    await savePiAgentReplayCache(KEY, [line("a")], "7", null);
    const entry = await loadPiAgentReplayCache(KEY);
    expect(entry!.anchorId).toBe("7");
    expect(entry!.epoch).toBeNull();
  });

  test("无锚 → 硬删（保留既有语义）", async () => {
    await savePiAgentReplayCache(KEY, [line("a")], "9", "e");
    expect(await loadPiAgentReplayCache(KEY)).not.toBeNull();
    await savePiAgentReplayCache(KEY, [line("a")], null, "e");
    expect(await loadPiAgentReplayCache(KEY)).toBeNull();
  });
});
