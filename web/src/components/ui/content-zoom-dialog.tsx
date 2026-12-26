import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useT } from "../../i18n";
import { cn } from "@/lib/utils";
import { ShellIcon } from "../shell/icons";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

/**
 * 局部内容放大查看器（表格 / 代码块 / Mermaid / 长文本段落）。
 *
 * 交互模型（frontend-notes §53 同族视觉视口思路）：
 * - 舞台原生滚动（overflow: auto，overscroll-behavior: contain）：单指/普通滚轮/触控板都是原生滚动，
 *   文字可原生选取、复制，不抢主键拖拽。
 * - 缩放 = transform: scale(s)（origin 0 0）+ 外层 sizer 宽高 = 内容固有尺寸 × s；sizer 撑出真实
 *   滚动范围，缩放后仍能滚到内容两端。
 * - Ctrl/Cmd + 滚轮、双指捏合、工具栏按钮改缩放；以焦点（滚轮位置 / 双指中点 / 舞台中心）为锚点
 *   调整 scrollLeft/Top，保持焦点下内容不跳。
 * - 初始缩放：表格/代码 clamp(vw/nw, 0.8, 1)；Mermaid contain clamp(min(vw/nw, vh/nh), 0.5, 1)；
 *   长文本 1（限制阅读宽度）。
 */

export type ContentZoomKind = "table" | "code" | "diagram" | "text";

export interface ContentSize {
  width: number;
  height: number;
}

export const CONTENT_ZOOM_MIN = 0.5;
export const CONTENT_ZOOM_MAX = 3;
export const CONTENT_ZOOM_STEP = 1.25;
export const CONTENT_FIT_MIN_ZOOM = 0.8;
export const DIAGRAM_FIT_MIN_ZOOM = 0.5;
export const CONTENT_TEXT_MAX_WIDTH_PX = 768;
export const CONTENT_TEXT_MIN_WIDTH_PX = 240;
export const CONTENT_TEXT_HORIZONTAL_MARGIN_PX = 32;
export const WHEEL_ZOOM_SENSITIVITY = 0.002;

function clampBetween(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 把 `getBoundingClientRect` 量到的视觉偏移/坐标换算回舞台的 layout 坐标系。
 * DialogContent 入场动画（zoom-in 0.96）或祖先 transform 会让视觉尺寸 ≠ offset 尺寸；
 * 滚动锚点与焦点都必须在 layout 坐标系里算（scrollLeft/Top 是 layout px）。
 */
export function normalizeByStageScale(
  value: number,
  stageVisualSize: number,
  stageLayoutSize: number,
): number {
  const scale = stageVisualSize > 0 && stageLayoutSize > 0 ? stageVisualSize / stageLayoutSize : 1;
  return value / scale;
}

/** 指针视口坐标 → 舞台 layout 坐标（扣掉入场缩放等祖先 transform）。 */
function stageLocalPoint(
  stage: HTMLElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = stage.getBoundingClientRect();
  return {
    x: normalizeByStageScale(clientX - rect.left, rect.width, stage.offsetWidth),
    y: normalizeByStageScale(clientY - rect.top, rect.height, stage.offsetHeight),
  };
}

/** 内容原点相对舞台左上角的 layout 偏移（content 上的 scale(zoom) 之外的部分被归一化掉）。 */
function contentOriginInStage(stage: HTMLElement, content: HTMLElement): { x: number; y: number } {
  const stageRect = stage.getBoundingClientRect();
  const contentRect = content.getBoundingClientRect();
  return {
    x: normalizeByStageScale(contentRect.left - stageRect.left, stageRect.width, stage.offsetWidth),
    y: normalizeByStageScale(contentRect.top - stageRect.top, stageRect.height, stage.offsetHeight),
  };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return clampBetween(zoom, CONTENT_ZOOM_MIN, CONTENT_ZOOM_MAX);
}

export function zoomByStep(zoom: number, direction: 1 | -1): number {
  return clampZoom(direction > 0 ? zoom * CONTENT_ZOOM_STEP : zoom / CONTENT_ZOOM_STEP);
}

export function initialZoomFor(
  kind: ContentZoomKind,
  natural: ContentSize,
  viewport: ContentSize,
): number {
  if (kind === "text") return 1;
  if (natural.width <= 0 || natural.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return 1;
  }
  if (kind === "diagram") {
    const fit = Math.min(viewport.width / natural.width, viewport.height / natural.height);
    return clampBetween(fit, DIAGRAM_FIT_MIN_ZOOM, 1);
  }
  return clampBetween(viewport.width / natural.width, CONTENT_FIT_MIN_ZOOM, 1);
}

export function sizerSize(natural: ContentSize, zoom: number): ContentSize {
  return {
    width: Math.ceil(natural.width * zoom),
    height: Math.ceil(natural.height * zoom),
  };
}

/** 焦点对应的内容坐标（相对内容原点，未缩放坐标系）。 */
export function contentPointAtFocal(focal: number, origin: number, zoom: number): number {
  return zoom > 0 ? (focal - origin) / zoom : 0;
}

/** 缩放后保持焦点下内容不动所需的新滚动位置。 */
export function scrollAfterZoomAnchor(input: {
  scroll: number;
  originAfter: number;
  contentPoint: number;
  zoomAfter: number;
  focal: number;
}): number {
  return input.scroll + input.originAfter + input.contentPoint * input.zoomAfter - input.focal;
}

/** 从 Mermaid SVG 字符串解析固有尺寸：优先 viewBox，其次数值 width/height。 */
export function parseSvgIntrinsicSize(svg: string): ContentSize | null {
  const viewBox =
    /viewBox\s*=\s*["']\s*[-+]?[\d.]+\s+[-+]?[\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(svg);
  if (viewBox) {
    const width = Number(viewBox[1]);
    const height = Number(viewBox[2]);
    if (width > 0 && height > 0) return { width, height };
  }
  const widthAttr = /\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(svg);
  const heightAttr = /\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(svg);
  if (widthAttr && heightAttr) {
    const width = Number(widthAttr[1]);
    const height = Number(heightAttr[1]);
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

function ToolbarButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded text-on-surface-muted transition hover:bg-neutral-line/60 hover:text-on-surface disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-on-surface-muted touch:h-11 touch:w-11"
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

export function ContentZoomDialog({
  kind,
  title,
  onOpenChange,
  children,
  onCopy,
  copied = false,
}: {
  kind: ContentZoomKind;
  title: string;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  onCopy?: () => void;
  copied?: boolean;
}) {
  const { t } = useT();
  // Radix Portal 子树挂载晚于宿主 layout effect（frontend-notes §14）——DOM 节点用
  // state ref callback 承载，effect 依赖节点本身，Portal 挂载后自动重跑。
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);
  const [innerNode, setInnerNode] = useState<HTMLDivElement | null>(null);
  const [natural, setNatural] = useState<ContentSize | null>(null);
  const [stageSize, setStageSize] = useState<ContentSize>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const renderedZoomRef = useRef(1);
  const userAdjustedRef = useRef(false);
  const anchorRef = useRef<{
    x: number;
    y: number;
    focalX: number;
    focalY: number;
  } | null>(null);
  const textWidth =
    stageSize.width > 0
      ? clampBetween(
          stageSize.width - CONTENT_TEXT_HORIZONTAL_MARGIN_PX,
          CONTENT_TEXT_MIN_WIDTH_PX,
          CONTENT_TEXT_MAX_WIDTH_PX,
        )
      : Math.max(
          CONTENT_TEXT_MIN_WIDTH_PX,
          Math.min(
            (typeof window === "undefined"
              ? CONTENT_TEXT_MAX_WIDTH_PX + CONTENT_TEXT_HORIZONTAL_MARGIN_PX
              : window.innerWidth) - CONTENT_TEXT_HORIZONTAL_MARGIN_PX,
            CONTENT_TEXT_MAX_WIDTH_PX,
          ),
        );
  const layout = kind === "text" ? "column" : "intrinsic";
  // 放大按钮在外部、本组件直接受控 open（无 DialogTrigger）：Radix DialogContentModal 的默认
  // onCloseAutoFocus 会 preventDefault 后聚焦 `context.triggerRef`（null）→ 焦点落 BODY。
  // 挂载时（layout effect，早于 Radix FocusScope 的 passive effect）记录打开前焦点，关闭时归还。
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) restoreFocusRef.current = active;
  }, []);

  // 舞台尺寸随旋转 / 窗口变化（ResizeObserver）——文本列宽与初始 fit 都以它为准。
  useLayoutEffect(() => {
    if (!stageNode) return;
    const measure = () => {
      const next = { width: stageNode.clientWidth, height: stageNode.clientHeight };
      setStageSize((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stageNode);
    return () => observer.disconnect();
  }, [stageNode]);

  // 量内容固有尺寸；内容增长（流式）与舞台尺寸变化时更新。缩放状态不重置。
  useLayoutEffect(() => {
    if (!innerNode) return;
    const measure = () => {
      const next = {
        width: Math.max(1, Math.ceil(innerNode.scrollWidth || innerNode.offsetWidth)),
        height: Math.max(1, Math.ceil(innerNode.scrollHeight || innerNode.offsetHeight)),
      };
      setNatural((prev) =>
        prev && prev.width === next.width && prev.height === next.height ? prev : next,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(innerNode);
    return () => observer.disconnect();
  }, [innerNode, layout, textWidth, stageSize.width, stageSize.height]);

  // 初始 / 自适应 fit：用户手动缩放前，随内容固有尺寸与舞台尺寸重算；用户调过缩放后不抢。
  useLayoutEffect(() => {
    if (!natural || userAdjustedRef.current) return;
    // natural 初始可能是量测前的 {1,1} 退化值——跳过，等真实尺寸到达。
    if (natural.width <= 1 || natural.height <= 1) return;
    if (stageSize.width <= 0 || stageSize.height <= 0) return;
    const initial = initialZoomFor(kind, natural, stageSize);
    zoomRef.current = initial;
    setZoom(initial);
  }, [natural, kind, stageSize]);

  useLayoutEffect(() => {
    renderedZoomRef.current = zoom;
  }, [zoom]);

  // 缩放提交后，按锚点修正滚动位置（保持焦点下内容不动）。
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor || !stageNode || !contentNode) return;
    anchorRef.current = null;
    const origin = contentOriginInStage(stageNode, contentNode);
    stageNode.scrollLeft = scrollAfterZoomAnchor({
      scroll: stageNode.scrollLeft,
      originAfter: origin.x,
      contentPoint: anchor.x,
      zoomAfter: zoom,
      focal: anchor.focalX,
    });
    stageNode.scrollTop = scrollAfterZoomAnchor({
      scroll: stageNode.scrollTop,
      originAfter: origin.y,
      contentPoint: anchor.y,
      zoomAfter: zoom,
      focal: anchor.focalY,
    });
  }, [zoom, stageNode, contentNode]);

  const applyZoom = useCallback(
    (next: number, focal?: { x: number; y: number }) => {
      const clamped = clampZoom(next);
      const current = renderedZoomRef.current;
      if (clamped === current && zoomRef.current === clamped) return;
      userAdjustedRef.current = true;
      if (stageNode && contentNode) {
        const f = focal ?? { x: stageNode.clientWidth / 2, y: stageNode.clientHeight / 2 };
        const origin = contentOriginInStage(stageNode, contentNode);
        anchorRef.current = {
          x: contentPointAtFocal(f.x, origin.x, current),
          y: contentPointAtFocal(f.y, origin.y, current),
          focalX: f.x,
          focalY: f.y,
        };
      }
      zoomRef.current = clamped;
      setZoom(clamped);
    },
    [stageNode, contentNode],
  );

  // Ctrl/Cmd + 滚轮缩放（页内捏合触控板等价）；普通滚轮保持原生滚动。
  useEffect(() => {
    if (!stageNode) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * WHEEL_ZOOM_SENSITIVITY);
      applyZoom(zoomRef.current * factor, stageLocalPoint(stageNode, e.clientX, e.clientY));
    };
    stageNode.addEventListener("wheel", onWheel, { passive: false });
    return () => stageNode.removeEventListener("wheel", onWheel);
  }, [stageNode, applyZoom]);

  // 双指捏合缩放（单指保持原生滚动）；non-passive 防 iOS 滚动/页面缩放抢占。
  useEffect(() => {
    if (!stageNode) return;
    let pinch: { distance: number; zoom: number } | null = null;
    const midpoint = (touches: TouchList) =>
      stageLocalPoint(
        stageNode,
        (touches[0]!.clientX + touches[1]!.clientX) / 2,
        (touches[0]!.clientY + touches[1]!.clientY) / 2,
      );
    const distance = (touches: TouchList) =>
      Math.hypot(
        touches[0]!.clientX - touches[1]!.clientX,
        touches[0]!.clientY - touches[1]!.clientY,
      );
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = { distance: distance(e.touches), zoom: zoomRef.current };
      } else {
        pinch = null;
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      if (!pinch) {
        pinch = { distance: distance(e.touches), zoom: zoomRef.current };
      }
      if (pinch.distance <= 0) return;
      applyZoom(pinch.zoom * (distance(e.touches) / pinch.distance), midpoint(e.touches));
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    stageNode.addEventListener("touchstart", onTouchStart, { passive: true });
    stageNode.addEventListener("touchmove", onTouchMove, { passive: false });
    stageNode.addEventListener("touchend", onTouchEnd, { passive: true });
    stageNode.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      stageNode.removeEventListener("touchstart", onTouchStart);
      stageNode.removeEventListener("touchmove", onTouchMove);
      stageNode.removeEventListener("touchend", onTouchEnd);
      stageNode.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [stageNode, applyZoom]);

  const resetView = () => {
    const stage = stageNode;
    const initial =
      natural && stage
        ? initialZoomFor(kind, natural, {
            width: stage.clientWidth,
            height: stage.clientHeight,
          })
        : 1;
    anchorRef.current = null;
    userAdjustedRef.current = false;
    zoomRef.current = initial;
    setZoom(initial);
    if (stage) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
  };

  const sizer = natural ? sizerSize(natural, zoom) : null;

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent
        aria-label={title}
        className="fixed inset-0 z-[100] flex w-full max-w-none translate-x-0 translate-y-0 flex-col border-0 bg-surface-inset/95 p-0 backdrop-blur-sm sm:max-w-none"
        data-content-zoom-kind={kind}
        data-content-zoom-viewer=""
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // 触屏不归还焦点（WebKit 对 tap 后的脚本 focus 仍判 :focus-visible，trigger 出蓝环）；
          // 桌面键盘/指针才归还。preventScroll 防关闭后页面被滚到 trigger。
          const hoverCapable =
            typeof window.matchMedia !== "function" ||
            window.matchMedia("(hover: hover) and (pointer: fine)").matches;
          if (!hoverCapable) return;
          const target = restoreFocusRef.current;
          if (target?.isConnected) target.focus({ preventScroll: true });
        }}
        style={{
          paddingTop: "max(var(--shell-safe-area-top, env(safe-area-inset-top, 0px)), 0.75rem)",
          paddingBottom:
            "max(var(--shell-safe-area-bottom, env(safe-area-inset-bottom, 0px)), 0.75rem)",
          paddingLeft: "max(env(safe-area-inset-left, 0px), 0.75rem)",
          paddingRight: "max(env(safe-area-inset-right, 0px), 0.75rem)",
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <div className="flex items-center gap-2 rounded-t-input border-b border-neutral-line/60 bg-surface-raised/60 px-4 py-2 sm:px-5">
          <span className="min-w-0 truncate text-caption font-medium text-on-surface-soft">
            {title}
          </span>
          <div className="ml-auto flex items-center gap-0.5">
            {onCopy ? (
              <ToolbarButton
                label={copied ? t("markdown.copied") : t("markdown.copy")}
                onClick={onCopy}
              >
                <ShellIcon className="h-4 w-4" name={copied ? "check" : "doc.on.doc"} />
              </ToolbarButton>
            ) : null}
            <ToolbarButton
              disabled={zoom <= CONTENT_ZOOM_MIN}
              label={t("markdown.zoomOut")}
              onClick={() => applyZoom(zoomByStep(zoomRef.current, -1))}
            >
              <ShellIcon className="h-4 w-4" name="zoom-out" />
            </ToolbarButton>
            <span
              className="min-w-10 text-center text-footnote tabular-nums text-on-surface-soft"
              data-content-zoom-percent=""
            >
              {Math.round(zoom * 100)}%
            </span>
            <ToolbarButton
              disabled={zoom >= CONTENT_ZOOM_MAX}
              label={t("markdown.zoomIn")}
              onClick={() => applyZoom(zoomByStep(zoomRef.current, 1))}
            >
              <ShellIcon className="h-4 w-4" name="zoom-in" />
            </ToolbarButton>
            <ToolbarButton label={t("markdown.resetZoom")} onClick={resetView}>
              <ShellIcon className="h-4 w-4" name="restore" />
            </ToolbarButton>
            <ToolbarButton label={t("markdown.closeViewer")} onClick={() => onOpenChange(false)}>
              <ShellIcon className="h-4 w-4" name="close" />
            </ToolbarButton>
          </div>
        </div>
        <div
          aria-label={title}
          className="flex-1 overflow-auto overscroll-contain"
          data-content-zoom-stage=""
          ref={setStageNode}
          role="region"
          style={{ touchAction: "pan-x pan-y" }}
          tabIndex={0}
        >
          <div
            className={cn("relative", layout === "column" && "mx-auto")}
            style={sizer ? { width: sizer.width, height: sizer.height } : undefined}
          >
            <div
              className="origin-top-left"
              data-content-zoom-content=""
              ref={setContentNode}
              style={{
                width: natural?.width ?? (layout === "column" ? textWidth : undefined),
                transform: `scale(${zoom})`,
              }}
            >
              <div
                className={cn(layout === "intrinsic" ? "w-max" : "w-full")}
                ref={setInnerNode}
                style={
                  layout === "intrinsic" && stageSize.width > 0 && stageSize.height > 0
                    ? { minWidth: stageSize.width, minHeight: stageSize.height }
                    : undefined
                }
              >
                {children}
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
