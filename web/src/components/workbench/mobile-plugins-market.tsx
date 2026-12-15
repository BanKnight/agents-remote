import { useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAtom } from "jotai";
import { Button, Dialog as GlisseDialog, Modal as GlisseModal } from "glisse";
import type { McpMarketEntry, SkillMarketEntry } from "@agents-remote/shared";
import { mcpMarketEntryToInstallRequest } from "@agents-remote/shared";

import { useT } from "../../i18n";
import { useIsMobile } from "../../lib/use-is-mobile";
import {
  DEFAULT_SKILL_AGENT,
  isMarketEntryInstalled,
  mcpMarketSource,
} from "../../routes/plugins-shared";
import { useWorkbenchBack, workbenchLastProjectAtom } from "../../routes/workbench-model";
import { glisseDialogBodyClassName } from "../shell/shell-primitives";
import { useSwipeBack } from "../../hooks/use-swipe-back";
import {
  useAddSkillSource,
  useInstallSkill,
  useInstalledSkills,
  useRemoveSkillSource,
  useSkillSearch,
  useSkillSources,
} from "../../hooks/skills";
import { useAddMcpServer, useMcpMarketSearch, useMcpServers } from "../../hooks/mcp";
import { AppSearchField } from "../shell/app-search-field";
import { ShellIcon } from "../shell/icons";
import { MobileNavBar, NavActionButton, NavActionGroup } from "../shell/mobile-nav-bar";
import { MobileSheet } from "../shell/mobile-sheet";
import { PluginTile } from "./plugin-tile";

/**
 * M6 插件深度页共用的 nav header(原型 .nav:.back 返回 + 17px/600 标题 + 右侧动作)。
 * 顶部 safe-area 由 workbench layout 移动外壳(pt-[var(--shell-safe-area-top)])承担,nav 自身
 * 只占 44px 内容行——原型 .nav 的 52px padding-top 是 stage 状态栏区(app 外壳对应物)。
 *
 * `.back` 设计语言(与 mobile-project-header 同款):主色 15px + ::before chevron + 可见
 * backLabel 文字(原型 12/13/15/18 的返回键均带 label,非裸箭头图标钮)。
 *
 * `mono`(12/13 详情页):标题是技术名(skill/server name),原型 12/13 nav h1 = mono 15px;
 * 市场页(18/15)保持 17px/600 常规标题。
 */
export function PluginNav({
  backLabel,
  mono,
  title,
  onBack,
  trailing,
}: {
  backLabel: string;
  mono?: boolean;
  title: string;
  onBack: () => void;
  trailing?: React.ReactNode;
}) {
  return (
    <MobileNavBar back={{ ariaLabel: backLabel, onClick: onBack }}>
      <h1
        className={`min-w-0 flex-1 truncate text-center font-semibold ${
          mono ? "font-mono text-subhead" : "text-title"
        }`}
      >
        {title}
      </h1>
      {trailing}
    </MobileNavBar>
  );
}

/**
 * 17/18 市场移动页（v2 M6-c，spec §3.5 市场浏览）：单页双段 tabseg「MCP 服务器｜技能」
 *（原型 17:60 / 18:60 同页结构，mfoot「技能市场在同页『技能』tab」），初始段走 URL
 * ?marketTab=mcp|skill（validateWorkbenchSearch 白名单；缺省 skill），09 市场段两条 mrow
 * 分别落对应段。
 *
 * 能力边界（§6.6 摊牌 + §6.12g 记档）：来源 chips——技能段只画 skills.sh（「官方精选」策展
 * 清单与「我的源」均无数据源）、MCP 段只画官方 Registry 单源（15 页无 MCP 源可管，无管理源
 * 入口）；17 卡的「✓ 认证」徽标、工具数、安装量、进度百分比均无 registry 字段，不画——安装
 * 是同步 POST（/api/mcp/add 无 task 流），卡内降级为「添加中…」disabled 钮；卡副行画
 * description · v{version}（有据字段）。
 */
export function MobileMarket() {
  const { t } = useT();
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const marketTab = search.marketTab === "mcp" ? "mcp" : "skill";
  // back pop 优先（导航栈同族，第十一轮复验）：push 固定页留死记录——浏览器返回手势把刚
  // 离开的页面弹回来；深链直达无来路时 push /plugins 兜底（backLabel 层级）。
  const backNav = useWorkbenchBack();
  const backToPlugins = () => backNav(() => void navigate({ to: "/plugins" }));
  // iOS 边缘手势返回（design_spec §7.6）：push 深页整页热区，与 PluginNav back 同语义。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLDivElement | null>(null);
  useSwipeBack(swipeBackNode, backToPlugins);

  return (
    <div className="flex h-full min-h-0 flex-col" ref={setSwipeBackNode}>
      <PluginNav
        backLabel={t("plugins.title")}
        onBack={backToPlugins}
        title={marketTab === "mcp" ? t("plugins.mcpMarketTitle") : t("plugins.marketTitle")}
        trailing={
          marketTab === "skill" ? (
            <NavActionGroup>
              <NavActionButton
                aria-label={t("plugins.sourcesTitle")}
                onClick={() => void navigate({ to: "/plugins/sources" })}
              >
                <ShellIcon className="size-5" name="settings" />
              </NavActionButton>
            </NavActionGroup>
          ) : undefined
        }
      />

      {/* 双段切换（原型 .tabseg；navigate 整体替换 search——该路由无其他 search 维度） */}
      <div className="tabseg" role="tablist">
        <button
          aria-selected={marketTab === "mcp"}
          className={`cursor-pointer${marketTab === "mcp" ? " on" : ""}`}
          onClick={() =>
            // replace：tab 是同页视图状态，不进历史栈（否则每切一次返回就多一层）。
            void navigate({ to: "/plugins/market", search: { marketTab: "mcp" }, replace: true })
          }
          role="tab"
          type="button"
        >
          {t("plugins.marketTabMcp")}
        </button>
        <button
          aria-selected={marketTab === "skill"}
          className={`cursor-pointer${marketTab === "skill" ? " on" : ""}`}
          onClick={() =>
            // replace：同上，切 tab 不污染历史栈。
            void navigate({ to: "/plugins/market", search: { marketTab: "skill" }, replace: true })
          }
          role="tab"
          type="button"
        >
          {t("plugins.marketTabSkill")}
        </button>
      </div>

      {marketTab === "mcp" ? <McpMarketTab /> : <SkillMarketTab />}
    </div>
  );
}

/**
 * mcard 首载骨架 ×3（§6.12o 容器壳 + review 消化）：mirror mcard 四层结构 —— 行首图标方块
 * + r1（名 + src chip 位）→ d2 → r3 右对齐钮。原稿把钮块放顶行右端 = 加载完钮从右上跳右下
 * + 卡高差 ~28px；2026-12-05 补行首 `.sicon` 与 `.d2` 包装（用户反馈「加载态没有完全对应
 * 上，尤其是插件中」）：缺图标列时骨架文字比真实行左移 41px、分隔线起点 16 vs 57；副行不用
 * `.d2` 则不命中双行规格（min-height 60），骨架 44 → 真实 61 跳变。
 * SkillMarketTab 与 McpMarketTab 同构消费。
 */
function MarketCardSkeleton() {
  return (
    <div aria-hidden="true" className="sgroup">
      {Array.from({ length: 3 }, (_, i) => (
        <div className="mcard setrow h-auto" key={i}>
          <span className="sicon skeleton-shimmer" />
          <div className="pbody">
            <div className="r1">
              <span className="skeleton-shimmer block h-5 w-40 rounded" />
              <span className="skeleton-shimmer block h-3.5 w-12 rounded" />
            </div>
            <div className="d2">
              <span className="skeleton-shimmer block h-4 w-24 rounded" />
            </div>
            <div className="r3">
              <span className="skeleton-shimmer ml-auto block h-7 w-16 rounded-xl" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * 18 技能市场段（v2 M6-a 主体下沉，结构不变）：来源 chips → 搜索 → 市场卡（mono 名 + 来源章 +
 * 安装量 + 安装钮）→ 审计 sheet。能力边界沿 M6-a 记档：卡副行只画安装量（skills.sh search 无
 * 简介字段）；安装进度无百分比数据（SkillTaskFrame 只有状态机），pulse 动画无 pct 文字。
 */
function SkillMarketTab() {
  const { t } = useT();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const search = useSkillSearch(query);
  const install = useInstallSkill();
  const installed = useInstalledSkills(DEFAULT_SKILL_AGENT);
  const [pending, setPending] = useState<SkillMarketEntry | null>(null);
  // 当前安装中的条目 id（install.isPending 是共享态，逐卡比对才渲染单卡进度）。
  const [installingId, setInstallingId] = useState<string | null>(null);

  const trimmed = query.trim();
  const skills = search.data?.skills ?? [];
  const showHint = trimmed.length < 2;
  // 市场条目详情单点（卡壳点击 = 进详情：未装走远端只读预览，已装按复合键落回已装详情）。
  const openMarketDetail = (e: SkillMarketEntry) =>
    void navigate({
      to: "/plugins/skill/$",
      params: { _splat: e.name },
      search: { marketSource: e.source, marketSkillId: e.skillId || e.name },
    });

  return (
    <>
      {/* 来源 chips（§6.6：只画有据源 skills.sh；恒 on——单源无切换语义）+ 管理源入口 */}
      <div className="mchips">
        <span className="chip2 on">{t("plugins.officialTag")} skills.sh</span>
        <button
          className="mg cursor-pointer"
          onClick={() => void navigate({ to: "/plugins/sources" })}
          type="button"
        >
          {t("plugins.manageSources")}
        </button>
      </div>

      {/* 搜索(原型 .search 形态,AppSearchField 单源;旧 38/12/14 自绘壳退役) */}
      <AppSearchField
        ariaLabel={t("skills.searchPlaceholder")}
        className="mx-4 mt-3"
        onValueChange={setQuery}
        placeholder={t("skills.searchPlaceholder")}
        value={query}
      />

      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
        {showHint ? (
          <p className="px-4 py-2 text-caption text-ink-2">{t("plugins.emptyMarket")}</p>
        ) : search.isPending ? (
          <MarketCardSkeleton />
        ) : search.error ? (
          // 搜索错误行（review 消化）：原缺 error 分支落「暂无技能」伪空态（MCP tab 同款先例）。
          <p className="px-4 py-2 text-footnote text-error">{search.error.message}</p>
        ) : skills.length === 0 ? (
          <p className="px-4 py-2 text-caption text-ink-2">{t("skills.empty")}</p>
        ) : (
          /* 市场列表 = sgroup 分组行（2026-12-04 用户拍板全站统一）：卡壳退化 + 行间
             分隔线；行首图标列不参与分隔线（.sgroup .setrow:has(.sicon)）。 */
          <div className="sgroup">
            {skills.map((e) => {
              const isInstalled = isMarketEntryInstalled(installed.data?.skills, e);
              const isInstalling = install.isPending && installingId === e.id;
              return (
                /* 卡壳可点入详情（2026-12-11 用户反馈③：市场条目此前无详情入口）。安装钮
                   自带 stopPropagation，点它只开审计 sheet 不导航。 */
                <div
                  className="mcard setrow h-auto cursor-pointer"
                  key={e.id}
                  onClick={() => openMarketDetail(e)}
                  onKeyDown={(event) => {
                    // 内嵌安装钮的 Enter/Space 冒泡到卡：不守卫会「既开安装浮层又导航进详情」
                    //（nested-interactive，design review 2026-12-12）。
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    openMarketDetail(e);
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <PluginTile kind="market" />
                  <div className="pbody">
                    <div className="r1">
                      {e.name}
                      <span className="src">{e.source}</span>
                    </div>
                    <div className="d2">{t("skills.installs", { n: e.installs })}</div>
                    {isInstalled ? (
                      <div className="r3">
                        <span className="installed">✓ {t("skills.installedChip")}</span>
                      </div>
                    ) : isInstalling ? (
                      <>
                        <div className="prog">
                          <i className="w-[42%] animate-pulse" />
                        </div>
                        <div className="pct">{t("skills.installing")}</div>
                      </>
                    ) : (
                      <div className="r3">
                        <button
                          className="btn2 cursor-pointer"
                          disabled={install.isPending}
                          onClick={(event) => {
                            event.stopPropagation();
                            setPending(e);
                          }}
                          type="button"
                        >
                          {t("skills.install")}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {/* mfoot（原型）：来源与类型绑定说明 */}
        <p className="mfoot">{t("plugins.marketFoot")}</p>
      </div>

      {pending ? (
        <InstallAuditSheet
          entry={pending}
          error={install.error ? install.error.message : null}
          installing={install.isPending}
          onCancel={() => {
            install.reset();
            setInstallingId(null);
            setPending(null);
          }}
          onConfirm={async () => {
            setInstallingId(pending.id);
            try {
              await install.mutateAsync({
                source: pending.source,
                skillId: pending.skillId || pending.name,
                agent: DEFAULT_SKILL_AGENT,
              });
              setPending(null);
            } catch {
              // 失败保留 sheet（error 文案显示），用户可取消或重试。
            }
          }}
        />
      ) : null}
    </>
  );
}

/**
 * 17 MCP 市场段（v2 M6-c 新增，数据源 = registry.modelcontextprotocol.io 官方 Registry）：
 * 单源 chip → 搜索 → 市场卡（mono 名 + 来源章 + description · v{version} + 三态）→ 安装审计
 * sheet（必填变量输入 + 作用域 + 走既有 /api/mcp/add）。
 *
 * 能力边界（§6.12g 记档）：「✓ 认证」徽标、工具数、安装量无 registry 字段不画；安装为同步
 * POST（无 task 流），卡内三态 = ✓ 已安装（user scope 名单匹配）/「添加中…」disabled / 安装钮；
 * registry 不可达 → 错误行（页面不崩，可切回技能段）；不可一键安装条目（remote 与 npm 包均无）
 * disabled 钮 + 手动配置说明。已装判定只比 user scope（project scope 跨 scope 同名合法共存）。
 */
function McpMarketTab() {
  const { t } = useT();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const search = useMcpMarketSearch(query);
  const installed = useMcpServers("user");
  const [pending, setPending] = useState<McpMarketEntry | null>(null);

  const trimmed = query.trim();
  const servers = search.data?.servers ?? [];
  const installedNames = new Set((installed.data?.servers ?? []).map((s) => s.name));
  const showHint = trimmed.length < 2;
  // 市场条目详情单点（2026-12-11 反馈②：卡壳点击 = 进详情，不再直接弹安装框）。
  const openMarketDetail = (e: McpMarketEntry) =>
    void navigate({
      to: "/plugins/mcp/$",
      params: { _splat: e.name },
      search: { marketRegistryName: e.registryName },
    });

  return (
    <>
      {/* 单源恒 on（官方 Registry；无切换语义，15 页无 MCP 源可管 → 无管理源入口） */}
      <div className="mchips">
        <span className="chip2 on">{t("plugins.officialRegistry")}</span>
      </div>

      <AppSearchField
        ariaLabel={t("plugins.mcpSearchPlaceholder")}
        className="mx-4 mt-3"
        onValueChange={setQuery}
        placeholder={t("plugins.mcpSearchPlaceholder")}
        value={query}
      />

      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
        {showHint ? (
          <p className="px-4 py-2 text-caption text-ink-2">{t("plugins.emptyMarket")}</p>
        ) : search.isPending ? (
          <MarketCardSkeleton />
        ) : search.error ? (
          <p className="px-4 py-2 text-footnote text-error">{search.error.message}</p>
        ) : servers.length === 0 ? (
          <p className="px-4 py-2 text-caption text-ink-2">{t("skills.empty")}</p>
        ) : (
          /* 市场列表 = sgroup 分组行（同技能 tab，2026-12-04 全站统一）。 */
          <div className="sgroup">
            {servers.map((e) => {
              const isInstalled = installedNames.has(e.name);
              const installable = e.remote !== null || e.package !== null;
              return (
                /* 卡壳可点入详情（同技能 tab）；安装钮 stopPropagation，点它只开审计浮层不导航。 */
                <div
                  className="mcard setrow h-auto cursor-pointer"
                  key={e.registryName}
                  onClick={() => openMarketDetail(e)}
                  onKeyDown={(event) => {
                    // 内嵌安装钮的 Enter/Space 冒泡到卡：不守卫会「既开安装浮层又导航进详情」
                    //（nested-interactive，design review 2026-12-12）。
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    openMarketDetail(e);
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <PluginTile kind="market" />
                  <div className="pbody">
                    <div className="r1">
                      {e.name}
                      {/* 来源 chip = 注册表命名空间（mcpMarketSource 单源）：与搜索命中行进
                          同一详情，两个入口的辨别标识必须一致（`repositorySource` 恒为
                          github，无辨别力）。 */}
                      <span className="src">{mcpMarketSource(e.registryName)}</span>
                    </div>
                    {e.description || e.version ? (
                      <div className="d2">
                        {[e.description, e.version ? `v${e.version}` : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    ) : null}
                    {isInstalled ? (
                      <div className="r3">
                        <span className="installed">✓ {t("skills.installedChip")}</span>
                      </div>
                    ) : (
                      <div className="r3">
                        <button
                          className="btn2 cursor-pointer disabled:opacity-45"
                          disabled={!installable}
                          onClick={(event) => {
                            event.stopPropagation();
                            setPending(e);
                          }}
                          type="button"
                        >
                          {t("skills.install")}
                        </button>
                      </div>
                    )}
                    {!isInstalled && !installable ? (
                      <div className="d2">{t("plugins.mcpManualConfigNote")}</div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="mfoot">{t("plugins.marketFoot")}</p>
      </div>

      {pending ? <McpInstallAuditSheet entry={pending} onCancel={() => setPending(null)} /> : null}
    </>
  );
}

/**
 * 17→16 安装审计浮层（MCP 版）：条目行（mono 名 + v 章）→ 目标只读行（remote 传输+URL /
 * npm 包 npx 命令）→ 作用域 stabseg（全局｜本项目=workbenchLastProjectAtom；无记忆项目时
 * 本项目段 disabled）→ registry 必填 env/headers 输入行（isSecret → password；无必填项整段
 * 不渲染 = 一键提交）→ error 行 → 提交/取消 → 信任 snote。
 *
 * 容器按设备分流（同 AddMcpServerDialog，2026-12-11 反馈③：桌面底部 sheet 位置偏下）：
 * 移动 = MobileSheet（长表单一屏合手）；桌面 = glisse Modal（表单/面板语义，footer 承载动作）。
 * 字段本体双端同一份。
 *
 * 提交 = shared mcpMarketEntryToInstallRequest 翻译（remote 优先 / npm→npx -y；只并入实填键）
 * 走既有 useAddMcpServer；成功关浮层（invalidate 自动转 ✓ 已安装），失败保留重试。
 * 作用域切换在 pending 中禁用（mutation 实例随 scope 参数重建，防 mid-flight 错位）。
 */
export function McpInstallAuditSheet({
  entry,
  onCancel,
}: {
  entry: McpMarketEntry;
  onCancel: () => void;
}) {
  const { t } = useT();
  const isMobile = useIsMobile();
  const [lastProject] = useAtom(workbenchLastProjectAtom);
  const [scope, setScope] = useState<"user" | "project">("user");
  const projectName = scope === "project" ? lastProject || undefined : undefined;
  const add = useAddMcpServer(scope, projectName);
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [headerValues, setHeaderValues] = useState<Record<string, string>>({});

  const requiredEnv = entry.package?.requiredEnv ?? [];
  const requiredHeaders = entry.remote?.requiredHeaders ?? [];
  // 必填完整性：registry 标 required 的变量全部非空才可提交（isSecret 值不回显、不落日志）。
  const complete =
    requiredEnv.every((v) => (envValues[v.name] ?? "").trim().length > 0) &&
    requiredHeaders.every((h) => (headerValues[h.name] ?? "").trim().length > 0);

  const request = mcpMarketEntryToInstallRequest(entry, {
    env: Object.fromEntries(Object.entries(envValues).filter(([, v]) => v.trim().length > 0)),
    headers: Object.fromEntries(
      Object.entries(headerValues).filter(([, v]) => v.trim().length > 0),
    ),
  });

  const close = () => {
    add.reset();
    onCancel();
  };

  const dismiss = (next: boolean) => {
    // busy 守卫：pending 中禁关（scrim/Esc），防迟到 settle 的 error 残留到下次打开。
    if (!next && !add.isPending) close();
  };

  const submit = () => {
    if (!request) return;
    void add
      .mutateAsync(request)
      .then(() => close())
      .catch(() => {
        // 失败保留浮层（error 文案显示），用户可修正后重试。
      });
  };

  // 字段本体单源：双端容器共用（移动 sheet 与桌面 Modal.Body 都自带容器内距）。
  const fields = (
    <>
      <div className="flex items-center gap-2">
        <span className="truncate font-mono text-subhead font-semibold text-ink-1">
          {entry.name}
        </span>
        {entry.version ? (
          <span className="shrink-0 rounded-full bg-elevated2 px-2.5 py-0.5 text-micro font-semibold text-ink-2">
            v{entry.version}
          </span>
        ) : null}
      </div>

      {/* 目标只读行（有据字段：remote 传输/URL 或 npm 包命令） */}
      {entry.remote ? (
        <>
          <div className="skrow">
            <span>{t("mcp.type")}</span>
            <span className="v">{entry.remote.transport}</span>
          </div>
          <div className="skrow">
            <span>{t("mcp.url")}</span>
            <span className="v">{entry.remote.url}</span>
          </div>
        </>
      ) : entry.package ? (
        <div className="skrow">
          <span>{t("mcp.command")}</span>
          <span className="v">npx -y {entry.package.identifier}</span>
        </div>
      ) : null}

      <div className="klabel">{t("plugins.scopeField")}</div>
      <div className="stabseg">
        <button
          className={`cursor-pointer${scope === "user" ? " on" : ""}`}
          disabled={add.isPending}
          onClick={() => setScope("user")}
          type="button"
        >
          {t("mcp.scopeGlobalValue")}
        </button>
        <button
          className={`cursor-pointer${scope === "project" ? " on" : ""}`}
          disabled={add.isPending || !lastProject}
          onClick={() => setScope("project")}
          type="button"
        >
          {lastProject
            ? t("mcp.scopeProjectValue", { name: lastProject })
            : t("mcp.scopeProjectValue", { name: "—" })}
        </button>
      </div>

      {requiredEnv.map((v) => (
        <div key={`env-${v.name}`}>
          <div className="klabel">{t("mcp.marketEnvField", { name: v.name })}</div>
          <input
            aria-label={t("mcp.marketEnvField", { name: v.name })}
            autoComplete="off"
            className="kfield mono cursor-text"
            onChange={(event) =>
              setEnvValues((prev) => ({ ...prev, [v.name]: event.target.value }))
            }
            type={v.isSecret ? "password" : "text"}
            value={envValues[v.name] ?? ""}
          />
        </div>
      ))}
      {requiredHeaders.map((h) => (
        <div key={`header-${h.name}`}>
          <div className="klabel">{t("mcp.marketHeaderField", { name: h.name })}</div>
          <input
            aria-label={t("mcp.marketHeaderField", { name: h.name })}
            autoComplete="off"
            className="kfield mono cursor-text"
            onChange={(event) =>
              setHeaderValues((prev) => ({ ...prev, [h.name]: event.target.value }))
            }
            type={h.isSecret ? "password" : "text"}
            value={headerValues[h.name] ?? ""}
          />
        </div>
      ))}

      {add.error ? (
        <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
          {add.error.message}
        </p>
      ) : null}
    </>
  );

  if (isMobile) {
    return (
      <MobileSheet onOpenChange={dismiss} open title={t("skills.auditTitle")}>
        <div className="pb-2 pt-2">
          {fields}
          <div className="kbtns">
            <button
              className="c cursor-pointer"
              disabled={add.isPending}
              onClick={close}
              type="button"
            >
              {t("cancel")}
            </button>
            <button
              className="p solid cursor-pointer"
              disabled={add.isPending || !request || !complete}
              onClick={submit}
              type="button"
            >
              {add.isPending ? t("mcp.adding") : `${t("mcp.add")} ›`}
            </button>
          </div>
          <div className="snote">{t("mcp.addConfirmBody")}</div>
        </div>
      </MobileSheet>
    );
  }

  return (
    <GlisseModal
      closeButton={false}
      footer={
        <>
          <Button disabled={add.isPending} onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            disabled={add.isPending || !request || !complete}
            onClick={submit}
            tint="var(--primary)"
            variant="filled"
          >
            {add.isPending ? t("mcp.adding") : `${t("mcp.add")} ›`}
          </Button>
        </>
      }
      onOpenChange={dismiss}
      open
      title={t("skills.auditTitle")}
    >
      {fields}
      <div className="snote">{t("mcp.addConfirmBody")}</div>
    </GlisseModal>
  );
}

/**
 * 15 市场源管理移动页（v2 M6，§3.5）：hint + 官方精选卡（内置）+ skills.sh 卡（官方）+ 自定义
 * 源卡（可移除）+ 添加源。
 *
 * 能力边界（§6.6 摊牌 + M6-a 记档）：源开关 toggle 无数据源（SkillSource 无 enabled 字段，只有
 * add/remove）不画；「上次同步 N 分钟前」无数据源不画；MCP Registry 卡不画（MCP 市场不实现）；
 * 「纯内网部署」offcard 语义依赖源开关，随 toggle 一并不画（自定义源删除后即达同等效果）。
 * 自定义源的移除在卡内以 danger 文字钮呈现（原型 15 无移除操作，但 removeSource 能力存在，
 * 需要出口——记档待 reviewer 裁决）。
 */
export function MobileMarketSources() {
  const { t } = useT();
  const navigate = useNavigate();
  const sources = useSkillSources();
  const addSource = useAddSkillSource();
  const removeSource = useRemoveSkillSource();
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  // back pop 优先：入口有两条（/plugins「管理源」行、市场页 trailing ⚙）——pop 回真实
  // 来路（市场页进 → 回市场页，第十一轮复验：原 push /plugins 固定落点跳过来路）；深链
  // 直达无来路时 push /plugins 兜底（backLabel 层级）。
  const backNav = useWorkbenchBack();
  const backToPlugins = () => backNav(() => void navigate({ to: "/plugins" }));
  // iOS 边缘手势返回（design_spec §7.6）：push 深页整页热区，与 PluginNav back 同语义。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLDivElement | null>(null);
  useSwipeBack(swipeBackNode, backToPlugins);

  const list = sources.data?.sources ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col" ref={setSwipeBackNode}>
      <PluginNav
        backLabel={t("plugins.title")}
        onBack={backToPlugins}
        title={t("plugins.sourcesTitle")}
      />

      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
        <p className="hint">{t("plugins.sourcesHint")}</p>

        {/* 源列表 = 单一 sgroup 分组行（2026-12-04 用户拍板全站统一）：静态源 + 骨架 +
            自定义源同组，行间分隔线不覆盖行首图标列。加载/错误分支（批 2 收敛）：骨架 =
            .scard 行 ×2，逐层 mirror 真实行（行首图标方块 + r1 名行/tag 位 + url 行 + d 行）——
            2026-12-05 补齐图标列与 url/d 两行包装（用户反馈「加载态没有完全对应上，尤其是
            插件中」）：缺图标列时骨架文字比真实行左移 41px，行高也比真实行矮一截。 */}
        <div className="sgroup">
          {/* 官方精选（内置，静态行） */}
          <div className="scard setrow h-auto">
            <PluginTile kind="source" />
            <div className="pbody">
              <div className="r1">
                {t("plugins.officialCurated")}
                <span className="tag builtin">{t("plugins.builtinTag")}</span>
              </div>
              <div className="d">{t("plugins.curatedDesc")}</div>
            </div>
          </div>

          {/* skills.sh（官方源，静态行） */}
          <div className="scard setrow h-auto">
            <PluginTile kind="source" />
            <div className="pbody">
              <div className="r1">
                skills.sh
                <span className="tag official">{t("plugins.officialTag")}</span>
              </div>
              <div className="url">skills.sh/registry</div>
              <div className="d">{t("plugins.skillsShDesc")}</div>
            </div>
          </div>

          {/* 自定义源（removeSource 有真实能力，行内 danger 钮为出口）。 */}
          {sources.isLoading
            ? [0, 1].map((i) => (
                <div aria-hidden="true" className="scard setrow h-auto" key={i}>
                  <span className="sicon skeleton-shimmer" />
                  <div className="pbody">
                    <div className="r1">
                      <span className="skeleton-shimmer block h-5 w-40 rounded" />
                      <span className="skeleton-shimmer block h-3.5 w-12 rounded" />
                    </div>
                    <div className="url">
                      <span className="skeleton-shimmer block h-4 w-32 rounded" />
                    </div>
                    <div className="d">
                      <span className="skeleton-shimmer block h-4 w-56 rounded" />
                    </div>
                  </div>
                </div>
              ))
            : list.map((source) => (
                <div className="scard setrow h-auto" key={source.id}>
                  <PluginTile kind="source" />
                  <div className="pbody">
                    <div className="r1">
                      {source.label || source.repo || source.path || source.id}
                      <span className="tag builtin">{t("plugins.customSourceTag")}</span>
                      <button
                        className="ml-auto cursor-pointer text-footnote font-semibold text-error"
                        disabled={removeSource.isPending}
                        onClick={() => removeSource.mutate(source.id)}
                        type="button"
                      >
                        {t("skills.removeSource")}
                      </button>
                    </div>
                    {source.repo || source.path ? (
                      <div className="url">{source.repo ?? source.path}</div>
                    ) : null}
                  </div>
                </div>
              ))}
        </div>
        {sources.isLoadingError ? (
          <p className="mx-4 mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
            {t("plugins.sourcesLoadFailed")}
          </p>
        ) : null}
        {removeSource.error ? (
          <p className="mx-4 mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
            {removeSource.error.message}
          </p>
        ) : null}

        {/* 添加自定义源：addsrc 点击展开表单（repo/branch/label，同 SourcesTab 字段） */}
        {adding ? (
          <div className="mx-4 mt-3 space-y-2 rounded-xl border border-sep bg-elevated p-3">
            <input
              aria-label={t("skills.repo")}
              className="h-10 w-full rounded-input border border-sep bg-elevated2 px-3 text-subhead text-ink-1 outline-none placeholder:text-ink-2 focus:border-primary"
              onChange={(e) => setRepo(e.target.value)}
              placeholder={t("skills.repo")}
              value={repo}
            />
            <input
              aria-label={t("skills.branch")}
              className="h-10 w-full rounded-input border border-sep bg-elevated2 px-3 text-subhead text-ink-1 outline-none placeholder:text-ink-2 focus:border-primary"
              onChange={(e) => setBranch(e.target.value)}
              placeholder={t("skills.branch")}
              value={branch}
            />
            <input
              aria-label={t("skills.labelField")}
              className="h-10 w-full rounded-input border border-sep bg-elevated2 px-3 text-subhead text-ink-1 outline-none placeholder:text-ink-2 focus:border-primary"
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("skills.labelField")}
              value={label}
            />
            <div className="flex justify-end gap-2">
              <button
                className="h-9 cursor-pointer rounded-full px-4 text-subhead text-ink-2"
                onClick={() => {
                  setAdding(false);
                  setRepo("");
                  setBranch("");
                  setLabel("");
                }}
                type="button"
              >
                {t("cancel")}
              </button>
              <button
                className="h-9 cursor-pointer rounded-full bg-primary/15 px-4 text-subhead font-semibold text-primary disabled:opacity-45"
                disabled={!repo.trim() || addSource.isPending}
                onClick={() => {
                  // 成功才清字段关表单；失败保留表单显示 error（reviewer P2：失败静默 + unhandled rejection）。
                  void addSource
                    .mutateAsync({
                      repo: repo.trim(),
                      branch: branch.trim() || undefined,
                      label: label.trim() || undefined,
                    })
                    .then(() => {
                      setRepo("");
                      setBranch("");
                      setLabel("");
                      setAdding(false);
                    })
                    .catch(() => {
                      // 失败保留表单，addSource.error 文案显示，可修正后重试。
                    });
                }}
                type="button"
              >
                {addSource.isPending ? t("skills.adding") : t("skills.addSource")}
              </button>
            </div>
            {addSource.error ? (
              <p className="rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                {addSource.error.message}
              </p>
            ) : null}
          </div>
        ) : (
          <button className="addsrc" onClick={() => setAdding(true)} type="button">
            {t("plugins.addCustomSource")}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 16 安装前审计 sheet（v2 M6，市场「安装」→ 审计确认）：标题 + 条目行（name + 来源章 + 来源）+
 * 作用域 + 确认钮（.p.solid 实底）+ 信任说明 snote。
 *
 * 能力边界（§6.6 摊牌）：原型 16 的 sha256 校验行、权限声明 perm（manifest 负声明）、注入工具
 * tools 预览均无数据源（SkillMarketEntry 只有 id/name/installs/source；安装前无 manifest 拉取
 * 面）——只画有据字段。作用域恒全局（useInstallSkill 移动市场装全局 agent），只读行。
 * 信任警告 = snote（对称桌面 InstallConfirmDialog 的 installConfirmBody 文案）。
 */
export function InstallAuditSheet({
  entry,
  error,
  installing,
  onCancel,
  onConfirm,
}: {
  /** installs 可缺省：技能详情页市场态无安装量数据（skills.sh 详情端点不存在），缺省不渲染该行。 */
  entry: { name: string; source: string; installs?: number };
  error: string | null;
  installing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useT();
  // 主体双端单源：名称 + 来源章 + 安装量 + 作用域 + 错误行；按钮统一落 Dialog actions。
  const body = (
    <>
      <div className="flex items-center gap-2">
        <span className="truncate font-mono text-subhead font-semibold text-ink-1">
          {entry.name}
        </span>
        <span className="shrink-0 rounded-full bg-elevated2 px-2.5 py-0.5 text-micro font-semibold text-ink-2">
          {entry.source}
        </span>
      </div>
      {typeof entry.installs === "number" ? (
        <div className="mt-1.5 text-footnote text-ink-2">
          {t("skills.installs", { n: entry.installs })}
        </div>
      ) : null}
      <div className="skrow">
        <span>{t("plugins.scopeField")}</span>
        <span className="v">{t("plugins.scopeGlobal")}</span>
      </div>
      {error ? (
        <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">{error}</p>
      ) : null}
    </>
  );

  // 简单一问一答（确认安装）= 双端 glisse Dialog（iOS 居中 alert 语义）。按内容复杂度选
  // 容器（rules/frontend.md：简单确认禁止 sheet），移动端同样居中——本组件无设备分支。
  return (
    <GlisseDialog
      actions={
        <>
          <Button disabled={installing} onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button disabled={installing} onClick={onConfirm} tint="var(--primary)" variant="filled">
            {installing ? t("skills.installing") : t("skills.installConfirmCta")}
          </Button>
        </>
      }
      onOpenChange={(open) => {
        if (!open && !installing) onCancel();
      }}
      open
      title={t("skills.auditTitle")}
    >
      <div className={glisseDialogBodyClassName}>
        {body}
        <p className="snote">{t("skills.installConfirmBody")}</p>
      </div>
    </GlisseDialog>
  );
}
