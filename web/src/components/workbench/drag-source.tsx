import {
  useEffect,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type MouseEventHandler,
  type PointerEvent,
  type PointerEventHandler,
  type ReactNode,
} from "react";
import {
  DRAG_THRESHOLD_PX,
  TOUCH_DRAG_MIN_PX,
  type WorkbenchPanelRef,
} from "../../routes/workbench-model";
import { ListRow } from "../shell/shell-primitives";

// window 级 PointerEvent = 原生 DOM PointerEvent（避开 React PointerEvent 同名冲突）。
type PointerEvent_Window = globalThis.PointerEvent;

/** 拖动源启动 handler（卡片/行源 + WorkbenchContent onCardDragStart 共享签名）。 */
export type CardDragStartHandler = (
  ref: WorkbenchPanelRef,
  event: PointerEvent<HTMLDivElement>,
) => void;

type DragSourceHandlers<T extends Element> = {
  onMouseDown: MouseEventHandler<T>;
  onPointerDown: PointerEventHandler<T>;
  /** 拖拽结束后的一次原生 click 是否应被吞（行根是 <button> 时 pointerup 后浏览器仍合成 click，
   * 会与 drop 的导航重叠）。返回并复位；下一次 pointerdown 也复位（pointercancel 无 click 时的保底）。 */
  guardClick: () => boolean;
};

type DragSourceOptions = {
  /** 允许触屏拖起（宽屏触摸如平板横屏；iPad touch pointerType 与桌面宽布局正交）。
   *  位移需 ≥ TOUCH_DRAG_MIN_PX 才起拖；纵向滑动由 touch-action: pan-y 交浏览器并
   *  pointercancel 放弃（见 useDragSource）。
   *  缺省 false = 既有行为（触屏早 return）；DraggableListRow 不传，桌面行拖拽仍鼠标专属。 */
  allowTouch?: boolean;
  /** 触屏起拖的意图门（仅在 allowTouch 时生效）：
   *  - "horizontal"（缺省）：横向主导才起拖——纵向滑动 = 列表滚动（侧栏会话行）。
   *  - "any"：任意方向 ≥ TOUCH_DRAG_MIN_PX 即起拖——中栏 tab chip 横向拖动 = 跨窗格换组、
   *    纵向 = 拖入内容区，两个方向都是拖放意图；tab 条横向滚动已被 touch-action: pan-y
   *    屏蔽（横向手势本来就到不了滚动），故无需让位。 */
  touchIntent?: "horizontal" | "any";
};

/** 起始 target 是否落在「嵌套」button 内（close/⋯/uninstall 等行内动作钮）：命中最近的 button
 * 且它不是挂 handler 的根元素本身。根元素即 button（会话行 button.srow2）时，整个行面都是
 * 拖动面——按旧语义（closest("button") 恒真）会让 onSelect 永假、onMouseDown 永不 preventDefault，
 * 鼠标拖起时原生选区会选中整列文本。 */
function isInNestedButton(event: PointerEvent<Element>): boolean {
  const btn = (event.target as HTMLElement).closest("button");
  return btn !== null && btn !== event.currentTarget;
}

/**
 * 拖动源 pointer sequence（设计 §7.2）。供 tab chip 包装（DragSourceCard，中栏 tabstrip）
 * 与行（DraggableListRow）共用同一拖动状态机——InstanceGrid 卡片源已随 §6.12k 4→3 列退役。
 *
 * pointerdown 挂 window pointermove/pointerup：累计位移 ≥ DRAG_THRESHOLD_PX → onDragStart（进
 * 拖动态，DropZoneOverlay 接管 hit-test/onDrop）；未超阈值 + pointerup → onSelect（单击激活，
 * Phase A 行为）。不依赖 click 合成——pointer sequence 可能抑制 click，且走 DOM .click() 会误触
 * 内部按钮（close/⋯/uninstall），故 pointerup 直接调 onSelect。
 *
 * contains 判断拦截 portal fiber 冒泡（frontend-notes §4 铁律）：ActionMenu 嵌在源内时，portal
 * menuitem 的 pointerdown 按 fiber 冒泡到本源，但 DOM target 在 body 不在源内——直接 return，
 * 不挂 pointerup（否则 menuitem 松手调 onSelect = 穿透，与 menuitem 自身 onSelect 同时起效）。
 *
 * 起始 target 落在**嵌套** `<button>` 内（close/actions/uninstall 按钮）→ inClose=true，pointerup
 * 不调 onSelect，让按钮自身 onClick 走原生 click 路径（其 onClick 内 stopPropagation 阻止源根
 * onClick，不重复触发 select）。根元素本身是 button（侧栏会话行）时不算嵌套：整行面可拖。
 *
 * touch pointerType 缺省直接 return（中栏 tab / 文件行拖放仍鼠标专属）；`allowTouch` 显式开启
 * 时（触屏宽屏侧栏会话行）守「横向意图门」——纵向主导位移视为列表滚动不起拖，横向 ≥
 * TOUCH_DRAG_MIN_PX 才进拖动态（配合 touch-action: pan-y，纵向滚动交浏览器并补 pointercancel）。
 *
 * pointercancel 与 pointerup 分开：cancel 只收尾、不调 onSelect，也不合成 click——触屏纵向
 * 滚动接管时若共用 pointerup 路径，滑动滚屏会顺带激活起手行。
 *
 * 泛型 T = 挂 handler 的元素类型（DraggableListRow=HTMLButtonElement 对齐 ListRow 签名）。onDragStart 的 event 类型固定 PointerEvent<HTMLDivElement>（与 WorkbenchContent
 * onCardDragStart 签名一致，event 只用 clientX/clientY，target 类型无关）。
 */
export function useDragSource<T extends Element>(
  ref: WorkbenchPanelRef,
  onDragStart: CardDragStartHandler,
  onSelect: () => void,
  options?: DragSourceOptions,
): DragSourceHandlers<T> {
  const startRef = useRef<{ x: number; y: number; inClose: boolean } | null>(null);
  const draggingRef = useRef(false);
  // 当次拖动序列的 window listener 卸载闭包：pointerdown 挂、pointerup/pointercancel 卸；
  // useEffect cleanup 兜底拖动中 unmount（window 级 listener 不随 React unmount 自动清）。
  const detachRef = useRef<(() => void) | null>(null);
  // 拖拽结束后待吞的原生 click（button 行根在 pointerup 后仍合成 click，与 drop 导航重叠）。
  const suppressClickRef = useRef(false);

  useEffect(() => {
    return () => {
      detachRef.current?.();
    };
  }, []);

  const allowTouch = options?.allowTouch ?? false;
  const touchIntent = options?.touchIntent ?? "horizontal";

  const onPointerDown = (event: PointerEvent<T>) => {
    // 移动端无拖放（触屏宽屏会话行除外——allowTouch 显式开，守横向意图门，见 onMove）。
    const touch = event.pointerType === "touch";
    if (touch && !allowTouch) return;
    if (event.button !== 0) return;
    suppressClickRef.current = false;
    // 忽略来自 ActionMenu portal（桌面 popover menuitem / 移动 sheet scrim）的 pointerdown：
    // React 合成 pointerdown 按 fiber 冒泡到本源（ActionMenu 嵌在源内），但 DOM target 在 body
    // portal 不在源内。若不拦，下面挂的 window pointerup 会在 menuitem 松手时调 onSelect
    //（穿透）——menuitem 自身 onSelect 已处理动作，不该再触发源激活。与 InstanceCard onClick
    // 的 contains 判断同源（frontend-notes §4），只接受确实落在源 DOM 内的 pointerdown。
    if (!event.currentTarget.contains(event.target as Node)) return;
    // 起始 target 在嵌套按钮内 → 单击走按钮路径，不进拖动态也不调 onSelect。
    const inClose = isInNestedButton(event);
    const start = { x: event.clientX, y: event.clientY, inClose };
    startRef.current = start;
    draggingRef.current = false;

    // 上一次序列未清（单指针快速连点 / pointercancel 漏触发）先卸，防 listener 残留。
    detachRef.current?.();
    detachRef.current = null;

    // 局部 onMove/onUp：addEventListener/removeEventListener 用同一闭包引用。pointermove/up 挂
    // window（PointerEvent_Window = 原生 DOM PointerEvent），pointer 出源也收得到。
    const onMove = (e: PointerEvent_Window) => {
      if (!startRef.current || draggingRef.current) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (touch) {
        // 触屏位移 ≥ TOUCH_DRAG_MIN_PX 才进拖动态；"horizontal" 门再要求横向主导
        //（纵向主导 = 列表滚动意图，touch-action: pan-y 随后由浏览器接管并补 pointercancel）。
        if (Math.hypot(dx, dy) < TOUCH_DRAG_MIN_PX) return;
        if (touchIntent === "horizontal" && Math.abs(dx) <= Math.abs(dy)) return;
      } else if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) {
        return;
      }
      draggingRef.current = true;
      onDragStart(ref, e as unknown as PointerEvent<HTMLDivElement>);
    };
    // 序列收尾（pointerup / pointercancel 共用）：卸 window listener + 清状态，返回是否拖过。
    const endSequence = () => {
      detach();
      detachRef.current = null;
      const wasDragging = draggingRef.current;
      startRef.current = null;
      draggingRef.current = false;
      return wasDragging;
    };
    const onUp = () => {
      if (endSequence()) {
        // 拖动态结束：DropZoneOverlay 的 onDrop 负责落盘；button 行根在 pointerup 后仍会合成
        // click（onClick→focusRow），标记吞掉一次，防与 drop 导航重叠。
        suppressClickRef.current = true;
        return;
      }
      // 单击：未超阈值 → 调 onSelect（Phase A 激活）。嵌套按钮内起始的单击跳过（让原生 click
      // 走按钮自身 onClick）。
      if (!start.inClose) {
        onSelect();
      }
    };
    // pointercancel（触屏纵向滚动接管 / 系统中断）：不合成 click，也**不得**调 onSelect——
    // 否则在列表上滑动滚屏会顺带激活起手行（旧实现 pointerup/cancel 共用 onUp 的潜伏 bug，
    // 触屏拖起会话行后暴露）。
    const onCancel = () => {
      endSequence();
    };
    const detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
    detachRef.current = detach;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const onMouseDown = (event: MouseEvent<T>) => {
    // 抑制原生鼠标拖动选中文本：mousedown 启动 selection tracking，preventDefault 在源头
    // 阻止（pointerdown 的 preventDefault 不传递到 mousedown 默认行为，必须 mousedown 自己）。
    // 嵌套按钮内起始不阻止（保留其原生 click 合成路径）；根元素即 button 时整行面起拖，照样阻止。
    if (event.button !== 0) return;
    const btn = (event.target as HTMLElement).closest("button");
    if (btn !== null && btn !== (event.currentTarget as unknown as Element)) return;
    event.preventDefault();
  };

  const guardClick = () => {
    const suppressed = suppressClickRef.current;
    suppressClickRef.current = false;
    return suppressed;
  };

  return { guardClick, onMouseDown, onPointerDown };
}

type DragSourceCardProps = {
  children: ReactNode;
  dragRef: WorkbenchPanelRef;
  onDragStart: CardDragStartHandler;
  onSelect: () => void;
  /** 透传包裹层（FileEntryList .frow 行传 "frow-host"——.frow+.frow 相邻分隔线经 host 接续）。 */
  className?: string;
  /** 触屏拖起（中栏 tab chip 在平板宽屏下用；见 useDragSource options）。 */
  allowTouch?: boolean;
  touchIntent?: "horizontal" | "any";
};

/**
 * 拖动源包装（设计 §7.2）。用 div 包裹挂 useDragSource 的 onMouseDown/onPointerDown。
 * touch-action: pan-y 保留触摸纵向滚动（touch pointerType 缺省早 return；allowTouch 侧栏
 * 会话行不走本包装、行上自带同款 touch-action）。
 * §6.12k 后中栏 tabstrip tab chip 源（InstanceGrid 卡片源随 4→3 列退役）；平板宽屏触屏
 * 拖 tab 传 allowTouch + touchIntent="any"（见 TabChip）。
 */
export function DragSourceCard({
  allowTouch,
  children,
  className,
  dragRef,
  onDragStart,
  onSelect,
  touchIntent,
}: DragSourceCardProps) {
  const { onMouseDown, onPointerDown } = useDragSource<HTMLDivElement>(
    dragRef,
    onDragStart,
    onSelect,
    { allowTouch, touchIntent },
  );
  return (
    <div
      className={className ? `min-w-0 ${className}` : "min-w-0"}
      onMouseDown={onMouseDown}
      onPointerDown={onPointerDown}
      style={{ touchAction: "pan-y" }}
    >
      {children}
    </div>
  );
}

type DraggableListRowProps = ComponentProps<typeof ListRow> & {
  dragRef: WorkbenchPanelRef;
  // 用 onCardDragStart 避开 ComponentProps<ListRow> 继承的原生 onDragStart（DragEventHandler）同名：
  // TS 对同名 prop 取交集，CardDragStartHandler 与 DragEventHandler 不兼容。DragSourceCard 不 extends
  // ComponentProps（独立 type）无此冲突，故保留 onDragStart。
  onCardDragStart: CardDragStartHandler;
  onSelect: () => void;
};

/**
 * 可拖动行（设计 §7.2 拖动源泛化，2026-07-19）。ListRow + useDragSource——不渲染额外 div，
 * handlers 经 ListRow 的 `...props`（shell-primitives.tsx:532）展开到行根 div。用于文件树文件行
 *（FileEntryList）/ skill ManageTab 行拖动到中栏开对应 file/skill tab。
 *
 * 单击 onSelect 接管原 ListRow onClick 行为（pointer sequence 抑制 click，onSelect 在 pointerup
 * 触发）；行内 actions 按钮（⋯/uninstall）仍可点（inClose 判定：`closest("button")` → 不触发拖动
 * onSelect）。键盘 Enter/Space（ListRow onKeyDown → click）是独立路径，不被 pointer sequence 拦截。
 * target 类型 HTMLButtonElement 对齐 ListRow 的 props 签名（签名 button、渲染 div，currentTarget.contains
 * 运行时正常）。
 */
export function DraggableListRow({
  dragRef,
  onCardDragStart,
  onSelect,
  ...listRowProps
}: DraggableListRowProps) {
  const { onMouseDown, onPointerDown } = useDragSource<HTMLButtonElement>(
    dragRef,
    onCardDragStart,
    onSelect,
  );
  // 调用方行级 onPointerDown（触屏长按 bind，useLongPressActions）与拖动序列 compose 而非
  // 硬覆盖：长按 bind 仅 touch 生效；拖动在 useDragSource 首行对 touch return（本组件不传
  // allowTouch），同一事件两个消费者互不干扰。05e pin① 文件/git 变更行「右键(iPad 长按)」
  // 落在可拖分支上，覆盖掉即触屏无菜单入口。侧栏会话行（allowTouch）不走本组件（在
  // instance-area 的 SideSessionRow 内组合，触屏起拖时由 onDragStart 撤长按计时）。
  const { onPointerDown: rowDown, ...restProps } = listRowProps;
  return (
    <ListRow
      {...restProps}
      onPointerDown={(e) => {
        rowDown?.(e);
        onPointerDown(e);
      }}
      onMouseDown={onMouseDown}
    />
  );
}
