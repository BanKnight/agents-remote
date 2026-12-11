import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { AuthService } from "./auth";
import { ClaudeRuntime } from "./claude-runtime";
import { createFetchHandler } from "./index";
import { McpCapabilitiesStore } from "./mcp-capabilities-store";
import { ProjectCanvasService } from "./project-canvas";
import { ProjectFilesService } from "./project-files";
import { ProjectGitDiffService } from "./project-git-diff";
import { ProjectPagesService } from "./project-pages";
import { ProjectWikiService } from "./project-wiki";
import { ProjectService } from "./projects";
import { ProjectCloneService, projectCloneTaskRegistry } from "./project-clone";
import { SessionRegistry } from "./session-registry";
let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agents-remote-api-projects-"));
  stateDir = await mkdtemp(join(tmpdir(), "agents-remote-api-run-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const createTestHandler = () => {
  const auth = new AuthService({
    appPassword: "secret",
    tokenSecret: "test-secret",
    now: () => new Date("2026-05-24T00:00:00.000Z"),
  });
  const sessionRegistry = new SessionRegistry({
    stateDir,
    now: () => new Date("2026-05-25T00:00:00.000Z"),
    createId: (type) => (type === "agent" ? "agent_test123456" : "terminal_test123456"),
  });
  const projectService = new ProjectService(root, sessionRegistry);
  const projectFilesService = new ProjectFilesService(root);
  const projectGitDiffService = new ProjectGitDiffService(root);
  const projectPagesService = new ProjectPagesService(root);
  const projectWikiService = new ProjectWikiService(root);
  const projectCanvasService = new ProjectCanvasService(root);
  // 能力开关内部状态落 tmp；测试用 mcpCapabilitiesStore 直写（不再依赖项目 mcp.json）。
  const mcpCapabilitiesStore = new McpCapabilitiesStore({
    path: join(root, ".capabilities.json"),
    projectsRoot: root,
  });

  return {
    auth,
    sessionRegistry,
    projectWikiService,
    mcpCapabilitiesStore,
    handler: createFetchHandler(auth, {
      projectFilesService,
      projectGitDiffService,
      projectPagesService,
      projectWikiService,
      projectCanvasService,
      projectService,
      projectCloneService: new ProjectCloneService({
        projectsRoot: root,
        projectService,
        // fake：直接造目标目录 = 成功（真 git 轨道见 project-clone.test.ts）
        exec: async ({ name, root: r }) => {
          await mkdir(join(r, name), { recursive: true });
          return { exitCode: 0, stderr: "" };
        },
      }),
      projectsRoot: root,
      sessionRegistry,
      mcpCapabilitiesStore,
    }),
  };
};

const authHeader = (auth: AuthService) => ({
  authorization: `Bearer ${auth.login("secret").token}`,
});

// ── M8：03x 搜索端点 + 根层上传 + auto-retry 控制端点 ──────────────────────

test("POST /api/root/files/upload writes PROJECTS_ROOT top-level file with keepBoth", async () => {
  await writeFile(join(root, "loose.txt"), "old");
  const { handler, auth } = createTestHandler();

  const formData = new FormData();
  formData.append("file", new File(["incoming"], "loose.txt"));
  formData.append("conflict", "keepBoth");
  const response = await handler(
    new Request("http://localhost/api/root/files/upload", {
      method: "POST",
      headers: authHeader(auth),
      body: formData,
    }),
    { upgrade: () => false },
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.entry.name).toBe("loose(1).txt");
  expect(body.entry.path).toBe("loose(1).txt");
});

test("upload routes reject oversized content-length with 413 before reading body", async () => {
  const { handler, auth } = createTestHandler();
  await mkdir(join(root, "demo"));

  const oversized = {
    "content-length": String(50 * 1024 * 1024 + 64 * 1024 + 1),
  };
  const formData = new FormData();
  formData.append("file", new File(["x"], "big.bin"));

  const projectResponse = await handler(
    new Request(`http://localhost/api/projects/demo/files/upload?path=uploads`, {
      method: "POST",
      headers: { ...authHeader(auth), ...oversized },
      body: formData,
    }),
    { upgrade: () => false },
  );
  expect(projectResponse.status).toBe(413);
  expect((await projectResponse.json()).error.code).toBe("PROJECT_FILE_UPLOAD_TOO_LARGE");

  const rootResponse = await handler(
    new Request("http://localhost/api/root/files/upload", {
      method: "POST",
      headers: { ...authHeader(auth), ...oversized },
      body: formData,
    }),
    { upgrade: () => false },
  );
  expect(rootResponse.status).toBe(413);
});

test("upload routes skip precheck on non-numeric content-length", async () => {
  const { handler, auth } = createTestHandler();
  await mkdir(join(root, "demo"));

  const formData = new FormData();
  formData.append("file", new File(["ok"], "fine.txt"));
  const response = await handler(
    new Request(`http://localhost/api/projects/demo/files/upload?path=uploads`, {
      method: "POST",
      headers: { ...authHeader(auth), "content-length": "not-a-number" },
      body: formData,
    }),
    { upgrade: () => false },
  );

  // 非数字（chunked 语义）跳过预检走原路径：小文件正常上传成功（自动建 uploads/）。
  expect(response.status).toBe(200);
  expect((await response.json()).entry.path).toBe("uploads/fine.txt");
});

test("GET files/search returns relative-path matches within a project", async () => {
  await mkdir(join(root, "demo", "src"), { recursive: true });
  await writeFile(join(root, "demo", "src", "passkey.ts"), "export {}");
  const { handler, auth } = createTestHandler();

  const response = await handler(
    new Request(
      `http://localhost/api/projects/${encodeURIComponent("demo")}/files/search?q=passkey`,
      { headers: authHeader(auth) },
    ),
    { upgrade: () => false },
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.truncated).toBe(false);
  expect(body.matches).toHaveLength(1);
  expect(body.matches[0].path).toBe(join("src", "passkey.ts"));
  expect(body.matches[0].type).toBe("file");
});

test("auto-retry status/cancel/fire return 404 for unknown sessions", async () => {
  const auth = new AuthService({
    appPassword: "secret",
    tokenSecret: "test-secret",
    now: () => new Date("2026-05-24T00:00:00.000Z"),
  });
  const sessionRegistry = new SessionRegistry({
    stateDir,
    now: () => new Date("2026-05-25T00:00:00.000Z"),
    createId: (type) => (type === "agent" ? "agent_test123456" : "terminal_test123456"),
  });
  const claudeRuntime = new ClaudeRuntime(stateDir);
  // auto-retry 控制端点在 projectsRoot + sessionRegistry 外层守卫内，projectsRoot 必传。
  const handler = createFetchHandler(auth, { claudeRuntime, projectsRoot: root, sessionRegistry });

  for (const action of ["status", "cancel", "fire"]) {
    const response = await handler(
      new Request(
        `http://localhost/api/projects/${encodeURIComponent("demo")}/agent-sessions/agent_missing/auto-retry/${action}`,
        { method: action === "status" ? "GET" : "POST", headers: authHeader(auth) },
      ),
      { upgrade: () => false },
    );
    const body = (await response.json()) as { error?: { code?: string } };
    expect(response.status).toBe(404);
    expect(body.error?.code).toBe("SESSION_NOT_FOUND");
  }
});

test("api smoke paths stay under /api", () => {
  expect("/api/health".startsWith("/api")).toBe(true);
  expect("/api/ws/echo".startsWith("/api")).toBe(true);
});

test("createFetchHandler keeps health public", async () => {
  const handler = createFetchHandler(
    new AuthService({ appPassword: "secret", tokenSecret: "test-secret" }),
  );
  const response = await handler(new Request("http://localhost/api/health"), {
    upgrade: () => false,
  });
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.service).toBe("api");
});

test("createFetchHandler protects unknown api routes", async () => {
  const handler = createFetchHandler(
    new AuthService({ appPassword: "secret", tokenSecret: "test-secret" }),
  );
  const response = await handler(new Request("http://localhost/api/projects"), {
    upgrade: () => false,
  });
  const body = await response.json();

  expect(response.status).toBe(401);
  expect(body.error.code).toBe("UNAUTHENTICATED");
});

test("createFetchHandler supports login then authenticated unknown api requests", async () => {
  const auth = new AuthService({
    appPassword: "secret",
    tokenSecret: "test-secret",
    now: () => new Date("2026-05-24T00:00:00.000Z"),
  });
  const handler = createFetchHandler(auth);
  const loginResponse = await handler(
    new Request("http://localhost/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password: "secret" }),
    }),
    { upgrade: () => false },
  );
  const loginBody = await loginResponse.json();
  const response = await handler(
    new Request("http://localhost/api/projects", {
      headers: { authorization: `Bearer ${loginBody.token}` },
    }),
    { upgrade: () => false },
  );

  expect(response.status).toBe(404);
});

test("createFetchHandler protects websocket upgrade", async () => {
  const auth = new AuthService({
    appPassword: "secret",
    tokenSecret: "test-secret",
    now: () => new Date("2026-05-24T00:00:00.000Z"),
  });
  const handler = createFetchHandler(auth);
  const blocked = await handler(new Request("http://localhost/api/ws/echo"), {
    upgrade: () => true,
  });
  const issue = auth.login("secret");
  const upgraded = await handler(new Request(`http://localhost/api/ws/echo?token=${issue.token}`), {
    upgrade: () => true,
  });

  expect(blocked?.status).toBe(401);
  expect(upgraded).toBeUndefined();
});

test("createFetchHandler lists projects for authenticated requests", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler } = createTestHandler();
  const response = await handler(
    new Request("http://localhost/api/projects", {
      headers: authHeader(auth),
    }),
    { upgrade: () => false },
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.projects).toEqual([
    {
      name: "demo",
      path: join(root, "demo"),
      homePath: homedir(),
      agentSessionCount: 0,
      terminalSessionCount: 0,
    },
  ]);
});

test("createFetchHandler aggregates overview across projects in a single request", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, sessionRegistry } = createTestHandler();
  const project = { name: "demo", path: join(root, "demo") };
  await sessionRegistry.createAgentSession({ project, provider: "claude" });
  await sessionRegistry.createTerminalSession({ project });

  const response = await handler(
    new Request("http://localhost/api/overview", { headers: authHeader(auth) }),
    { upgrade: () => false },
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  // projectNames 来自 readdir（含无 session 的项目也会列；这里 demo 有 2 session）。
  expect(body.projectNames).toEqual(["demo"]);
  expect(body.candidates).toHaveLength(2);
  expect(body.candidates.map((c: { type: string }) => c.type).sort()).toEqual([
    "agent",
    "terminal",
  ]);
  // 候选带 project/session 标识，供前端拼 ref。
  for (const candidate of body.candidates) {
    expect(candidate.projectName).toBe("demo");
    expect(candidate.sessionId).toBeDefined();
    expect(candidate.displayName).toBeDefined();
  }
});

test("createFetchHandler serves overview subtitles map on dedicated endpoint", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, sessionRegistry } = createTestHandler();
  const project = { name: "demo", path: join(root, "demo") };
  await sessionRegistry.createTerminalSession({ project });

  const response = await handler(
    new Request("http://localhost/api/overview/subtitles", { headers: authHeader(auth) }),
    { upgrade: () => false },
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  // 第二阶段响应形状：{ subtitles: Record<sessionId, string> }（capture 结果依 runtime 实际状态）。
  expect(typeof body.subtitles).toBe("object");
  expect(body.subtitles).not.toBeNull();
});

test("createFetchHandler creates projects and returns details", async () => {
  const { auth, handler } = createTestHandler();
  const createResponse = await handler(
    new Request("http://localhost/api/projects", {
      method: "POST",
      headers: authHeader(auth),
      body: JSON.stringify({ path: "hello world 中文" }),
    }),
    { upgrade: () => false },
  );
  const createBody = await createResponse.json();
  const detailResponse = await handler(
    new Request("http://localhost/api/projects/hello%20world%20%E4%B8%AD%E6%96%87", {
      headers: authHeader(auth),
    }),
    { upgrade: () => false },
  );
  const detailBody = await detailResponse.json();

  expect(createResponse.status).toBe(200);
  expect(createBody.project.name).toBe("hello world 中文");
  expect(detailResponse.status).toBe(200);
  expect(detailBody.project.path).toBe(join(root, "hello world 中文"));
});

test("createFetchHandler supports Project-scoped Agent and Terminal session APIs", async () => {
  await mkdir(join(root, "hello world 中文"));
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);
  const projectPath = "hello%20world%20%E4%B8%AD%E6%96%87";

  const createAgent = await handler(
    new Request(`http://localhost/api/projects/${projectPath}/agent-sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "claude" }),
    }),
    { upgrade: () => false },
  );
  const agentBody = await createAgent.json();
  const createTerminal = await handler(
    new Request(`http://localhost/api/projects/${projectPath}/terminal-sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "Project shell" }),
    }),
    { upgrade: () => false },
  );
  const terminalBody = await createTerminal.json();
  const listAgents = await handler(
    new Request(`http://localhost/api/projects/${projectPath}/agent-sessions`, { headers }),
    { upgrade: () => false },
  );
  const listTerminals = await handler(
    new Request(`http://localhost/api/projects/${projectPath}/terminal-sessions`, { headers }),
    { upgrade: () => false },
  );
  const agentDetail = await handler(
    new Request(`http://localhost/api/projects/${projectPath}/agent-sessions/agent_test123456`, {
      headers,
    }),
    { upgrade: () => false },
  );
  const terminalDetail = await handler(
    new Request(
      `http://localhost/api/projects/${projectPath}/terminal-sessions/terminal_test123456`,
      {
        headers,
      },
    ),
    { upgrade: () => false },
  );
  const projectDetail = await handler(
    new Request(`http://localhost/api/projects/${projectPath}`, { headers }),
    { upgrade: () => false },
  );

  expect(createAgent.status).toBe(200);
  expect(agentBody.session).toMatchObject({
    id: "agent_test123456",
    projectName: "hello world 中文",
    provider: "claude",
    status: "idle",
  });
  expect(createTerminal.status).toBe(200);
  expect(terminalBody.session).toMatchObject({
    id: "terminal_test123456",
    projectName: "hello world 中文",
    displayName: "Project shell",
    status: "running",
  });
  expect((await listAgents.json()).sessions).toHaveLength(1);
  expect((await listTerminals.json()).sessions).toHaveLength(1);
  expect((await agentDetail.json()).session.provider).toBe("claude");
  expect((await terminalDetail.json()).session.displayName).toBe("Project shell");
  expect((await projectDetail.json()).project).toMatchObject({
    agentSessionCount: 1,
    terminalSessionCount: 1,
  });
});

test("createFetchHandler protects session APIs and maps session errors", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler } = createTestHandler();
  const blocked = await handler(
    new Request("http://localhost/api/projects/demo/terminal-sessions", { method: "POST" }),
    { upgrade: () => false },
  );
  const invalidProvider = await handler(
    new Request("http://localhost/api/projects/demo/agent-sessions", {
      method: "POST",
      headers: authHeader(auth),
      body: JSON.stringify({ provider: "unknown" }),
    }),
    { upgrade: () => false },
  );
  const missing = await handler(
    new Request("http://localhost/api/projects/demo/terminal-sessions/missing", {
      headers: authHeader(auth),
    }),
    { upgrade: () => false },
  );

  expect(blocked.status).toBe(401);
  expect((await blocked.json()).error.code).toBe("UNAUTHENTICATED");
  expect(invalidProvider.status).toBe(400);
  expect((await invalidProvider.json()).error.code).toBe("SESSION_PROVIDER_UNAVAILABLE");
  expect(missing.status).toBe(404);
  expect((await missing.json()).error.code).toBe("SESSION_NOT_FOUND");
});

test("createFetchHandler closes sessions through Project-scoped action routes", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  await handler(
    new Request("http://localhost/api/projects/demo/terminal-sessions", {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    }),
    { upgrade: () => false },
  );
  const close = await handler(
    new Request("http://localhost/api/projects/demo/terminal-sessions/terminal_test123456/close", {
      method: "POST",
      headers,
    }),
    { upgrade: () => false },
  );
  const list = await handler(
    new Request("http://localhost/api/projects/demo/terminal-sessions", { headers }),
    { upgrade: () => false },
  );

  expect(close.status).toBe(200);
  expect((await close.json()).session.status).toBe("closed");
  expect((await list.json()).sessions).toEqual([]);
});

test("createFetchHandler persists auto-retry config through the action route", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  await handler(
    new Request("http://localhost/api/projects/demo/agent-sessions", {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "claude" }),
    }),
    { upgrade: () => false },
  );
  const post = await handler(
    new Request("http://localhost/api/projects/demo/agent-sessions/agent_test123456/auto-retry", {
      method: "POST",
      headers,
      body: JSON.stringify({
        config: {
          enabled: true,
          message: "continue please",
          delayMs: 120_000,
          maxPerWindow: 5,
          windowMs: 3_600_000,
        },
      }),
    }),
    { upgrade: () => false },
  );
  const postBody = await post.json();
  const detail = await handler(
    new Request("http://localhost/api/projects/demo/agent-sessions/agent_test123456", {
      headers,
    }),
    { upgrade: () => false },
  );
  const detailBody = await detail.json();

  expect(post.status).toBe(200);
  expect(postBody.session.autoRetry).toEqual({
    enabled: true,
    message: "continue please",
    delayMs: 120_000,
    maxPerWindow: 5,
    windowMs: 3_600_000,
  });
  // 落盘后 detail 回读一致（写走 writeMetadata + index，读走 agentSessionFromMetadata）。
  expect(detailBody.session.autoRetry).toEqual(postBody.session.autoRetry);
});

test("createFetchHandler serves Project-scoped file browsing and preview", async () => {
  await mkdir(join(root, "demo", "src"), { recursive: true });
  await mkdir(join(root, "demo", ".config")); // 非黑名单 dot 目录 → 可见
  await mkdir(join(root, "demo", ".git")); // 黑名单 → 隐藏
  await writeFile(join(root, "demo", "src", "index.ts"), "console.log('ok')\n");
  await writeFile(join(root, "demo", "image.png"), Buffer.from([1, 2, 3]));
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const list = await handler(new Request("http://localhost/api/projects/demo/files", { headers }), {
    upgrade: () => false,
  });
  const listBody = await list.json();
  const nested = await handler(
    new Request("http://localhost/api/projects/demo/files?path=src", { headers }),
    { upgrade: () => false },
  );
  const text = await handler(
    new Request("http://localhost/api/projects/demo/files/preview?path=src%2Findex.ts", {
      headers,
    }),
    { upgrade: () => false },
  );
  const image = await handler(
    new Request("http://localhost/api/projects/demo/files/preview?path=image.png", { headers }),
    { upgrade: () => false },
  );
  const escape = await handler(
    new Request("http://localhost/api/projects/demo/files?path=..%2Fother", { headers }),
    { upgrade: () => false },
  );

  expect(list.status).toBe(200);
  expect(listBody.entries.map((entry: { name: string }) => entry.name)).toEqual([
    ".config",
    "src",
    "image.png",
  ]);
  expect((await nested.json()).parentPath).toBe("");
  expect(await text.json()).toMatchObject({ type: "text", content: "console.log('ok')\n" });
  expect(await image.json()).toMatchObject({ type: "image", mediaType: "image/png" });
  expect(escape.status).toBe(400);
  expect((await escape.json()).error.code).toBe("PROJECT_PATH_OUTSIDE_ROOT");
});

test("createFetchHandler serves Project-scoped Git diff routes", async () => {
  const projectPath = join(root, "demo");
  await mkdir(projectPath);
  await git(projectPath, ["init"]);
  await git(projectPath, ["config", "user.email", "test@example.com"]);
  await git(projectPath, ["config", "user.name", "Test User"]);
  await writeFile(join(projectPath, "tracked.txt"), "initial\n");
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "initial"]);
  await writeFile(join(projectPath, "tracked.txt"), "changed\n");
  await writeFile(join(projectPath, "staged.txt"), "staged\n");
  await git(projectPath, ["add", "staged.txt"]);
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const list = await handler(
    new Request("http://localhost/api/projects/demo/git/diff", { headers }),
    {
      upgrade: () => false,
    },
  );
  const listBody = await list.json();
  const worktreeDiff = await handler(
    new Request(
      "http://localhost/api/projects/demo/git/diff/file?scope=worktree&path=tracked.txt",
      {
        headers,
      },
    ),
    { upgrade: () => false },
  );
  const stagedDiff = await handler(
    new Request("http://localhost/api/projects/demo/git/diff/file?scope=staged&path=staged.txt", {
      headers,
    }),
    { upgrade: () => false },
  );
  const invalidScope = await handler(
    new Request("http://localhost/api/projects/demo/git/diff/file?scope=bad&path=tracked.txt", {
      headers,
    }),
    { upgrade: () => false },
  );

  expect(list.status).toBe(200);
  // toMatchObject：行数（addedLines/removedLines）+ branch 字段是 numstat/rev-parse 算出的，
  // 不在集成断言里精确绑定；行数语义单测在 project-git-diff.test.ts 覆盖。
  expect(listBody.files).toMatchObject([
    { path: "staged.txt", status: "added", scope: "staged" },
    { path: "tracked.txt", status: "modified", scope: "worktree" },
  ]);
  expect(worktreeDiff.status).toBe(200);
  expect(await worktreeDiff.json()).toMatchObject({
    path: "tracked.txt",
    scope: "worktree",
    status: "modified",
    diff: expect.stringContaining("+changed"),
  });
  expect(stagedDiff.status).toBe(200);
  expect(await stagedDiff.json()).toMatchObject({
    path: "staged.txt",
    scope: "staged",
    status: "added",
    diff: expect.stringContaining("+staged"),
  });
  expect(invalidScope.status).toBe(400);
  expect((await invalidScope.json()).error.code).toBe("PROJECT_GIT_SCOPE_INVALID");
});

test("createFetchHandler serves Git branch/log/ahead-behind routes", async () => {
  const projectPath = join(root, "demo");
  const upstreamPath = join(root, "upstream.git");
  await mkdir(projectPath);
  await git(projectPath, ["init"]);
  await git(projectPath, ["branch", "-m", "main"]);
  await git(projectPath, ["config", "user.email", "test@example.com"]);
  await git(projectPath, ["config", "user.name", "Test User"]);
  await writeFile(join(projectPath, "a.txt"), "a\n");
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "first"]);
  await git(projectPath, ["init", "--bare", upstreamPath]);
  await git(projectPath, ["remote", "add", "origin", upstreamPath]);
  await git(projectPath, ["push", "-u", "origin", "main"]);
  // 本地领先 1（push 后再 1 commit）。
  await writeFile(join(projectPath, "b.txt"), "b\n");
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "second"]);
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const branches = await handler(
    new Request("http://localhost/api/projects/demo/git/branches", { headers }),
    { upgrade: () => false },
  );
  expect(branches.status).toBe(200);
  const branchesBody = await branches.json();
  expect(branchesBody.current).toBe("main");
  expect(branchesBody.branches.some((b: { name: string }) => b.name === "main")).toBe(true);

  const log = await handler(
    new Request("http://localhost/api/projects/demo/git/log?branch=main", { headers }),
    { upgrade: () => false },
  );
  expect(log.status).toBe(200);
  const logBody = await log.json();
  expect(logBody.branch).toBe("main");
  expect(logBody.commits.length).toBeGreaterThanOrEqual(2);

  const aheadBehind = await handler(
    new Request("http://localhost/api/projects/demo/git/ahead-behind", { headers }),
    { upgrade: () => false },
  );
  expect(aheadBehind.status).toBe(200);
  const aheadBehindBody = await aheadBehind.json();
  expect(aheadBehindBody.upstream).toBe("origin/main");
  expect(aheadBehindBody.ahead).toBe(1);
  expect(aheadBehindBody.aheadCommits).toHaveLength(1);

  // 非法 branch ref → PROJECT_GIT_SCOPE_INVALID (400)。
  const invalid = await handler(
    new Request("http://localhost/api/projects/demo/git/log?branch=bad;ref", { headers }),
    { upgrade: () => false },
  );
  expect(invalid.status).toBe(400);
  expect((await invalid.json()).error.code).toBe("PROJECT_GIT_SCOPE_INVALID");
});

test("createFetchHandler serves Git compare routes", async () => {
  const projectPath = join(root, "demo");
  await mkdir(projectPath);
  await git(projectPath, ["init"]);
  await git(projectPath, ["branch", "-m", "main"]);
  await git(projectPath, ["config", "user.email", "test@example.com"]);
  await git(projectPath, ["config", "user.name", "Test User"]);
  await writeFile(join(projectPath, "a.txt"), "a\nb\nc\n");
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "initial"]);
  await git(projectPath, ["checkout", "-b", "feature"]);
  await writeFile(join(projectPath, "a.txt"), "a\nb\nc\nd\n");
  await writeFile(join(projectPath, "b.txt"), "new\n");
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "feature"]);
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const list = await handler(
    new Request("http://localhost/api/projects/demo/git/compare?base=main&compare=feature", {
      headers,
    }),
    { upgrade: () => false },
  );
  expect(list.status).toBe(200);
  const listBody = await list.json();
  expect(listBody).toMatchObject({ base: "main", compare: "feature" });
  expect(listBody.files).toMatchObject([
    { path: "a.txt", status: "modified" },
    { path: "b.txt", status: "added" },
  ]);

  const fileDiff = await handler(
    new Request(
      "http://localhost/api/projects/demo/git/compare/file?base=main&compare=feature&path=a.txt",
      { headers },
    ),
    { upgrade: () => false },
  );
  expect(fileDiff.status).toBe(200);
  expect(await fileDiff.json()).toMatchObject({
    base: "main",
    compare: "feature",
    path: "a.txt",
    status: "modified",
    diff: expect.stringContaining("+d"),
  });

  // 非法 base ref → PROJECT_GIT_SCOPE_INVALID (400)。
  const invalid = await handler(
    new Request("http://localhost/api/projects/demo/git/compare?base=bad;ref&compare=main", {
      headers,
    }),
    { upgrade: () => false },
  );
  expect(invalid.status).toBe(400);
  expect((await invalid.json()).error.code).toBe("PROJECT_GIT_SCOPE_INVALID");
});

test("createFetchHandler returns non-Git repository state", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const list = await handler(
    new Request("http://localhost/api/projects/demo/git/diff", { headers }),
    {
      upgrade: () => false,
    },
  );
  const file = await handler(
    new Request("http://localhost/api/projects/demo/git/diff/file?scope=worktree&path=file.txt", {
      headers,
    }),
    { upgrade: () => false },
  );

  expect(list.status).toBe(200);
  expect(await list.json()).toEqual({
    repository: false,
    projectName: "demo",
    reason: "not_git_repository",
  });
  expect(file.status).toBe(400);
  expect((await file.json()).error.code).toBe("PROJECT_GIT_NOT_REPOSITORY");
});

test("createFetchHandler maps project errors", async () => {
  await writeFile(join(root, "file"), "content");
  const { auth, handler } = createTestHandler();
  const missingPath = await handler(
    new Request("http://localhost/api/projects", {
      method: "POST",
      headers: authHeader(auth),
      body: JSON.stringify({}),
    }),
    { upgrade: () => false },
  );
  const fileTarget = await handler(
    new Request("http://localhost/api/projects", {
      method: "POST",
      headers: authHeader(auth),
      body: JSON.stringify({ path: "file" }),
    }),
    { upgrade: () => false },
  );
  const outsideTarget = await handler(
    new Request("http://localhost/api/projects", {
      method: "POST",
      headers: authHeader(auth),
      body: JSON.stringify({ path: join(root, "demo", "nested") }),
    }),
    { upgrade: () => false },
  );
  const missingDetail = await handler(
    new Request("http://localhost/api/projects/missing", {
      headers: authHeader(auth),
    }),
    { upgrade: () => false },
  );

  expect(missingPath.status).toBe(400);
  expect((await missingPath.json()).error.code).toBe("PROJECT_TARGET_INVALID");
  expect(fileTarget.status).toBe(400);
  expect((await fileTarget.json()).error.code).toBe("PROJECT_TARGET_INVALID");
  expect(outsideTarget.status).toBe(400);
  expect((await outsideTarget.json()).error.code).toBe("PROJECT_TARGET_INVALID");
  expect(missingDetail.status).toBe(404);
  expect((await missingDetail.json()).error.code).toBe("PROJECT_NOT_FOUND");
});

test("createFetchHandler serves pages public roots with ETag, index default page, and no SPA fallback", async () => {
  await mkdir(join(root, "demo", "site"), { recursive: true });
  await writeFile(join(root, "demo", "site", "index.html"), "<h1>hello</h1>");
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  // PUT 配置 public 根（需鉴权，留守卫后）。
  const put = await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: [{ urlPath: "/", fsDir: "site", auth: "public" }] }),
    }),
    { upgrade: () => false },
  );
  expect(put.status).toBe(200);
  expect((await put.json()).config.roots).toEqual([
    { urlPath: "/", fsDir: "site", auth: "public" },
  ]);

  // public 根无 auth 直接访问 → 200 + Content-Type + ETag + no-cache。
  const served = await handler(new Request("http://localhost/api/projects/demo/pages/index.html"), {
    upgrade: () => false,
  });
  expect(served.status).toBe(200);
  expect(served.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  // 同源嵌入放行（预览层 iframe），外站拒（security review 2026-11-10 P2）。
  expect(served.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'self'");
  expect(await served.text()).toBe("<h1>hello</h1>");
  const etag = served.headers.get("ETag");
  expect(etag?.startsWith('W/"')).toBe(true);
  expect(served.headers.get("Cache-Control")).toBe("no-cache");

  // If-None-Match 命中弱 ETag → 304。
  const notModified = await handler(
    new Request("http://localhost/api/projects/demo/pages/index.html", {
      headers: { "If-None-Match": etag ?? "" },
    }),
    { upgrade: () => false },
  );
  expect(notModified.status).toBe(304);

  // 目录访问(根 /,有 index.html)→ 200 默认页(nginx index 行为;非 SPA fallback)。
  const dir = await handler(new Request("http://localhost/api/projects/demo/pages/"), {
    upgrade: () => false,
  });
  expect(dir.status).toBe(200);
  expect(await dir.text()).toBe("<h1>hello</h1>");

  // 不存在的文件 → 404 HTML 错误页（无 SPA fallback；serve 面消费者是浏览器访客，
  // 错误不回 JSON——2026-11-08 用户真机反馈默认根 site/ 未建时裸 JSON 不可读）。
  const missing = await handler(
    new Request("http://localhost/api/projects/demo/pages/missing.html"),
    { upgrade: () => false },
  );
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Content-Type")).toContain("text/html");
  expect(await missing.text()).toContain("404");

  // 项目不存在 → 404 HTML 错误页（非 JSON）。
  const noProject = await handler(new Request("http://localhost/p/no-such-project/"), {
    upgrade: () => false,
  });
  expect(noProject.status).toBe(404);
  expect(noProject.headers.get("Content-Type")).toContain("text/html");
});

test("createFetchHandler rewrites /p/ short paths onto the pages serve pipeline", async () => {
  // 部署形态批：vite proxy 的 /p/ rewrite 退役后由 api 自承接——rewrite 后公开根
  // 豁免 / per-root token 鉴权 / ETag 全部复用既有管道（语义与 vite.config.ts 逐字对齐）。
  await mkdir(join(root, "demo", "site"), { recursive: true });
  await writeFile(join(root, "demo", "site", "index.html"), "<h1>hello</h1>");
  await mkdir(join(root, "hello world 中文", "docs"), { recursive: true });
  await writeFile(join(root, "hello world 中文", "docs", "index.html"), "<h1>cjk</h1>");
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const put = await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: [{ urlPath: "/", fsDir: "site", auth: "public" }] }),
    }),
    { upgrade: () => false },
  );
  expect(put.status).toBe(200);

  // cjk 项目：config API 对 encoded 项目名同样可用（/docs 根 = token 鉴权面）。
  const putCjk = await handler(
    new Request("http://localhost/api/projects/hello%20world%20%E4%B8%AD%E6%96%87/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: [{ urlPath: "/docs", fsDir: "docs", auth: "token" }] }),
    }),
    { upgrade: () => false },
  );
  expect(putCjk.status).toBe(200);

  // 公开根：/p/demo/ → 根默认页；/p/demo/index.html 同内容。
  const served = await handler(new Request("http://localhost/p/demo/"), { upgrade: () => false });
  expect(served.status).toBe(200);
  expect(await served.text()).toBe("<h1>hello</h1>");
  const file = await handler(new Request("http://localhost/p/demo/index.html"), {
    upgrade: () => false,
  });
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("<h1>hello</h1>");

  // encoded 项目名（空格/中文）透传不二次解码 → decode 后命中。
  const cjkPath = "http://localhost/p/hello%20world%20%E4%B8%AD%E6%96%87/docs/";
  const token = auth.login("secret").token;

  // token 根经 /p/ 同样受 token 鉴权：未带 → 401（HTML 错误页）；?token= → 200。
  const blocked = await handler(new Request(cjkPath), { upgrade: () => false });
  expect(blocked.status).toBe(401);
  expect(blocked.headers.get("Content-Type")).toContain("text/html");
  const allowed = await handler(new Request(`${cjkPath}?token=${token}`), {
    upgrade: () => false,
  });
  expect(allowed.status).toBe(200);
  expect(await allowed.text()).toBe("<h1>cjk</h1>");
});

test("createFetchHandler keeps bare /api out of the static fallback", async () => {
  // 裸 /api（无尾斜杠）原语义是 404 JSON；静态兜底若只查 startsWith("/api/") 会把
  // 它吞成 SPA 壳。stub 静态面记录进入的 pathname：/api 与 /api/* 都不进，非 api
  // 路径正常进入。
  const seen: string[] = [];
  const auth = new AuthService({
    appPassword: "secret",
    tokenSecret: "test-secret",
    now: () => new Date("2026-05-24T00:00:00.000Z"),
  });
  const handler = createFetchHandler(auth, {
    staticWeb: async (pathname) => {
      seen.push(pathname);
      return undefined;
    },
  });

  const bare = await handler(new Request("http://localhost/api"), { upgrade: () => false });
  expect(bare.status).toBe(404);
  await handler(new Request("http://localhost/api/whatever"), { upgrade: () => false });
  await handler(new Request("http://localhost/"), { upgrade: () => false });

  expect(seen).toEqual(["/"]);
});

test("createFetchHandler requires token auth for token pages roots", async () => {
  await mkdir(join(root, "demo", "site"), { recursive: true });
  await writeFile(join(root, "demo", "site", "index.html"), "<h1>secret</h1>");
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: [{ urlPath: "/", fsDir: "site", auth: "token" }] }),
    }),
    { upgrade: () => false },
  );

  // 无 token → 401。
  const blocked = await handler(
    new Request("http://localhost/api/projects/demo/pages/index.html"),
    { upgrade: () => false },
  );
  expect(blocked.status).toBe(401);

  // 带 token（?token= 查询参数，镜像浏览器 URL）→ 200。
  const token = auth.login("secret").token;
  const ok = await handler(
    new Request(`http://localhost/api/projects/demo/pages/index.html?token=${token}`),
    { upgrade: () => false },
  );
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe("<h1>secret</h1>");
});

test("createFetchHandler serves wiki index and single page (token-guarded, read-only)", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, projectWikiService } = createTestHandler();
  await projectWikiService.writePage("demo", "intro", {
    title: "Introduction",
    content: "# Hello\n\nworld",
    tags: ["a"],
  });

  // 列表需鉴权:无 token → 401(wiki 在统一 token 守卫后,非 public serve)。
  const blocked = await handler(new Request("http://localhost/api/projects/demo/wiki"), {
    upgrade: () => false,
  });
  expect(blocked.status).toBe(401);

  const headers = authHeader(auth);

  // 列表。
  const index = await handler(new Request("http://localhost/api/projects/demo/wiki", { headers }), {
    upgrade: () => false,
  });
  expect(index.status).toBe(200);
  const indexJson = await index.json();
  expect(indexJson.pages).toHaveLength(1);
  expect(indexJson.pages[0].slug).toBe("intro");
  expect(indexJson.pages[0].title).toBe("Introduction");

  // 读单页:frontmatter + body。
  const page = await handler(
    new Request("http://localhost/api/projects/demo/wiki/intro", { headers }),
    { upgrade: () => false },
  );
  expect(page.status).toBe(200);
  const pageJson = await page.json();
  expect(pageJson.slug).toBe("intro");
  expect(pageJson.frontmatter.title).toBe("Introduction");
  expect(pageJson.body).toContain("# Hello");

  // 不存在的页 → 404。
  const missing = await handler(
    new Request("http://localhost/api/projects/demo/wiki/nope", { headers }),
    { upgrade: () => false },
  );
  expect(missing.status).toBe(404);
});

test("createFetchHandler serves MCP ui resource (token-guarded, ui-gated)", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, mcpCapabilitiesStore } = createTestHandler();
  const headers = authHeader(auth);

  // 鉴权在前:无 token → 401。
  const blocked = await handler(
    new Request("http://localhost/api/projects/demo/mcp-ui-resource?uri=ui://ar-hub/wiki-page"),
    { upgrade: () => false },
  );
  expect(blocked.status).toBe(401);

  // ui 未开(内部状态无记录 → 惰性导入全关)→ 404(不暴露原因)。
  const disabled = await handler(
    new Request("http://localhost/api/projects/demo/mcp-ui-resource?uri=ui://ar-hub/wiki-page", {
      headers,
    }),
    { upgrade: () => false },
  );
  expect(disabled.status).toBe(404);

  // 开 ui → 200 { mimeType, html }。
  await mcpCapabilitiesStore.set("demo", "ui", true);
  const ok = await handler(
    new Request("http://localhost/api/projects/demo/mcp-ui-resource?uri=ui://ar-hub/wiki-page", {
      headers,
    }),
    { upgrade: () => false },
  );
  expect(ok.status).toBe(200);
  const okJson = await ok.json();
  expect(okJson.mimeType).toBe("text/html;profile=mcp-app");
  expect(okJson.html).toContain("<!doctype html>");
  expect(okJson.html).toContain("ui/notifications/tool-result");

  // Accept-Encoding: gzip → Content-Encoding: gzip + 字节数收缩(5.65MB 模板传输
  // ~1.2MB);解压后 JSON 与 identity 等价。无 accept-encoding → identity 明文。
  const gz = await handler(
    new Request("http://localhost/api/projects/demo/mcp-ui-resource?uri=ui://ar-hub/wiki-page", {
      headers: { ...headers, "Accept-Encoding": "gzip" },
    }),
    { upgrade: () => false },
  );
  expect(gz.status).toBe(200);
  expect(gz.headers.get("content-encoding")).toBe("gzip");
  const gzBytes = new Uint8Array(await gz.arrayBuffer());
  expect(gzBytes.byteLength).toBeLessThan(okJson.html.length / 2);
  const gzJson = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(gzBytes)));
  expect(gzJson.html).toBe(okJson.html);
  const identity = await handler(
    new Request("http://localhost/api/projects/demo/mcp-ui-resource?uri=ui://ar-hub/wiki-page", {
      headers,
    }),
    { upgrade: () => false },
  );
  expect(identity.headers.get("content-encoding")).toBeNull();

  // 未知 uri → 404。
  const unknown = await handler(
    new Request("http://localhost/api/projects/demo/mcp-ui-resource?uri=ui://ar-hub/no-such", {
      headers,
    }),
    { upgrade: () => false },
  );
  expect(unknown.status).toBe(404);

  // 原型链键不入表(hasOwnProperty 守卫):__proto__/constructor → 404 而非 200 {}。
  for (const uri of ["__proto__", "constructor", "toString"]) {
    const proto = await handler(
      new Request(`http://localhost/api/projects/demo/mcp-ui-resource?uri=${uri}`, { headers }),
      { upgrade: () => false },
    );
    expect(proto.status).toBe(404);
  }

  // project 不存在 → 404(readProjectMcpConfig 内部 resolver 抛 → catch)。
  const missing = await handler(
    new Request(
      "http://localhost/api/projects/no-such-project/mcp-ui-resource?uri=ui://ar-hub/wiki-page",
      {
        headers,
      },
    ),
    { upgrade: () => false },
  );
  expect(missing.status).toBe(404);
});

test("createFetchHandler proxies MCP app tools/call (token-guarded, ui-gated, allowlisted)", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, projectWikiService, mcpCapabilitiesStore } = createTestHandler();
  await projectWikiService.writePage("demo", "intro", {
    title: "Introduction",
    content: "# Hello\n\nworld",
    tags: ["a"],
  });
  const headers = authHeader(auth);
  const call = (body: unknown, name = "demo") =>
    handler(
      new Request(`http://localhost/api/projects/${name}/mcp-hub-tools-call`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
      { upgrade: () => false },
    );

  // 鉴权在前:无 token → 401。
  const blocked = await handler(
    new Request("http://localhost/api/projects/demo/mcp-hub-tools-call", { method: "POST" }),
    { upgrade: () => false },
  );
  expect(blocked.status).toBe(401);

  // ui 未开(内部状态无记录 → 惰性导入全关)→ 404(不暴露原因)。
  const disabled = await call({ name: "wiki_read", arguments: { slug: "intro" } });
  expect(disabled.status).toBe(404);

  // 开 ui。
  await mcpCapabilitiesStore.set("demo", "ui", true);

  // 白名单外(即使页面存在)→ 404。
  const unknownTool = await call({ name: "fs_read", arguments: { path: "/etc" } });
  expect(unknownTool.status).toBe(404);
  // 原型链键不入表(hasOwnProperty 守卫)。
  const protoTool = await call({ name: "constructor", arguments: {} });
  expect(protoTool.status).toBe(404);

  // 白名单内 + 页面存在 → CallToolResult 形状(content + structuredContent,与 hub 工具同包装)。
  const ok = await call({ name: "wiki_read", arguments: { slug: "intro" } });
  expect(ok.status).toBe(200);
  const okJson = await ok.json();
  expect(okJson.content).toEqual([{ type: "text", text: expect.any(String) }]);
  expect(okJson.structuredContent).toEqual({
    kind: "wiki-page",
    slug: "intro",
    title: "Introduction",
    tags: ["a"],
    markdown: "# Hello\n\nworld\n",
  });

  // 白名单内但页面不存在 → ProjectWikiError NOT_FOUND → 404。
  const missingPage = await call({ name: "wiki_read", arguments: { slug: "nope" } });
  expect(missingPage.status).toBe(404);
  expect((await missingPage.json()).error.code).toBe("PROJECT_FILE_NOT_FOUND");

  // project 不存在 → 404。
  const missingProject = await call(
    { name: "wiki_read", arguments: { slug: "intro" } },
    "no-such-project",
  );
  expect(missingProject.status).toBe(404);

  // GET 方法不匹配 → 代理路由不接(落到下游通用路由,非 200 即可,不绑死下游形状)。
  const wrongMethod = await handler(
    new Request("http://localhost/api/projects/demo/mcp-hub-tools-call", { headers }),
    { upgrade: () => false },
  );
  expect(wrongMethod.status).not.toBe(200);
});

test("createFetchHandler proxies MCP app read_file and git_log tools", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, mcpCapabilitiesStore } = createTestHandler();
  await writeFile(join(root, "demo", "notes.txt"), "# Hello\n\nworld");
  await writeFile(join(root, "demo", "pic.png"), "not-a-real-png");
  const headers = authHeader(auth);
  const call = (body: unknown) =>
    handler(
      new Request(`http://localhost/api/projects/demo/mcp-hub-tools-call`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
      { upgrade: () => false },
    );

  // 开 ui(与 wiki 代理用例同款)。
  await mcpCapabilitiesStore.set("demo", "ui", true);

  // read_file text 分支 → 200 CallToolResult(file-preview structuredContent)。
  const ok = await call({ name: "read_file", arguments: { path: "notes.txt" } });
  expect(ok.status).toBe(200);
  const okJson = await ok.json();
  expect(okJson.content).toEqual([{ type: "text", text: expect.any(String) }]);
  expect(okJson.structuredContent).toEqual({
    kind: "file-preview",
    path: "notes.txt",
    name: "notes.txt",
    size: expect.any(Number),
    content: "# Hello\n\nworld",
  });

  // read_file 非 text(image)→ 纯 text 回退文案,无 structuredContent(web kind
  // 守卫不命中 → 通用 MCP 卡)。
  const img = await call({ name: "read_file", arguments: { path: "pic.png" } });
  expect(img.status).toBe(200);
  const imgJson = await img.json();
  expect(imgJson.structuredContent).toBeUndefined();
  expect(imgJson.content[0].text).toContain("Image file (not previewable in card): pic.png");

  // read_file 路径穿越 → ProjectFilesError → 结构化错误(非 200)。
  const escape = await call({ name: "read_file", arguments: { path: "../secret.txt" } });
  expect(escape.status).toBeGreaterThanOrEqual(400);

  // git_log 非 git 目录 → ProjectGitDiffError NOT_REPOSITORY → 400。
  const log = await call({ name: "git_log", arguments: {} });
  expect(log.status).toBe(400);
  expect((await log.json()).error.code).toBe("PROJECT_GIT_NOT_REPOSITORY");
});

test("createFetchHandler proxies canvas tools (create/read/apply + revision conflict as 409)", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler, mcpCapabilitiesStore } = createTestHandler();
  const headers = authHeader(auth);
  const call = (body: unknown) =>
    handler(
      new Request(`http://localhost/api/projects/demo/mcp-hub-tools-call`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
      { upgrade: () => false },
    );

  await mcpCapabilitiesStore.set("demo", "ui", true);

  // create → 200 CallToolResult(canvas-doc structuredContent)。
  const created = await call({
    name: "create_diagram",
    arguments: { title: "画布", elements: [{ id: "e1", type: "rectangle" }] },
  });
  expect(created.status).toBe(200);
  const createdJson = await created.json();
  expect(createdJson.structuredContent.kind).toBe("canvas-doc");
  const docId = createdJson.structuredContent.id as string;

  // read_scene → 元素回读。
  const scene = await call({ name: "read_scene", arguments: { id: docId } });
  expect(scene.status).toBe(200);
  expect((await scene.json()).structuredContent.elements).toEqual([
    { id: "e1", type: "rectangle" },
  ]);

  // apply_operations → revision 2。
  const applied = await call({
    name: "apply_operations",
    arguments: {
      id: docId,
      operations: [{ op: "update", elementId: "e1", patch: { x: 5 } }],
      expectedRevision: 1,
    },
  });
  expect(applied.status).toBe(200);
  expect((await applied.json()).structuredContent.revision).toBe(2);

  // 过期 expectedRevision → ProjectCanvasError 冲突 → 409(非 400/500)。
  const conflict = await call({
    name: "apply_operations",
    arguments: {
      id: docId,
      operations: [{ op: "remove", elementId: "e1" }],
      expectedRevision: 1,
    },
  });
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).error.code).toBe("PROJECT_CANVAS_REVISION_CONFLICT");

  // export_diagram → 原生 excalidraw JSON(响应 envelope 的 content 字段内嵌文件内容)。
  const exported = await call({ name: "export_diagram", arguments: { id: docId } });
  expect(exported.status).toBe(200);
  const exportedJson = await exported.json();
  const envelope = JSON.parse(exportedJson.content[0].text) as { content: string };
  expect(JSON.parse(envelope.content).type).toBe("excalidraw");
});

test("createFetchHandler protects pages config and validates writes", async () => {
  await mkdir(join(root, "demo"));
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  // GET /pages/config 需鉴权：无 auth → 401。
  const blocked = await handler(new Request("http://localhost/api/projects/demo/pages/config"), {
    upgrade: () => false,
  });
  expect(blocked.status).toBe(401);

  // 带 auth 读缺省配置 → 200 + 默认根兜底（生效视图；2026-11-07 default-on）。
  const get = await handler(
    new Request("http://localhost/api/projects/demo/pages/config", { headers }),
    { upgrade: () => false },
  );
  expect(get.status).toBe(200);
  expect((await get.json()).config).toEqual({
    schemaVersion: 1,
    roots: [{ urlPath: "/", fsDir: "site", auth: "public" }],
  });

  // PUT 非 array roots → 400。
  const badBody = await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: "nope" }),
    }),
    { upgrade: () => false },
  );
  expect(badBody.status).toBe(400);
  expect((await badBody.json()).error.code).toBe("PROJECT_PAGES_CONFIG_INVALID");

  // PUT 重复 urlPath → 400（ROOT_CONFLICT）。
  const conflict = await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        roots: [
          { urlPath: "/", fsDir: "site", auth: "public" },
          { urlPath: "/", fsDir: "other", auth: "public" },
        ],
      }),
    }),
    { upgrade: () => false },
  );
  expect(conflict.status).toBe(400);
  expect((await conflict.json()).error.code).toBe("PROJECT_PAGES_ROOT_CONFLICT");
});

test("createFetchHandler serves the default site/ root without config and honors explicit off", async () => {
  // 无 pages.json：site/ 默认兜底 → 无 PUT 直接 200（零配置发布，2026-11-07 拍板）。
  await mkdir(join(root, "demo", "site"), { recursive: true });
  await writeFile(join(root, "demo", "site", "index.html"), "<h1>default</h1>");
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  const served = await handler(new Request("http://localhost/api/projects/demo/pages/"), {
    upgrade: () => false,
  });
  expect(served.status).toBe(200);
  expect(await served.text()).toBe("<h1>default</h1>");

  // PUT roots:[] = 显式关闭发布 → 同请求 404（文件存在即完全按配置，不兜底）。
  const off = await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: [] }),
    }),
    { upgrade: () => false },
  );
  expect(off.status).toBe(200);
  const closed = await handler(new Request("http://localhost/api/projects/demo/pages/"), {
    upgrade: () => false,
  });
  expect(closed.status).toBe(404);
});

test("createFetchHandler rejects pages path escape at HTTP layer", async () => {
  await mkdir(join(root, "demo", "site"), { recursive: true });
  await writeFile(join(root, "secret.txt"), "SECRET");
  const { auth, handler } = createTestHandler();
  const headers = authHeader(auth);

  await handler(
    new Request("http://localhost/api/projects/demo/pages/config", {
      method: "PUT",
      headers,
      body: JSON.stringify({ roots: [{ urlPath: "/", fsDir: "site", auth: "public" }] }),
    }),
    { upgrade: () => false },
  );

  // %2F 不被 URL parser 解码，matcher 解码后得 /../../secret.txt，
  // resolveProjectRelativePath 词法校验即拦（PROJECT_PATH_OUTSIDE_ROOT → 400）。
  // serve 面错误 HTML 化后：400 错误页且**不回显 error.message**（含服务端路径细节，
  // 不泄露给公开面访客——HTML 化的附带安全收益）。
  const escape = await handler(
    new Request("http://localhost/api/projects/demo/pages/..%2F..%2Fsecret.txt"),
    { upgrade: () => false },
  );
  expect(escape.status).toBe(400);
  expect(escape.headers.get("Content-Type")).toContain("text/html");
  expect(await escape.text()).not.toContain("PROJECT_PATH_OUTSIDE_ROOT");
});

const git = async (projectPath: string, args: string[]) => {
  const process = Bun.spawn({
    cmd: ["git", "-C", projectPath, ...args],
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${stderr || stdout}`);
  }

  return stdout;
};

// ── 项目 GitHub clone 导入（POST /api/projects/clone + SSE 进度流） ─────────

test("POST /api/projects/clone → 202 + running；fake exec 完成转 done", async () => {
  const { handler, auth } = createTestHandler();
  const response = await handler(
    new Request("http://localhost/api/projects/clone", {
      method: "POST",
      headers: { ...authHeader(auth), "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/acme/clone-http" }),
    }),
    { upgrade: () => false },
  );
  expect(response.status).toBe(202);
  const body = (await response.json()) as { taskId: string; status: string };
  expect(body.status).toBe("running");
  for (let i = 0; i < 200; i++) {
    const task = projectCloneTaskRegistry.get(body.taskId);
    if (task && task.status !== "running") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(projectCloneTaskRegistry.get(body.taskId)?.status).toBe("done");
  projectCloneTaskRegistry.clear();
});

test("POST /api/projects/clone 非法 URL → 400", async () => {
  const { handler, auth } = createTestHandler();
  const response = await handler(
    new Request("http://localhost/api/projects/clone", {
      method: "POST",
      headers: { ...authHeader(auth), "content-type": "application/json" },
      body: JSON.stringify({ url: "https://gitlab.com/o/r" }),
    }),
    { upgrade: () => false },
  );
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("PROJECT_CLONE_URL_INVALID");
});

test("POST /api/projects/clone 目标目录已存在 → 409 冲突", async () => {
  const { handler, auth } = createTestHandler();
  await mkdir(join(root, "taken"));
  const response = await handler(
    new Request("http://localhost/api/projects/clone", {
      method: "POST",
      headers: { ...authHeader(auth), "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/acme/taken" }),
    }),
    { upgrade: () => false },
  );
  expect(response.status).toBe(409);
  expect((await response.json()).error.code).toBe("PROJECT_CONFLICT");
});

test("GET /api/projects/clone/:taskId/events 未知 taskId → SSE failed 帧（非 404）", async () => {
  const { handler, auth } = createTestHandler();
  const response = await handler(
    new Request("http://localhost/api/projects/clone/nope/events", {
      headers: authHeader(auth),
    }),
    { upgrade: () => false, timeout: () => {} },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const text = await response.text();
  expect(text).toContain("PROJECT_CLONE_TASK_NOT_FOUND");
});

test("POST /api/projects/clone 无 token → 401（全局 /api 守卫）", async () => {
  const { handler } = createTestHandler();
  const response = await handler(
    new Request("http://localhost/api/projects/clone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/acme/x" }),
    }),
    { upgrade: () => false },
  );
  expect(response.status).toBe(401);
});

test("GET /api/projects/clone/:taskId/events 无 token → 401（SSE 路由同受全局守卫）", async () => {
  const { handler } = createTestHandler();
  const response = await handler(new Request("http://localhost/api/projects/clone/nope/events"), {
    upgrade: () => false,
    timeout: () => {},
  });
  expect(response.status).toBe(401);
});
