import { ShellIcon, type ShellIconName } from "../shell/icons";

/**
 * 插件域行图标方块（design_spec §7.10）：29px 彩色圆角方块 + 白色 fill 字形。
 * 类型 → 图标 / 取色单源（同一语义跨页同图标同色）：
 * 技能紫 sparkle / MCP 蓝 plugs / 市场绿 storefront / 来源青 link / 更新橙 arrow-clockwise。
 */
export type PluginTileKind = "skill" | "mcp" | "market" | "source" | "update";

const KIND: Record<PluginTileKind, { color: string; icon: ShellIconName }> = {
  skill: { color: "purple", icon: "sparkle" },
  mcp: { color: "blue", icon: "plugs" },
  market: { color: "green", icon: "storefront" },
  source: { color: "teal", icon: "link" },
  update: { color: "orange", icon: "arrow-clockwise" },
};

export function PluginTile({ kind }: { kind: PluginTileKind }) {
  const entry = KIND[kind];
  return (
    <span className="sicon" style={{ background: `var(--appicon-${entry.color})` }}>
      <ShellIcon className="size-[17px]" name={entry.icon} weight="fill" />
    </span>
  );
}
