import type { CompositionEvent, FormEvent } from "react";
import { isDiagEnabled, recordDiag } from "./diag-log";

/**
 * 输入法组合期诊断（2026-12-16「第三方输入法把前面已输入内容改写」取证）。
 *
 * 现象偶发、无法按需复现，因此做成「正常使用即在采集」的被动观察：只在 IME 组合期
 * （compositionstart → update… → end）工作，稳态（未组合）零开销；开关走全局诊断
 * 开关（设置页「诊断日志」+ 悬浮球查看/复制），关闭时连快照计算都不做。
 *
 * 采集什么（环形缓冲只有 24 行，必须压缩）：
 * 1. 组合期「已提交前缀被改写」——组合开始时记下光标前的文本前缀；此后每次组合事件
 *    若 `value.slice(0, anchor) !== prefix`，即用户看到的「前面的字变了」的直接签名
 *    （受控 textarea 回写落后于 IME 组合串时会出现）。
 * 2. 组合期「preedit 不在 value 里」——`data` 非空而 `value` 不含 `data`，说明
 *    DOM 值丢了组合串（部分第三方键盘的已知行为），是机制层证据。
 * 3. 每次组合结束打一行摘要（updates / missingPreedit / prefix 是否保持），
 *    用于比对 agent composer 与终端 composer 的 A/B。
 *
 * 兜底通道（2026-12-16 用户追加）：WebKit 某些 IME（contenteditable lab 实测韩文
 * iOS Safari）**不派发 composition 事件、isComposing 恒 false**——纯靠组合事件会在
 * 这类键盘上全盲。因此同时观察 `beforeinput`（inputType = insertCompositionText 等）
 * 与 `onInput`：若看到 IME 类输入而当前没有组合会话，就开一个「fallback 会话」
 * （同样记 anchor/prefix，静默 1s 后自动结束），命中改写时打 `fallbackPrefixChanged`，
 * 并额外打一行 `beforeinputOnly` 标明「该键盘没有组合事件」。
 *
 * 判定只作证据分类，不改变任何输入行为（不 preventDefault、不写值）。
 */

/** 异常行只留断点附近片段（前后各 24 字符），防长草稿把 24 行缓冲刷掉。 */
const SAMPLE = 24;

/** fallback 会话的静默结束窗口：IME 事件停顿超过该时长即视为一次组合结束。 */
const FALLBACK_IDLE_MS = 1000;

type Probe = { value: string; selectionStart: number | null };

type Session = {
  anchor: number;
  prefix: string;
  updates: number;
  missing: number;
  changed: boolean;
  /** 无 composition 事件时的兜底会话（由 beforeinput / input 驱动）。 */
  fallback: boolean;
  /** 兜底会话是否以「没等到 compositionstart」开场（evidence：键盘不派组合事件）。 */
  beforeinputOnly: boolean;
  last: Probe;
};

export type ImeWatch = {
  start(probe: Probe): void;
  update(probe: Probe, data: string | undefined): void;
  end(probe: Probe): void;
  beforeInput(probe: Probe, inputType: string, isComposing: boolean): void;
  observeValue(probe: Probe): void;
};

function clip(text: string): string {
  if (text.length <= SAMPLE * 2) return text;
  return `${text.slice(0, SAMPLE)}…${text.slice(-SAMPLE)}`;
}

/** 首个不同字符的位置（前缀相等时返回两者较短的长度）。 */
function firstDiff(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

export function createImeWatch(deps: {
  enabled: () => boolean;
  emit: (text: string) => void;
  silentMs?: number;
}): ImeWatch {
  let session: Session | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const idleMs = deps.silentMs ?? FALLBACK_IDLE_MS;

  const cancelIdle = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const armIdle = () => {
    cancelIdle();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      const s = session;
      if (!s || !s.fallback) return;
      finish(s, s.last);
    }, idleMs);
  };

  /** 前缀被改写即报（基线前移，同一段内侧后续帧不重复）。 */
  const checkPrefix = (
    s: Session,
    probe: Probe,
    label: "prefixChanged" | "fallbackPrefixChanged",
    data?: string,
  ): boolean => {
    const prefixNow = probe.value.slice(0, s.anchor);
    if (prefixNow === s.prefix) return false;
    const at = firstDiff(prefixNow, s.prefix);
    deps.emit(
      `${label} at=${at} was="${clip(s.prefix.slice(at))}"` +
        ` now="${clip(prefixNow.slice(at))}"` +
        (data === undefined ? "" : ` data="${clip(data)}"`) +
        ` sel=${probe.selectionStart ?? "null"} len=${probe.value.length}`,
    );
    s.prefix = prefixNow;
    s.changed = true;
    return true;
  };

  const finish = (s: Session, probe: Probe) => {
    cancelIdle();
    session = null;
    const prefixNow = probe.value.slice(0, s.anchor);
    if (prefixNow !== s.prefix) {
      const at = firstDiff(prefixNow, s.prefix);
      deps.emit(
        `${s.fallback ? "fallback" : "commit"}PrefixChanged at=${at}` +
          ` was="${clip(s.prefix.slice(at))}" now="${clip(prefixNow.slice(at))}"` +
          ` len=${probe.value.length}`,
      );
      s.changed = true;
    }
    if (s.updates > 0 || s.missing > 0 || s.fallback) {
      deps.emit(
        `end source=${s.fallback ? "fallback" : "composition"}` +
          ` updates=${s.updates} preeditMissing=${s.missing}` +
          ` prefix=${s.changed ? "changed" : "ok"}` +
          (s.fallback ? ` beforeinputOnly=${s.beforeinputOnly ? 1 : 0}` : "") +
          ` len=${probe.value.length}`,
      );
    }
  };

  return {
    start(probe) {
      if (!deps.enabled()) {
        session = null;
        cancelIdle();
        return;
      }
      const anchor = probe.selectionStart ?? probe.value.length;
      session = {
        anchor,
        prefix: probe.value.slice(0, anchor),
        updates: 0,
        missing: 0,
        changed: false,
        fallback: false,
        beforeinputOnly: false,
        last: probe,
      };
    },
    update(probe, data) {
      if (!session) return;
      const s = session;
      s.last = probe;
      s.updates += 1;
      checkPrefix(s, probe, "prefixChanged", data);
      if (data && !probe.value.includes(data)) {
        s.missing += 1;
      }
    },
    end(probe) {
      if (!session) return;
      finish(session, probe);
    },
    beforeInput(probe, inputType, isComposing) {
      if (!deps.enabled()) {
        session = null;
        cancelIdle();
        return;
      }
      // 普通键入（insertText / deleteContentBackward 等）不参与——只跟 IME 类输入走，
      // 避免把日常输入带进诊断缓冲。
      const compositionish =
        isComposing ||
        inputType === "insertCompositionText" ||
        inputType === "deleteCompositionText";
      if (!compositionish) return;
      if (!session) {
        // 没见过 compositionstart 就来了 IME 输入 → 该键盘可能不派组合事件（兜底会话）。
        const anchor = probe.selectionStart ?? probe.value.length;
        session = {
          anchor,
          prefix: probe.value.slice(0, anchor),
          updates: 0,
          missing: 0,
          changed: false,
          fallback: true,
          beforeinputOnly: true,
          last: probe,
        };
        deps.emit(`beforeinputOnly inputType="${inputType}" isComposing=${isComposing ? 1 : 0}`);
        armIdle();
        return;
      }
      const s = session;
      s.last = probe;
      s.updates += 1;
      checkPrefix(s, probe, s.fallback ? "fallbackPrefixChanged" : "prefixChanged");
      if (s.fallback) armIdle();
    },
    observeValue(probe) {
      if (!session) return;
      const s = session;
      s.last = probe;
      if (s.fallback) s.updates += 1;
      checkPrefix(s, probe, s.fallback ? "fallbackPrefixChanged" : "prefixChanged");
      if (s.fallback) armIdle();
    },
  };
}

/** 全局单例：开关 = 诊断日志总开关（关 = 组合期也不做快照计算）。 */
const imeWatch = createImeWatch({
  enabled: isDiagEnabled,
  emit: (text) => recordDiag("ime", text),
});

/**
 * 组合期观察 handler（只读，不 preventDefault、不写值）：四个 agent composer
 * （`ComposerPrimitive.Input`）与终端 composer（`TextareaAutosize`）共用同一份，
 * 对象稳定可直接展开 `{...composerImeHandlers}`。
 *
 * `onBeforeInput` / `onInput` 是兜底通道：WebKit 某些第三方 IME 不派 composition 事件，
 * 只看组合事件会全盲（见头注「兜底通道」）。
 */
export const composerImeHandlers = {
  onCompositionStart: (e: CompositionEvent<HTMLTextAreaElement>) => imeWatch.start(e.currentTarget),
  onCompositionUpdate: (e: CompositionEvent<HTMLTextAreaElement>) =>
    imeWatch.update(e.currentTarget, e.data),
  onCompositionEnd: (e: CompositionEvent<HTMLTextAreaElement>) => imeWatch.end(e.currentTarget),
  onBeforeInput: (e: FormEvent<HTMLTextAreaElement>) => {
    const native = e.nativeEvent as InputEvent;
    imeWatch.beforeInput(e.currentTarget, native.inputType ?? "", native.isComposing === true);
  },
  onInput: (e: FormEvent<HTMLTextAreaElement>) => imeWatch.observeValue(e.currentTarget),
};
