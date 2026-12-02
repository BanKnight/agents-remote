import type { CSSProperties } from "react";

import { SegmentedControl, type SegmentedControlItem } from "glisse";

import { useT } from "../../i18n";

/**
 * md/html 预览「渲染/源码」分段 toggle(03q3:13-15,51 `.mseg` 原型单源;2026-10-01
 * reviewer 补审抽取)。2026-12-02 控件度量批换 glisse `SegmentedControl`(iOS 26 分段:
 * 胶囊轨 + 内缩 2 thumb + lens 动效):标准档 `size="md"`(32,Apple 分段默认高)、
 * `.fmeta` 紧凑档 `size="sm"`(28,HIG 控件最小档)——旧自绘 24 / `.segc.mini` 26 均低于
 * 28×28 最小命中,退役。段宽按标签收窄(`--lg-tab-width`,glisse 默认 84 太宽),渲染段
 * 在前(原型 :51)。glisse 语义 = role=radiogroup(段 radio),受控 `value`/`onValueChange`。
 * 满宽等分分段与段内子按钮(▾)glisse 不支持,仍走 `.segc` 自绘(spec §7.7 例外清单)。
 */
export function RenderModeToggle({
  mode,
  onChange,
  className,
  mini,
}: {
  mode: "source" | "render";
  onChange: (mode: "source" | "render") => void;
  /** 调用方语境定位(桌面 grid 居中 / 移动 ml-auto)。 */
  className?: string;
  /** `.fmeta` 右端内嵌变体(紧凑 28 档;桌面独立形态 32 档)。 */
  mini?: boolean;
}) {
  const { t } = useT();
  const items: SegmentedControlItem[] = [
    { label: t("files.renderMode"), value: "render" },
    { label: t("files.sourceMode"), value: "source" },
  ];
  // 段宽按 13px 两字标签收窄(渲染|源码 ≈ 26px 文本 + 内距)。命中区:段宽 52/56 ≥ 44;
  // 高 28/32 < 44,触屏下由 index.css unlayered 的伪元素 ±6px 纵向扩热补足(§7 点击区口径)。
  const tabWidth = mini ? "52px" : "56px";
  return (
    <SegmentedControl
      aria-label={t("files.renderModeAria")}
      className={className}
      items={items}
      size={mini ? "sm" : "md"}
      style={{ "--lg-tab-width": tabWidth } as CSSProperties}
      value={mode}
      onValueChange={(v) => onChange(v as "source" | "render")}
    />
  );
}
