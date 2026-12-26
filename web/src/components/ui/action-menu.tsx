import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";

import { useT } from "../../i18n";
import { GlisseMenuCard, GlissePointMenu, type GlisseMenuEntry } from "./glisse-menu";

export type ActionMenuItemVariant = "default" | "destructive";

/**
 * 一条菜单项。锚定菜单与坐标菜单消费同一份声明；icon 传**裸图标**（ShellIcon /
 * PhosphorIcon 均可），卡片内由 `.lg-menu-card .lg-menu-icon` 统一 17px（不散写尺寸）。
 */
export type ActionMenuItem = GlisseMenuEntry & {
  variant?: ActionMenuItemVariant;
};

type ActionMenuProps = {
  items: ActionMenuItem[];
  /**
   * 触发按钮（单个 `<button>` 元素）。菜单卡片从它的下沿长出；`aria-haspopup` /
   * `aria-expanded` / `data-state` 由原语注入，不覆盖原有 onClick。
   */
  trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  /** 卡片种子角（对齐方向），默认 end。 */
  align?: "start" | "center" | "end";
  /**
   * 右键 / 长按坐标触发：非空时在坐标开同一份 items。**常驻渲染**（null 也渲染）以保留
   * glisse 退场 spring；不传此 prop = 无坐标菜单。
   */
  contextMenuPoint?: { x: number; y: number } | null;
  onContextMenuClose?: () => void;
  /** 受控打开（快捷键 ⌘N 程序化打开创建菜单）；关闭一律经卡片自身 → onOpenChange。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

function withVariant(item: ActionMenuItem): GlisseMenuEntry {
  return { ...item, destructive: item.variant === "destructive" || item.destructive };
}

/**
 * 统一菜单原语（全站单源；2026-12-14 起基座 = glisse `ContextMenu` 卡片，
 * frontend-notes §54）。两端同形：锚定触发点展开、移动端也是浮动卡片（不再有底部
 * action sheet），展开动画与 pages ⋯ 同 spring 家族。
 *
 * 坐标触发（桌面右键 / 触屏长按）= `useRowContextMenu()` 的 point → 同一卡片在指针处
 * 展开；`onContextMenuClose` 在卡片请求关闭时清 point。
 */
export function ActionMenu({
  items,
  trigger,
  align = "end",
  contextMenuPoint,
  onContextMenuClose,
  open,
  onOpenChange,
}: ActionMenuProps) {
  const { t } = useT();
  const entries = items.map(withVariant);
  const hasPointMode = contextMenuPoint !== undefined;
  const label = t("a11y.actionsMenu");
  return (
    <>
      <GlisseMenuCard
        align={align}
        items={entries}
        label={label}
        onOpenChange={onOpenChange}
        open={open}
        trigger={trigger}
      />
      {hasPointMode ? (
        <GlissePointMenu
          items={entries}
          label={label}
          onOpenChange={(next) => {
            if (!next) onContextMenuClose?.();
          }}
          point={contextMenuPoint ?? null}
        />
      ) : null}
    </>
  );
}

/**
 * 行/卡级右键菜单 state（与 ActionMenu 的 `contextMenuPoint` 配套）。**per-row key 设计**：
 * 列表多行共用一份 ctx，`openAt(key, e)` 记录 key，`pointFor(key)` 只对当前行返回坐标——
 * 避免非当前行的 ActionMenu 也收到非空 point 导致多菜单同时开。
 *
 *   const ctx = useRowContextMenu();
 *   <div onContextMenu={(e) => ctx.openAt(entry.path, e)}>
 *     <ActionMenu items={items} trigger={...} contextMenuPoint={ctx.pointFor(entry.path)} … />
 *   </div>
 */
export function useRowContextMenu() {
  const [point, setPoint] = useState<{ key: string; x: number; y: number } | null>(null);
  const openAt = useCallback((key: string, e: MouseEvent) => {
    // 锚定菜单触发器（GlisseMenuCard 的 ContextMenu area，`.lg-context-menu`）内的右键 /
    // 长按归**它自己的卡片**：事件冒泡到行时行级 openAt 会再开一张坐标卡，两张 top-layer
    // 卡同开、onOpenChange 互相竞争（code-reviewer P2）。命中触发器子树 = 不接管。
    if ((e.target as Element | null)?.closest?.(".lg-context-menu")) return;
    // Portal 合成事件按 fiber 树冒泡（frontend-notes §4）：行内 Radix Dialog 的 portal 子树
    // 在 DOM 上挂在 body，但 React 事件仍冒泡回行——target 在宿主 DOM 之外 = 不是本行内的事件。
    const current = e.currentTarget as EventTarget | null;
    const target = e.target as EventTarget | null;
    if (current instanceof Node && target instanceof Node && !current.contains(target)) return;
    e.preventDefault();
    setPoint({ key, x: e.clientX, y: e.clientY });
  }, []);
  const close = useCallback(() => setPoint(null), []);
  const pointFor = useCallback(
    (key: string) => (point && point.key === key ? { x: point.x, y: point.y } : null),
    [point],
  );
  return { openAt, close, pointFor };
}

/** 触屏长按触发阈值与位移 slop（03w 定值：iOS Safari 无 contextmenu，必须计时触发）。 */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;

/**
 * 触屏长按 → `useRowContextMenu().openAt`（02c pill / 03w 文件行共享）。移动超 slop 或提前
 * 松手取消；触发后 `guardClick()` 返回 true 一次——消费侧行/ pill 的 onClick 首行先查它，
 * 抑制长按后紧随的合成 click。桌面右键走 `onContextMenu` 独立路径，不经此 hook。
 */
export function useLongPressActions(openAt: (key: string, e: MouseEvent) => void) {
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const clearPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
    pressStart.current = null;
  };
  useEffect(() => clearPress, []);
  const bind = (key: string) => ({
    // 「挂了长按」= 「不是可选文本」：iOS 长按会在 500ms 计时期间并行发起原生选字/放大镜，
    // 计时到点再 preventDefault 撤不回来。属性由 index.css 的 base 规则消费（粗指针下
    // user-select/touch-callout: none），所有 bind 调用点自动生效（frontend-notes §55）。
    "data-long-press-row": "",
    onPointerDown: (e: ReactPointerEvent) => {
      suppressClick.current = false;
      if (e.pointerType !== "touch") return;
      // 锚定菜单触发器（`.lg-context-menu` area）上的长按由 glisse 自己的 HOLD 负责开它
      // 那张锚定卡；行级再起一份计时器 = 双卡同开（code-reviewer P2）。
      if ((e.target as Element | null)?.closest?.(".lg-context-menu")) return;
      // Portal 子树 target 在宿主 DOM 外（fiber 仍冒泡回宿主）：长按不归宿主行处理。
      const current = e.currentTarget as EventTarget | null;
      const target = e.target as EventTarget | null;
      if (current instanceof Node && target instanceof Node && !current.contains(target)) return;
      pressStart.current = { x: e.clientX, y: e.clientY };
      pressTimer.current = setTimeout(() => {
        pressTimer.current = null;
        suppressClick.current = true;
        openAt(key, e);
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const s = pressStart.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > LONG_PRESS_SLOP_PX) clearPress();
    },
    onPointerUp: clearPress,
    onPointerCancel: clearPress,
    onPointerLeave: clearPress,
  });
  const guardClick = () => {
    if (!suppressClick.current) return false;
    suppressClick.current = false;
    return true;
  };
  // 拖拽启动时调用：撤掉尚未开菜单的长按计时（拖动态 > 500ms 后菜单会抢在拖拽之上弹出）。
  const cancel = clearPress;
  return { bind, cancel, guardClick };
}
