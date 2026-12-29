export type Project = {
  name: string;
  path: string;
  /** 服务端 $HOME（os.homedir()）：web 侧会话目录行做 `~` 缩写的派生源（v1.6）。
   *  optional——旧 API 响应无此字段，前端缺省时原样展示绝对路径。 */
  homePath?: string;
  agentSessionCount: number;
  terminalSessionCount: number;
  gitBranch?: string;
};

export type ProjectFileEntryType = "directory" | "file";

export type ProjectFileEntry = {
  name: string;
  path: string;
  type: ProjectFileEntryType;
  hidden: boolean;
  size: number | null;
  /** 文件修改时间（epoch ms；目录恒缺省）——移动文件工具 03o 行尾相对时间（M4）。 */
  mtimeMs?: number;
};

export type ProjectFileListResponse = {
  projectName: string;
  path: string;
  parentPath: string | null;
  entries: ProjectFileEntry[];
  /**
   * 根 listing（listRootFiles）专属：服务器根绝对路径（realpath 后）。客户端 crumb 根段取
   * basename 显示真实根目录名——v1.6 真机反馈：硬编码 i18n 根名（"agents-remote"）属伪造
   * 数据，部署目录名因机器而异。项目 listing 不带此字段。
   */
  rootPath?: string;
};

/** GET files/search 命中项（03x 文件搜索）：相对路径 + 目录/文件 + 元数据（hrow 行渲染）。 */
export type ProjectFileSearchMatch = {
  /** 项目内相对路径（03x ②「结果显示相对路径」）。 */
  path: string;
  name: string;
  type: ProjectFileEntryType;
  size: number | null;
  mtimeMs?: number;
};

/**
 * GET /api/projects/:name/files/search?q= 响应（M8 03x）：项目内文件名子串匹配（大小写不敏感），
 * 递归跳过 `.git`/`node_modules`；`truncated` = 命中数达到上限截断（客户端提示「仅显示前 N 个」）。
 */
export type ProjectFileSearchResponse = {
  projectName: string;
  query: string;
  matches: ProjectFileSearchMatch[];
  truncated: boolean;
};

/** 上传同名冲突处置（03z 三选）：缺省 = 维持 409 硬拒；overwrite = 覆盖；keepBoth = 派生 `name(1).ext`。 */
export type UploadConflictPolicy = "overwrite" | "keepBoth";

/**
 * 分块上传块大小（2MiB）：客户端按此切片串行上传，每块 200 = 服务端确认收到——进度由
 * 「已确认字节」驱动而非浏览器 send buffer 猜测（移动 tunnel 链路下 upload.onload 早于
 * 服务端收完是常态，单请求版曾因此假进度 + 30s 窗口误判）。小文件 = 1 块的特例，同一
 * 条管道（客户端不保留单请求路径）。
 */
export const UPLOAD_CHUNK_SIZE_BYTES = 2 * 1024 * 1024;

/** 分块上传单块确认响应（chunk 端点 200 的 body）。 */
export type UploadChunkResponse = {
  index: number;
  bytes: number;
};

export type ProjectFilePreviewMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "image/svg+xml";

export type ProjectUnsupportedFilePreviewReason = "unsupported_type" | "binary_text";

export type ProjectTextFilePreview = {
  type: "text";
  projectName: string;
  path: string;
  name: string;
  size: number;
  content: string;
  /** 文件修改时间（epoch ms）——移动预览 03q meta「更新 …」（M4）。 */
  mtimeMs: number;
};

export type ProjectImageFilePreview = {
  type: "image";
  projectName: string;
  path: string;
  name: string;
  size: number;
  mediaType: ProjectFilePreviewMediaType;
  dataUrl: string;
};

export type ProjectUnsupportedFilePreview = {
  type: "unsupported";
  projectName: string;
  path: string;
  name: string;
  size: number;
  reason: ProjectUnsupportedFilePreviewReason;
};

export type ProjectTooLargeFilePreview = {
  type: "too_large";
  projectName: string;
  path: string;
  name: string;
  size: number;
  limitBytes: number;
};

export type ProjectFilePreviewResponse =
  | ProjectTextFilePreview
  | ProjectImageFilePreview
  | ProjectUnsupportedFilePreview
  | ProjectTooLargeFilePreview;

// ── Pages 静态托管（per-project `.agents-remote/pages.json`）──────────
// 类 nginx 简化：用户配置若干「URL 路径 → 项目内目录」静态根映射，内容（由用户/Agent
// 自行产出，我们不管来源）直接通过 URL 访问。默认 public，per-根可选 token 鉴权。
// producer = 用户交互的 Agent（经我们提供的工具维护内容），consumer = 我们渲染/serve。
export type PagesRootAuth = "public" | "token";

export type PagesRoot = {
  /** URL 路径前缀，规范化的绝对路径，如 "/" "/docs"。空串非法。规范化见后端 normalizeUrlPath。 */
  urlPath: string;
  /** 项目内相对目录，如 "site" "site/dist"。空串非法（防整盘暴露）；含 ".." 段非法。 */
  fsDir: string;
  auth: PagesRootAuth;
};

/** 写盘结构。API 返回「生效视图」：缺文件 → 兜底默认根（site/→/ public）；文件存在含 roots:[] = 显式关闭（无兜底）。 */
export type PagesConfig = {
  schemaVersion: 1;
  roots: PagesRoot[];
};

export type PagesConfigResponse = { config: PagesConfig };

/** PUT 整体覆盖写（简单语义）。 */
export type UpdatePagesConfigRequest = { roots: PagesRoot[] };
export type UpdatePagesConfigResponse = { config: PagesConfig };

/**
 * 页面 serve 路径单源（web 链接 / iframe src、api MCP 工具的绝对 URL 都从这里拼）。
 * urlPath 须含前导 "/"（根传 "/"）；根返回带尾斜杠 `/p/{name}/`——触发 index.html 默认页，
 * 且页面内相对路径资源按目录解析。项目名做 encodeURIComponent（可含 `/` 之外的特殊字符）。
 */
export function pagesServePath(projectName: string, urlPath: string): string {
  const path = urlPath.startsWith("/") ? urlPath : `/${urlPath}`;
  return `/p/${encodeURIComponent(projectName)}${path === "/" ? "/" : path}`;
}

// ── Gen UI（生成式界面，ZCode Gen UI 契约对齐）──────────────────────────

/** GET /api/projects/{name}/gen-ui-file 响应：生成页 HTML 单文件（≤1MB，service 层闸）。 */
export type GenUiFileResponse = {
  mimeType: "text/html";
  html: string;
};

/** 单个生成页的 widgetState（双槽契约：只有 modelContent 进下轮上下文）。 */
export type GenUiWidgetState = {
  /** 生成页路径，相对项目根，必须落在 `.agents-remote/gen-ui/` 内。 */
  path: string;
  title?: string;
  /** 进模型上下文的槽（回流组装 `<gen-ui-context>` 块的唯一来源）。 */
  modelContent?: string;
  /** 仅本浏览器会话的私有槽（不进上下文、不回流）。 */
  privateContent?: string;
  updatedAt: string;
};

/** 会话级 widgetState 存储（`.agents-remote/gen-ui/state/{sessionId}.json`）。
 *  双槽合计 ≤16KiB 硬闸（写入侧）；widgets ≤32 项；同 path 覆盖。 */
export type GenUiSessionState = {
  schemaVersion: 1;
  widgets: GenUiWidgetState[];
};

// ── Canvas（画布文档，Excalidraw ⭄对话循环，契约 §12.2）────────────────

/** 画布元素：excalidraw 原生元素形状由前端渲染层拥有，api 视作带稳定 id 的
 *  不透明 JSON 对象（只校验 id 存在/唯一与大小闸，不深校验字段）。 */
export type CanvasElement = { id: string } & Record<string, unknown>;

/** 画布操作（apply_operations 语义：按元素 id 增改删）。update 为浅合并 patch。 */
export type CanvasOperation =
  | { op: "add"; element: CanvasElement }
  | { op: "update"; elementId: string; patch: Record<string, unknown> }
  | { op: "remove"; elementId: string };

/** 画布文档落盘结构（`.agents-remote/canvas/{docId}.json`）。
 *  operations = operationId 幂等表（同 id 重放直接复用结果，FIFO 淘汰最旧）。 */
export type CanvasDoc = {
  schemaVersion: 1;
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
  elements: CanvasElement[];
  operations: Record<string, { revision: number; appliedAt: string }>;
};

/** read_scene / create_diagram / apply_operations 的场景响应。 */
export type CanvasSceneResponse = {
  id: string;
  title: string;
  revision: number;
  elements: CanvasElement[];
  /** apply 幂等重放时 true（元素未变，revision 为该 op 首次落盘值）。 */
  duplicate?: boolean;
};

/** export_diagram：导出 excalidraw 原生 JSON（可保存为 .excalidraw 文件）。 */
export type CanvasExportResponse = {
  id: string;
  title: string;
  revision: number;
  /** excalidraw 文件格式内容（JSON.stringify 后的 {type:"excalidraw",...}）。 */
  content: string;
};

export type GitDiffScope = "worktree" | "staged";

export type GitDiffFileStatus = "modified" | "added" | "deleted" | "renamed";

export type GitDiffFileSummary = {
  path: string;
  previousPath?: string;
  status: GitDiffFileStatus;
  scope: GitDiffScope;
  /** R1 numstat：新增/删除行数。null = binary 文件或 untracked（无 numstat）。 */
  addedLines: number | null;
  removedLines: number | null;
};

/** R2 当前分支 + 相对 upstream 的 ahead/behind 态势。 */
export type GitBranchStatus = {
  name: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
};

export type GitDiffListResponse =
  | {
      repository: true;
      projectName: string;
      files: GitDiffFileSummary[];
      /** R2 当前分支态势（detached/无 upstream 时仍返回 { name } 降级）。 */
      branch?: GitBranchStatus;
    }
  | {
      repository: false;
      projectName: string;
      reason: "not_git_repository";
    };

export type GitFileDiffResponse = {
  repository: true;
  projectName: string;
  path: string;
  previousPath?: string;
  scope: GitDiffScope;
  status: GitDiffFileStatus;
  diff: string;
};

/** R3 分支列表项。name = refname:short（main / origin/main）。merged = 已并入当前分支（03v 置灰）。 */
export type GitBranch = {
  name: string;
  type: "local" | "remote";
  isCurrent?: boolean;
  merged?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  lastCommitShort?: string;
};

/** R3 分支列表响应。current = 当前分支名（detached = "HEAD"）。 */
export type GitBranchListResponse = {
  current: string;
  branches: GitBranch[];
};

// ── v1.4 批5 Git 写操作（03m2 提交 / 03m3 放弃）─────────────────────────────

/** 提交请求：paths = 变更列表成员（entry.path；renamed 由服务端补 previousPath），
 * message 必填非空（服务端 trim 后 ≤2000）。 */
export type GitCommitRequest = {
  paths: string[];
  message: string;
};

/** 提交响应：hash = 新提交全 hash，branch = 提交所在分支（detached = "HEAD"）。 */
export type GitCommitResponse = {
  hash: string;
  branch: string;
  filesCommitted: number;
};

/** 放弃请求：paths = 变更列表成员（tracked 恢复 HEAD / untracked 删除）。 */
export type GitDiscardRequest = {
  paths: string[];
};

/** 单文件放行动作：restored = git restore 回 HEAD；deleted = untracked 文件移除。 */
export type GitDiscardResult = {
  path: string;
  action: "restored" | "deleted";
};

export type GitDiscardResponse = {
  results: GitDiscardResult[];
};

/** 推送响应（2026-12 上游分组批）：branch = 当前分支，upstream = 追踪远端名，
 * ahead = 推送前领先上游的提交数（0 = 无待推送内容）。 */
export type GitPushResponse = {
  branch: string;
  upstream: string;
  ahead: number;
};

/** R4/R6 共享 commit 项（git log %h/%an/%ar/%s；isoDate = %ci 日期段，客户端日期分组用，M4 R6 增强可选字段）。 */
export type GitCommitLogItem = {
  hash: string;
  message: string;
  author: string;
  relativeTime: string;
  /** ISO 8601 提交时间（%ci，如 2026-09-21 10:30:00 +0800 截取的本地日期）；M4 起提供。 */
  isoDate?: string;
};

/** R6 commit 历史（branch = "" 表示 HEAD/默认）。offset = 分页偏移（"加载更早"，与 limit 配合）；
 * total = 该 ref 全量提交数（rev-list --count，M4：03t meta「共 N 次提交」+ loadMore 终止判断）。 */
export type GitCommitLogResponse = {
  branch: string;
  total: number;
  commits: GitCommitLogItem[];
};

/** R4 当前分支相对 upstream 的领先/落后 commit 差异。 */
export type GitAheadBehindResponse = {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  aheadCommits: GitCommitLogItem[];
  behindCommits: GitCommitLogItem[];
};

/** R5 分支间 diff 文件项（`base..compare`，无 scope 概念——两 ref 间差异不属 worktree/staged）。 */
export type GitCompareFileSummary = {
  path: string;
  previousPath?: string;
  status: GitDiffFileStatus;
  /** numstat 行数；null = binary（无 numstat）。 */
  addedLines: number | null;
  removedLines: number | null;
};

/** R5 分支间 diff 文件列表（`git diff base..compare`）。 */
export type GitCompareDiffResponse =
  | {
      repository: true;
      projectName: string;
      base: string;
      compare: string;
      files: GitCompareFileSummary[];
    }
  | {
      repository: false;
      projectName: string;
      reason: "not_git_repository";
    };

/** R5 分支间单文件 diff（`git diff base..compare -- path`）。 */
export type GitCompareFileDiffResponse = {
  repository: true;
  projectName: string;
  base: string;
  compare: string;
  path: string;
  previousPath?: string;
  status: GitDiffFileStatus;
  diff: string;
};

/** R7a 单 commit 元信息（03u 提交详情头部）。 */
export type GitCommitDetailMeta = {
  hash: string;
  message: string;
  author: string;
  relativeTime: string;
  /** ISO 8601 提交时间（%ci）。 */
  isoDate: string;
};

/** R7a commit 详情（元信息 + 变更文件 numstat 列表；文件项复用 R5 GitCompareFileSummary，无 scope 概念）。 */
export type GitCommitDetailResponse =
  | {
      repository: true;
      projectName: string;
      meta: GitCommitDetailMeta;
      files: GitCompareFileSummary[];
    }
  | {
      repository: false;
      projectName: string;
      reason: "not_git_repository";
    };

/** R7b commit 内单文件 diff（`git diff-tree -p --root <hash> -- path`；base/compare 回填 `${hash}^`/hash 供客户端展示）。 */
export type GitCommitFileDiffResponse = {
  repository: true;
  projectName: string;
  hash: string;
  base: string;
  compare: string;
  path: string;
  previousPath?: string;
  status: GitDiffFileStatus;
  diff: string;
};

/** D13 Wiki 注入（M4）：REST 触发一次 user prompt（与 claude-stream WS `user` 帧同一管道
 *  ensureRunning → stdin write → live echo），供 wiki 阅读页「让 Agent 读这篇」在会话未打开
 *  时后台注入。text 为最终 prompt 全文（客户端模板 wiki.injectPrompt + 页面正文拼装）。 */
export type SessionPromptInjectRequest = {
  text: string;
  /** 发送幂等（M3）：客户端生成的请求 id（合法 uuid 才参与；非法/缺省 = 服务端生成锚）。
   *  同 id 重复提交命中已消费台账 → 幂等重放（deduplicated:true，不二次注入）。 */
  clientRequestId?: string;
};

export type SessionPromptInjectResponse = {
  delivered: true;
  projectName: string;
  sessionId: string;
  /** 幂等重放：clientRequestId 命中已消费台账 → 本次未注入（此前已注入过）。 */
  deduplicated?: true;
  /** 实际用作 CLI 锚的 uuid（客户端 clientRequestId 或服务端生成；stdin 行/echo/checkpoint 三方同 id）。 */
  anchorUuid?: string;
};

export type ProjectListResponse = {
  projects: Project[];
};

export type CreateProjectRequest = {
  path?: string;
};

export type CreateProjectResponse = {
  project: Project;
};

// POST /api/projects/clone：输入 GitHub 公开仓库链接，服务端 git clone 到 PROJECTS_ROOT
// 一级目录并纳管为项目。立即返 202（异步任务，clone 在后台跑）；完成态走 SSE
// ProjectCloneTaskFrame（GET /api/projects/clone/:taskId/events）。
export type CloneProjectRequest = {
  url: string;
  /** 目标项目名；缺省取仓库名（服务端归一化为权威）。 */
  name?: string;
};

export type CloneProjectResponse = { taskId: string; status: "running" };

export type ProjectDetailResponse = {
  project: Project;
};

/**
 * 删除项目（v1.5 §3.2）：语义 = **移出工作台管理**（默认，磁盘文件保留、可重新 adopt）或
 * 彻底销毁（`deleteFiles=true`，用户显式勾选）。两条路径都：关闭全部实例（含运行中）、
 * 清除该项目的会话历史、移出全局置顶记录。`filesDeleted` 报告磁盘文件是否真被删除。
 */
export type DeleteProjectResponse = {
  deleted: true;
  projectName: string;
  filesDeleted: boolean;
};

/** v1.5 §3.2 重命名项目（关闭全部实例 + 磁盘目录迁移 + 会话历史归属跟迁）。 */
export type RenameProjectRequest = {
  name: string;
};

export type RenameProjectResponse = {
  project: Project;
};

/**
 * 全局总览候选：聚合所有 project 的活跃实例（agent/terminal），供 global overview 单请求铺开。
 * 替代前端 1+2N 瀑布（listProjects → 每项目 listAgent/listTerminal）。type/provider/status 统一
 * session 语义；subtitle = terminal lastCommand / agent lastAssistantMessage（经第二阶段
 * /api/overview/subtitles 慢填充，与项目总览同款 JSONL 读取机制）。
 */
/** 会话血缘（M4，T3 #9 前置）：admin session_create 创建的 child 会话记录发起会话身份。
 *  可选字段零迁移（旧 metadata / 无 origin 场景缺省 undefined；前端暂不消费，调试可见）。 */
export type SessionCreatedBy = {
  projectName: string;
  sessionId: string;
};

export type OverviewCandidate = {
  type: "agent" | "terminal";
  projectName: string;
  sessionId: string;
  displayName: string;
  status: AgentSessionStatus | TerminalSessionStatus;
  provider?: AgentProvider;
  /** 运行形态（仅 agent 会话携带；缺省 chat）。terminal 原生会话无此字段。 */
  mode?: AgentSessionMode;
  updatedAt?: string;
  createdAt?: string;
  /** 卡片第二行（terminal=lastCommand / agent=lastAssistantMessage）；缺失则卡片不显第二行。 */
  subtitle?: string;
  /** 人的「这件事办完了」时刻（settle，2026-11-13）；缺省 = 未了结。正交于 status：settled
   *  会话不删除、可继续打开，有活动即自动清除（见 session-attention.md）。 */
  settledAt?: string;
  /** 血缘（M4）：admin session_create 创建的 child 会话带发起会话身份。 */
  createdBy?: SessionCreatedBy;
};

/** GET /api/overview 响应：全 project 名（含无实例 project，grouped 视图空状态用）+ 全候选。 */
export type OverviewResponse = {
  projectNames: string[];
  candidates: OverviewCandidate[];
};

/** 会话壳元数据（/api/sessions/stream 快照行）：OverviewCandidate 去掉慢填充的 subtitle。
 *  壳 = 会话本身的可同步标量（status/mode/displayName 等）；内容（chat 消息流/终端字节流）
 *  走各自通道，壳统一走 sessions-stream 推送（不寄生任何内容流）。 */
export type SessionShell = Omit<OverviewCandidate, "subtitle">;

/** sessions-stream WS（服务端→客户端）：任何壳变更推全量快照（同 approvals-stream 语义）。 */
export type SessionShellsStreamServerMessage = {
  type: "sessions";
  sessions: SessionShell[];
};

/**
 * sessions-stream WS（客户端→服务端）：设备可见性上报（PWA 通知批，2026-11-11）。
 * 服务端按连接记账（Map<socket, 帧>），断线即清；周期重发（25s）兼作连接保活
 * （该流原本无任何客户端帧，空闲超时断开）。消费方 = push-notifier：deviceId 命中
 * visible 集合的订阅跳过发送（fail-open——记录无 deviceId / 不在集合一律照发）。
 */
export type SessionShellsStreamClientMessage = {
  type: "visibility";
  deviceId: string;
  visible: boolean;
};

/**
 * GET /api/overview/subtitles 响应：sessionId → 卡片第二行（terminal lastCommand / agent lastAssistantMessage）。
 * overview 第二阶段异步补全通道——核心列表（OverviewResponse）毫秒级返回后，前端再拉此 map 把
 * subtitle 补进对应卡片。缺失的 sessionId 表示无 subtitle（capture 失败/无 JSONL 消息），卡片不显第二行。
 */
export type OverviewSubtitlesResponse = {
  subtitles: Record<string, string>;
};

export type UploadFileResponse = {
  entry: ProjectFileEntry;
};

export type CreateFolderRequest = {
  name: string;
};

export type CreateFolderResponse = {
  entry: ProjectFileEntry;
};

/** 新建空文件（03y 新建 sheet；v1.4 批4）。请求体同 CreateFolderRequest（name）。 */
export type CreateFileRequest = {
  name: string;
};

export type CreateFileResponse = {
  entry: ProjectFileEntry;
};

export type RenameFileRequest = {
  path: string;
  name: string;
  /** 目标目录（project-relative，可选；缺省 = 原目录）。传即「移动到」（D 决策：移动 = rename 带路径）。 */
  targetDir?: string;
};

export type RenameFileResponse = {
  entry: ProjectFileEntry;
};

export type DeleteFileRequest = {
  path: string;
};

export type DeleteFileResponse = {
  deleted: true;
  projectName: string;
  path: string;
};

export type SaveFileRequest = {
  path: string;
  content: string;
};

export type SaveFileResponse = {
  entry: ProjectFileEntry;
};

// provider 粒度 = CLI（一个 CLI 一个 id），不是协议。ACP 是一个 transport/protocol
// 家族（`omp` 走 ACP；未来其它 ACP CLI 各自加 id），协议层实现由 profile.transport
// 决定，不体现在 provider 值上。存量会话 metadata 里的旧值 "acp" 在 parseMetadata
// 归一化为 "omp"（见 api/src/session-registry.ts）。
export type AgentProvider = "claude" | "codex" | "omp" | "pi";

// admin 工具面的审批来源（ar-hub MCP 管理工具的审批卡）：不是 CLI provider，是 hub
// 工具面身份——复用审批中心的卡片/快照/应答管道，provider 字段只作 transport 派发 key
// （审批中心 transports 的 Map key 与 respond 派发同键），不进 AgentProvider 穷举。
export const MCP_ADMIN_PROVIDER = "mcp-admin";
export type ApprovalSource = AgentProvider | typeof MCP_ADMIN_PROVIDER;

/** hub 全审批工具名（admin 管理面 + pages_set_roots 发布面变更；web isHotTool 破坏面
 *  判定与 api 注册面单源——名单内工具审批卡恒红）。 */
export const MCP_ADMIN_MANAGE_TOOLS = [
  "project_create",
  "project_delete",
  "session_create",
  "session_close",
  "session_send",
  "mcp_add",
  "mcp_remove",
  "mcp_update",
  "mcp_enable",
  "mcp_disable",
  "pages_set_roots",
];

// provider 的协议/传输家族——provider 粒度 = CLI，transport 才是「用什么协议对接」。
// 原定义在 api/src/agent-provider-profiles.ts，因 web 消费 agent-providers 枚举投影下沉 shared。
export type AgentProviderTransport = "claude" | "codex" | "acp" | "pi";

// codex 权限模式（API/前端单值，服务端映射 approvalPolicy+sandbox 组合，见
// api/src/codex-runtime.ts 的 CODEX_PERMISSION_PRESETS）：
//   readonly → never + read-only           default → untrusted + workspace-write
//   auto     → on-request + workspace-write  full → never + danger-full-access
export type CodexPermissionMode = "readonly" | "default" | "auto" | "full";
export const CODEX_PERMISSION_MODES: readonly CodexPermissionMode[] = [
  "readonly",
  "default",
  "auto",
  "full",
];

// ── Settings: claude presets + runtime defaults ──────────────────────
//
// ClaudePreset = 一套端点凭证（apiKey + baseUrl）+ 该端点的模型映射（modelMapping），
// 凭证与映射绑定一体；claude runtime 通过 activePresetId 单选激活其中一个（空=不启用，
// 回退父进程 env）。ClaudeRuntimeConfig = activePresetId + enable1mContext + effort +
// autoCompactWindow，是所有新 claude session spawn 的全局默认初始值（effort/1m/
// autocompact 与端点无关，留运行时级）。
// 预设结构 per-runtime-type：claude 是第一个实例，未来 codex 预设同理念不同格式。

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

// Claude CLI 自动压缩窗口（autocompact）：`auto` = 模型默认窗口；数值 = 100k–1M tokens
// （CLI 常量 BM=1e5 / cG=1e6，最终窗口取 Math.min(模型窗口, 配置值)）。spawn 时注入
// CLAUDE_CODE_AUTO_COMPACT_WINDOW env（`auto` 不注入）。
export type AutoCompactWindow = "auto" | number;
export const AUTO_COMPACT_MIN = 100_000;
export const AUTO_COMPACT_MAX = 1_000_000;

export const isAutoCompactWindow = (value: unknown): value is AutoCompactWindow =>
  value === "auto" ||
  (typeof value === "number" &&
    Number.isInteger(value) &&
    value >= AUTO_COMPACT_MIN &&
    value <= AUTO_COMPACT_MAX);

// 用户输入解析（档位/手填共用）：`auto`（及 CLI 同义词 default/reset/unset）→ "auto"；
// `500k` / `1m` 简写或纯数字（允许千分位逗号）→ 取整校验范围；非法/越界 → null。
// 口径对齐 CLI 的 AIe（k=×1000、m=×1e6）；纯裸数 500 按 500 tokens 处理 → 越界 null
// （提示写 500k），不做 CLI bareThousands 的 100–1000 裸数 ×1000 特判。
export const parseAutoCompactWindowInput = (raw: string): AutoCompactWindow | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "auto" || lower === "default" || lower === "reset" || lower === "unset") {
    return "auto";
  }
  const match = /^(\d+(?:,\d{3})*(?:\.\d+)?)\s*([km])?$/i.exec(trimmed);
  if (!match) return null;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const unit = match[2]?.toLowerCase();
  const multiplier = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  const value = Math.round(base * multiplier);
  return isAutoCompactWindow(value) ? value : null;
};

export const formatAutoCompactWindow = (value: AutoCompactWindow): string => {
  if (value === "auto") return "auto";
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  return value % 1000 === 0 ? `${value / 1000}k` : String(value);
};

export type ClaudeModelTier = "default" | "opus" | "sonnet" | "haiku";
export const CLAUDE_MODEL_TIERS: readonly ClaudeModelTier[] = [
  "default",
  "opus",
  "sonnet",
  "haiku",
];

// Provider 协议：决定「发现模型」(/v1/models) 的请求构造（端点 + header）。
// anthropic → x-api-key + anthropic-version；openai-compatible → Authorization: Bearer。
// 不影响 spawn（CLI 只认 ANTHROPIC_* env）。仅供 settings-models 构造请求用；
// ClaudePreset 不存 protocol（claude 预设恒 anthropic），listProviderModels 兜底 "anthropic"。
export type ProviderProtocol = "anthropic" | "openai-compatible";
export const PROVIDER_PROTOCOLS: readonly ProviderProtocol[] = ["anthropic", "openai-compatible"];

export type ClaudeModelMapping = {
  default: string;
  opus: string;
  sonnet: string;
  haiku: string;
};

export type ClaudePreset = {
  id: string;
  label: string;
  apiKey: string;
  baseUrl?: string;
  // 该端点的 tier → 具体 model ID 映射（spawn 时传给 CLI 的 --model 值）。与端点绑定，
  // 随预设切换整体切换；从 v1 的全局 runtime.modelMapping 下沉到预设，与凭证一体。
  modelMapping: ClaudeModelMapping;
};

export type ClaudePresetMasked = Omit<ClaudePreset, "apiKey"> & {
  apiKeyMasked: string;
  hasApiKey: boolean;
};

export type ClaudeRuntimeConfig = {
  // 单选激活的预设 id；空 = 不启用，spawn 回退父进程 env（ANTHROPIC_*）。
  activePresetId: string;
  enable1mContext: boolean;
  effort: EffortLevel;
  autoCompactWindow: AutoCompactWindow;
};

// ── 项目级 pi 运行时配置（~/.pi/agent，pi CLI / 项目 Pi 会话共享）──────────────
// 与旧 chat 全局 runtime（隔离目录 ~/.agents-remote/pi-agent）不同：这套配置直接落
// pi 自己的 agent 目录（AGENTS_REMOTE_PI_AGENT_DIR ?? PI_CODING_AGENT_DIR ?? ~/.pi/agent），
// 与终端 `pi` 和项目 Pi 会话（RPC 子进程）共享。只读状态 + API key 凭证写入/删除 +
// 默认 provider/model + models.json 原文编辑。OAuth 登录不做（多步交互回调，引导终端 `/login`）。

export type PiAgentCredentialInfo = {
  providerId: string;
  type: "api_key" | "oauth";
};

export type PiAgentModelInfo = {
  id: string;
  name: string;
};

/** GET /api/pi/config 及所有写路由的统一响应（写后回全量状态，前端 setQueryData 免重查）。 */
export type PiAgentStatusResponse = {
  agentDir: string;
  credentials: PiAgentCredentialInfo[];
  providers: PiProviderInfo[];
  /** key = providerId；仅列该 provider 目录内的可选模型（id/name）。 */
  models: Record<string, PiAgentModelInfo[]>;
  defaultProvider?: string;
  defaultModel?: string;
  modelsJsonValid: boolean;
  modelsJsonError?: string;
};

export type CreatePiAgentCredentialRequest = {
  providerId: string;
  apiKey: string;
};

export type CreatePiAgentCredentialResponse = PiAgentStatusResponse;

export type DeletePiAgentCredentialResponse = {
  providerId: string;
  loggedOut: true;
};

export type PutPiAgentDefaultModelRequest = {
  providerId: string;
  modelId: string;
};

export type PutPiAgentDefaultModelResponse = PiAgentStatusResponse;

export type GetPiAgentModelsJsonResponse = {
  /** 原文（JSONC 注释/尾逗号原样保留）；文件不存在 = 空串。 */
  content: string;
  valid: boolean;
  error?: string;
};

export type PutPiAgentModelsJsonRequest = {
  content: string;
};

export type PutPiAgentModelsJsonResponse = PiAgentStatusResponse;

// ── acp runtime（Phase 1 ACP PoC；per-provider 凭据切片）─────────────────────
// 共性/差异分离：切片结构 {apiKey?, baseUrl?} 是跨 ACP CLI 的共性（masked/PUT 语义/
// spawn env 注入机制全共享）；差异（注入的 env 变量名、是否回退 claude preset）由
// api 侧 AgentProviderProfile.credentials 声明（omp 消费 ANTHROPIC_*，env 名是 CLI
// 固有属性不进用户配置）。键 = 注册表中 transport=acp 的 provider（normalize 保证
// 合法）。单套凭据 per CLI（非 preset 数组）：多套切换留 Phase 2 per-provider 渐进。
// apiKey 空 = 未配置，spawn 回退 agent 自身凭证链/父 env。
export type AcpCredentials = {
  apiKey?: string;
  baseUrl?: string;
};

export type AcpCredentialsMasked = {
  apiKeyMasked: string;
  hasApiKey: boolean;
  baseUrl?: string;
};

export type AcpRuntimeConfig = Partial<Record<AgentProvider, AcpCredentials>>;

export type AcpRuntimeConfigMasked = Partial<Record<AgentProvider, AcpCredentialsMasked>>;

// codex 凭据切片（codex app-server 直连）：与 AcpCredentials 同构（{apiKey, baseUrl}）但
// 类型域独立——codex 非 ACP transport，注入面是 OPENAI_API_KEY / OPENAI_BASE_URL env。
// apiKey 空 = 未配置，spawn 回退 codex 自身凭证链（auth.json / 父 env 白名单）。
export type CodexCredentials = {
  apiKey?: string;
  baseUrl?: string;
};

export type CodexCredentialsMasked = {
  apiKeyMasked: string;
  hasApiKey: boolean;
  baseUrl?: string;
};

// ── Skills marketplace ──────────────────────────────────────
// Skill 包管理：wrap `npx skills` CLI（vercel-labs/skills）做执行，skills.sh /api/search 做发现。
// 先 Claude，架构支持多 runtime（Codex 后续）——所有 wrap 命令透传 --agent，目录映射交给 CLI。
export type SkillAgent = "claude-code" | "codex" | "pi";
export const SKILL_AGENTS: readonly SkillAgent[] = ["claude-code", "codex", "pi"];

// 用户自定义 skill 源。type 判别来源形态：github=owner/name、git=仓库 URL、local=本地目录。
// 对应 skills CLI 的 source 语法（owner/repo[@skill] | git URL | 本地路径）。旧数据无 type →
// settings-store normalizeSkillSources 补 "github"（向后兼容）。
export type SkillSourceType = "github" | "local" | "git";
export type SkillSource = {
  id: string;
  type: SkillSourceType;
  /** github / git：owner/name 或 git URL。local 源无此字段。 */
  repo?: string;
  /** local：绝对路径。github/git 源无此字段。 */
  path?: string;
  branch?: string;
  label?: string;
};

// skills.sh /api/search 结果项（实测：只有 name/installs/source，无 description、无详情端点）。
export type SkillMarketEntry = {
  id: string; // "owner/repo/skillId"
  skillId: string;
  name: string;
  installs: number;
  source: string; // "owner/repo"
};
export type SkillMarketSearchResponse = {
  query: string;
  skills: SkillMarketEntry[];
  count: number;
};

// ── MCP marketplace（官方 registry.modelcontextprotocol.io）────────────────
// registry 只发元数据不分发：安装 = 把条目翻译成 AddMcpServerRequest 走既有
// /api/mcp/add（claude mcp add）。翻译规则（api/src/mcp-market.ts normalize +
// 下方 toInstallRequest 共同遵守）：
//   1. name = reverse-domain registryName 末段（io.github.user/pkg → pkg），
//      不满足 sanitizeMcpName 口径的条目在 normalize 层整条跳过。
//   2. remote（remotes[0]）优先 → http/sse 直连（无本地 runtime 依赖）；
//      否则 npm package → stdio `npx -y <identifier>`；
//      pypi/oci/mcpb 无据假设宿主 runner，不翻译（package = null → 前端禁装态）。
//   3. 多 packages 取第一个（registry 返回序 = 作者声明序）。
export type McpMarketPackage = {
  registryType: string;
  identifier: string;
  version?: string;
  /** environmentVariables 中 required=true 的子集（安装时需用户填写）。 */
  requiredEnv: { name: string; isSecret?: boolean }[];
};
export type McpMarketRemote = {
  transport: "http" | "sse";
  url: string;
  /** headers 中 isRequired=true 的子集（安装时需用户填写）。 */
  requiredHeaders: { name: string; isSecret?: boolean }[];
};
export type McpMarketEntry = {
  /** registry reverse-domain 全名，保真展示与去重依据。 */
  registryName: string;
  /** 安装名 = registryName 末段（normalize 层已保证过 sanitizeMcpName 口径）。 */
  name: string;
  title?: string;
  description?: string;
  version?: string;
  /** repository.source（"github" 等）→ 市场卡来源章。 */
  repositorySource?: string;
  /** remotes[0]；无可远程直连方式时 null。 */
  remote: McpMarketRemote | null;
  /** packages[0]（仅 registryType==="npm" 保留）；无 npm 包时 null。 */
  package: McpMarketPackage | null;
};
export type McpMarketSearchResponse = {
  query: string;
  servers: McpMarketEntry[];
  count: number;
};
export type McpMarketDetailResponse = {
  server: McpMarketEntry;
};

/**
 * 市场条目 → 既有 /api/mcp/add 请求体。remote 优先；两者皆无 → null（不可一键安装，
 * 前端呈现手动配置指引）。values 只并入用户实填的键（非必填变量不预填、不伪造默认值）。
 */
export function mcpMarketEntryToInstallRequest(
  entry: McpMarketEntry,
  values: { env?: Record<string, string>; headers?: Record<string, string> },
): AddMcpServerRequest | null {
  if (entry.remote) {
    return {
      name: entry.name,
      type: entry.remote.transport,
      url: entry.remote.url,
      ...(values.headers && Object.keys(values.headers).length > 0
        ? { headers: values.headers }
        : {}),
    };
  }
  if (entry.package) {
    return {
      name: entry.name,
      type: "stdio",
      command: "npx",
      args: ["-y", entry.package.identifier],
      ...(values.env && Object.keys(values.env).length > 0 ? { env: values.env } : {}),
    };
  }
  return null;
}

// `npx skills list --json` 结果项（已实测 schema：name/path/scope/agents）。
export type InstalledSkill = {
  name: string;
  path: string;
  scope: "project" | "global";
  agents: string[];
  /** SKILL.md frontmatter description（缺失不填）。09 列表副行 + 12 详情 ddesc 数据源。 */
  description?: string;
  /**
   * skills 锁记录的来源 slug（如 vercel-labs/agent-skills）；无锁记录（手写 skill）不填，
   * 前端显示「来源: 本地」。全局 = ~/.agents/.skill-lock.json；项目 = <project>/skills-lock.json。
   */
  source?: string;
  /**
   * 是否纳入版本管理（项目 scope：有 <project>/skills-lock.json 记录=有源可更新）。
   * 仅项目 scope 填 true/false；全局 scope 不填（undefined，manageable 走独立的
   * checkSkillUpdates → SkillUpdateStatus）。手写 skill（项目锁无记录）→ false。
   */
  manageable?: boolean;
  /** 已停用（目录已 rename 到停用区，停止注入会话；enable = rename 回）。 */
  disabled?: boolean;
};
export type InstalledSkillsResponse = { skills: InstalledSkill[] };

// 技能目录内的一个文件（相对技能目录路径，含 SKILL.md；size = 字节数）。
export type SkillFileEntry = { path: string; size: number };

// 已装 skill 的 SKILL.md 预览（读本地 path/SKILL.md，零网络）；市场态走远端同形返回。
export type SkillPreviewResponse = {
  name: string;
  description?: string;
  content: string;
  source: string;
  /**
   * 技能目录文件清单（相对路径 + 字节数，按「SKILL.md 首行 + 路径升序」，上限 200）。
   * 多目录技能（references/ scripts/ assets/）用它展示完整结构；单文件技能通常只有 SKILL.md。
   */
  files?: SkillFileEntry[];
  /**
   * 市场态：技能目录相对仓库根的路径（如 `skills/review`）；仓库根就是技能时为空。
   * 文件清单与 market-file 预览都相对技能目录——端点拼 raw URL 需要这层前缀还原仓库真实路径。
   */
  skillDir?: string;
};

// 技能单文件内容（文本文件按需内联预览；二进制不进此通道）。
export type SkillFileResponse = { path: string; content: string };

/**
 * 可内联预览的文本扩展名（api 拉取校验与 web 是否可点开共用单源）。不含无扩展名文件——
 * 技能包里的无扩展名件多为可执行/二进制，按不可预览处理（诚实能力边界）。
 */
export const SKILL_TEXT_EXTENSIONS: readonly string[] = [
  "md",
  "markdown",
  "txt",
  "json",
  "yaml",
  "yml",
  "toml",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "sh",
  "bash",
  "zsh",
  "rb",
  "go",
  "rs",
  "java",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "css",
  "html",
  "xml",
  "ini",
  "conf",
  "csv",
  "sql",
];

/** 路径是否文本文件（按最后一段扩展名判定，大小写不敏感）。 */
export function isSkillTextPath(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return SKILL_TEXT_EXTENSIONS.includes(base.slice(dot + 1).toLowerCase());
}

export type InstallSkillRequest = { source: string; skillId: string; agent: SkillAgent };
// POST /api/skills/install 立即返 202（异步任务，git clone 在后台跑）；完成态走 SSE SkillTaskFrame。
export type InstallSkillResponse = { taskId: string; status: "running" };
export type UninstallSkillRequest = { name: string; agent: SkillAgent };
export type UninstallSkillResponse = { ok: true };
export type AddSkillSourceRequest = {
  type?: SkillSourceType; // 缺省 "github"
  repo?: string; // github / git
  path?: string; // local
  branch?: string;
  label?: string;
};

// 源管理响应（/api/skills/sources CRUD）。源在 settings 与 skill 路由两处共用。
export type SkillSourcesResponse = { sources: SkillSource[] };

// ── skill 更新检测（第三方技能版本比对）──────────────────────────
// 机制：读 ~/.agents/.skill-lock.json 的 skillFolderHash（40 位 git tree SHA）+ sourceUrl →
// GitHub Trees API 取远端最新 tree SHA 比对。手写 skill（无锁记录）/ local 源 → manageable=false。
// 用户手动触发（不自动批量，避 GitHub API 限速），详见 docs/research/plugin-extension-system.md。
export type SkillUpdateStatus = {
  name: string;
  /** 是否有新版本（仅 manageable=true 时有意义）。 */
  hasUpdate: boolean;
  /** 是否纳入版本管理（有锁记录 + 可比对的 git 源）。无锁记录的手写 skill → false。 */
  manageable: boolean;
  sourceType?: string;
  sourceUrl?: string;
};
export type CheckSkillUpdatesResponse = { updates: SkillUpdateStatus[] };
// POST /api/skills/updates 立即返 202（异步任务：逐 repo 串行拉 GitHub Trees 实测 6-23s，
// 长耗时服务端操作走任务链而非拉长 fetch 超时）；完成态走 SSE SkillTaskFrame（updates 随帧带回）。
export type CheckSkillUpdatesStartResponse = { taskId: string; status: "running" };
export type UpdateSkillRequest = { name: string; agent: SkillAgent };
// POST /api/skills/update 立即返 202（异步任务，git clone 在后台跑）；完成态走 SSE SkillTaskFrame。
export type UpdateSkillResponse = { taskId: string; status: "running" };

// 停用/启用（09b 长按菜单）：目录 rename 进/出停用区（状态即目录布局，零标记文件），
// 同步 POST（FS rename 毫秒级，无 task 流）；enable 复用同一对类型。
export type SkillDisableRequest = { name: string; agent: SkillAgent };
export type SkillDisableResponse = { ok: true };

// skill install/update 异步任务的 SSE 进度帧（GET /api/skills/task/:id/events，EventSource 订阅）。
// 两态 UI 只消费 status 转换（running→done/failed），不展示阶段进度；done/failed 后服务端关闭流。
// taskId 失效（API 重启丢内存任务）→ failed + error.code="SKILL_TASK_NOT_FOUND"，前端干净 reject 不重连。
export type SkillTaskFrame = {
  taskId: string;
  status: "running" | "done" | "failed";
  // 信息性字段：前端 waitForSkillTask 只看 status/error，kind 由调用方上下文已知。
  // 未知 taskId（失效/API 重启丢）的 failed 帧省略 kind。
  kind?: "install" | "update" | "check";
  skill?: InstalledSkill; // done (install)：回读的已装条目
  name?: string; // done (update)：skill 名
  updates?: SkillUpdateStatus[]; // done (check)：更新检测结果（随帧带回，免二次查询）
  error?: { code: string; message: string }; // failed
};

// project clone 异步任务的 SSE 进度帧（GET /api/projects/clone/:taskId/events，镜像
// SkillTaskFrame 契约）。stage 两态粗粒度（cloning→registering），不解析 git stderr 进度行；
// done 帧必带 project（前端据此 navigate）。taskId 失效（API 重启丢内存/TTL evict）→
// failed + error.code="PROJECT_CLONE_TASK_NOT_FOUND"，前端干净 reject 不重连。
/** clone 任务两态粗粒度阶段（cloning→registering），api/web 共用此单源。 */
export type ProjectCloneStage = "cloning" | "registering";
export type ProjectCloneTaskFrame = {
  taskId: string;
  status: "running" | "done" | "failed";
  stage?: ProjectCloneStage;
  /** 归一化后的 GitHub URL（信息性）。 */
  url?: string;
  /** 目标项目名（信息性）。 */
  name?: string;
  project?: Project; // done 必带
  error?: { code: string; message: string }; // failed
};

// ── MCP hub ───────────────────────────────────────────────
// MCP hub = 给 agent 装 tool/能力 的统一层（与 skill-market 装「知识/行为」互补）。
// 基座阶段:无状态 Streamable HTTP server + spawn 时 --mcp-config 注入,不暴露业务工具(空壳)。
// wiki/browser 是后续能力域。定位见 docs/research/mcp-hub-positioning.md。

// 能力域标识。首期 wiki 能力域;后续加 browser 等再扩 union。
/** hub 能力域（per-project mcp.json capabilities 开关键）。
 *  wiki = wiki_* 三工具；ui = MCP Apps（`io.modelcontextprotocol/ui` 扩展声明 +
 *  `ui://ar-hub/*` 资源供给 + wiki 工具 UI 关联）；skills = Skills over MCP
 *  （SEP-2640 `io.modelcontextprotocol/skills` 扩展 + skills/list/get + skill:// 资源）；
 *  gen-ui = 生成式 UI（agent 生成 HTML 到 `.agents-remote/gen-ui/` + `::gen-ui` 标记 +
 *  widgetState 持久/回流，契约 docs/research/mcp-apps-hosting.md §12.4）；
 *  admin = 跨项目观察/管理（project_list / session_list / session_read / mcp_list 免审批 +
 *  project_create / project_delete / session_create / session_close / session_send /
 *  mcp_add / mcp_remove / mcp_update / mcp_enable / mcp_disable 管理类——每个管理操作
 *  登记审批中心，用户在 web 批准后才执行）；
 *  pages = 项目静态站点发布（pages_list 免审批 + pages_set_roots 走审批）。 */
export type McpCapability = "wiki" | "ui" | "skills" | "gen-ui" | "pages" | "admin";

// per-project MCP 配置(PROJECTS_ROOT/{project}/.agents-remote/mcp.json)。
// 只管能力域开关,不描述 server(hub 是单数,server 描述由基座代码 own)。
// 不存在该文件 → 默认(基座阶段注册集为空,任意默认都不影响;wiki 阶段定全关 opt-in)。
export type McpProjectConfig = {
  // capability → enabled。缺失的 capability 视为未开。
  capabilities?: Partial<Record<McpCapability, boolean>>;
};

// ── MCP 管理（外部 server，wrap claude mcp）──────────────────────────
// 外部 MCP server = 用户配的第三方工具（stdio/sse/http），与内部 ar-hub（上面的能力开关）并存：
// ar-hub 走 spawn 时 --mcp-config 注入；外部 server 由 claude mcp 原生读写 ~/.claude.json
// （user scope）/ 项目 .mcp.json（project scope），agent 实例由 CLI 原生合并生效。
// agents-remote 只管「配置」（增删改 + 直读结构化文件），不解析 claude mcp list 文本。
// 详见 docs/research/plugin-extension-system.md。
export type McpServerType = "stdio" | "sse" | "http";
export type McpScope = "user" | "project";

/** 单个外部 MCP server（对应 ~/.claude.json / .mcp.json 的 mcpServers 条目）。 */
export type McpServerEntry = {
  name: string;
  type: McpServerType;
  /** stdio：可执行命令。sse/http 无。 */
  command?: string;
  /** stdio：命令参数。 */
  args?: string[];
  /** stdio：环境变量。 */
  env?: Record<string, string>;
  /** sse/http：server URL。 */
  url?: string;
  /** http：自定义请求头（读保真；add 链路经 -H 落盘——手工表单不设，市场远程条目安装会带）。 */
  headers?: Record<string, string>;
  /** 已停用（配置已从 ~/.claude.json / .mcp.json stash 到停用区，停止注入；enable = 恢复）。 */
  disabled?: boolean;
};

export type ListMcpServersResponse = { servers: McpServerEntry[] };
export type AddMcpServerRequest = {
  name: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  /** http：自定义请求头（`claude mcp add -H "K: V"`；市场远程条目安装消费，手工表单仍不设）。 */
  headers?: Record<string, string>;
};
export type AddMcpServerResponse = { ok: true; server: McpServerEntry };
export type RemoveMcpServerResponse = { ok: true; name: string };
/** MCP server 改配置：name 不变，换 type/command/args/env/url。`claude mcp` 无 update 子命令，
 * 实现是 remove + add 同名（后端 mcp-management.ts）。请求体复用 AddMcpServerRequest 字段。 */
export type UpdateMcpServerRequest = AddMcpServerRequest;
export type UpdateMcpServerResponse = { ok: true; server: McpServerEntry };
// 停用/启用（09b 长按菜单）：配置从 ~/.claude.json / .mcp.json remove 后 stash 进停用区
//（~/.agents/mcp-disabled.json），enable 取回 add 回；同步 POST（毫秒级 CLI 调用，无 task 流）。
export type DisableMcpServerRequest = { name: string };
export type DisableMcpServerResponse = { ok: true; name: string };

// ── Wiki 能力域（per-project `wiki/` markdown 目录）──────────────────
// wiki = agent 用 wiki_* MCP 工具逐页写的、结构化可浏览的 per-project 知识库（产物）。
// producer = agent 经 MCP hub 的 wiki_* 工具写；consumer = web 渲染列表 + 页面正文。
// 起步态：flat wiki/*.md + YAML frontmatter（title/tags/created/updated）。定位见
// docs/research/llm-wiki-okf.md。
// 后续打磨：edit/append/search/lint 工具、raw/SCHEMA/按类型子目录、[[wiki-link]] 图谱。

/** 单页 YAML frontmatter（后端解析/序列化，前端只消费结构化字段）。 */
export type WikiPageFrontmatter = {
  title: string;
  tags: string[];
  created: string; // YYYY-MM-DD
  updated: string; // YYYY-MM-DD
};

/** 列表项摘要（listPages / index 端点）。 */
export type WikiPageSummary = {
  slug: string;
  title: string;
  tags: string[];
  updated: string;
};

/** 单页完整内容（readPage / 单页端点）。body 是去 frontmatter 后的 markdown 正文。 */
export type WikiPage = {
  slug: string;
  frontmatter: WikiPageFrontmatter;
  body: string;
};

export type WikiIndexResponse = { pages: WikiPageSummary[] };

/** wiki 全文搜索单条匹配（页级命中 + 匹配行摘要，03p pills 搜索用）。 */
export type WikiPageSearchMatch = {
  slug: string;
  title: string;
  updated: string;
  /** 命中行原文（去 frontmatter 正文内，截断 120 字符）；标题命中时为首行。 */
  lines: string[];
};

/** wiki 全文搜索响应（GET /api/projects/$key/wiki/search?q=）。 */
export type WikiSearchResponse = {
  query: string;
  matches: WikiPageSearchMatch[];
};
export type WikiPageResponse = { page: WikiPage };
export type AddSkillSourceResponse = { source: SkillSource };
export type RemoveSkillSourceResponse = { deleted: true; id: string };

export type SettingsState = {
  runtimes: {
    // per-runtime-type：claude 是第一个实例；未来 codex 预设同理念不同格式（本次不实现）。
    claude: {
      presets: ClaudePreset[];
      activePresetId: string;
      enable1mContext: boolean;
      effort: EffortLevel;
      autoCompactWindow: AutoCompactWindow;
    };
    // Phase 1 凭据最小切片（恒存在；apiKey 缺省 = 未配置，回退父 env）。
    acp: AcpRuntimeConfig;
    // codex 凭据切片（恒存在；{} = 未配置，回退 codex 自身凭证链）。
    codex: CodexCredentials;
  };
  // 自定义 skill 源列表（optional；settings-store normalizeSettings 补默认 { sources: [] }）。
  skills?: {
    sources: SkillSource[];
  };
  // Web Push 通知逐类开关（optional；normalizeSettings 补默认全 true）。存服务端是硬约束：
  // 推送在页面被冻结/关闭时发出，服务端必须能读到用户偏好。
  notifications?: NotificationSettings;
};

// ── Web Push 通知（PWA 服务端推送，iOS 16.4+ standalone）────────────────
// 触发场景三类（PWA 通知批）：等待审批 / turn 完成 / 出错。CLI 崩溃走
// turn_result{isError:true} → error，与正常出错同出口。

/** 通知逐类开关（键 = PushNotificationKind）。默认全 true（normalizeSettings 补齐）。 */
export type NotificationSettings = { blocked: boolean; done: boolean; error: boolean };

export type PushNotificationKind = "blocked" | "done" | "error";

/** SW push handler 的 payload（服务端 JSON.stringify 后经 web-push aes128gcm 加密发送）。 */
export type PushMessagePayload = {
  kind: PushNotificationKind;
  /** 服务端拼好（sessionName 优先，缺省 projectName）；SW 原样展示。 */
  title: string;
  /** 服务端拼好；SW 原样展示。 */
  body: string;
  /** 会话深链 /projects/{projectName}/session/{sessionId}；notificationclick 导航用。 */
  url: string;
  projectName: string;
  sessionId: string;
  sessionName?: string;
  /** 仅 blocked。 */
  toolName?: string;
  /** 仅 blocked。 */
  inputSummary?: string;
  sentAt: string;
};

export type PushVapidPublicKeyResponse = { publicKey: string };

export type PushSubscribeRequest = {
  subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  /** 设备随机 ID（localStorage 持久化）：服务端 upsert 时替换同 ID 旧记录（一设备一记录），
   *  订阅死亡重订阅后旧死 endpoint 不残留；旧客户端可缺省（缺省即不替换）。 */
  deviceId?: string;
};

export type PushUnsubscribeRequest = { endpoint: string };

/** 通知逐类开关更新（partial；未提键 = 不改）。 */
export type UpdateNotificationSettingsRequest = Partial<NotificationSettings>;

export type UpdateNotificationSettingsResponse = { settings: NotificationSettings };

// ── 业务状态柱（state.yaml，state-store.ts）─────────────────────────
// AppModules = 业务状态模块注册表，是「往 state 新增顶层域」的唯一扩展点：
// 新模块在此声明 + state-store.ts 加 normalize 分支，两处都是可见、类型检查的改动，
// 而非在路由里悄悄塞字段。StateStore 只暴露 readModule/updateModule，物理上无法往顶层塞字段。
export type AppModules = {
  overview: { pinnedSessions: string[] };
  /**
   * 项目模块（v1.5 §3.2 删除语义）。`detached` = 已移出工作台管理、但磁盘目录仍保留的项目名。
   * 项目列表源自 PROJECTS_ROOT 的 readdir，目录在则必然可见——「移出（保留文件）」必须有
   * 显式记录才能表达；重新纳管（POST /api/projects 采用语义）时按名移出本表即闭环。
   */
  projects: { detached: string[] };
  // 未来新增模块在此声明（sessions/files/workbench...），需 review，是可见的类型改动
};

// schemaVersion 由 state-store 写入/校验；顶层就是模块注册表本身。
export type AppState = { schemaVersion: 1 } & AppModules;

export type GetSettingsResponse = {
  settings: {
    runtimes: {
      claude: {
        presets: ClaudePresetMasked[];
        activePresetId: string;
        enable1mContext: boolean;
        effort: EffortLevel;
        autoCompactWindow: AutoCompactWindow;
      };
      acp: AcpRuntimeConfigMasked;
      codex: CodexCredentialsMasked;
    };
    // 源是公开 GitHub repo，不 mask。
    skills: {
      sources: SkillSource[];
    };
    // Web Push 通知逐类开关（normalizeSettings 恒补齐，无敏感字段不 mask）。
    notifications: NotificationSettings;
  };
};

export type CreateClaudePresetRequest = {
  label: string;
  apiKey: string;
  baseUrl?: string;
  modelMapping: ClaudeModelMapping;
};

export type UpdateClaudePresetRequest = {
  label?: string;
  apiKey?: string;
  baseUrl?: string;
  modelMapping?: Partial<ClaudeModelMapping>;
};

export type ClaudePresetResponse = {
  preset: ClaudePresetMasked;
};

export type DeleteClaudePresetResponse = {
  deleted: true;
  id: string;
};

export type UpdateClaudeRuntimeRequest = {
  activePresetId?: string;
  enable1mContext?: boolean;
  effort?: EffortLevel;
  autoCompactWindow?: AutoCompactWindow;
};

export type UpdateClaudeRuntimeResponse = {
  runtime: ClaudeRuntimeConfig;
};

// ── acp runtime 请求响应（per-provider 凭据切片）────────────────────
// provider 必填且须为注册表中 transport=acp 的 provider（路由校验）。apiKey 空/缺省 =
// 不改（编辑态留空保留原 key，与 claude preset PUT 一致）；baseUrl 显式空串 = 删除，
// 非空 = 设置。响应只回该 provider 的 masked 切片（原始 key 不出 api 进程）。
export type UpdateAcpRuntimeRequest = {
  provider: AgentProvider;
  apiKey?: string;
  baseUrl?: string;
};

export type UpdateAcpRuntimeResponse = {
  provider: AgentProvider;
  runtime: AcpCredentialsMasked;
};

// ── codex runtime 请求响应（凭据切片，单套无 provider 维度）────────────
// 三态语义同 UpdateAcpRuntimeRequest：apiKey 空/缺省 = 不改；baseUrl 显式空串 = 删除、
// 非空 = 设置。响应只回 masked 切片（原始 key 不出 api 进程）。
export type UpdateCodexRuntimeRequest = {
  apiKey?: string;
  baseUrl?: string;
};

export type UpdateCodexRuntimeResponse = {
  runtime: CodexCredentialsMasked;
};

// ── provider 能力声明表（单源：api profile 填写 + GET /api/agent-providers 投影 + web 消费）──
// 原则：orchestration 与 UI 只看能力不看 provider 名——「provider 没有 X 就隐藏/降级」从
// if-else 变数据驱动（T3 Code capability manifest 的裁剪版：T3 的 12 组 ~60 字段是 10+
// provider 收敛后的形态，我方 3 provider 分三档：有消费（mcpInject / modes / autoRetry）、
// 存量无消费（history，能力表雏形期遗留）、前向声明（approvals / configSwitch，本批只
// 填值不消费——消费面在审批中心派发批 / 配置切换治理批；approvals.oneClick 勿作第二判据
// 源，真实一键门禁仍是 isOneClickApprovable 工具名谓词）。
// 收字段纪律：每字段至少两个 provider 取值不同才值得进表。

/** 会话的原生 resume id 字段名（能力前置条件引用）。 */
export type AgentProviderResumeId =
  | "claudeSessionId"
  | "codexThreadId"
  | "acpSessionId"
  | "piSessionId";

export type AgentProviderCapabilities = {
  // ── 既有（名/位保持不变，2026-11-13 前已在表内）──
  /** 历史列表能力：native = 可扫描原生会话记录并 resume。 */
  history: "unsupported" | "native";
  /** spawn 能否带 MCP 配置（ar-hub 注入）。unsupported = 会话照常可跑（静默降级非错误）。 */
  mcpInject: "unsupported" | "native";

  // ── 运行形态（判别联合：dualMode="native" 必带 terminalResumeId，编译器兜住不变式）──
  modes:
    | { dualMode: "unsupported" }
    | {
        dualMode: "native";
        /** 切到 terminal 形态需要会话持有的原生 resume id。判定 = 能力 && 会话有该 id
         *  ——provider 能力与「该会话是否具备前置条件」是两个维度，后者永远是会话级
         *  事实，不下发进能力表。 */
        terminalResumeId: AgentProviderResumeId;
      };

  // ── 审批（前向声明）──
  approvals: {
    /** 审批卡能否进全局审批中心并跨端精确应答（需原生 request id）。
     *  unsupported = 该 provider 无审批面（自动放行），中心不登记。 */
    center: "native" | "unsupported";
    /** 一键 allow/deny 覆盖度：all = 全部可一键；partial = 存在需完整语义的复杂卡
     *  （如 ExitPlanMode/AskUserQuestion），须排除出一键通道。 */
    oneClick: "all" | "partial";
  };

  // ── 自动重试 ──
  /** 是否有自动重试注入桥（走 headless stdin）。terminal 形态下不可用属会话级前置
   *  条件（TUI 无控制通道），由 resolveAutoRetryCapability 组合判定。 */
  autoRetry: "native" | "unsupported";

  // ── 配置切换生效时机（前向声明：本批只填值不消费，留给配置切换治理批）──
  /** model / permission / effort 切换何时生效：immediate = 即时通道下发；
   *  nextTurn = 下一轮生效；advertised = CLI 广告式（ACP configOptions 自述）。 */
  configSwitch: "immediate" | "nextTurn" | "advertised";
};

/** 最弱能力基线：新 provider / 未填字段的保守起点（不假装有能力）。新 profile 可
 *  `{ ...WEAKEST_AGENT_CAPABILITIES, ...overrides }` spread 派生，也可显式全填
 *  （TS 必填字段兜底）；现注册表三条全显式，spread 仅测试在用。 */
export const WEAKEST_AGENT_CAPABILITIES: AgentProviderCapabilities = {
  history: "unsupported",
  mcpInject: "unsupported",
  modes: { dualMode: "unsupported" },
  approvals: { center: "unsupported", oneClick: "partial" },
  autoRetry: "unsupported",
  configSwitch: "advertised",
};

/** 能力判定的会话视图（AgentSession / session metadata 的子集，前后端均可传）。 */
export type CapabilitySessionView = {
  mode?: AgentSessionMode;
  /** api 侧入参可能是 SessionMetadata（agent/terminal 共用，status 取并集），故两型都收。 */
  status?: AgentSessionStatus | TerminalSessionStatus;
  claudeSessionId?: string;
  codexThreadId?: string;
  acpSessionId?: string;
  piSessionId?: string;
};

/** 双模式切换判定：unsupported = provider 无此能力（UI 不渲染菜单项 / 路由 404）；
 *  missingResumeId = 会话缺 resume id（UI 禁用+原因 / 路由 400）；
 *  busy = turn 进行中（UI 禁用+原因 / 路由 409）。缺 id 优先于 busy（与原实现判定顺序
 *  一致：没有 id 时切过去必然失败，先诚实告知不可挽回的原因）。 */
export type ModeSwitchVerdict =
  | { supported: false }
  | { supported: true; blockedReason?: undefined }
  | { supported: true; blockedReason: "missingResumeId"; resumeId: AgentProviderResumeId }
  | { supported: true; blockedReason: "busy" };

/** 双模式切换单一判定源（取代 web 桌面/移动两处复制粘贴 + api 模式路由手写门禁）。
 *  session=undefined 落 missingResumeId（理论不可达：caps 查表依赖 session.provider；
 *  防御性保留）。missingResumeId 时 resumeId 随 verdict 下发——缺哪个 id 只有判定
 *  知道，调用方（如路由的人话文案）不回查能力表。 */
export function resolveModeSwitch(
  caps: AgentProviderCapabilities | undefined,
  session: CapabilitySessionView | undefined,
): ModeSwitchVerdict {
  if (!caps || caps.modes.dualMode !== "native") return { supported: false };
  const resumeId = caps.modes.terminalResumeId;
  if (!session || !session[resumeId]) {
    return { supported: true, blockedReason: "missingResumeId", resumeId };
  }
  if (session.status === "working" || session.status === "blocked") {
    return { supported: true, blockedReason: "busy" };
  }
  return { supported: true };
}

/** 自动重试可用面：能力 && 非 terminal 形态（注入走 headless stdin，TUI 无控制通道）。 */
export function resolveAutoRetryCapability(
  caps: AgentProviderCapabilities | undefined,
  session: CapabilitySessionView | undefined,
): { supported: boolean } {
  if (!caps || caps.autoRetry !== "native") return { supported: false };
  if (session?.mode === "terminal") return { supported: false };
  return { supported: true };
}

// GET /api/agent-providers —— profile 注册表只读投影（settings UI 的 per-provider 驱动源；
// 新 ACP CLI 注册后 UI 自动跟随）。不暴露 command。credentialsEnv 供凭据表单 hint
// （env 名是技术标识不翻译）。
export type AgentProviderInfo = {
  provider: AgentProvider;
  label: string;
  transport: AgentProviderTransport;
  displayNamePrefix: string;
  /** 能力声明（与 api profile 引用同一 AgentProviderCapabilities 类型，杜绝二次漂移）。 */
  capabilities: AgentProviderCapabilities;
  credentialsEnv?: { apiKeyEnv: string; baseUrlEnv?: string };
};

export type ListAgentProvidersResponse = { providers: AgentProviderInfo[] };

// GET /api/pi/config 响应的 providers 段：pi SDK 内置 provider 运行时枚举（id + 显示名 + 认证形态）。
// 无网络、无凭证、只读 SDK 目录；SDK 升级时列表自动跟随，前端不做硬编码。
// authType 由 SDK Provider.auth 静态字段推导（oauth 存在 / apiKey.login 存在），unknown = 自定义 id 不在枚举内。
export type PiProviderAuthType = "api_key" | "oauth" | "both" | "unknown";

export type PiProviderInfo = {
  id: string;
  name: string;
  authType: PiProviderAuthType;
};

// ── 全局总览置顶会话（pin）──────────────────────────────────
// 跨设备共享的置顶 sessionId 列表（迁自前端 localStorage，存 state.yaml overview 模块，
// 经 StateStore.updateModule("overview") 读写）。
// GET/POST/DELETE /api/state/overview/pinned-sessions 统一返回最新列表。
export type PinnedSessionsResponse = {
  sessions: string[];
};

// POST /api/settings/runtimes/claude/presets/:id/models 响应：用该预设凭证请求 /v1/models。
// ok=false 时 models 为空、error 给可读原因（凭证无效/端点不存在/网络错误）。
// 上游失败不映射成 API 错误码——这是「业务成功调用发现接口，上游凭证有问题」，
// 前端展示测试结果而非报错 toast。仅 preset 不存在走 PRESET_NOT_FOUND 404。
// POST /api/settings/runtimes/claude/presets/test-models 复用此响应（见 TestClaudePresetRequest）。
export type ListProviderModelsResponse = {
  ok: boolean;
  models: string[];
  error?: string;
};

// POST /api/settings/runtimes/claude/presets/test-models 请求：用表单内联凭证测试连接（不落盘）。
// 用于 PresetDialog 新建态（无 id）+ 编辑态（有 id，apiKey 留空回退已保存原 key）。
// 后端解析：apiKey / baseUrl 取内联值，缺失则回退 id 命中的已保存 preset 对应字段
// （原 apiKey 永不出 api 进程，前端只持 masked → 编辑态留空 = "不改"语义）。
// preset 恒 anthropic，无需 protocol 字段。复用 ListProviderModelsResponse 响应。
export type TestClaudePresetRequest = {
  /** 编辑态传已保存 preset id，用于回退内联缺失字段（apiKey/baseUrl）。新建态省略。 */
  id?: string;
  /** 仅展示用，测试连接不依赖。 */
  label?: string;
  /** 内联 apiKey；留空且 id 命中已保存 preset 时回退其原 key。两者皆空 → 后端返回 ok:false。 */
  apiKey?: string;
  baseUrl?: string;
};

/** Agent 会话 turn 状态,语义对齐 Program Status Protocol(OSC 7501)的 states:
 *  idle=静止等下一条指令(初始/恢复后);working=turn 进行中;blocked=等用户
 *  (等审批,对应标准 kind=permission);done=最近一轮正常完成,存活到被替换
 *  (survives until replaced,程序侧无查看追踪);error=最近一轮失败停止。
 *  closed 是会话生命周期终态(仅关闭响应携带,不落盘)——标准外补充。用户再发
 *  消息即翻回 working;blocked 优先于 working。Terminal/Chat 会话不走本类型。 */
export type AgentSessionStatus = "idle" | "working" | "blocked" | "done" | "error" | "closed";

export type TerminalSessionStatus = "running" | "closed" | "error";

export type SessionType = "agent" | "terminal";

export type TransportStatus = "connected" | "disconnected" | "ended" | "error";

/** Agent 会话运行形态（双模式，2026-10-15）：chat = headless stream-json（GUI 对话流，
 *  宿主注入 preset env + web 审批接管）；terminal = tmux 交互式 claude（xterm attach，
 *  CLI 原生形态——凭证走 CLI 自身配置、审批由 CLI 自己的 TUI 承接）。同一 claudeSessionId
 *  两种形态间 --resume 接力，JSONL 是唯一权威；缺省 chat。 */
export type AgentSessionMode = "chat" | "terminal";

export type AgentSession = {
  id: string;
  projectName: string;
  provider: AgentProvider;
  displayName: string;
  status: AgentSessionStatus;
  createdAt: string;
  model?: string;
  modelAlias?: string;
  permissionMode?: string;
  effort?: EffortLevel;
  claudeSessionId?: string;
  /** ACP session id（acp provider）：agent 侧生成的不透明 sess_xxx 标识，spawn+loadSession 恢复用。 */
  acpSessionId?: string;
  /** codex thread id（codex provider）：app-server thread UUID，spawn+thread/resume 恢复用。 */
  codexThreadId?: string;
  /** pi session id（pi provider）：`--session-id` 精确恢复（creating it if missing）。 */
  piSessionId?: string;
  /** pi session 文件路径（`--session <path>` 恢复；列表/终端接力用）。 */
  piSessionFile?: string;
  /** 自动重试注入配置（claude）；缺省 = 默认关。 */
  autoRetry?: ClaudeAutoRetryConfig;
  /** 运行形态（双模式）；缺省 chat。claude/codex/pi 支持 terminal。 */
  mode?: AgentSessionMode;
  lastAssistantMessage?: string;
  updatedAt?: string;
  /** 人的「这件事办完了」时刻（settle）；缺省 = 未了结。有活动自动清除。 */
  settledAt?: string;
  /** 血缘（M4）：admin session_create 创建的 child 会话带发起会话身份。 */
  createdBy?: SessionCreatedBy;
};

export type TerminalSession = {
  id: string;
  projectName: string;
  displayName: string;
  status: TerminalSessionStatus;
  updatedAt?: string;
  /** 最近 pane 活动行（tmux capture 最后一行非空，含 prompt+命令，忠实显示，不去 ANSI 后的纯文本）。 */
  lastCommand?: string;
  /** 人的「这件事办完了」时刻（settle）；缺省 = 未了结。有活动自动清除。 */
  settledAt?: string;
};

export type ListAgentSessionsResponse = {
  sessions: AgentSession[];
};

export type CreateAgentSessionRequest = {
  provider?: AgentProvider;
  displayName?: string;
  model?: string;
  permissionMode?: string;
  /** Resume an existing Claude CLI session */
  claudeSessionId?: string;
  /** Resume an existing omp (ACP) session — 经 session/load 全量回放历史。 */
  acpSessionId?: string;
  /** Resume an existing codex thread — 经 thread/resume + thread/read 回放历史。 */
  codexThreadId?: string;
  /** Resume an existing pi session — `--session-id`（缺文件新建）。文件路径仅供服务端
   * get_state 回填，不开放客户端指定（security review：防止任意 `--session` 路径）。 */
  piSessionId?: string;
};

export type CreateAgentSessionResponse = {
  session: AgentSession;
};

export type AgentSessionDetailResponse = {
  session: AgentSession;
  // claude：model alias 列表（opus/sonnet/haiku + opusplan），switchModel 发 alias，
  // 具体 ID 由 CLI 经 ANTHROPIC_DEFAULT_*_MODEL env 解析（对齐 CLI 原生 alias 机制）。
  availableModels?: string[];
  // alias → resolved 具体 ID（含 [1m]，由 modelMapping + enable1mContext 派生），
  // 仅供菜单展示「alias + 对应具体 ID」配对；opusplan 不进映射（CLI 自选，不展示）。
  availableModelResolved?: Record<string, string>;
  availablePermissionModes?: string[];
};

export type CloseAgentSessionResponse = {
  session: AgentSession;
};

// -- Agent History --

/**
 * 历史时间范围过滤器。默认 `week`（7 天）——大项目（数百 session）默认只列近期，避免全量
 * 扫描慢；`biweekly`=15 天；`all`=全量。服务端按 JSONL 文件 mtime 过滤。
 */
export type AgentHistoryRange = "week" | "biweekly" | "all";

export type AgentHistoryEntry = {
  /** 该历史条目归属的 provider（决定 resume 时新建哪种实例、列表 marker 图标）。
   *  缺省视为 "claude"（存量响应兼容）。 */
  provider?: "claude" | "omp" | "codex" | "pi";
  /** Claude CLI session UUID (JSONL filename without extension)；claude 条目专用。 */
  claudeSessionId?: string;
  /** omp session id（= omp JSONL 文件名 uuid 段，loadSession 恢复用）；omp 条目专用。 */
  acpSessionId?: string;
  /** codex thread id（rollout session_meta payload.id，thread/resume 恢复用）；codex 条目专用。 */
  codexThreadId?: string;
  /** pi session id（session JSONL header id，`--session-id` 恢复用）；pi 条目专用。
   *  文件路径不开放给客户端（服务端 get_state 回填 metadata.piSessionFile）——历史行
   *  只需 id，`--session-id` 在 sessions 目录内按 id 解析（code review：不留悬空字段）。 */
  piSessionId?: string;
  /** AI-generated title (last ai-title entry), or null */
  title: string | null;
  /** First user message text, truncated */
  firstMessage: string | null;
  /** ISO timestamp of the first user message */
  startedAt: string | null;
  /** ISO timestamp from file mtime；活跃条目 = 活跃实例实时活动时间（registry updatedAt
   *  覆盖——resume fork 语义下 CLI 写新 JSONL、原文件 mtime 停更，mtime 不再代表活跃
   *  会话的真实活动时间，2026-11-05 根修）。 */
  lastActivityAt: string | null;
  /** JSONL session file size in bytes */
  fileSize: number;
  /** Whether an active agent instance is linked to this history session */
  hasActiveSession: boolean;
  /** Agent session ID when hasActiveSession is true */
  activeSessionId?: string;
  /** v1.5 批5：条目归属项目名（跨项目作用域「全部」响应恒填，行带项目限定符 04g pin②；
   *  项目作用域响应不填——语境已由调用方持有）。 */
  projectName?: string;
};

/**
 * v1.5 批5：历史筛选段（§4.2 三段计数筛选：全部/进行中/已结束）。
 * 进行中 = hasActiveSession（活跃实例挂载，含 idle）；已结束 = 其余。
 */
export type AgentHistoryFilter = "all" | "active" | "ended";

/** v1.5 批5：三段计数（当前 search 词下服务端聚合一次返回；filter 切换不重拉）。 */
export type AgentHistoryCounts = {
  all: number;
  active: number;
  ended: number;
};

/**
 * v1.5 批5：历史查询响应（规模化模型：服务端按名搜索 + 三段计数聚合 + 游标分页 20+20）。
 * 旧 range 时间窗参数退役（五档分组需 30 天+ 数据 = 恒全窗；防慢动机由分页取代）。
 */
export type ListAgentHistoryResponse = {
  entries: AgentHistoryEntry[];
  counts: AgentHistoryCounts;
  /** 下一页游标（keyset：排序键+tiebreak 的 base64url）；null = 没有更多。 */
  nextCursor: string | null;
  /** 回显当前 filter（防御 query param 被中间层裁剪，同旧 range 先例）。 */
  filter: AgentHistoryFilter;
};

export type DeleteAgentHistoryResponse = {
  ok: true;
};

/**
 * v1.5 批5：五档分组键（按最近活动时间：今天/昨天/7 天内/30 天内/更早；组头随数据出现）。
 * 纯函数派生（三端同规则），组头文案走 i18n。
 */
export type AgentHistoryGroupKey = "today" | "yesterday" | "week" | "month" | "earlier";

/**
 * 历史列表组键：五档时间组 + 「最近」聚合组。后者不是时间档（由消费方按最近 N 条
 * 自取，无视时间窗口），仅移动历史浮层置顶展示。
 */
export type AgentHistoryGroup = AgentHistoryGroupKey | "recent";

/** 五档分组顺序（渲染排序固定，不随出现顺序漂移）。 */
export const AGENT_HISTORY_GROUP_ORDER: AgentHistoryGroupKey[] = [
  "today",
  "yesterday",
  "week",
  "month",
  "earlier",
];

/**
 * 派生条目分组键。lastActivityAt 为 null（罕见：startedAt 亦空）兜底 "earlier"。
 * 档位边界：今天/昨天按本地日历日；7 天内 = >24h 且 ≤7×24h；30 天内 = >7×24h 且
 * ≤30×24h；更早 = >30×24h。
 */
export function agentHistoryGroupKey(
  lastActivityAt: string | null,
  now: Date,
): AgentHistoryGroupKey {
  if (!lastActivityAt) return "earlier";
  const t = Date.parse(lastActivityAt);
  if (Number.isNaN(t)) return "earlier";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 86_400_000;
  if (t >= startOfToday) return "today";
  if (t >= startOfToday - dayMs) return "yesterday";
  const age = now.getTime() - t;
  if (age <= 7 * dayMs) return "week";
  if (age <= 30 * dayMs) return "month";
  return "earlier";
}

export type ListTerminalSessionsResponse = {
  sessions: TerminalSession[];
};

export type CreateTerminalSessionRequest = {
  displayName?: string;
};

export type CreateTerminalSessionResponse = {
  session: TerminalSession;
};

export type TerminalSessionDetailResponse = {
  session: TerminalSession;
};

export type CloseTerminalSessionResponse = {
  session: TerminalSession;
};

// -- Session Rename (agent + terminal 共用请求体；displayName 持久化到 SessionMetadata) --

export type RenameSessionRequest = {
  displayName: string;
};

// -- Session 自动重试注入配置（claude agent 专用） --

/** claude 自动重试注入配置：上游报错停下后延迟 delayMs 注入 message 让 agent 继续。 */
export type ClaudeAutoRetryConfig = {
  /** 显式开关（默认关——enabled:false/未配置完全不调度）。 */
  enabled: boolean;
  /** 注入文案（启用时必非空；UI 侧按语言预填默认文案，服务端存具体字符串不做 i18n）。 */
  message: string;
  /** 报错停下 → 注入的延迟。 */
  delayMs: number;
  /** 滚动窗口内最大注入次数。 */
  maxPerWindow: number;
  /** 滚动窗口长度。 */
  windowMs: number;
};

// client/server 同源默认值（message 默认在 client 侧由 i18n 决定，不在此定义）。
export const AUTO_RETRY_DEFAULT = {
  enabled: false,
  delayMs: 60_000,
  maxPerWindow: 3,
  windowMs: 30 * 60_000,
} as const;

export type UpdateAutoRetryRequest = {
  config: ClaudeAutoRetryConfig;
};

export type UpdateAutoRetryResponse = {
  session: AgentSession;
};

/** POST agent-sessions/:id/mode 请求（双模式切换，严格 idle-only 由服务端守卫）。 */
export type SwitchAgentSessionModeRequest = {
  mode: AgentSessionMode;
};

export type SwitchAgentSessionModeResponse = {
  session: AgentSession;
};

/**
 * GET auto-retry/status 响应（M8 03d `.count` 取消/立即重试）：待发注入快照。
 * `scheduled:false` = 当前无待发定时器（未配置 / 已注入 / 已取消 / 已被正常回复作废）。
 * fireAt = epoch ms 预计注入时刻（客户端倒计时）；attempt = 本次将是窗口内第几次注入。
 */
export type AutoRetryStatusResponse = {
  scheduled: boolean;
  fireAt?: number;
  delayMs?: number;
  attempt?: number;
  max?: number;
};

export type RenameAgentSessionResponse = {
  session: AgentSession;
};

export type RenameTerminalSessionResponse = {
  session: TerminalSession;
};

/** POST {agent,terminal}-sessions/:id/settle 请求：settle（人的「办完了」）或恢复关注。 */
export type SetSessionSettledRequest = {
  settled: boolean;
};

export type SetAgentSessionSettledResponse = {
  session: AgentSession;
};

export type SetTerminalSessionSettledResponse = {
  session: TerminalSession;
};

// -- Turn checkpoint（工作区快照 + 回滚到这条消息）--
// refs 即索引：`refs/ar/checkpoints/<sessionKey>/<ordinal>/<phase>`，元数据在 commit message，
// 不建第二存储。决策记录见 docs/design/checkpoint-rollback.md；能力边界调研见
// docs/research/native-checkpoints.md。

export type SessionCheckpointStatus = "ready" | "missing" | "stale";

export type SessionCheckpointSummary = {
  /** turn 序数（从 1 起，按会话递增；API 重启后由现有 refs 最大值 +1 续编）。 */
  ordinal: number;
  /** 该 checkpoint commit 的 commit-tree sha（乐观并发 `expectedCommit` 的比对源）。 */
  commit: string;
  /** 本轮锚 = 用户消息 uuid（客户端生成、CLI 采用）。terminal 形态无上行锚 = null。 */
  anchorUuid: string | null;
  /** 本轮最后一条消息 uuid（下一轮对话回滚的 `--resume-session-at` 截断锚）。 */
  endUuid?: string;
  at: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  status: SessionCheckpointStatus;
};

export type SessionCheckpointListResponse =
  | {
      repository: true;
      checkpoints: SessionCheckpointSummary[];
    }
  | {
      repository: false;
      projectName: string;
      reason: "not_git_repository";
    };

export type SessionCheckpointDiffFile = {
  path: string;
  status: GitDiffFileStatus;
  diff: string;
};

export type SessionCheckpointDiffResponse = {
  repository: true;
  ordinal: number;
  files: SessionCheckpointDiffFile[];
  /** 超过单响应体积上限被截断（剩余文件不内联 diff，只列 path）。 */
  truncated: boolean;
};

export type RollbackCheckpointRequest = {
  restoreFiles: boolean;
  restoreConversation: boolean;
  /** 乐观并发：请求方读到的 summary.commit；服务端不符 → CHECKPOINT_CONFLICT。 */
  expectedCommit: string;
};

export type RollbackCheckpointResponse = {
  session: AgentSession;
  /** 恢复前工作区快照 ref（恢复出错时可用它手动还原）。 */
  backupRef?: string;
  warnings: string[];
};

// -- Pi Stream Messages（项目级 pi provider 的 agent 流；原全局 chat pi-stream 退役后仅此一处消费）--
// 传输层与 claude-stream 字节级一致（复用 session_init/history_*/live_*/ended 批处理 markers）；
// payload 是 pi 原生事件帧（pi --mode rpc 的 toJsonEvent 形状，服务端透传 delta）。
// shared 只声明外层帧协议；web 端消费 pi_event 时按需声明局部类型解码（见 web pi-frames.ts）。

export type PiNativeEventShape = {
  type: string;
} & Record<string, unknown>;

export type PiEventFrame = {
  type: "pi_event";
  event: PiNativeEventShape;
};

export type PiUserEchoFrame = {
  type: "pi_user_echo";
  /** 用户发送且被 pi 接受的 prompt 原文。pi 事件流不回显用户输入，reconnect 需看到。 */
  text: string;
  /** 客户端生成、原样带回的本地 uuid，用于把 echo 对齐到已发送消息。 */
  uuid: string;
};

export type PiStreamServerMessage =
  | PiEventFrame
  | PiUserEchoFrame
  | {
      type: "error";
      code: ApiErrorCode;
      message: string;
    }
  | {
      type: "session_init";
      resume: boolean;
    }
  | {
      type: "history_start";
      count: number;
    }
  | {
      type: "history_end";
    }
  | {
      type: "live_start";
      count: number;
    }
  | {
      type: "live_end";
    }
  | {
      type: "ended";
    }
  | {
      // 心跳 ack：服务端收到 {type:"ping"} 回此帧（与 claude-stream 同语义）。
      type: "pong";
    };

// -- Pi Agent Stream Messages（/api/projects/:p/agent-sessions/:id/pi-stream）--
// 项目级 pi provider：服务端 spawn `pi --mode rpc` 子进程，把 RPC 事件归一成与全局 chat
// pi 同形的 `pi_event` 帧。RPC 的 toJsonEvent 对 message_update 剥掉 partial 与 message →
// 服务端原样**透传 delta**（不再每条累积重建全量快照，O(T²) 字节），web 侧 applyPiFrame
// 以 raw 尾部未完成 assistant 为 base 做 delta 累积。信封（session_init/history_*/
// live_*/ended/pong）与其它 agent 流一致。

export type PiRpcModelInfo = {
  id: string;
  name: string;
  provider: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
};

export type PiRpcSlashCommand = {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
};

// ── Pi 扩展包管理（M5）：用户级 scope 的扩展包（pi SettingsManager packages[]）──
// 只暴露 user scope（project-local 安装拒绝，见 api/src/pi-packages.ts）。安装后由 pi
// 在**新会话**启动时加载扩展（运行中的 RPC 会话不热加载）。资源清单来自 SDK 的
// `resolve()`（与 pi 实际加载同一口径，enabled 已应用 settings 过滤器）。
/** 资源类型全集（声明序 = 展示/排序序，api 校验与 web 分组共用同一常量）。 */
export const PI_PACKAGE_RESOURCE_TYPES = ["extensions", "skills", "prompts", "themes"] as const;

export type PiPackageResourceType = (typeof PI_PACKAGE_RESOURCE_TYPES)[number];

export type PiPackageResource = {
  type: PiPackageResourceType;
  /** 展示名（与 pi config TUI 同规则：extensions 子目录 → `目录/文件`、SKILL.md → 目录名）。 */
  name: string;
  /** 相对包根的 pattern（settings 过滤器写盘键；不暴露绝对路径）。 */
  pattern: string;
  /** 应用 settings 过滤器后的生效态。 */
  enabled: boolean;
};

export type PiPackageInfo = {
  /** pi 配置里的 source 原值（如 `npm:pi-kit`）。 */
  source: string;
  scope: "user";
  /** true = 该包在配置中被资源过滤器收窄（显式 extensions/skills 列表或 autoload=false）。
   *  注：当前 UI 不消费此字段（展示契约 = 版本 + 资源开关），保留为 API 语义。 */
  filtered: boolean;
  /** 包是否已落盘（配置有、但安装缺失的包仍会列出）。 */
  installed: boolean;
  /** 已安装版本（读包 package.json；缺失时省略）。 */
  version?: string;
  /** 该包解析出的全部资源（含被禁用项——启停开关的数据源）。 */
  resources: PiPackageResource[];
};

export type ListPiPackagesResponse = { packages: PiPackageInfo[] };

export type InstallPiPackageRequest = {
  /** 首期白名单只接受 `npm:<package>[@version]`（git/本地路径/hosted 一律 400）。 */
  source?: string;
};

export type InstallPiPackageResponse = { packages: PiPackageInfo[] };

export type RemovePiPackageResponse = { packages: PiPackageInfo[] };

/** 启停单个资源：写 pi settings 的 `+pattern` / `-pattern`（与 `pi config` TUI 同语义）。 */
export type UpdatePiPackageResourceRequest = {
  source: string;
  type: PiPackageResourceType;
  /** 必须等于该包 resolve 出的资源 pattern（服务端校验，防向 settings 注入任意字符串）。 */
  pattern: string;
  enabled: boolean;
};

export type UpdatePiPackageResourceResponse = { packages: PiPackageInfo[] };

/** plan 批准请求附带的计划正文（pi-keeper `exit_plan_mode` → select；服务端按会话
 *  entry 的 `planFilePath` 读取，读取失败只降级去掉该字段、不阻塞审批）。 */
export type PiAgentUiPlan = {
  /** 计划文件的绝对路径（仅展示）。 */
  path: string;
  /** 计划正文（Markdown 原文，最多 64 KiB）。 */
  content: string;
  /** 超过上限被截断。 */
  truncated: boolean;
};

/** 扩展 UI 请求（RPC extension_ui_request 的白名单投影；select/confirm/input/editor 阻塞
 *  需应答，其余 fire-and-forget 由运行时映射到独立帧）。 */
export type PiAgentUiRequest =
  | {
      type: "pi_ui_request";
      id: string;
      method: "select";
      title: string;
      options: string[];
      plan?: PiAgentUiPlan;
    }
  | { type: "pi_ui_request"; id: string; method: "confirm"; title: string; message?: string }
  | {
      type: "pi_ui_request";
      id: string;
      method: "input";
      title: string;
      placeholder?: string;
    }
  | { type: "pi_ui_request"; id: string; method: "editor"; title: string; prefill?: string };

/** `get_session_stats` 的 RPC 应答（客户端统计面板 / 上下文占用环的数据源）。
 *  与 Pi `SessionStats` 同形；contextUsage 在无模型或刚压缩完时 tokens/percent 可为 null。 */
export type PiAgentSessionStats = {
  sessionFile?: string;
  sessionId?: string;
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  toolResults?: number;
  totalMessages?: number;
  tokens?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    total?: number;
  };
  cost?: number;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
};

export type PiAgentStreamServerMessage =
  | {
      type: "pi_event";
      /** 增量回放锚：relay 写入时自增（history/live 两缓冲共享同一序列）。 */
      seq: number;
      event: Record<string, unknown>;
    }
  | { type: "pi_user_echo"; seq: number; text: string; uuid: string }
  /** 用户消息的 pi 会话 entryId 补充帧（checkpoint 锚）：pi RPC 的 message_start 不带
   *  entryId，runtime 用 get_entries 回查后按文本挂到对应 echo/回放气泡上。 */
  | { type: "pi_user_entry"; seq: number; entryId: string; text: string }
  | {
      type: "pi_state";
      state: Record<string, unknown>;
      status?: AgentSessionStatus;
    }
  | { type: "pi_models"; models: PiRpcModelInfo[] }
  | { type: "pi_thinking_levels"; levels: string[]; current?: string }
  | { type: "pi_commands"; commands: PiRpcSlashCommand[] }
  /** 会话统计（latest-wins，连接时/每轮结束/压缩后刷新）。 */
  | { type: "pi_session_stats"; stats: PiAgentSessionStats }
  /** 原生转向/后续队列（latest-wins，queue_update 与重连快照共用）。 */
  | { type: "pi_queue"; steering: string[]; followUp: string[] }
  | PiAgentUiRequest
  | { type: "pi_ui_resolved"; id: string }
  | { type: "pi_notify"; message: string; notifyType?: string }
  | { type: "pi_status"; statusKey: string; statusText?: string }
  | { type: "pi_title"; title: string }
  | { type: "pi_editor_text"; text: string }
  | { type: "pi_error"; message: string }
  | {
      type: "error";
      code: ApiErrorCode;
      message: string;
    }
  | {
      type: "session_init";
      resume: boolean;
      /** 增量回放：客户端持 since 锚且命中 → delta（保留既有 raw state）。 */
      replay?: "delta";
      /** runtime 纪元（RPC 进程身份）：seq 每次 ensureRunning 从 0 重排，跨重启的旧锚
       *  必须靠它失效（code review P2）——客户端缓存与 ?since 都带 epoch，不匹配全量。 */
      epoch?: string;
    }
  | { type: "history_start"; count: number }
  | { type: "history_end" }
  | { type: "live_start"; count: number }
  | { type: "live_end" }
  | { type: "ended" }
  | { type: "pong" };

export type PiAgentStreamClientMessage =
  | {
      type: "user";
      text: string;
      uuid?: string;
      images?: { data: string; mimeType: string }[];
    }
  /** 运行中插话：在当前 assistant turn 的工具调用后、下一次 LLM 调用前投递。 */
  | {
      type: "steer";
      text: string;
      uuid?: string;
      images?: { data: string; mimeType: string }[];
    }
  /** 运行中排队：等 agent 没有更多工具调用/转向消息后投递。 */
  | {
      type: "follow_up";
      text: string;
      uuid?: string;
      images?: { data: string; mimeType: string }[];
    }
  | { type: "clear_queue" }
  | { type: "abort_retry" }
  | { type: "get_session_stats" }
  | { type: "interrupt" }
  | { type: "set_model"; provider: string; modelId: string }
  | { type: "cycle_model" }
  | { type: "set_thinking"; level: string }
  | { type: "cycle_thinking" }
  | { type: "compact" }
  | { type: "set_session_name"; name: string }
  | { type: "respond_ui"; id: string; value?: string; confirmed?: boolean; cancelled?: boolean }
  | { type: "ping" };

// -- ACP Stream Messages（/api/projects/:p/agent-sessions/:id/acp-stream，通用 ACP provider）--
// 传输层与 pi/claude 字节级一致（复用 session_init/history_*/live_*/ended 批处理 markers）；
// payload 发 acp_event 原生透传帧。Route A 决策（docs/research/acp-agent-integration.md §6）：
// 不翻译成 claude 帧族，pi 式独立帧族 + 前端最小 acp-adapter。ACP update 的具体形状只在
// api 端存在（官方 @agentclientprotocol/sdk schema 类型），shared 只声明外层帧协议；web 端
// 消费 acp_event 时按需声明局部类型解码（acp-adapter.ts）。

export type AcpNativeEventShape = {
  /** ACP session/update 的 discriminator（user_message_chunk / tool_call / plan …）。 */
  sessionUpdate?: string;
} & Record<string, unknown>;

export type AcpEventFrame = {
  type: "acp_event";
  event: AcpNativeEventShape;
};

export type AcpUserEchoFrame = {
  type: "acp_user_echo";
  /** 用户发送且被 runtime 接受的 prompt 原文。ACP update 流不回显用户输入，reconnect 需看到。 */
  text: string;
  /** 客户端生成、原样带回的本地 uuid，用于把 echo 对齐到已发送消息。 */
  uuid: string;
};

export type AcpConfigFrame = {
  type: "acp_config";
  /** agent 广告的会话配置选项（model/mode/thinking…，session/new|load|set_config_option
   *  响应的全量 configOptions）——原样透传（acp_event 同约定：原生 payload 形状由官方
   *  SDK 定义，web 端局部解码 + 字段漂移宽进防御）。 */
  configOptions: Record<string, unknown>[];
};

export type AcpStreamServerMessage =
  | AcpEventFrame
  | AcpUserEchoFrame
  | AcpConfigFrame
  | {
      type: "error";
      code: ApiErrorCode;
      message: string;
    }
  | {
      type: "session_init";
      resume: boolean;
    }
  | {
      type: "history_start";
      count: number;
    }
  | {
      type: "history_end";
    }
  | {
      type: "live_start";
      count: number;
    }
  | {
      type: "live_end";
    }
  | {
      // turn 边界（session/prompt 响应到达）：与 claude result→ended / pi agent_settled→ended
      // 同语义。stopReason 保真透传（end_turn/refusal/max_tokens/…），瞬态帧不进 live 缓冲。
      type: "ended";
      stopReason?: string;
    }
  | {
      type: "pong";
    };

export type AcpStreamClientMessage =
  | {
      type: "user";
      text: string;
      /** 客户端生成的本地 uuid（crypto.randomUUID()）：server 原样注入 acp_user_echo。 */
      uuid?: string;
    }
  | {
      type: "interrupt";
    }
  | {
      // 会话配置切换（model/mode/thinking…）：session/set_config_option。value 取自
      // agent 广告的 options[].value；服务端转发 agent，最新全量 configOptions 经
      // acp_config 帧回灌（切错 configId/值由 agent 报错 → 错误帧）。
      type: "set_config";
      configId: string;
      value: string;
    }
  | {
      type: "ping";
    };

// -- Codex Stream Messages（/api/projects/:p/agent-sessions/:id/codex-stream）--
// 传输层与 acp/claude 字节级一致（复用 session_init/history_*/live_*/ended 批处理 markers）；
// payload 发 codex_event（app-server 通知透传帧）。Route A 同 acp：不翻译成 claude 帧族，
// 独立帧族 + 前端 codex-adapter 局部解码。app-server 通知的具体形状只在 api 端存在
// （`codex app-server generate-ts` 0.163.0 生成绑定，仅本机对照不入库），shared 只声明外层帧协议。

/** app-server 通知透传帧的宽进形状：method+params 原样透传（shape 由生成绑定定义，
 *  前端按需局部解码 + 字段漂移宽进防御，同 acp_event 约定）。 */
export type CodexNativeEventShape = {
  method: string;
  params: Record<string, unknown>;
};

export type CodexEventFrame = {
  type: "codex_event";
  event: CodexNativeEventShape;
};

export type CodexUserEchoFrame = {
  type: "codex_user_echo";
  /** 用户发送且被 runtime 接受的 prompt 原文。acp_user_echo 同语义。 */
  text: string;
  /** 客户端生成、原样带回的本地 uuid，用于把 echo 对齐到已发送消息。 */
  uuid: string;
  /** 图片附件（base64 裸数据，pi_user_echo 同形）：live 回显渲染。thread/resume 历史
   *  回放的 user item content 是加密形态，无图片（协议事实，同 reasoning summary）。 */
  images?: { data: string; mimeType: string }[];
};

/** 会话配置快照：model/list + thread 响应归一（服务端合成）。effort 取自模型支持列表。 */
export type CodexConfigFrame = {
  type: "codex_config";
  /** model/list 归一后的菜单（id/displayName/supportedReasoningEfforts/defaultReasoningEffort）。 */
  models: {
    id: string;
    displayName: string;
    supportedReasoningEfforts: string[];
    defaultReasoningEffort: string;
  }[];
  /** 当前 thread 的生效值（thread/start|resume 响应回读）。 */
  current: {
    model: string;
    effort: string | null;
    approvalPolicy: string;
    sandbox: string;
  };
  /** 账号额度快照（防御式，2026-10-28 批 E）：account/rateLimits/read + usage/read 的
   *  可得子集。仅 ChatGPT 登录形态可得（apiKey/网关登录下 app-server 报
   *  "chatgpt authentication required"，探针 E4 实证）→ 缺省 = 前端不渲染额度段。 */
  account?: CodexAccountUsage;
};

/** codex 账号额度（宽进）：窗口用量百分比 + 累计 token。字段缺失即前端隐藏对应行。 */
export type CodexAccountUsage = {
  planType?: string;
  /** 主窗口（如 5h）与次窗口（如 weekly）用量；app-server RateLimitWindow 形状子集。 */
  primary?: CodexRateLimitWindow;
  secondary?: CodexRateLimitWindow;
  /** account/usage/read 的 lifetime 累计（可选）。 */
  lifetimeTokens?: number;
};

export type CodexRateLimitWindow = {
  usedPercent: number;
  windowDurationMins: number;
  /** RFC3339 重置时刻。 */
  resetsAt?: string;
};

/** codex skill 条目（skills/list 服务端投影；enabled=false 已滤）。 */
export type CodexSkillInfo = {
  name: string;
  /** 弹层副标题：interface?.shortDescription ?? shortDescription ?? description
   *  （探针 R5 宽进链，本机样本只有 description；缺省空串）。 */
  description: string;
  /** user | repo | system | admin（宽进字符串）。 */
  scope: string;
  /** 插件 skill 的宿主 id（app-server 原样，非插件缺省）。 */
  pluginId?: string;
};

/** skills 目录快照：skills/list 归一（服务端合成）。进 relay live 缓冲 = 断线重连
 *  自动回放（claude skill-slash-catalog staleTime:Infinity 的推送通道对应物）；
 *  空目录不发帧 = 前端无补全（能力信号，codex_config 同约定）。 */
export type CodexSkillsFrame = {
  type: "codex_skills";
  skills: CodexSkillInfo[];
};

/** composer @ 文件补全单条结果（path 相对项目根，探针 R4）。 */
export type CodexFileSearchHit = {
  path: string;
  matchType: "file" | "directory";
  fileName: string;
};

/** @ 补全应答：**per-socket 不进 relay 缓冲**（请求-应答型瞬态，探针 R2 直返分型——
 *  服务端 fuzzyFileSearch RPC 直返 {files[]}，无通知流）。requestId 供客户端丢弃
 *  stale 应答（连打时旧查询后到）。 */
export type CodexFileSearchResultFrame = {
  type: "file_search_result";
  requestId: string;
  files: CodexFileSearchHit[];
};

/** 审批请求帧：**broadcastOnly 不进 live 缓冲**（重连后由 ApprovalCenter 快照兜底，
 *  与 claude control_request 同语义）。item 形状宽进（requestApproval params 原样）。 */
export type CodexApprovalRequestFrame = {
  type: "codex_approval_request";
  /** `"codex:<rpcId>"` 前缀隔离（ApprovalCenter controlRequestId 命名空间）。 */
  controlRequestId: string;
  /** 审批语义键：command | fileChange | permissions（requestApproval 三族）。 */
  toolName: string;
  /** 人读摘要（summarizeControlInput 同风格：command 原文 / 变更路径）。 */
  inputSummary: string;
  /** requestApproval params 原样（web 端局部解码展示）。 */
  item: Record<string, unknown>;
};

export type CodexStreamServerMessage =
  | CodexEventFrame
  | CodexUserEchoFrame
  | CodexConfigFrame
  | CodexSkillsFrame
  | CodexFileSearchResultFrame
  | CodexApprovalRequestFrame
  | {
      type: "error";
      code: ApiErrorCode;
      message: string;
    }
  | {
      type: "session_init";
      resume: boolean;
      /** 回放模式（claude 同款，2026-10-28 codex 接入增量回放）：delta = 服务端命中客户端
       *  since 锚、只下发锚后行（客户端保留 state 只 append）；full/缺省 = 全量。 */
      replay?: "delta" | "full";
    }
  | {
      type: "history_start";
      count: number;
    }
  | {
      type: "history_end";
    }
  | {
      // live 缓冲回放条数：resume 重连时 relay live 段非空（count: 0 字面量是编码期
      // 假设，code review P2-13——订阅先于任何 live 行时才恒 0）。
      type: "live_start";
      count: number;
    }
  | {
      type: "live_end";
    }
  | {
      // turn 边界（turn/completed 到达）：与 claude result→ended / acp stopReason→ended
      // 同语义。interrupted/failed 也发 ended（stopReason 携带状态），瞬态帧不进 live 缓冲。
      type: "ended";
      stopReason?: string;
    }
  | {
      type: "pong";
    };

export type CodexStreamClientMessage =
  | {
      type: "user";
      text: string;
      /** 客户端生成的本地 uuid（crypto.randomUUID()）：server 原样注入 codex_user_echo。 */
      uuid?: string;
      /** 图片附件（base64 data 不含 data: 前缀，pi 同形）：turn/start input 组 input_image 项。 */
      images?: { data: string; mimeType: string }[];
    }
  | {
      type: "interrupt";
    }
  | {
      // 配置热切换（model/effort/approvalPolicy/sandbox）：写 metadata + 下一个 turn/start
      // 应用（app-server 的 turn/start 覆盖语义 = 本轮及后续轮；thread/start 只在创建时
      // 生效）。无即时回读帧——诚实标注「下轮生效」，UI 不伪装即时切换。
      type: "set_config";
      model?: string;
      effort?: string;
      approvalPolicy?: string;
      sandbox?: string;
    }
  | {
      // 审批应答（ApprovalCenter / 会话内托盘）：controlRequestId = "codex:<rpcId>"，
      // decision 白名单见 codex-runtime（accept/decline/cancel…，按 requestApproval 族分派）。
      type: "respond";
      controlRequestId: string;
      decision: string;
    }
  | {
      // 压缩上下文（批 E parity）：thread/compact/start（压缩以 turn 形态跑，产出
      // contextCompaction item）。busy（turn 在飞）时服务端回 error 帧，前端 toast 提示。
      type: "compact";
    }
  | {
      // composer @ 文件路径补全（批 G）：fuzzyFileSearch 透传（roots 服务端固定
      // projectPath，白名单封闭）。per-socket 应答 file_search_result（探针 R2 直返
      // 分型，非会话状态不进 relay 缓冲）。
      type: "file_search";
      query: string;
      /** 客户端生成的请求 id（crypto.randomUUID()），stale 应答丢弃键。 */
      requestId: string;
    }
  | {
      type: "ping";
    };

// -- Claude Stream Messages (Claude CLI --output-format stream-json protocol) --

export type ClaudeSystemInit = {
  type: "system";
  subtype: "init";
  session_id: string;
  model: string;
  permissionMode: string;
  cwd: string;
  tools: string[];
  slash_commands: string[];
  mcp_servers?: Record<string, unknown>[];
  agents?: string[];
  skills?: string[];
  plugins?: string[];
  apiKeySource?: string;
  claude_code_version?: string;
  output_style?: string;
};

// Scalar seed init — server-synthesized on replay so the client's scalar fold has
// model/permissionMode even though real system.init is stdout-only (absent from
// JSONL/tail). Distinct subtype "seed_init" (not "init") so server-side init capture
// and client render both treat it as a non-init system message: it folds scalars via
// a dedicated seed_init branch and is never rendered (model / permissionMode surface
// in the session header).
// 上下文构成分类（CLI get_context_usage 应答的 categories 折算，/context 口径）。
// name = CLI 稳定字符串（System prompt 等，未知名原样透传）；kind 三态：used（已用）、
// buffer（autocompact 预留）、free（剩余）。CLI 自带的终端 color 名不进协议——web 按
// name 重映射设计系统语义 token。
export type ContextUsageCategory = {
  name: string;
  tokens: number;
  kind: "used" | "buffer" | "free";
};

// 会话上下文占用量明细（统一会话标量管道第一个标量）。contextTokens = input +
// cache_creation + cache_read（CLI assistant usage 折算口径，即实际占用窗口的量）；
// outputTokens = 最后一条 assistant 消息的本轮输出（不计入占用，仅明细展示）；
// contextWindow = 窗口上限（api 侧权威：get_context_usage 的 maxTokens，autocompact
// 感知；JSONL/推断路径回落 [1m] 后缀判定，前端不自行派生）。
// categories 仅 get_context_usage 控制应答携带（JSONL seed 与 stdout 折算帧均无）；
// 前端对缺省帧保留上一次分类（防样式闪变）。
export type ClaudeContextUsage = {
  contextTokens: number;
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  contextWindow: number;
  categories?: ContextUsageCategory[];
};

export type ClaudeSeedInit = {
  type: "system";
  subtype: "seed_init";
  model?: string;
  permissionMode?: string;
  // 会话标量：上下文占用量明细。与 model/permissionMode 同族——live 期间经
  // captureUsageFromLine 折叠进 proc state，这里随 seed 回放恢复全字段。
  contextUsage?: ClaudeContextUsage;
  // 会话标量：turn 状态（OSC 7501 对齐）。live 期间经 session_status 帧折叠进
  // proc state，这里随 seed 回放恢复；持久权威在 session metadata（跨 API 重启）。
  sessionStatus?: AgentSessionStatus;
};

// Server-synthesized context-usage scalar update. Broadcast-only via
// relay.injectLine (never buffered into liveLines/history): the durable value
// lives in proc state and re-enters replay through the seed_init contextUsage
// field, so buffering the frame would double-carry the same scalar. Emitted on
// each assistant message that moves the folded value. First scalar on the
// 统一会话标量管道 (采集层 → api 标量 → WS 单管道 → 前端统一组件)；后续
// mod/终端模式采集源接入同一管道。
export type ClaudeContextUsageChanged = {
  type: "system";
  subtype: "context_usage";
} & ClaudeContextUsage;

// Server-synthesized notification that the skill/slash catalog changed (e.g. after
// /reload-skills succeeded). Broadcast-only — never buffered into liveLines/history
// (reconnects re-fetch via REST), so it reaches only currently-connected clients.
// No payload by design: the client invalidates its REST catalog query on receipt
// rather than trusting an embedded snapshot. See docs/design-v1/message-replay.md
// 「命令后置处理框架」.
export type ClaudeSkillCatalogChanged = {
  type: "system";
  subtype: "skill_catalog_changed";
};

// CLI 2.1.299+ cost-state：会话累计费用/用量标量帧（WS 实时推送；latest-wins 折标量，
// 不产聊天气泡）。CLI 原生帧原值透传（协议状态机用原值驱动，提取层不预翻译）。
// 回放恢复：relay liveLines 保留该帧，重连重放即恢复最新值。
export type ClaudeCostModelUsage = {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  webSearchRequests?: number;
  costUSD?: number;
};
export type ClaudeCostState = {
  type: "cost-state";
  sessionId?: string;
  totalCostUSD: number;
  totalAPIDuration?: number;
  totalAPIDurationWithoutRetries?: number;
  totalToolDuration?: number;
  totalLinesAdded?: number;
  totalLinesRemoved?: number;
  totalDuration?: number;
  startTime?: number;
  modelUsage?: Record<string, ClaudeCostModelUsage>;
  hasUnknownModelCost?: boolean;
};

export type SlashCommandInfo = {
  name: string;
  description: string;
  kind: "command" | "skill";
};

export type SlashCommandDescriptionsResponse = {
  commands: SlashCommandInfo[];
};

export type ClaudeCompactBoundary = {
  type: "system";
  subtype: "compact_boundary" | "microcompact_boundary";
  compactMetadata?: {
    trigger?: string;
    preTokens?: number;
  };
  microcompactMetadata?: {
    trigger?: string;
    preTokens?: number;
    tokensSaved?: number;
  };
};

// Compact-boundary subtypes — the single source of truth for "a compact starts a
// new block". Server (relay buffer trim, history tail-scan) and client (render
// windowing) both consume this so the two sides never disagree on what counts as
// a boundary.
export const COMPACT_BOUNDARY_SUBTYPES = ["compact_boundary", "microcompact_boundary"] as const;

export function isCompactBoundarySubtype(
  subtype: string | undefined | null,
): subtype is (typeof COMPACT_BOUNDARY_SUBTYPES)[number] {
  return subtype === "compact_boundary" || subtype === "microcompact_boundary";
}

export type ClaudeStatusMessage = {
  type: "system";
  subtype: "status";
  status?: string | null;
  compact_result?: string;
  session_id: string;
  uuid: string;
};

// CLI 2.1.299+ 运营公告帧（JSONL 落盘，如 auto-mode 计费政策变更通知）。
// level 开放枚举（实测见 "warning"）；content 为 CLI 原文公告文本。
export type ClaudeSystemInformational = {
  type: "system";
  subtype: "informational";
  content: string;
  level?: string;
  isMeta?: boolean;
  session_id: string;
  uuid: string;
};

export type ClaudeThinkingTokens = {
  type: "system";
  subtype: "thinking_tokens";
  estimated_tokens: number;
  estimated_tokens_delta: number;
  session_id: string;
  uuid: string;
};

export type ClaudeAssistantContent =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "thinking"; thinking: string; signature: string };

export type ClaudeAssistantMessage = {
  type: "assistant";
  message: {
    id: string;
    role: "assistant";
    content: ClaudeAssistantContent[];
    model?: string;
    usage?: { input_tokens: number; output_tokens: number };
  };
  session_id: string;
  // JSONL envelope fields (optional — may be absent from stdout stream)
  uuid?: string;
  parentUuid?: string;
  logicalParentUuid?: string;
  userType?: string;
  isApiErrorMessage?: boolean;
  isSidechain?: boolean;
  error?: string;
  timestamp?: string;
  sessionId?: string;
};

export type ClaudeApiRetry = {
  type: "system";
  subtype: "api_retry";
  attempt: number;
  max_retries: number;
  retry_delay_ms: number;
  error_status?: number;
  error?: string;
  session_id: string;
};

export type ClaudeMode = {
  type: "mode";
  mode: string;
  session_id?: string;
};

// attachment 外层信封（所有子类型共享）
export type ClaudeAttachmentEnvelope = {
  type: "attachment";
  uuid: string;
  parentUuid: string | null;
  isSidechain: boolean;
  timestamp: string;
  sessionId: string;
  userType?: string;
  entrypoint?: string;
  cwd?: string;
  version?: string;
  gitBranch?: string;
  slug?: string;
  // CLI 渲染后注入模型的 system-reminder 块（部分子类型携带；UI 仅
  // remote_session_change / environment 两个子类型以可读卡片消费，其余不消费）
  rendered?: { content: string }[];
};

// attachment 子类型（24 种，按 domain 分组）

export type AttachmentMcpInstructionsDelta = {
  attachment: {
    type: "mcp_instructions_delta";
    addedNames: string[];
    addedBlocks: string[];
  };
};

export type AttachmentSkillListing = {
  attachment: {
    type: "skill_listing";
    content: string;
  };
};

export type AttachmentCommandPermissions = {
  attachment: {
    type: "command_permissions";
    allowedTools: string[];
  };
};

export type AttachmentInvokedSkills = {
  attachment: {
    type: "invoked_skills";
    skills: Array<{ name: string; path: string; content: string }>;
  };
};

export type AttachmentAutoMode = {
  attachment: {
    type: "auto_mode";
    reminderType?: "full";
  };
};

export type AttachmentAutoModeExit = {
  attachment: {
    type: "auto_mode_exit";
  };
};

export type AttachmentPlanMode = {
  attachment: {
    type: "plan_mode";
    reminderType?: "full";
    isSubAgent: boolean;
    planFilePath: string;
    planExists: boolean;
  };
};

export type AttachmentPlanModeExit = {
  attachment: {
    type: "plan_mode_exit";
    planFilePath: string;
    planExists: boolean;
  };
};

export type AttachmentPlanModeReentry = {
  attachment: {
    type: "plan_mode_reentry";
    planFilePath: string;
  };
};

export type AttachmentTaskReminder = {
  attachment: {
    type: "task_reminder";
    content: Array<{
      id?: string;
      subject?: string;
      status?: string;
      [key: string]: unknown;
    }>;
    itemCount: number;
  };
};

export type AttachmentTaskStatus = {
  attachment: {
    type: "task_status";
    taskId: string;
    taskType: string;
    description: string;
    status: string;
    deltaSummary: string | null;
    outputFilePath: string;
  };
};

export type AttachmentQueuedCommand = {
  attachment: {
    type: "queued_command";
    prompt: string;
    commandMode: string;
  };
};

export type AttachmentFile = {
  attachment: {
    type: "file";
    filename: string;
    displayPath: string;
    content: {
      type: "text";
      file: {
        filePath: string;
        content: string;
        numLines: number;
        startLine: number;
        totalLines: number;
      };
    };
  };
};

export type AttachmentEditedTextFile = {
  attachment: {
    type: "edited_text_file";
    filename: string;
    snippet: string;
  };
};

export type AttachmentCompactFileReference = {
  attachment: {
    type: "compact_file_reference";
    filename: string;
    displayPath: string;
  };
};

export type AttachmentPlanFileReference = {
  attachment: {
    type: "plan_file_reference";
    planFilePath: string;
    planContent: string;
  };
};

export type AttachmentHookSuccess = {
  attachment: {
    type: "hook_success";
    hookName: string;
    hookEvent: string;
    toolUseID: string;
    command: string;
    stdout: string;
    stderr: string;
    exitCode: number;
    durationMs: number;
    content?: string;
  };
};

export type AttachmentHookNonBlockingError = {
  attachment: {
    type: "hook_non_blocking_error";
    hookName: string;
    hookEvent: string;
    toolUseID: string;
    command: string;
    stdout: string;
    stderr: string;
    exitCode: number;
    durationMs: number;
  };
};

export type AttachmentHookAdditionalContext = {
  attachment: {
    type: "hook_additional_context";
    content: string[];
    hookName: string;
    hookEvent: string;
    toolUseID: string;
  };
};

export type AttachmentDateChange = {
  attachment: {
    type: "date_change";
    newDate: string;
  };
};

export type AttachmentOpenedFileInIde = {
  attachment: {
    type: "opened_file_in_ide";
    filename: string;
  };
};

export type AttachmentSelectedLinesInIde = {
  attachment: {
    type: "selected_lines_in_ide";
    ideName: string;
    filename: string;
    displayPath: string;
    lineStart: number;
    lineEnd: number;
    content: string;
  };
};

export type AttachmentDiagnostics = {
  attachment: {
    type: "diagnostics";
    files: Array<{
      uri: string;
      diagnostics: Array<{
        message: string;
        severity: string;
        range: {
          start: { line: number; character: number };
          end: { line: number; character: number };
        };
        source: string;
        code: string;
      }>;
    }>;
    isNew: boolean;
  };
};

export type AttachmentGoalStatus = {
  attachment: {
    type: "goal_status";
    met: boolean;
    sentinel: boolean;
    condition: string;
  };
};

// token 预算提醒（CLI 内部转 isMeta user 消息注入模型；text 为
// "<total_tokens>N tokens left</total_tokens>"，海量出现且 UI 零价值 → 客户端静默过滤）
export type AttachmentTotalTokensReminder = {
  attachment: {
    type: "total_tokens_reminder";
    text: string;
  };
};

// 远程会话变更（CLI 2.1.299+）：commit/PR attribution 注入。url/commit/pr 均可空，
// rendered 为注入模型的 system-reminder 块（UI 以可读卡片消费）。
export type AttachmentRemoteSessionChange = {
  attachment: {
    type: "remote_session_change";
    url: string | null;
    commit: string | null;
    pr: string | null;
    sendUserFileHint?: boolean;
  };
};

// 环境快照/变更（CLI 2.1.299+）：会话启动快照 + cwd 变化增量（changes 可缺省）。
export type AttachmentEnvironment = {
  attachment: {
    type: "environment";
    snapshot: {
      workingDirectory: string;
      isWorktree: boolean;
      isGitRepo: boolean;
      additionalWorkingDirectories: string[];
      platform: string;
      shell: string;
      osVersion?: string;
    };
    changes?: Array<{ field: string; from: string }>;
  };
};

// 可用 agent 类型清单增量（CLI 2.1.299+）：addedTypes 为类型名，addedLines 为
// 「- name: 描述 (Tools)」渲染行（subagents 配置变更时注入）。
export type AttachmentAgentListingDelta = {
  attachment: {
    type: "agent_listing_delta";
    addedTypes: string[];
    addedLines: string[];
  };
};

// Read 截断提示（CLI 2.1.299+）：读取超 token cap 时的分页提示（banner 为完整
// 提示文本，含下一页 offset 指引）。
export type AttachmentReadTruncationNotice = {
  attachment: {
    type: "read_truncation_notice";
    banner: string;
    toolUseID?: string;
  };
};

// 模型身份注入：identity 三元组 + text（注入模型的完整说明文本）。
export type AttachmentModel = {
  attachment: {
    type: "model";
    identity: {
      modelId: string;
      marketingName: string;
      knowledgeCutoff?: string;
    };
    text: string;
  };
};

// 语言设定：单值（如 "Chinese"）。
export type AttachmentLanguage = {
  attachment: {
    type: "language";
    language: string;
  };
};

// 指令文件注入：CLAUDE.md 等 files（path + 来源类型 + content 全文）。
export type AttachmentInstructions = {
  attachment: {
    type: "instructions";
    files: Array<{ path: string; type?: string; content?: string }>;
  };
};

// 会话上下文注入：context 键值（实测 gitStatus；rendered 为注入全文）。
export type AttachmentSessionContext = {
  attachment: {
    type: "session_context";
    context: Record<string, string>;
  };
};

// 当天日期（会话启动/跨天注入）：单值 ISO 日期。与 date_change（变更事件）不同族。
export type AttachmentDate = {
  attachment: {
    type: "date";
    date: string;
  };
};

// 系统 prompt 快照：systemPrompt 为完整分段（数万字符，UI 只报段数不进 body）。
export type AttachmentPromptSnapshot = {
  attachment: {
    type: "prompt_snapshot";
    systemPrompt: string[];
  };
};

export type AttachmentContent =
  | AttachmentMcpInstructionsDelta["attachment"]
  | AttachmentSkillListing["attachment"]
  | AttachmentCommandPermissions["attachment"]
  | AttachmentInvokedSkills["attachment"]
  | AttachmentAutoMode["attachment"]
  | AttachmentAutoModeExit["attachment"]
  | AttachmentPlanMode["attachment"]
  | AttachmentPlanModeExit["attachment"]
  | AttachmentPlanModeReentry["attachment"]
  | AttachmentTaskReminder["attachment"]
  | AttachmentTaskStatus["attachment"]
  | AttachmentQueuedCommand["attachment"]
  | AttachmentFile["attachment"]
  | AttachmentEditedTextFile["attachment"]
  | AttachmentCompactFileReference["attachment"]
  | AttachmentPlanFileReference["attachment"]
  | AttachmentHookSuccess["attachment"]
  | AttachmentHookNonBlockingError["attachment"]
  | AttachmentHookAdditionalContext["attachment"]
  | AttachmentDateChange["attachment"]
  | AttachmentOpenedFileInIde["attachment"]
  | AttachmentSelectedLinesInIde["attachment"]
  | AttachmentDiagnostics["attachment"]
  | AttachmentGoalStatus["attachment"]
  | AttachmentTotalTokensReminder["attachment"]
  | AttachmentRemoteSessionChange["attachment"]
  | AttachmentEnvironment["attachment"]
  | AttachmentAgentListingDelta["attachment"]
  | AttachmentReadTruncationNotice["attachment"]
  | AttachmentModel["attachment"]
  | AttachmentLanguage["attachment"]
  | AttachmentInstructions["attachment"]
  | AttachmentSessionContext["attachment"]
  | AttachmentDate["attachment"]
  | AttachmentPromptSnapshot["attachment"];

// 完整 attachment 消息（信封 + 子类型）
export type ClaudeAttachment = ClaudeAttachmentEnvelope & {
  attachment: AttachmentContent;
};

export type ClaudeLastPromptEntry = {
  type: "last-prompt";
  lastPrompt: string;
  leafUuid?: string;
  sessionId?: string;
};

export type ClaudePermissionModeEntry = {
  type: "permission-mode";
  permissionMode: ClaudePermissionMode;
  session_id?: string;
};

// CLI 内部会话状态锁存（atis 校验为单行可打印 ASCII）；无 uuid/timestamp，
// JSONL merge 策略 last-wins，CLI resume 时自消费——UI 零价值 → 客户端静默 skip
export type ClaudeAtisLatch = {
  type: "atis-latch";
  atis?: string;
  sessionId?: string;
};

export type ClaudeTrackedFileBackup = {
  backupFileName?: string;
  version?: number;
  backupTime?: string;
};

export type ClaudeFileHistorySnapshot = {
  type: "file-history-snapshot";
  messageId?: string;
  isSnapshotUpdate?: boolean;
  snapshot?: {
    messageId?: string;
    timestamp?: string;
    trackedFileBackups?: Record<string, ClaudeTrackedFileBackup>;
  };
};

export type ClaudeAiTitle = {
  type: "ai-title";
  aiTitle: string;
  sessionId?: string;
};

export type ClaudeAgentName = {
  type: "agent-name";
  agentName: string;
  sessionId?: string;
};

export type ClaudeQueueOperation = {
  type: "queue-operation";
  operation: "enqueue" | "dequeue" | "remove" | "popAll";
  timestamp?: string;
  sessionId?: string;
  content?: string;
};

/** 用户消息里的内联图片块（stream-json 输入官方格式；JSONL 以 base64 落盘 → 回放天然携带）。 */
export type ClaudeUserImageBlock = {
  type: "image";
  source: { type: "base64"; media_type: string; data: string };
};

export type ClaudeUserMessage = {
  type: "user";
  message: {
    role: "user";
    content:
      | string
      | Array<
          | { type: "text"; text: string }
          | ClaudeUserImageBlock
          | {
              type: "tool_result";
              tool_use_id: string;
              content: string | Array<{ type: "text"; text: string }>;
              is_error?: boolean;
            }
        >;
  };
  tool_use_result?: unknown;
  toolUseResult?: unknown;
  parent_tool_use_id?: string;
  isMeta?: boolean;
  sourceToolUseID?: string;
  isSynthetic?: boolean;
  // Set by our api service when it injects the client's user-message echo into
  // the live stream (the CLI never echoes user input on stdout). Marks "this is
  // a real user submission" so the client can open running on it without matching
  // CLI-internal user messages (isMeta/isSynthetic skill bodies, compact summaries).
  isUserInput?: boolean;
  // JSONL envelope fields (optional — may be absent from stdout stream)
  uuid?: string;
  parentUuid?: string;
  logicalParentUuid?: string;
  userType?: string;
  isApiErrorMessage?: boolean;
  isSidechain?: boolean;
  error?: string;
  timestamp?: string;
  sessionId?: string;
};

export type ClaudeTaskStarted = {
  type: "system";
  subtype: "task_started";
  task_id: string;
  agentType?: string;
  workflowName?: string;
  prompt?: string;
  subject?: string;
  session_id?: string;
};

export type ClaudeTaskUpdated = {
  type: "system";
  subtype: "task_updated";
  task_id: string;
  isBackgrounded?: boolean;
  error?: string;
  end_time?: number;
  total_paused_ms?: number;
  session_id?: string;
};

export type ClaudeTaskNotification = {
  type: "system";
  subtype: "task_notification";
  task_id: string;
  text?: string;
  summary?: string;
  outputFile?: string;
  skipTranscript?: boolean;
  session_id?: string;
};

export type ClaudeTaskProgress = {
  type: "system";
  subtype: "task_progress";
  task_id: string;
  tool_use_id?: string;
  description: string;
  subagent_type?: string;
  usage: {
    total_tokens: number;
    tool_uses: number;
    duration_ms: number;
  };
  last_tool_name?: string;
  summary?: string;
  uuid: string;
  session_id: string;
  workflow_progress?: Array<Record<string, unknown>>;
};

// Auto-mode classifier or permission system rejected a tool call. Realtime-only
// signal (NOT written to JSONL history). Mounted onto the matching tool-call
// part as permissionDenied { reasonType, reason } and rendered as a violet banner.
export type ClaudePermissionDenied = {
  type: "system";
  subtype: "permission_denied";
  tool_name?: string;
  tool_use_id?: string;
  decision_reason_type?: string;
  decision_reason?: string;
};

// Transient in-tool progress signals (CLI v2.1.268+). Realtime-only family
// (NOT written to JSONL history): tool_heartbeat (every 30s while a tool
// runs — heartbeat:true, synthetic tool_use_id `${parentToolUseId}-heartbeat-N`),
// bash/powershell_progress output lines, repl_tool_call, agent_api_retry.
// The REAL tool-call id lives in parent_tool_use_id (tool_use_id is synthetic);
// heartbeat elapsed mounts onto that tool-call part. Non-heartbeat variants are
// currently skipped by the client.
export type ClaudeToolProgress = {
  type: "tool_progress";
  tool_use_id: string;
  tool_name: string;
  parent_tool_use_id: string | null;
  elapsed_time_seconds: number;
  task_id?: string;
  heartbeat?: boolean;
  repl_call?: { inner_tool_name: string; inner_tool_input?: Record<string, unknown> };
  session_id?: string;
  uuid?: string;
};

// A git mutation performed by the agent in-session (commit/push/merge/rebase).
// Realtime-only signal (NOT written to JSONL history). Drives a lightweight
// in-stream system row + invalidates the Git workspace queries. kind is an
// OPEN enum by design — the CLI schema notes "New kinds may be added", so the
// client must render unknown kinds from the raw value, never switch exhaustively.
export type ClaudeVcsStateChanged = {
  type: "system";
  subtype: "vcs_state_changed";
  kind: "commit" | "push" | "merge" | "rebase" | (string & {});
  branch?: string;
  cwd?: string;
  session_id?: string;
  uuid?: string;
};

// Command-queue lifecycle telemetry for the user prompt that carried
// command_uuid (our upstream user frame's uuid). Realtime-only (NOT written to
// JSONL history): queued → started → completed, or cancelled when the turn is
// interrupted/pre-empted. Pure status signal — the CLI itself files it with the
// non-content family (init/rate_limit_event/…); the client skips it (no
// fallback bubble). Optional wakeup_source/scheduled_for/ran_ahead appear on
// queue-scheduling variants.
export type ClaudeCommandLifecycle = {
  type: "command_lifecycle";
  command_uuid: string;
  state: "queued" | "started" | "completed" | "cancelled" | (string & {});
  session_id?: string;
  uuid?: string;
  wakeup_source?: string;
  scheduled_for?: number;
  ran_ahead?: boolean;
};

// CLI 2.1.325+ API 请求审计日志（JSONL-only：不进 stdout stream-json，probe 实测）。
// 每轮请求落一行 api-request 元数据（id/timestamp/params + base/keep/tail 增量编码，
// base 指向前一请求 id、keep = 与 base 共享的前缀消息数、tail = 新增消息的 blob
// hash 列表）；api-request-shape 按 shapeHash 去重存 {system, tools} 全量快照（shape
// 变化才记，单行可达 ~64KB）；api-request-blob 按内容 hash 去重存单条消息全文。
// 三者组合可精确重建每轮请求体，属 CLI 内部调试/审计面——非对话内容：api relay
// 回放路径整族过滤（session-relay parseJsonlLines），web 投影层 skip 为防御纵深。
export type ClaudeApiRequestAudit = {
  type: "api-request";
  sessionId?: string;
  id?: string;
  timestamp?: string;
  version?: string;
  querySource?: string;
  shapeHash?: string;
  params?: Record<string, unknown>;
  base?: string;
  keep?: number;
  tail?: string[];
};

export type ClaudeApiRequestShape = {
  type: "api-request-shape";
  sessionId?: string;
  shapeHash?: string;
  timestamp?: string;
  version?: string;
  shape?: Record<string, unknown>;
};

export type ClaudeApiRequestBlob = {
  type: "api-request-blob";
  sessionId?: string;
  hash?: string;
  message?: Record<string, unknown>;
};

// CLI 2.1.325+ 会话工具使用累计快照（JSONL-only 不进 stdout，遥测行）：tools =
// 本会话至今出现过的工具名集合（出现新工具种类时落一行，集合递增）。与
// atis-latch 同族——无 uuid/timestamp、无对话内容、UI 零价值；行极小（~100B），
// api 回放不过滤（保留 raw 面），web 投影层 skip 不落 fallback 气泡。
export type ClaudeToolsUsed = {
  type: "tools-used";
  tools: string[];
  sessionId?: string;
};

// Server-maintained prompt queue snapshot (queue-state serverization). The CLI
// emits queued/started lifecycle frames only at turn boundaries — during a
// running turn there is zero queue telemetry (probe-verified), so the api
// relay books prompts itself at the write gate and mirrors the state as a
// full-snapshot frame. Semantics: client replaces its local list wholesale.
// Broadcast-only (never buffered into liveLines, like tool_progress); on
// reconnect the seed snapshot is sent after live_end.
export type ClaudeQueuedCommand = {
  uuid: string;
  content: string;
};

export type ClaudeQueueState = {
  type: "queue_state";
  entries: ClaudeQueuedCommand[];
};

// 停止冻结队列快照（M2，用户拍板 T3 holdQueue 语义）：web Stop → 上行 queue_hold →
// api 把服务端排队快照整体挪入 held（清空 queuedCommands）并代发 CLI
// cancel_queued:true（自带 interrupt 语义，探针实证 idle 下也安全回 ack），本帧 =
// 冻结条目快照。broadcast-only，语义同 queue_state 家族：整体替换、不入 liveLines、
// 重连种子在 live_end 后；恢复/放弃后广播空 entries。本帧同时是「停止已生效」的
// 客户端回执（web 据此收口 running 指示，见 claude-adapter onCancel 注释）。
export type ClaudeQueueHeldState = {
  type: "queue_held";
  entries: ClaudeQueuedCommand[];
};

export type ClaudeResult = {
  type: "result";
  subtype: "success" | "error_max_turns" | "error" | "interrupted";
  session_id: string;
  num_turns: number;
  total_cost_usd?: number;
  duration_ms?: number;
  result?: string;
  is_error?: boolean;
  api_error_status?: number;
  // Authoritative "why the query loop terminated" (CLI v2.1.160 enum):
  // completed | aborted_streaming | aborted_tools | max_turns | model_error |
  // image_error | prompt_too_long | blocking_limit | rapid_refill_breaker |
  // stop_hook_prevented | hook_stopped | tool_deferred. Unset when the loop
  // was bypassed (local slash command) or interrupted externally.
  terminal_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
};

// Claude CLI --permission-prompt-tool stdio routes permission prompts
// (Bash, Write, AskUserQuestion, etc.) as control_request on stdout.
// The tool_name and input are nested under "request", not at top level.
//
// Actual format from Claude CLI v2.1.160+:
//   {"type":"control_request","request_id":"uuid",
//    "request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion",
//               "tool_use_id":"toolu_XXXX",
//               "display_name":"AskUserQuestion","input":{"questions":[...]}}}
//
// Answer with control_response on stdin:
//   {"type":"control_response","request_id":"uuid"}
//   {"type":"control_response","request_id":"uuid","answers":{"q":"a"}}
export type ClaudeControlRequest = {
  type: "control_request";
  request_id: string;
  request: {
    subtype: string;
    tool_name: string;
    tool_use_id: string;
    display_name: string;
    input: Record<string, unknown>;
  };
  /**
   * 实时段重启作废标记（客户端本地语义，CLI stdout 无此字段、不落 JSONL）。
   * 重连时 session_init.anchor = "history"（进程重启）→ 客户端把旧实时段全部
   * 未决 controlRequest 帧标 stale；投影层据此给 part 标 isInterrupted——
   * 请求已随进程死亡永无 result，保留「曾有一个未答请求」的痕迹。
   */
  stale?: boolean;
};

// The control_response format matches Claude SDK's CanUseToolControlResponse:
//
//   {"type":"control_response","response":{"subtype":"success","request_id":"uuid",
//     "response":{"behavior":"allow","updatedInput":{"answers":{...}}}}}
//
// Clang requires the nested "response" wrapper — the request_id is NOT at
// top level. See cli/src/claude/sdk/query.ts handleControlRequest() in hapi
// for the canonical implementation.
export type ClaudeControlResponse = {
  type: "control_response";
  response: {
    subtype: "success" | "error";
    request_id: string;
    response?: SDKPermissionResult;
    error?: string;
  };
};

export type SDKPermissionResult =
  | {
      behavior: "allow";
      updatedInput: Record<string, unknown>;
    }
  | {
      behavior: "deny";
      message: string;
    };

// ── Approval center（M5-b，服务端聚合；docs/design/redesign-v2.md §6.4）──────────

/** 审批中心快照里的一张审批卡。完整 input（args）只在服务端内存，不进序列化协议。 */
export type ApprovalSummary = {
  projectName: string;
  sessionId: string;
  /** 会话显示名（原型 11 acard 主标题）。 */
  sessionName: string;
  /** 运行时键（sessionName）。respond 不依赖它（走 projectName/sessionId），仅排障用。 */
  runtimeKey: string;
  controlRequestId: string;
  toolName: string;
  /** input 一行摘要（截断），对应原型 11 acard .cmd。 */
  inputSummary: string;
  createdAt: string;
  /** runtime 存活；false = 断线冻结（卡片置灰禁响应）。 */
  runtimeAlive: boolean;
  /** 审批来源 provider（托盘 icon 分流用）；缺省 claude（存量兼容）。admin 工具卡 = "mcp-admin"。 */
  provider?: ApprovalSource;
};

export type ApprovalsSnapshotResponse = {
  approvals: ApprovalSummary[];
};

export type ApprovalDecision = "allow" | "deny";

export type ApprovalRespondRequest = {
  projectName: string;
  sessionId: string;
  controlRequestId: string;
  decision: ApprovalDecision;
};

export type ApprovalRespondResponse =
  | { delivered: true }
  | { delivered: false; reason: "not_found" | "runtime_dead" };

/** approvals-stream WS（服务端→客户端）：任何变更推全量快照。 */
export type ApprovalsStreamServerMessage = {
  type: "approvals";
  approvals: ApprovalSummary[];
};

// ── 审批一键应答排除（§6.5 补强批，谓词单源：服务端审批中心 + 客户端会话内托盘共消费）──
// 这两类 control_request 一键 allow/deny 表达不了真实应答：ExitPlanMode 需带
// permission_updates 才切模式；AskUserQuestion 需回传 answers。回填原 input 的通用
// allow 对两者语义错误 → 全局审批中心（ApprovalCenter 登记入口）与会话内托盘
//（collectPendingApprovals）统一排除。会话内完整 UI（复杂审批卡）不受影响，两类
// 请求仍在会话页正常渲染与应答。
export const NON_ONE_CLICK_APPROVAL_TOOLS = ["ExitPlanMode", "AskUserQuestion"] as const;

export function isOneClickApprovable(toolName: string): boolean {
  return !(NON_ONE_CLICK_APPROVAL_TOOLS as readonly string[]).includes(toolName);
}

// ── control_request 待确认谓词（2026-11-03 收束：此前四处散写曾漂移）──
// 「control_request 已注入 tool-call 且未解决」的单一真相。消费点（各自叠加自己的
// 附加 gate，谓词本身不管 type/运行态——调用方守卫）：
// ① claude-adapter pendingInteraction（composer gate）
// ② claude-adapter collectPendingApprovals（托盘行数据；叠加 isOneClickApprovable）
// ③ tool-ui-registry needsPermission（assistant 气泡内工具卡金框；叠加 part 级
//    status.type === "running"——数据派生，与会话级 isRunning 是两个维度）
// ④ ClaudeSessionDetailRoute SystemChatBubble tool-card 金框。
// 幽灵防护（2026-11-03 二次根治）= 聊天流自洽：control_request 仅存 stdout 不落
// JSONL，户籍在实时段；重连时 session_init.anchor = "history"（进程重启）→ 客户端
// 把旧实时段全部未决请求帧标 stale → 投影层标 part.isInterrupted → 本谓词自动
// false——composer/托盘/金框全部消费点零 gate 自动解除（快照门禁方案已整体撤除）。
// 散写漂移史：registry 处漏 result 检查、composer 处漏「请求已死」判定——后者即
// 「请先确认上方操作但上方无卡」悬挂 bug 的根因（CLI 死亡后 result 永不到达；
// applyToolLifecycle 对 controlRequestId part 的 interrupt 豁免让它永不被标
// interrupted → 谓词恒真 → composer 永久 blocked）。
export function isUnresolvedControlRequest<
  T extends { controlRequestId?: string; result?: unknown; isInterrupted?: boolean },
>(part: T): part is T & { controlRequestId: string } {
  // 「已解决」的契约是 result 字段被回填过（字段缺席 = 未解决），不是值非空——
  // 用 truthy 会把空输出工具的 result（""/0）误当未解决而永久 pending。
  return !!part.controlRequestId && part.result === undefined && part.isInterrupted !== true;
}

export type SessionStreamClientMessage =
  | {
      type: "input";
      data: string;
    }
  | {
      type: "resize";
      cols: number;
      rows: number;
    }
  | {
      type: "ping";
    }
  | ClaudeStreamClientMessage;

export type ClaudePermissionMode =
  | "default"
  | "acceptEdits"
  | "bypassPermissions"
  | "plan"
  | "auto"
  | "dontAsk"
  | "manual";

// ── 权限模式档位归一（M4 admin 特权天花板，T3 #10）────────────────────────
// ClaudePermissionMode（7 值）与 CodexPermissionMode（4 值）词表不同名，跨 provider
// 的「child mode 不得宽于 parent」比较靠统一档位。归档依据：
//   0 观察（只读/计划，无写路径） < 1 问答（每步审批 / 未预批即拒） < 2 受限自动
//   （工作区写/跳过部分确认） < 3 全权（跳过全部审批）。
// manual（claude 逐问语义）= 问答档；dontAsk = 不弹问询、未预批动作直接 deny
//（deepwiki 核对 anthropics/claude-code，security-review P2-1）——比 default 更严
// 而非更宽，归问答档（标 2 会让 dontAsk origin 铸造 acceptEdits/auto 子会话 =
// 子比父真实能力宽）；readonly 与 plan 同属观察档。

/** provider mode → 统一档位（0-3）；未知值 undefined（调用方按「无天花板可比」处理）。 */
const PERMISSION_MODE_TIERS: Record<string, number> = {
  plan: 0,
  readonly: 0,
  default: 1,
  manual: 1,
  dontAsk: 1,
  acceptEdits: 2,
  auto: 2,
  bypassPermissions: 3,
  full: 3,
};

export function permissionModeTier(mode: string): number | undefined {
  return PERMISSION_MODE_TIERS[mode];
}

/** 特权天花板判定：target 档位高于 origin → "escalation"（admin session_create 拒绝）。
 *  origin 缺 mode（terminal 会话/旧 metadata）或任一值不在归一表 → "ok"（无天花板可比，
 *  不因归一表缺项阻塞正常创建流；target 白名单校验由调用方先做）。 */
export function resolvePermissionCeiling(
  origin: string | undefined,
  target: string,
): "ok" | "escalation" {
  const originTier = origin !== undefined ? PERMISSION_MODE_TIERS[origin] : undefined;
  const targetTier = PERMISSION_MODE_TIERS[target];
  if (originTier === undefined || targetTier === undefined) return "ok";
  return targetTier > originTier ? "escalation" : "ok";
}

// Client → server control actions (model switch, permission mode switch, interrupt).
// These become stdin control_request messages to the CLI; the CLI replies with
// control_response on stdout. request_id is used to match response to request.
export type ClaudeStreamControlRequest = {
  type: "control_request";
  request_id: string;
  request:
    | {
        subtype: "set_model";
        model: string;
      }
    | {
        subtype: "set_permission_mode";
        mode: ClaudePermissionMode;
      }
    | {
        subtype: "interrupt";
        /** 连带清空命令队列（M2 撤回单条/全部排队上行形态；探针实证 idle/running 均
         *  回 ack {still_queued, cancelled} 且无 result——armed 按此 flavor 区分）。 */
        cancel_queued?: boolean;
      };
};

/**
 * 上行 user 帧 uuid 的允许形态。它来自客户端（未信输入），既是 CLI 跨重启去重键，
 * 又会经 checkpoint 元数据流进 `--resume-session-at` 的 argv——只接受 UUID 字符集，
 * 非法一律丢弃（api 入口与 checkpoint 读回处共用同一判据）。
 */
export const MESSAGE_UUID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export type ClaudeStreamClientMessage =
  | {
      type: "user";
      // 图片块 = ClaudeUserImageBlock（stream-json 输入官方格式；api 原样透传 stdin）。
      message: {
        role: "user";
        content: Array<{ type: "text"; text: string } | ClaudeUserImageBlock>;
      };
      // 客户端生成的锚 id。CLI stream-json 输入对自带 uuid 直接采用（print.ts
      // enqueue({uuid: message.uuid})，跨重启按它去重），于是同一个 id 同时是 JSONL
      // 消息 uuid、turn checkpoint 锚、UI 消息 id——实时流与历史回放自动对齐，
      // 全程不读 CLI 私有 JSONL。缺省 = CLI 自生成（旧行为，live echo 用 synthetic uuid）。
      uuid?: string;
    }
  | ClaudeControlResponse
  | ClaudeStreamControlRequest
  | {
      // Per-session runtime effort switch. Unlike set_model/set_permission_mode
      // (in-process control_request), effort has no CLI runtime switch on a
      // direct-pull host — the server persists it (setEffort), relaunches the
      // CLI with --resume + new CLAUDE_CODE_EFFORT_LEVEL, and closes the WS so
      // the client reconnects into the respawned stream. See
      // docs/research/claude-cli-runtime-config.md (effort Q3).
      type: "set_runtime_effort";
      effort: EffortLevel;
    }
  | {
      // 停止 = 冻结队列（M2）与恢复/放弃：纯 api 侧编排，不转发 CLI stdin。
      // hold: 排队快照挪入服务端 held + 代发 CLI cancel_queued:true（停止 turn +
      // 清 CLI 队列，条目保存在 api 可恢复）；resume: 清 held，客户端收到空
      // queue_held 后按序重发条目（新 uuid，沿用撤单条重发惯例）；discard: 清 held。
      // 编排见 claude-runtime.holdQueueAndStop / clearHeldQueue。
      type: "queue_hold" | "queue_resume" | "queue_discard";
    }
  | {
      // 应用层心跳(客户端发起,保活)。服务端 claude-stream message handler 早返回,
      // 不进业务处理。详见 web/src/lib/ws-heartbeat.ts。
      type: "ping";
    };

export type SessionStreamServerMessage =
  | {
      type: "output";
      data: string;
    }
  | {
      type: "status";
      status: AgentSessionStatus | TerminalSessionStatus | TransportStatus;
    }
  | {
      type: "ended";
    }
  | {
      type: "error";
      code: ApiErrorCode;
      message: string;
    }
  | ClaudeSystemInit
  | ClaudeSeedInit
  | ClaudeSkillCatalogChanged
  | ClaudeContextUsageChanged
  | ClaudeCompactBoundary
  | ClaudeStatusMessage
  | ClaudeSystemInformational
  | ClaudeApiRetry
  | ClaudeMode
  | ClaudeAttachment
  | ClaudeLastPromptEntry
  | ClaudePermissionModeEntry
  | ClaudeAtisLatch
  | ClaudeFileHistorySnapshot
  | ClaudeAiTitle
  | ClaudeAgentName
  | ClaudeQueueOperation
  | ClaudeThinkingTokens
  | ClaudeAssistantMessage
  | ClaudeUserMessage
  | ClaudeTaskStarted
  | ClaudeTaskUpdated
  | ClaudeTaskNotification
  | ClaudeTaskProgress
  | ClaudePermissionDenied
  | ClaudeToolProgress
  | ClaudeVcsStateChanged
  | ClaudeCommandLifecycle
  | ClaudeApiRequestAudit
  | ClaudeApiRequestShape
  | ClaudeApiRequestBlob
  | ClaudeToolsUsed
  | ClaudeQueueState
  | ClaudeQueueHeldState
  | ClaudeResult
  | ClaudeCostState
  | ClaudeControlRequest
  | ClaudeControlResponse
  | {
      type: "history_start";
      count: number;
    }
  | {
      type: "session_init";
      resume: boolean;
      /** 回放模式：delta = 服务端命中客户端 since 锚、只下发锚后行；full/缺省 = 全量（老服务端缺省）。 */
      replay?: "delta" | "full";
      /**
       * 锚落点（仅 delta 有意义）：命中哪个回放缓冲。live = 实时段连续（进程没死，
       * 纯网络重连/刷新——旧未决 controlRequest 保留）；history = 实时段重启（旧进程
       * 已死，旧 live 行凝固为 JSONL 历史——客户端作废旧实时段全部未决请求）。
       * control_request 仅存 stdout 不落 JSONL，它的「户籍」是实时段，进程重启后
       * 不可能在任何缓冲重现——这是客户端在聊天流内自洽判定幽灵的唯一依据。
       */
      anchor?: "live" | "history" | null;
    }
  | {
      type: "history_end";
    }
  | {
      type: "live_start";
      count: number;
    }
  | {
      type: "live_end";
    }
  | {
      // 心跳 ack：服务端收到 {type:"ping"} 回此帧，客户端据 lastPong 做 half-open
      // 检测（pong 超时即判定连接静默断开、主动重连）。详见 web/src/lib/ws-heartbeat.ts。
      type: "pong";
    };

export type HealthResponse = {
  ok: true;
  service: "api";
};

export type ApiErrorCode =
  | "INVALID_PASSWORD"
  | "UNAUTHENTICATED"
  | "CONFIG_REQUIRED"
  | "CONFIG_INVALID"
  | "RUNTIME_DIR_UNAVAILABLE"
  | "PROJECT_NAME_INVALID"
  | "PROJECT_NOT_FOUND"
  | "PROJECT_TARGET_INVALID"
  | "PROJECT_PATH_OUTSIDE_ROOT"
  | "PROJECT_CONFLICT"
  | "PROJECT_FILE_NOT_FOUND"
  | "PROJECT_FILE_NOT_DIRECTORY"
  | "PROJECT_FILE_NOT_FILE"
  | "PROJECT_FILE_TARGET_EXISTS"
  | "PROJECT_FILE_UPLOAD_FAILED"
  | "PROJECT_FILE_UPLOAD_TOO_LARGE"
  | "PROJECT_FILE_RENAME_FAILED"
  | "PROJECT_FILE_DELETE_FAILED"
  | "PROJECT_FILE_SAVE_FAILED"
  | "PROJECT_GIT_NOT_REPOSITORY"
  | "PROJECT_GIT_SCOPE_INVALID"
  | "PROJECT_GIT_FILE_NOT_CHANGED"
  | "PROJECT_GIT_UNAVAILABLE"
  | "PROJECT_GIT_MESSAGE_INVALID"
  | "PROJECT_GIT_NOTHING_TO_COMMIT"
  | "PROJECT_GIT_IDENTITY_MISSING"
  | "PROJECT_GIT_COMMIT_FAILED"
  | "PROJECT_GIT_DISCARD_FAILED"
  | "PROJECT_GIT_NO_UPSTREAM"
  | "PROJECT_GIT_PUSH_FAILED"
  | "PROJECT_FS_ERROR"
  | "PROJECT_PAGES_CONFIG_INVALID"
  | "PROJECT_PAGES_ROOT_CONFLICT"
  | "PROJECT_GEN_UI_INVALID"
  | "PROJECT_CANVAS_INVALID"
  | "PROJECT_CANVAS_REVISION_CONFLICT"
  | "PROJECT_DELETE_FAILED"
  | "PROJECT_CLONE_URL_INVALID"
  | "PROJECT_CLONE_FAILED"
  | "PROJECT_CLONE_BUSY"
  | "SESSION_NOT_FOUND"
  | "SESSION_RUNTIME_MISSING"
  | "SESSION_RUNTIME_ERROR"
  | "SESSION_PROVIDER_UNAVAILABLE"
  | "SESSION_TYPE_INVALID"
  | "SESSION_STATE_CONFLICT"
  | "SESSION_METADATA_ERROR"
  | "SESSION_HISTORY_ACTIVE"
  | "SESSION_HISTORY_INVALID_ID"
  | "SESSION_STREAM_MISMATCH"
  | "SESSION_TRUST_PERSIST_FAILED"
  | "SETTINGS_INVALID"
  | "DIAG_INVALID"
  | "DIAG_TOO_LARGE"
  | "DIAG_METHOD"
  | "PRESET_NOT_FOUND"
  | "PROVIDER_LABEL_CONFLICT"
  | "SKILL_MARKET_FETCH_FAILED"
  | "SKILL_INSTALL_FAILED"
  | "SKILL_UNINSTALL_FAILED"
  | "SKILL_PREVIEW_FAILED"
  | "SKILL_PREVIEW_UNSUPPORTED"
  | "SKILL_LIST_FAILED"
  | "SKILL_SOURCE_INVALID"
  | "SKILL_UPDATE_CHECK_FAILED"
  | "SKILL_UPDATE_FAILED"
  | "SKILL_DISABLE_FAILED"
  | "PI_PACKAGE_SOURCE_INVALID"
  | "PI_PACKAGE_LIST_FAILED"
  | "PI_PACKAGE_INSTALL_FAILED"
  | "PI_PACKAGE_REMOVE_FAILED"
  | "PI_PACKAGE_TOGGLE_INVALID"
  | "PI_PACKAGE_TOGGLE_FAILED"
  | "PI_PACKAGE_RESOURCE_NOT_FOUND"
  | "PI_PACKAGE_NOT_CONFIGURED"
  | "PI_PACKAGE_SETTINGS_WRITE_FAILED"
  | "PI_AGENT_READ_FAILED"
  | "PI_AGENT_INVALID"
  | "PI_AGENT_LOGIN_FAILED"
  | "PI_AGENT_LOGOUT_FAILED"
  | "PI_AGENT_CREDENTIAL_NOT_FOUND"
  | "PI_AGENT_DEFAULT_MODEL_FAILED"
  | "PI_AGENT_WRITE_FAILED"
  | "PI_AGENT_MODELS_INVALID"
  | "PI_AGENT_MODELS_TOO_LARGE"
  | "MCP_HUB_START_FAILED"
  | "MCP_INJECT_UNSUPPORTED"
  | "MCP_CONFIG_INVALID"
  | "MCP_LIST_FAILED"
  | "MCP_ADD_FAILED"
  | "MCP_REMOVE_FAILED"
  | "MCP_UPDATE_FAILED"
  | "MCP_DISABLE_FAILED"
  | "MCP_ENABLE_FAILED"
  | "MCP_MARKET_INVALID"
  | "MCP_MARKET_NOT_FOUND"
  | "MCP_MARKET_FETCH_FAILED"
  | "WIKI_SLUG_INVALID"
  | "CHECKPOINT_NOT_FOUND"
  | "CHECKPOINT_NOT_GIT"
  | "CHECKPOINT_BUSY"
  | "CHECKPOINT_CONFLICT"
  | "CHECKPOINT_CAPTURE_TIMEOUT"
  | "CHECKPOINT_RESTORE_FAILED"
  | "CONVERSATION_ROLLBACK_UNAVAILABLE"
  | "SESSION_NOT_CONFIGURED";

export type ApiErrorResponse = {
  error: {
    code: ApiErrorCode;
    message: string;
  };
};

export type LoginRequest = {
  password?: string;
};

export type LoginResponse = {
  ok: true;
  token: string;
  expiresAt: string;
};

export type AuthMeResponse = {
  authenticated: true;
};

export type LogoutResponse = {
  ok: true;
};
