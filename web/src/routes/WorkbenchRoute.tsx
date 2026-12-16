import type { GitDiffScope } from "@agents-remote/shared";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  InstanceArea,
  useCloseSession,
  useCreateSession,
  useGlobalInstanceCandidates,
  useGlobalInstanceRefs,
  useScopeInstanceOrder,
} from "../components/workbench/instance-area";
import { useRenameSession } from "../components/workbench/instance-actions";
import { useSessionShells } from "../hooks/use-session-shells";
import { useWorkbenchShortcuts } from "../hooks/use-workbench-shortcuts";
import { MobileWorkbench } from "../components/workbench/mobile-workbench";
import { type WorkbenchTabPluginContext } from "../components/workbench/workbench-tab-plugin";
import { RightPanelTabs } from "../components/workbench/right-panel-tabs";
import { StatusBar } from "../components/workbench/status-bar";
import { SettingsMainPage } from "../components/shell/settings-dialog";
import { ShellIcon } from "../components/shell/icons";
import { WorkbenchSide } from "../components/workbench/workbench-side";
import { WorkbenchShell } from "../components/shell/workbench-shell";
import { FilesScopeSeg, GlobalFilesOverview } from "../components/files/global-files-overview";
import { fetchOverview } from "../api/client";
import { AddMenu } from "../components/files/add-menu";
import { useDirectoryAddActions } from "../components/files/use-directory-add-actions";
import { MobileMcpDetail, MobileSkillDetail } from "../components/workbench/mobile-plugins-detail";
import { SkillUpdatesView } from "../components/workbench/mobile-plugins-updates";
import {
  MobilePluginsOverview,
  PluginsScopeSegmented,
} from "../components/workbench/mobile-plugins-home";
import { MobileMarket, MobileMarketSources } from "../components/workbench/mobile-plugins-market";
import { useT } from "../i18n";
import {
  type DropZone,
  type WorkbenchMiddleTab,
  type WorkbenchPanelRef,
  type WorkbenchInspectionTab,
  type WorkbenchMode,
  type WorkbenchScope,
  type PanelTab,
  type FilePanelRef,
  activeTabRefLeaf,
  collectLeaves,
  dropIntoLeaf,
  ensureTabOpenLeaf,
  findLeafBySessionId,
  findTabRefLeaf,
  isFilePushPreview,
  parseFileTabId,
  parseGitTabId,
  parseSkillTabId,
  type PluginView,
  removeTabFromLeaf,
  removeTabEverywhere,
  resizeSplitChildren,
  setActiveTabInLeaf,
  stickyWorkbenchSearch,
  splitFilePath,
  splitLeafWithActiveTab,
  useIsDesktopViewport,
  useWorkbenchLayout,
  useWorkbenchNavigate,
  useWorkbenchRouteContext,
  ensurePanelTabOpen,
  isSessionFocusId,
  workbenchFilesSearchFocusRequestAtom,
  workbenchLastProjectAtom,
  workbenchLastSessionAtom,
  workbenchPanelActiveAtom,
  workbenchLeftOpenAtom,
  workbenchPanelOpenAtom,
  workbenchPanelTabsAtom,
  workbenchRightCollapsedAtom,
} from "./workbench-model";
import { FILE_NAV_QUERY_SCOPE, FileTabPreview } from "../components/files/file-preview-panel";
import { FilePreviewNavMenu } from "../components/workbench/mobile-l3";
import { resolveRootBrowseTarget } from "../components/files/file-browser";
import { resolveRelativeFilePath } from "../components/files/relative-md-link";
import { MarkdownLinkContext } from "../components/markdown/markdown-components";

/**
 * workbench 共享 pathless layout 组件（设计 workbench-stable-refactor.md Phase 1）。7 个 workbench
 * 子路由塌缩为本 layout 的子，**本组件常驻不卸载**——进出项目只 swap 子路由匹配，layout 不
 * unmount → InstanceArea/WorkspaceTree/PanelRouter 实例保活 → WebSocket/relay/xterm 长连不重连
 *（用户诉求"中栏还是同一个，而不是看起来一样"）。
 *
 * scope/focusId/rightTab/tab 从 `useWorkbenchRouteContext()` 派生——单一数据管道，source of
 * truth = URL（useMatches 末位 leaf match，不引入持久化 atom，无子 render 写/父读时序问题）。
 * 子路由不设 component，只负责 URL 匹配 + validateSearch；本 layout 渲染全部中栏内容（不渲染
 * `<Outlet/>`——子路由无需渲染任何东西，其 params/search 经 useMatches 读得）。
 *
 * 由 router.tsx `workbenchLayoutRoute` lazy 挂载（export name = "WorkbenchLayoutShell"）。
 */
export function WorkbenchLayoutShell() {
  const ctx = useWorkbenchRouteContext();
  return (
    <WorkbenchContent
      focusId={ctx.focusId}
      leftMode={ctx.leftMode}
      mode={ctx.mode}
      marketRegistryName={ctx.marketRegistryName}
      marketSkillId={ctx.marketSkillId}
      marketSource={ctx.marketSource}
      pluginName={ctx.pluginName}
      pluginProject={ctx.pluginProject}
      pluginView={ctx.pluginView}
      rightTab={ctx.rightTab}
      scope={ctx.scope}
      tab={ctx.tab}
      view={ctx.view}
    />
  );
}

function WorkbenchContent({
  focusId,
  rightTab,
  scope,
  tab: tabFromUrl,
  leftMode = "auto",
  marketRegistryName,
  marketSkillId,
  marketSource,
  pluginName,
  pluginProject,
  pluginView,
  mode = "agent",
  view,
}: {
  focusId?: string;
  rightTab?: WorkbenchInspectionTab;
  scope: WorkbenchScope;
  tab?: WorkbenchMiddleTab;
  view?: "preview";
  // leftMode（设计 workbench-stable-refactor Phase 2，粘性化）：global scope 的 mainPage 维度
  //——"files" → 全局文件整页（10m），"plugins" → 插件 mainPage（§6.12j 批次 4 起 = 09m 单页
  // MobilePluginsOverview），"settings" → 设置整页（07m），"auto" → 一级会话页。project scope
  // 下不派生 UI（仅作 sticky 透传值）。是 URL search 维度（见 workbench-model.ts
  // deriveWorkbenchRouteContext），由各 navigate 粘性透传，中栏 tab focus 透传不改（VSCode 式）。
  leftMode?: "auto" | "files" | "plugins" | "settings";
  // 插件深度页维度（v2 M6，redesign-v2.md §3.5）：/plugins/market、/plugins/sources、
  // /plugins/skill/$、/plugins/mcp/$ 派生非 home 值，移动端 MobileWorkbench 与桌面 mainPage
  // 分流渲染；无 focusId（不进保活 tab 体系）。skill/mcp 配套 pluginName（详情条目名）。
  pluginView?: PluginView;
  // 插件深度页条目名（第八轮）：pluginView="skill"/"mcp" 时为 skill/server 名。
  pluginName?: string;
  // 项目作用域技能详情（?pluginProject=<项目名>）：非空 = 该项目的技能（数据走项目 API）。
  pluginProject?: string;
  // 市场条目详情维度（?marketSource&marketSkillId）：非空 = 详情按「来源 + skillId」复合键
  // 查找已装条目（命中 → 已装态；未命中 → 远端 SKILL.md 只读预览 + 安装 CTA）。
  marketSource?: string;
  marketSkillId?: string;
  // 市场未装 MCP 详情维度（?marketRegistryName=<reverse-domain 全名>）：省略 = 已装 MCP 详情。
  marketRegistryName?: string;
  // 一级会话页模式（设计 workbench-views.md §3.1）：agent = 现有三栏会话网格；chat = 全局
  // 会话列表（不绑项目，pi SDK 嵌入，Phase 1 列表 CRUD + 占位 detail）。URL `?mode=` 维度，
  // 默认 agent。仅 global scope 一级会话页有意义。
  mode?: WorkbenchMode;
}) {
  const { t } = useT();
  const isDesktop = useIsDesktopViewport();
  const navigateWorkbench = useWorkbenchNavigate();
  const navigate = useNavigate();
  // 会话壳统一推送（壳/内容分离）：根常开单订阅，壳变更（状态机/mode/rename/close，
  // 任意采集源）亚秒级投影进 ["overview"] 缓存 + 按需 invalidate 列表/detail。
  useSessionShells();
  // 根级 overview 兜底轮询（WS 主通道的 REST 纵深闸）：壳帧是 status/mode 的主通道
  // （亚秒级），但 WS 死亡窗口（api 重启 / 网络抖动）里项目视图无任何兜底——
  // useGlobalInstanceCandidates 的 10s 轮询 enabled:isGlobal 只覆盖全局视图，
  // refetchOnWindowFocus 又全局关 → status/mode 冻结成断线前旧值（实锤案例：模式切换
  // 菜单误报「执行中」，服务端 done 已 1 小时）。端点毫秒级 + recordActivity 分钟截断
  // （M10 已论证轮询不放大写盘），10s 与全局视图同节奏；同 key 多 observer 并发去重。
  useQuery({
    queryKey: ["overview"],
    queryFn: fetchOverview,
    refetchInterval: 10_000,
  });
  // D4「直达上次位置」：进入 project scope 即记忆 key，`/` 跳板无会话记忆时据此恢复。
  const [, setLastProjectKey] = useAtom(workbenchLastProjectAtom);
  useEffect(() => {
    if (scope.kind === "project") setLastProjectKey(scope.key);
  }, [scope, setLastProjectKey]);
  // v1.5 批 2 恢复现场（spec §3.3）：project scope 聚焦 session 即记忆（项目+实例），`/`
  // 跳板直达上次会话。非 session focus（file_/git_/skill_/chat_/L3 字面量）不写——
  // isSessionFocusId 与 focus effect 分流判定同源。
  const [, setLastSession] = useAtom(workbenchLastSessionAtom);
  useEffect(() => {
    if (scope.kind === "project" && focusId && isSessionFocusId(focusId)) {
      setLastSession({ k: scope.key, id: focusId });
    }
  }, [scope, focusId, setLastSession]);
  // 10m 文件 mainPage 的受控 cwd（§6.12j 批次 4）：作用域 seg4「本项目」= 根目录浏览进项目
  // 目录（currentPath = 项目名），页面内态不进 URL（刷新回全局根，与 FilesPanel 内部态同语义）。
  const [globalFilesPath, setGlobalFilesPath] = useState("");
  // 10-mac ④ mainPage h1 行右端 ＋ = 03oa 添加菜单（批4）：项目层语境才可写（服务器根
  // 不可写）。cwd 前缀 = 项目名，拆出 projectName + 项目内相对目录。
  const mainPageSlash = globalFilesPath.indexOf("/");
  const mainPageProject =
    mainPageSlash === -1
      ? globalFilesPath.length > 0
        ? globalFilesPath
        : ""
      : globalFilesPath.slice(0, mainPageSlash);
  const mainPageDir = mainPageSlash === -1 ? "" : globalFilesPath.slice(mainPageSlash + 1);
  const mainPageWritable = mainPageProject.length > 0;
  // mainPage ＋ 新建/上传装配 = useDirectoryAddActions 双端单源（全局同构 review 批）：
  // enabled=false（服务器根不可写——无项目名）时动作 no-op；siblingNames = hook 内置真实
  // files query——此前硬编码 [] 重名校验失效（本批修复）。trigger 形态留本容器。
  const mainPageAdd = useDirectoryAddActions({
    dir: mainPageDir,
    enabled: mainPageWritable,
    projectName: mainPageProject,
  });
  // 右栏开合（批3 融合）：运行时真相 = workbenchPanelOpenAtom（与移动检视面板同 atom——
  // 「面板 open ⇒ 右栏展开」单一来源）；workbenchRightCollapsedAtom 降级为持久化**记忆**，
  // mount 时按记忆投影初值（记忆展开 → panelOpen true），此后开合动作只写 panelOpen，
  // 记忆由 open/close 包装同步镜像（单一入口保证一致）。卸载复位（断点切换/离开工作台
  // 不残留——移动 MobileProjectWorkbench 批2 M2 同款）。
  const [panelOpen, setPanelOpen] = useAtom(workbenchPanelOpenAtom);
  // 左栏开合（2026-10-13）：单 atom 持久化（localStorage），WorkbenchShell 受控消费——
  // 无右栏的「运行时 + 记忆镜像」双 atom 形制（批3 历史演进，左栏不复制）。
  const [leftOpen, setLeftOpen] = useAtom(workbenchLeftOpenAtom);
  // 折叠记忆只读（mount 投影初值）；写入走 openDesktopPanel/closeDesktopPanel 镜像。
  const rightCollapsedMem = useAtomValue(workbenchRightCollapsedAtom);
  const setRightCollapsed = useSetAtom(workbenchRightCollapsedAtom);
  const setPanelTabsAtomMap = useSetAtom(workbenchPanelTabsAtom);
  const setPanelActiveAtomMap = useSetAtom(workbenchPanelActiveAtom);
  // 记忆投影（批3）：jotai atomWithStorage 的 storage 值在 baseAtom.onMount 才派发
  //（getOnInit 缺省 false——mount 渲染读到的恒是 initialValue），effect 必须依赖
  // rightCollapsedMem，等 storage 值落地后再投影（空 deps 读到的一定是 initialValue，
  // 恒 true → 投影永不触发，e2e/prod 双环境实测）。写入幂等无 ref 守卫：StrictMode
  // dev 双调用（mount→cleanup→mount）下卸载复位 cleanup 会撤销首轮写入、ref 守卫会
  // 吞掉次轮重执行，删除守卫让 remount 重执行即自愈（e2e vite dev 实测）。
  useEffect(() => {
    if (!rightCollapsedMem) setPanelOpen(true);
  }, [rightCollapsedMem, setPanelOpen]);
  useEffect(() => () => setPanelOpen(false), []);
  /** 桌面右栏开合单点（唤出钮/PanelHeader/深链映射共用）——panelOpen + 记忆镜像同步。 */
  const openDesktopPanel = () => {
    setPanelOpen(true);
    setRightCollapsed(false);
  };
  const closeDesktopPanel = () => {
    setPanelOpen(false);
    setRightCollapsed(true);
  };
  // 深链兼容（?rightTab=）：渲染期一次性映射为面板 open+激活标签（不写回 URL）——与移动
  // ?tab= 批2 同模式。写入幂等（ensure/activate 同值 no-op），无 ref 守卫（StrictMode
  // remount 重执行自愈，见上）。history 非面板 kind（旧持久化记忆兜底值），不映射
  //（URL 键被旧版本页面/手工输入带出时静默忽略）；pages 已平级接入（2026-11-07）。
  // 依赖收敛为 [rightTab]（批3 review M1）：WorkbenchContent 是常驻 pathless layout，
  // rightTab 经 stickyWorkbenchSearch 永久透传——若依赖 scope，消费过一次深链后每次切项目
  // 都会复开已手动收起的右栏（开面板是显式动作，不请自来 = 批2 M2 同款 bug）。闭包读当轮
  // scope 即首次映射语义；残留 ?rightTab= 刷新复开是拍板 f 固有代价（批2 同款记档）。
  useEffect(() => {
    if (!rightTab || scope.kind !== "project") return;
    const kind =
      rightTab === "git" || rightTab === "pages" || rightTab === "wiki" || rightTab === "files"
        ? rightTab
        : null;
    if (!kind) return;
    openDesktopPanel();
    const key = scope.key;
    setPanelTabsAtomMap((prev) => {
      const list = prev[key] ?? [{ id: "files", kind: "files" } as PanelTab];
      const next = ensurePanelTabOpen(list, { id: kind, kind } as PanelTab);
      if (next === list) return prev;
      return { ...prev, [key]: next };
    });
    setPanelActiveAtomMap((prev) => (prev[key] === kind ? prev : { ...prev, [key]: kind }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightTab]);
  // tab 回退恒 overview：「记住上次 tab」atom 已随桌面左栏 middle tab 退役删除（写点
  // onTabChange 在 §6.12k 批次 1 退役，只残留无写点读者——review 清理；URL 省略 = overview）。
  const tab = tabFromUrl ?? "overview";
  const ctx: WorkbenchTabPluginContext = {
    projectKey: scope.kind === "project" ? scope.key : null,
  };
  // 工具 ticon 打开/退出（v2 M3-b 移动 row2 ticon）已随 v1.4 批2 退役：工具态改为检视面板
  //（InspectionPanel），?tab= 深链由 MobileProjectWorkbench 渲染期映射，onToolTabChange 无
  // 消费者删除。
  // 右栏可见性（批3 融合）：panelOpen 驱动（mount 按折叠记忆投影初值，开合动作单点
  // openDesktopPanel/closeDesktopPanel 写 panelOpen + 镜像记忆）。focusId 变化不覆盖用户
  // 手动折叠/展开态（§6.10 旧约束保留）；仅桌面端有右栏。

  // ── Phase 2a：原 InstanceArea 共享 state 提升到 WorkbenchContent（方案 X）──────────
  // 右工作区（InstanceArea，拖放目标）消费，共享 state 单一来源在此。holders
  //（close/rename/create prompt）由本组件 return 渲染。
  const { close, holder: closeHolder } = useCloseSession();
  const { holder: renameHolder } = useRenameSession();
  const [layout, update] = useWorkbenchLayout();
  const { candidates, projectNames } = useGlobalInstanceCandidates(scope);
  const create = useCreateSession(ctx.projectKey);
  const scopeKey = scope.kind === "project" ? scope.key : "global";
  const { refs, isLoaded: refsLoaded } = useScopeInstanceOrder(scope);
  // 全局 refs（桌面 fan-out 所有项目）：prune effect 桌面分支用（2a，为单一 layout 跨项目 tab 铺路）。
  const { refs: globalRefs, isLoaded: globalRefsLoaded } = useGlobalInstanceRefs();

  // focus → 活动 leaf tab（设计 §7.1/§13）：URL focusId 变化时确保 focusId 在某 leaf 的 tab 中。
  // file focus（focusId 形如 file_demo/src/index.ts，path=全路径含项目名前缀）与 session focus 分流：
  // file ref 直接从 parseFileTabId 逆解全路径，开 {kind:"file", path:全路径} tab（**无 scope gate**
  //——全局文件 tab 也开，设计 workbench-stable-refactor Phase 3；FileTabPreview 内部 resolveRootBrowseTarget
  // 解析项目名走现有 project preview API）。git 仍 gate project scope（git 是项目内概念，不统一）。
  useEffect(() => {
    if (!focusId) return;
    // M4 L3 详情页（03t/03v/03u/03s）是**不写 layout 的显式子路由**：githistory/gitbranches 为
    // 字面量 focusId，gitcommit_/wiki_ 由子路由 _splat 派生。这些 focusId 不开 tab（渲染层在
    // MobileWorkbench 按 focusId 直渲 L3 组件），在此提前 return 防止落入 default 分支被误开成
    // session tab（未匹配 projectName 的兜底会开 session tab → 无效 tab 进保活层）。
    if (focusId === "githistory" || focusId === "gitbranches" || focusId.startsWith("gitcommit_")) {
      return;
    }
    // wiki_ 桌面分流（v1.5 批 4，spec §4.6：wiki 阅读进中栏）：wiki 深链 URL → wikiread tab
    //（每 slug 一 tab，同 slug 已开 = 激活幂等，与移动「同目标已开=激活」同构）。移动端维持
    // 提前 return（MobileWorkbench 按 focusId 直渲 L3，栏内阅读态保留）。
    if (focusId.startsWith("wiki_")) {
      if (!isDesktop || scope.kind !== "project") return;
      update((prev) =>
        ensureTabOpenLeaf(prev, {
          kind: "wikiread",
          projectName: scope.key,
          slug: focusId.slice("wiki_".length),
        }),
      );
      return;
    }
    // 10m2 全局文件推入态（v1.5 批 4，mac-files-global-preview）：files mainPage 的 file
    // focusId 是主区推入预览，不进中栏 tab（原型②「大面积 UI 切换仅在点『在工作台打开』时
    // 发生」）；「在工作台打开」走 openPushInWorkbench 命令式开 tab。中栏 file tab 激活（同形
    // URL，靠 view 维度区分）仍开 tab，此 gate 不拦。
    if (isFilePushPreview({ scope, leftMode, focusId, view })) return;
    update((prev) => {
      const found = findLeafBySessionId(prev, focusId);
      if (found) return setActiveTabInLeaf(prev, found.leafId, focusId);
      const filePath = parseFileTabId(focusId);
      if (filePath !== null) {
        return ensureTabOpenLeaf(prev, { kind: "file", path: filePath });
      }
      const skillParsed = parseSkillTabId(focusId);
      if (skillParsed !== null) {
        // skill tab 自包含项目（tabId 内的 projectName 与 URL key 同源）：preview 走项目 API。
        // 仅 project scope 开 tab（global 技能详情是 /plugins/skill/$ 深度页，无 focusId）。
        if (scope.kind !== "project") return prev;
        return ensureTabOpenLeaf(prev, {
          kind: "skill",
          projectName: skillParsed.projectName,
          name: skillParsed.name,
        });
      }
      const gitParsed = parseGitTabId(focusId);
      if (gitParsed !== null) {
        if (scope.kind !== "project") return prev;
        if (gitParsed.mode === "compare") {
          return ensureTabOpenLeaf(prev, {
            kind: "git",
            mode: "compare",
            path: gitParsed.path,
            projectName: scope.key,
            base: gitParsed.base,
            compare: gitParsed.compare,
          });
        }
        return ensureTabOpenLeaf(prev, {
          kind: "git",
          mode: "scope",
          path: gitParsed.path,
          projectName: scope.key,
          scope: gitParsed.scope,
        });
      }
      // chat 会话是 global（无 projectName），focusId=`chat_${uuid}` 前缀互斥。必须在
      // projectName 解析前判定——session focus 的 `!projectName → return prev` 会拦掉 chat。
      if (focusId.startsWith("chat_")) {
        return ensureTabOpenLeaf(prev, { kind: "chat", sessionId: focusId });
      }
      const projectName =
        scope.kind === "project"
          ? scope.key
          : (refs.find((r) => r.sessionId === focusId)?.projectName ?? null);
      if (!projectName) return prev;
      return ensureTabOpenLeaf(prev, { kind: "session", projectName, sessionId: focusId });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, scopeKey, refs.length, view]);

  // stale-tab prune（设计 §7.1）：kill session 后该 session 的 tab 不会自动从 layout 消失。
  // refsLoaded gate 防刷新后 refs 还空把全部持久化 tab 误判 stale 清光。
  useEffect(() => {
    if (layout.root === null) return;
    // 桌面用全局 refs（单一 layout 跨项目 tab 共存，2a 铺路 / 2b 单一化）；移动端用 scope refs。
    const pruneRefs = isDesktop ? globalRefs : refs;
    const pruneLoaded = isDesktop ? globalRefsLoaded : refsLoaded;
    if (!pruneLoaded) return;
    const activeIds = new Set(pruneRefs.map((r) => r.sessionId));
    const stale: { leafId: string; tabId: string }[] = [];
    for (const leaf of collectLeaves(layout.root)) {
      for (const t of leaf.tabs) {
        // file/git tab 不参与 stale prune（无生命周期，刷新保留，设计 §6 决策 19 / 阶段 3）；
        // session tab 用 sessionId 判定。chat 会话列表独立管理，无 globalRefs 对应，同样跳过
        // ——否则刷新后 chat tab 被误判 stale 清光（关会话后的残留 tab 由用户关 tab 处理，与
        // agent/terminal 同语义）。render tab 瞬态（normalizeRef 恢复时已剔除，运行期不可能
        // 出现在 layout 之外的位置），同跳过防御。
        if (
          t.kind === "file" ||
          t.kind === "git" ||
          t.kind === "skill" ||
          t.kind === "chat" ||
          t.kind === "wikiread" ||
          t.kind === "render"
        )
          continue;
        // 当前聚焦 session tab 不 prune：create/resume navigate 先行时 globalRefs（overview）
        // 尚未追上新 session，focus effect 刚开的 tab 会被误判 stale 删掉。focusId 是「用户正在看」
        // 的语义边界——它在 refs 之外只是暂态（overview 后台刷新会追上），不该据此清 tab。
        if (t.sessionId === focusId) continue;
        if (!activeIds.has(t.sessionId)) stale.push({ leafId: leaf.id, tabId: t.sessionId });
      }
    }
    if (stale.length === 0) return;
    let next = layout;
    for (const { leafId, tabId } of stale) {
      next = removeTabFromLeaf(next, leafId, tabId);
    }
    if (next === layout) return;
    update(() => next);
    if (focusId && stale.some((s) => s.tabId === focusId)) {
      // 与 onCloseTab 同：切 focus 时保持当前 scope，不用 next tab 的 projectName 重写左栏。
      const active = activeTabRefLeaf(next);
      const search = {
        rightTab,
        tab: tabFromUrl,
        ...(leftMode !== "auto" ? { leftMode } : {}),
      };
      if (active?.kind === "session") {
        void navigateWorkbench(scope, active.sessionId, search);
      } else {
        void navigateWorkbench(scope, undefined, search);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, focusId, layout, isDesktop, refs, refsLoaded, globalRefs, globalRefsLoaded]);

  // grid 回调用 projectName 解析：global scope 从 candidates 查，project scope = scope.key。
  const resolveProjectName = (sessionId: string): string =>
    scope.kind === "project"
      ? scope.key
      : (candidates.find((c) => c.ref.sessionId === sessionId)?.ref.projectName ?? "");
  // 单一 layout（VSCode 式，阶段 2b）：session tab 跨项目共存于中栏。聚焦 session 的 URL 必须
  // 用 session 自身 projectName 构造（project scope），而非当前 scope.key —— 否则点项目 B 的 tab
  // 在项目 A scope 下生成错乱 URL（/projects/A/session/B-id），focus effect 在错误 scope 找不到它。
  // global scope 保持 global focus URL（/projects/session/$id，focus effect 从 global refs 解析 projectName）。
  const navigateSession = useCallback(
    (ref: WorkbenchPanelRef) => {
      if (ref.kind !== "session") return;
      const navScope: WorkbenchScope =
        scope.kind === "project" ? { kind: "project", key: ref.projectName } : scope;
      // 粘性透传全部正交 search 维（rightTab/tab/leftMode/mode，stickyWorkbenchSearch 统一
      // 合并）——navigateWorkbench 整体替换 search 对象，漏带任一维即从 URL 丢状态（mode 曾
      // 因手抄合并漏掉，点中栏 tab 后 chat 模式丢失、左栏语境被打掉）。
      void navigateWorkbench(
        navScope,
        ref.sessionId,
        stickyWorkbenchSearch({ rightTab, tab: tabFromUrl, leftMode, mode }),
      );
    },
    [navigateWorkbench, scope, rightTab, tabFromUrl, leftMode, mode],
  );
  const onResizeSplit = useCallback(
    (splitId: string, leftChildId: string, rightChildId: string, deltaFlex: number) => {
      update((prev) => resizeSplitChildren(prev, splitId, leftChildId, rightChildId, deltaFlex));
    },
    [update],
  );
  // 分屏按钮（§6.10-3）：一键分屏 = 复制当前激活 tab 到新窗格（VSCode 复制语义，批 13
  // 反馈⑥ 用户拍板「分屏仅分屏」，取代旧「分屏并新建终端」）——splitLeafWithActiveTab
  // 纯函数从 layout 复制激活 tab 开右侧水平 split（同 ref 双窗格视图，源 leaf 不动）；
  // leaf 不在树 → null → 保持原 layout。
  const onSplitLeaf = useCallback(
    (leafId: string) => {
      update((prev) => splitLeafWithActiveTab(prev, leafId) ?? prev);
    },
    [update],
  );
  // file tab focus URL（设计 §6 决策 2 / workbench-stable-refactor Phase 3）：
  // - 项目文件（projectName === scope.key，scope=project）→ /projects/$key/file/$，splat=项目相对路径
  //   （保持在项目 URL，key=项目名，focus effect 拼全路径 tabId）。
  // - 全局/跨项目文件（scope=global 或 projectName≠scope.key）→ /files/file/$，splat=全路径
  //   （含项目名前缀，focus effect 直接 file_${fullPath}）。全局/项目点同一文件 → 同一 tabId 去重。
  // search 传 URL 原始值（rightTab/tab/view，与 navigateWorkbench 同模式，避免把 atom 回退值写进 URL）。
  // 桌面 main 整页态（09m/10m，§6.10-9）：global scope + leftMode≠auto。内容行点击（file/skill/
  // mcp）= 跳回工作台开 tab，navigate sticky search 据此把 leftMode 重置 auto（见各 navigate）。
  // mainPage 激活判定必须**正面枚举**（leftMode 可选，undefined 语义 = auto；若写
  // `leftMode !== "auto"` 则 undefined 也判真——窄态被误判成 mainPage）。focusId 优先于
  // mainPage：中栏 tab focus（/files/file/$ 等继承 leftMode 透传）必须回工作台渲染 tab
  //（推入态是同形 URL 的例外，由 view=preview 显式声明——见 isFilePushPreview）。
  const mainPageActive =
    scope.kind === "global" &&
    (leftMode === "files" || leftMode === "plugins" || leftMode === "settings") &&
    (!focusId ||
      // 10m2 全局文件推入态（v1.5 批 4，mac-files-global-preview）：files mainPage 的 file
      // focusId = 主区推入预览（不退工作台）；其余 focusId（L3 详情等）仍优先于 mainPage。
      isFilePushPreview({ scope, leftMode, focusId, view }));
  // 推入态判定（独立变量：focus effect gate 与 desktopMainPage 分流共用）。
  const filesPushActive = mainPageActive && !!focusId;
  const navigateToFile = useCallback(
    (projectName: string, path: string) => {
      const fullPath = `${projectName}/${path}`;
      if (scope.kind === "project" && projectName === scope.key) {
        void navigate({
          to: "/projects/$key/file/$",
          params: { key: projectName, _splat: path },
          // focus 与工具互斥（H1）：focus 导航剔除 tab 维度——否则 URL 残留 ?tab 由 H1
          // effect 兜底二次导航，一次点击历史栈 +2（第十一轮复验）。桌面 URL 无 ?tab 键，
          // 本改动对桌面 no-op。
          search: stickyWorkbenchSearch({ rightTab, leftMode, mode }),
        });
        return;
      }
      void navigate({
        to: "/files/file/$",
        params: { _splat: fullPath },
        // leftMode 原值透传（sticky）：消费方 = 工作台内开 tab（leftMode=auto）/ 推入态
        //「在工作台打开」走 openPushInWorkbench（显式无 leftMode = 退出 mainPage）。10m2 起
        // mainPage 列表点文件走 pushToFilePreview（保留 files = 推入），不再经本函数。
        search: stickyWorkbenchSearch({ leftMode, rightTab, mode }),
      });
    },
    [navigate, scope, rightTab, leftMode, mode],
  );
  // 左栏文件树点文件 → 中栏开/激活 file tab + focus 到该文件（设计 §6 决策 16）。file ref 用全路径
  //（kind:"file", path=全路径，无 projectName 字段），全局/项目点同一文件复用同一 tab。复用已测纯函数
  // ensureTabOpenLeaf（已在→激活 / 不在→加到活动 leaf / 无活动→新建首 leaf 三态，file ref 成立）。
  const onOpenFile = useCallback(
    (projectName: string, path: string) => {
      const fullPath = `${projectName}/${path}`;
      update((prev) => ensureTabOpenLeaf(prev, { kind: "file", path: fullPath }));
      void navigateToFile(projectName, path);
    },
    [update, navigateToFile],
  );
  // 10m2 推入入口（v1.5 批 4，mac-files-global-preview）：全局文件 mainPage 列表点文件 =
  // 主区推入预览（leftMode=files + focusId + view=preview），不写中栏 layout——「大面积 UI
  // 切换仅在点『在工作台打开』时发生」（原型②）。**推入态单点写 view=preview**（判据见
  // isFilePushPreview）：中栏 file tab 激活的 URL 与之同形，靠该维度消歧；其余导航不带即默认
  // 工作台。桌面 mainPage 专属；移动列表点文件仍走无 search navigate（leftMode=auto，移动 push
  // 页按 focusId 直渲）。
  const pushToFilePreview = useCallback(
    (projectName: string, path: string, opts?: { replace?: boolean }) => {
      void navigate({
        to: "/files/file/$",
        params: { _splat: `${projectName}/${path}` },
        search: stickyWorkbenchSearch({ leftMode: "files", rightTab, mode, view: "preview" }),
        // rename 跟随（code review P2-4 / design review P1）：同一视图换身份，不入栈——
        // 旧路径条目返回即 404（与 MobileFileFocus 的 replace 语义一致）。
        replace: opts?.replace,
      });
    },
    [navigate, rightTab, mode],
  );
  // 推入态 ⋯「在工作台打开」（原型②）：开中栏 file tab + 退 mainPage（无 leftMode = auto），
  // 大面积切换唯一入口。focusId 不变（file_ 前缀已一致），focus effect 不重复开。
  const openPushInWorkbench = useCallback(
    (projectName: string, path: string) => {
      const fullPath = `${projectName}/${path}`;
      update((prev) => ensureTabOpenLeaf(prev, { kind: "file", path: fullPath }));
      void navigateWorkbench(scope, focusId, { rightTab, tab: tabFromUrl, mode });
    },
    [update, navigateWorkbench, scope, focusId, rightTab, tabFromUrl, mode],
  );
  // git diff tab focus URL = /projects/$key/git/$ splat + ?gitScope search（设计 workbench-layout-fix
  // 阶段 3）。scope 走 search param（splat 不便编码 staged/worktree），与 tabIdOf 的 `git_${scope}/${path}` 一致。
  const navigateToGitFile = useCallback(
    (projectName: string, scope: GitDiffScope, path: string) => {
      void navigate({
        to: "/projects/$key/git/$",
        params: { key: projectName, _splat: path },
        // gitScope 是路由特定维度，在 sticky 基础上追加。focus 导航剔除 tab 维度（focus 与
        // 工具互斥，否则 URL 残留 ?tab 由 H1 effect 兜底二次导航——一次点击历史栈 +2）。
        search: {
          ...stickyWorkbenchSearch({ rightTab, leftMode, mode }),
          gitScope: scope,
        },
      });
    },
    [navigate, rightTab, leftMode, mode],
  );
  // compare 模式 git tab focus URL：与 navigateToGitFile 同路由（/projects/$key/git/$），
  // search 用 gitCompare（编码 `${base}~${compare}`）替代 gitScope，两者互斥。
  // focusId=`gitcmp_${gitCompare}/${path}` 由 deriveWorkbenchRouteContext git case 解析。
  const navigateToGitCompareFile = useCallback(
    (projectName: string, base: string, compare: string, path: string) => {
      void navigate({
        to: "/projects/$key/git/$",
        params: { key: projectName, _splat: path },
        search: {
          ...stickyWorkbenchSearch({ rightTab, leftMode, mode }),
          gitCompare: `${base}~${compare}`,
        },
      });
    },
    [navigate, rightTab, leftMode, mode],
  );
  // 左栏 git 变更列表点文件 → 中栏开/激活 git diff tab + focus（设计 workbench-layout-fix 阶段 3）。
  // 消费方仅剩移动工作台（mobile-workbench 工具态）；git 检视归右栏 Inspector，左栏 git
  // middle tab 已收敛删除（§6.12j 批次 3）。
  const onOpenGitFile = useCallback(
    (projectName: string, scope: GitDiffScope, path: string) => {
      update((prev) =>
        ensureTabOpenLeaf(prev, { kind: "git", mode: "scope", projectName, scope, path }),
      );
      void navigateToGitFile(projectName, scope, path);
    },
    [update, navigateToGitFile],
  );
  // wiki tab focus URL（v1.5 批 4，spec §4.6）：/projects/$key/wiki/$ 深链（slug 在 splat，
  // 可含 `/` 的嵌套页路径）。focus effect 桌面把 wiki_ 前缀 focusId 映射成 wikiread tab；
  // onSelectTab 反向（tab → URL）同管道，每 slug 一 tab。
  const navigateToWiki = useCallback(
    (projectName: string, slug: string) => {
      void navigate({
        to: "/projects/$key/wiki/$",
        params: { key: projectName, _splat: slug },
        search: stickyWorkbenchSearch({ rightTab, leftMode, mode }),
      });
    },
    [navigate, rightTab, leftMode, mode],
  );
  // skill tab focus URL：恒 /projects/$key/skill/$（项目段技能；2026-10-24 起 skill tab 自带
  // projectName，项目取 ref 而非当前 scope——桌面单一跨 scope layout 下 tab 可来自别的项目）。
  // global 技能不再进 tab（/plugins/skill/$ 深度页承载，见 workbench-model）。
  const navigateToSkill = useCallback(
    (projectName: string, name: string) => {
      void navigate({
        to: "/projects/$key/skill/$",
        params: { key: projectName, _splat: name },
        // focus 导航剔除 tab 维度（focus 与工具互斥，同 navigateToFile 注释）。
        search: stickyWorkbenchSearch({ rightTab, leftMode, mode }),
      });
    },
    [navigate, rightTab, leftMode, mode],
  );
  // tab ✕ = 最小化（设计 §7.2）：removeTabFromLeaf 从 leaf 移除 tab，session 存活；file tab
  // 移除（file 无生命周期，✕ 即从布局消失）。focusId 被关后回退到新 active tab 的 focus URL。
  //
  // 关键：切 focus 时**保持当前 scope / leftMode / middle tab**——左栏与中栏 tab 正交，关 tab
  // 不应改左栏。旧实现走 navigateSession(next) 会用 next.projectName 重写 scope，跨项目 tab
  // 场景下左栏跟着跳项目。session 一律 navigateWorkbench(当前 scope, nextId)；file/git 仅当
  // 属于当前 project scope 时走对应 URL，否则只清 focus 保 scope（中栏靠 layout.activeTabId
  // 显示，不把 scope 拽去 next tab 的项目 /global）。
  const onCloseTab = useCallback(
    (groupId: string, tabId: string) => {
      const next = removeTabFromLeaf(layout, groupId, tabId);
      update(() => next);
      if (focusId !== tabId) return;
      const active = activeTabRefLeaf(next);
      const search = stickyWorkbenchSearch({ rightTab, tab: tabFromUrl, leftMode, mode });
      if (!active) {
        // 无剩余 tab：清 focus，保 scope（避免 focus effect 把刚关的 tab 再 ensure 回来）。
        void navigateWorkbench(scope, undefined, search);
        return;
      }
      if (active.kind === "session") {
        void navigateWorkbench(scope, active.sessionId, search);
        return;
      }
      if (active.kind === "chat") {
        // chat 是 global 会话（无 projectName），focus URL 用 sessionId 即可——focus effect
        // 据此重开 chat tab；保当前 scope（chat 无处改写左栏，与 skill 分支同模式）。
        void navigateWorkbench(scope, active.sessionId, search);
        return;
      }
      if (active.kind === "file") {
        const { projectName, path } = splitFilePath(active.path);
        // 同 scope 才走 file URL；跨项目 file 无法在当前 project URL 下表达，清 focus 保 scope。
        if (scope.kind === "global" || (scope.kind === "project" && projectName === scope.key)) {
          void navigateToFile(projectName, path);
        } else {
          void navigateWorkbench(scope, undefined, search);
        }
        return;
      }
      if (active.kind === "git") {
        if (scope.kind === "project" && active.projectName === scope.key) {
          if (active.mode === "compare") {
            void navigateToGitCompareFile(
              active.projectName,
              active.base,
              active.compare,
              active.path,
            );
          } else {
            void navigateToGitFile(active.projectName, active.scope, active.path);
          }
        } else {
          void navigateWorkbench(scope, undefined, search);
        }
        return;
      }
      if (active.kind === "skill") {
        // skill tab 固定项目 URL：当前 scope 就是该 tab 的项目才导航，否则清 focus 保 scope。
        if (scope.kind === "project" && active.projectName === scope.key) {
          void navigateToSkill(active.projectName, active.name);
        } else {
          void navigateWorkbench(scope, undefined, search);
        }
        return;
      }
      if (active.kind === "render") {
        // render tab 无 URL 语义（瞬态、内容内存 atom）：清 focus 保 scope，避免 focus effect
        // 把旧 session tab 又 ensure 回来抢占活动位。
        void navigateWorkbench(scope, undefined, search);
      }
    },
    [
      layout,
      update,
      focusId,
      navigateWorkbench,
      navigateToFile,
      navigateToGitFile,
      navigateToGitCompareFile,
      navigateToSkill,
      scope,
      rightTab,
      tabFromUrl,
      leftMode,
    ],
  );
  // 重命名跟随（2026-12-09 文件批第二轮）：file tab 身份 = path（tabIdOf = file_${path}），
  // 改名后旧 tabId 必须整体消失。同一 file tab 可被分屏复制到多个 leaf（splitLeafWithActiveTab
  // 同 ref 双挂），onCloseTab 只删一个 leaf 会留指向旧路径的死 tab——这里从所有 leaf 移除。
  // focus/URL 由调用方随后的 onOpenFile 接管（同一同步流程内，旧 focusId 无渲染窗口）。
  const onRemoveTabEverywhere = useCallback(
    (tabId: string) => {
      update((prev) => removeTabEverywhere(prev, tabId));
    },
    [update],
  );
  // 关实例 = close session API + 从中栏删 tab（与 onCloseTab 对称：onCloseTab 删 tab 不关
  // session；closeInstance 两者都做，修复「关实例后 tab 残留成空白」）。onAfterClose 在用户
  // 确认 + API 完成后触发——取消确认框则 session 存活、不删 tab（语义一致）。复用 onCloseTab
  // 封装的删 tab + focusId 导航到新 active。located 取调用时快照；API 期间 layout 若变，
  // removeTabFromLeaf 的 containsId 守护使其 no-op（安全），残留由 stale-tab prune 兜底。
  const closeInstance = useCallback(
    (sessionId: string, type: "agent" | "terminal") => {
      const projectName = resolveProjectName(sessionId);
      if (!projectName) return;
      const located = findLeafBySessionId(layout, sessionId);
      void close(
        { kind: "session", projectName, sessionId },
        type,
        located ? () => onCloseTab(located.leafId, sessionId) : undefined,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, candidates, close, layout, onCloseTab],
  );
  const onSelectTab = useCallback(
    (groupId: string, tabId: string) => {
      update((prev) => setActiveTabInLeaf(prev, groupId, tabId));
      // 单一 layout（阶段 2b）：tab 可能跨项目。从 layout 查 ref 构造 focus URL（session→
      // navigateSession / file→navigateToFile / git→navigateToGitFile），避免 scope.key 与 tab 项目
      // 不一致时 URL 错乱（/projects/A/session/B-id）。file ref path=全路径，navigateToFile 内部按
      // scope + projectName 分流项目/全局 URL。tabId === focusId 不重复导航。
      // ref 查不到（layout 尚未更新）保守不导航，等 layout 同步后由 focus effect 兜底。
      if (tabId === focusId) return;
      const ref = findTabRefLeaf(layout, tabId);
      if (ref?.kind === "file") {
        const { projectName, path } = splitFilePath(ref.path);
        void navigateToFile(projectName, path);
        return;
      }
      if (ref?.kind === "git") {
        if (ref.mode === "compare")
          void navigateToGitCompareFile(ref.projectName, ref.base, ref.compare, ref.path);
        else void navigateToGitFile(ref.projectName, ref.scope, ref.path);
        return;
      }
      if (ref?.kind === "skill") {
        void navigateToSkill(ref.projectName, ref.name);
        return;
      }
      if (ref?.kind === "wikiread") {
        void navigateToWiki(ref.projectName, ref.slug);
        return;
      }
      if (ref?.kind === "chat") {
        // chat 是 global 会话（无 projectName）：保 scope，focus URL=sessionId（focus effect 据此重开）。
        navigateWorkbench(
          scope,
          ref.sessionId,
          stickyWorkbenchSearch({ rightTab, tab: tabFromUrl, leftMode, mode }),
        );
        return;
      }
      if (ref?.kind === "render") {
        // render tab 无 URL 语义：清 focus 保 scope（与 onCloseTab render 分支同模式）。
        void navigateWorkbench(
          scope,
          undefined,
          stickyWorkbenchSearch({ rightTab, tab: tabFromUrl, leftMode, mode }),
        );
        return;
      }
      if (ref) navigateSession(ref);
    },
    [
      update,
      focusId,
      layout,
      scope,
      navigateWorkbench,
      rightTab,
      tabFromUrl,
      leftMode,
      mode,
      navigateToFile,
      navigateToGitFile,
      navigateToGitCompareFile,
      navigateToSkill,
      navigateToWiki,
      navigateSession,
    ],
  );

  // 桌面快捷键（spec §10.2）：⌘N/⌘1..9/⌘\/⌘R（⌘F 随批次 d 10m 接线，Esc 交 Radix）。
  const setFilesSearchFocusRequest = useSetAtom(workbenchFilesSearchFocusRequestAtom);
  useWorkbenchShortcuts({
    focusId: focusId ?? null,
    onSplit: onSplitLeaf,
    onSelectTab,
    scopeKind: scope.kind,
    // ⌘F 只在全局文件整页态绑（10m pin④「聚焦搜索框」；其他态不劫持浏览器查找）。推入态
    //（filesPushActive = 单文件预览整页接管）无搜索框，不绑——否则 ⌘F 劫持浏览器查找后
    // 空转，还会回放陈旧的 focus request bump。
    onFocusFilesSearch:
      mainPageActive && leftMode === "files" && !filesPushActive
        ? () => setFilesSearchFocusRequest((v) => v + 1)
        : undefined,
  });

  // ── Phase B 拖放分屏（设计 §7.2/§7.4）──────────────────────────────────────────
  // dragState = 拖动源 ref + 起始/当前 pointer；activeZone = elementFromPoint hit-test 结果。
  // 源（GlobalFilesOverview 文件卡 + InstanceArea tab）共享 onCardDragStart 单一实例；目标
  //（InstanceArea DropZoneOverlay）消费 activeZone/onDrop/cancelDrag。
  const [dragState, setDragState] = useState<{
    ref: WorkbenchPanelRef;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const [activeZone, setActiveZone] = useState<{
    targetGroupId: string | null;
    zone: DropZone;
  } | null>(null);
  const draggingRef = dragState?.ref ?? null;
  const onDrop = useCallback(() => {
    const drag = dragState;
    const zone = activeZone;
    setDragState(null);
    setActiveZone(null);
    if (!drag || !zone) return;
    const prev = layout;
    const next = dropIntoLeaf(prev, drag.ref, zone.targetGroupId, zone.zone);
    if (next === prev) return;
    update(() => next);
    // drop 后 focus 到 dropped tab（与 onSelectTab/onCloseTab 同源 navigate 分发，设计 §7.2 拖动源泛化）。
    const ref = drag.ref;
    if (ref.kind === "session") navigateSession(ref);
    else if (ref.kind === "file") {
      const { projectName, path } = splitFilePath(ref.path);
      void navigateToFile(projectName, path);
    } else if (ref.kind === "git") {
      if (ref.mode === "compare")
        void navigateToGitCompareFile(ref.projectName, ref.base, ref.compare, ref.path);
      else void navigateToGitFile(ref.projectName, ref.scope, ref.path);
    } else if (ref.kind === "skill") void navigateToSkill(ref.projectName, ref.name);
    else if (ref.kind === "chat")
      // chat 无 projectName：保 scope，focus URL=sessionId（与 onSelectTab chat 分支同模式）。
      navigateWorkbench(
        scope,
        ref.sessionId,
        stickyWorkbenchSearch({ rightTab, tab: tabFromUrl, leftMode, mode }),
      );
    else if (ref.kind === "render")
      // render tab 无 URL 语义：清 focus 保 scope（与 onSelectTab render 分支同模式）。
      void navigateWorkbench(
        scope,
        undefined,
        stickyWorkbenchSearch({ rightTab, tab: tabFromUrl, leftMode, mode }),
      );
  }, [
    dragState,
    activeZone,
    layout,
    update,
    navigateSession,
    navigateToFile,
    navigateToGitFile,
    navigateToGitCompareFile,
    navigateToSkill,
    navigateWorkbench,
    scope,
    rightTab,
    tabFromUrl,
    leftMode,
    mode,
  ]);
  const cancelDrag = useCallback(() => {
    setDragState(null);
    setActiveZone(null);
  }, []);
  const onCardDragStart = useCallback(
    (ref: WorkbenchPanelRef, event: PointerEvent<HTMLDivElement>) => {
      setDragState({
        ref,
        startX: event.clientX,
        startY: event.clientY,
        currentX: event.clientX,
        currentY: event.clientY,
      });
      setActiveZone(null);
    },
    [],
  );
  const onSetDragPointer = useCallback((x: number, y: number) => {
    setDragState((prev) => (prev ? { ...prev, currentX: x, currentY: y } : prev));
  }, []);
  if (!isDesktop) {
    return (
      <MobileWorkbench
        closeHolder={closeHolder}
        closeInstance={closeInstance}
        create={create}
        createPromptHolder={create.promptHolder}
        focusId={focusId}
        leftMode={leftMode}
        marketRegistryName={marketRegistryName}
        marketSkillId={marketSkillId}
        marketSource={marketSource}
        pluginName={pluginName}
        pluginProject={pluginProject}
        pluginView={pluginView}
        mode={mode}
        onOpenGitFile={onOpenGitFile}
        scope={scope}
        tool={tab}
      />
    );
  }
  // 右栏全 scope 可唤出（2026-10-01 用户反馈「左栏从项目切到全部，右栏直接消失」：原 gate
  // scope.kind==="project" 让 global 会话页 aside+RailButton 一起蒸发——用户切项目行/点
  // seg4「项目」段才恢复，状态不连续）。收起态 rightPanel=null（aside 不渲染、零 query），
  // 由 RailButton 唤出。可见性真相 = panelOpen（批3 融合），rightCollapsed 仅为 mount
  // 恢复用记忆。
  // 右栏 project 语境（2026-10-01 拍板「global 实际也有一个当前项目，一个项目都没有才
  // 完全空态」）：global = lastProject 记忆优先（与 side mainPage 同源 D4），无记忆回退
  // 项目列表首个；project scope = scope.key。独立 rightCtx——ctx 供 useCreateSession 等
  // 用，global 下 create 不带 projectKey 的语义不变。projectKey=null（真无项目）才落
  // RightPanelTabs 空态分支。
  const [lastProject] = useAtom(workbenchLastProjectAtom);
  const rightPanelProjectKey =
    scope.kind === "project" ? scope.key : lastProject || projectNames[0] || null;
  const rightCtx: WorkbenchTabPluginContext = { projectKey: rightPanelProjectKey };
  // 检视器 → 中栏通路（v1.5 批 4，spec §4.5 预览矩阵·桌面）：file 树点文件 = 中栏 file tab
  //（onOpenFile 既有）；wiki 页行点入 = 中栏 wikiread tab（projectKey 用右栏语境项目——global
  // scope 下右栏挂 lastProject，跳转后 scope 跟随 URL 切换，与 file 跨项目同语义）。
  const onOpenWiki = useCallback(
    (slug: string) => {
      const projectName = rightPanelProjectKey;
      if (!projectName) return;
      update((prev) => ensureTabOpenLeaf(prev, { kind: "wikiread", projectName, slug }));
      void navigateToWiki(projectName, slug);
    },
    [update, navigateToWiki, rightPanelProjectKey],
  );
  const rightPanel = panelOpen ? (
    <RightPanelTabs
      ctx={rightCtx}
      onCollapse={closeDesktopPanel}
      onOpenFile={onOpenFile}
      onOpenWiki={onOpenWiki}
    />
  ) : null;
  // 桌面 §6.10-9（M9 批次 d，对齐 09m/10m 原型 IA）：global scope 且 leftMode=plugins/files 时,
  // 插件/全局文件是 **main 整页**（原型 side sidewin 恒定不随导航切换、main 切内容），实例区让位
  //——tab 布局在 localStorage atom 持久化，切回 auto 原样恢复；会话服务端不销毁，重挂重连
  //（与移动端切 Tab 同语义）。仅桌面生效：中档/窄屏走 MobileWorkbench，此分支不渲染。
  const desktopMainPage = !mainPageActive ? null : filesPushActive ? (
    // 10m2 推入态（v1.5 批 4，mac-files-global-preview）：mback 返回 + fname mono + 右端
    // [编辑][⋯]；推入只替换主区内容，工作台现场（会话标签/检视器）原样保留零销毁。
    <FilesPushPreview
      focusId={focusId ?? ""}
      onBack={() => {
        void navigate({
          to: "/files",
          search: stickyWorkbenchSearch({ leftMode: "files", rightTab, mode }),
        });
      }}
      onOpenFile={pushToFilePreview}
      onOpenInWorkbench={openPushInWorkbench}
    />
  ) : leftMode === "plugins" ? (
    // 插件域 mainPage 按深度页分流（第八轮）：skill/mcp 详情 = main 整页渲染详情面板
    //（复用 tab 时代同款组件；不写 layout、无 tabstrip chip），home = 插件管理整页。
    pluginView === "skill" && pluginName ? (
      // 2026-12-11 桌面详情重做（spec §3.5）：mback 胶囊返回 + mono 名由 MainPageShell 承担，
      // MobileSkillDetail 在桌面档不渲染内层 PluginNav（否则双层头 104px），主体限宽 720。
      // ⚠️ 无 pluginProject（全局段）时返回图标单独在场（2026-11-12 D2 探针口径）——
      // MainPageShell back 恒渲染。
      <MainPageShell
        back={{ label: t("nav.plugins"), onClick: () => void navigate({ to: "/plugins" }) }}
        monoTitle
        title={pluginName}
      >
        <MobileSkillDetail
          key={`${pluginName}:${pluginProject ?? ""}:${marketSource ?? ""}:${marketSkillId ?? ""}`}
          marketSkillId={marketSkillId}
          marketSource={marketSource}
          name={pluginName}
          projectName={pluginProject}
        />
      </MainPageShell>
    ) : pluginView === "mcp" && pluginName ? (
      // 与技能详情同款（spec §3.5）：MainPageShell 承担返回 + mono 名，MobileMcpDetail
      // 桌面档不渲染内层 PluginNav；marketRegistryName 非空 = 未装市场态。
      <MainPageShell
        back={{ label: t("nav.plugins"), onClick: () => void navigate({ to: "/plugins" }) }}
        monoTitle
        title={pluginName}
      >
        <MobileMcpDetail
          key={`${pluginName}:${marketRegistryName ?? ""}`}
          marketRegistryName={marketRegistryName}
          name={pluginName}
        />
      </MainPageShell>
    ) : pluginView === "market" ? (
      // §6.12j 批次 4：市场/管理源桌面 mainPage 直达——改前 /plugins/market|sources 在
      // ≥1024 落入 home 分支（PluginsPanel 不消费 pluginView），市场页桌面不可达。
      <MainPageShell title={t("nav.plugins")}>
        <MobileMarket />
      </MainPageShell>
    ) : pluginView === "sources" ? (
      <MainPageShell title={t("nav.plugins")}>
        <MobileMarketSources />
      </MainPageShell>
    ) : pluginView === "updates" ? (
      <MainPageShell title={t("nav.plugins")}>
        <SkillUpdatesView />
      </MainPageShell>
    ) : (
      // §6.12j 批次 4（09m 单页三段）：桌面插件 mainPage 复用移动 09 单页实现（作用域分段 +
      // 搜索 + MCP 组 + 已安装技能组 + 市场组一页纵览），替代 PluginsPanel 的 skill/mcp 大段切
      // + discover/manage/sources 子 tab。桌面
      // 标题由 MainPageShell 17px h1 承担（09m .mhead h1 形态），内部 30px 大标题隐藏、作用域
      // 分段由 actions 槽承载（PluginsScopeSegmented 固定宽 290 = 09m seg4 原型字面值
      // style="margin:0;width:290px"，批 13 反馈⑦ + design review：max-w 只是上限，短项目名
      // 下会缩到内容宽、两段不再对半分）。
      <MainPageShell
        actions={<PluginsScopeSegmented className="w-[290px]" />}
        title={t("nav.plugins")}
      >
        <MobilePluginsOverview hideTitle />
      </MainPageShell>
    )
  ) : leftMode === "settings" ? (
    // 07m：设置并入 mainPage 体系（side 恒定 sidewin + main 整页），取代 M7 的居中 Dialog。
    <SettingsMainPage />
  ) : (
    // §6.12j 批次 4（10m 文件页）：variant="page" 开桌面 mainPage 形态——作用域 seg4（全局 /
    // 本项目）+ ⌘F 角标 + 项目根目录分组卡（10m:61-78）；cwd 受控供 seg4 页内切作用域。
    <>
      <MainPageShell
        actions={
          <>
            {/* 10m pin① 作用域分段（mac-files-global :66：mhead 行内右端 280px 胶囊——
                v1.6 真机反馈：此前满宽第二行与原型差别巨大，收进行内）。 */}
            <FilesScopeSeg currentPath={globalFilesPath} onPathChange={setGlobalFilesPath} />
            <AddMenu
              onNew={mainPageAdd.addProps.onNew}
              onUpload={mainPageAdd.addProps.onUpload}
              trigger={
                <button
                  aria-label={t("files.add")}
                  className={`flex size-7 items-center justify-center rounded-md border border-neutral-line text-on-surface-soft transition hover:bg-on-surface/5 ${mainPageWritable ? "" : "pointer-events-none opacity-40"}`}
                  type="button"
                >
                  <ShellIcon className="size-4" name="plus" />
                </button>
              }
            />
          </>
        }
        title={t("nav.globalFiles")}
      >
        {/* 不接 onCardDragStart（§6.12k review：mainPage 态唯一悬停点 instanceArea 已被
          desktopMainPage ?? 互斥卸载，拖源激活无 zone 可落——有源无落点的死线）。 */}
        <GlobalFilesOverview
          currentPath={globalFilesPath}
          onOpenFile={pushToFilePreview}
          onPathChange={setGlobalFilesPath}
          variant="page"
        />
      </MainPageShell>
      {/* 03y 新建 sheet + 03oa 上传 picker（useDirectoryAddActions 单源三件套；重名校验随
          hook 内置 query 恢复生效）。 */}
      {mainPageAdd.newItemSheet}
      {mainPageAdd.uploadInput}
    </>
  );
  const instanceArea = (
    <InstanceArea
      activeZone={activeZone}
      cancelDrag={cancelDrag}
      closeInstance={closeInstance}
      create={create}
      draggingRef={draggingRef}
      dragState={dragState}
      layout={layout}
      onCardDragStart={onCardDragStart}
      onCloseTab={onCloseTab}
      onDrop={onDrop}
      onOpenFile={onOpenFile}
      onOpenGitDiff={onOpenGitFile}
      onRemoveTabEverywhere={onRemoveTabEverywhere}
      onResizeSplit={onResizeSplit}
      onSelectTab={onSelectTab}
      onSetDragPointer={onSetDragPointer}
      onSplitLeaf={onSplitLeaf}
      projectName={ctx.projectKey}
      refsCount={globalRefs.length}
      refsLoaded={globalRefsLoaded}
      setActiveZone={setActiveZone}
    />
  );
  return (
    <WorkbenchShell
      leftOpen={leftOpen}
      onLeftExpand={() => setLeftOpen(true)}
      rightOpen={panelOpen}
      onRightExpand={openDesktopPanel}
      sidebar={
        <WorkbenchSide
          closeInstance={closeInstance}
          onCardDragStart={desktopMainPage ? undefined : onCardDragStart}
          onCollapseLeft={() => setLeftOpen(false)}
        />
      }
      rightPanel={desktopMainPage ? null : rightPanel}
      rightPanelCollapsible={!desktopMainPage}
      statusBar={<StatusBar />}
    >
      {desktopMainPage ?? instanceArea}
      {closeHolder}
      {renameHolder}
      {create.promptHolder}
    </WorkbenchShell>
  );
}

/**
 * 10m2 全局文件主区推入态（v1.5 批 4，mac-files-global-preview）：mhead = mback「‹ 全局文件」
 * （蓝字 chevron.left）+ h1 文件名（等宽 700，原型 margin-left:34px）+ 右端 ⋯（v1.6 pencil
 * 退役——「编辑」= 点正文进入；编辑态 emeta 承担放弃/完成）。主体复用 FileTabPreview（desktop 档：
 * .fmeta 元信息行 / 编辑态 .emeta（.aux 已退役）/ unsupported 空态单源），编辑受控共享
 * workbenchFileTabEditingAtom（tabId=file_ 前缀全路径，与中栏 tab 同命名空间、同屏单编辑）。
 * ⋯ 菜单 = 复制内容/复制路径/在工作台打开（根作用域无 Git，无查看 diff——onOpenDiff 不传）。
 * md 内链（批 13 反馈⑤）：MarkdownLinkContext 以当前 push 文件目录解析相对 href →
 * onOpenFile（pushToFilePreview，推入态内换目标文件，不退 mainPage）。
 */
function FilesPushPreview({
  focusId,
  onBack,
  onOpenFile,
  onOpenInWorkbench,
}: {
  focusId: string;
  onBack: () => void;
  /** 相对 .md 链接目标打开（MarkdownLinkContext value；装配点 = pushToFilePreview）。
   *  opts.replace 供 rename 跟随用（同一视图换身份不入栈）。 */
  onOpenFile: (projectName: string, path: string, opts?: { replace?: boolean }) => void;
  onOpenInWorkbench: (projectName: string, path: string) => void;
}) {
  const { t } = useT();
  const fullPath = parseFileTabId(focusId) ?? "";
  const target = resolveRootBrowseTarget(fullPath);
  const projectName = target.kind === "project" ? target.projectName : fullPath;
  const relativePath = target.kind === "project" ? target.relativePath : "";
  const fileName = relativePath.split("/").pop() ?? relativePath;
  const panelRef = useMemo<FilePanelRef>(() => ({ kind: "file", path: fullPath }), [fullPath]);
  return (
    <div className="push-preview flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-2.5 px-5 pt-3.5">
        <button
          className="flex flex-none cursor-pointer items-center gap-1 text-subhead font-semibold text-primary"
          onClick={onBack}
          type="button"
        >
          <ShellIcon className="size-[15px]" name="chevron-left" />
          {t("nav.globalFiles")}
        </button>
        <h1 className="ml-[34px] min-w-0 flex-1 truncate font-mono text-sm font-bold text-ink-1">
          {fileName}
        </h1>
        {/* v1.6：pencil 退役，「编辑」= 点正文任意处进入（FilePreviewPane 内）——mhead 右端
        只留 ⋯（原型 mac-files-global-preview ②）。 */}
        <FilePreviewNavMenu
          onDeleted={onBack}
          onOpenInWorkbench={() => onOpenInWorkbench(projectName, relativePath)}
          onRenamed={(newRelPath) => onOpenFile(projectName, newRelPath, { replace: true })}
          path={relativePath}
          projectName={projectName}
          queryScope={FILE_NAV_QUERY_SCOPE}
          triggerClassName="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-on-surface-muted transition hover:bg-on-surface/5 hover:text-on-surface active:bg-on-surface/10"
        />
      </header>
      {/* md 内链容器（批 13 反馈⑤）：Provider 只包 FileTabPreview（渲染 MarkdownString 的
          子树），value 以当前 push 文件的目录为基准解析相对 href → 推入态内打开目标文件。 */}
      <MarkdownLinkContext.Provider
        value={(href) => onOpenFile(projectName, resolveRelativeFilePath(relativePath, href))}
      >
        <FileTabPreview panelRef={panelRef} />
      </MarkdownLinkContext.Provider>
    </div>
  );
}

/**
 * 09m/10m main 整页 header 壳（M9 批次 d design review）：h1 17px/700 标题行 + 内容区，
 * 与 SettingsMainPage 的 header（07m）同批次同形态。原型 mhead 里的 seg4/plus 未还原——
 * seg4「全局/本项目」语义已由导航承载（全局 mainPage ↔ 点项目回工作台）、plus 功能在
 * FilesPanel 工具行 / ManageTab 内承载（§6.10 批次 d 补记 design review 段）。
 */
function MainPageShell({
  actions,
  back,
  monoTitle,
  title,
  children,
}: {
  actions?: ReactNode;
  /** 推入态返回（mac-plugins-skill-detail 原型 mback：描边胶囊「‹ 插件」）。 */
  back?: { label: string; onClick: () => void };
  /** 标题等宽（技术名如 skill id；原型 mhead h1 mono 17/700）。 */
  monoTitle?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header 钉高 44px（真机反馈 2026-10-10：actions 撑高 + items-center 让 h1 基线随
          actions 高度浮动，三 mainPage 标题高低不一——files 18.3 / plugins 13.3 / settings
          10.0px）。h1 与 actions 同居 44px 行内居中，标题位置跨页恒定；原型 mhead pt 本身
          不一（10m:14 / 07m:10），一致性优先 diverge 记档。 */}
      <header className="flex h-11 shrink-0 items-center gap-2 px-5">
        {back ? (
          // mback 胶囊（原型 mac-plugins-skill-detail `.mbk`：26h / r8 / 1px sep / 蓝字 600）。
          <button
            className="inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-[3px] rounded-tile border border-sep bg-elevated pr-2.5 pl-[7px] text-caption font-semibold text-primary transition active:opacity-60"
            onClick={back.onClick}
            type="button"
          >
            <ShellIcon className="size-[11px]" name="chevron-left" />
            {back.label}
          </button>
        ) : null}
        {/* 一级标题 = 桌面大标题档 26/32（macOS HIG；2026-12-05 批⑦ 修正 17px 与行文本同级）。
            32 行高在 44 header 内上下各 6px，三页标题基线与 header 高度零位移。monoTitle =
            推入态技术名，降为行文本档 mono 17/700（原型 mhead h1——大标题档 mono 过宽）。 */}
        <h1
          className={
            monoTitle
              ? "min-w-0 flex-1 truncate font-mono text-title-2-compact font-bold text-ink-1"
              : "min-w-0 flex-1 truncate text-large-title-compact font-bold text-ink-1"
          }
        >
          {title}
        </h1>
        {actions}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
