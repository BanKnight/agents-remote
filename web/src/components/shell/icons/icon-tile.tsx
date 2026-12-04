import type { AgentProvider } from "@agents-remote/shared";
import { cn } from "../../../lib/utils";
import { ShellIcon, type ShellIconName } from "./index";
import { ProviderIcon } from "./provider-icon";

/** tokens.json color.appIcon（Apple System Colors，双主题由 --appicon-* 变量承担）。 */
export type AppIconColor =
  | "blue"
  | "green"
  | "indigo"
  | "orange"
  | "pink"
  | "purple"
  | "red"
  | "teal"
  | "gray"
  | "yellow";

/** 面密度档（tokens.json size）：图标方块尺寸跟面走，规格（配色 / 白字 / 圆角比例）全站一套。 */
export type IconTileDensity = "page" | "panel" | "compact";

type BaseProps = {
  /** 默认 page 29（设置行范式）；panel 20 / compact 17（尺寸见 v2-primitives .sicon）。 */
  density?: IconTileDensity;
  className?: string;
};

/**
 * 行图标方块（design_spec §7.10 / Apple 设置行范式）：彩色圆角方块 + 白色 fill 字形 /
 * provider 白底品牌件。视觉单源在 v2-primitives.css 的 `.sicon`（规格一套、尺寸按面分档），
 * 此处只给底色与字形。图标只表达「这一行属于哪类 / 是哪个 provider」，不携带状态
 * （状态在 dot / trail）。
 */
export function IconTile(
  props: BaseProps & ({ provider: AgentProvider } | { icon: ShellIconName; color: AppIconColor }),
) {
  const { density, className } = props;
  const brand = "provider" in props;
  return (
    <span
      className={cn("sicon", brand && "app", className)}
      // page 是 .sicon 默认档；不落属性，让 [data-density="page"] 等祖先语境能覆写
      // （文件树一份 DOM 三档自适应）。
      data-density={density && density !== "page" ? density : undefined}
      style={brand ? undefined : { background: `var(--appicon-${props.color})` }}
    >
      {brand ? (
        <ProviderIcon className="tile-glyph-brand" provider={props.provider} />
      ) : (
        <ShellIcon className="tile-glyph" name={props.icon} weight="fill" />
      )}
    </span>
  );
}

/**
 * 会话行图标 = 会话类型 → 图标/底色的唯一映射（provider → 品牌件；terminal → gray +
 * terminal；无品牌件的 agent → purple + sparkles）。工作台侧栏 / 全部会话列表 / 移动项目页
 * 同源消费，禁止各自再写一份。
 */
export function InstanceTile(
  props: BaseProps & { type: "agent" | "terminal"; provider?: AgentProvider },
) {
  const { density, className, type, provider } = props;
  if (type === "agent" && provider) {
    return <IconTile className={className} density={density} provider={provider} />;
  }
  return (
    <IconTile
      className={className}
      color={type === "terminal" ? "gray" : "purple"}
      density={density}
      icon={type === "terminal" ? "terminal" : "sparkles"}
    />
  );
}
