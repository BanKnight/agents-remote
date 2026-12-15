import type { ButtonHTMLAttributes, ReactElement } from "react";

import { useT } from "../../i18n";
import { GlisseMenuCard, type GlisseMenuEntry } from "./glisse-menu";

export type OptionMenuAccent = "user" | "permission" | "assistant";

/**
 * 一条选择器项。卡片与动作菜单同一材质/动画；与 `ActionMenuItem` 的差别：选择器带
 * 「当前选中态」（`isActive` → 前导 ✓ + 角色色文字；点当前项等同关闭）。
 */
export type OptionMenuItem = {
  label: string;
  /** 标题下的副标题（muted 小字），如 model alias 对应的具体 ID。可选。 */
  description?: string;
  isActive?: boolean;
  onSelect: () => void;
};

type OptionMenuProps = {
  items: OptionMenuItem[];
  /**
   * 触发按钮（单个 `<button>` 元素）。`aria-haspopup` / `aria-expanded` / `data-state`
   * 由原语注入，不覆盖调用方原有 className / disabled。
   */
  trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  /** 选中态角色色（claude 角色色刻意保留）：user / permission / assistant，默认 user。 */
  accent?: OptionMenuAccent;
  /** 卡片种子角（触发按钮上方展开），默认 start。 */
  align?: "start" | "center" | "end";
};

/** active 项的角色色文字（勾选 icon 与 label 同色；背景仍由卡片玻璃承担）。 */
export function optionActiveTextClasses(accent: OptionMenuAccent = "user"): string {
  if (accent === "permission") return "text-permission";
  if (accent === "assistant") return "text-assistant";
  return "text-user";
}

// active 项勾选 icon（复用 selector 桌面 active checkmark path）。svg 必须显式定尺寸
// （frontend-notes §15⑤）：裸 svg 会被 WebKit flex 收缩成 0×0，✓ 隐形；与占位行
// size-[17px] 同档对齐（design-reviewer P1-1，2026-12-15）。
const CheckIcon = (
  <svg className="size-[17px]" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3 8l3.5 3.5L13 5"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * 选择器菜单原语（03a composer 配置 / 模型 / 权限等）。基座 = glisse 菜单卡片
 *（2026-12-14 起与 `ActionMenu` 同一原语）：两端同形，点触发图标原位长出卡片，
 * 不再有移动端底部 sheet。active 项 = 前导 ✓（角色色）+ 角色色文字，**不再 disabled**
 *（glisse disabled = opacity .38 会把选中态压暗），点 active 项等同关闭菜单。
 */
export function OptionMenu({ items, trigger, accent = "user", align = "start" }: OptionMenuProps) {
  const { t } = useT();
  const activeText = optionActiveTextClasses(accent);
  const entries: GlisseMenuEntry[] = items.map((item) => ({
    // 每行都给 icon 通道（未选中 = 等宽占位），保证 label 跨行左对齐。
    icon: item.isActive ? (
      <span className={activeText}>{CheckIcon}</span>
    ) : (
      <span className="size-[17px]" />
    ),
    label: (
      <span className="flex min-w-0 flex-col">
        <span className={item.isActive ? activeText : undefined}>{item.label}</span>
        {item.description ? (
          <span className="text-caption font-normal text-on-surface-muted">{item.description}</span>
        ) : null}
      </span>
    ),
    onSelect: () => {
      if (item.isActive) return;
      item.onSelect();
    },
  }));
  return (
    <GlisseMenuCard align={align} items={entries} label={t("a11y.selectMenu")} trigger={trigger} />
  );
}
