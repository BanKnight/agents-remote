import type { ShellIconName } from "../shell/icons";
import { type AppIconColor, IconTile } from "../shell/icons/icon-tile";

/**
 * 插件域行图标方块（design_spec §7.10）：共享 IconTile + 类型 → 图标/取色单源映射
 * （同一语义跨页同图标同色）：技能紫 sparkle / MCP 蓝 plugs / 市场绿 storefront /
 * 来源青 link / 更新橙 arrow-clockwise。
 */
export type PluginTileKind = "skill" | "mcp" | "market" | "source" | "update";

const KIND: Record<PluginTileKind, { color: AppIconColor; icon: ShellIconName }> = {
  skill: { color: "purple", icon: "sparkle" },
  mcp: { color: "blue", icon: "plugs" },
  market: { color: "green", icon: "storefront" },
  source: { color: "teal", icon: "link" },
  update: { color: "orange", icon: "arrow-clockwise" },
};

export function PluginTile({ kind }: { kind: PluginTileKind }) {
  const entry = KIND[kind];
  return <IconTile color={entry.color} icon={entry.icon} />;
}
