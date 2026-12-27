import type { GitDiffScope } from "@agents-remote/shared";
import { type ReactNode, useState } from "react";

import { FilesPanel } from "../files/file-browser";
import { PagesPanel } from "../pages/pages-panel";
import { useT } from "../../i18n";
import { settleStackAnimation, useStackExit } from "../../lib/use-stack-exit";
import type { TranslationKey } from "../../i18n/types";
import type { WorkbenchInspectionTab } from "../../routes/workbench-model";
import { MobileNavBackButton } from "../shell/mobile-nav-bar";
import {
  FilePreviewNavMenu,
  L3GitBranches,
  L3GitCommit,
  L3GitHistory,
  L3WikiReader,
  MobileL3FilePreview,
  MobileL3GitDiff,
} from "./mobile-l3";
import { FilesToolPanel, GitToolPanel, WikiToolPanel } from "./project-tool-panels";

/** Files inspection 的 query-key 隔离段（仅全局根目录浏览语境保留 FilesPanel；项目作用域
 * FilesToolPanel 走全局 files path key，见 project-tool-panels）。 */
const WORKBENCH_FILES_QUERY_SCOPE = "workbench-files";

/**
 * 工作台 tab 插件渲染上下文（设计文档 §6）。当前作用域 + 聚焦实例决定 tab 可见性与
 * 内容作用域。projectKey 为 null（全局作用域）时 Git 隐藏；Files 全局可见（根目录
 * = PROJECTS_ROOT 只读浏览，进入项目子目录后切项目作用域可写，见 FilesPanel）。
 */
export type WorkbenchTabPluginContext = {
  projectKey: string | null;
  /**
   * 受控当前路径（可选，仅 files plugin 消费）。透传 FilesToolPanel currentPath，让移动端
   * 父级（MobileFocusBody）持有 cwd 跨 tab 切换保活——切输出/git 再切回文件不再回根目录。
   * 右栏语境不传 = 组件内部 state（§13 回退语义见 FilesToolPanel）。
   */
  currentPath?: string;
  onPathChange?: (path: string) => void;
  /** wiki 栏内阅读态正文相对文件链接 → 打开项目根相对文件（03ab 链接直达；MobileFocusBody
   *  填全局文件 push 页跳转）。 */
  onOpenFile?: (path: string) => void;
};

/**
 * 工作台 inspection tab 插件契约（设计文档 §6）。V1 仅编译期第一方注册（Files/Git），
 * 不实装外部插件 / marketplace。`when` 集中表达可见性（Git 全局隐、Files 全局显）；
 * render 由 RightPanelTabs / 移动 MobileFocusBody 在 active tab 时调用（中栏 middle tab
 * 已随 §6.12k 批次 2 三列化退役，buildOverviewTabs 随之删除）。
 */
export type WorkbenchTabPlugin = {
  id: WorkbenchInspectionTab;
  labelKey: TranslationKey;
  when: (ctx: WorkbenchTabPluginContext) => boolean;
  render: (ctx: WorkbenchTabPluginContext) => ReactNode;
};

/** 栏内详情态返回条（详情态顶部返回控件，files/git/wiki 三 tab 详情态共用）。
 *  返回 = 全站统一的玻璃胶囊箭头（MobileNavBackButton，44 命中）——`label` 只作
 *  aria-label，不再渲染成文字按钮（2026-12-07 反馈④）。 */
function DetailBackBar({
  label,
  onBack,
  actions,
}: {
  label: string;
  onBack: () => void;
  /** 可选右端动作 slot（files 预览态 = FilePreviewNavMenu ⋯，v6.5 后 diff 入口唯一载体；
   * git/wiki 详情态不传）。 */
  actions?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b border-neutral-line/40 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <MobileNavBackButton back={{ ariaLabel: label, onClick: onBack }} />
        {actions}
      </div>
    </div>
  );
}

/** 栏内 diff 详情目标（03r 详情形态：meta 行 + DiffContent）。 */
type DiffTarget = { path: string; scope: GitDiffScope };

/** 栏内 diff 详情态（FilesToolTab 预览链路复用：返回条 + MobileL3GitDiff；GitToolTab 详情
 * 已升级为含历史/commit/分支的详情栈，见 GitDetailState）。 */
function TabDiffDetail({
  target,
  backLabel,
  onBack,
  projectKey,
}: {
  target: DiffTarget;
  backLabel: string;
  onBack: () => void;
  projectKey: string;
}) {
  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <DetailBackBar label={backLabel} onBack={onBack} />
      <MobileL3GitDiff path={target.path} projectName={projectKey} scope={target.scope} />
    </div>
  );
}

/**
 * files tab 主体（第十二轮批次 3 双端装配：右栏 Inspector 与移动 focus 态同一 render）。
 * 列表态 = FilesToolPanel（双端共享三件套，03o 形态）；点文件 → 栏内预览（MobileL3FilePreview
 * 复用）、「查看 diff ›」/行菜单「在 Git 查看 diff」→ 栏内 diff（MobileL3GitDiff 复用）——
 * 04 insfoot「点文件 → 本栏预览 / diff」。局部 state 不进 URL，返回逐级（列表 → 预览 → diff）。
 *
 * **批4 桌面检视器通路**（`onOpenFile` 传入时）：树/搜索点文件 → 中栏 file tab（v1.5 批 4
 * spec §4.5——file 预览标签退役出检视器，预览在中栏 tabstrip）。未传（移动聚焦态
 * MobileFocusBody）保持栏内预览——移动保留 file 标签体系，该语境预览在面板内完成。
 */
export function FilesToolTab({
  currentPath,
  onPathChange,
  onOpenFile,
  projectKey,
  searchQuery,
}: {
  /** cwd 受控对——两 prop 必须成对传（只传 currentPath 会冻结目录导航）；右栏语境成对
   * 不传 = Tab 层自持（同 FilesToolPanel 受控模式的既有边界）。 */
  currentPath?: string;
  onPathChange?: (path: string) => void;
  /** 传入 = 树/搜索点文件直达中栏 file tab（批 4 桌面检视器）；不传 = 栏内预览态（移动）。 */
  onOpenFile?: (projectName: string, relPath: string) => void;
  projectKey: string;
  /** 03x header 搜索 query（usePanelToolChip 提升共享——chip 与列表同 state）。 */
  searchQuery?: string;
}) {
  const { t } = useT();
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);
  // cwd：移动语境由父级（MobileFocusBody）受控传入跨 tab 保活；右栏语境 Tab 层持有——
  // 详情态会卸载列表组件，若靠 FilesToolPanel 内部 state，预览返回后 cwd 会丢回根目录
  //（design-review 批次 4 修复）。
  const [tabPath, setTabPath] = useState("");
  const path = currentPath ?? tabPath;
  const changePath = onPathChange ?? setTabPath;
  // 栏内栈（列表 → 预览 → diff）：前进走 push（播入栈动画），返回延迟 pop（播退出动画，
  // 期间下层照常渲染在旧层之下）。
  const stack = useStackExit(() => {
    if (diffTarget) setDiffTarget(null);
    else setPreviewPath(null);
  });

  const renderList = () => (
    <FilesToolPanel
      currentPath={path}
      onOpenFile={
        onOpenFile ??
        ((_projectName, p) => {
          stack.push(() => setPreviewPath(p));
        })
      }
      onOpenGitFile={(f) => {
        stack.push(() => setDiffTarget({ path: f.path, scope: f.scope }));
      }}
      onPathChange={changePath}
      projectName={projectKey}
      searchQuery={searchQuery ?? ""}
    />
  );
  const renderPreview = (onBack: () => void) => (
    <div className="flex h-full min-h-0 w-full flex-col">
      <DetailBackBar
        actions={
          // v6.5 pencil 退役后「查看 diff」入口唯一载体（code review v6.5：此容器预览态
          // 曾只返回条无菜单——能力凭空消失，对齐其余四容器「diff 收 ⋯」语义）。
          <FilePreviewNavMenu
            // 管理动作跟随/退出（2026-12-09 文件批第二轮）：栏内预览目标 = previewPath
            // state，重命名后直接换目标（栈不变）；删除 = 弹栈回列表。
            onDeleted={stack.begin}
            onRenamed={(newRelPath) => setPreviewPath(newRelPath)}
            onViewDiff={() => {
              stack.push(() => setDiffTarget({ path: previewPath!, scope: "worktree" }));
            }}
            path={previewPath!}
            projectName={projectKey}
            queryScope="files"
          />
        }
        label={t("files.backToFiles")}
        onBack={onBack}
      />
      <MobileL3FilePreview path={previewPath!} projectName={projectKey} />
    </div>
  );

  if (diffTarget === null && previewPath === null) return renderList();

  // 退出期间露出的下层 = 弹栈后的位置（diff → 预览；预览 → 列表）；直接点改动行进 diff
  // 时没有预览层，下层就是列表。
  const underlying =
    diffTarget !== null && previewPath !== null
      ? renderPreview(() => setPreviewPath(null))
      : renderList();
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
      {/* 退出期间露出的下层只是视觉快照：退出动画还在播，下层不能接受输入或进读屏树
          （否则 160ms 内连点会操作一个「即将出现/消失」的页面）。 */}
      {stack.phase === "exit" ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex min-h-0 flex-col"
          data-stack-underlay=""
          inert
        >
          {underlying}
        </div>
      ) : null}
      <div
        // 退出动画期间旧层仍在最上层：不再接受输入、也从读屏树/焦点树里摘掉（否则
        // 160ms 内可以点到「正在离开」的页面，读屏也能浏览将被移除的内容）。用 inert
        // 而非裸 aria-hidden——点返回钮后焦点还在这一层内，aria-hidden 会把「仍持有
        // 焦点的祖先」藏起来（Chrome 直接拦截该属性）。
        className={`stack-page relative z-10 flex h-full min-h-0 w-full flex-col ${
          stack.phase === "exit" ? "pointer-events-none" : ""
        }`}
        data-stack-state={stack.phase === "idle" ? undefined : stack.phase}
        inert={stack.phase === "exit"}
        onAnimationEnd={(e) => settleStackAnimation(e, stack.settle)}
      >
        {diffTarget !== null ? (
          <TabDiffDetail
            backLabel={t("git.backToRoot")}
            onBack={stack.begin}
            projectKey={projectKey}
            target={diffTarget}
          />
        ) : (
          renderPreview(stack.begin)
        )}
      </div>
    </div>
  );
}

/** git 栏内详情栈项：改动 diff / 全部历史（查看分支由共享 atom 决定）/ commit 详情 / 分支列表。 */
type GitDetailState =
  | { kind: "diff"; path: string; scope: GitDiffScope }
  | { kind: "history" }
  | { kind: "commit"; hash: string }
  | { kind: "branches" };

/**
 * git tab 主体（双端装配同 FilesToolTab）：列表态 = GitToolPanel（查看分支是根上下文 →
 * 工作区 + 上游差异 → 查看分支的历史）；点改动行/提交行/历史/分支 → 栏内详情栈（与移动 L3
 * 同组件：L3GitHistory/L3GitCommit/L3GitBranches，返回逐级弹栈）。分支页的选择是视图切换：
 * 写共享 atom 后整栈弹回根，历史立即跟随新分支。
 */
export function GitToolTab({ projectKey }: { projectKey: string }) {
  const { t } = useT();
  const [stack, setStack] = useState<GitDetailState[]>([]);
  const nav = useStackExit(() => setStack((s) => s.slice(0, -1)));
  const open = (item: GitDetailState) => nav.push(() => setStack((s) => [...s, item]));

  const renderList = () => (
    <GitToolPanel
      onOpenBranches={() => open({ kind: "branches" })}
      onOpenCommit={(hash) => open({ kind: "commit", hash })}
      onOpenGitFile={(f) => open({ kind: "diff", path: f.path, scope: f.scope })}
      onOpenHistory={() => open({ kind: "history" })}
      projectName={projectKey}
    />
  );
  // 栈内某一层的主体（返回条标签按它的下层决定：栈底回变更列表，其上回历史 / 分支）。
  const renderDetail = (item: GitDetailState, index: number) => {
    const parent = index > 0 ? stack[index - 1] : undefined;
    const backLabel =
      index === 0
        ? t("git.backToRoot")
        : parent?.kind === "branches"
          ? t("git.backToBranches")
          : t("git.backToHistory");
    return (
      <div className="flex h-full min-h-0 w-full flex-col">
        <DetailBackBar label={backLabel} onBack={nav.begin} />
        {item.kind === "diff" ? (
          <MobileL3GitDiff path={item.path} projectName={projectKey} scope={item.scope} />
        ) : item.kind === "history" ? (
          <L3GitHistory
            onOpenCommit={(hash) => open({ kind: "commit", hash })}
            projectName={projectKey}
          />
        ) : item.kind === "commit" ? (
          <L3GitCommit hash={item.hash} projectName={projectKey} />
        ) : (
          // 分支选择 = 视图切换、整栈弹回根：先撤掉可能待执行的返回 timer（否则 160ms
          // 后它会把刚切换出来的根列表再 pop 一次）。
          <L3GitBranches
            onSelected={() => {
              nav.cancel();
              setStack([]);
            }}
            projectName={projectKey}
          />
        )}
      </div>
    );
  };

  if (stack.length === 0) return renderList();
  const top = stack[stack.length - 1]!;
  // 退出期间露出的下层 = 弹栈后的栈顶；栈底则回变更列表。
  const underlying =
    stack.length > 1 ? renderDetail(stack[stack.length - 2]!, stack.length - 2) : renderList();
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
      {nav.phase === "exit" ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex min-h-0 flex-col"
          data-stack-underlay=""
          inert
        >
          {underlying}
        </div>
      ) : null}
      <div
        className={`stack-page relative z-10 flex h-full min-h-0 w-full flex-col ${
          nav.phase === "exit" ? "pointer-events-none" : ""
        }`}
        data-stack-state={nav.phase === "idle" ? undefined : nav.phase}
        inert={nav.phase === "exit"}
        onAnimationEnd={(e) => settleStackAnimation(e, nav.settle)}
      >
        {renderDetail(top, stack.length - 1)}
      </div>
    </div>
  );
}

/**
 * wiki tab 主体（双端装配同 Files/GitToolTab）：分组树列表态 = WikiToolPanel（03p 形态）；
 * 点页面行 → 栏内阅读态（L3WikiReader，与移动 L3 同一份——批次 4 归一，WikiPageDetail
 * 退役）。返回条 = DetailBackBar（与 files/git 详情态同构）。
 *
 * **批4 桌面检视器通路**（`onOpenPage` 传入时）：页面行点入 → 中栏 wikiread tab（v1.5 批 4
 * spec §4.6 wiki 阅读进中栏，检视器 wiki 标签只承担列表/搜索）；未传 = 栏内阅读态（移动保留，
 * rel 同组页跳转也在栏内完成）。
 */
export function WikiToolTab({
  onOpenPage,
  onOpenFile,
  projectKey,
  onQueryChange,
  query,
}: {
  projectKey: string;
  /** 传入 = 页面行/rel 跳转直达中栏 wikiread tab（批 4 桌面检视器）；不传 = 栏内阅读态。 */
  onOpenPage?: (slug: string) => void;
  /** 栏内阅读态正文相对文件链接 → 打开项目根相对文件（03ab 链接直达）。 */
  onOpenFile?: (path: string) => void;
  /** 03p wiki 搜索 query（usePanelToolChip 提升共享——chip 与列表同 state）。 */
  onQueryChange?: (query: string) => void;
  query?: string;
}) {
  const { t } = useT();
  const [slug, setSlug] = useState<string | null>(null);
  const nav = useStackExit(() => setSlug(null));
  const renderList = () => (
    <WikiToolPanel
      onOpenPage={
        onOpenPage ??
        ((next) => {
          nav.push(() => setSlug(next));
        })
      }
      onQueryChange={onQueryChange}
      projectName={projectKey}
      query={query}
    />
  );

  // 传入 onOpenPage 时 slug 恒 null（栏内阅读分支不达，返回条不渲染）。
  if (slug === null) return renderList();
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
      {/* 阅读态下层 = 列表（退出动画期间露出）；正文内 rel 同组页跳转 = 同层换页，不重播
          入栈动画。 */}
      {nav.phase === "exit" ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex min-h-0 flex-col"
          data-stack-underlay=""
          inert
        >
          {renderList()}
        </div>
      ) : null}
      <div
        className={`stack-page relative z-10 flex h-full min-h-0 w-full flex-col ${
          nav.phase === "exit" ? "pointer-events-none" : ""
        }`}
        data-stack-state={nav.phase === "idle" ? undefined : nav.phase}
        inert={nav.phase === "exit"}
        onAnimationEnd={(e) => settleStackAnimation(e, nav.settle)}
      >
        <DetailBackBar label={t("wiki.backToList")} onBack={nav.begin} />
        {/* 原型 wiki-reader 正文无复制链接元素（copyLinkInBody 默认 true 是实现自有能力）——
            中栏与 tabstrip 通路对齐关闭（design review P2-2）。 */}
        <L3WikiReader
          copyLinkInBody={false}
          onOpenFile={onOpenFile}
          onOpenPage={(next) => {
            // 同层换页：撤掉可能待执行的返回 timer，否则 160ms 后它会把刚打开的页面关掉。
            nav.cancel();
            setSlug(next);
          }}
          projectName={projectKey}
          slug={slug}
        />
      </div>
    </div>
  );
}

/**
 * 第一方工作台 tab 插件注册表（设计文档 §5、§6）。files/git/wiki 换双端共享三件套
 * （2026-09-24 第十二轮复验批次 3，多端同构：桌面右栏 RightPanelTabs、移动
 * MobileFocusBody / MobileProjectHeader 工具 chip 同一 render 消费；详情态组件
 * MobileL3FilePreview/MobileL3GitDiff/L3WikiReader
 * 与移动 L3 详情页同一份，容器差异由装配层表达）。
 * Files 全局可见（项目作用域 = FilesToolTab；
 * 全局根目录只读浏览保留 FilesPanel 语境——与全局 /files 页同记档「后续评估
 * 合并」，rootBrowse 下沉单独立项）；Git/pages/wiki 仅项目作用域（when）。
 */
export const WORKBENCH_TAB_PLUGINS: WorkbenchTabPlugin[] = [
  {
    id: "files",
    labelKey: "workbench.tabFiles",
    render: (ctx) =>
      ctx.projectKey ? (
        <FilesToolTab
          currentPath={ctx.currentPath}
          onPathChange={ctx.onPathChange}
          projectKey={ctx.projectKey}
        />
      ) : (
        <FilesPanel initialPath="" queryScope={WORKBENCH_FILES_QUERY_SCOPE} />
      ),
    when: () => true,
  },
  {
    id: "git",
    labelKey: "workbench.tabGit",
    render: (ctx) => (ctx.projectKey ? <GitToolTab projectKey={ctx.projectKey} /> : null),
    when: (ctx) => ctx.projectKey !== null,
  },
  {
    id: "pages",
    labelKey: "workbench.tabPages",
    render: (ctx) => (ctx.projectKey ? <PagesPanel projectName={ctx.projectKey} /> : null),
    when: (ctx) => ctx.projectKey !== null,
  },
  {
    id: "wiki",
    labelKey: "workbench.tabWiki",
    render: (ctx) =>
      ctx.projectKey ? (
        <WikiToolTab onOpenFile={ctx.onOpenFile} projectKey={ctx.projectKey} />
      ) : null,
    when: (ctx) => ctx.projectKey !== null,
  },
];
