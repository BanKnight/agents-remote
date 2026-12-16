import type { CompositionEvent } from "react";
import { isDiagEnabled, recordDiag } from "./diag-log";

/**
 * 输入法组合期诊断（2026-12-16「第三方输入法把前面已输入内容改写」取证）。
 *
 * 现象偶发、无法按需复现，因此做成「正常使用即在采集」的被动观察：只在 IME 组合期
 * （compositionstart → update… → end）工作，稳态（未组合）零开销；开关走全局诊断
 * 开关（设置页「诊断日志」+ 悬浮球查看/复制），关闭时连快照计算都不做。
 *
 * 采集什么（环形缓冲只有 24 行，必须压缩）：
 * 1. 组合期「已提交前缀被改写」——compositionstart 时记下光标前的文本前缀；此后
 *    每次 compositionupdate 若 `value.slice(0, anchor) !== prefix`，即用户看到的
 *    「前面的字变了」的直接签名（受控 textarea 回写落后于 IME 组合串时会出现）。
 * 2. 组合期「preedit 不在 value 里」——`data` 非空而 `value` 不含 `data`，说明
 *    DOM 值丢了组合串（部分第三方键盘的已知行为），是机制层证据。
 * 3. 每次组合结束打一行摘要（updates / missingPreedit / prefix 是否保持），
 *    用于比对 agent composer 与终端 composer 的 A/B。
 *
 * 判定只作证据分类（prefixChanged / preeditMissing），不改变任何输入行为。
 */

/** 异常行只留断点附近片段（前后各 24 字符），防长草稿把 24 行缓冲刷掉。 */
const SAMPLE = 24;

type Probe = { value: string; selectionStart: number | null };

type Session = {
  anchor: number;
  prefix: string;
  updates: number;
  missing: number;
  changed: boolean;
};

export type ImeWatch = {
  start(probe: Probe): void;
  update(probe: Probe, data: string | undefined): void;
  end(probe: Probe): void;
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
}): ImeWatch {
  let session: Session | null = null;

  return {
    start(probe) {
      if (!deps.enabled()) {
        session = null;
        return;
      }
      const anchor = probe.selectionStart ?? probe.value.length;
      session = {
        anchor,
        prefix: probe.value.slice(0, anchor),
        updates: 0,
        missing: 0,
        changed: false,
      };
    },
    update(probe, data) {
      if (!session) return;
      const s = session;
      s.updates += 1;
      const prefixNow = probe.value.slice(0, s.anchor);
      if (prefixNow !== s.prefix) {
        const at = firstDiff(prefixNow, s.prefix);
        deps.emit(
          `prefixChanged at=${at} was="${clip(s.prefix.slice(at))}" now="${clip(prefixNow.slice(at))}"` +
            ` data="${clip(data ?? "")}" sel=${probe.selectionStart ?? "null"} len=${probe.value.length}`,
        );
        // 基线改为当前前缀：同一组合内后续更新只报“新一轮改写”，不逐帧重复同一条。
        s.prefix = prefixNow;
        s.changed = true;
      }
      if (data && !probe.value.includes(data)) {
        s.missing += 1;
      }
    },
    end(probe) {
      if (!session) return;
      const s = session;
      session = null;
      const prefixNow = probe.value.slice(0, s.anchor);
      const prefixChanged = prefixNow !== s.prefix;
      if (prefixChanged) {
        const at = firstDiff(prefixNow, s.prefix);
        deps.emit(
          `commitPrefixChanged at=${at} was="${clip(s.prefix.slice(at))}"` +
            ` now="${clip(prefixNow.slice(at))}" len=${probe.value.length}`,
        );
      }
      if (s.updates > 0 || s.missing > 0) {
        deps.emit(
          `end updates=${s.updates} preeditMissing=${s.missing} prefix=${s.changed || prefixChanged ? "changed" : "ok"}` +
            ` len=${probe.value.length}`,
        );
      }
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
 */
export const composerImeHandlers = {
  onCompositionStart: (e: CompositionEvent<HTMLTextAreaElement>) => imeWatch.start(e.currentTarget),
  onCompositionUpdate: (e: CompositionEvent<HTMLTextAreaElement>) =>
    imeWatch.update(e.currentTarget, e.data),
  onCompositionEnd: (e: CompositionEvent<HTMLTextAreaElement>) => imeWatch.end(e.currentTarget),
};
