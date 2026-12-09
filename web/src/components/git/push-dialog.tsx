import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "glisse";
import { useEffect } from "react";

import { getProjectGitAheadBehind, isApiErrorCode, pushProjectGit } from "../../api/client";
import { useT } from "../../i18n";
import { useIsMobile } from "../../lib/use-is-mobile";
import { shellSurfaceClasses } from "../shell/shell-primitives";
import { MobileSheet } from "../shell/mobile-sheet";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import {
  gitAheadBehindQueryKey,
  gitDiffListQueryKey,
  gitProjectQueryPrefix,
} from "./git-diff-viewer";

/** 提交清单骨架：与真实行同构（双行、无箭头、非 `.setrow`）——`.setrow` 的行高按面档
 *  取，套在弹层里会与真实行差一截（design review M3）。 */
function CommitListSkeleton({ count }: { count: number }) {
  return (
    <div aria-hidden="true" className="divide-y divide-sep-row">
      {Array.from({ length: count }, (_, index) => (
        <div className="flex flex-col gap-0.5 py-2" key={index}>
          <span className="skeleton-shimmer h-4 w-4/5 rounded" />
          <span className="skeleton-shimmer h-3 w-2/5 rounded" />
        </div>
      ))}
    </div>
  );
}

/**
 * 推送确认弹层（2026-12-06 用户反馈②）：推送是不可撤销的外发动作，先列清楚要推的 N 个
 * 提交再确认。提交明细复用 `gitAheadBehindQueryKey`（与上游展开同 cache、同轮询上下文），
 * 弹层打开时才请求。mutation 成功后关层并失效 diff 列表（HEAD 上游状态）+ git 前缀
 *（ahead-behind / log / branches）；失败保持打开可重试，错误在层内展示。
 */
export function PushDialog({
  ahead,
  onOpenChange,
  open,
  projectName,
  upstream,
}: {
  /** 待推送提交数（标题与按钮文案；服务端 push 时会再核一次）。 */
  ahead: number;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  projectName: string;
  /** 上游引用（origin/main）；调用方仅在上游存在时渲染本层。 */
  upstream: string;
}) {
  const { t } = useT();
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const commits = useQuery({
    enabled: open,
    queryKey: gitAheadBehindQueryKey(projectName),
    queryFn: () => getProjectGitAheadBehind(projectName),
  });
  const pushMutation = useMutation({
    mutationFn: () => pushProjectGit(projectName),
    onSuccess: () => {
      // diff 列表 key 不在 git 前缀下（workbench-git-left 段），必须单独失效；git 前缀
      // 覆盖 ahead-behind / log / branches（推送后 ahead 归零、上游引用段位变化）。
      void queryClient.invalidateQueries({ queryKey: gitDiffListQueryKey(projectName) });
      void queryClient.invalidateQueries({ queryKey: gitProjectQueryPrefix(projectName) });
      onOpenChange(false);
    },
  });
  // 每次重新打开清掉上一轮失败文案，避免旧错误挂在新一次确认上。
  const resetPush = pushMutation.reset;
  useEffect(() => {
    if (open) resetPush();
  }, [open, resetPush]);

  const rows = commits.data?.aheadCommits ?? [];
  // 远端有本地产不到的提交 = 非快进，push 必被远端拒绝。与其让用户等一次注定失败的网络
  // 往返再看到泛化错误，不如在执行前讲清阻断条件（确认弹层的意义，design review M5）。
  const behind = commits.data?.behind ?? 0;
  const diverged = behind > 0;
  // 明细未知（请求失败）时仍允许确认：服务端 push 会再校验；失败在层内报错。
  // 进行中只靠 loading 防重：再叠 disabled 会命中 glisse `:disabled { opacity:.35 }`，
  // 让主按钮在提交瞬间变成灰块（design review M4——loading 已拦点击）。
  const canPush = !diverged;
  const errorText = pushMutation.isError
    ? isApiErrorCode(pushMutation.error, "PROJECT_GIT_NO_UPSTREAM")
      ? t("git.pushNoUpstream")
      : t("git.pushFailed")
    : null;

  const body = (
    <div className="flex flex-col" data-git-push-dialog="">
      {commits.isPending ? (
        // 骨架与真实行同形（双行只读清单，无行尾箭头、非 .setrow）：数据到达时不跳行高
        //（design review M3）。
        <CommitListSkeleton count={Math.min(ahead, 3)} />
      ) : commits.isLoadingError ? (
        <div className="py-2 text-footnote text-ink-2" role="status">
          {t("git.loadFailed")}
        </div>
      ) : (
        <div className="max-h-64 divide-y divide-sep-row overflow-y-auto">
          {rows.map((commit) => (
            <div className="flex flex-col gap-0.5 py-2" key={commit.hash}>
              <span className="truncate text-body text-on-surface">{commit.message}</span>
              <span className="text-footnote text-ink-2">
                {commit.author} · {commit.relativeTime}
              </span>
            </div>
          ))}
        </div>
      )}
      {diverged ? (
        <div className="mt-1.5 text-footnote text-error" role="alert">
          {t("git.pushDiverged", { n: behind })}
        </div>
      ) : null}
      {errorText ? (
        <div className="mt-1.5 text-footnote text-error" role="alert">
          {errorText}
        </div>
      ) : null}
      <Button
        className="git-push-confirm-btn mt-3 w-full"
        data-git-push-confirm=""
        disabled={!canPush}
        loading={pushMutation.isPending}
        // loading 期间的重复点击由 glisse 内部拦（aria-disabled + preventDefault），
        // disabled 只在分叉阻断时生效。
        onClick={() => pushMutation.mutate()}
        size="lg"
        tint="var(--primary)"
        variant="filled"
      >
        {t("git.pushConfirm", { n: ahead })}
      </Button>
    </div>
  );

  if (isMobile) {
    return (
      <MobileSheet
        aside={
          <button
            className="cursor-pointer text-inherit"
            onClick={() => onOpenChange(false)}
            type="button"
          >
            {t("cancel")}
          </button>
        }
        onOpenChange={onOpenChange}
        open={open}
        title={t("git.pushTitle", { n: ahead, upstream })}
      >
        {body}
      </MobileSheet>
    );
  }
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-sm sm:max-w-sm">
        <div
          className={`rounded-dialog p-5 shadow-2xl shadow-black/40 ${shellSurfaceClasses.workspace}`}
        >
          <DialogTitle className="text-title font-semibold text-on-surface">
            {t("git.pushTitle", { n: ahead, upstream })}
          </DialogTitle>
          {body}
          {/* 桌面补显式取消：推送是不可撤销外发动作，只靠 Esc / scrim 不够直白
              （code review L4；移动端 header aside 已有取消）。 */}
          <Button
            className="mt-2 w-full"
            disabled={pushMutation.isPending}
            onClick={() => onOpenChange(false)}
            size="lg"
          >
            {t("cancel")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
