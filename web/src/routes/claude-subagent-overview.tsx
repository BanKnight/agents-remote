// ── 子 agent 概览条（03e · v1.5 批 7 换代 · 2026-12-19 苹果化）────────────────
// 规格来源：design_spec.md §4.1:132（按需行「子 agent 概览条」，中性 grouped list 卡，
// 仅并行子 agent 存在时）+ redesign-v2 §6.67。CSS 单源 = v2-primitives.css 的
// button.sub / .slist / .subrow（含 .dot/.st/.tm/.ar 与 .subname 文字列），此处只消费。
//
// 单 / 多 agent 分流：
// - 单 agent（运行中）= 单行卡片点按直跳（保留 .subbar 容器类名——
//   probe-claude-detail-perf.mjs 断言 .subbar 在场）；单 agent 但非 running → 不渲染。
// - 多 agent（≥2，含已完成）= 计数条「n 个子 agent · m 运行中」+ 披露 chevron 点按展开
//   .slist 列表卡逐行跳转；完成行置灰置底；全部完成（running 归零）→ 自动折叠回单行
//   「n 个子 agent 已完成」（保留入口）；行点按 = 跳转到该子 agent 卡并展开（跳转不改
//   概览条展开状态）。状态只由 8px 状态点 + 状态字着色表达（Phosphor chevron 取代裸字符）。
//
// 回合边界推导（「新回合开始时清空」）：扫 thread.messages，先定位最后一条 user 消息的
// index，只保留 index > lastUserIndex 的 agent-container 消息——新 user 消息一落地，
// 上一回合的容器自动出局 = 概览条自动清空。无 user 消息时 lastUserIndex = -1（理论上
// 不发生：子 agent 必由 prompt 触发）。
//
// 跳转展开协议：行点按置 agentCardExpandSignalAtom（一次性信号），AgentContainer 消费后
// 置 null（防跨会话泄漏/重放）；滚动定位由 route 层 onJump（scrollToMessage）承担。

import { useAuiState } from "@assistant-ui/react";
import { atom, useAtom } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { ShellIcon } from "../components/shell/icons";
import { useT } from "../i18n";
import { formatDuration } from "../lib/utils";

/** 一次性展开信号：概览条行点按 → AgentContainer 消费（置 null 防跨会话泄漏/重放）。 */
export const agentCardExpandSignalAtom = atom<{ index: number } | null>(null);

type SubagentOverviewStatus = "running" | "complete" | "error" | "interrupted";

export type SubagentOverviewEntry = {
  index: number;
  subagentType: string;
  description: string;
  status: SubagentOverviewStatus;
  durationMs?: number;
};

// agent-container 消息的 custom 元数据子集（route 文件的 AgentContainerCustom 为模块私有，
// 本模块不 import route 文件——防循环依赖，只声明这里消费的字段）。
type AgentContainerCustomLite = {
  systemMessageType?: string;
  subagentType?: string;
  description?: string;
  tailResult?: unknown;
  tailIsError?: boolean;
  isInterrupted?: boolean;
  tailStats?: { totalDurationMs?: number };
  progress?: { usage?: { duration_ms?: number } };
};

// 与 claude-adapter.ts deriveStatus 同语义（本地小函数，不从 route 文件 import）：
// isInterrupted → interrupted；tailResult 已到 → error/complete；否则 running。
function deriveEntryStatus(input: {
  hasTail: boolean;
  isError: boolean;
  isInterrupted: boolean;
}): SubagentOverviewStatus {
  if (input.isInterrupted) return "interrupted";
  if (input.hasTail) return input.isError ? "error" : "complete";
  return "running";
}

export function useSubagentOverview(): SubagentOverviewEntry[] {
  // useAuiState = useSyncExternalStore（Object.is 比较）：selector 只产出 JSON 签名
  // 字符串（primitive，稳定），数组由 useMemo 从签名 parse（与 route 文件
  // runningAgentsSignature 同款防重渲染纪律）。
  const signature = useAuiState((s) => {
    const messages = s.thread.messages;
    let lastUserIndex = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].role === "user") lastUserIndex = i;
    }
    const entries: SubagentOverviewEntry[] = [];
    for (let i = lastUserIndex + 1; i < messages.length; i++) {
      const custom = (messages[i].metadata?.custom ?? {}) as AgentContainerCustomLite;
      if (custom.systemMessageType !== "agent-container") continue;
      entries.push({
        index: i,
        subagentType: custom.subagentType ?? "Agent",
        description: custom.description ?? "",
        status: deriveEntryStatus({
          hasTail: custom.tailResult != null,
          isError: custom.tailIsError === true,
          isInterrupted: custom.isInterrupted === true,
        }),
        durationMs: custom.tailStats?.totalDurationMs ?? custom.progress?.usage?.duration_ms,
      });
    }
    return JSON.stringify(entries);
  });
  return useMemo(() => JSON.parse(signature) as SubagentOverviewEntry[], [signature]);
}

export function SubagentOverviewBar({ onJump }: { onJump: (index: number) => void }) {
  const { t } = useT();
  const entries = useSubagentOverview();
  const runningCount = entries.filter((entry) => entry.status === "running").length;
  const [, setExpandSignal] = useAtom(agentCardExpandSignalAtom);
  // 全部完成（running 归零）→ 自动折叠回单行「已完成」（保留入口）。
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (runningCount === 0) setExpanded(false);
  }, [runningCount]);
  // 排序：entries 扫描时已按 index 升序产出，filter 分段即保持段内 index 升序——
  // running 段在前，非 running（完成/错误/中断）置灰置底。
  const orderedEntries = useMemo(
    () => [
      ...entries.filter((entry) => entry.status === "running"),
      ...entries.filter((entry) => entry.status !== "running"),
    ],
    [entries],
  );

  if (entries.length === 0) return null;
  // 单 agent 非 running → 概览条仅并行子 agent 存在时出现（spec §4.1:132）。
  if (entries.length === 1 && entries[0].status !== "running") return null;

  // 分支 A：单 agent（运行中）= 单行卡片点按直跳（复用 button.sub 卡片语言；
  // probe-claude-detail-perf.mjs 断言 .subbar 在场，类名保留）。
  if (entries.length === 1) {
    const agent = entries[0];
    return (
      <div
        role="group"
        aria-label={t("claude.agent.runningAriaLabel")}
        className="subbar shrink-0 px-3 py-1.5 sm:px-5"
      >
        <button type="button" onClick={() => onJump(agent.index)} className="sub text-body">
          <span aria-hidden="true" className="dot run" />
          <span className="subname">
            <span className="nt">{agent.subagentType}</span>
            {agent.description ? (
              <>
                <span className="sdot">·</span>
                <span className="nd text-subhead">{agent.description}</span>
              </>
            ) : null}
          </span>
          <span className="sr-only">{t("status.running")}</span>
          <ShellIcon name="chevron-right" className="ar size-3.5" />
        </button>
      </div>
    );
  }

  // 分支 B：多 agent = 计数条头行 + 展开列表卡（workspace-subagent-list）。
  return (
    <div
      role="group"
      aria-label={t("claude.agent.overviewAriaLabel")}
      className="flex shrink-0 flex-col gap-1.5 px-3 py-1.5 sm:px-5"
    >
      <button
        type="button"
        className={"sub text-body" + (runningCount === 0 ? " complete" : "")}
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        <span aria-hidden="true" className={runningCount > 0 ? "dot run" : "dot done"} />
        <span className="subname">
          {runningCount > 0 ? (
            <>
              <span className="nt">
                {t("claude.agent.subagentTotal", { count: entries.length })}
              </span>
              <span className="sdot">·</span>
              <span className="nactive">
                {t("claude.agent.subagentRunning", { running: runningCount })}
              </span>
            </>
          ) : (
            <span className="nt">
              {t("claude.agent.subagentDoneShort", { count: entries.length })}
            </span>
          )}
        </span>
        <ShellIcon name="chevron-right" className={"ar size-3.5" + (expanded ? " open" : "")} />
      </button>
      {expanded ? (
        <div className="slist">
          {orderedEntries.map((entry) => {
            const isRunning = entry.status === "running";
            return (
              <button
                key={entry.index}
                type="button"
                className={
                  "subrow text-body " +
                  (isRunning ? "" : "complete") +
                  (entry.status === "error" ? " error" : "")
                }
                onClick={() => {
                  // 跳转 + 一次性展开信号；不碰 expanded = 跳转不改概览条展开状态。
                  setExpandSignal({ index: entry.index });
                  onJump(entry.index);
                }}
              >
                <span
                  aria-hidden="true"
                  className={
                    entry.status === "running"
                      ? "dot run"
                      : entry.status === "error"
                        ? "dot err"
                        : "dot done"
                  }
                />
                <span className="subname">
                  <span className="nt">{entry.subagentType}</span>
                  {entry.description ? (
                    <>
                      <span className="sdot">·</span>
                      <span className="nd text-subhead">{entry.description}</span>
                    </>
                  ) : null}
                </span>
                <span className="st text-footnote">
                  {entry.status === "running"
                    ? t("status.running")
                    : entry.status === "complete"
                      ? t("claude.agent.statusComplete")
                      : entry.status === "error"
                        ? t("status.error")
                        : t("claude.agent.statusInterrupted")}
                </span>
                {entry.durationMs && entry.durationMs > 0 ? (
                  <span className="tm text-footnote">{formatDuration(entry.durationMs)}</span>
                ) : null}
                <ShellIcon name="chevron-right" className="ar size-3.5" />
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
