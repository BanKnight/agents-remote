import {
  cloneElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { ContextMenu, type MenuEntry } from "glisse";

/** 一条 glisse 卡片菜单项（`<ActionMenu>` / `<OptionMenu>` / 行菜单共用）。 */
export type GlisseMenuEntry = {
  label: ReactNode;
  /** 裸图标（ShellIcon / PhosphorIcon），卡片内由 CSS 统一到 17px。 */
  icon?: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** 行尾标注（置顶 ✓ / 导航 ›），右对齐。 */
  trailing?: ReactNode;
  /**
   * 只识别 `mt-2`（分组间距）→ 映射为前置 `"separator"`。其余类名在 glisse 行 API
   * 内没有落点，退役（2026-12-14 全仓核对无其它用法）。
   */
  className?: string;
};

/** `ActionMenuItem[]` → glisse `MenuEntry[]`（纯函数，单测覆盖）。 */
export function toMenuEntries(items: GlisseMenuEntry[]): MenuEntry[] {
  const entries: MenuEntry[] = [];
  for (const item of items) {
    if (item.className?.split(/\s+/).includes("mt-2") && entries.length > 0) {
      entries.push("separator");
    }
    const label: ReactNode = item.trailing ? (
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        <span className="flex flex-none items-center">{item.trailing}</span>
      </span>
    ) : (
      item.label
    );
    entries.push({
      label,
      icon: item.icon,
      onSelect: item.onSelect,
      destructive: item.destructive,
      disabled: item.disabled,
    });
  }
  return entries;
}

type Align = "start" | "center" | "end";

/**
 * 在 area 上派发一次合成的 `contextmenu`——glisse `ContextMenu` 的唯一打开通道
 *（无受控 `open` prop）。判据是 `event.button === 2`：带坐标走指针路径，`button: 0`
 * 才走它内部的键盘路径（聚焦首行 + 用聚焦元素 rect 定位）。本项目一律显式给坐标
 *（display:contents 的 area 取 rect 恒 0，键盘路径会落到左上角），键盘聚焦首行由
 * 调用方在打开后自行补。
 */
function askAt(area: HTMLElement | null, x: number, y: number) {
  if (!area) return;
  area.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: x,
      clientY: y,
    }),
  );
}

/**
 * 卡片高度估算（种子点方向判定用）。glisse 贴边翻转公式：`up = y + height >
 * innerHeight − 8 && y − height ≥ 8` 时卡片底缘 = 种子 y——恒取 trigger 下沿时底部
 * 菜单上翻会整钮盖住触发器（design-reviewer P2-1，1440×900 实测重叠 175×26）。故触发
 * 点方向我们自己定：下方放得下 → 种子 = rect.bottom；放不下 → 种子 = rect.top − 估高
 *（glisse 不翻转、卡片底缘 ≈ trigger 上沿）。卡高 = 内容 padding 12（6×2）+ 行 ×
 * rowH + 分隔线 × 14.5（margin 7×2 + 0.5，glisse styles.css 口径；触屏行高 44 见
 * index.css unlayered 覆写）。估算只决定方向，残差由开后校正同步修正（correctCardTop）。
 */
const MENU_CARD_PADDING_PX = 12;
const MENU_ROW_PX = 32;
const MENU_ROW_TOUCH_PX = 44;
const MENU_SEPARATOR_PX = 14.5;
/** 估算余量：label 换行 / 副行（OptionMenu description）可能让真卡更高，方向判定留裕。 */
const MENU_ESTIMATE_MARGIN_PX = 24;
const MENU_EDGE_PX = 8;

function estimateMenuHeight(items: GlisseMenuEntry[]): number {
  const separators = items.filter(
    (item, idx) => idx > 0 && item.className?.split(/\s+/).includes("mt-2"),
  ).length;
  const coarse =
    typeof window !== "undefined" &&
    window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  const rowH = coarse ? MENU_ROW_TOUCH_PX : MENU_ROW_PX;
  return (
    MENU_CARD_PADDING_PX +
    items.length * rowH +
    separators * MENU_SEPARATOR_PX +
    MENU_ESTIMATE_MARGIN_PX
  );
}

function triggerPoint(area: HTMLElement | null, align: Align, estHeight: number) {
  const el = area?.firstElementChild as HTMLElement | null;
  const rect = el?.getBoundingClientRect();
  if (!rect) return { x: 0, y: 0 };
  const x =
    align === "start" ? rect.left : align === "center" ? rect.left + rect.width / 2 : rect.right;
  const fitsBelow = rect.bottom + estHeight <= window.innerHeight - MENU_EDGE_PX;
  return { x, y: fitsBelow ? rect.bottom : rect.top - estHeight };
}

/**
 * 开后同步校正卡片 top（估算残差修正）。`askAt` 的受控派发在同一调用内已同步挂卡
 *（React 离散事件同步 flush）；量真卡高后按真实空间重排：放得下 → 贴 trigger 下沿，
 * 放不下 → 卡片底缘贴 trigger 上沿（clamp ≥ EDGE）。卡未同步挂上时 rAF 补一帧
 *（spring 刚起步，纠偏无可见跳变）。
 */
function correctCardTop(area: HTMLElement | null) {
  const el = area?.firstElementChild as HTMLElement | null;
  const rect = el?.getBoundingClientRect();
  if (!rect) return;
  const host = area?.closest("dialog") ?? document.body;
  const cards = host.querySelectorAll('.lg-context-menu-card[data-phase="open"]');
  const card = cards[cards.length - 1] as HTMLElement | undefined;
  if (!card) {
    requestAnimationFrame(() => correctCardTop(area));
    return;
  }
  const cardH = card.offsetHeight;
  const fitsBelow = rect.bottom + cardH <= window.innerHeight - MENU_EDGE_PX;
  const desired = fitsBelow ? rect.bottom : Math.max(MENU_EDGE_PX, rect.top - cardH);
  if (Math.abs(card.getBoundingClientRect().top - desired) > 1) {
    // 方位（data-y）与 transform-origin 同步改：卡是 position:fixed，内联 top 即视口坐标；
    // data-y 决定 spring 的生长边（data-y="end" = 底缘固定向上长），与方向不一致会反着长。
    card.dataset.y = fitsBelow ? "start" : "end";
    card.style.transformOrigin = `${card.dataset.x === "end" ? "100%" : "0"} ${fitsBelow ? "0" : "100%"}`;
    card.style.top = `${desired}px`;
  }
}

/**
 * 打开后把焦点送到首行（键盘激活 / 程序化打开时；glisse 指针路径只聚焦卡片本体）。
 * 限域 = area 所在 portal 容器（dialog / body）里的**最后一张**开卡——多卡同开时全文档
 * `querySelector` 会聚焦错卡（code-reviewer P3）。
 */
function focusFirstRow(area: HTMLElement | null) {
  requestAnimationFrame(() => {
    const host = area?.closest("dialog") ?? document.body;
    const cards = host.querySelectorAll('.lg-context-menu-card[data-phase="open"]');
    const card = cards[cards.length - 1] as HTMLElement | undefined;
    card
      ?.querySelector<HTMLElement>(".lg-menu-item:not(:disabled)")
      ?.focus({ preventScroll: true });
  });
}

/**
 * 触发器状态属性：Radix 之前注入的 `aria-haspopup` / `aria-expanded` / `data-state` 要保持
 *（CreateSessionBar 的 chevron 依赖 `group-data-[state=open]:rotate-180`）。`data-state`
 * 不在 button 原生属性类型里，先落到对象再交给 cloneElement（字面量会触发 excess check）。
 */
function injectedTriggerProps(open: boolean) {
  return {
    "aria-haspopup": "menu",
    "aria-expanded": open,
    "data-state": open ? "open" : "closed",
  } as Partial<ButtonHTMLAttributes<HTMLButtonElement>>;
}

type GlisseMenuCardProps = {
  items: GlisseMenuEntry[];
  /** 卡片的 a11y 名称（经 i18n 传入，如「操作菜单 / 选择菜单 / 项目菜单 / 会话菜单」）。 */
  label: string;
  /**
   * 触发按钮；卡片贴 trigger 下沿（下方放不下则贴上沿：triggerPoint 按估高决策 + 开后
   * 同步校正，P2-1）。`align` 决定种子 x 角。
   */
  trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  align?: Align;
  /** 受控打开（⌘N 程序化打开）。关闭一律经卡片自身 → onOpenChange，不强制关。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * 锚定触发器的 glisse 菜单卡片（全站菜单单源之一，frontend-notes §54）。
 *
 * 事件桥：wrapper 是 `ContextMenu`（`display: contents`，不改布局），在 click 捕获里
 * 派发合成 `contextmenu` 打开。键盘激活（`detail === 0`）与程序化打开都把焦点送到首行；
 * 菜单开着时再点触发器会先被 glisse 的 outside 关掉，本次 click 不再重开（防闪开）。
 * glisse 自带的 500ms 触屏长按也会在 area 上打开（种子 = 手指坐标）——尾随 click 由
 * `openedAtRef` 短窗守卫吞掉，不让卡片从手指点跳到 triggerPoint 重播生长（code P3）。
 */
export function GlisseMenuCard({
  items,
  label,
  trigger,
  align = "end",
  open,
  onOpenChange,
}: GlisseMenuCardProps) {
  const areaRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const openRef = useRef(false);
  const pressedWhileOpen = useRef(false);
  const lastPointerType = useRef<string>("mouse");
  /** 本次打开方式是否触屏（blur 判据在打开时定格，不取历史 pointerType——code P3）。 */
  const openedByTouch = useRef(false);
  /** 卡片打开时刻（尾随 click 短窗守卫）。 */
  const openedAtRef = useRef(0);
  /** 最近一次 area 内 pointerdown 时刻（尾随 click 判定：按压早于开卡 = 开卡按压的尾巴）。 */
  const lastPointerDownAtRef = useRef(0);

  const handlePointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 卡片行内的 pointerdown 同样经 fiber 冒泡回到 area（portal 语义，见 handleClickCapture）。
    if ((event.target as Element | null)?.closest?.(".lg-menu-card")) return;
    pressedWhileOpen.current = openRef.current;
    lastPointerType.current = event.pointerType;
    lastPointerDownAtRef.current = performance.now();
  };

  /**
   * pressedWhileOpen 失活复位（frontend-notes §23 同族）：pointerdown 时记下「开着」但
   * 拖出元素松手 → 无 click 收尾，该标记若残留会误吞下一次键盘激活。pointerleave /
   * pointercancel 立即清；pointerup 后 click 在同任务组尾随（不可先清），setTimeout(0)
   * 等 click 消费完再清。
   */
  const resetPressed = () => {
    pressedWhileOpen.current = false;
  };
  const resetPressedDeferred = () => {
    window.setTimeout(resetPressed, 0);
  };

  const handleOpen = useCallback(
    (keyboard: boolean) => {
      const estHeight = estimateMenuHeight(items);
      const { x, y } = triggerPoint(areaRef.current, align, estHeight);
      askAt(areaRef.current, x, y);
      correctCardTop(areaRef.current);
      if (keyboard) focusFirstRow(areaRef.current);
    },
    [align, items],
  );

  const handleClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    // 卡片是 ContextMenu 的 portal 子节点——DOM 在 body，但**合成 click 按 fiber 树冒泡**
    // 会回到本 area（frontend-notes §4 同族）。菜单行的 click 属于「选择」语义，不能
    // 被这里当成「点触发器」再次打开（否则 choose → close 后立刻 open，菜单永不关闭）。
    if ((event.target as Element | null)?.closest?.(".lg-menu-card")) return;
    if (pressedWhileOpen.current) {
      // 卡片开着时的第二次点击 = 关闭（glisse outside 已处理），不再重开。
      pressedWhileOpen.current = false;
      return;
    }
    // 尾随 click 抑制（code P3 长按路径）：卡片已开着、且本次 click 的按压早于开卡时刻
    // ——它是触发开卡那次按压的尾巴（glisse 触屏长按在按压中段开卡，松手时长不限），
    // 吃掉它，不让卡片从种子点跳到 triggerPoint 重播生长。按压晚于开卡的 click 走上面
    // pressedWhileOpen 分支（开着时二次点击 = glisse outside 关闭）。
    if (openRef.current && lastPointerDownAtRef.current < openedAtRef.current) {
      event.preventDefault();
      return;
    }
    const keyboard = event.detail === 0;
    openedByTouch.current = !keyboard && lastPointerType.current === "touch";
    event.preventDefault();
    handleOpen(keyboard);
  };

  const handleOpenChange = (next: boolean) => {
    openRef.current = next;
    if (next) openedAtRef.current = performance.now();
    setIsOpen(next);
    onOpenChange?.(next);
    if (!next) {
      if (openedByTouch.current) {
        // WebKit 对「tap 后的脚本回焦」仍判 :focus-visible → 默认蓝环（frontend-notes §33）。
        // glisse 关闭时把焦点还给打开前元素；触屏路径 rAF 里摘掉，键盘路径保留 a11y 回焦。
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && areaRef.current?.contains(active)) active.blur();
        });
      }
      openedByTouch.current = false;
    }
  };

  // 受控打开（⌘N）：false → true 时补一次指针式打开；关闭不强制（见 onOpenChange 注释）。
  useEffect(() => {
    if (open === true && !openRef.current) {
      openedByTouch.current = false;
      handleOpen(true);
    }
  }, [open, handleOpen]);

  return (
    // 失活复位挂外层 display:contents wrapper（glisse ContextMenuProps 不透传
    // onPointerLeaveCapture）；事件仍沿 fiber 从 trigger 冒泡到这里。
    <div
      className="contents"
      onPointerCancelCapture={resetPressed}
      onPointerLeave={resetPressed}
      onPointerUpCapture={resetPressedDeferred}
    >
      <ContextMenu
        ref={areaRef}
        aria-label={label}
        className="contents"
        items={toMenuEntries(items)}
        onClickCapture={handleClickCapture}
        onOpenChange={handleOpenChange}
        onPointerDownCapture={handlePointerDownCapture}
      >
        {cloneElement(trigger, injectedTriggerProps(isOpen))}
      </ContextMenu>
    </div>
  );
}

type GlissePointMenuProps = {
  items: GlisseMenuEntry[];
  label: string;
  /** 非空即在该视口坐标打开（长按 / 右键）。卡片常驻挂载，靠它保留退场 spring。 */
  point: { x: number; y: number } | null;
  /** 卡片请求关闭（点外 / Esc / 选择 / 滚动）时回调，调用方清 point。 */
  onOpenChange?: (open: boolean) => void;
};

/**
 * 坐标触发的 glisse 菜单卡片（右键 / 触屏长按）。`point` 从 null 变为坐标时向零尺寸
 * area 派发合成 `contextmenu`；依赖取 `x/y` **原始值**（父组件每次渲染重建 point
 * 对象，依赖对象身份会反复重启动画）。卡片不随 `point=null` 卸载——父组件须常驻渲染
 * 本组件，否则 glisse 的退场 spring 被截断（frontend-notes §9 同族）。
 */
export function GlissePointMenu({ items, label, point, onOpenChange }: GlissePointMenuProps) {
  const areaRef = useRef<HTMLDivElement | null>(null);

  const handleOpenChange = (next: boolean) => onOpenChange?.(next);

  const x = point?.x;
  const y = point?.y;
  useEffect(() => {
    if (x === undefined || y === undefined) return;
    askAt(areaRef.current, x, y);
  }, [x, y]);

  // area 也走 `display: contents`：无盒 → glisse 的 `unseen()` 判定为「不可见」，跳过
  // 它的「ahead 预演」（预演会在文档里挂一张 aria-hidden 的 [role=menu] 卡片，探针数
  // 菜单数量会永远非零）。坐标只经合成事件传入，不依赖 area 几何。
  return (
    <ContextMenu
      ref={areaRef}
      aria-label={label}
      className="contents"
      items={toMenuEntries(items)}
      onOpenChange={handleOpenChange}
    />
  );
}
