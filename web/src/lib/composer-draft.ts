import { useEffect, useRef } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";

// Composer 草稿持久化（2026-10-02 用户需求）：输入内容只要未发送 / 未主动删除，就一直保留——
// 刷新、PWA 重开、切会话回来都在。三个 agent composer（claude / pi / acp，全部 assistant-ui
// 同构）共用本 hook 单源；storageKey 由调用方按 runtime 类型 + sessionId 组装（互不串档）。
//
// 数据流：text 经 useAuiState 订阅（ComposerState.text），变化即落 localStorage；mount /
// key 变化时从 localStorage 恢复。「发送清空」（runtime 发送后自动 clear）与「手动删空」
// 都表现为 text → ""，落盘空 = 清草稿——两个语义由同一条数据流自然覆盖，无需额外状态。
//
// localStorage 直读直写而非 atomWithLocalOnlyStorage：草稿值由 assistant-ui runtime 持有，
// React 层无需响应式读它，只在 mount / key 切换读一次，没有第二个读者。
//
// 时序门闩（lastSavedRef）：persist 与 hydrate 两个 effect 同 commit 内按声明序执行——
// persist 在前声明、基线未建时跳过，mount 首帧不会抢在恢复前把空串写盘清掉已有草稿；
// hydrate 恢复后基线记为 runtime 实际值，「恢复引发的 text 回显」与基线相等，persist
// 自然跳过，不多写。
const DRAFT_PREFIX = "composerDraft:";

/** 非空草稿的落盘防抖窗口（见 createDraftWriter 注释）。 */
export const DRAFT_SAVE_DEBOUNCE_MS = 300;

export function loadComposerDraft(storageKey: string): string {
  try {
    return localStorage.getItem(DRAFT_PREFIX + storageKey) ?? "";
  } catch {
    return "";
  }
}

export function saveComposerDraft(storageKey: string, text: string): void {
  try {
    if (text) localStorage.setItem(DRAFT_PREFIX + storageKey, text);
    else localStorage.removeItem(DRAFT_PREFIX + storageKey);
  } catch {
    // 配额满 / 隐私模式：草稿是增强能力，静默降级为不持久化。
  }
}

/**
 * 草稿写入节流器（2026-12-16 IME 取证批的伴生措施）：原实现每次按键同步写 localStorage——
 * 对本地同步存储的写放大本身廉价，但它发生在「输入法组合期」的同一任务里，是 agent composer
 * 重渲染面上终端 composer 没有的额外源（第三方 IME 的已提交前缀被改写嫌疑之一，见
 * composer-ime-watch.ts 头注）。规则：
 *
 * - 非空文本 → `schedule`（窗口内多次变更只落最后一次；连续输入时最少 300ms 一次写）；
 * - 清空（发送 / 手动删空）→ `saveNow` 立即生效（草稿清档不能等窗口，避免「已发送但草稿还在」）；
 * - 切会话 key / 组件卸载 / 页面进入后台 → `flush` 把挂起写入落地（PWA 切后台可能不再回来）。
 *
 * 抽成纯对象便于单测（不依赖 React / 定时器 mock）。
 */
export function createDraftWriter(
  save: (key: string, text: string) => void,
  delayMs = DRAFT_SAVE_DEBOUNCE_MS,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { key: string; text: string } | null = null;

  const cancelTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    schedule(key: string, text: string) {
      cancelTimer();
      pending = { key, text };
      timer = setTimeout(() => {
        timer = null;
        const p = pending;
        pending = null;
        if (p) save(p.key, p.text);
      }, delayMs);
    },
    saveNow(key: string, text: string) {
      cancelTimer();
      pending = null;
      save(key, text);
    },
    flush() {
      if (!pending) return;
      const p = pending;
      pending = null;
      cancelTimer();
      save(p.key, p.text);
    },
  };
}

export function useComposerDraft(storageKey: string) {
  const composer = useAui().composer;
  const text = useAuiState((s) => s.composer.text);
  const lastSavedRef = useRef<{ key: string; text: string } | null>(null);
  const writerRef = useRef<ReturnType<typeof createDraftWriter> | null>(null);
  if (writerRef.current === null) writerRef.current = createDraftWriter(saveComposerDraft);
  const writer = writerRef.current;

  // persist：text 偏离基线才落盘（含发送 / 删空 → 清档）。声明在 hydrate 之前——
  // mount 帧基线未建直接跳过。非空文本走防抖（连续输入不逐键写盘），清档立即生效。
  useEffect(() => {
    const saved = lastSavedRef.current;
    if (!saved) return;
    if (saved.key !== storageKey) {
      // 挂载槽位复用切了会话：旧 key 的挂起写入先落地，再补写基线；新 key 由下方
      // hydrate effect 无条件接管（旧内容不串会话）。
      writer.flush();
      saveComposerDraft(saved.key, saved.text);
      return;
    }
    if (saved.text === text) return;
    lastSavedRef.current = { key: storageKey, text };
    if (text === "") writer.saveNow(storageKey, "");
    else writer.schedule(storageKey, text);
  }, [storageKey, text, writer]);

  // hydrate + 基线：mount / key 变化时把该会话草稿写回 composer（draft 为空即清掉
  // 上一会话残留），并把基线记为恢复后的 runtime 实际值。
  useEffect(() => {
    const draft = loadComposerDraft(storageKey);
    composer.setText(draft);
    lastSavedRef.current = { key: storageKey, text: composer.getState().text };
  }, [composer, storageKey]);

  // 挂起写入的兜底落地：卸载（组件销毁 / 会话槽位回收）与页面进入后台（PWA 切走可能
  // 不再回来）都立即 flush，不丢最后一段未到防抖窗口的输入。
  useEffect(() => {
    const flush = () => writer.flush();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flush();
    };
  }, [writer]);
}
