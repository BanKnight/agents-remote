import { useEffect, useRef } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SkillAgent, SkillDisableRequest, SkillUpdateStatus } from "@agents-remote/shared";
import {
  addSkillSource,
  checkSkillUpdates,
  disableProjectSkill,
  disableSkill,
  enableProjectSkill,
  enableSkill,
  installProjectSkill,
  installSkill,
  listInstalledSkills,
  listProjectInstalledSkills,
  listSkillSources,
  previewMarketSkill,
  previewMarketSkillFile,
  previewProjectSkill,
  previewProjectSkillFile,
  previewSkill,
  previewSkillFile,
  removeSkillSource,
  searchSkills,
  uninstallProjectSkill,
  uninstallSkill,
  updateProjectSkill,
  updateSkill,
  waitForSkillTask,
} from "../api/client";

const SKILLS_KEY = ["skills"] as const;
const SKILL_SOURCES_KEY = ["skill-sources"] as const;
const SKILL_UPDATES_KEY = ["skill-updates"] as const;
const SEARCH_MIN_CHARS = 2;
/** skills list/preview 缓存新鲜期：npx skills spawn 11-17s，列表只在装/卸时变（mutation invalidate）。 */
const SKILLS_STALE_MS = 60_000;

/**
 * 项目级 skill queryKey 段（["skills","project",projectName]）：与全局 ["skills"] 隔离。
 * 项目 mutation invalidate 本项目 key，不污染全局；全局 mutation invalidate SKILLS_KEY 伞形
 *（连带 project，但项目目录不变，refetch 拿到相同结果，无副作用）。
 */
const projectSkillsKey = (projectName: string) => ["skills", "project", projectName] as const;

/** skills query/invalidate 前缀：projectName 给定 → 仅本项目；否则全局伞形（覆盖所有全局 skill query）。 */
function skillsScopeKey(projectName?: string) {
  return projectName ? projectSkillsKey(projectName) : SKILLS_KEY;
}

export function useSkillSearch(query: string) {
  return useQuery({
    queryKey: ["skill-search", query] as const,
    queryFn: () => searchSkills(query),
    enabled: query.trim().length >= SEARCH_MIN_CHARS,
    // keepPreviousData（§6.12o review 修复）：逐键换 query key 保持上一份结果不闪骨架
    //（市场搜索走外网更慢，闪烁更明显）。
    placeholderData: keepPreviousData,
  });
}

export function useInstalledSkills(agent: SkillAgent, projectName?: string) {
  return useQuery({
    queryKey: [...skillsScopeKey(projectName), "installed", agent] as const,
    queryFn: () =>
      projectName ? listProjectInstalledSkills(projectName, agent) : listInstalledSkills(agent),
    // 已装列表只在装/卸时变（mutation onSuccess invalidate 对应 scope key）；staleTime 内切 tab
    // 命中缓存秒回，避免每次 refetch 触发 npx skills list（11-17s spawn）。
    staleTime: SKILLS_STALE_MS,
  });
}

/**
 * 市场未装技能的远端只读预览（GitHub raw）。source / skillId 任一为空 → disabled（已装态走
 * {@link useSkillPreview}）。缓存按 source+skillId 键：同一市场条目反复进出详情命中缓存。
 */
export function useMarketSkillPreview(source: string | null, skillId: string | null) {
  return useQuery({
    queryKey: ["skills", "market-preview", source, skillId] as const,
    queryFn: () => previewMarketSkill(source as string, skillId as string),
    enabled: Boolean(source && skillId),
    staleTime: SKILLS_STALE_MS,
    // 远端 GitHub raw 往返慢，失败重试一次即可（默认 3 次会拖长详情出错前的等待）。
    retry: 1,
  });
}

export function useSkillPreview(name: string | null, agent: SkillAgent, projectName?: string) {
  return useQuery({
    queryKey: [...skillsScopeKey(projectName), "preview", agent, name] as const,
    queryFn: () =>
      projectName
        ? previewProjectSkill(projectName, name as string, agent)
        : previewSkill(name as string, agent),
    enabled: Boolean(name),
    // preview 内部读 SKILL.md（项目/全局对应目录）；同 skill 详情切换命中缓存秒回。
    staleTime: SKILLS_STALE_MS,
  });
}

/** 技能文件预览目标（市场远端 / 已装本地，项目 scope 走 projectName）。 */
export type SkillFileTarget =
  | { kind: "market"; source: string; skillDir?: string }
  | { kind: "installed"; name: string; agent: SkillAgent; projectName?: string };

/**
 * 技能单文件正文（详情页「技能文件」清单点开用）。target/path 任一为空 → disabled；
 * 缓存按 target+path 键，同一文件反复开合命中缓存。市场态带 skillDir（raw 拼前缀）与
 * source 一起进键——同仓多技能的同名相对路径（如 `references/x.md`）不串缓存。
 */
export function useSkillFile(target: SkillFileTarget | null, path: string | null) {
  return useQuery({
    queryKey: ["skill-file", target, path] as const,
    queryFn: () => {
      if (!target || !path) throw new Error("skill file target missing");
      if (target.kind === "market")
        return previewMarketSkillFile(target.source, path, target.skillDir);
      return target.projectName
        ? previewProjectSkillFile(target.projectName, target.name, target.agent, path)
        : previewSkillFile(target.name, target.agent, path);
    },
    enabled: Boolean(target && path),
    staleTime: SKILLS_STALE_MS,
    retry: 1,
  });
}

export function useSkillSources() {
  return useQuery({
    queryKey: SKILL_SOURCES_KEY,
    queryFn: () => listSkillSources(),
  });
}

// install/uninstall 后 server 自动遍历活跃 session 发 /reload-skills → CLI reload →
// broadcast skill_catalog_changed → 各 session 的 slash catalog query 经 WS 自动失效
//（无需这里手动 invalidate catalog）。这里只刷新「已装列表」（项目 scope 仅本项目）。
// install 已异步化：POST 秒回 taskId → waitForSkillTask 走 SSE 等终态；onSuccess 在任务真完成时跑。
// projectName 参数统一项目/全局 scope（避免调用方条件选 hook 违反 Rules of Hooks），镜像 mcp hooks
// 的 scope 参数模式。
export function useInstallSkill(projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: Parameters<typeof installSkill>[0]) => {
      const { taskId } = projectName
        ? await installProjectSkill(projectName, vars)
        : await installSkill(vars);
      await waitForSkillTask(taskId, "api.skillInstallFailed");
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: skillsScopeKey(projectName) });
    },
  });
}

export function useUninstallSkill(projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: Parameters<typeof uninstallSkill>[0]) =>
      projectName ? uninstallProjectSkill(projectName, vars) : uninstallSkill(vars),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: skillsScopeKey(projectName) });
    },
  });
}

/**
 * 停用/启用 toggle（v1.4 批6，09b）：服务端 = 目录 rename 进/出停用区，成功后 reload 闭环
 *（slash catalog 自动失效，无需这里手动）。invalidate 对应 scope 伞形 key。
 */
export function useSetSkillDisabled(projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: SkillDisableRequest & { disabled: boolean }) => {
      const req: SkillDisableRequest = { name: vars.name, agent: vars.agent };
      if (projectName) {
        if (vars.disabled) {
          await disableProjectSkill(projectName, req);
        } else {
          await enableProjectSkill(projectName, req);
        }
      } else if (vars.disabled) {
        await disableSkill(req);
      } else {
        await enableSkill(req);
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: skillsScopeKey(projectName) });
    },
  });
}

export function useAddSkillSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: addSkillSource,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SKILL_SOURCES_KEY });
    },
  });
}

export function useRemoveSkillSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => removeSkillSource(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SKILL_SOURCES_KEY });
    },
  });
}

// 第三方技能更新检测：GitHub Trees API 比对锁文件 hash，逐 repo 限速。触发面（2026-11-12
// 详情页自足检测后）：①列表「检查更新」手动按钮；②详情/清单页自动检测（缓存空或 staleTime
// 60s 窗口外时一次，见 useAutoCheckSkillUpdates）。enabled:false + 手动 refetch
// 驱动不变——60s 内的结果共享复用，不会放大 GitHub Trees 打点（60 req/h 限速纪律不变）。
// 仅全局 scope 有检测（项目 update 直接拉取同步，无 checkUpdates 概念）。
export function useCheckSkillUpdates(agent: SkillAgent) {
  return useQuery({
    queryKey: [...SKILL_UPDATES_KEY, agent] as const,
    queryFn: () => checkSkillUpdates(agent),
    enabled: false,
    staleTime: SKILLS_STALE_MS,
  });
}

/**
 * 详情/清单页自足检测（reviewer 收拢：两页各写一份 effect 且已分叉一次——projectName gate
 * 只在一侧）。进页时缓存空或 staleTime 60s 窗口外则自发 refetch 一次；ref 守卫防失败重试
 * 死循环（refetch 失败 → isFetching false + stale → 无标记时 effect 会再次触发）。语义精确说
 * 是「挂载期内首次满足 stale 条件时检测一次」：进页时缓存 fresh 则不触发且不置位，停留超
 * staleTime 后 isStale 翻转、effect 重跑会静默补检一次（每挂载至多一次；限速纪律不变——
 * 全局 queryKey 共享结果，60s 内不重复打 GitHub Trees）。projectName 非空 = 项目段无检测
 * 数据源，永不触发。
 */
export function useAutoCheckSkillUpdates(
  agent: SkillAgent,
  projectName?: string,
  options?: { enabled?: boolean },
) {
  const enabled = options?.enabled ?? true;
  const updates = useCheckSkillUpdates(agent);
  const autoChecked = useRef(false);
  const updatesRefetch = updates.refetch;
  useEffect(() => {
    // enabled=false = 市场态详情（未安装，无更新语义）：不触发 GitHub Trees 检测。
    if (!enabled || projectName || autoChecked.current) return;
    if ((updates.data && !updates.isStale) || updates.isFetching) return;
    autoChecked.current = true;
    void updatesRefetch();
  }, [enabled, projectName, updates.data, updates.isStale, updates.isFetching, updatesRefetch]);
  return updates;
}

// update 服务端走 npx skills update + reloadAliveSessions（/reload-skills → skill_catalog_changed
// 广播，无需这里手动 invalidate catalog）。刷新「已装列表」+ 乐观更新「该 skill 的更新检测结果」。
// update 已异步化：POST 秒回 taskId → waitForSkillTask 走 SSE 等终态；onSuccess 在任务真完成时跑
//（天然消除旧版「更新中→又变更新」体感——乐观 hasUpdate:false 现在在真完成时叠加）。
// projectName 参数统一项目/全局 scope；项目 update 无 SKILL_UPDATES_KEY 乐观更新（项目无检测）。
export function useUpdateSkill(projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: Parameters<typeof updateSkill>[0]) => {
      const { taskId } = projectName
        ? await updateProjectSkill(projectName, vars)
        : await updateSkill(vars);
      await waitForSkillTask(taskId, "api.skillUpdateFailed");
    },
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({ queryKey: skillsScopeKey(projectName) });
      // updates query 是全局 enabled:false（手动 refetch 驱动），invalidateQueries 不会触发它重拉，
      // 旧 hasUpdate:true 残留会导致 UI 仍显「有更新」（用户体感「更新中→又变更新」）。
      // 乐观把该 skill 的 hasUpdate 置 false：update 成功即本地已是最新，UI 立即反映
      //（按钮消失/徽标变「已最新」）；用户可再用「检查更新」复核真实远程状态。
      // 仅全局 scope 有 updates query（项目 update 无检测，不触碰 SKILL_UPDATES_KEY）。
      if (!projectName) {
        qc.setQueriesData<{ updates: SkillUpdateStatus[] }>(
          { queryKey: SKILL_UPDATES_KEY },
          (old) => {
            if (!old?.updates) return old;
            return {
              updates: old.updates.map((u) =>
                u.name === variables.name ? { ...u, hasUpdate: false } : u,
              ),
            };
          },
        );
      }
    },
  });
}
