import { useEffect, useRef, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";
import type { EffortLevel } from "@agents-remote/shared";
import { EFFORT_LEVELS } from "@agents-remote/shared";

import { Button, Dialog as GlisseDialog } from "glisse";

import { getAgentSession } from "../../api/client";
import { claudeBridgeKey, getClaudeBridge } from "../../routes/claude-adapter";
import {
  modelDisplayLabel,
  PERMISSION_MODE_LABELS,
  resolveCurrentModelAlias,
} from "../../routes/ClaudeSessionDetailRoute";
import { useT } from "../../i18n";
import { useMobileDialogFocus } from "../shell/dialog-focus";
import { ShellIcon } from "../shell/icons";
import type { InfoSheetVariant } from "../shell/info-sheet";
import { MobileSheet, SHEET_UNMOUNT_DELAY_MS } from "../shell/mobile-sheet";
import { glisseDialogBodyClassName, isTurnActive } from "../shell/shell-primitives";
import { useConfirm } from "../shell/confirm-dialog";

/**
 * 运行配置下钻字段（第八轮批次 2b）：ℹ 实例信息浮层的模型/权限/推理 effort 三设置行
 * （InfoField.onSelect）各自点开的单字段选择面——03k:65-67 三行 › chevron affordance 的
 * 第二层。切换协议只走 WS bridge（registry 取用，无 REST 路由）：model/permission =
 * in-process control_request；effort = set_runtime_effort（服务端重启 CLI --resume，WS 断开
 * 重连）——与会话页 ModelSelector/PermissionModeSelector/EffortSelector 同一协议面，本组件
 * 是 ℹ 浮层的便捷入口（无 spinner/回滚状态机，切换即收起，值由 detail 查询刷新回填）。
 * 选项数据复用 detail 查询（同 queryKey 缓存零额外网络）+ 共用映射函数（modelDisplayLabel /
 * PERMISSION_MODE_LABELS / EFFORT_LEVELS），不复制会话页逻辑。
 */
export type RuntimeConfigField = "model" | "permission" | "effort";

/** 权限模式枚举 fallback（对齐 PermissionModeSelector：server 未 advertise 时的兜底集）。 */
const FALLBACK_PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "bypassPermissions",
  "plan",
  "auto",
  "dontAsk",
];

export function RuntimeConfigDialog({
  field,
  onOpenChange,
  projectName,
  sessionId,
  variant,
}: {
  field: RuntimeConfigField;
  onOpenChange: (open: boolean) => void;
  projectName: string;
  sessionId: string;
  variant: InfoSheetVariant;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const { confirm, holder } = useConfirm();
  const detail = queryClient.getQueryData<Awaited<ReturnType<typeof getAgentSession>>>([
    "projects",
    projectName,
    "agent-sessions",
    sessionId,
  ]);
  const bridge = getClaudeBridge(claudeBridgeKey(projectName, sessionId));
  const session = detail?.session;

  // 受控关闭桥（open 恒 true 会让 Radix exit 动画被父级卸载截断，见 SHEET_UNMOUNT_DELAY_MS）。
  const [open, setOpen] = useState(true);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    [],
  );
  const requestClose = () => {
    setOpen(false);
    closeTimerRef.current = setTimeout(() => onOpenChange(false), SHEET_UNMOUNT_DELAY_MS);
  };

  const title =
    field === "model"
      ? t("session.instanceInfo.model")
      : field === "permission"
        ? t("session.instanceInfo.permission")
        : t("session.instanceInfo.effort");

  const modalFocusRef = useMobileDialogFocus(open);

  type Option = { value: string; label: string; description?: string; active: boolean };
  const options: Option[] = (() => {
    if (field === "model") {
      const resolved = detail?.availableModelResolved;
      const current = resolveCurrentModelAlias(session?.modelAlias ?? session?.model, resolved);
      return (detail?.availableModels ?? []).map((modelId) => ({
        value: modelId,
        label: modelDisplayLabel(modelId),
        description: resolved?.[modelId],
        active: modelId === current,
      }));
    }
    if (field === "permission") {
      const advertised = detail?.availablePermissionModes ?? [];
      const modes = advertised.length > 0 ? advertised : FALLBACK_PERMISSION_MODES;
      return modes.map((mode) => ({
        value: mode,
        label: PERMISSION_MODE_LABELS[mode] ?? mode,
        active: mode === session?.permissionMode,
      }));
    }
    const current: EffortLevel = session?.effort ?? "high";
    return EFFORT_LEVELS.map((level) => ({
      value: level,
      label: level,
      active: level === current,
    }));
  })();

  const pick = async (value: string) => {
    if (!bridge) return;
    if (field === "model") {
      bridge.switchModel(value);
    } else if (field === "permission") {
      bridge.switchPermissionMode(value);
    } else {
      // effort = CLI 重启（--resume 重连），running 中切换会打断当前 turn——与会话页
      // onSelectEffort 同款 danger confirm；无流内信号，detail 失效重取后才见新值。
      // turn 判定读 REST detail 的 status——壳状态由 sessions-stream 广播保鲜
      //（invalidate detail query），两入口自然同源。
      if (session && isTurnActive(session.status)) {
        const ok = await confirm({
          cancelLabel: t("cancel"),
          confirmLabel: t("claude.effort.restart"),
          message: t("claude.effort.restartConfirmRunning"),
          title: t("claude.effort.restartTitle"),
          tone: "danger",
        });
        if (!ok) return;
      }
      bridge.switchEffort(value as EffortLevel);
    }
    requestClose();
    void queryClient.invalidateQueries({
      exact: true,
      queryKey: ["projects", projectName, "agent-sessions", sessionId],
    });
  };

  const optionsList = (
    <>
      <div className="mt-2.5 border-t border-sep-row" />
      <div className="divide-y divide-sep-row">
        {bridge ? (
          options.map((option) => (
            <button
              className="flex w-full cursor-pointer items-center py-[11px] text-left text-footnote transition active:opacity-60"
              key={option.value}
              onClick={() => void pick(option.value)}
              type="button"
            >
              <span className="min-w-0">
                <span className="block truncate text-ink-1">{option.label}</span>
                {option.description ? (
                  <span className="mt-0.5 block truncate font-mono text-caption text-ink-2">
                    {option.description}
                  </span>
                ) : null}
              </span>
              {option.active ? (
                <ShellIcon className="ml-auto h-4 w-4 shrink-0 text-primary" name="check" />
              ) : null}
            </button>
          ))
        ) : (
          <p className="py-[11px] text-footnote text-ink-2">
            {t("session.runtimeConfig.unavailable")}
          </p>
        )}
      </div>
    </>
  );

  if (variant === "sheet") {
    // sheet 形态走 MobileSheet 单源（§6.12n：悬浮卡片 + 滑入滑出 + 下拉收起，与实例信息
    // sheet 同一容器）；标题由 glisse Sheet 的 `.lg-sheet-bar` 承担。
    return (
      <MobileSheet onOpenChange={(o) => !o && requestClose()} open={open} title={title}>
        {optionsList}
        <div className="kbtns">
          <button className="c cursor-pointer" onClick={requestClose} type="button">
            {t("cancel")}
          </button>
        </div>
        {/* effort running 切换的 danger confirm（useConfirm holder，原生 dialog 顶层栈叠放）。 */}
        {holder}
      </MobileSheet>
    );
  }

  return (
    <>
      {/* 桌面居中卡 = glisse Dialog（原生 <dialog>，与实例信息 modal 同形制）。旧 Radix modal
          的 body `hideOthers` 会把叠在其上的 glisse Dialog（effort running 的确认框）整树置
          `aria-hidden`（同 info-sheet 2026-12-15 retry 探针实锤）——原生 dialog 顶层栈无此遮罩。 */}
      <GlisseDialog
        actions={<Button onClick={requestClose}>{t("cancel")}</Button>}
        onOpenChange={(next) => !next && requestClose()}
        open={open}
        ref={modalFocusRef}
        title={title}
      >
        <div className={glisseDialogBodyClassName}>{optionsList}</div>
      </GlisseDialog>
      {holder}
    </>
  );
}
