import { useT } from "../../i18n";
import { usePinnedSessions } from "../../hooks/pinned-sessions";
import { GlissePointMenu, type GlisseMenuEntry } from "../ui/glisse-menu";
import { ShellIcon } from "../shell/icons";
import { PROJECT_ROW_TRIGGER_RING } from "../shell/project-row-actions";
import type { useInstanceRowActions } from "./instance-actions";

/** `useInstanceRowActions.build` 的产物类型（调用方持有 hook，菜单只消费动作表）。 */
export type InstanceRowActions = ReturnType<ReturnType<typeof useInstanceRowActions>["build"]>;

export { PROJECT_ROW_TRIGGER_RING };

/**
 * 左栏会话行右键 / 长按菜单（§4.8 桌面会话行交互，2026-11-02 用户拍板平板触屏对齐项目区）：
 * 2026-12-14 菜单统一批起基座 = 共享 glisse 卡片（`GlissePointMenu`，与 `ProjectRowMenu` 同
 * 形态/材质/动画），动作集 = ⋯ 菜单动作单源 `useInstanceRowActions`：置顶 ✓（trailing；
 * 即点即关）/ 了结 / 重命名…（预填当前名）/ 关闭会话（红）。触发行 dashed ring 高亮由
 * 调用方挂行 class（PROJECT_ROW_TRIGGER_RING 同常量）。
 *
 * **actions 由调用方常驻持有、作为 prop 传入**（不在此调 hook）：本菜单的动作 hook 上挂着
 * 「重命名」的 `usePromptDialog` 状态——放在本组件内会随菜单卸载一起丢失。调用方须在最外层
 * 渲染 `renameHolder`，同移动端 `mobile-workbench` 的 holders 提升口径。
 */
export function SessionRowMenu({
  actions: a,
  anchor,
  onClose,
  displayName,
  sessionId,
  settled = false,
}: {
  actions: InstanceRowActions;
  /** 触发点视口坐标（长按/右键）；null = 关闭。 */
  anchor: { x: number; y: number } | null;
  onClose: () => void;
  displayName: string;
  /** 置顶 ✓ 态读 pinned 集合；sessionId 即行键。 */
  sessionId: string;
  /** 已了结（settledAt 成立）→ 动作行显示「恢复关注」。 */
  settled?: boolean;
}) {
  const { t } = useT();
  const { pinned: pinnedSet } = usePinnedSessions();
  const pinnedNow = pinnedSet.has(sessionId);
  const items: GlisseMenuEntry[] = [
    {
      icon: <ShellIcon name="pin" />,
      label: t("workbench.pin"),
      onSelect: a.pin.run,
      trailing: pinnedNow ? (
        <span className="text-footnote font-bold text-primary">✓</span>
      ) : undefined,
    },
    {
      // 不分组：与 ⋯ 菜单对齐（settle 紧邻置顶、rename 紧跟 settle；只有 close 前分隔）。
      // 原 mt-2 单点漂移 = 同一动作集两入口视觉分组不一致（design-reviewer P3-2）。
      icon: <ShellIcon name={settled ? "refresh" : "archive"} />,
      label: a.settle.label,
      onSelect: a.settle.run,
    },
    {
      icon: <ShellIcon name="edit" />,
      label: a.rename.label,
      onSelect: () => a.rename.run(displayName),
    },
    {
      className: "mt-2",
      destructive: true,
      icon: <ShellIcon name="close" />,
      label: a.close.label,
      onSelect: a.close.run,
    },
  ];
  return (
    <GlissePointMenu
      items={items}
      label={t("a11y.sessionMenu")}
      onOpenChange={(open) => !open && onClose()}
      point={anchor}
    />
  );
}
