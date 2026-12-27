import type {
  GitCommitLogItem,
  GitDiffScope,
  ProjectFilePreviewResponse,
} from "@agents-remote/shared";
import { undo, redo } from "@codemirror/commands";
import { EditorView } from "@uiw/react-codemirror";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import {
  forwardRef,
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  deleteFile,
  getProjectGitCommitDetail,
  getProjectGitCommitFileDiff,
  getProjectGitFileDiff,
  getProjectGitLog,
  isApiErrorCode,
  listAgentSessions,
  listProjectGitBranches,
  listProjectGitDiff,
  renameFile,
  sendProjectSessionMessage,
} from "../../api/client";
import {
  CodeEditorFallback,
  FileSaveButton,
  PreviewBody,
  ResourceStatePanel,
} from "../files/file-browser";
import { ImageViewer } from "../files/image-viewer";
import { RenderModeToggle } from "../files/render-mode-toggle";
import { useFileEditor, useFilePreview } from "../files/use-file-editor";
import { useConfirm } from "../shell/confirm-dialog";
import { MarkdownString } from "../markdown/MarkdownString";
import { MarkdownLinkContext, type MarkdownLinkHandler } from "../markdown/markdown-components";
import { acceptsWikiBodyLink, resolveWikiBodyLink } from "./wiki-body-link";
import { useT } from "../../i18n";
import {
  ListGroup,
  ListRow,
  ListRowSkeleton,
  LoadingBlock,
  SectionTitle,
} from "../shell/shell-primitives";
import { ActionMenu, type ActionMenuItem } from "../ui/action-menu";
import { IconTile } from "../shell/icons/icon-tile";
import {
  GitBranchRadioGroup,
  GitBranchRow,
  GitCommitRow,
  GitDiffCounts,
  hasGitDiffCounts,
} from "./project-tool-panels";
import { WIKI_QUERY_SCOPE, useWikiIndex, useWikiPage } from "../../hooks/wiki";
import { downloadFile, rawProjectFileUrl } from "../../lib/download-file";
import { usePromptDialog } from "../shell/prompt-dialog";
import { relativeTime } from "./history-list";
import { ShellIcon } from "../shell/icons";
import { ProviderIcon } from "../shell/icons/provider-icon";
import { PhosphorIcon } from "../shell/phosphor-icon";
import {
  WORKBENCH_GIT_TAB_QUERY_SCOPE,
  DiffContent,
  formatAheadBehind,
  gitBranchesQueryKey,
  gitDiffListQueryKey,
  gitFileDiffQueryKey,
  GitStatusBadge,
} from "../git/git-diff-viewer";
import { workbenchWikiRefsAtom } from "../../routes/workbench-model";
import { useViewedGitBranch } from "./use-viewed-git-branch";
import { formatBytes } from "@/lib/format";
import { PANEL_POLL_MS } from "../../lib/query-client";

// CodeEditor 重依赖 CodeMirror（~75KB+），与 FilesPanel 同款 lazy 拆包（编辑态才拉）。
const CodeEditor = lazy(() =>
  import("../files/CodeEditor").then((m) => ({ default: m.CodeEditor })),
);

/**
 * 移动 L3 详情页主体（v2 M4，对标 03q/03r/03t/03u/03v/03s）。nav 形态（back label/标题/⋯）
 * 由 MobileProjectHeader 的 l3 prop 承担，本文件只渲染 nav 下方主体（各组件自带滚动容器）。
 * file/git focus 两页由保活层按 ref.kind 分流挂载（写 layout，进保活）；git history/commit/
 * branches 与 wiki 阅读页是显式子路由（不写 layout，廉价重建）。
 */

// ── 03q 文件预览（L3）────────────────────────────────────────────────────────

/**
 * 扩展名 → .fmeta 类型段标签（workspace-preview 原型英文常量：zh/en 页一致，不走 i18n）。
 * 未知扩展名兜底 = 大写扩展名（.yaml → YAML）；无扩展名 = 大写 basename。
 */
export function fileTypeLabel(name: string): string {
  const base = name.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return base.toUpperCase();
  const ext = base.slice(dot + 1).toLowerCase();
  switch (ext) {
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return "TypeScript";
    case "js":
    case "mjs":
    case "cjs":
    case "jsx":
      return "JavaScript";
    case "md":
    case "markdown":
    case "mdx":
      return "Markdown";
    case "html":
    case "htm":
      return "HTML";
    case "css":
    case "scss":
    case "sass":
      return "CSS";
    case "json":
    case "jsonc":
      return "JSON";
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
      return "Shell";
    case "py":
      return "Python";
    case "go":
      return "Go";
    case "rs":
      return "Rust";
    default:
      return ext.toUpperCase();
  }
}

/** image mediaType → 类型标签（image/png → PNG；异常形态兜底 IMAGE）。 */
export function mediaTypeLabel(mediaType: string): string {
  return (mediaType.split("/")[1] ?? "image").toUpperCase();
}

/**
 * .fmeta 左段（类型·度量）派生：text 源码态 = 行数、md/html 渲染态 = size；image =
 * 宽×高（解码就绪前回落 size）；unsupported/too_large = size（类型 = Binary/扩展名标签）。
 * 更新段独立拼（仅 text 分支有 mtimeMs——v1.5 服务端 preview 响应仅 text 携带，
 * image/unsupported 省略更新段，不伪造数据）。
 */
export function paneFmetaText(
  data: ProjectFilePreviewResponse,
  opts: { renderView: boolean; lineCountLabel: string; imgDims: { w: number; h: number } | null },
): { typeLabel: string; metric: string } {
  const typeLabel = data.type === "unsupported" ? "Binary" : fileTypeLabel(data.name);
  if (data.type === "text") {
    return {
      typeLabel,
      metric: opts.renderView ? formatBytes(data.size) : opts.lineCountLabel,
    };
  }
  if (data.type === "image") {
    return {
      typeLabel,
      metric: opts.imgDims ? `${opts.imgDims.w}×${opts.imgDims.h}` : formatBytes(data.size),
    };
  }
  return { typeLabel, metric: formatBytes(data.size) };
}

// ── v1.6 批 v6.5「点正文任意处进入编辑」tap 判定 ─────────────────────────────
// 原型（tool-files-preview ②/workspace-preview ②/files-global-preview ②）：顶部无编辑钮
//（pencil 退役），点正文命中区最大化。tap = pointerdown 记起点 + click 判位移 ≤ slop
//（桌面拖选文本、移动滚动惯性不误触发）；控件就近消费不冒泡进编辑——button（渲染 toggle
// 等控件）、a（渲染态链接）、input/textarea/select（渲染态任务清单 checkbox 等）、
// [contenteditable]（源码画布）与 [role=button]（语义钮）。
// html 渲染态 iframe 内点击不冒泡出 iframe，属已知边界（先切源码）。
const TAP_SLOP_PX = 10;

/** 控件排除选择器：命中即不进编辑（就近控件自消费）。 */
const TAP_EXCLUDE_SELECTOR =
  "button, a, input, textarea, select, [contenteditable='true'], [role='button']";

function useTapToEdit(onEnter: (click: { x: number; y: number }) => void) {
  const downRef = useRef<{ x: number; y: number } | null>(null);
  return {
    onClick: (e: React.MouseEvent) => {
      const target = e.target as Element;
      if (target.closest(TAP_EXCLUDE_SELECTOR)) return;
      const down = downRef.current;
      downRef.current = null;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > TAP_SLOP_PX) return;
      // 点击坐标随 onEnter 传出：消费方优先用点击时仍存活的源码态实例就地映射 doc 位置
      //（enterEditing），拿不到实例才退视口坐标兜底（第三轮反馈①：光标落点击处）。
      onEnter({ x: e.clientX, y: e.clientY });
    },
    onPointerDown: (e: React.PointerEvent) => {
      downRef.current = { x: e.clientX, y: e.clientY };
    },
  };
}

/**
 * tap-to-edit 进编辑后的光标落点兜底（第三轮反馈①「光标位置和点击位置不符」，2026-10-12
 * 重修见 enterEditing）：主路径 = 点击时旧实例仍在（tapToEdit 仅绑源码态），就地
 * posAtCoords 映射成 **doc 位置**（跨态视口坐标会被布局/焦点变化漂移，doc 位置语义保真）；
 * 仅当点击时拿不到实例或映射失败才退回视口坐标兜底（本函数，布局就绪后映射，null 安全
 * 跳过落默认位）。消费后由调用方清 ref（同一次点击只生效一次）。
 */
export function applyPendingCursor(view: EditorView, click: { x: number; y: number } | null) {
  if (!click) return;
  const pos = view.posAtCoords({ x: click.x, y: click.y });
  dispatchPendingCursor(view, pos);
}

/**
 * 光标落位共用尾段：pos 有效则设 selection 并聚焦，null 安全跳过（落默认位）。
 */
function dispatchPendingCursor(view: EditorView, pos: number | null) {
  if (pos != null) {
    view.dispatch({ selection: { anchor: pos } });
  }
  view.focus();
}

/**
 * 编辑态工具钮组（撤销/重做）：@codemirror/commands view 命令直驱 EditorView。
 * 真机反馈 2026-10-11（7b）：原 FilePreviewPane 底部 .aux 工具条上移进编辑态首行（用户：
 * 元信息行去除，空出位置放工具条内容）——编辑器全高，工具钮不再有软键盘遮挡面；MobileL3
 * 检视页编辑态同批补齐（同构缺口：此前仅 Pane 有 undo/redo）。05h4 原型 .pvaux 即撤销/
 * 重做两钮。
 * 真机反馈 2026-10-12（③「撤销/重做恒灰不符合直觉」）：disabled 绑 history 深度（canUndo/
 * canRedo，CodeEditor onHistoryChange 上抛）而非 view 就绪——无历史/撤到底 = 灰（真禁用），
 * 有历史 = ink-1 可点（灰 = 不可点语义成立）。
 * 真机反馈 2026-10-12（五联②）：「收起键盘」钮退役（软键盘系统自带收起，blur 钮无用）——
 * showDismiss prop 与 i18n files.auxDismissKeyboard 整链删除。
 */
function EditorToolButtons({
  view,
  canRedo,
  canUndo,
}: {
  view: EditorView | null;
  canRedo: boolean;
  canUndo: boolean;
}) {
  const { t } = useT();
  const base = "flex items-center gap-1 border-0 bg-none p-0 text-caption";
  return (
    <>
      <button
        className={
          canUndo ? `${base} cursor-pointer text-ink-1` : `${base} cursor-default text-ink-3`
        }
        disabled={!canUndo}
        onClick={() => view && undo(view)}
        type="button"
      >
        <PhosphorIcon className="size-4 shrink-0" name="arrow-u-up-left" />
        {t("files.auxUndo")}
      </button>
      <button
        className={
          canRedo ? `${base} cursor-pointer text-ink-1` : `${base} cursor-default text-ink-3`
        }
        disabled={!canRedo}
        onClick={() => view && redo(view)}
        type="button"
      >
        <PhosphorIcon className="size-4 shrink-0" name="arrow-u-up-right" />
        {t("files.auxRedo")}
      </button>
    </>
  );
}

export type MobileL3FilePreviewProps = {
  projectName: string;
  /** 项目相对路径。 */
  path: string;
};

/**
 * 03q 文件预览页（批次 3 编辑能力下沉：右栏 Inspector 与移动 focus 双端同构单源）。meta 行
 *（N 行 · 更新 relative；v1.6 编辑/查看 diff 钮退役——「编辑」= 点正文任意处进入，
 *「查看 diff」收 nav ⋯ 菜单）+ 只读源码（CodeEditor editable=false，与编辑态同画布——
 * 反馈④b：源码⇄渲染⇄编辑切换零跳变）；编辑态（CodeEditor + FileSaveButton + ⌘S，保存/
 * dirty 丢弃确认走 useFileEditor 单源，与 FilesPanel inspection 同 query key 共享缓存）。
 * image → ImageViewer；too_large/unsupported → .cap 简要说明。⋯ 菜单（复制内容/复制路径/
 * 查看 diff）由调用方经 header l3.actions 装配。
 */
export function MobileL3FilePreview({ projectName, path }: MobileL3FilePreviewProps) {
  const { t } = useT();
  const { confirm, holder: confirmHolder } = useConfirm();
  // 编辑态（组件内局部；切文件即退出——下方 effect 与 hook 清草稿同步）。
  const [editing, setEditing] = useState(false);
  // 撤销/重做可用性（CodeEditor onHistoryChange 逐事务上抛 undoDepth/redoDepth>0）。
  const [hist, setHist] = useState({ canUndo: false, canRedo: false });
  const handleHistory = useCallback((s: { canUndo: boolean; canRedo: boolean }) => {
    setHist((prev) => (prev.canUndo === s.canUndo && prev.canRedo === s.canRedo ? prev : s));
  }, []);
  // 编辑会话号（放弃/完成递增 → CodeEditor historyEpoch 递增 → 实例重建清 undo 栈）。
  const [editSession, setEditSession] = useState(0);
  // 编辑器实例跨三态复用（源码⇄渲染⇄编辑同画布零跳变；CodeEditor key=name@epoch 换文件/
  // 会话边界才重建，重建时 onCreateEditor 重新接住新实例）。进出编辑不置空——置空会丢
  // 撤销/重做驱动与点击坐标映射的宿主（2026-10-12 反馈①③同根：onCreateEditor 仅首次触发）。
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const handleViewReady = useCallback((view: EditorView) => setEditorView(view), []);
  // v1.6「点正文任意处进入编辑」的点击坐标暂存（进编辑后映射光标，见下方 effect）。
  const pendingCursorRef = useRef<{ pos?: number; click?: { x: number; y: number } } | null>(null);
  // 完成/放弃退出编辑的滚动位暂存：editSession++ 重建实例（清 undo 栈）会让源码态跳回顶部
  //（旧流程被「切渲染态」掩盖），exit 时记录、新实例 view 到达后还原（见下方 effect）。
  const pendingScrollRef = useRef<number | null>(null);
  // 换文件：CodeEditor key=name@epoch 重建实例，容器侧同步丢旧 view 引用、按钮可用性与
  // 待消费落点（防「tap 后进编辑未消费即切文件」把旧文件 doc 位置带进新文档；滚动位同理
  // 不跨文件还原）。
  useEffect(() => {
    setEditing(false);
    setEditorView(null);
    setHist({ canUndo: false, canRedo: false });
    pendingCursorRef.current = null;
    pendingScrollRef.current = null;
  }, [path]);
  // v1.6「点正文任意处进入编辑」（仅查看态源码分支消费——渲染态不绑，动线 = segc 切源码；
  // early return 分支绑不到）。
  const enterEditing = (click: { x: number; y: number }) => {
    // 点击时源码只读实例尚在（tapToEdit 仅绑源码态），就地 posAtCoords 映射成 doc 位置——
    // 跨态视口坐标会被布局/焦点变化漂移，doc 位置语义保真；null（行号区/画布外）退坐标兜底。
    const pos = editorView?.posAtCoords(click) ?? null;
    pendingCursorRef.current = pos != null ? { pos } : { click };
    editor.onRenderModeChange("source");
    setEditing(true);
  };
  const tapToEdit = useTapToEdit(enterEditing);
  // 进编辑后消费 tap 落点：pos 直设 selection；coords 兜底走 applyPendingCursor（此时
  // editable reconfigure 已随子组件 effect 先行生效，focus 可弹键盘）。
  useEffect(() => {
    if (!editing) return;
    const view = editorView;
    const pending = pendingCursorRef.current;
    if (!view || !pending) return;
    pendingCursorRef.current = null;
    if (pending.pos != null) {
      view.dispatch({ selection: { anchor: pending.pos } });
      view.focus();
    } else if (pending.click) {
      applyPendingCursor(view, pending.click);
    }
  }, [editing, editorView]);
  // 退出编辑后还原滚动位（编辑从源码进来、退出留源码态，用户停在原地看内容——跳顶即
  // 破功）。重建时序：旧实例 unmount（editorView 仍指 detached 旧 view，isConnected gate
  // 跳过不消费）→ 新实例 mount → onCreateEditor 更新 editorView → effect 还原并清 ref。
  // 设置走 view.requestMeasure 的 write 阶段：CodeMirror 首帧几何 measure 是异步的，
  // 同步设 scrollTop 会在 contentHeight 就位前被 clamp（实测 481→7）。
  useEffect(() => {
    if (editing) return;
    const view = editorView;
    const top = pendingScrollRef.current;
    if (!view || top == null || !view.scrollDOM.isConnected) return;
    pendingScrollRef.current = null;
    view.requestMeasure({
      read: () => top,
      write: (value) => {
        if (view.scrollDOM.isConnected) view.scrollDOM.scrollTop = value;
      },
    });
  }, [editing, editorView]);
  // editable 随 editing 切：非编辑态 canEdit 恒 false（⌘S no-op）。renderMode 由 hook 按文件
  // 名派生默认（md/html → render，换文件随 hook 重置——2026-09-30 用户反馈「可预览的优先
  // 展示预览效果」：md/html 打开即渲染，与桌面 FilePreviewPanel 同款；检视面板 file 标签
  // PanelFileTabBody 与移动 L3 双端同源）。
  // 点「编辑」时先 setRenderMode("source")——md/html render 态的 canEdit gate 要求 source；
  // 「完成/放弃」后留在源码态（2026-10-12 用户反馈：编辑从源码进来，退出原路返回）。
  const editor = useFileEditor({
    editable: editing,
    path,
    projectName,
    queryScope: "files",
  });
  if (editor.preview.isLoading) {
    return <LoadingBlock className="min-h-0 flex-1" label={t("files.loadingPreview")} />;
  }
  if (editor.preview.isError || !editor.previewData) {
    return <div className="cap mt-4 px-[var(--row-inset)]">{t("files.previewError")}</div>;
  }
  const data = editor.previewData;

  // .fmeta 单源派生（与 FilePreviewPane 同一 paneFmetaText；v1.6 原型左段 = 类型·度量·
  // 更新时间，code review v6.5 指出本容器仍走旧 .meta 掉队）。early-return 分支同样消费
  //（image = 宽×高/size，unsupported/too_large = size——Binary 页 fmeta + 空态与
  // FilePreviewPane 同构）。imgDims 解码在 image 分支外不适用，恒 null（回落 size 段）。
  const lineCount = data.type === "text" ? data.content.split("\n").length : 0;
  // mtimeMs 契约 optional（shared ProjectFilePreviewResponse）——缺省不显更新段而非崩预览。
  const updated =
    data.type === "text" && data.mtimeMs
      ? relativeTime(new Date(data.mtimeMs).toISOString(), t)
      : "";
  const fmetaText = paneFmetaText(data, {
    renderView: data.type === "text" && editor.showRenderToggle && editor.renderMode === "render",
    lineCountLabel: t("files.lineCount", { n: lineCount }),
    imgDims: null,
  });

  // 非 text 类型：image → fmeta + ImageViewer（缩放/旋转/双击手势工具条）；too_large/
  // unsupported → fmeta + .cap 简要说明。三类都带 data-role 根（预览态语义一致，调用方
  // 锚点稳定）。confirmHolder 只在 text 分支渲染（丢弃确认仅编辑态可达，image/cap 分支
  // 进不了编辑态）。
  if (data.type === "image") {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-role="l3-file-preview">
        <div className="fmeta">
          <span>{`${fmetaText.typeLabel} · ${fmetaText.metric}`}</span>
        </div>
        <ImageViewer alt={data.name} downloadName={data.name} src={data.dataUrl} />
      </div>
    );
  }
  if (data.type !== "text") {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-role="l3-file-preview">
        <div className="fmeta">
          <span>{`${fmetaText.typeLabel} · ${fmetaText.metric}`}</span>
        </div>
        <div className="cap mt-4 px-[var(--row-inset)]">
          {data.type === "too_large"
            ? t("files.tooLarge", { limit: formatBytes(data.limitBytes) })
            : t("files.unsupported")}
        </div>
      </div>
    );
  }
  // 完成编辑：dirty 时丢弃确认（与 FilesPanel 换文件守卫同款 dialog 文案）。确认后留在
  // 源码态（2026-10-12 用户反馈：编辑从源码进来，退出原路返回；md/html 想看渲染再点
  // toggle）。renderMode 仅 md/html（showRenderToggle）消费——非 md/html 不写脏 state。
  const finishEditing = () => {
    const backToSource = () => {
      pendingScrollRef.current = editorView?.scrollDOM.scrollTop ?? null;
      setEditing(false);
      // 会话号递增：下轮进编辑重建实例清 undo 栈（完成后撤销不得把已保存内容退回草稿态）。
      setEditSession((s) => s + 1);
    };
    if (!editor.isDirty) {
      backToSource();
      return;
    }
    void confirm({
      title: t("files.discard"),
      message: t("files.discardConfirm", { name: data.name }),
      cancelLabel: t("cancel"),
      confirmLabel: t("files.discard"),
      tone: "default",
    }).then((ok) => {
      if (ok) backToSource();
    });
  };

  // md/html 渲染态（showRenderToggle gate：非 md/html 恒源码形态）根 overflow-hidden——
  // 渲染内容自滚（MarkdownString 容器 overflow-auto / iframe 内文档滚动），meta 行常驻。
  const isRenderView = editor.showRenderToggle && editor.renderMode === "render";

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px),var(--kb-offset,0px))] ${editing || isRenderView ? "overflow-hidden" : "overflow-y-auto"}`}
      data-role="l3-file-preview"
      {...(!editing && !isRenderView ? tapToEdit : {})}
    >
      {editing ? (
        // 编辑态操作行：保存（FileSaveButton 统一样式，禁用/保存中/已保存三态）+ 完成。
        // 双按钮包进单个 .diff 容器（auto margin 每份平分剩余空间——两个 .diff 会把首钮
        // 悬在行中部，design-review 批次 3）；裸文本钮加 after 纵向隐形扩区（铁律 9 触达）。
        <div className="meta">
          <EditorToolButtons canRedo={hist.canRedo} canUndo={hist.canUndo} view={editorView} />
          <span className="diff flex items-center gap-3">
            <FileSaveButton
              isDirty={editor.isDirty}
              isPending={editor.isSaving}
              onSave={editor.handleSave}
              savedFlash={editor.savedFlash}
            />
            <button
              className="relative cursor-pointer after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-['']"
              onClick={finishEditing}
              type="button"
            >
              {t("files.done")}
            </button>
          </span>
        </div>
      ) : (
        // .fmeta 单源（v1.6 原型：左段 = 类型·度量·更新时间；md/html 右端 = 渲染⇄源码
        // 分段——FilePreviewPane 同源派生，旧 .meta 行数/时间行退役）。
        <div className="fmeta">
          <span>
            {`${fmetaText.typeLabel} · ${fmetaText.metric}${
              updated ? ` · ${t("files.metaUpdated", { time: updated })}` : ""
            }`}
          </span>
          {editor.showRenderToggle ? (
            <RenderModeToggle
              className="ml-auto"
              mode={editor.renderMode}
              onChange={editor.onRenderModeChange}
            />
          ) : null}
        </div>
      )}
      {editing ? (
        // CodeEditor 根自带 relative+flex-1（内部 absolute 高度链，frontend-notes §8）；
        // 编辑态根 overflow-hidden 给确定高度。py-2.5 = 03q2 .ed 的 padding:10px 0（画布全幅）。
        // bg-codeblock 挂本容器（2026-10-12 真机反馈②追加）：呼吸区与画布同色——原型 bg 与
        // padding 同元素、背景绘制覆盖 padding box，透明则 10px 露面板底色成异色带。
        <div className="flex min-h-0 flex-1 flex-col bg-codeblock py-2.5">
          <Suspense fallback={<CodeEditorFallback />}>
            <CodeEditor
              historyEpoch={editSession}
              name={data.name}
              onCreateEditor={handleViewReady}
              onHistoryChange={handleHistory}
              onChange={editor.onEditChange}
              value={editor.editValue}
            />
          </Suspense>
        </div>
      ) : isRenderView ? (
        // 渲染态 = PreviewBody 单源（md → MarkdownString / html → sandbox iframe + 本地资源
        // 内联），与检视面板/中栏 file tab 同一渲染器（onEditChange 不传 = 只读）。
        // 渲染态不进编辑（真机反馈 2026-10-11：渲染态点击进编辑不合理；动线 = segc 切源码）。
        <PreviewBody editValue="" preview={data} renderMode="render" />
      ) : (
        // 源码态 = CodeEditor 只读（反馈④b：与编辑态同一画布，切换不再跳样式）。外层
        // py-2.5 同编辑态容器（画布上下 10px 由调用方承担，frontend-notes §8 高度链——
        // flex-1 子要滚，父是 flex container；CodeMirror 内滚）+ bg-codeblock 同色呼吸区
        // （2026-10-12 真机反馈②追加，原型 bg+padding 同元素绘制语义；桌面中栏 file tab
        // variant="desktop" 的源码态走本容器——非 PreviewBody，2026-10-12 追批实锤）。
        // onCreateEditor 接住实例：tap 进编辑时 posAtCoords 映射 doc 位置、进编辑态组件
        // 复用后仍持有 view。
        <div className="flex min-h-0 flex-1 flex-col bg-codeblock py-2.5">
          <Suspense fallback={<CodeEditorFallback />}>
            <CodeEditor
              editable={false}
              historyEpoch={editSession}
              name={data.name}
              onCreateEditor={handleViewReady}
              value={data.content}
            />
          </Suspense>
        </div>
      )}
      {confirmHolder}
    </div>
  );
}

// ── v1.5 批3 文件预览面板（03m/03p 面板标签容器与 10m push 容器共用主体）──────

/** 容器收尾动作句柄（nav 模式容器经 handle 调 finish/discard——push 编辑态 nav [放弃][完成]）。 */
export type FilePreviewPaneHandle = {
  finish: () => void;
  discard: () => void;
};

export type FilePreviewPaneProps = {
  projectName: string;
  /** 项目相对路径。 */
  path: string;
  /** query 命名空间（保存后失效联动调用方列表；容器 ⋯ 菜单同 key dedupe）。 */
  queryScope: string;
  /** 受控编辑态（容器持有——面板 editingTabId 单例守门 / push 容器本地 state）。 */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  /** 编辑态动作位置：meta = .emeta fact 放弃/完成；nav = push nav [放弃][完成]（容器渲染）。 */
  editingActions: "meta" | "nav";
  /** 容器分档（v1.5 批 4，spec §4.5 预览矩阵）：mobile = 面板/push；desktop = 中栏 tab/
   * 主区推入态。编辑态工具钮组（撤销/重做/收起键盘）随 7b 上移 .emeta 行、.aux 已退役。 */
  variant?: "mobile" | "desktop";
};

/**
 * v1.5 预览矩阵·移动：文件预览主体单源（面板标签 / push 容器共用）。预览态 = .fmeta
 *（左 = 类型·度量·更新时间；右端 = MD/HTML 渲染⇄源码 RenderModeToggle（glisse .lg-segmented 紧凑档）+ CodeEditor 只读源码
 * / PreviewBody 渲染 / ImageViewer 图片 / .unsupported 空态；编辑态 = .emeta
 *（工具钮组撤销/重做/收起键盘 + ● 未保存变更 + fact 放弃/完成，7b 合并行）+ CodeEditor。
 * finish = dirty 即保存并退出编辑（留源码态，原路返回）；discard =
 * dirty 弹确认（files.discardConfirm）后清草稿退出（同样留源码态）。
 */
export const FilePreviewPane = forwardRef<FilePreviewPaneHandle, FilePreviewPaneProps>(
  function FilePreviewPane(
    { projectName, path, queryScope, editing, onEditingChange, editingActions, variant = "mobile" },
    ref,
  ) {
    const { t } = useT();
    const { confirm, holder: confirmHolder } = useConfirm();
    const editor = useFileEditor({ editable: editing, path, projectName, queryScope });
    const data = editor.previewData;
    // 编辑器实例跨三态复用（源码⇄编辑同画布零跳变；CodeEditor key=name@epoch 换文件/会话
    // 边界才重建，重建时 onCreateEditor 重新接住新实例）。进出编辑不置空——置空会丢
    // 撤销/重做驱动与点击坐标映射的宿主（2026-10-12 反馈①③同根：onCreateEditor 仅首次触发）。
    const [editorView, setEditorView] = useState<EditorView | null>(null);
    const handleViewReady = useCallback((view: EditorView) => setEditorView(view), []);
    // 撤销/重做可用性（CodeEditor onHistoryChange 逐事务上抛 undoDepth/redoDepth>0）。
    const [hist, setHist] = useState({ canUndo: false, canRedo: false });
    const handleHistory = useCallback((s: { canUndo: boolean; canRedo: boolean }) => {
      setHist((prev) => (prev.canUndo === s.canUndo && prev.canRedo === s.canRedo ? prev : s));
    }, []);
    // 编辑会话号（放弃/完成递增 → CodeEditor historyEpoch 递增 → 实例重建清 undo 栈）。
    const [editSession, setEditSession] = useState(0);
    // v1.6「点正文任意处进入编辑」的点击坐标暂存（进编辑后映射光标，见下方 effect）。
    const pendingCursorRef = useRef<{ pos?: number; click?: { x: number; y: number } } | null>(
      null,
    );
    // 完成/放弃退出编辑的滚动位暂存：editSession++ 重建实例（清 undo 栈）会让源码态跳回
    // 顶部，exit 时记录、新实例 view 到达后还原（见下方 effect）。
    const pendingScrollRef = useRef<number | null>(null);
    // 换文件：CodeEditor key=name@epoch 重建实例，容器侧同步丢旧 view 引用、按钮可用性与
    // 待消费落点（防「tap 后进编辑未消费即切文件」把旧文件 doc 位置带进新文档；滚动位
    // 同理不跨文件还原）。
    useEffect(() => {
      setEditorView(null);
      setHist({ canUndo: false, canRedo: false });
      pendingCursorRef.current = null;
      pendingScrollRef.current = null;
    }, [path]);
    // handle 内部镜像（editingActions="meta" 的 fact 钮消费——useImperativeHandle 工厂
    // 每次 render 同步同一对象，meta 钮与外部 ref 驱动同一 finish/discard 闭包）。
    const mirrorHandleRef = useRef<FilePreviewPaneHandle | null>(null);
    // image 度量（原型 1280×640）：dataUrl 解码后回填，加载前/失败回落 size。
    const [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null);
    useEffect(() => {
      if (data?.type !== "image") {
        setImgDims(null);
        return;
      }
      setImgDims(null);
      let alive = true;
      const img = new Image();
      img.onload = () => {
        if (alive) setImgDims({ w: img.naturalWidth, h: img.naturalHeight });
      };
      img.src = data.dataUrl;
      return () => {
        alive = false;
      };
    }, [data]);
    // 进编辑先切源码（md/html render 态 canEdit gate 要求 source）；finish/discard 留在
    // 源码态（2026-10-12 用户反馈：原路返回）。退出编辑不清 editorView——实例跨三态复用。
    useEffect(() => {
      if (editing) {
        editor.onRenderModeChange("source");
      }
      // onRenderModeChange 是 setState（引用稳定），列 editing 即覆盖。
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing]);
    // 容器收尾动作（无依赖数组 = 每次 render 重建闭包，handle 拿最新 editor 态）。
    // 不能依赖 useImperativeHandle 的工厂执行——ref 为 null（meta 模式面板容器不传 ref）时
    // React 短路 factory：内部 fact 钮的镜像 handle 就会永远 null。因此 handle 由普通
    // render 期构造 + effect 同步镜像；useImperativeHandle 只承担外部 ref 通道。
    const paneHandle: FilePreviewPaneHandle = {
      finish: () => {
        if (editor.isSaving) return;
        if (editor.isDirty) editor.handleSave();
        pendingScrollRef.current = editorView?.scrollDOM.scrollTop ?? null;
        // 会话号递增：下轮进编辑重建实例清 undo 栈（完成后撤销不得把已保存内容退回草稿态）。
        setEditSession((s) => s + 1);
        onEditingChange(false);
      },
      discard: () => {
        const exit = () => {
          pendingScrollRef.current = editorView?.scrollDOM.scrollTop ?? null;
          editor.onEditChange(undefined);
          // 会话号递增：下轮进编辑重建实例清 undo 栈（放弃的内容再进编辑不得撤回）。
          setEditSession((s) => s + 1);
          onEditingChange(false);
        };
        if (!editor.isDirty) {
          exit();
          return;
        }
        void confirm({
          title: t("files.discard"),
          message: t("files.discardConfirm", { name: data?.name ?? path }),
          cancelLabel: t("cancel"),
          confirmLabel: t("files.discard"),
          tone: "default",
        }).then((ok) => {
          if (ok) exit();
        });
      },
    };
    useEffect(() => {
      mirrorHandleRef.current = paneHandle;
    });
    // v1.6「点正文任意处进入编辑」：查看态源码分支根容器消费（渲染态不绑，动线 = segc 切
    // 源码；编辑态 gate 不绑；early return 分支绑不到）。
    const enterEditing = (click: { x: number; y: number }) => {
      // 点击时源码只读实例尚在（tapToEdit 仅绑源码态），就地 posAtCoords 映射成 doc 位置——
      // 跨态视口坐标会被布局/焦点变化漂移，doc 位置语义保真；null 退视口坐标兜底。
      const pos = editorView?.posAtCoords(click) ?? null;
      pendingCursorRef.current = pos != null ? { pos } : { click };
      onEditingChange(true);
    };
    const tapToEdit = useTapToEdit(enterEditing);
    // 进编辑后消费 tap 落点：pos 直设 selection；coords 兜底走 applyPendingCursor（此时
    // editable reconfigure 已随子组件 effect 先行生效，focus 可弹键盘）。
    useEffect(() => {
      if (!editing) return;
      const view = editorView;
      const pending = pendingCursorRef.current;
      if (!view || !pending) return;
      pendingCursorRef.current = null;
      if (pending.pos != null) {
        view.dispatch({ selection: { anchor: pending.pos } });
        view.focus();
      } else if (pending.click) {
        applyPendingCursor(view, pending.click);
      }
    }, [editing, editorView]);
    // 退出编辑后还原滚动位（finish/discard 后留源码态，用户停在原地看内容——editSession++
    // 重建实例会跳顶）。旧实例 detach 期间（editorView 仍指旧 view）isConnected gate 跳过
    // 不消费，新实例 onCreateEditor 更新 editorView 后本 effect 还原并清 ref。设置走
    // view.requestMeasure 的 write 阶段（CodeMirror 首帧 measure 异步，同步设会被 clamp）。
    useEffect(() => {
      if (editing) return;
      const view = editorView;
      const top = pendingScrollRef.current;
      if (!view || top == null || !view.scrollDOM.isConnected) return;
      pendingScrollRef.current = null;
      view.requestMeasure({
        read: () => top,
        write: (value) => {
          if (view.scrollDOM.isConnected) view.scrollDOM.scrollTop = value;
        },
      });
    }, [editing, editorView]);
    // 外部 ref 通道（nav 模式容器的 finish/discard 入口）；工厂引用同一 paneHandle。
    useImperativeHandle(ref, () => paneHandle);
    // ── .fmeta 派生（text 分支消费 updated/lineLabel；非 text 分支复用 paneFmetaLine）──
    // renderView = md/html 渲染态（metric 段换 size；更新段仅 text 有 mtimeMs 可显）。
    const lineCount = data?.type === "text" ? data.content.split("\n").length : 0;
    const updated =
      data?.type === "text" && data.mtimeMs
        ? relativeTime(new Date(data.mtimeMs).toISOString(), t)
        : "";
    const isRenderView =
      data?.type === "text" && editor.showRenderToggle && editor.renderMode === "render";
    const paneFmetaText0 = data
      ? paneFmetaText(data, {
          renderView: isRenderView,
          lineCountLabel: t("files.lineCount", { n: lineCount }),
          imgDims,
        })
      : null;
    const paneFmetaLine = paneFmetaText0
      ? `${paneFmetaText0.typeLabel} · ${paneFmetaText0.metric}${
          data?.type === "text" && updated ? ` · ${t("files.metaUpdated", { time: updated })}` : ""
        }`
      : "";

    if (editor.preview.isLoading) {
      return <LoadingBlock className="min-h-0 flex-1" label={t("files.loadingPreview")} />;
    }
    if (editor.preview.isError || !data) {
      return <div className="cap mt-4 px-[var(--row-inset)]">{t("files.previewError")}</div>;
    }
    // 非 text 分支：image = fmeta + ImageViewer；unsupported = fmeta + .unsupported 空态
    //（原型 Binary 页：文档图标 + 标题 + 两行说明）；too_large = fmeta + .cap（原型无锚，
    // 保持简述，diverge 记档）。三类根都带 data-role 语义锚。
    if (data.type === "image") {
      return (
        <div
          className={`flex min-h-0 flex-1 flex-col pt-[var(--shell-nav-overlay-inset,0px)] ${variant === "desktop" ? "fdesktop" : ""}`}
          data-role="file-preview-pane"
        >
          <div className="fmeta">
            <span>{paneFmetaLine}</span>
          </div>
          <ImageViewer alt={data.name} downloadName={data.name} src={data.dataUrl} />
        </div>
      );
    }
    if (data.type === "unsupported") {
      return (
        <div
          className={`flex min-h-0 flex-1 flex-col pt-[var(--shell-nav-overlay-inset,0px)] ${variant === "desktop" ? "fdesktop" : ""}`}
          data-role="file-preview-pane"
        >
          <div className="fmeta">
            <span>{paneFmetaLine}</span>
          </div>
          <div className="unsupported">
            <div className="big">
              <ShellIcon name="file" />
            </div>
            <div className="t">{t("files.unsupportedTitle")}</div>
            <div className="d">{t("files.unsupportedDesc")}</div>
          </div>
        </div>
      );
    }
    if (data.type === "too_large") {
      return (
        <div
          className={`flex min-h-0 flex-1 flex-col pt-[var(--shell-nav-overlay-inset,0px)] ${variant === "desktop" ? "fdesktop" : ""}`}
          data-role="file-preview-pane"
        >
          <div className="fmeta">
            <span>{paneFmetaLine}</span>
          </div>
          <div className="cap mt-4 px-[var(--row-inset)]">
            {t("files.tooLarge", { limit: formatBytes(data.limitBytes) })}
          </div>
        </div>
      );
    }
    // text 分支（编辑/渲染/源码三态）。desktop 档去移动底部 safe-area 让位（中栏/主区推入态
    // 无 bottom nav，05h 原型四边贴容器）。编辑态去 pb——.emeta 行是首子元素、底部工具条
    // .aux 已退役（7b），面板底 = 编辑器直落。
    // 编辑态 pb 换 --kb-offset（批 17 键盘避让）：iOS 键盘 overlay 只缩 visual viewport，
    // 面板 padding-bottom 缩链让编辑器可滚区落到键盘上方（全高面板只能缩链，translateY 会把
    // 顶部推出视口）；桌面 --kb-offset 恒 0，无影响。
    return (
      <div
        className={`flex min-h-0 flex-1 flex-col pt-[var(--shell-nav-overlay-inset,0px)] ${variant === "desktop" ? "fdesktop" : ""} ${editing ? "pb-[var(--kb-offset,0px)]" : variant === "desktop" ? "" : "pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]"} ${editing || isRenderView ? "overflow-hidden" : "overflow-y-auto"}`}
        data-role="file-preview-pane"
        {...(!editing && !isRenderView ? tapToEdit : {})}
      >
        {editing ? (
          <>
            {/* 编辑态单操作行（7b 真机反馈 2026-10-11）：元信息行去除（「编辑中·N 行」是
            编辑器自见的冗余），底部 .aux 工具条上移至此（用户：空出的位置放工具条内容）——
            左 = 撤销/重做，右 = meta 模式放弃/完成；nav 模式右端 = dirty 靠右（nav
            [放弃][完成] 已在容器 nav 栏）。编辑器全高，底部不再有被键盘遮挡的工具条。 */}
            <div className="emeta">
              <EditorToolButtons canRedo={hist.canRedo} canUndo={hist.canUndo} view={editorView} />
              {editor.isDirty ? (
                <span className={`dirty ${editingActions === "nav" ? "ml-auto" : ""}`}>
                  ● {t("files.unsavedChanges")}
                </span>
              ) : null}
              {editingActions === "meta" ? (
                <span className="fact">
                  <button
                    className="giveup cursor-pointer"
                    onClick={() => mirrorHandleRef.current?.discard()}
                    type="button"
                  >
                    {t("files.discard")}
                  </button>
                  <button
                    className="cursor-pointer"
                    onClick={() => mirrorHandleRef.current?.finish()}
                    type="button"
                  >
                    {t("files.done")}
                  </button>
                </span>
              ) : null}
            </div>
            <div className="flex min-h-0 flex-1 flex-col bg-codeblock py-2.5">
              <Suspense fallback={<CodeEditorFallback />}>
                <CodeEditor
                  historyEpoch={editSession}
                  name={data.name}
                  onCreateEditor={handleViewReady}
                  onHistoryChange={handleHistory}
                  onChange={editor.onEditChange}
                  value={editor.editValue}
                />
              </Suspense>
            </div>
          </>
        ) : (
          <>
            <div className="fmeta">
              <span>{paneFmetaLine}</span>
              {editor.showRenderToggle ? (
                <span className="fright">
                  <RenderModeToggle
                    mini
                    mode={editor.renderMode}
                    onChange={editor.onRenderModeChange}
                  />
                </span>
              ) : null}
            </div>
            {isRenderView ? (
              // 渲染态不进编辑（真机 2026-10-11）；动线 = segc 切源码后点正文。
              <PreviewBody editValue="" preview={data} renderMode="render" />
            ) : (
              // 源码态 = CodeEditor 只读（反馈④b：与编辑态同画布 + 同 py-2.5 外层容器）。
              // onCreateEditor 接住实例：tap 进编辑时就地映射 doc 位置、复用后仍持有 view。
              // value 用 editValue（草稿优先）而非 data.content：完成保存的退出瞬间 refetch
              // 未回、data.content 还是旧内容，mount 后被 onSuccess 的数据更新触发整篇
              // replace → 滚动还原被冲掉（探针滚动曲线恒 0 实抓）；editValue 在 refetch 回来
              // 后与服务端内容字符串相等 → 不 replace。discard 先清草稿，同样一次到位。
              <div className="flex min-h-0 flex-1 flex-col bg-codeblock py-2.5">
                <Suspense fallback={<CodeEditorFallback />}>
                  <CodeEditor
                    editable={false}
                    historyEpoch={editSession}
                    name={data.name}
                    onCreateEditor={handleViewReady}
                    value={editor.editValue}
                  />
                </Suspense>
              </div>
            )}
          </>
        )}
        {confirmHolder}
      </div>
    );
  },
);

/**
 * v1.5 批3：文件预览 ⋯ 菜单（nav 右端容器级——同屏单 ⋯ 由容器保证）。useFilePreview 与
 * Pane 同 queryKey dedupe（零额外网络）。菜单项按 preview 类型收敛（原型 workspace-preview
/**
 * 预览右上角管理动作单源（2026-12-09 文件批第二轮，用户裁决「下载 + 管理动作」）：
 * 重命名 / 移动到… / 删除与文件树行菜单同能力（renameFile / deleteFile 同管道）。
 * 重命名与移动都用 prompt 对话框（「重命名统一成对话框」裁决；文件树的行内输入是
 * 列表行语境专属）。成功后 invalidate 文件域查询（code review P2-2：曾用
 * ["projects", name] 前缀，会把会话/终端/git 等在挂查询全部 refetch——收窄为文件域
 * scope 前缀 files / workbench-files / file-nav，列表与预览都含在内），再回调容器
 * 导航——跟随/退出通道由各容器自持：onRenamed(newRelativePath) 跟随新路径、
 * onDeleted 退出预览。管理动作只在容器传了对应回调时渲染。
 * 失败静默（.catch 空实现）= 与文件树 mutation 同口径的显式取舍：失败语义下文件未动、
 * 预览仍停在旧路径（状态自洽），但用户无任何反馈（无 toast 通道；重名/非法名的行内
 * 校验留给 prompt 组件补 validate 能力后统一做）。
 */
function useFileManageActions(
  projectName: string,
  onRenamed?: (newPath: string) => void,
  onDeleted?: () => void,
) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const prompt = usePromptDialog();
  const { confirm, holder: confirmHolder } = useConfirm();

  const invalidateAndFollow = (newPath?: string) => {
    void queryClient.invalidateQueries({
      // 文件域 scope 全集：列表（files / workbench-files）+ 预览（files / file-nav）。
      predicate: (q) => {
        const k = q.queryKey;
        return (
          k[0] === "projects" &&
          k[1] === projectName &&
          (k[2] === "files" || k[2] === "workbench-files" || k[2] === "file-nav")
        );
      },
    });
    if (newPath !== undefined) onRenamed?.(newPath);
    else onDeleted?.();
  };

  const startRename = useCallback(
    (currentPath: string, currentName: string) => {
      void prompt
        .prompt({
          title: t("files.rename"),
          initialValue: currentName,
          confirmLabel: t("files.rename"),
          cancelLabel: t("cancel"),
        })
        .then((name) => {
          if (name === null) return;
          const trimmed = name.trim();
          if (trimmed.length === 0 || trimmed === currentName) return;
          void renameFile(projectName, currentPath, trimmed)
            // 新路径以服务端规范化结果为单源（code review P1：本地拼装会在目录带尾斜杠
            // 等输入下漂移；res.entry.path 已由服务端归一）。
            .then((res) => invalidateAndFollow(res.entry.path))
            .catch(() => {});
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prompt, t, projectName, onRenamed],
  );

  const startMove = useCallback(
    (currentPath: string) => {
      const fileName = currentPath.split("/").pop() ?? currentPath;
      const currentDir = currentPath.includes("/")
        ? currentPath.slice(0, currentPath.lastIndexOf("/"))
        : "";
      void prompt
        .prompt({
          title: t("files.menuMove"),
          placeholder: t("files.movePrompt"),
          initialValue: currentDir,
          confirmLabel: t("files.move"),
          cancelLabel: t("cancel"),
        })
        .then((targetDir) => {
          if (targetDir === null) return;
          const trimmed = targetDir.trim();
          if (trimmed === currentDir) return;
          void renameFile(projectName, currentPath, fileName, trimmed)
            // 同上：新路径以服务端规范化结果为单源（空目标目录 = 项目根，尾斜杠归一）。
            .then((res) => invalidateAndFollow(res.entry.path))
            .catch(() => {});
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prompt, t, projectName, onRenamed],
  );

  const startDelete = useCallback(
    (currentPath: string) => {
      void confirm({
        title: t("files.delete"),
        message: t("files.deleteConfirm", { name: currentPath.split("/").pop() ?? currentPath }),
        cancelLabel: t("cancel"),
        confirmLabel: t("files.delete"),
        tone: "danger",
      }).then((ok) => {
        if (!ok) return;
        void deleteFile(projectName, currentPath)
          .then(() => invalidateAndFollow())
          .catch(() => {});
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [confirm, t, projectName, onDeleted],
  );

  return { startRename, startMove, startDelete, promptHolder: prompt.holder, confirmHolder };
}

/**
 * 文件预览右上角 ⋯ 菜单（双端单源，spec §4.5 / files-global-preview ⋯ 规格）：复制内容
 * （text）/ 复制路径（全部）/ 查看 diff（text 且容器提供 onViewDiff）/ 下载（全部类型；
 * 2026-12-09 原「另存为…」改 downloadFile 单源）/ 重命名 + 移动到… + 删除（容器提供
 * onRenamed / onDeleted 时渲染，文件树行菜单同能力，2026-12-09 用户裁决「下载 + 管理动作」）。
 */
export function FilePreviewNavMenu({
  projectName,
  path,
  queryScope,
  onViewDiff,
  onOpenInWorkbench,
  onRenamed,
  onDeleted,
  triggerClassName = "ic cursor-pointer",
}: {
  projectName: string;
  path: string;
  queryScope: string;
  onViewDiff?: () => void;
  /** 桌面全局文件推入态专属（10m2 ②）：切工作台并自动打开中栏文件标签；其余容器不传。 */
  onOpenInWorkbench?: () => void;
  /** 管理动作跟随（useFileManageActions）：重命名/移动成功后的新项目相对路径。 */
  onRenamed?: (newPath: string) => void;
  /** 管理动作退出：删除成功后容器关闭预览。 */
  onDeleted?: () => void;
  /** 触发钮 class（桌面 tabstrip 右端 = 与 tabstrip 结构钮同形制 h-6 w-6；缺省
   * 移动 .ic 形制。⋯ 图标 = ShellIcon 默认 size-4 16px，file/wiki 两消费点同档）。 */
  triggerClassName?: string;
}) {
  const { t } = useT();
  const { data } = useFilePreview(projectName, path, queryScope);
  const manage = useFileManageActions(projectName, onRenamed, onDeleted);
  const items: ActionMenuItem[] = [];
  if (data?.type === "text") {
    items.push({
      label: t("files.menuCopyContent"),
      icon: <ShellIcon className="size-[17px]" name="file" />,
      onSelect: () => {
        void navigator.clipboard.writeText(data.content);
      },
    });
  }
  items.push({
    label: t("files.menuCopyPath"),
    icon: <ShellIcon className="size-[17px]" name="project" />,
    onSelect: () => {
      void navigator.clipboard.writeText(path);
    },
  });
  if (data?.type === "text" && onViewDiff) {
    items.push({
      label: t("git.menuViewDiff"),
      icon: <ShellIcon className="size-[17px]" name="git-nav" />,
      onSelect: onViewDiff,
    });
  }
  items.push({
    // 下载（2026-12-09 文件功能批）：原「另存为…」= a[download] + dataUrl 在 WebKit
    // 下恒不生效（data: 非同源）；改 downloadFile 单源（触屏 Web Share / 桌面落盘），
    // 同源 raw URL（菜单上下文有 projectName + path，比 dataUrl 更省内存）。
    // 第二轮扩到全部类型（用户裁决「下载 + 管理动作」）——text 文件在预览里也能下载，
    // 与文件树行菜单对齐。
    label: t("files.menuDownload"),
    icon: <ShellIcon className="size-[17px]" name="download" />,
    onSelect: () => {
      void downloadFile(path.split("/").pop() ?? path, rawProjectFileUrl(projectName, path));
    },
  });
  // 管理动作（文件树行菜单同能力，useFileManageActions 单源）：重命名/移动。
  if (onRenamed) {
    items.push({
      label: t("files.rename"),
      icon: <ShellIcon className="size-[17px]" name="edit" />,
      onSelect: () => manage.startRename(path, path.split("/").pop() ?? path),
    });
    items.push({
      label: t("files.menuMove"),
      icon: <ShellIcon className="size-[17px]" name="project" />,
      onSelect: () => manage.startMove(path),
    });
  }
  // 在工作台打开：全局文件推入态专属（spec §4.5）。design review P2：destructive 删除
  // 恒压轴（与文件树行菜单「删除收尾」及 Apple 菜单惯例一致），本项置于删除之前。
  if (onOpenInWorkbench) {
    items.push({
      label: t("files.menuOpenInWorkbench"),
      icon: <ShellIcon className="size-[17px]" name="split" />,
      onSelect: onOpenInWorkbench,
    });
  }
  if (onDeleted) {
    items.push({
      label: t("files.delete"),
      icon: <ShellIcon className="size-[17px]" name="trash" />,
      onSelect: () => manage.startDelete(path),
      variant: "destructive",
    });
  }
  return (
    <>
      {manage.promptHolder}
      {manage.confirmHolder}
      <ActionMenu
        align="end"
        items={items}
        trigger={
          <button
            aria-label={t("workbench.moreActions")}
            className={triggerClassName}
            type="button"
          >
            <ShellIcon name="ellipsis" />
          </button>
        }
      />
    </>
  );
}

/**
 * wiki 阅读页 ⋯ 菜单(全局同构 review 批 A-5 双端单源 + 桌面补齐):此前仅移动面板
 * wikiread 标签手写(复制内容/查看 diff),桌面中栏 wikiread tab 无对应入口。useWikiPage
 * 与阅读器 body 同 queryKey dedupe(零额外网络);page 未热时「复制内容」disabled。
 * 查看 diff = 容器层管道差异留调用方(移动面板 diff 管道 vs 桌面 onOpenGitDiff)。
 */
export function WikiReadNavMenu({
  projectName,
  slug,
  onViewDiff,
  triggerClassName = "ic cursor-pointer",
}: {
  projectName: string;
  slug: string;
  /** 「查看 diff」入口(容器不提供则不渲染该项)。 */
  onViewDiff?: () => void;
  /** 触发钮 class(桌面 tabstrip 右端 = tabstrip 结构钮形制;缺省移动 .ic 形制)。 */
  triggerClassName?: string;
}) {
  const { t } = useT();
  const page = useWikiPage(projectName, slug, WIKI_QUERY_SCOPE);
  const items: ActionMenuItem[] = [
    {
      label: t("files.menuCopyContent"),
      icon: <ShellIcon className="size-[17px]" name="file" />,
      disabled: !page.data,
      onSelect: () => {
        if (page.data) void navigator.clipboard.writeText(page.data.body);
      },
    },
  ];
  if (onViewDiff) {
    items.push({
      label: t("git.menuViewDiff"),
      icon: <ShellIcon className="size-[17px]" name="git-nav" />,
      onSelect: onViewDiff,
    });
  }
  return (
    <ActionMenu
      align="end"
      items={items}
      trigger={
        <button aria-label={t("workbench.moreActions")} className={triggerClassName} type="button">
          <ShellIcon name="ellipsis" />
        </button>
      }
    />
  );
}

// ── 03r git diff（L3）────────────────────────────────────────────────────────

export type MobileL3GitDiffProps = {
  projectName: string;
  path: string;
  scope: GitDiffScope;
};

/**
 * 03r git 文件 diff 页：meta 行（diffBaseScope「branch ← scope」+ numstat +-/n）+ DiffContent
 * 复用（sticky hunk 导航随带）。query key = gitFileDiffQueryKey 单源，与桌面 GitFileDiffPanel 同 key 共享缓存。
 */
export function MobileL3GitDiff({ projectName, path, scope }: MobileL3GitDiffProps) {
  const { t } = useT();
  const fileDiff = useQuery({
    queryKey: gitFileDiffQueryKey(
      projectName,
      WORKBENCH_GIT_TAB_QUERY_SCOPE,
      "scope",
      scope,
      path,
      false,
    ),
    queryFn: () => getProjectGitFileDiff(projectName, scope, path),
  });
  // numstat join 工作区列表（同 key diff 与 03m/03o 去重）。
  const diffList = useQuery({
    queryKey: gitDiffListQueryKey(projectName),
    queryFn: () => listProjectGitDiff(projectName),
  });
  const branch = diffList.data?.repository === true ? (diffList.data.branch?.name ?? "") : "";
  const summary =
    diffList.data?.repository === true
      ? diffList.data.files.find((f) => f.path === path && f.scope === scope)
      : undefined;

  if (fileDiff.isLoading) {
    return <LoadingBlock className="min-h-0 flex-1" label={t("git.loadingDiff")} />;
  }
  if (fileDiff.isError || !fileDiff.data || fileDiff.data.repository !== true) {
    // PROJECT_GIT_FILE_NOT_CHANGED = 无变更非错误，显「没有变更」（2026-10-12 反馈③）。
    if (isApiErrorCode(fileDiff.error, "PROJECT_GIT_FILE_NOT_CHANGED"))
      return <div className="cap mt-4 px-[var(--row-inset)]">{t("git.noChanges")}</div>;
    return <div className="cap mt-4 px-[var(--row-inset)]">{t("git.fileError")}</div>;
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))] pt-[var(--shell-nav-overlay-inset,0px)]"
      data-role="l3-git-diff"
    >
      <div className="meta">
        <span>
          {t("git.diffBaseScope", {
            base: branch || "HEAD",
            scope: scope === "staged" ? t("git.scopeStaged") : t("git.scopeWorktree"),
          })}
        </span>
        {summary && summary.addedLines !== null && summary.removedLines !== null ? (
          <span className="font-mono">
            <span className="text-success-text">+{summary.addedLines}</span>{" "}
            <span className="text-error">-{summary.removedLines}</span>
          </span>
        ) : null}
      </div>
      <DiffContent diff={fileDiff.data.diff} filePath={path} />
    </div>
  );
}

// ── 03t git 提交历史（L3）────────────────────────────────────────────────────

/** 03t 分页页大小（「加载更早提交」每次追加条数）。 */
const GIT_HISTORY_PAGE_SIZE = 30;

/** YYYY-MM-DD 本地日期串（与服务端 isoDate 同形状，字典序 = 时间序）。 */
const localDateKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 03t 日期分组（SectionTitle 标题）：今天/昨天/本周（近 7 天）/更早。纯函数便于复用与测试。 */
function dateGroupOf(
  isoDate: string,
  now: Date,
  labels: { today: string; yesterday: string; thisWeek: string; earlier: string },
): string {
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - 6);
  if (isoDate === localDateKey(now)) return labels.today;
  if (isoDate === localDateKey(new Date(now.getTime() - 86_400_000))) return labels.yesterday;
  if (isoDate >= localDateKey(weekStart)) return labels.thisWeek;
  return labels.earlier;
}

export type L3GitHistoryProps = {
  projectName: string;
  onOpenCommit: (hash: string) => void;
};

/**
 * 03t 提交历史页：meta 行（historyMeta「branch · 共 N 次提交」）+ 日期分组列表（SectionTitle
 * + grouped 卡，2026-12-06 反馈⑦）+ GitCommitRow（ListRow）列表 + loadMore（loaded < total
 * 终止判断，offset 分页追加）。
 * 历史属于「查看的分支」：ref 来自共享 atom（空 = HEAD）；查看 HEAD 时用 branches 缓存把
 * meta 里的 HEAD 解析成真实分支名。
 */
export function L3GitHistory({ projectName, onOpenCommit }: L3GitHistoryProps) {
  const { t } = useT();
  const [viewedRef] = useViewedGitBranch(projectName);
  const branches = useQuery({
    enabled: viewedRef === "",
    queryKey: gitBranchesQueryKey(projectName),
    queryFn: () => listProjectGitBranches(projectName),
  });
  const metaBranch = viewedRef || branches.data?.current || "HEAD";
  // offset 分页用 useInfiniteQuery（逐页累积，getNextPageParam = loaded < total 终止判断）。
  // key 用 "log-paged" 段与桌面单页 `git log`（同 key 全量）隔离——limit 分页语义不同不共享。
  // 不加 keepPreviousData（§6.12o review 结论）：换查看分支会换 key 重新拉取，placeholder
  // 反而会短暂显示上一个分支的列表。
  const log = useInfiniteQuery({
    queryKey: ["projects", projectName, "git", "log-paged", viewedRef],
    queryFn: ({ pageParam }) =>
      getProjectGitLog(projectName, viewedRef || undefined, pageParam, GIT_HISTORY_PAGE_SIZE),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((n, p) => n + p.commits.length, 0);
      return loaded < lastPage.total ? loaded : undefined;
    },
  });
  const total = log.data?.pages[0]?.total ?? 0;
  const commits = useMemo(() => log.data?.pages.flatMap((p) => p.commits) ?? [], [log.data]);
  // 日期分组 = 相邻提交的同名日期桶（今天 / 昨天 / 本周 / 更早）合成一张卡。桶名是粗粒度
  // 标签，按 isoDate 逐日分组会重复出现「本周」标题；组 key = 组首提交 hash（分页追加只
  // 影响末组，前面组的 key 稳定）。
  const groups = useMemo(() => {
    const labels = {
      today: t("git.dlgToday"),
      yesterday: t("git.dlgYesterday"),
      thisWeek: t("git.dlgThisWeek"),
      earlier: t("git.dlgEarlier"),
    };
    const out: { commits: GitCommitLogItem[]; key: string; label: string }[] = [];
    // 一次取 now：逐条取会让跨午夜的长列表出现同一提交组内不同「今天」判定。
    const now = new Date();
    for (const commit of commits) {
      const label = dateGroupOf(commit.isoDate ?? "", now, labels);
      const last = out[out.length - 1];
      if (last?.label === label) last.commits.push(commit);
      else out.push({ commits: [commit], key: commit.hash, label });
    }
    return out;
  }, [commits, t]);

  return (
    <div
      // sgroup.plain：行内距 / 按压反馈由面层承担；日期分组卡在容器内（与 Git 根面板
      // ToolPanel 同构）。
      className="sgroup plain flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]"
      data-role="l3-git-history"
    >
      {log.isPending ? (
        // 首载骨架（§6.12o）：防 meta 行显「HEAD · 共 0 次提交」伪态；后台刷新不进来。
        // 提交行 = 标题 + 副行（hash 已不在行尾）→ 双条 + 无尾块，直接进 grouped 卡。
        <ListGroup variant="grouped">
          <ListRowSkeleton action="chevron" count={4} embedded marker={false} />
        </ListGroup>
      ) : log.isLoadingError ? (
        // 错误态：查看的分支已被删除等场景，查询失败不能投影成「共 0 次提交」。
        <div className="p-4">
          <ResourceStatePanel
            message={log.error.message}
            title={t("git.loadFailed")}
            tone="danger"
          />
        </div>
      ) : (
        <>
          <div className="meta">
            <span>{t("git.historyMeta", { branch: metaBranch, n: total })}</span>
          </div>
          {groups.map((group) => (
            <Fragment key={group.key}>
              <SectionTitle>{group.label}</SectionTitle>
              <ListGroup variant="grouped">
                {group.commits.map((commit) => (
                  <GitCommitRow
                    commit={commit}
                    key={commit.hash}
                    onClick={() => onOpenCommit(commit.hash)}
                  />
                ))}
              </ListGroup>
            </Fragment>
          ))}
        </>
      )}
      {log.hasNextPage ? (
        <button
          className="loadmore cursor-pointer"
          disabled={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
          type="button"
        >
          {t("git.loadMore")}
        </button>
      ) : null}
    </div>
  );
}

// ── 03u git 提交详情（L3）────────────────────────────────────────────────────

export type L3GitCommitProps = {
  projectName: string;
  hash: string;
};

/**
 * 03u 提交详情页：cmsg 提交消息 + by（author · relative）+ dstat（numstat 求和）+ 变更文件
 * grouped 列表（图标列与工作区改动同构；点行内嵌展开单文件 diff——对比基准 = 本次提交，
 * getProjectGitCommitFileDiff + DiffContent；不做独立 URL 层，展开态为本地 state）。
 */
export function L3GitCommit({ projectName, hash }: L3GitCommitProps) {
  const { t } = useT();
  const detail = useQuery({
    queryKey: ["projects", projectName, "git", "commit", hash],
    queryFn: () => getProjectGitCommitDetail(projectName, hash),
  });
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  if (detail.isLoading) {
    return <LoadingBlock className="min-h-0 flex-1" label={t("git.loadingDiff")} />;
  }
  if (detail.isError || !detail.data || detail.data.repository !== true) {
    // commit 详情（getCommitDetail）只抛 scope/路径错误，无 NOT_CHANGED 语义——单分支即可。
    return <div className="cap mt-4 px-[var(--row-inset)]">{t("git.fileError")}</div>;
  }
  const { meta, files } = detail.data;
  const added = files.reduce((n, f) => n + (f.addedLines ?? 0), 0);
  const removed = files.reduce((n, f) => n + (f.removedLines ?? 0), 0);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]"
      data-role="l3-git-commit"
    >
      <div className="cmsg">{meta.message}</div>
      <div className="by">
        {meta.author} · {meta.relativeTime}
      </div>
      <div className="dstat">
        <span className="add">+{added}</span>
        <span className="del">-{removed}</span>
        <span className="font-mono">{meta.hash}</span>
      </div>
      <SectionTitle>{t("git.commitFiles", { n: files.length })}</SectionTitle>
      {/* 2026-12-06 反馈③：变更文件行与工作区改动列表同构——独立图标列（IconTile）+ mono
          路径 + 增删数（.v）+ Git 状态徽章（.mt）+ 披露箭头。每行外层的 diff 容器打断
          `.setrow + .setrow` 兄弟链 → 宿主标记 .setrow-host 承担行间发丝线。 */}
      <ListGroup variant="grouped">
        {files.map((file) => {
          const open = expanded.has(file.path);
          return (
            <div className="setrow-host" key={file.path}>
              <ListRow
                aria-expanded={open}
                chevron
                data-commit-file-row=""
                icon={<IconTile color="gray" icon="file" />}
                meta={<GitStatusBadge status={file.status} />}
                mono
                onClick={() => toggle(file.path)}
                title={file.path}
                value={
                  hasGitDiffCounts(file.addedLines, file.removedLines) ? (
                    <GitDiffCounts added={file.addedLines} removed={file.removedLines} />
                  ) : undefined
                }
              />
              {open ? (
                <CommitFileDiff projectName={projectName} hash={hash} path={file.path} />
              ) : null}
            </div>
          );
        })}
      </ListGroup>
      <div className="cap mt-4 px-[var(--row-inset)]">{t("git.commitFileCap")}</div>
    </div>
  );
}

/** 03u 内嵌单文件 diff（展开态挂载；对比基准 = 本次提交）。 */
function CommitFileDiff({
  projectName,
  hash,
  path,
}: {
  projectName: string;
  hash: string;
  path: string;
}) {
  const { t } = useT();
  const fileDiff = useQuery({
    queryKey: ["projects", projectName, "git", "commit-diff", hash, path],
    queryFn: () => getProjectGitCommitFileDiff(projectName, hash, path),
  });
  // isPending 前置分流（§6.12o 批 2 P0）：原条件把 pending 期 !data 一并判成错误，展开时
  // 请求在途恒显「无法打开此差异」伪错误；详情层（§6.12o）LoadingBlock，完成/失败后才分流。
  if (fileDiff.isPending) {
    return <LoadingBlock className="py-4" label={t("git.loadingDiff")} />;
  }
  if (fileDiff.isError || !fileDiff.data || fileDiff.data.repository !== true) {
    // PROJECT_GIT_FILE_NOT_CHANGED = 无变更非错误，显「没有变更」（2026-10-12 反馈③）。
    if (isApiErrorCode(fileDiff.error, "PROJECT_GIT_FILE_NOT_CHANGED"))
      return <div className="csub">{t("git.noChanges")}</div>;
    return <div className="csub">{t("git.fileError")}</div>;
  }
  return <DiffContent diff={fileDiff.data.diff} filePath={path} />;
}

// ── 03v git 分支（L3）────────────────────────────────────────────────────────

export type L3GitBranchesProps = {
  projectName: string;
  /** 选定查看分支后的导航（atom 已在此更新；桌面栈 / 移动路由各自回 Git 根）。 */
  onSelected: () => void;
};

/**
 * 03v 分支页 = 「查看哪个分支」的视图选择器（不 checkout）。本地 / 远程分支都是
 * `GitBranchRow`（原生 button.setrow + role=radio，与设置页单选列表同构）：查看中的分支
 * 右侧 ✓，实际检出的分支副行标「已检出」；点行 = 写共享 atom + 回 Git 根。
 * merged 只作副行缀注（M8：listBranches `--merged HEAD` 派生，解析失败不标）。
 */
export function L3GitBranches({ projectName, onSelected }: L3GitBranchesProps) {
  const { t } = useT();
  const [viewedRef, setViewedBranch] = useViewedGitBranch(projectName);
  const branches = useQuery({
    queryKey: gitBranchesQueryKey(projectName),
    queryFn: () => listProjectGitBranches(projectName),
  });
  // 「已检出」与「选回 HEAD」都以 diff.branch 为权威（10s 轮询，外部 checkout 才变化）；
  // branches.current 是快照，停在本页期间会冻结。同 key 共享根面板缓存，不是第二条管道。
  const diff = useQuery({
    queryKey: gitDiffListQueryKey(projectName),
    queryFn: () => listProjectGitDiff(projectName),
    refetchInterval: PANEL_POLL_MS,
  });

  if (branches.isPending) {
    // 标准表「行列表首载」层用同形骨架（§6.12o review 修正：原 LoadingBlock 属详情层，
    // 与同栈 L3GitHistory 的骨架不同层异形）。骨架直接进 grouped 卡（embedded），
    // 与解析后的分组行同内距 / 同图标列。
    return (
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]"
        data-role="l3-git-branches"
      >
        <ListGroup variant="grouped">
          <ListRowSkeleton action="none" count={4} embedded marker={false} />
        </ListGroup>
      </div>
    );
  }
  if (branches.isLoadingError) {
    // 失败不投影成「0 个本地分支」伪空态（错误不是空数据）。
    return (
      <div className="p-4">
        <ResourceStatePanel
          message={branches.error.message}
          title={t("git.loadFailed")}
          tone="danger"
        />
      </div>
    );
  }
  const list = branches.data?.branches ?? [];
  const headName =
    (diff.data?.repository === true ? diff.data.branch?.name : undefined) ??
    branches.data?.current ??
    "";
  const viewed = viewedRef || headName;
  const locals = list.filter((b) => b.type === "local");
  const remotes = list.filter((b) => b.type === "remote");
  const select = (name: string) => {
    // 选中的就是实际检出的分支 = 回到「跟随 HEAD」的缺省视图（atom 空），而不是把视图
    // 钉在当前分支上——之后外部 checkout 别的分支时仍能跟着走。
    setViewedBranch(name === headName ? "" : name);
    onSelected();
  };
  const row = (b: (typeof list)[number]) => {
    const notes = [
      b.name === headName ? t("git.branchCheckedOut") : null,
      b.merged ? t("git.merged") : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <GitBranchRow
        checked={viewed === b.name}
        key={b.name}
        name={b.name}
        onSelect={() => select(b.name)}
        subtitle={notes || undefined}
        title={b.name}
        value={
          b.upstream === undefined
            ? undefined
            : (b.ahead ?? 0) === 0 && (b.behind ?? 0) === 0
              ? t("git.upToDate")
              : formatAheadBehind(b.ahead, b.behind)
        }
      />
    );
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]"
      data-role="l3-git-branches"
    >
      {headName === "HEAD" ? (
        <div className="px-4 py-2 text-footnote text-ink-2">{t("git.detached")}</div>
      ) : null}
      <SectionTitle>{t("git.sectLocalBranches", { n: locals.length })}</SectionTitle>
      {/* 与 Git 根面板同一套勾选行（设置页单选列表语言）：radiogroup 只放 radio，
          空态在组外（非 radio 内容不参与方向键 / 单选语义）。 */}
      {locals.length > 0 ? (
        <GitBranchRadioGroup
          arrowSelect={false}
          label={t("git.sectLocalBranches", { n: locals.length })}
        >
          {locals.map(row)}
        </GitBranchRadioGroup>
      ) : (
        <div className="px-4 py-3 text-footnote text-ink-2">{t("git.noBranches")}</div>
      )}
      {remotes.length > 0 ? (
        <>
          <SectionTitle>{t("git.sectRemoteBranches")}</SectionTitle>
          <GitBranchRadioGroup arrowSelect={false} label={t("git.sectRemoteBranches")}>
            {remotes.map(row)}
          </GitBranchRadioGroup>
        </>
      ) : null}
      <div className="cap mt-4 px-4">{t("git.branchesReadOnly")}</div>
    </div>
  );
}

// ── 03s wiki 阅读页（L3）─────────────────────────────────────────────────────

export type L3WikiReaderProps = {
  projectName: string;
  slug: string;
  /** rel「同组页」跳转（同首 tag 的其他页，组件内派生）。 */
  onOpenPage: (slug: string) => void;
  /** 正文相对文件链接（docs/... 等）→ 打开项目根相对文件（03ab 链接直达）。
   *  未传 = 不接管文件链接（accepts 返回 false，保留浏览器默认行为；不静默吞点击）。 */
  onOpenFile?: (path: string) => void;
  /** 正文内「复制链接」wlink 保留（桌面中栏默认 true 保底；v1.5 移动面板标签传 false——
   * 复制链接收敛进 nav ⋯ 菜单，wiki-reader 原型 .fmeta 右端只有 actbtn）。 */
  copyLinkInBody?: boolean;
};

/**
 * 03s wiki 阅读页（v1.5 批3 对齐 wiki-reader 原型）：.fmeta（Markdown · size · 更新 date）
 * + 右端 .fright>.actbtn「✦让 Agent 读这篇」（ActionMenu 选 agent 会话 → D13 REST 注入 +
 * wikiRefs 记忆）+ MarkdownString 正文 + rel 同组页跳转 + cap 只读说明。wmeta/readbtn 退役
 *（fmeta 覆盖）；wlink 随 copyLinkInBody（默认 true，桌面保底）。注入协议：text =
 * injectPrompt 模板 + 页面正文（§6.2 A 方案——stdin prompt 注入，客户端引用 atom 驱动流顶
 * 引用卡与 refnote）。
 */
export function L3WikiReader({
  copyLinkInBody = true,
  onOpenFile,
  onOpenPage,
  projectName,
  slug,
}: L3WikiReaderProps) {
  const { t } = useT();
  const setWikiRefs = useSetAtom(workbenchWikiRefsAtom);
  const page = useWikiPage(projectName, slug, WIKI_QUERY_SCOPE);
  const index = useWikiIndex(projectName, WIKI_QUERY_SCOPE);
  // 正文链接分流（03s）：index slug 列表与 Provider 契约用 useMemo 稳定（accepts 允许裸
  // slug / ./slug 进入 resolveWikiBodyLink；无 onOpenFile 时不被文件链接静默吞掉）。
  const wikiSlugs = useMemo(
    () => (index.data?.pages ?? []).map((p) => p.slug),
    [index.data?.pages],
  );
  const wikiLinkHandler = useMemo<MarkdownLinkHandler>(
    () => ({
      accepts: (href) => acceptsWikiBodyLink(href, wikiSlugs, onOpenFile !== undefined),
      open: (href) => {
        const target = resolveWikiBodyLink(href, wikiSlugs);
        if (target.kind === "wiki") onOpenPage(target.slug);
        else onOpenFile?.(target.path);
      },
    }),
    [onOpenFile, onOpenPage, wikiSlugs],
  );
  // 注入目标会话（agent only；组件挂载即取——readbtn 菜单数据源）。
  const sessions = useQuery({
    queryKey: ["projects", projectName, "agent-sessions"],
    queryFn: () => listAgentSessions(projectName),
  });
  const [injectError, setInjectError] = useState(false);

  const title = page.data?.frontmatter.title ?? slug;
  const inject = useMutation({
    mutationFn: async (sessionId: string) => {
      const text = `${t("wiki.injectPrompt", { slug, title })}${page.data?.body ?? ""}`;
      await sendProjectSessionMessage(projectName, sessionId, text);
      return sessionId;
    },
    onSuccess: (sessionId) => {
      setInjectError(false);
      setWikiRefs((prev) => {
        const perProject = prev[projectName] ?? {};
        const perSession = perProject[sessionId] ?? [];
        if (perSession.some((r) => r.slug === slug)) return prev;
        return {
          ...prev,
          [projectName]: { ...perProject, [sessionId]: [...perSession, { slug, title }] },
        };
      });
      // refnote/ref 卡读 wikiRefs atom，不依赖 query；失败态清理即可。
    },
    onError: () => setInjectError(true),
  });

  if (page.isLoading) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-[calc(0.75rem+var(--shell-nav-overlay-inset,0px))] pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
        {/* 详情层（§6.12o 分层）：wiki 阅读器是文档内容块（fmeta + MarkdownString 正文），
            行列表骨架异形——归 LoadingBlock（同栈 file preview / git diff 同款）。 */}
        <LoadingBlock className="min-h-0 flex-1" label={t("wiki.pageLoading")} />
      </div>
    );
  }
  if (page.isError || !page.data) {
    return (
      <div className="cap mt-4 px-[var(--row-inset)] pt-[var(--shell-nav-overlay-inset,0px)]">
        {t("wiki.pageMissing")}
      </div>
    );
  }
  // rel 同组页：首 tag 相同的其他页（index 反查；无 tag 页同组 = 其他无 tag 页）。
  const groupPeers = (index.data?.pages ?? []).filter(
    (p) => p.slug !== slug && (p.tags[0] ?? "") === (page.data!.frontmatter.tags[0] ?? ""),
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))] pt-[var(--shell-nav-overlay-inset,0px)]"
      data-role="l3-wiki-reader"
    >
      <div className="fmeta">
        <span>
          {fileTypeLabel("page.md")} ·{" "}
          {formatBytes(new TextEncoder().encode(page.data.body).length)} ·{" "}
          {t("files.metaUpdated", { time: page.data.frontmatter.updated })}
        </span>
        <span className="fright">
          <ActionMenu
            align="end"
            items={
              sessions.data?.sessions.length
                ? sessions.data.sessions.map((s) => ({
                    label: s.displayName,
                    icon: <ProviderIcon className="size-[17px]" provider={s.provider} />,
                    onSelect: () => inject.mutate(s.id),
                  }))
                : [
                    {
                      label: t("wiki.noSessions"),
                      onSelect: () => undefined,
                      disabled: true,
                    },
                  ]
            }
            trigger={
              <button className="actbtn cursor-pointer" disabled={inject.isPending} type="button">
                <ShellIcon name="sparkles" />
                {t("wiki.readByAgent")}
              </button>
            }
          />
        </span>
      </div>
      {injectError ? (
        <div className="cap mt-2 px-[var(--row-inset)]">{t("wiki.injectFailed")}</div>
      ) : null}
      {copyLinkInBody ? (
        <button
          className="wlink cursor-pointer"
          onClick={() => {
            void navigator.clipboard.writeText(
              `${window.location.origin}/projects/${encodeURIComponent(projectName)}/wiki/${encodeURIComponent(slug)}`,
            );
          }}
          type="button"
        >
          {t("wiki.copyLink")}
        </button>
      ) : null}
      <div className="px-[var(--row-inset)] py-2">
        {/* 正文相对链接分流（03s）：accepts 门控接管 wiki slug（含裸 slug / ./slug）与
            （有 onOpenFile 时）相对文件路径；命中 wiki index slug → 同组/跨页 wiki 跳转，
            否则按项目根相对文件路径打开（docs/design/design_spec.md 等 → 文件标签），不落回
            浏览器导航到 /projects/$key/wiki/docs/... 被 flat slug 校验拒成「Wiki 页面不存在」。 */}
        <MarkdownLinkContext.Provider value={wikiLinkHandler}>
          <MarkdownString text={page.data.body} />
        </MarkdownLinkContext.Provider>
      </div>
      {groupPeers.length > 0 ? (
        <>
          <div className="rel">{page.data.frontmatter.tags[0] || t("wiki.groupUngrouped")}</div>
          <div className="sgroup plain">
            {groupPeers.map((p) => (
              <ListRow
                chevron
                key={p.slug}
                onClick={() => onOpenPage(p.slug)}
                title={p.title}
                value={p.updated}
              />
            ))}
          </div>
        </>
      ) : null}
      <div className="cap mt-4 px-[var(--row-inset)]">{t("wiki.readOnlyCap")}</div>
    </div>
  );
}
