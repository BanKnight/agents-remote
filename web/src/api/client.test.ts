import { afterEach, expect, test } from "bun:test";
import {
  ApiClientError,
  checkSkillUpdates,
  closeAgentSession,
  closeTerminalSession,
  createAgentSession,
  createProject,
  createTerminalSession,
  fetchOverview,
  fetchOverviewSubtitles,
  getAuthStatus,
  getProject,
  getProjectGitAheadBehind,
  getProjectGitFileDiff,
  listAgentSessions,
  listProjectFiles,
  listProjectGitDiff,
  listProjects,
  listTerminalSessions,
  listPinnedSessions,
  login,
  pagesServeUrl,
  pinSession,
  previewProjectFile,
  renameAgentSession,
  renameTerminalSession,
  sessionStreamUrl,
  testPresetModels,
  unpinSession,
  installProjectSkill,
  listProjectInstalledSkills,
  previewProjectSkill,
  uninstallProjectSkill,
  updateProjectSkill,
} from "./client";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("web api client checks auth status", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({ authenticated: true });
  }) as typeof fetch;

  await expect(getAuthStatus()).resolves.toBe(true);

  expect(calls[0][0]).toBe("/api/auth/me");
});

test("web api client treats unauthenticated status as false", async () => {
  globalThis.fetch = (async () =>
    Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 })) as typeof fetch;

  await expect(getAuthStatus()).resolves.toBe(false);
});

test("web api client logs in with JSON body", async () => {
  let body = "";
  globalThis.fetch = (async (_input, init) => {
    body = init?.body?.toString() ?? "";
    return Response.json({ ok: true, token: "token", expiresAt: "2026-05-25T00:00:00.000Z" });
  }) as typeof fetch;

  const response = await login("secret");

  expect(JSON.parse(body)).toEqual({ password: "secret" });
  expect(response.ok).toBe(true);
});

test("web api client uses same-origin /api paths", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({ projects: [] });
  }) as typeof fetch;

  await listProjects();

  expect(calls[0][0]).toBe("/api/projects");
});

test("web api client hits /api/state/overview/pinned-sessions for pin methods", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({ sessions: [] });
  }) as typeof fetch;

  await listPinnedSessions();
  await pinSession("ar-claude-my/proj-1");
  await unpinSession("ar-claude-my/proj-1");

  expect(calls.map((c) => [c[0], c[1]?.method])).toEqual([
    ["/api/state/overview/pinned-sessions", undefined],
    ["/api/state/overview/pinned-sessions/ar-claude-my%2Fproj-1", "POST"],
    ["/api/state/overview/pinned-sessions/ar-claude-my%2Fproj-1", "DELETE"],
  ]);
});

test("web api client fetches global overview via single request", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({ projectNames: [], candidates: [] });
  }) as typeof fetch;

  await fetchOverview();

  expect(calls[0][0]).toBe("/api/overview");
});

test("web api client fetches overview subtitles via dedicated endpoint", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({ subtitles: {} });
  }) as typeof fetch;

  await fetchOverviewSubtitles();

  expect(calls[0][0]).toBe("/api/overview/subtitles");
});

test("web api client creates projects with JSON body", async () => {
  let body = "";
  globalThis.fetch = (async (_input, init) => {
    body = init?.body?.toString() ?? "";
    return Response.json({
      project: {
        name: "demo",
        path: "/projects/demo",
        agentSessionCount: 0,
        terminalSessionCount: 0,
      },
    });
  }) as typeof fetch;

  const response = await createProject("demo");

  expect(JSON.parse(body)).toEqual({ path: "demo" });
  expect(response.project.name).toBe("demo");
});

test("web api client encodes project detail names", async () => {
  let path = "";
  globalThis.fetch = (async (input) => {
    path = input.toString();
    return Response.json({
      project: {
        name: "hello world 中文",
        path: "/projects/hello world 中文",
        agentSessionCount: 0,
        terminalSessionCount: 0,
      },
    });
  }) as typeof fetch;

  await getProject("hello world 中文");

  expect(path).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87");
});

test("web api client calls Project file routes with encoded paths", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);

    if (input.toString().includes("preview")) {
      return Response.json({
        type: "text",
        projectName: "hello world 中文",
        path: "src/hello world.ts",
        name: "hello world.ts",
        size: 5,
        content: "hello",
      });
    }

    return Response.json({
      projectName: "hello world 中文",
      path: "src",
      parentPath: "",
      entries: [],
    });
  }) as typeof fetch;

  await listProjectFiles("hello world 中文");
  await listProjectFiles("hello world 中文", "src");
  await previewProjectFile("hello world 中文", "src/hello world.ts");

  expect(calls[0][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/files");
  expect(calls[1][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/files?path=src");
  expect(calls[2][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/files/preview?path=src%2Fhello%20world.ts",
  );
});

test("web api client calls Project Git diff routes with encoded paths", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);

    if (input.toString().includes("/file")) {
      return Response.json({
        repository: true,
        projectName: "hello world 中文",
        path: "src/hello world.ts",
        scope: "worktree",
        status: "modified",
        diff: "diff --git a/src/hello world.ts b/src/hello world.ts",
      });
    }

    return Response.json({ repository: true, projectName: "hello world 中文", files: [] });
  }) as typeof fetch;

  await listProjectGitDiff("hello world 中文");
  await getProjectGitFileDiff("hello world 中文", "worktree", "src/hello world.ts");
  await getProjectGitFileDiff("hello world 中文", "staged", "README.md");

  expect(calls[0][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/git/diff");
  expect(calls[1][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/git/diff/file?scope=worktree&path=src%2Fhello%20world.ts",
  );
  expect(calls[2][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/git/diff/file?scope=staged&path=README.md",
  );
});

test("git ahead-behind encodes the project name", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input) => {
    calls.push(input.toString());
    return Response.json({
      branch: "main",
      ahead: 0,
      behind: 0,
      aheadCommits: [],
      behindCommits: [],
    });
  }) as typeof fetch;

  await getProjectGitAheadBehind("hello world 中文");

  expect(calls[0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/git/ahead-behind");
});

// bun test 环境无 navigator，resolveTranslation 依赖它——错误路径测试 stub 之（同文件
// globalThis.fetch 直改惯例，不还原）。
function stubNavigatorLanguage() {
  Object.defineProperty(globalThis, "navigator", {
    value: { language: "zh-CN" },
    configurable: true,
  });
}

test("web api client surfaces structured error codes on non-2xx", async () => {
  stubNavigatorLanguage();
  globalThis.fetch = (async () =>
    Response.json(
      { error: { code: "PROJECT_GIT_FILE_NOT_CHANGED", message: "Git file is not changed" } },
      { status: 422 },
    )) as typeof fetch;

  const err = await getProjectGitFileDiff("proj", "worktree", "README.md").then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiClientError);
  expect((err as ApiClientError).code).toBe("PROJECT_GIT_FILE_NOT_CHANGED");
});

test("web api client keeps code undefined for non-JSON error bodies", async () => {
  stubNavigatorLanguage();
  globalThis.fetch = (async () => new Response("Bad Gateway", { status: 502 })) as typeof fetch;

  const err = await getProjectGitFileDiff("proj", "worktree", "README.md").then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiClientError);
  expect((err as ApiClientError).code).toBeUndefined();
});

test("web api client calls Project-scoped Agent session routes", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);

    if (init?.method === "POST") {
      return Response.json({
        session: {
          id: "agent_123",
          projectName: "hello world 中文",
          provider: "claude",
          displayName: "Claude Agent 123",
          status: "running",
        },
      });
    }

    return Response.json({ sessions: [] });
  }) as typeof fetch;

  await listAgentSessions("hello world 中文");
  await createAgentSession("hello world 中文", "claude");
  await closeAgentSession("hello world 中文", "agent_123");

  expect(calls[0][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/agent-sessions");
  expect(JSON.parse(calls[1][1]?.body?.toString() ?? "{}")).toEqual({ provider: "claude" });
  expect(calls[2][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/agent-sessions/agent_123/close",
  );
});

test("web api client calls Project-scoped Terminal session routes", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);

    if (init?.method === "POST") {
      return Response.json({
        session: {
          id: "terminal_123",
          projectName: "demo",
          displayName: "Project shell",
          status: "running",
        },
      });
    }

    return Response.json({ sessions: [] });
  }) as typeof fetch;

  await listTerminalSessions("demo");
  await createTerminalSession("demo", "Project shell");
  await closeTerminalSession("demo", "terminal_123");

  expect(calls[0][0]).toBe("/api/projects/demo/terminal-sessions");
  expect(JSON.parse(calls[1][1]?.body?.toString() ?? "{}")).toEqual({
    displayName: "Project shell",
  });
  expect(calls[2][0]).toBe("/api/projects/demo/terminal-sessions/terminal_123/close");
});

test("web api client calls rename routes with JSON body and encoded paths", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({
      session: {
        id: "agent_123",
        projectName: "hello world 中文",
        provider: "claude",
        displayName: "新会话名",
        status: "running",
      },
    });
  }) as typeof fetch;

  await renameAgentSession("hello world 中文", "agent_123", "新会话名");
  await renameTerminalSession("demo", "terminal_123", "新终端名");

  expect(calls[0][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/agent-sessions/agent_123/rename",
  );
  expect(JSON.parse(calls[0][1]?.body?.toString() ?? "{}")).toEqual({
    displayName: "新会话名",
  });
  expect(calls[1][0]).toBe("/api/projects/demo/terminal-sessions/terminal_123/rename");
  expect(JSON.parse(calls[1][1]?.body?.toString() ?? "{}")).toEqual({
    displayName: "新终端名",
  });
});

test("web api client builds same-origin session stream URLs", () => {
  const originalLocation = globalThis.location;
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { protocol: "https:", host: "example.test" },
  });

  expect(sessionStreamUrl("hello world 中文", "terminal", "terminal_123")).toBe(
    "wss://example.test/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/terminal-sessions/terminal_123/stream",
  );

  Object.defineProperty(globalThis, "location", { configurable: true, value: originalLocation });
});

// ── pagesServeUrl (对外干净 URL /p/{name}{urlPath}) ──

test("pagesServeUrl builds clean /p/ URLs with trailing slash for root", () => {
  // 根 urlPath → 带尾斜杠(触发 index.html 默认页 + 相对路径资源正确解析)
  expect(pagesServeUrl("demo", "/")).toBe("/p/demo/");
  // 非根 → 直接拼
  expect(pagesServeUrl("demo", "/index.html")).toBe("/p/demo/index.html");
  expect(pagesServeUrl("demo", "/docs/api.html")).toBe("/p/demo/docs/api.html");
});

test("pagesServeUrl encodes project names in the /p/ URL", () => {
  expect(pagesServeUrl("hello world 中文", "/")).toBe("/p/hello%20world%20%E4%B8%AD%E6%96%87/");
});

// ── testPresetModels (内联凭证测试连接) ──

test("web api client testPresetModels POSTs test-models with inline body", async () => {
  let url = "";
  let method = "";
  let body = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = input.toString();
    method = init?.method ?? "";
    body = init?.body?.toString() ?? "";
    return Response.json({ ok: true, models: ["claude-opus-4-8"] });
  }) as typeof fetch;

  const response = await testPresetModels({
    apiKey: "sk-new",
    baseUrl: "https://api.anthropic.com",
  });

  expect(url).toBe("/api/settings/runtimes/claude/presets/test-models");
  expect(method).toBe("POST");
  expect(JSON.parse(body)).toEqual({
    apiKey: "sk-new",
    baseUrl: "https://api.anthropic.com",
  });
  expect(response).toEqual({ ok: true, models: ["claude-opus-4-8"] });
});

test("web api client testPresetModels passes id for edit-mode fallback", async () => {
  let body = "";
  globalThis.fetch = (async (_input, init?: RequestInit) => {
    body = init?.body?.toString() ?? "";
    return Response.json({ ok: false, models: [], error: "bad key" });
  }) as typeof fetch;

  // 编辑态：传 id，apiKey 留空（后端回退已保存原 key）。
  const response = await testPresetModels({ id: "p1" });

  expect(JSON.parse(body)).toEqual({ id: "p1" });
  expect(response.ok).toBe(false);
  expect(response.error).toBe("bad key");
});

// ── Project-scoped skill routes（scope 由 URL 段表达：/api/projects/{name}/skills/*）──

test("web api client calls Project-scoped skill routes with encoded paths", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    // install/update POST 秒回 {taskId,status}（202，后台 spawn），uninstall 同 POST 返 {ok:true}。
    if (init?.method === "POST") {
      if (input.toString().endsWith("/uninstall")) return Response.json({ ok: true });
      return Response.json({ taskId: "task_123", status: "running" });
    }
    if (input.toString().includes("preview")) {
      return Response.json({ name: "tdd", content: "# tdd", source: "github" });
    }
    return Response.json({ skills: [] });
  }) as typeof fetch;

  await listProjectInstalledSkills("hello world 中文", "claude-code");
  await previewProjectSkill("hello world 中文", "tdd", "claude-code");
  await installProjectSkill("hello world 中文", {
    source: "owner/repo",
    skillId: "tdd",
    agent: "claude-code",
  });
  await uninstallProjectSkill("hello world 中文", { name: "tdd", agent: "claude-code" });
  await updateProjectSkill("hello world 中文", { name: "tdd", agent: "claude-code" });

  // list / preview 走 GET（无 method），URL 编码项目名 + query。
  expect(calls[0][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/skills?agent=claude-code",
  );
  expect(calls[1][0]).toBe(
    "/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/skills/preview?name=tdd&agent=claude-code",
  );
  // install / uninstall / update 走 POST，URL 段表达操作，body 复用全局 skill 请求类型。
  expect(calls[2][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/skills/install");
  expect(calls[2][1]?.method).toBe("POST");
  expect(JSON.parse(calls[2][1]?.body?.toString() ?? "{}")).toEqual({
    source: "owner/repo",
    skillId: "tdd",
    agent: "claude-code",
  });
  expect(calls[3][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/skills/uninstall");
  expect(JSON.parse(calls[3][1]?.body?.toString() ?? "{}")).toEqual({
    name: "tdd",
    agent: "claude-code",
  });
  expect(calls[4][0]).toBe("/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/skills/update");
  expect(JSON.parse(calls[4][1]?.body?.toString() ?? "{}")).toEqual({
    name: "tdd",
    agent: "claude-code",
  });
});

// 任务链测试共用：EventSource stub（bun test 无真实 EventSource）。fetch mock 是 async，
// EventSource 在下一轮事件循环才建立——emit 前必须轮询等实例出现。
function installFakeEventSource() {
  const original = globalThis.EventSource;
  class FakeEventSource {
    static all: FakeEventSource[] = [];
    onmessage: ((ev: { data: string }) => void) | null = null;
    closed = false;
    constructor(public url: string) {
      FakeEventSource.all.push(this);
    }
    emit(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
    close() {
      this.closed = true;
    }
  }
  (globalThis as { EventSource: unknown }).EventSource = FakeEventSource;
  return {
    async waitInstance(): Promise<FakeEventSource> {
      for (let i = 0; i < 50; i++) {
        const es = FakeEventSource.all[0];
        if (es) return es;
        await new Promise((r) => setTimeout(r, 2));
      }
      throw new Error("FakeEventSource never created");
    },
    restore() {
      globalThis.EventSource = original;
    },
  };
}

// 技能更新检测走任务链（2026-11-12 用户报状态跳变 → 拍板「长耗时服务端操作走查询/任务
// 机制」）：POST 启动秒回 taskId（GitHub Trees 串行比对实测 6-23s，同步 GET 曾把 8s fetch
// 超时打爆 → 按钮复位跳变），进度走 SSE waitForSkillTask，结果随 done 帧带回。锁三件事：
// POST + body {agent}、done 帧 updates 透传成 CheckSkillUpdatesResponse、failed 帧 reject。
test("web api client runs skill update check via task chain", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push([input, init]);
    return Response.json({ taskId: "task-1", status: "running" });
  }) as typeof fetch;

  const esStub = installFakeEventSource();
  try {
    const resultPromise = checkSkillUpdates("claude-code");
    const es = await esStub.waitInstance();
    es.emit({
      taskId: "task-1",
      status: "done",
      updates: [{ name: "a", hasUpdate: true, manageable: true }],
    });
    const result = await resultPromise;

    expect(calls[0][0]).toBe("/api/skills/updates");
    expect(calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(calls[0][1]?.body?.toString() ?? "{}")).toEqual({ agent: "claude-code" });
    expect(es.url).toBe("/api/skills/task/task-1/events");
    expect(result.updates).toEqual([{ name: "a", hasUpdate: true, manageable: true }]);
    expect(es.closed).toBe(true);
  } finally {
    esStub.restore();
  }
});

test("web api client rejects skill update check on task failure frame", async () => {
  globalThis.fetch = (async () =>
    Response.json({ taskId: "task-2", status: "running" })) as typeof fetch;

  const esStub = installFakeEventSource();
  try {
    const resultPromise = checkSkillUpdates("claude-code");
    const es = await esStub.waitInstance();
    es.emit({
      taskId: "task-2",
      status: "failed",
      error: { code: "SKILL_UPDATE_CHECK_FAILED", message: "boom" },
    });
    await expect(resultPromise).rejects.toThrow();
    expect(es.closed).toBe(true);
  } finally {
    esStub.restore();
  }
});
