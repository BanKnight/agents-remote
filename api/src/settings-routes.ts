import { randomUUID } from "node:crypto";
import {
  CLAUDE_MODEL_TIERS,
  EFFORT_LEVELS,
  isAutoCompactWindow,
  type AcpRuntimeConfig,
  type ClaudeModelMapping,
  type ClaudePreset,
  type ClaudeRuntimeConfig,
  type ClaudePresetResponse,
  type CreateClaudePresetRequest,
  type DeleteClaudePresetResponse,
  type GetSettingsResponse,
  type ListAgentProvidersResponse,
  type ListProviderModelsResponse,
  type SettingsState,
  type TestClaudePresetRequest,
  type UpdateAcpRuntimeRequest,
  type UpdateCodexRuntimeRequest,
  type UpdateCodexRuntimeResponse,
  type UpdateAcpRuntimeResponse,
  type UpdateClaudePresetRequest,
  type UpdateClaudeRuntimeRequest,
  type UpdateClaudeRuntimeResponse,
  type UpdateNotificationSettingsRequest,
  type UpdateNotificationSettingsResponse,
} from "@agents-remote/shared";
import { getAgentProviderProfile, listAgentProviderInfo } from "./agent-provider-profiles";
import { jsonError } from "./http-auth";
import { listProviderModels } from "./settings-models";
import {
  SettingsStore,
  DEFAULT_NOTIFICATIONS,
  toMaskedAcpCredentials,
  toMaskedAcpRuntime,
  toMaskedCodexCredentials,
  toMaskedPreset,
} from "./settings-store";

// 所有 /api/settings/* 经 index.ts 的 requireHttpAuth 统一守卫。
// GET 响应里 presets 的 apiKey 全走 toMaskedPreset；原始 key 永不出 api 进程、永不进日志。
// 写操作（POST/PUT/DELETE）只接已认证请求。
export const handleSettingsRoutes = async (
  request: Request,
  url: URL,
  store: SettingsStore,
): Promise<Response | undefined> => {
  if (url.pathname === "/api/settings" && request.method === "GET") {
    const state = await store.read();
    const claude = state.runtimes.claude;
    const response: GetSettingsResponse = {
      settings: {
        runtimes: {
          claude: {
            presets: claude.presets.map(toMaskedPreset),
            activePresetId: claude.activePresetId,
            enable1mContext: claude.enable1mContext,
            effort: claude.effort,
            autoCompactWindow: claude.autoCompactWindow,
          },
          acp: toMaskedAcpRuntime(state.runtimes.acp),
          codex: toMaskedCodexCredentials(state.runtimes.codex ?? {}),
        },
        skills: { sources: state.skills?.sources ?? [] },
        notifications: state.notifications ?? { ...DEFAULT_NOTIFICATIONS },
      },
    };
    return Response.json(response);
  }

  // PUT /api/settings/notifications —— 通知逐类开关（partial，未提键 = 不改）。
  // 偏好存服务端是硬约束：推送在页面被冻结/关闭时发出，notifyInner 必须能读到最新偏好。
  if (url.pathname === "/api/settings/notifications" && request.method === "PUT") {
    const body = await readJson<UpdateNotificationSettingsRequest>(request);
    const updated = await store.update((s) => ({
      ...s,
      notifications: {
        blocked:
          typeof body.blocked === "boolean"
            ? body.blocked
            : (s.notifications?.blocked ?? DEFAULT_NOTIFICATIONS.blocked),
        done:
          typeof body.done === "boolean"
            ? body.done
            : (s.notifications?.done ?? DEFAULT_NOTIFICATIONS.done),
        error:
          typeof body.error === "boolean"
            ? body.error
            : (s.notifications?.error ?? DEFAULT_NOTIFICATIONS.error),
      },
    }));
    const response: UpdateNotificationSettingsResponse = {
      settings: updated.notifications ?? { ...DEFAULT_NOTIFICATIONS },
    };
    return Response.json(response);
  }

  // POST /api/settings/runtimes/claude/presets/test-models —— 用表单内联凭证测试连接（不落盘）。
  // 精确匹配（无 id 段），放在 :id/models 正则之前。新建态无 id；编辑态传 id 用于
  // 回退内联缺失字段（apiKey 留空 = "不改" → 用已保存原 key，原 key 永不出 api 进程）。
  // 已保存的 key 与 baseUrl 成对使用：回退 saved key 时忽略请求里的 baseUrl，
  // 明文 key 只发往它自己保存的地址。
  // preset 恒 anthropic，固定 anthropic 请求头。上游失败走 {ok:false, error}。
  if (
    url.pathname === "/api/settings/runtimes/claude/presets/test-models" &&
    request.method === "POST"
  ) {
    const body = await readJson<TestClaudePresetRequest>(request);
    const inlineApiKey = body.apiKey?.trim();
    const saved = body.id
      ? (await store.read()).runtimes.claude.presets.find((p) => p.id === body.id)
      : undefined;
    const apiKey = inlineApiKey || saved?.apiKey || "";
    const baseUrl =
      !inlineApiKey && saved?.apiKey ? saved.baseUrl : body.baseUrl?.trim() || saved?.baseUrl;
    const creds = {
      apiKey,
      ...(baseUrl ? { baseUrl } : {}),
    };
    const result = await listProviderModels(creds);
    const response: ListProviderModelsResponse = {
      ok: result.ok,
      models: result.ok ? result.models : [],
      ...(result.ok ? {} : { error: result.error }),
    };
    return Response.json(response);
  }

  // POST /api/settings/runtimes/claude/presets/:id/models —— 用该 preset 凭证发现可用模型。
  // 独立正则（带 /models$），与 PUT/DELETE 的单段正则不冲突。上游失败不抛——
  // 走 {ok:false, error} 让前端展示测试结果；仅 preset 不存在返回 404。
  const modelsMatch = url.pathname.match(
    /^\/api\/settings\/runtimes\/claude\/presets\/([^/]+)\/models$/,
  );
  if (modelsMatch && request.method === "POST") {
    const id = decodeURIComponent(modelsMatch[1]);
    const preset = (await store.read()).runtimes.claude.presets.find((p) => p.id === id);
    if (!preset) return jsonError("PRESET_NOT_FOUND", "Preset not found", 404);
    const result = await listProviderModels(preset);
    const response: ListProviderModelsResponse = {
      ok: result.ok,
      models: result.ok ? result.models : [],
      ...(result.ok ? {} : { error: result.error }),
    };
    return Response.json(response);
  }

  if (url.pathname === "/api/settings/runtimes/claude/presets" && request.method === "POST") {
    const body = await readJson<CreateClaudePresetRequest>(request);
    const label = body.label?.trim();
    const apiKey = body.apiKey?.trim();
    const baseUrl = body.baseUrl?.trim();
    if (!label) return jsonError("SETTINGS_INVALID", "Preset label is required", 400);
    if (!apiKey) return jsonError("SETTINGS_INVALID", "Preset API key is required", 400);
    if (!baseUrl) return jsonError("SETTINGS_INVALID", "Preset baseUrl is required", 400);
    const modelMappingResult = coerceModelMapping(body.modelMapping);
    if (typeof modelMappingResult === "string") {
      return jsonError("SETTINGS_INVALID", modelMappingResult, 400);
    }
    const preset: ClaudePreset = {
      id: randomUUID(),
      label,
      apiKey,
      baseUrl,
      modelMapping: modelMappingResult,
    };
    const updated = await store.update((s) => ({
      ...s,
      runtimes: {
        ...s.runtimes,
        claude: { ...s.runtimes.claude, presets: [...s.runtimes.claude.presets, preset] },
      },
    }));
    const created = updated.runtimes.claude.presets.find((p) => p.id === preset.id);
    if (!created) throw new Error("Created preset missing from store");
    const response: ClaudePresetResponse = { preset: toMaskedPreset(created) };
    return Response.json(response, { status: 201 });
  }

  const presetIdMatch = url.pathname.match(/^\/api\/settings\/runtimes\/claude\/presets\/([^/]+)$/);

  if (presetIdMatch && request.method === "PUT") {
    const id = decodeURIComponent(presetIdMatch[1]);
    const body = await readJson<UpdateClaudePresetRequest>(request);
    let missing = false;
    const updated = await store.update((s) => {
      if (!s.runtimes.claude.presets.some((p) => p.id === id)) {
        missing = true;
        return s;
      }
      const presets = s.runtimes.claude.presets.map((p) => {
        if (p.id !== id) return p;
        const next: ClaudePreset = { ...p, modelMapping: { ...p.modelMapping } };
        if (typeof body.label === "string" && body.label.trim()) next.label = body.label.trim();
        // apiKey: undefined/空串 = 不改；非空 = 覆盖（前端编辑时留空保留原 key）。
        if (typeof body.apiKey === "string" && body.apiKey.length > 0) next.apiKey = body.apiKey;
        if (body.baseUrl !== undefined) {
          const trimmed = body.baseUrl.trim();
          if (trimmed) next.baseUrl = trimmed;
          else delete next.baseUrl;
        }
        if (body.modelMapping) {
          for (const tier of CLAUDE_MODEL_TIERS) {
            const value = body.modelMapping[tier];
            // 各 tier 可选更新：非空 string 才覆盖；空串/缺省 = 不改。
            if (typeof value === "string" && value.trim()) {
              next.modelMapping[tier] = value.trim();
            }
          }
        }
        return next;
      });
      return {
        ...s,
        runtimes: { ...s.runtimes, claude: { ...s.runtimes.claude, presets } },
      };
    });
    if (missing) return jsonError("PRESET_NOT_FOUND", "Preset not found", 404);
    const preset = updated.runtimes.claude.presets.find((p) => p.id === id);
    if (!preset) throw new Error("Updated preset missing from store");
    const response: ClaudePresetResponse = { preset: toMaskedPreset(preset) };
    return Response.json(response);
  }

  if (presetIdMatch && request.method === "DELETE") {
    const id = decodeURIComponent(presetIdMatch[1]);
    let existed = false;
    await store.update((s) => {
      const claude = s.runtimes.claude;
      existed = claude.presets.some((p) => p.id === id);
      if (!existed) return s;
      const presets = claude.presets.filter((p) => p.id !== id);
      // 删除被激活的 preset 时清空 activePresetId（spawn 回退父进程 env）。
      const nextClaude =
        claude.activePresetId === id
          ? { ...claude, presets, activePresetId: "" }
          : { ...claude, presets };
      return { ...s, runtimes: { ...s.runtimes, claude: nextClaude } };
    });
    if (!existed) return jsonError("PRESET_NOT_FOUND", "Preset not found", 404);
    const response: DeleteClaudePresetResponse = { deleted: true, id };
    return Response.json(response);
  }

  if (url.pathname === "/api/settings/runtimes/claude" && request.method === "PUT") {
    const body = await readJson<UpdateClaudeRuntimeRequest>(request);
    let updated: SettingsState;
    try {
      // mutator 展开合并保留 s 的其它字段（acp/codex/skills）——applyClaudeRuntimePatch
      // 只返回 claude 片段，直接作为返回值会丢其它段（现存 bug，随本次修复）。
      updated = await store.update((s) => {
        const nextClaude = applyClaudeRuntimePatch(
          s.runtimes.claude,
          body,
          s.runtimes.claude.presets,
        );
        // 展开合并保留 presets（applyClaudeRuntimePatch 只返回 runtime 旋钮片段）。
        return {
          ...s,
          runtimes: { ...s.runtimes, claude: { ...s.runtimes.claude, ...nextClaude } },
        };
      });
    } catch (error) {
      if (error instanceof SettingsValidationError) {
        return jsonError(error.code, error.message, 400);
      }
      throw error;
    }
    // 响应只回四旋钮：updated.runtimes.claude 含 presets（明文 apiKey）——原始 key 永不出
    // api 进程（同 ACP/Codex PUT 的 masked 回应；UpdateClaudeRuntimeResponse 类型本就不含 presets）。
    const { activePresetId, enable1mContext, effort, autoCompactWindow } = updated.runtimes.claude;
    const response: UpdateClaudeRuntimeResponse = {
      runtime: { activePresetId, enable1mContext, effort, autoCompactWindow },
    };
    return Response.json(response);
  }

  // GET /api/agent-providers —— profile 注册表只读投影（settings UI 的 per-provider 驱动源；
  // 新 ACP CLI 注册后 UI 自动跟随）。不暴露 command。
  if (url.pathname === "/api/agent-providers" && request.method === "GET") {
    const response: ListAgentProvidersResponse = { providers: listAgentProviderInfo() };
    return Response.json(response);
  }

  // PUT /api/settings/runtimes/acp —— per-provider 凭据切片。apiKey 空/缺省 = 不改（编辑态
  // 留空保留原 key，同 claude preset PUT）；baseUrl 显式空串 = 删除（回退官方端点），
  // 非空 = 设置；作用域收敛到 body.provider 切片。provider 须为注册表中 transport=acp 的
  // provider（profile 驱动，防把凭据写进不存在/非 ACP 的切片）。响应只回该 provider 的
  // masked 切片（原始 key 永不出 api 进程）。
  if (url.pathname === "/api/settings/runtimes/acp" && request.method === "PUT") {
    const body = await readJson<UpdateAcpRuntimeRequest>(request);
    if (getAgentProviderProfile(body.provider)?.transport !== "acp") {
      return jsonError("SETTINGS_INVALID", `Unknown ACP provider: ${String(body.provider)}`, 400);
    }
    const updated = await store.update((s) => {
      const current = s.runtimes.acp[body.provider] ?? {};
      // apiKey 三态：undefined/空串 = 保留原值（可能无原值 = 未配置）；非空 = 覆盖。
      const apiKey =
        typeof body.apiKey === "string" && body.apiKey.length > 0
          ? { apiKey: body.apiKey }
          : current.apiKey
            ? { apiKey: current.apiKey }
            : {};
      // baseUrl 三态：undefined = 不改；显式空串（trim 后） = 删除；非空 = 设置。
      const baseUrl =
        body.baseUrl === undefined
          ? current.baseUrl
            ? { baseUrl: current.baseUrl }
            : {}
          : body.baseUrl.trim()
            ? { baseUrl: body.baseUrl.trim() }
            : {};
      const merged = { ...apiKey, ...baseUrl };
      const next: AcpRuntimeConfig = { ...s.runtimes.acp };
      // 空切片不落键（未配置 = 键缺省，与 normalize 语义一致）。
      if (merged.apiKey || merged.baseUrl) next[body.provider] = merged;
      else delete next[body.provider];
      return { ...s, runtimes: { ...s.runtimes, acp: next } };
    });
    const response: UpdateAcpRuntimeResponse = {
      provider: body.provider,
      runtime: toMaskedAcpCredentials(updated.runtimes.acp[body.provider] ?? {}),
    };
    return Response.json(response);
  }

  // PUT /api/settings/runtimes/codex —— codex 凭据切片（单套，无 provider 维度）。三态
  // 语义同 acp PUT：apiKey 空/缺省 = 不改（编辑态留空保留原 key）；baseUrl 显式空串 =
  // 删除（回退 codex 自身凭证链）、非空 = 设置；切片全空 = 归 {}（与 normalize 默认一致）。
  // 响应只回 masked 切片（原始 key 永不出 api 进程）。改动对新建 codex 会话生效（每次
  // spawn 前读）。
  if (url.pathname === "/api/settings/runtimes/codex" && request.method === "PUT") {
    const body = await readJson<UpdateCodexRuntimeRequest>(request);
    const updated = await store.update((s) => {
      const current = s.runtimes.codex ?? {};
      // apiKey 三态：undefined/空串 = 保留原值（可能无原值 = 未配置）；非空 = 覆盖。
      const apiKey =
        typeof body.apiKey === "string" && body.apiKey.length > 0
          ? { apiKey: body.apiKey }
          : current.apiKey
            ? { apiKey: current.apiKey }
            : {};
      // baseUrl 三态：undefined = 不改；显式空串（trim 后） = 删除；非空 = 设置。
      // typeof 守卫（security review L1）：非字符串（null/数字）同删除路径，不 500。
      const baseUrl =
        body.baseUrl === undefined
          ? current.baseUrl
            ? { baseUrl: current.baseUrl }
            : {}
          : typeof body.baseUrl === "string" && body.baseUrl.trim()
            ? { baseUrl: body.baseUrl.trim() }
            : {};
      const merged = { ...apiKey, ...baseUrl };
      return {
        ...s,
        runtimes: { ...s.runtimes, codex: merged.apiKey || merged.baseUrl ? merged : {} },
      };
    });
    const response: UpdateCodexRuntimeResponse = {
      runtime: toMaskedCodexCredentials(updated.runtimes.codex ?? {}),
    };
    return Response.json(response);
  }

  return undefined;
};

// 纯函数：把 partial patch 合并进当前 claude runtime config，校验失败抛
// SettingsValidationError（由 route handler 转 400）。返回新 ClaudeRuntimeConfig 片段——
// 调用方 mutator 必须展开合并进完整 state（见 route 层注释）。
// runtime 级只持 activePresetId/effort/enable1mContext/autoCompactWindow（modelMapping 已下沉 preset）。
function applyClaudeRuntimePatch(
  current: ClaudeRuntimeConfig,
  body: UpdateClaudeRuntimeRequest,
  presets: ClaudePreset[],
): ClaudeRuntimeConfig {
  let activePresetId = current.activePresetId;
  let effort = current.effort;
  let enable1mContext = current.enable1mContext;
  let autoCompactWindow = current.autoCompactWindow;

  if (body.activePresetId !== undefined) {
    const trimmed = body.activePresetId.trim();
    if (trimmed) {
      // 激活的预设必须存在（preset 恒 anthropic，无需 protocol 守卫）。
      if (!presets.some((p) => p.id === trimmed)) {
        throw new SettingsValidationError("PRESET_NOT_FOUND", "Preset not found");
      }
    }
    activePresetId = trimmed;
  }

  if (body.effort !== undefined) {
    if (!(EFFORT_LEVELS as readonly string[]).includes(body.effort)) {
      throw new SettingsValidationError("SETTINGS_INVALID", `Invalid effort: ${body.effort}`);
    }
    effort = body.effort;
  }

  if (body.enable1mContext !== undefined) {
    enable1mContext = body.enable1mContext;
  }

  if (body.autoCompactWindow !== undefined) {
    if (!isAutoCompactWindow(body.autoCompactWindow)) {
      throw new SettingsValidationError(
        "SETTINGS_INVALID",
        `Invalid autoCompactWindow: ${String(body.autoCompactWindow)}`,
      );
    }
    autoCompactWindow = body.autoCompactWindow;
  }

  return { activePresetId, enable1mContext, effort, autoCompactWindow };
}

class SettingsValidationError extends Error {
  constructor(
    readonly code: "PRESET_NOT_FOUND" | "SETTINGS_INVALID",
    message: string,
  ) {
    super(message);
    this.name = "SettingsValidationError";
  }
}

const readJson = async <T>(request: Request): Promise<T> => {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
};

// 创建 preset 时校验 + 规整 modelMapping：各 tier 必须是非空 string。返回规整后的
// ClaudeModelMapping，或错误文案（由 route handler 转 400 SETTINGS_INVALID）。
const coerceModelMapping = (mapping: unknown): ClaudeModelMapping | string => {
  if (!mapping || typeof mapping !== "object") return "modelMapping is required";
  const m = mapping as Record<string, unknown>;
  const out = {} as Partial<ClaudeModelMapping>;
  for (const tier of CLAUDE_MODEL_TIERS) {
    const value = m[tier];
    if (typeof value !== "string") return `modelMapping.${tier} must be a non-empty string`;
    const trimmed = value.trim();
    if (!trimmed) return `modelMapping.${tier} must not be empty`;
    out[tier] = trimmed;
  }
  return out as ClaudeModelMapping;
};
