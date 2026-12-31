import {
  type ReactNode,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useT } from "../../i18n";
import { cn } from "@/lib/utils";
import { ShellIcon } from "../shell/icons";
import { ContentZoomDialog } from "../ui/content-zoom-dialog";

/**
 * 局部内容放大（表格 / 长文本段落；代码块与 Mermaid 在 CodeBlock 内直接接入）。
 *
 * 显式 opt-in：只有包了 ContentExpandProvider 的 Markdown 容器才出现放大按钮——
 * 聊天助手正文（MarkdownText）默认启用；Files / Wiki / 插件 / Plan / Ask 预览不包
 * Provider → 输出与原 DOM 一致。
 *
 * 查看器内再次用「无 Provider」包裹内容，避免查看器里再出现放大按钮（不自递归）。
 */
export const ContentExpandContext = createContext<{ markdownClassName: string } | null>(null);

export function ContentExpandProvider({
  markdownClassName,
  children,
}: {
  markdownClassName: string;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ markdownClassName }), [markdownClassName]);
  return <ContentExpandContext.Provider value={value}>{children}</ContentExpandContext.Provider>;
}

/** 放大按钮：触屏常显 + 44px 命中区；桌面（hover-capable）悬停块或聚焦时显隐。 */
export function ExpandControl({
  label,
  onClick,
  className,
}: {
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      aria-label={label}
      data-content-expand=""
      className={cn(
        "inline-flex cursor-pointer items-center justify-center rounded p-1 text-on-surface-muted opacity-100 transition hover:bg-neutral-line/60 hover:text-on-surface-soft hover-capable:opacity-0 hover-capable:group-hover/expand:opacity-100 hover-capable:focus-visible:opacity-100 touch:min-h-11 touch:min-w-11",
        className,
      )}
      onClick={onClick}
      title={label}
      type="button"
    >
      <ShellIcon className="h-3.5 w-3.5" name="maximize" />
    </button>
  );
}

// ── 长文本段落：字符门槛 + 共享 ResizeObserver + 行数滞回 ─────────────────────

export const LONG_PARAGRAPH_MIN_CHARS = 240;
export const LONG_PARAGRAPH_LINES_ENTER = 12;
export const LONG_PARAGRAPH_LINES_EXIT = 10;

export function shouldQualifyLongParagraph(input: {
  chars: number;
  height: number;
  lineHeight: number;
  overflowX: boolean;
  currentlyQualified: boolean;
}): boolean {
  if (input.chars < LONG_PARAGRAPH_MIN_CHARS) return false;
  if (input.overflowX) return true;
  const lineHeight = input.lineHeight > 0 ? input.lineHeight : 1;
  const threshold =
    lineHeight *
    (input.currentlyQualified ? LONG_PARAGRAPH_LINES_EXIT : LONG_PARAGRAPH_LINES_ENTER);
  return input.height >= threshold;
}

/** 段落纯文本长度（廉价门槛，避免给每个短段落挂观察器）。 */
export function markdownPlainText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(markdownPlainText).join("");
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode } | null;
    return markdownPlainText(props?.children);
  }
  return "";
}

// 共享单例 ResizeObserver：长段落只挂观察器，不逐个 new；元素卸载即 unobserve。
const resizeHandlers = new WeakMap<Element, () => void>();
let sharedResizeObserver: ResizeObserver | null = null;

function observeElementResize(element: Element, callback: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  if (!sharedResizeObserver) {
    sharedResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) resizeHandlers.get(entry.target)?.();
    });
  }
  resizeHandlers.set(element, callback);
  sharedResizeObserver.observe(element);
  return () => {
    resizeHandlers.delete(element);
    sharedResizeObserver?.unobserve(element);
  };
}

// 放大按钮占右侧留白（不占流内高度/不压正文）：段落预留同宽 gutter（pr-7 touch:pr-11，
// 按钮 absolute 贴右上）；表格用滚动容器外侧的独立 gutter 列（见 ExpandableTable——
// 宽表滚动位置任意都不遮挡可见表头，redesign-v2 §6.84 P1-2），同宽 w-7 touch:w-11。
// 触屏常显 44px 命中区，桌面 hover 显隐。gutter 宽度与 ExpandControl 命中区同档。
const EXPAND_CONTROL_GUTTER_CLASS = "pr-7 touch:pr-11";
const EXPAND_CONTROL_POSITION_CLASS = "absolute right-0 top-0 z-10";

export function ExpandableParagraph({ children }: { children?: ReactNode }) {
  const expand = useContext(ContentExpandContext);
  const { t } = useT();
  const pRef = useRef<HTMLParagraphElement>(null);
  const [qualified, setQualified] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const chars = markdownPlainText(children).length;
  const charsRef = useRef(chars);
  charsRef.current = chars;
  const thresholdMet = expand !== null && chars >= LONG_PARAGRAPH_MIN_CHARS;

  useEffect(() => {
    if (!thresholdMet) {
      setQualified(false);
      return;
    }
    const element = pRef.current;
    if (!element) return;
    const update = () => {
      const style = getComputedStyle(element);
      const fontSize = Number.parseFloat(style.fontSize);
      const parsedLineHeight = Number.parseFloat(style.lineHeight);
      const lineHeight = Number.isFinite(parsedLineHeight)
        ? parsedLineHeight
        : Number.isFinite(fontSize)
          ? fontSize * 1.4
          : 20;
      const overflowX = element.scrollWidth > element.clientWidth + 1;
      setQualified((currentlyQualified) =>
        shouldQualifyLongParagraph({
          chars: charsRef.current,
          height: element.getBoundingClientRect().height,
          lineHeight,
          overflowX,
          currentlyQualified,
        }),
      );
    };
    update();
    return observeElementResize(element, update);
  }, [thresholdMet]);

  if (expand === null || !thresholdMet) {
    return <p>{children}</p>;
  }

  return (
    <div className="group/expand relative" data-content-expand-block="paragraph">
      {/* <p> 恒为首子且 thresholdMet 不变时不换结构：qualified 翻转只多一个 absolute 按钮，
          DOM 不重建、ResizeObserver 不失联、不额外占流内高度。右侧 gutter 在 thresholdMet
          时即预留，避免达标瞬间文字重排下推。 */}
      <p className={EXPAND_CONTROL_GUTTER_CLASS} ref={pRef}>
        {children}
      </p>
      {qualified ? (
        <ExpandControl
          className={EXPAND_CONTROL_POSITION_CLASS}
          label={t("markdown.expandContent")}
          onClick={() => setViewerOpen(true)}
        />
      ) : null}
      {viewerOpen ? (
        <ContentZoomDialog
          kind="text"
          onOpenChange={(open) => {
            if (!open) setViewerOpen(false);
          }}
          title={t("markdown.expandContent")}
        >
          <ContentExpandContext.Provider value={null}>
            <div className={cn(expand.markdownClassName, "w-full p-4 sm:p-6")}>
              <p>{children}</p>
            </div>
          </ContentExpandContext.Provider>
        </ContentZoomDialog>
      ) : null}
    </div>
  );
}

export function ExpandableTable({ children }: { children?: ReactNode }) {
  const expand = useContext(ContentExpandContext);
  const { t } = useT();
  const [viewerOpen, setViewerOpen] = useState(false);

  if (expand === null) {
    return (
      <div className="mdtable-scroll my-2 rounded-input border border-neutral-line/50">
        <table className="mdtable border-collapse text-caption">{children}</table>
      </div>
    );
  }

  return (
    <div className="group/expand my-2 flex items-start" data-content-expand-block="table">
      {/* 放大按钮在滚动容器外侧的独立 gutter 列（不浮在可见表头/单元格上——宽表滚动位置
          任意都不遮挡正文；滚动容器 flex-1 让出同宽）。块高 = max(表格高, 按钮命中区)：
          多行表不增流高；触屏单行表由 44px 命中区定行高（不压下一段）。 */}
      <div className="mdtable-scroll min-w-0 flex-1 rounded-input border border-neutral-line/50">
        <table className="mdtable border-collapse text-caption">{children}</table>
      </div>
      <div className="flex w-7 shrink-0 justify-end touch:w-11">
        <ExpandControl label={t("markdown.expandContent")} onClick={() => setViewerOpen(true)} />
      </div>
      {viewerOpen ? (
        <ContentZoomDialog
          kind="table"
          onOpenChange={(open) => {
            if (!open) setViewerOpen(false);
          }}
          title={t("markdown.expandContent")}
        >
          <ContentExpandContext.Provider value={null}>
            <div className={cn(expand.markdownClassName, "w-max p-4 sm:p-6")}>
              <table className="mdtable border-collapse text-caption">{children}</table>
            </div>
          </ContentExpandContext.Provider>
        </ContentZoomDialog>
      ) : null}
    </div>
  );
}
