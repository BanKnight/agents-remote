import { cn } from "../../lib/utils";

/**
 * 渐进模糊玻璃材质（design_spec §7.6；frontend-notes §39）：4 层 backdrop-filter blur
 * 叠放，各层遮罩结束位置递减——顶部叠加的模糊最强、下缘完全清晰。内容从材质背后穿过时
 * 越靠近顶部越模糊，过渡自然（用户 2026-12-10 反馈①；单层 blur + 硬边/渐隐带均被否）。
 *
 * 移动顶部导航行与桌面工作台 tab 栏共用同一组件（反馈②「顶栏应该和 1 是同一个组件」）。
 * 消费方：
 * - 自行定位（`absolute inset-0` 等），本组件只铺满父级；
 * - 用 `--glass-edge-wash` 指定玻璃底色（默认 glisse --lg-glass）；
 * - 容器上的 opacity 过渡即整体浮现/隐去（同 MobileNavBar materialVisible）。
 * 配方本体在 v2-primitives.css `.glass-edge`（逐值对齐 glisse ScrollEdges backdrop 分支）。
 */
export function GlassEdgeMaterial({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("glass-edge", className)}>
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}
