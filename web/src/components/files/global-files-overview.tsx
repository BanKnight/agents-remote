import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useQuery } from "@tanstack/react-query";

import { listRootFiles } from "../../api/client";
import { useIsMobile } from "../../lib/use-is-mobile";
import { useT } from "../../i18n";
import { AppSearchField } from "../shell/app-search-field";
import { ShellIcon } from "../shell/icons";
import { MOBILE_NAV_SCROLLER_BAR, MOBILE_NAV_SCROLLER_BLEED } from "../shell/mobile-nav-bar";
import { countsAsRunning } from "../shell/shell-primitives";
import {
  workbenchFilesSearchFocusRequestAtom,
  workbenchLastProjectAtom,
} from "../../routes/workbench-model";
import { useGlobalInstanceCandidates } from "../workbench/instance-area";
import { relativeTime } from "../workbench/history-list";
import { FileCrumb } from "./file-crumb";
import { FilesPanel, rootDisplayName } from "./file-browser";
import { CollapsibleSearchRow } from "../shell/collapsible-search";
import { type CardDragStartHandler } from "../workbench/drag-source";

/**
 * 10m pin① 作用域分段（原型 mac-files-global :66：mhead 行内右端 280px 胶囊，h1 左 / seg4 右 /
 * ＋ 最右）——桌面 mainPage 由调用方装配进 header（MainPageShell actions 位），本组件不再自渲
 * 满宽第二行（v1.6 真机反馈「桌面全局文件布局与原型差别巨大」：满宽 seg4 把内容区整体下推，
 * 两段 572px 宽与原型 280px 胶囊相去甚远）。页内切服务器根 / 全局记忆项目（workbenchLastProjectAtom，
 * 与工作台/插件页同源）；span 键盘可达（Enter/Space），与右栏 Inspector seg4 同构。
 */
export function FilesScopeSeg({
  currentPath,
  onPathChange,
}: {
  /** 受控 cwd（空串 = 服务器根；非空 = 项目名/项目内路径） */
  currentPath?: string;
  onPathChange?: (path: string) => void;
}) {
  const { t } = useT();
  const [lastProject] = useAtom(workbenchLastProjectAtom);
  const inProject = (currentPath ?? "") !== "";
  return (
    <div aria-label={t("plugins.scopeAria")} className="seg4 mx-0 w-[280px]" role="tablist">
      <span
        aria-selected={!inProject}
        className={`cursor-pointer ${!inProject ? "on" : ""}`}
        key="global"
        onClick={() => onPathChange?.("")}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onPathChange?.("");
          }
        }}
        role="tab"
        tabIndex={0}
      >
        {t("plugins.scopeGlobal")}
      </span>
      <span
        aria-selected={inProject}
        className={`cursor-pointer ${inProject ? "on" : ""}`}
        key="project"
        onClick={() => {
          if (lastProject) onPathChange?.(lastProject);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (lastProject) onPathChange?.(lastProject);
          }
        }}
        role="tab"
        tabIndex={0}
      >
        {lastProject
          ? t("plugins.scopeProject", { name: lastProject })
          : t("plugins.scopeProjectEmpty")}
      </span>
    </div>
  );
}

/**
 * 全局文件总览共享主体（设计 workbench-stable-refactor Phase 4）。桌面活动栏 [文件] → /files 左栏 +
 * 移动 /files 一级页共用，结束「两端各自改各自」双写。
 *
 * 主体 = `<FilesPanel enablePreview={false}/>`（根目录列所有项目，进入项目子目录切可写
 * files，复用 resolveRootBrowseTarget 派生 projectName）。外壳（标题、底部 nav）由调用方提供：
 * 桌面 WorkbenchShell leftPanelTitle；移动 MobileNavBar（大标题收缩态）。
 *
 * 点文件透出 `onOpenFile(projectName, path)`（FilesPanel 内部 effectiveProjectName 派生）→ 调用方开
 * file tab（桌面中栏 / 移动浮窗 /files/file/$，Phase 3 全路径 tabId 去重）。
 *
 * M10 用户反馈⑥：移动端对齐 10-tab-files-global——根层 FilesPanel 走 globalCard 卡形态（项目行 =
 * 徽章 + 统计副行 + live 尾标；散文件行 = mono 名 + tm），统计从 overview candidates 按项目聚合
 * （与项目 Tab 同 query key，dedupe 零额外网络）；子目录层与桌面保持 ListRow 通用行（10-tab 卡形态
 * 只描述根层总览；桌面原型 10-mac 是另一形态）。
 */
export function GlobalFilesOverview({
  currentPath,
  onPathChange,
  onOpenFile,
  onCardDragStart,
  variant = "panel",
  leading,
}: {
  /** 受控 cwd（调用方持久化记忆；未传退 FilesPanel 内部 state，桌面保持现状）。路径不存在回退由 FilesPanel 侧查 files.error 处理。 */
  currentPath?: string;
  onPathChange?: (path: string) => void;
  onOpenFile: (projectName: string, path: string) => void;
  /** 拖动源启动（文件行拖到中栏开 tab，透传 FilesPanel → FileEntryList）。undefined 退纯点击（移动）。 */
  onCardDragStart?: CardDragStartHandler;
  /**
   * 页面形态（§6.12j 批次 4，10m）：page = 桌面 main 整页（作用域 seg4 + ⌘F 角标 + 根层
   * 分组卡）；panel = 左栏粘性文件语境（默认，通用树形态）。移动（useIsMobile）不传 variant，
   * 根层卡形态照旧走 isMobile 分支（10-tab）。
   */
  variant?: "page" | "panel";
  /** 滚动内容顶部插槽（透传 FilesPanel，design_spec §7.6 移动大标题用）。默认 undefined。 */
  leading?: ReactNode;
}) {
  const { t } = useT();
  const isMobile = useIsMobile();
  const pageMode = variant === "page";
  // 卡形态统计源：与项目 Tab 同 ["overview"] query（dedupe 零额外网络；10s refetchInterval 同步受益）。
  // isLoaded 供 globalCard.pending：candidates 未就绪时 FilesPanel 保持骨架（防三段翻转，见 prop 注释）。
  const { candidates, isLoaded } = useGlobalInstanceCandidates({ kind: "global" });
  // 根 listing 元数据（rootPath → crumb 根段真实目录名）：与 FilesPanel 同 key 同 fn，
  // React Query 缓存共享零额外网络（v1.6 真机反馈：根名不硬编码，读服务器真相）。
  const { data: rootListing } = useQuery({ queryKey: ["root", "files"], queryFn: listRootFiles });
  const [filter, setFilter] = useState("");
  // v1.6 移动搜索收缩（files-global-tab ①：行2 = 地址框 + 收缩搜索钮单行，不再常驻展开
  // 搜索行；点按展开 = 03x 全宽过滤）。桌面（panel/page）保持常驻 AppSearchField 不变。
  const [searchOpen, setSearchOpen] = useState(false);
  // ⌘F（spec §10.2，10m pin④）聚焦搜索框：计数器信号递增即 focus（桌面 main 整页态由
  // use-workbench-shortcuts gate 后 bump；移动/其他入口不 bump）。
  const searchFocusRequest = useAtomValue(workbenchFilesSearchFocusRequestAtom);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 仅响应递增沿：atom 是全局持久值，切走再切回（remount）时 effect 重放旧值，
  // `> 0` 判定会非预期自动聚焦（code/perf review 2026-09-22）——记录已消费值，只 focus 递增。
  const lastFocusRequest = useRef(0);
  useEffect(() => {
    if (searchFocusRequest > lastFocusRequest.current) {
      lastFocusRequest.current = searchFocusRequest;
      searchInputRef.current?.focus();
    }
  }, [searchFocusRequest]);

  // 10-tab 卡形态的项目统计（移动一级页 / 桌面 mainPage 10m）：instances/running + 最近活动
  // label（按项目聚合）；左栏 panel 态保持通用 ListRow 树（250px 窄栏塞卡态过挤）。
  const globalOverview = useMemo(() => {
    return isMobile || pageMode ? buildGlobalOverview(candidates, t) : undefined;
  }, [isMobile, pageMode, candidates, t]);

  // 移动一级页：地址栏（FileCrumb）+ 搜索钮行。与大标题同处滚动内容，排在标题**之后**
  // （iOS Files 节奏：标题在上、地址栏/搜索在下；2026-12-02 真机反馈「地址栏比标题高」——
  // 此前本行在导航行下方、大标题在滚动内容内，顺序颠倒）。
  const mobileHeaderRow =
    isMobile && !pageMode ? (
      <div className="mx-[var(--row-inset)] mt-2.5 flex items-center gap-1.5">
        {searchOpen ? (
          /* 展开态 = CollapsibleSearchRow 单源（AppSearchField + ✕；与插件页/工具 chip 同构）。
              ⌘F 聚焦为桌面 gate（移动不 bump），searchInputRef 留在下方桌面常驻分支；
              移动展开态 autoFocus 即满足聚焦。 */
          <CollapsibleSearchRow
            onChange={setFilter}
            onClose={() => {
              setSearchOpen(false);
              setFilter("");
            }}
            placeholder={t("files.searchPlaceholder")}
            value={filter}
          />
        ) : (
          <>
            {/* 地址框 = FileCrumb 单源（v1.6 升格 34px/13px/r10）：根段图标 =
              project（SF 名 folder 形状）；服务器根态 segments=[]，根名 = 真实根目录
              basename（rootPath 未回退「服务器根」）。 */}
            <FileCrumb
              onNavigate={(path) => onPathChange?.(path)}
              rootLabel={rootDisplayName(rootListing?.rootPath, t("files.rootDirectory"))}
              segments={currentPath ? currentPath.split("/") : []}
            />
            <button
              aria-label={t("files.searchPlaceholder")}
              className="obtn srch cursor-pointer"
              onClick={() => setSearchOpen(true)}
              type="button"
            >
              <ShellIcon aria-hidden="true" name="magnifyingglass" />
            </button>
          </>
        )}
      </div>
    ) : null;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      /* 面密度档（design_spec §7.9）：L1 全屏页 / 手机全屏面 = page；桌面左栏 panel 态不挂，
         保持面板档。根层卡、子目录行、散文件行同档——避免同屏跨档混排。 */
      data-density={pageMode || isMobile ? "page" : undefined}
    >
      {/* 搜索：移动 = 地址栏 + 收缩搜索钮行（v1.6 files-global-tab ①），随大标题滚走（见
          mobileHeaderRow）；桌面 = 常驻 AppSearchField（38px/r12 移动档 / 34px/r10 桌面档）+ page
          态 ⌘F 角标不变。 */}
      {/* nav 避让移交 FilesPanel 滚动内容末尾 spacer（v1.6.2）：此前本容器 max-lg pb 在 nav
          上方截断滚动链，虽消了死角，但内容永远进不了浮动玻璃胶囊背后 → 玻璃无内容可透视，
          与项目/插件 L1 页观感不一致（用户 2026-12-01 真机反馈）。现滚动链全高（内容可从
          胶囊背后滚过 = iOS 透视感），spacer 计入 scrollHeight 保证任何内容高都可滚动、尾行
          不被遮挡（无死角）。 */}
      {/* 移动档无上内距：滚动容器顶 = 导航行底（44px），大标题自带 pt-1——与项目/插件 L1
          同构；曾有 pt-2.5 造成 44–54px 不可滚的 10px 带（design review P2-1）。地址栏行的
          间距由 mobileHeaderRow 的 mt-2.5 承担。 */}
      {/* 横向内距单源（2026-12-05 列表单源）：滚动盒通铺到屏幕缘（overlay 滚动条贴缘，
          iOS 惯例），内容内距**不再**由容器 padding 承担——容器零水平 padding，改由面档
          `--row-inset`（page 移动 16 / 桌面 20）单点决定：文件行/组标签/页脚自带 padding，
          大标题与地址栏行各自包一层 px-[var(--row-inset)]，搜索框走 mx-[var(--row-inset)]。
          曾经的「容器 px-4 + 行内距」双层叠加会让图标 x 从 16 漂到 32（用户 2026-12-05
          真机反馈「外边距做法不要变来变去」的根因）。 */}
      <div className="flex min-h-0 flex-1 flex-col lg:gap-3 lg:pt-3">
        {isMobile && !pageMode ? null : (
          <AppSearchField
            ariaLabel={t("files.searchPlaceholder")}
            /* 横向内距由面档承担（--row-inset：page 16 / 桌面 20），容器零 padding——
               列表行、组标签、搜索行同一条内距源（2026-12-05 列表单源，消除双层内距）。 */
            className="mx-[var(--row-inset)] shrink-0"
            onValueChange={setFilter}
            placeholder={t("files.searchPlaceholder")}
            ref={searchInputRef}
            trailing={
              pageMode ? (
                <span aria-hidden="true" className="flex-none text-micro text-ink-3">
                  ⌘F
                </span>
              ) : undefined
            }
            value={filter}
          />
        )}
        <FilesPanel
          filter={filter}
          initialPath=""
          currentPath={currentPath}
          onPathChange={onPathChange}
          enablePreview={false}
          onOpenFile={onOpenFile}
          onCardDragStart={onCardDragStart}
          // 项目统计仅根层（10-tab 原型描述的就是根层总览）：子目录层不传 → FilesPanel
          // 走 FileTreeRows 的 .setrow 行（行内 rename input 所在路径——根层统计分支无
          // 编辑 UI，code review 2026-09-22 修 rename 回归）。根层已同用 plain 行原语，
          // 统计只作行数据（副行 / .mt 计数），不再是另一套卡形态。
          globalCard={
            (currentPath ?? "") === ""
              ? { overview: globalOverview ?? {}, pending: !isLoaded }
              : undefined
          }
          // v1.6 移动：地址栏行（FileCrumb + 收缩搜索钮）经 leading 排在大标题之后进滚动
          // 内容，FilesPanel 内部地址栏行隐藏防双 crumb（桌面零变化）。
          hideCrumbHeader={isMobile && !pageMode ? true : undefined}
          // 滚动内容顶部插槽：大标题（调用方 leading）在上、地址栏/搜索行在下（iOS Files 节奏）。
          leading={
            <>
              {/* 大标题 / 地址栏行自带面档内距（容器零 padding，滚动条贴屏幕缘保留）。 */}
              {leading ? <div className="px-[var(--row-inset)]">{leading}</div> : null}
              {mobileHeaderRow}
            </>
          }
          // 移动档滚动容器盒通铺到屏幕缘（滚动条贴缘，见上方 wrapper 注释），内容边距
          // 16px 由滚动内容侧承担。
          // MOBILE_NAV_SCROLLER_BLEED：滚动器穿透导航行 + safe-area 顶带到物理顶
          // （内容从玻璃材质背后穿过 = iOS 透视感，2026-12-02 三条优化点①；内容起点
          // 仍在行底）。桌面/panel 态不加。
          scrollerClassName={isMobile && !pageMode ? MOBILE_NAV_SCROLLER_BLEED : undefined}
          scrollerBar={isMobile && !pageMode ? MOBILE_NAV_SCROLLER_BAR : "0px"}
        />
      </div>
    </div>
  );
}

/** 10-tab 项目统计聚合：instances/running 计数 + 最新活动相对时间 label（副行/live 数据源）。 */
function buildGlobalOverview(
  candidates: ReturnType<typeof useGlobalInstanceCandidates>["candidates"],
  t: ReturnType<typeof useT>["t"],
): Record<string, { instances: number; running: number; latestLabel: string }> {
  const stats = new Map<string, { instances: number; running: number; latestAt: string }>();
  for (const c of candidates) {
    const name = c.ref.projectName;
    const stat = stats.get(name) ?? { instances: 0, running: 0, latestAt: "" };
    stat.instances += 1;
    if (countsAsRunning(c.type, c.status)) stat.running += 1;
    const at = c.updatedAt ?? c.createdAt ?? "";
    if (at > stat.latestAt) stat.latestAt = at;
    stats.set(name, stat);
  }
  return Object.fromEntries(
    [...stats].map(([name, s]) => [
      name,
      {
        instances: s.instances,
        running: s.running,
        latestLabel: s.latestAt ? relativeTime(s.latestAt, t) : "",
      },
    ]),
  );
}
