// M5-b 审批中心数据 hook（§6.4）：REST 初值 + approvals-stream WS 推送合并进**同一个
// query cache**（单一数据管道——快照全量替换，无增量 merge 分支）。enabled=false 即断流。
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  ApprovalRespondRequest,
  ApprovalSummary,
  ApprovalsStreamServerMessage,
} from "@agents-remote/shared";
import { MCP_ADMIN_MANAGE_TOOLS } from "@agents-remote/shared";

import { approvalsStreamUrl, fetchApprovals, respondApproval } from "../api/client";

export const APPROVALS_QUERY_KEY = ["approvals"] as const;

// approvals-stream WS 单订阅（模块级引用计数）：状态栏审批段（及未来消费方）
// 各自 useApprovals(true) 时，历史上每实例各开一条 /api/approvals/stream（§6.12k review 记档
// 的双 WS 待办）。计数收敛 = 第一个 enabled 实例开连接、最后一个卸载才关；帧写入同一 query
// cache（APPROVALS_QUERY_KEY 单 key，各实例 useQuery 自动 dedupe，连接用哪个实例的
// queryClient 写入行为一致）。
let approvalsWsRefCount = 0;
let approvalsWsSocket: WebSocket | null = null;
let approvalsWsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
const APPROVALS_WS_RECONNECT_MS = 500;

function openApprovalsSocket(getClient: () => ReturnType<typeof useQueryClient>): void {
  // 防重入：已有连接或已排重连时不再开（onclose 双发、重连等待期新实例挂载均不叠连）。
  if (approvalsWsSocket || approvalsWsReconnectTimer) return;
  const queryClient = getClient();
  const socket = new WebSocket(approvalsStreamUrl());
  approvalsWsSocket = socket;
  socket.onmessage = (event) => {
    try {
      const frame = JSON.parse(String(event.data)) as ApprovalsStreamServerMessage;
      if (frame.type === "approvals") {
        queryClient.setQueryData(APPROVALS_QUERY_KEY, { approvals: frame.approvals });
      }
    } catch {
      // 非 JSON 帧忽略（与 session-stream 同纪律）
    }
  };
  socket.onclose = () => {
    // 连接断开清引用：后续实例卸载时 refCount 已归零守卫，不再对已关闭 socket 二次 close。
    if (approvalsWsSocket === socket) approvalsWsSocket = null;
    // §6.5 补强批：断线自愈——仍有订阅者时 500ms 固定间隔重连（间隔抄 claude-adapter
    // scheduleReconnect；心跳不做，15s REST refetch 兜底已在）。服务端 open 即推全量
    // 快照，重连零额外同步。refCount=0（主动关闭路径）不重连。
    if (approvalsWsRefCount > 0 && !approvalsWsReconnectTimer) {
      approvalsWsReconnectTimer = setTimeout(() => {
        approvalsWsReconnectTimer = null;
        openApprovalsSocket(getClient);
      }, APPROVALS_WS_RECONNECT_MS);
    }
  };
}

function connectApprovalsStream(getClient: () => ReturnType<typeof useQueryClient>): void {
  approvalsWsRefCount += 1;
  openApprovalsSocket(getClient);
}

function disconnectApprovalsStream(): void {
  approvalsWsRefCount -= 1;
  if (approvalsWsRefCount === 0) {
    // 全部消费面卸载：取消 pending 重连 + 关连接（onclose 到达时 refCount 已 0，不再排）。
    if (approvalsWsReconnectTimer) {
      clearTimeout(approvalsWsReconnectTimer);
      approvalsWsReconnectTimer = null;
    }
    if (approvalsWsSocket) {
      approvalsWsSocket.close();
      approvalsWsSocket = null;
    }
  }
}

/**
 * 全局待审批快照（审批中心本职：桌面 ApprovalPopover / 移动 MobileApprovalSheet /
 * 状态栏审批段）。enabled 期间持有 WS 订阅（模块级引用计数单订阅）：连接即推全量
 *（open 时服务端先发一帧），之后任何 registry 变更推全量 → setQueryData 整体替换。
 * WS 断线自愈：仍有订阅者时 500ms 固定间隔重连（§6.5 补强批）；REST fallback 兜底
 *（refetchOnWindowFocus 全局关 → 显式 refetchInterval 兜底 15s，仅 enabled 期）。
 * 会话 composer blocked 不消费快照（2026-11-03 起走 session_init.anchor 作废机制，
 * pending 只看聊天流）。
 */
const EMPTY_APPROVALS: ApprovalSummary[] = [];

export function useApprovals(enabled: boolean, options?: { poll?: boolean }) {
  const queryClient = useQueryClient();
  const poll = options?.poll ?? true;
  const query = useQuery({
    enabled,
    queryFn: fetchApprovals,
    queryKey: APPROVALS_QUERY_KEY,
    // WS 主导、REST 只作兜底：staleTime 拉到与轮询同档，避免新 observer 挂载时
    // 撞一次无谓 GET（全局 staleTime 仅 5s）。
    staleTime: 15_000,
    refetchInterval: enabled && poll ? 15_000 : false,
  });

  useEffect(() => {
    if (!enabled) return;
    connectApprovalsStream(() => queryClient);
    return () => disconnectApprovalsStream();
  }, [enabled, queryClient]);

  return { approvals: query.data?.approvals ?? EMPTY_APPROVALS };
}

/** 列表行审批徽章键：projectName + sessionId（会话 id 跨项目也可能撞，项目限定）。 */
export function approvalSessionKey(projectName: string, sessionId: string): string {
  return `${projectName}:${sessionId}`;
}

/** 待审批按会话聚合（列表行徽章单源）：key = approvalSessionKey(projectName, sessionId)。 */
export function countApprovalsBySession(
  approvals: readonly ApprovalSummary[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of approvals) {
    const key = approvalSessionKey(item.projectName, item.sessionId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 全局待审批快照的会话级计数（自带 WS 订阅，列表容器用）。
 * 不挂轮询：15s REST 兜底由状态栏 / 审批中心等 leader 消费面承担——若每个列表 observer
 * 也各挂一个 refetchInterval，QueryObserver 会各建一个 setInterval（错相），GET 随观察者数倍增。 */
export function useApprovalCounts(enabled = true): Map<string, number> {
  const { approvals } = useApprovals(enabled, { poll: false });
  return useMemo(() => countApprovalsBySession(approvals), [approvals]);
}

/** 单卡应答（allow/deny）。成功后服务端广播新快照 → WS 帧已更新卡片，无需本地乐观删。 */
export function useRespondApproval() {
  return useMutation({
    mutationFn: (request: ApprovalRespondRequest) => respondApproval(request),
  });
}

/** 审批卡片 hot 高亮判定（11 原型 CLI 卡的 cmd.hot 强写红）：写文件族工具恒红；Bash 按内容启发
 * rm / git push（原型仅 git push 卡明确红，机械规则记档）。桌面 ApprovalPopover 与移动
 * MobileApprovalSheet 共用单源。admin 管理卡恒红（project_delete 销毁性最强，管理面
 * 一律按破坏面提示）。
 * 工具名按小写归一：claude/codex 用大写（Bash/Write），pi 工具名小写（bash/write/edit），
 * 两套口径同判——否则 pi 审批卡全丢 hot 高亮。 */
const HOT_TOOLS = new Set(["write", "edit", "multiedit", "notebookedit"]);
const HOT_SHELL_TOOLS = new Set(["bash", "powershell"]);
const HOT_COMMAND_RE = /\b(rm|git push)\b/;
const ADMIN_HOT_TOOLS = new Set(MCP_ADMIN_MANAGE_TOOLS);

export function isHotTool(item: ApprovalSummary): boolean {
  const tool = item.toolName.toLowerCase();
  if (ADMIN_HOT_TOOLS.has(tool)) return true;
  if (HOT_TOOLS.has(tool)) return true;
  if (HOT_SHELL_TOOLS.has(tool)) return HOT_COMMAND_RE.test(item.inputSummary);
  return false;
}

/**
 * 「全部允许」两段确认 + 批量应答单源（桌面 ApprovalPopover 05f 与移动 MobileApprovalSheet 11
 * 同逻辑收敛）：首点 startConfirmAll 进入待确认态，再点 respondAll 执行——逐个转发（§6.4：
 * 批量允许 = 逐个调用，同会话内 CLI 逐条消费），allSettled 部分失败时失败卡留列表可重试
 *（成功卡已被服务端注销广播移除），全部落定后退确认态；容器关闭时调 resetConfirmAll。
 * 单卡应答共用同一 respond mutation（isPending 统一冻结全部卡片）。
 */
export function useApprovalCenter(approvals: ApprovalSummary[]) {
  const respond = useRespondApproval();
  const [confirmAll, setConfirmAll] = useState(false);
  const pendingCount = approvals.length;
  const respondAll = () => {
    void Promise.allSettled(
      approvals.map((item) =>
        respond.mutateAsync({
          controlRequestId: item.controlRequestId,
          decision: "allow",
          projectName: item.projectName,
          sessionId: item.sessionId,
        }),
      ),
    ).then(() => setConfirmAll(false));
  };
  return {
    confirmAll,
    pendingCount,
    respond,
    respondAll,
    startConfirmAll: () => setConfirmAll(true),
    resetConfirmAll: () => setConfirmAll(false),
  };
}
