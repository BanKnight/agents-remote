import { homedir } from "node:os";
import { join } from "node:path";
import type {
  CloseAgentSessionResponse,
  CloseTerminalSessionResponse,
  CreateAgentSessionRequest,
  CreateAgentSessionResponse,
  CreateTerminalSessionRequest,
  CreateTerminalSessionResponse,
  DeleteAgentHistoryResponse,
  EffortLevel,
  ListAgentSessionsResponse,
  ListTerminalSessionsResponse,
  AgentSessionDetailResponse,
  TerminalSessionDetailResponse,
  RenameSessionRequest,
  RenameAgentSessionResponse,
  RenameTerminalSessionResponse,
  UpdateAutoRetryRequest,
  UpdateAutoRetryResponse,
  SwitchAgentSessionModeRequest,
  SwitchAgentSessionModeResponse,
  SetSessionSettledRequest,
  SetAgentSessionSettledResponse,
  SetTerminalSessionSettledResponse,
} from "@agents-remote/shared";
import { resolveModeSwitch } from "@agents-remote/shared";
import { isSupportedPermissionMode } from "./agent-provider-profiles";
import type { AgentTuiController } from "./agent-tui";
import type { ClaudeRuntime } from "./claude-runtime";
import type { ClaudeStreamController } from "./claude-stream";
import type { PiAgentRuntime } from "./pi-agent-runtime";
import type { PiAgentStreamController } from "./pi-agent-stream";
import { CheckpointError, CheckpointService } from "./checkpoint-service";
import type { TurnCheckpointer } from "./turn-checkpointer";
import type { RollbackCheckpointRequest, RollbackCheckpointResponse } from "@agents-remote/shared";
import {
  deleteAgentHistoryEntry,
  getLastAssistantMessage,
  listAgentHistory,
  paginateAgentHistory,
  parseHistoryFilter,
  projectToSlug,
} from "./agent-history";
import { deleteCodexHistoryEntry, listCodexHistory } from "./codex-history";
import { listOmpHistory } from "./omp-history";
import { deletePiHistoryEntry, listPiHistory } from "./pi-agent-history";
import { ProjectPathError, resolveProjectPath } from "./project-paths";
import { jsonError } from "./http-auth";
import { SessionRegistry, SessionRegistryError } from "./session-registry";
import { getAgentProviderProfile, parseClaudePermissionModes } from "./agent-provider-profiles";
import { normalizeAutoRetryConfig } from "./agent-auto-retry";
import { activePresetView, buildAvailableAliases, type SettingsStore } from "./settings-store";
import type { StateStore } from "./state-store";

type SessionResource = "agent-sessions" | "terminal-sessions";

// Turn checkpoint（T3 学习点③）：路由匹配与依赖包类型（8 段路径 `.../checkpoints/:ordinal/diff|rollback`
// 与 6 段列表路由共用同一 dispatch 入口）。
export type SessionCheckpointRouteMatch = {
  verb: "list" | "diff" | "rollback";
  ordinal: number;
};

// Turn checkpoint（T3 学习点③）：路由层依赖包（CheckpointService 裁决 + 对话回滚执行器）。
export type SessionCheckpointsDeps = {
  checkpoints: CheckpointService;
  claudeRuntime: ClaudeRuntime;
  claudeStream: ClaudeStreamController;
  /** pi 对话回滚执行器（fork）+ 关 socket（epoch 失配 → 全量重放截断后的历史）。 */
  piRuntime?: PiAgentRuntime;
  piStream?: PiAgentStreamController;
  /** in-flight turn 判据（registry metadata 落盘有延迟，status 可能滞后于真实 turn）。 */
  turnCheckpointer?: TurnCheckpointer;
};

export const handleSessionRoutes = async (
  request: Request,
  url: URL,
  projectsRoot: string,
  registry: SessionRegistry,
  settingsStore?: SettingsStore,
  agentTui?: AgentTuiController,
  stateStore?: StateStore,
  /** Turn checkpoint（T3 学习点③）：未注入 = 整组 404（消费面对齐 auto-retry 控制端点先例）。 */
  checkpoints?: SessionCheckpointsDeps,
) => {
  const historyMatch = matchAgentHistoryRoute(url.pathname);
  if (historyMatch && request.method === "DELETE" && historyMatch.sessionId) {
    const project = await resolveProjectPath(projectsRoot, historyMatch.projectName);
    return handleDeleteAgentHistory(
      project,
      registry,
      historyMatch.sessionId,
      url.searchParams.get("provider"),
    );
  }
  if (historyMatch && request.method === "GET") {
    try {
      const filter = parseHistoryFilter(url.searchParams.get("filter"));
      const project = await resolveProjectPath(projectsRoot, historyMatch.projectName);
      // 四路历史（claude JSONL + omp JSONL + codex rollout + pi session）合流，按
      // lastActivityAt 统一降序——前端历史 tab 是单一列表，provider 只影响 resume 分流
      //（不分组、不分区）。
      const [claudeActiveMap, acpActiveMap, codexActiveMap, piActiveMap] = await Promise.all([
        registry.getActiveClaudeSessionMap(project.name),
        registry.getActiveAcpSessionMap(project.name),
        registry.getActiveCodexThreadMap(project.name),
        registry.getActivePiSessionMap(project.name),
      ]);
      const [claudeEntries, ompEntries, codexEntries, piEntries] = await Promise.all([
        listAgentHistory(project.path, claudeActiveMap, "all"),
        listOmpHistory(project.path, acpActiveMap, "all"),
        listCodexHistory(project.path, codexActiveMap),
        listPiHistory(project.path, piActiveMap),
      ]);
      const entries = [...claudeEntries, ...ompEntries, ...codexEntries, ...piEntries];
      const response = paginateAgentHistory(entries, {
        filter,
        search: url.searchParams.get("search") ?? "",
        cursor: url.searchParams.get("cursor") ?? "",
      });
      return Response.json(response);
    } catch (error) {
      if (error instanceof ProjectPathError) {
        return projectPathErrorResponse(error);
      }
      throw error;
    }
  }

  const match = matchSessionRoute(url.pathname);

  if (!match) {
    return undefined;
  }

  try {
    const project = await resolveProjectPath(projectsRoot, match.projectName);

    if (match.resource === "agent-sessions") {
      return handleAgentSessionRoute(
        request,
        registry,
        project,
        match.sessionId,
        settingsStore,
        agentTui,
        stateStore,
        checkpoints,
        match.checkpoint,
      );
    }

    return handleTerminalSessionRoute(request, registry, project, match.sessionId, stateStore);
  } catch (error) {
    if (error instanceof ProjectPathError) {
      return projectPathErrorResponse(error);
    }

    throw error;
  }
};

const handleAgentSessionRoute = async (
  request: Request,
  registry: SessionRegistry,
  project: { name: string; path: string },
  sessionId: string | undefined,
  settingsStore?: SettingsStore,
  agentTui?: AgentTuiController,
  stateStore?: StateStore,
  checkpoints?: SessionCheckpointsDeps,
  checkpoint?: SessionCheckpointRouteMatch,
) => {
  // Turn checkpoint（T3 学习点③）：checkpoints 依赖未装配 = 整组 fall-through 404，
  //（消费面对齐 auto-retry 控制端点的白名单语义）。
  if (checkpoint) {
    if (!checkpoints) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }
    return handleCheckpointRoute(request, registry, project, sessionId, checkpoint, checkpoints);
  }

  if (!sessionId && request.method === "GET") {
    const sessions = await registry.listAgentSessions(project.name);
    await Promise.all(
      sessions.map(async (s) => {
        if (s.claudeSessionId) {
          s.lastAssistantMessage =
            (await getLastAssistantMessage(project.path, s.claudeSessionId)) ?? undefined;
        }
      }),
    );
    const response: ListAgentSessionsResponse = { sessions };
    return Response.json(response);
  }

  if (!sessionId && request.method === "POST") {
    const body = await readJson<CreateAgentSessionRequest>(request);

    // 白名单由 profile 注册表驱动（不再手写 provider union）——加一个 provider = 注册表加
    // 一条 profile，此处零改动。
    if (!body.provider || !getAgentProviderProfile(body.provider)) {
      return jsonError("SESSION_PROVIDER_UNAVAILABLE", "Agent provider is required", 400);
    }

    // codexThreadId 形状校验（security review P2-3）：外部输入直通 metadata 与
    // thread/resume params，非 UUID 形状一律拒绝（codex thread id 是 UUID——fixtures
    // 实证 v7，不锁版本位）。
    if (
      body.codexThreadId !== undefined &&
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
        body.codexThreadId,
      )
    ) {
      return jsonError("SESSION_PROVIDER_UNAVAILABLE", "Invalid codexThreadId", 400);
    }

    // claudeSessionId 形状校验（security review P3-6，与 codexThreadId 同款）：外部
    // 输入直通 metadata 与 claudeJsonlPath 路径构造，非 UUID 形状一律拒绝。
    if (
      body.claudeSessionId !== undefined &&
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
        body.claudeSessionId,
      )
    ) {
      return jsonError("SESSION_PROVIDER_UNAVAILABLE", "Invalid claudeSessionId", 400);
    }

    // piSessionId 形状校验（与 codexThreadId/claudeSessionId 同款）：pi session id 是
    // randomUUID 全量 UUID，外部输入直通 `--session-id` / metadata，非 UUID 一律拒绝。
    if (
      body.piSessionId !== undefined &&
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
        body.piSessionId,
      )
    ) {
      return jsonError("SESSION_PROVIDER_UNAVAILABLE", "Invalid piSessionId", 400);
    }

    // pi model 形状校验（security review P2-3）：pi profile 无静态 availableModels
    // （模型来自运行时 get_available_models），该值直通 `--model` argv——收敛字符集并
    // 拒绝以 `-` 开头（防被解析成选项）。
    if (
      body.provider === "pi" &&
      body.model !== undefined &&
      !/^[A-Za-z0-9][A-Za-z0-9._:@/+_-]{0,159}$/.test(body.model)
    ) {
      return jsonError("SESSION_PROVIDER_UNAVAILABLE", `Unsupported model: ${body.model}`, 400);
    }

    const profile = getAgentProviderProfile(body.provider);

    // claude: settings 是 model/effort 权威来源。model 默认 tier alias "sonnet"（不读
    // modelMapping.default——避免 default tier 配成具体 ID 时绕过 1M 开关 + 改变 tier 语义），
    // spawn 瞬间由 ClaudeRuntime.resolveSpawnModel 把 tier 解析成具体 ID。effort 默认全局档。
    // 非 claude 或无 settingsStore（E2E/旧调用）：保留 profile.availableModels 默认 + 校验。
    let model: string | undefined;
    let effort: EffortLevel | undefined;
    if (body.provider === "claude" && settingsStore) {
      const claudeSettings = await settingsStore.read();
      model = body.model ?? "sonnet";
      effort = claudeSettings.runtimes.claude.effort;
    } else {
      model = body.model ?? profile?.availableModels?.[0];
      if (model && profile?.availableModels && !profile.availableModels.includes(model)) {
        return jsonError("SESSION_PROVIDER_UNAVAILABLE", `Unsupported model: ${model}`, 400);
      }
    }

    // pi 无 permission-mode 概念（审批走扩展 UI）：不落 mode 字段，也跳过白名单校验。
    let permissionMode = body.provider === "pi" ? undefined : (body.permissionMode ?? "auto");
    // 白名单 provider 无关统一走单源函数（isSupportedPermissionMode 内部按 provider
    // 分流：codex=CODEX_PERMISSION_MODES、claude=profile 词表、acp 放行）——security
    // review 相邻观察：原仅 claude 分支校验，codex 传任意串直落 metadata 无闸。
    if (permissionMode !== undefined && !isSupportedPermissionMode(body.provider, permissionMode)) {
      return jsonError(
        "SESSION_PROVIDER_UNAVAILABLE",
        `Unsupported permission mode: ${permissionMode}`,
        400,
      );
    }

    try {
      const response: CreateAgentSessionResponse = {
        session: await registry.createAgentSession({
          project,
          provider: body.provider,
          displayName: normalizeDisplayName(body.displayName),
          claudeSessionId: body.claudeSessionId,
          acpSessionId: body.acpSessionId,
          codexThreadId: body.codexThreadId,
          piSessionId: body.piSessionId,
          model,
          permissionMode,
          effort,
        }),
      };
      return Response.json(response);
    } catch (error) {
      if (error instanceof SessionRegistryError) {
        return jsonError(
          error.code,
          error.message,
          error.code === "SESSION_PROVIDER_UNAVAILABLE" ? 400 : 500,
        );
      }

      throw error;
    }
  }

  if (sessionId && request.method === "GET") {
    const session = await registry.getAgentSession(project.name, sessionId);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }

    const profile = getAgentProviderProfile(session.provider);
    const permissionModes =
      session.provider === "claude" ? await parseClaudePermissionModes() : undefined;
    // claude: 菜单发 model alias（opus/sonnet/haiku + opusplan + 对应 [1m] 变体），
    // switchModel 透传 alias。env 注裸 ID（ANTHROPIC_DEFAULT_*_MODEL 不带 [1m]），
    // CLI 经 alias [1m] 后缀在 env 裸 ID 上拼 [1m]。availableModelResolved 仅作菜单
    //「alias + 对应 ID」配对展示；opusplan/opusplan[1m] 不进映射（CLI 自选 opus/sonnet）。
    // 非 claude 或无 settingsStore：保留 profile.availableModels 默认。
    const claudeRuntime = settingsStore ? (await settingsStore.read()).runtimes.claude : undefined;
    const presetView = claudeRuntime
      ? activePresetView(claudeRuntime, claudeRuntime.presets)
      : undefined;
    const aliasView =
      session.provider === "claude" && presetView ? buildAvailableAliases(presetView) : undefined;
    const availableModels = aliasView
      ? [...aliasView.aliases, "opusplan", ...(presetView?.enable1mContext ? ["opusplan[1m]"] : [])]
      : profile?.availableModels;
    const availableModelResolved = aliasView?.resolved;

    const response: AgentSessionDetailResponse = {
      session,
      availableModels,
      availableModelResolved,
      availablePermissionModes: permissionModes,
    };
    return Response.json(response);
  }

  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/close")) {
    const session = await registry.closeAgentSession(project.name, sessionId);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }

    const response: CloseAgentSessionResponse = { session };
    return Response.json(response);
  }

  // RESTful DELETE 对等（web 走 POST /close；此处供第三方/探针直调——此前穿透到
  // 「DELETE /api/projects/<名> = 删项目」兜底，encodedName 含 / 必 500）。
  if (sessionId && request.method === "DELETE") {
    const session = await registry.closeAgentSession(project.name, sessionId);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }

    const response: CloseAgentSessionResponse = { session };
    return Response.json(response);
  }

  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/rename")) {
    const body = await readJson<RenameSessionRequest>(request);
    const displayName = normalizeDisplayName(body.displayName);

    if (!displayName) {
      return jsonError("SESSION_METADATA_ERROR", "Display name must not be empty", 400);
    }

    const session = await registry.renameAgentSession(project.name, sessionId, displayName);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }

    const response: RenameAgentSessionResponse = { session };
    return Response.json(response);
  }

  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/auto-retry")) {
    // normalizeAutoRetryConfig 兜底非预期 body 形状（clamp 出格值/补默认），不 400。
    const body = await readJson<UpdateAutoRetryRequest>(request);
    const config = normalizeAutoRetryConfig(body.config);

    const session = await registry.setAgentAutoRetryConfig(project.name, sessionId, config);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }

    const response: UpdateAutoRetryResponse = { session };
    return Response.json(response);
  }

  // settle / 恢复关注（注意力生命周期，docs/design/session-attention.md）：正交于 status，
  // 只改 metadata.settledAt；幂等。settle=true 时同时取消置顶（服务端单一位置裁决）。
  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/settle")) {
    const body = await readJson<SetSessionSettledRequest>(request);

    if (!body || typeof body.settled !== "boolean") {
      return jsonError("SESSION_METADATA_ERROR", "settled must be a boolean", 400);
    }

    const session = await registry.settleAgentSession(project.name, sessionId, body.settled);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }

    await dropPinOnSettle(stateStore, sessionId, body.settled);
    const response: SetAgentSessionSettledResponse = { session };
    return Response.json(response);
  }

  // 双模式切换（2026-10-15 claude；批次 C 起 codex 同语义）：chat ↔ terminal（headless
  // stream-json / app-server ↔ tmux 交互式 CLI）。守卫走 shared resolveModeSwitch 单一源
  //（与 web 菜单同一份判定）：能力未声明 → 404（对消费面隐藏）；会话缺原生 resume id
  // → 400（chat 面板准入判据同源——存量 tmux 形态本就恒在 terminal，切换无意义）；
  // working/blocked → 409（严格 idle-only，绝不丢 turn）；同 mode 幂等直返。
  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/mode")) {
    if (!agentTui) {
      return undefined;
    }
    const body = await readJson<SwitchAgentSessionModeRequest>(request);
    if (body.mode !== "chat" && body.mode !== "terminal") {
      return jsonError("SESSION_METADATA_ERROR", `Invalid mode: ${String(body.mode)}`, 400);
    }

    const metadata = await registry.getAgentMetadata(project.name, sessionId);
    const profile = metadata ? getAgentProviderProfile(metadata.provider) : undefined;
    if (!metadata || !profile) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }
    const verdict = resolveModeSwitch(profile.capabilities, metadata);
    if (!verdict.supported) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }
    if (verdict.blockedReason === "missingResumeId") {
      // resumeId 随 verdict 下发（缺哪个 id 只有判定单源知道），文案给人类短语（review P2-2）。
      const humanId =
        verdict.resumeId === "claudeSessionId"
          ? "pinned claude session id"
          : verdict.resumeId === "codexThreadId"
            ? "codex thread id"
            : verdict.resumeId === "piSessionId"
              ? "pinned pi session id"
              : "ACP session id";
      return jsonError("SESSION_NOT_CONFIGURED", `Session has no ${humanId}`, 400);
    }
    if (verdict.blockedReason === "busy") {
      return jsonError(
        "SESSION_STATE_CONFLICT",
        "Mode switch requires an idle session (working/blocked)",
        409,
      );
    }

    // 同 mode 幂等：直返当前形态，不起停进程（编排器内亦有同判，此处省一次无谓 spawn）。
    if ((metadata.mode ?? "chat") !== body.mode) {
      await agentTui.switchMode(metadata, body.mode);
    }

    const session = await registry.getAgentSession(project.name, sessionId);
    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
    }
    const response: SwitchAgentSessionModeResponse = { session };
    return Response.json(response);
  }

  return undefined;
};

// ── Turn checkpoint 路由（T3 学习点③）─────────────────────────────────
// GET  .../agent-sessions/:id/checkpoints                        → SessionCheckpointListResponse
// GET  .../agent-sessions/:id/checkpoints/:ordinal/diff          → SessionCheckpointDiffResponse
// POST .../agent-sessions/:id/checkpoints/:ordinal/rollback      → RollbackCheckpointResponse
const handleCheckpointRoute = async (
  request: Request,
  registry: SessionRegistry,
  project: { name: string; path: string },
  sessionId: string | undefined,
  route: SessionCheckpointRouteMatch,
  deps: SessionCheckpointsDeps,
): Promise<Response> => {
  if (!sessionId) {
    return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
  }
  const metadata = await registry.getAgentMetadata(project.name, sessionId);
  if (!metadata) {
    return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
  }
  // 一律用路由层 Project-safe resolver 复检过的 `project.path`，不用持久化的
  // `metadata.projectPath`（项目被移动/替换后两者可能漂移，而下游是 restore/clean 级
  // 破坏性操作）。
  const projectPath = project.path;

  // 路径解析不看 method：三个 verb 各自钉死方法，否则 POST 到列表路径会当查询执行。
  if (route.verb === "list") {
    if (request.method !== "GET") {
      return jsonError("SESSION_METADATA_ERROR", "checkpoints requires GET", 405);
    }
    return Response.json(await deps.checkpoints.listCheckpoints(projectPath, sessionId));
  }

  if (route.verb === "diff") {
    if (request.method !== "GET") {
      return jsonError("SESSION_METADATA_ERROR", "checkpoint diff requires GET", 405);
    }
    try {
      return Response.json(await deps.checkpoints.turnDiff(projectPath, sessionId, route.ordinal));
    } catch (error) {
      return checkpointErrorResponse(error);
    }
  }

  if (request.method !== "POST") {
    return jsonError("SESSION_METADATA_ERROR", "rollback requires POST", 405);
  }
  const body = await readJson<RollbackCheckpointRequest>(request);
  if (!body.restoreFiles && !body.restoreConversation) {
    return jsonError(
      "SESSION_METADATA_ERROR",
      "rollback requires restoreFiles or restoreConversation",
      400,
    );
  }
  // busy 闸：working/blocked 绝不回滚（turn 在飞、CLI 上下文在变、文件正被 agent 触碰）。
  // in-flight 作为第二判据：metadata 落盘滞后，刚起 turn 的会话 status 可能还是 idle。
  if (
    metadata.status === "working" ||
    metadata.status === "blocked" ||
    deps.turnCheckpointer?.hasInFlight(metadata.runtimeKey) === true
  ) {
    return jsonError(
      "CHECKPOINT_BUSY",
      "Session is working; rollback requires an idle session",
      409,
    );
  }
  // 目标裁决 + 乐观并发：请求方的 `expectedCommit` 是它读到的**本轮 endpoint**（列表
  // summary 的 commit），不是恢复目标（baseline 是服务端裁决出来的另一棵树）——比对
  // endpoint 才能发现 prune/外改；拿它跟 baseline 比会恒冲突。
  const endpoint = await deps.checkpoints.resolveTurnEndpoint(
    projectPath,
    sessionId,
    route.ordinal,
  );
  if (!endpoint) {
    return jsonError("CHECKPOINT_NOT_FOUND", "No snapshot to restore for this turn", 404);
  }
  if (body.expectedCommit !== endpoint) {
    return jsonError("CHECKPOINT_CONFLICT", "Checkpoint changed since it was read", 409);
  }
  const target = await deps.checkpoints.resolveRollbackTarget(
    projectPath,
    sessionId,
    route.ordinal,
  );
  if (!target) {
    return jsonError("CHECKPOINT_NOT_FOUND", "No snapshot to restore for this turn", 404);
  }

  const warnings: string[] = [];
  let backupRef: string | undefined;

  // 能力前置闸：必须在任何不可逆动作之前（文件恢复后才发现对话不可用 = 已改工作区
  // 却报 400，客户端以为整体失败）。claude / pi 的 chat 形态（terminal 无上行锚 uuid）；
  // pi 的锚 = 本轮 user message entryId（fork "before" 语义，见 checkpoint-rollback.md
  // §8.1/§8.2），claude 的锚 = 上一轮 endUuid。锚解析与形态判定同一语义层，必须一起
  // 挡在文件恢复之前。
  let conversationAnchor: string | null = null;
  let forkedEntryId: string | null = null;
  if (body.restoreConversation) {
    if (metadata.mode === "terminal") {
      return jsonError(
        "CONVERSATION_ROLLBACK_UNAVAILABLE",
        "Conversation rollback requires a chat session",
        400,
      );
    }
    if (metadata.provider === "claude") {
      if (!metadata.claudeSessionId) {
        return jsonError(
          "CONVERSATION_ROLLBACK_UNAVAILABLE",
          "Conversation rollback requires a claude chat session",
          400,
        );
      }
      conversationAnchor = await deps.checkpoints.resolveConversationAnchor(
        projectPath,
        sessionId,
        route.ordinal,
      );
      if (route.ordinal > 1 && conversationAnchor === null) {
        return jsonError(
          "CONVERSATION_ROLLBACK_UNAVAILABLE",
          "Previous turn has no conversation anchor",
          400,
        );
      }
    } else if (metadata.provider === "pi") {
      if (!metadata.piSessionId || !deps.piRuntime || !deps.piStream) {
        return jsonError(
          "CONVERSATION_ROLLBACK_UNAVAILABLE",
          "Conversation rollback requires a pi chat session",
          400,
        );
      }
      forkedEntryId = await deps.checkpoints.resolveForkAnchor(
        projectPath,
        sessionId,
        route.ordinal,
      );
      if (forkedEntryId === null) {
        return jsonError(
          "CONVERSATION_ROLLBACK_UNAVAILABLE",
          "This turn has no conversation anchor",
          400,
        );
      }
    } else {
      return jsonError(
        "CONVERSATION_ROLLBACK_UNAVAILABLE",
        "Conversation rollback is not supported for this provider",
        400,
      );
    }
  }

  // 1. 文件恢复（先文件——对话 fork 失败时文件已就位、可对对话单独重试）。
  if (body.restoreFiles) {
    try {
      const result = await deps.checkpoints.restoreTo(
        projectPath,
        sessionId,
        target.ordinal,
        target.phase,
        new Date().toISOString(),
      );
      backupRef = result.backupRef;
    } catch (error) {
      return checkpointErrorResponse(error);
    }
  }

  // 2. 对话回滚（能力与锚已在前置闸校验；局部 const 承接收窄，跨 if 块 TS 不再 narrow）。
  if (body.restoreConversation && metadata.provider === "claude" && metadata.claudeSessionId) {
    try {
      await deps.claudeRuntime.rollbackConversation(
        metadata.runtimeKey,
        projectPath,
        project.name,
        sessionId,
        metadata.claudeSessionId,
        conversationAnchor,
        metadata.modelAlias ?? metadata.model,
        metadata.permissionMode,
        metadata.effort,
      );
    } catch (error) {
      // 文件已就位：对话失败以 warning 显式报告，不整体报错（文件恢复是独立有效成果）。
      warnings.push("conversation_rollback_failed");
      console.error("[checkpoint] conversation rollback failed", error);
    }
    // 关 WS → 各端自动重连：新 relay 以截断后的 JSONL 重放（switchEffort 先例）。
    deps.claudeStream.closeSessionSockets(metadata.runtimeKey);
  }

  if (body.restoreConversation && metadata.provider === "pi" && forkedEntryId) {
    const piRuntime = deps.piRuntime;
    const piStream = deps.piStream;
    // 前置闸（614 行）已保证两者非空；此守卫只为 TS 收窄（forkedEntryId 非空蕴含闸已过）。
    if (piRuntime && piStream) {
      try {
        // 懒启动语义：pi 进程不在跑（空闲回收/API 重启后）先按原 session 拉起再 fork。
        await piRuntime.ensureRunning({
          sessionId,
          projectName: project.name,
          runtimeKey: metadata.runtimeKey,
          projectPath,
          piSessionId: metadata.piSessionId,
          piSessionFile: metadata.piSessionFile,
          model: metadata.modelAlias ?? metadata.model,
          thinkingLevel: metadata.effort,
        });
        await piRuntime.forkConversation(metadata.runtimeKey, forkedEntryId);
      } catch (error) {
        warnings.push("conversation_rollback_failed");
        console.error("[checkpoint] pi conversation fork failed", error);
      }
      // 关 socket → 各端重连：epoch 失配 → relay 全量重放截断后的历史。
      piStream.closeSessionSockets(metadata.runtimeKey);
    }
  }

  // 3. 同项目其它 working 会话警示（共享工作区，恢复会波及其未提交成果；不阻断——
  //    用户已在确认框看到警示并强确认）。
  const sessions = await registry.listAgentSessions(project.name);
  for (const s of sessions) {
    if (s.id !== sessionId && (s.status === "working" || s.status === "blocked")) {
      warnings.push(`busy_session:${s.id}`);
    }
  }

  const session = await registry.getAgentSession(project.name, sessionId);
  if (!session) {
    return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
  }
  const response: RollbackCheckpointResponse = {
    session,
    ...(backupRef ? { backupRef } : {}),
    warnings,
  };
  return Response.json(response);
};

// 对外文案白名单：git stderr / 服务器绝对路径只落服务端日志，不回显（project-boundary）。
const CHECKPOINT_ERROR_MESSAGES: Record<string, string> = {
  CHECKPOINT_NOT_FOUND: "No snapshot to restore for this turn",
  CHECKPOINT_NOT_GIT: "Project is not a git worktree",
  CHECKPOINT_CAPTURE_TIMEOUT: "Snapshot capture timed out",
  CHECKPOINT_RESTORE_FAILED: "Restore failed; a backup was kept",
};

const checkpointErrorResponse = (error: unknown): Response => {
  if (error instanceof CheckpointError) {
    const status = error.code === "CHECKPOINT_NOT_FOUND" ? 404 : 500;
    console.error(`[checkpoint] ${error.code}: ${error.message}`);
    return jsonError(
      error.code,
      CHECKPOINT_ERROR_MESSAGES[error.code] ?? "Checkpoint operation failed",
      status,
    );
  }
  throw error;
};

const handleTerminalSessionRoute = async (
  request: Request,
  registry: SessionRegistry,
  project: { name: string; path: string },
  sessionId: string | undefined,
  stateStore?: StateStore,
) => {
  if (!sessionId && request.method === "GET") {
    const response: ListTerminalSessionsResponse = {
      sessions: await registry.listTerminalSessions(project.name),
    };
    return Response.json(response);
  }

  if (!sessionId && request.method === "POST") {
    const body = await readJson<CreateTerminalSessionRequest>(request);
    const response: CreateTerminalSessionResponse = {
      session: await registry.createTerminalSession({
        project,
        displayName: normalizeDisplayName(body.displayName),
      }),
    };
    return Response.json(response);
  }

  if (sessionId && request.method === "GET") {
    const session = await registry.getTerminalSession(project.name, sessionId);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Terminal session not found", 404);
    }

    const response: TerminalSessionDetailResponse = { session };
    return Response.json(response);
  }

  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/close")) {
    const session = await registry.closeTerminalSession(project.name, sessionId);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Terminal session not found", 404);
    }

    const response: CloseTerminalSessionResponse = { session };
    return Response.json(response);
  }

  // RESTful DELETE 对等（同 agent 侧；此前穿透删项目兜底必 500）。
  if (sessionId && request.method === "DELETE") {
    const session = await registry.closeTerminalSession(project.name, sessionId);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Terminal session not found", 404);
    }

    const response: CloseTerminalSessionResponse = { session };
    return Response.json(response);
  }

  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/rename")) {
    const body = await readJson<RenameSessionRequest>(request);
    const displayName = normalizeDisplayName(body.displayName);

    if (!displayName) {
      return jsonError("SESSION_METADATA_ERROR", "Display name must not be empty", 400);
    }

    const session = await registry.renameTerminalSession(project.name, sessionId, displayName);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Terminal session not found", 404);
    }

    const response: RenameTerminalSessionResponse = { session };
    return Response.json(response);
  }

  // settle / 恢复关注（与 agent 侧同语义；终端会话的「事办完了」同样成立）。
  if (sessionId && request.method === "POST" && requestUrlEndsWith(request, "/settle")) {
    const body = await readJson<SetSessionSettledRequest>(request);

    if (!body || typeof body.settled !== "boolean") {
      return jsonError("SESSION_METADATA_ERROR", "settled must be a boolean", 400);
    }

    const session = await registry.settleTerminalSession(project.name, sessionId, body.settled);

    if (!session) {
      return jsonError("SESSION_NOT_FOUND", "Terminal session not found", 404);
    }

    await dropPinOnSettle(stateStore, sessionId, body.settled);
    const response: SetTerminalSessionSettledResponse = { session };
    return Response.json(response);
  }

  return undefined;
};

const matchAgentHistoryRoute = (pathname: string) => {
  const segments = pathname.split("/").filter(Boolean);
  if (
    segments[0] !== "api" ||
    segments[1] !== "projects" ||
    segments[3] !== "agent-history" ||
    (segments.length !== 4 && segments.length !== 5)
  ) {
    return undefined;
  }
  const projectName = decodePathSegment(segments[2]);
  if (!projectName) return undefined;
  // 5 段 = 删除单条（/agent-history/<sessionId>）；4 段 = 列表查询。
  const sessionId = segments.length === 5 ? decodePathSegment(segments[4]) : undefined;
  if (segments.length === 5 && !sessionId) return undefined;
  return { projectName, sessionId };
};

/**
 * v1.5 批5 删除历史会话。hasActiveSession 的服务端拒绝：活跃实例挂载的会话不可删（UI 隐藏入口，
 * 服务端仍守边界——防竞态/直连）。判据 = 该 sessionId 在 claude/omp/codex activeMap 中。
 */
const handleDeleteAgentHistory = async (
  project: { name: string; path: string },
  registry: SessionRegistry,
  sessionId: string,
  providerParam: string | null,
) => {
  const provider =
    providerParam === "omp"
      ? "omp"
      : providerParam === "codex"
        ? "codex"
        : providerParam === "pi"
          ? "pi"
          : "claude";
  const [claudeActive, ompActive, codexActive, piActive] = await Promise.all([
    registry.getActiveClaudeSessionMap(project.name),
    registry.getActiveAcpSessionMap(project.name),
    registry.getActiveCodexThreadMap(project.name),
    registry.getActivePiSessionMap(project.name),
  ]);
  const activeMap =
    provider === "claude"
      ? claudeActive
      : provider === "omp"
        ? ompActive
        : provider === "codex"
          ? codexActive
          : piActive;
  if (activeMap.has(sessionId)) {
    return jsonError("SESSION_HISTORY_ACTIVE", "Active session history cannot be deleted", 409);
  }
  try {
    if (provider === "codex") {
      // codex rollout 是全局日期桶（无 per-project 目录），删除按 threadId 全局匹配，
      // 文件内 cwd 归属本项目才真删（跨项目 threadId 保守不删，对齐列表侧 cwd 过滤）。
      await deleteCodexHistoryEntry(sessionId, project.path);
    } else if (provider === "pi") {
      // pi session 目录 = `<agentDir>/sessions/--<cwd 编码>--/`（项目专属），删除按
      // 文件名尾段匹配 + header id/cwd 复核。
      await deletePiHistoryEntry(sessionId, project.path);
    } else {
      await deleteAgentHistoryEntry(project.path, sessionId, provider);
    }
  } catch (error) {
    return jsonError(
      "SESSION_HISTORY_INVALID_ID",
      error instanceof Error ? error.message : "Invalid session id",
      400,
    );
  }
  return Response.json({ ok: true } satisfies DeleteAgentHistoryResponse);
};

type SessionRouteMatch = {
  projectName: string;
  resource: SessionResource;
  sessionId?: string;
  checkpoint?: SessionCheckpointRouteMatch;
};

const matchSessionRoute = (pathname: string): SessionRouteMatch | undefined => {
  const segments = pathname.split("/").filter(Boolean);

  if (segments[0] !== "api" || segments[1] !== "projects") {
    return undefined;
  }

  const projectName = decodePathSegment(segments[2]);
  const resource = segments[3] as SessionResource | undefined;

  if (!projectName || (resource !== "agent-sessions" && resource !== "terminal-sessions")) {
    return undefined;
  }

  if (segments.length === 4) {
    return { projectName, resource, sessionId: undefined };
  }

  if (segments.length === 5) {
    const sessionId = decodePathSegment(segments[4]);
    return sessionId ? { projectName, resource, sessionId } : undefined;
  }

  // 6 段 = session/checkpoints（列表）或 session/{action}；terminal-sessions 的
  // checkpoints 由 handler fall-through 404。
  if (segments.length === 6 && segments[5] === "checkpoints") {
    const sessionId = decodePathSegment(segments[4]);
    return sessionId
      ? { projectName, resource, sessionId, checkpoint: { verb: "list", ordinal: 0 } }
      : undefined;
  }

  // 6 段 = session/{action}；terminal-sessions 的 auto-retry 由 handler fall-through 404。
  if (
    segments.length === 6 &&
    (segments[5] === "close" ||
      segments[5] === "rename" ||
      segments[5] === "settle" ||
      segments[5] === "auto-retry" ||
      segments[5] === "mode")
  ) {
    const sessionId = decodePathSegment(segments[4]);
    return sessionId ? { projectName, resource, sessionId } : undefined;
  }

  // 8 段 = session/checkpoints/:ordinal/{diff|rollback}。ordinal 白名单数字。
  const verb = segments[7];
  if (
    segments.length === 8 &&
    segments[5] === "checkpoints" &&
    /^\d+$/.test(segments[6] ?? "") &&
    (verb === "diff" || verb === "rollback")
  ) {
    const sessionId = decodePathSegment(segments[4]);
    return sessionId
      ? { projectName, resource, sessionId, checkpoint: { verb, ordinal: Number(segments[6]) } }
      : undefined;
  }

  return undefined;
};

const readJson = async <T>(request: Request): Promise<T> => {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
};

const decodePathSegment = (value: string | undefined) => {
  if (!value) {
    return undefined;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

const normalizeDisplayName = (displayName: string | undefined) => {
  const normalized = displayName?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
};

const requestUrlEndsWith = (request: Request, suffix: string) =>
  new URL(request.url).pathname.endsWith(suffix);

/**
 * settle 的置顶裁决：settle=true 时把会话移出全局置顶（「既置顶又了结」语义矛盾）。放在服务端
 * 单一位置（而非前端串联两个请求）保证跨设备终态一致；unsettle 不恢复置顶——用户重新决定。
 */
const dropPinOnSettle = async (
  stateStore: StateStore | undefined,
  sessionId: string,
  settled: boolean,
): Promise<void> => {
  if (!settled || !stateStore) return;
  // 绝大多数被 settle 的会话本就没置顶：先只读判断，避免每次 settle 都整文件落盘
  //（updateModule 无论内容是否变化都会 writeRaw）。读后被并发 pin 的窗口可接受——置顶与
  // settle 撞车时保留置顶，不丢任何数据。
  const cur = await stateStore.readModule("overview");
  if (!cur.pinnedSessions.includes(sessionId)) return;
  await stateStore.updateModule("overview", (latest) => ({
    ...latest,
    pinnedSessions: latest.pinnedSessions.filter((id) => id !== sessionId),
  }));
};

export const isChatMessage = (msg: Record<string, unknown>): boolean => {
  const type = msg.type as string | undefined;
  if (!type) return false;
  return type === "user" || type === "assistant" || type === "result" || type === "system";
};

// ── Message classification framework ──────────────────────────────────
//
// Messages fall into two categories:
//
//   1. 瞬时事件 (instant events) — arrive at final state. Live broadcast
//      and replay buffer are processed IDENTICALLY. Examples: user, result,
//      system.init, system.compact_boundary, system.api_retry.
//
//   2. 持续流 (streaming messages) — have an in-progress → complete
//      lifecycle. Live broadcast streams deltas; replay must collapse to
//      final state. Only two: assistant and thinking_tokens.
//
// Every new message type must be classified into one of these two
// categories. If you add a type without classifying it, you're adding
// an implicit "hope it works" path.

/** 瞬时事件：到达即终态。live broadcast 和 replay buffer 处理一致。 */
export const isInstantEvent = (msg: Record<string, unknown>): boolean => {
  if (!isChatMessage(msg)) return false;
  if (msg.type === "assistant") return false;
  if (msg.type === "system" && (msg.subtype as string) === "thinking_tokens") return false;
  return true;
};

/** 持续流：有进行中→完成生命周期。live 逐条推送，replay 折叠为最终态。 */
export const isStreamingMessage = (msg: Record<string, unknown>): boolean => {
  if (!isChatMessage(msg)) return false;
  if (msg.type === "assistant") return true;
  if (msg.type === "system" && (msg.subtype as string) === "thinking_tokens") return true;
  return false;
};

export const isThinkingTokens = (msg: Record<string, unknown>): boolean =>
  msg.type === "system" && (msg.subtype as string) === "thinking_tokens";

export const claudeJsonlPath = (projectPath: string, claudeSessionId: string): string => {
  const projectDir = projectToSlug(projectPath);
  return join(homedir(), ".claude", "projects", projectDir, `${claudeSessionId}.jsonl`);
};

const projectPathErrorResponse = (error: ProjectPathError) => {
  if (error.code === "PROJECT_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }

  return jsonError(error.code, error.message, 400);
};
