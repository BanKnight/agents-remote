import { useEffect, useRef, useState } from "react";
import type { PagesRoot } from "@agents-remote/shared";

import { useT } from "../../i18n";
import { pagesServeUrl } from "../../api/client";
import { PAGES_QUERY_SCOPE, usePagesConfig, useUpdatePagesConfig } from "../../hooks/pages";
import { useCopyFeedback } from "../../hooks/use-copy-feedback";
import { isMobileStandaloneDisplay } from "../../lib/display-mode";
import { ActionButton, ListGroup, ListRow, ListRowSkeleton } from "../shell/shell-primitives";
import { ShellIcon } from "../shell/icons";
import { IconTile } from "../shell/icons/icon-tile";
import { ResourceStatePanel } from "../files/file-browser";
import { useConfirm } from "../shell/confirm-dialog";
import { PagesPreviewLayer } from "./pages-preview-layer";
import { PagesRootDialog } from "./pages-root-dialog";

type PagesPanelProps = {
  projectName: string;
  /**
   * 外部「添加根」触发信号（可选，工作台右栏 FAB ＋ 在 pages tab 的分支消费，双端）。
   * 递增计数，每次变化打开 PagesRootDialog 的 add 模式。不传 → 零影响。
   */
  createRequest?: number;
};

type EditingRoot = { mode: "add" } | { mode: "edit"; root: PagesRoot };

/**
 * pages 静态根配置面板（middle tab [pages]，与 files/git 同构 inspection）。自带 getPagesConfig
 * query（PAGES_QUERY_SCOPE 隔离缓存），列出当前项目的静态根：每行 urlPath → fsDir + 访问权限
 * 徽标。行点击：standalone PWA 进 app 内预览层（PagesPreviewLayer，同源链接开不了新窗口的
 * 平台出路）；非 standalone / 修饰键放行原生 target=_blank 新标签。actions 编辑/删除。
 * 「添加根」入口 = 工作台右栏 FAB（createRequest 计数信号，见 props 注释）开 PagesRootDialog
 * （整体 PUT 覆盖）。删除走共享 useConfirm。UI=f(state)：roots 从 query 派生，写经 mutation
 * invalidate 回 query，单一数据管道。
 */
export function PagesPanel({ createRequest, projectName }: PagesPanelProps) {
  const { t } = useT();
  const config = usePagesConfig(projectName, PAGES_QUERY_SCOPE);
  const update = useUpdatePagesConfig(projectName, PAGES_QUERY_SCOPE);
  const { confirm, holder: confirmHolder } = useConfirm();
  const [editing, setEditing] = useState<EditingRoot | null>(null);
  // 预览层在位的 serve URL（存串不存 PagesRoot 对象——编辑后对象过期即脏引用）。
  const [previewing, setPreviewing] = useState<string | null>(null);
  // 复制绝对链接（行上 URL 是相对 serve 路径，外发需要当前访问 origin 拼绝对地址）。
  const { copied, copy } = useCopyFeedback();

  const roots: PagesRoot[] = config.data?.config.roots ?? [];

  // 外部「添加根」信号（FAB ＋ pages 分支）：createRequest 递增触发 add 模式。ref 初值吃掉
  // mount 首跑——PagesPanel 随 tab 切换卸载重挂，若不加守卫，重挂时 effect 对着旧非零
  // 计数再跑，add dialog 无操作自动打开（对齐 claude-adapter activeSessionKeyRef 先例）。
  const lastCreateRequestRef = useRef(createRequest);
  useEffect(() => {
    if (createRequest !== undefined && createRequest !== lastCreateRequestRef.current) {
      lastCreateRequestRef.current = createRequest;
      update.reset();
      setEditing({ mode: "add" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createRequest]);

  const beginEdit = (next: EditingRoot) => {
    update.reset();
    setEditing(next);
  };

  // 提交单根：add → 追加；edit → 替换同 urlPath 根。整体 PUT 覆盖；成功关 dialog。
  const submitRoot = (root: PagesRoot) => {
    if (editing?.mode !== "add" && editing?.mode !== "edit") return;
    const next =
      editing.mode === "add"
        ? [...roots, root]
        : roots.map((r) => (r.urlPath === editing.root.urlPath ? root : r));
    update.mutate(next, { onSuccess: () => setEditing(null) });
  };

  const deleteRoot = async (root: PagesRoot) => {
    const ok = await confirm({
      title: t("pages.deleteConfirmTitle"),
      message: t("pages.deleteConfirmMessage", { urlPath: root.urlPath }),
      cancelLabel: t("cancel"),
      confirmLabel: t("pages.delete"),
      tone: "danger",
    });
    if (!ok) return;
    update.mutate(roots.filter((r) => r.urlPath !== root.urlPath));
  };

  if (config.isLoading) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* 横向内距由行原语（--row-inset）承担，容器零水平 padding（列表单源）。 */}
        <div className="min-h-0 flex-1 overflow-y-auto pb-3 pt-3">
          <ListRowSkeleton count={3} />
        </div>
      </div>
    );
  }

  if (config.error) {
    return (
      <div className="flex flex-1 min-h-0 flex-col items-center justify-start p-4 pt-6 lg:justify-center lg:pt-0">
        <div className="w-full lg:w-auto">
          <ResourceStatePanel
            message={config.error.message}
            tone="danger"
            title={t("pages.loadFailed")}
          >
            {/* 重试（真机报障：错误态原无恢复动作，只能刷新整页）。children 槽直落，
                refetch 复用同 query；isFetching 禁用防并发重复请求。 */}
            <div className="mt-3">
              <ActionButton
                compact
                disabled={config.isFetching}
                onClick={() => void config.refetch()}
                tone="accent"
              >
                <span className="inline-flex items-center gap-1">
                  <ShellIcon className="h-3.5 w-3.5" name="refresh" />
                  {t("retry")}
                </span>
              </ActionButton>
            </div>
          </ResourceStatePanel>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 「添加根」入口 = 项目工作台右栏 FAB ＋（files/pages tab 共用，2026-11-10 用户
          拍板「FAB 扩展 pages」）——旧版 header ActionButton（v2 换底前残留，不符合
          设计 token）已删；移动端此前无入口的缺口随 FAB 扩展一并补齐。 */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-3 pt-3">
        {roots.length === 0 ? (
          <div className="flex flex-1 min-h-0 flex-col items-center justify-start px-[var(--row-inset)] pt-2 lg:justify-center lg:pt-0">
            <div className="w-full lg:w-auto">
              <ResourceStatePanel message={t("pages.emptyDesc")} title={t("pages.emptyTitle")} />
            </div>
          </div>
        ) : (
          <ListGroup ariaLabel={t("pages.panelAria")}>
            {roots.map((root) => {
              const href = pagesServeUrl(projectName, root.urlPath);
              const absoluteUrl = `${window.location.origin}${href}`;
              return (
                <ListRow
                  href={href}
                  onClick={(e) => {
                    // 修饰键组合交浏览器原生（新标签语义，href 仍保留）——不守卫 =
                    // Cmd+click 被 preventDefault 拦下，原生新标签回归被打破。中键走
                    // auxclick 天然不触发 onClick。行内编辑/删除按钮不受影响：actions
                    // 容器已 stopPropagation（ListRow 内建）。
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    // 预览层只在「移动安装的 PWA」打开（2026-11-10 用户拍板两段式：「pwa 才
                    // 是内嵌 iframe 方案，其他平台跳转浏览器更合理」→ 同日追加「桌面端跳出
                    // 浏览器更合适」）：iOS/Android WebKit standalone 同源链接开不了新窗口
                    // （平台硬限制）才需要 app 内预览层；桌面 Chrome/Edge PWA 的 _blank 正常
                    // 开浏览器新标签，放行原生跳转。判定 = isMobileStandaloneDisplay
                    // （standalone + 触屏 primary pointer，display-mode.ts 单源）。
                    if (!isMobileStandaloneDisplay()) return;
                    e.preventDefault();
                    setPreviewing(href);
                  }}
                  actions={
                    <>
                      {/* 复制绝对链接（AI 需要公网域名时由用户一键取走；行上展示的是相对
                          serve 路径，外发必须拼当前访问 origin——与 wiki 复制链接同源先例）。 */}
                      <button
                        aria-label={
                          copied === absoluteUrl ? t("pages.copied") : t("pages.copyLink")
                        }
                        className="flex h-7 w-7 items-center justify-center rounded-md text-on-surface-soft transition hover:bg-primary/10 hover:text-primary touch:h-11 touch:w-11"
                        onClick={() => copy(absoluteUrl)}
                        type="button"
                      >
                        <ShellIcon
                          className="h-4 w-4"
                          name={copied === absoluteUrl ? "check" : "doc.on.doc"}
                        />
                      </button>
                      <button
                        aria-label={t("pages.edit")}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-on-surface-soft transition hover:bg-primary/10 hover:text-primary touch:h-11 touch:w-11"
                        onClick={() => beginEdit({ mode: "edit", root })}
                        type="button"
                      >
                        <ShellIcon className="h-4 w-4" name="edit" />
                      </button>
                      <button
                        aria-label={t("pages.delete")}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-on-surface-soft transition hover:bg-error/10 hover:text-error touch:h-11 touch:w-11"
                        onClick={() => void deleteRoot(root)}
                        type="button"
                      >
                        <ShellIcon className="h-4 w-4" name="trash" />
                      </button>
                    </>
                  }
                  icon={<IconTile color="gray" icon="pages-nav" />}
                  key={root.urlPath}
                  subtitle={<span className="font-mono">→ {root.fsDir}</span>}
                  title={
                    // URL 与徽章同一行：URL 可截断（title 保留全文），徽章 shrink-0 不被
                    // `.tt` 的 nowrap/overflow 裁掉——`:has` 结构不变，仅内层 flex 化。
                    <span className="flex min-w-0 items-center gap-1.5">
                      {/* 主标题 = 完整访问 URL（§6.17 二轮收敛）：urlPath 已内含在 URL 里，
                        单独成字与 subtitle 的 URL 重复（用户真机反馈「有内容重复」）。 */}
                      <span className="min-w-0 truncate font-mono" title={href}>
                        {href}
                      </span>
                      {/* auth 徽章紧跟主标题（§6.17）：meta 行尾位在宽行里只剩小徽章、
                        中间大片空白；收回 title 行内收紧。 */}
                      <span
                        className={`shrink-0 rounded-full bg-on-surface/5 px-2 py-0.5 text-micro font-semibold ${root.auth === "token" ? "text-warning" : "text-on-surface-muted"}`}
                      >
                        {root.auth === "token" ? t("pages.authToken") : t("pages.authPublic")}
                      </span>
                    </span>
                  }
                />
              );
            })}
          </ListGroup>
        )}
      </div>
      {editing ? (
        <PagesRootDialog
          error={update.error?.message}
          initial={editing.mode === "edit" ? editing.root : undefined}
          onClose={() => {
            if (!update.isPending) setEditing(null);
          }}
          onSubmit={submitRoot}
          submitting={update.isPending}
        />
      ) : null}
      {previewing ? (
        <PagesPreviewLayer onClose={() => setPreviewing(null)} serveUrl={previewing} />
      ) : null}
      {confirmHolder}
    </div>
  );
}
