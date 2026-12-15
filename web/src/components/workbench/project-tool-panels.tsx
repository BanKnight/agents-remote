import type {
  GitBranch,
  GitCommitLogItem,
  GitDiffFileSummary,
  GitDiffScope,
  ProjectFileEntry,
  WikiIndexResponse,
} from "@agents-remote/shared";
import { Button } from "glisse";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PANEL_POLL_MS } from "../../lib/query-client";
import { useAtomValue } from "jotai";
import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  deleteFile,
  getProjectGitAheadBehind,
  getProjectGitLog,
  listProjectFiles,
  listProjectGitBranches,
  listProjectGitDiff,
  renameFile,
  searchProjectFiles,
  searchWiki,
} from "../../api/client";
import { enqueueUploads, UploadQueueCard } from "../files/upload-queue";
import { downloadFile, rawProjectFileUrl } from "../../lib/download-file";
import { FileCrumb } from "../files/file-crumb";
import { FileTreeRows } from "../files/file-tree-rows";
import { ParentDirRow, ResourceStatePanel } from "../files/file-browser";
import { MoveSheet } from "../files/move-sheet";
import { NewItemSheet } from "../files/new-item-sheet";
import { RenameDialog } from "../files/rename-dialog";
import { useConfirm } from "../shell/confirm-dialog";
import { CollapsibleSearchRow } from "../shell/collapsible-search";
import {
  ActionButton,
  CollapsibleRows,
  ListGroup,
  ListRow,
  ListRowSkeleton,
  RowCheck,
  SectionTitle,
} from "../shell/shell-primitives";
import { useT } from "../../i18n";
import { WIKI_QUERY_SCOPE, useWikiIndex } from "../../hooks/wiki";
import { ShellIcon } from "../shell/icons";
import { IconTile } from "../shell/icons/icon-tile";
import {
  formatAheadBehind,
  gitAheadBehindQueryKey,
  gitBranchesQueryKey,
  gitDiffListQueryKey,
  gitLogQueryKey,
  GitStatusBadge,
} from "../git/git-diff-viewer";
import { ActionMenu, useLongPressActions, useRowContextMenu } from "../ui/action-menu";
import { CommitSheet } from "../git/commit-sheet";
import { DiscardDialog } from "../git/discard-dialog";
import { PushDialog } from "../git/push-dialog";
import { workbenchWikiRefsAtom } from "../../routes/workbench-model";
import { useCopyFeedback } from "../../hooks/use-copy-feedback";
import { useViewedGitBranch } from "./use-viewed-git-branch";

/**
 * 项目三工具的双端共享面板（多端同构，2026-09-24 第十二轮复验批次 2 泛化：代码同一份，
 * 移动项目工具态 / 移动 focus 态 / 桌面右栏 Inspector 同渲染本三件套，设备适配 = 容器差异，
 * 由 ToolPanel 容器与调用方外壳表达）。形态基准 = v2 M4 移动原生形态（对标
 * 03m/03o/03p，ListGroup/ListRow 行原语 + header 工具 chip 联动）；与桌面左栏组件
 * （FilesLeftPanel / GitChangesList；wiki-index 与移动 L3WikiReader）同数据管道：diff/files/
 * wiki-index key 一致缓存去重（log/branches 语义不同，见 GitToolPanel 内注释）。
 */

/**
 * 工具面板根容器：滚动 + bottom-nav padding + data-mobile-tool 探针锚点（单源，双端
 * 同一容器——桌面右栏语境 16px 底 padding 无害、锚点无桌面消费者，§6.12l 记档）。
 * w-full = 右栏 row-flex 承载链铺满栏宽（grow 由 RightPanelTabs 根承担）。
 */
function ToolPanel({
  children,
  tool,
}: {
  children: React.ReactNode;
  tool: "files" | "git" | "wiki";
}) {
  return (
    <div
      className="sgroup plain flex h-full min-h-0 w-full flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]"
      data-mobile-tool={tool}
    >
      {children}
    </div>
  );
}

// ── 03m Git 工具（M4）────────────────────────────────────────────────────────

/** 提交行（03m 最近提交 + 03t 提交历史同消费——列表单源）。
 *  标题 = 提交信息，副行 = 作者 · 相对时间，右侧披露箭头。短 hash 只在提交详情页
 *  （`.dstat`）展示——列表第一层不再重复（2026-12-06 真机反馈：id 在这里多余）。
 *  `data-commit-row` 是探针 / e2e 的稳定锚点（不再依赖排版类名）。 */
export function GitCommitRow({
  className,
  commit,
  onClick,
}: {
  /** 额外行类（上游差异展开的从属 commit 行缩进一档，见 `.gitsub`）。 */
  className?: string;
  commit: GitCommitLogItem;
  onClick: () => void;
}) {
  return (
    <ListRow
      chevron
      className={className}
      data-commit-row=""
      onClick={onClick}
      subtitle={`${commit.author} · ${commit.relativeTime}`}
      title={commit.message}
    />
  );
}

/** 分支选择行（设置「外观 / 语言」单选列表同构；根面板与 L3 分支页同源）。
 *  原生 button.setrow + role=radio + aria-checked，选中行右侧 accent ✓——不复用
 *  ListRow：其行根固定 role=button，承载不了 radio 语义；✓ 需要 `.ar` 里的裸 svg
 *  （`.setrow .ar svg` 定尺寸规则只对无 class 的 svg 生效）。 */
export function GitBranchRow({
  checked,
  name,
  onSelect,
  subtitle,
  tabIndex,
  title,
  value,
}: {
  /** 行选择态（= 正在查看的分支）。 */
  checked: boolean;
  /** 分支名（data 锚点用；标题可被 detached 文案替换）。 */
  name: string;
  onSelect: () => void;
  subtitle?: ReactNode;
  /** roving tabindex：选中行 0、其余 −1（键盘焦点在组内移动，方向键切换）。 */
  tabIndex?: number;
  title: ReactNode;
  value?: ReactNode;
}) {
  return (
    <button
      aria-checked={checked}
      // 行高 / 内距交给 `.setrow` 面档（grouped compact 31）；`h-auto py-2.5` 属
      // utilities 层，会压掉 components 层的面档行高（frontend-notes §11/§20 同族）。
      className="setrow cursor-pointer"
      data-branch-row={name}
      data-git-branch-row={name}
      onClick={onSelect}
      role="radio"
      tabIndex={tabIndex ?? (checked ? 0 : -1)}
      type="button"
    >
      <span className="tx">
        <span className="tt">{title}</span>
        {subtitle ? <span className="st">{subtitle}</span> : null}
      </span>
      {value ? <span className="v">{value}</span> : null}
      {checked ? (
        <span className="ar text-primary">
          <RowCheck />
        </span>
      ) : null}
    </button>
  );
}

/**
 * 分支单选组（设置式语言列表同款）：`role=radiogroup` + roving tabindex + 方向键
 * 循环移动（ARIA radio 标准交互：方向键即选中，Home/End 跳首尾）。
 * 根面板与 L3 分支页共用，避免两处各写一套键盘逻辑。
 *
 * `arrowSelect={false}`：方向键只移焦点，Enter/Space 才选中（L3 分支页用）——那里
 * 「选中 = 写查看分支 + 离开本页」，方向键直接提交会让键盘用户无法在列表里浏览
 * （code review M2）。
 */
export function GitBranchRadioGroup({
  arrowSelect = true,
  children,
  label,
}: {
  arrowSelect?: boolean;
  children: ReactNode;
  label: string;
}) {
  // roving tabindex 的组内兜底：查看中的分支在另一组（本地 / 远程）时本组没有 rows[i]
  // .checked，全部 −1 = Tab 键整组不可达。无选中行时把首行设为可聚焦（code review M3）。
  const items = Children.toArray(children);
  const hasChecked = items.some(
    (child) => isValidElement<{ checked?: boolean }>(child) && child.props.checked === true,
  );
  const rendered = hasChecked
    ? items
    : items.map((child, index) =>
        index === 0 && isValidElement<{ tabIndex?: number }>(child)
          ? cloneElement(child, { tabIndex: 0 })
          : child,
      );
  return (
    <div
      aria-label={label}
      className="sgroup"
      onKeyDown={(event) => {
        const keys = ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"];
        if (!keys.includes(event.key)) return;
        const rows = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
        );
        const index = rows.findIndex((row) => row === document.activeElement);
        if (index < 0 || rows.length === 0) return;
        event.preventDefault();
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : event.key === "ArrowDown" || event.key === "ArrowRight"
                ? (index + 1) % rows.length
                : (index - 1 + rows.length) % rows.length;
        rows[next]?.focus();
        if (arrowSelect) rows[next]?.click();
      }}
      role="radiogroup"
    >
      {rendered}
    </div>
  );
}

/** 变更计数（工作区改动行 / L3 提交详情文件行单源）：逐侧判空，只有真正拿到 numstat
 *  的一侧展示（新增 / 删除文件另一侧为 null）。 */
export function GitDiffCounts({
  added,
  removed,
}: {
  added: number | null;
  removed: number | null;
}) {
  if (added === null && removed === null) return null;
  return (
    <span className="gcount">
      {added !== null ? <span className="add">+{added}</span> : null}
      {removed !== null ? <span className="del">−{removed}</span> : null}
    </span>
  );
}

/** 变更计数是否可用（ListRow 的 value 槽只在有内容时传入，避免空 `.v` 占位）。 */
export function hasGitDiffCounts(added: number | null, removed: number | null): boolean {
  return added !== null || removed !== null;
}

/** 根页分支内联阈值（2026-12-06 真机反馈②）：≤6 个分支全部内联，不出现「全部分支」
 *  ——用户当前 3 个分支不属于需要分页的量级；>6 才截前 5 行 + 入口（完整列表在 L3 分支页）。 */
const GIT_BRANCH_INLINE_MAX = 6;
const GIT_BRANCH_INLINE_PREVIEW = 5;

export type GitToolPanelProps = {
  projectName: string;
  /** 工作区改动行点击 / 行菜单「查看 diff」（移动 = git file focus → L3 diff；右栏 = 栏内详情态）。 */
  onOpenGitFile: (file: GitDiffFileSummary) => void;
  /** 段装配规则（有承载页才装配，回调式条件渲染）：传了才渲染「最近提交」段 / links 对应
   * 按钮。三端承载一致（2026-09-24 用户复验拍板：右栏 GitToolTab 栈承载，与移动 L3 同构）——
   * 当前所有消费方都传齐；保留可选语义给未来真无承载的语境。 */
  onOpenCommit?: (hash: string) => void;
  onOpenHistory?: () => void;
  onOpenBranches?: () => void;
  /** diff/log 轮询开关（2026-10-12 反馈④；默认开）。容器不可见时传 false 停轮询——
   * 移动检视面板关闭态（invisible 保活）传 panelVisible；桌面右栏非激活标签保持默认
   * （切回即新，本地开销可接受）。 */
  pollingEnabled?: boolean;
};

/**
 * Git 工具面板（双端共享，列表单源）。信息架构以「查看的分支」为根——切换分支只是视图
 * 上下文（不是 checkout），默认跟随实际检出的 HEAD。版式（2026-12-06）= iOS inset
 * grouped：每组 = SectionTitle + 圆角分组卡，移动面板顶部另有 large title「Git」。
 *
 *   h1 Git（仅移动）
 *   SectionTitle 分支 → 预览 ≤3 行（查看中的分支优先）+「全部分支 ›」（分支页）
 *   ├─ 查看 HEAD 时：SectionTitle 工作区改动
 *   │                改动卡 → glisse filled 提交按钮 → 上游差异卡（↑N / ↓N，内联展开明细）
 *   └─ 查看其它分支：一行说明（工作区 / 上游只属于已检出分支）
 *   SectionTitle 历史 → 查看分支的最近 3 次提交 + 「全部历史 ›」
 *
 * 工作区与上游数据只属于实际检出的 HEAD：查看其它分支时隐藏（不是空态）；上游摘要数字取
 * `/git/diff` 的 branch（10s 轮询，单一来源），commit 明细走 `/git/ahead-behind` 且只在该
 * 方向展开时请求。diff/log/branches/ahead-behind 的 query key 全走 git-diff-viewer 的 key 工厂单源。
 */
export function GitToolPanel({
  projectName,
  onOpenGitFile,
  onOpenCommit,
  onOpenHistory,
  onOpenBranches,
  pollingEnabled = true,
}: GitToolPanelProps) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const [viewedRef, setViewedBranch] = useViewedGitBranch(projectName);
  // gitDiffListQueryKey 单源 key（workbench-git-left scope）——移动工具面板 / 桌面左栏 /
  // 右栏（批次 3 装配）多方共享缓存。
  const diff = useQuery({
    queryKey: gitDiffListQueryKey(projectName),
    queryFn: () => listProjectGitDiff(projectName),
    // 轮询（2026-10-12 反馈④：放置不动时工作区改动不因外部 git 操作刷新——无 WS git
    // 事件通道且全局 refetchOnWindowFocus=false）。页面隐藏自动暂停；invisible 保活容器
    // 由 pollingEnabled gate（节奏单源 PANEL_POLL_MS）。
    refetchInterval: pollingEnabled ? PANEL_POLL_MS : false,
  });
  // 分支列表依赖仓库存在（diff 首载成功）后启用：预览行的完整列表 / 删除兜底 / 全部
  // 分支计数都需要它；变化频率极低（本地 git 操作才变），不轮询，外部 checkout 由下方
  // headName 变化失效。
  const branches = useQuery({
    enabled: diff.data?.repository === true,
    queryKey: gitBranchesQueryKey(projectName),
    queryFn: () => listProjectGitBranches(projectName),
  });
  const branch = diff.data?.repository === true ? diff.data.branch : undefined;
  // 实际检出的分支名（diff.branch 与分支列表 current 同源，二者都来自 HEAD）；detached = "HEAD"。
  // 用 diff 优先：它轮询，外部 checkout 后比 branches 更快反映新 HEAD。
  const headName = branch?.name ?? branches.data?.current ?? "";
  const viewed = viewedRef || headName;
  const viewingHead = viewedRef === "" || viewedRef === headName;
  // 上游段：统计（↑N ↓N）在段标题行，折叠控件也在标题行右侧（项目页 SectionHeader
  // 同款）；展开后一张卡内按方向分组列提交（2026-12-06 真机反馈）。
  const [upstreamExpanded, setUpstreamExpanded] = useState(false);
  // 推送确认弹层：与展开共用 /git/ahead-behind（弹层要列将推送的提交）。
  const [pushOpen, setPushOpen] = useState(false);
  // 查看分支的最近提交（前端 slice 3 条）。查看 HEAD 时 key 维度恒 ""；查看其它分支时
  // key = 分支名，与历史页的 `log-paged` key 隔离（分页语义不同，不共享缓存）。
  const log = useQuery({
    enabled: onOpenCommit != null,
    queryKey: gitLogQueryKey(projectName, viewingHead ? undefined : viewedRef),
    queryFn: () => getProjectGitLog(projectName, viewingHead ? undefined : viewedRef),
    refetchInterval: pollingEnabled ? PANEL_POLL_MS : false,
  });
  const files = diff.data?.repository === true && diff.data.files.length > 0 ? diff.data.files : [];
  const commits = log.data?.commits.slice(0, 3) ?? [];
  const headLabel = headName === "HEAD" ? t("git.detached") : headName;
  // 上游摘要数字与段显隐直接取 /git/diff 的 branch（本身 10s 轮询）= 单一来源；
  // /git/ahead-behind 只在展开明细时请求（服务端按 HEAD 的 upstream 计算，查看其它分支不适用）,
  // 不为默认收起的明细列表付轮询代价。
  const upstream = branch?.upstream;
  const ahead = branch?.ahead ?? 0;
  const behind = branch?.behind ?? 0;
  // 根页分支列表（设置式勾选行，2026-12-06 反馈②）：查看中的分支必须入选（切到远程分支后
  // 上下文不能消失）→ 实际 HEAD → 其余本地 → 远程，按 name 去重。分支数 ≤6 时全部内联
  // （用户 3 个分支场景不出现「全部分支」）；>6 截前 5 行，完整列表由「全部分支」入口承载。
  // branches 未到（首载 / 失败）时用 diff.branch 合成 HEAD 行，卡片不空；detached 时
  // headName = "HEAD"，同样合成一行（标题 = HEAD 分离）。
  const branchList = useMemo(() => {
    const list = branches.data?.branches ?? [];
    const seeded: GitBranch[] = [];
    // branches 未到 / 失败时仍要保住「查看中的分支是根」：否则带 ?branch= 深链或首载失败
    // 的预览只剩一行未选中的 HEAD，工作区却已按「查看非 HEAD」隐藏，上下文自相矛盾。
    if (viewedRef !== "" && viewedRef !== headName && !list.some((b) => b.name === viewedRef)) {
      seeded.push({ name: viewedRef, type: "local" });
    }
    if (headName !== "" && !list.some((b) => b.name === headName)) {
      seeded.push({ name: headName, type: "local", upstream, ahead, behind });
    }
    const all = [...list, ...seeded];
    const pick = (name: string) => all.find((b) => b.name === name);
    const rest = all.filter((b) => b.name !== viewed && b.name !== headName);
    const ordered = [
      pick(viewed),
      pick(headName),
      ...rest.filter((b) => b.type === "local"),
      ...rest.filter((b) => b.type === "remote"),
    ].filter((b): b is GitBranch => b != null);
    const seen = new Set<string>();
    const rows = ordered.filter((b) => !seen.has(b.name) && seen.add(b.name));
    const truncated = onOpenBranches != null && rows.length > GIT_BRANCH_INLINE_MAX;
    return {
      rows: truncated ? rows.slice(0, GIT_BRANCH_INLINE_PREVIEW) : rows,
      total: rows.length,
      truncated,
    };
  }, [branches.data, headName, viewed, viewedRef, upstream, ahead, behind, onOpenBranches]);
  // 选分支 = 视图切换（与分支页同一语义）：选中的就是实际 HEAD 时回到「跟随 HEAD」。
  const selectViewed = (name: string) => {
    setViewedBranch(name === headName ? "" : name);
  };
  const aheadBehind = useQuery({
    enabled: viewingHead && (upstreamExpanded || pushOpen) && diff.data?.repository === true,
    queryKey: gitAheadBehindQueryKey(projectName),
    queryFn: () => getProjectGitAheadBehind(projectName),
    // 仅展开 / 推送弹层打开期间轮询（收起态 enabled=false 不请求）。
    refetchInterval: pollingEnabled ? PANEL_POLL_MS : false,
  });
  // 上游区块整段卸载（切到非 HEAD 视图 / ahead 归零）时必须收起确认弹层：否则弹层 state
  // 留在内存里，用户切回 HEAD 时一个「确认推送」外发对话框会自己弹出来（code review M5）。
  useEffect(() => {
    if (pushOpen && (!viewingHead || ahead === 0)) setPushOpen(false);
  }, [pushOpen, viewingHead, ahead]);
  // 外部 checkout（headName 变化）后，分支页的「已检出」与上游数字都可能过期；失效一次。
  const prevHeadRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (headName === "") return;
    if (prevHeadRef.current !== undefined && prevHeadRef.current !== headName) {
      void queryClient.invalidateQueries({ queryKey: gitBranchesQueryKey(projectName) });
      void queryClient.invalidateQueries({ queryKey: gitAheadBehindQueryKey(projectName) });
    }
    prevHeadRef.current = headName;
  }, [headName, projectName, queryClient]);
  // 查看的分支已被删除（外部删除 / 重命名）→ 回退到 HEAD，避免历史永远空白。
  useEffect(() => {
    if (!viewedRef || !branches.data) return;
    if (!branches.data.branches.some((b) => b.name === viewedRef)) setViewedBranch("");
  }, [branches.data, viewedRef, setViewedBranch]);
  // 分支被外部删除但 HEAD 未变时，上面的兜底拿不到新 branches（branches 不轮询，唯一失效
  // 源是 headName 变化）——历史查询连续失败即失效一次 branches，新列表到达后由兜底清 atom。
  // isError 是布尔量：只在 false→true 时触发一次，不会随 10s 重试形成失效风暴。
  useEffect(() => {
    if (!viewedRef || !log.isError) return;
    void queryClient.invalidateQueries({ queryKey: gitBranchesQueryKey(projectName) });
  }, [log.isError, viewedRef, projectName, queryClient]);
  // 03m2「提交…」入口开关 + 03m3 弃层目标行。
  const [commitOpen, setCommitOpen] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<GitDiffFileSummary | null>(null);
  // 05e 复制路径反馈（03w 同款：cap 短暂显示「已复制」）。
  const { copied, copy } = useCopyFeedback();
  // 05e 改动行菜单（02c 单一菜单容器模式：find(pointFor) 命中才挂，行外挂 → scrim 冒泡
  // 不经行；触屏长按 = 同一菜单入口，useLongPressActions）。
  const ctx = useRowContextMenu();
  const lp = useLongPressActions(ctx.openAt);
  // 退场保留：point 清空瞬间卸载 ActionMenu 会截断 glisse 卡退场 spring（§9 同族）——
  // 关闭态沿用最后一次命中文件常驻挂载（point 已为 null，卡不再重开）。
  const gitMenuFile = files.find((f) => ctx.pointFor(`${f.scope}/${f.path}`)) ?? null;
  const lastGitMenuFileRef = useRef<GitDiffFileSummary | null>(null);
  if (gitMenuFile) lastGitMenuFileRef.current = gitMenuFile;
  const shownGitMenuFile = gitMenuFile ?? lastGitMenuFileRef.current;

  const changeMenuItems = (file: GitDiffFileSummary) => [
    {
      label: t("git.menuViewDiff"),
      icon: <ShellIcon name="git-nav" />,
      onSelect: () => onOpenGitFile(file),
    },
    {
      label: t("files.menuCopyPath"),
      icon: <ShellIcon name="edit" />,
      onSelect: () => copy(`${projectName}/${file.path}`),
    },
    {
      // 03m3 放弃更改入口（行菜单红项）。Dialog 由 holder 条件渲染。
      label: t("git.menuDiscard"),
      onSelect: () => setDiscardTarget(file),
      variant: "destructive" as const,
    },
  ];

  // 上游展开明细：加载骨架 / 失败提示（错误不是空数据，不投影成 0 条）/ 两个方向各自的
  // 非交互子标签 + commit 行。统计数字已在标题行，子标签只描述该方向的内容。
  // **不按 expanded 提前 return**：收起动画要有可过渡的内容（否则收起是瞬跳，与展开
  // 不对称）；可见性与焦点由 CollapsibleRows 的 grid 轨道 + inert 承担。
  const renderUpstreamExpansion = () => {
    // 从未展开过 → 没有可动画的内容（查询也从未发出），整段不渲染；展开过就保留内容，
    // 让 CollapsibleRows 的 0fr 过渡有对象可压（design review H2）。
    if (!upstreamExpanded && aheadBehind.data === undefined && !aheadBehind.isLoadingError) {
      return null;
    }
    if (aheadBehind.isPending) {
      return <ListRowSkeleton action="chevron" count={2} embedded marker={false} />;
    }
    if (aheadBehind.isLoadingError) {
      // 卡内失败提示：水平内距由卡片承担，不再叠加 --row-inset（会变成 32）。
      return <div className="py-2 text-footnote text-ink-2">{t("git.loadFailed")}</div>;
    }
    const directions = [
      {
        key: "ahead",
        commits: aheadBehind.data?.aheadCommits ?? [],
        label: t("git.upstreamAhead", { n: ahead }),
        show: ahead > 0,
      },
      {
        key: "behind",
        commits: aheadBehind.data?.behindCommits ?? [],
        label: t("git.upstreamBehind", { n: behind }),
        show: behind > 0,
      },
    ];
    return directions
      .filter((direction) => direction.show)
      .map((direction) => (
        <Fragment key={direction.key}>
          {/* 卡内非行文本的水平内距由卡片（`.sgroup`）承担，这里不能再叠加 px-4——「内容列
              对齐」要求它与同卡行的文字列同起（design review H1）。 */}
          <div className="pb-1 pt-2 text-footnote text-ink-2">{direction.label}</div>
          {direction.commits.map((commit) => (
            <GitCommitRow
              className="gitsub"
              commit={commit}
              key={commit.hash}
              onClick={() => onOpenCommit?.(commit.hash)}
            />
          ))}
        </Fragment>
      ));
  };

  return (
    <ToolPanel tool="git">
      {/* 根上下文 = 查看的分支（视图选择，不 checkout）。设置式勾选行（radiogroup）：
          查看中的分支必须入选（切到远程分支后上下文不能消失）；≤6 个分支全部内联，
          >6 才截前 5 +「全部分支」入口（导航行另起一张卡——radiogroup 内只能放 radio）。
          查看非 HEAD 的行副行标明本地实际检出在哪，避免误当成分支已切走。 */}
      {headName !== "" ? (
        <>
          <SectionTitle>{t("git.sectBranch")}</SectionTitle>
          {/* 分支列表失败不投影成「仓库只有一个分支」的真值：保留 diff.branch 合成的
              HEAD 行，同时显式报错（错误不是空数据）。 */}
          {branches.isLoadingError ? (
            <ResourceStatePanel
              message={branches.error.message}
              title={t("git.loadFailed")}
              tone="danger"
            />
          ) : null}
          <GitBranchRadioGroup label={t("git.sectBranch")}>
            {branchList.rows.map((b) => {
              const rowViewed = viewed === b.name;
              return (
                <GitBranchRow
                  checked={rowViewed}
                  key={b.name}
                  name={b.name}
                  onSelect={() => selectViewed(b.name)}
                  subtitle={
                    // 「已检出」以 headName（diff.branch，轮询）为准，不信 branches 快照
                    // 的 isCurrent——停在面板期间外部 checkout 会让它冻结，出现双「已检出」。
                    rowViewed && b.name !== headName
                      ? t("git.branchPickerSub", { head: headLabel })
                      : !rowViewed && b.name === headName
                        ? t("git.branchCheckedOut")
                        : undefined
                  }
                  title={b.name === "HEAD" ? t("git.detached") : b.name}
                  value={
                    // ↑↓ 只属于「查看检出分支」的上下文：数字取 /git/diff 的 branch
                    // （10s 轮询，与工作区摘要同源），非 HEAD 分支不显示——避免同一指标
                    // 两条管道，也避免给纯查看上下文塞无行动价值的数字。
                    viewingHead &&
                    b.name === headName &&
                    upstream !== undefined &&
                    (ahead > 0 || behind > 0)
                      ? formatAheadBehind(ahead, behind)
                      : undefined
                  }
                />
              );
            })}
          </GitBranchRadioGroup>
          {/* 分支列表失败 / 未截断都要保留入口：失败态下不能因为「拿不到总数」就让用户
              失去进入完整分支页的通道（错误态不显示假计数）。 */}
          {onOpenBranches && (branchList.truncated || branches.isLoadingError) ? (
            <ListGroup className="mt-2" variant="grouped">
              <ListRow
                chevron
                data-git-branch-all=""
                onClick={onOpenBranches}
                title={t("git.allBranches")}
                value={branchList.truncated ? String(branchList.total) : undefined}
              />
            </ListGroup>
          ) : null}
        </>
      ) : null}

      {diff.isPending ? (
        // 首载骨架：此时 HEAD 名尚未解析（branches 依赖 diff 结果），不能先渲染「工作区差异
        // 仅在已检出的 <空> 上显示」这类依赖 HEAD 名的文案。骨架直接进 grouped 卡（embedded），
        // 行内距 / 图标列与真实改动行同形，加载完成不横向跳变。
        // **段标题必须一起渲染**：`.sgroup` 之间没有竖向 margin，段间距全靠 SectionTitle
        // 的外边距——首载时分支卡与工作区骨架卡会贴在一起（2026-12-07 反馈②）。
        <>
          <SectionTitle>{t("git.sectWorktree")}</SectionTitle>
          <ListGroup variant="grouped">
            <ListRowSkeleton count={3} embedded lines={1} />
          </ListGroup>
        </>
      ) : diff.isLoadingError ? (
        // 错误态（批 2 收敛）：原落「暂无改动」伪空态（失败被当成没有文件）。
        <ResourceStatePanel
          message={diff.error.message}
          title={t("git.loadFailed")}
          tone="danger"
        />
      ) : viewingHead ? (
        <>
          <SectionTitle>{t("git.sectWorktree")}</SectionTitle>
          {/* 工作区改动列表 = 一张分组卡；提交是关键操作，放卡下方（不塞进卡片当普通行）。 */}
          <ListGroup variant="grouped">
            {files.map((file) => (
              /* 列表单源：独立图标列（IconTile，与文件树同构）+ mono 路径 +
                 行尾增删计数 + 状态徽章（M/A/D/R 字母，颜色不是唯一信息载体）+ 披露箭头；
                 卡内出血/分隔线/按压全由原语承担。 */
              <ListRow
                chevron
                icon={<IconTile color="gray" icon="file" />}
                key={`${file.scope}/${file.path}`}
                meta={<GitStatusBadge status={file.status} />}
                mono
                onClick={() => {
                  // 长按后松手的合成 click 抑制（03w 文件行同款）。
                  if (lp.guardClick()) return;
                  onOpenGitFile(file);
                }}
                onContextMenu={(e) => ctx.openAt(`${file.scope}/${file.path}`, e)}
                title={file.path}
                value={
                  hasGitDiffCounts(file.addedLines, file.removedLines) ? (
                    <GitDiffCounts added={file.addedLines} removed={file.removedLines} />
                  ) : undefined
                }
                {...lp.bind(`${file.scope}/${file.path}`)}
              />
            ))}
            {files.length === 0 ? (
              <div className="py-3 text-footnote text-ink-2">{t("git.noChanges")}</div>
            ) : null}
          </ListGroup>
          {/* 05e 改动行菜单（02c 单一容器）。卡外渲染：隐藏 trigger 不得成为卡的
              :last-child（会吃掉末行圆角）；退场保留最后一个命中文件常驻挂载。 */}
          {shownGitMenuFile ? (
            <ActionMenu
              contextMenuPoint={ctx.pointFor(`${shownGitMenuFile.scope}/${shownGitMenuFile.path}`)}
              items={changeMenuItems(shownGitMenuFile)}
              onContextMenuClose={ctx.close}
              trigger={<span className="hidden" />}
            />
          ) : null}
          {copied ? <div className="cap mt-2 px-4">{t("files.copied")}</div> : null}
          {files.length > 0 ? (
            // glisse 主按钮：filled = primary action（glisse 规范）；w-full 必须由外层
            // 承担左右边距（.lg-button 的 width 不扣 margin）。桌面面板拖宽后按钮跟着
            // 变宽会显得过宽（2026-12-07 反馈①）→ 桌面限宽 20rem 并居中；移动维持全宽
            // （`sm` = 1024px 断点，见 index.css）。
            <div className="mx-auto mt-3 w-full max-w-[calc(100%-2rem)] shrink-0 sm:max-w-80">
              <Button
                className="git-commit-btn w-full"
                data-git-commit-action=""
                icon={<ShellIcon className="size-5" name="git-commit" />}
                onClick={() => setCommitOpen(true)}
                size="lg"
                tint="var(--primary)"
                variant="filled"
              >
                {t("git.commitAction", { n: files.length })}
              </Button>
            </div>
          ) : null}
          {/* 与上游的差异是工作区之下的独立分组：统计进段标题、折叠控件在标题行右侧
              （项目页 SectionHeader 同款，2026-12-06 反馈①）；展开 = 一张卡内两个
              方向子标签 + 提交行（点开提交详情）。无 upstream 或 ↑↓ 全 0 时整段不渲染。 */}
          {upstream !== undefined && (ahead > 0 || behind > 0) ? (
            <>
              <SectionTitle
                action={
                  <span className="inline-flex items-center gap-2 tabular-nums">
                    <span className="text-subhead text-on-surface-muted">
                      {formatAheadBehind(ahead, behind)}
                    </span>
                    <ShellIcon
                      className={`size-4 shrink-0 text-on-surface-muted transition-[rotate] duration-200 motion-reduce:transition-none ${
                        upstreamExpanded ? "rotate-90" : ""
                      }`}
                      name="chevron-right"
                    />
                  </span>
                }
                aria-expanded={upstreamExpanded}
                data-list-collapse
                onClick={() => setUpstreamExpanded((value) => !value)}
              >
                {t("git.sectUpstream")}
              </SectionTitle>
              <CollapsibleRows expanded={upstreamExpanded}>
                <ListGroup variant="grouped">{renderUpstreamExpansion()}</ListGroup>
              </CollapsibleRows>
              {/* 推送是关键操作，与提交按钮同构：独立全宽 filled 主按钮，不塞进卡片；
                  桌面限宽 20rem 居中（反馈①，同上）。 */}
              {ahead > 0 ? (
                <div className="mx-auto mt-3 w-full max-w-[calc(100%-2rem)] shrink-0 sm:max-w-80">
                  <Button
                    className="git-push-btn w-full"
                    data-git-push-action=""
                    icon={<ShellIcon className="size-5" name="arrow-up" />}
                    onClick={() => setPushOpen(true)}
                    size="lg"
                    tint="var(--primary)"
                    variant="filled"
                  >
                    {t("git.pushAction", { n: ahead })}
                  </Button>
                </div>
              ) : null}
              <PushDialog
                ahead={ahead}
                onOpenChange={setPushOpen}
                open={pushOpen}
                projectName={projectName}
                upstream={upstream}
              />
            </>
          ) : null}
        </>
      ) : headName !== "" ? (
        // 查看非检出分支：工作区 / 上游都属于 HEAD，不渲染空态冒充「没有改动」。
        <div className="mt-1 px-4 py-2 text-footnote text-ink-2">
          {t("git.worktreeHeadOnly", { head: headLabel })}
        </div>
      ) : null}

      {/* 历史属于查看的分支（根上下文的下级）。 */}
      {onOpenCommit ? (
        <>
          <SectionTitle>{t("git.sectHistory")}</SectionTitle>
          {log.isLoadingError ? (
            // 错误态（批 2 收敛）：错误不是空数据，不投影成「暂无提交」；面板在卡外渲染
            // （ResourceStatePanel 自带 p-4，放进卡里会双层内距）。「全部历史」仍可进入。
            <ResourceStatePanel
              message={log.error.message}
              title={t("git.loadFailed")}
              tone="danger"
            />
          ) : null}
          <ListGroup variant="grouped">
            {log.isPending ? (
              // 首载骨架（§6.12o），同工作区段语义。提交行 = 标题 + 副行（作者·时间），
              // 无行尾值（hash 已从列表层移除）→ 双条 + 无尾块，与真实行同形。
              <ListRowSkeleton action="none" count={2} embedded marker={false} />
            ) : log.isLoadingError ? null : (
              <>
                {commits.map((commit) => (
                  <GitCommitRow
                    commit={commit}
                    key={commit.hash}
                    onClick={() => onOpenCommit(commit.hash)}
                  />
                ))}
                {commits.length === 0 ? (
                  <div className="py-3 text-footnote text-ink-2">{t("git.noCommits")}</div>
                ) : null}
              </>
            )}
            {/* 「全部历史」与上方提交行同列对齐（提交行无行首图标，这里也不放 IconTile）。 */}
            {onOpenHistory ? (
              <ListRow
                chevron
                data-git-all-history=""
                onClick={onOpenHistory}
                title={t("git.allHistory")}
              />
            ) : null}
          </ListGroup>
        </>
      ) : null}

      {/* 03m2/03m3 写操作层（单源收 GitToolPanel 内部：装配点零改动；mutation 失败保持
          开层，成功失效缓存后关）。 */}
      <CommitSheet
        branch={branch?.name ?? "HEAD"}
        files={files}
        onOpenChange={setCommitOpen}
        open={commitOpen}
        projectName={projectName}
      />
      {discardTarget ? (
        <DiscardDialog
          branch={branch?.name ?? "HEAD"}
          file={discardTarget}
          onOpenChange={(open) => {
            if (!open) setDiscardTarget(null);
          }}
          open
          projectName={projectName}
        />
      ) : null}
    </ToolPanel>
  );
}

// ── 03o 文件工具 + 03w 长按菜单（M4）────────────────────────────────────────

export type FilesToolPanelProps = {
  projectName: string;
  /** cwd（可选受控：传 currentPath+onPathChange = 调用方持记忆跨卸载保活，§13 回退语义由
   * 调用方守；未传退内部 state——右栏语境无跨卸载保活诉求）。 */
  currentPath?: string;
  /** 03x header 搜索框的查询（提升共享：chip 与面板结果列表同 query state；右栏语境不传
   * = 无搜索态，装配规则「无承载 chip 不装配搜索」）。 */
  searchQuery?: string;
  onPathChange?: (path: string) => void;
  onOpenFile: (projectName: string, path: string) => void;
  /** 03w/05e「在 Git 中查看 diff」（移动 = git file focus；右栏 = 栏内 diff 详情态）。 */
  onOpenGitFile: (file: { path: string; scope: GitDiffScope }) => void;
  /** listing/diff 轮询开关（2026-10-12 反馈④；默认开）。语义同 GitToolPanel.pollingEnabled。 */
  pollingEnabled?: boolean;
};

/**
 * 文件工具面板（03o 移动原生形态，双端共享）：目录行（.p.dir + ›）+ 文件行（.ic + mono path +
 * mtime + git badge + ›）。git worktree 改动态 join（同 key diff query 与 GitChangesList
 * 去重）——有改动的文件行尾显 badge（03o 编号③）。文件行长按/右键 = 03w ∪ 05e 菜单并集
 * （打开预览/复制路径/在 Git 查看 diff〔条件 dirty〕/重命名/移动/上传/删除）；目录行 = 进入 +
 * 新建到此/上传到此。写操作 mutation 后失效 files + git diff 缓存。
 */
export function FilesToolPanel({
  projectName,
  currentPath: currentPathProp,
  searchQuery = "",
  onPathChange,
  onOpenFile,
  onOpenGitFile,
  pollingEnabled = true,
}: FilesToolPanelProps) {
  const { t } = useT();
  const queryClient = useQueryClient();
  // cwd：受控可选（受控 = 调用方持持久化记忆；未受控退内部 state，右栏语境）。
  const [internalPath, setInternalPath] = useState("");
  const path = currentPathProp ?? internalPath;
  const changePath = onPathChange ?? setInternalPath;
  // 与 FilesPanel 同 key（queryScope "files"）——工具面板与浮层文件树共享缓存。
  // 轮询（2026-10-12 反馈④：放置不动时文件树不因外部变化刷新）；invisible 保活容器由
  // pollingEnabled gate（节奏单源 PANEL_POLL_MS，与 FilesPanel 的同 key observer 各自持）。
  const listing = useQuery({
    queryKey: ["projects", projectName, "files", path],
    queryFn: () => listProjectFiles(projectName, path || undefined),
    refetchInterval: pollingEnabled ? PANEL_POLL_MS : false,
  });
  // 路径不存在回退（§13，与 FilesPanel 受控模式同语义）：持久化 cwd 记忆指向已删除目录时
  // listing 报错 → 回根 + changePath("") 清记忆（queryKey 变化时新查询 pending、error 归零
  // 不误触发；effect 只依赖 error）。
  useEffect(() => {
    if (listing.error !== null && path !== "") {
      changePath("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing.error]);
  const diff = useQuery({
    queryKey: gitDiffListQueryKey(projectName),
    queryFn: () => listProjectGitDiff(projectName),
    // 同 GitToolPanel diff：轮询让文件行的 git badge 随外部 git 操作刷新（反馈④）。
    refetchInterval: pollingEnabled ? PANEL_POLL_MS : false,
  });
  // path → 改动态（worktree 改动优先；03o 编号③「git 工作区改动态 join 文件浏览」）。
  const dirty = useMemo(() => {
    const map = new Map<string, GitDiffFileSummary>();
    if (diff.data?.repository !== true) return map;
    for (const f of diff.data.files) {
      if (!map.has(f.path)) map.set(f.path, f);
    }
    return map;
  }, [diff.data]);
  // 03w 复制路径反馈（sheet 关闭后行下 cap 短暂显示「已复制」）。
  const { copied, copy } = useCopyFeedback();
  // 03x 搜索态（query 提升在 mobile-workbench header chip，非空 → 面板渲染结果列表）。
  // keepPreviousData（§6.12o review 修复）：逐键换 query key 时保持上一份结果不闪。
  const trimmedQuery = searchQuery.trim();
  const search = useQuery({
    queryKey: ["projects", projectName, "files", "search", trimmedQuery],
    queryFn: () => searchProjectFiles(projectName, trimmedQuery),
    enabled: trimmedQuery.length > 0,
    placeholderData: keepPreviousData,
  });
  // 03z 上传/03y 新建入口：hidden input + 目标目录 ref（菜单 onSelect → click 时序安全）。
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetDirRef = useRef("");
  const openUploadPicker = (targetDir: string) => {
    uploadTargetDirRef.current = targetDir;
    uploadInputRef.current?.click();
  };
  // 03y 新建 sheet 状态（open = parentPath 非空持有；null = 关）+ 03w2/03w3 状态（open =
  // target entry 持有，null = 关）。03y/03w2/03w3 组件单源在 files/，本层只持 state 并接线。
  const [newItemParentPath, setNewItemParentPath] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<ProjectFileEntry | null>(null);
  const [moveTarget, setMoveTarget] = useState<ProjectFileEntry | null>(null);
  const { confirm, holder: confirmHolder } = useConfirm();
  // 长按/右键菜单状态收敛 FileTreeRows 内部（批 11 真同构；本层只经 menuItemsFor 注入编排）。

  // 写操作公共失败/成功：失效 files 列表 + git diff（rename/move/delete 都可能改两者）。
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["projects", projectName, "files"] });
    void queryClient.invalidateQueries({
      queryKey: gitDiffListQueryKey(projectName),
    });
  };
  const renameMutation = useMutation({
    mutationFn: ({
      entry,
      newName,
      targetDir,
    }: {
      entry: ProjectFileEntry;
      newName: string;
      targetDir?: string;
    }) => renameFile(projectName, entry.path, newName, targetDir),
    onSuccess: invalidate,
  });
  const deleteMutation = useMutation({
    mutationFn: (entryPath: string) => deleteFile(projectName, entryPath),
    onSuccess: invalidate,
  });

  const menuItems = (entry: ProjectFileEntry) => [
    {
      label: t("files.menuOpenPreview"),
      icon: <ShellIcon name="eye" />,
      onSelect: () => onOpenFile(projectName, entry.path),
    },
    {
      // 下载（2026-12-09 文件功能批，与 FilesPanel 行菜单同款 key/同一条 util 单源）。
      label: t("files.menuDownload"),
      icon: <ShellIcon name="download" />,
      onSelect: () => {
        void downloadFile(entry.name, rawProjectFileUrl(projectName, entry.path));
      },
    },
    {
      label: t("files.menuCopyPath"),
      icon: <ShellIcon name="edit" />,
      onSelect: () => copy(`${projectName}/${entry.path}`),
    },
    ...(dirty.has(entry.path)
      ? [
          {
            label: t("files.menuViewDiff"),
            icon: <ShellIcon name="git-nav" />,
            onSelect: () => {
              const found = dirty.get(entry.path);
              if (found) onOpenGitFile({ path: found.path, scope: found.scope });
            },
          },
        ]
      : []),
    {
      label: t("files.rename"),
      icon: <ShellIcon name="edit" />,
      onSelect: () => setRenameTarget(entry),
    },
    {
      label: t("files.menuMove"),
      icon: <ShellIcon name="project" />, // folder 形状（目录行同款）；name="folder" 未注册渲染空白（M10 用户反馈）
      onSelect: () => setMoveTarget(entry),
    },
    {
      // 05e 菜单并集补「上传文件…」（桌面 FilesPanel 05e 5 项同款 key,上传到当前目录）。
      label: t("files.menuUpload"),
      icon: <ShellIcon name="upload" />,
      onSelect: () => openUploadPicker(path),
    },
    {
      label: t("files.delete"),
      icon: <ShellIcon name="trash" />,
      variant: "destructive" as const,
      onSelect: () => {
        // 03w4：文件夹正文换「及其中全部内容」措辞（子树计数不可得，用可达措辞）；
        // 文件带 dirty 徽标时追加警示（03w4 ②——橙色警示条形制不做，文案警示保留，记 diverge）。
        const isDir = entry.type === "directory";
        const baseMessage = isDir
          ? t("files.deleteConfirmFolder", { name: entry.name })
          : t("files.deleteConfirm", { name: entry.name });
        const warn = !isDir && dirty.has(entry.path) ? `\n\n${t("files.deleteDirtyWarn")}` : "";
        void confirm({
          title: t("files.delete"),
          message: `${baseMessage}${warn}`,
          cancelLabel: t("cancel"),
          confirmLabel: t("files.delete"),
          tone: "danger",
        }).then((ok) => {
          if (ok) deleteMutation.mutate(entry.path);
        });
      },
    },
  ];

  // 03z pin①「长按文件夹行 → 上传到此」+ 03o pin④「增=新建」：目录行菜单（进入/新建到此/上传到此）。
  const dirMenuItems = (entry: ProjectFileEntry) => [
    {
      label: t("files.menuCreateHere"),
      icon: <ShellIcon name="folder-plus" />,
      onSelect: () => setNewItemParentPath(entry.path),
    },
    {
      label: t("files.menuUploadHere"),
      icon: <ShellIcon name="upload" />,
      onSelect: () => openUploadPicker(entry.path),
    },
  ];

  const entries = listing.data?.entries ?? [];
  const parentPath = listing.data?.parentPath ?? null;

  // 03x 搜索态：非空 query → 结果列表（.res 计数 + .hrow 行，点击 → 预览）。面板早退分支。
  if (trimmedQuery.length > 0) {
    const matches = search.data?.matches ?? [];
    return (
      <ToolPanel tool="files">
        <div className="res">
          {search.data?.truncated === true
            ? t("files.searchTruncated", { n: matches.length })
            : t("files.searchCount", { n: matches.length })}
        </div>
        {matches.map((m) => (
          /* 2026-12-05 列表单源：命中行 = plain 行原语（IconTile 图标列 + mono 路径 +
             dirty 徽章归 .mt 行尾槽）。容器 = ToolPanel 的 .sgroup.plain。 */
          <button
            className="setrow cursor-pointer"
            key={m.path}
            onClick={() => {
              onOpenFile(projectName, m.path);
            }}
            type="button"
          >
            <IconTile
              color={m.type === "directory" ? "blue" : "gray"}
              icon={m.type === "directory" ? "project" : "file"}
            />
            <span className="tx">
              <span className="tt mono">{m.path}</span>
            </span>
            {dirty.has(m.path) ? (
              <span className="mt">
                <GitStatusBadge status={dirty.get(m.path)!.status} />
              </span>
            ) : null}
          </button>
        ))}
        {search.isPending ? (
          // 搜索首载骨架（§6.12o review 收敛）：与 wiki 搜索同款 ListRowSkeleton，替换原
          // 纯文案「正在加载文件...」；keepPreviousData 下逐键切 key 不再进入此分支。
          // 行单行（icon + mono path + badge）→ lines=1。
          <ListRowSkeleton count={3} lines={1} />
        ) : search.isLoadingError ? (
          // 搜索错误行（批 2 收敛）：原落「无匹配」伪空态；轻量形态（market MCP 段先例），
          // message 为第一手错误信息。
          <p className="px-[var(--row-inset)] py-2 text-footnote text-error">
            {search.error.message}
          </p>
        ) : matches.length === 0 ? (
          <div className="px-[var(--row-inset)] py-2 text-footnote text-ink-2">
            {t("files.searchEmpty")}
          </div>
        ) : null}
      </ToolPanel>
    );
  }

  return (
    <ToolPanel tool="files">
      {/* 03o 目录面包屑 cap（03o 编号①：.. 返回上级）；header toolChip 已有 .crumb 导航，
        此处补「..」上一级行（ParentDirRow 单源，与全局文件子目录层同构同源）。 */}
      {parentPath !== null ? (
        <ParentDirRow onNavigate={changePath} parentPath={parentPath} />
      ) : null}
      {/* 首载骨架（§6.12o 批次 2）：仅 isPending（无缓存数据）显，与 FilesPanel 同款 count=5；
        行单条（面档）→ lines=1 同形；目录内容到后空目录仍走真空态（无行）。 */}
      {listing.isPending ? (
        <ListRowSkeleton count={5} lines={1} />
      ) : listing.isLoadingError ? (
        // 目录错误态（批 2 收敛）：原 FileTreeRows 收空 entries 裸空白。子目录失败由 §13
        // 回根 effect 兜住自动回根；根目录失败此前无任何反馈（重试随 query refetch）。
        <ResourceStatePanel
          message={listing.error.message}
          title={t("files.errorTitle")}
          tone="danger"
        />
      ) : (
        /* 批 11 真同构：行 DOM/守卫链/长按右键菜单收敛 FileTreeRows 单源（与 FilesPanel 同一份
           代码）。items 构造（menuItems/dirMenuItems 按类型分支）/dirty 徽标/diff 编排留容器，
           经 menuItemsFor/renderTrailing 注入；mtime 渲染统一 FileTreeRows 内部实现
          （mtimeRelative wrapper 退役）。 */
        <FileTreeRows
          entries={entries}
          menuItemsFor={(entry) =>
            entry.type === "directory" ? dirMenuItems(entry) : menuItems(entry)
          }
          onOpenDirectory={changePath}
          onPreviewFile={(p) => onOpenFile(projectName, p)}
          renderTrailing={(entry) => {
            const dirtyFile = dirty.get(entry.path);
            return dirtyFile ? <GitStatusBadge status={dirtyFile.status} /> : null;
          }}
        />
      )}
      {/* 03z 上传队列卡（.upcard，与桌面 FilesPanel 双端单源）。 */}
      <UploadQueueCard />
      {/* 03o pin④ 底部 .links「新建…/上传文件」文字链退役（批 13 追加真机反馈：新建/上传
          已统一 FAB AddMenu——移动 renderPanelFab，桌面右栏该行本就 lg 隐藏）。hidden input
          保留：行菜单「上传文件…/上传到此」仍走 openUploadPicker → click。 */}
      <input
        ref={uploadInputRef}
        className="hidden"
        type="file"
        multiple
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            enqueueUploads(projectName, uploadTargetDirRef.current, Array.from(e.target.files));
          }
          e.target.value = "";
        }}
      />
      {copied ? (
        <div className="cap mt-2 px-[var(--row-inset)]">{t("files.copied")}</div>
      ) : (
        <>
          {/* 页脚提示分档（同一 DOM 两文案显隐，grplabel hidden lg:block 反向先例）：
              移动 = 03o 面包屑操作提示；桌面 = 05e:64 拖拽上传提示（长按语义在桌面
              不成立）。10e absolute 贴底不取——遮内容，文档流尾行记 diverge。 */}
          <div className="cap mt-4 px-[var(--row-inset)] lg:hidden">{t("files.capBreadcrumb")}</div>
          <div className="cap mt-4 hidden px-[var(--row-inset)] lg:block">
            {t("files.capDesktop")}
          </div>
        </>
      )}
      {/* 03y/03w2/03w3 受控 sheet/dialog（open = state 非空持有）+ 删除 confirm holder。
        NewItemSheet 的重名即时校验对比同层名单（当前 cwd 层新建时才可得；子目录新建时
        siblingNames 传空名单跳过即时校验，由服务端 409 兜底行内显示）。 */}
      {newItemParentPath !== null ? (
        <NewItemSheet
          onOpenChange={(next) => {
            if (!next) setNewItemParentPath(null);
          }}
          open
          parentPath={newItemParentPath}
          projectName={projectName}
          siblingNames={newItemParentPath === path ? entries.map((e) => e.name) : []}
        />
      ) : null}
      {renameTarget !== null ? (
        <RenameDialog
          initialName={renameTarget.name}
          onSubmit={(newName) => {
            if (renameTarget) renameMutation.mutate({ entry: renameTarget, newName });
          }}
          siblings={entries.filter((e) => e.name !== renameTarget.name).map((e) => e.name)}
          open
          onOpenChange={(next) => {
            if (!next) setRenameTarget(null);
          }}
        />
      ) : null}
      {moveTarget !== null ? (
        <MoveSheet
          entryName={moveTarget.name}
          excludePath={moveTarget.path}
          onSubmit={(targetDir) => {
            renameMutation.mutate({
              entry: moveTarget,
              newName: moveTarget.name,
              targetDir: targetDir.length > 0 ? targetDir : undefined,
            });
          }}
          open
          projectName={projectName}
          onOpenChange={(next) => {
            if (!next) setMoveTarget(null);
          }}
        />
      ) : null}
      {confirmHolder}
    </ToolPanel>
  );
}

// ── 03p Wiki 工具（M4）───────────────────────────────────────────────────────

type WikiGroup = { key: string; title: string; pages: WikiIndexResponse["pages"] };

/** 03p 分组树派生（纯函数）：首页面首个 tag 分组、无 tag 归「未分组」（客户端派生，
 * 服务端 index 无分组概念）。 */
function groupWikiPages(pages: WikiIndexResponse["pages"], ungroupedTitle: string): WikiGroup[] {
  const groups = new Map<string, WikiGroup>();
  for (const page of pages) {
    const key = page.tags[0] ?? "";
    const title = key || ungroupedTitle;
    const existing = groups.get(key || "__ungrouped__");
    if (existing) existing.pages.push(page);
    else groups.set(key || "__ungrouped__", { key: key || "__ungrouped__", title, pages: [page] });
  }
  return [...groups.values()];
}

export type WikiToolPanelProps = {
  projectName: string;
  /** header wsearch 展开的查询输入（可选受控：传 query+onQueryChange = 调用方持 header
   * chip 联动 state；未传 = 无搜索态——右栏语境无承载 chip 不装配搜索，装配规则）。 */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** 行点击 / 05e 行菜单「打开页面」（移动 = L3 阅读页；右栏 = 栏内阅读态）。 */
  onOpenPage: (slug: string) => void;
};

/**
 * Wiki 工具面板（03p 移动原生形态，双端共享）：搜索态（query 非空 → searchWiki 匹配页列表）→
 * 分组树（.tgrp 折叠组头 + ListRow 页行）。页行行尾 .wref ✦ 紫标 = 该页已被注入过 agent 会话
 * （workbenchWikiRefsAtom 反查），注入会话数在 title / aria-label（03p 编号②「已注入」态）。页行
 * 右键/长按 = 05e 2 项菜单「打开页面 / 复制链接」（第十一轮右栏 WikiPanel 同款迁移，02c 单一
 * 菜单容器）。同 key wiki-index 与移动 L3 wiki 阅读页去重。
 */
export function WikiToolPanel({
  projectName,
  query = "",
  onQueryChange,
  onOpenPage,
}: WikiToolPanelProps) {
  const { t } = useT();
  const refsWithSession = useAtomValue(workbenchWikiRefsAtom);
  const index = useWikiIndex(projectName, WIKI_QUERY_SCOPE);
  // 搜索态 query（enabled: 非空防抖省略——wiki 库小，直查）。keepPreviousData（§6.12o review
  // 修复）：逐键换 query key 时保持上一份结果，不闪骨架。
  const trimmed = query.trim();
  const search = useQuery({
    queryKey: ["projects", projectName, WIKI_QUERY_SCOPE, "wiki-search", trimmed],
    queryFn: () => searchWiki(projectName, trimmed),
    enabled: trimmed.length > 0,
    placeholderData: keepPreviousData,
  });
  // D13 注入反查：任一会话注入过该页 = ref 标记（wikiRefs[projectName] 展平计数）。
  const refsBySlug = useMemo(() => {
    const perProject = refsWithSession[projectName] ?? {};
    const counts = new Map<string, number>();
    for (const refs of Object.values(perProject)) {
      for (const ref of refs) counts.set(ref.slug, (counts.get(ref.slug) ?? 0) + 1);
    }
    return counts;
  }, [refsWithSession, projectName]);
  // 05e 行菜单（02c 单一菜单容器：find(pointFor) 命中才挂；触屏长按 = 同一菜单入口）。
  const ctx = useRowContextMenu();
  const lp = useLongPressActions(ctx.openAt);
  // 退场保留（搜索态/列表态共用 last slug）：point 清空瞬间卸载会截断 glisse 退场 spring
  //（§9 同族）——关闭态沿用最后命中 slug 常驻挂载（point 已为 null，卡不再重开）。
  const lastWikiSlugRef = useRef<string | null>(null);
  const wikiMenuItems = (slug: string, clearQuery = false) => [
    {
      label: t("wiki.menuOpen"),
      icon: <ShellIcon name="pages-nav" />,
      onSelect: () => {
        if (clearQuery) onQueryChange?.("");
        onOpenPage(slug);
      },
    },
    {
      label: t("wiki.copyLink"),
      icon: <ShellIcon name="edit" />,
      onSelect: () => {
        void navigator.clipboard.writeText(
          `${window.location.origin}/projects/${encodeURIComponent(projectName)}/wiki/${encodeURIComponent(slug)}`,
        );
      },
    },
  ];
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const groups = useMemo(
    () => groupWikiPages(index.data?.pages ?? [], t("wiki.groupUngrouped")),
    [index.data, t],
  );
  // 退场保留（列表态）：point 清空瞬间卸载会截断 glisse 退场 spring（§9 同族）。
  const wikiHitSlug =
    groups.flatMap((group) => group.pages).find((p) => ctx.pointFor(p.slug))?.slug ?? null;
  if (wikiHitSlug) lastWikiSlugRef.current = wikiHitSlug;
  const shownWikiSlug = wikiHitSlug ?? lastWikiSlugRef.current;

  if (trimmed.length > 0) {
    const matches = search.data?.matches ?? [];
    // 退场保留：point 清空瞬间卸载会截断 glisse 退场 spring（§9 同族）。
    const searchHitSlug = matches.find((m) => ctx.pointFor(m.slug))?.slug ?? null;
    if (searchHitSlug) lastWikiSlugRef.current = searchHitSlug;
    const shownSearchSlug = searchHitSlug ?? lastWikiSlugRef.current;
    return (
      <ToolPanel tool="wiki">
        <div className="sect">{t("wiki.searchPlaceholder")}</div>
        {search.isPending ? (
          // 首载骨架（§6.12o）：防搜索请求在途显「无匹配」伪空态。
          <ListRowSkeleton action="meta" count={2} marker={false} />
        ) : search.isLoadingError ? (
          // 搜索错误行（批 2 收敛）：原落「没有匹配的页面」伪空态（files 搜索同款轻量形态）。
          <p className="px-[var(--row-inset)] py-2 text-footnote text-error">
            {search.error.message}
          </p>
        ) : (
          <>
            {matches.map((m) => (
              <ListRow
                chevron
                key={m.slug}
                onClick={() => {
                  if (lp.guardClick()) return;
                  onQueryChange?.("");
                  onOpenPage(m.slug);
                }}
                onContextMenu={(e) => ctx.openAt(m.slug, e)}
                subtitle={m.lines[0] ?? undefined}
                title={m.title}
                value={m.updated}
                {...lp.bind(m.slug)}
              />
            ))}
            {matches.length === 0 ? (
              <div className="px-[var(--row-inset)] py-2 text-footnote text-ink-2">
                {t("wiki.searchNoMatch")}
              </div>
            ) : null}
          </>
        )}
        {shownSearchSlug ? (
          <ActionMenu
            contextMenuPoint={ctx.pointFor(shownSearchSlug)}
            items={wikiMenuItems(shownSearchSlug, true)}
            onContextMenuClose={ctx.close}
            trigger={<span className="hidden" />}
          />
        ) : null}
      </ToolPanel>
    );
  }

  return (
    <ToolPanel tool="wiki">
      {index.isPending ? (
        // 首载骨架（§6.12o）：防「加载中 = 暂无页面」伪空态；后台刷新（isFetching）不进来。
        // 页行 = 图标方块 + 标题/副行 + 行尾时间 → 与真实行逐层同形。
        <ListRowSkeleton action="meta" count={3} />
      ) : index.isError ? (
        // 错误态（批 2 收敛）：原落「Agent 通过 wiki MCP 工具写入的页面…」引导文案伪空态。
        // 重试按钮（真机报障：signal timed out 后原无恢复动作），与 pages 面板错误态同构。
        <ResourceStatePanel
          message={index.error.message}
          title={t("wiki.loadFailed")}
          tone="danger"
        >
          <div className="mt-3">
            <ActionButton
              compact
              disabled={index.isFetching}
              onClick={() => void index.refetch()}
              tone="accent"
            >
              <span className="inline-flex items-center gap-1">
                <ShellIcon className="h-3.5 w-3.5" name="refresh" />
                {t("retry")}
              </span>
            </ActionButton>
          </div>
        </ResourceStatePanel>
      ) : (
        <>
          {groups.map((group) => {
            const isCollapsed = collapsed.has(group.key);
            return (
              <div key={group.key}>
                {/* 组头 = 可折叠段标签（Apple 列表 section header 形态：13/400 ink-2、
                    sentence case；披露箭头替代字符三角）。计数留在右侧。 */}
                <button
                  aria-expanded={!isCollapsed}
                  className="tgrp w-full cursor-pointer text-left"
                  onClick={() => toggle(group.key)}
                  type="button"
                >
                  <span className="tw">
                    <ShellIcon
                      className="h-3 w-3"
                      name={isCollapsed ? "chevron-right" : "chevron-down"}
                    />
                  </span>
                  <span className="n">{group.title}</span>
                  <span className="c">{t("wiki.pagesCount", { n: group.pages.length })}</span>
                </button>
                {isCollapsed
                  ? null
                  : group.pages.map((page) => {
                      const refCount = refsBySlug.get(page.slug) ?? 0;
                      return (
                        <ListRow
                          chevron
                          icon={<IconTile color="purple" icon="book" />}
                          key={page.slug}
                          meta={
                            refCount > 0 ? (
                              <span
                                aria-label={t("wiki.refnote", { n: refCount })}
                                className="wref"
                                // 纯装饰字形 + 文本标签：role="img" 才让 aria-label 生效
                                //（无 role 的 span 上 aria-label 是死属性）。
                                role="img"
                                title={t("wiki.refnote", { n: refCount })}
                              >
                                ✦
                              </span>
                            ) : undefined
                          }
                          onClick={() => {
                            if (lp.guardClick()) return;
                            onOpenPage(page.slug);
                          }}
                          onContextMenu={(e) => ctx.openAt(page.slug, e)}
                          subtitle={page.slug}
                          title={page.title}
                          value={page.updated}
                          {...lp.bind(page.slug)}
                        />
                      );
                    })}
              </div>
            );
          })}
          {groups.length === 0 ? (
            <div className="px-[var(--row-inset)] py-4">
              <ResourceStatePanel message={t("wiki.emptyDesc")} tone="inset" />
            </div>
          ) : null}
        </>
      )}
      {shownWikiSlug ? (
        <ActionMenu
          contextMenuPoint={ctx.pointFor(shownWikiSlug)}
          items={wikiMenuItems(shownWikiSlug)}
          onContextMenuClose={ctx.close}
          trigger={<span className="hidden" />}
        />
      ) : null}
      <div className="cap mt-4 px-[var(--row-inset)]">{t("wiki.readOnlyCap")}</div>
    </ToolPanel>
  );
}

/**
 * 检视面板工具 chip 装配单源（03o crumb+.obtn.srch / 03p wsearch）：移动 InspectionPanel
 * 与桌面 RightPanelTabs 消费同一份（多端同构：行为收敛共享组件、两端只容器不同——真机
 * 反馈 2026-09-29 桌面右栏 Files/Wiki 标签零工具行，批3 遗留补齐）。files/wiki 搜索 query
 * 提升返回给调用方透传工具面板（chip 与列表同 query state，03x 语义）；git 标签不占
 * chip 行（2026-12-06 反馈①，返回 null）。
 */
export function usePanelToolChip({
  currentPath,
  kind,
  onPathChange,
  projectKey,
}: {
  /** files crumb 目录链（受控 cwd：桌面 = workbenchDesktopFilesPathAtom 经 right-panel-tabs
   *  受控传入（批 11）/ 移动 = filesPath）。 */
  currentPath?: string;
  /** 激活标签种类（file 预览标签无 chip；pages 无 chip 槽——「添加根」入口 = 工作台
   *  右栏 FAB ＋（right-panel-tabs / mobile-workbench，2026-11-10 起 header 已删）。 */
  kind: "git" | "files" | "pages" | "wiki" | "file";
  onPathChange?: (path: string) => void;
  projectKey: string;
}): {
  /** files 搜索 query（调用方透传 FilesToolPanel searchQuery）。 */
  filesSearchQuery: string;
  /** wiki 搜索 query 的 setter（调用方透传 WikiToolPanel onQueryChange）。 */
  setWikiSearchQuery: (query: string) => void;
  toolChip: ReactNode;
  /** wiki 搜索 query（调用方透传 WikiToolPanel query）。 */
  wikiSearchQuery: string;
} {
  const { t } = useT();
  // 03x 文件搜索：chip 两态（crumb ↔ .wsearch 输入），query 提升共享给 FilesToolPanel。
  const [filesSearchOpen, setFilesSearchOpen] = useState(false);
  const [filesSearchQuery, setFilesSearchQuery] = useState("");
  // 03p wiki 搜索：chip 点击展开输入，query 提升共享给 WikiToolPanel。
  const [wikiSearchOpen, setWikiSearchOpen] = useState(false);
  const [wikiSearchQuery, setWikiSearchQuery] = useState("");
  const crumbSegments = currentPath ? currentPath.split("/") : [];
  // git 标签不占工具 chip 行（2026-12-06 反馈①：分支 / ↑↓ / 工作区·暂存计数与面板
  // 内容重复）；chip 槽由调用方 `toolChip ? … : null` 跳过。
  const toolChip =
    kind === "files" ? (
      filesSearchOpen ? (
        // 03x ①「行2 内容头变搜索框」：v1.6 真机反馈同构收敛——原 .wsearch chip 内嵌形态
        // 与全局文件/插件页展开态宽度样式不同，统一 CollapsibleSearchRow 单源
        //（AppSearchField + .obtn.srch ✕）。
        <CollapsibleSearchRow
          onChange={setFilesSearchQuery}
          onClose={() => {
            setFilesSearchOpen(false);
            setFilesSearchQuery("");
          }}
          placeholder={t("files.searchPlaceholder")}
          value={filesSearchQuery}
        />
      ) : (
        <>
          {/* 03o 地址栏（.crumb flex:1 撑满行）：批 11 真同构收敛 FileCrumb 单源（与
              FilesPanel 头部同一份 DOM；根段图标语义 = 反馈⑧项目图标 + .cseg 抑制「/」
              前导，均已在 FileCrumb 内部）。搜索钮 = 独立 .obtn.srch chip 在胶囊右侧
             （03o 渐进披露）。 */}
          <FileCrumb
            onNavigate={(p) => onPathChange?.(p)}
            rootLabel={projectKey}
            segments={crumbSegments}
          />
          <button
            className="obtn srch cursor-pointer"
            onClick={() => setFilesSearchOpen(true)}
            type="button"
            aria-label={t("files.searchPlaceholder")}
          >
            <ShellIcon className="size-4" name="magnifyingglass" />
          </button>
        </>
      )
    ) : kind === "wiki" ? (
      <div className="wsearch">
        {wikiSearchOpen ? (
          <input
            autoFocus
            className="h-6 flex-1 bg-transparent text-footnote text-ink-1 outline-none placeholder:text-ink-3"
            onChange={(e) => setWikiSearchQuery(e.target.value)}
            placeholder={t("wiki.searchPlaceholder")}
            value={wikiSearchQuery}
          />
        ) : (
          <button
            className="flex items-center gap-1.5 cursor-pointer"
            onClick={() => setWikiSearchOpen(true)}
            type="button"
          >
            <ShellIcon className="h-[13px] w-[13px] text-ink-2" name="magnifyingglass" />
            <span>{t("wiki.searchPlaceholder")}</span>
          </button>
        )}
      </div>
    ) : undefined;
  return {
    filesSearchQuery,
    setWikiSearchQuery,
    toolChip,
    wikiSearchQuery,
  };
}
