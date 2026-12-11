import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as skillProcess from "./skill-process";
import { skillTaskRegistry } from "./skill-tasks";

type CmdResult = { exitCode: number; stdout: string; stderr: string };
type SkillDeps = { skillsHome: string };

// mock skill-process 的 spawn 执行；skill-update 的纯逻辑 + skill-market 的 FS 直读保留真值。
const runSkillsCommand = mock<(args: string[], opts?: unknown) => Promise<CmdResult>>();

mock.module("./skill-process", () => ({
  ...skillProcess,
  runSkillsCommand,
}));

const {
  checkSkillUpdates,
  executeUpdate,
  handleSkillUpdateRoutes,
  previewMarketSkill,
  previewMarketSkillFile,
} = await import("./skill-update");

let home: string;
let deps: SkillDeps;
let originalFetch: typeof globalThis.fetch;

beforeEach(async () => {
  runSkillsCommand.mockReset();
  home = await mkdtemp(join(tmpdir(), "ar-skill-up-"));
  deps = { skillsHome: home }; // 顶层求值拿不到 home，必须在 beforeEach 内赋值
  originalFetch = globalThis.fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await rm(home, { recursive: true, force: true });
  skillTaskRegistry.clear();
});

/** 在临时 home 下造一个 installed skill：{home}/.claude/skills/<name>/SKILL.md */
async function makeInstalledSkill(name: string): Promise<void> {
  const dir = join(home, ".claude", "skills", name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\n---\n# ${name}\n`);
}

/** 写 lock 文件：{home}/.agents/.skill-lock.json */
async function writeLock(skills: Record<string, unknown>): Promise<void> {
  const dir = join(home, ".agents");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".skill-lock.json"), JSON.stringify({ version: 1, skills }));
}

/** mock GitHub API：repo 端点返回 default_branch，trees 端点返回 tree 数组，
 *  raw.githubusercontent.com 返回 rawContent 正文（市场远端预览链路）。 */
function setGithub({
  branch = "main",
  trees = [] as Array<{ path: string; type: string; sha: string; size?: number }>,
  repoStatus = 200,
  treeStatus = 200,
  rawContent = "",
  rawStatus = 200,
  rawContentLength,
}: {
  branch?: string;
  trees?: Array<{ path: string; type: string; sha: string; size?: number }>;
  repoStatus?: number;
  treeStatus?: number;
  rawContent?: string;
  rawStatus?: number;
  /** 覆盖 content-length 头（超限路径测试用，正文不必真造 512KB）。 */
  rawContentLength?: number;
} = {}): void {
  globalThis.fetch = mock((url: string | URL) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) {
      const headers = new Headers({
        "content-length": String(rawContentLength ?? rawContent.length),
      });
      return Promise.resolve({
        ok: rawStatus >= 200 && rawStatus < 300,
        status: rawStatus,
        headers,
        text: async () => rawContent,
      });
    }
    if (u.includes("/git/trees/")) {
      return Promise.resolve({
        ok: treeStatus >= 200 && treeStatus < 300,
        status: treeStatus,
        json: async () => ({ tree: trees }),
      });
    }
    return Promise.resolve({
      ok: repoStatus >= 200 && repoStatus < 300,
      status: repoStatus,
      json: async () => ({ default_branch: branch }),
    });
  }) as unknown as typeof globalThis.fetch;
}

function lockEntry(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    source: "vercel-labs/agent-skills",
    sourceType: "github",
    sourceUrl: "https://github.com/vercel-labs/agent-skills.git",
    skillPath: "skills/react-best-practices/SKILL.md",
    skillFolderHash: "abc123def456",
    installedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 构造 JSON body Request（handleSkillUpdateRoutes 测试共用）。 */
function req(method: string, pathname: string, body?: unknown): Request {
  return new Request(`http://x${pathname}`, {
    method,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
  });
}

describe("checkSkillUpdates", () => {
  it("marks hand-written skill (no lock record) as not manageable", async () => {
    await makeInstalledSkill("handmade");
    await writeLock({}); // 空 lock：无第三方
    const res = await checkSkillUpdates("claude-code", deps);
    expect(res.updates).toEqual([{ name: "handmade", hasUpdate: false, manageable: false }]);
  });

  it("marks no-update when remote tree SHA equals lock hash", async () => {
    await makeInstalledSkill("vercel-react-best-practices");
    await writeLock({
      "vercel-react-best-practices": lockEntry({ skillFolderHash: "abc123def456" }),
    });
    setGithub({
      trees: [{ path: "skills/react-best-practices", type: "tree", sha: "abc123def456" }],
    });
    const res = await checkSkillUpdates("claude-code", deps);
    expect(res.updates).toEqual([
      {
        name: "vercel-react-best-practices",
        hasUpdate: false,
        manageable: true,
        sourceType: "github",
        sourceUrl: "https://github.com/vercel-labs/agent-skills.git",
      },
    ]);
  });

  it("marks hasUpdate when remote tree SHA differs", async () => {
    await makeInstalledSkill("vercel-react-best-practices");
    await writeLock({
      "vercel-react-best-practices": lockEntry({ skillFolderHash: "oldhash111" }),
    });
    setGithub({
      trees: [{ path: "skills/react-best-practices", type: "tree", sha: "newhash222" }],
    });
    const res = await checkSkillUpdates("claude-code", deps);
    expect(res.updates[0]).toMatchObject({
      name: "vercel-react-best-practices",
      hasUpdate: true,
      manageable: true,
    });
  });

  it("safe-degrades (hasUpdate=false) when folder missing in remote tree", async () => {
    await makeInstalledSkill("moved-skill");
    await writeLock({
      "moved-skill": lockEntry({
        skillPath: "skills/old-location/SKILL.md",
        skillFolderHash: "abc",
      }),
    });
    setGithub({ trees: [] }); // 远端无该目录
    const res = await checkSkillUpdates("claude-code", deps);
    expect(res.updates[0]).toMatchObject({
      name: "moved-skill",
      hasUpdate: false,
      manageable: true,
    });
  });

  it("degrades per-repo on GitHub failure without throwing", async () => {
    await makeInstalledSkill("a");
    await writeLock({ a: lockEntry({}) });
    setGithub({ repoStatus: 403 });
    const res = await checkSkillUpdates("claude-code", deps);
    expect(res.updates[0]).toMatchObject({ name: "a", hasUpdate: false, manageable: true });
  });

  it("groups same-repo skills into one tree call (2 fetches total)", async () => {
    await makeInstalledSkill("skill-one");
    await makeInstalledSkill("skill-two");
    await writeLock({
      "skill-one": lockEntry({ skillPath: "skills/one/SKILL.md", skillFolderHash: "h1" }),
      "skill-two": lockEntry({ skillPath: "skills/two/SKILL.md", skillFolderHash: "h2" }),
    });
    setGithub({
      trees: [
        { path: "skills/one", type: "tree", sha: "h1" },
        { path: "skills/two", type: "tree", sha: "h2" },
      ],
    });
    await checkSkillUpdates("claude-code", deps);
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>;
    expect(fetchMock.mock.calls.length).toBe(2); // 1 repo + 1 tree（共享）
  });

  it("marks local / non-github source as not manageable", async () => {
    await makeInstalledSkill("local-skill");
    await writeLock({
      "local-skill": lockEntry({ sourceType: "local", sourceUrl: "", skillPath: "" }),
    });
    const res = await checkSkillUpdates("claude-code", deps);
    expect(res.updates[0]).toMatchObject({
      name: "local-skill",
      manageable: false,
      sourceType: "local",
    });
  });

  it("throws SKILL_UPDATE_CHECK_FAILED on corrupt lock JSON", async () => {
    await makeInstalledSkill("a");
    const dir = join(home, ".agents");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, ".skill-lock.json"), "{ not json");
    await expect(checkSkillUpdates("claude-code", deps)).rejects.toThrow(/not valid JSON/);
  });
});

describe("executeUpdate", () => {
  it("runs skills update with global (no --agent) and returns name", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const name = await executeUpdate({ name: "my-skill", agent: "claude-code" }, deps);
    // update 不带 --agent：skills update --help 不支持 --agent（add 独有），带会被 commander 拒绝。
    expect(runSkillsCommand.mock.calls[0][0]).toEqual(["update", "my-skill", "--global", "--yes"]);
    expect(name).toBe("my-skill");
  });

  it("throws SKILL_UPDATE_FAILED on non-zero exit", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "boom" });
    await expect(executeUpdate({ name: "my-skill", agent: "claude-code" }, deps)).rejects.toThrow(
      /skills update failed/,
    );
  });

  it("rejects unsupported agent", async () => {
    await expect(
      executeUpdate({ name: "my-skill", agent: "unknown" as "claude-code" }, deps),
    ).rejects.toThrow(/Unsupported agent/);
  });
});

describe("previewMarketSkill（市场未装技能远端详情）", () => {
  it("tree 定位 <skillId>/SKILL.md → raw 拉正文 + frontmatter 解析", async () => {
    const urls: string[] = [];
    setGithub({
      branch: "dev",
      trees: [
        { path: "examples/nested/review/SKILL.md", type: "blob", sha: "a" },
        { path: "skills/review/SKILL.md", type: "blob", sha: "b" },
        { path: "skills/review/scripts/run.sh", type: "blob", sha: "c" },
        { path: "skills/other/SKILL.md", type: "blob", sha: "d" },
      ],
      rawContent: "---\nname: Code Review\ndescription: 逐条审\n---\n# Body\n",
    });
    const mocked = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    globalThis.fetch = ((u: string | URL) => {
      urls.push(String(u));
      return mocked(String(u)) as Promise<Response>;
    }) as unknown as typeof globalThis.fetch;

    const data = await previewMarketSkill("vercel-labs/agent-skills", "review");
    // 候选两份（examples/review、skills/review），取路径段最少者。
    const rawUrl = urls.find((u) => u.includes("raw.githubusercontent.com"));
    expect(rawUrl).toBe(
      "https://raw.githubusercontent.com/vercel-labs/agent-skills/dev/skills/review/SKILL.md",
    );
    expect(data).toEqual({
      name: "Code Review",
      description: "逐条审",
      content: "---\nname: Code Review\ndescription: 逐条审\n---\n# Body\n",
      source: "vercel-labs/agent-skills",
      // 技能目录内文件清单（相对路径；SKILL.md 首行 + 路径升序）。
      files: [
        { path: "SKILL.md", size: 0 },
        { path: "scripts/run.sh", size: 0 },
      ],
      // 技能目录相对仓库根（清单即相对它；文件预览端点靠它还原仓库路径）。
      skillDir: "skills/review",
    });
  });

  it("frontmatter 缺 name → 回落 skillId", async () => {
    setGithub({
      trees: [{ path: "review/SKILL.md", type: "blob", sha: "a" }],
      rawContent: "# 无 frontmatter\n",
    });
    const data = await previewMarketSkill("o/r", "review");
    expect(data.name).toBe("review");
    expect(data.description).toBeUndefined();
  });

  it("仓库内无 SKILL.md → SKILL_PREVIEW_UNSUPPORTED（友好降级）", async () => {
    setGithub({ trees: [{ path: "README.md", type: "blob", sha: "a" }] });
    await expect(previewMarketSkill("o/r", "review")).rejects.toMatchObject({
      code: "SKILL_PREVIEW_UNSUPPORTED",
    });
  });

  it("根 SKILL.md fallback（repo 即技能）→ 命中仓库根并给出根级清单", async () => {
    const urls: string[] = [];
    setGithub({
      trees: [
        { path: "SKILL.md", type: "blob", sha: "a", size: 100 },
        { path: "README.md", type: "blob", sha: "b", size: 20 },
        { path: "assets/logo.png", type: "blob", sha: "c", size: 5000 },
      ],
      rawContent: "# root skill\n",
    });
    const mocked = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    globalThis.fetch = ((u: string | URL) => {
      urls.push(String(u));
      return mocked(String(u)) as Promise<Response>;
    }) as unknown as typeof globalThis.fetch;

    const data = await previewMarketSkill("bowen31337/apple-design", "apple-design");
    expect(urls.find((u) => u.includes("raw.githubusercontent.com"))).toBe(
      "https://raw.githubusercontent.com/bowen31337/apple-design/main/SKILL.md",
    );
    // 排序：SKILL.md 首行，其余 localeCompare（大小写不敏感 collation：assets 在 README 前）。
    expect(data.files).toEqual([
      { path: "SKILL.md", size: 100 },
      { path: "assets/logo.png", size: 5000 },
      { path: "README.md", size: 20 },
    ]);
  });

  it("全仓唯一 SKILL.md fallback（市场 id 与目录名不一致）→ 命中该文件", async () => {
    setGithub({
      trees: [
        { path: "packages/some-skill/SKILL.md", type: "blob", sha: "a", size: 10 },
        { path: "packages/some-skill/references/x.md", type: "blob", sha: "b", size: 5 },
      ],
      rawContent: "# fallback\n",
    });
    const data = await previewMarketSkill("o/r", "apple-design");
    expect(data.files).toEqual([
      { path: "SKILL.md", size: 10 },
      { path: "references/x.md", size: 5 },
    ]);
  });

  it("非 GitHub 源（owner 含点 = 市场域名）→ SKILL_PREVIEW_UNSUPPORTED 且零网络", async () => {
    let called = false;
    globalThis.fetch = (() => {
      called = true;
      return Promise.reject(new Error("should not fetch"));
    }) as unknown as typeof globalThis.fetch;
    await expect(
      previewMarketSkill("smithery.ai/apple-design", "apple-design"),
    ).rejects.toMatchObject({ code: "SKILL_PREVIEW_UNSUPPORTED" });
    expect(called).toBe(false);
  });

  it("repo 不可达 → SKILL_PREVIEW_UNSUPPORTED（不泄漏 update-check 错误码）", async () => {
    setGithub({ repoStatus: 404 });
    await expect(previewMarketSkill("o/r", "review")).rejects.toMatchObject({
      code: "SKILL_PREVIEW_UNSUPPORTED",
    });
  });

  it("非法 source / skillId → SKILL_SOURCE_INVALID（不发起网络）", async () => {
    setGithub({});
    await expect(previewMarketSkill("../../etc", "review")).rejects.toThrow(/Invalid skill source/);
    await expect(previewMarketSkill("o/r", "..")).rejects.toThrow(/Invalid skill id/);
    await expect(previewMarketSkill("", "review")).rejects.toThrow(/Invalid skill input/);
  });

  it("raw 404 → SKILL_MARKET_FETCH_FAILED", async () => {
    setGithub({
      trees: [{ path: "review/SKILL.md", type: "blob", sha: "a" }],
      rawStatus: 404,
    });
    await expect(previewMarketSkill("o/r", "review")).rejects.toThrow(/raw returned 404/);
  });

  it("content-length 超 512KB → SKILL_PREVIEW_FAILED（不读正文）", async () => {
    setGithub({
      trees: [{ path: "review/SKILL.md", type: "blob", sha: "a" }],
      rawContent: "small",
      rawContentLength: 600 * 1024,
    });
    await expect(previewMarketSkill("o/r", "review")).rejects.toThrow(/too large/);
  });

  it("GET /api/skills/market-preview 分发：200 数据 / 400 非法 / 404 未找到", async () => {
    setGithub({
      trees: [{ path: "review/SKILL.md", type: "blob", sha: "a" }],
      rawContent: "---\nname: R\n---\n",
    });
    const okRes = await handleSkillUpdateRoutes(
      req("GET", "/api/skills/market-preview?source=o%2Fr&skillId=review"),
      new URL("http://x/api/skills/market-preview?source=o%2Fr&skillId=review"),
      deps,
    );
    expect(okRes?.status).toBe(200);
    expect(await okRes!.json()).toEqual({
      name: "R",
      content: "---\nname: R\n---\n",
      source: "o/r",
      files: [{ path: "SKILL.md", size: 0 }],
      skillDir: "review",
    });

    const badRes = await handleSkillUpdateRoutes(
      req("GET", "/api/skills/market-preview?source=..%2F..&skillId=review"),
      new URL("http://x/api/skills/market-preview?source=..%2F..&skillId=review"),
      deps,
    );
    expect(badRes?.status).toBe(400);

    setGithub({ trees: [] });
    const missRes = await handleSkillUpdateRoutes(
      req("GET", "/api/skills/market-preview?source=o%2Fr&skillId=review"),
      new URL("http://x/api/skills/market-preview?source=o%2Fr&skillId=review"),
      deps,
    );
    expect(missRes?.status).toBe(404);
  });
});

describe("previewMarketSkillFile（市场技能单文件预览）", () => {
  it("skillDir 前缀 + 清单相对路径 → 拼回仓库真实路径（raw HEAD 直连，0 次 GitHub API）", async () => {
    const urls: string[] = [];
    setGithub({ rawContent: "# api reference\n" });
    const mocked = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    globalThis.fetch = ((u: string | URL) => {
      urls.push(String(u));
      return mocked(String(u)) as Promise<Response>;
    }) as unknown as typeof globalThis.fetch;

    // 真实调用形状（detail 页契约）：path = 清单相对路径（相对技能目录），dir = preview 返回的 skillDir。
    const data = await previewMarketSkillFile("o/r", "references/api.md", "skills/review");
    expect(urls).toEqual([
      "https://raw.githubusercontent.com/o/r/HEAD/skills/review/references/api.md",
    ]);
    expect(data).toEqual({ path: "references/api.md", content: "# api reference\n" });
  });

  it("无 skillDir（仓库根技能）→ 路径原样拼仓库根", async () => {
    const urls: string[] = [];
    setGithub({ rawContent: "# root skill\n" });
    const mocked = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    globalThis.fetch = ((u: string | URL) => {
      urls.push(String(u));
      return mocked(String(u)) as Promise<Response>;
    }) as unknown as typeof globalThis.fetch;

    const data = await previewMarketSkillFile("o/r", "references/api.md");
    expect(urls).toEqual(["https://raw.githubusercontent.com/o/r/HEAD/references/api.md"]);
    expect(data).toEqual({ path: "references/api.md", content: "# root skill\n" });
  });

  it("路径穿越 / 绝对路径 / 反斜杠 → SKILL_SOURCE_INVALID（不发起网络）", async () => {
    setGithub({ rawContent: "x" });
    await expect(previewMarketSkillFile("o/r", "../etc/passwd")).rejects.toThrow(
      /Invalid skill file path/,
    );
    await expect(previewMarketSkillFile("o/r", "/etc/passwd")).rejects.toThrow(
      /Invalid skill file path/,
    );
    await expect(previewMarketSkillFile("o/r", "a\\b.md")).rejects.toThrow(
      /Invalid skill file path/,
    );
  });

  it("非文本扩展名 → SKILL_PREVIEW_FAILED", async () => {
    setGithub({ rawContent: "x" });
    await expect(previewMarketSkillFile("o/r", "assets/logo.png")).rejects.toMatchObject({
      code: "SKILL_PREVIEW_FAILED",
    });
  });

  it("非 GitHub 源 → SKILL_PREVIEW_UNSUPPORTED", async () => {
    setGithub({ rawContent: "x" });
    await expect(previewMarketSkillFile("smithery.ai/x", "a.md")).rejects.toMatchObject({
      code: "SKILL_PREVIEW_UNSUPPORTED",
    });
  });

  it("GET /api/skills/market-file 分发：200 / 400 非法路径", async () => {
    setGithub({ rawContent: "hello" });
    const path = "/api/skills/market-file?source=o%2Fr&path=skills%2Freview%2Freferences%2Fapi.md";
    const okRes = await handleSkillUpdateRoutes(req("GET", path), new URL(`http://x${path}`), deps);
    expect(okRes?.status).toBe(200);
    expect(await okRes!.json()).toEqual({
      path: "skills/review/references/api.md",
      content: "hello",
    });

    const badPath = "/api/skills/market-file?source=o%2Fr&path=..%2Fsecret.md";
    const badRes = await handleSkillUpdateRoutes(
      req("GET", badPath),
      new URL(`http://x${badPath}`),
      deps,
    );
    expect(badRes?.status).toBe(400);
  });
});

describe("handleSkillUpdateRoutes", () => {
  it("dispatches POST updates → 202 任务链；后台完成 done 帧带 updates", async () => {
    await makeInstalledSkill("handmade");
    // 写 lock + mock 远端 tree SHA 不同 → 后台真实走 GitHub 比对路径（无 lock 时
    // checkSkillUpdates 对无锁条目 continue，setGithub 完全惰性、只测 no-lock 快路径）。
    await writeLock({ handmade: lockEntry({ skillFolderHash: "oldhash111" }) });
    setGithub({
      trees: [{ path: "skills/react-best-practices", type: "tree", sha: "newhash222" }],
    });
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/skills/updates", { agent: "claude-code" }),
      new URL("http://x/api/skills/updates"),
      deps,
    );
    expect(res?.status).toBe(202);
    const body = (await res!.json()) as { taskId: string; status: string };
    expect(body.status).toBe("running");
    const task = skillTaskRegistry.get(body.taskId);
    for (let i = 0; i < 50 && task!.status === "running"; i++) {
      await new Promise<void>((r) => setTimeout(r, 10));
    }
    expect(task!.status).toBe("done");
    expect(task!.result?.updates).toEqual([
      {
        name: "handmade",
        hasUpdate: true,
        manageable: true,
        sourceType: "github",
        sourceUrl: "https://github.com/vercel-labs/agent-skills.git",
      },
    ]);
    skillTaskRegistry.clear();
  });

  it("POST updates 同 agent 进行中 → joined 复用 taskId（去重）", async () => {
    await makeInstalledSkill("handmade");
    // lock + repo group 真实存在，GitHub fetch 挂起 → 后台任务钉在 running，joined 断言
    // 不靠调度运气（无 lock 时任务会瞬间 finish，第二次 POST 拿到新 taskId）。
    await writeLock({ handmade: lockEntry({}) });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof _input === "string" ? _input : String(_input);
      if (url.includes("api.github.com")) return new Promise<Response>(() => {}); // 挂起
      return originalFetch(_input as RequestInfo, init);
    }) as typeof fetch;
    try {
      const r1 = await handleSkillUpdateRoutes(
        req("POST", "/api/skills/updates", { agent: "claude-code" }),
        new URL("http://x/api/skills/updates"),
        deps,
      );
      const b1 = (await r1!.json()) as { taskId: string };
      const r2 = await handleSkillUpdateRoutes(
        req("POST", "/api/skills/updates", { agent: "claude-code" }),
        new URL("http://x/api/skills/updates"),
        deps,
      );
      const b2 = (await r2!.json()) as { taskId: string };
      expect(b2.taskId).toBe(b1.taskId);
    } finally {
      globalThis.fetch = originalFetch;
      skillTaskRegistry.clear();
    }
  });

  it("POST updates 非法 agent → 400 不进后台", async () => {
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/skills/updates", { agent: "unknown" }),
      new URL("http://x/api/skills/updates"),
      deps,
    );
    expect(res?.status).toBe(400);
  });

  it("dispatches POST update → 202 + taskId；后台完成 registry 终态 done", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/skills/update", { name: "s", agent: "claude-code" }),
      new URL("http://x/api/skills/update"),
      deps,
    );
    expect(res?.status).toBe(202);
    const body = (await res!.json()) as { taskId: string; status: string };
    expect(body.status).toBe("running");
    expect(body.taskId).toBeTruthy();
    const task = skillTaskRegistry.get(body.taskId);
    expect(task).toBeDefined();
    for (let i = 0; i < 50 && task!.status === "running"; i++) {
      await new Promise<void>((r) => setTimeout(r, 10));
    }
    expect(task!.status).toBe("done");
  });

  it("POST update 失败 → 202 + taskId；后台 registry 终态 failed", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "boom" });
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/skills/update", { name: "s", agent: "claude-code" }),
      new URL("http://x/api/skills/update"),
      deps,
    );
    expect(res?.status).toBe(202);
    const body = (await res!.json()) as { taskId: string };
    const task = skillTaskRegistry.get(body.taskId);
    for (let i = 0; i < 50 && task!.status === "running"; i++) {
      await new Promise<void>((r) => setTimeout(r, 10));
    }
    expect(task!.status).toBe("failed");
    expect(task!.error?.code).toBe("SKILL_UPDATE_FAILED");
  });

  it("returns undefined for unmatched path", async () => {
    const res = await handleSkillUpdateRoutes(
      req("GET", "/api/skills/installed"),
      new URL("http://x/api/skills/installed"),
      deps,
    );
    expect(res).toBeUndefined();
  });
});

describe("project scope update", () => {
  let projectsRoot: string;
  beforeEach(async () => {
    projectsRoot = await mkdtemp(join(tmpdir(), "ar-skill-up-proj-"));
  });
  afterEach(async () => {
    await rm(projectsRoot, { recursive: true, force: true });
  });

  async function makeProject(name: string): Promise<void> {
    await mkdir(join(projectsRoot, name), { recursive: true });
  }

  it("executeUpdate project: argv -p + cwd=projectRoot（无 --agent）", async () => {
    await makeProject("proj1");
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const name = await executeUpdate(
      { name: "tdd", agent: "claude-code" },
      { skillsHome: home },
      { projectsRoot, projectKey: "proj1" },
    );
    const call = runSkillsCommand.mock.calls[0] as [string[], { cwd?: string }];
    expect(call[0]).toEqual(["update", "tdd", "-p", "--yes"]);
    expect(call[1]?.cwd).toBe(join(projectsRoot, "proj1"));
    expect(name).toBe("tdd");
  });

  it("handleSkillUpdateRoutes project POST /skills/update → 202 + 后台 done", async () => {
    await makeProject("proj1");
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/projects/proj1/skills/update", { name: "tdd", agent: "claude-code" }),
      new URL("http://x/api/projects/proj1/skills/update"),
      { skillsHome: home, projectsRoot },
    );
    expect(res?.status).toBe(202);
    const body = (await res?.json()) as { taskId: string; status: string };
    expect(body.status).toBe("running");
    const task = skillTaskRegistry.get(body.taskId);
    for (let i = 0; i < 50 && task!.status === "running"; i++) {
      await new Promise<void>((r) => setTimeout(r, 10));
    }
    expect(task!.status).toBe("done");
  });

  it("handleSkillUpdateRoutes project POST 未知项目 → 同步 404（不进后台）", async () => {
    runSkillsCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/projects/nope/skills/update", { name: "tdd", agent: "claude-code" }),
      new URL("http://x/api/projects/nope/skills/update"),
      { skillsHome: home, projectsRoot },
    );
    expect(res?.status).toBe(404);
    expect(runSkillsCommand).not.toHaveBeenCalled();
  });

  it("handleSkillUpdateRoutes project POST deps 缺 projectsRoot → undefined", async () => {
    const res = await handleSkillUpdateRoutes(
      req("POST", "/api/projects/proj1/skills/update", { name: "tdd", agent: "claude-code" }),
      new URL("http://x/api/projects/proj1/skills/update"),
      { skillsHome: home },
    );
    expect(res).toBeUndefined();
  });
});
