import { useAtom } from "jotai";
import { useCallback } from "react";
import { workbenchGitViewedBranchAtom } from "../../routes/workbench-model";

/**
 * Git「查看分支」上下文（projectKey 维度）。返回空串 = 跟随实际检出的 HEAD。
 * 只写 atom；不触达工作区，也不发起任何 checkout。
 */
export function useViewedGitBranch(projectKey: string) {
  const [map, setMap] = useAtom(workbenchGitViewedBranchAtom);
  const setViewedBranch = useCallback(
    (branch: string) => {
      setMap((prev) => {
        const next = { ...prev };
        if (branch) next[projectKey] = branch;
        else delete next[projectKey];
        return next;
      });
    },
    [projectKey, setMap],
  );
  return [map[projectKey] ?? "", setViewedBranch] as const;
}
