/**
 * project clone（新建项目第三形态：GitHub 公开仓库链接 → git clone 到 PROJECTS_ROOT 一级目录
 * → 纳管为项目）。2026-12-01 新功能，方案 = .claude/plans/frolicking-kindling-shamir.md。
 *
 * 三层结构（全部单文件）：
 *   1. URL 归一化纯函数（normalizeGithubCloneUrl / resolveCloneTargetName）——入口层白名单，
 *      八条规则见函数注释；
 *   2. CloneTaskRegistry（镜像 skill-tasks.ts 的 SkillTaskRegistry，dedup key = 目标项目名，
 *      比 skill 版多 update() 粗粒度 stage 广播）；
 *   3. ProjectCloneService（startClone 入口编排 + cloneInto 执行核心）与两个路由 handler。
 *
 * 安全边界（实现完成过 security-reviewer 的关注点）：
 *   - argv 数组直传（runCliTool，无 shell），`git clone --` 分隔双保险；
 *   - URL host 精确白名单 github.com（SSRF 面钉死）；owner/repo 段字符集 `[\w.-]` 且拒
 *     `..`/点开头（远端派生名不产生 readdir 过滤的隐藏影子目录——严于 validateProjectName，
 *     信任级差异：既有 createProject 的名字来自已认证用户的显式输入，clone 默认名来自远端）；
 *   - URL userinfo 入口拒绝 → 凭据不进 argv/stderr/日志；GIT_TERMINAL_PROMPT=0 + stdin ignore
 *     → 需凭据（私有仓库）时立即失败并回可读文案，不挂满超时；
 *   - 失败清理只删「本次 git 创建」的目录：already-exists 类失败绝不删（那是并发他者的目录）；
 *     rm 前 realpath(PROJECTS_ROOT) + 一级直接子目录复核。
 */

import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { lstat, rm, stat } from "node:fs/promises";
import type {
  ApiErrorCode,
  CloneProjectRequest,
  CloneProjectResponse,
  Project,
  ProjectCloneStage,
  ProjectCloneTaskFrame,
} from "@agents-remote/shared";
import { validateProjectName, resolveProjectsRoot } from "./project-paths";
import { ProjectService } from "./projects";
import { runCliTool } from "./cli-process";
import { jsonError } from "./http-auth";

// ── 1. URL 归一化纯函数 ──────────────────────────────────────────────

export type ProjectCloneErrorCode = Extract<
  ApiErrorCode,
  "PROJECT_CLONE_URL_INVALID" | "PROJECT_NAME_INVALID" | "PROJECT_CONFLICT" | "PROJECT_CLONE_FAILED"
>;

export class ProjectCloneError extends Error {
  constructor(
    readonly code: ProjectCloneErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProjectCloneError";
  }
}

/** 已通过白名单归一化的 GitHub clone URL（branded：执行层只收此类型；file:// 测试用 cast 绕过）。 */
export type NormalizedGithubUrl = string & { readonly __brand: "NormalizedGithubUrl" };

export type NormalizedCloneInput = {
  url: NormalizedGithubUrl;
  repoName: string;
};

/** owner/repo 段字符集白名单（同 skill-validate SOURCE_RE 的段规则：拒 `..` 与非法字符）。 */
const URL_SEGMENT_RE = /^[\w.-]+$/;

/**
 * GitHub 公开仓库 URL 归一化。失败抛 ProjectCloneError("PROJECT_CLONE_URL_INVALID")。
 * 八条规则：
 *   1. trim 后空串/含 \0 拒；
 *   2. 无 scheme 且以 (www.)?github.com/ 开头 → 补 https://（地址栏粘贴常态）；
 *   3. new URL() 解析失败拒；protocol 仅接受 https:（http: 归一为 https，github 本就 30x）；
 *   4. host 精确 github.com / www.github.com（大小写不敏感）；gist/codeload 等其余 host 拒；
 *   5. 拒 SSH 形态（git@ / ssh://）与 URL userinfo——凭据不进 argv/stderr/日志；
 *   6. raw pathname（不做 decodeURIComponent——percent 编码字符不在段白名单内天然被拒，
 *      杜绝 %2E%2E 绕过）切段滤空后必须恰好 2 段 owner/repo（/tree/main 等 4 段拒）；
 *   7. 每段 /^[\w.-]+$/ 且非 ./.. 且不以 . 开头；repo 段剥结尾 .git 后非空；
 *   8. 输出归一 https://github.com/{owner}/{repo}.git + repoName。
 */
export function normalizeGithubCloneUrl(input: string): NormalizedCloneInput {
  const raw = input.trim();
  if (raw.length === 0 || raw.includes("\0")) {
    throw new ProjectCloneError("PROJECT_CLONE_URL_INVALID", "GitHub repository URL is required.");
  }
  if (/^(git@|ssh:\/\/)/i.test(raw)) {
    throw new ProjectCloneError(
      "PROJECT_CLONE_URL_INVALID",
      "SSH clone URLs are not supported. Use the HTTPS URL (https://github.com/owner/repo).",
    );
  }
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) && /^(www\.)?github\.com\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ProjectCloneError("PROJECT_CLONE_URL_INVALID", "Not a valid URL.");
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    throw new ProjectCloneError(
      "PROJECT_CLONE_URL_INVALID",
      "Only http(s) GitHub URLs are supported.",
    );
  }
  if (parsed.username || parsed.password) {
    throw new ProjectCloneError(
      "PROJECT_CLONE_URL_INVALID",
      "URLs with embedded credentials are not supported.",
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") {
    throw new ProjectCloneError(
      "PROJECT_CLONE_URL_INVALID",
      "Only github.com repositories are supported.",
    );
  }
  // raw pathname（不 decode）：percent 编码不在白名单 → 拒
  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 2) {
    throw new ProjectCloneError(
      "PROJECT_CLONE_URL_INVALID",
      "URL must point at github.com/<owner>/<repo>.",
    );
  }
  const [owner, repoRaw] = segments;
  for (const segment of [owner, repoRaw]) {
    if (
      !URL_SEGMENT_RE.test(segment) ||
      segment === "." ||
      segment === ".." ||
      segment.startsWith(".")
    ) {
      throw new ProjectCloneError(
        "PROJECT_CLONE_URL_INVALID",
        `Invalid repository path segment: ${segment}`,
      );
    }
  }
  const repo = repoRaw.endsWith(".git") ? repoRaw.slice(0, -".git".length) : repoRaw;
  if (repo.length === 0) {
    throw new ProjectCloneError("PROJECT_CLONE_URL_INVALID", "Repository name is empty.");
  }
  return {
    url: `https://github.com/${owner}/${repo}.git` as NormalizedGithubUrl,
    repoName: repo,
  };
}

/**
 * 目标项目名解析：缺省取 repoName（服务端权威，客户端预填只是展示层）；显式名过
 * validateProjectName + 点开头拒绝（与远端派生名同规）。
 */
export function resolveCloneTargetName(name: string | undefined, repoName: string): string {
  const explicit = name?.trim();
  if (!explicit) return repoName;
  if (explicit.startsWith(".")) {
    throw new ProjectCloneError("PROJECT_NAME_INVALID", "Project name must not start with a dot");
  }
  try {
    return validateProjectName(explicit);
  } catch {
    throw new ProjectCloneError(
      "PROJECT_NAME_INVALID",
      "Project name must be a first-level directory name",
    );
  }
}

// ── 2. CloneTaskRegistry（镜像 skill-tasks.ts SkillTaskRegistry）─────────────

const TERMINATED_TTL_MS = 60_000; // 终态任务保留 60s 供 late-join，之后 evict 防泄漏
const SSE_HEARTBEAT_INTERVAL_MS = 15_000; // SSE comment 心跳，防隧道/反代空闲断连

type CloneTaskStatus = "running" | "done" | "failed";
type Subscriber = (frame: ProjectCloneTaskFrame) => void;

interface CloneTask {
  taskId: string;
  url: string;
  name: string;
  status: CloneTaskStatus;
  stage?: ProjectCloneStage;
  result?: { project?: Project };
  error?: { code: string; message: string };
  subscribers: Set<Subscriber>;
  evictTimer?: ReturnType<typeof setTimeout>;
}

function toFrame(task: CloneTask): ProjectCloneTaskFrame {
  return {
    taskId: task.taskId,
    status: task.status,
    stage: task.stage,
    url: task.url,
    name: task.name,
    project: task.result?.project,
    error: task.error,
  };
}

function safeCall(sub: Subscriber, frame: ProjectCloneTaskFrame): void {
  try {
    sub(frame);
  } catch {
    // 单订阅者异常隔离，不影响其他订阅者 / registry
  }
}

/**
 * clone 异步任务 registry。与 skill 版两点差异（不泛化复用的理由：去重策略与帧载荷不同，
 * 泛型化成本 ≈ 复制成本却引入两域耦合；rule of three——第三个长任务域出现时再抽共享 helper）：
 *   - dedup key = 目标项目名（per-name 串行）：join 双维度判定——同名 running 中 → url 一致
 *     = 防双击（复用 taskId）；url 不一致 = 冲突信号（路由层 409，绝不把 A 的任务给 B，
 *     否则 done 帧的 project 与 B 的意图错位）；
 *   - update(taskId, {stage})：粗粒度阶段广播（skill 版无）。
 * 进程内单例——API 重启丢内存任务，前端重连收到 PROJECT_CLONE_TASK_NOT_FOUND failed 帧干净 reject。
 */
export class CloneTaskRegistry {
  private tasks = new Map<string, CloneTask>();
  /** 目标名 → {taskId, url}（仅 running）。终态后摘除 → 新请求重新起 task。 */
  private runningByTarget = new Map<string, { taskId: string; url: string }>();

  /** 创建或加入同名 running task。urlMatches=false 表示同名但异源（调用方应 409）。 */
  startOrJoin(
    url: string,
    name: string,
  ): {
    taskId: string;
    status: "running";
    joined: boolean;
    urlMatches: boolean;
  } {
    const existing = this.runningByTarget.get(name);
    if (existing) {
      const task = this.tasks.get(existing.taskId);
      if (task?.status === "running") {
        return {
          taskId: existing.taskId,
          status: "running",
          joined: true,
          urlMatches: existing.url === url,
        };
      }
    }
    const taskId = randomUUID();
    this.tasks.set(taskId, {
      taskId,
      url,
      name,
      status: "running",
      subscribers: new Set(),
    });
    this.runningByTarget.set(name, { taskId, url });
    return { taskId, status: "running" as const, joined: false, urlMatches: true };
  }

  /** 粗粒度阶段变更 + 广播当前帧（仅 running 任务）。 */
  update(taskId: string, patch: { stage?: ProjectCloneStage }): void {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== "running") return;
    if (patch.stage !== undefined) task.stage = patch.stage;
    for (const sub of task.subscribers) safeCall(sub, toFrame(task));
  }

  /**
   * 摘除 running 任务（启动前检查失败的回滚：清 tasks + runningByTarget）。仅对 running
   * 任务生效——终态任务由 finish 管理，不得动。
   */
  discard(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== "running") return;
    this.tasks.delete(taskId);
    for (const [key, entry] of this.runningByTarget) {
      if (entry.taskId === taskId) {
        this.runningByTarget.delete(key);
        break;
      }
    }
  }

  /** 订阅：立即回调当前态帧；running 任务后续收 live 帧。终态/未知 task 只回调一次。 */
  subscribe(taskId: string, onFrame: Subscriber): () => void {
    const task = this.tasks.get(taskId);
    if (!task) return () => {};
    safeCall(onFrame, toFrame(task));
    if (task.status !== "running") return () => {};
    task.subscribers.add(onFrame);
    return () => {
      task.subscribers.delete(onFrame);
    };
  }

  /** 终态：广播 + 清 subscribers + 摘 runningByTarget + TTL evict。幂等。 */
  finish(
    taskId: string,
    outcome:
      | { status: "done"; project: Project }
      | { status: "failed"; code: string; message: string },
  ): void {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== "running") return;
    task.status = outcome.status;
    if (outcome.status === "done") {
      task.result = { project: outcome.project };
    } else {
      task.error = { code: outcome.code, message: outcome.message };
    }
    for (const [key, entry] of this.runningByTarget) {
      if (entry.taskId === taskId) {
        this.runningByTarget.delete(key);
        break;
      }
    }
    const frame = toFrame(task);
    for (const sub of task.subscribers) safeCall(sub, frame);
    task.subscribers.clear();
    task.evictTimer = setTimeout(() => {
      this.tasks.delete(taskId);
    }, TERMINATED_TTL_MS);
  }

  get(taskId: string): CloneTask | undefined {
    return this.tasks.get(taskId);
  }

  /** 测试隔离。 */
  clear(): void {
    for (const task of this.tasks.values()) {
      if (task.evictTimer) clearTimeout(task.evictTimer);
    }
    this.tasks.clear();
    this.runningByTarget.clear();
  }
}

export const projectCloneTaskRegistry = new CloneTaskRegistry();

// ── 3. ProjectCloneService ───────────────────────────────────────────

export const CLONE_TIMEOUT_MS = 300_000; // 对齐 skill install 的 5min（大仓库完整 clone）
// 全局并发上限：clone 是重 IO（完整历史下载），registry 只按目标名去重——不同 name 可各自
// 后台 spawn，持 token 者循环提交（或自己双开多个大仓库）即可打满 CPU/带宽/磁盘。超额 429。
export const MAX_CONCURRENT_CLONES = 2;

export type CloneExecutor = (args: {
  url: string;
  name: string;
  root: string;
}) => Promise<{ exitCode: number; stderr: string }>;

/**
 * 产物校验：exitCode 0 但 `.git` 缺失 = 运行时 spawn 假成功（bun #46142 族：高负载下
 * 子进程 pipe race 可返回 exit 0 + 空输出而命令未真正执行）→ 转失败结果，走 cloneInto
 * 的既有分类清理，绝不把空目录纳管为项目。
 */
export async function cloneResultWithArtifactCheck(
  result: { exitCode: number; stderr: string },
  repoDir: string,
): Promise<{ exitCode: number; stderr: string }> {
  if (result.exitCode !== 0) return result;
  try {
    if ((await stat(repoDir)).isDirectory()) return result;
  } catch {
    // ENOENT 等 → 落到假成功分支
  }
  return {
    exitCode: 1,
    stderr: `git clone reported success but "${repoDir}" is missing (suspected runtime spawn race).`,
  };
}

/**
 * 默认执行器：git clone（完整 clone，保留 origin 与历史）。runCliTool 进程组模式——超时杀
 * 整组（SIGTERM→5s→SIGKILL），git/askpass 类孙进程无孤儿。GIT_TERMINAL_PROMPT=0 + stdin
 * ignore：私有仓库立即失败而非挂满超时。LC_ALL=C 钉死 stderr 为英文——already-exists
 * 失败分类依赖该文案，git gettext 本地化部署上不钉会被误分为普通失败（进而误删目录）。
 */
export const gitCloneExecutor: CloneExecutor = async ({ url, name, root }) => {
  const result = await runCliTool(["git", "clone", "--", url, name], {
    cwd: root,
    timeoutMs: CLONE_TIMEOUT_MS,
    killProcessGroup: true,
    env: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    makeError: (message) => new ProjectCloneError("PROJECT_CLONE_FAILED", message),
  });
  return cloneResultWithArtifactCheck(result, join(root, name, ".git"));
};

/** git 失败分类：目标非空目录（并发他者/用户已有）→ PROJECT_CONFLICT（绝不删目录）；其余取首个 fatal 行。 */
function classifyCloneFailure(name: string, stderr: string): ProjectCloneError {
  if (stderr.includes("already exists and is not an empty directory")) {
    return new ProjectCloneError("PROJECT_CONFLICT", `Project directory "${name}" already exists.`);
  }
  return new ProjectCloneError("PROJECT_CLONE_FAILED", firstFatalLine(stderr));
}

/** stderr 摘要：首个 fatal/error 行，否则最后一个非空行；单行化、截 300 chars。 */
function firstFatalLine(stderr: string): string {
  const lines = stderr.split(/\r?\n|\r/);
  const fatal = lines.find((line) => /^(fatal|error):/i.test(line.trim()));
  const line = fatal ?? [...lines].reverse().find((line) => line.trim().length > 0);
  return (line?.trim() ?? "git clone failed").slice(0, 300);
}

export type ProjectCloneDeps = {
  projectsRoot: string;
  projectService: ProjectService;
  /** 测试注入 seam（缺省 gitCloneExecutor）；真 git 测试用 file:// 远端直调 cloneInto。 */
  exec?: CloneExecutor;
};

export class ProjectCloneService {
  private readonly exec: CloneExecutor;
  /** 在跑的后台 clone 数（进程内；仅限制新启动，join 既有任务不受限）。 */
  private activeClones = 0;

  constructor(private readonly deps: ProjectCloneDeps) {
    this.exec = deps.exec ?? gitCloneExecutor;
  }

  /**
   * POST /api/projects/clone 全编排：同步校验（URL/name/磁盘冲突/registry 冲突，任一失败
   * 立即非 202 返回，不进后台）→ startOrJoin → !joined 则后台 fire-and-forget → 202。
   * 错误以 Response 返回，不 throw。
   */
  async startClone(request: CloneProjectRequest): Promise<Response> {
    let url: string;
    let name: string;
    try {
      const normalized = normalizeGithubCloneUrl(request.url ?? "");
      name = resolveCloneTargetName(request.name, normalized.repoName);
      url = normalized.url;
    } catch (error) {
      if (error instanceof ProjectCloneError) {
        return jsonError(error.code, error.message, 400);
      }
      throw error;
    }
    const conflict = await this.checkTargetConflict(name);
    if (conflict) return conflict;
    const { taskId, joined, urlMatches } = projectCloneTaskRegistry.startOrJoin(url, name);
    if (joined && !urlMatches) {
      return jsonError(
        "PROJECT_CONFLICT",
        `A clone into "${name}" (from a different repository) is already in progress.`,
        409,
      );
    }
    if (!joined) {
      if (this.activeClones >= MAX_CONCURRENT_CLONES) {
        // startOrJoin 已登记任务 → 必须回滚，否则留下永 running 的孤儿（后续同名请求会
        // join 它而永不启动 runner）。
        projectCloneTaskRegistry.discard(taskId);
        return jsonError(
          "PROJECT_CLONE_BUSY",
          "Too many clones are already in progress. Try again shortly.",
          429,
        );
      }
      this.activeClones += 1;
      void this.runCloneTask(taskId, url, name).finally(() => {
        this.activeClones -= 1;
      });
    }
    return Response.json({ taskId, status: "running" } satisfies CloneProjectResponse, {
      status: 202,
    });
  }

  /** 磁盘预检：目标目录已存在 → 409 Response（startClone 用）；cloneInto 需 throw 版，见下。 */
  private async checkTargetConflict(name: string): Promise<Response | null> {
    try {
      await stat(join(this.deps.projectsRoot, name));
      return jsonError("PROJECT_CONFLICT", `Project directory "${name}" already exists.`, 409);
    } catch {
      return null;
    }
  }

  /**
   * 执行核心（public 供真 git 测试直调 file:// 远端；URL 白名单属入口层职责，此处不做）：
   * 目标不存在预检（TOCTOU 由 git 自身拒绝非空目录兜底）→ exec → 失败分类 + 清理 →
   * createProject 纳管（EEXIST 容忍 = 采用语义）。onStage 可选回调供任务体推粗粒度进度。
   */
  async cloneInto(
    name: string,
    url: string,
    onStage?: (stage: ProjectCloneStage) => void,
  ): Promise<Project> {
    try {
      await stat(join(this.deps.projectsRoot, name));
      throw new ProjectCloneError(
        "PROJECT_CONFLICT",
        `Project directory "${name}" already exists.`,
      );
    } catch (error) {
      if (error instanceof ProjectCloneError) throw error;
      // ENOENT = 未存在 → 继续
    }
    let result: { exitCode: number; stderr: string } | null = null;
    let failure: ProjectCloneError | null = null;
    try {
      result = await this.exec({ url, name, root: this.deps.projectsRoot });
    } catch (error) {
      failure =
        error instanceof ProjectCloneError
          ? error
          : new ProjectCloneError(
              "PROJECT_CLONE_FAILED",
              error instanceof Error ? error.message : String(error),
            );
    }
    if (!failure && result && result.exitCode !== 0) {
      failure = classifyCloneFailure(name, result.stderr);
    }
    if (failure) {
      // already-exists = 目录是并发他者的 → 绝不删；其余失败清掉本次半成品
      if (failure.code !== "PROJECT_CONFLICT") await this.cleanupPartialClone(name);
      throw failure;
    }
    onStage?.("registering");
    try {
      return await this.deps.projectService.createProject(name);
    } catch (error) {
      // 数据无损优先：repo 已 clone 成功，保留目录；用户可用「采用已有目录」tab 纳管。
      const message = error instanceof Error ? error.message : String(error);
      throw new ProjectCloneError(
        "PROJECT_CLONE_FAILED",
        `${message} (repository was cloned; adopt it via the "Adopt existing folder" tab.)`,
      );
    }
  }

  /** 后台任务体：update(cloning) → cloneInto → finish(done/failed)。 */
  private async runCloneTask(taskId: string, url: string, name: string): Promise<void> {
    projectCloneTaskRegistry.update(taskId, { stage: "cloning" });
    try {
      const project = await this.cloneInto(name, url, (stage) => {
        projectCloneTaskRegistry.update(taskId, { stage });
      });
      projectCloneTaskRegistry.finish(taskId, { status: "done", project });
    } catch (error) {
      projectCloneTaskRegistry.finish(taskId, {
        status: "failed",
        code: error instanceof ProjectCloneError ? error.code : "PROJECT_CLONE_FAILED",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * rm 本次 clone 创建的目录；realpath(PROJECTS_ROOT) + 一级直接子目录复核。rm 前 lstat
   * 拒 symlink（悬空 symlink 会让预检 ENOENT → git 失败落到本清理——那是用户自建的
   * 入口，不是本次 git 创建的产物，rm(force) 只会 unlink 掉它本身）。清理是 best-effort：
   * rm 失败（EACCES 等）不掩盖已分类的 clone 错误，半成品目录留给运维处理。
   */
  private async cleanupPartialClone(name: string): Promise<void> {
    const root = await resolveProjectsRoot(this.deps.projectsRoot);
    const target = join(root, name);
    if (relative(root, target) !== name) return; // 非一级直接子目录（防御性守卫，白名单下恒相等）
    try {
      if ((await lstat(target)).isSymbolicLink()) return;
    } catch {
      return; // 不存在，无需清理
    }
    try {
      await rm(target, { recursive: true, force: true });
    } catch {
      // best-effort：失败不抛，cloneInto 的错误已在路上
    }
  }
}

// ── 4. 路由 handler ──────────────────────────────────────────────────

const CLONE_ROUTE_RE = /^\/api\/projects\/clone\/?$/;
const CLONE_EVENTS_RE = /^\/api\/projects\/clone\/([^/]+)\/events$/;

// SSE handler 的 server 参数只需 timeout（禁用本连接 idle 超时）。Bun Server 满足此结构类型。
type SseServer = {
  timeout(request: Request, seconds: number): unknown;
};

/**
 * POST /api/projects/clone。无 service（未挂载）→ undefined 落回后续分发。
 * body 容错解析（非 JSON → {}）；url/name 类型不符 → 400。
 */
export async function handleProjectCloneRoutes(
  request: Request,
  url: URL,
  service?: ProjectCloneService,
): Promise<Response | undefined> {
  if (request.method !== "POST" || !CLONE_ROUTE_RE.test(url.pathname)) return undefined;
  if (!service) return undefined;
  const body = (await request.json().catch(() => ({}))) as {
    url?: unknown;
    name?: unknown;
  };
  if (typeof body.url !== "string") {
    return jsonError("PROJECT_CLONE_URL_INVALID", "GitHub repository URL is required.", 400);
  }
  if (body.name !== undefined && typeof body.name !== "string") {
    return jsonError("PROJECT_NAME_INVALID", "Project name must be a string.", 400);
  }
  return await service.startClone({ url: body.url, name: body.name });
}

/**
 * GET /api/projects/clone/:taskId/events —— clone 异步任务的 SSE 进度流。
 * 立即推当前态 → running 则订阅 + 心跳 → 终态推完关闭。taskId 未知（无效 / API 重启丢内存 /
 * TTL evict）→ failed 帧后关闭（不发 404：EventSource 会无限重连）。镜像 skill-tasks.ts
 * handleSkillTaskEvents（行为契约与注释细节见彼处）。
 */
export async function handleProjectCloneTaskEvents(
  request: Request,
  url: URL,
  server: SseServer,
): Promise<Response | undefined> {
  const match = CLONE_EVENTS_RE.exec(url.pathname);
  if (!match || request.method !== "GET") return undefined;
  // 畸形 percent 序列（如 /clone/%/events）decode 抛 URIError → 500；落回原段让 registry
  // 必然 miss，走既有 NOT_FOUND 帧。
  let taskId: string;
  try {
    taskId = decodeURIComponent(match[1]);
  } catch {
    taskId = match[1];
  }

  // Bun 默认 idleTimeout=10s 会杀 SSE 流（全局 255 保留给 MCP 同步 spawn）；本连接禁用。
  server.timeout(request, 0);

  const task = projectCloneTaskRegistry.get(taskId);
  const encoder = new TextEncoder();
  let cleanup: (() => void) | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueue = (text: string): void => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          /* 流已关 */
        }
      };

      if (!task) {
        enqueue(
          `data: ${JSON.stringify({
            taskId,
            status: "failed",
            error: {
              code: "PROJECT_CLONE_TASK_NOT_FOUND",
              message: "Clone task not found (expired or server restarted).",
            },
          } satisfies ProjectCloneTaskFrame)}\n\n`,
        );
        controller.close();
        return;
      }

      let heartbeat: ReturnType<typeof setInterval> | undefined;
      const unsubscribe = projectCloneTaskRegistry.subscribe(taskId, (frame) => {
        enqueue(`data: ${JSON.stringify(frame)}\n\n`);
        if (frame.status === "done" || frame.status === "failed") {
          if (heartbeat) clearInterval(heartbeat);
          // 不在此调 unsubscribe()：终态帧在 subscribe 内同步触发时 unsubscribe 尚未赋值（TDZ），
          // 且终态任务的 subscribe 返回 no-op、finish 已清 subscribers——镜像 skill-tasks 注释。
          try {
            controller.close();
          } catch {
            /* 已关 */
          }
        }
      });

      if (task.status === "running") {
        heartbeat = setInterval(() => enqueue(": heartbeat\n\n"), SSE_HEARTBEAT_INTERVAL_MS);
      }

      cleanup = () => {
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe();
      };
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
