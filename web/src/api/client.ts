import type {
  AgentHistoryFilter,
  AgentProvider,
  AgentSessionMode,
  AutoRetryStatusResponse,
  AgentSessionDetailResponse,
  AuthMeResponse,
  CloseAgentSessionResponse,
  CloseTerminalSessionResponse,
  CloneProjectRequest,
  CloneProjectResponse,
  CreateAgentSessionRequest,
  CreateAgentSessionResponse,
  CreateFolderResponse,
  CreateFileResponse,
  CreateProjectRequest,
  CreateProjectResponse,
  CreateTerminalSessionRequest,
  CreateTerminalSessionResponse,
  DeleteFileResponse,
  DeleteAgentHistoryResponse,
  DeleteProjectResponse,
  GitAheadBehindResponse,
  GitBranchListResponse,
  GitCommitDetailResponse,
  GitCommitFileDiffResponse,
  GitCommitLogResponse,
  GitCommitRequest,
  GitCommitResponse,
  GitDiffListResponse,
  GitDiscardRequest,
  GitDiscardResponse,
  GitPushResponse,
  GitDiffScope,
  GitCompareFileDiffResponse,
  GenUiSessionState,
  GitFileDiffResponse,
  HealthResponse,
  ListAgentSessionsResponse,
  ListAgentHistoryResponse,
  ListTerminalSessionsResponse,
  LoginRequest,
  LoginResponse,
  LogoutResponse,
  OverviewResponse,
  OverviewSubtitlesResponse,
  PagesConfigResponse,
  PinnedSessionsResponse,
  ProjectDetailResponse,
  ProjectFileListResponse,
  ProjectFilePreviewResponse,
  Project,
  ProjectCloneTaskFrame,
  ProjectFileSearchResponse,
  ProjectListResponse,
  RenameProjectRequest,
  RenameProjectResponse,
  UpdatePagesConfigRequest,
  UpdatePagesConfigResponse,
  RenameAgentSessionResponse,
  RenameFileResponse,
  RollbackCheckpointRequest,
  RollbackCheckpointResponse,
  RenameSessionRequest,
  RenameTerminalSessionResponse,
  SetAgentSessionSettledResponse,
  SetSessionSettledRequest,
  SetTerminalSessionSettledResponse,
  ClaudeAutoRetryConfig,
  UpdateAutoRetryRequest,
  UpdateAutoRetryResponse,
  SwitchAgentSessionModeRequest,
  SwitchAgentSessionModeResponse,
  SaveFileRequest,
  SaveFileResponse,
  SessionPromptInjectRequest,
  SessionPromptInjectResponse,
  SessionCheckpointDiffResponse,
  SessionCheckpointListResponse,
  SlashCommandDescriptionsResponse,
  TerminalSessionDetailResponse,
  UploadConflictPolicy,
  UploadFileResponse,
  ClaudePresetResponse,
  CreateClaudePresetRequest,
  CreatePiPresetRequest,
  DeleteClaudePresetResponse,
  DeletePiPresetResponse,
  GetSettingsResponse,
  ListAgentProvidersResponse,
  ListPiProvidersResponse,
  ListProviderModelsResponse,
  PiPresetResponse,
  TestClaudePresetRequest,
  InstallPiPackageRequest,
  InstallPiPackageResponse,
  ListPiPackagesResponse,
  RemovePiPackageResponse,
  CreatePiAgentCredentialRequest,
  CreatePiAgentCredentialResponse,
  DeletePiAgentCredentialResponse,
  GetPiAgentModelsJsonResponse,
  PiAgentStatusResponse,
  PutPiAgentDefaultModelRequest,
  PutPiAgentDefaultModelResponse,
  PutPiAgentModelsJsonRequest,
  PutPiAgentModelsJsonResponse,
  UpdateAcpRuntimeRequest,
  UpdateAcpRuntimeResponse,
  UpdateCodexRuntimeRequest,
  UpdateCodexRuntimeResponse,
  UpdateClaudePresetRequest,
  UpdateClaudeRuntimeRequest,
  UpdateClaudeRuntimeResponse,
  UpdatePiPresetRequest,
  UpdatePiRuntimeRequest,
  UpdatePiRuntimeResponse,
  AddMcpServerRequest,
  AddMcpServerResponse,
  AddSkillSourceRequest,
  AddSkillSourceResponse,
  CheckSkillUpdatesResponse,
  CheckSkillUpdatesStartResponse,
  DisableMcpServerRequest,
  DisableMcpServerResponse,
  InstallSkillRequest,
  InstallSkillResponse,
  InstalledSkillsResponse,
  ListMcpServersResponse,
  McpMarketDetailResponse,
  McpMarketSearchResponse,
  McpScope,
  RemoveMcpServerResponse,
  RemoveSkillSourceResponse,
  SkillAgent,
  SkillDisableRequest,
  SkillDisableResponse,
  UpdateMcpServerRequest,
  UpdateMcpServerResponse,
  SkillFileResponse,
  SkillMarketSearchResponse,
  SkillPreviewResponse,
  SkillSourcesResponse,
  SkillTaskFrame,
  UninstallSkillRequest,
  UninstallSkillResponse,
  UpdateSkillRequest,
  UpdateSkillResponse,
  WikiIndexResponse,
  WikiPage,
  WikiSearchResponse,
  ChatSession,
  ListChatSessionsResponse,
  CreateChatSessionRequest,
  CreateChatSessionResponse,
  ChatSessionDetailResponse,
  RenameChatSessionRequest,
  RenameChatSessionResponse,
  CloseChatSessionResponse,
  UpdateChatSessionResponse,
  ApprovalRespondRequest,
  ApprovalRespondResponse,
  ApprovalsSnapshotResponse,
  PushSubscribeRequest,
  PushUnsubscribeRequest,
  PushVapidPublicKeyResponse,
  UpdateNotificationSettingsRequest,
  UpdateNotificationSettingsResponse,
} from "@agents-remote/shared";
import type { TranslationKey } from "../i18n/types";
import type { DiagEntry } from "../lib/diag-log";
import { resolveTranslation } from "../i18n/translate";
import { pagesServePath, UPLOAD_CHUNK_SIZE_BYTES } from "@agents-remote/shared";

const fail = (key: TranslationKey, status: number) =>
  new Error(`${resolveTranslation(key)}: ${status}`);

export async function getApiHealth(): Promise<HealthResponse> {
  const response = await fetch("/api/health");

  if (!response.ok) {
    throw fail("api.healthCheckFailed", response.status);
  }

  return response.json();
}

export async function getAuthStatus(): Promise<boolean> {
  const response = await fetch("/api/auth/me");

  if (response.status === 401) {
    return false;
  }

  if (!response.ok) {
    throw fail("api.authCheckFailed", response.status);
  }

  const body = (await response.json()) as AuthMeResponse;
  return body.authenticated;
}

export async function login(password: string): Promise<LoginResponse> {
  return fetchJson("/api/auth/login", "api.loginFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password } satisfies LoginRequest),
  });
}

/**
 * 退出登录（POST /api/auth/logout）：服务端下发过期 Set-Cookie 清 HttpOnly token，
 * 仅清本设备登录态、服务端数据不受影响。不经 fetchJson——鉴权层对 401 会 dispatch
 * auth:unauthenticated 并重定向，登出语义自己处理响应。
 */
export async function logout(): Promise<LogoutResponse> {
  const response = await fetch("/api/auth/logout", { method: "POST" });
  if (!response.ok) {
    throw fail("api.logoutFailed", response.status);
  }
  return response.json();
}

export async function listProjects(): Promise<ProjectListResponse> {
  return fetchJson("/api/projects", "api.projectListFailed");
}

/**
 * 全局总览聚合（GET /api/overview）：单请求拿全 project 名 + 全活跃实例候选，替代 global 总览
 * 的 1+2N 瀑布（listProjects → 每项目 listAgent/listTerminal）。失败语义同 listProjects。
 */
export async function fetchOverview(): Promise<OverviewResponse> {
  return fetchJson("/api/overview", "api.projectListFailed");
}

/**
 * overview 第二阶段（GET /api/overview/subtitles）：拿 sessionId → 卡片第二行 map，前端补进
 * 对应卡片。与 fetchOverview 分离，让核心列表毫秒级返回、subtitle 慢填充。失败语义同 fetchOverview。
 */
export async function fetchOverviewSubtitles(): Promise<OverviewSubtitlesResponse> {
  return fetchJson("/api/overview/subtitles", "api.projectListFailed");
}

// ── M5-b 审批中心（§6.4）：全局聚合快照 + 应答（初值；实时由 approvals-stream WS 推送）──

export async function fetchApprovals(): Promise<ApprovalsSnapshotResponse> {
  return fetchJson("/api/approvals", "api.approvalsFailed");
}

export async function respondApproval(
  request: ApprovalRespondRequest,
): Promise<ApprovalRespondResponse> {
  return fetchJson("/api/approvals/respond", "api.approvalsRespondFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
}

export async function createProject(path: string): Promise<CreateProjectResponse> {
  return fetchJson("/api/projects", "api.projectCreationFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path } satisfies CreateProjectRequest),
  });
}

export async function getProject(projectName: string): Promise<ProjectDetailResponse> {
  return fetchJson(`/api/projects/${encodeURIComponent(projectName)}`, "api.projectDetailFailed");
}

export async function deleteProject(
  projectName: string,
  options: { deleteFiles?: boolean } = {},
): Promise<DeleteProjectResponse> {
  const query = options.deleteFiles === true ? "?deleteFiles=true" : "";
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}${query}`,
    "api.projectDeleteFailed",
    {
      method: "DELETE",
    },
  );
}

export async function renameProject(
  projectName: string,
  name: string,
): Promise<RenameProjectResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/rename`,
    "api.projectRenameFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name } satisfies RenameProjectRequest),
    },
  );
}

export async function listProjectFiles(
  projectName: string,
  path = "",
): Promise<ProjectFileListResponse> {
  return fetchJson(projectFilesPath(projectName, path), "api.projectFilesFailed");
}

/**
 * 列 PROJECTS_ROOT 一级目录（全局 files tab 根目录浏览，只读）。
 * 进入项目子目录后客户端切到 listProjectFiles（含写）。
 */
export async function listRootFiles(): Promise<ProjectFileListResponse> {
  return fetchJson("/api/root/files", "api.projectFilesFailed");
}

/** 03x 文件搜索：项目内文件名大小写不敏感子串匹配，结果为项目内相对路径。 */
export async function searchProjectFiles(
  projectName: string,
  query: string,
): Promise<ProjectFileSearchResponse> {
  return fetchJson(projectFileSearchPath(projectName, query), "api.projectFileSearchFailed");
}

export async function createFolder(
  projectName: string,
  parentPath: string,
  name: string,
): Promise<CreateFolderResponse> {
  return fetchJson(
    projectFileMkdirPath(projectName, parentPath),
    "api.projectFolderCreationFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    },
  );
}

/** 新建空文件（03y 新建 sheet，v1.4 批4）：语义/错误码与 createFolder 同款。 */
export async function createFile(
  projectName: string,
  parentPath: string,
  name: string,
): Promise<CreateFileResponse> {
  return fetchJson(
    projectFileCreatePath(projectName, parentPath),
    "api.projectFileCreationFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    },
  );
}

export async function renameFile(
  projectName: string,
  path: string,
  name: string,
  targetDir?: string,
): Promise<RenameFileResponse> {
  return fetchJson(projectFileRenamePath(projectName), "api.projectFileRenameFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // targetDir 显式给出即透传（含空串 = 项目根）——空串曾被省略后服务端退化为纯重命名
    // → 「移动到根」静默撞 TARGET_EXISTS（code review P1，2026-12-09）；undefined 才表示
    // 「目标目录缺省 = 原父目录」。
    body: JSON.stringify({ path, name, ...(targetDir !== undefined ? { targetDir } : {}) }),
  });
}

export async function saveFileContent(
  projectName: string,
  path: string,
  content: string,
): Promise<SaveFileResponse> {
  return fetchJson(projectFileSavePath(projectName), "api.projectFileSaveFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, content } satisfies SaveFileRequest),
  });
}

export async function deleteFile(projectName: string, path: string): Promise<DeleteFileResponse> {
  return fetchJson(projectFileDeletePath(projectName), "api.projectFileDeleteFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  });
}

/**
 * API 错误（fetchJson 非 2xx 抛出）。code = 服务端结构化错误码（响应体 {error:{code,...}}）
 * 透传，供调用方按码分流（例：PROJECT_GIT_FILE_NOT_CHANGED → 无变更空态而非伪错误）；
 * message 保持本地化文案 + status——既有错误渲染零变化，code 是纯增量。
 */
export class ApiClientError extends Error {
  readonly code?: string;
  /** HTTP 状态码（fetchJson 非 2xx 时必填）——查询重试判据按它区分 4xx/5xx。 */
  readonly status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
  }
}

/** 按服务端结构化错误码判错（instanceof + code 取值的是否收窄单源）。写路径同语义
 *  多枚码的分流直接连调（PROJECT_GIT_NOTHING_TO_COMMIT 与 NOT_CHANGED 同「无变更」
 *  语义族），避免各消费点再手写 instanceof 判断漂移。 */
export const isApiErrorCode = (error: unknown, code: string): error is ApiClientError =>
  error instanceof ApiClientError && error.code === code;

/** 上传目标同名冲突（服务端 409，03z 行内三选的数据信号）。 */
export class UploadConflictError extends Error {
  readonly code = "PROJECT_FILE_TARGET_EXISTS";
}

/**
 * XHR 整请求总超时（含请求体发送段）——**唯一的超时判据**。
 *
 * 2026-11-06 真机取证后修正：此前另有「`upload.onload` 之后 30s 响应 watchdog」，但
 * `xhr.upload.onload` 只表示浏览器把请求体交给了内核，**不等于字节已抵达服务端**——
 * 移动网络 / iOS PWA 上常见「进度瞬间 100%，再等 30s+」。从 upload.onload 起算 30s 会把
 * 慢上行的大文件误判成服务器超时：客户端 abort 时服务端刚好收完落盘，于是出现
 * 「提示失败，但文件其实已在」（实测：2.7MB PDF 完整落盘 + 客户端报失败）。
 * 慢上行本身由本总超时兜底（50MiB / 10min ≈ 85KB/s 阈值），不会永卡。
 */
const UPLOAD_TOTAL_TIMEOUT_MS = 10 * 60_000;

/** XHR 客户端哨兵错误码（与服务端 PROJECT_* 命名空间不撞；消费方按 isApiErrorCode 分流）。 */
export const UPLOAD_NETWORK_ERROR_CODE = "UPLOAD_NETWORK_ERROR";
export const UPLOAD_RESPONSE_TIMEOUT_CODE = "UPLOAD_RESPONSE_TIMEOUT";
export const UPLOAD_RESPONSE_INVALID_CODE = "UPLOAD_RESPONSE_INVALID";

/**
 * XHR 上传单实现（fetch 无上传进度回调；composer 附件 chip 与文件树队列共用，旧 fetch
 * 版 uploadFormData/uploadFile/rootUploadFile 已随迁移删除）。鉴权同 fetch：HttpOnly
 * cookie 同源自动携带。
 *
 * - settled 单闸：abort → onabort/loadend、upload.onerror 与 xhr.onerror 双 fire 等
 *   引擎差异全部被闸吃掉，resolve/reject 恰好一次。
 * - 超时只有一条：`xhr.timeout`（整请求总超时）。不再有 `upload.onload` 之后的短
 *   watchdog——该信号早于服务端收完是移动链路常态，会误杀慢上行大文件。
 * - 401（status 或 UNAUTHENTICATED code）→ refreshAuth() 成功则整传重试一次（retried
 *   防环），失败派发 `auth:unauthenticated`——与 fetchJson 同口径。
 * - responseType="text" + 手动 JSON.parse：responseType="json" 时访问 responseText
 *   直接抛 InvalidStateError（规范），且 2xx 空响应的 xhr.response 为 null 会让
 *   res.entry.path 的 TypeError 被吞成「上传失败」——统一解析路径，非 2xx 结构化
 *   错误（{error:{code}}）与成功走同一条。
 */
const xhrUpload = (
  url: string,
  file: File | null,
  conflict: UploadConflictPolicy | undefined,
  opts: {
    onProgress?: (percent: number) => void;
    onUploadComplete?: () => void;
    /** 401 刷新成功后整传重试前回调（消费方复位「处理中/100%」显示）。 */
    onRetryStart?: () => void;
    signal?: AbortSignal;
    /** 分块 complete 请求的额外表单字段（uploadId/index/total/name）。 */
    fields?: Record<string, string>;
    /**
     * 2xx 响应期望形状："entry"（默认，upload/complete 端点 = {entry}）；"object" =
     * 任意 JSON 对象即可（chunk 端点 = {index, bytes}，无 entry）。防 2xx 坏 body
     * （网关错误页/空体）被吞的校验对两种形状都生效（parse 失败 → null → reject）。
     */
    expect?: "entry" | "object";
  },
  retried = false,
): Promise<UploadFileResponse> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const onSignalAbort = () => xhr.abort();

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onSignalAbort);
      finish();
    };
    const networkError = () =>
      new ApiClientError(
        resolveTranslation("api.projectFileUploadFailed"),
        UPLOAD_NETWORK_ERROR_CODE,
      );
    const timeoutError = () =>
      new ApiClientError(
        resolveTranslation("api.projectFileUploadFailed"),
        UPLOAD_RESPONSE_TIMEOUT_CODE,
      );

    if (opts.signal?.aborted) {
      reject(networkError());
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.responseType = "text";
    // 总超时覆盖整请求（含发送段；发送段半开时无任何事件，靠它兜底）。
    xhr.timeout = UPLOAD_TOTAL_TIMEOUT_MS;
    opts.signal?.addEventListener("abort", onSignalAbort);

    xhr.upload.onprogress = (e) => {
      if (opts.onProgress && e.lengthComputable && e.total > 0) {
        opts.onProgress((e.loaded / e.total) * 100);
      }
    };
    // 字节发完 → 只切「处理中」显示，**不在此起任何短超时**（见 UPLOAD_TOTAL_TIMEOUT_MS
    // 注释：upload.onload 早于服务端收完是移动链路常态，起短超时会误杀慢上行）。
    xhr.upload.onload = () => {
      if (settled) return;
      opts.onUploadComplete?.();
    };
    xhr.onerror = () => settle(() => reject(networkError()));
    // abort 只派发 abort + loadend，**不派发 error**——不接这个回调时 abort() 后 Promise
    // 永不 settle（取消上传 → 队列 pump / 同批附件永久卡死）。主动取消与总超时都走这里，
    // settle 单闸保证只结算一次。
    xhr.onabort = () => settle(() => reject(networkError()));
    xhr.ontimeout = () => settle(() => reject(timeoutError()));

    xhr.onload = () => {
      settle(() => {
        let body: unknown = null;
        try {
          body = JSON.parse(xhr.responseText) as unknown;
        } catch {
          body = null;
        }
        const code = (body as { error?: { code?: unknown } } | null)?.error?.code;

        if (xhr.status === 401 || code === "UNAUTHENTICATED") {
          refreshAuth()
            .then((refreshed) => {
              if (refreshed && !retried) {
                if (opts.signal?.aborted) {
                  reject(networkError());
                  return;
                }
                // 整传重来：消费方把「处理中/100%」复位（字节要从 0 再发一遍）。
                opts.onRetryStart?.();
                resolve(xhrUpload(url, file, conflict, opts, true));
                return;
              }
              if (!refreshed) {
                window.dispatchEvent(new CustomEvent("auth:unauthenticated"));
              }
              reject(
                new ApiClientError(
                  `${resolveTranslation("api.projectFileUploadFailed")}: ${xhr.status}`,
                  typeof code === "string" ? code : undefined,
                ),
              );
            })
            // refreshAuth 自身失败（auth 端点异常/网络断）：必须结算，否则 chip 永卡
            //「处理中…」、队列 pump 永久 wedged。
            .catch(() => {
              window.dispatchEvent(new CustomEvent("auth:unauthenticated"));
              reject(networkError());
            });
          return;
        }

        if (xhr.status === 409) {
          reject(new UploadConflictError(resolveTranslation("api.projectFileUploadFailed")));
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(
            new ApiClientError(
              `${resolveTranslation("api.projectFileUploadFailed")}: ${xhr.status}`,
              typeof code === "string" ? code : undefined,
            ),
          );
          return;
        }
        if (!body || typeof body !== "object" || (opts.expect !== "object" && !("entry" in body))) {
          // 2xx 但响应体不是预期形状（网关错误页/空体）：明确报错，不让 res.entry.path
          // 的 TypeError 被吞；keepBoth 语义下提示重传无害（不覆盖既有文件）。
          reject(
            new ApiClientError(
              resolveTranslation("api.projectFileUploadFailed"),
              UPLOAD_RESPONSE_INVALID_CODE,
            ),
          );
          return;
        }
        resolve(body as UploadFileResponse);
      });
    };

    const formData = new FormData();
    if (file) formData.append("file", file);
    if (conflict) formData.append("conflict", conflict);
    for (const [key, value] of Object.entries(opts.fields ?? {})) {
      formData.append(key, value);
    }
    xhr.send(formData);
  });

/**
 * 分块上传单管道：文件切成 UPLOAD_CHUNK_SIZE_BYTES 的块串行上传，每块 200 = 服务端
 * 确认收到——onProgress 由「已确认字节 + 当前块已发字节」合成，单调可信（单请求版
 * 的 upload.onload 早于服务端收完是移动链路常态，进度是 send buffer 猜测）。全部块
 * 确认后调 complete 合并落盘（409 冲突语义与单请求同款：UploadConflictError）。
 * 小文件 = 1 块的特例，同一条管道（客户端不保留单请求路径）。
 */
const uploadChunked = (
  /** 端点前缀，不含 query（如 "/api/projects/x/files"）；query 经 pathQuery 单独传。 */
  uploadBase: string,
  file: File,
  opts: {
    conflict?: UploadConflictPolicy;
    onProgress?: (percent: number) => void;
    onUploadComplete?: () => void;
    onRetryStart?: () => void;
    signal?: AbortSignal;
  },
  /** 目标目录 query（"?path=..."，可空）——块与 complete 请求共用同一目标。 */
  pathQuery = "",
): Promise<UploadFileResponse> => {
  const total = file.size;
  const totalChunks = Math.max(1, Math.ceil(total / UPLOAD_CHUNK_SIZE_BYTES));
  const uploadId = crypto.randomUUID();
  let confirmed = 0;
  // 0 字节文件（total=0）进度恒 100，避免 0/0 NaN 进 UI。
  const progressOf = (bytes: number) => (total > 0 ? (bytes / total) * 100 : 100);

  const sendChunk = (index: number): Promise<void> => {
    const start = index * UPLOAD_CHUNK_SIZE_BYTES;
    const end = Math.min(start + UPLOAD_CHUNK_SIZE_BYTES, total);
    const base = confirmed;
    return xhrUpload(
      `${uploadBase}/upload-chunk${pathQuery}`,
      new File([file.slice(start, end)], file.name, {
        type: file.type || "application/octet-stream",
      }),
      undefined,
      {
        signal: opts.signal,
        onRetryStart: opts.onRetryStart,
        onProgress: (percent) => {
          opts.onProgress?.(
            Math.min(((base + (percent / 100) * (end - start)) / total) * 100, 100),
          );
        },
        fields: { uploadId, index: String(index), total: String(totalChunks) },
        expect: "object",
      },
    ).then(() => {
      confirmed = end;
      // 块确认 = 服务端已收下该块：进度至少推到该块右端（下块 progress 事件到来前不回退）。
      opts.onProgress?.(progressOf(confirmed));
    });
  };

  const run = async (): Promise<UploadFileResponse> => {
    for (let index = 0; index < totalChunks; index++) {
      await sendChunk(index);
    }
    // 全部块确认 → 进入合并段（「处理中…」窗口）。
    opts.onUploadComplete?.();
    return xhrUpload(`${uploadBase}/upload-complete${pathQuery}`, null, opts.conflict, {
      signal: opts.signal,
      fields: { uploadId, total: String(totalChunks), name: file.name },
    });
  };
  return run();
};

/**
 * 项目内上传（分块管道：每块 200 = 服务端确认，进度由已确认字节驱动；onUploadComplete
 * = 全部块确认进入合并段；signal 支持 abort）。鉴权同 fetch：HttpOnly cookie 同源自动携带。
 */
export function uploadFileWithProgress(
  projectName: string,
  directoryPath: string,
  file: File,
  opts?: {
    conflict?: UploadConflictPolicy;
    onProgress?: (percent: number) => void;
    onUploadComplete?: () => void;
    onRetryStart?: () => void;
    signal?: AbortSignal;
  },
): Promise<UploadFileResponse> {
  const { conflict, onProgress, onUploadComplete, onRetryStart, signal } = opts ?? {};
  return uploadChunked(
    `/api/projects/${encodeURIComponent(projectName)}/files`,
    file,
    {
      conflict,
      onProgress,
      onUploadComplete,
      onRetryStart,
      signal,
    },
    withPathQuery("", directoryPath),
  );
}

/** 根层上传（分块管道，POST /api/root/files/upload-chunk + upload-complete）。 */
export function rootUploadFileWithProgress(
  file: File,
  conflict?: UploadConflictPolicy,
  opts?: {
    onProgress?: (percent: number) => void;
    onUploadComplete?: () => void;
    onRetryStart?: () => void;
    signal?: AbortSignal;
  },
): Promise<UploadFileResponse> {
  const { onProgress, onUploadComplete, onRetryStart, signal } = opts ?? {};
  return uploadChunked("/api/root/files", file, {
    conflict,
    onProgress,
    onUploadComplete,
    onRetryStart,
    signal,
  });
}

export async function previewProjectFile(
  projectName: string,
  path: string,
): Promise<ProjectFilePreviewResponse> {
  return fetchJson(projectFilePreviewPath(projectName, path), "api.projectFilePreviewFailed");
}

export async function listProjectGitDiff(projectName: string): Promise<GitDiffListResponse> {
  return fetchJson(projectGitDiffPath(projectName), "api.projectGitDiffFailed");
}

/** 03m2 提交（v1.4 批5）：勾选变更行 + 信息 → 新提交。renamed 服务端展开 pathspec 两端。 */
export async function commitProjectGit(
  projectName: string,
  paths: string[],
  message: string,
): Promise<GitCommitResponse> {
  return fetchJson(projectGitCommitPath(projectName), "api.projectGitCommitFailed", {
    body: JSON.stringify({ paths, message } satisfies GitCommitRequest),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

/** 03m3 放弃更改（v1.4 批5）：tracked 恢复 HEAD、untracked 删除（服务端逐项判定）。 */
export async function discardProjectGit(
  projectName: string,
  paths: string[],
): Promise<GitDiscardResponse> {
  return fetchJson(projectGitDiscardPath(projectName), "api.projectGitDiscardFailed", {
    body: JSON.stringify({ paths } satisfies GitDiscardRequest),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

/** 推送当前分支到 upstream（2026-12 上游分组批）：确认弹层后执行；远端慢，
 * 客户端超时必须**大于**后端 PUSH_TIMEOUT_MS（60s）+ 预检预算——两边贴死时弱网下
 * 客户端先 abort，用户看到的是泛化失败而不是后端的脱敏错误（code review M4）。
 * 让后端先超时：它回 PUSH_FAILED，前端按错误码映射文案。 */
export async function pushProjectGit(projectName: string): Promise<GitPushResponse> {
  return fetchJson(
    projectGitPushPath(projectName),
    "api.projectGitPushFailed",
    { method: "POST" },
    90_000,
  );
}

export async function getPagesConfig(projectName: string): Promise<PagesConfigResponse> {
  return fetchJson(pagesConfigPath(projectName), "api.projectPagesConfigFailed");
}

export async function updatePagesConfig(
  projectName: string,
  input: UpdatePagesConfigRequest,
): Promise<UpdatePagesConfigResponse> {
  return fetchJson(pagesConfigPath(projectName), "api.projectPagesUpdateFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies UpdatePagesConfigRequest),
  });
}

export async function getWikiIndex(projectName: string): Promise<WikiIndexResponse> {
  return fetchJson(wikiIndexPath(projectName), "api.wikiIndexFailed");
}

export async function getWikiPage(projectName: string, slug: string): Promise<WikiPage> {
  return fetchJson(wikiPagePath(projectName, slug), "api.wikiPageFailed");
}

/** wiki 全文搜索（M4 03p：标题/正文行命中，每页 ≤3 条匹配行）。 */
export async function searchWiki(projectName: string, query: string): Promise<WikiSearchResponse> {
  return fetchJson(
    `${wikiIndexPath(projectName)}/search?q=${encodeURIComponent(query)}`,
    "api.wikiSearchFailed",
  );
}

// ── MCP Apps（SEP-1865）宿主侧：ui:// 资源回源 ────────────────────────────────

/** mcp-ui-resource 响应：hub UI 资源单源表投喂的模板（宿主 iframe srcdoc 注入）。 */
export type McpUiResourceResponse = { mimeType: string; html: string };

/**
 * 取 hub UI 资源模板（ui://ar-hub/wiki-page 等）。ui 能力开关门控——未开项目 404
 * （不暴露原因原则）；渲染侧按 error 回退普通 tool 卡渲染。
 */
export async function getProjectMcpUiResource(
  projectName: string,
  uri: string,
): Promise<McpUiResourceResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/mcp-ui-resource?uri=${encodeURIComponent(uri)}`,
    "api.mcpUiResourceFailed",
  );
}

/**
 * 卡片反向 tools/call 的 api 代理(SEP-1865 阶段 4)。api 侧 HUB_APP_TOOLS 白名单
 * 门控（未开 ui / 非名单工具 → 404）,返回 hub 工具 CallToolResult 形状
 * {content, structuredContent?}。
 */
export async function callProjectMcpHubTool(
  projectName: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: string; text: string }>; structuredContent?: unknown }> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/mcp-hub-tools-call`,
    "api.mcpHubToolCallFailed",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, arguments: args }),
    },
  );
}

// ── Gen UI（生成式界面）：生成页 HTML 与 widgetState 读写 ─────────────────────

/** 生成页 HTML（`::gen-ui` 标记引用的 `.agents-remote/gen-ui/` 内文件）。 */
export async function getProjectGenUiFile(
  projectName: string,
  path: string,
): Promise<{ mimeType: string; html: string }> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/gen-ui-file?path=${encodeURIComponent(path)}`,
    "api.genUiFileFailed",
  );
}

/** 读会话 widgetState（GenUiWidgetCard seed 桥用；缺文件返回空态）。 */
export async function getProjectGenUiState(
  projectName: string,
  sessionId: string,
): Promise<GenUiSessionState> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/gen-ui-state?sessionId=${encodeURIComponent(sessionId)}`,
    "api.genUiStateFailed",
  );
}

/** 覆盖写会话 widgetState（GenUiWidgetCard 防抖 PUT；api 侧串行原子写 + 16KiB 硬闸）。 */
export async function putProjectGenUiState(
  projectName: string,
  sessionId: string,
  state: GenUiSessionState,
): Promise<GenUiSessionState> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/gen-ui-state?sessionId=${encodeURIComponent(sessionId)}`,
    "api.genUiStateFailed",
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state) },
  );
}

/**
 * pages serve 的对外干净 URL（/p/{name}{urlPath}）。web vite proxy 把 /p/{name}{urlPath}
 * rewrite 到 /api/projects/{name}/pages{urlPath}（见 web/vite.config.ts）。浏览器直访新标签页:
 * HttpOnly cookie Path=/ 自动携带——public 根免登录,token 根凭已登录态 cookie 放行。
 * 拼接实现 = shared `pagesServePath`（api 侧 MCP 绝对链接同一份，不再两处手抄）。
 */
export function pagesServeUrl(projectName: string, urlPath: string): string {
  return pagesServePath(projectName, urlPath);
}

export async function getProjectGitFileDiff(
  projectName: string,
  scope: GitDiffScope,
  path: string,
  context?: "full",
): Promise<GitFileDiffResponse> {
  return fetchJson(
    projectGitFileDiffPath(projectName, scope, path, context),
    "api.projectGitFileDiffFailed",
  );
}

export async function listProjectGitBranches(projectName: string): Promise<GitBranchListResponse> {
  return fetchJson(projectGitBranchesPath(projectName), "api.projectGitDiffFailed");
}

/** 与上游的差异（含 ahead / behind 两个方向的 commit 明细）。服务端按 HEAD 的 upstream
 *  计算，故仅用于「查看分支 == 实际检出分支」的语境。 */
export async function getProjectGitAheadBehind(
  projectName: string,
): Promise<GitAheadBehindResponse> {
  return fetchJson(projectGitAheadBehindPath(projectName), "api.projectGitDiffFailed");
}

export async function getProjectGitLog(
  projectName: string,
  branch?: string,
  offset = 0,
  limit?: number,
): Promise<GitCommitLogResponse> {
  const base = projectGitLogPath(projectName, branch);
  const params = new URLSearchParams();
  if (offset > 0) params.set("offset", String(offset));
  if (limit !== undefined) params.set("limit", String(limit));
  const qs = params.toString();
  const url = qs ? `${base}${base.includes("?") ? "&" : "?"}${qs}` : base;
  return fetchJson(url, "api.projectGitDiffFailed");
}

/**
 * D13 Wiki 注入（M4）：POST 一次 user prompt 到指定 agent 会话（与 claude-stream WS user 帧
 * 同一服务端管道——会话未打开也能注入）。供 wiki 阅读页「让 Agent 读这篇」选会话注入。
 */
export async function sendProjectSessionMessage(
  projectName: string,
  sessionId: string,
  text: string,
): Promise<SessionPromptInjectResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/sessions/${encodeURIComponent(sessionId)}/message`,
    "api.projectSessionMessageFailed",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text } satisfies SessionPromptInjectRequest),
    },
  );
}

export async function getProjectGitCompareFileDiff(
  projectName: string,
  base: string,
  compare: string,
  path: string,
  context?: "full",
): Promise<GitCompareFileDiffResponse> {
  return fetchJson(
    projectGitCompareFileDiffPath(projectName, base, compare, path, context),
    "api.projectGitDiffFailed",
  );
}

/** R7a commit 详情（03u：元信息 + 变更文件 numstat 列表）。 */
export async function getProjectGitCommitDetail(
  projectName: string,
  hash: string,
): Promise<GitCommitDetailResponse> {
  return fetchJson(
    `${projectGitCommitPath(projectName)}?hash=${encodeURIComponent(hash)}`,
    "api.projectGitDiffFailed",
  );
}

/** R7b commit 内单文件 diff（03u 点文件 → 对比基准 = 本次提交）。 */
export async function getProjectGitCommitFileDiff(
  projectName: string,
  hash: string,
  path: string,
): Promise<GitCommitFileDiffResponse> {
  return fetchJson(
    `${projectGitCommitPath(projectName)}?hash=${encodeURIComponent(hash)}&path=${encodeURIComponent(path)}`,
    "api.projectGitDiffFailed",
  );
}

export async function listAgentSessions(projectName: string): Promise<ListAgentSessionsResponse> {
  return fetchJson(agentSessionsPath(projectName), "api.agentSessionListFailed");
}

/** v1.5 批5：历史查询参数（filter/search/cursor；range 退役，恒全窗 + 服务端分页）。 */
export type AgentHistoryQuery = {
  filter: AgentHistoryFilter;
  search: string;
  /** keyset 游标（服务端 nextCursor 透传）；空串 = 首页。 */
  cursor: string;
};

export async function listAgentHistory(
  projectName: string,
  query: AgentHistoryQuery,
): Promise<ListAgentHistoryResponse> {
  const params = new URLSearchParams({
    filter: query.filter,
    search: query.search,
    cursor: query.cursor,
  });
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/agent-history?${params.toString()}`,
    "api.agentHistoryListFailed",
  );
}

/** v1.5 批5：跨项目历史全局作用域（iPad/Mac「全部」段；行带 projectName 限定符）。 */
export async function listGlobalAgentHistory(
  query: AgentHistoryQuery,
): Promise<ListAgentHistoryResponse> {
  const params = new URLSearchParams({
    filter: query.filter,
    search: query.search,
    cursor: query.cursor,
  });
  return fetchJson(`/api/agent-history?${params.toString()}`, "api.agentHistoryListFailed");
}

/** v1.5 批5：删除历史会话（单条，二次确认在 UI 层；hasActiveSession 服务端 409 拒绝）。 */
export async function deleteAgentHistory(
  projectName: string,
  sessionId: string,
  provider: AgentProvider,
): Promise<DeleteAgentHistoryResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/agent-history/${encodeURIComponent(sessionId)}?provider=${provider}`,
    "api.agentHistoryDeleteFailed",
    { method: "DELETE" },
  );
}

export async function createAgentSession(
  projectName: string,
  provider: AgentProvider,
  opts?: {
    claudeSessionId?: string;
    /** omp (ACP) session id——resume 经 session/load 全量回放历史。 */
    acpSessionId?: string;
    /** codex thread id——resume 经 thread/resume + thread/read 回放历史。 */
    codexThreadId?: string;
    /** pi session id——resume 经 `--session-id` 打开同一项目 session。 */
    piSessionId?: string;
    displayName?: string;
    model?: string;
    permissionMode?: string;
  },
): Promise<CreateAgentSessionResponse> {
  return fetchJson(agentSessionsPath(projectName), "api.agentSessionCreationFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider,
      claudeSessionId: opts?.claudeSessionId,
      acpSessionId: opts?.acpSessionId,
      codexThreadId: opts?.codexThreadId,
      piSessionId: opts?.piSessionId,
      displayName: opts?.displayName,
      model: opts?.model,
      permissionMode: opts?.permissionMode,
    } satisfies CreateAgentSessionRequest),
  });
}

export async function getAgentSession(
  projectName: string,
  sessionId: string,
): Promise<AgentSessionDetailResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}`,
    "api.agentSessionDetailFailed",
  );
}

export async function getSkillSlashCatalog(
  projectName: string,
  sessionId: string,
): Promise<SlashCommandDescriptionsResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/skill-slash-catalog`,
    "api.agentSessionDetailFailed",
  );
}

export async function closeAgentSession(
  projectName: string,
  sessionId: string,
): Promise<CloseAgentSessionResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/close`,
    "api.agentSessionCloseFailed",
    {
      method: "POST",
    },
  );
}

/** 双模式切换（chat ↔ terminal，2026-10-15）：同一会话换运行形态——服务端杀当前形态进程、
 *  以同 claudeSessionId 重启另一形态。严格 idle-only（working/blocked → 409）。 */
export async function switchAgentSessionMode(
  projectName: string,
  sessionId: string,
  mode: AgentSessionMode,
): Promise<SwitchAgentSessionModeResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/mode`,
    "api.agentSessionModeSwitchFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode } satisfies SwitchAgentSessionModeRequest),
    },
  );
}

export async function renameAgentSession(
  projectName: string,
  sessionId: string,
  displayName: string,
): Promise<RenameAgentSessionResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/rename`,
    "api.agentSessionRenameFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName } satisfies RenameSessionRequest),
    },
  );
}

/** 会话了结（settle，2026-11-13 T3 学习点②）：人的「这件事办完了」——移出活跃注意力集，
 *  不删除、可恢复关注；任何会话活动（发消息/审批）自动清除。settle=true 同时取消置顶
 *  （服务端单一位置裁决，见 docs/design/session-attention.md §2）。 */
export async function setAgentSessionSettled(
  projectName: string,
  sessionId: string,
  settled: boolean,
): Promise<SetAgentSessionSettledResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/settle`,
    "api.agentSessionSettleFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settled } satisfies SetSessionSettledRequest),
    },
  );
}

// ── Turn checkpoint（turn 级工作区快照 + 回滚，T3 学习点③）──

/** 列出会话的 turn checkpoints（refs 即索引，服务端 for-each-ref 投影）。 */
export async function listSessionCheckpoints(
  projectName: string,
  sessionId: string,
): Promise<SessionCheckpointListResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/checkpoints`,
    "api.checkpointListFailed",
  );
}

/** 某轮的 per-turn 文件改动（endpoint_n 对上一轮 endpoint / 本轮 baseline）。 */
export async function getSessionCheckpointDiff(
  projectName: string,
  sessionId: string,
  ordinal: number,
): Promise<SessionCheckpointDiffResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/checkpoints/${ordinal}/diff`,
    "api.checkpointDiffFailed",
  );
}

/** 回滚到某轮之前：文件恢复 +（claude 形态）对话 fork 截断。破坏性动作，UI 层必须强确认。 */
/** 回滚是服务端同步长动作（restore 60s 预算 + 对话 fork 就绪 20s 等待），
 *  默认 8s 兜底超时会先于服务端完成而误报失败。 */
const ROLLBACK_REQUEST_TIMEOUT_MS = 120_000;

export async function rollbackSessionCheckpoint(
  projectName: string,
  sessionId: string,
  ordinal: number,
  body: RollbackCheckpointRequest,
): Promise<RollbackCheckpointResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/checkpoints/${ordinal}/rollback`,
    "api.checkpointRollbackFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body satisfies RollbackCheckpointRequest),
    },
    ROLLBACK_REQUEST_TIMEOUT_MS,
  );
}

export async function updateAutoRetryConfig(
  projectName: string,
  sessionId: string,
  config: ClaudeAutoRetryConfig,
): Promise<UpdateAutoRetryResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/auto-retry`,
    "api.agentSessionAutoRetryFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ config } satisfies UpdateAutoRetryRequest),
    },
  );
}

// ── auto-retry 待发注入控制（M8 03d `.count`：取消 / 立即重试）──

export async function fetchAutoRetryStatus(
  projectName: string,
  sessionId: string,
): Promise<AutoRetryStatusResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/auto-retry/status`,
    "api.agentSessionAutoRetryFailed",
  );
}

export async function cancelAutoRetry(
  projectName: string,
  sessionId: string,
): Promise<AutoRetryStatusResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/auto-retry/cancel`,
    "api.agentSessionAutoRetryFailed",
    { method: "POST" },
  );
}

export async function fireAutoRetryNow(
  projectName: string,
  sessionId: string,
): Promise<AutoRetryStatusResponse> {
  return fetchJson(
    `${agentSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/auto-retry/fire`,
    "api.agentSessionAutoRetryFailed",
    { method: "POST" },
  );
}

// ── Chat sessions（全局，不绑项目，设计 workbench-views.md §3.1）──

const chatSessionsPath = () => "/api/chat-sessions";

const chatSessionPath = (sessionId: string) =>
  `${chatSessionsPath()}/${encodeURIComponent(sessionId)}`;

export async function listChatSessions(): Promise<ListChatSessionsResponse> {
  return fetchJson(chatSessionsPath(), "api.chatSessionListFailed");
}

export async function createChatSession(displayName?: string): Promise<CreateChatSessionResponse> {
  return fetchJson(chatSessionsPath(), "api.chatSessionCreationFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName } satisfies CreateChatSessionRequest),
  });
}

export async function getChatSession(sessionId: string): Promise<ChatSessionDetailResponse> {
  return fetchJson(chatSessionPath(sessionId), "api.chatSessionDetailFailed");
}

export async function renameChatSession(
  sessionId: string,
  displayName: string,
): Promise<RenameChatSessionResponse> {
  return fetchJson(`${chatSessionPath(sessionId)}/rename`, "api.chatSessionRenameFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName } satisfies RenameChatSessionRequest),
  });
}

export async function closeChatSession(sessionId: string): Promise<CloseChatSessionResponse> {
  return fetchJson(`${chatSessionPath(sessionId)}/close`, "api.chatSessionCloseFailed", {
    method: "POST",
  });
}

export async function pinChatSession(sessionId: string): Promise<UpdateChatSessionResponse> {
  return fetchJson(`${chatSessionPath(sessionId)}/pin`, "api.chatSessionPinFailed", {
    method: "POST",
  });
}

export async function unpinChatSession(sessionId: string): Promise<UpdateChatSessionResponse> {
  return fetchJson(`${chatSessionPath(sessionId)}/unpin`, "api.chatSessionUnpinFailed", {
    method: "POST",
  });
}

export async function archiveChatSession(sessionId: string): Promise<UpdateChatSessionResponse> {
  return fetchJson(`${chatSessionPath(sessionId)}/archive`, "api.chatSessionArchiveFailed", {
    method: "POST",
  });
}

export async function unarchiveChatSession(sessionId: string): Promise<UpdateChatSessionResponse> {
  return fetchJson(`${chatSessionPath(sessionId)}/unarchive`, "api.chatSessionUnarchiveFailed", {
    method: "POST",
  });
}

export type { ChatSession };

export async function listTerminalSessions(
  projectName: string,
): Promise<ListTerminalSessionsResponse> {
  return fetchJson(terminalSessionsPath(projectName), "api.terminalSessionListFailed");
}

export async function createTerminalSession(
  projectName: string,
  displayName?: string,
): Promise<CreateTerminalSessionResponse> {
  return fetchJson(terminalSessionsPath(projectName), "api.terminalSessionCreationFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName } satisfies CreateTerminalSessionRequest),
  });
}

export async function getTerminalSession(
  projectName: string,
  sessionId: string,
): Promise<TerminalSessionDetailResponse> {
  return fetchJson(
    `${terminalSessionsPath(projectName)}/${encodeURIComponent(sessionId)}`,
    "api.terminalSessionDetailFailed",
  );
}

export async function closeTerminalSession(
  projectName: string,
  sessionId: string,
): Promise<CloseTerminalSessionResponse> {
  return fetchJson(
    `${terminalSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/close`,
    "api.terminalSessionCloseFailed",
    {
      method: "POST",
    },
  );
}

export async function renameTerminalSession(
  projectName: string,
  sessionId: string,
  displayName: string,
): Promise<RenameTerminalSessionResponse> {
  return fetchJson(
    `${terminalSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/rename`,
    "api.terminalSessionRenameFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName } satisfies RenameSessionRequest),
    },
  );
}

/** terminal 会话了结（语义同 setAgentSessionSettled：终端的「事办完了」同样成立）。 */
export async function setTerminalSessionSettled(
  projectName: string,
  sessionId: string,
  settled: boolean,
): Promise<SetTerminalSessionSettledResponse> {
  return fetchJson(
    `${terminalSessionsPath(projectName)}/${encodeURIComponent(sessionId)}/settle`,
    "api.terminalSessionSettleFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settled } satisfies SetSessionSettledRequest),
    },
  );
}

export function sessionStreamUrl(
  projectName: string,
  sessionType: "agent" | "terminal",
  sessionId: string,
  cols?: number,
  rows?: number,
) {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  const resource = sessionType === "agent" ? "agent-sessions" : "terminal-sessions";
  const base = `${protocol}//${globalThis.location.host}/api/projects/${encodeURIComponent(projectName)}/${resource}/${encodeURIComponent(sessionId)}/stream`;
  // 仅当带有效尺寸时拼 query：后端 open() 在 capture 前先 reflow tmux 到该 cols/rows，
  // 使首个 snapshot 直接是容器 cols（避免光标错位 / 窄→宽过渡）。
  if (cols && rows && cols > 0 && rows > 0) {
    return `${base}?cols=${cols}&rows=${rows}`;
  }
  return base;
}

export function claudeStreamUrl(projectName: string, sessionId: string, since?: string) {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  const base = `${protocol}//${globalThis.location.host}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}/claude-stream`;
  return since ? `${base}?since=${encodeURIComponent(since)}` : base;
}

export function acpStreamUrl(projectName: string, sessionId: string) {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${globalThis.location.host}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}/acp-stream`;
}

export function codexStreamUrl(projectName: string, sessionId: string, since?: string) {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  const base = `${protocol}//${globalThis.location.host}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}/codex-stream`;
  // 增量回放锚（镜像 claudeStreamUrl）：最后可锚条目 id，服务端命中只下发锚后行。
  return since ? `${base}?since=${encodeURIComponent(since)}` : base;
}

export function piAgentStreamUrl(
  projectName: string,
  sessionId: string,
  since?: string,
  epoch?: string | null,
) {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  const base = `${protocol}//${globalThis.location.host}/api/projects/${encodeURIComponent(projectName)}/agent-sessions/${encodeURIComponent(sessionId)}/pi-agent-stream`;
  // 增量回放锚（镜像 codexStreamUrl）：最后一条可锚帧的顶层 seq（pi 消息无 id）。
  // epoch = 锚所属 runtime 进程；seq 跨重启不可比，服务端不匹配即按全量（code review P2）。
  if (!since) return base;
  const query = `since=${encodeURIComponent(since)}`;
  return epoch ? `${base}?${query}&epoch=${encodeURIComponent(epoch)}` : `${base}?${query}`;
}

export function piChatStreamUrl(chatId: string) {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${globalThis.location.host}/api/chat-sessions/${encodeURIComponent(chatId)}/stream`;
}

/** M5-b 全局审批流（§6.4）：变更推全量快照，sheet 打开期订阅。 */
export function approvalsStreamUrl() {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${globalThis.location.host}/api/approvals/stream`;
}

/** 会话壳统一推送（壳/内容分离）：壳元数据变更推全量快照，Workbench 根常开订阅。 */
export function sessionsStreamUrl() {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${globalThis.location.host}/api/sessions/stream`;
}

export function createEchoSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(`${protocol}//${window.location.host}/api/ws/echo`);
}

// ── Settings: claude 预设（凭证 + 模型映射）+ runtime 旋钮 ──────────

export async function getSettings(): Promise<GetSettingsResponse> {
  return fetchJson("/api/settings", "api.settingsFetchFailed");
}

// ── Settings: Web Push 通知（PWA 通知批）────────────────────────────

export async function getVapidPublicKey(): Promise<PushVapidPublicKeyResponse> {
  return fetchJson("/api/push/vapid-public-key", "api.pushSubscribeFailed");
}

export async function subscribePush(input: PushSubscribeRequest): Promise<{ ok: true }> {
  return fetchJson("/api/push/subscriptions", "api.pushSubscribeFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies PushSubscribeRequest),
  });
}

export async function unsubscribePush(input: PushUnsubscribeRequest): Promise<{ ok: true }> {
  return fetchJson("/api/push/subscriptions", "api.pushUnsubscribeFailed", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies PushUnsubscribeRequest),
  });
}

export async function updateNotificationSettings(
  input: UpdateNotificationSettingsRequest,
): Promise<UpdateNotificationSettingsResponse> {
  return fetchJson("/api/settings/notifications", "api.settingsUpdateFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies UpdateNotificationSettingsRequest),
  });
}

export async function createClaudePreset(
  input: CreateClaudePresetRequest,
): Promise<ClaudePresetResponse> {
  return fetchJson("/api/settings/runtimes/claude/presets", "api.presetCreateFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies CreateClaudePresetRequest),
  });
}

export async function updateClaudePreset(
  id: string,
  input: UpdateClaudePresetRequest,
): Promise<ClaudePresetResponse> {
  return fetchJson(
    `/api/settings/runtimes/claude/presets/${encodeURIComponent(id)}`,
    "api.presetUpdateFailed",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input satisfies UpdateClaudePresetRequest),
    },
  );
}

export async function deleteClaudePreset(id: string): Promise<DeleteClaudePresetResponse> {
  return fetchJson(
    `/api/settings/runtimes/claude/presets/${encodeURIComponent(id)}`,
    "api.presetDeleteFailed",
    {
      method: "DELETE",
    },
  );
}

export async function updateClaudeRuntime(
  input: UpdateClaudeRuntimeRequest,
): Promise<UpdateClaudeRuntimeResponse> {
  return fetchJson("/api/settings/runtimes/claude", "api.runtimeUpdateFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies UpdateClaudeRuntimeRequest),
  });
}

// pi runtime（chat 全局会话运行时，v5 presets 体系）：presets[] + activePresetId。
// apiKey 永不出 api 进程——POST/PUT 返回 masked，GET（getSettings）同样只带 apiKeyMasked。

// GET /api/settings/runtimes/pi/providers —— pi SDK 内置 provider 枚举（id + 显示名），
// 供设置弹窗 provider 选择器。无凭证只读；失败走 fetchJson 统一错误映射。
export async function listPiProviders(): Promise<ListPiProvidersResponse> {
  return fetchJson("/api/settings/runtimes/pi/providers", "api.piProvidersFailed");
}

export async function createPiPreset(input: CreatePiPresetRequest): Promise<PiPresetResponse> {
  return fetchJson("/api/settings/runtimes/pi/presets", "api.piPresetCreateFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies CreatePiPresetRequest),
  });
}

export async function updatePiPreset(
  id: string,
  input: UpdatePiPresetRequest,
): Promise<PiPresetResponse> {
  return fetchJson(
    `/api/settings/runtimes/pi/presets/${encodeURIComponent(id)}`,
    "api.piPresetUpdateFailed",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input satisfies UpdatePiPresetRequest),
    },
  );
}

export async function deletePiPreset(id: string): Promise<DeletePiPresetResponse> {
  return fetchJson(
    `/api/settings/runtimes/pi/presets/${encodeURIComponent(id)}`,
    "api.piPresetDeleteFailed",
    { method: "DELETE" },
  );
}

// ── pi 扩展包（项目级 pi provider 的插件机制；用户级 ~/.pi/agent/settings.json 单源）──
// 安装/卸载对**新会话**生效（pi 在会话启动时加载扩展）；响应一律返回安装后的全量列表，
// 调用方直接 setQueryData，不额外重查。安装走 npm，可能超过默认 8s——给 120s 并透传服务端
// 错误文案（npm 的失败原因对用户可读）。
export async function listPiPackages(): Promise<ListPiPackagesResponse> {
  return fetchJson("/api/pi/packages", "api.piPackagesFetchFailed");
}

export async function installPiPackage(source: string): Promise<InstallPiPackageResponse> {
  return fetchJson(
    "/api/pi/packages",
    "api.piPackageInstallFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source } satisfies InstallPiPackageRequest),
    },
    120_000,
    true,
  );
}

export async function removePiPackage(source: string): Promise<RemovePiPackageResponse> {
  return fetchJson(
    `/api/pi/packages?source=${encodeURIComponent(source)}`,
    "api.piPackageRemoveFailed",
    { method: "DELETE" },
    120_000,
    true,
  );
}

// ── 项目级 pi 运行时配置（~/.pi/agent；与终端 pi、项目 Pi 会话共享）──────────────
// 读状态 / 写 API key 凭证 / 登出 / 默认模型 / models.json 原文编辑。
// 凭据只写不回显：状态响应只含 {providerId,type}，不带任何密钥字段。
export async function getPiAgentStatus(): Promise<PiAgentStatusResponse> {
  return fetchJson("/api/pi/config", "api.piAgentFetchFailed");
}

export async function createPiAgentCredential(
  input: CreatePiAgentCredentialRequest,
): Promise<CreatePiAgentCredentialResponse> {
  return fetchJson("/api/pi/config/credentials", "api.piAgentCredentialCreateFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies CreatePiAgentCredentialRequest),
  });
}

export async function deletePiAgentCredential(
  providerId: string,
): Promise<DeletePiAgentCredentialResponse> {
  return fetchJson(
    `/api/pi/config/credentials?provider=${encodeURIComponent(providerId)}`,
    "api.piAgentCredentialDeleteFailed",
    { method: "DELETE" },
  );
}

export async function putPiAgentDefaultModel(
  input: PutPiAgentDefaultModelRequest,
): Promise<PutPiAgentDefaultModelResponse> {
  return fetchJson("/api/pi/config/default-model", "api.piAgentDefaultModelFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies PutPiAgentDefaultModelRequest),
  });
}

export async function getPiAgentModelsJson(): Promise<GetPiAgentModelsJsonResponse> {
  return fetchJson("/api/pi/config/models-json", "api.piAgentModelsJsonFetchFailed");
}

export async function putPiAgentModelsJson(content: string): Promise<PutPiAgentModelsJsonResponse> {
  return fetchJson(
    "/api/pi/config/models-json",
    "api.piAgentModelsJsonSaveFailed",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content } satisfies PutPiAgentModelsJsonRequest),
    },
    undefined,
    true,
  );
}

// PUT /api/settings/runtimes/pi 语义 = activate：只更新 activePresetId（空串 = 停用 pi）。
export async function updatePiRuntime(
  input: UpdatePiRuntimeRequest,
): Promise<UpdatePiRuntimeResponse> {
  return fetchJson("/api/settings/runtimes/pi", "api.piRuntimeUpdateFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies UpdatePiRuntimeRequest),
  });
}

// ACP runtime（per-provider 凭据切片）：PUT 更新指定 provider 的 apiKey/baseUrl。
// apiKey 空/缺省 = 不改；baseUrl 显式空串 = 删除（回退官方端点）。响应只带该 provider
// 的 masked 切片（原始 key 不出 api 进程）。
export async function updateAcpRuntime(
  input: UpdateAcpRuntimeRequest,
): Promise<UpdateAcpRuntimeResponse> {
  return fetchJson("/api/settings/runtimes/acp", "api.acpRuntimeUpdateFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies UpdateAcpRuntimeRequest),
  });
}

// codex runtime（凭据切片，单套无 provider 维度）：PUT 更新 apiKey/baseUrl。三态语义同
// ACP：apiKey 空/缺省 = 不改；baseUrl 显式空串 = 删除（回退 codex 自身凭证链）。响应只带
// masked 切片。
export async function updateCodexRuntime(
  input: UpdateCodexRuntimeRequest,
): Promise<UpdateCodexRuntimeResponse> {
  return fetchJson("/api/settings/runtimes/codex", "api.codexRuntimeUpdateFailed", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies UpdateCodexRuntimeRequest),
  });
}

// GET /api/agent-providers —— profile 注册表只读投影（settings UI per-provider 渲染源；
// 新 ACP CLI 注册后自动跟随）。
export async function fetchAgentProviders(): Promise<ListAgentProvidersResponse> {
  return fetchJson("/api/agent-providers", "api.agentProvidersFailed");
}

// 发现模型：后端用该预设凭证请求 /v1/models。上游凭证问题返回 HTTP 200 + {ok:false}
// （fetchJson 不抛，前端展示测试结果）；仅 preset 不存在等 API 层错误才抛（404）。
export async function listPresetModels(id: string): Promise<ListProviderModelsResponse> {
  return fetchJson(
    `/api/settings/runtimes/claude/presets/${encodeURIComponent(id)}/models`,
    "api.presetModelsFailed",
    { method: "POST" },
  );
}

// 测试连接（不落盘）：用表单内联凭证请求上游 /v1/models。新建态无 id；编辑态传 id，
// apiKey 留空时后端回退已保存原 key（原 key 永不出 api 进程，前端只持 masked）。
// 上游凭证问题同样返回 HTTP 200 + {ok:false}（fetchJson 不抛，前端展示测试结果）。
export async function testPresetModels(
  input: TestClaudePresetRequest,
): Promise<ListProviderModelsResponse> {
  return fetchJson("/api/settings/runtimes/claude/presets/test-models", "api.presetModelsFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input satisfies TestClaudePresetRequest),
  });
}

const projectFilesPath = (projectName: string, path: string) =>
  withPathQuery(`/api/projects/${encodeURIComponent(projectName)}/files`, path);

// 搜索参数名与前缀同源的其它搜索端点一致（`?q=`，见 searchWiki / searchSkills）；服务端
// 读 url.searchParams.get("q")（api/src/index.ts 03x 分支）。
const projectFileSearchPath = (projectName: string, query: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/files/search?q=${encodeURIComponent(query)}`;

const projectFileMkdirPath = (projectName: string, path: string) =>
  withPathQuery(`/api/projects/${encodeURIComponent(projectName)}/files/mkdir`, path);

const projectFileCreatePath = (projectName: string, path: string) =>
  withPathQuery(`/api/projects/${encodeURIComponent(projectName)}/files/create`, path);

const projectFileRenamePath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/files/rename`;

const projectFileSavePath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/files/save`;

const projectFileDeletePath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/files/delete`;

const projectFilePreviewPath = (projectName: string, path: string) =>
  withPathQuery(`/api/projects/${encodeURIComponent(projectName)}/files/preview`, path);

const projectGitDiffPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/diff`;

const projectGitFileDiffPath = (
  projectName: string,
  scope: GitDiffScope,
  path: string,
  context?: "full",
) => {
  const base = `${projectGitDiffPath(projectName)}/file?scope=${encodeURIComponent(scope)}&path=${encodeURIComponent(path)}`;
  return context === "full" ? `${base}&context=full` : base;
};

const projectGitBranchesPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/branches`;

const projectGitAheadBehindPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/ahead-behind`;

const projectGitCommitPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/commit`;

const projectGitDiscardPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/discard`;

const projectGitPushPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/push`;

const projectGitLogPath = (projectName: string, branch?: string) => {
  const base = `/api/projects/${encodeURIComponent(projectName)}/git/log`;
  return branch ? `${base}?branch=${encodeURIComponent(branch)}` : base;
};

const projectGitComparePath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/git/compare`;

const projectGitCompareFileDiffPath = (
  projectName: string,
  base: string,
  compare: string,
  path: string,
  context?: "full",
) => {
  const head = projectGitComparePath(projectName);
  const url = `${head}/file?base=${encodeURIComponent(base)}&compare=${encodeURIComponent(compare)}&path=${encodeURIComponent(path)}`;
  return context === "full" ? `${url}&context=full` : url;
};

const withPathQuery = (basePath: string, path: string) => {
  if (path.length === 0) {
    return basePath;
  }

  return `${basePath}?path=${encodeURIComponent(path)}`;
};

const pagesConfigPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/pages/config`;

const wikiIndexPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/wiki`;

const wikiPagePath = (projectName: string, slug: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/wiki/${encodeURIComponent(slug)}`;

const agentSessionsPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/agent-sessions`;

const terminalSessionsPath = (projectName: string) =>
  `/api/projects/${encodeURIComponent(projectName)}/terminal-sessions`;

let refreshPromise: Promise<boolean> | null = null;

const refreshAuth = () => {
  if (!refreshPromise) {
    refreshPromise = getAuthStatus().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
};

// ── Skills（市场发现 / 已装 / 安装 / 卸载 / 预览 / 源 CRUD） ──

export async function searchSkills(query: string): Promise<SkillMarketSearchResponse> {
  return fetchJson(
    `/api/skills/search?q=${encodeURIComponent(query)}`,
    "api.skillMarketFetchFailed",
  );
}

export async function listInstalledSkills(agent: SkillAgent): Promise<InstalledSkillsResponse> {
  return fetchJson(
    `/api/skills/installed?agent=${encodeURIComponent(agent)}`,
    "api.skillListFailed",
  );
}

export async function previewSkill(name: string, agent: SkillAgent): Promise<SkillPreviewResponse> {
  return fetchJson(
    `/api/skills/preview?name=${encodeURIComponent(name)}&agent=${encodeURIComponent(agent)}`,
    "api.skillPreviewFailed",
  );
}

/**
 * 市场未装技能的远端只读预览（GitHub raw 链路，服务端 20s 超时）。网络往返比本地预览慢，
 * 单独放宽 fetch 超时——默认 8s 会在慢网络下先炸（GitHub API + raw 两次往返）。
 */
export async function previewMarketSkill(
  source: string,
  skillId: string,
): Promise<SkillPreviewResponse> {
  return fetchJson(
    `/api/skills/market-preview?source=${encodeURIComponent(source)}&skillId=${encodeURIComponent(skillId)}`,
    "api.skillPreviewFailed",
    undefined,
    30_000,
  );
}

/** 市场技能单文件正文（详情页文件清单点开；raw 直连，放宽超时同 market-preview）。 */
export async function previewMarketSkillFile(
  source: string,
  path: string,
  dir = "",
): Promise<SkillFileResponse> {
  // dir = 技能目录前缀（market-preview 返回）：清单相对技能目录，端点按仓库根拼 raw URL。
  const qs = new URLSearchParams({ source, path });
  if (dir) qs.set("dir", dir);
  return fetchJson(`/api/skills/market-file?${qs}`, "api.skillPreviewFailed", undefined, 30_000);
}

/** 已装技能单文件正文（本地 FS 直读，快通道走默认超时）。 */
export async function previewSkillFile(
  name: string,
  agent: SkillAgent,
  path: string,
): Promise<SkillFileResponse> {
  return fetchJson(
    `/api/skills/file?name=${encodeURIComponent(name)}&agent=${encodeURIComponent(agent)}&path=${encodeURIComponent(path)}`,
    "api.skillPreviewFailed",
  );
}

/** 项目级已装技能单文件正文（<project>/.<agentHome>/skills/<name>）。 */
export async function previewProjectSkillFile(
  projectName: string,
  name: string,
  agent: SkillAgent,
  path: string,
): Promise<SkillFileResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/file?name=${encodeURIComponent(name)}&agent=${encodeURIComponent(agent)}&path=${encodeURIComponent(path)}`,
    "api.skillPreviewFailed",
  );
}

export async function installSkill(req: InstallSkillRequest): Promise<InstallSkillResponse> {
  // POST 秒回 taskId（202）：git clone 在后台 spawn，进度走 SSE（waitForSkillTask），用默认 8s 超时。
  return fetchJson("/api/skills/install", "api.skillInstallFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function uninstallSkill(req: UninstallSkillRequest): Promise<UninstallSkillResponse> {
  return fetchJson("/api/skills/uninstall", "api.skillUninstallFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function listSkillSources(): Promise<SkillSourcesResponse> {
  return fetchJson("/api/skills/sources", "api.skillListFailed");
}

export async function addSkillSource(req: AddSkillSourceRequest): Promise<AddSkillSourceResponse> {
  return fetchJson("/api/skills/sources", "api.skillSourceInvalid", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function removeSkillSource(id: string): Promise<RemoveSkillSourceResponse> {
  return fetchJson(`/api/skills/sources?id=${encodeURIComponent(id)}`, "api.skillListFailed", {
    method: "DELETE",
  });
}

// skill 更新检测/执行（第三方技能版本比对：读 .skill-lock.json hash vs GitHub Trees API）。
// 用户手动触发（useCheckSkillUpdates 手动 refetch），不自动批量（避 GitHub API 限速）。
// 检测任务化（2026-11-12 用户拍板「长耗时服务端操作走查询/任务机制，不拉长超时硬等」）：
// 服务端逐 repo 串行拉 GitHub Trees 实测 6-23s，同步 GET 曾把 8s fetch 超时打爆 → isFetching
// 提前归零 + retry 静默重发的状态跳变。现 POST 秒回 taskId（默认 8s 足够），进度走 SSE
// waitForSkillTask（与 install/update 同一任务链），结果随 done 帧（updates）带回。
export async function checkSkillUpdates(agent: SkillAgent): Promise<CheckSkillUpdatesResponse> {
  const { taskId } = await fetchJson<CheckSkillUpdatesStartResponse>(
    "/api/skills/updates",
    "api.skillUpdateCheckFailed",
    {
      method: "POST",
      body: JSON.stringify({ agent }),
      headers: { "content-type": "application/json" },
    },
  );
  const frame = await waitForSkillTask(taskId, "api.skillUpdateCheckFailed");
  return { updates: frame.updates ?? [] };
}

export async function updateSkill(req: UpdateSkillRequest): Promise<UpdateSkillResponse> {
  // POST 秒回 taskId（202）：git clone 重装在后台 spawn，进度走 SSE（waitForSkillTask），用默认 8s 超时。
  return fetchJson("/api/skills/update", "api.skillUpdateFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

// ── 项目级 skill（scope 由 URL 段表达：/api/projects/{name}/skills/*）──
// body 复用全局类型（InstallSkillRequest 等），与全局 skill 方法唯一差异是 URL 段。
// install/update 同样返 taskId（202），hook 接 waitForSkillTask（taskId UUID，项目/全局共享 SSE）。
export async function listProjectInstalledSkills(
  projectName: string,
  agent: SkillAgent,
): Promise<InstalledSkillsResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills?agent=${encodeURIComponent(agent)}`,
    "api.skillListFailed",
  );
}

export async function previewProjectSkill(
  projectName: string,
  name: string,
  agent: SkillAgent,
): Promise<SkillPreviewResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/preview?name=${encodeURIComponent(name)}&agent=${encodeURIComponent(agent)}`,
    "api.skillPreviewFailed",
  );
}

export async function installProjectSkill(
  projectName: string,
  req: InstallSkillRequest,
): Promise<InstallSkillResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/install`,
    "api.skillInstallFailed",
    {
      method: "POST",
      body: JSON.stringify(req),
      headers: { "content-type": "application/json" },
    },
  );
}

export async function uninstallProjectSkill(
  projectName: string,
  req: UninstallSkillRequest,
): Promise<UninstallSkillResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/uninstall`,
    "api.skillUninstallFailed",
    { method: "POST", body: JSON.stringify(req), headers: { "content-type": "application/json" } },
  );
}

export async function updateProjectSkill(
  projectName: string,
  req: UpdateSkillRequest,
): Promise<UpdateSkillResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/update`,
    "api.skillUpdateFailed",
    {
      method: "POST",
      body: JSON.stringify(req),
      headers: { "content-type": "application/json" },
    },
  );
}

// ── 停用/启用（v1.4 批6，09b）：技能 = 目录 rename；MCP = remove + stash。同步 POST。 ──

export async function disableSkill(req: SkillDisableRequest): Promise<SkillDisableResponse> {
  return fetchJson("/api/skills/disable", "api.skillDisableFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function enableSkill(req: SkillDisableRequest): Promise<SkillDisableResponse> {
  return fetchJson("/api/skills/enable", "api.skillDisableFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function disableProjectSkill(
  projectName: string,
  req: SkillDisableRequest,
): Promise<SkillDisableResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/disable`,
    "api.skillDisableFailed",
    { method: "POST", body: JSON.stringify(req), headers: { "content-type": "application/json" } },
  );
}

export async function enableProjectSkill(
  projectName: string,
  req: SkillDisableRequest,
): Promise<SkillDisableResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/skills/enable`,
    "api.skillDisableFailed",
    { method: "POST", body: JSON.stringify(req), headers: { "content-type": "application/json" } },
  );
}

export async function disableMcpServer(
  req: DisableMcpServerRequest,
): Promise<DisableMcpServerResponse> {
  return fetchJson("/api/mcp/disable", "api.mcpDisableFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function enableMcpServer(
  req: DisableMcpServerRequest,
): Promise<DisableMcpServerResponse> {
  return fetchJson("/api/mcp/enable", "api.mcpEnableFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function disableProjectMcpServer(
  projectName: string,
  req: DisableMcpServerRequest,
): Promise<DisableMcpServerResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/mcp/disable`,
    "api.mcpDisableFailed",
    { method: "POST", body: JSON.stringify(req), headers: { "content-type": "application/json" } },
  );
}

export async function enableProjectMcpServer(
  projectName: string,
  req: DisableMcpServerRequest,
): Promise<DisableMcpServerResponse> {
  return fetchJson(
    `/api/projects/${encodeURIComponent(projectName)}/mcp/enable`,
    "api.mcpEnableFailed",
    { method: "POST", body: JSON.stringify(req), headers: { "content-type": "application/json" } },
  );
}

// ── skill install/update 异步任务 SSE 订阅 ──
// POST /api/skills/install|update 立即返 taskId（202），后台 spawn skills CLI（git clone，分钟级）。
// 前端用 EventSource 订阅 /api/skills/task/:id/events，只消费 status 转换（两态 UI：spinner→done/error）。

/** 构造 SSE 订阅 URL（同源，EventSource 自动带 cookie 鉴权，/api/ 守卫天然覆盖）。 */
export function taskEventsUrl(taskId: string): string {
  return `/api/skills/task/${encodeURIComponent(taskId)}/events`;
}

/** 订阅任务进度帧；返回取消订阅函数（关闭 EventSource）。EventSource 自动重连，不在 onerror reject。 */
export function subscribeSkillTask(
  taskId: string,
  onFrame: (frame: SkillTaskFrame) => void,
): () => void {
  const es = new EventSource(taskEventsUrl(taskId));
  es.onmessage = (ev) => {
    try {
      onFrame(JSON.parse(ev.data) as SkillTaskFrame);
    } catch {
      // 忽略坏帧（EventSource 自动重连）
    }
  };
  return () => es.close();
}

/**
 * 等待任务到终态：done → resolve(frame)；failed → reject(failureKey 翻译)。
 * guard 兜底防永久 pending（> 服务端 300s INSTALL_SKILL_TIMEOUT_MS；正常服务端超时会推 failed 帧）。
 * failureKey 由调用方按 install/update 场景传入，保持与旧 fetchJson 失败 i18n 一致。
 */
const SKILL_TASK_GUARD_MS = 320_000;
export async function waitForSkillTask(
  taskId: string,
  failureKey: TranslationKey,
): Promise<SkillTaskFrame> {
  return new Promise<SkillTaskFrame>((resolve, reject) => {
    const unsubscribe = subscribeSkillTask(taskId, (frame) => {
      if (frame.status === "done") {
        clearTimeout(guard);
        unsubscribe();
        resolve(frame);
      } else if (frame.status === "failed") {
        clearTimeout(guard);
        unsubscribe();
        reject(new Error(resolveTranslation(failureKey)));
      }
    });
    const guard = setTimeout(() => {
      unsubscribe();
      reject(new Error(resolveTranslation(failureKey)));
    }, SKILL_TASK_GUARD_MS);
  });
}

// ── 项目 GitHub clone 导入（POST 秒回 taskId → SSE 进度，大仓库分钟级）──

/** POST /api/projects/clone：服务端同步校验后立即 202 返回 taskId，clone 在后台执行。 */
export async function cloneProject(req: CloneProjectRequest): Promise<CloneProjectResponse> {
  // 第 5 参开服务端 message 透传：clone 的 400/409/429 文案（SSH 拒绝/冲突/BUSY）在服务端
  // 已按错误类分类好，直通 UI 红框；SSE failed 帧同语义（waitForProjectCloneTask）。
  return fetchJson(
    "/api/projects/clone",
    "api.projectCloneFailed",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
    },
    API_REQUEST_TIMEOUT_MS,
    true,
  );
}

/** 订阅 clone 任务进度帧；返回取消订阅函数（EventSource 自动重连，不在 onerror reject）。 */
export function subscribeProjectCloneTask(
  taskId: string,
  onFrame: (frame: ProjectCloneTaskFrame) => void,
): () => void {
  const es = new EventSource(`/api/projects/clone/${encodeURIComponent(taskId)}/events`);
  es.onmessage = (ev) => {
    try {
      onFrame(JSON.parse(ev.data) as ProjectCloneTaskFrame);
    } catch {
      // 忽略坏帧（EventSource 自动重连）
    }
  };
  return () => es.close();
}

/** guard 兜底防永久 pending（> 服务端 300s clone 超时；正常服务端超时会推 failed 帧）。 */
const PROJECT_CLONE_TASK_GUARD_MS = 330_000;

/**
 * 等待 clone 任务终态并返回纳管项目。failed 帧优先透传服务端分类后的干净文案
 * （不是 i18n 键——clone 的失败分类在服务端完成）；done 帧缺 project 视为异常。
 */
export async function waitForProjectCloneTask(
  taskId: string,
  onFrame?: (frame: ProjectCloneTaskFrame) => void,
): Promise<Project> {
  return new Promise<Project>((resolve, reject) => {
    const unsubscribe = subscribeProjectCloneTask(taskId, (frame) => {
      onFrame?.(frame);
      if (frame.status === "done") {
        clearTimeout(guard);
        unsubscribe();
        if (!frame.project) {
          reject(new Error(resolveTranslation("api.projectCloneFailed")));
          return;
        }
        resolve(frame.project);
      } else if (frame.status === "failed") {
        clearTimeout(guard);
        unsubscribe();
        reject(new Error(frame.error?.message ?? resolveTranslation("api.projectCloneFailed")));
      }
    });
    const guard = setTimeout(() => {
      unsubscribe();
      reject(new Error(resolveTranslation("api.projectCloneFailed")));
    }, PROJECT_CLONE_TASK_GUARD_MS);
  });
}

// ── MCP（外部 server 管理：user scope ~/.claude.json / project scope .mcp.json）──
// agent 实例由 CLI 原生合并生效，这里只管配置。project scope 走 /api/projects/{name}/mcp。

/** MCP 官方市场（registry.modelcontextprotocol.io）搜索（api server 代理，无缓存）。 */
export async function searchMcpMarket(query: string): Promise<McpMarketSearchResponse> {
  return fetchJson(`/api/mcp/search?q=${encodeURIComponent(query)}`, "api.mcpMarketFetchFailed");
}

/** 单条 MCP 市场详情（registryName = reverse-domain 全名）。 */
export async function getMcpMarketDetail(registryName: string): Promise<McpMarketDetailResponse> {
  return fetchJson(
    `/api/mcp/market-detail?name=${encodeURIComponent(registryName)}`,
    "api.mcpMarketDetailFailed",
  );
}

export async function listMcpServers(
  scope: McpScope,
  projectName?: string,
): Promise<ListMcpServersResponse> {
  const path =
    scope === "project" && projectName
      ? `/api/projects/${encodeURIComponent(projectName)}/mcp`
      : "/api/mcp";
  return fetchJson(path, "api.mcpListFailed");
}

export async function addMcpServer(
  req: AddMcpServerRequest,
  scope: McpScope,
  projectName?: string,
): Promise<AddMcpServerResponse> {
  const path =
    scope === "project" && projectName
      ? `/api/projects/${encodeURIComponent(projectName)}/mcp/add`
      : "/api/mcp/add";
  return fetchJson(path, "api.mcpAddFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

export async function removeMcpServer(
  name: string,
  scope: McpScope,
  projectName?: string,
): Promise<RemoveMcpServerResponse> {
  const path =
    scope === "project" && projectName
      ? `/api/projects/${encodeURIComponent(projectName)}/mcp/remove`
      : "/api/mcp/remove";
  return fetchJson(path, "api.mcpRemoveFailed", {
    method: "POST",
    body: JSON.stringify({ name }),
    headers: { "content-type": "application/json" },
  });
}

export async function updateMcpServer(
  req: UpdateMcpServerRequest,
  scope: McpScope,
  projectName?: string,
): Promise<UpdateMcpServerResponse> {
  const path =
    scope === "project" && projectName
      ? `/api/projects/${encodeURIComponent(projectName)}/mcp/update`
      : "/api/mcp/update";
  return fetchJson(path, "api.mcpUpdateFailed", {
    method: "POST",
    body: JSON.stringify(req),
    headers: { "content-type": "application/json" },
  });
}

// ── 全局总览置顶会话（跨设备共享，存服务端 state.yaml overview 模块）──
// sessionId 走 path 段（encodeURIComponent），与后端 POST/DELETE /:sessionId 对齐。

export async function listPinnedSessions(): Promise<PinnedSessionsResponse> {
  return fetchJson("/api/state/overview/pinned-sessions", "api.pinnedSessionsFailed");
}

export async function pinSession(sessionId: string): Promise<PinnedSessionsResponse> {
  return fetchJson(
    `/api/state/overview/pinned-sessions/${encodeURIComponent(sessionId)}`,
    "api.pinnedSessionsFailed",
    { method: "POST" },
  );
}

export async function unpinSession(sessionId: string): Promise<PinnedSessionsResponse> {
  return fetchJson(
    `/api/state/overview/pinned-sessions/${encodeURIComponent(sessionId)}`,
    "api.pinnedSessionsFailed",
    { method: "DELETE" },
  );
}

/**
 * REST JSON 请求默认超时：兜底移动端网络切换 / 隧道断连导致的 fetch 无限挂死（降级为失败 +
 * queryClient retry）。不救"慢"——偶发尖峰 <8s 不触发（救慢靠后端 TTL 降频 + stale-while-revalidate），
 * 只防单请求永久 pending。两处 fetch 各新建 signal（retry 不共享首次剩余时长）。
 *
 * 慢操作（install/update 的 git clone 分钟级）已异步化：POST 秒回 taskId，进度走 SSE
 * （见 waitForSkillTask），不再经此 fetchJson 长超时。
 */
const API_REQUEST_TIMEOUT_MS = 8_000;

const fetchJson = async <T>(
  url: string,
  failureKey: TranslationKey,
  init?: RequestInit,
  timeoutMs: number = API_REQUEST_TIMEOUT_MS,
  /** 透传服务端结构化错误的 message（默认丢弃、用本地化文案）。clone 用：失败分类文案在服务端完成。 */
  passthroughServerMessage = false,
): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (response.status === 401) {
    const refreshed = await refreshAuth();

    if (refreshed) {
      const retryResponse = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (retryResponse.ok) {
        return retryResponse.json();
      }

      throw new ApiClientError(
        `${resolveTranslation(failureKey)}: ${retryResponse.status}`,
        undefined,
        retryResponse.status,
      );
    }

    window.dispatchEvent(new CustomEvent("auth:unauthenticated"));
    throw new ApiClientError(
      `${resolveTranslation(failureKey)}: ${response.status}`,
      undefined,
      response.status,
    );
  }

  if (!response.ok) {
    // 服务端结构化错误（{error:{code,...}}）的 code 透传到 Error 对象，供按码分流；
    // message 保持本地化文案 + status 不变（passthroughServerMessage 时改用服务端原文）。
    // 非 JSON 体解析失败 → code undefined，行为同旧。
    let code: string | undefined;
    let serverMessage: string | undefined;
    try {
      const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
      if (typeof body?.error?.code === "string") code = body.error.code;
      if (passthroughServerMessage && typeof body?.error?.message === "string") {
        serverMessage = body.error.message;
      }
    } catch {
      // 非 JSON 响应体（网关错误页等）——无 code，同旧行为。
    }
    throw new ApiClientError(
      passthroughServerMessage && serverMessage
        ? serverMessage
        : `${resolveTranslation(failureKey)}: ${response.status}`,
      code,
      response.status,
    );
  }

  return response.json();
};

// ── 客户端诊断日志上传（通用诊断基建） ──────────────────────────────

/** POST /api/diag：把诊断环形缓冲整包上传（服务端落盘供建议排查）。 */
export async function uploadDiagLog(input: { entries: DiagEntry[] }): Promise<{ ok: true }> {
  return fetchJson("/api/diag", "api.diagUploadFailed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}
