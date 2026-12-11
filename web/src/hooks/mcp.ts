import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddMcpServerRequest, McpScope, UpdateMcpServerRequest } from "@agents-remote/shared";
import {
  addMcpServer,
  disableMcpServer,
  disableProjectMcpServer,
  enableMcpServer,
  enableProjectMcpServer,
  getMcpMarketDetail,
  listMcpServers,
  removeMcpServer,
  searchMcpMarket,
  updateMcpServer,
} from "../api/client";

const MCP_KEY = ["mcp"] as const;
/** MCP list 缓存新鲜期：claude mcp / 直读配置在增删后由 mutation invalidate；staleTime 内切换秒回。 */
const MCP_STALE_MS = 60_000;

/** MCP 官方市场搜索（17 页）：与 useSkillSearch 同口径（≥2 字符才发查询，60s 新鲜期）。 */
export function useMcpMarketSearch(query: string) {
  return useQuery({
    queryKey: ["mcp-market", query] as const,
    queryFn: () => searchMcpMarket(query),
    enabled: query.trim().length >= 2,
    staleTime: MCP_STALE_MS,
    // keepPreviousData（§6.12o review 修复）：同 useSkillSearch——逐键不闪。
    placeholderData: keepPreviousData,
  });
}

/** 未安装 MCP 市场详情（marketRegistryName 非空才请求）。 */
export function useMcpMarketDetail(registryName?: string) {
  const name = registryName?.trim() ?? "";
  return useQuery({
    queryKey: ["mcp-market-detail", name] as const,
    queryFn: () => getMcpMarketDetail(name),
    enabled: name.length > 0,
    staleTime: MCP_STALE_MS,
  });
}

export function useMcpServers(scope: McpScope, projectName?: string) {
  return useQuery({
    queryKey: [...MCP_KEY, scope, projectName ?? null] as const,
    queryFn: () => listMcpServers(scope, projectName),
    // project scope 缺项目名无查询语义（client 会回落到 user 端点，等于把 user 列表
    // 当项目列表读）——显式关掉，调用方可无条件挂两个 scope 的查询。
    enabled: scope === "user" || Boolean(projectName),
    staleTime: MCP_STALE_MS,
  });
}

// 增删后 invalidate 伞形 key（覆盖该 scope 列表；全局/项目页不同路由，一次只挂一个 scope）。
export function useAddMcpServer(scope: McpScope, projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: AddMcpServerRequest) => addMcpServer(req, scope, projectName),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: MCP_KEY });
    },
  });
}

export function useRemoveMcpServer(scope: McpScope, projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => removeMcpServer(name, scope, projectName),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: MCP_KEY });
    },
  });
}

export function useUpdateMcpServer(scope: McpScope, projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: UpdateMcpServerRequest) => updateMcpServer(req, scope, projectName),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: MCP_KEY });
    },
  });
}

/** 停用/启用 toggle（09b）：服务端 = remove + stash / stash 取回 add。invalidate 伞形。 */
export function useSetMcpDisabled(scope: McpScope, projectName?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { name: string; disabled: boolean }) => {
      if (vars.disabled) {
        if (projectName) {
          await disableProjectMcpServer(projectName, { name: vars.name });
        } else {
          await disableMcpServer({ name: vars.name });
        }
      } else if (projectName) {
        await enableProjectMcpServer(projectName, { name: vars.name });
      } else {
        await enableMcpServer({ name: vars.name });
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: MCP_KEY });
    },
  });
}
