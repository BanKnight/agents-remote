import { Fragment, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom } from "jotai";

import { usePinnedSessions } from "../../hooks/pinned-sessions";
import { useT } from "../../i18n";
import {
  stickyWorkbenchSearch,
  workbenchCreateMenuOpenAtom,
  useWorkbenchNavigate,
  useWorkbenchRouteContext,
} from "../../routes/workbench-model";
import { RenameDialog } from "../files/rename-dialog";
import { PhosphorIcon } from "../shell/phosphor-icon";
import { ShellIcon } from "../shell/icons";
import { IconTile } from "../shell/icons/icon-tile";
import {
  ProjectDeleteDialog,
  ProjectRenameImpactDialog,
  ProjectRowMenu,
  PROJECT_ROW_TRIGGER_RING,
  useProjectRowFlow,
} from "../shell/project-row-actions";
import { useCreateProjectDialog } from "../shell/project-setup";
import { useLongPressActions, useRowContextMenu } from "../ui/action-menu";
import { ChatOverview } from "./chat-overview";
import type { CardDragStartHandler } from "./drag-source";
import {
  AllSessionsGroupedList,
  buildProjectRows,
  useGlobalInstanceCandidates,
} from "./instance-area";
import {
  CollapsibleRows,
  groupHeaderIconButtonClasses,
  ListRowSkeleton,
} from "../shell/shell-primitives";
import { HistoryList } from "./history-list";
import { SessionModeTabs } from "./mobile-workbench";

/**
 * 桌面合并 Sidebar（§6.12k，第十一轮问题 2：4 列 → 3 列，对齐 05/04/05g/05c/07m/09m/10m
 * 原型恒定 side 单栏）。自上而下：
 *
 * 1. **项目组**（可折叠分组，2026-12-07 反馈⑤）：ghead「项目」+ chevron（折叠项目行；
 *    标题行高 20px「第一行同线」不变量不破）+ plus（新建项目）+ 折叠左栏；项目 srow2 行
 *    （folder 图标 + 名 + `live ● N` 运行数 / `live off —`；当前项目行 selrow 600）。点行 =
 *    切项目（05 语义：原型无 [项目]/[工作台] 一级导航项，项目行即导航）；右键 / 触屏长按 =
 *    项目行菜单（v1.5 §3.2 批6：打开 / 重命名… / 删除…，ProjectRowMenu + 重命名/删除流转）。
 * 2. **会话区 = 永远按项目分组的可折叠列表**（2026-12-07 反馈⑤：「项目/全部」seg4 切换退役，
 *    只保留全部；分组逻辑不变）：AllSessionsGroupedList（05g 形态单源）。组头 = `.ghead` 行
 *    （标题 13/600 panel 档 + 前导 chevron 折叠）+ 20×20 无底图标按钮（该项目历史 / 新建
 *    会话，⌘N 走 workbenchCreateMenuOpenAtom + 目标项目派生）。会话行可拖入中栏分窗
 *    （2026-12-16 恢复；onCardDragStart 由 WorkbenchContent 单一实例透传）。
 * 3. **历史视图**（组头「历史」进入）：ghead「会话历史 · <项目名>」+ 20×20 返回箭头，
 *    主体 = HistoryList（该项目）。与分组列表互斥；进入项目 = 退出历史视图。
 * 4. global scope 一级会话页：SessionModeTabs（Agent/Chat）+（chat 模式 → ChatOverview）。
 * 5. 审批入口 = 状态栏审批段（StatusBar `.sbar` 内 ApprovalPopover，Mac/iPad 同构；
 *    v1.5 批 7 spec §9:328 Sidebar 审批橙行退役，本组件不再承载审批订阅/渲染）。
 * 6. **footnav 三项**（全局文件/插件/设置，active .on）：4 目的地导航退役后的唯一一级导航
 *    （07m/09m/10m 原型 footnav 三项）。
 *
 * 挂点：WorkbenchShell `sidebar` prop（grid 第 0 列 aside，仅 ≥lg 渲染）。移动端不消费本组件。
 */
export function WorkbenchSide({
  closeInstance,
  onCardDragStart,
  onCollapseLeft,
}: {
  closeInstance: (sessionId: string, type: "agent" | "terminal") => void;
  /** 会话行拖拽启动（WorkbenchContent onCardDragStart 单一实例）；缺省 = desktopMainPage 无落点，
   * 行不可拖（有源无落点的死线，见 WorkbenchRoute）。 */
  onCardDragStart?: CardDragStartHandler;
  onCollapseLeft: () => void;
}) {
  const { t } = useT();
  // leftMode 默认 "auto"（URL 省略 = auto 语义；WorkbenchRoute 解构默认同口径——focus 路由
  // derive 继承透传不写键，side 直读 context 需自带默认）。
  const { scope, focusId, leftMode = "auto", rightTab, tab, mode } = useWorkbenchRouteContext();
  const navigate = useWorkbenchNavigate();
  const navigateRoute = useNavigate();
  const { openCreate, dialog } = useCreateProjectDialog();
  // 项目行 + 「全部」视图数据（单一 overview 管道，与 StatusBar/InstanceArea dedupe 零额外请求）。
  const { candidates, projectNames, isLoaded } = useGlobalInstanceCandidates({ kind: "global" });
  // 「全部」视图置顶数据（与 candidates 同级并发，settled gate 防置顶组后到跳变——
  // AllSessionsGroupedList 同口径）。
  const { pinned, isLoaded: pinnedLoaded } = usePinnedSessions();

  const isProject = scope.kind === "project";
  // 历史视图（2026-12-07 反馈⑤）：从任一项目组头的「历史」进入**该项目**的历史；返回按钮
  // 回分组列表。原 seg4「全部」段提供的跨项目历史入口随 seg4 一并退役（明确记录）。
  const [historyProject, setHistoryProject] = useState<string | null>(null);
  // 项目段折叠（组头可折叠）：默认展开、不持久化。
  const [projectsExpanded, setProjectsExpanded] = useState(true);

  const sessionPage = scope.kind === "global" && leftMode === "auto";
  const chatMode = sessionPage && mode === "chat";

  // 历史是「某项目」的临时视图：切 scope / 会话模式 / 左栏模式必须退出——否则侧栏一直
  // 挂着旧项目的历史（重命名 / 删除后甚至指向已不存在的项目，HistoryList 落入加载失败态）。
  const scopeKey = isProject ? scope.key : null;
  useEffect(() => {
    setHistoryProject(null);
  }, [scope.kind, scopeKey, leftMode, mode]);
  // 项目从列表消失（删除 / 重命名 / 外部移除）时一并退出历史态。
  useEffect(() => {
    setHistoryProject((current) =>
      current !== null && isLoaded && !projectNames.includes(current) ? null : current,
    );
  }, [isLoaded, projectNames]);
  // chat 模式优先于历史：历史分支不能吞掉 global 的 Chat 视图（复位 effect 兜底清 state，
  // 这里避免切换那一帧仍渲染历史）。
  const activeHistoryProject = chatMode ? null : historyProject;
  // 进入历史时清 ⌘N 脉冲：历史视图没有组头认领 atom，残留会在返回分组列表时自弹创建菜单。
  const setCreateMenuOpen = useSetAtom(workbenchCreateMenuOpenAtom);
  const openHistory = (name: string) => {
    setCreateMenuOpen(false);
    setHistoryProject(name);
  };

  // 项目行运行数（live ● N）：buildProjectRows 单源（与移动项目页同函数），消费 running 子集。
  const projectRows = useMemo(
    () => buildProjectRows(candidates, projectNames),
    [projectNames, candidates],
  );

  // ── 项目行菜单（v1.5 §3.2 批6）：右键 / 触屏长按 → ProjectRowMenu → 行操作流转单源
  // hook（重命名影响提醒→预填输入 / 删除 getProject 补路径→确认，编排全在共享 hook）。
  // scope 兜底（review P2）：重命名/删除**当前打开**的项目后 scope.key 悬空会让中栏查询
  // 全 404——成功回调里命中当前 scope 时，rename 导航新名 / delete 退回 global。
  const flow = useProjectRowFlow({
    onDeleted: (name) => {
      if (isProject && scope.key === name) {
        void navigate(
          { kind: "global" },
          undefined,
          stickyWorkbenchSearch({ rightTab, tab, leftMode, mode }),
        );
      }
    },
    onRenamed: (from, to) => {
      if (isProject && scope.key === from) {
        void navigate(
          { kind: "project", key: to },
          undefined,
          stickyWorkbenchSearch({ rightTab, tab, leftMode, mode }),
        );
      }
    },
  });
  // 行操作失败呈现（error 卡；下次 start 时 hook 内 reset）。
  const rowActionError = flow.renameMutation.error ?? flow.deleteMutation.error;
  // 右键/长按共用一份 ctx（per-row key 设计）；bind 内部只对 touch pointer 生效（iPad
  // 横屏触屏长按走桌面容器），鼠标路径无感。菜单锚定 = 各行内 pointFor(行名)（ActionMenu
  // 行级 contextMenuPoint 同法）。
  const rowCtx = useRowContextMenu();
  const longPress = useLongPressActions(rowCtx.openAt);

  // 切项目：sticky search 全维透传（GroupedProjectsList enterProject 同口径——navigate 整体
  // 替换 search，漏带即丢状态）。进项目同时退出历史视图（历史是项目内的临时态）。
  const enterProject = (name: string) => {
    setHistoryProject(null);
    void navigate(
      { kind: "project", key: name },
      undefined,
      stickyWorkbenchSearch({ rightTab, tab, leftMode, mode }),
    );
  };
  const allSettled = isLoaded && pinnedLoaded;

  // ── 实例区主体 ──────────────────────────────────────────────────────────────
  let body = null;
  if (activeHistoryProject !== null) {
    // 该项目历史（2026-12-07 反馈⑤：组头「历史」进入；返回 = 组头右侧 20×20 箭头按钮，
    // 与分组组头动作同档——不用 glisse Toolbar，理由见 SideGroupHeader 注释）。
    // HistoryList 根 flex-1 需要父级 flex-col + min-h-0 才吃得剩余高（§8 高度链）。
    // key = 项目名：换项目重挂（filter/search 随组件 state 重建，防 keepPreviousData 把
    // 旧项目条目投影到新语境）。
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="ghead my-1 shrink-0">
          <span className="tt min-w-0 flex-1 truncate">
            {t("workbench.historyGroupTitle", { name: activeHistoryProject })}
          </span>
          <button
            aria-label={t("workbench.historyBackAria")}
            className={groupHeaderIconButtonClasses}
            onClick={() => setHistoryProject(null)}
            title={t("workbench.historyBackAria")}
            type="button"
          >
            <ShellIcon className="size-4" name="chevron-left" />
          </button>
        </div>
        <HistoryList
          focusId={focusId}
          key={activeHistoryProject}
          projectName={activeHistoryProject}
        />
      </div>
    );
  } else if (chatMode) {
    // Chat 模式（global scope 深链语境）：全局会话列表（原左栏 body 迁入 side）。
    body = <ChatOverview />;
  } else {
    // 其余一律 = 按项目分组的会话列表（2026-12-07 反馈⑤：去「项目/全部」切换，只保留
    // 全部；分组逻辑不变）+ settled gate 防置顶组后到跳变。
    body = !allSettled ? (
      // §6.12o 形状换代：AllSessionsGroupedList = 置顶组 + 项目组头 + srow2 行
      //（action="meta" 对齐真实行的行尾簇槽位）。
      <ListRowSkeleton count={5} lines={1} marker={false} action="meta" />
    ) : candidates.length === 0 && projectNames.length === 0 ? (
      <div className="px-2 py-1 text-caption text-ink-3">{t("workbench.globalOverviewEmpty")}</div>
    ) : (
      <AllSessionsGroupedList
        candidates={candidates}
        closeInstance={closeInstance}
        createMenuTarget={isProject ? scope.key : null}
        onCardDragStart={onCardDragStart}
        onOpenHistory={openHistory}
        pinned={pinned}
        projectNames={projectNames}
      />
    );
  }

  return (
    <nav aria-label={t("nav.primaryAria")} className="side sidewin flex h-full w-full flex-col">
      {dialog}
      {/* ── 重命名/删除流转对话框（v1.5 §3.2 批6；菜单本体在各项目行内 pointFor 锚定） ── */}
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
      {/* ── 项目组 ── */}
      {/* 首行 ghead mt-0（覆写 .ghead 单源 margin-top 8，utilities > components 层序）：
          与 .side padding-top 6 配合（组头热区收 20px 后行高 20）= 首行中心 16 = 中栏
          tabstrip 中心（2026-09-29 真机反馈：第一行同一水平线拍板 + 组头热区 28→20）。 */}
      <div className="ghead mt-0 shrink-0">
        {/* 项目段 = 一个可折叠分组（2026-12-07 反馈⑤）：标题文字 + 小 chevron 包进 button
            （`aria-expanded`），组头行高仍是 20px（「第一行同线」不变量不破）。 */}
        <button
          aria-expanded={projectsExpanded}
          className="flex min-w-0 cursor-pointer items-center gap-1 text-left touch:relative touch:after:absolute touch:after:-inset-1 touch:after:content-['']"
          onClick={() => setProjectsExpanded((prev) => !prev)}
          type="button"
        >
          <span className="tt">{t("nav.projects")}</span>
          <ShellIcon
            className={`size-3 shrink-0 text-ink-3 transition-transform motion-reduce:transition-none ${
              projectsExpanded ? "rotate-90" : ""
            }`}
            name="chevron-right"
          />
        </button>
        {/* 「＋」= 容器式热区（同实例组头）：button 20px 热区 + 内层 span.plus 字形；
            ml-auto 补 .ghead .tt + .plus 相邻选择器断链（中间隔了热区 button）。 */}
        <button
          aria-label={t("home.createProjectAria")}
          className="ml-auto flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center touch:relative touch:after:-inset-1 touch:after:absolute touch:after:content-['']"
          onClick={openCreate}
          type="button"
        >
          <span className="plus" />
        </button>
        {/* 折叠入口 = 项目组 ghead 行内折叠钮（2026-10-13 真机验收反转：栏内缘把手钮遮挡
            视线被否改行内；第二轮反馈：文字字形「‹」非规范形制且可点区仅 4.7px → 图标化；
            初版双角 chevron 同日被真机复核否决 → panel 侧栏面板+折叠方向箭头（与展开钮
            单角 chevron 同规范配套）14px + 20×20 容器式热区（不撑高组头，第一行同线不破）
            + touch:after 扩至 28px）。色 ink-2 中性 + cursor UA 默认箭头（同日验收拍板，
            不设手型——规则见 v2-primitives .clps）。 */}
        <button
          aria-label={t("workbench.collapseLeft")}
          className="clps flex h-5 w-5 shrink-0 items-center justify-center border-none bg-transparent touch:relative touch:after:absolute touch:after:-inset-1 touch:after:content-['']"
          onClick={onCollapseLeft}
          type="button"
        >
          <PhosphorIcon name="caret-double-left" />
        </button>
      </div>
      {/* 上限高度 + 内部滚动（2026-10-16 项目过多挤压会话区）：项目少时零差异，
          项目多时列表自身滚，下方会话区（flex-1）保底可用。 */}
      {/* 滚动器出血贴栏缘（滚动条贴 border，2026-12-02 真机反馈「滚动条偏内侧」）+
          padding 补偿（行缩进不变）；--side-pad-x 单源在 .side 规则。 */}
      <div className="mx-[calc(var(--side-pad-x,0px)*-1)] max-h-[40%] shrink-0 overflow-y-auto px-[var(--side-pad-x,0px)]">
        {/* 折叠容器必须放在滚动容器**内部**：`max-h-[40%]` 的百分比基准是 `.side` 的确定
            高度，把滚动容器本身包进 grid 后基准失效（项目多时列表无上限撑高，
            probe-side-projects-scroll 的「≤40% 栏高」不变量）。 */}
        <CollapsibleRows expanded={projectsExpanded}>
          {/* 侧栏行直接铺在侧栏材质上（HIG sidebars：侧栏靠小标题 + 留白分组、胶囊选中，
              不放假的分组卡）：.srow2 面板档行原语，选中 = .selrow 圆角胶囊。 */}
          {projectRows.map((row) => {
            const selected = isProject && scope.key === row.name;
            return (
              <Fragment key={row.name}>
                <button
                  aria-current={selected ? "page" : undefined}
                  className={`srow2 w-full cursor-pointer text-left ${selected ? "selrow font-semibold" : ""} ${
                    rowCtx.pointFor(row.name) ? PROJECT_ROW_TRIGGER_RING : ""
                  }`}
                  onClick={() => {
                    if (longPress.guardClick()) return;
                    enterProject(row.name);
                  }}
                  onContextMenu={(e) => rowCtx.openAt(row.name, e)}
                  title={row.name}
                  type="button"
                  {...longPress.bind(row.name)}
                >
                  <IconTile color="blue" density="panel" icon="project" />
                  <span className="min-w-0 truncate">{row.name}</span>
                  {row.running > 0 ? (
                    <span className="live">
                      ● {row.running}/{row.instances.length}
                    </span>
                  ) : row.instances.length > 0 ? (
                    // 0 working 也显示 x/y（用户拍板 2026-10-15，与移动项目卡同语义）。
                    <span className="live off">● 0/{row.instances.length}</span>
                  ) : (
                    <span className="live off">—</span>
                  )}
                </button>
                {/* 项目行菜单 open 期间触发行 dashed ring 高亮（原型 .ring，两端共用常量）；
                    回调走 flow（重命名/删除流转 + scope 兜底导航）。 */}
                <ProjectRowMenu
                  anchor={rowCtx.pointFor(row.name)}
                  onClose={rowCtx.close}
                  onDelete={() => flow.startDelete(row)}
                  onOpen={() => enterProject(row.name)}
                  onRename={() => flow.startRename(row)}
                />
              </Fragment>
            );
          })}
        </CollapsibleRows>
      </div>
      {/* 行操作失败呈现（侧栏窄幅紧凑版；下次 start 时 hook 内 reset）。 */}
      {rowActionError ? (
        <p className="mx-3 mt-2 rounded-xl border border-error/30 bg-error/10 px-3 py-2 text-caption text-error">
          {rowActionError.message}
        </p>
      ) : null}
      <div className="dsep shrink-0" />
      {/* ── 一级会话页 mode tab（global scope 深链语境；移动导航行中段同源） ── */}
      {sessionPage ? (
        <div className="shrink-0 px-2 pt-2">
          <SessionModeTabs mode={mode ?? "agent"} />
        </div>
      ) : null}
      {/* ── 实例区（flex-col：HistoryList 分支列表自身滚，行列表分支容器 overflow 兜底滚——
          纯 overflow 容器 + HistoryList h-full 恒溢出组头高，§8 同族断链 review 修复） ── */}
      {/* 出血贴栏缘 + padding 补偿（同项目列表）：兜底滚时滚动条贴 border；内部 history /
          chat 自滚层各自再出血（见各自组件）——嵌套出血数学上互恰（外层 content box 宽度
          不变，内层 -mx 恰好补回外层 px），非滚子元素（组头/空态/错误条）位置不变。 */}
      <div
        className="mx-[calc(var(--side-pad-x,0px)*-1)] flex min-h-0 flex-1 flex-col overflow-y-auto px-[var(--side-pad-x,0px)]"
        id="side-instance-panel"
      >
        {body}
      </div>
      {/* ── footnav 三项（07m/09m/10m：全局文件/插件/设置，active .on） ── */}
      <div className="footnav footnav--flow flex-none">
        <button
          className={`cursor-pointer ${scope.kind === "global" && leftMode === "files" && !focusId ? "on" : ""}`}
          onClick={() => void navigateRoute({ to: "/files" })}
          type="button"
        >
          <span className="dicon">
            <ShellIcon className="size-full" name="file" />
          </span>
          {t("nav.globalFiles")}
        </button>
        <button
          className={`cursor-pointer ${scope.kind === "global" && leftMode === "plugins" && !focusId ? "on" : ""}`}
          onClick={() => void navigateRoute({ to: "/plugins" })}
          type="button"
        >
          <span className="dicon">
            <ShellIcon className="size-full" name="puzzlepiece" />
          </span>
          {t("nav.plugins")}
        </button>
        <button
          className={`cursor-pointer ${scope.kind === "global" && leftMode === "settings" && !focusId ? "on" : ""}`}
          onClick={() =>
            void navigateRoute({
              to: "/projects",
              search: stickyWorkbenchSearch({ rightTab, tab, leftMode: "settings" }),
            })
          }
          type="button"
        >
          <span className="dicon">
            <ShellIcon className="size-full" name="settings" weight="fill" />
          </span>
          {t("nav.settings")}
        </button>
      </div>
    </nav>
  );
}
