import { ScrollArea, Glass } from "glisse";
import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentPropsWithoutRef,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "../../lib/utils";

import { GlassEdgeMaterial } from "./glass-edge";
import { ShellIcon } from "./icons";

/**
 * 移动端顶部导航（iOS 26，design_spec §7.6 / redesign-v2 §6.22）。
 *
 * 全部移动端顶部行收敛于此：
 * - 导航行 52px（tokens.space.navBarHeight；40 胶囊 + 上下各 6px，物化
 *   --shell-nav-bar-height，2026-12-10 由 44 上调——原行高装 40 胶囊仅 2px 余量）；safe-area
 *   顶由最外层 main 单点消费。
 * - 返回 = 玻璃胶囊返回（仅 Lucide chevron-left 20px 装进 glisse Glass 40px 胶囊，
 *   前景色 = ink-title（2026-12-02 三条优化点：苹果规范返回只有图标、无文字、非蓝色），
 *   外层热区 ≥44×44）。
 * - 标题 = 17/600 居中截断；L3 技术名由调用方传 mono 样式。
 * - 动作组 = 1–3 个图标按钮共享一块 glisse Glass 胶囊（按钮 40×40 视觉、伪元素扩到
 *   44×44 热区（HIG 触控目标下限，2026-12-02 真机反馈「胶囊体大小符合苹果标准」），
 *   aria-label 契约）；actions 由调用方装配（<NavActionGroup> 包玻璃组，特殊形态直接传节点）。
 * - 材质 = 默认透明；滚过阈值后材质浮现。通栏材质 = 共享 `GlassEdgeMaterial`（渐进模糊：
 *   顶部最模糊、下缘完全清晰，用户 2026-12-10 反馈①；同组件也用于桌面工作台 tab 栏）。
 *   不用 glisse Glass 组件本体——其 rim / edge hairline / 投影在通栏长条上呈可见边框
 *   （2026-12-02 真机反馈），只用于胶囊。
 * - 穿透页（工作台 / 详情，`overlay`）：内容滚到导航行背后，材质层铺满导航行 + safe-area
 *   顶带；L1 页由滚动容器负边距上穿到达同一层玻璃，不需要额外分支。
 */

/** 大标题收缩阈值 = 导航行高（tokens.space.navBarCollapseAt）；与 token 同步。 */
export const NAV_BAR_COLLAPSE_AT = 52;

/** 材质浮现阈值：内容滚进导航行背后即出现玻璃（iOS 语义；8px 防 1px 抖动/rubber-band）。
 * 与标题阈值（52px，大标题完全越过）分离——0–52px 区间玻璃已浮现但标题仍是大标题。 */
const NAV_BAR_MATERIAL_AT = 8;

/** 滚动收缩态（双阈值）：material = 内容进入导航行背后（玻璃浮现）；title = 大标题
 * 越过导航行（inline 标题淡入 / data-collapsed）。 */
export type HeaderCollapseState = { material: boolean; title: boolean };

/** 导航栏深度 = 导航行（--shell-nav-bar-height）+ safe-area 顶带；glisse `ScrollArea` 的
 * `bar` 深度。 */
export const MOBILE_NAV_SCROLLER_BAR =
  "calc(var(--shell-nav-bar-height, 3.25rem) + var(--shell-safe-area-top, 0px))";

/** L1 页滚动容器上延到屏幕物理顶的负外边距（2026-12-02 三条优化点①）：内容真正从状态栏
 * 与导航行背后的玻璃下穿过；内容起点垫到栏深之下由 ScrollArea 的 `bar` 负责（不再手写 pt）。
 * 仅用于有导航材质的 L1 根态；detail 态不穿透。 */
export const MOBILE_NAV_SCROLLER_BLEED =
  "-mt-[calc(var(--shell-nav-bar-height,3.25rem)+var(--shell-safe-area-top,0px))]";

type MobileNavScrollAreaProps = ComponentPropsWithoutRef<"div"> & {
  /** 内容是否在导航行/材质之下滚动（L1 根态 true；无导航行的桌面复用态 false = bar 0）。 */
  underNav?: boolean;
};

/**
 * WebKit 判定（与 glisse 内部 `boxUnits()` 同式，styles.js:403）：iOS PWA standalone /
 * 真机 Safari 都命中。glisse `ScrollEdges` 在 WebKit 走 `within` 模式——把整片 SVG
 * progressive-blur `filter` 挂在滚动容器的**祖先**上（`around.style.filter = url(#…)`），
 * WebKit 的 filter-祖先会吞掉触摸滚动的原生惯性（rubber-band/动量消失，frontend-notes
 * §39）。WebKit 下本组件退回原生 `overflow-y-auto`（惯性恢复，栏下过渡由导航行玻璃
 * 材质本体承担 = iOS 标准形态）；Chromium 走 glisse progressive blur 不受影响。
 */
export const IS_WEBKIT =
  /AppleWebKit\//.test(navigator.userAgent) && !/Chrom(?:e|ium)\//.test(navigator.userAgent);

/**
 * L1 大标题页的滚动容器：Chromium = glisse `ScrollArea`（skill 规则：内容滚到栏下必须走
 * ScrollArea，不自绘 blur/fade mask）。`bar` = 导航栏深度，内容滚过栏下时由 glisse 软化——
 * 栏下缘不再是硬边（2026-12-02 用户「过渡还是不自然」）。`className` 与 ref 仍是滚动视图的
 * （尺寸/滚动监听照旧）。WebKit 回退见 `IS_WEBKIT` 注释。
 */
export const MobileNavScrollArea = forwardRef<HTMLDivElement, MobileNavScrollAreaProps>(
  function MobileNavScrollArea({ className, underNav = true, children, ...rest }, ref) {
    if (IS_WEBKIT) {
      return (
        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto",
            // 穿透 + 栏深让位：glisse 模式由 bleed 负边距 + .lg-scroll-view 的
            // padding-top(--lg-edge-top-size) 承担；原生回退两者手动补齐（同一深度），
            // 内容仍从导航行玻璃背后穿过、起点仍在导航行底。
            underNav && MOBILE_NAV_SCROLLER_BLEED,
            underNav &&
              "pt-[calc(var(--shell-nav-bar-height,3.25rem)+var(--shell-safe-area-top,0px))]",
            className,
          )}
          ref={ref}
          {...rest}
        >
          {children}
        </div>
      );
    }
    return (
      <ScrollArea
        bar={underNav ? MOBILE_NAV_SCROLLER_BAR : "0px"}
        className={cn("min-h-0 flex-1", underNav && MOBILE_NAV_SCROLLER_BLEED, className)}
        ref={ref}
        {...rest}
      >
        {children}
      </ScrollArea>
    );
  },
);

export type MobileNavBack = {
  /** 无障碍名（icon-only 返回的唯一可达性来源）。 */
  ariaLabel: string;
  onClick: () => void;
};

type MobileNavBarProps = {
  actions?: ReactNode;
  back?: MobileNavBack;
  /** 中段替代标题的内容（如 tab 横滚区）；与 title 二选一。 */
  children?: ReactNode;
  /** 玻璃背景浮现（内容滚动进导航行背后即出现，iOS 语义）；无滚动内容页不传 = 透明。 */
  materialVisible?: boolean;
  /** 浮层形态：导航行脱离文档流（absolute 顶部覆盖）——穿透页让内容滚到行背后。
   *  默认 false = 行内常驻（L1 大标题页，内容由滚动容器负边距穿透）。 */
  overlay?: boolean;
  /** 大标题越过导航行后标题淡入；false 时不渲染标题（收缩前）= data-collapsed 缺失。 */
  showTitle?: boolean;
  title?: ReactNode;
};

/**
 * 顶部导航行。结构 = 可选玻璃胶囊返回 + 标题（或中段 children）+ 动作玻璃组。
 * 材质背景层绝对定位、向上延伸进 safe-area 顶带（spec §7.6：铺满导航行与 safe-area 区、
 * 直角），safe-area 高度的布局避让仍由外层 main 单点消费。
 */
export function MobileNavBar({
  actions,
  back,
  children,
  materialVisible = false,
  overlay = false,
  showTitle = true,
  title,
}: MobileNavBarProps) {
  return (
    <header
      className={cn(
        "z-30 flex h-[var(--shell-nav-bar-height)] shrink-0 items-center gap-1 px-3",
        /* 浮层态下移 safe-area：工作台根层从屏顶起（内容上穿），行按 `--shell-nav-overlay-top`
           落在安全区下缘；材质层再向上延伸进安全区带（未声明该变量的消费方 = 0px 原行为）。 */
        overlay ? "absolute inset-x-0 top-[var(--shell-nav-overlay-top,0px)]" : "relative",
      )}
      data-collapsed={showTitle ? "" : undefined}
      data-nav-bar=""
    >
      {/* 导航条材质：内容滚进导航行背后即浮现（L1 页滚动容器负边距上穿；工作台/详情页
          导航行浮层 + 内容上穿）。材质 = 共享 GlassEdgeMaterial 渐进模糊（顶部最模糊、
          下缘完全清晰），wash 走 glisse --lg-glass 混合（--shell-nav-material-bg，深浅随
          胶囊同源切换）。常驻挂载、opacity 过渡（首缩/往返同路径，无挂载时序分支）。 */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 top-[calc(-1*var(--shell-safe-area-top,0px))] bottom-0 transition-opacity duration-200 motion-reduce:transition-none",
          materialVisible ? "opacity-100" : "opacity-0",
        )}
        data-nav-material=""
      >
        <GlassEdgeMaterial className="[--glass-edge-wash:var(--shell-nav-material-bg)]" />
      </div>
      <div className="relative flex min-w-0 flex-1 items-center gap-1">
        {back ? <MobileNavBackButton back={back} /> : null}
        {children ?? (
          /* 标题绝对居中于整行（iOS 惯例：不与返回/动作组按剩余空间居中，避免偏移）；
             max-w 防止与两侧按钮长文案重叠。 */
          <span className="pointer-events-none absolute inset-x-0 flex justify-center">
            <span
              className={`max-w-[58%] truncate text-center text-title font-semibold text-ink-title transition-opacity duration-200 motion-reduce:transition-none ${
                showTitle ? "opacity-100" : "opacity-0"
              }`}
              data-nav-title=""
            >
              {title}
            </span>
          </span>
        )}
        {actions ? (
          /* actions 由调用方装配（玻璃组用 NavActionGroup 包；编辑态文字对等特殊形态直接传），
             此处只负责靠右。 */
          <div className="ml-auto flex shrink-0 items-center">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}

/** 玻璃胶囊返回：仅 chevron 装进 40px 胶囊（icon-only，2026-12-02 三条优化点——苹果
 * 规范返回只有图标、无文字、正常前景色）；外层按钮 44px 热区（视觉高 40px 与右侧动作组
 * 一致），≥44×44 命中。
 * 注：glisse `Glass` 渲染 `<div>`，作为 `<button>` 子元素在 HTML 内容模型上不严格合规
 * （button 只允许 phrasing content）；浏览器实际渲染 / 点击 / 可访问性均正常（探针 + 真机
 * 实证）。为保留单层玻璃（自绘则失去 rim/折射质感）接受此偏差，design review P3-6 记档。
 * **导出**：桌面检视器深层页返回条（workbench-tab-plugin 的 DetailBackBar）复用同一形态
 * ——「一直用的箭头按钮」，不再出现文字返回按钮（2026-12-07 反馈④）。 */
export function MobileNavBackButton({ back }: { back: MobileNavBack }) {
  return (
    <button
      aria-label={back.ariaLabel}
      className="inline-flex h-11 min-w-11 shrink-0 cursor-pointer items-center text-ink-title transition-opacity active:opacity-60"
      onClick={back.onClick}
      type="button"
    >
      <Glass
        className="flex size-10 shrink-0 items-center justify-center rounded-full"
        variant="regular"
      >
        <ShellIcon className="size-5 shrink-0" name="chevron-left" />
      </Glass>
    </button>
  );
}

/**
 * 动作玻璃组：一组图标按钮共享一块 glisse Glass 胶囊（iOS 26 toolbar group）。
 * 组内按钮 40×40（伪元素扩至 44×44 热区，见 NAV_ACTION_BUTTON_CLASS）；玻璃底由容器
 * 承担，按钮只做按压反馈（不叠第二层玻璃）。
 */
export function NavActionGroup({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <Glass
      className={cn("flex h-10 shrink-0 items-center gap-0.5 rounded-full px-0.5", className)}
      variant="regular"
      {...rest}
    />
  );
}

/**
 * 玻璃组内按钮形制（40×40 视觉、rounded-full、press 反馈；::after 向四周扩 2px =
 * 44×44 命中区，HIG 触控目标下限——热区超出胶囊/导航行边缘的点击仍落在按钮上，
 * `.lg-glass` 本体无 overflow 裁剪、header 无裁剪层，伪元素扩区可生效（frontend-notes
 * §31 命中区量度契约）。导出供「trigger 是自定义组件」的消费点（FilePreviewNavMenu 的
 * triggerClassName）传入，保持组内视觉单源。
 */
export const NAV_ACTION_BUTTON_CLASS =
  "relative flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-1 transition after:absolute after:-inset-0.5 after:rounded-full after:content-[''] active:bg-on-surface/10";

/** 玻璃组内图标按钮（32×32、图标 20px）；props 全透传（Radix asChild 触发器可直接放组内，
 * frontend-notes §5 契约），调用方必须给 aria-label。 */
export function NavActionButton({
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={cn(NAV_ACTION_BUTTON_CLASS, className)} type={type} {...rest} />;
}

/**
 * 大标题页滚动收缩（双阈值，见 HeaderCollapseState）。
 * 用 passive scroll + rAF 节流（IO sentinel 需额外 DOM；多页滚动容器结构不一，
 * scroll 监听接入成本更低且同样低频）。
 */
export function useHeaderCollapse(
  scrollRef: RefObject<HTMLElement | null>,
  threshold = NAV_BAR_COLLAPSE_AT,
): HeaderCollapseState {
  const [material, commitMaterial] = useStickyCollapsedState();
  const [title, commitTitle] = useStickyCollapsedState();
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        commitMaterial(el.scrollTop > NAV_BAR_MATERIAL_AT);
        commitTitle(el.scrollTop > threshold);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    commitMaterial(el.scrollTop > NAV_BAR_MATERIAL_AT);
    commitTitle(el.scrollTop > threshold);
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [commitMaterial, commitTitle, scrollRef, threshold]);
  return { material, title };
}

/**
 * 滚动容器在子组件内部（如 FilesPanel）时的委托版：capture 监听 root 内后代元素的
 * scroll 事件（scroll 不冒泡、capture 可达），任一后代滚动容器的 scrollTop 越阈即收缩。
 * remount 时滚动位置重置 → 初始 collapsed=false 正确，不做初始 sync。
 */
export function useHeaderCollapseIn(
  rootRef: RefObject<HTMLElement | null>,
  threshold = NAV_BAR_COLLAPSE_AT,
): HeaderCollapseState {
  const [material, commitMaterial] = useStickyCollapsedState();
  const [title, commitTitle] = useStickyCollapsedState();
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let raf = 0;
    const onScroll = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement) || !root.contains(el)) return;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        commitMaterial(el.scrollTop > NAV_BAR_MATERIAL_AT);
        commitTitle(el.scrollTop > threshold);
      });
    };
    root.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll, { capture: true });
      if (raf) cancelAnimationFrame(raf);
    };
  }, [commitMaterial, commitTitle, rootRef, threshold]);
  return { material, title };
}

/**
 * collapsed 状态去抖核心：值变化才 setState（rAF 高频回调下避免无谓重渲染）。
 * commit 用 useCallback 固定身份（code review P2-5）——caller effect deps 含 commit，
 * 若每渲染换新会 tear down + re-add scroll listener（每次渲染取消挂起 rAF）。
 */
function useStickyCollapsedState(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(false);
  const valueRef = useRef(false);
  const commit = useCallback((next: boolean) => {
    if (next !== valueRef.current) {
      valueRef.current = next;
      setCollapsed(next);
    }
  }, []);
  return [collapsed, commit];
}

/** 大标题展示（34/41 700 ink-title，tokens.typography.large-title）；放在滚动内容内，
 * 随内容滚走。行高由 token 承担（HIG 41/34≈1.206，勿再叠 leading-tight 覆盖）。 */
export function LargeTitleHeading({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <h1 className={cn("text-large-title font-bold text-ink-title px-4 pt-1", className)}>
      {children}
    </h1>
  );
}
