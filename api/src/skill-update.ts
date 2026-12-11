import {
  isSkillTextPath,
  SKILL_AGENTS,
  type CheckSkillUpdatesResponse,
  type CheckSkillUpdatesStartResponse,
  type SkillAgent,
  type SkillFileEntry,
  type SkillFileResponse,
  type SkillPreviewResponse,
  type SkillUpdateStatus,
  type UpdateSkillRequest,
  type UpdateSkillResponse,
} from "@agents-remote/shared";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { jsonError } from "./http-auth.js";
import {
  disabledSkillsDir,
  finalizeSkillFiles,
  listInstalledSkills,
  matchProjectSkillPath,
  projectPathErrorStatus,
  readSkillLock,
  reloadAliveSessions,
  resolveProjectSkillCwd,
  resolveSkillsHome,
  sanitizeSkillFilePath,
  trimErr,
  type ProjectSkillCtx,
  type SkillMarketDeps,
} from "./skill-market.js";
import { ProjectPathError } from "./project-paths.js";
import { parseFrontmatter } from "./claude-slash-commands.js";
import {
  INSTALL_SKILL_TIMEOUT_MS,
  runSkillsCommand,
  sanitizeSkillId,
  sanitizeSkillName,
  sanitizeSource,
  SkillError,
  type SkillErrorCode,
} from "./skill-process.js";
import { skillTaskRegistry } from "./skill-tasks.js";

/**
 * skill 更新检测 + 执行（wrap `npx skills update` + 自读锁文件比对）。
 *
 * 检测 = 无副作用：读 `~/.agents/.skill-lock.json` 的 skills[name].skillFolderHash（skill 目录的
 * git tree SHA）+ sourceUrl/skillPath → 调 GitHub Trees API 取远端同目录 tree SHA 比对。相同 =
 * 无更新；不同 / 远端无此目录 = 有更新 / 不可比对（hasUpdate=false，安全降级）。
 * 手写 skill（无锁记录）/ local / 非 github 源 → manageable=false（不可一键更新）。
 *
 * 限速：GitHub API 未认证 60 req/h。按 repo 分组共享一次 tree 调用（同一 repo 多 skill 只调 2 次：
 * default_branch + recursive tree），repo 之间串行（天然限并发）。v1 用户手动触发，不自动批量。
 */

// 锁文件读取（readSkillLock/SkillLockEntry）已下沉 skill-market.ts（scanInstalledSkillsFromFs
// 同需读 source，下沉避依赖成环）；此处仅消费。
const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_TIMEOUT_MS = 20_000;
/** raw 正文直连（不经 API 限速 60 req/h；raw.githubusercontent.com 独立配额宽松）。 */
const GITHUB_RAW_BASE = "https://raw.githubusercontent.com";
/** 市场远端预览正文上限：SKILL.md 实测数 KB，超 512KB 视为异常拒绝（防超大下载灌内存）。 */
const MARKET_PREVIEW_MAX_BYTES = 512 * 1024;

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 流式读取响应体并强制字节上限：边读边累计，超限立即 cancel 连接（防 Content-Length 缺失
 * / 伪造时整体读入内存；字节数按 Uint8Array 真实长度，不用字符串 .length 的 UTF-16 码元数）。
 */
async function readBodyCapped(res: Response, maxBytes: number, label: string): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new SkillError("SKILL_PREVIEW_FAILED", `${label} too large (${declared} bytes)`);
  }
  if (!res.body) {
    const text = await res.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes > maxBytes) {
      throw new SkillError("SKILL_PREVIEW_FAILED", `${label} too large (${bytes} bytes)`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new SkillError("SKILL_PREVIEW_FAILED", `${label} too large (>${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "agents-remote",
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * 从 sourceUrl 提取 owner/repo：支持 `https://github.com/o/r.git`、`https://github.com/o/r`、
 * `git@github.com:o/r.git`。剥 `.git` 后缀（正则 `[\w.-]+` 会连 `.git` 一起吃，见实测）。
 */
function parseGithubRepo(sourceUrl: string): { owner: string; repo: string } | undefined {
  if (typeof sourceUrl !== "string") return undefined;
  let s = sourceUrl
    .trim()
    .replace(/^git@/, "")
    .replace(/^https?:\/\//, "")
    .replace(/^ssh:\/\//, "");
  s = s
    .replace(/^github\.com:/, "github.com/")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  if (!s.startsWith("github.com/")) return undefined;
  const [, owner, repo] = /^github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(s) ?? [];
  if (!owner || !repo) return undefined;
  return { owner, repo };
}

/** skillPath（`skills/x/SKILL.md`）→ 仓库内 skill 目录（`skills/x`）。无 SKILL.md 后缀时取 dirname。 */
function skillFolderFromPath(skillPath: string): string {
  if (typeof skillPath !== "string" || skillPath.length === 0) return "";
  const stripped = skillPath.replace(/\/SKILL\.md$/i, "");
  if (stripped !== skillPath) return stripped;
  const idx = skillPath.lastIndexOf("/");
  return idx > 0 ? skillPath.slice(0, idx) : "";
}

/**
 * GitHub Trees API：recursive 取默认分支全树。返回 `{ branch, dirs, files }`——`branch` 供 raw
 * 正文直连拼 URL（市场远端预览需要），`dirs` = path→tree SHA 映射（更新检测比对用），
 * `files` = blob 路径→字节数（市场预览定位 SKILL.md + 文件清单）。repo 或 tree 拉取失败 →
 * 抛 SkillError（调用方按 repo 降级，不拖垮整体检查）。
 */
async function fetchRepoTree(
  owner: string,
  repo: string,
): Promise<{ branch: string; dirs: Map<string, string>; files: Map<string, number> }> {
  const headers = githubHeaders();
  const base = `${GITHUB_API_BASE}/repos/${owner}/${repo}`;
  const repoRes = await fetch(base, { headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  if (!repoRes.ok) {
    throw new SkillError(
      "SKILL_UPDATE_CHECK_FAILED",
      `GitHub repo ${owner}/${repo} returned ${repoRes.status}`,
    );
  }
  const repoJson = (await repoRes.json()) as { default_branch?: string };
  const branch = repoJson.default_branch ?? "main";
  const treeRes = await fetch(`${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`, {
    headers,
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!treeRes.ok) {
    throw new SkillError(
      "SKILL_UPDATE_CHECK_FAILED",
      `GitHub tree ${owner}/${repo} returned ${treeRes.status}`,
    );
  }
  const treeJson = (await treeRes.json()) as {
    tree?: Array<{ path?: string; type?: string; sha?: string; size?: number }>;
  };
  const dirs = new Map<string, string>();
  const files = new Map<string, number>();
  for (const entry of treeJson.tree ?? []) {
    if (!entry.path) continue;
    if (entry.type === "tree" && entry.sha) dirs.set(entry.path, entry.sha);
    if (entry.type === "blob") files.set(entry.path, entry.size ?? 0);
  }
  return { branch, dirs, files };
}

/** 市场源的 GitHub 判定：GitHub owner 不允许 `.`，含点 = 市场域名（smithery.ai 等），无树可查。 */
function isGithubOwner(owner: string): boolean {
  return !owner.includes(".");
}

/** 市场树内 SKILL.md 定位（按优先级降级）：`<...>/<skillId>/` 最浅 → 仓库根 → 全仓唯一。 */
function locateMarketSkillMd(
  files: ReadonlyMap<string, number>,
  skillId: string,
): string | undefined {
  const skillMds = [...files.keys()].filter((p) => /(^|\/)skill\.md$/i.test(p));
  const idLower = skillId.toLowerCase();
  const byId = skillMds.filter((p) => {
    const lower = p.toLowerCase();
    return lower === `${idLower}/skill.md` || lower.endsWith(`/${idLower}/skill.md`);
  });
  if (byId.length) {
    // 同一 id 可能在仓库内多处存在（monorepo 的示例/测试副本），取层级最浅的规范位置。
    return byId.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0];
  }
  const root =
    skillMds.find((p) => p === "SKILL.md") ?? skillMds.find((p) => p.toLowerCase() === "skill.md");
  if (root) return root;
  if (skillMds.length === 1) return skillMds[0];
  return undefined;
}

/** 市场树 → 技能文件清单（相对 skillDir；根技能 skillDir="" 即整仓，靠 finalize 上限兜住）。 */
function marketSkillFiles(files: ReadonlyMap<string, number>, skillDir: string): SkillFileEntry[] {
  const prefix = skillDir ? `${skillDir}/` : "";
  const entries: SkillFileEntry[] = [];
  for (const [path, size] of files) {
    if (path.startsWith(prefix)) entries.push({ path: path.slice(prefix.length), size });
  }
  return finalizeSkillFiles(entries);
}

/**
 * 市场中「未安装」技能的只在云端存在的详情正文：skills.sh 无详情端点（实测 /api/skills/search
 * 只回 name/installs/source，详情 404/401），正文唯一可得来源 = 源仓库的 SKILL.md。链路：
 * `api.github.com/repos/{o}/{r}` 取 default_branch → recursive tree 定位 `<...>/<skillId>/SKILL.md`
 * → raw.githubusercontent.com 拉正文（不经 API 限速）。返回形状与已装预览一致
 *（{@link SkillPreviewResponse}），前端一份渲染。
 */
export async function previewMarketSkill(
  source: string,
  skillId: string,
): Promise<SkillPreviewResponse> {
  // 与 install 同口径 sanitize：source = owner/repo，skillId = token（拒 dot-segment / `/`），
  // sanitize 后拼接 raw URL，路径逃逸不可达。
  const safeSource = sanitizeSource(source);
  const safeSkillId = sanitizeSkillId(skillId);
  const [owner, repo] = safeSource.split("/");
  // 非 GitHub 源（owner 含点 = smithery.ai 等市场域名）无树可查：零网络直接降级。
  if (!isGithubOwner(owner)) {
    throw new SkillError("SKILL_PREVIEW_UNSUPPORTED", `Source ${safeSource} is not a GitHub repo`);
  }
  let tree: Awaited<ReturnType<typeof fetchRepoTree>>;
  try {
    tree = await fetchRepoTree(owner, repo);
  } catch (error) {
    // 预览是只读降级面：repo 不可达 / 私有 / 已删统一按「不支持在线预览」呈现，
    // 不把 update-check 的 SKILL_UPDATE_CHECK_FAILED 语义泄漏给前端。
    throw new SkillError("SKILL_PREVIEW_UNSUPPORTED", `Repo unavailable: ${errMsg(error)}`);
  }
  const { branch, files } = tree;
  // 定位 SKILL.md（market id 与目录名可能不一致、也可能 repo 根就是技能）：见 locateMarketSkillMd。
  const path = locateMarketSkillMd(files, safeSkillId);
  if (!path) {
    throw new SkillError(
      "SKILL_PREVIEW_UNSUPPORTED",
      `SKILL.md not found for ${safeSource}/${safeSkillId}`,
    );
  }
  const rawUrl = `${GITHUB_RAW_BASE}/${owner}/${repo}/${branch}/${path.split("/").map(encodeURIComponent).join("/")}`;
  let res: Response;
  try {
    res = await fetch(rawUrl, { signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  } catch (error) {
    throw new SkillError(
      "SKILL_MARKET_FETCH_FAILED",
      `Failed to reach GitHub raw: ${errMsg(error)}`,
    );
  }
  if (!res.ok) {
    throw new SkillError("SKILL_MARKET_FETCH_FAILED", `GitHub raw returned ${res.status}`);
  }
  const content = await readBodyCapped(res, MARKET_PREVIEW_MAX_BYTES, "SKILL.md");
  const fm = parseFrontmatter(content);
  // skillDir = 技能目录相对仓库根（清单即相对它）；文件预览端点必须拿同一前缀才能还原
  // 仓库真实路径（清单是剥前缀后的形状，raw URL 按仓库根拼）。
  const skillDir = skillFolderFromPath(path);
  return {
    name: fm.name || safeSkillId,
    description: fm.description || undefined,
    content,
    source: safeSource,
    files: marketSkillFiles(files, skillDir),
    skillDir: skillDir || undefined,
  };
}

/**
 * 市场技能单文件正文（文件清单点开内联预览）。raw 用 `HEAD` ref 直连默认分支——
 * 0 次 GitHub API 调用（不吃 60/h 限流），路径来自预览返回的清单（默认分支上的真实 blobs）。
 * `dir` = 预览返回的 skillDir（技能目录相对仓库根）：清单相对技能目录，raw 按仓库根拼，
 * 缺前缀会指向仓库根同名路径（错文件/404）。
 */
export async function previewMarketSkillFile(
  source: string,
  filePath: string,
  dir = "",
): Promise<SkillFileResponse> {
  const safeSource = sanitizeSource(source);
  const safeDir = dir ? sanitizeSkillFilePath(dir) : "";
  const safePath = sanitizeSkillFilePath(filePath);
  const [owner, repo] = safeSource.split("/");
  if (!isGithubOwner(owner)) {
    throw new SkillError("SKILL_PREVIEW_UNSUPPORTED", `Source ${safeSource} is not a GitHub repo`);
  }
  if (!isSkillTextPath(safePath)) {
    throw new SkillError("SKILL_PREVIEW_FAILED", `Not a previewable text file: ${safePath}`);
  }
  const repoPath = safeDir ? `${safeDir}/${safePath}` : safePath;
  const rawUrl = `${GITHUB_RAW_BASE}/${owner}/${repo}/HEAD/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
  let res: Response;
  try {
    res = await fetch(rawUrl, { signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  } catch (error) {
    throw new SkillError(
      "SKILL_MARKET_FETCH_FAILED",
      `Failed to reach GitHub raw: ${errMsg(error)}`,
    );
  }
  if (!res.ok) {
    throw new SkillError("SKILL_MARKET_FETCH_FAILED", `GitHub raw returned ${res.status}`);
  }
  const content = await readBodyCapped(res, MARKET_PREVIEW_MAX_BYTES, "File");
  return { path: safePath, content };
}

type SkillCheckItem = {
  status: SkillUpdateStatus;
  folder: string;
  localHash: string;
};

type RepoGroup = { owner: string; repo: string; items: SkillCheckItem[] };

export async function checkSkillUpdates(
  agent: SkillAgent,
  deps?: SkillMarketDeps,
): Promise<CheckSkillUpdatesResponse> {
  const installed = await listInstalledSkills(agent, deps);
  const lock = await readSkillLock(deps?.skillsHome ?? homedir());
  const repoGroups = new Map<string, RepoGroup>();
  const updates: SkillUpdateStatus[] = [];

  for (const skill of installed.skills) {
    if (skill.disabled) continue; // 停用条目不进更新清单（防 update 复活的前置面）
    const entry = lock[skill.name];
    const status: SkillUpdateStatus = { name: skill.name, hasUpdate: false, manageable: false };
    if (!entry) {
      updates.push(status); // 无锁记录 = 手写/本地 skill，不可一键更新
      continue;
    }
    status.sourceType = entry.sourceType;
    status.sourceUrl = entry.sourceUrl;
    const gh = entry.sourceType === "github" ? parseGithubRepo(entry.sourceUrl ?? "") : undefined;
    const folder = skillFolderFromPath(entry.skillPath ?? "");
    if (gh && folder && entry.skillFolderHash) {
      status.manageable = true;
      const key = `${gh.owner}/${gh.repo}`;
      const group = repoGroups.get(key) ?? { owner: gh.owner, repo: gh.repo, items: [] };
      group.items.push({ status, folder, localHash: entry.skillFolderHash });
      repoGroups.set(key, group);
    }
    updates.push(status);
  }

  for (const group of repoGroups.values()) {
    let tree: Map<string, string> | undefined;
    try {
      tree = (await fetchRepoTree(group.owner, group.repo)).dirs;
    } catch (error) {
      // 单 repo 拉取失败 → 该 repo 下所有 skill 降级为「不可比对」（hasUpdate=false），不影响其它 repo。
      console.error(`[skill-update] ${group.owner}/${group.repo}: ${errMsg(error)}`);
    }
    for (const item of group.items) {
      const remoteSha = tree?.get(item.folder);
      item.status.hasUpdate = Boolean(remoteSha && remoteSha !== item.localHash);
    }
  }

  return { updates };
}

/**
 * 执行更新（后台任务体）：spawn `skills update`（重装 = git clone）→ reload 活跃 session。
 * 由 {@link startUpdateTask} 在后台 fire-and-forget 调用，抛错由 runUpdateTask 兜底转终态。
 * `killProcessGroup:true` 防超时/取消时 git/npm 孙进程孤儿（见 cli-process 进程组路径）。
 */
export async function executeUpdate(
  req: UpdateSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<string> {
  const name = sanitizeSkillName(req.name);
  const agent = req.agent;
  if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
    throw new SkillError("SKILL_SOURCE_INVALID", `Unsupported agent: ${agent}`);
  }
  // `skills update` 不支持 --agent（实测 Update Options 仅 -g/-p/-y；--agent 是 add 命令独有）。
  // 全局：`update <name> --global`（写 ~/.claude/skills）；项目：`update <name> -p` + cwd=projectRoot
  //（直接从源重新拉取同步，写 <cwd>/.claude/skills + 刷新 <cwd>/skills-lock.json）。项目 update 不做
  // 远程 hash 检测（区别于全局 checkSkillUpdates 的 GitHub Trees 比对），用户主动点「更新」直接拉取覆盖。
  const cwd = projectCtx ? await resolveProjectSkillCwd(projectCtx) : undefined;
  // 防复活守卫：停用条目 update = CLI 把 skill 重装回 skills/（重新注入）——直接拒绝。
  const home = resolveSkillsHome(deps);
  const disabledEntry = join(disabledSkillsDir(agent, home, cwd), name);
  const isDisabled = await stat(disabledEntry)
    .then(() => true)
    .catch(() => false);
  if (isDisabled) {
    throw new SkillError("SKILL_UPDATE_FAILED", `${name} is disabled; enable it before updating`);
  }
  const result = await runSkillsCommand(
    projectCtx ? ["update", name, "-p", "--yes"] : ["update", name, "--global", "--yes"],
    {
      timeoutMs: INSTALL_SKILL_TIMEOUT_MS,
      failureCode: "SKILL_UPDATE_FAILED",
      killProcessGroup: true,
      cwd,
    },
  );
  if (result.exitCode !== 0) {
    throw new SkillError("SKILL_UPDATE_FAILED", `skills update failed: ${trimErr(result)}`);
  }
  await reloadAliveSessions(deps); // 更新 = 重装，需触发现有 catalog 刷新闭环
  return name;
}

/**
 * 启动 update 异步任务：同步校验（无效输入立即 400，不进后台）→ registry 去重起 task →
 * !joined 时后台 fire-and-forget 执行 → 立即返 202 {taskId,status:"running"}。
 * 同 dedupKey running 中 → 复用 taskId（joined），不重复 spawn。
 */
export async function startUpdateTask(
  req: UpdateSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<Response> {
  let name: string;
  let agent: SkillAgent;
  try {
    name = sanitizeSkillName(req.name);
    agent = req.agent;
    if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
      throw new SkillError("SKILL_SOURCE_INVALID", `Unsupported agent: ${agent}`);
    }
    // 项目 scope 同步校验项目存在性 + 越界（与 skill-market.ts startInstallTask 同口径，
    // 未知项目立即 404 而非 202 后台 failed）。
    if (projectCtx) await resolveProjectSkillCwd(projectCtx);
  } catch (error) {
    if (error instanceof SkillError) {
      return jsonError(error.code, error.message, skillUpdateErrorStatus(error.code));
    }
    if (error instanceof ProjectPathError) {
      return jsonError(error.code, error.message, projectPathErrorStatus(error));
    }
    throw error;
  }
  // 项目 dedupKey 加 project: 前缀，防跨项目同 name 碰撞。
  const dedupKey = projectCtx
    ? `update:project:${projectCtx.projectKey}:${agent}:${name}`
    : `update:${agent}:${name}`;
  const { taskId, joined } = skillTaskRegistry.startOrJoin("update", dedupKey, name);
  if (!joined) {
    void runUpdateTask(taskId, req, deps, projectCtx);
  }
  return Response.json({ taskId, status: "running" } satisfies UpdateSkillResponse, {
    status: 202,
  });
}

/** 后台执行体：executeUpdate → finish(done,{name})；catch → finish(failed)。 */
async function runUpdateTask(
  taskId: string,
  req: UpdateSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<void> {
  try {
    const name = await executeUpdate(req, deps, projectCtx);
    skillTaskRegistry.finish(taskId, { status: "done", name });
  } catch (error) {
    skillTaskRegistry.finish(taskId, {
      status: "failed",
      code: error instanceof SkillError ? error.code : "SKILL_UPDATE_FAILED",
      message: errMsg(error),
    });
  }
}

/**
 * 启动更新检测异步任务：GitHub Trees 逐 repo 串行比对是分钟内级长耗时操作（实测 6-23s），
 * 与 install/update 同走任务链——POST 立即返 202 {taskId}，结果随 SSE done 帧（updates）
 * 带回，前端不拉长 fetch 超时硬等。dedupKey = check:<agent>：同 agent 检测进行中复用 taskId。
 */
export async function startCheckTask(agent: SkillAgent, deps: SkillMarketDeps): Promise<Response> {
  if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
    return jsonError("SKILL_SOURCE_INVALID", `Unsupported agent: ${agent}`, 400);
  }
  const { taskId, joined } = skillTaskRegistry.startOrJoin("check", `check:${agent}`, "");
  if (!joined) {
    void runCheckTask(taskId, agent, deps);
  }
  return Response.json({ taskId, status: "running" } satisfies CheckSkillUpdatesStartResponse, {
    status: 202,
  });
}

/** 后台执行体：checkSkillUpdates → finish(done,{updates})；catch → finish(failed)。 */
async function runCheckTask(
  taskId: string,
  agent: SkillAgent,
  deps: SkillMarketDeps,
): Promise<void> {
  try {
    const result = await checkSkillUpdates(agent, deps);
    skillTaskRegistry.finish(taskId, { status: "done", updates: result.updates });
  } catch (error) {
    // 与 runUpdateTask 同口径：保留 SkillError 的具体 code，非 SkillError 才回退兜底码。
    skillTaskRegistry.finish(taskId, {
      status: "failed",
      code: error instanceof SkillError ? error.code : "SKILL_UPDATE_CHECK_FAILED",
      message: errMsg(error),
    });
  }
}

// ── 路由：/api/skills/updates + /api/skills/update（独立 handler，避免与 skill-market 循环 import） ──

function skillUpdateErrorStatus(code: SkillErrorCode): number {
  switch (code) {
    case "SKILL_SOURCE_INVALID":
      return 400;
    case "SKILL_PREVIEW_FAILED":
    case "SKILL_PREVIEW_UNSUPPORTED":
      return 404;
    default:
      return 500;
  }
}

const readJson = async <T>(request: Request): Promise<T> => {
  try {
    // 字面量 null 能通过 json() 解析（不 throw）→ 统一兜成 {}，防 body.agent 处 TypeError 500。
    return ((await request.json()) as T | null) ?? ({} as T);
  } catch {
    return {} as T;
  }
};

export async function handleSkillUpdateRoutes(
  request: Request,
  url: URL,
  deps: SkillMarketDeps,
): Promise<Response | undefined> {
  if (url.pathname === "/api/skills/updates" && request.method === "POST") {
    // 与 install/update 同口径：agent 原样交给 startCheckTask 校验，非法立即 400（不用
    // parseAgent 的「未知回落 claude-code」语义——POST 显式指定 agent，静默回落会检错对象）。
    const body = await readJson<{ agent?: string }>(request);
    return startCheckTask(body.agent as SkillAgent, deps);
  }
  if (url.pathname === "/api/skills/update" && request.method === "POST") {
    const body = await readJson<UpdateSkillRequest>(request);
    return startUpdateTask(body, deps);
  }
  // 市场未装技能的远端详情（GitHub raw 直连，20s 级网络往返；前端 detail query 独立超时）。
  if (url.pathname === "/api/skills/market-preview" && request.method === "GET") {
    const source = url.searchParams.get("source") ?? "";
    const skillId = url.searchParams.get("skillId") ?? "";
    try {
      const data = await previewMarketSkill(source, skillId);
      return Response.json(data);
    } catch (error) {
      if (error instanceof SkillError) {
        return jsonError(error.code, error.message, skillUpdateErrorStatus(error.code));
      }
      throw error;
    }
  }
  // 市场技能单文件正文（文件清单点开内联预览；raw HEAD 直连，0 次 GitHub API）。
  if (url.pathname === "/api/skills/market-file" && request.method === "GET") {
    const source = url.searchParams.get("source") ?? "";
    const filePath = url.searchParams.get("path") ?? "";
    const dir = url.searchParams.get("dir") ?? "";
    try {
      return Response.json(await previewMarketSkillFile(source, filePath, dir));
    } catch (error) {
      if (error instanceof SkillError) {
        return jsonError(error.code, error.message, skillUpdateErrorStatus(error.code));
      }
      throw error;
    }
  }
  // 项目级 update：/api/projects/{name}/skills/update（matchProjectSkillPath 含 update action）。
  // 项目 update 无 hash 检测（直接拉取同步），故无项目 /updates 路由。
  const projectMatch = matchProjectSkillPath(url.pathname);
  if (projectMatch?.action === "update" && request.method === "POST" && deps.projectsRoot) {
    const body = await readJson<UpdateSkillRequest>(request);
    const projectCtx: ProjectSkillCtx = {
      projectsRoot: deps.projectsRoot,
      projectKey: projectMatch.projectName,
    };
    return startUpdateTask(body, deps, projectCtx);
  }
  return undefined;
}
