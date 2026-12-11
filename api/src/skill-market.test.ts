import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as validate from "./skill-validate";
import { SettingsStore } from "./settings-store";
import type { ClaudeRuntime } from "./claude-runtime";
import { skillTaskRegistry } from "./skill-tasks";

type CmdResult = { exitCode: number; stdout: string; stderr: string };

// mock skill-process 的 spawn 执行；校验纯函数保留真值（skill-validate 不被 mock）。
const runSkillsCommand = mock<(args: string[], opts?: unknown) => Promise<CmdResult>>();

mock.module("./skill-process", () => ({
  ...validate,
  runSkillsCommand,
  INSTALL_SKILL_TIMEOUT_MS: 300_000,
}));

const {
  searchSkillMarket,
  listInstalledSkills,
  executeInstall,
  matchProjectSkillPath,
  uninstallSkill,
  previewInstalledSkill,
  readInstalledSkillFile,
  listSkillSources,
  addSkillSource,
  removeSkillSource,
  handleSkillRoutes,
} = await import("./skill-market");

let store: SettingsStore;
let storeDir: string;
let originalFetch: typeof globalThis.fetch;

beforeEach(async () => {
  runSkillsCommand.mockReset();
  storeDir = await mkdtemp(join(tmpdir(), "ar-store-"));
  store = new SettingsStore({ path: join(storeDir, "settings.yaml") });
  originalFetch = globalThis.fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await rm(storeDir, { recursive: true, force: true });
  skillTaskRegistry.clear();
});

function setFetch(response: { ok: boolean; status: number; json: () => Promise<unknown> }): void {
  globalThis.fetch = mock(() => Promise.resolve(response)) as unknown as typeof globalThis.fetch;
}

describe("searchSkillMarket", () => {
  it("returns empty for query < 2 chars without calling fetch", async () => {
    const res = await searchSkillMarket("a");
    expect(res).toEqual({ query: "a", skills: [], count: 0 });
  });

  it("parses skills.sh entries and drops malformed", async () => {
    setFetch({
      ok: true,
      status: 200,
      json: async () => ({
        skills: [
          {
            id: "mattpocock/skills/tdd",
            skillId: "tdd",
            name: "tdd",
            installs: 460,
            source: "mattpocock/skills",
          },
          { id: "x/y/z", skillId: "z", name: "z", installs: 0, source: "x/y" },
          { notName: true },
        ],
      }),
    });
    const res = await searchSkillMarket("tdd");
    expect(res.count).toBe(2);
    expect(res.skills[0]).toEqual({
      id: "mattpocock/skills/tdd",
      skillId: "tdd",
      name: "tdd",
      installs: 460,
      source: "mattpocock/skills",
    });
  });

  it("throws SKILL_MARKET_FETCH_FAILED on non-ok", async () => {
    setFetch({ ok: false, status: 500, json: async () => ({}) });
    await expect(searchSkillMarket("tdd")).rejects.toMatchObject({
      code: "SKILL_MARKET_FETCH_FAILED",
    });
  });
});

describe("listInstalledSkills", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ar-skills-home-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  // 在 home 下造一个 skill 目录（agentHome=".claude"/".codex"），写 SKILL.md frontmatter。
  async function writeSkill(agentHome: string, name: string): Promise<string> {
    const dir = join(home, agentHome, "skills", name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${name} skill\n---\n# ${name}\nbody`,
    );
    return dir;
  }

  it("reads skills from the agent global skills dir via FS", async () => {
    await writeSkill(".claude", "tdd");
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.skills.map((s) => s.name)).toEqual(["tdd"]);
    expect(res.skills[0].agents).toEqual(["Claude Code"]);
  });

  it("only lists skills installed for the queried agent", async () => {
    await writeSkill(".claude", "tdd");
    await writeSkill(".codex", "codex-only");
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.skills.map((s) => s.name)).toEqual(["tdd"]);
  });

  it("resolves symlink entries to canonical realpath", async () => {
    // canonical 真身放 .agents-store，.claude/skills 下用 symlink 指过去（模拟 skills CLI
    // 全局安装：~/.claude/skills/<name> → ~/.agents/skills/<name>）。
    const real = await writeSkill(".agents-store", "shared");
    const linkParent = join(home, ".claude", "skills");
    await mkdir(linkParent, { recursive: true });
    await symlink(real, join(linkParent, "shared"));
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.skills.map((s) => s.name)).toEqual(["shared"]);
    expect(res.skills[0].path).toBe(real);
  });

  it("skips entries without SKILL.md and broken symlinks", async () => {
    const skillsDir = join(home, ".claude", "skills");
    await mkdir(join(skillsDir, "no-md"), { recursive: true }); // 无 SKILL.md
    await writeSkill(".claude", "real");
    await symlink(join(home, "does-not-exist"), join(skillsDir, "broken")); // broken symlink
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.skills.map((s) => s.name)).toEqual(["real"]);
  });

  it("returns empty when agent skills dir is absent", async () => {
    const res = await listInstalledSkills("codex", { settingsStore: store, skillsHome: home });
    expect(res.skills).toEqual([]);
  });

  it("does not populate manageable for global scope (走独立 checkSkillUpdates)", async () => {
    await writeSkill(".claude", "tdd");
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    // 全局 scope 不填 manageable（走独立 checkSkillUpdates → SkillUpdateStatus）；
    // 锁在本 scope 仅用于 source 展示（本 case 未写锁 → source 同为缺省）。
    expect(res.skills[0].manageable).toBeUndefined();
  });

  it("populates description + source（frontmatter + 全局锁 slug）；手写 skill source 缺省", async () => {
    await writeSkill(".claude", "tdd"); // SKILL.md description: tdd skill
    await writeSkill(".claude", "handwritten");
    // 全局锁：仅 tdd 有记录（模拟 skills CLI 安装时写入；handwritten 手写无锁）。
    await mkdir(join(home, ".agents"), { recursive: true });
    await writeFile(
      join(home, ".agents", ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: { tdd: { source: "owner/repo", sourceType: "github" } },
      }),
    );
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    const byName = Object.fromEntries(res.skills.map((s) => [s.name, s]));
    expect(byName.tdd.description).toBe("tdd skill");
    expect(byName.tdd.source).toBe("owner/repo");
    expect(byName.handwritten.description).toBe("handwritten skill");
    expect(byName.handwritten.source).toBeUndefined(); // 前端显示「来源: 本地」
  });

  it("全局锁损坏 → list 容错不抛（source 退化缺省，不让已装列表整体失败）", async () => {
    await writeSkill(".claude", "tdd");
    await mkdir(join(home, ".agents"), { recursive: true });
    await writeFile(join(home, ".agents", ".skill-lock.json"), "{not json");
    const res = await listInstalledSkills("claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.skills).toHaveLength(1);
    expect(res.skills[0].source).toBeUndefined();
  });
});

describe("executeInstall", () => {
  it("installs, reloads alive sessions, reads back truth via FS", async () => {
    const home = await mkdtemp(join(tmpdir(), "ar-install-home-"));
    try {
      // 预置 tdd（模拟 `npx skills add` 已写入 agent skills 目录）；readback 走 FS 直读，
      // 不再调 runSkillsCommand。
      const skillDir = join(home, ".claude", "skills", "tdd");
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, "SKILL.md"), "---\nname: tdd\n---\ntdd");
      runSkillsCommand.mockImplementation(async (args) => {
        // add 走 npx（mock 成功）；readback 现为 FS 直读，若误调 npx 即抛错暴露回归。
        if (args[0] === "add") return { exitCode: 0, stdout: "", stderr: "" };
        throw new Error("unexpected runSkillsCommand call (readback should be FS)");
      });
      const write = mock(() => Promise.resolve());
      const claudeRuntime = {
        listAliveRuntimeKeys: () => Promise.resolve(new Set(["s1"])),
        write,
      } as unknown as ClaudeRuntime;
      const skill = await executeInstall(
        { source: "mattpocock/skills", skillId: "tdd", agent: "claude-code" },
        { settingsStore: store, claudeRuntime, skillsHome: home },
      );
      expect(skill.name).toBe("tdd");
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][1]).toBe("/reload-skills\n");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("throws SKILL_INSTALL_FAILED on add failure", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "nope" });
    await expect(
      executeInstall(
        { source: "a/b", skillId: "tdd", agent: "claude-code" },
        { settingsStore: store },
      ),
    ).rejects.toMatchObject({ code: "SKILL_INSTALL_FAILED" });
  });

  it("rejects invalid source before spawning", async () => {
    await expect(
      executeInstall(
        { source: "../etc", skillId: "tdd", agent: "claude-code" },
        { settingsStore: store },
      ),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
    expect(runSkillsCommand).not.toHaveBeenCalled();
  });
});

describe("uninstallSkill", () => {
  it("uninstalls + reloads", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const write = mock(() => Promise.resolve());
    const claudeRuntime = {
      listAliveRuntimeKeys: () => Promise.resolve(new Set()),
      write,
    } as unknown as ClaudeRuntime;
    const res = await uninstallSkill(
      { name: "tdd", agent: "claude-code" },
      { settingsStore: store, claudeRuntime },
    );
    expect(res).toEqual({ ok: true });
  });

  it("throws SKILL_UNINSTALL_FAILED on failure", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "x" });
    await expect(
      uninstallSkill({ name: "tdd", agent: "claude-code" }, { settingsStore: store }),
    ).rejects.toMatchObject({ code: "SKILL_UNINSTALL_FAILED" });
  });
});

describe("previewInstalledSkill", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ar-skill-home-"));
    const dir = join(home, ".claude", "skills", "tdd");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      "---\nname: tdd\ndescription: Test-driven development\n---\n# TDD\nbody",
    );
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("reads local SKILL.md frontmatter + body", async () => {
    const res = await previewInstalledSkill("tdd", "claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.name).toBe("tdd");
    expect(res.description).toBe("Test-driven development");
    expect(res.content).toContain("# TDD");
  });

  it("files 清单：多目录递归列出，.git/node_modules 跳过，SKILL.md 首行", async () => {
    const dir = join(home, ".claude", "skills", "multi");
    await mkdir(join(dir, "references"), { recursive: true });
    await mkdir(join(dir, "scripts"), { recursive: true });
    await mkdir(join(dir, ".git", "objects"), { recursive: true });
    await mkdir(join(dir, "node_modules", "dep"), { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "---\nname: multi\n---\n# M");
    await writeFile(join(dir, "references", "api.md"), "# API");
    await writeFile(join(dir, "scripts", "run.sh"), "echo hi");
    await writeFile(join(dir, ".git", "config"), "noise");
    await writeFile(join(dir, "node_modules", "dep", "index.js"), "noise");

    const res = await previewInstalledSkill("multi", "claude-code", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res.files?.map((f) => f.path)).toEqual([
      "SKILL.md",
      "references/api.md",
      "scripts/run.sh",
    ]);
    expect(res.files?.find((f) => f.path === "references/api.md")?.size).toBe(5);
  });

  it("throws SKILL_PREVIEW_FAILED when not installed", async () => {
    await expect(
      previewInstalledSkill("nope", "claude-code", { settingsStore: store, skillsHome: home }),
    ).rejects.toMatchObject({ code: "SKILL_PREVIEW_FAILED" });
  });

  // 项目 scope：读 <projectRoot>/.claude/skills/<name>（2026-10-24 回归：此前漏拼
  // .<agentHome>/skills 中缀，项目预览恒 404——修复批让请求首次真实打到该端点才暴露）。
  it("reads project-scoped skill from <projectRoot>/.claude/skills", async () => {
    const projectsRoot = await mkdtemp(join(tmpdir(), "ar-skill-projects-"));
    try {
      const dir = join(projectsRoot, "demo", ".claude", "skills", "proj-only");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "SKILL.md"),
        "---\nname: proj-only\ndescription: Project scoped\n---\n# PROJ\nproject body",
      );
      const res = await previewInstalledSkill(
        "proj-only",
        "claude-code",
        { settingsStore: store },
        { projectsRoot, projectKey: "demo" },
      );
      expect(res.name).toBe("proj-only");
      expect(res.description).toBe("Project scoped");
      expect(res.content).toContain("project body");
    } finally {
      await rm(projectsRoot, { recursive: true, force: true });
    }
  });

  it("throws SKILL_PREVIEW_FAILED for missing project-scoped skill", async () => {
    const projectsRoot = await mkdtemp(join(tmpdir(), "ar-skill-projects-"));
    try {
      await mkdir(join(projectsRoot, "demo"), { recursive: true });
      await expect(
        previewInstalledSkill(
          "proj-only",
          "claude-code",
          { settingsStore: store },
          { projectsRoot, projectKey: "demo" },
        ),
      ).rejects.toMatchObject({ code: "SKILL_PREVIEW_FAILED" });
    } finally {
      await rm(projectsRoot, { recursive: true, force: true });
    }
  });
});

describe("readInstalledSkillFile", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ar-skill-file-"));
    const dir = join(home, ".claude", "skills", "tdd");
    await mkdir(join(dir, "references"), { recursive: true });
    await mkdir(join(dir, "assets"), { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "---\nname: tdd\n---\n# TDD");
    await writeFile(join(dir, "references", "api.md"), "# API ref");
    await writeFile(join(dir, "assets", "logo.png"), "binary");
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("读取技能目录内文本文件", async () => {
    const res = await readInstalledSkillFile("tdd", "claude-code", "references/api.md", {
      settingsStore: store,
      skillsHome: home,
    });
    expect(res).toEqual({ path: "references/api.md", content: "# API ref" });
  });

  it("路径穿越 / 绝对路径 / 反斜杠 → SKILL_SOURCE_INVALID", async () => {
    const deps = { settingsStore: store, skillsHome: home };
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "../SKILL.md", deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "/etc/passwd", deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "a\\b.md", deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
  });

  it("symlink 逃逸（文件与目录两级）→ SKILL_SOURCE_INVALID", async () => {
    // 恶意技能包可携带 symlink 指向技能目录外：collectSkillFiles 虽跳过 symlink，
    // 但手拼 path 仍能直达——realpath 展开后越出 base 必须拒绝。
    const outside = join(home, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "secret.md"), "TOP SECRET");
    const dir = join(home, ".claude", "skills", "tdd");
    await symlink(join(outside, "secret.md"), join(dir, "references", "leak.md"));
    await symlink(outside, join(dir, "refdir"));
    const deps = { settingsStore: store, skillsHome: home };
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "references/leak.md", deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "refdir/secret.md", deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
  });

  it("非文本扩展名 → SKILL_PREVIEW_FAILED", async () => {
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "assets/logo.png", {
        settingsStore: store,
        skillsHome: home,
      }),
    ).rejects.toMatchObject({ code: "SKILL_PREVIEW_FAILED" });
  });

  it("文件缺失 → SKILL_PREVIEW_FAILED", async () => {
    await expect(
      readInstalledSkillFile("tdd", "claude-code", "references/missing.md", {
        settingsStore: store,
        skillsHome: home,
      }),
    ).rejects.toMatchObject({ code: "SKILL_PREVIEW_FAILED" });
  });

  it("GET /api/skills/file 分发：200 / 400 非法路径", async () => {
    const deps = { settingsStore: store, skillsHome: home };
    const okUrl = new URL(
      "http://x/api/skills/file?name=tdd&agent=claude-code&path=references%2Fapi.md",
    );
    const okRes = await handleSkillRoutes(new Request(okUrl), okUrl, deps);
    expect(okRes?.status).toBe(200);
    expect(await okRes!.json()).toEqual({ path: "references/api.md", content: "# API ref" });

    const badUrl = new URL("http://x/api/skills/file?name=tdd&agent=claude-code&path=..%2Fx.md");
    const badRes = await handleSkillRoutes(new Request(badUrl), badUrl, deps);
    expect(badRes?.status).toBe(400);
  });
});

describe("skill sources CRUD", () => {
  it("add → list → remove", async () => {
    const deps = { settingsStore: store };
    const { source } = await addSkillSource({ repo: "foo/bar", label: "Foo" }, deps);
    expect(source.repo).toBe("foo/bar");
    expect(source.label).toBe("Foo");
    expect(await listSkillSources(deps)).toHaveLength(1);
    const removed = await removeSkillSource(source.id, deps);
    expect(removed).toBe(true);
    expect(await listSkillSources(deps)).toHaveLength(0);
  });

  it("rejects invalid repo", async () => {
    await expect(
      addSkillSource({ repo: "../etc" }, { settingsStore: store }),
    ).rejects.toMatchObject({
      code: "SKILL_SOURCE_INVALID",
    });
  });

  it("adds local source with realpath, rejects missing path", async () => {
    const localDir = join(storeDir, "local-src");
    await mkdir(localDir, { recursive: true });
    const deps = { settingsStore: store };
    const { source } = await addSkillSource(
      { type: "local", path: localDir, label: "My Skills" },
      deps,
    );
    expect(source.type).toBe("local");
    expect(source.path).toBe(localDir);
    expect(source.label).toBe("My Skills");
    expect(await listSkillSources(deps)).toHaveLength(1);

    // 相对路径 / 不存在路径 → SKILL_SOURCE_INVALID
    await expect(
      addSkillSource({ type: "local", path: "relative/dir" }, deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
    await expect(
      addSkillSource({ type: "local", path: join(storeDir, "nope") }, deps),
    ).rejects.toMatchObject({ code: "SKILL_SOURCE_INVALID" });
  });

  it("adds git source with branch", async () => {
    const deps = { settingsStore: store };
    const { source } = await addSkillSource({ type: "git", repo: "org/repo", branch: "dev" }, deps);
    expect(source.type).toBe("git");
    expect(source.repo).toBe("org/repo");
    expect(source.branch).toBe("dev");
  });
});

describe("handleSkillRoutes", () => {
  it("GET /api/skills/search returns 200", async () => {
    setFetch({ ok: true, status: 200, json: async () => ({ skills: [] }) });
    const url = new URL("http://x/api/skills/search?q=tdd");
    const res = await handleSkillRoutes(new Request(url), url, { settingsStore: store });
    expect(res?.status).toBe(200);
  });

  it("POST /api/skills/install invalid source → 400", async () => {
    const url = new URL("http://x/api/skills/install");
    const req = new Request(url, {
      method: "POST",
      body: JSON.stringify({ source: "../etc", skillId: "tdd", agent: "claude-code" }),
    });
    const res = await handleSkillRoutes(req, url, { settingsStore: store });
    expect(res?.status).toBe(400);
  });

  it("POST /api/skills/install 成功 → 202 + taskId；后台完成 registry 终态 done", async () => {
    const home = await mkdtemp(join(tmpdir(), "ar-install-route-"));
    try {
      const skillDir = join(home, ".claude", "skills", "tdd");
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, "SKILL.md"), "---\nname: tdd\n---\ntdd");
      runSkillsCommand.mockImplementation(async (args) => {
        if (args[0] === "add") return { exitCode: 0, stdout: "", stderr: "" };
        throw new Error("unexpected runSkillsCommand call");
      });
      const url = new URL("http://x/api/skills/install");
      const req = new Request(url, {
        method: "POST",
        body: JSON.stringify({
          source: "mattpocock/skills",
          skillId: "tdd",
          agent: "claude-code",
        }),
      });
      const res = await handleSkillRoutes(req, url, {
        settingsStore: store,
        skillsHome: home,
      });
      expect(res?.status).toBe(202);
      const body = (await res?.json()) as { taskId: string; status: string };
      expect(body.status).toBe("running");
      expect(body.taskId).toBeTruthy();
      // 后台 runInstallTask 是 fire-and-forget，轮询 registry 到终态
      const task = skillTaskRegistry.get(body.taskId);
      expect(task).toBeDefined();
      for (let i = 0; i < 50 && task!.status === "running"; i++) {
        await new Promise<void>((r) => setTimeout(r, 10));
      }
      expect(task!.status).toBe("done");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("POST /api/skills/install 并发去重 → 同 dedupKey 返同 taskId（joined）", async () => {
    runSkillsCommand.mockImplementation(
      async () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ exitCode: 0, stdout: "", stderr: "" }), 100),
        ),
    );
    const url = new URL("http://x/api/skills/install");
    const makeReq = () =>
      new Request(url, {
        method: "POST",
        body: JSON.stringify({ source: "a/b", skillId: "tdd", agent: "claude-code" }),
      });
    const [r1, r2] = await Promise.all([
      handleSkillRoutes(makeReq(), url, { settingsStore: store }),
      handleSkillRoutes(makeReq(), url, { settingsStore: store }),
    ]);
    const b1 = (await r1?.json()) as { taskId: string };
    const b2 = (await r2?.json()) as { taskId: string };
    expect(b1.taskId).toBe(b2.taskId); // 去重命中，复用同 taskId
  });

  it("POST /api/skills/sources adds source → 201", async () => {
    const url = new URL("http://x/api/skills/sources");
    const req = new Request(url, {
      method: "POST",
      body: JSON.stringify({ repo: "foo/bar" }),
    });
    const res = await handleSkillRoutes(req, url, { settingsStore: store });
    expect(res?.status).toBe(201);
    const body = (await res?.json()) as { source: { repo: string } };
    expect(body.source.repo).toBe("foo/bar");
  });

  it("unmatched route → undefined", async () => {
    const url = new URL("http://x/api/skills/unknown");
    const res = await handleSkillRoutes(new Request(url), url, { settingsStore: store });
    expect(res).toBeUndefined();
  });
});

describe("project scope skills", () => {
  let projectsRoot: string;
  beforeEach(async () => {
    projectsRoot = await mkdtemp(join(tmpdir(), "ar-skill-proj-"));
  });
  afterEach(async () => {
    await rm(projectsRoot, { recursive: true, force: true });
  });

  async function makeProject(name: string): Promise<string> {
    const dir = join(projectsRoot, name);
    await mkdir(dir, { recursive: true });
    return dir;
  }
  // 模拟 skills CLI 项目 scope 写入：<projectsRoot>/<proj>/.claude/skills/<name>/SKILL.md
  async function writeProjectSkill(proj: string, skillName: string): Promise<void> {
    const dir = join(projectsRoot, proj, ".claude", "skills", skillName);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: ${skillName}\n---\n# ${skillName}`);
  }

  it("matchProjectSkillPath 解析 5 action + 拒绝越界", () => {
    expect(matchProjectSkillPath("/api/projects/proj1/skills")).toEqual({
      projectName: "proj1",
      action: "list",
    });
    expect(matchProjectSkillPath("/api/projects/proj1/skills/install")?.action).toBe("install");
    expect(matchProjectSkillPath("/api/projects/proj1/skills/uninstall")?.action).toBe("uninstall");
    expect(matchProjectSkillPath("/api/projects/proj1/skills/update")?.action).toBe("update");
    expect(matchProjectSkillPath("/api/projects/proj1/skills/preview")?.action).toBe("preview");
    expect(matchProjectSkillPath("/api/projects/proj1/skills/file")?.action).toBe("file");
    // disable/enable 分发（security review 批6：tail 曾漏分支 → 端点 404 死代码）
    expect(matchProjectSkillPath("/api/projects/proj1/skills/disable")?.action).toBe("disable");
    expect(matchProjectSkillPath("/api/projects/proj1/skills/enable")?.action).toBe("enable");
    // 全局 skill 路由不匹配项目段
    expect(matchProjectSkillPath("/api/skills/install")).toBeUndefined();
    // 项目名含 `/`（越界）→ undefined
    expect(matchProjectSkillPath("/api/projects/a/b/skills")).toBeUndefined();
    // URL-encoded 项目名
    expect(matchProjectSkillPath("/api/projects/proj%201/skills")?.projectName).toBe("proj 1");
  });

  it("listInstalledSkills reads project .claude/skills with scope=project", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "tdd");
    const res = await listInstalledSkills("claude-code", store, join(projectsRoot, "proj1"));
    expect(res.skills.map((s) => s.name)).toEqual(["tdd"]);
    expect(res.skills[0].scope).toBe("project");
  });

  it("listInstalledSkills project: manageable 由 skills-lock.json 决定（有锁=true/手写=false）", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "sourced"); // 有源（锁有记录）
    await writeProjectSkill("proj1", "handwritten"); // 手写（锁无记录）
    // 项目锁：只 sourced 有记录（模拟 skills CLI 装 sourced 时写入；手写 skill 不写锁）。
    await writeFile(
      join(projectsRoot, "proj1", "skills-lock.json"),
      JSON.stringify({
        version: 1,
        skills: {
          sourced: {
            source: "owner/repo",
            sourceType: "github",
            skillPath: "skills/sourced/SKILL.md",
          },
        },
      }),
    );
    const res = await listInstalledSkills("claude-code", store, join(projectsRoot, "proj1"));
    const byName = Object.fromEntries(res.skills.map((s) => [s.name, s]));
    expect(byName.sourced.manageable).toBe(true);
    expect(byName.handwritten.manageable).toBe(false);
    // 来源 slug 随锁记录（09 列表副行「描述 · 来源」）；手写无锁记录 → 缺省（前端显示本地）。
    expect(byName.sourced.source).toBe("owner/repo");
    expect(byName.handwritten.source).toBeUndefined();
  });

  it("listInstalledSkills project: 锁缺失/损坏 → 全部 manageable=false（list 容错不抛）", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "tdd");
    // 不写锁文件 → 缺失 = 空集
    const noLock = await listInstalledSkills("claude-code", store, join(projectsRoot, "proj1"));
    expect(noLock.skills[0].manageable).toBe(false);

    // 写损坏锁 → 容错空集，不抛
    await writeFile(join(projectsRoot, "proj1", "skills-lock.json"), "{not valid json");
    const corrupt = await listInstalledSkills("claude-code", store, join(projectsRoot, "proj1"));
    expect(corrupt.skills[0].manageable).toBe(false);
  });

  it("executeInstall project: argv 无 --global + cwd=projectRoot + scope=project", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "tdd"); // 模拟 CLI 写入；readback 走 FS 直读
    runSkillsCommand.mockImplementation(async (args) => {
      if (args[0] === "add") return { exitCode: 0, stdout: "", stderr: "" };
      throw new Error("unexpected runSkillsCommand call (readback should be FS)");
    });
    const skill = await executeInstall(
      { source: "a/b", skillId: "tdd", agent: "claude-code" },
      store,
      { projectsRoot, projectKey: "proj1" },
    );
    const [args, opts] = runSkillsCommand.mock.calls[0];
    expect(args).toEqual(["add", "a/b@tdd", "--agent", "claude-code", "--yes"]); // 无 --global
    expect(opts?.cwd).toBe(join(projectsRoot, "proj1"));
    expect(skill.scope).toBe("project");
  });

  it("uninstallSkill project: argv 无 --global + cwd=projectRoot", async () => {
    await makeProject("proj1");
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    await uninstallSkill({ name: "tdd", agent: "claude-code" }, store, {
      projectsRoot,
      projectKey: "proj1",
    });
    const [args, opts] = runSkillsCommand.mock.calls[0];
    expect(args).toEqual(["remove", "tdd", "--agent", "claude-code", "--yes"]);
    expect(opts?.cwd).toBe(join(projectsRoot, "proj1"));
  });

  it("handleSkillRoutes GET project /skills → list（scope=project）", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "tdd");
    const url = new URL("http://x/api/projects/proj1/skills?agent=claude-code");
    const res = await handleSkillRoutes(new Request(url), url, {
      settingsStore: store,
      projectsRoot,
    });
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as { skills: { scope: string }[] };
    expect(body.skills[0].scope).toBe("project");
  });

  it("handleSkillRoutes POST project /skills/install → 202 + 后台 done", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "tdd");
    runSkillsCommand.mockImplementation(async (args) => {
      if (args[0] === "add") return { exitCode: 0, stdout: "", stderr: "" };
      throw new Error("unexpected");
    });
    const url = new URL("http://x/api/projects/proj1/skills/install");
    const req = new Request(url, {
      method: "POST",
      body: JSON.stringify({ source: "a/b", skillId: "tdd", agent: "claude-code" }),
    });
    const res = await handleSkillRoutes(req, url, { settingsStore: store, projectsRoot });
    expect(res?.status).toBe(202);
    const body = (await res?.json()) as { taskId: string; status: string };
    expect(body.status).toBe("running");
    const task = skillTaskRegistry.get(body.taskId);
    expect(task).toBeDefined();
    for (let i = 0; i < 50 && task!.status === "running"; i++) {
      await new Promise<void>((r) => setTimeout(r, 10));
    }
    expect(task!.status).toBe("done");
  });

  it("项目 install 去重 + 跨项目隔离（dedupKey 项目前缀）", async () => {
    await makeProject("proj1");
    await makeProject("proj2");
    await writeProjectSkill("proj1", "tdd");
    await writeProjectSkill("proj2", "tdd");
    runSkillsCommand.mockImplementation(
      async () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ exitCode: 0, stdout: "", stderr: "" }), 100),
        ),
    );
    const makeReq = (proj: string) =>
      new Request(`http://x/api/projects/${proj}/skills/install`, {
        method: "POST",
        body: JSON.stringify({ source: "a/b", skillId: "tdd", agent: "claude-code" }),
      });
    const deps = { settingsStore: store, projectsRoot };
    // 同 proj1 两次 → 同 taskId（去重命中）
    const [r1a, r1b] = await Promise.all([
      handleSkillRoutes(
        makeReq("proj1"),
        new URL("http://x/api/projects/proj1/skills/install"),
        deps,
      ),
      handleSkillRoutes(
        makeReq("proj1"),
        new URL("http://x/api/projects/proj1/skills/install"),
        deps,
      ),
    ]);
    const b1a = (await r1a?.json()) as { taskId: string };
    const b1b = (await r1b?.json()) as { taskId: string };
    expect(b1a.taskId).toBe(b1b.taskId);
    // proj2 同 source/skillId → 不同 taskId（跨项目隔离，dedupKey 项目前缀生效）
    const r2 = await handleSkillRoutes(
      makeReq("proj2"),
      new URL("http://x/api/projects/proj2/skills/install"),
      deps,
    );
    const b2 = (await r2?.json()) as { taskId: string };
    expect(b2.taskId).not.toBe(b1a.taskId);
  });

  it("handleSkillRoutes project 未知项目 → 404", async () => {
    const url = new URL("http://x/api/projects/nope/skills?agent=claude-code");
    const res = await handleSkillRoutes(new Request(url), url, {
      settingsStore: store,
      projectsRoot,
    });
    expect(res?.status).toBe(404);
  });

  it("handleSkillRoutes POST project /skills/install 未知项目 → 同步 404（不进后台）", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const url = new URL("http://x/api/projects/nope/skills/install");
    const req = new Request(url, {
      method: "POST",
      body: JSON.stringify({ source: "a/b", skillId: "tdd", agent: "claude-code" }),
    });
    const res = await handleSkillRoutes(req, url, { settingsStore: store, projectsRoot });
    expect(res?.status).toBe(404);
    expect(runSkillsCommand).not.toHaveBeenCalled(); // 项目校验拦截，未 spawn CLI
  });

  it("handleSkillRoutes POST project /skills/uninstall 未知项目 → 同步 404", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const url = new URL("http://x/api/projects/nope/skills/uninstall");
    const req = new Request(url, {
      method: "POST",
      body: JSON.stringify({ name: "tdd", agent: "claude-code" }),
    });
    const res = await handleSkillRoutes(req, url, { settingsStore: store, projectsRoot });
    expect(res?.status).toBe(404);
    expect(runSkillsCommand).not.toHaveBeenCalled();
  });

  it("handleSkillRoutes project /skills/file 读项目技能文本文件（越界 400）", async () => {
    await makeProject("proj1");
    await writeProjectSkill("proj1", "tdd");
    const dir = join(projectsRoot, "proj1", ".claude", "skills", "tdd");
    await mkdir(join(dir, "references"), { recursive: true });
    await writeFile(join(dir, "references", "api.md"), "# API");
    const deps = { settingsStore: store, projectsRoot };

    const okUrl = new URL(
      "http://x/api/projects/proj1/skills/file?name=tdd&agent=claude-code&path=references%2Fapi.md",
    );
    const okRes = await handleSkillRoutes(new Request(okUrl), okUrl, deps);
    expect(okRes?.status).toBe(200);
    expect(await okRes!.json()).toEqual({ path: "references/api.md", content: "# API" });

    const badUrl = new URL(
      "http://x/api/projects/proj1/skills/file?name=tdd&agent=claude-code&path=..%2Fx.md",
    );
    const badRes = await handleSkillRoutes(new Request(badUrl), badUrl, deps);
    expect(badRes?.status).toBe(400);
  });

  it("handleSkillRoutes project 路由但 deps 缺 projectsRoot → undefined（不处理）", async () => {
    const url = new URL("http://x/api/projects/proj1/skills?agent=claude-code");
    const res = await handleSkillRoutes(new Request(url), url, { settingsStore: store });
    expect(res).toBeUndefined();
  });
});
