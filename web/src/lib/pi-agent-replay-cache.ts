// Pi agent 会话回放缓存（逻辑层）：镜像 codex-replay-cache.ts 对 pi-agent-adapter 锚机制
// 的适配——pi 的增量回放锚（?since=<seq>）活在 usePiAgentSession 的 lastSeqRef/rawMessages
// 组件内存里，切走会话再切回 / PWA 被回收 / 刷新后随 state 一起丢失，只能全量回放。本层
// 把「定格态锚 + 其原始条目窗口」持久化，remount 时恢复窗口即刻呈现 + WS 带 since 锚，
// 服务端 delta 只补离开期间的增量。
//
// 与 codex 版的差异：
// - 锚 = 顶层单调 seq（pi 消息无 id，relay 写入时自增；见 shared PiAgentStreamServerMessage
//   与 pi-relay.ts piLineAnchorId）。存为 string（存储层 StoredEntry.cursorUuid 单串形状）。
// - raw 条目 = pi-adapter 的 PiRawItem（echo/message），序列化 JSONL 落盘；恢复端 adapter
//   逐行 parse 回对象。
// - key 前缀 piAgentReplayCache:（同 IDB 库共享全局 LRU 预算——claude+codex+pi 合计 50M
//   上限，淘汰按 savedAt 统一最旧优先）。

import { createIdbReplayStore } from "./replay-cache-store";
import type { ReplayCacheStore, StoredEntry } from "./replay-cache-store";

/** 单 entry 行数上限：截头保尾（窗口语义 = 最近历史，锚在尾部天然保留）。 */
export const PI_AGENT_REPLAY_CACHE_MAX_LINES = 600;
/** 全局字符上限（与 claude/codex 版同值，共享预算）。 */
export const PI_AGENT_REPLAY_CACHE_MAX_TOTAL_CHARS = 50_000_000;

/** 对外形态：raw 是 JSONL 行数组（调用方逐行 parse 回 PiRawItem）。 */
export type PiAgentReplayCacheEntry = {
  v: 1;
  /** 定格态锚（顶层 seq 的字符串形式）；恢复端直接作为 ?since= 使用。 */
  anchorId: string;
  /** 锚所属 runtime 纪元（服务端 session_init 下发）；null = 旧缓存无纪元 → 服务端
   *  收不到 epoch 即按全量回放（安全降级）。 */
  epoch: string | null;
  savedAt: number;
  raw: string[];
};

/** 存储层 cursorUuid 是单串：`<epoch>|<seq>`（epoch 为 UUID、seq 为数字，分隔无歧义）。 */
const EPOCH_SEPARATOR = "|";

export function piAgentReplayCacheKey(projectName: string, sessionId: string): string {
  // 项目名可含 `/`（目录型项目），与 piAgentStreamUrl 同款编码防 key 歧义。
  return `${PI_AGENT_REPLAY_CACHE_PREFIX}${encodeURIComponent(projectName)}/${encodeURIComponent(sessionId)}`;
}

const PI_AGENT_REPLAY_CACHE_PREFIX = "piAgentReplayCache:";

// 存储注入 seam：生产懒创建（每页面加载一次）；无 indexedDB 的环境工厂返回 null =
// 全降级。测试注入内存实现（bun/jsdom 无 IDB）。
let activeStore: ReplayCacheStore | null | undefined;

function getStore(): ReplayCacheStore | null {
  if (activeStore === undefined) activeStore = createIdbReplayStore();
  return activeStore;
}

/** @internal 测试注入（bun/jsdom 无 indexedDB）；传 null 还原生产懒创建路径。 */
export function setPiAgentReplayCacheStoreForTests(store: ReplayCacheStore | null): void {
  activeStore = store ?? undefined;
}

/** 读取并校验：墓碑 / v / anchorId / raw 任一不满足按 miss（损坏不传播，走全量回退）。 */
export async function loadPiAgentReplayCache(key: string): Promise<PiAgentReplayCacheEntry | null> {
  try {
    const record = await getStore()?.load(key);
    if (!record || "removed" in record) return null;
    if (record.v !== 1 || !record.cursorUuid || typeof record.raw !== "string") return null;
    const raw = record.raw.length > 0 ? record.raw.split("\n") : [];
    if (raw.length === 0) return null;
    const [anchorId, epoch] = splitAnchor(record.cursorUuid);
    return { v: 1, anchorId, epoch, savedAt: record.savedAt, raw };
  } catch {
    return null;
  }
}

/**
 * 保存：raw 是序列化行数组（adapter 端 JSON.stringify 每条目）；anchorId 为最后一条
 * 可锚帧的 seq——null = 窗口内无可锚帧 → 硬删（恢复端推不出锚）。epoch = 该锚所属
 * runtime 进程（session_init 下发），null 时按旧形态存单串（恢复端不带 epoch）。
 */
export async function savePiAgentReplayCache(
  key: string,
  raw: string[],
  anchorId: string | null,
  epoch: string | null,
): Promise<void> {
  try {
    const store = getStore();
    if (!store) return;
    const lines = capByLines(raw);
    if (!anchorId || lines.length === 0) {
      await store.remove(key);
      return;
    }
    const entry: StoredEntry = {
      savedAt: Date.now(),
      v: 1,
      cursorUuid: epoch ? `${epoch}${EPOCH_SEPARATOR}${anchorId}` : anchorId,
      resume: false,
      raw: lines.join("\n"),
    };
    try {
      await store.putUnlessTombstone(key, entry);
    } catch {
      // 配额等存储失败：淘汰后重试一次（重试成功即收口；仍失败外层 catch 静默放弃）。
      await evictForCapacity(store, key);
      await store.putUnlessTombstone(key, entry);
      return;
    }
    // 例行全局 cap 收口（共享 claude+codex+pi 预算；正常路径零 victims 空扫）。
    await evictForCapacity(store, key);
  } catch {
    // 隐私模式 / 配额 / 序列化异常：静默降级（增强能力退回全量回放）。
  }
}

/** 清档并立墓碑（会话删除清扫；语义同 codex 版 clearCodexReplayCache）。 */
export async function clearPiAgentReplayCache(key: string): Promise<void> {
  try {
    await getStore()?.tombstone(key);
  } catch {
    // ignore
  }
}

/** 项目级清扫（删除/重命名项目后）：**硬删**而非墓碑（rename A→B→A 陷阱，见 codex 版同款注释）。 */
export async function clearProjectPiAgentReplayCache(projectName: string): Promise<void> {
  try {
    const store = getStore();
    if (!store) return;
    const prefix = `${PI_AGENT_REPLAY_CACHE_PREFIX}${encodeURIComponent(projectName)}/`;
    await store.deleteMany(await store.listKeys(prefix));
  } catch {
    // ignore
  }
}

/** `<epoch>|<seq>` → [seq, epoch]；无分隔 = 旧缓存（[原串, null]）。 */
function splitAnchor(composite: string): [anchorId: string, epoch: string | null] {
  const at = composite.lastIndexOf(EPOCH_SEPARATOR);
  if (at < 0) return [composite, null];
  return [composite.slice(at + 1), composite.slice(0, at)];
}

/** 截头保尾：只行数 cap（字符截断已废除——IDB 配额下落盘不截断）。 */
function capByLines(raw: string[]): string[] {
  return raw.length > PI_AGENT_REPLAY_CACHE_MAX_LINES
    ? raw.slice(-PI_AGENT_REPLAY_CACHE_MAX_LINES)
    : raw;
}

/** 全局配额（共享预算）：meta 小记录汇总，超限按 savedAt 最旧优先淘汰他人（不含 selfKey）。 */
async function evictForCapacity(store: ReplayCacheStore, selfKey: string): Promise<void> {
  const rows = await store.listMeta();
  let total = 0;
  for (const row of rows) total += row.chars;
  if (total <= PI_AGENT_REPLAY_CACHE_MAX_TOTAL_CHARS) return;
  const victims = rows.filter((row) => row.key !== selfKey).sort((a, b) => a.savedAt - b.savedAt);
  const doomed: string[] = [];
  for (const row of victims) {
    doomed.push(row.key);
    total -= row.chars;
    if (total <= PI_AGENT_REPLAY_CACHE_MAX_TOTAL_CHARS) break;
  }
  if (doomed.length > 0) await store.deleteMany(doomed);
}
