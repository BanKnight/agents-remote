import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useAtom } from "jotai";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useT } from "../../i18n";
import { RenameDialog } from "../files/rename-dialog";
import { ResourceStatePanel } from "../files/file-browser";
import {
  ProjectDeleteDialog,
  ProjectRenameImpactDialog,
  ProjectRowMenu,
  PROJECT_ROW_TRIGGER_RING,
  useProjectRowFlow,
} from "../shell/project-row-actions";
import { AppSearchField } from "../shell/app-search-field";
import { ShellIcon } from "../shell/icons";
import { ProviderIcon } from "../shell/icons/provider-icon";
import {
  InstanceRowTrail,
  isSettledView,
  SectionTitle,
  statusToV2DotClass,
} from "../shell/shell-primitives";
import {
  LargeTitleHeading,
  MobileNavBar,
  MobileNavScrollArea,
  NavActionGroup,
  NavActionButton,
  useHeaderCollapse,
} from "../shell/mobile-nav-bar";
import { useCreateProjectDialog } from "../shell/project-setup";
import { useLongPressActions, useRowContextMenu } from "../ui/action-menu";
import { relativeTime } from "./history-list";
import {
  buildProjectRows,
  useGlobalInstanceCandidates,
  type ProjectOverviewRow,
} from "./instance-area";
import { usePinnedSessions } from "../../hooks/pinned-sessions";
import { useApprovals } from "../../hooks/use-approvals";
import { MobileApprovalSheet } from "./mobile-sheets";
import {
  projectsHomeActivityExpandedAtom,
  projectsHomeProjectsExpandedAtom,
  rankGlobalInstances,
  workbenchMobileFocusTabAtom,
  type GlobalInstanceCandidate,
} from "../../routes/workbench-model";

type ActivityRow = {
  candidate: GlobalInstanceCandidate;
  pinned: boolean;
  /** 搜索命中的已了结行（§3.3 搜索可达）：降饱和 + 行尾「N 天前了结」弱标。 */
  settled: boolean;
};

/**
 * 行首图标槽 = 设置行同规格（29px `.sicon` 彩色方块 + 白色实心字形 / provider 白底品牌件，
 * 2026-12-04 用户拍板「项目行和会话行都统一成设置中的规格」）。视觉单源在 v2-primitives.css
 * 的 `.sicon`（design_spec §7.10），此处只给底色与字形。
 */
function activityRowIcon(candidate: GlobalInstanceCandidate): ReactNode {
  if (candidate.type === "agent" && candidate.provider) {
    return (
      <span className="sicon app">
        <ProviderIcon className="size-[19px]" provider={candidate.provider} />
      </span>
    );
  }
  const terminal = candidate.type === "terminal";
  return (
    <span
      className="sicon"
      style={{ background: terminal ? "var(--appicon-gray)" : "var(--appicon-purple)" }}
    >
      <ShellIcon className="size-[17px]" name={terminal ? "terminal" : "sparkles"} weight="fill" />
    </span>
  );
}

/**
 * 列表段标题行 = 共享 SectionTitle（iOS 26 list title：20/600 sentence case ink-1，
 * 2026-12-02 字阶重建——此前 13/400 uppercase 因缺 Title 3 档被压平）；折叠入口扩到
 * **整行**（DisclosureGroup 行语义），chevron 只是视觉（灰 ink-2，向下旋转 90° = 展开中）。
 * 行高 ≥44（HIG 命中区）；搜索中/空列表 = 非交互（无 chevron），占位不变防切换跳动。
 */
function SectionHeader({
  expanded,
  interactive,
  label,
  onToggle,
}: {
  expanded: boolean;
  interactive: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <SectionTitle
      action={
        interactive ? (
          <ShellIcon
            className={`size-4 shrink-0 text-ink-2 transition-[rotate] duration-200 motion-reduce:transition-none ${
              expanded ? "rotate-90" : ""
            }`}
            name="chevron-right"
          />
        ) : null
      }
      aria-expanded={interactive ? expanded : undefined}
      data-list-collapse={interactive}
      onClick={interactive ? onToggle : undefined}
    >
      {label}
    </SectionTitle>
  );
}

/**
 * 列表展开动画容器（2026-12-02 四轮优化点②）：grid-template-rows 0fr↔1fr 纯 CSS 过渡
 * （可插值轨道，同族 frontend-notes §18），整卡行高由 0 平滑展开/收起；内层承担 overflow
 * 裁剪（grid 子项默认 min-height:auto，须 min-h-0）。reduced-motion 下瞬切。
 */
function CollapsibleRows({
  expanded,
  children,
  className = "",
}: {
  expanded: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${
        expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
      } ${className}`}
      data-collapsible-rows=""
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/**
 * 移动端 [项目] Tab 主页（redesign-v2.md M3，对标 `02-tab-projects.html`）。
 *
 * 结构（原型自上而下）：Large title 行（`项目` 30px/800 + ➕ 新建 + ⚙ 设置——D21：设置自底
 * nav 移到项目页 ⚙ push）→ 搜索框（客户端过滤项目名与实例名）→ 全局活动卡（审批行 [M5 接
 * D8 服务端聚合，pending=0 隐藏] + 活动行 [D14：副行用现有 subtitle]；段标题行 chevron
 * 控制整卡完全折叠/展开）→
 * 项目行列表（folder 徽章 + 实例数/最近活动副行 + ● n/m 进行中 tchip；**长按/右键 → 行操作
 * 菜单** project-row-menu：打开 / 重命名… / 删除…，spec §3.2 三段流转——重命名 running>0 先
 * 影响提醒再预填输入、删除 = getProject 补磁盘路径后贴底 sheet 二次确认，随勾选升级销毁）。
 *
 * v2 起本页无 Agent/Chat mode tabs（v1 一级「会话」页语义消亡）：chat 归 `default` 项目实例
 * 体系（D6），`/chat` 深度链接保留。数据与全局总览同源（`["overview"]` query，React Query
 * dedupe），点活动行/项目行 → 进 project scope 工作台。
 */
export function MobileProjectsHome() {
  const { t } = useT();
  const navigate = useNavigate();
  const router = useRouter();
  const [, setFocusTab] = useAtom(workbenchMobileFocusTabAtom);
  const { openCreate, dialog: createProjectDialog } = useCreateProjectDialog();
  const { candidates, projectNames, isLoaded, isError, error } = useGlobalInstanceCandidates({
    kind: "global",
  });
  const { pinned } = usePinnedSessions();
  const [query, setQuery] = useState("");
  // iOS 26 顶部导航：大标题入滚动内容，滚过导航行后收缩为 inline 标题 + 玻璃浮现（§7.6）。
  // 双阈值（2026-12-02 优化点①）：内容滚进导航行背后 8px 玻璃即浮现（透视），大标题越过
  // 44px 才切 inline 标题。
  const scrollRef = useRef<HTMLDivElement>(null);
  const { material: materialVisible, title: titleVisible } = useHeaderCollapse(scrollRef);
  // 列表展开态持久化（用户拍板 2026-11-05：会话/项目两列表都要收起 + 都要记忆）。
  const [showAllActivity, setShowAllActivity] = useAtom(projectsHomeActivityExpandedAtom);
  const [showAllProjects, setShowAllProjects] = useAtom(projectsHomeProjectsExpandedAtom);
  // M5-b 审批中心：ap-row 入口（原型 02 .ap-row，pending=0 隐藏）+ 11 sheet。?approvals=1
  //（tray 标题入口②）→ 挂载即开；关闭时清参避免返回键死循环。
  const { approvals } = useApprovals(true);
  const search = useSearch({ strict: false });
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  useEffect(() => {
    if (search.approvals === true) setApprovalsOpen(true);
  }, [search.approvals]);
  const closeApprovals = () => {
    setApprovalsOpen(false);
    if (search.approvals === true) {
      // 函数式只清 approvals 参数，保留 search schema 其他维度（reviewer P3）。
      void navigate({
        to: "/projects",
        search: (prev) => ({ ...prev, approvals: undefined }),
      });
    }
  };
  const openApprovals = () => setApprovalsOpen(true);

  // 相对时间 ticker：「N 分钟前」要随时间流逝重算——time 字段已移出 useMemo（渲染时实时算），
  // ticker 只负责触发重渲染。数据源新鲜度由 overview query 的 10s refetchInterval 补（M10 用户反馈②）。
  const [, setNowTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setNowTick((v) => v + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // 活动行 = 全局候选按 needs-interaction > running > terminal 排序（与全局面板同序），置顶恒排
  // 最前，搜索时按实例名/副行过滤。时间戳（fallback updatedAt → createdAt）不进 memo，渲染时实时算。
  // 已了结候选默认出列（settle，2026-11-13：恢复入口统一在 ⋯ 菜单；本页不设折叠组）；
  // 搜索可达（session-attention.md §3.3）：有 query 时并入已了结命中（排在活跃之后 + 弱标），
  // 无 query 维持出列——避免活跃列表被已了结淹没。
  const activityRows = useMemo<ActivityRow[]>(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (c: GlobalInstanceCandidate) => {
      if (!q) return true;
      return (
        c.displayName.toLowerCase().includes(q) ||
        (c.subtitle ?? "").toLowerCase().includes(q) ||
        c.ref.projectName.toLowerCase().includes(q)
      );
    };
    const active = rankGlobalInstances(
      candidates.filter((c) => !isSettledView(c) && matchesQuery(c)),
    )
      .map((ref) => candidates.find((c) => c.ref.sessionId === ref.sessionId))
      .filter((c): c is GlobalInstanceCandidate => !!c)
      .map((candidate) => ({
        candidate,
        pinned: pinned.has(candidate.ref.sessionId),
        settled: false,
      }));
    // 已了结命中只按会话自身名称/副行匹配——项目名命中不纳入（否则搜项目名会涌入整个项目的
    // 已了结批量）。按 settledAt 倒序（最近了结在前），整体排在活跃命中之后。
    const settledRows: ActivityRow[] = !q
      ? []
      : candidates
          .filter(
            (c) =>
              isSettledView(c) &&
              (c.displayName.toLowerCase().includes(q) ||
                (c.subtitle ?? "").toLowerCase().includes(q)),
          )
          .sort((a, b) => (b.settledAt ?? "").localeCompare(a.settledAt ?? ""))
          .map((candidate) => ({ candidate, pinned: false, settled: true }));
    // 置顶行恒排最前（M10 用户反馈①「真正置顶」）：紫标之外补排序语义；sort 稳定（ES2019+），
    // 置顶组内保持 rank 序，已了结行（pinned=false）稳定留在活跃命中之后。
    return [...active, ...settledRows].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [candidates, pinned, query]);

  // 项目行 = buildProjectRows 单源（项目名搜索过滤 + 每项目聚合，与桌面 side 项目行同函数）。
  const projectRows = useMemo(
    () => buildProjectRows(candidates, projectNames, query),
    [candidates, projectNames, query],
  );

  // ── §3.2 项目行操作（v1.5）：长按/右键 → ProjectRowMenu（锚定浮卡单源）→ 行操作流转
  // 单源 hook（重命名影响提醒→预填输入 / 删除 getProject 补路径→确认，编排全在共享 hook）。
  // 行操作菜单 state（per-row key 设计见 useRowContextMenu JSDoc）；longPress 只对 pointerType
  // touch 计时（500ms/10px slop），触发后的合成 click 由行 onClick 首行 guardClick 抑制。
  const rowCtx = useRowContextMenu();
  const longPress = useLongPressActions(rowCtx.openAt);
  const flow = useProjectRowFlow();
  // 行操作失败呈现（error 卡；下次 start 时 hook 内 reset）。
  const rowActionError = flow.renameMutation.error ?? flow.deleteMutation.error;

  const openProject = (name: string) => {
    void navigate({ to: "/projects/$key", params: { key: name } });
  };

  const focusInstance = (candidate: GlobalInstanceCandidate) => {
    // 与旧 MobileGlobalOverview 同语义：进项目 scope 工作台并聚焦该实例；重置 Output
    //（不继承上次切到的 Files/Git 记忆）。
    setFocusTab("output");
    void navigate({
      to: "/projects/$key/session/$id",
      params: { key: candidate.ref.projectName, id: candidate.ref.sessionId },
    });
  };

  // 列表展开/收起（2026-12-02 四轮优化点②）：入口从卡片底部文字按钮收进段标题行右侧
  // 蓝色 chevron（向下 = 展开中 / 向右 = 折叠中），标题行统计删除；状态沿用持久化 atom。
  // 折叠 = 完全折叠（用户确认 2026-12-02「折叠是完全折叠」）：折叠态整卡收起、一行不留。
  // 搜索命中 / 空态无折叠意义，强制展开（否则输入关键词后结果不可见）。
  const searching = query.trim() !== "";
  const activityExpanded = showAllActivity || searching || activityRows.length === 0;
  const projectsExpanded = showAllProjects || searching || projectRows.length === 0;
  const renderActivityRow = (row: ActivityRow, index: number) => (
    <div key={row.candidate.ref.sessionId}>
      {/* 分隔线不覆盖行首图标列（iOS grouped list 惯例，2026-12-04 全站统一）：从文字列
          起（`.sicon` 29 + gap 12 = 41），右端贴卡缘（-mr-3 吃掉卡 px-3）。 */}
      {index > 0 ? <div className="ml-[41px] -mr-3 border-t border-sep-row" /> : null}
      <button
        // 按压统一（移动端动效批）：行档 0.98（§19 scale 独立属性，transition 显式列出）。
        className="flex w-full cursor-pointer items-center gap-3 py-2.5 text-left transition-[scale,background-color] duration-[var(--duration-fast)] active:scale-[0.98]"
        onClick={() => focusInstance(row.candidate)}
        type="button"
      >
        {activityRowIcon(row.candidate)}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            {/* 行形 = §4.8 统一槽位：图标列（设置同规格）+ 名 + 行尾簇（置顶 pin + 状态
                圆点 + 时间）——行首裸状态点退役，紫底「置顶」文字徽章退役（pin
                图标单源 InstanceRowTrail）。 */}
            <span
              className={`min-w-0 flex-1 truncate text-subhead font-semibold ${
                row.settled ? "text-ink-3" : "text-ink-1"
              }`}
            >
              {row.candidate.displayName}
            </span>
            {/* 已了结命中：行形态同构降饱和 + 无状态点，行尾「N 天前了结」弱标
                （与桌面已了结折叠组同一单源形态，session-attention.md §3.3）。 */}
            <InstanceRowTrail
              dotClassName={row.settled ? undefined : statusToV2DotClass(row.candidate.status)}
              pinned={row.pinned}
              time={
                row.settled
                  ? t("workbench.settledAgo", {
                      time: relativeTime(row.candidate.settledAt ?? "", t),
                    })
                  : relativeTime(row.candidate.updatedAt ?? row.candidate.createdAt ?? "", t)
              }
              timeClassName={`flex-none text-caption ${row.settled ? "text-ink-3" : "text-ink-2"}`}
            />
          </span>
          {/* 副行（D14：subtitle=lastCommand/lastAssistantMessage + 项目 chip）——
              图标列独立后不再需要 24px 缩进对齐。 */}
          {row.candidate.subtitle ? (
            <span
              className={`mt-0.5 flex items-center gap-1.5 pr-1 text-caption ${
                row.settled ? "text-ink-3" : "text-ink-2"
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{row.candidate.subtitle}</span>
              <span className="flex-none rounded-pill bg-elevated2 px-2 py-0.5 text-micro font-semibold text-ink-2">
                {row.candidate.ref.projectName}
              </span>
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );

  const renderProjectRow = (row: ProjectOverviewRow, index: number) => (
    <div key={row.name}>
      {/* 分隔线不覆盖行首图标列（iOS grouped list 惯例，2026-12-04 全站统一）：从文字列
          起（`.sicon` 29 + gap 12 = 41），右端贴卡缘（-mr-3 吃掉卡 px-3）。 */}
      {index > 0 ? <div className="ml-[41px] -mr-3 border-t border-sep-row" /> : null}
      <button
        // 按压统一（移动端动效批）：行档 0.98（§19 scale 独立属性，transition 显式列出）。
        className={`flex w-full cursor-pointer items-center gap-3 py-2.5 text-left transition-[scale,background-color] duration-[var(--duration-fast)] active:scale-[0.98] ${
          rowCtx.pointFor(row.name) ? PROJECT_ROW_TRIGGER_RING : ""
        }`}
        onClick={() => {
          // 长按后的合成 click 抑制（useLongPressActions 契约：onClick 首行 guardClick）。
          if (longPress.guardClick()) return;
          openProject(row.name);
        }}
        onContextMenu={(e) => rowCtx.openAt(row.name, e)}
        type="button"
        {...longPress.bind(row.name)}
      >
        {/* 行首图标 = 设置页同规格（`.sicon` 29px 彩色方块 + 17px 白 fill 字形）：图标只
            表达「这一行属于哪类」，不携带状态（settings-dialog rowIcon 契约）。 */}
        <span className="sicon" style={{ background: "var(--appicon-blue)" }}>
          <ShellIcon className="size-[17px]" name="project" weight="fill" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-semibold text-ink-1">{row.name}</span>
          <span className="mt-0.5 block truncate pr-2 text-caption text-ink-2">
            {row.instances.length > 0
              ? t("home.instanceRecent", {
                  count: row.instances.length,
                  name: row.latest?.displayName ?? "",
                  time: relativeTime(row.latest?.updatedAt ?? row.latest?.createdAt ?? "", t),
                })
              : t("home.idle")}
          </span>
        </span>
        {row.running > 0 ? (
          <span className="ml-auto flex-none rounded-pill bg-tint-green px-2 py-0.5 text-micro font-semibold text-success-text">
            ● {row.running}/{row.instances.length}
          </span>
        ) : row.instances.length > 0 ? (
          // 0 working 也显示 x/y（用户拍板 2026-10-15）：灰 x/y 保持总数可见。
          <span className="ml-auto flex-none rounded-pill bg-fill-search px-2 py-0.5 text-micro font-semibold text-ink-2">
            ● 0/{row.instances.length}
          </span>
        ) : (
          // 0 实例：— 优于 0/0（用户反馈 2026-10-15）。
          <span className="ml-auto flex-none rounded-pill bg-fill-search px-2 py-0.5 text-micro font-semibold text-ink-2">
            —
          </span>
        )}
      </button>
      {/* §3.2 行操作菜单（锚定浮卡单源，长按/右键同构桌面）：anchor 受控于 rowCtx，
          点外部收起回调 rowCtx.close；「打开」= 行点击等效导航。 */}
      <ProjectRowMenu
        anchor={rowCtx.pointFor(row.name)}
        onClose={rowCtx.close}
        onDelete={() => flow.startDelete(row)}
        onOpen={() => openProject(row.name)}
        onRename={() => flow.startRename(row)}
      />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* iOS 26 顶部导航（design_spec §7.6）：大标题入滚动内容，滚过导航行后收缩为
          inline 标题 + 导航行玻璃浮现；右侧 ➕/⚙ 共享一块玻璃胶囊动作组。 */}
      <MobileNavBar
        actions={
          <NavActionGroup>
            <NavActionButton aria-label={t("home.createProjectAria")} onClick={openCreate}>
              <ShellIcon className="size-5" name="plus" />
            </NavActionButton>
            <NavActionButton
              aria-label={t("nav.settings")}
              onClick={() => void navigate({ to: "/settings" })}
              // 触屏无 hover，defaultPreload:"intent" 覆盖不到按钮式导航——按下即预取
              // 设置路由 chunk（懒路由，冷加载是「打开设置先黑屏」的主因之一）。
              onPointerDown={() => void router.preloadRoute({ to: "/settings" })}
            >
              <ShellIcon className="size-5" name="settings" />
            </NavActionButton>
          </NavActionGroup>
        }
        materialVisible={materialVisible}
        showTitle={titleVisible}
        title={t("nav.projects")}
      />

      {/* 滚动容器 = glisse ScrollArea（bar 深度 = 导航行 + safe-area）：内容滚到导航行背后
          由 glisse 的 progressive blur + fade 软化，栏下缘无硬边（2026-12-02 四轮优化点①）。 */}
      <MobileNavScrollArea ref={scrollRef}>
        <div className="pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
          <LargeTitleHeading>{t("nav.projects")}</LargeTitleHeading>

          {/* 搜索框（原型 .search）：AppSearchField 单源（与插件/全局文件页同一搜索框，第十一轮复验
           跨页统一）。margin-top 统一 10px（2026-09-29 真机反馈：三页原型页私值 8/12/10 各异，
           切换底部导航时搜索框跳动——跨页一致优先，三页统一 mt-2.5，文件页同为 10px）。
           搜索随大标题一起滚出（iOS 大标题页 hidesSearchBarWhenScrolling 默认行为）。 */}
          <AppSearchField
            ariaLabel={t("home.searchPlaceholder")}
            className="mx-4 mt-2.5"
            onValueChange={setQuery}
            placeholder={t("home.searchPlaceholder")}
            value={query}
          />
          {!isLoaded && isError ? (
            // 错误态（批 2 收敛）：overview 失败原永驻骨架（isLoaded success-only 语义）——
            // 用户只看到无限加载。轮询 refetchInterval 在场，错误自愈后自动回内容，不加重试钮。
            <div className="mx-4 mt-[18px]">
              <ResourceStatePanel
                message={error?.message}
                title={t("workbench.overviewLoadFailed")}
                tone="danger"
              />
            </div>
          ) : null}
          {!isLoaded && !isError ? (
            // 首载骨架（§6.12o 容器壳 + 真机反馈 2026-10-10 消化）：mirror 真实两段逐行垫壳
            // （活动卡 品牌件+名+行尾簇 / 项目卡 30×30 徽章+名副+右徽章）——原 ListRowSkeleton 双条
            // + 行 px-3 与卡壳 px-3 叠加双重内缩 + 行形不符（右 square 方块 vs 真实徽章条），
            // 加载完跳变大。
            <div aria-hidden="true">
              <div className="mx-4 mt-[18px] rounded-xl bg-elevated px-3 py-1">
                {[0, 1, 2].map((i) => (
                  <div key={i}>
                    {i > 0 ? <div className="ml-[41px] -mr-3 border-t border-sep-row" /> : null}
                    <div className="flex items-center gap-3 py-2.5">
                      {/* 行形垫壳：行首 `.sicon` 29px 方块 + 名 + 右尾（点+时间）条 */}
                      <span className="skeleton-shimmer h-[29px] w-[29px] shrink-0 rounded-tile" />
                      <span className="skeleton-shimmer h-4 w-28 rounded" />
                      <span className="ml-auto skeleton-shimmer h-3 w-10 shrink-0 rounded" />
                    </div>
                  </div>
                ))}
              </div>
              <div className="mx-4 mb-1.5 mt-[18px]">
                <span className="skeleton-shimmer block h-3 w-16 rounded" />
              </div>
              <div className="mx-4 rounded-xl bg-elevated px-3 py-0.5">
                {[0, 1, 2].map((i) => (
                  <div key={i}>
                    {i > 0 ? <div className="ml-[41px] -mr-3 border-t border-sep-row" /> : null}
                    <div className="flex items-center gap-3 py-2.5">
                      <span className="skeleton-shimmer h-[29px] w-[29px] shrink-0 rounded-tile" />
                      <span className="min-w-0 flex-1">
                        <span className="skeleton-shimmer block h-4 w-32 rounded" />
                        <span className="skeleton-shimmer mt-0.5 block h-3.5 w-40 rounded" />
                      </span>
                      <span className="skeleton-shimmer h-4 w-9 shrink-0 rounded-pill" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {isLoaded && projectNames.length === 0 ? (
            <p className="p-6 text-center text-subhead text-ink-2">
              {t("workbench.globalOverviewEmpty")}
            </p>
          ) : null}

          {/* 全局活动段（原型 .sec「全局活动」+ .gcard；统计与底部文字按钮已删，折叠入口
            收进标题行右侧 chevron） */}
          {projectNames.length > 0 ? (
            <>
              {/* 展开/收起入口在标题行整行（2026-12-02 真机反馈②）；搜索中强制展开、
                无 chevron。expanded 含 pending 审批常驻展开态，chevron 旋转随实际状态。 */}
              <SectionHeader
                expanded={activityExpanded || approvals.length > 0}
                interactive={activityRows.length > 0 && !searching}
                label={t("home.globalActivity")}
                onToggle={() => setShowAllActivity((prev) => !prev)}
              />
              {/* 卡片外层也参与折叠：无审批行且收起时整卡（含边框）完全消失，不留一条空框。
                有 pending 审批时审批行常驻——action-required 警报不随列表折叠隐藏。 */}
              <CollapsibleRows expanded={activityExpanded || approvals.length > 0}>
                <div className="mx-4 rounded-xl bg-elevated px-3 py-1">
                  {/* 审批行（原型 02 .ap-row tint-orange，pending=0 隐藏）：入口①（§6.4）。 */}
                  {approvals.length > 0 ? (
                    <button
                      // 按压统一（移动端动效批）：行档 0.98（§19 scale 独立属性，transition 显式列出）。
                      className="ap-row w-full cursor-pointer transition-[scale,background-color] duration-[var(--duration-fast)] active:scale-[0.98]"
                      onClick={openApprovals}
                      type="button"
                    >
                      <ShellIcon className="h-[15px] w-[14px] flex-none" name="warning-triangle" />
                      <span className="tx">
                        {t("approvals.rowLabel", { count: approvals.length })}
                      </span>
                    </button>
                  ) : null}
                  <CollapsibleRows expanded={activityExpanded}>
                    {activityRows.length === 0 ? (
                      <p className="py-3 text-center text-footnote text-ink-2">
                        {t("home.noActivity")}
                      </p>
                    ) : (
                      activityRows.map((row, index) => renderActivityRow(row, index))
                    )}
                  </CollapsibleRows>
                </div>
              </CollapsibleRows>
            </>
          ) : null}

          {/* 项目段（原型 .sec「项目」+ .pj-row 列表）；标题行统计与底部文字按钮删除，
            展开/收起收进右侧蓝色 chevron（2026-12-02 四轮优化点②）。 */}
          {projectNames.length > 0 ? (
            <>
              <SectionHeader
                expanded={projectsExpanded}
                interactive={projectRows.length > 0 && !searching}
                label={t("nav.projects")}
                onToggle={() => setShowAllProjects((prev) => !prev)}
              />
              {/* 行操作失败呈现（onSettled invalidate 后仍以此卡表达失败态；project-setup 同款）。 */}
              {rowActionError ? (
                <p className="mx-4 mb-3 rounded-2xl border border-error/30 bg-error/10 px-4 py-3 text-sm text-error">
                  {rowActionError.message}
                </p>
              ) : null}
              {projectRows.length > 0 ? (
                <CollapsibleRows className="mx-4" expanded={projectsExpanded}>
                  <div className="rounded-xl bg-elevated px-3 py-0.5">
                    {projectRows.map((row, index) => renderProjectRow(row, index))}
                  </div>
                </CollapsibleRows>
              ) : null}
            </>
          ) : null}
        </div>
      </MobileNavScrollArea>
      {createProjectDialog}
      {/* §3.2 重命名流转：running>0 先影响提醒（关闭全部实例 · 历史保留归属更新），「继续」
          → 03w2 预填输入（RenameDialog 单源；siblings = 其余项目名做重名校验）。 */}
      <RenameDialog
        initialName={flow.renameRow?.name ?? ""}
        onOpenChange={(open) => {
          if (!open) flow.closeRenameDialog();
        }}
        onSubmit={flow.submitRename}
        open={flow.renameDialogOpen}
        siblings={projectNames.filter((name) => name !== flow.renameRow?.name)}
      />
      <ProjectRenameImpactDialog
        instanceCount={flow.renameRow?.instances.length ?? 0}
        onContinue={() => flow.closeImpact(true)}
        onOpenChange={(open) => {
          if (!open) flow.closeImpact(false);
        }}
        open={flow.renameImpactOpen}
        projectName={flow.renameRow?.name ?? ""}
        runningCount={flow.renameRow?.running ?? 0}
      />
      <ProjectDeleteDialog
        instanceCount={flow.deleteRow?.instances.length ?? 0}
        onConfirm={flow.handleDeleteDialog}
        open={flow.deleteRow !== null}
        projectName={flow.deleteRow?.name ?? ""}
        projectPath={flow.deleteRow?.path ?? ""}
        runningCount={flow.deleteRow?.running ?? 0}
      />
      <MobileApprovalSheet
        approvals={approvals}
        onOpenChange={(next) => {
          if (!next) closeApprovals();
        }}
        onOpenSession={(projectName, sessionId) => {
          void navigate({
            from: "/projects",
            params: { key: projectName, id: sessionId },
            to: "/projects/$key/session/$id",
          });
        }}
        open={approvalsOpen}
      />
    </div>
  );
}
