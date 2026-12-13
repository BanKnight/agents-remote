import { PHOSPHOR_ICONS, type PhosphorIconName } from "@/assets/icons";
import { PHOSPHOR_CONTROL_STROKE_WIDTH } from "@/components/shell/icons";

export type { PhosphorIconName };

/**
 * Phosphor 图标 React 消费单源（v1.5 spec §7.4）：256 网格填充路径，fill=currentColor
 * 跟随文字色（regular / fill 双字重均如此）。body 来自 scripts/build-icons.mjs 生成物
 * （受控静态字符串，非用户输入），React 控制外层 svg 属性。尺寸由消费方 CSS 或 className
 * utility 定。
 *
 * 控件位默认 regular；身份位（导航 / tab / 行首）用 `name="<x>-fill"`。
 * regular 字形与 ShellIcon 同口径加圆头描边校准笔画（见 `PHOSPHOR_CONTROL_STROKE_WIDTH`）；
 * fill 字形是实心面，不加。
 */
export function PhosphorIcon({ className, name }: { className?: string; name: PhosphorIconName }) {
  const icon = PHOSPHOR_ICONS[name];
  const isFill = name.endsWith("-fill");
  return (
    <svg
      aria-hidden="true"
      className={className}
      dangerouslySetInnerHTML={{ __html: icon.body }}
      fill="currentColor"
      stroke={isFill ? undefined : "currentColor"}
      strokeLinecap={isFill ? undefined : "round"}
      strokeLinejoin={isFill ? undefined : "round"}
      strokeWidth={isFill ? undefined : PHOSPHOR_CONTROL_STROKE_WIDTH}
      viewBox={icon.viewBox}
    />
  );
}
