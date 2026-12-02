import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useT } from "../../i18n";
import { useIsMobile } from "../../lib/use-is-mobile";
import { useWorkbenchNavigate } from "../../routes/workbench-model";
import {
  archiveChatSession,
  closeChatSession,
  createChatSession,
  listChatSessions,
  pinChatSession,
  renameChatSession,
  unarchiveChatSession,
  unpinChatSession,
  type ChatSession,
} from "../../api/client";
import { useConfirm } from "../shell/confirm-dialog";
import { usePromptDialog } from "../shell/prompt-dialog";
import { ResourceStatePanel } from "../files/file-browser";
import {
  actionButtonClasses,
  ListGroup,
  ListRow,
  ListRowSkeleton,
} from "../shell/shell-primitives";
import {
  ActionMenu,
  useLongPressActions,
  useRowContextMenu,
  type ActionMenuItem,
} from "../ui/action-menu";
import { relativeTime } from "./history-list";
import { AppSearchField } from "../shell/app-search-field";
import { ShellIcon } from "../shell/icons";

const CHAT_SESSIONS_QUERY_KEY = ["chat-sessions"] as const;

/**
 * 会话分组纯函数（会话管理增强，可单测）。返回三个数组：
 * - pinned：置顶且未归档（列表顶部置顶组）
 * - active：未归档未置顶（按 updatedAt 降序）
 * - archived：已归档（按 archivedAt 降序；恢复/清空用）
 */
export function groupChatSessions(sessions: ChatSession[]): {
  pinned: ChatSession[];
  active: ChatSession[];
  archived: ChatSession[];
} {
  const pinned: ChatSession[] = [];
  const active: ChatSession[] = [];
  const archived: ChatSession[] = [];
  for (const s of sessions) {
    if (s.archivedAt) {
      archived.push(s);
    } else if (s.pinned) {
      pinned.push(s);
    } else {
      active.push(s);
    }
  }
  const byDesc = (a: string, b: string) => b.localeCompare(a) || a.localeCompare(b);
  pinned.sort((a, b) => byDesc(a.updatedAt, b.updatedAt));
  active.sort((a, b) => byDesc(a.updatedAt, b.updatedAt));
  archived.sort((a, b) => byDesc(a.archivedAt ?? a.updatedAt, b.archivedAt ?? b.updatedAt));
  return { pinned, active, archived };
}

/**
 * Chat 模式主体（设计 docs/design-v1/workbench-views.md §3.1，2026-08-18）。global scope 下
 * Agent/Chat 双模式 tab 切到 Chat 时渲染于中栏：搜索框 + 新建按钮 + 全局会话列表（不绑项目）。
 *
 * 会话管理增强（2026-08-20）：分组（置顶优先 + 活跃 updatedAt 降序 + 底部归档折叠组）+ 多选
 * 批量模式（⋯ 菜单「选择会话」→ SelectionBar：全选/归档/删除/取消）。置顶/归档存元数据字段
 * `pinned`/`archivedAt`（随 `<id>.json` 持久化），管理操作不动 updatedAt。
 *
 * 行操作不显按钮（§4 frontend-notes 长按/右键范式）：桌面端右键 `onContextMenu`、触屏
 * `useLongPressActions` 计时长按（iOS Safari 无 contextmenu 事件）→ 同一 `ActionMenu`
 *（桌面 popover 坐标 / 移动 sheet）出改名/删除等。
 */
export function ChatOverview() {
  const { t } = useT();
  const navigate = useNavigate();
  const navigateWorkbench = useWorkbenchNavigate();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const [search, setSearch] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const { holder: promptHolder, prompt } = usePromptDialog();
  const { holder: confirmHolder, confirm } = useConfirm();

  const { data, isPending, isLoadingError, error } = useQuery({
    queryKey: CHAT_SESSIONS_QUERY_KEY,
    queryFn: listChatSessions,
  });

  const sessions = data?.sessions ?? [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q.length === 0) return sessions;
    return sessions.filter((s) => s.displayName.toLowerCase().includes(q));
  }, [sessions, search]);

  const grouped = useMemo(() => groupChatSessions(filtered), [filtered]);
  const empty = !isPending && filtered.length === 0;

  // 多选在搜索+分组后的当前可见集合上工作；任意分组都计入（含归档）。
  const visibleAll = useMemo(
    () => [...grouped.pinned, ...grouped.active, ...grouped.archived],
    [grouped],
  );

  const createMutation = useMutation({
    mutationFn: () => createChatSession(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: CHAT_SESSIONS_QUERY_KEY });
      // 创建即进入会话（与 Agent 模式 useCreateSession 一致：创建即聚焦）。桌面 → workbench
      // focus 中栏；移动 → /chat/$id 全屏（openSession 同分流，见 openChat）。
      navigateToChat(res.session.id);
    },
  });

  const openChat = (id: string) => {
    if (selecting) {
      toggleSelected(id);
      return;
    }
    navigateToChat(id);
  };

  const navigateToChat = (id: string) => {
    // 桌面 → workbench focus（focus effect 开 chat tab 于中栏）；移动 → /chat/$id 全屏。
    if (isMobile) {
      void navigate({ to: "/chat/$id", params: { id } });
      return;
    }
    // 桌面 chat 列表仅在 global scope 渲染（WorkbenchRoute global 下 Chat 模式），故从 global
    // 出发；mode:"chat" 保持 Chat 模式 tab，navigateWorkbench 拼 focus URL
    // `/projects/session/chat_xxx`，focus effect 随即开 chat tab 于中栏。
    navigateWorkbench({ kind: "global" }, id, { mode: "chat" });
  };

  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: CHAT_SESSIONS_QUERY_KEY });

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const endSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const toggleSelectAll = () => {
    setSelected((prev) => {
      if (prev.size === visibleAll.length && visibleAll.length > 0) return new Set();
      return new Set(visibleAll.map((s) => s.id));
    });
  };

  const renameSession = async (session: ChatSession) => {
    const next = await prompt({
      cancelLabel: t("cancel"),
      confirmLabel: t("chat.rename"),
      initialValue: session.displayName,
      title: t("chat.renamePrompt"),
    });
    if (next === null || next === session.displayName || next.length === 0) return;
    try {
      await renameChatSession(session.id, next);
    } catch {
      // 路由已返回错误码；UI 不额外提示，失效缓存让列表自愈。
    }
    invalidate();
  };

  const deleteSession = async (session: ChatSession) => {
    const ok = await confirm({
      cancelLabel: t("cancel"),
      confirmLabel: t("chat.delete"),
      message: t("chat.deleteConfirmMessage", { name: session.displayName }),
      title: t("chat.deleteConfirmTitle"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await closeChatSession(session.id);
    } catch {
      // 同上，失效缓存自愈。
    }
    invalidate();
  };

  const pinSession = async (session: ChatSession) => {
    try {
      await (session.pinned ? unpinChatSession(session.id) : pinChatSession(session.id));
    } catch {
      // 同上，失效缓存自愈。
    }
    invalidate();
  };

  const archiveSession = async (session: ChatSession) => {
    try {
      await archiveChatSession(session.id);
    } catch {
      // 同上，失效缓存自愈。
    }
    invalidate();
    endSelecting();
  };

  const restoreSession = async (session: ChatSession) => {
    try {
      await unarchiveChatSession(session.id);
    } catch {
      // 同上，失效缓存自愈。
    }
    invalidate();
  };

  // 批量操作：Promise.allSettled 逐条，任一失败不阻断其他条（与单条 catch 语义一致）。
  const bulkArchive = async () => {
    await Promise.allSettled([...selected].map((id) => archiveChatSession(id)));
    invalidate();
    endSelecting();
  };

  const bulkDelete = async () => {
    const ok = await confirm({
      cancelLabel: t("cancel"),
      confirmLabel: t("chat.delete"),
      message: t("chat.deleteSelected"),
      title: t("chat.deleteConfirmTitle"),
      tone: "danger",
    });
    if (!ok) return;
    await Promise.allSettled([...selected].map((id) => closeChatSession(id)));
    invalidate();
    endSelecting();
  };

  const clearArchived = async () => {
    const count = grouped.archived.length;
    if (count === 0) return;
    const ok = await confirm({
      cancelLabel: t("cancel"),
      confirmLabel: t("chat.clearArchived"),
      message: t("chat.clearArchivedConfirmMessage", { count }),
      title: t("chat.clearArchivedConfirmTitle"),
      tone: "danger",
    });
    if (!ok) return;
    await Promise.allSettled(grouped.archived.map((s) => closeChatSession(s.id)));
    invalidate();
  };

  const renderGroup = (label: string, list: ChatSession[], ariaLabel: string) => (
    <ListGroup ariaLabel={ariaLabel}>
      {list.map((session) => (
        <ChatRow
          key={session.id}
          onArchive={() => void archiveSession(session)}
          onDelete={() => void deleteSession(session)}
          onOpen={() => openChat(session.id)}
          onPin={() => void pinSession(session)}
          onRename={() => void renameSession(session)}
          onRestore={() => void restoreSession(session)}
          onSelect={() => toggleSelected(session.id)}
          selected={selected.has(session.id)}
          selecting={selecting}
          session={session}
        />
      ))}
    </ListGroup>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header chrome（对齐 §12.1 总览/列表 header 行）：搜索框 + 新建按钮，shrink-0 不滚。 */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-on-surface/5 px-2 py-1.5">
        <div className="min-w-0 flex-1">
          <AppSearchField
            ariaLabel={t("chat.searchPlaceholder")}
            compact
            onValueChange={setSearch}
            placeholder={t("chat.searchPlaceholder")}
            value={search}
          />
        </div>
        {/* 多选模式：搜索框替换为 SelectionBar（全选/归档/删除/取消）。 */}
        {selecting ? (
          <>
            <button
              type="button"
              aria-label={t("chat.selectAll")}
              className={actionButtonClasses({ compact: true, tone: "default" })}
              onClick={toggleSelectAll}
            >
              {t("chat.selectAll")}
            </button>
            <button
              type="button"
              aria-label={t("chat.archiveSelected")}
              className={actionButtonClasses({ compact: true, tone: "default" })}
              disabled={selected.size === 0}
              onClick={() => void bulkArchive()}
            >
              {t("chat.archiveSelected")}
            </button>
            <button
              type="button"
              aria-label={t("chat.deleteSelected")}
              className={actionButtonClasses({ compact: true, tone: "danger" })}
              disabled={selected.size === 0}
              onClick={() => void bulkDelete()}
            >
              {t("chat.deleteSelected")}
            </button>
            <button
              type="button"
              aria-label={t("chat.cancelSelect")}
              className={actionButtonClasses({ compact: true, tone: "default" })}
              onClick={endSelecting}
            >
              {t("chat.cancelSelect")}
            </button>
          </>
        ) : (
          <button
            aria-label={t("chat.createAria")}
            className={actionButtonClasses({ compact: true, tone: "accent" })}
            disabled={createMutation.isPending}
            onClick={() => createMutation.mutate()}
            type="button"
          >
            {t("chat.create")}
          </button>
        )}
      </div>
      {/* 出血贴栏缘 + 横向补偿（滚动条贴侧栏 border，2026-12-02 真机反馈；--side-pad-x
          单源在 .side 规则）：原 p-3 的横向 12px 并入补偿列 = pad-x + 12（内容缩进不变），
          纵向 12px 保持。本组件跨语境复用——移动 /projects?mode=chat 的 MobileChatOverview
          无 .side 语境（变量未定义），fallback 0px → margin 0 / padding 12 = 原 p-3 行为，
          滚动条本就贴屏幕缘（design review P1，2026-12-02）。 */}
      <div className="mx-[calc(var(--side-pad-x,0px)*-1)] min-h-0 flex-1 overflow-y-auto py-3 px-[calc(var(--side-pad-x,0px)+12px)]">
        {selecting ? (
          <div className="shrink-0 px-2 pb-1 text-caption font-semibold text-on-surface-muted">
            {t("chat.selectedCount", { count: selected.size })}
          </div>
        ) : null}
        {isPending ? (
          // 首载骨架（§6.12o）：仅 isPending（无缓存数据）显；empty 已含 !isPending 门，
          // 数据到后真空态才显「暂无会话」，后台刷新走下方分组分支不闪骨架。
          // ChatRow 无 marker、单行 title + 右 meta 相对时间 → lines=1 + marker=false +
          // action="meta"（默认 marker+双条 ≈62px 对照真实行 ≈44px，加载完 5 行累计塌缩）。
          <ListRowSkeleton count={5} lines={1} marker={false} action="meta" />
        ) : isLoadingError ? (
          // 错误态（批 2 收敛，review 消化换 isLoadingError）：原落「暂无会话」伪空态；
          // isLoadingError = isError 且缓存无数据——建/删会话后的 invalidate refetch 瞬时
          // 失败不顶掉当前可见列表。
          <ResourceStatePanel
            message={error?.message}
            title={t("chat.listLoadFailed")}
            tone="danger"
          />
        ) : empty ? (
          <div className="flex flex-1 items-center justify-center p-6 text-center">
            <p className="text-sm text-on-surface-muted">{t("chat.emptyList")}</p>
          </div>
        ) : (
          <>
            {grouped.pinned.length > 0
              ? renderGroup(t("chat.pinnedGroup"), grouped.pinned, t("chat.pinnedAria"))
              : null}
            {grouped.active.length > 0
              ? renderGroup(t("chat.title"), grouped.active, t("chat.listAria"))
              : null}
            {grouped.archived.length > 0 ? (
              <ArchivedGroup
                count={grouped.archived.length}
                emptyText={t("chat.emptyArchived")}
                onClear={() => void clearArchived()}
                onRestore={restoreSession}
                onDelete={deleteSession}
                openChat={openChat}
                onSelect={toggleSelected}
                selecting={selecting}
                selected={selected}
                sessions={grouped.archived}
              />
            ) : null}
          </>
        )}
      </div>
      {promptHolder}
      {confirmHolder}
    </div>
  );
}

/**
 * 归档折叠组（列表底部）。`<details>` 折叠：open 时显示已归档行列表 + 操作（行内恢复/删除）
 * + 清空按钮。搜索过滤后计数以可见集合为准（archived 组可能因搜索而空）。清空 = 批量永久删除。
 */
function ArchivedGroup({
  count,
  emptyText,
  onClear,
  onRestore,
  onDelete,
  openChat,
  onSelect,
  selecting,
  selected,
  sessions,
}: {
  count: number;
  emptyText: string;
  onClear: () => void;
  onRestore: (session: ChatSession) => void;
  onDelete: (session: ChatSession) => void;
  openChat: (id: string) => void;
  onSelect: (id: string) => void;
  selecting: boolean;
  selected: Set<string>;
  sessions: ChatSession[];
}) {
  const { t } = useT();
  return (
    <details className="mt-2">
      <summary className="flex cursor-pointer select-none list-none items-center gap-2 px-1 py-1.5 text-caption font-semibold text-on-surface-muted hover:text-on-surface">
        {t("chat.archivedGroup", { count })}
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className={actionButtonClasses({ compact: true, tone: "default" })}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClear();
            }}
          >
            {t("chat.clearArchived")}
          </button>
        </span>
      </summary>
      {sessions.length === 0 ? (
        <div className="px-2 py-2 text-caption text-on-surface-muted">{emptyText}</div>
      ) : (
        <ListGroup ariaLabel={t("chat.archivedAria")}>
          {sessions.map((session) => (
            <ChatRow
              key={session.id}
              onDelete={() => onDelete(session)}
              onOpen={() => openChat(session.id)}
              onRestore={() => onRestore(session)}
              onSelect={() => onSelect(session.id)}
              selected={selected.has(session.id)}
              selecting={selecting}
              session={session}
            />
          ))}
        </ListGroup>
      )}
    </details>
  );
}

type ChatRowProps = {
  onDelete: () => void;
  onOpen: () => void;
  /** 重命名入口（非归档行）。归档行无此菜单项，不传。 */
  onRename?: () => void;
  onPin?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
  onSelect: () => void;
  selected?: boolean;
  selecting: boolean;
  session: ChatSession;
};

/**
 * 单个 chat 会话行（file-browser 行菜单同款范式）：ListRow 直接子（保 ListGroup divide-y
 * separator）+ `onContextMenu` prop（桌面右键 / 移动长按同一 handler）+ `actions` slot 挂
 * per-row ActionMenu。行操作 hover 显隐 ⋯（touch 常显），右键/长按走 contextMenuPoint。
 *
 * 会话管理增强：行菜单按上下文组装——非归档行 = rename + pin/unpin + archive + select +
 * delete；归档行 = restore + select + delete。selecting 下行点击 = 勾选切换（不导航），
 * marker 显示勾选态；否则点击导航。
 */
function ChatRow({
  onDelete,
  onOpen,
  onRename,
  onPin,
  onArchive,
  onRestore,
  onSelect,
  selected = false,
  selecting,
  session,
}: ChatRowProps) {
  const ctx = useRowContextMenu();
  const { t } = useT();
  // 触屏长按 = 同一菜单入口（iOS Safari 无 contextmenu 事件——组件头旧注释说法有误，
  // action-menu LONG_PRESS_MS 注释为准）；guardClick 抑制长按后紧随的合成 click。
  const lp = useLongPressActions(ctx.openAt);
  // 归档态/相对时间/标题均从 session 派生（t() 在组件内求值，调用方免逐行透传同值 props）。
  const archived = session.archivedAt != null;
  const meta = relativeTime(session.updatedAt, t);

  const items: ActionMenuItem[] = [];
  if (archived) {
    if (onRestore)
      items.push({
        label: t("chat.restore"),
        icon: <ShellIcon name="restore" />,
        onSelect: onRestore,
      });
  } else {
    if (onRename)
      items.push({ label: t("chat.rename"), icon: <ShellIcon name="edit" />, onSelect: onRename });
    if (onPin)
      items.push({
        label: session.pinned ? t("chat.unpin") : t("chat.pin"),
        icon: <ShellIcon name="pin" />,
        onSelect: onPin,
      });
    if (onArchive)
      items.push({
        label: t("chat.archive"),
        icon: <ShellIcon name="archive" />,
        onSelect: onArchive,
      });
  }
  items.push({ label: t("chat.select"), icon: <ShellIcon name="check" />, onSelect: onSelect });
  items.push({
    label: t("chat.delete"),
    icon: <ShellIcon name="trash" />,
    onSelect: onDelete,
    variant: "destructive",
  });

  return (
    <ListRow
      actions={
        <ActionMenu
          align="end"
          cancelLabel={t("cancel")}
          contextMenuPoint={ctx.pointFor(session.id)}
          items={items}
          onContextMenuClose={ctx.close}
          trigger={
            <button
              aria-label={t("chat.rowMenuAria")}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-on-surface-muted transition hover:bg-on-surface/5 hover-capable:opacity-0 hover-capable:group-hover:opacity-100 touch:h-10 touch:w-10 touch:opacity-100"
              onClick={(e) => e.stopPropagation()}
              tabIndex={-1}
              type="button"
            >
              <ShellIcon className="h-4 w-4" name="ellipsis" />
            </button>
          }
        />
      }
      className="group"
      marker={
        selecting ? (
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
              selected ? "border-primary bg-primary text-on-primary" : "border-on-surface/20"
            }`}
          >
            {selected ? <ShellIcon className="h-2.5 w-2.5" name="check" /> : null}
          </span>
        ) : undefined
      }
      meta={<span className="text-caption text-on-surface-muted">{meta}</span>}
      onClick={(e) => {
        // §4:portal fiber 冒泡守卫——ActionMenu portal（sheet/popover）dismiss 的 click 冒泡
        // 到行（DOM target 在 body）会误触发 onOpen 导航，contains 判断只接受行内真实 click。
        if (e.target !== e.currentTarget && !e.currentTarget.contains(e.target as Node)) return;
        if (lp.guardClick()) return;
        // 多选模式：行点击 = 勾选切换；否则导航打开。
        if (selecting) {
          onSelect();
          return;
        }
        onOpen();
      }}
      onContextMenu={(e) => ctx.openAt(session.id, e)}
      {...lp.bind(session.id)}
      selected={selected}
      title={session.displayName}
    />
  );
}
