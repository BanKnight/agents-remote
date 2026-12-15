import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAtom } from "jotai";
import { atom } from "jotai";
import type {
  InstalledSkill,
  McpMarketEntry,
  McpServerEntry,
  SkillMarketEntry,
} from "@agents-remote/shared";

import { useT } from "../../i18n";
import { workbenchLastProjectAtom } from "../../routes/workbench-model";
import {
  DEFAULT_SKILL_AGENT,
  isMarketEntryInstalled,
  mcpMarketSource,
} from "../../routes/plugins-shared";
import { useIsMobile } from "../../lib/use-is-mobile";
import {
  useMcpMarketSearch,
  useMcpServers,
  useRemoveMcpServer,
  useSetMcpDisabled,
} from "../../hooks/mcp";
import {
  useCheckSkillUpdates,
  useInstalledSkills,
  useSetSkillDisabled,
  useSkillSearch,
  useUninstallSkill,
} from "../../hooks/skills";
import { AppSearchField } from "../shell/app-search-field";
import { ShellIcon } from "../shell/icons";
import { CollapsibleSearchRow } from "../shell/collapsible-search";
import { PhosphorIcon } from "../shell/phosphor-icon";
import {
  LargeTitleHeading,
  MobileNavBar,
  MobileNavScrollArea,
  useHeaderCollapse,
} from "../shell/mobile-nav-bar";
import { useCreateProjectDialog } from "../shell/project-setup";
import { useConfirm } from "../shell/confirm-dialog";
import { ActionMenu, useLongPressActions, useRowContextMenu } from "../ui/action-menu";
import type { ActionMenuItem } from "../ui/action-menu";
import { mcpTypeLabel, AddMcpServerDialog } from "./mobile-plugins-detail";
import { PluginTile } from "./plugin-tile";
import { MobileProjectSwitchSheet } from "./mobile-sheets";
import { pluginsMobileScopeAtom, ScopeSwitchPopover } from "./mobile-plugins-scope-popover";

/**
 * v2 09 插件 Tab 移动形态（L1 一级页，spec §3.5，v1.4 批6 重排）：大标题 → 搜索（浏览态 =
 * 已装本地过滤；输入后 = 专用结果分组：已安装技能 / MCP 服务器 / 技能市场 / MCP 市场）→
 * 作用域分段（全局 / 本项目 · <名> ▾）→ 市场组顶部化（组头「市场」+「管理源 ›」→ quick
 * chips：MCP 市场｜技能市场）→ MCP 服务器组 → 已安装技能组。
 *
 * 作用域规则（§3.5）：「本项目」= 全局记忆的当前项目（workbenchLastProjectAtom，与工作台标题 ▾
 * 同一份记忆）；▾ 分流收进 PluginsScopeSegmented 单源（文件末）：移动 = 03l 半屏 sheet
 *（MobileProjectSwitchSheet），桌面 = 09mb 锚定 Popover（ScopeSwitchPopover）；从未选项目时
 * 本项目段渲染空态引导（编号⑥）。
 *
 * 能力边界（§6.6 摊牌）：MCP 卡不画「● 已连接 / N 个工具」（McpServerEntry 无运行时状态与工具
 * 清单，后端不 connect），d2 画有据字段（传输类型 + 命令/URL）；技能「有更新」chip 只在手动
 * 「检查更新」/详情页自动检测出结果后出现（避 GitHub 限速）；组头「n 个更新 ›」点击 →
 * /plugins/updates 清单页逐项/批量更新（2026-11-12 用户反馈：原点击行为是重检测，不符合
 * 提示语义）。
 *
 * 长按/右键卡（09b）：查看详情 / 停用（停止注入）/ 卸载…（红，确认后走服务端 rename/rm）；
 * 停用 = 批6 服务端语义（目录 rename 进停用区，防复活四点配套）。
 *
 * 深度页（M6-b 已落地）：技能卡 → /plugins/skill/$（12，global）/ 同 URL + ?pluginProject
 *（project，详情数据走项目 API）；MCP 卡 → /plugins/mcp/$（13，仅 global——project scope MCP 无详情
 * 容器，记档）；MCP ＋ → 14 添加 sheet（scope 随段）；技能 ＋ 添加 → 技能市场（18）；
 * 管理源 › → /plugins/sources（15）。
 */
/**
 * 09 插件 Tab 搜索词。jotai 内存级：点卡 navigate 深度页 unmount 后返回读回（对标 scope atom）。
 */
const pluginsMobileQueryAtom = atom("");

/**
 * 插件列表首载骨架（MCP / 技能两段共用，2026-12-05）：与真实 `.pcard.setrow` **同形**——
 * 行首 29px 图标方块（`.sicon`）+ `.r1` 标题 + `.d2` 副行。此前骨架只有 `.pbody` 两条灰条
 * （无 `.sicon`、无 `.d2`）：grouped 双行规格（tokens size.subtitle：min-height 60 /
 * padding-block 8）不命中 → 骨架 44px、真实 61px；图标列缺失 → 骨架文字比真实行左移 41px、
 * 分隔线起点也从 16 变 57。用户 2026-12-05 反馈「加载态没有完全对应上，尤其是插件中」
 * 即此。同形后骨架→真实行高 / 图标列 / 分隔线零跳变。
 */
function PluginRowsSkeleton({ count }: { count: number }) {
  return (
    <div aria-hidden="true" className="sgroup">
      {Array.from({ length: count }, (_, i) => (
        <div className="pcard setrow h-auto" key={i}>
          <span className="sicon skeleton-shimmer" />
          <div className="pbody">
            <div className="r1">
              <span className="skeleton-shimmer block h-5 w-40 rounded" />
            </div>
            <div className="d2">
              <span className="skeleton-shimmer block h-4 w-24 rounded" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * 市场命中行骨架：与真实 `.mrow` 逐层同形（单行 44 / 无图标列 / 右端短条，spec §7.9）。
 * 此前市场加载态借用上方的 `.pcard` 卡骨架（双行 + 图标列），视觉上像「已安装列表又出现
 * 一遍」压在上面（用户 2026-12-12 反馈「加载态和已安装技能列表重叠」）——骨架必须投影
 * 将要替换的那一行，而不是别的行。
 */
function MarketRowsSkeleton({ count }: { count: number }) {
  return (
    <div aria-hidden="true" className="sgroup">
      {Array.from({ length: count }, (_, i) => (
        /* setrow 必带：真实市场行是 `.mrow setrow`，出血几何（width +32 / margin-inline -16）
           由 `.sgroup:not(.plain) .setrow` 提供；裸 .mrow 会保留水平 16px 外边距，骨架比真实
           行窄 32px（同形断言探针已覆盖宽度 ±1）。 */
        <div className="mrow setrow" key={i}>
          <span className="skeleton-shimmer block h-4 w-28 rounded" />
        </div>
      ))}
    </div>
  );
}

export function MobilePluginsOverview({ hideTitle = false }: { hideTitle?: boolean }) {
  const { t } = useT();
  const navigate = useNavigate();
  const [scope] = useAtom(pluginsMobileScopeAtom);
  const [query, setQuery] = useAtom(pluginsMobileQueryAtom);
  // 「本项目」段与工作台同源的上次项目记忆（写入点随 segc 抽取移入 PluginsScopeSegmented
  // 单源，§3.5 作用域规则）。
  const [lastProject] = useAtom(workbenchLastProjectAtom);
  const [addMcpOpen, setAddMcpOpen] = useState(false);
  // v1.6 搜索收缩（plugins-tab ①：收缩钮落域行右端，独立常驻搜索行退役——03x 同模式；
  // 桌面 mainPage（hideTitle）保持常驻 AppSearchField 不变）。
  // 展开态初值跟 query 走：query 是跨卸载保留的 atom（返回/切导航后搜索上下文不丢），
  // 重挂载时若仍有搜索词，搜索行必须直接以展开态起步——否则出现「内容是搜索结果、搜索框
  // 却是收缩按钮」的错位（用户 2026-12-12）。用惰性初值而非渲染期派生：清空关键字不应
  // 顺带收起搜索行（与清空前语义一致，收起只由 ✕ 触发）。
  const [searchExpanded, setSearchExpanded] = useState(() => query.trim().length > 0);
  const searchOpen = searchExpanded;
  // iOS 26 顶部导航（design_spec §7.6）：移动分支大标题入滚动内容，滚过导航行后收缩。
  // 桌面 mainPage（hideTitle）不渲染导航行，hook 仍安全（结果不被消费）。双阈值同 projects。
  const scrollRef = useRef<HTMLDivElement>(null);
  const { material: materialVisible, title: titleVisible } = useHeaderCollapse(scrollRef);

  const projectName = scope === "project" && lastProject ? lastProject : undefined;
  // 技能详情导航单点（code review P2 收敛：点击/键盘/长按菜单三处同参）——项目段带
  // ?pluginProject（详情数据走项目 API），global 不带；同走插件域深度页，返回自然回插件页。
  const openSkillDetail = (name: string) =>
    void navigate({
      to: "/plugins/skill/$",
      params: { _splat: name },
      search: projectName ? { pluginProject: projectName } : {},
    });
  // 市场命中行进详情（2026-12-11 反馈③：此前点行进安装审计 sheet，无法先看内容）。
  // 带 composite 维度——详情按「来源 + skillId」判定是否已装（同名跨源不误判），未装走
  // 远端 SKILL.md 只读预览 + 安装 CTA。
  const openMarketSkillDetail = (entry: SkillMarketEntry) =>
    void navigate({
      to: "/plugins/skill/$",
      params: { _splat: entry.name },
      search: { marketSource: entry.source, marketSkillId: entry.skillId || entry.name },
    });
  const mcpScope = projectName ? ("project" as const) : ("user" as const);
  const servers = useMcpServers(mcpScope, projectName);
  const installed = useInstalledSkills(DEFAULT_SKILL_AGENT, projectName);
  // 市场命中去重的已装名单 = user scope（市场条目本身是全局的——项目 scope 已装不吞市场
  // 命中，与详情页/市场 tab 同口径）。全局段与上面两查询同 key，缓存复用零额外请求。
  const userInstalled = useInstalledSkills(DEFAULT_SKILL_AGENT);
  const userServers = useMcpServers("user");
  // 更新检测手动触发（全局 scope 才有；避 GitHub API 限速，与 ManageTab 同纪律）。
  const updates = useCheckSkillUpdates(DEFAULT_SKILL_AGENT);
  // 搜索结果专用分组（2026-12-11 重构）：query ≥2 字符并行搜市场（hooks 内部 enabled
  // 门控），两段 scope 同口径（市场条目本身是全局的，项目段同样可搜、命中行进市场详情）。
  // 市场命中单列一组，不再混进已装列表。
  const skillSearch = useSkillSearch(query);
  const mcpSearch = useMcpMarketSearch(query);
  const uninstall = useUninstallSkill(projectName);
  const setSkillDisabled = useSetSkillDisabled(projectName);
  const removeMcp = useRemoveMcpServer(mcpScope, projectName);
  const setMcpDisabled = useSetMcpDisabled(mcpScope, projectName);
  const { confirm, holder: confirmHolder } = useConfirm();
  const ctx = useRowContextMenu();
  const longPress = useLongPressActions(ctx.openAt);

  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  // 市场搜索门槛 = 2 字符（hooks 同口径）；结构性门控：不 ready 就不消费 .data，
  // 规避 keepPreviousData 在清空/缩词后继续返回上次结果的残留（用户反馈⑤）。
  const marketReady = query.trim().length >= 2;
  const mcpList = (servers.data?.servers ?? []).filter(
    (s) => !q || s.name.toLowerCase().includes(q),
  );
  const skillList = (installed.data?.skills ?? []).filter(
    (s) => !q || s.name.toLowerCase().includes(q),
  );
  // 「有更新」集合：仅在手动检测出结果后出现（updates.data 为 undefined = 尚未检测）。
  const hasUpdateNames = new Set(
    (updates.data?.updates ?? []).filter((u) => u.hasUpdate).map((u) => u.name),
  );
  const installedMcpNames = new Set((userServers.data?.servers ?? []).map((s) => s.name));
  // 已装过滤走复合键（来源 + skillId，plugins-shared 单源）：同名跨源条目在其中一个已装后
  // 仍保留在市场命中里（此前后者被裸 name 一并吞掉，用户反馈③）。placeholderData（上一次
  // 查询的占位结果）不渲染——query 变化期间显示骨架，避免“旧结果挂在新关键字下”。
  const skillMarketReady = marketReady && skillSearch.isSuccess && !skillSearch.isPlaceholderData;
  const mcpMarketReady = marketReady && mcpSearch.isSuccess && !mcpSearch.isPlaceholderData;
  const skillMarketHits = skillMarketReady
    ? (skillSearch.data?.skills ?? []).filter(
        (e) => !isMarketEntryInstalled(userInstalled.data?.skills, e),
      )
    : [];
  const mcpMarketHits = mcpMarketReady
    ? (mcpSearch.data?.servers ?? []).filter((e) => !installedMcpNames.has(e.name))
    : [];
  const skillMarketLoading =
    marketReady && (skillSearch.isPending || skillSearch.isPlaceholderData);
  const mcpMarketLoading = marketReady && (mcpSearch.isPending || mcpSearch.isPlaceholderData);
  const marketError = (skillSearch.error ?? mcpSearch.error)?.message ?? null;

  /** MCP 卡副行（有据字段）：传输类型 + 命令（含参数）/ URL。类型文案复用 detail 的单一实现。 */
  const describeMcpTarget = (s: McpServerEntry) => {
    if (s.type === "stdio") {
      const command = [s.command, ...(s.args ?? [])].filter(Boolean).join(" ");
      return `${mcpTypeLabel(s, t)} · ${command}`;
    }
    return `${mcpTypeLabel(s, t)} · ${s.url ?? ""}`;
  };

  /** 09b 长按/右键菜单（MCP 卡）：查看详情（仅 global，project 无详情容器）/ 停用（启用）/ 移除…
   *  icon 契约（批 14 统一样式）：原型 plugins-skill-menu.html 铁证——查看详情 doc.text /
   *  停用 pause / 启用 play / 卸载 trash，全行 17px。 */
  const mcpMenuItems = (s: McpServerEntry): ActionMenuItem[] => {
    const items: ActionMenuItem[] = [];
    if (!projectName) {
      items.push({
        icon: <ShellIcon className="size-[17px]" name="doc-text" />,
        label: t("plugins.menuView"),
        onSelect: () => void navigate({ to: "/plugins/mcp/$", params: { _splat: s.name } }),
      });
    }
    items.push({
      icon: <ShellIcon className="size-[17px]" name={s.disabled ? "play" : "pause"} />,
      label: s.disabled ? t("plugins.menuEnable") : t("plugins.menuDisable"),
      onSelect: () => setMcpDisabled.mutate({ name: s.name, disabled: !s.disabled }),
    });
    items.push({
      icon: <ShellIcon className="size-[17px]" name="trash" />,
      label: t("mcp.remove"),
      onSelect: () => {
        void confirm({
          title: t("mcp.removeConfirmTitle"),
          message: t("mcp.removeConfirmBody"),
          confirmLabel: t("mcp.removeConfirmCta"),
          cancelLabel: t("cancel"),
          tone: "danger",
        }).then((ok) => {
          if (ok) removeMcp.mutate(s.name);
        });
      },
      variant: "destructive",
    });
    return items;
  };

  /** 09b 长按/右键菜单（技能卡）：查看详情 / 停用（启用）/ 卸载… */
  const skillMenuItems = (s: InstalledSkill): ActionMenuItem[] => {
    const items: ActionMenuItem[] = [];
    items.push({
      icon: <ShellIcon className="size-[17px]" name="doc-text" />,
      label: t("plugins.menuView"),
      onSelect: () => openSkillDetail(s.name),
    });
    items.push({
      icon: <ShellIcon className="size-[17px]" name={s.disabled ? "play" : "pause"} />,
      label: s.disabled ? t("plugins.menuEnable") : t("plugins.menuDisable"),
      onSelect: () =>
        setSkillDisabled.mutate({
          name: s.name,
          agent: DEFAULT_SKILL_AGENT,
          disabled: !s.disabled,
        }),
    });
    items.push({
      icon: <ShellIcon className="size-[17px]" name="trash" />,
      label: t("skills.uninstall"),
      onSelect: () => {
        void confirm({
          title: t("skills.uninstallConfirmTitle"),
          message: t("skills.uninstallConfirmBody"),
          confirmLabel: t("skills.uninstall"),
          cancelLabel: t("cancel"),
          tone: "danger",
        }).then((ok) => {
          if (ok) uninstall.mutate({ name: s.name, agent: DEFAULT_SKILL_AGENT });
        });
      },
      variant: "destructive",
    });
    return items;
  };

  /** MCP 已装行（浏览态与搜索态共用，防两套行样式漂移）。 */
  const renderMcpRow = (s: McpServerEntry) =>
    projectName ? (
      /* project scope MCP 行暂无详情容器（/plugins/mcp/$ 只承载 global），记档 M6-b。 */
      <div className="pcard setrow h-auto" key={s.name}>
        <PluginTile kind="mcp" />
        <div className="pbody">
          <div className="r1">
            {s.name}
            {s.disabled ? <span className="upd">{t("plugins.disabledChip")}</span> : null}
          </div>
          <div className="d2">{describeMcpTarget(s)}</div>
        </div>
      </div>
    ) : (
      /* 可点行 = role=button：行盒由 .sgroup .setrow 接管（出血贴卡缘，按压高亮
        edge-to-edge）。勿加 `block`——Tailwind utility 胜 @layer components 的
       .pcard{display:flex}，行变 block 后 .sicon 图标方块独占一行（2026-12-03 真机反馈②）。 */
      <div
        className="pcard setrow h-auto cursor-pointer text-left"
        key={s.name}
        role="button"
        tabIndex={0}
        onClick={(e) => {
          // §4:portal fiber 冒泡守卫（frontend-notes §4）——菜单 sheet/popover
          // dismiss click 冒泡到卡会误导航；contains 只接受卡内真实 click。
          if (e.target !== e.currentTarget && !e.currentTarget.contains(e.target as Node)) return;
          if (longPress.guardClick()) return;
          void navigate({ to: "/plugins/mcp/$", params: { _splat: s.name } });
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          void navigate({ to: "/plugins/mcp/$", params: { _splat: s.name } });
        }}
        onContextMenu={(e) => ctx.openAt(`mcp:${s.name}`, e)}
        {...longPress.bind(`mcp:${s.name}`)}
      >
        <PluginTile kind="mcp" />
        <div className="pbody">
          <div className="r1">
            {s.name}
            {s.disabled ? <span className="upd off">{t("plugins.disabledChip")}</span> : null}
          </div>
          <div className="d2">{describeMcpTarget(s)}</div>
          <ActionMenu
            items={mcpMenuItems(s)}
            trigger={<button aria-hidden="true" className="hidden" tabIndex={-1} type="button" />}
            contextMenuPoint={ctx.pointFor(`mcp:${s.name}`)}
            onContextMenuClose={ctx.close}
          />
        </div>
      </div>
    );

  /** 已装技能行（浏览态与搜索态共用）。 */
  const renderSkillRow = (s: InstalledSkill) => (
    <div
      className="pcard setrow h-auto cursor-pointer text-left"
      key={s.name}
      role="button"
      tabIndex={0}
      onClick={(e) => {
        if (e.target !== e.currentTarget && !e.currentTarget.contains(e.target as Node)) return;
        if (longPress.guardClick()) return;
        openSkillDetail(s.name);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        openSkillDetail(s.name);
      }}
      onContextMenu={(e) => ctx.openAt(`skill:${s.name}`, e)}
      {...longPress.bind(`skill:${s.name}`)}
    >
      <PluginTile kind="skill" />
      <div className="pbody">
        <div className="r1">
          {s.name}
          {/* project 技能与全局同名撞名时 updates 缓存会误报——chip 收敛全局段。 */}
          {!projectName && hasUpdateNames.has(s.name) ? (
            <span className="upd">{t("skills.hasUpdate")}</span>
          ) : null}
          {s.disabled ? <span className="upd off">{t("plugins.disabledChip")}</span> : null}
          {/* 来源 chip（2026-10-04 用户拍板「右上角标注来源」）：skills 锁记录
          slug，手写（无锁记录）= 本地；中性灰变体——元信息不与「有更新」
          蓝 tint 抢注意力。副行 d2 回归纯描述：line-clamp 2 下长描述占满
          副行会截掉「描述 · 来源」里的来源段，chip 位始终可见。
          2026-12-05 用户反馈：chip 里「来源」两字不需要，直接展示值。 */}
          <span className="upd off">
            {s.source
              ? t("plugins.skillSourceChip", { source: s.source })
              : t("plugins.skillLocalChip")}
          </span>
        </div>
        {/* 副行 = 纯描述（frontmatter；来源已挪右上角 chip）。path 不上列表
        （原型语义；长路径串换行即用户反馈的观感差异，字段保留给调试/深度页）。 */}
        {s.description ? <div className="d2">{s.description}</div> : null}
        <ActionMenu
          items={skillMenuItems(s)}
          trigger={<button aria-hidden="true" className="hidden" tabIndex={-1} type="button" />}
          contextMenuPoint={ctx.pointFor(`skill:${s.name}`)}
          onContextMenuClose={ctx.close}
        />
      </div>
    </div>
  );

  /** 市场命中行（无图标行 → 分隔线更长，画满文字列）：一律进详情，不在行内开安装框。 */
  const renderMcpMarketRow = (e: McpMarketEntry) => (
    <button
      className="mrow setrow cursor-pointer"
      key={`market:${e.registryName}`}
      onClick={() =>
        void navigate({
          to: "/plugins/mcp/$",
          params: { _splat: e.name },
          search: { marketRegistryName: e.registryName },
        })
      }
      type="button"
    >
      <span className="n">{e.name}</span>
      <span className="src">{mcpMarketSource(e.registryName)}</span>
      <span className="ar">›</span>
    </button>
  );

  const renderSkillMarketRow = (e: SkillMarketEntry) => (
    <button
      className="mrow setrow cursor-pointer"
      key={`market:${e.id}`}
      onClick={() => openMarketSkillDetail(e)}
      type="button"
    >
      <span className="n">{e.name}</span>
      <span className="src">{e.source}</span>
      <span className="ar">›</span>
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* iOS 26 顶部导航（design_spec §7.6）：移动分支大标题入滚动内容，滚过导航行后
          收缩为 inline 标题 + 玻璃浮现。hideTitle（桌面 mainPage 消费，§6.12j 批次 4）
          = 标题由 MainPageShell 17px h1 承担（09m .mhead 形态），不渲染导航行。 */}
      {hideTitle ? null : (
        <MobileNavBar
          materialVisible={materialVisible}
          showTitle={titleVisible}
          title={t("plugins.title")}
        />
      )}

      {/* 桌面 mainPage 复用态：内容线 20px / 顶距 12px（边距统筹 2026-10-11，对齐全局文件页
          lg:px-5 lg:pt-3 与 header px-5）；移动分支搜索/作用域行入滚动内容（下方）。 */}
      {hideTitle ? (
        <AppSearchField
          ariaLabel={t("plugins.searchPlaceholder")}
          className="mx-5 mt-3 flex-none"
          onValueChange={setQuery}
          placeholder={t("plugins.searchPlaceholder")}
          value={query}
        />
      ) : null}

      {/* 滚动容器 = glisse ScrollArea（bar 深度 = 导航行 + safe-area，滚动内容在栏下由
          glisse 软化，同 projects）；桌面 mainPage 复用态（hideTitle）无导航行，underNav=false。 */}
      <MobileNavScrollArea ref={scrollRef} underNav={!hideTitle}>
        <div className="pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
          {hideTitle ? null : <LargeTitleHeading>{t("plugins.title")}</LargeTitleHeading>}

          {/* 搜索（v1.6 plugins-tab ①）：移动 = 域行（segc flex:1）+ 右端收缩搜索钮 .obtn.srch
            单行，点按展开全宽搜索行（03x 同模式，✕ 收起清词）——独立常驻搜索行退役（样式过
            重）。margin-top 统一 10px（2026-09-29 真机反馈：跨页一致优先统一 mt-2.5）。
            随大标题一起滚出（iOS 大标题页 hidesSearchBarWhenScrolling 默认行为）。 */}
          {hideTitle ? null : searchOpen ? (
            /* 展开态 = CollapsibleSearchRow 单源（与全局文件行2 同构同源——此前搜索框+✕ 形态
              已一致，仅容器 gap/placeholder 色微差，一并收敛）。 */
            <div className="mx-4 mt-2.5 flex items-center gap-1.5">
              <CollapsibleSearchRow
                onChange={setQuery}
                onClose={() => {
                  setSearchExpanded(false);
                  setQuery("");
                }}
                placeholder={t("plugins.searchPlaceholder")}
                value={query}
              />
            </div>
          ) : (
            <div className="mx-4 mt-2.5 flex items-center gap-1.5">
              <PluginsScopeSegmented className="min-w-0 flex-1" />
              <button
                aria-label={t("plugins.searchPlaceholder")}
                className="obtn srch cursor-pointer"
                onClick={() => setSearchExpanded(true)}
                type="button"
              >
                <ShellIcon aria-hidden="true" name="magnifyingglass" />
              </button>
            </div>
          )}
          {scope === "project" && !lastProject ? (
            /* 空态引导（编号⑥）：从未选项目时本项目段为引导卡 */
            <div className="flex flex-col items-center gap-2 p-6 text-center">
              <p className="text-title font-semibold text-ink-1">{t("plugins.pickProject")}</p>
              <p className="text-footnote text-ink-2">{t("plugins.pickProjectHint")}</p>
            </div>
          ) : searching ? (
            /* 搜索态 = 同页专用结果分组（2026-12-11）：已装与市场分列，市场段 / 快捷
               chips / 组头动作一律隐藏；清空关键字立即回浏览态（数据门控见上方）。 */
            <>
              <div className="psect">
                <span>{t("plugins.searchResults")}</span>
              </div>
              {/* 已装两段共用一次加载骨架：此前两段各自 isPending 各渲一组 .pcard 骨架，
                  「已安装技能 / MCP 服务器」观感上叠成一份重复列表（用户 2026-12-12 反馈①）。 */}
              {installed.isPending || servers.isPending ? (
                <PluginRowsSkeleton count={2} />
              ) : skillList.length > 0 ? (
                <>
                  {/* 四组头 = GroupLabel（.sect 13/400），伞形「搜索结果」才是页级段标题
                      （.psect 20/600）——搜索层级只允许两层（design review P2-8）。 */}
                  <div className="sect">
                    <span>{t("plugins.skillsGroup", { n: skillList.length })}</span>
                  </div>
                  <div className="sgroup">{skillList.map(renderSkillRow)}</div>
                </>
              ) : null}
              {installed.isPending || servers.isPending ? null : mcpList.length > 0 ? (
                <>
                  <div className="sect">
                    <span>{t("plugins.mcpGroup", { n: mcpList.length })}</span>
                  </div>
                  <div className="sgroup">{mcpList.map(renderMcpRow)}</div>
                </>
              ) : null}
              {installed.isPending || servers.isPending ? null : installed.isError ||
                servers.isError ? (
                /* 已装查询失败 ≠ 空结果：渲染错误行（marketError 同款），不落「无匹配结果」。 */
                <p className="mx-4 mb-1 break-all rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                  {(installed.error ?? servers.error)?.message}
                </p>
              ) : null}
              {!marketReady ? (
                <p className="px-4 py-2 text-caption text-ink-2">{t("plugins.searchMarketHint")}</p>
              ) : (
                <>
                  {skillMarketLoading ? (
                    /* 市场加载态只画本组骨架：组头 + 将要替换的 .mrow 单行（spec §7.9 逐层
                       同形）。此前借用 .pcard 卡骨架（图标列 + 双行），观感上像已安装列表
                       又出现一遍（用户 2026-12-12 反馈①）。 */
                    <>
                      <div className="sect">
                        <span>{t("plugins.skillMarketGroup", { n: "…" })}</span>
                      </div>
                      <MarketRowsSkeleton count={2} />
                    </>
                  ) : skillMarketHits.length > 0 ? (
                    <>
                      <div className="sect">
                        <span>{t("plugins.skillMarketGroup", { n: skillMarketHits.length })}</span>
                      </div>
                      <div className="sgroup">{skillMarketHits.map(renderSkillMarketRow)}</div>
                    </>
                  ) : null}
                  {mcpMarketLoading ? (
                    <>
                      <div className="sect">
                        <span>{t("plugins.mcpMarketGroup", { n: "…" })}</span>
                      </div>
                      <MarketRowsSkeleton count={2} />
                    </>
                  ) : mcpMarketHits.length > 0 ? (
                    <>
                      <div className="sect">
                        <span>{t("plugins.mcpMarketGroup", { n: mcpMarketHits.length })}</span>
                      </div>
                      <div className="sgroup">{mcpMarketHits.map(renderMcpMarketRow)}</div>
                    </>
                  ) : null}
                  {marketError ? (
                    <p className="mx-4 mb-1 break-all rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                      {marketError}
                    </p>
                  ) : null}
                </>
              )}
              {!installed.isPending &&
              !servers.isPending &&
              marketReady && // 1 字符段已有 searchMarketHint，与空态互斥（冗余双提示）
              !skillMarketLoading &&
              !mcpMarketLoading &&
              !marketError &&
              skillList.length === 0 &&
              mcpList.length === 0 &&
              skillMarketHits.length === 0 &&
              mcpMarketHits.length === 0 ? (
                <p className="px-4 py-2 text-caption text-ink-2">{t("plugins.searchEmpty")}</p>
              ) : null}
            </>
          ) : (
            <>
              {/* 市场组顶部化（v1.4 批6，编号③）：组头「市场」+「管理源 ›」（仅全局，恒显——
                源维护唯一入口，检测状态挂技能组头不在此）→ quick chips（MCP 市场｜技能市场 →
                /plugins/market 带 tab；带袋形图标 + 无计数 = registry 无总量数据源 §6.12g）。
                原「检查更新」检测钮退役进 18 市场页（搜索融合后 home 不再承担检测入口）。 */}
              <div className="psect">
                <span>{t("plugins.market")}</span>
                {projectName ? null : (
                  <button
                    className="r cursor-pointer"
                    onClick={() => void navigate({ to: "/plugins/sources" })}
                    type="button"
                  >
                    {t("plugins.manageSources")}
                  </button>
                )}
              </div>
              <div className="quick">
                <button
                  className="q cursor-pointer"
                  onClick={() =>
                    void navigate({ to: "/plugins/market", search: { marketTab: "mcp" } })
                  }
                  type="button"
                >
                  <ShellIcon className="size-3.5" name="bag" />
                  {t("plugins.mcpMarket")}
                </button>
                <button
                  className="q cursor-pointer"
                  onClick={() =>
                    void navigate({ to: "/plugins/market", search: { marketTab: "skill" } })
                  }
                  type="button"
                >
                  <ShellIcon className="size-3.5" name="bag" />
                  {t("plugins.skillMarket")}
                </button>
              </div>

              {/* MCP 服务器组（编号④；＋ 添加 = 14 添加 sheet，scope 随当前段；.r 文字钮 =
                原型 09 L72 组头形态，与技能组头同体系） */}
              <div className="psect">
                {/* 组头计数 pending 传「…」（批 2 伪零收敛）：原加载期渲染「· 0」伪零，
                  数据到达后跳真实数。i18n 模板 {{n}} 数字/字符串同槽。 */}
                <span>
                  {t("plugins.mcpGroup", { n: servers.isLoading ? "…" : mcpList.length })}
                </span>
                <button
                  className="r cursor-pointer"
                  onClick={() => setAddMcpOpen(true)}
                  type="button"
                >
                  {t("plugins.add")}
                </button>
              </div>
              {servers.isPending ? (
                // 首载骨架（§6.12o 容器壳）：仅 isPending 显，防 pending 闪「无 MCP」伪空态。
                // 2026-12-05 起走 PluginRowsSkeleton 与真实行完全同形（图标列 + 双行规格）。
                <PluginRowsSkeleton count={2} />
              ) : (
                <>
                  {mcpList.length === 0 ? (
                    <p className="px-4 py-2 text-caption text-ink-2">{t("plugins.emptyMcp")}</p>
                  ) : null}
                  {mcpList.length > 0 ? (
                    <div className="sgroup">{mcpList.map(renderMcpRow)}</div>
                  ) : null}
                </>
              )}

              {/* 已安装技能组（v1.4 批6 组头：n 个更新 ›（有结果时，点击 → /plugins/updates
                清单页）+「＋ 添加」→ 18；无更新时检测入口 = 「检查更新」钮（避 GitHub 限速
                手动触发纪律不变） */}
              <div className="psect">
                {/* 组头计数 pending 传「…」（批 2 伪零收敛，同 MCP 组头）。 */}
                <span>
                  {t("plugins.skillsGroup", { n: installed.isLoading ? "…" : skillList.length })}
                </span>
                {projectName ? null : (
                  <span className="ml-auto flex items-center gap-3">
                    {hasUpdateNames.size > 0 ? (
                      <button
                        className={`r cursor-pointer${updates.isFetching ? " inline-flex items-center gap-1.5" : ""} text-warning-text`}
                        onClick={() => void navigate({ to: "/plugins/updates" })}
                        type="button"
                      >
                        {updates.isFetching ? (
                          <>
                            {/* 检测中 spinner（§6.18④）：border-current 跟随按钮文字色。 */}
                            <span
                              aria-hidden="true"
                              className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current/30 border-t-current"
                            />
                            {t("skills.checking")}
                          </>
                        ) : (
                          t("plugins.updatesChip", { n: hasUpdateNames.size }) + " ›"
                        )}
                      </button>
                    ) : (
                      <button
                        className={`r cursor-pointer${updates.isFetching ? " inline-flex items-center gap-1.5" : ""}`}
                        disabled={updates.isFetching}
                        onClick={() => void updates.refetch()}
                        type="button"
                      >
                        {updates.isFetching ? (
                          <>
                            <span
                              aria-hidden="true"
                              className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current/30 border-t-current"
                            />
                            {t("skills.checking")}
                          </>
                        ) : (
                          t("skills.checkUpdates")
                        )}
                      </button>
                    )}
                    <button
                      className="r cursor-pointer"
                      onClick={() =>
                        void navigate({ to: "/plugins/market", search: { marketTab: "skill" } })
                      }
                      type="button"
                    >
                      {t("plugins.add")}
                    </button>
                  </span>
                )}
              </div>
              {/* 检测失败可见（2026-11-12）：按钮复位但没有任何结论会让用户以为「检测没反应」
                ——显式一行错误；「检查更新」钮保持可点即重试入口。 */}
              {!projectName && updates.error ? (
                <p className="mx-4 mb-1 break-all rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                  {updates.error.message}
                </p>
              ) : null}
              {installed.isPending ? (
                // 同上（§6.12o 容器壳）：仅 isPending 显骨架，防 pending 闪「暂无技能」伪空态。
                <PluginRowsSkeleton count={3} />
              ) : (
                <>
                  {skillList.length === 0 ? (
                    <p className="px-4 py-2 text-caption text-ink-2">{t("plugins.emptySkills")}</p>
                  ) : null}
                  {skillList.length > 0 ? (
                    <div className="sgroup">{skillList.map(renderSkillRow)}</div>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </MobileNavScrollArea>

      {/* 03l 切换器随 segc 抽取移入 PluginsScopeSegmented（sheet 仅移动形态挂载）。 */}
      <AddMcpServerDialog
        onOpenChange={setAddMcpOpen}
        open={addMcpOpen}
        projectName={projectName}
        scope={mcpScope}
      />
      {confirmHolder}
    </div>
  );
}

/** 作用域分段单源（.segc：全局 / 本项目 · <名> ▾）。移动一级页正文顶部满宽（margin 由
 *  消费方 utility 注入 mx-4 mt-3.5）；桌面 mainPage 标题行右端（actions 槽，限宽 290 对齐
 *  09m seg4）。▾ 分流（§3.5，多端同构容器分化）：移动 = 03l 半屏 sheet
 *（MobileProjectSwitchSheet projectOnly——插件语境无会话上下文，语义 = 切换项目，真机反馈
 *  2026-09-28）；桌面 = 09mb 锚定 Popover（ScopeSwitchPopover）。分流判定 = useIsMobile
 *（断点与 useIsDesktopViewport 同一 1024px 分界，消费语境互斥）。
 *
 * caret Lucide 化（批 13 反馈⑦）：`.caret` CSS 类已退役，span 语义外壳保留（▾ 只开切换器，
 * 不随段落点击切换作用域——stopPropagation），触区扩 = p-2 -m-2（原 .caret 精神），内文
 * PhosphorIcon size-3.5（显式尺寸防 WebKit flex 收缩隐形，frontend-notes §15⑤）。 */
export function PluginsScopeSegmented({ className }: { className?: string }) {
  const { t } = useT();
  const [scope, setScope] = useAtom(pluginsMobileScopeAtom);
  const [lastProject, setLastProject] = useAtom(workbenchLastProjectAtom);
  const [switchOpen, setSwitchOpen] = useState(false);
  const isMobile = useIsMobile();
  const createProjectDialog = useCreateProjectDialog();
  return (
    <>
      <div
        aria-label={t("plugins.scopeAria")}
        className={`segc${className ? ` ${className}` : ""}`}
        role="group"
      >
        <button
          aria-pressed={scope === "global"}
          className={`cursor-pointer${scope === "global" ? " on" : ""}`}
          onClick={() => setScope("global")}
          type="button"
        >
          {t("plugins.scopeGlobal")}
        </button>
        <button
          aria-pressed={scope === "project"}
          className={`cursor-pointer${scope === "project" ? " on" : ""}`}
          onClick={() => setScope("project")}
          type="button"
        >
          {/* v1.6 plugins-tab：项目段 = folder 图标 + 项目名（图标替代「本项目」字样前缀；
              空态无项目不加图标）。显式尺寸防 WebKit flex 收缩隐形（§15⑤）。 */}
          {lastProject ? (
            <ShellIcon aria-hidden="true" className="size-[13px] flex-none" name="project" />
          ) : null}
          <span className="min-w-0 truncate">
            {lastProject
              ? t("plugins.scopeProject", { name: lastProject })
              : t("plugins.scopeProjectEmpty")}
          </span>
          {lastProject ? (
            isMobile ? (
              <span
                aria-label={t("plugins.switchProject")}
                className="-m-2 cursor-pointer p-2"
                onClick={(event) => {
                  // ▾ 只开切换器，不随段落点击切换作用域。
                  event.stopPropagation();
                  setSwitchOpen(true);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  event.stopPropagation();
                  setSwitchOpen(true);
                }}
                role="button"
                tabIndex={0}
              >
                <PhosphorIcon className="size-3.5" name="caret-down" />
              </span>
            ) : (
              <ScopeSwitchPopover />
            )
          ) : null}
        </button>
      </div>
      {isMobile ? (
        <MobileProjectSwitchSheet
          onCreateProject={() => createProjectDialog.openCreate()}
          onOpenChange={setSwitchOpen}
          onSwitchProject={(name) => {
            setLastProject(name);
            setScope("project");
          }}
          open={switchOpen}
          projectOnly
        />
      ) : null}
    </>
  );
}
