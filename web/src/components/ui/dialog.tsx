import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

/**
 * Dialog 原语（shadcn 风格封装，对齐 `dropdown-menu.tsx` 样板）。
 *
 * `modal` 默认 true（Radix 默认）→ `DialogContentModal` 自动启用三层 dismissable 机制
 *（react-dialog L199/L204/L281）：`disableOutsidePointerEvents: open`（body pointer-lock）+
 * `onPointerDownOutside`（pointerdown 阶段判定 outside，早于 click）+ `deferPointerDownOutside`
 *（推迟 dismiss 让事件走完）。三者合一覆盖 scrim-only overlay 的 ghost-click 缺口——
 * 手写 scrim 用 `onClick` 在 click 阶段关闭，同一次 touch 手势的剩余合成 click 会落到刚暴露
 * 的下层元素；Radix 在 pointerdown 阶段判定 + defer 关闭，机制级杜绝穿透。
 *
 * 形态（居中 modal / 底部 sheet / 全屏）靠调用方 `className` 覆盖，封装不硬编码 variant——
 * 仅提供 Portal + Overlay（scrim）+ Content 基础动画骨架 + Radix 内置 focus trap / Esc / dismiss。
 */
function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogTitle({ ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" {...props} />;
}

function DialogDescription({ ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="dialog-description" {...props} />;
}

function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="dialog-overlay"
        className={cn(
          // scrim 走语义 token（浅 40%/深 45%，原型 .dim 无 blur——§6.12n P3-7 与 MobileSheet 统一）。
          "fixed inset-0 z-50 bg-scrim",
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0",
        )}
      />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          // shadcn 居中卡片模型：Content 即卡片本身（非全屏容器），自带宽度约束
          // w-full max-w-[calc(100%-2rem)] sm:max-w-lg（移动端留 1rem 缝、桌面 512px）。
          // 点卡片外（Overlay 全屏 scrim 区）= outside → Radix onPointerDownOutside dismiss。
          // 非居中形态必须中和默认 top/left/translate 并解除 max-w：
          //   底部 sheet 已统一走 MobileSheet 组件（§6.12n）；drawer/reader 两类仍走此封装：
          //   左侧 drawer = `inset-y-0 left-0 translate-x-0 translate-y-0 max-w-none`（右缘 16px 圆角）；
          //   全屏 reader = `inset-0 translate-x-0 translate-y-0 max-w-none`（无 outside 区，靠 ✕/Esc 关）。
          "pointer-events-auto fixed left-1/2 top-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 outline-none sm:max-w-lg",
          // enter = spring materialize（skill §12：blur 半径与 scale 一起动，表面
          // 读作「实体材料抵达」而非纯淡入）；exit 保持快速淡出（iOS 惯例：离开快）。
          // blur 4px 而非 8px（perf review P1）：filter:blur 非 compositor-only，
          // 每帧全对话框重栅格化，DialogContent 可到全屏 reader——8px 的 paint 代价
          // 在 iOS WebKit 上最高；4px 保留 materialize 观感、栅格化成本减半。
          // timing/duration 走 [--tw-ease:…]/[--tw-animation-duration:…] 变量注入——
          // tw-animate 的 animate-in shorthand 本身引用这两个变量，自定义属性不参与
          // shorthand 的长属性重置，必生效（直接写 animation-timing-function 会被
          // shorthand 按源序重置回 ease）。spring 采样见 index.css --spring-standard。
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-[0.96] data-[state=open]:blur-in-[4px] data-[state=open]:[--tw-ease:var(--spring-standard)] data-[state=open]:[--tw-animation-duration:var(--spring-standard-duration)] data-[state=closed]:[--tw-animation-duration:var(--duration-exit)]",
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/**
 * 移动底部 sheet 形态统一走 `MobileSheet` 组件（§6.12n 单源收敛，原 mobileSheetClasses
 * 串已删）。此处保留注释锚点：底部 sheet = `MobileSheet`（2026-12-08 起由其内部 glisse
 * `Sheet` 渲染 `dialog.lg-sheet` + `.lg-sheet-panel`）。
 */
export { Dialog, DialogTrigger, DialogClose, DialogTitle, DialogDescription, DialogContent };
