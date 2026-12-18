import type {
  AgentSessionStatus,
  ApprovalRespondRequest,
  AutoRetryStatusResponse,
  CreateProjectRequest,
  CreateProjectResponse,
  DeleteProjectResponse,
  HealthResponse,
  OverviewResponse,
  OverviewSubtitlesResponse,
  PagesConfigResponse,
  ProjectDetailResponse,
  ProjectListResponse,
  RenameProjectResponse,
  UpdatePagesConfigResponse,
  WikiIndexResponse,
  WikiSearchResponse,
} from "@agents-remote/shared";
import type { TerminalSessionStatus } from "@agents-remote/shared";
import type { UploadConflictPolicy } from "@agents-remote/shared";
import { EFFORT_LEVELS, UPLOAD_CHUNK_SIZE_BYTES } from "@agents-remote/shared";
import type { EffortLevel } from "@agents-remote/shared";
import { AgentRuntime } from "./agent-runtime";
import { AcpRuntime, resolveAcpCredentials } from "./acp-runtime";
import { AcpStreamController, handleAcpStreamUpgrade } from "./acp-stream";
import { CodexRuntime } from "./codex-runtime";
import {
  CodexStreamController,
  handleCodexStreamUpgrade,
  parseControlRequestId,
} from "./codex-stream";
import { PiAgentRuntime } from "./pi-agent-runtime";
import {
  PiAgentStreamController,
  handlePiAgentStreamUpgrade,
  type PiAgentWebSocketData,
} from "./pi-agent-stream";
import { AuthService } from "./auth";
import { ApprovalCenter } from "./approval-center";
import { ClaudeRuntime } from "./claude-runtime";
import {
  getAgentProviderProfile,
  parseClaudePermissionModes,
  setClaudePermissionModes,
} from "./agent-provider-profiles";
import { ClaudeStreamController, handleClaudeStreamUpgrade } from "./claude-stream";
import type { AdminSendOutcome } from "./mcp-admin-tools";
import { CheckpointService } from "./checkpoint-service";
import { TurnCheckpointer } from "./turn-checkpointer";
import type { SessionCheckpointsDeps } from "./session-routes";
import { AgentTuiController, type AgentTuiStatusContext } from "./agent-tui";
import {
  applyAuthRefresh,
  handleAuthMe,
  handleLogin,
  handleLogout,
  jsonError,
  requireHttpAuth,
} from "./http-auth";
import {
  ProjectFilesService,
  ProjectFilesError,
  UPLOAD_FILE_LIMIT_BYTES,
  UPLOAD_MULTIPART_OVERHEAD_ALLOWANCE,
} from "./project-files";
import { ProjectPagesError, ProjectPagesService } from "./project-pages";
import { buildGenUiContextBlock, ProjectGenUiError, ProjectGenUiService } from "./project-gen-ui";
import { ProjectCanvasError, ProjectCanvasService } from "./project-canvas";
import { ProjectGitDiffError, ProjectGitDiffService } from "./project-git-diff";
import { ProjectGitWriteError, ProjectGitWriteService } from "./project-git-write";
import { ProjectWikiError, ProjectWikiService } from "./project-wiki";
import { ProjectService, ProjectServiceError } from "./projects";
import type { ProjectStateManager } from "./projects";
import { listAgentHistory, paginateAgentHistory, parseHistoryFilter } from "./agent-history";
import { listCodexHistory } from "./codex-history";
import { listOmpHistory } from "./omp-history";
import { resolveProjectPath } from "./project-paths";
import { readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ensureRuntimePaths, resolveRuntimePaths } from "./runtime-dir";
import { handleSessionRoutes } from "./session-routes";
import { SessionRegistry, type RuntimeResources, type SessionMetadata } from "./session-registry";
import { listOrphanQueueSessionIds, pruneQueueTmpFiles, removeSessionQueue } from "./queue-store";
import { SessionShellHub } from "./session-shell-hub";
import { ChatSessionRegistry, DEFAULT_CHAT_TITLE } from "./chat-session-registry";
import { handleChatSessionRoutes } from "./chat-session-routes";
import { startChatIdleRecycler } from "./chat-idle-recycler";
import { startSessionSettleSweeper } from "./session-settle-sweeper";
import { PiRuntime } from "./pi-runtime";
import { handlePiStreamUpgrade, PiStreamController } from "./pi-stream";
import { handleSessionStreamUpgrade, SessionStreamController } from "./session-stream";
import { TmuxRuntime } from "./tmux-runtime";
import { loadConfig } from "./config";
import { createStaticWebHandler, resolveWebDistDir, type StaticWebHandler } from "./static-web";
import { StartupError } from "./startup-error";
import { migrateLegacyUserFiles } from "./migrate-legacy-config";
import { SettingsStore } from "./settings-store";
import { StateStore } from "./state-store";
import { handleStateRoutes } from "./state-routes";
import { handlePiPackageRoutes } from "./pi-packages";
import { handlePiAgentConfigRoutes } from "./pi-agent-config";
import { handleSettingsRoutes } from "./settings-routes";
import { PushKeyManager } from "./push-keys";
import { PushSubscriptionStore } from "./push-subscription-store";
import { PushNotifier } from "./push-notifier";
import { handlePushRoutes } from "./push-routes";
import { handleDiagRoutes } from "./diag-routes";
import { handleSkillRoutes } from "./skill-market";
import { handleSkillDisableRoutes } from "./skill-disable";
import { handleSkillUpdateRoutes } from "./skill-update";
import { handleSkillTaskEvents } from "./skill-tasks";
import {
  handleProjectCloneRoutes,
  handleProjectCloneTaskEvents,
  ProjectCloneService,
} from "./project-clone";
import { handleMcpRoutes } from "./mcp-management";
import { handleMcpMarketRoutes } from "./mcp-market";
import {
  canvasSceneStructuredContent,
  filePreviewFallbackText,
  filePreviewStructuredContent,
  gitLogStructuredContent,
  gitStatusStructuredContent,
  HUB_UI_RESOURCES,
  readSettingsPreviewData,
  sessionOverviewStructuredContent,
  settingsPreviewStructuredContent,
  startMcpHubServer,
  wikiPageStructuredContent,
} from "./mcp-hub-server";
import { McpAdminApprovalService } from "./mcp-admin-approval";
import { McpCapabilitiesStore } from "./mcp-capabilities-store";
import { canUpgradeWebSocket } from "./ws-auth";
import { getLearnedPublicOrigin, recordPublicOrigin } from "./public-origin";

type UpgradeServer = {
  upgrade(request: Request, options?: { data?: WebSocketData }): boolean;
  // Bun Server.timeout：SSE 端点禁用 per-connection idle 超时（skill-tasks handleSkillTaskEvents 用）。
  timeout(request: Request, seconds: number): unknown;
};

type FetchHandlerOptions = {
  claudeRuntime?: ClaudeRuntime;
  codexRuntime?: CodexRuntime;
  claudeStreamController?: ClaudeStreamController;
  sessionCheckpoints?: SessionCheckpointsDeps;
  approvalCenter?: ApprovalCenter;
  sessionShellHub?: SessionShellHub;
  agentTui?: AgentTuiController;
  acpStreamController?: AcpStreamController;
  codexStreamController?: CodexStreamController;
  piStreamController?: PiStreamController;
  /** 项目级 pi provider 的 agent 流控制器（RPC 子进程，与全局 chat 的 piStreamController 并行）。 */
  piAgentStreamController?: PiAgentStreamController;
  projectFilesService?: ProjectFilesService;
  projectPagesService?: ProjectPagesService;
  projectGenUiService?: ProjectGenUiService;
  projectCanvasService?: ProjectCanvasService;
  projectWikiService?: ProjectWikiService;
  projectGitDiffService?: ProjectGitDiffService;
  projectGitWriteService?: ProjectGitWriteService;
  projectService?: ProjectService;
  /** 项目 GitHub clone 导入（POST 入口 + SSE 进度流；startApi 装配，测试可注入 fake-exec）。 */
  projectCloneService?: ProjectCloneService;
  projectsRoot?: string;
  sessionRegistry?: SessionRegistry;
  chatSessionRegistry?: ChatSessionRegistry;
  settingsStore?: SettingsStore;
  stateStore?: StateStore;
  pushKeys?: PushKeyManager;
  pushSubscriptions?: PushSubscriptionStore;
  /** 能力域开关内部状态（渐进式披露批）；缺省 → ui:// 与 app-tools 门控路由不挂载。 */
  mcpCapabilitiesStore?: McpCapabilitiesStore;
  /** WEB_DIST_DIR 启用时的静态 web 产物兜底（部署形态批）；未启用时缺省 = 关闭。 */
  staticWeb?: StaticWebHandler;
};

type WebSocketData =
  | {
      kind: "echo";
    }
  | {
      kind: "approvals-stream";
    }
  | {
      kind: "sessions-stream";
    }
  | {
      kind: "session-stream";
      sessionType: "agent" | "terminal";
      projectName: string;
      sessionId: string;
      runtimeKey: string;
      status: AgentSessionStatus | TerminalSessionStatus;
    }
  | {
      kind: "claude-stream";
      sessionType: "agent";
      projectName: string;
      sessionId: string;
      runtimeKey: string;
      status: AgentSessionStatus;
    }
  | {
      kind: "pi-stream";
      chatId: string;
    }
  | {
      kind: "acp-stream";
      sessionId: string;
      runtimeKey: string;
      projectPath: string;
      acpSessionId?: string;
    }
  | {
      kind: "codex-stream";
      sessionId: string;
      projectName: string;
      runtimeKey: string;
      projectPath: string;
      codexThreadId?: string;
      permissionMode?: string;
      model?: string;
      effort?: string;
    }
  | PiAgentWebSocketData;

const echoWebSocketData: WebSocketData = { kind: "echo" };

export const createFetchHandler =
  (auth: AuthService, options: FetchHandlerOptions = {}) =>
  async (request: Request, server: UpgradeServer) => {
    const url = new URL(request.url);

    // /p/{project}{path} 短路径 → /api/projects/{project}/pages{path}：dev 形态的
    // vite proxy 仍并行存在，此处承接的是无 proxy 的直连/生产形态（api 内置静态
    // serve，部署形态批）。正则与 encode 语义逐字对齐 vite.config.ts 的 rewrite
    // （project 段保留 encoded 形式，matchProjectPagesPath 统一 decode）；rewrite
    // 后公开根豁免 / per-root token 鉴权自动复用既有 pages serve 管道。
    if (url.pathname.startsWith("/p/")) {
      const shortPath = url.pathname.match(/^\/p\/([^/]+)(\/.*)?$/);
      if (shortPath) url.pathname = `/api/projects/${shortPath[1]}/pages${shortPath[2] ?? ""}`;
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      return Response.json({ ok: true, service: "api" } satisfies HealthResponse);
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      return handleLogin(request, auth);
    }

    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      return handleAuthMe(request, auth);
    }

    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      return handleLogout();
    }

    if (url.pathname === "/api/ws/echo") {
      if (!canUpgradeWebSocket(request, auth)) {
        return jsonError("UNAUTHENTICATED", "Authentication required", 401);
      }

      if (server.upgrade(request, { data: echoWebSocketData })) {
        return undefined;
      }

      return new Response("WebSocket upgrade required", { status: 426 });
    }

    // pages 静态托管 serve：默认 public，per-根可选 token 鉴权（决策点 2）。必须在统一
    // /api/ token 守卫之前，否则 public 根也会被拦。/pages/config 端点除外（鉴权敏感，
    // 留守卫后处理）。serve 不调 applyAuthRefresh：对外资源不应带 Set-Cookie。
    if (
      options.projectPagesService &&
      url.pathname.startsWith("/api/projects/") &&
      request.method === "GET"
    ) {
      const pagesMatch = matchProjectPagesPath(url.pathname);
      if (pagesMatch && !pagesMatch.isConfig) {
        try {
          const served = await options.projectPagesService.serve(
            pagesMatch.projectName,
            pagesMatch.urlPath,
          );
          if (served.root.auth === "token") {
            const authResult = requireHttpAuth(request, auth);
            if (authResult.status === "unauthenticated") {
              // serve 面 401 同样 HTML 化（浏览器访客语义）；/api 面的共享 response
              // （JSON）不动。
              return new Response(
                pagesServeErrorPage(401, "需要访问令牌", "该页面受访问令牌保护，请附带令牌后重试"),
                {
                  status: 401,
                  headers: {
                    "Content-Type": "text/html; charset=utf-8",
                    ...PAGES_SERVE_CSP_HEADERS,
                  },
                },
              );
            }
          }
          if (request.headers.get("If-None-Match") === served.etag) {
            return new Response(null, {
              status: 304,
              headers: { ETag: served.etag, ...PAGES_SERVE_CSP_HEADERS },
            });
          }
          return new Response(new Uint8Array(served.content), {
            headers: {
              "Content-Type": served.mimeType,
              ETag: served.etag,
              // 弱缓存：浏览器每次校验 ETag（决策点 4「不强缓存」）。
              "Cache-Control": "no-cache",
              ...PAGES_SERVE_CSP_HEADERS,
            },
          });
        } catch (error) {
          if (error instanceof ProjectPagesError) {
            // serve 面错误 HTML 化（浏览器访客）；config 端点（isConfig）走
            // handlePagesConfig → projectPagesErrorResponse 保持 JSON。
            return pagesServeErrorResponse(error);
          }
          throw error;
        }
      }
    }

    let authRefreshToken: import("./auth").TokenIssue | undefined;

    // 静态 web 产物兜底（部署形态批）：非 /api 路径先试静态面（WEB_DIST_DIR 启用时），
    // 命中即返回；未命中继续走下方原管道（/api 鉴权或 404）。SPA 壳公开语义与
    // vite preview 时代一致——数据全部在鉴权后的 /api/* 后面。裸 /api（无尾斜杠，
    // 原语义 404）同样不进静态兜底，保持不被 SPA fallback 吞掉。
    if (options.staticWeb && !url.pathname.startsWith("/api/") && url.pathname !== "/api") {
      const staticResponse = await options.staticWeb(url.pathname, request);
      if (staticResponse) return staticResponse;
    }

    if (url.pathname.startsWith("/api/")) {
      const authResult = requireHttpAuth(request, auth);

      if (authResult.status === "unauthenticated") {
        return authResult.response;
      }

      authRefreshToken = authResult.refreshToken;
    }

    const withRefresh = (response: Response | undefined) => {
      if (authRefreshToken && response) {
        return applyAuthRefresh(response, authRefreshToken);
      }
      return response;
    };

    if (options.settingsStore) {
      const settingsResponse = await handleSettingsRoutes(request, url, options.settingsStore);
      if (settingsResponse) {
        return withRefresh(settingsResponse);
      }
      const skillResponse = await handleSkillRoutes(request, url, {
        settingsStore: options.settingsStore,
        claudeRuntime: options.claudeRuntime,
        projectsRoot: options.projectsRoot,
      });
      if (skillResponse) {
        return withRefresh(skillResponse);
      }
      const skillUpdateResponse = await handleSkillUpdateRoutes(request, url, {
        settingsStore: options.settingsStore,
        claudeRuntime: options.claudeRuntime,
        projectsRoot: options.projectsRoot,
      });
      if (skillUpdateResponse) {
        return withRefresh(skillUpdateResponse);
      }
      const skillDisableResponse = await handleSkillDisableRoutes(request, url, {
        settingsStore: options.settingsStore,
        claudeRuntime: options.claudeRuntime,
        projectsRoot: options.projectsRoot,
      });
      if (skillDisableResponse) {
        return withRefresh(skillDisableResponse);
      }
      if (options.pushKeys && options.pushSubscriptions) {
        const pushResponse = await handlePushRoutes(request, url, {
          keys: options.pushKeys,
          subscriptions: options.pushSubscriptions,
        });
        if (pushResponse) {
          return withRefresh(pushResponse);
        }
      }
    }

    // pi 扩展包管理（M5）：用户级 `npm:` 包列表/安装/卸载（不依赖 settingsStore——
    // 读写的是 pi 自己的 ~/.pi/agent settings.json，见 pi-packages.ts）。
    const piPackagesResponse = await handlePiPackageRoutes(request, url);
    if (piPackagesResponse) {
      return withRefresh(piPackagesResponse);
    }

    // 项目级 pi 运行时配置（~/.pi/agent）：登录态 / API key 凭证 / 默认模型 / models.json。
    const piAgentConfigResponse = await handlePiAgentConfigRoutes(request, url);
    if (piAgentConfigResponse) {
      return withRefresh(piAgentConfigResponse);
    }

    // skill install/update 异步任务的 SSE 进度流（不依赖 settingsStore，只需 registry + server）。
    const taskEventsResponse = await handleSkillTaskEvents(request, url, server);
    if (taskEventsResponse) {
      return withRefresh(taskEventsResponse);
    }

    // 项目 GitHub clone 导入（202 + taskId + SSE 进度）：POST 入口与 SSE 流都须排在
    // handleProjects 的 GET catch-all 之前，否则被吞成 400。
    const projectCloneResponse = await handleProjectCloneRoutes(
      request,
      url,
      options.projectCloneService,
    );
    if (projectCloneResponse) {
      return withRefresh(projectCloneResponse);
    }
    const projectCloneTaskResponse = await handleProjectCloneTaskEvents(request, url, server);
    if (projectCloneTaskResponse) {
      return withRefresh(projectCloneTaskResponse);
    }

    const mcpMarketResponse = await handleMcpMarketRoutes(request, url);
    if (mcpMarketResponse) {
      return withRefresh(mcpMarketResponse);
    }

    const diagResponse = await handleDiagRoutes(request, url);
    if (diagResponse) {
      return withRefresh(diagResponse);
    }

    const mcpResponse = await handleMcpRoutes(request, url, { projectsRoot: options.projectsRoot });
    if (mcpResponse) {
      return withRefresh(mcpResponse);
    }

    if (options.stateStore) {
      const stateResponse = await handleStateRoutes(request, url, options.stateStore);
      if (stateResponse) {
        return withRefresh(stateResponse);
      }
    }

    // pi-stream upgrade：/api/chat-sessions/:chatId/stream 全局无项目作用域，upgrade 显式鉴权
    // （401 未认证 / 404 会话不存在），独立于下方 projectsRoot 守卫。
    if (options.piStreamController && options.chatSessionRegistry) {
      const piUpgrade = await handlePiStreamUpgrade(
        request,
        url,
        auth,
        options.chatSessionRegistry,
        server,
      );
      if (piUpgrade.matched) {
        return withRefresh(piUpgrade.response);
      }
    }

    // approvals-stream upgrade（approvals 频道全局无项目作用域，鉴权同 /api/ws/echo）。
    if (options.approvalCenter) {
      const approvalsUpgrade = options.approvalCenter.handleUpgrade(request, auth, server);
      if (approvalsUpgrade.matched) {
        return withRefresh(approvalsUpgrade.response);
      }
    }

    // sessions-stream upgrade（会话壳频道，全局无项目作用域，鉴权同 approvals-stream）。
    if (options.sessionShellHub) {
      const sessionsUpgrade = options.sessionShellHub.handleUpgrade(request, auth, server);
      if (sessionsUpgrade.matched) {
        return withRefresh(sessionsUpgrade.response);
      }
    }

    if (options.projectsRoot && options.sessionRegistry) {
      if (options.approvalCenter) {
        // M5-b 审批中心（docs/design/redesign-v2.md §6.4）：全局快照 + 应答。respond 的项目名
        // 先过 resolveProjectPath（PROJECTS_ROOT 不逃逸，与 upgrade 同款守卫）——注册表内记录
        // 只信 metadata 落下的 projectName，外部输入不作为查询键的信任来源。
        if (url.pathname === "/api/approvals" && request.method === "GET") {
          return withRefresh(Response.json({ approvals: await options.approvalCenter.snapshot() }));
        }
        if (url.pathname === "/api/approvals/respond" && request.method === "POST") {
          const body = (await request
            .json()
            .catch(() => null)) as Partial<ApprovalRespondRequest> | null;
          const projectName = typeof body?.projectName === "string" ? body.projectName : "";
          const sessionId = typeof body?.sessionId === "string" ? body.sessionId : "";
          const controlRequestId =
            typeof body?.controlRequestId === "string" ? body.controlRequestId : "";
          const decision = body?.decision;
          if (
            projectName.length === 0 ||
            sessionId.length === 0 ||
            controlRequestId.length === 0 ||
            (decision !== "allow" && decision !== "deny")
          ) {
            return withRefresh(
              jsonError("PROJECT_NAME_INVALID", "Invalid approval response payload", 400),
            );
          }
          try {
            await resolveProjectPath(options.projectsRoot, projectName);
          } catch {
            return withRefresh(jsonError("PROJECT_NOT_FOUND", "Project not found", 404));
          }
          const result = await options.approvalCenter.respond({
            projectName,
            sessionId,
            controlRequestId,
            decision,
          });
          if (!result.delivered) {
            return withRefresh(
              jsonError(
                result.reason === "not_found" ? "SESSION_NOT_FOUND" : "SESSION_RUNTIME_MISSING",
                result.reason === "not_found"
                  ? "Approval request not found"
                  : "Session runtime is not running",
                result.reason === "not_found" ? 404 : 409,
              ),
            );
          }
          return withRefresh(Response.json(result));
        }
      }

      if (options.claudeStreamController) {
        const claudeUpgrade = await handleClaudeStreamUpgrade(
          request,
          url,
          options.projectsRoot,
          options.sessionRegistry,
          server,
        );

        if (claudeUpgrade.matched) {
          return withRefresh(claudeUpgrade.response);
        }

        // D13 Wiki 注入（M4）：POST /api/projects/$key/sessions/$id/message —— REST 触发一次
        // user prompt（与 claude-stream WS user 帧同一管道，见 controller.injectUserPrompt）。
        // 项目名先过 resolveProjectPath（PROJECTS_ROOT 不逃逸，与 upgrade 同款守卫）。
        const injectMatch = url.pathname.match(
          /^\/api\/projects\/([^/]+)\/sessions\/(.+)\/message$/,
        );
        if (injectMatch && request.method === "POST") {
          const body = (await request.json().catch(() => null)) as {
            text?: unknown;
            clientRequestId?: unknown;
          } | null;
          const text = typeof body?.text === "string" ? body.text : "";
          const clientRequestId =
            typeof body?.clientRequestId === "string" && body.clientRequestId.length > 0
              ? body.clientRequestId
              : undefined;
          if (text.trim().length === 0) {
            return withRefresh(
              jsonError("SESSION_TYPE_INVALID", "Prompt text must not be empty", 400),
            );
          }
          let project;
          try {
            project = await resolveProjectPath(
              options.projectsRoot,
              decodeURIComponent(injectMatch[1]!),
            );
          } catch {
            return withRefresh(jsonError("PROJECT_NOT_FOUND", "Project not found", 404));
          }
          const result = await options.claudeStreamController.injectUserPrompt(
            project.name,
            decodeURIComponent(injectMatch[2]!),
            text,
            clientRequestId,
          );
          if (!result.delivered) {
            return withRefresh(
              jsonError(
                result.reason === "session_not_found"
                  ? "SESSION_NOT_FOUND"
                  : result.reason === "terminal_mode"
                    ? "SESSION_STATE_CONFLICT"
                    : "SESSION_TYPE_INVALID",
                result.reason === "session_not_found"
                  ? "Session not found"
                  : result.reason === "terminal_mode"
                    ? "Session is in terminal mode"
                    : "Prompt text must not be empty",
                // 404 = 会话不存在；409 = terminal 形态守卫（状态冲突）；400 = 其余
                //（empty_text 等请求自身非法——review P2-5：此前误并入 409）。
                result.reason === "session_not_found"
                  ? 404
                  : result.reason === "terminal_mode"
                    ? 409
                    : 400,
              ),
            );
          }
          return withRefresh(Response.json(result));
        }
      }

      if (options.acpStreamController) {
        const acpUpgrade = await handleAcpStreamUpgrade(
          request,
          url,
          options.projectsRoot,
          options.sessionRegistry,
          server,
        );

        if (acpUpgrade.matched) {
          return withRefresh(acpUpgrade.response);
        }
      }

      if (options.codexStreamController) {
        const codexUpgrade = await handleCodexStreamUpgrade(
          request,
          url,
          options.projectsRoot,
          options.sessionRegistry,
          server,
        );

        if (codexUpgrade.matched) {
          return withRefresh(codexUpgrade.response);
        }
      }

      if (options.piAgentStreamController) {
        const piUpgrade = await handlePiAgentStreamUpgrade(
          request,
          url,
          options.projectsRoot,
          options.sessionRegistry,
          server,
        );

        if (piUpgrade.matched) {
          return withRefresh(piUpgrade.response);
        }
      }

      const streamUpgrade = await handleSessionStreamUpgrade(
        request,
        url,
        options.projectsRoot,
        options.sessionRegistry,
        server,
      );

      if (streamUpgrade.matched) {
        return withRefresh(streamUpgrade.response);
      }

      // /skill-slash-catalog – full skill + slash-command catalog with real
      // descriptions. Direct match, not through session-routes whitelist. The
      // client filters this by the session's availability list.
      const catalogMatch = url.pathname.match(
        /^\/api\/projects\/(.+)\/agent-sessions\/(.+)\/skill-slash-catalog$/,
      );
      if (catalogMatch && request.method === "GET") {
        const { resolveSkillSlashCatalog } = await import("./claude-slash-commands");
        const { resolveProjectPath, ProjectPathError } = await import("./project-paths");
        try {
          const project = await resolveProjectPath(
            options.projectsRoot,
            decodeURIComponent(catalogMatch[1]),
          );
          const commands = await resolveSkillSlashCatalog(project.path);
          return withRefresh(Response.json({ commands }));
        } catch (error) {
          if (error instanceof ProjectPathError) {
            return jsonError(error.code, error.message, 400);
          }
          throw error;
        }
      }

      // 自动重试待发注入控制（M8 03d `.count` 取消/立即重试）。Direct match，不走
      // session-routes 白名单——需要 provider runtime（registry 不持 runtime）。pending
      // 态挂在各 provider 自己的 AutoRetryWatch 上，按 metadata.provider 派发；无 watch
      // 的会话（terminal/omp/存量 tmux codex）→ 404，与 close/rename 的白名单语义一致。
      const autoRetryControlMatch = url.pathname.match(
        /^\/api\/projects\/(.+)\/agent-sessions\/(.+)\/auto-retry\/(status|cancel|fire)$/,
      );
      if (
        autoRetryControlMatch &&
        options.sessionRegistry &&
        (options.claudeRuntime || options.codexRuntime) &&
        (request.method === "GET" || request.method === "POST")
      ) {
        const projectName = decodeURIComponent(autoRetryControlMatch[1]);
        const sessionId = decodeURIComponent(autoRetryControlMatch[2]);
        const action = autoRetryControlMatch[3];
        const target = await options.sessionRegistry.getAutoRetryTarget(projectName, sessionId);

        if (!target) {
          return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
        }

        const runtime = target.provider === "codex" ? options.codexRuntime : options.claudeRuntime;
        if (!runtime) {
          return jsonError("SESSION_NOT_FOUND", "Agent session not found", 404);
        }
        const runtimeKey = target.runtimeKey;
        // status 与 fire 共用同一回读：fire 返回 false 的原因可能是「本就没 pending」
        // 「等待中配置被关」「窗口耗尽」——统一回读真实待发态，避免 banner 显示不存在
        // 的倒计时（旧实现 `{scheduled: !fired}` 在 false 时反而报 true）。
        const currentStatus = (): AutoRetryStatusResponse => {
          const pending = runtime.autoRetryPending(runtimeKey);
          return pending === null
            ? { scheduled: false }
            : {
                scheduled: true,
                fireAt: pending.fireAt,
                delayMs: pending.delayMs,
                attempt: pending.attempt,
                max: pending.max,
              };
        };
        if (action === "status") {
          return withRefresh(Response.json(currentStatus()));
        }
        if (request.method === "POST" && action === "cancel") {
          runtime.cancelAutoRetry(runtimeKey);
          return withRefresh(Response.json({ scheduled: false } satisfies AutoRetryStatusResponse));
        }
        if (request.method === "POST" && action === "fire") {
          await runtime.fireAutoRetryNow(runtimeKey);
          return withRefresh(Response.json(currentStatus()));
        }
      }

      const sessionResponse = await handleSessionRoutes(
        request,
        url,
        options.projectsRoot,
        options.sessionRegistry,
        options.settingsStore,
        options.agentTui,
        options.stateStore,
        options.sessionCheckpoints,
      );

      if (sessionResponse) {
        return withRefresh(sessionResponse);
      }
    }

    if (options.chatSessionRegistry) {
      const chatSessionResponse = await handleChatSessionRoutes(
        request,
        url,
        options.chatSessionRegistry,
      );
      if (chatSessionResponse) {
        return withRefresh(chatSessionResponse);
      }
    }

    if (options.projectService && options.sessionRegistry) {
      const overviewResponse = await handleOverview(
        request,
        url,
        options.projectService,
        options.sessionRegistry,
      );
      if (overviewResponse) {
        return withRefresh(overviewResponse);
      }
      const globalHistoryResponse = await handleGlobalAgentHistory(
        request,
        url,
        options.projectsRoot,
        options.projectService,
        options.sessionRegistry,
      );
      if (globalHistoryResponse) {
        return withRefresh(globalHistoryResponse);
      }
    }

    if (options.projectPagesService) {
      const pagesConfigResponse = await handlePagesConfig(
        request,
        url,
        options.projectPagesService,
      );
      if (pagesConfigResponse) {
        return withRefresh(pagesConfigResponse);
      }
    }

    if (options.projectWikiService) {
      const wikiResponse = await handleWikiRoute(request, url, options.projectWikiService);
      if (wikiResponse) {
        return withRefresh(wikiResponse);
      }
    }

    if (options.projectsRoot && options.mcpCapabilitiesStore) {
      const uiResourceResponse = await handleMcpUiResourceRoute(
        request,
        url,
        options.projectsRoot,
        options.mcpCapabilitiesStore,
      );
      if (uiResourceResponse) {
        return withRefresh(uiResourceResponse);
      }
    }

    if (options.projectGenUiService) {
      const genUiResponse = await handleGenUiRoute(request, url, options.projectGenUiService);
      if (genUiResponse) {
        return withRefresh(genUiResponse);
      }
    }

    if (options.projectWikiService && options.projectsRoot && options.mcpCapabilitiesStore) {
      const toolsCallResponse = await handleMcpHubToolsCallRoute(
        request,
        url,
        options.projectsRoot,
        {
          wiki: options.projectWikiService,
          gitDiff: options.projectGitDiffService,
          sessionRegistry: options.sessionRegistry,
          files: options.projectFilesService,
          canvas: options.projectCanvasService,
          projectsRoot: options.projectsRoot,
          capabilitiesStore: options.mcpCapabilitiesStore,
        },
      );
      if (toolsCallResponse) {
        return withRefresh(toolsCallResponse);
      }
    }

    if (options.projectService) {
      const projectResponse = await handleProjects(
        request,
        url,
        options.projectService,
        options.projectFilesService,
        options.projectGitDiffService,
        options.projectGitWriteService,
      );

      if (projectResponse) {
        return withRefresh(projectResponse);
      }
    }

    return withRefresh(Response.json({ error: "Not found" }, { status: 404 }));
  };

const handleOverview = async (
  request: Request,
  url: URL,
  projectService: ProjectService,
  sessionRegistry: SessionRegistry,
): Promise<Response | undefined> => {
  // GET /api/overview（第一阶段，核心列表）：聚合全 project 名 + 全活跃实例候选，替代前端 global
  // 总览的 1+2N 瀑布（listProjects → 每项目 listAgent/listTerminal）。projectNames 不带计数
  //（grouped 视图空状态用），candidates 经内存索引 + 批量探活过滤（**不含 subtitle capture**，毫秒级）。
  if (url.pathname === "/api/overview" && request.method === "GET") {
    const [projectNames, candidates] = await Promise.all([
      projectService.listProjectNames(),
      sessionRegistry.listAllCandidates(),
    ]);
    return Response.json({ projectNames, candidates } satisfies OverviewResponse);
  }

  // GET /api/overview/subtitles（第二阶段，慢填充）：为存活实例取卡片第二行——terminal capture
  // lastCommand + agent 读 JSONL lastAssistantMessage，前端拿到后补进对应卡片第二行。与核心列表
  // 分离，subtitle 的 tmux/JSONL 慢读取不再拖垮 overview。
  if (url.pathname === "/api/overview/subtitles" && request.method === "GET") {
    const subtitles = await sessionRegistry.listCandidateSubtitles();
    return Response.json({ subtitles } satisfies OverviewSubtitlesResponse);
  }

  return undefined;
};

// GET /api/agent-history（v1.5 批5 全局作用域，iPad/Mac「全部」段）：跨项目历史统一列表——
// 枚举全部项目逐个 claude+omp+codex 三路合流（预填 projectName 作行限定符），再统一分页。
// 单项目 fs 错误跳过（resolve/list 抛错 → 空条目），不拖垮全局列表。codex rollout 是全局
// 日期桶（无 per-project 目录），per-project 调用 = 每项目一次全树扫描（mtime+size 缓存
// 摊薄 parse 成本，扫描树规模可控）。
const handleGlobalAgentHistory = async (
  request: Request,
  url: URL,
  projectsRoot: string | undefined,
  projectService: ProjectService,
  sessionRegistry: SessionRegistry,
): Promise<Response | undefined> => {
  if (!projectsRoot || url.pathname !== "/api/agent-history" || request.method !== "GET") {
    return undefined;
  }
  const projectNames = await projectService.listProjectNames();
  const perProject = await Promise.all(
    projectNames.map(async (name) => {
      try {
        const project = await resolveProjectPath(projectsRoot, name);
        const [claudeActiveMap, acpActiveMap, codexActiveMap] = await Promise.all([
          sessionRegistry.getActiveClaudeSessionMap(name),
          sessionRegistry.getActiveAcpSessionMap(name),
          sessionRegistry.getActiveCodexThreadMap(name),
        ]);
        const [claudeEntries, ompEntries, codexEntries] = await Promise.all([
          listAgentHistory(project.path, claudeActiveMap, "all"),
          listOmpHistory(project.path, acpActiveMap, "all"),
          listCodexHistory(project.path, codexActiveMap),
        ]);
        return [...claudeEntries, ...ompEntries, ...codexEntries].map((e) => ({
          ...e,
          projectName: name,
        }));
      } catch {
        return [];
      }
    }),
  );
  const response = paginateAgentHistory(perProject.flat(), {
    filter: parseHistoryFilter(url.searchParams.get("filter")),
    search: url.searchParams.get("search") ?? "",
    cursor: url.searchParams.get("cursor") ?? "",
  });
  return Response.json(response);
};

const handleProjects = async (
  request: Request,
  url: URL,
  projectService: ProjectService,
  projectFilesService?: ProjectFilesService,
  projectGitDiffService?: ProjectGitDiffService,
  projectGitWriteService?: ProjectGitWriteService,
) => {
  try {
    if (url.pathname === "/api/projects" && request.method === "GET") {
      const response: ProjectListResponse = { projects: await projectService.listProjects() };
      return Response.json(response);
    }

    if (url.pathname === "/api/projects" && request.method === "POST") {
      const body = await readCreateProjectRequest(request);

      if (typeof body.path !== "string") {
        return jsonError("PROJECT_TARGET_INVALID", "Project path is required", 400);
      }

      const response: CreateProjectResponse = {
        project: await projectService.createProject(body.path),
      };
      return Response.json(response);
    }

    const projectRenameMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/rename$/);
    if (projectRenameMatch && request.method === "POST") {
      const projectName = decodeProjectName(projectRenameMatch[1]);
      if (!projectName) {
        return jsonError("PROJECT_NAME_INVALID", "Project name is invalid", 400);
      }
      const body = (await readCreateProjectRequest(request)) as { name?: unknown };
      if (typeof body?.name !== "string" || body.name.trim().length === 0) {
        return jsonError("PROJECT_NAME_INVALID", "Project name is required", 400);
      }
      const response: RenameProjectResponse = {
        project: await projectService.renameProject(projectName, body.name),
      };
      return Response.json(response);
    }

    const projectGitDiffMatch = matchProjectGitDiffPath(url.pathname);

    if (projectGitDiffMatch && request.method === "GET" && projectGitDiffService) {
      const { projectName, kind } = projectGitDiffMatch;
      // 写操作 suffix（discard / push）只接受 POST：GET 走到这里会落进只读
      // listDiff 兜底分支，返回错误语义（会把 /git/push 当成 diff 列表）。
      if (kind === "discard" || kind === "push") {
        return jsonError("PROJECT_TARGET_INVALID", "This Git endpoint requires POST", 405);
      }
      const branch = url.searchParams.get("branch") ?? undefined;
      const base = url.searchParams.get("base");
      const compare = url.searchParams.get("compare");
      const path = url.searchParams.get("path");
      const context = url.searchParams.get("context");
      const hash = url.searchParams.get("hash");
      const response =
        kind === "commit"
          ? path
            ? await projectGitDiffService.getCommitFileDiff(projectName, hash, path)
            : await projectGitDiffService.getCommitDetail(projectName, hash)
          : kind === "file"
            ? await projectGitDiffService.fileDiff(
                projectName,
                url.searchParams.get("scope"),
                path,
                context,
              )
            : kind === "compareFile"
              ? await projectGitDiffService.compareFileDiff(
                  projectName,
                  base,
                  compare,
                  path,
                  context,
                )
              : kind === "compare"
                ? await projectGitDiffService.compareDiff(projectName, base, compare)
                : kind === "branches"
                  ? await projectGitDiffService.listBranches(projectName)
                  : kind === "log"
                    ? await projectGitDiffService.listCommits(
                        projectName,
                        branch,
                        // limit/offset 透传（M4：03m 最近提交 limit=3、03t 分页 limit=30）。
                        Number.parseInt(url.searchParams.get("limit") ?? "", 10) || undefined,
                        Number.parseInt(url.searchParams.get("offset") ?? "", 10) || 0,
                      )
                    : kind === "aheadBehind"
                      ? await projectGitDiffService.listAheadBehind(projectName, branch)
                      : await projectGitDiffService.listDiff(projectName);
      return Response.json(response);
    }

    // v1.4 批5 Git 写操作 gate（03m2 提交 / 03m3 放弃）：POST-only，与只读 GET gate
    // 分流——只读 8 suffix 语义不变，写路径独立校验 body。
    if (projectGitDiffMatch && request.method === "POST" && projectGitWriteService) {
      const { projectName, kind } = projectGitDiffMatch;

      if (kind === "commit") {
        const body = (await request.json().catch(() => null)) as {
          paths?: unknown;
          message?: unknown;
        } | null;
        if (
          !Array.isArray(body?.paths) ||
          typeof body?.message !== "string" ||
          !body.paths.every((p) => typeof p === "string")
        ) {
          return jsonError("PROJECT_TARGET_INVALID", "Invalid commit request payload", 400);
        }
        const commitResponse = await projectGitWriteService.commit(
          projectName,
          body.paths as string[],
          body.message,
        );
        return Response.json(commitResponse);
      }

      if (kind === "discard") {
        const body = (await request.json().catch(() => null)) as { paths?: unknown } | null;
        if (!Array.isArray(body?.paths) || !body.paths.every((p) => typeof p === "string")) {
          return jsonError("PROJECT_TARGET_INVALID", "Invalid discard request payload", 400);
        }
        const discardResponse = await projectGitWriteService.discard(
          projectName,
          body.paths as string[],
        );
        return Response.json(discardResponse);
      }

      if (kind === "push") {
        const pushResponse = await projectGitWriteService.push(projectName);
        return Response.json(pushResponse);
      }
    }

    const projectFilesRawMatch = matchProjectFilesRawPath(url.pathname);

    if (projectFilesRawMatch && request.method === "GET" && projectFilesService) {
      const { content, mimeType } = await projectFilesService.rawFile(
        projectFilesRawMatch.projectName,
        projectFilesRawMatch.filePath,
      );
      return new Response(new Uint8Array(content), { headers: { "Content-Type": mimeType } });
    }

    // 全局根目录列表（GET /api/root/files）：只读，列 PROJECTS_ROOT 一级项目目录。
    // 进入项目子目录后客户端切到 project-scoped files API（含写）。
    if (url.pathname === "/api/root/files" && request.method === "GET" && projectFilesService) {
      const response = await projectFilesService.listRootFiles();
      return Response.json(response);
    }

    // 根层上传（POST /api/root/files/upload，M8 10 pin④「上传到当前作用域」）：全局写边界
    // 仅此一路 + mkdir（= 创建项目，走 /api/projects）——rename/delete 等结构操作仍限项目内。
    if (
      url.pathname === "/api/root/files/upload" &&
      request.method === "POST" &&
      projectFilesService
    ) {
      // 上传预检：content-length 超限在 formData() 全量接收前直接 413，免整段 body 传输。
      const oversized = rejectOversizedUpload(request);
      if (oversized) return oversized;

      const startedAt = performance.now();
      const declaredLen = request.headers.get("content-length");
      uploadLog("root enter", `declaredLen=${declaredLen}`);
      const formData = await request.formData();
      const file = formData.get("file");

      if (!file || !(file instanceof File)) {
        return jsonError("PROJECT_TARGET_INVALID", "File is required", 400);
      }

      const bodyMs = Math.round(performance.now() - startedAt);
      const conflict = normalizeUploadConflict(formData.get("conflict"));
      const content = Buffer.from(await file.arrayBuffer());
      const response = await projectFilesService.uploadRootFile(file.name, content, conflict);
      uploadLog(
        "root ok",
        `name=${file.name} bytes=${content.length} bodyMs=${bodyMs} totalMs=${Math.round(performance.now() - startedAt)}`,
      );
      return Response.json(response);
    }

    // 根层分块上传·单块（POST /api/root/files/upload-chunk）：每块 200 = 服务端已收下
    // 该块（真进度确认点）；块落 OS tmp，complete 才合并落盘。预检上限 = 单块 + 余量。
    if (
      url.pathname === "/api/root/files/upload-chunk" &&
      request.method === "POST" &&
      projectFilesService
    ) {
      const oversized = rejectOversizedUpload(request, UPLOAD_CHUNK_SIZE_BYTES);
      if (oversized) return oversized;

      const startedAt = performance.now();
      const declaredLen = request.headers.get("content-length");
      uploadLog("root-chunk enter", `declaredLen=${declaredLen}`);
      const formData = await request.formData();
      const file = formData.get("file");

      if (!file || !(file instanceof File)) {
        return jsonError("PROJECT_TARGET_INVALID", "File is required", 400);
      }

      const bodyMs = Math.round(performance.now() - startedAt);
      const content = Buffer.from(await file.arrayBuffer());
      const uploadId = String(formData.get("uploadId") ?? "");
      const index = Number(formData.get("index"));
      const totalChunks = Number(formData.get("total"));
      try {
        const response = await projectFilesService.uploadRootChunk(
          uploadId,
          index,
          totalChunks,
          content,
        );
        uploadLog(
          "root-chunk ok",
          `uploadId=${uploadId} index=${index} bytes=${content.length} bodyMs=${bodyMs} totalMs=${Math.round(performance.now() - startedAt)}`,
        );
        return Response.json(response);
      } catch (error) {
        uploadLog(
          "root-chunk err",
          `uploadId=${uploadId} index=${index} code=${error instanceof ProjectFilesError ? error.code : "unknown"} totalMs=${Math.round(performance.now() - startedAt)}`,
        );
        throw error;
      }
    }

    // 根层分块上传·合并（POST /api/root/files/upload-complete）：按序拼接全部块 →
    // uploadRootFile 全套校验/冲突三选。409 保留临时块（三选后客户端重发 complete），
    // 其余失败（含 413）清块。
    if (
      url.pathname === "/api/root/files/upload-complete" &&
      request.method === "POST" &&
      projectFilesService
    ) {
      const startedAt = performance.now();
      uploadLog("root-complete enter", `declaredLen=${request.headers.get("content-length")}`);
      const formData = await request.formData();
      const bodyMs = Math.round(performance.now() - startedAt);
      const uploadId = String(formData.get("uploadId") ?? "");
      const totalChunks = Number(formData.get("total"));
      const fileName = String(formData.get("name") ?? "");
      const conflict = normalizeUploadConflict(formData.get("conflict"));
      try {
        const response = await projectFilesService.completeRootChunkedUpload(
          uploadId,
          totalChunks,
          fileName,
          conflict,
        );
        uploadLog(
          "root-complete ok",
          `uploadId=${uploadId} name=${fileName} totalChunks=${totalChunks} bodyMs=${bodyMs} totalMs=${Math.round(performance.now() - startedAt)}`,
        );
        return Response.json(response);
      } catch (error) {
        uploadLog(
          "root-complete err",
          `uploadId=${uploadId} name=${fileName} code=${error instanceof ProjectFilesError ? error.code : "unknown"} totalMs=${Math.round(performance.now() - startedAt)}`,
        );
        throw error;
      }
    }

    const projectFilesMatch = matchProjectFilesPath(url.pathname);

    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.rename &&
      projectFilesService
    ) {
      const body = (await request.json()) as {
        path?: string;
        name?: string;
        targetDir?: string;
      };

      if (typeof body.path !== "string" || body.path.length === 0) {
        return jsonError("PROJECT_TARGET_INVALID", "File path is required", 400);
      }

      if (typeof body.name !== "string" || body.name.length === 0) {
        return jsonError("PROJECT_NAME_INVALID", "File name is required", 400);
      }

      const response = await projectFilesService.renameFile(
        projectFilesMatch.projectName,
        body.path,
        body.name,
        typeof body.targetDir === "string" ? body.targetDir : undefined,
      );
      return Response.json(response);
    }

    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.save &&
      projectFilesService
    ) {
      const body = (await request.json()) as { path?: string; content?: string };

      if (typeof body.path !== "string" || body.path.length === 0) {
        return jsonError("PROJECT_TARGET_INVALID", "File path is required", 400);
      }

      if (typeof body.content !== "string") {
        return jsonError("PROJECT_TARGET_INVALID", "File content is required", 400);
      }

      const response = await projectFilesService.saveFile(
        projectFilesMatch.projectName,
        body.path,
        body.content,
      );
      return Response.json(response);
    }

    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.delete &&
      projectFilesService
    ) {
      const body = (await request.json()) as { path?: string };

      if (typeof body.path !== "string" || body.path.length === 0) {
        return jsonError("PROJECT_TARGET_INVALID", "File path is required", 400);
      }

      const response = await projectFilesService.deleteFile(
        projectFilesMatch.projectName,
        body.path,
      );
      return Response.json(response);
    }

    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.mkdir &&
      projectFilesService
    ) {
      const body = (await request.json()) as { name?: string };

      if (typeof body.name !== "string" || body.name.length === 0) {
        return jsonError("PROJECT_NAME_INVALID", "Folder name is required", 400);
      }

      const response = await projectFilesService.createFolder(
        projectFilesMatch.projectName,
        url.searchParams.get("path") ?? "",
        body.name,
      );
      return Response.json(response);
    }

    // 新建空文件（03y 新建 sheet，v1.4 批4）：校验/重名语义与 mkdir 同款。
    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.create &&
      projectFilesService
    ) {
      const body = (await request.json()) as { name?: string };

      if (typeof body.name !== "string" || body.name.length === 0) {
        return jsonError("PROJECT_NAME_INVALID", "File name is required", 400);
      }

      const response = await projectFilesService.createFile(
        projectFilesMatch.projectName,
        url.searchParams.get("path") ?? "",
        body.name,
      );
      return Response.json(response);
    }

    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.upload &&
      projectFilesService
    ) {
      // 上传预检：content-length 超限每块/整传入口都在 formData() 全量接收前直接 413，
      // 免整段 body 传输（>50MiB 的文件此前要传完 100% 才被 500 拒——用户看到「停在
      // 100% 后失败」）。
      const oversized = rejectOversizedUpload(request);
      if (oversized) return oversized;

      const startedAt = performance.now();
      uploadLog(
        "enter",
        `project=${projectFilesMatch.projectName} declaredLen=${request.headers.get("content-length")}`,
      );
      const formData = await request.formData();
      const file = formData.get("file");

      if (!file || !(file instanceof File)) {
        return jsonError("PROJECT_TARGET_INVALID", "File is required", 400);
      }

      // 03z 同名冲突三选（M8）：缺省维持 409 硬拒；overwrite/keepBoth 由队列行选择后带上。
      const conflict = normalizeUploadConflict(formData.get("conflict"));
      const content = Buffer.from(await file.arrayBuffer());
      const bodyMs = Math.round(performance.now() - startedAt);
      const response = await projectFilesService.uploadFile(
        projectFilesMatch.projectName,
        url.searchParams.get("path") ?? "",
        file.name,
        content,
        conflict,
      );
      const okMs = Math.round(performance.now() - startedAt);
      uploadLog(
        "ok",
        `project=${projectFilesMatch.projectName} name=${file.name} bytes=${content.length} bodyMs=${bodyMs} totalMs=${okMs}`,
      );
      return Response.json(response);
    }

    // 分块上传·单块：每块 200 = 服务端已收下该块（真进度确认点）；块落 OS tmp，
    // complete 才合并落盘。预检上限 = 单块 + 余量（rejectOversizedUpload 第二参）。
    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.uploadChunk &&
      projectFilesService
    ) {
      const oversized = rejectOversizedUpload(request, UPLOAD_CHUNK_SIZE_BYTES);
      if (oversized) return oversized;

      const startedAt = performance.now();
      const declaredLen = request.headers.get("content-length");
      uploadLog(
        "chunk enter",
        `project=${projectFilesMatch.projectName} declaredLen=${declaredLen}`,
      );
      const formData = await request.formData();
      const file = formData.get("file");

      if (!file || !(file instanceof File)) {
        return jsonError("PROJECT_TARGET_INVALID", "File is required", 400);
      }

      const bodyMs = Math.round(performance.now() - startedAt);
      const content = Buffer.from(await file.arrayBuffer());
      const uploadId = String(formData.get("uploadId") ?? "");
      const index = Number(formData.get("index"));
      const totalChunks = Number(formData.get("total"));
      try {
        const response = await projectFilesService.uploadChunk(
          projectFilesMatch.projectName,
          url.searchParams.get("path") ?? "",
          uploadId,
          index,
          totalChunks,
          content,
        );
        const okMs = Math.round(performance.now() - startedAt);
        uploadLog(
          "chunk ok",
          `project=${projectFilesMatch.projectName} uploadId=${uploadId} index=${index} bytes=${content.length} bodyMs=${bodyMs} totalMs=${okMs}`,
        );
        return Response.json(response);
      } catch (error) {
        uploadLog(
          "chunk err",
          `project=${projectFilesMatch.projectName} uploadId=${uploadId} index=${index} code=${error instanceof ProjectFilesError ? error.code : "unknown"} totalMs=${Math.round(performance.now() - startedAt)}`,
        );
        throw error;
      }
    }

    // 分块上传·合并：按序拼接全部块 → uploadFile 全套校验/冲突三选。409 保留临时块
    //（三选后客户端重发 complete），其余失败（含 413）清块。
    if (
      projectFilesMatch &&
      request.method === "POST" &&
      projectFilesMatch.uploadComplete &&
      projectFilesService
    ) {
      const startedAt = performance.now();
      uploadLog("complete enter", `declaredLen=${request.headers.get("content-length")}`);
      const formData = await request.formData();
      const bodyMs = Math.round(performance.now() - startedAt);
      const uploadId = String(formData.get("uploadId") ?? "");
      const totalChunks = Number(formData.get("total"));
      const fileName = String(formData.get("name") ?? "");
      const conflict = normalizeUploadConflict(formData.get("conflict"));
      try {
        const response = await projectFilesService.completeChunkedUpload(
          projectFilesMatch.projectName,
          url.searchParams.get("path") ?? "",
          uploadId,
          totalChunks,
          fileName,
          conflict,
        );
        const okMs = Math.round(performance.now() - startedAt);
        uploadLog(
          "complete ok",
          `project=${projectFilesMatch.projectName} uploadId=${uploadId} name=${fileName} totalChunks=${totalChunks} bodyMs=${bodyMs} totalMs=${okMs}`,
        );
        return Response.json(response);
      } catch (error) {
        uploadLog(
          "complete err",
          `project=${projectFilesMatch.projectName} uploadId=${uploadId} name=${fileName} code=${error instanceof ProjectFilesError ? error.code : "unknown"} totalMs=${Math.round(performance.now() - startedAt)}`,
        );
        throw error;
      }
    }

    // 03x 文件搜索（M8）：项目内文件名子串匹配。q 缺省 = 空结果（前端 enabled gate）。
    if (
      projectFilesMatch &&
      request.method === "GET" &&
      projectFilesMatch.search &&
      projectFilesService
    ) {
      const response = await projectFilesService.searchFiles(
        projectFilesMatch.projectName,
        url.searchParams.get("q") ?? "",
      );
      return Response.json(response);
    }

    if (projectFilesMatch && request.method === "GET" && projectFilesService) {
      const response = projectFilesMatch.preview
        ? await projectFilesService.previewFile(
            projectFilesMatch.projectName,
            url.searchParams.get("path") ?? "",
          )
        : await projectFilesService.listFiles(
            projectFilesMatch.projectName,
            url.searchParams.get("path") ?? "",
          );
      return Response.json(response);
    }

    if (url.pathname.startsWith("/api/projects/") && request.method === "DELETE") {
      const encodedName = url.pathname.slice("/api/projects/".length);
      const projectName = decodeProjectName(encodedName);

      if (!projectName) {
        return jsonError("PROJECT_NAME_INVALID", "Project name is invalid", 400);
      }

      const response: DeleteProjectResponse = await projectService.deleteProject(projectName, {
        deleteFiles: url.searchParams.get("deleteFiles") === "true",
      });
      return Response.json(response);
    }

    if (url.pathname.startsWith("/api/projects/") && request.method === "GET") {
      const encodedName = url.pathname.slice("/api/projects/".length);
      const projectName = decodeProjectName(encodedName);

      if (!projectName) {
        return jsonError("PROJECT_NAME_INVALID", "Project name is invalid", 400);
      }

      const response: ProjectDetailResponse = {
        project: await projectService.getProject(projectName),
      };
      return Response.json(response);
    }
  } catch (error) {
    if (error instanceof ProjectGitDiffError) {
      return projectGitDiffErrorResponse(error);
    }

    if (error instanceof ProjectGitWriteError) {
      return projectGitWriteErrorResponse(error);
    }

    if (error instanceof ProjectFilesError) {
      return projectFilesErrorResponse(error);
    }

    if (error instanceof ProjectServiceError) {
      return projectErrorResponse(error);
    }

    throw error;
  }

  return undefined;
};

// GET/PUT /api/projects/{name}/pages/config — pages 静态根配置（鉴权敏感，已在统一守卫后）。
const handlePagesConfig = async (
  request: Request,
  url: URL,
  projectPagesService: ProjectPagesService,
): Promise<Response | undefined> => {
  const match = matchProjectPagesPath(url.pathname);
  if (!match || !match.isConfig) return undefined;

  try {
    if (request.method === "GET") {
      const config = await projectPagesService.readConfig(match.projectName);
      const response: PagesConfigResponse = { config };
      return Response.json(response);
    }

    if (request.method === "PUT") {
      let body: { roots?: unknown };
      try {
        body = (await request.json()) as { roots?: unknown };
      } catch {
        return jsonError("PROJECT_PAGES_CONFIG_INVALID", "Request body must be JSON", 400);
      }
      if (!Array.isArray(body.roots)) {
        return jsonError("PROJECT_PAGES_CONFIG_INVALID", "roots must be an array", 400);
      }
      const config = await projectPagesService.writeConfig(match.projectName, body.roots);
      const response: UpdatePagesConfigResponse = { config };
      return Response.json(response);
    }

    return undefined;
  } catch (error) {
    if (error instanceof ProjectPagesError) {
      return projectPagesErrorResponse(error);
    }
    throw error;
  }
};

const readCreateProjectRequest = async (request: Request): Promise<CreateProjectRequest> => {
  try {
    return (await request.json()) as CreateProjectRequest;
  } catch {
    return {};
  }
};

const decodeProjectName = (encodedName: string) => {
  try {
    return decodeURIComponent(encodedName);
  } catch {
    return undefined;
  }
};

type ProjectPagesPathMatch = {
  projectName: string;
  /** 请求的 URL 路径（含前导 "/"，根为 "/"），供 serve 匹配根。 */
  urlPath: string;
  /** 命中 /pages/config 固定端点（鉴权敏感，走守卫后 handler）。 */
  isConfig: boolean;
};

// 匹配 /api/projects/{name}/pages{/*urlPath} 与 /api/projects/{name}/pages/config。
// project 段 encode + 强制不含 "/"；urlPath 段 splat 解码，无后续段时为 "/"。
// config 是固定 suffix，单独置 isConfig=true。
const matchProjectPagesPath = (pathname: string): ProjectPagesPathMatch | undefined => {
  const prefix = "/api/projects/";
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  const infix = "/pages";
  const idx = rest.indexOf(infix);
  if (idx === -1) return undefined;
  const encodedName = rest.slice(0, idx);
  if (encodedName.length === 0 || encodedName.includes("/")) return undefined;
  const projectName = decodeProjectName(encodedName);
  if (!projectName) return undefined;

  let tail = rest.slice(idx + infix.length);
  // tail: "" (根, /pages)、"/config"、"/docs/x" 等。
  if (tail.length === 0) {
    return { projectName, urlPath: "/", isConfig: false };
  }
  let decodedTail: string;
  try {
    decodedTail = decodeURIComponent(tail);
  } catch {
    return undefined;
  }
  if (decodedTail === "/config") {
    return { projectName, urlPath: "/config", isConfig: true };
  }
  return { projectName, urlPath: decodedTail, isConfig: false };
};

type ProjectWikiPathMatch = {
  projectName: string;
  slug?: string; // undefined = /wiki(列表);有值 = /wiki/{slug}(读单页)
};

/**
 * 匹配 /api/projects/{name}/wiki(列表)与 /api/projects/{name}/wiki/{slug}(读单页)。
 * project 段 encode + 不含 "/";slug 段 encode + 不含 "/"(flat 目录,首期 slug 无子路径)。
 * slug 语义校验(sanitizeWikiSlug)留给 ProjectWikiService,路由只做 URL 结构校验。
 */
const matchProjectWikiPath = (pathname: string): ProjectWikiPathMatch | undefined => {
  const prefix = "/api/projects/";
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  const infix = "/wiki";
  const idx = rest.indexOf(infix);
  if (idx === -1) return undefined;
  const encodedName = rest.slice(0, idx);
  if (encodedName.length === 0 || encodedName.includes("/")) return undefined;
  const projectName = decodeProjectName(encodedName);
  if (!projectName) return undefined;

  const tail = rest.slice(idx + infix.length);
  if (tail.length === 0) {
    return { projectName }; // /wiki → 列表
  }
  // tail 形如 "/{slug}":必须以 "/" 开头,slug 段不含 "/"。
  if (!tail.startsWith("/")) return undefined;
  const encodedSlug = tail.slice(1);
  if (encodedSlug.length === 0 || encodedSlug.includes("/")) return undefined;
  try {
    return { projectName, slug: decodeURIComponent(encodedSlug) };
  } catch {
    return undefined;
  }
};

const projectWikiErrorResponse = (error: ProjectWikiError) => {
  if (error.code === "PROJECT_NOT_FOUND" || error.code === "PROJECT_FILE_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }

  // PATH_OUTSIDE_ROOT(symlink 逃逸)、WIKI_SLUG_INVALID、PROJECT_NAME_INVALID、
  // PROJECT_TARGET_INVALID → 400。(HTTP consumer 只读,TARGET_EXISTS 不会到这里。)
  return jsonError(error.code, error.message, 400);
};

// 画布错误 → HTTP(web 卡片 tools/call 链消费)。冲突 → 409(与 400 语义区分:
// 调用方数据过期而非非法);NOT_FOUND → 404;FS_ERROR → 500;其余(输入非法/
// 越界)→ 400。
const projectCanvasErrorResponse = (error: ProjectCanvasError) => {
  if (error.code === "PROJECT_CANVAS_REVISION_CONFLICT") {
    return jsonError(error.code, error.message, 409);
  }
  if (error.code === "PROJECT_NOT_FOUND" || error.code === "PROJECT_FILE_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }
  if (error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }
  return jsonError(error.code, error.message, 400);
};

// GET /api/projects/{name}/wiki        → list pages({ pages: [...] })
// GET /api/projects/{name}/wiki/{slug} → read page(WikiPage)
// 写只经 MCP 工具(agent producer);HTTP consumer 只读。已在统一 token 守卫后。
const handleWikiRoute = async (
  request: Request,
  url: URL,
  projectWikiService: ProjectWikiService,
): Promise<Response | undefined> => {
  if (request.method !== "GET") return undefined;
  const match = matchProjectWikiPath(url.pathname);
  if (!match) return undefined;

  try {
    if (match.slug === undefined) {
      const pages = await projectWikiService.listPages(match.projectName);
      return Response.json({ pages } satisfies WikiIndexResponse);
    }
    // /wiki/search?q= → 全文搜索（先于 slug 读取，防 "search" 被当 slug 404）。
    if (match.slug === "search") {
      const response = await projectWikiService.searchPages(
        match.projectName,
        url.searchParams.get("q") ?? "",
      );
      return Response.json(response satisfies WikiSearchResponse);
    }
    const page = await projectWikiService.readPage(match.projectName, match.slug);
    return Response.json(page);
  } catch (error) {
    if (error instanceof ProjectWikiError) {
      return projectWikiErrorResponse(error);
    }
    throw error;
  }
};

// GET /api/projects/{name}/mcp-ui-resource?uri=ui://ar-hub/wiki-page
// web 宿主读 hub UI 资源 HTML(JSON 包裹,前端 srcdoc 注入)。hub 恒 loopback,浏览器
// 够不着——api 进程内经 HUB_UI_RESOURCES 单源表直读(与 hub 注册同源,无复制漂移面)。
// 仅 project 存在且 mcp.json ui 开时服务;uri 不在表内 / ui 未开 / project 不存在 → 404。
// 鉴权在前(requireHttpAuth),错误细分只暴露给已认证 owner——ui 忘开等自查诊断有真实
// 价值,非匿名枚举面(2026-10-20 security-review 裁定,注释如实化)。
// 响应体缓存 + gzip:模板构建期内联 mermaid 后 ~5.65MB,JSON 序列化与压缩是表内容的
// 纯函数——每进程各做一次,请求按 Accept-Encoding 协商回缓存字节(Bun.serve 无内置
// HTTP 压缩;浏览器 fetch 自动解压,传输 ~1.2MB)。
const mcpUiResourceBodyCache = new Map<
  string,
  { plain: Uint8Array<ArrayBuffer>; gzipped: Uint8Array<ArrayBuffer> }
>();
const handleMcpUiResourceRoute = async (
  request: Request,
  url: URL,
  projectsRoot: string,
  capabilitiesStore: McpCapabilitiesStore,
): Promise<Response | undefined> => {
  if (request.method !== "GET") return undefined;
  const prefix = "/api/projects/";
  if (!url.pathname.startsWith(prefix)) return undefined;
  const rest = url.pathname.slice(prefix.length);
  const infix = "/mcp-ui-resource";
  if (!rest.endsWith(infix)) return undefined;
  const encodedName = rest.slice(0, -infix.length);
  if (encodedName.length === 0 || encodedName.includes("/")) return undefined;
  let projectName: string;
  try {
    projectName = decodeURIComponent(encodedName);
  } catch {
    return undefined;
  }
  const uri = url.searchParams.get("uri") ?? "";
  // hasOwnProperty 守卫:裸索引会命中原型链(uri=constructor/__proto__ 等返回继承
  // 属性,绕过 404 判定,序列化成 {}——security-review 2026-10-20)。
  const resource = Object.prototype.hasOwnProperty.call(HUB_UI_RESOURCES, uri)
    ? HUB_UI_RESOURCES[uri]
    : undefined;
  if (!resource) {
    return jsonError("PROJECT_FILE_NOT_FOUND", `Unknown UI resource: ${uri}`, 404);
  }
  try {
    // project 存在性由 hub 同款 resolver 在 store 读取前校验（惰性导入也要先确认
    // 项目在 PROJECTS_ROOT 内，防路径越界把外部 mcp.json 读进来）。
    await resolveProjectPath(projectsRoot, projectName);
    const capabilities = await capabilitiesStore.get(projectName);
    if (capabilities.ui !== true) {
      return jsonError("PROJECT_FILE_NOT_FOUND", "MCP ui capability is disabled", 404);
    }
  } catch {
    // project 不存在 / 路径越界 / 状态文件不可写 → 404(不暴露具体原因,与 hub 同原则)。
    return jsonError("PROJECT_NOT_FOUND", "Project not found", 404);
  }
  let body = mcpUiResourceBodyCache.get(uri);
  if (!body) {
    const plain = JSON.stringify({ mimeType: resource.mimeType, html: resource.html });
    body = {
      plain: new TextEncoder().encode(plain),
      gzipped: Bun.gzipSync(new TextEncoder().encode(plain)),
    };
    mcpUiResourceBodyCache.set(uri, body);
  }
  const responseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Vary: "Accept-Encoding",
  };
  if ((request.headers.get("accept-encoding") ?? "").includes("gzip")) {
    responseHeaders["Content-Encoding"] = "gzip";
    return new Response(body.gzipped, { headers: responseHeaders });
  }
  return new Response(body.plain, { headers: responseHeaders });
};

// GET /api/projects/{name}/gen-ui-file?path=<项目根相对路径>
// 生成页 HTML(≤1MB + 路径双校验)。JSON 契约（shared GenUiFileResponse）——web
// fetchJson 直消费；CSP 不在此响应头：srcdoc 继承宿主 CSP（响应头对 srcdoc 无效），
// 真防线 = web 拼装层 meta 注入 + sandbox allow-scripts（见 gen-ui-widget-card.tsx）。
// 鉴权在前（fetch 主入口），错误细分只暴露给已认证 owner（同 mcp-ui-resource 裁定）。
// GET/PUT /api/projects/{name}/gen-ui-state?sessionId=<web 会话 id>
// 会话 widgetState 读写（双槽 ≤16KiB 硬闸在 service）。PUT body 整体覆盖写，粗闸
// 64KB 文本先行（防大 body 撑内存）再 JSON.parse。
const handleGenUiRoute = async (
  request: Request,
  url: URL,
  service: ProjectGenUiService,
): Promise<Response | undefined> => {
  const prefix = "/api/projects/";
  if (!url.pathname.startsWith(prefix)) return undefined;
  const rest = url.pathname.slice(prefix.length);
  const suffix = "/gen-ui-file";
  const isFile = rest?.endsWith(suffix);
  const stateSuffix = "/gen-ui-state";
  const isState = rest?.endsWith(stateSuffix);
  if (!isFile && !isState) return undefined;
  const encodedName = rest!.slice(0, -(isFile ? suffix : stateSuffix).length);
  if (encodedName.length === 0) return undefined;
  if (encodedName.includes("/")) return undefined;
  let projectName: string;
  try {
    projectName = decodeURIComponent(encodedName);
  } catch {
    return undefined;
  }

  try {
    if (isFile) {
      if (request.method !== "GET") return undefined;
      const filePath = url.searchParams.get("path") ?? "";
      const file = await service.readGenUiFile(projectName, filePath);
      // 纯 JSON 响应(shared GenUiFileResponse):即便直接打开也无脚本执行面。
      return Response.json({ mimeType: "text/html", html: file.html });
    }
    // gen-ui-state
    const sessionId = url.searchParams.get("sessionId") ?? "";
    if (sessionId.length === 0) {
      return jsonError("PROJECT_GEN_UI_INVALID", "sessionId is required", 400);
    }
    if (request.method === "GET") {
      const state = await service.readGenUiState(projectName, sessionId);
      return Response.json(state);
    }
    if (request.method === "PUT") {
      const raw = await request.text();
      if (raw.length > 64_000) {
        return jsonError("PROJECT_GEN_UI_INVALID", "Gen UI state body too large", 413);
      }
      const parsed: unknown = JSON.parse(raw);
      const saved = await service.saveGenUiState(projectName, sessionId, parsed);
      return Response.json(saved);
    }
    return undefined;
  } catch (error) {
    if (error instanceof ProjectGenUiError) {
      const status =
        error.code === "PROJECT_NOT_FOUND" || error.code === "PROJECT_FILE_NOT_FOUND"
          ? 404
          : error.code === "PROJECT_FS_ERROR"
            ? 500
            : 400;
      return jsonError(error.code, error.message, status);
    }
    if (error instanceof SyntaxError) {
      return jsonError("PROJECT_GEN_UI_INVALID", "Gen UI state body is not valid JSON", 400);
    }
    throw error;
  }
};

// POST /api/projects/{name}/mcp-hub-tools-call  body {name, arguments}
// web 宿主卡片反向 tools/call 的 api 代理(SEP-1865 阶段 4):hub 恒 loopback(浏览器
// 够不着)且真无状态(每请求新建 server+transport),经 HTTP 打 hub 需每请求
// initialize→tools/call 序列且实例不共享——api 与 hub 同进程共享 ProjectWikiService
// 单源,直调 service(同 handleWikiRoute 模式,「MCP 工具 producer 与 HTTP consumer
// 都调它」)。白名单 = app-callable 工具显式映射(卡片可调的 hub 工具面),未列入 → 404;
// 非法 body 的 name 落 "" 同样 miss。ui 门控同 mcp-ui-resource(404 不暴露原因),
// 鉴权在统一 /api/ token 守卫。
// 卡片反向 tools/call 的依赖面:wiki 恒在(runtime 装配守卫);gitDiff 可选(未注入时
// git 工具 handler 抛错——测试只注入 wiki 面时 git 卡不可调)。后续能力域在此扩展。
type HubAppToolDeps = {
  wiki: ProjectWikiService;
  gitDiff: ProjectGitDiffService | undefined;
  sessionRegistry: SessionRegistry | undefined;
  files: ProjectFilesService | undefined;
  canvas: ProjectCanvasService | undefined;
  projectsRoot: string;
  capabilitiesStore: McpCapabilitiesStore;
};

const hubWikiReadTool = async (
  deps: HubAppToolDeps,
  project: string,
  args: Record<string, unknown>,
) => {
  const slug = typeof args.slug === "string" ? args.slug : "";
  const page = await deps.wiki.readPage(project, slug);
  return {
    content: [{ type: "text", text: JSON.stringify(page) }],
    structuredContent: wikiPageStructuredContent(page),
  };
};

const HUB_APP_TOOLS: Record<
  string,
  (deps: HubAppToolDeps, project: string, args: Record<string, unknown>) => Promise<unknown>
> = {
  // 渐进式披露批改名(去 pages):wiki_read 为现名;旧键保留同一 handler——
  // 历史会话卡片里烧进模板的刷新请求仍可能用旧名,不降级。
  wiki_read: hubWikiReadTool,
  wiki_read_page: hubWikiReadTool,
  git_status: async (deps, project) => {
    if (!deps.gitDiff) {
      throw new Error("Git service unavailable");
    }
    const list = await deps.gitDiff.listDiff(project);
    if (!list.repository) {
      return {
        content: [{ type: "text", text: "Project is not a Git repository" }],
      };
    }
    return {
      content: [{ type: "text", text: JSON.stringify(list) }],
      structuredContent: gitStatusStructuredContent(list),
    };
  },
  session_overview: async (deps, project) => {
    if (!deps.sessionRegistry) {
      throw new Error("Session registry unavailable");
    }
    const candidates = await deps.sessionRegistry.listAllCandidates();
    const sc = sessionOverviewStructuredContent(project, candidates);
    return {
      content: [{ type: "text", text: JSON.stringify(sc) }],
      structuredContent: sc,
    };
  },
  read_file: async (deps, project, args) => {
    if (!deps.files) {
      throw new Error("Files service unavailable");
    }
    const path = typeof args.path === "string" ? args.path : "";
    const preview = await deps.files.previewFile(project, path);
    if (preview.type !== "text") {
      // image/unsupported/too_large 不进卡(web kind 守卫不命中 → 通用 MCP 卡)。
      return { content: [{ type: "text", text: filePreviewFallbackText(preview) }] };
    }
    const sc = filePreviewStructuredContent(preview);
    return {
      content: [{ type: "text", text: JSON.stringify(sc) }],
      structuredContent: sc,
    };
  },
  project_settings: async (deps, project) => {
    // 与 hub 侧 registerSettingsTools 同款降级语义(readSettingsPreviewData 共用)。
    const { capabilities, servers } = await readSettingsPreviewData(
      deps.projectsRoot,
      deps.capabilitiesStore,
      project,
    );
    const sc = settingsPreviewStructuredContent(project, capabilities, servers);
    return {
      content: [{ type: "text", text: JSON.stringify(sc) }],
      structuredContent: sc,
    };
  },
  git_log: async (deps, project, args) => {
    if (!deps.gitDiff) {
      throw new Error("Git service unavailable");
    }
    // 卡契约同 hub 侧 registerTool:默认 10 上限 50(schema 同款)。
    const limit =
      typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 50)
        : 10;
    const log = await deps.gitDiff.listCommits(project, undefined, limit);
    return {
      content: [{ type: "text", text: JSON.stringify(log) }],
      structuredContent: gitLogStructuredContent(log),
    };
  },
  // 画布四工具（M2.1）：与 hub 侧 registerCanvasTools 同契约（直调 service）。
  // structuredContent 走 {full:true}——这里是卡片反向通道（web 宿主 REST 代理）,
  // 不经 CLI 消息,若过 48KiB 降摘要,模板 truncated→read_scene→又 truncated 会
  // 死循环;48KiB 闸只管 hub 侧（agent 消费面）。
  create_diagram: async (deps, project, args) => {
    if (!deps.canvas) {
      throw new Error("Canvas service unavailable");
    }
    const scene = await deps.canvas.createDiagram(project, {
      title: args.title,
      elements: args.elements,
    });
    return {
      content: [{ type: "text", text: JSON.stringify(scene) }],
      structuredContent: canvasSceneStructuredContent(scene, { full: true }),
    };
  },
  read_scene: async (deps, project, args) => {
    if (!deps.canvas) {
      throw new Error("Canvas service unavailable");
    }
    const scene = await deps.canvas.readScene(
      project,
      typeof args.id === "string" ? args.id : "",
      args.elementIds,
    );
    return {
      content: [{ type: "text", text: JSON.stringify(scene) }],
      structuredContent: canvasSceneStructuredContent(scene, { full: true }),
    };
  },
  apply_operations: async (deps, project, args) => {
    if (!deps.canvas) {
      throw new Error("Canvas service unavailable");
    }
    const scene = await deps.canvas.applyOperations(
      project,
      typeof args.id === "string" ? args.id : "",
      {
        operations: args.operations,
        expectedRevision: args.expectedRevision,
        operationId: args.operationId,
      },
    );
    return {
      content: [{ type: "text", text: JSON.stringify(scene) }],
      structuredContent: canvasSceneStructuredContent(scene, { full: true }),
    };
  },
  export_diagram: async (deps, project, args) => {
    if (!deps.canvas) {
      throw new Error("Canvas service unavailable");
    }
    const exported = await deps.canvas.exportDiagram(
      project,
      typeof args.id === "string" ? args.id : "",
      { expectedRevision: args.expectedRevision },
    );
    return {
      content: [{ type: "text", text: JSON.stringify(exported) }],
    };
  },
  // 画布卡用户编辑回存（仅 web 卡片链；hub/agent 侧不注册——agent 改画布走
  // apply_operations 的按元素寻址语义,全量快照替换是页面编辑形态）。
  commit_scene: async (deps, project, args) => {
    if (!deps.canvas) {
      throw new Error("Canvas service unavailable");
    }
    const scene = await deps.canvas.commitScene(
      project,
      typeof args.id === "string" ? args.id : "",
      {
        elements: args.elements,
        expectedRevision: args.expectedRevision,
        operationId: args.operationId,
      },
    );
    return {
      content: [{ type: "text", text: JSON.stringify(scene) }],
      structuredContent: canvasSceneStructuredContent(scene, { full: true }),
    };
  },
};

const handleMcpHubToolsCallRoute = async (
  request: Request,
  url: URL,
  projectsRoot: string,
  deps: HubAppToolDeps,
): Promise<Response | undefined> => {
  if (request.method !== "POST") return undefined;
  const prefix = "/api/projects/";
  if (!url.pathname.startsWith(prefix)) return undefined;
  const rest = url.pathname.slice(prefix.length);
  const infix = "/mcp-hub-tools-call";
  if (!rest.endsWith(infix)) return undefined;
  const encodedName = rest.slice(0, -infix.length);
  if (encodedName.length === 0 || encodedName.includes("/")) return undefined;
  let projectName: string;
  try {
    projectName = decodeURIComponent(encodedName);
  } catch {
    return undefined;
  }
  let body: { name?: unknown; arguments?: unknown } = {};
  try {
    body = (await request.json()) as { name?: unknown; arguments?: unknown };
  } catch {
    // 非法 JSON → body 空对象 → name "" → 白名单 miss 404。
  }
  const toolName = typeof body.name === "string" ? body.name : "";
  const toolArgs =
    typeof body.arguments === "object" && body.arguments !== null
      ? (body.arguments as Record<string, unknown>)
      : {};
  // hasOwnProperty 守卫同 ui-resource(原型链键不透,security-review 2026-10-20)。
  const handler = Object.prototype.hasOwnProperty.call(HUB_APP_TOOLS, toolName)
    ? HUB_APP_TOOLS[toolName]
    : undefined;
  if (!handler) {
    return jsonError("PROJECT_FILE_NOT_FOUND", `Unknown app tool: ${toolName}`, 404);
  }
  try {
    // 与 ui-resource 同款：先过 project resolver 再读内部状态（已有记录时 store 不自校验）。
    await resolveProjectPath(projectsRoot, projectName);
    const capabilities = await deps.capabilitiesStore.get(projectName);
    if (capabilities.ui !== true) {
      return jsonError("PROJECT_FILE_NOT_FOUND", "MCP ui capability is disabled", 404);
    }
  } catch {
    // project 不存在 / 路径越界 / 状态文件不可写 → 404(不暴露具体原因,与 hub 同原则)。
    return jsonError("PROJECT_NOT_FOUND", "Project not found", 404);
  }
  try {
    const result = await handler(deps, projectName, toolArgs);
    return Response.json(result);
  } catch (error) {
    if (error instanceof ProjectWikiError) {
      return projectWikiErrorResponse(error);
    }
    if (error instanceof ProjectGitDiffError) {
      return projectGitDiffErrorResponse(error);
    }
    if (error instanceof ProjectFilesError) {
      return projectFilesErrorResponse(error);
    }
    if (error instanceof ProjectCanvasError) {
      return projectCanvasErrorResponse(error);
    }
    throw error;
  }
};

type ProjectGitDiffPathMatch = {
  projectName: string;
  kind:
    | "file"
    | "diff"
    | "branches"
    | "log"
    | "aheadBehind"
    | "compare"
    | "compareFile"
    | "commit"
    | "discard"
    | "push";
};

const matchProjectGitDiffPath = (pathname: string): ProjectGitDiffPathMatch | undefined => {
  const prefix = "/api/projects/";

  if (!pathname.startsWith(prefix)) {
    return undefined;
  }

  const rest = pathname.slice(prefix.length);
  // 长 suffix 在前（/git/diff/file 先于 /git/diff），避免短 suffix 误匹配前缀。
  const suffixes: { suffix: string; kind: ProjectGitDiffPathMatch["kind"] }[] = [
    { suffix: "/git/compare/file", kind: "compareFile" },
    { suffix: "/git/compare", kind: "compare" },
    { suffix: "/git/commit", kind: "commit" },
    { suffix: "/git/diff/file", kind: "file" },
    { suffix: "/git/diff", kind: "diff" },
    // v1.4 批5 Git 写操作：discard = 03m3 放弃更改（POST）；commit 写操作复用
    // /git/commit suffix 靠 method 分流（GET = 提交详情只读）。
    { suffix: "/git/discard", kind: "discard" },
    // 2026-12 上游分组批：推送（POST-only，确认弹层后执行）。
    { suffix: "/git/push", kind: "push" },
    { suffix: "/git/branches", kind: "branches" },
    { suffix: "/git/log", kind: "log" },
    { suffix: "/git/ahead-behind", kind: "aheadBehind" },
  ];
  const matched = suffixes.find((entry) => rest.endsWith(entry.suffix));

  if (!matched) {
    return undefined;
  }

  const encodedName = rest.slice(0, -matched.suffix.length);

  if (encodedName.length === 0 || encodedName.includes("/")) {
    return undefined;
  }

  const projectName = decodeProjectName(encodedName);

  if (!projectName) {
    return undefined;
  }

  return { projectName, kind: matched.kind };
};

type ProjectFilesPathMatch = {
  projectName: string;
  delete: boolean;
  mkdir: boolean;
  create: boolean;
  preview: boolean;
  rename: boolean;
  save: boolean;
  search: boolean;
  upload: boolean;
  uploadChunk: boolean;
  uploadComplete: boolean;
};

const matchProjectFilesPath = (pathname: string): ProjectFilesPathMatch | undefined => {
  const prefix = "/api/projects/";

  if (!pathname.startsWith(prefix)) {
    return undefined;
  }

  const suffix = pathname.slice(prefix.length);
  // 分块端点（upload-chunk / upload-complete）先归一回 /files/upload 再走统一提取链：
  // 三者互斥（`-chunk`/`-complete` 尾缀不满足 endsWith `/files/upload`），chunk 标志独立返回。
  const isUploadChunk = suffix.endsWith("/files/upload-chunk");
  const isUploadComplete = suffix.endsWith("/files/upload-complete");
  const uploadSuffix = "/files/upload";
  const pathForName = isUploadChunk
    ? suffix.slice(0, -"/files/upload-chunk".length) + uploadSuffix
    : isUploadComplete
      ? suffix.slice(0, -"/files/upload-complete".length) + uploadSuffix
      : suffix;
  const renameSuffix = "/files/rename";
  const deleteSuffix = "/files/delete";
  const mkdirSuffix = "/files/mkdir";
  const createSuffix = "/files/create";
  const previewSuffix = "/files/preview";
  const saveSuffix = "/files/save";
  const searchSuffix = "/files/search";
  const filesSuffix = "/files";
  const encodedName = pathForName.endsWith(renameSuffix)
    ? pathForName.slice(0, -renameSuffix.length)
    : pathForName.endsWith(deleteSuffix)
      ? pathForName.slice(0, -deleteSuffix.length)
      : pathForName.endsWith(mkdirSuffix)
        ? pathForName.slice(0, -mkdirSuffix.length)
        : pathForName.endsWith(createSuffix)
          ? pathForName.slice(0, -createSuffix.length)
          : pathForName.endsWith(uploadSuffix)
            ? pathForName.slice(0, -uploadSuffix.length)
            : pathForName.endsWith(previewSuffix)
              ? pathForName.slice(0, -previewSuffix.length)
              : pathForName.endsWith(saveSuffix)
                ? pathForName.slice(0, -saveSuffix.length)
                : pathForName.endsWith(searchSuffix)
                  ? pathForName.slice(0, -searchSuffix.length)
                  : pathForName.endsWith(filesSuffix)
                    ? pathForName.slice(0, -filesSuffix.length)
                    : undefined;

  if (encodedName === undefined || encodedName.length === 0 || encodedName.includes("/")) {
    return undefined;
  }

  const projectName = decodeProjectName(encodedName);

  if (!projectName) {
    return undefined;
  }

  return {
    projectName,
    delete: pathForName.endsWith(deleteSuffix),
    mkdir: pathForName.endsWith(mkdirSuffix),
    create: pathForName.endsWith(createSuffix),
    preview: pathForName.endsWith(previewSuffix),
    rename: pathForName.endsWith(renameSuffix),
    save: pathForName.endsWith(saveSuffix),
    search: pathForName.endsWith(searchSuffix),
    upload: !isUploadChunk && !isUploadComplete && pathForName.endsWith(uploadSuffix),
    uploadChunk: isUploadChunk,
    uploadComplete: isUploadComplete,
  };
};

type ProjectFilesRawPathMatch = {
  projectName: string;
  filePath: string;
};

// 03z 冲突三选的表单字段归一：非法/缺省值 → undefined（维持 409 硬拒语义）。
const normalizeUploadConflict = (
  raw: FormDataEntryValue | null,
): UploadConflictPolicy | undefined =>
  raw === "overwrite" || raw === "keepBoth" ? raw : undefined;

const matchProjectFilesRawPath = (pathname: string): ProjectFilesRawPathMatch | undefined => {
  const prefix = "/api/projects/";

  if (!pathname.startsWith(prefix)) {
    return undefined;
  }

  const suffix = pathname.slice(prefix.length);
  const rawInfix = "/files/raw/";
  const rawIdx = suffix.indexOf(rawInfix);

  if (rawIdx === -1) {
    return undefined;
  }

  const encodedName = suffix.slice(0, rawIdx);

  if (encodedName.length === 0 || encodedName.includes("/")) {
    return undefined;
  }

  const projectName = decodeProjectName(encodedName);

  if (!projectName) {
    return undefined;
  }

  const filePath = decodeURIComponent(suffix.slice(rawIdx + rawInfix.length));

  return { projectName, filePath };
};

const projectGitDiffErrorResponse = (error: ProjectGitDiffError) => {
  if (error.code === "PROJECT_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_GIT_NOT_REPOSITORY") {
    return jsonError(error.code, error.message, 400);
  }

  if (error.code === "PROJECT_GIT_UNAVAILABLE" || error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }

  return jsonError(error.code, error.message, 400);
};

// v1.4 批5：Git 写操作错误映射（404 项目不存在 / 500 Git 不可用或 FS 故障 / 400 其余
// 校验失败：message 非法、nothing-to-commit、identity 缺失、变更集外路径、放弃失败）。
const projectGitWriteErrorResponse = (error: ProjectGitWriteError) => {
  if (error.code === "PROJECT_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_GIT_UNAVAILABLE" || error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }

  // 推送失败（远端不可达 / 认证失败 / 非快进拒绝）不是客户端请求非法，502 更准确；
  // 客户端按 error.code 分流，不依赖状态码。
  if (error.code === "PROJECT_GIT_PUSH_FAILED") {
    return jsonError(error.code, error.message, 502);
  }

  return jsonError(error.code, error.message, 400);
};

const projectFilesErrorResponse = (error: ProjectFilesError) => {
  if (error.code === "PROJECT_NOT_FOUND" || error.code === "PROJECT_FILE_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_FILE_UPLOAD_TOO_LARGE") {
    // 413 Content Too Large：超限是客户端可修正的请求错误，500 误导（前端错误细分也靠它）。
    return jsonError(error.code, error.message, 413);
  }

  if (
    error.code === "PROJECT_FS_ERROR" ||
    error.code === "PROJECT_FILE_UPLOAD_FAILED" ||
    error.code === "PROJECT_FILE_RENAME_FAILED" ||
    error.code === "PROJECT_FILE_DELETE_FAILED" ||
    error.code === "PROJECT_FILE_SAVE_FAILED"
  ) {
    return jsonError(error.code, error.message, 500);
  }

  if (error.code === "PROJECT_FILE_TARGET_EXISTS") {
    return jsonError(error.code, error.message, 409);
  }

  return jsonError(error.code, error.message, 400);
};

/**
 * 上传预检（全部上传路由共用）：content-length 超过「上限 + multipart 开销余量」即在
 * formData() 全量接收前直接 413，免整段 body 传输。头缺失/非数字（chunked）跳过走原路径，
 * 由 writeUpload 的大小校验兜底；multipart body 恒 ≥ 文件本体，故不会漏判真超限。
 * limit 可调（分块单块路由传 UPLOAD_CHUNK_SIZE_BYTES），缺省 = 整文件上限。
 */
const rejectOversizedUpload = (request: Request, limit = UPLOAD_FILE_LIMIT_BYTES) => {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit + UPLOAD_MULTIPART_OVERHEAD_ALLOWANCE) {
    return jsonError(
      "PROJECT_FILE_UPLOAD_TOO_LARGE",
      `File exceeds upload size limit of ${UPLOAD_FILE_LIMIT_BYTES / (1024 * 1024)} MiB`,
      413,
    );
  }
  return null;
};

/**
 * 上传诊断日志（2026-11-06 真机「边缘已收齐 / 服务器未收完」定位）：每个上传入口记录
 * 进入 + declaredLen、body 接收耗时（formData 完成点 = origin 实际收完 body 的时刻）、
 * 处理总耗时。一次真机复现即可读出时间花在哪一层（边缘缓冲 vs origin 接收 vs 处理）。
 */
const uploadLog = (event: string, detail: string) => {
  console.log(`[upload] ${event} ${detail}`);
};

const projectPagesErrorResponse = (error: ProjectPagesError) => {
  if (error.code === "PROJECT_NOT_FOUND" || error.code === "PROJECT_FILE_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }

  // PATH_OUTSIDE_ROOT（含 symlink 逃逸）、PAGES_CONFIG_INVALID、PAGES_ROOT_CONFLICT、
  // PROJECT_NAME_INVALID、PROJECT_TARGET_INVALID → 400。
  return jsonError(error.code, error.message, 400);
};

// /p/ serve 面错误页（2026-11-08 用户真机反馈）：公开面消费者是浏览器访客，错误一律
// pages serve 面统一 CSP：允许同源嵌入（app 内预览层 iframe），拒外站滥用嵌入
//（security review 2026-11-10 P2）。app shell 反向用 'none'（static-web.ts /
// preview 中间件）——clickjacking 面价值更高。
const PAGES_SERVE_CSP_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'self'",
} as const;

// HTML 页而非裸 JSON（{"error":{...}} 对访客不可读——默认根指向的 site/ 未建时点击
// 预览即触发）。config 端点（isConfig，UI 消费）保持 JSON。页面无外部资源（访客
// 上下文没有 /assets）；不回显 error.message（PATH_OUTSIDE_ROOT 等的 message 含
// 服务端路径细节，不泄露给公开面）。
const pagesServeErrorPage = (status: number, heading: string, detail: string): string =>
  `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#020617;color:#e2e8f0;font-family:system-ui,-apple-system,"PingFang SC",sans-serif}
main{text-align:center;padding:2rem}
code{font-size:3rem;font-weight:600;color:#64748b;display:block;margin-bottom:.75rem}
p{margin:.25rem 0;color:#94a3b8}
</style>
</head>
<body><main><code>${status}</code><p>${heading}</p><p>${detail}</p></main></body>
</html>`;

const pagesServeErrorResponse = (error: ProjectPagesError): Response => {
  if (error.code === "PROJECT_FILE_NOT_FOUND") {
    return new Response(
      pagesServeErrorPage(404, "页面不存在", "该路径还没有内容，或内容尚未发布"),
      {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8", ...PAGES_SERVE_CSP_HEADERS },
      },
    );
  }
  if (error.code === "PROJECT_NOT_FOUND") {
    return new Response(pagesServeErrorPage(404, "页面不存在", "项目不存在或已被移除"), {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8", ...PAGES_SERVE_CSP_HEADERS },
    });
  }
  if (error.code === "PROJECT_FS_ERROR") {
    return new Response(pagesServeErrorPage(500, "服务暂时不可用", "请稍后重试"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8", ...PAGES_SERVE_CSP_HEADERS },
    });
  }
  return new Response(pagesServeErrorPage(400, "请求无效", "无法处理该请求"), {
    status: 400,
    headers: { "Content-Type": "text/html; charset=utf-8", ...PAGES_SERVE_CSP_HEADERS },
  });
};

const projectErrorResponse = (error: ProjectServiceError) => {
  if (error.code === "PROJECT_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }

  if (error.code === "PROJECT_CONFLICT") {
    return jsonError(error.code, error.message, 409);
  }

  if (error.code === "PROJECT_FS_ERROR" || error.code === "PROJECT_DELETE_FAILED") {
    return jsonError(error.code, error.message, 500);
  }

  return jsonError(error.code, error.message, 400);
};

const sessionNamePrefix = process.env.AGENTS_REMOTE_SESSION_PREFIX ?? "ar";
const isClaudeSessionName = (sessionName: string) =>
  // 旧前缀 ar-agent-claude2- 兼容：claude2 → claude 改名后存量会话的 runtimeKey 仍是旧段，
  // 靠此分支保持 attach/close 可达（新会话统一新前缀）。
  sessionName.startsWith(`${sessionNamePrefix}-agent-claude-`) ||
  sessionName.startsWith(`${sessionNamePrefix}-agent-claude2-`);
// ACP 会话 runtimeKey 段（createRuntimeKey 的 provider 段 = "acp"）；进程内 runtime，
// 存量兼容无需旧前缀。
const isAcpSessionName = (sessionName: string) =>
  sessionName.startsWith(`${sessionNamePrefix}-agent-acp-`);
// codex 会话 runtimeKey 段（provider 段 = "codex"）。**前缀只判 provider 家族**——
// app-server 直连与存量 tmux 透传共用同段；分流按 codexThreadId 有无（见 runtime.exists）。
const isCodexSessionName = (sessionName: string) =>
  sessionName.startsWith(`${sessionNamePrefix}-agent-codex-`);
// pi 会话 runtimeKey 段（provider 段 = transport = "pi"，`ar-agent-pi-…`）。进程内 RPC
// 子进程存活面；无存量 tmux 透传（双模式 terminal 走 agent-tui 的 pi 分支，M4）。
const isPiSessionName = (sessionName: string) =>
  sessionName.startsWith(`${sessionNamePrefix}-agent-pi-`);

export const startApi = async () => {
  const config = await loadConfig();
  const runtimePaths = await ensureRuntimePaths(resolveRuntimePaths());

  const tokenSecretPath = join(runtimePaths.stateDir, "token-secret");
  let tokenSecret: string;
  try {
    tokenSecret = await readFile(tokenSecretPath, "utf8");
  } catch {
    tokenSecret = randomBytes(32).toString("base64url");
    await writeFile(tokenSecretPath, tokenSecret, { mode: 0o600 });
  }

  const auth = new AuthService({
    appPassword: config.appPassword,
    tokenSecret,
    tokenTtlMs: config.tokenTtlHours * 3600 * 1000,
  });
  await migrateLegacyUserFiles();
  const settingsStore = new SettingsStore();
  const stateStore = new StateStore();
  const tmuxRuntime = new TmuxRuntime(runtimePaths.runtimeDir);
  const agentRuntime = new AgentRuntime(tmuxRuntime);
  // stateDir：queues/（重启重物化）；runtimeDir：claude-stderr/（易失日志）。
  const claudeRuntime = new ClaudeRuntime(
    runtimePaths.stateDir,
    settingsStore,
    config.mcpPort,
    runtimePaths.runtimeDir,
  );
  // ACP provider 运行时（Phase 1 PoC）：spawn `omp acp` + 官方 SDK 建连，帧透传进
  // PiSessionRelay。stderr 日志在 runtimeDir/acp-stderr/。凭据走 resolveAcpCredentials
  // 回退链（acp 切片 → claude 激活预设，每次 spawn 前读、热更新即时生效；apiKey 只在
  // buildAcpSpawnEnv 写进 env，不进日志）。
  const acpRuntime = new AcpRuntime({
    runtimeDir: runtimePaths.runtimeDir,
    resolveCredentials: async (provider) =>
      resolveAcpCredentials(await settingsStore.read(), provider),
  });
  // codex app-server 直连运行时（codex 一等 provider 批）：每会话一个 `codex app-server`
  // 进程，JSON-RPC over stdio（协议绑定在 codex-generated/，帧族 codex_*）。codex-home/
  // （凭据）在 stateDir，stderr 日志在 runtimeDir/codex-stderr/。存量 tmux codex 会话不经
  // 此 runtime（codexThreadId 判据分流）。凭据走 settings codex 切片（每次 spawn 前读、
  // 热更新即时生效；apiKey 只进 spawn env，不进日志）。
  const codexRuntime = new CodexRuntime(
    runtimePaths.stateDir,
    ["codex", "app-server"],
    async () => (await settingsStore.read()).runtimes.codex,
    config.mcpPort,
    runtimePaths.runtimeDir,
  );
  // pi provider 运行时（RPC 子进程）：每会话一个 `node <pi-cli> --mode rpc`，JSONL over
  // stdio（协议见 pi-agent-runtime.ts 头注释）。扩展目录共享用户 `~/.pi/agent`——登录/
  // 扩展/skills/历史与终端 pi 一致；测试用 AGENTS_REMOTE_PI_AGENT_DIR 隔离。
  const piAgentRuntime = new PiAgentRuntime();
  const projectWikiService = new ProjectWikiService(config.projectsRoot);
  // 能力域开关的 ar-hub 内部状态（渐进式披露批）：hub 注册面、ui:// 与 app-tools HTTP
  // 门控、gen-ui 服务、项目删除级联共用同一实例。
  const mcpCapabilitiesStore = new McpCapabilitiesStore({ projectsRoot: config.projectsRoot });
  // 画布四工具数据源（hub MCP 面 + web 卡片 tools/call 面共用同一 service 实例）。
  const projectCanvasService = new ProjectCanvasService(config.projectsRoot);
  const claudePermissionModes = await parseClaudePermissionModes();
  // 回填 profile 白名单（security-review P2-2）：只打日志不赋值会让 REST/admin 的
  // mode 白名单恒走 fallback 表、CLI 新词表项永远进不来。
  setClaudePermissionModes(claudePermissionModes);
  console.log(`[startup] Claude permission modes: ${claudePermissionModes.join(", ")}`);
  // 双模式编排（agent-tui）：runtime 分发（exists/close）要按会话形态落 tmux/headless，
  // 而编排器自身依赖 approvalCenter（在其后装配）——先声明、后赋值，闭包内引用。
  let agentTui: AgentTuiController | undefined;
  const runtime: RuntimeResources = {
    exists: async (sessionName) => {
      if (isClaudeSessionName(sessionName)) {
        // 双模式（agent-tui）：terminal 形态的 claude 会话存活面在 tmux pane（headless
        // 进程已让位），探活要落 tmuxRuntime；chat 形态照旧进程内存活。
        if ((await sessionRegistry.getAgentModeByRuntimeKey(sessionName)) === "terminal") {
          return tmuxRuntime.exists(sessionName);
        }
        return claudeRuntime.exists(sessionName);
      }
      if (isAcpSessionName(sessionName)) return acpRuntime.exists(sessionName);
      if (isCodexSessionName(sessionName)) {
        // codex 双形态：带 codexThreadId = app-server 直连（进程内存活）；无 = 存量 tmux
        // 透传（pane 探活，直至自然消亡）。
        if (await sessionRegistry.getCodexThreadIdByRuntimeKey(sessionName)) {
          return codexRuntime.exists(sessionName);
        }
        return tmuxRuntime.exists(sessionName);
      }
      if (isPiSessionName(sessionName)) {
        // pi 双形态（M4）：terminal 形态的存活面在 tmux pane（RPC 子进程已让位）。
        if ((await sessionRegistry.getAgentModeByRuntimeKey(sessionName)) === "terminal") {
          return tmuxRuntime.exists(sessionName);
        }
        return piAgentRuntime.exists(sessionName);
      }
      return tmuxRuntime.exists(sessionName);
    },
    close: async (sessionName) => {
      if (isClaudeSessionName(sessionName)) {
        if ((await sessionRegistry.getAgentModeByRuntimeKey(sessionName)) === "terminal") {
          // terminal 形态关停：headless 内存清理（silent——会话在关，不广播 closed）+
          // tmux pane 关停 + watcher/状态文件清理。
          await claudeRuntime.close(sessionName, { silent: true });
          agentTui?.teardownTerminal(sessionName);
          return tmuxRuntime.close(sessionName);
        }
        return claudeRuntime.close(sessionName);
      }
      if (isAcpSessionName(sessionName)) {
        return acpRuntime.close(sessionName);
      }
      if (isCodexSessionName(sessionName)) {
        // 分流判据同 exists：直连态杀 app-server 进程；存量 tmux 关 pane。直连态也可能
        // 有残留 tmux pane（存量会话经 codex-stream 连接升级成直连后 threadId 回写，
        // 原 pane 未随之关闭）——codexRuntime.close 后对 tmux 侧兜底再关，防孤儿 pane
        //（code review P2-8；close 低频，多一次 exists 探测可接受）。
        if (await sessionRegistry.getCodexThreadIdByRuntimeKey(sessionName)) {
          await codexRuntime.close(sessionName);
          if (await tmuxRuntime.exists(sessionName)) {
            await tmuxRuntime.close(sessionName);
          }
          return;
        }
        return tmuxRuntime.close(sessionName);
      }
      if (isPiSessionName(sessionName)) {
        // terminal 形态：RPC 侧 close 是 no-op，pane 才是真实存活面——两路都关；chat 形态
        // 也对 tmux 兜底探测一次（切换异常残留 pane 防孤儿，同 codex P2-8 理由）。
        const mode = await sessionRegistry.getAgentModeByRuntimeKey(sessionName);
        await piAgentRuntime.close(sessionName);
        if (mode === "terminal" || (await tmuxRuntime.exists(sessionName))) {
          await tmuxRuntime.close(sessionName);
        }
        return;
      }
      return tmuxRuntime.close(sessionName);
    },
    startAgent: (metadata) => {
      if (metadata.provider === "claude") {
        return claudeRuntime.startAgent(metadata);
      }
      // codex app-server 直连：无 threadId = thread/start（新建），有 = thread/resume
      //（恢复）。ensureRunning 内分流；存量 tmux codex 不会再经 createAgentSession，此
      // 分支的 thread/start 仅新建路径可达。
      if (metadata.provider === "codex") {
        return codexRuntime.startAgent(metadata);
      }
      if (metadata.provider === "pi") {
        // RPC 子进程直拉（`--session-id` 精确恢复 / 首次创建）；扩展目录共享用户
        // `~/.pi/agent`（测试可 AGENTS_REMOTE_PI_AGENT_DIR 隔离）。
        return piAgentRuntime.startAgent(metadata);
      }
      // 按 transport 家族分流（provider 是 CLI 名，omp/claude/codex；ACP 类 CLI 共享此分支）。
      if (metadata.provider && getAgentProviderProfile(metadata.provider)?.transport === "acp") {
        return acpRuntime.startAgent({
          sessionId: metadata.id,
          runtimeKey: metadata.runtimeKey,
          provider: metadata.provider,
          projectPath: metadata.projectPath,
          acpSessionId: metadata.acpSessionId,
        });
      }
      return agentRuntime.startAgent(metadata);
    },
    startTerminal: (metadata) => tmuxRuntime.startTerminal(metadata),
    capture: (sessionName) => tmuxRuntime.capture(sessionName),
    attach: (sessionName, onData, onError, opts) =>
      tmuxRuntime.attach(sessionName, onData, onError, opts),
    // 批量探活：合并 tmux list-sessions（terminal + 非 claude agent）与 claude/acp/codex 进程内存活集合。
    // 1 次 list-sessions + 3 次进程内遍历，替代 M 次 has-session。供 SessionRegistry.getAliveKeys。
    listAliveRuntimeKeys: async () => {
      const [tmuxKeys, claudeKeys, acpKeys, codexKeys] = await Promise.all([
        tmuxRuntime.listAliveRuntimeKeys(),
        claudeRuntime.listAliveRuntimeKeys(),
        acpRuntime.listAliveRuntimeKeys(),
        codexRuntime.listAliveRuntimeKeys(),
      ]);
      return new Set([
        ...tmuxKeys,
        ...claudeKeys,
        ...acpKeys,
        ...codexKeys,
        ...piAgentRuntime.listAliveRuntimeKeys(),
      ]);
    },
  };
  const sessionRegistry = new SessionRegistry({ stateDir: runtimePaths.stateDir, runtime });
  // chat 会话元数据持久目录：~/.agents-remote/chat-sessions/（跨重启保留；与 pi
  // SessionManager JSONL 历史同持久语义，设计 docs/design-v1/workbench-views.md §3.1）。
  const chatSessionsDir = resolve(homedir(), ".agents-remote/chat-sessions");
  const chatSessionRegistry = new ChatSessionRegistry({ sessionsDir: chatSessionsDir });
  const streamController = new SessionStreamController(runtime, sessionRegistry);
  // Turn 级 checkpoint 装配（T3 学习点③）：refs 单源捕获服务 + turn 编排，注入 runtime
  //（stdout uuid 采集 / result 收口 / respawn 清理）与 stream controller（上行 user 帧）。
  const checkpointService = new CheckpointService();
  const turnCheckpointer = new TurnCheckpointer({ checkpoints: checkpointService });
  claudeRuntime.setTurnCheckpointer(turnCheckpointer);
  // gen-ui skill 交付的门控数据源（渐进式披露批）。
  claudeRuntime.setCapabilitiesStore(mcpCapabilitiesStore);
  const claudeStreamController = new ClaudeStreamController(
    claudeRuntime,
    runtime,
    sessionRegistry,
    turnCheckpointer,
  );
  // pi chat 运行时：进程内 AgentSession，懒启动（首次 WS open）。cwd=PROJECTS_ROOT，
  // agentDir 隔离在 ~/.agents-remote/pi-agent（决策 7/9）。apiKey 内存覆盖不落盘。
  const piRuntime = new PiRuntime({
    settingsStore,
    baseDir: resolve(homedir(), ".agents-remote"),
    chatSessionsDir,
    defaultCwd: config.projectsRoot,
  });
  const piStreamController = new PiStreamController(piRuntime, chatSessionRegistry);
  // acp sessionId backfill（session/new 返回后回写 metadata；API 重启 loadSession 恢复靠它）
  // + 活动 bump（真实 update 唯一入口，loadSession 回放不经它——镜像 claude processStdoutLine）。
  acpRuntime.setOnAcpSessionId((sessionId, acpSessionId) => {
    void sessionRegistry.setAcpSessionId(sessionId, acpSessionId);
  });
  acpRuntime.setOnActivity((sessionId) => {
    void sessionRegistry.recordActivity(sessionId);
  });
  const acpStreamController = new AcpStreamController(acpRuntime);

  claudeRuntime.setOnSystemInit((sessionId, _runtimeKey, claudeSessionId, model) => {
    void sessionRegistry.setClaudeSessionId(sessionId, claudeSessionId, model);
  });
  claudeRuntime.setOnModelChange((sessionId, model) => {
    void sessionRegistry.setModel(sessionId, model);
  });
  claudeRuntime.setOnPermissionModeChange((sessionId, permissionMode) => {
    void sessionRegistry.setPermissionMode(sessionId, permissionMode);
  });
  // Post-hook for /reload-skills: on a successful reload, broadcast
  // skill_catalog_changed to current subscribers so clients invalidate + re-fetch
  // the REST catalog. Broadcast-only (no payload) — the client's REST fetch is
  // authoritative, so the server needn't re-scan here. See docs/design-v1/
  // message-replay.md 「命令后置处理框架」.
  claudeRuntime.setOnSkillReload((sessionName) => {
    claudeRuntime.injectServerLine(
      sessionName,
      JSON.stringify({ type: "system", subtype: "skill_catalog_changed" }),
    );
  });
  // 真实新 stdout 行 → bump updatedAt（「上次活跃时间」）。recordActivity 分钟截断，同分钟短路。
  claudeRuntime.setOnActivity((sessionId) => {
    void sessionRegistry.recordActivity(sessionId);
  });
  // M5-b 审批中心（§6.4）：runtime 广播 can_use_tool 登记 + turn 收口；会话内托盘应答经
  // 控制器转发时同步注销（同一 stdin 管道的两条应答入口共用一个登记表）。
  const approvalCenter = new ApprovalCenter(claudeRuntime, sessionRegistry);
  // 会话壳统一推送（壳/内容分离）：registry 变更（状态机/mode/rename/close 经
  // patchMetadata/create/remove 单入口）→ hub 全量快照合并广播。runtime 层零感知。
  const sessionShellHub = new SessionShellHub(sessionRegistry);
  sessionRegistry.onMetadataChanged = () => sessionShellHub.scheduleBroadcast();
  // 队列重物化（#11 重启恢复）：metadata 删除级联清队列盘面（会话没了盘面必须清）+
  // boot 孤儿 GC（盘面残留但 metadata 已无——含钩子上线前的历史残留；listAllCandidates
  // 先 ensureLoaded 再探活，dead metadata 的 removeMetadata 已先行级联清）。
  sessionRegistry.onMetadataRemoved = (sessionId) =>
    removeSessionQueue(runtimePaths.stateDir, sessionId);
  void sessionRegistry
    .listAllCandidates()
    .then(async (candidates) => {
      pruneQueueTmpFiles(runtimePaths.stateDir);
      const live = new Set(candidates.map((c) => c.sessionId));
      for (const orphan of listOrphanQueueSessionIds(runtimePaths.stateDir, live)) {
        // 二次确认（security review P2-3）：live 快照有探活 await 窗口，期间新建的
        // 会话不在内——删盘面前以 index 为准复查，防误删刚创建会话的队列。
        if (await sessionRegistry.hasSessionMetadata(orphan)) continue;
        removeSessionQueue(runtimePaths.stateDir, orphan);
      }
    })
    .catch(() => undefined);
  // PWA Web Push 通知批：VAPID 密钥/订阅落盘 ~/.agents-remote/（0o600），fire-and-forget
  // 发送（内部自带 catch）；blocked 走审批登记回调，done/error 走会话状态机出口。
  const pushKeys = new PushKeyManager();
  const pushSubscriptions = new PushSubscriptionStore();
  const pushNotifier = new PushNotifier({
    keys: pushKeys,
    subscriptions: pushSubscriptions,
    settings: settingsStore,
    // 设备可见性集合（B 段 fail-open 过滤）：hub 装配在先（连接级记账，断线即清），
    // getter 注入（顺序依赖不可反向）。缺省/抛错 = 不过滤（照发）。
    visibleDevices: () => sessionShellHub.visibleDeviceIds(),
  });
  approvalCenter.onApprovalRegistered = async (record) => {
    // sessionName 异步回填（registry 内部才知道 displayName）。
    const described = await sessionRegistry.describeSessionById(record.sessionId);
    void pushNotifier.notify("blocked", {
      projectName: record.projectName,
      sessionId: record.sessionId,
      ...(described?.displayName ? { sessionName: described.displayName } : {}),
      toolName: record.toolName,
      inputSummary: record.inputSummary,
    });
  };
  // auto 分类器不可达 → 工具被 CLI 自行拒绝：会话继续 working，没有任何状态迁移会
  // 发通知，用户只能发现「任务莫名没做」。补一条「需要关注」推送（与审批推送同 kind，
  // 受同一个 blocked 开关管）。分类器故障常连拒多次 → 同会话冷却窗内只推一次。
  const AUTO_UNAVAILABLE_PUSH_COOLDOWN_MS = 5 * 60 * 1000;
  const autoUnavailableNotifiedAt = new Map<string, number>();
  claudeRuntime.setOnAutoModeUnavailable((info) => {
    const now = Date.now();
    const last = autoUnavailableNotifiedAt.get(info.sessionId) ?? 0;
    if (now - last < AUTO_UNAVAILABLE_PUSH_COOLDOWN_MS) return;
    autoUnavailableNotifiedAt.set(info.sessionId, now);
    void (async () => {
      const described = await sessionRegistry.describeSessionById(info.sessionId);
      if (!described) return;
      void pushNotifier.notify("blocked", {
        projectName: described.projectName,
        sessionId: info.sessionId,
        ...(described.displayName ? { sessionName: described.displayName } : {}),
        reason: "auto_unavailable",
      });
    })();
  });
  // PWA 通知出口（GUI 与 terminal 两条采集源共用，统一管道）：done/error/blocked 即
  // 「需要人关注」；sessionName 异步回填，payload 深链服务端拼好。fire-and-forget，
  // 失败仅告警。gate 放行 blocked 是 terminal 采集源所需；**GUI 采集源（下方
  // setOnSessionStatusChange）只对 done/error 调用**——GUI 的 blocked 由 approval-center
  // 登记回调发（带 toolName 详情），status 出口再发会同帧双通知（code review P1）。
  // context 仅 terminal 采集源携带（hooks JSON 的 PermissionRequest 详情，与 GUI 的
  // approval-center 详情对齐）；chat 侧不传。
  const notifyPushStatus = (
    sessionId: string,
    status: AgentSessionStatus,
    context?: AgentTuiStatusContext,
  ) => {
    if (status !== "done" && status !== "error" && status !== "blocked") return;
    void (async () => {
      const described = await sessionRegistry.describeSessionById(sessionId);
      if (!described) return;
      void pushNotifier.notify(status, {
        projectName: described.projectName,
        sessionId,
        ...(described.displayName ? { sessionName: described.displayName } : {}),
        ...context,
      });
    })();
  };
  // 双模式编排（chat ↔ terminal）：tmux pane 起 CLI 原生形态 + hooks 状态文件 watcher。
  agentTui = new AgentTuiController({
    runtimeDir: runtimePaths.runtimeDir,
    registry: sessionRegistry,
    claudeRuntime,
    tmuxRuntime,
    // codex 会话双模式(codex 一等 provider 批):terminal = codex resume TUI pane,
    // chat = app-server 复位;缺省时 codex 会话切模式报错(claude-only 测试可省)。
    codexRuntime,
    // pi 会话双模式（M4）：terminal = `pi --session/--session-id` 交互 TUI pane，
    // chat = RPC 子进程复位；未装配时 pi 会话切模式明确报错。
    piRuntime: piAgentRuntime,
    approvalCenter,
    // 多端跟随（2026-10-16）：切换完成后关该会话全部 claude-stream WS——未切换端重连被
    // terminal 守卫拒（SESSION_STATE_CONFLICT），客户端失效 detail 自动换渲染形态。
    onModeSwitched: (runtimeKey) => {
      // 双控制器(codex 一等 provider 批):关该会话全部 stream WS——未切换端重连被
      // terminal 守卫拒(SESSION_STATE_CONFLICT),客户端失效 detail 自动换渲染形态。
      claudeStreamController.closeSessionSockets(runtimeKey);
      codexStreamController.closeSessionSockets(runtimeKey);
      piAgentStreamController.closeSessionSockets(runtimeKey);
    },
    // terminal 形态状态迁移（hooks 状态文件 watcher）→ push 通知（与 GUI 同出口）。
    onStatusChanged: (sessionId, status, context) => notifyPushStatus(sessionId, status, context),
  });
  // API 重启恢复（双模式）：terminal 形态会话的 tmux pane 独立于 API 存活，但内存里的
  // fs.watch 随进程消失——按落盘 mode 重挂状态文件 watcher，否则重启后 TUI 状态点停更。
  // 失败非致命（最坏只是状态点停更），不拖垮 API 启动。
  try {
    await agentTui.hydrate(await sessionRegistry.listTerminalModeSessions());
  } catch (error) {
    console.error("[startup] agent-tui hydrate failed", error);
  }
  claudeRuntime.setOnApprovalRequest((info, request) =>
    approvalCenter.registerFromRuntime(info, request),
  );
  claudeRuntime.setOnApprovalRuntimeSettled((runtimeKey) =>
    approvalCenter.clearRuntime(runtimeKey),
  );
  claudeStreamController.setOnControlResponseForwarded((runtimeKey, requestId) =>
    approvalCenter.unregisterForwarded(runtimeKey, requestId),
  );
  // turn 状态机装配：迁移落盘（metadata 权威，跨重启恢复）；审批收口 → blocked 回 working
  //（多卡时最后一张注销才触发，见 approval-center.notifySettledIfEmpty）。
  // closed 不落盘：close 路径紧随 removeMetadata，异步写会竞态复活刚删的 metadata
  //（review P2-7）；closed 语义仅在关闭响应中出现（协议约定，见 shared 注释）。
  claudeRuntime.setOnSessionStatusChange((sessionId, status) => {
    if (status === "closed") return;
    void sessionRegistry.setAgentSessionStatus(sessionId, status);
    // 仅 done/error 经 status 出口：GUI 的 blocked 由 approval-center 登记回调发（带
    // toolName 详情），此处再发会同帧双通知（code review P1 修复——gate 放行 blocked
    // 是 terminal 采集源所需，GUI 侧必须排除）。
    if (status === "done" || status === "error") notifyPushStatus(sessionId, status);
  });
  approvalCenter.onRuntimeApprovalsSettled = (runtimeKey) =>
    claudeRuntime.reportApprovalSettled(runtimeKey);
  // codex 装配（一等 provider 批）：threadId backfill / 活动 / 状态机落盘 / config 持久 /
  // 审批登记 + transport 钩子（镜像 claude 装配；closed 不落盘同款理由——close 路径紧随
  // removeMetadata，异步写会竞态复活刚删的 metadata）。
  codexRuntime.setOnCodexThreadId((sessionId, threadId) => {
    void sessionRegistry.setCodexThreadId(sessionId, threadId);
  });
  codexRuntime.setOnActivity((sessionId) => {
    void sessionRegistry.recordActivity(sessionId);
  });
  codexRuntime.setOnStatusChange((sessionId, status) => {
    if (status === "closed") return;
    void sessionRegistry.setAgentSessionStatus(sessionId, status);
    if (status === "done" || status === "error") notifyPushStatus(sessionId, status);
  });
  codexRuntime.setOnConfigPersist((sessionId, config) => {
    void (async () => {
      if (config.model) await sessionRegistry.setModel(sessionId, config.model);
      // effort 值域由 model/list 的 supportedReasoningEfforts 约束（探针实证可能含
      // "minimal" 等 EffortLevel 之外的值）：集合内才落盘（展示档尽力而为，恢复不经
      // metadata——thread/resume 响应自带 reasoningEffort）。
      if (config.effort && (EFFORT_LEVELS as readonly string[]).includes(config.effort)) {
        await sessionRegistry.setEffort(sessionId, config.effort as EffortLevel);
      }
      // approvalPolicy 即 CodexPermissionMode 四值（CODEX_PERMISSION_PRESETS 映射
      // approvalPolicy+sandbox 组合）；单独的 sandbox 覆盖不落盘（UI 不单发）。
      if (config.approvalPolicy) {
        await sessionRegistry.setPermissionMode(sessionId, config.approvalPolicy);
      }
    })();
  });
  codexRuntime.setOnApprovalRequest((info) => {
    approvalCenter.registerFromTransport({
      runtimeKey: info.runtimeKey,
      projectName: info.projectName,
      sessionId: info.sessionId,
      controlRequestId: `codex:${info.rpcId}`,
      toolName: info.toolName,
      input: info.params,
      inputSummary: info.inputSummary,
      createdAt: new Date().toISOString(),
      provider: "codex",
    });
  });
  codexRuntime.approvalRuntimeSettled = (runtimeKey) => approvalCenter.clearRuntime(runtimeKey);
  // 会话内托盘应答路径：respond 后清全局中心转发卡（P1-6；ApprovalCenter.respond 全局
  // 路径自清 + 此钩子幂等 no-op，与 claude 的 unregisterForwarded 接线同构）。
  codexRuntime.setOnApprovalResponded((runtimeKey, rpcId) => {
    approvalCenter.unregisterForwarded(runtimeKey, `codex:${rpcId}`);
  });
  // 全局审批中心 codex transport：探活 + 应答投递（allow/deny → accept/decline 映射）。
  approvalCenter.registerTransport("codex", {
    listAliveRuntimeKeys: () => codexRuntime.listAliveRuntimeKeys(),
    deliverResponse: async (record, decision) => {
      const rpcId = parseControlRequestId(record.controlRequestId);
      if (rpcId === undefined) {
        throw new Error(`invalid codex controlRequestId: ${record.controlRequestId}`);
      }
      codexRuntime.respondApproval(
        record.runtimeKey,
        rpcId,
        decision === "allow" ? "accept" : "decline",
      );
    },
  });
  const codexStreamController = new CodexStreamController(codexRuntime, sessionRegistry);
  // pi 装配（项目级一等 provider）：piSessionId/sessionFile backfill（get_state 回读后
  // 幂等落盘，恢复走 `--session`/`--session-id`）+ 活动 bump + 状态机落盘（closed 不
  // 落盘，理由同 claude/codex：close 紧随 removeMetadata，异步写会复活 metadata）+
  // 扩展 setTitle → displayName 落盘（默认名守卫同 codex/claude 的 LLM 标题路径）。
  piAgentRuntime.setOnPiSessionId((sessionId, piSessionId, piSessionFile) => {
    void sessionRegistry.setPiSessionId(sessionId, piSessionId, piSessionFile);
  });
  piAgentRuntime.setOnActivity((sessionId) => {
    void sessionRegistry.recordActivity(sessionId);
  });
  piAgentRuntime.setOnStatusChange((sessionId, status) => {
    if (status === "closed") return;
    void sessionRegistry.setAgentSessionStatus(sessionId, status);
    if (status === "done" || status === "error") notifyPushStatus(sessionId, status);
  });
  piAgentRuntime.setOnTitle((sessionId, title) => {
    void (async () => {
      const described = await sessionRegistry.describeSessionById(sessionId);
      if (!described) return;
      await sessionRegistry.renameAgentSession(described.projectName, sessionId, title);
    })();
  });
  const piAgentStreamController = new PiAgentStreamController(piAgentRuntime, sessionRegistry);
  // 子进程意外退出 → 关该会话全部 pi-agent-stream socket（客户端 500ms 退避重连，
  // ensureRunning 用 `--session`/`--session-id` 重新拉起恢复会话；code review P1）。
  piAgentRuntime.setOnExit((runtimeKey) => {
    piAgentStreamController.closeSessionSockets(runtimeKey);
  });
  // 自动重试注入配置源：调度时刻从 metadata fresh 读 config（缺省/enabled:false=不调度）。
  // 两 provider 共用同一份 metadata 配置（provider 无关），信号源各自不同（claude =
  // result is_error / codex = turn/completed failed）。
  const autoRetryConfigSource = (sessionId: string) =>
    sessionRegistry.getAgentAutoRetryConfig(sessionId);
  claudeRuntime.setAutoRetryConfigProvider(autoRetryConfigSource);
  codexRuntime.setAutoRetryConfigProvider(autoRetryConfigSource);
  // pi 事件流 → 元数据同步：piSessionId backfill（幂等只写一次）+ 活动 bump updatedAt（分钟截断）。
  piRuntime.setOnPiSessionId((chatId, piSessionId) => {
    chatSessionRegistry.setPiSessionId(chatId, piSessionId);
  });
  piRuntime.setOnActivity((chatId) => {
    void chatSessionRegistry.recordActivityChat(chatId);
  });
  // LLM 标题落盘（首条 user 消息后一次性生成）：默认名守卫——用户手动改名的会话不覆盖。
  piRuntime.setOnTitle((chatId, title) => {
    void (async () => {
      const session = await chatSessionRegistry.getChatSession(chatId);
      if (session && session.displayName === DEFAULT_CHAT_TITLE) {
        chatSessionRegistry.setChatTitle(chatId, title);
      }
    })();
  });
  // closeChatSession → 销毁进程内 AgentSession + 清理 pi JSONL。hook 失败仅 warn，不阻塞元数据清理。
  chatSessionRegistry.setCloseHook(async (chatId) => {
    await piRuntime.close(chatId);
    await piRuntime.removeSessionFiles(chatId);
  });
  // chat 会话空闲回收（设计 workbench-views §3.1.1）：空会话 3min 后清出列表 + idle 运行时
  // 10min 后 dispose（历史保留，重进 resume）。startApi 内启动——测试走 createFetchHandler 不经过。
  startChatIdleRecycler({ piRuntime, registry: chatSessionRegistry, chatSessionsDir });
  // 会话自动 settle（docs/design/session-attention.md §4.2）：done/error 且 7 天不活跃 →
  // 移出活跃注意力集（不删除、可恢复）。同 startApi 内启动——测试走 createFetchHandler 不经过。
  startSessionSettleSweeper({ registry: sessionRegistry });
  // 项目状态窄接口（v1.5 §3.2 删除/重命名语义）：state.yaml projects 模块（detached 名单）+
  // overview 模块（置顶清理）。attach 在 createProject 内部调用，这里只组接口。
  const projectStateManager: ProjectStateManager = {
    listDetached: async () => (await stateStore.readModule("projects")).detached,
    detach: async (name) => {
      await stateStore.updateModule("projects", (m) => ({
        detached: m.detached.includes(name) ? m.detached : [...m.detached, name],
      }));
    },
    attach: async (name) => {
      await stateStore.updateModule("projects", (m) => ({
        detached: m.detached.filter((n) => n !== name),
      }));
    },
    removePinnedSessions: async (sessionIds) => {
      if (sessionIds.length === 0) return;
      const ids = new Set(sessionIds);
      await stateStore.updateModule("overview", (m) => {
        const pinnedSessions = m.pinnedSessions.filter((id) => !ids.has(id));
        return pinnedSessions.length === m.pinnedSessions.length ? m : { pinnedSessions };
      });
    },
  };
  const projectService = new ProjectService(
    config.projectsRoot,
    sessionRegistry,
    projectStateManager,
    mcpCapabilitiesStore,
  );
  // 项目 GitHub clone 导入：202 + SSE 进度 + registry 去重（project-clone.ts）。
  const projectCloneService = new ProjectCloneService({
    projectsRoot: config.projectsRoot,
    projectService,
  });
  const projectFilesService = new ProjectFilesService(config.projectsRoot);
  const projectPagesService = new ProjectPagesService(config.projectsRoot);
  // Gen UI 供给面（M1.a）：HTML 供给 + widgetState 读写 + 回流块组装（经 loader 注入
  // claude-stream——控制器不反向依赖 project-gen-ui，同 setOnControlResponseForwarded 模式）。
  const projectGenUiService = new ProjectGenUiService(config.projectsRoot, mcpCapabilitiesStore);
  claudeStreamController.setGenUiContextLoader(async (projectName, sessionId) => {
    const state = await projectGenUiService.readGenUiState(projectName, sessionId);
    return buildGenUiContextBlock(state);
  });
  const projectGitDiffService = new ProjectGitDiffService(config.projectsRoot);
  const projectGitWriteService = new ProjectGitWriteService(config.projectsRoot);
  // admin 管理面的审批挂起服务：attach 到审批中心（provider "mcp-admin" transport），
  // 探活复用 runtime 聚合（审批卡落发起会话名下，respond 探活探发起会话）。
  const mcpAdminApprovalService = new McpAdminApprovalService(approvalCenter);
  mcpAdminApprovalService.attach(
    async () => (await runtime.listAliveRuntimeKeys?.()) ?? new Set<string>(),
  );
  // admin session_send 发送结果（M3 发送幂等）：claude dedup 时带 deduplicated/anchorUuid，
  // 其余 provider 空（codex/acp 无 uuid 幂等概念）。类型单源在 mcp-admin-tools（review
  // P2-4：与 sendToAgent 依赖类型同处声明，index 只消费）。
  // admin 向活 agent 会话投递文本（session_send 执行段）：按 provider 分流到各发送通道，
  // 全部仅活会话语义（与 REST 注入先例 index.ts D13 同款）；错误统一带 code（admin 面
  // adminErrorResponse 映射 [CODE] message）。terminal 无无状态注入口 → 明确不支持。
  // 发送幂等（M3）：claude 路径透传 clientRequestId 到 injectUserPrompt；dedup 以
  // outcome 返回给工具层（jsonResult 带 deduplicated，幂等重放可区分）。
  const adminSendToAgent = async (
    metadata: SessionMetadata,
    text: string,
    clientRequestId?: string,
  ): Promise<AdminSendOutcome> => {
    if (metadata.type !== "agent") {
      throw Object.assign(new Error("Terminal sessions are not sendable"), {
        code: "SESSION_TYPE_INVALID",
      });
    }
    if (metadata.provider === "claude") {
      const result = await claudeStreamController.injectUserPrompt(
        metadata.projectName,
        metadata.id,
        text,
        clientRequestId,
      );
      if (!result.delivered) {
        const message =
          result.reason === "session_not_found"
            ? "Claude session is not live"
            : result.reason === "terminal_mode"
              ? "Session is in terminal mode"
              : "Prompt text is empty";
        const code =
          result.reason === "session_not_found"
            ? "SESSION_NOT_FOUND"
            : result.reason === "terminal_mode"
              ? "SESSION_STATE_CONFLICT"
              : "SESSION_TYPE_INVALID";
        throw Object.assign(new Error(message), { code });
      }
      return result.deduplicated ? { deduplicated: true, anchorUuid: result.anchorUuid } : {};
    }
    if (metadata.provider === "codex") {
      try {
        codexRuntime.write(metadata.runtimeKey, text);
      } catch {
        throw Object.assign(new Error("Codex session is not running"), {
          code: "SESSION_STATE_CONFLICT",
        });
      }
      return {};
    }
    // ACP 家族按 transport 分流（与 startAgent 同谓词；omp 现役）。
    const provider = metadata.provider;
    if (provider && getAgentProviderProfile(provider)?.transport === "acp") {
      try {
        acpRuntime.write(metadata.runtimeKey, text);
      } catch {
        throw Object.assign(new Error("Session is not running"), {
          code: "SESSION_STATE_CONFLICT",
        });
      }
      return {};
    }
    throw Object.assign(new Error(`Provider ${metadata.provider ?? "unknown"} is not sendable`), {
      code: "SESSION_TYPE_INVALID",
    });
  };
  // admin capture 快照源：窄化不跨函数体，先存方法引用再判空。
  const tmuxCapture = runtime.capture;
  const adminCaptureRuntime = tmuxCapture
    ? (runtimeKey: string) => tmuxCapture(runtimeKey)
    : undefined;
  // MCP hub:无状态 Streamable HTTP server,绑 127.0.0.1,只给本机 agent 用。
  // 起 hub 后,spawn agent 时 --mcp-config 注入 http://127.0.0.1:{mcpPort}/mcp/{project}。
  // 位置在 projectService 之后(admin capability 依赖它;sessionRegistry/approvalCenter
  // 等其余数据源也均已就绪;返回值只在启动日志消费)。
  const mcpHub = startMcpHubServer({
    port: config.mcpPort,
    projectsRoot: config.projectsRoot,
    wikiService: projectWikiService,
    // git display tool(git_status/git_log)数据源。service 无状态(构造只存 root),
    // 与 HTTP 路由面的 ProjectGitDiffService 实例并存,无共享可变状态。
    gitDiffService: new ProjectGitDiffService(config.projectsRoot),
    sessionRegistry,
    // read_file display tool 数据源。同上:无状态 service,与 HTTP 面实例并存。
    filesService: new ProjectFilesService(config.projectsRoot),
    // 画布四工具(create_diagram/read_scene/apply_operations/export_diagram)数据源。
    // service 无状态(构造只存 root),与 HTTP 面实例并存。
    canvasService: projectCanvasService,
    // pages 两工具(pages_list/pages_set_roots)数据源。无状态 service,与 HTTP 面实例并存。
    pagesService: projectPagesService,
    // pages 绝对链接的域名来源：显式 public_origin 优先，未配置时用从 tunnel 请求头
    // 学到的 origin（per-request 求值，配置/学习值随时生效）。
    getPublicOrigin: () => config.publicOrigin ?? getLearnedPublicOrigin(),
    // admin capability(跨项目观察/管理 + 外部 MCP server 管理)依赖。captureRuntime 供
    // terminal 会话读快照;approvalService 承载管理面审批闸;sendToAgent 是 session_send
    // 的执行通道;projectsRoot/home 供 mcp_* 工具解析 project scope 与停用区路径。
    adminDeps: {
      projectService,
      sessionRegistry,
      projectsRoot: config.projectsRoot,
      captureRuntime: adminCaptureRuntime,
      approvalService: mcpAdminApprovalService,
      sendToAgent: adminSendToAgent,
    },
    capabilitiesStore: mcpCapabilitiesStore,
  });
  // 全局 idleTimeout：MCP 同步 spawn（mcp-management runCliTool 默认 60s）静默期需覆盖，
  // 默认 10s 会在中途关闭连接（Empty reply）。调到 Bun.serve 上限 255s。
  // skill install/update 已异步化（POST 立即返 202 + 后台 spawn），其 SSE 进度流用
  // per-request server.timeout(req,0) 自给自足（skill-tasks.ts），不再依赖此全局值。
  // 完整撤除此 hack 待 MCP 也异步化。list/preview 已 FS 直读（~0.1s）不受影响。
  const SKILL_REQUEST_IDLE_TIMEOUT_SECONDS = 255;
  // 静态 web 产物目录（WEB_DIST_DIR）：未配置/目录不存在 → undefined = 关闭静态面
  //（dev 形态由 vite preview 承载 web，零影响）。
  const webDistDir = await resolveWebDistDir();
  const fetchHandler = createFetchHandler(auth, {
    staticWeb: webDistDir ? createStaticWebHandler(webDistDir) : undefined,
    approvalCenter,
    sessionShellHub,
    agentTui,
    claudeRuntime,
    codexRuntime,
    claudeStreamController,
    sessionCheckpoints: {
      checkpoints: checkpointService,
      claudeRuntime,
      claudeStream: claudeStreamController,
      turnCheckpointer,
    } satisfies SessionCheckpointsDeps,
    acpStreamController,
    codexStreamController,
    piStreamController,
    piAgentStreamController,
    projectFilesService,
    projectPagesService,
    projectGenUiService,
    projectCanvasService,
    projectWikiService,
    projectGitDiffService,
    projectGitWriteService,
    projectService,
    projectCloneService,
    projectsRoot: config.projectsRoot,
    sessionRegistry,
    chatSessionRegistry,
    settingsStore,
    stateStore,
    pushKeys,
    pushSubscriptions,
    mcpCapabilitiesStore,
  });
  const server = Bun.serve<WebSocketData>({
    port: config.apiPort,
    idleTimeout: SKILL_REQUEST_IDLE_TIMEOUT_SECONDS,
    // pages 域名供给：任何经公网反代的请求先学习 origin（本机直连无 X-Forwarded-Proto，
    // 不会污染）；createFetchHandler 保持纯函数，单测不受模块状态影响。
    fetch: (request, upgradeServer) => {
      recordPublicOrigin(request);
      return fetchHandler(request, upgradeServer);
    },
    websocket: {
      // Bun 默认 16MB 超限即断连(1009)。附件 base64 走单条上行帧:8 张 × 单图 5MB
      // ≈ 40MB 最坏(web COMPOSER_MAX_ATTACHMENTS 注释有推导),48MB = 40MB + JSON
      // 包壳余量;两处须联动——调 web 侧上限先看这里。
      maxPayloadLength: 48 * 1024 * 1024,
      open(ws) {
        if (ws.data?.kind === "session-stream") {
          void streamController.open(ws);
        }
        if (ws.data?.kind === "claude-stream") {
          claudeStreamController.open(ws).catch((err) => {
            console.error("[claude-stream] open handler error", err);
          });
        }
        if (ws.data?.kind === "approvals-stream") {
          approvalCenter.open(ws);
        }
        if (ws.data?.kind === "sessions-stream") {
          sessionShellHub.open(ws);
        }
        if (ws.data?.kind === "acp-stream") {
          acpStreamController.open(ws).catch((err) => {
            console.error("[acp-stream] open handler error", err);
          });
        }
        if (ws.data?.kind === "codex-stream") {
          codexStreamController.open(ws).catch((err) => {
            console.error("[codex-stream] open handler error", err);
          });
        }
        if (ws.data?.kind === "pi-stream") {
          piStreamController.open(ws).catch((err) => {
            console.error("[pi-stream] open handler error", err);
          });
        }
        if (ws.data?.kind === "pi-agent-stream") {
          piAgentStreamController.open(ws).catch((err) => {
            console.error("[pi-agent-stream] open handler error", err);
          });
        }
      },
      message(ws, message) {
        // sessions-stream 上行帧（visibility 上报）在 [ws] 调试日志之前分流：25s 保活
        // 帧高频，逐条打日志会淹没真正的消息日志（根治批 B 段）。hub 记账，坏帧忽略；
        // echo 兜底天然截住（旧客户端不发帧，零影响）。
        if (ws.data?.kind === "sessions-stream") {
          sessionShellHub.message(ws, message);
          return;
        }
        const raw = message.toString().slice(0, 120);
        console.log(`[ws] message kind=${ws.data?.kind ?? "none"} raw=${raw}`);
        if (ws.data?.kind === "session-stream") {
          void streamController.message(ws, message);
          return;
        }
        if (ws.data?.kind === "claude-stream") {
          void claudeStreamController.message(ws, message);
          return;
        }
        if (ws.data?.kind === "acp-stream") {
          void acpStreamController.message(ws, message);
          return;
        }
        if (ws.data?.kind === "codex-stream") {
          void codexStreamController.message(ws, message);
          return;
        }
        if (ws.data?.kind === "pi-stream") {
          void piStreamController.message(ws, message);
          return;
        }
        if (ws.data?.kind === "pi-agent-stream") {
          void piAgentStreamController.message(ws, message);
          return;
        }

        ws.send(message);
      },
      close(ws) {
        if (ws.data?.kind === "session-stream") {
          streamController.close(ws);
        }
        if (ws.data?.kind === "claude-stream") {
          claudeStreamController.close(ws);
        }
        if (ws.data?.kind === "approvals-stream") {
          approvalCenter.close(ws);
        }
        if (ws.data?.kind === "sessions-stream") {
          sessionShellHub.close(ws);
        }
        if (ws.data?.kind === "acp-stream") {
          acpStreamController.close(ws);
        }
        if (ws.data?.kind === "codex-stream") {
          codexStreamController.close(ws);
        }
        if (ws.data?.kind === "pi-stream") {
          piStreamController.close(ws);
        }
        if (ws.data?.kind === "pi-agent-stream") {
          piAgentStreamController.close(ws);
        }
      },
    },
  });

  console.log(`api listening on http://localhost:${server.port}`);
  console.log(`api state dir ${runtimePaths.stateDir}`);
  console.log(`api runtime dir ${runtimePaths.runtimeDir}`);
  console.log(`mcp hub listening on http://127.0.0.1:${mcpHub.port}/mcp/{project}`);

  return server;
};

if (import.meta.main) {
  try {
    await startApi();
  } catch (error) {
    if (error instanceof StartupError) {
      console.error(`${error.code}: ${error.message}`);
      process.exit(1);
    }

    throw error;
  }
}
