import type { AgentProvider, AgentSession, TerminalSession } from "@agents-remote/shared";
import { Glass } from "glisse";
import {
  type ButtonHTMLAttributes,
  type ComponentProps,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
  useRef,
} from "react";

import { cn } from "@/lib/utils";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ShellIcon } from "./icons";
import { ProviderIcon } from "./icons/provider-icon";

/**
 * Shell surface/tone role layer. Values reference DESIGN tokens
 * (docs/design-v1/DESIGN.md, Google DESIGN.md format) via Tailwind v4 @theme inline
 * utilities — surface-* / on-surface-* / neutral-line / primary / secondary /
 * success / warning / error. `shellSurfaceClasses` and the `*ToneClasses` map
 * to DESIGN.md component variants (surface-*, nav-item-*, button-*, chip-*,
 * selected-row, focus-ring). See its Colors 对照表 and Components 节.
 */
export type ShellTone = "default" | "accent" | "success" | "warning" | "danger" | "muted";

const markerToneClasses: Record<ShellTone, string> = {
  default: "border-neutral-line bg-surface-raised text-on-surface-soft",
  accent: "border-primary/30 bg-primary/10 text-primary",
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  danger: "border-error/30 bg-error/10 text-error",
  muted: "border-neutral-line bg-surface-inset/80 text-on-surface-muted",
};

const buttonToneClasses: Record<ShellTone, string> = {
  default: "border-neutral-line bg-surface-raised text-on-surface hover:bg-surface-raised/80",
  accent:
    "border-transparent bg-gradient-to-br from-primary to-secondary text-on-primary shadow-lg shadow-primary/25 hover:brightness-110",
  success:
    "border-success/40 bg-success/10 text-success hover:border-success/70 hover:bg-success/15",
  warning:
    "border-warning/40 bg-warning/10 text-warning hover:border-warning/70 hover:bg-warning/15",
  danger: "border-transparent bg-error text-on-error hover:bg-error/90",
  muted:
    "border-neutral-line bg-surface-inset/60 text-on-surface-muted hover:bg-surface-inset/80 hover:border-on-surface-muted",
};

export const shellSurfaceClasses = {
  shell: "bg-surface/20",
  sidebar: "bg-gradient-to-b from-surface-raised/25 to-surface-base/30",
  workspace: "border border-neutral-line bg-surface-raised",
  header: "border border-neutral-line bg-surface-inset/20",
  floatingHeader: "sm:border sm:border-neutral-line sm:bg-surface-inset/20",
  runtimeHeader: "border-b border-neutral-line/80",
  runtimeBody: "bg-surface-inset/15",
  runtimeComposer: "border-t border-neutral-line/80",
  terminalTitlebar: "border-b border-neutral-line/45 bg-surface-raised/25",
  raised: "border border-neutral-line/40 bg-surface-raised/25",
  raisedHover: "hover:border-primary/60 hover:bg-surface-raised/40",
  dashed: "border border-dashed border-neutral-line/70 bg-surface-raised/20",
  inset: "border border-neutral-line/35 bg-surface-inset/10",
  code: "border border-neutral-line/45",
  danger: "border border-error/25 bg-error/10",
  warning: "border border-warning/25 bg-warning/10",
};

/**
 * glisse `Dialog` 自定义 children 与上方 title/description 的间距。
 * glisse 的 `.lg-dialog-card` 是 flex column：title 自带 `margin: 0 4px`、description
 * `margin: 8px 4px 0`、actions `margin-top: 16px`，但**自定义 children 没有任何包裹或
 * 间距**——直接塞 `.kfield` 会紧贴标题（2026-12-08「标题和输入框贴着」的真实根因）。
 * 统一包一层 `mt-2`（8px，与 description 下边距同档）：所有自定 body 的 Dialog 都用它。
 */
export const glisseDialogBodyClassName = "mt-2";

/**
 * 侧栏组头动作按钮（20×20 无底图标钮，HIG desktop 控件最小档，对齐 `.clps` 先例
 * frontend-notes §31）：桌面对话列表组头「历史 / 新建」与历史视图返回箭头共用。
 * 不用 glisse Button——其最小 28px 玻璃胶囊在 20px 组头行必然溢出（design_spec §4.9）。
 * hover/active 轻底是桌面指针反馈（`.clps` 无底是 2026-10-13 遗留，不作反向对齐）。
 * 触屏扩热区**纵向 4px、横向各 2px**：两个动作钮的间距 = `.ghead` gap 6px，各扩 4px 会在
 * 中缝重叠 2px（点前者右缘误命中后者）；横向取 2px → 中心距 26 > 热区 24，无重叠。
 */
export const groupHeaderIconButtonClasses =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded-thumb border-none bg-transparent text-ink-2 transition-colors active:bg-on-surface/10 hover:bg-on-surface/5 motion-reduce:transition-none touch:relative touch:after:absolute touch:after:-inset-y-1 touch:after:-inset-x-0.5 touch:after:content-['']";

/**
 * 聊天流滚动区 padding 单源（VirtualizedThreadContent scroller 与首载骨架壳同消费）——
 * 首载两段（detail 骨架 → 历史回放骨架）边距一致，切换不跳变（2026-10-12 反馈⑤）。
 */
export const chatScrollPaddingClasses = "px-4 py-4 sm:px-5";

/**
 * 聊天流条目内边距单源（2026-12-26）：气泡 / 工具卡 / 活动组摘要 / 通知条等流内条目统一
 * 消费——移动 12/8、桌面（sm=1024px+）10/6（原气泡为 16/12 / 14/10，用户裁定活动组摘要
 * 的紧内距更合理，全部向它对齐）。
 */
export const chatEntryPaddingClasses = "px-3 py-2 sm:px-2.5 sm:py-1.5";

/**
 * 条目展开体 / 附属块的内距（无顶部内距，顶部分隔线贴头部）：与
 * `chatEntryPaddingClasses` 同源成对维护，padded CollapsibleSection、权限条、进度行共用。
 */
export const chatEntryBodyPaddingClasses = "px-3 pb-2 sm:px-2.5 sm:pb-1.5";

/**
 * padded 单盒气泡里消耗总结（TurnStatsFooter flush）的包裹内距：左右与底部同值
 * （= entryPadX，移动 12/桌面 10）——与 `chatEntryPaddingClasses` 同源成对维护。
 */
export const chatEntryFooterPaddingClasses = "px-3 pb-3 sm:px-2.5 sm:pb-2.5";

/**
 * 非 padded 气泡内消耗总结的底部补距：entryPadX − entryPadY 恒 4px（移动 12−8、桌面
 * 10−6），使统计条底距 = 左右——与 `chatEntryPaddingClasses` 同源成对维护。
 */
export const chatEntryFooterBottomGapClasses = "mb-1";

/**
 * 穿透页顶部让位（2026-12-10 工作台/详情页内容穿透批）：导航行浮层形态下内容区从屏幕顶
 * 起算，非滚动顶层元素（工具条 / 提示条）用本类下移到导航行底；滚动容器则把同一变量加进
 * 自身 padding（padding 属于滚动内容，滚起即穿到导航行背后，起点仍在行底）。
 * 非穿透页 `--shell-nav-overlay-inset` 未声明 → 0px，零影响。
 */
export const MOBILE_NAV_OVERLAY_PAD = "pt-[var(--shell-nav-overlay-inset,0px)]";
export const MOBILE_NAV_OVERLAY_GAP = "mt-[var(--shell-nav-overlay-inset,0px)]";
/**
 * 让位只消费一次（2027-01-02 §6.88 review 消化）：顶部让位容器（`MOBILE_NAV_OVERLAY_GAP`）
 * 外露 margin 后，把 `--shell-nav-overlay-inset` 归零传给后续兄弟——下游滚动器 /
 * 嵌套顶部条（`pt-[calc(1rem+var(--shell-nav-overlay-inset,0px))]` / GAP）继承 0px，
 * 不再二次叠加让位。空态（`empty:hidden`）`:not(:empty)` 不匹配 → 不归零、下游自让位。
 */
export const MOBILE_NAV_OVERLAY_CONSUMED = "[&:not(:empty)~*]:[--shell-nav-overlay-inset:0px]";

/**
 * 会话输入卡单源（2026-12-10）：agent 四路由（Claude / Codex / Chat / ACP）+ 终端展开态共用。
 * 材质 = glisse `Glass`（regular 玻璃；用户反馈③/④「只有 glisse 才能提供玻璃材质」）——
 * 卡下是滚动的消息流，玻璃实时折射/模糊背后内容。`data-glisse-refraction="off"`：卡面
 * 面积远超 glisse 的折射透镜阈值（VAST 80000px²），关掉 SVG backdrop lens，只留 regular
 * 玻璃（blur 16 + rim/发丝边），避免大卡每帧重算透镜。
 * 卡自身不带 padding（空隙由 textarea / 底行自带，终端与 agent 卡高逐像素同构）。
 * `.composer-card` 容器查询标记：宽 < 512px 显 .iicn、≥ 显 .ipill（v2-primitives）。
 */
export const COMPOSER_CARD_CLASS = "composer-card relative flex min-w-0 flex-col rounded-card";

export function ComposerCard({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <Glass
      className={cn(COMPOSER_CARD_CLASS, className)}
      data-glisse-refraction="off"
      variant="regular"
      {...rest}
    />
  );
}

type IconMarkerProps = {
  children: ReactNode;
  size?: "sm" | "md" | "lg";
  tone?: ShellTone;
};

const markerSizeClasses: Record<NonNullable<IconMarkerProps["size"]>, string> = {
  sm: "h-7 w-7 rounded-sm text-micro",
  md: "h-10 w-10 rounded-input text-caption",
  // card 头像式：36px，rounded-md 在 @theme inline 覆写下 = 12px（radius.md 档；数值同
  // rounded-segmented）——与 md marker 的 rounded-input 14px 区分。
  lg: "h-9 w-9 rounded-md text-caption",
};

export function IconMarker({ children, size = "md", tone = "default" }: IconMarkerProps) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center border font-semibold uppercase ${markerSizeClasses[size]} ${markerToneClasses[tone]}`}
    >
      {children}
    </span>
  );
}

type NavItemContentProps = {
  active?: boolean;
  description?: ReactNode;
  interactive?: boolean;
  label: ReactNode;
  marker: ReactNode;
  meta?: ReactNode;
  orientation?: "horizontal" | "vertical";
};

export function NavItemContent({
  active = false,
  description,
  interactive = false,
  label,
  marker,
  meta,
  orientation = "horizontal",
}: NavItemContentProps) {
  const layoutClass =
    orientation === "vertical"
      ? "grid justify-items-center gap-[3px] px-1 py-1 text-center"
      : "flex items-center gap-2.5 px-2 py-1.5 text-left";
  // vertical（底部 tab 通栏）label 校准原型 .lb：11px / on 态 600；horizontal 保持既有档。
  const labelClass =
    orientation === "vertical" ? "text-micro font-semibold" : "text-caption font-bold sm:text-sm";
  const stateClass =
    orientation === "vertical"
      ? active
        ? "text-primary"
        : interactive
          ? "text-on-surface-muted hover:text-on-surface active:bg-on-surface/10"
          : "text-on-surface-muted"
      : active
        ? "bg-primary/10 text-primary"
        : interactive
          ? "text-on-surface-muted hover:bg-on-surface/5 hover:text-on-surface active:bg-on-surface/10"
          : "text-on-surface-muted";
  const shapeClass = orientation === "vertical" ? "" : "rounded-md";
  // 按压统一（移动端动效批）：nav 项按下 scale 0.98（与行同档、比按钮 0.97 轻——大面积
  // 元素缩放更可感）；active 态也参与（按住当前 tab 同样有反馈）。transition 收窄为
  // [scale, background-color]（§19/§20：scale 是独立属性，必须显式列出；裸 transition
  // 的 23 属性大表会连 hover 色变一起过渡布局属性）。
  const interactionClass = interactive
    ? "cursor-pointer transition-[scale,background-color] duration-[var(--duration-fast)] active:scale-[0.98]"
    : "";

  return (
    <span
      className={`w-full min-w-0 ${layoutClass} ${stateClass} ${shapeClass} ${interactionClass}`}
    >
      {marker}
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${labelClass}`}>{label}</span>
        {description ? (
          <span className="mt-0.5 block truncate text-caption text-on-surface-muted">
            {description}
          </span>
        ) : null}
      </span>
      {meta}
    </span>
  );
}

type ShellSectionLabelProps = {
  children: ReactNode;
  className?: string;
};

/** 段标题（页面级二级，iOS 26 list title）：20/600 sentence case ink-1，桌面紧凑档 15；
 *  间距 = sectionTitleTop 24 / sectionTitleBottom 8（tokens.space 语义档）。共享单源：
 *  项目页两段、设置页各段必须用它，禁止再写第四套实现
 *  （2026-12-02 字阶重建，见 design_spec §7.1 / redesign-v2 §6.27）。 */
export function sectionTitleClasses(className?: string): string {
  return cn(
    // min-h-11 = 44px 触控行（整行可点），文字 25px 行高在其中垂直居中 → 文字上下各
    // 多出 (44−25)/2 = 9.5px。视觉节奏按 token 的 24/8 走，故外边距扣掉这 9.5px：
    // 标题文字上方 24、到首行 8（用户 2026-12-02 反馈「标题和列表之间距离过大」，
    // 若直接用 mt 24 / mb 8，实际会变成 33.5 / 17.5）。
    "mt-[calc(var(--spacing-section-title-top)-9.5px)] mb-[calc(var(--spacing-section-title-bottom)-9.5px)] flex min-h-11 w-full items-center justify-between gap-2 px-4 text-left",
    className,
  );
}

export const sectionTitleTextClasses =
  "min-w-0 flex-1 truncate text-title-3 font-semibold text-on-surface sm:text-title-3-compact";

type SectionTitleProps = {
  /** 右侧控件（折叠 chevron / 动作链接）。 */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** 传入 = 整行可点（DisclosureGroup 行语义，`aria-expanded` 透传）。 */
  onClick?: () => void;
  "aria-expanded"?: boolean;
  /** 探针锚点（可折叠段标题行；probe-mobile-nav-header / probe-optical-alignment 消费）。 */
  "data-list-collapse"?: boolean;
};

export function SectionTitle({
  action,
  children,
  className,
  onClick,
  "aria-expanded": ariaExpanded,
  "data-list-collapse": listCollapse,
}: SectionTitleProps) {
  const body = (
    <>
      <span aria-level={2} className={sectionTitleTextClasses} role="heading">
        {children}
      </span>
      {action}
    </>
  );
  if (onClick) {
    return (
      <button
        aria-expanded={ariaExpanded}
        className={cn(
          sectionTitleClasses(className),
          "cursor-pointer transition-opacity duration-[var(--duration-fast)] active:opacity-60",
        )}
        data-list-collapse={listCollapse ? "" : undefined}
        onClick={onClick}
        type="button"
      >
        {body}
      </button>
    );
  }
  return <div className={sectionTitleClasses(className)}>{body}</div>;
}

/** 段内容折叠容器（项目页活动/项目段与 Git 上游段共用）：grid-rows 0fr ↔ 1fr 过渡，
 *  `motion-reduce` 关闭动画。内层必须 min-h-0 + overflow-hidden 才能被 0fr 压扁。
 *
 *  children 必须**常驻**（调用方不要按 expanded 提前 return null）——收起动画要有可
 *  过渡的对象。收起态用 `visibility: hidden` 摘掉焦点/读屏/命中：只靠 overflow 压扁时
 *  Tab 仍能进入被压扁的内容，visibility 与 grid 过渡同时结束才不可见，动画期间无遮挡。 */
export function CollapsibleRows({
  expanded,
  children,
  className = "",
}: {
  expanded: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${
        expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
      } ${className}`}
      data-collapsible-rows=""
    >
      <div
        className={`min-h-0 overflow-hidden transition-[visibility] duration-300 motion-reduce:transition-none ${
          expanded ? "visible" : "invisible"
        }`}
        // inert：收起态移出 Tab 序列与无障碍树（visibility 只影响视觉与命中，不影响
        // 键盘焦点顺序之外的读屏遍历路径；两者叠加才是完整的「不可达」）。
        inert={!expanded}
      >
        {children}
      </div>
    </div>
  );
}

/** 分组小标题（DESIGN Label-caps：700/0.6rem/uppercase/tracking-0.12em）。typography 固定，
 *  padding 由调用方按所在容器对齐（左栏 px-2 / 中栏 px-3 / 父容器控）。 */
export function ShellSectionLabel({ children, className }: ShellSectionLabelProps) {
  return (
    <p
      className={`text-micro font-bold uppercase tracking-[0.12em] text-on-surface-muted ${className ?? ""}`}
    >
      {children}
    </p>
  );
}

/** 状态枚举 → tone（5 态，OSC 7501 对齐）。working→success、blocked→warning、
 *  error→danger、idle/done→muted（done 是「最近一轮完成」的结果态，非活跃）；terminal
 *  "running"（进程存活语义，不走 turn 状态机）→success。色值由消费方从 tone 投影
 *  （i18n 不进本层）。 */
export function statusToTone(
  status: AgentSession["status"] | TerminalSession["status"],
): ShellTone {
  if (status === "running" || status === "working") return "success";
  if (status === "blocked") return "warning";
  if (status === "error") return "danger";
  return "muted";
}

/** turn 进行中谓词（working 或 blocked 等待审批——blocked 是 turn 内的暂停而非结束）。
 *  effort 切换确认门等「会打断进行中 turn 的操作」消费。 */
export function isTurnActive(status: AgentSession["status"] | TerminalSession["status"]): boolean {
  return status === "working" || status === "blocked";
}

/** 「运行中」计数谓词（spec §4.2：项目/全局运行计数）——agent = turn 在飞（working/blocked，
 *  与 isTurnActive 同表：blocked 是 turn 内等审批的暂停而非结束；chat 与 terminal 形态统一，
 *  TUI 形态经 hooks 采集后 status 忠实反映 turn）；terminal = 进程存活（running，原生 shell
 *  会话无 turn 语义）。五个计数消费点共用本单源，勿在各处手写条件（review P1-3：曾漏
 *  terminal running 掉出计数）。 */
export function countsAsRunning(
  type: "agent" | "terminal",
  status: AgentSession["status"] | TerminalSession["status"],
): boolean {
  return type === "agent" ? isTurnActive(status) : status === "running";
}

/** 「已了结」视图谓词（settle，2026-11-13 T3 学习点②，docs/design/session-attention.md
 *  §3.2）：settledAt 成立**且当前不在跑**——settle 的 working 会话在跑完前仍显活跃（移出
 *  注意力不能遮蔽「它正在干活」，否则列表抖动）。双端列表（桌面侧栏 / 移动 ▾ 菜单 / 移动
 *  首页）共用本单源，勿在各处手写条件。 */
export function isSettledView(candidate: {
  settledAt?: string;
  type: "agent" | "terminal";
  status: AgentSession["status"] | TerminalSession["status"];
}): boolean {
  return Boolean(candidate.settledAt) && !countsAsRunning(candidate.type, candidate.status);
}

/**
 * status → v2 原语 dot class（v2-primitives.css 的 .dot run/idle/err/warn/done，OSC 7501
 * 对齐 5 态：绿静止=working/running 橙=blocked 红=error 灰=done/idle/closed——2026-11-11
 * 用户拍板：脉动退役、working 独占绿色、done 归灰与 idle 同色；旧「dot 保留 done 成功
 * 语义色彩」的取舍作废，与 statusToTone 的 done→muted 趋同）。v2 页面圆点状态一律消费
 * 本映射（.dot 原语自带 7×7 圆），禁私设第二套 status→色。
 */
export function statusToV2DotClass(
  status: AgentSession["status"] | TerminalSession["status"],
): string {
  if (status === "blocked") return "dot warn";
  if (status === "working") return "dot run";
  // terminal 的 running（进程存活）：与 working 同绿静止（statusToTone 的 running→success
  // 同口径；联合宽入时 agent 侧不会出现该值）。
  if (status === "running") return "dot run";
  if (status === "error") return "dot err";
  if (status === "done") return "dot done";
  return "dot idle";
}

/** 实例行 dot2 状态点 class 单源（桌面侧栏 .dot2 密度档，与 statusToV2DotClass（移动 .dot）
 *  并排——InstanceRowTrail 的两个 dot 档都归此文件，防 workbench 层反向 import 成环）：
 *  全状态实心（working/running 绿 / blocked 橙 / error 红 / 其余灰）——2026-11-11 用户
 *  两步拍板：「working 独占绿色，idle 和 done 相同为灰色」+ 同日二轮「统一实心」
 *  （桌面档 05g 二态时代「静息 = 1.4px 空心」语言退役，与移动 .dot 档形态一致；spec §4.2）。 */
export const instanceDot2 = (status: AgentSession["status"] | TerminalSession["status"]): string =>
  status === "working" || status === "running"
    ? "bg-success"
    : status === "blocked"
      ? "bg-warning"
      : status === "error"
        ? "bg-error"
        : "bg-ink-2";

/**
 * 实例 / 会话行行尾簇（v1.7 §4.8 统一行形，2026-11-02 用户拍板）：置顶 pin 标 →
 * 状态圆点 → 相对时间。行首品牌件 + 名字由消费方渲染（各容器类不同：srow2 / irow /
 * hrow / ListRow），行尾三槽在此单源收敛，防六处列表行各写一套。dotClassName 由消费方
 * 按密度传（statusToV2DotClass = 移动 .dot / instanceDot2 = 桌面侧栏 .dot2），二者都是
 * 状态色单源，不在此另立映射；time 为空串时整槽不渲染（terminal 无时间戳的老数据）。
 */
export function InstanceRowTrail({
  pinned = false,
  pendingCount = 0,
  pendingLabel,
  dotClassName,
  time,
  className,
  timeClassName = "text-micro text-ink-2",
}: {
  /** 置顶行：紫色 pin 图标（取代紫底「置顶」文字徽章）。 */
  pinned?: boolean;
  /** 待审批数（>0 渲染橙色计数徽章；列表行审批徽章单源）。 */
  pendingCount?: number;
  /** 徽章可访问文案 / tooltip（如「3 待审批」）。 */
  pendingLabel?: string;
  /** 状态圆点 class（含 dot 尺寸原语）；不传不渲染圆点。 */
  dotClassName?: string;
  /** relativeTime 文案；空串不渲染时间槽。 */
  time?: string;
  className?: string;
  timeClassName?: string;
}) {
  return (
    <span className={cn("flex shrink-0 items-center gap-1.5", className)}>
      {pendingCount > 0 ? (
        <span className="cnt row" title={pendingLabel}>
          <span aria-hidden="true">{pendingCount}</span>
          {pendingLabel ? <span className="sr-only">{pendingLabel}</span> : null}
        </span>
      ) : null}
      {pinned ? <ShellIcon className="size-3 text-pin" name="pin" /> : null}
      {dotClassName ? <span aria-hidden="true" className={dotClassName} /> : null}
      {time ? <span className={timeClassName}>{time}</span> : null}
    </span>
  );
}

/**
 * iOS toggle 开关形态（apple-design 控件度量批，2026-12-02）：按 UISwitch 实测档校准——
 * 轨 51×31 r15.5、knob 27、内缩 2（p-0.5）、行程 20（51 − 27 − 2×2）。on = `--c-success` 绿轨
 * （tone="primary" 时 `--c-primary`，MCP 停用开关）、off = `--bg-elevated3` 灰轨、knob 恒白
 * （`--on-accent`）。glisse `Switch` 是 62×26 扁轨（可见轨 53×21，长宽比 2.52 vs Apple 1.65，
 * 行程是源码常量），CSS 主题化到不了 51×31——刻意保留自绘（redesign-v2 §6.24）。
 * 同一 helper 收口防「双标」漂移（v1.6 design review）；调用方 button（role="switch"）包 track，
 * knob 位移已并入 knob helper（translate 20 / 0），调用方不再手写位移串。
 */
export function toggleSwitchTrackClasses(
  on: boolean,
  tone: "success" | "primary" = "success",
): string {
  // pill = rounded-full(9999px 渲染 clamp 到 15.5 = h/2,视觉等价;半径档收敛后不走
  // rounded-[15.5px] 散写)。行程 = 51 − knob27 − 2×inset2 = 20。
  return `relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-0.5 transition ${
    on ? (tone === "primary" ? "bg-primary" : "bg-success") : "bg-elevated3"
  }`;
}

export function toggleSwitchKnobClasses(on: boolean): string {
  return `inline-block size-[27px] transform rounded-full bg-on-accent shadow transition ${
    on ? "translate-x-[20px]" : "translate-x-0"
  }`;
}

type ActionButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: ShellTone;
  /** 行内紧凑场景（总览 / 列表 header 行内按钮）：不放大移动端触摸目标，见 actionButtonClasses compact。 */
  compact?: boolean;
};

type ActionButtonClassOptions = {
  className?: string;
  /** 行内紧凑场景（总览顶部 header 的新建按钮）：不放大移动端触摸目标，恒定 px-3 py-1.5
   * text-caption，与 header 行高（py-1.5）一致不撑爆。默认 false（dialog/表单按钮移动端撑到
   * min-h-11 触摸友好）。 */
  compact?: boolean;
  tone?: ShellTone;
};

export function actionButtonClasses({
  className = "",
  compact = false,
  tone = "default",
}: ActionButtonClassOptions = {}) {
  // 桌面紧凑（px-3 py-1.5 text-caption）；默认移动端撑到触摸最小目标 min-h-11（44px）+ px-4 +
  // text-sm——dialog/表单按钮（确认/取消/保存）移动端放大是可用性改善。compact=true 用于
  // 总览 header 行内按钮（新建项目/新建实例），不放大以与 header 行高一致。
  const mobile = compact ? "" : "max-sm:min-h-11 max-sm:px-4 max-sm:text-sm";
  // 经 cn/twMerge 合并：base（h-auto/rounded-xl/px-3 py-1.5 等）与 className 同 property 的 utility
  // 按 Tailwind v4 生成顺序定胜负，纯拼接会让 base 覆盖 className（hidden 被 inline-flex 覆盖 → 移动
  // header 按钮不隐藏；size-14 被 h-auto 覆盖 → FAB 变 56×44 矩形）。twMerge 让后传 className 正确
  // override（FAB size-14/rounded-full、全局总览/pages header hidden lg:inline-flex 均依赖）。
  return cn(
    // transition 同 ui/button.tsx 批E 收窄(scale 而非 transform——Tailwind v4 的
    // scale-* 是独立属性,transform 过渡对它零作用;裸 transition 的 23 属性表会经
    // twMerge 后传覆盖 cva base 的同款 arbitrary——两处必须同步,否则收窄失效)。
    // press 同款 scale 反馈 + aria-haspopup 豁免(弹层 trigger 锚点稳定,design
    // review P2:全站按压力度语言统一,此前 ActionButton 只有底色反馈)。
    `inline-flex h-auto cursor-pointer items-center justify-center rounded-xl border px-3 py-1.5 text-caption font-bold transition-[scale,background-color,box-shadow] active:bg-on-surface/10 active:not-aria-[haspopup]:scale-[0.97] ${mobile} ${buttonToneClasses[tone]}`,
    className,
  );
}

type ResizeGutterProps = {
  edge: "left" | "right";
  onResize: (deltaRem: number) => void;
};

/**
 * 通用 resize 分隔条 primitive（贴容器某侧边缘，全高 absolute）。pointer-event 拖拽：
 * 增量式（每次 move 算 deltaX / rootFontSize → deltaRem → onResize），上层 clamp 到 MIN/MAX。
 * setPointerCapture 锁定指针，拖拽时即使滑出容器仍持续。edge="right" 贴右边缘（向右拖
 * deltaRem 正 = 增宽左侧容器）；edge="left" 贴左边缘（向左拖增宽，翻转 deltaRem）。与
 * workbench-shell `ColumnResizeGutter` 同源 pointer 逻辑，edge 语义面向容器内侧边缘。
 */
export function ResizeGutter({ edge, onResize }: ResizeGutterProps) {
  const dragRef = useRef<{ lastX: number; rootFont: number } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    dragRef.current = { lastX: event.clientX, rootFont };
    void event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = event.clientX - drag.lastX;
    drag.lastX = event.clientX;
    const deltaRem = delta / drag.rootFont;
    onResize(edge === "right" ? deltaRem : -deltaRem);
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    void event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <div
      aria-hidden
      className={`absolute bottom-0 top-0 z-20 w-1 cursor-split-col bg-transparent transition-colors hover:bg-primary/30 ${
        edge === "right" ? "right-0" : "left-0"
      }`}
      onPointerCancel={endDrag}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
    />
  );
}

export function ActionButton({
  children,
  className = "",
  compact = false,
  tone = "default",
  type = "button",
  ...props
}: ActionButtonProps) {
  return (
    <Button
      {...props}
      className={actionButtonClasses({
        compact,
        tone,
        className: `disabled:cursor-not-allowed disabled:opacity-50 ${className}`,
      })}
      size="sm"
      type={type}
      variant="ghost"
    >
      {children}
    </Button>
  );
}

type ShellInputProps = ComponentProps<typeof Input>;

export function ShellInput({ className = "", ...props }: ShellInputProps) {
  return (
    <Input
      {...props}
      className={`h-auto rounded-input border-neutral-line bg-surface-inset px-4 py-3 text-sm text-on-surface placeholder:text-on-surface-muted/60 focus-visible:border-primary focus-visible:ring-primary/30 ${className}`}
    />
  );
}

type SegmentedControlOption<T extends string> = {
  value: T;
  label: string;
  disabled?: boolean;
};

type SegmentedControlProps<T extends string> = {
  ariaLabel: string;
  value: T;
  onChange: (value: T) => void;
  options: SegmentedControlOption<T>[];
};

/**
 * Apple 风格内联分段选择器（DESIGN.md `segmented-control`）：2~N 个互斥选项的表单控件，
 * 平铺全可见（区别于折叠下拉的 `OptionMenu`）。容器复用 `capsule-actions` 同款 token
 *（`rounded-input border border-neutral-line/60 bg-surface-inset/60 p-0.5` + `role="group"`）；
 * item 是原生 `<button>`（**非 Radix Trigger asChild**——避开嵌套 modal 内 trigger 失效，
 * 见 frontend-notes §5），`min-h-11 flex-1` 触摸友好，active `bg-primary/15 text-primary` + `aria-pressed`。
 */
export function SegmentedControl<T extends string>({
  ariaLabel,
  value,
  onChange,
  options,
}: SegmentedControlProps<T>) {
  return (
    <div
      aria-label={ariaLabel}
      className="inline-flex w-full items-center gap-0.5 rounded-input border border-neutral-line/60 bg-surface-inset/60 p-0.5"
      role="group"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            aria-pressed={active}
            className={`inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md px-3 text-sm font-semibold transition ${
              active
                ? "bg-primary/15 text-primary"
                : "text-on-surface-muted hover:bg-on-surface/5 hover:text-on-surface-soft active:bg-on-surface/10"
            }`}
            disabled={option.disabled}
            key={option.value}
            onClick={() => onChange(option.value)}
            type="button"
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

type ModeTabGroupProps<T extends string> = {
  ariaLabel: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
};

/**
 * 一级会话页模式切换 tab（DESIGN.md `mode-tab / mode-tab-active`，设计 workbench-views §3.1）：
 * Agent/Chat 互斥分段，整页主体互换（区别于 `SegmentedControl` 表单控件）。默认态透明 +
 * on-surface-muted（融入 tab 条底色）；active 态 `surface-raised` 实色凸起 + on-surface 升档
 *（对齐 surface-raised 凸起语义）——刻意不用 primary tint（那是中栏二级 tab 的语言，模式是
 * 更高一层语义，视觉权重用实色凸起区分）。hover `bg-on-surface/5` 同 nav-item。
 */
export function ModeTabGroup<T extends string>({
  ariaLabel,
  value,
  onChange,
  options,
}: ModeTabGroupProps<T>) {
  return (
    <div aria-label={ariaLabel} className="inline-flex items-center gap-0.5" role="group">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            aria-pressed={active}
            className={`inline-flex cursor-pointer items-center justify-center rounded-md px-3 py-1.5 text-sm font-semibold transition ${
              active
                ? "bg-surface-raised text-on-surface"
                : "text-on-surface-muted hover:bg-on-surface/5 hover:text-on-surface-soft active:bg-on-surface/10"
            }`}
            key={option.value}
            onClick={() => onChange(option.value)}
            type="button"
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 列表行尾 chevron（`.ar` 内 14×14，SF Symbols chevron.right 范式）。原在 file-tree-rows，
 * 2026-12-05 列表单源上移到本模块（shell → files 单向依赖，叶模块反向 re-export）。
 */
export function RowChevron() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 16 16">
      <path
        d="M6 3.5 10.5 8 6 12.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

/** 单选行勾选标（设置「外观 / 语言」与 Git 分支列表同源）。裸 svg：`.setrow .ar svg`
 *  的 14px 定尺寸规则只对无 class 的 svg 生效（ShellIcon 的 utilities 层 .size-full 会
 *  压过 components 层定尺寸）；✓ 用 accent 色 = Apple 取值行惯例。 */
export function RowCheck() {
  return (
    // 显式 width/height：WebKit 在 flex 收缩下会把无尺寸 svg 压到 0×0（frontend-notes §15⑤）。
    <svg aria-hidden="true" fill="none" height="14" viewBox="0 0 16 16" width="14">
      <path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

/** 面密度档：page（一级页 / 手机全屏面，默认）/ panel（桌面侧栏 / 面板）/ compact（检视器）。 */
export type ListDensity = "page" | "panel" | "compact";

type ListGroupProps = {
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  /** plain = 无卡片外壳（文件 / Git / Wiki / 会话 / 历史）；grouped = 设置 / 插件卡片。 */
  variant?: "plain" | "grouped";
  /** 列表容器声明面档；page 是默认（不落属性），compact 也可由检视器祖先提供。 */
  density?: ListDensity;
};

/**
 * ListGroup 容器 className（全站唯一列表实现，2026-12-05）。
 *
 * CSS 单源 = `v2-primitives.css` 的 `.sgroup`（grouped 卡片）/ `.sgroup.plain`（无卡）+
 * `.setrow` 行 + `::before` inset 分隔线。两种外壳：
 * ① **plain**（Files / Git / Wiki / 会话 / 历史）= 无外框，行通铺容器宽，横向内距只由
 * `--row-inset`（面档）承担——容器不得再加水平 padding；
 * ② **grouped**（Settings / 插件，Apple Settings 范式）= 圆角卡 + 行出血。
 *
 * 分隔线由 CSS 相邻选择器生成；行若被拖拽宿主（`.setrow-host`）包裹，已由 CSS 补齐四种组合。
 */
export function listGroupClasses(
  options: string | { variant?: "plain" | "grouped"; className?: string } = {},
): string {
  const opts = typeof options === "string" ? { className: options } : options;
  const variant = opts.variant ?? "plain";
  return cn("sgroup", variant === "plain" && "plain", opts.className);
}

export function ListGroup({
  ariaLabel,
  children,
  className,
  variant = "plain",
  density,
}: ListGroupProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={listGroupClasses({ variant, className })}
      // aria-label 只对具有 role 的元素生效；无 role 的 div 上它是死属性。
      role={ariaLabel ? "group" : undefined}
      data-density={density && density !== "page" ? density : undefined}
    >
      {children}
    </div>
  );
}

type ListRowProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title" | "value"> & {
  actions?: ReactNode;
  /** 传入 = 行根渲染为 `<a target="_blank" rel="noopener noreferrer">`（外链行）。 */
  href?: string;
  /** 行首图标槽（IconTile / InstanceTile；`.sicon` 随面档缩放）。 */
  icon?: ReactNode;
  /** 兼容旧调用：任意行首节点（IconMarker 头像等），与 icon 二选一。 */
  marker?: ReactNode;
  /** 行尾 chevron（`.ar`，iOS 披露指示）。 */
  chevron?: boolean;
  /** 行尾值列（`.v`，ink-2 截断）。 */
  value?: ReactNode;
  meta?: ReactNode;
  /** 标题用等宽字体（文件名行；`.tt.mono`，字号跟 face 副行档）。 */
  mono?: boolean;
  selected?: boolean;
  subtitle?: ReactNode;
  title: ReactNode;
  /** 兼容旧调用：sm = panel 档行（36/15）；新代码改用 ListGroup density="panel"。 */
  size?: "sm";
};

/**
 * ListRow 行样式（全站唯一列表行，2026-12-05）。几何与分隔线全在 CSS 单源
 * `.setrow`（面档 = page 44 / panel 36 / compact 31；分隔线 `::before` 两端 inset）。
 * selected 走 `.sel`（fill-selected）；按压走 `.sgroup` 的背景 overlay（不缩放）。
 */
export function listRowClasses({
  selected = false,
  size,
  className,
}: { selected?: boolean; className?: string; size?: ListRowProps["size"] } = {}): string {
  return cn("setrow", size === "sm" && "panel", selected && "sel", className);
}

export function ListRow({
  actions,
  chevron,
  className,
  href,
  icon,
  marker,
  meta,
  mono,
  selected = false,
  size,
  subtitle,
  title,
  value,
  ...props
}: ListRowProps) {
  // href 在场 = 行即真链接：新标签语义交浏览器原生 target=_blank——比 JS window.open 跨引擎
  // 可靠（iOS standalone PWA 等形态会把 window.open 降级成当前窗口导航，2026-11-09 真机报障），
  // 且白得中键/Cmd 点击、右键复制链接等原生能力。行根换 <a>（链接文本 = 行内文本，无需
  // aria-label 补丁），键盘 Enter 激活走浏览器原生；div 模式（无 href）保持原 role="button" +
  // 手制 Enter/Space 全不变。双分支而非动态 tag：联合 tag 的 JSX props 校验要求两元素属性
  // 交集（anchor 特有属性过不了 div 校验），body 抽变量共享避免内容复制。
  const rowBody = (
    <>
      {icon}
      {marker ? <span className="mk">{marker}</span> : null}
      <span className="tx">
        <span
          className={cn("tt", mono && "mono")}
          data-list-row-title
          title={typeof title === "string" ? title : undefined}
        >
          {title}
        </span>
        {subtitle ? (
          <span className="st" title={typeof subtitle === "string" ? subtitle : undefined}>
            {subtitle}
          </span>
        ) : null}
      </span>
      {value ? <span className="v">{value}</span> : null}
      {meta ? <span className="mt">{meta}</span> : null}
      {chevron ? (
        <span className="ar">
          <RowChevron />
        </span>
      ) : null}
      {/* actions 容器拦截 click 冒泡：行根响应 click（导航/打开详情），行内操作按钮（卸载/
          更新/编辑）的 click 不应触发行级 onClick。此前各调用方各自手动 stopPropagation 补此
          洞，根因修复收敛到此 primitive 层，所有 ListRow 自动受益。preventDefault 针对 href
          模式（行根 = <a>）：click 的默认动作 = 激活最近祖先 <a> 触发导航，stopPropagation
          拦不住默认行为；div 模式行内按钮（type="button"）无默认动作，此调用零影响。对
          DraggableListRow 的 onSelect 激活路径无影响（onSelect 走 window pointerup +
          inClose=closest("button")，与 click 是不同事件）。 */}
      {actions ? (
        <span
          className="ac"
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
        >
          {actions}
        </span>
      ) : null}
    </>
  );
  if (href) {
    return (
      <a
        {...(props as unknown as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={listRowClasses({ selected, size, className })}
      >
        {rowBody}
      </a>
    );
  }
  return (
    <div
      {...(props as React.HTMLAttributes<HTMLDivElement>)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          (e.currentTarget as HTMLDivElement).click();
        }
      }}
      className={listRowClasses({ selected, size, className })}
    >
      {rowBody}
    </div>
  );
}

/**
 * ListRow 骨架行（mirror 真实 ListRow DOM：行根 + grow span justify-between，左 marker +
 * 文本块（title + subtitle 两行占位），右尾占位）。占位条高度对齐真实文本 lineHeight
 *（title h-6=24px、subtitle h-4=16px + mt-0.5=2px，非凭空 h-4），加 `block` 让 width 生效——
 * 旧 `w-1/2` 作用在 inline span 上 width 被忽略（CSS：width 不适用于 inline non-replaced
 * element），实测占位条 w=0 中间空白；block 后固定宽度可见。两行占位使行高 ≈ max(marker 28，
 * title24+gap2+subtitle16=42) + py-2.5(20) ≈ 62px，与带 subtitle 的真实 ListRow（历史 /
 * Files 行 63px）对齐，骨架→真实不跳。
 *
 * `marker`/`action` 按 ListRow 真实结构裁剪——骨架要与真实行**同形**，否则加载→真实跳变明显：
 * 文件树行带文件图标 marker + 右 status 小元素 → 默认（marker=true, action="square"）；
 * 无 marker 行（技能 Manage / 历史 chat 行）传 marker={false}，右尾按真实行选
 * meta（相对时间条）/ none（无尾元素）。
 * 外层 listGroupClasses()（plain divide-y）与真实 ListGroup 一致，padding 由调用方提供；
 * 放进既有分组卡时传 `embedded`，由调用方 `<ListGroup variant="grouped">` 承担卡壳
 * （否则骨架自带 plain 组，行内距与真实 grouped 行差 16px）。
 */
export function ListRowSkeleton({
  count = 4,
  marker = true,
  action = "square",
  lines = 2,
  embedded = false,
}: {
  count?: number;
  /** 左 marker 占位：ListRow 带 icon（文件树）默认 true；无 marker 行（技能 Manage）传 false。 */
  marker?: boolean;
  /** 右尾占位形状：square=小方块（status/icon，默认），meta=短文本条（相对时间/状态文字），
   *  chevron=导航箭头（提交行等可进入详情，与真实行同形），none=无。 */
  action?: "chevron" | "meta" | "none" | "square";
  /**
   * 文本条档（§6.12o 同形骨架）：2 = title+subtitle 双条（ListRow 带 subtitle 行——历史/页
   * 面行，默认）；1 = 单行紧凑条（.setrow 单行档，行高随面）。
   * marker 尺寸不再随本档手写，统一 `.sicon`（跟随所在面的 `[data-density]`，与真实行一致）。
   */
  lines?: 1 | 2;
  /** true = 不渲染外层 plain 分组容器，直接作为既有 `<ListGroup>` 的行子节点。 */
  embedded?: boolean;
}) {
  const rows = Array.from({ length: count }, (_, index) => (
    // 行自身也带 aria-hidden：embedded 模式下没有外层容器承担。
    <div aria-hidden="true" className="setrow" key={index}>
      {/* marker 用真实行同款 `.sicon`（2026-12-05 用户反馈「加载态没有完全对应上」）：
          尺寸随面档（page 29 / panel 20 / compact 17）与真实图标列逐像素一致，并命中
          `.setrow:has(> .sicon)` 的分隔线 lead——此前手写 h-7/h-5 方块比图标小 1px 且
          不触发 lead，骨架文字与分隔线起点都和真实行错位。 */}
      {marker ? <span aria-hidden="true" className="sicon skeleton-shimmer" /> : null}
      <span className="tx">
        {/* 占位条高度走 CSS 面档（`.setrow .sk-*`）：compact 18/13、panel 20/16、
            page 24/16 与真实行 line-height 对齐——同一骨架在检视器 / 侧栏 / 全屏页
            三档不再共用一套 page 高度。 */}
        {lines === 1 ? (
          <span aria-hidden="true" className="skeleton-shimmer sk-line block w-40 rounded" />
        ) : (
          <>
            <span aria-hidden="true" className="skeleton-shimmer sk-title block w-32 rounded" />
            <span
              aria-hidden="true"
              className="skeleton-shimmer sk-sub mt-0.5 block w-24 rounded"
            />
          </>
        )}
      </span>
      {action === "square" ? (
        <span aria-hidden="true" className="skeleton-shimmer h-6 w-6 shrink-0 rounded-md" />
      ) : action === "meta" ? (
        <span aria-hidden="true" className="skeleton-shimmer h-3 w-10 shrink-0 rounded" />
      ) : action === "chevron" ? (
        <span aria-hidden="true" className="ar">
          <RowChevron />
        </span>
      ) : null}
    </div>
  ));
  if (embedded) {
    // 直接用 Fragment：必须成为 `<ListGroup>` 的直接子行，首/末行圆角与分隔线选择器
    //（`.sgroup > .setrow:first-child`）才命中；不能再包一层 div。
    return <>{rows}</>;
  }
  return (
    <div aria-hidden="true" className={listGroupClasses()}>
      {rows}
    </div>
  );
}

/**
 * 段级加载指示单源（§6.12o 加载态分层标准「详情/预览类单内容块」）：ping 双层圆（animate-ping
 * 外圈 opacity-60 + 实心内圆，bg-primary）+ 12px/600 on-surface-muted 文案，居中竖排。收敛自
 * git-diff-viewer / file-browser ×2 / SkillTabPreview 的同构散写与移动 L3 的纯文案行。
 * 对齐差异由调用方 className 透传（cn 合并防覆盖失效，frontend-notes §11）；终端 scrim 的大圆
 * spinner（TerminalStatusSpinner 双档 + primary 文案）非同构形态，保留终端域私有不强行归一。
 * role="status"：动态出现的加载文案读屏播报（与 mobile-sheets 骨架外壳同约定）。
 */
export function LoadingBlock({ label, className }: { label: string; className?: string }) {
  return (
    <div role="status" className={cn("flex flex-col items-center justify-center gap-3", className)}>
      <span aria-hidden="true" className="relative flex h-3 w-3">
        <span
          aria-hidden="true"
          className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60"
        />
        <span aria-hidden="true" className="relative inline-flex h-3 w-3 rounded-full bg-primary" />
      </span>
      <span className="text-caption font-semibold text-on-surface-muted">{label}</span>
    </div>
  );
}

/**
 * 聊天会话首载骨架（mirror 真实气泡行，ClaudeSessionDetailRoute 形状标杆收敛到本单源）：
 * 每行镜像真实气泡（user 短 1-2 行 / assistant 长 3-4 行），行宽不一让气泡宽度由内容决定
 *（flex item），与真实「宽度由文字长度决定」行为一致。alpha 对齐真实气泡底（user-deep/60、
 * surface-raised/70），内部行 skeleton-shimmer 扫光（气泡只留底色）。
 * aria-hidden：纯装饰占位，读屏不播报（加载完成语义由真实内容出现承载）。
 */
export function ChatSkeleton() {
  const rows = [
    { align: "end", bg: "bg-user-deep/60", corner: "rounded-br-md", lines: ["w-28", "w-20"] },
    {
      align: "start",
      bg: "bg-surface-raised/70",
      corner: "rounded-bl-md",
      lines: ["w-40", "w-32", "w-36"],
    },
    { align: "end", bg: "bg-user-deep/60", corner: "rounded-br-md", lines: ["w-24"] },
    {
      align: "start",
      bg: "bg-surface-raised/70",
      corner: "rounded-bl-md",
      lines: ["w-44", "w-40", "w-36", "w-28"],
    },
  ];
  return (
    <div className="px-3 sm:px-5" aria-hidden="true">
      {rows.map((row, i) => (
        <div
          key={i}
          className={`flex py-1.5 ${row.align === "end" ? "justify-end" : "justify-start"}`}
        >
          <div className={`max-w-[90%] self-start rounded-2xl ${row.corner} ${row.bg} px-4 py-2.5`}>
            {row.lines.map((w, j) => (
              <div
                className={`skeleton-shimmer h-2.5 rounded ${w}${j > 0 ? " mt-1.5" : ""}`}
                key={j}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/*
 * 【已退役 2026-12-01】移动顶部导航统一换代：`MobilePageHeader` / `LargeTitleRow` 由
 * `mobile-nav-bar.tsx` 的 `MobileNavBar` / `LargeTitleHeading`（iOS 26 文字返回 + 玻璃
 * 动作组 + 大标题收缩，design_spec §7.6）取代，组件实现已删（消费点全量迁移，rg 核对
 * 零残留）。保留此占位注释防复活；旧实现见 git history。
 */

/**
 * 会话 marker（v1.5 批 7 spec §6.2 曾统一为类型标识 sparkles/terminal——2026-11-02 用户
 * 拍板推翻去品牌化决策：agent 会话行标品牌化，provider 缺省时退 sparkles 类型标（无
 * provider 数据的兜底路径，如刷新冷启动的 nameMemo）。terminal 恒 terminal。size 三档：
 * `"xs"`（h-4 w-4=16px 裸 icon，无 IconMarker 方框——workbench group tab 用，与 tab label
 * 14px 同高比例 1:1）；`"sm"`（h-7 w-7=28px 带方框，默认）；`"lg"`（h-9 w-9=36px 头像式
 * 独立左列，icon h-4 w-4，card 用）。品牌形态容器 tone 降中性 default（彩色 logo 不与
 * accent 底撞色）。
 */
export function sessionMarker(
  type: "agent" | "terminal",
  size: "xs" | "sm" | "lg" = "sm",
  provider?: AgentProvider,
): ReactNode {
  const isBrand = type === "agent" && !!provider;
  if (size === "xs") {
    if (isBrand) {
      // 品牌裸标：彩色 logo 直接放（无容器无 tone），16px 下形状自明。
      return <ProviderIcon className="h-4 w-4 shrink-0" provider={provider} />;
    }
    // 裸 icon：tone 用文字色，无 IconMarker 方框（tab 场景与 label 同高，视觉平衡）。
    const iconName = type === "terminal" ? "terminal" : "sparkles";
    const toneText = type === "terminal" ? "text-on-surface-muted" : "text-primary";
    return (
      <span aria-hidden="true" className={`inline-flex shrink-0 items-center ${toneText}`}>
        <ShellIcon className="h-4 w-4" name={iconName} />
      </span>
    );
  }
  const iconClass = size === "lg" ? "h-4 w-4" : "h-3.5 w-3.5";
  return (
    <IconMarker size={size} tone={isBrand ? "default" : type === "terminal" ? "muted" : "accent"}>
      {isBrand ? (
        <ProviderIcon className={iconClass} provider={provider} />
      ) : (
        <ShellIcon className={iconClass} name={type === "terminal" ? "terminal" : "sparkles"} />
      )}
    </IconMarker>
  );
}
