import { randomUUID } from "node:crypto";
import { readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  isSkillTextPath,
  SKILL_AGENTS,
  type AddSkillSourceRequest,
  type AddSkillSourceResponse,
  type InstallSkillRequest,
  type InstallSkillResponse,
  type InstalledSkill,
  type InstalledSkillsResponse,
  type RemoveSkillSourceResponse,
  type SkillAgent,
  type SkillFileEntry,
  type SkillFileResponse,
  type SkillMarketEntry,
  type SkillMarketSearchResponse,
  type SkillPreviewResponse,
  type SkillSource,
  type SkillSourceType,
  type SkillSourcesResponse,
  type UninstallSkillRequest,
  type UninstallSkillResponse,
} from "@agents-remote/shared";
import { parseFrontmatter } from "./claude-slash-commands";
import type { ClaudeRuntime } from "./claude-runtime";
import { jsonError } from "./http-auth";
import { ProjectPathError, resolveProjectPath } from "./project-paths";
import type { SettingsStore } from "./settings-store";
import {
  INSTALL_SKILL_TIMEOUT_MS,
  runSkillsCommand,
  sanitizeSkillId,
  sanitizeSkillName,
  sanitizeSource,
  SkillError,
  type SkillErrorCode,
  type SkillsCommandResult,
} from "./skill-process";
import { skillTaskRegistry } from "./skill-tasks";

/**
 * skill 路由依赖。claudeRuntime 可选（缺失则跳过装/卸后的 reload，
 * 主要用于无 runtime 的单元测试）。
 */
export type SkillMarketDeps = {
  settingsStore: SettingsStore;
  claudeRuntime?: ClaudeRuntime;
  /**
   * skill 安装目录的 home 基准（测试注入；生产留空 → os.homedir()）。agent 全局 skills
   * 目录 = `${skillsHome ?? homedir()}/.<agentHome>/skills`（claude-code→.claude、
   * codex→.codex，与 skills CLI 的 globalSkillsDir 一致）。
   */
  skillsHome?: string;
  /**
   * 项目级 skill（/api/projects/{name}/skills/*）解析与 cwd 需要；缺失则项目路由不处理（交 404）。
   * 镜像 mcp-management.ts 的 McpManagementDeps.projectsRoot。
   */
  projectsRoot?: string;
};

/**
 * 项目级 skill 上下文：决定 cwd（=projectRoot）+ argv（去 --global）+ 锁文件位置
 * （<project>/skills-lock.json，区别于全局 ~/.agents/.skill-lock.json）。undefined = 全局 scope。
 */
export type ProjectSkillCtx = {
  projectsRoot: string;
  projectKey: string;
};

// skills.sh search 的最少必填字符（实测：<2 返回 400）。
const SEARCH_MIN_QUERY = 2;
const SEARCH_LIMIT = 20;
const SKILLS_SEARCH_URL = "https://skills.sh/api/search";
const SKILL_MD = "SKILL.md";

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function trimErr(result: SkillsCommandResult): string {
  return (result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`).slice(
    0,
    500,
  );
}

export function parseAgent(value: string | null): SkillAgent {
  const a = (value ?? "claude-code").trim();
  return (SKILL_AGENTS as readonly string[]).includes(a) ? (a as SkillAgent) : "claude-code";
}

// ── 发现层：skills.sh /api/search（server 代理，避免浏览器 CORS + 集中处理） ──

function normalizeMarketEntries(raw: unknown): SkillMarketEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: SkillMarketEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const id = typeof e.id === "string" ? e.id : "";
    const skillId = typeof e.skillId === "string" ? e.skillId : "";
    const name = typeof e.name === "string" ? e.name : skillId || id;
    const installs = typeof e.installs === "number" ? e.installs : 0;
    const source = typeof e.source === "string" ? e.source : "";
    if (!name) continue;
    out.push({ id, skillId, name, installs, source });
  }
  return out;
}

export async function searchSkillMarket(query: string): Promise<SkillMarketSearchResponse> {
  const q = (query ?? "").trim();
  if (q.length < SEARCH_MIN_QUERY) {
    return { query: q, skills: [], count: 0 };
  }
  const url = `${SKILLS_SEARCH_URL}?q=${encodeURIComponent(q)}&limit=${SEARCH_LIMIT}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: "application/json" } });
  } catch (error) {
    throw new SkillError(
      "SKILL_MARKET_FETCH_FAILED",
      `Failed to reach skills.sh: ${errMsg(error)}`,
    );
  }
  if (!res.ok) {
    throw new SkillError("SKILL_MARKET_FETCH_FAILED", `skills.sh search returned ${res.status}`);
  }
  let parsed: { skills?: unknown };
  try {
    parsed = (await res.json()) as { skills?: unknown };
  } catch (error) {
    throw new SkillError(
      "SKILL_MARKET_FETCH_FAILED",
      `Invalid JSON from skills.sh: ${errMsg(error)}`,
    );
  }
  const skills = normalizeMarketEntries(parsed.skills);
  return { query: q, skills, count: skills.length };
}

// ── 已装层：FS 直读 agent 全局 skills 目录 ──
//
// `npx skills list --json --global` 实测 11-17s，全是 npx+node 启动开销（注册表校验 +
// spawn），零网络——CLI 自己也只是扫本地目录。改为直扫 agent 全局 skills 目录：readdir +
// 读 SKILL.md frontmatter，实测 ~0.1s（100x+ 提速）。单 agent 查询天然只需扫该 agent
// 目录（每个条目 = 该 agent installed 的 skill：symlink 指向 canonical 真身，或 agent-only
// 真实目录），无需重建 CLI 的完整 agents 数组。装/卸仍走 npx（git clone 需要），事后
// readback 同样 FS 直读，自然变快。

// skills CLI 各 agent 的全局 skills 目录名（home 下的隐藏目录）：claude-code→`.claude`、
// codex→`.codex`（CLI 的 claudeHome=CLAUDE_CONFIG_DIR||~/.claude、codexHome=CODEX_HOME||
// ~/.codex；全局 skills 在其下 `skills/` 子目录）。skill-disable.ts 复用（停用区同布局约定）。
export const AGENT_SKILLS_HOME_DIR: Record<SkillAgent, string> = {
  "claude-code": ".claude",
  codex: ".codex",
  pi: ".pi",
};
// 全局 skills 目录相对 home 的路径。claude/codex 与项目目录同名（`~/.claude/skills`、
// `~/.codex/skills`）；pi 的全局 skills 在 `~/.pi/agent/skills`（多一层 `agent` 段，
// 与终端 pi 共享配置目录），项目级仍是 `<root>/.pi/skills`。
const AGENT_GLOBAL_SKILLS_HOME_DIR: Record<SkillAgent, string> = {
  "claude-code": ".claude",
  codex: ".codex",
  pi: ".pi/agent",
};
// InstalledSkill.agents 用 display name（与 skills CLI list 输出一致）。
const AGENT_DISPLAY_NAME: Record<SkillAgent, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  pi: "Pi",
};

export function resolveSkillsHome(deps?: SkillMarketDeps): string {
  return deps?.skillsHome ?? homedir();
}

/** 全局 skills 目录（home 相对路径见 AGENT_GLOBAL_SKILLS_HOME_DIR，skill-disable 复用）。 */
export function agentGlobalSkillsDir(agent: SkillAgent, home: string): string {
  return join(home, AGENT_GLOBAL_SKILLS_HOME_DIR[agent], "skills");
}

/**
 * 停用区父目录（调用方 join(name) 得条目路径；v1.4 批6 停用能力，消费方 skill-disable.ts）。
 * 全局 = `~/.agents/disabled-skills/<agent>`（per-agent 子目录：停用区无 agent 隔离时
 * claude-code/codex 同名 skill rename 相撞）；项目 = `<root>/.<agentHome>/skills.disabled`
 *（与 skills/ 同级；`skills.disabled` 非 skills CLI 约定目录，不会被 CLI 发现 = 停止注入）。
 * 状态即目录布局，零标记文件。
 */
export function disabledSkillsDir(agent: SkillAgent, home: string, projectRoot?: string): string {
  return projectRoot
    ? join(projectRoot, AGENT_SKILLS_HOME_DIR[agent], "skills.disabled")
    : join(home, ".agents", "disabled-skills", agent);
}

/**
 * 直扫 agent 全局 skills 目录，返回该 agent installed 的全部 skill（只读 SKILL.md
 * frontmatter 拿 name/description，source 取 skills 锁记录 slug）。跳过：隐藏条目
 *（`.system` 等）、非目录/broken symlink、无 SKILL.md 的目录——与 skills CLI 的过滤
 * 口径一致。目录缺失（agent 未装任何 skill）→ 空数组，不报错。
 *
 * `path` 用 realpath：symlink 条目解析到 canonical 真身（与 CLI 输出一致），agent-only
 * 真实目录解析到自身。
 */
async function scanInstalledSkillsFromFs(
  agent: SkillAgent,
  home: string,
  projectRoot?: string,
): Promise<InstalledSkill[]> {
  // 项目 scope：读 <projectRoot>/.<agentHome>/skills（skills CLI 项目 scope 安装位置）；
  // 全局 scope：读 ~/.<agentHome>/skills。scope 标签由目录来源决定，调用方无需另传。
  // 停用区条目（disabled:true）一并返回（09b：停用行仍可查看/启用/卸载）。
  const dir = projectRoot
    ? join(projectRoot, AGENT_SKILLS_HOME_DIR[agent], "skills")
    : agentGlobalSkillsDir(agent, home);
  const disabledDir = disabledSkillsDir(agent, home, projectRoot);
  // 锁记录循环外读一次（不 per-skill 重复 IO）：source 展示（09 列表副行「描述 · 来源」）+
  // 项目 scope manageable 判定。全局 = ~/.agents/.skill-lock.json（损坏时 list 容错降级为
  // 空记录，来源退化为「本地」——锁损坏不应让已装列表整体失败）；项目锁本就容错。
  const lock = projectRoot
    ? await readProjectSkillLock(projectRoot)
    : await readSkillLock(home).catch(() => ({}) as Record<string, SkillLockEntry>);
  const scanOne = async (dir: string, disabled: boolean): Promise<InstalledSkill[]> => {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return []; // 目录缺失（codex 全新 / agent 未装 / 无停用条目）= 空，非错误。
    }
    const skills: InstalledSkill[] = [];
    for (const entry of entries) {
      if (entry.startsWith(".")) continue; // 跳过 .system 等隐藏条目
      const entryPath = join(dir, entry);
      try {
        const st = await stat(entryPath); // stat 跟随 symlink：broken symlink → ENOENT → 跳过
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      let content: string;
      try {
        content = await readFile(join(entryPath, SKILL_MD), "utf8");
      } catch {
        continue; // 无 SKILL.md → CLI 同样不视为 skill，跳过
      }
      const fm = parseFrontmatter(content);
      let realPath: string;
      try {
        realPath = await realpath(entryPath);
      } catch {
        realPath = entryPath;
      }
      const name = fm.name || entry;
      skills.push({
        name,
        path: realPath,
        scope: projectRoot ? "project" : "global",
        agents: [AGENT_DISPLAY_NAME[agent]],
        // 描述/来源（09 列表副行「描述 · 来源」对齐原型）：description = frontmatter 现成
        // 字段；source = 锁记录 slug，无记录（手写 skill）不填 → 前端显示「来源: 本地」。
        ...(fm.description ? { description: fm.description } : {}),
        ...(lock[name]?.source ? { source: lock[name].source } : {}),
        // 项目 scope：锁记录存在 = 有源可更新；手写 skill（无锁记录）= false。全局不填（undefined）。
        // 停用条目不可更新（disabled 已表达语义），manageable 不填。hasOwn 防 Object 原型键
        //（技能名恰为 toString/constructor 时 in 会误判有记录）。
        ...(disabled
          ? { disabled: true }
          : projectRoot
            ? { manageable: Object.hasOwn(lock, name) }
            : {}),
      });
    }
    return skills;
  };
  const [active, disabled] = await Promise.all([scanOne(dir, false), scanOne(disabledDir, true)]);
  return [...active, ...disabled];
}

// 锁文件相对 home 的路径（skills CLI 的 global lock）。
export const LOCK_FILE_RELATIVE = join(".agents", ".skill-lock.json");

const isNotFoundError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

/** skills 锁记录（skills CLI 写入）。更新检测（skill-update.ts）与来源展示共用。 */
export type SkillLockEntry = {
  source?: string;
  sourceType?: string;
  sourceUrl?: string;
  skillPath?: string;
  skillFolderHash?: string;
  installedAt?: string;
  updatedAt?: string;
};

/** 锁 JSON → skills map（parse + 逐 entry 校验；非对象 entry 丢弃——畸形记录不参与
 *  manageable 判定/来源展示，读侧两函数仅「错误策略」不同，归一化共用此实现）。 */
function normalizeLockSkills(parsed: { skills?: unknown }): Record<string, SkillLockEntry> {
  const skills = parsed.skills;
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return {};
  const out: Record<string, SkillLockEntry> = {};
  for (const [name, entry] of Object.entries(skills as Record<string, unknown>)) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      out[name] = entry as SkillLockEntry;
    }
  }
  return out;
}

/**
 * 读 `~/.agents/.skill-lock.json` 的 skills map。文件缺失 → {}（无第三方 skill）；JSON 损坏 → 抛。
 * home 复用 deps.skillsHome（测试注入临时目录；生产 = os.homedir()，与 skills 目录同一 home 基准）。
 * （原 skill-update.ts 持有；scanInstalledSkillsFromFs 也需读 source，下沉本文件避依赖成环——
 * skill-update → skill-market 是既有方向。）
 */
export async function readSkillLock(home: string): Promise<Record<string, SkillLockEntry>> {
  let raw: string;
  try {
    raw = await readFile(join(home, LOCK_FILE_RELATIVE), "utf8");
  } catch (error) {
    if (isNotFoundError(error)) return {};
    throw new SkillError("SKILL_UPDATE_CHECK_FAILED", "Unable to read skill lock file");
  }
  try {
    return normalizeLockSkills(JSON.parse(raw) as { skills?: unknown });
  } catch {
    throw new SkillError("SKILL_UPDATE_CHECK_FAILED", "Skill lock file is not valid JSON");
  }
}

/**
 * 读项目锁 `<projectRoot>/skills-lock.json` 的完整 skills map（来源展示 + manageable 判定）。
 * 文件缺失/损坏 → {}（list 容错：锁损坏不应让已装列表整体失败）。
 * 与全局锁 `~/.agents/.skill-lock.json` 结构同构（{version, skills:{[name]:{...}}}），但路径
 * 与容错策略不同：全局 readSkillLock 损坏抛错（checkSkillUpdates 需感知）；项目锁仅展示/判定
 * 消费，容错。manageable 口径（原 name 集合 Set.has → 现对象 own-key 判定）：仅「entry 为
 * 规范对象」的记录计入——畸形 entry（null/字符串/数组）不再视为有源，语义略严于旧版。
 */
async function readProjectSkillLock(projectRoot: string): Promise<Record<string, SkillLockEntry>> {
  let raw: string;
  try {
    raw = await readFile(join(projectRoot, "skills-lock.json"), "utf8");
  } catch {
    return {}; // 文件缺失（项目无第三方 skill）= 空集，非错误。
  }
  try {
    return normalizeLockSkills(JSON.parse(raw) as { skills?: unknown });
  } catch {
    return {}; // JSON 损坏 → 空 map（list 容错，不抛）。
  }
}

export async function listInstalledSkills(
  agent: SkillAgent,
  deps?: SkillMarketDeps,
  projectRoot?: string,
): Promise<InstalledSkillsResponse> {
  const skills = await scanInstalledSkillsFromFs(agent, resolveSkillsHome(deps), projectRoot);
  return { skills };
}

/**
 * 解析项目级 skill 的 cwd（=projectRoot realpath）。复用 Project-safe resolver
 * （resolveProjectPath：防越界 + realpath 规范化），与 mcp-management.ts 的 resolveProjectCwd 同口径。
 * skills CLI 项目 scope 的 add/remove/update 由 cwd 决定写入位置（<cwd>/.claude/skills + <cwd>/skills-lock.json）。
 */
export async function resolveProjectSkillCwd(ctx: ProjectSkillCtx): Promise<string> {
  const project = await resolveProjectPath(ctx.projectsRoot, ctx.projectKey);
  return project.path;
}

/** ProjectPathError → HTTP 状态码（精细版，对齐 session-routes.ts：FS 错误 500，其余 400，未找到 404）。
 *  导出供 skill-update.ts 复用（同口径，避免两处状态码分叉）。 */
export function projectPathErrorStatus(error: ProjectPathError): number {
  if (error.code === "PROJECT_NOT_FOUND") return 404;
  if (error.code === "PROJECT_FS_ERROR") return 500;
  return 400;
}

// ── 执行层：`npx skills add/remove`（只信 exit code，事后 list --json 回读真相） ──

/** 装/卸/更新成功后，遍历活跃 claude session 发 /reload-skills，触发现有 catalog 刷新闭环。 */
export async function reloadAliveSessions(deps: SkillMarketDeps): Promise<void> {
  const runtime = deps.claudeRuntime;
  if (!runtime) return;
  let keys: Set<string>;
  try {
    keys = await runtime.listAliveRuntimeKeys();
  } catch {
    return; // best-effort；runtime 不可达不阻断 install 结果
  }
  for (const key of keys) {
    try {
      await runtime.write(key, "/reload-skills\n");
    } catch {
      // session 可能已关闭，跳过
    }
  }
}

/**
 * 执行安装（后台任务体）：spawn `skills add`（git clone）→ reload 活跃 session → list 回读真相。
 * 由 {@link startInstallTask} 在后台 fire-and-forget 调用，抛错由 runInstallTask 兜底转终态。
 * `killProcessGroup:true` 防超时/取消时 git/npm 孙进程孤儿（见 cli-process 进程组路径）。
 */
export async function executeInstall(
  req: InstallSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<InstalledSkill> {
  const source = sanitizeSource(req.source);
  const skillId = sanitizeSkillId(req.skillId);
  const agent = req.agent;
  if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
    throw new SkillError("SKILL_SOURCE_INVALID", `Unsupported agent: ${agent}`);
  }
  // 项目 scope：cwd=projectRoot，argv 不带 --global（skills CLI 默认项目 scope，写 <cwd>/.claude/skills）；
  // 全局 scope：argv 带 --global（写 ~/.claude/skills）。
  const cwd = projectCtx ? await resolveProjectSkillCwd(projectCtx) : undefined;
  const result = await runSkillsCommand(
    projectCtx
      ? ["add", `${source}@${skillId}`, "--agent", agent, "--yes"]
      : ["add", `${source}@${skillId}`, "--global", "--agent", agent, "--yes"],
    {
      timeoutMs: INSTALL_SKILL_TIMEOUT_MS,
      failureCode: "SKILL_INSTALL_FAILED",
      killProcessGroup: true,
      cwd,
    },
  );
  if (result.exitCode !== 0) {
    throw new SkillError("SKILL_INSTALL_FAILED", `skills add failed: ${trimErr(result)}`);
  }
  await reloadAliveSessions(deps);
  // UI = f(state)：真相以 list 回读为准（不信 stdout），扫项目/全局对应目录。
  // list 回读失败时，install 本身已成功，用 skillId 占位让前端 refetch 补全。
  const scope = projectCtx ? "project" : "global";
  try {
    const { skills } = await listInstalledSkills(agent, deps, cwd);
    const found = skills.find((s) => s.name === skillId);
    return found ?? { name: skillId, path: "", scope, agents: [agent] };
  } catch {
    return { name: skillId, path: "", scope, agents: [agent] };
  }
}

/**
 * 启动 install 异步任务：同步校验（无效输入立即 400，不进后台）→ registry 去重起 task →
 * !joined 时后台 fire-and-forget 执行 → 立即返 202 {taskId,status:"running"}。
 * 同 dedupKey running 中 → 复用 taskId（joined），不重复 spawn。
 */
export async function startInstallTask(
  req: InstallSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<Response> {
  let source: string;
  let skillId: string;
  let agent: SkillAgent;
  try {
    source = sanitizeSource(req.source);
    skillId = sanitizeSkillId(req.skillId);
    agent = req.agent;
    if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
      throw new SkillError("SKILL_SOURCE_INVALID", `Unsupported agent: ${agent}`);
    }
    // 项目 scope 同步校验项目存在性 + 越界：与 list/preview/uninstall 同步 404 语义一致，
    // 避免项目未知时 install 返 202 再后台 failed 的延迟暴露（前端立即拿到 404）。
    if (projectCtx) await resolveProjectSkillCwd(projectCtx);
  } catch (error) {
    if (error instanceof SkillError) {
      return jsonError(error.code, error.message, skillErrorStatus(error.code));
    }
    if (error instanceof ProjectPathError) {
      return jsonError(error.code, error.message, projectPathErrorStatus(error));
    }
    throw error;
  }
  // 项目 dedupKey 加 project: 前缀，防跨项目同 source/skillId 碰撞（不同项目 install 互不串）。
  const dedupKey = projectCtx
    ? `install:project:${projectCtx.projectKey}:${agent}:${source}/${skillId}`
    : `install:${agent}:${source}/${skillId}`;
  const { taskId, joined } = skillTaskRegistry.startOrJoin("install", dedupKey, skillId);
  if (!joined) {
    void runInstallTask(taskId, req, deps, projectCtx);
  }
  return Response.json({ taskId, status: "running" } satisfies InstallSkillResponse, {
    status: 202,
  });
}

/** 后台执行体：executeInstall → finish(done,{skill})；catch → finish(failed)。 */
async function runInstallTask(
  taskId: string,
  req: InstallSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<void> {
  try {
    const skill = await executeInstall(req, deps, projectCtx);
    skillTaskRegistry.finish(taskId, { status: "done", skill });
  } catch (error) {
    skillTaskRegistry.finish(taskId, {
      status: "failed",
      code: error instanceof SkillError ? error.code : "SKILL_INSTALL_FAILED",
      message: errMsg(error),
    });
  }
}

export async function uninstallSkill(
  req: UninstallSkillRequest,
  deps: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<UninstallSkillResponse> {
  const name = sanitizeSkillName(req.name);
  const agent = req.agent;
  if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
    throw new SkillError("SKILL_SOURCE_INVALID", `Unsupported agent: ${agent}`);
  }
  // 停用条目卸载：skills CLI 看不到停用区（不在 skills/ 下），直接 rm 停用区条目
  //（语义仍是「卸载」= 清理残留；恢复注入需先启用）。
  const cwd = projectCtx ? await resolveProjectSkillCwd(projectCtx) : undefined;
  const disabledEntry = join(disabledSkillsDir(agent, resolveSkillsHome(deps), cwd), name);
  const isDisabled = await stat(disabledEntry)
    .then(() => true)
    .catch(() => false);
  if (isDisabled) {
    await rm(disabledEntry, { recursive: true, force: true });
    await reloadAliveSessions(deps);
    return { ok: true };
  }
  // 项目 scope：cwd=projectRoot + argv 不带 --global（删 <cwd>/.claude/skills/<name>）；
  // 全局 scope：argv 带 --global（删 ~/.claude/skills/<name>）。
  const result = await runSkillsCommand(
    projectCtx
      ? ["remove", name, "--agent", agent, "--yes"]
      : ["remove", name, "--global", "--agent", agent, "--yes"],
    { failureCode: "SKILL_UNINSTALL_FAILED", cwd },
  );
  if (result.exitCode !== 0) {
    throw new SkillError("SKILL_UNINSTALL_FAILED", `skills remove failed: ${trimErr(result)}`);
  }
  await reloadAliveSessions(deps);
  return { ok: true };
}

// ── 预览层：已装 skill 本地 SKILL.md（FS 直读，零网络、零 rate-limit、零 npx spawn） ──

/** 技能文件清单上限：数量 / 递归深度 / 单文件字节（技能包实际远低于此；超限截断/拒绝防大包灌内存）。 */
const SKILL_FILES_LIMIT = 200;
const SKILL_FILES_MAX_DEPTH = 5;
const SKILL_FILE_MAX_BYTES = 512 * 1024;
/** 目录遍历跳过项（.git 是 clone 残留，node_modules 是脚本依赖——都不是技能内容）。 */
const SKILL_FILES_SKIP = new Set([".git", "node_modules"]);

/**
 * 文件清单统一排序：SKILL.md 首行 + 路径升序，截断到上限。市场侧（GitHub 树）与已装侧（FS 遍历）
 * 共用，保证两态展示顺序一致。
 */
export function finalizeSkillFiles(entries: SkillFileEntry[]): SkillFileEntry[] {
  const isSkillMd = (p: string) => /^SKILL\.md$/i.test(p);
  return [...entries]
    .sort((a, b) => {
      const aTop = isSkillMd(a.path);
      const bTop = isSkillMd(b.path);
      if (aTop !== bTop) return aTop ? -1 : 1;
      return a.path.localeCompare(b.path);
    })
    .slice(0, SKILL_FILES_LIMIT);
}

/**
 * 递归列技能目录文件（相对路径 + 字节数）。跳 .git/node_modules/symlink（防跳出目录与环）。
 * 收集完整集合，排序与截断统一走 finalizeSkillFiles（截断发生在排序后——按 FS 顺序提前截断
 * 会丢 SKILL.md 首行位与字母序前缀，市场侧同口径）。
 */
async function collectSkillFiles(dir: string): Promise<SkillFileEntry[]> {
  const entries: SkillFileEntry[] = [];
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    if (depth > SKILL_FILES_MAX_DEPTH) return;
    let dirents;
    try {
      dirents = await readdir(abs, { withFileTypes: true });
    } catch {
      return; // 子目录读取失败（权限/竞态删除）→ 该子树跳过，不拖垮清单
    }
    for (const dirent of dirents) {
      if (SKILL_FILES_SKIP.has(dirent.name)) continue;
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      const childAbs = join(abs, dirent.name);
      if (dirent.isDirectory()) {
        await walk(childAbs, childRel, depth + 1);
      } else if (dirent.isFile()) {
        try {
          const info = await stat(childAbs);
          entries.push({ path: childRel, size: info.size });
        } catch {
          // stat 竞态失败 → 跳过该文件
        }
      }
      // symlink（含指向文件的）一律跳过：避免跳出技能目录与遍历环。
    }
  };
  await walk(dir, "", 1);
  return finalizeSkillFiles(entries);
}

/**
 * 技能单文件相对路径校验（市场/已装共用）：拒空段 / dot-segment / 绝对路径 / 反斜杠 / 控制字符。
 * 已装侧另有 resolve + startsWith 双闸兜底；市场侧靠逐段 encodeURIComponent 拼接。
 */
export function sanitizeSkillFilePath(input: string): string {
  const value = input.trim();
  if (!value || value.length > 512 || value.startsWith("/") || value.includes("\\")) {
    throw new SkillError("SKILL_SOURCE_INVALID", "Invalid skill file path");
  }
  const segments = value.split("/");
  if (
    segments.some(
      (s) => s.length === 0 || s === "." || s === ".." || s.length > 255 || /\p{Cc}/u.test(s),
    )
  ) {
    throw new SkillError("SKILL_SOURCE_INVALID", `Invalid skill file path: ${value}`);
  }
  return segments.join("/");
}

/** 已装技能目录解析（项目 scope / 全局 scope 共用；预览与单文件读取同一口径）。 */
async function resolveInstalledSkillDir(
  name: string,
  agent: SkillAgent,
  deps?: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<{ dir: string; safeName: string }> {
  // sanitize 拒绝 dot-segment/`/`/null byte，锁死在 agent skills 目录内（路径穿越不可达）。
  const safeName = sanitizeSkillName(name);
  // 项目 scope：读 <projectRoot>/.<agentHome>/skills/<name>；全局 scope：读 ~/.<agentHome>/skills/<name>。
  // （cwd 是 projectRoot 本身，skills CLI 的安装位置在其下 .<agentHome>/skills——与
  // scanInstalledSkillsFromFs 的目录口径一致；此前漏拼中缀导致项目预览恒 404。）
  const cwd = projectCtx ? await resolveProjectSkillCwd(projectCtx) : undefined;
  const skillsDir = cwd
    ? join(cwd, AGENT_SKILLS_HOME_DIR[agent], "skills")
    : agentGlobalSkillsDir(agent, resolveSkillsHome(deps));
  return { dir: join(skillsDir, safeName), safeName };
}

export async function previewInstalledSkill(
  name: string,
  agent: SkillAgent,
  deps?: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<SkillPreviewResponse> {
  const { dir, safeName } = await resolveInstalledSkillDir(name, agent, deps, projectCtx);
  let content: string;
  try {
    content = await readFile(join(dir, SKILL_MD), "utf8"); // 跟随 symlink 读 canonical SKILL.md
  } catch {
    // 直读指定 name：文件缺失 = 该 skill 未为该 agent 安装（ENOENT），或读取失败。
    // 对外固定文案：不把 fs 原始错误（含服务器绝对路径）回传客户端（project-boundary 规则）。
    throw new SkillError("SKILL_PREVIEW_FAILED", `Skill not found: ${safeName}`);
  }
  const fm = parseFrontmatter(content);
  let source: string;
  try {
    source = await realpath(dir);
  } catch {
    source = dir;
  }
  return {
    name: fm.name || safeName,
    description: fm.description || undefined,
    content,
    source,
    files: await collectSkillFiles(dir),
  };
}

/** 已装技能单文件正文（详情页文件清单点开预览；只读文本、路径锁死在技能目录内）。 */
export async function readInstalledSkillFile(
  name: string,
  agent: SkillAgent,
  filePath: string,
  deps?: SkillMarketDeps,
  projectCtx?: ProjectSkillCtx,
): Promise<SkillFileResponse> {
  const { dir } = await resolveInstalledSkillDir(name, agent, deps, projectCtx);
  const rel = sanitizeSkillFilePath(filePath);
  if (!isSkillTextPath(rel)) {
    throw new SkillError("SKILL_PREVIEW_FAILED", `Not a previewable text file: ${rel}`);
  }
  let base: string;
  try {
    base = await realpath(dir);
  } catch {
    throw new SkillError("SKILL_PREVIEW_FAILED", `Skill not found: ${name}`);
  }
  const target = resolve(base, rel);
  // 双闸：rel 已拒 dot-segment；resolve 后再断言仍在本目录内（防平台差异）。
  if (!target.startsWith(`${base}${sep}`)) {
    throw new SkillError("SKILL_SOURCE_INVALID", `Invalid skill file path: ${filePath}`);
  }
  let real: string;
  try {
    // realpath 会展开任意层级符号链接——技能目录里被塞进来的 symlink 指向外部时，真实
    // 路径越出 base，按无效路径拒绝（collectSkillFiles 已跳 symlink，此处防手拼路径直达）。
    real = await realpath(target);
  } catch {
    throw new SkillError("SKILL_PREVIEW_FAILED", `File not found: ${rel}`);
  }
  if (!real.startsWith(`${base}${sep}`)) {
    throw new SkillError("SKILL_SOURCE_INVALID", `Invalid skill file path: ${filePath}`);
  }
  let info;
  try {
    info = await stat(real);
  } catch {
    throw new SkillError("SKILL_PREVIEW_FAILED", `File not found: ${rel}`);
  }
  if (!info.isFile()) {
    throw new SkillError("SKILL_PREVIEW_FAILED", `File not found: ${rel}`);
  }
  if (info.size > SKILL_FILE_MAX_BYTES) {
    throw new SkillError("SKILL_PREVIEW_FAILED", `File too large (${info.size} bytes)`);
  }
  const content = await readFile(real, "utf8");
  return { path: rel, content };
}

// ── 源存储层：SettingsStore.skills.sources（optional 字段，缺失即 []） ──

export async function listSkillSources(deps: SkillMarketDeps): Promise<SkillSource[]> {
  const state = await deps.settingsStore.read();
  return state.skills?.sources ?? [];
}

export async function addSkillSource(
  req: AddSkillSourceRequest,
  deps: SkillMarketDeps,
): Promise<AddSkillSourceResponse> {
  const type: SkillSourceType = req.type === "local" || req.type === "git" ? req.type : "github";
  const label = typeof req.label === "string" ? req.label.trim() : "";
  const branch = typeof req.branch === "string" ? req.branch.trim() : "";
  const source: SkillSource = { id: randomUUID(), type };
  if (type === "local") {
    // local 源：绝对路径 + realpath 规范化 + 存在性校验（拒不存在的路径，防存入无效源）。
    const path = sanitizeSource(typeof req.path === "string" ? req.path : "", "local");
    try {
      source.path = await realpath(path);
    } catch (error) {
      throw new SkillError(
        "SKILL_SOURCE_INVALID",
        `Local source path not accessible: ${path}: ${errMsg(error)}`,
      );
    }
  } else {
    // github / git：owner/name shorthand。
    source.repo = sanitizeSource(typeof req.repo === "string" ? req.repo : "", type);
    if (branch) source.branch = branch;
  }
  if (label) source.label = label;
  await deps.settingsStore.update((s) => ({
    ...s,
    skills: { sources: [...(s.skills?.sources ?? []), source] },
  }));
  return { source };
}

export async function removeSkillSource(id: string, deps: SkillMarketDeps): Promise<boolean> {
  let existed = false;
  await deps.settingsStore.update((s) => {
    const sources = s.skills?.sources ?? [];
    const next = sources.filter((src) => {
      if (src.id === id) {
        existed = true;
        return false;
      }
      return true;
    });
    return { ...s, skills: { sources: next } };
  });
  return existed;
}

// ── 路由：/api/skills/*（均经 index.ts 的 requireHttpAuth 统一守卫） ──

function skillErrorStatus(code: SkillErrorCode): number {
  switch (code) {
    case "SKILL_SOURCE_INVALID":
      return 400;
    case "SKILL_PREVIEW_FAILED":
      return 404;
    default:
      return 500;
  }
}

/** 把 SkillError 翻译成 HTTP 错误响应；非 SkillError 重新抛出交给全局 handler。 */
async function runSkillHandler<T>(fn: () => Promise<T>, okStatus = 200): Promise<Response> {
  try {
    const data = await fn();
    return Response.json(data, { status: okStatus });
  } catch (error) {
    if (error instanceof SkillError) {
      return jsonError(error.code, error.message, skillErrorStatus(error.code));
    }
    if (error instanceof ProjectPathError) {
      return jsonError(error.code, error.message, projectPathErrorStatus(error));
    }
    throw error;
  }
}

const readJson = async <T>(request: Request): Promise<T> => {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
};

/**
 * 匹配项目级 skill 路由 /api/projects/{name}/skills[/(install|uninstall|update|preview)]。
 * bare prefix = list。镜像 mcp-management.ts 的 matchProjectMcpPath（同口径：单 path 段 + decode）。
 * update action 由 skill-update.ts 的 handleSkillUpdateRoutes 消费（避免循环 import）。
 */
export function matchProjectSkillPath(pathname: string):
  | {
      projectName: string;
      action:
        | "list"
        | "install"
        | "uninstall"
        | "update"
        | "preview"
        | "file"
        | "disable"
        | "enable";
    }
  | undefined {
  const prefix = "/api/projects/";
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  const infix = "/skills";
  const idx = rest.indexOf(infix);
  if (idx === -1) return undefined;
  const encodedName = rest.slice(0, idx);
  // encodedName 是单个 path 段（无 `/`）——与 mcp-management.ts matchProjectMcpPath 同口径。
  if (encodedName.length === 0 || encodedName.includes("/")) return undefined;
  let projectName: string;
  try {
    projectName = decodeURIComponent(encodedName);
  } catch {
    return undefined;
  }
  const tail = rest.slice(idx + infix.length);
  if (tail === "") return { projectName, action: "list" };
  if (tail === "/install") return { projectName, action: "install" };
  if (tail === "/uninstall") return { projectName, action: "uninstall" };
  if (tail === "/update") return { projectName, action: "update" };
  if (tail === "/preview") return { projectName, action: "preview" };
  if (tail === "/file") return { projectName, action: "file" };
  // disable/enable 交 handleSkillDisableRoutes（skill-disable.ts，镜像 update 的独立 handler）。
  if (tail === "/disable") return { projectName, action: "disable" };
  if (tail === "/enable") return { projectName, action: "enable" };
  return undefined;
}

export async function handleSkillRoutes(
  request: Request,
  url: URL,
  deps: SkillMarketDeps,
): Promise<Response | undefined> {
  const isGet = request.method === "GET";
  const isPost = request.method === "POST";

  if (url.pathname === "/api/skills/search" && isGet) {
    return runSkillHandler(() => searchSkillMarket(url.searchParams.get("q") ?? ""));
  }

  if (url.pathname === "/api/skills/installed" && isGet) {
    const agent = parseAgent(url.searchParams.get("agent"));
    return runSkillHandler(() => listInstalledSkills(agent, deps));
  }

  if (url.pathname === "/api/skills/preview" && isGet) {
    const name = url.searchParams.get("name") ?? "";
    const agent = parseAgent(url.searchParams.get("agent"));
    return runSkillHandler(() => previewInstalledSkill(name, agent, deps));
  }

  // 已装技能单文件正文（详情页文件清单点开预览；只读文本、路径锁死在技能目录内）。
  if (url.pathname === "/api/skills/file" && isGet) {
    const name = url.searchParams.get("name") ?? "";
    const agent = parseAgent(url.searchParams.get("agent"));
    const filePath = url.searchParams.get("path") ?? "";
    return runSkillHandler(() => readInstalledSkillFile(name, agent, filePath, deps));
  }

  if (url.pathname === "/api/skills/install" && isPost) {
    const body = await readJson<InstallSkillRequest>(request);
    return startInstallTask(body, deps);
  }

  if (url.pathname === "/api/skills/uninstall" && isPost) {
    const body = await readJson<UninstallSkillRequest>(request);
    return runSkillHandler(() => uninstallSkill(body, deps));
  }

  if (url.pathname === "/api/skills/sources") {
    if (isGet) {
      return runSkillHandler<SkillSourcesResponse>(async () => ({
        sources: await listSkillSources(deps),
      }));
    }
    if (isPost) {
      const body = await readJson<AddSkillSourceRequest>(request);
      return runSkillHandler(() => addSkillSource(body, deps), 201);
    }
    if (request.method === "DELETE") {
      const id = url.searchParams.get("id") ?? "";
      return runSkillHandler(async (): Promise<RemoveSkillSourceResponse> => {
        const existed = await removeSkillSource(id, deps);
        if (!existed) {
          throw new SkillError("SKILL_SOURCE_INVALID", "Skill source not found");
        }
        return { deleted: true, id };
      });
    }
  }

  // ── 项目级 skill：/api/projects/{name}/skills/*（scope 由 URL 段表达，body 复用全局类型） ──
  // update 路由交 handleSkillUpdateRoutes 处理（避免与 skill-update.ts 循环 import）。
  const projectMatch = matchProjectSkillPath(url.pathname);
  if (projectMatch) {
    if (!deps.projectsRoot) return undefined;
    const projectCtx: ProjectSkillCtx = {
      projectsRoot: deps.projectsRoot,
      projectKey: projectMatch.projectName,
    };
    if (projectMatch.action === "list" && isGet) {
      const agent = parseAgent(url.searchParams.get("agent"));
      return runSkillHandler(async () => {
        const cwd = await resolveProjectSkillCwd(projectCtx);
        return listInstalledSkills(agent, deps, cwd);
      });
    }
    if (projectMatch.action === "preview" && isGet) {
      const name = url.searchParams.get("name") ?? "";
      const agent = parseAgent(url.searchParams.get("agent"));
      return runSkillHandler(() => previewInstalledSkill(name, agent, deps, projectCtx));
    }
    if (projectMatch.action === "file" && isGet) {
      const name = url.searchParams.get("name") ?? "";
      const agent = parseAgent(url.searchParams.get("agent"));
      const filePath = url.searchParams.get("path") ?? "";
      return runSkillHandler(() => readInstalledSkillFile(name, agent, filePath, deps, projectCtx));
    }
    if (projectMatch.action === "install" && isPost) {
      const body = await readJson<InstallSkillRequest>(request);
      return startInstallTask(body, deps, projectCtx);
    }
    if (projectMatch.action === "uninstall" && isPost) {
      const body = await readJson<UninstallSkillRequest>(request);
      return runSkillHandler(() => uninstallSkill(body, deps, projectCtx));
    }
    // action === "update"|"disable"|"enable" → 不处理，交后续专用 handler（index.ts 顺序调用：
    // handleSkillUpdateRoutes / handleSkillDisableRoutes，避免循环 import）。
  }

  return undefined;
}
