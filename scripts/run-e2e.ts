import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const artifactsDir = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "test-results/e2e");
const apiLogPath = join(artifactsDir, "e2e-api.log");
const webLogPath = join(artifactsDir, "e2e-web.log");
const password = "secret";

const main = async () => {
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(apiLogPath, "");
  await writeFile(webLogPath, "");

  const tempRoot = await mkdtemp(join(tmpdir(), "agents-remote-e2e-"));
  const projectsRoot = join(tempRoot, "projects");
  const runtimeDir = join(tempRoot, "run");
  const stateDir = join(tempRoot, "state");
  const projectPath = join(projectsRoot, "demo");
  await mkdir(projectPath, { recursive: true });
  await mkdir(join(projectPath, "src"), { recursive: true });
  await mkdir(join(projectPath, ".config"), { recursive: true });
  await writeFile(join(projectPath, "README.md"), "# Demo\n\nfile-browser-e2e-text-ok\n");
  await writeFile(join(projectPath, "src", "index.ts"), "export const fileBrowserE2e = true;\n");
  await writeFile(join(projectPath, ".env.example"), "APP_ENV=demo\n");
  await writeFile(
    join(projectPath, "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><text x="4" y="24">file-browser-e2e-image-ok</text></svg>',
  );
  // MCP Apps 卡片 e2e 面：ui 能力开（mcp-ui-resource / mcp-hub-tools-call 路由的
  // 门控）+ wiki 页。页标题与 mcp-app-card.spec.ts mock 帧里的 stale 内容刻意不同
  // ——刷新钮点击后模板渲染 api 代理真实读到的本文件，标题变化即锁死全链。
  await mkdir(join(projectPath, ".agents-remote"), { recursive: true });
  await writeFile(
    join(projectPath, ".agents-remote", "mcp.json"),
    JSON.stringify({ capabilities: { ui: true } }),
  );
  await mkdir(join(projectPath, "wiki"), { recursive: true });
  await writeFile(
    join(projectPath, "wiki", "intro.md"),
    "---\ntitle: Fresh Wiki Page\ntags:\n  - e2e\n---\n\n# Fresh body\n\nhub wiki service e2e content ok\n",
  );
  await git(projectPath, ["init"]);
  // 分支名固定 main（init 默认名跟本机 init.defaultBranch 走,断言需确定性;
  // unborn branch 上 rename 合法,git ≥2.28）。
  await git(projectPath, ["branch", "-m", "main"]);
  await git(projectPath, ["config", "user.email", "e2e@example.com"]);
  await git(projectPath, ["config", "user.name", "E2E User"]);
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "initial"]);
  // 「查看分支」上下文 e2e：第二个本地分支固定停在 initial（不 checkout），
  // 供 git-diff.spec 断言「查看非检出分支 → 工作区隐藏、历史跟随」。
  await git(projectPath, ["branch", "e2e-view"]);
  await writeFile(
    join(projectPath, "README.md"),
    "# Demo\n\nfile-browser-e2e-text-ok\n\ngit-diff-e2e-worktree-ok\n",
  );
  await writeFile(
    join(projectPath, "src", "index.ts"),
    "export const fileBrowserE2e = true;\nexport const gitDiffE2eStaged = true;\n",
  );
  await git(projectPath, ["add", "src/index.ts"]);
  await writeFile(join(projectPath, "notes.txt"), "git-diff-e2e-untracked-ok\n");
  await mkdir(runtimeDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });

  // codex 历史列表 e2e 面（批 F）：CODEX_HOME seam 指向 fixture home，api 扫描永不碰
  // 真实 ~/.codex。两份 rollout（demo + other 项目各一）= 项目作用域 cwd 过滤 + 全局段
  // projectName 限定符 + resume 分流断言的数据源。
  const codexHome = join(tempRoot, "codex-home");
  const codexBucket = join(codexHome, "sessions", "2026", "10", "29");
  await mkdir(codexBucket, { recursive: true });
  const otherProjectPath = join(projectsRoot, "other");
  await mkdir(otherProjectPath, { recursive: true });
  await writeFile(
    join(otherProjectPath, "README.md"),
    "# Other\n\ncodex-history-e2e-second-project\n",
  );
  const rollout = (threadId: string, cwd: string, firstMessage: string) =>
    [
      {
        timestamp: "2026-10-29T11:00:00.000Z",
        ordinal: 0,
        type: "session_meta",
        payload: { id: threadId, timestamp: "2026-10-29T11:00:00.000Z", cwd },
      },
      {
        timestamp: "2026-10-29T11:00:01.000Z",
        ordinal: 1,
        type: "event_msg",
        payload: { type: "user_message", message: firstMessage },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n");
  const CODEX_THREAD_DEMO = "eeeeeeee-1111-4111-8111-111111111111";
  const CODEX_THREAD_OTHER = "eeeeeeee-2222-4222-8222-222222222222";
  await writeFile(
    join(codexBucket, `rollout-2026-10-29T11-00-00-${CODEX_THREAD_DEMO}.jsonl`),
    rollout(CODEX_THREAD_DEMO, projectPath, "codex-e2e-history-demo"),
  );
  await writeFile(
    join(codexBucket, `rollout-2026-10-29T11-00-00-${CODEX_THREAD_OTHER}.jsonl`),
    rollout(CODEX_THREAD_OTHER, otherProjectPath, "codex-e2e-history-other"),
  );

  const apiPort = await freePort();
  const webPort = await freePort();
  // MCP hub 默认固定 43013，本地常驻 ar-dev api 时 E2E 第二实例必撞（EADDRINUSE）——
  // 显式分配自由端口隔离，避免依赖「此刻 43013 恰好空着」。
  const mcpPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;

  // 直接以包目录为 cwd 启动 script（不走 `bun run --filter`——force install 后实测该
  // 路径 vite 静默挂起无输出，包内 `bun run dev` 正常；直跑也少一层 bun run 中间进程，
  // 孤儿化面更小）。
  const packageDir = (name: "api" | "web") => join(import.meta.dir, "..", name);
  const api = spawnLogged(["bun", "--watch", "src/index.ts"], packageDir("api"), apiLogPath, {
    API_PORT: String(apiPort),
    APP_PASSWORD: password,
    PROJECTS_ROOT: projectsRoot,
    AGENTS_REMOTE_RUN_DIR: runtimeDir,
    AGENTS_REMOTE_STATE_DIR: stateDir,
    AGENTS_REMOTE_SESSION_PREFIX: "e2e-ar",
    MCP_PORT: String(mcpPort),
    CODEX_HOME: codexHome,
  });
  const web = spawnLogged(
    ["bun", "run", "dev", "--", "--host", "127.0.0.1", "--port", String(webPort)],
    packageDir("web"),
    webLogPath,
    {
      WEB_API_PROXY_TARGET: apiUrl,
    },
  );

  try {
    await waitForUrl(`${apiUrl}/api/health`, "api");
    await waitForUrl(webUrl, "web");

    const playwright = Bun.spawn({
      // 可选透传 spec 路径（如 `bun run scripts/run-e2e.ts mobile-nav.spec.ts`）；不带则跑全量。
      cmd: ["bun", "x", "playwright", "test", ...(process.argv[2] ? [process.argv[2]] : [])],
      env: {
        ...process.env,
        E2E_BASE_URL: webUrl,
        E2E_PASSWORD: password,
        E2E_PROJECT_NAME: "demo",
        // demo 仓库真实路径（mcp-app-card git 卡测试自建 git 现场用——测试间共享
        // 一个文件系统仓库，谁先跑谁改状态，断言前提必须自建而非依赖初始构造）。
        E2E_PROJECTS_ROOT: projectsRoot,
        E2E_ARTIFACTS_DIR: artifactsDir,
      },
      stderr: "inherit",
      stdout: "inherit",
    });
    const exitCode = await playwright.exited;

    if (exitCode !== 0) {
      throw new Error(`Playwright exited with ${exitCode}`);
    }
  } finally {
    killProcessGroup(api);
    killProcessGroup(web);
    await Promise.allSettled([api.exited, web.exited]);
    await cleanupTmuxSessions("e2e-ar-");
    await rm(tempRoot, { force: true, recursive: true });
  }
};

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
};

const spawnLogged = (cmd: string[], cwd: string, logPath: string, env: Record<string, string>) => {
  return Bun.spawn({
    cmd,
    cwd,
    env: { ...process.env, ...env },
    stderr: Bun.file(logPath),
    stdout: Bun.file(logPath),
    // 独立进程组：`bun run --filter` 会再 fork 内层 server（bun --watch / vite），
    // 普通 kill() 只杀外层、内层孤儿化（实测历轮 E2E 累积 11 个 api 孤儿吃掉 ~1.3GB
    // 内存，swap 打满后 chromium 被杀 → 大面积 context 崩溃）。detached 让整棵树独立
    // 成组，finally 里按 -pgid 整组回收。
    detached: true,
  });
};

/** 杀整个进程组（负 PID = 组内全部；detached 子进程是其组长）。 */
const killProcessGroup = (proc: ReturnType<typeof spawnLogged>) => {
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    // 组已不存在（正常退出）——兜底单杀，忽略错误。
    try {
      proc.kill();
    } catch {
      /* 已退出 */
    }
  }
};

const waitForUrl = async (url: string, label: string) => {
  const startedAt = Date.now();
  let lastError: unknown;

  while (Date.now() - startedAt < 30_000) {
    try {
      const response = await fetch(url);

      if (response.ok) {
        return;
      }

      lastError = new Error(`${label} returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    await Bun.sleep(250);
  }

  throw new Error(`${label} did not become ready at ${url}: ${String(lastError)}`);
};

const cleanupTmuxSessions = async (prefix: string) => {
  try {
    const result = Bun.spawn({
      cmd: ["tmux", "list-sessions", "-F", "#{session_name}"],
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(result.stdout).text();
    const sessions = stdout.split("\n").filter((name) => name.startsWith(prefix));
    for (const name of sessions) {
      Bun.spawn({ cmd: ["tmux", "kill-session", "-t", name], stderr: "pipe" });
    }
  } catch {
    // tmux not available or no sessions — ignore
  }
};

const freePort = async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () => new Response("ok"),
  });
  const port = server.port;
  await server.stop(true);
  return port;
};

await main();
