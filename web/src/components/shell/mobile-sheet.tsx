import {
  cloneElement,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Sheet as GlisseSheet } from "glisse";

/**
 * 受控关闭 → 消费方延迟卸载的统一间隔（SHEET_UNMOUNT_DELAY_MS 契约，多处以 holder
 * 延迟清理依赖它）。glisse Sheet 的关闭是 rAF 弹簧（settle [380, 39] 临界阻尼）把面板
 * 推回屏外，约 260–300ms 才到「距屏外 8px 内」的 dialog.close 判定；留余量到 360ms，
 * 否则消费方提前卸载会截断滑出动画（frontend-notes §9）。
 */
export const SHEET_UNMOUNT_DELAY_MS = 360;

/**
 * 底部 sheet 容器基座（全系统移动 sheet 唯一底座）= glisse `Sheet`。
 *
 * 2026-12-08 浮层对齐批：自研手势物理（速度窗口 / 橡皮筋 / 弹簧回弹 / touchmove
 * preventDefault / Radix Dialog）整体退役，换成 glisse 的原生 `<dialog>` top layer +
 * 玻璃面板 + 自带拖拽（任意处起拖、内容滚动容器回顶后接力、flick 收起、越界软边界）。
 * 保留 `MobileSheet` 导出名与 props——24 处消费点不动，迁移面收敛在基座单文件。
 *
 * 与自研版的语义差异（消费方无需改，但排查时要记得）：
 * - 标题栏：glisse 的 `.lg-sheet-bar` 居中标题（17/600）+ 右侧 `action` 槽。原 `.shd`
 *   左对齐标题 + 右侧 aside 副文本改由 `action` 承载（`headerExtra` 与 `aside` 合成一簇）。
 * - 内容内距：`.lg-sheet-body` 自带 16（+ 无障碍安全区）/ 20 / 20，原 `.msheet` 的
 *   0/20/12 由它接管；消费方的内容不要再补容器级水平 padding。
 * - 滚动：`.lg-sheet-body` 在静止态（data-top）自带 `overflow-y: auto` + 原生惯性，
 *   消费方保持自己的列表结构即可（不要再套一层固定 max-height 的滚动容器）。
 * - 打开聚焦：glisse 走 `showModal()`，浏览器按「对话框聚焦步骤」聚焦首个可聚焦元素。
 *   移动端不得因此弹软键盘——基座在打开后一帧把焦点从输入类元素上摘掉（2026-10-04
 *   用户拍板「输入是用户的行为」；frontend-notes §14 的 DOM 就绪信号）。
 * - 关闭回焦：原生 dialog.close() 会把焦点还给打开前的元素；触屏无键盘焦点诉求，
 *   基座在退场后 blur 掉带 `aria-haspopup="dialog"` 的 trigger，避免 WebKit 默认蓝环
 *   （frontend-notes §33；不做 CSS outline-none——那会扑灭键盘焦点指示）。
 */
export function MobileSheet({
  ariaLabel,
  aside,
  children,
  className,
  fullWidth,
  handle,
  headerExtra,
  onOpenChange,
  open,
  title,
  trigger,
}: {
  /** 无 title 时的可访问名（如菜单 sheet 的「操作菜单」）。 */
  ariaLabel?: string;
  /** 标题栏右侧副文本（项目名等），footnote 档 ink-2。 */
  aside?: ReactNode;
  children: ReactNode;
  /** dialog 追加类名（落在 `<dialog class="lg-sheet …">`）：按 sheet 实例做样式作用域
   * （如 pages 预览 `pages-preview-sheet` 覆盖 panel/body 几何）。 */
  className?: string;
  /** 贴边全宽面板（glisse `fullWidth`：底贴物理缘 + 28 圆角 + 96px tail）。 */
  fullWidth?: boolean;
  /** 抓手显隐（glisse `handle`）：默认 true；贴边全屏类面板关掉（参考浏览器语义，
   * 由顶部 chrome 起手拖拽）。 */
  handle?: boolean;
  /** 标题栏右侧插入的节点（审批中心：计数 + 全部允许，同行 flex）。 */
  headerExtra?: ReactNode;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** 标题（菜单类 sheet 无标题，只传 ariaLabel）。 */
  title?: ReactNode;
  /** 开合触发元素（可选）：glisse Sheet 没有 trigger prop，这里用 cloneElement 注入
   * onClick / aria-haspopup / aria-expanded（ActionMenu/OptionMenu 的半受控 trigger 场景；
   * holder/受控调用方不传，open 全受控）。 */
  trigger?: ReactElement;
}) {
  // 「DOM 就绪」与节点本身都走 is 真 ref（glisse Sheet 把 ref 转发到 <dialog>）。
  const [dialogEl, setDialogEl] = useState<HTMLDialogElement | null>(null);
  // 起始值必须是 false 而非 open：holder 形态（confirm/info）以 open=true 直接挂载，
  // 若初值取 open，首次 effect 就判成「本来已开」→ 打开聚焦分支永不执行。
  const wasOpenRef = useRef(false);
  const isOpen = open;

  // 打开手势的尾巴 click 必须吞掉：触屏长按（ActionMenu contextMenuPoint）时 pointerdown
  // 发生在 sheet 打开之前，松手浏览器仍按手指坐标补发一个 click——落点可能是 scrim（sheet
  // 刚升起就瞬间关掉），行在下半屏时甚至落进面板、误点菜单项。判据 = sheet 打开后是否出现过
  // 新的 pointerdown；没有就是同一手势的尾巴，capture 阶段拦下（glisse 的 scrim 只挂裸 click，
  // 无 Radix DismissableLayer 那层「pointerdown 早于挂载则不算 outside」的判断）。
  const armedRef = useRef(false);
  useEffect(() => {
    armedRef.current = false;
    if (!isOpen) return;
    const arm = () => {
      armedRef.current = true;
    };
    document.addEventListener("pointerdown", arm, true);
    return () => document.removeEventListener("pointerdown", arm, true);
  }, [isOpen]);

  useEffect(() => {
    if (!dialogEl) return;
    const swallow = (event: MouseEvent) => {
      // detail === 0 = 键盘激活 / 程序化 click（无指针点击计数），不是手势尾巴，
      // 必须放行——否则内层菜单项的键盘操作与自动化点击全部失效。
      if (armedRef.current || event.detail === 0) return;
      event.stopPropagation();
      event.preventDefault();
    };
    dialogEl.addEventListener("click", swallow, true);
    return () => dialogEl.removeEventListener("click", swallow, true);
  }, [dialogEl]);

  useEffect(() => {
    if (!dialogEl) return;
    // 必须在「节点就绪」之后才推进状态：ref callback 引用变化会让本 effect 跑第二遍，
    // 若第一遍（dialogEl 仍为 null）就把 wasOpenRef 写成当前值，第二遍就看不到
    // false→true 的跃迁，打开聚焦与关闭回焦两个分支都会永久跳过。
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;

    if (isOpen && !wasOpen) {
      // 打开后一帧：若浏览器已把焦点投到内容里的输入框（showModal 的聚焦步骤），
      // 立即摘掉——键盘不应随 sheet 升起一起弹（与升起动画抢视口）。
      const id = window.setTimeout(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && dialogEl.contains(active) && active !== dialogEl) {
          active.blur();
        }
        dialogEl.focus({ preventScroll: true });
      }, 0);
      return () => window.clearTimeout(id);
    }

    if (!isOpen && wasOpen) {
      // 退场后再处理回焦：glisse 的关闭要等弹簧滑出（~300ms），早于它 blur 会被
      // dialog.close() 的焦点还愿覆盖回去。
      const id = window.setTimeout(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.getAttribute("aria-haspopup") === "dialog") {
          active.blur();
        }
      }, SHEET_UNMOUNT_DELAY_MS);
      return () => window.clearTimeout(id);
    }
  }, [isOpen, dialogEl]);

  const corner =
    headerExtra || aside ? (
      <span className="flex items-center gap-2">
        {headerExtra}
        {aside ? <span className="text-footnote text-on-surface-muted">{aside}</span> : null}
      </span>
    ) : undefined;

  const triggerNode = trigger
    ? cloneElement(trigger as ReactElement<Record<string, unknown>>, {
        onClick: (event: ReactMouseEvent) => {
          const onClick = (trigger.props as { onClick?: (event: ReactMouseEvent) => void }).onClick;
          onClick?.(event);
          if (!event.defaultPrevented) onOpenChange(!open);
        },
        "aria-expanded": open,
        "aria-haspopup": "dialog",
      })
    : null;

  return (
    <>
      {triggerNode}
      <GlisseSheet
        action={corner}
        aria-label={ariaLabel}
        className={className}
        closeButton={false}
        fullWidth={fullWidth}
        handle={handle}
        onOpenChange={onOpenChange}
        open={open}
        ref={setDialogEl}
        title={title}
      >
        {children}
      </GlisseSheet>
    </>
  );
}
