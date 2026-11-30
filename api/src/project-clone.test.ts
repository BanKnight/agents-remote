import { lstat, mkdtemp, rm, mkdir, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  normalizeGithubCloneUrl,
  resolveCloneTargetName,
  ProjectCloneError,
  CloneTaskRegistry,
  ProjectCloneService,
  projectCloneTaskRegistry,
  handleProjectCloneTaskEvents,
  cloneResultWithArtifactCheck,
} from "./project-clone";
import type { ProjectCloneTaskFrame } from "@agents-remote/shared";
import { ProjectService } from "./projects";

/** 测试隔离：清空单例 registry。 */
function clearRegistry(): void {
  projectCloneTaskRegistry.clear();
}

/** 轮询 registry 直到任务终态（fake-exec 下毫秒级完成）。 */
async function waitForTaskTerminal(taskId: string): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const task = projectCloneTaskRegistry.get(taskId);
    if (task && task.status !== "running") return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("task not terminal in time");
}

// ── URL 归一化矩阵 ───────────────────────────────────────────────────

describe("normalizeGithubCloneUrl — 合法形态", () => {
  const valid: Array<[string, string, string]> = [
    // [input, expected url, expected repoName]
    [
      "https://github.com/anthropics/claude-code.git",
      "https://github.com/anthropics/claude-code.git",
      "claude-code",
    ],
    ["https://github.com/o/r", "https://github.com/o/r.git", "r"],
    ["https://www.github.com/o/r", "https://github.com/o/r.git", "r"],
    ["http://github.com/o/r", "https://github.com/o/r.git", "r"],
    ["http://www.github.com/o/r", "https://github.com/o/r.git", "r"],
    ["github.com/o/r", "https://github.com/o/r.git", "r"],
    ["www.github.com/o/r.git", "https://github.com/o/r.git", "r"],
    ["https://github.com/o/r/", "https://github.com/o/r.git", "r"],
    ["https://github.com/o/r?tab=readme", "https://github.com/o/r.git", "r"],
    ["https://github.com/o/r#readme", "https://github.com/o/r.git", "r"],
    ["https://GITHUB.com/O/R", "https://github.com/O/R.git", "R"],
  ];
  for (const [input, url, repoName] of valid) {
    it(`归一化：${input}`, () => {
      const result = normalizeGithubCloneUrl(input);
      expect(result.url).toBe(url);
      expect(result.repoName).toBe(repoName);
    });
  }
});

describe("normalizeGithubCloneUrl — 非法形态", () => {
  const invalid: Array<[string, string]> = [
    ["", "required"],
    ["   ", "required"],
    ["git@github.com:owner/repo.git", "SSH"],
    ["ssh://git@github.com/owner/repo.git", "SSH"],
    ["https://gitlab.com/o/r", "github.com"],
    ["https://github.com/o", "owner/repo"],
    ["https://github.com/o/r/tree/main", "owner/repo"],
    ["https://github.com/o/r%20x", "segment"],
    ["https://github.com/../repo", "segment"],
    ["https://github.com/.hidden/repo", "segment"],
    ["https://user@github.com/o/r", "credentials"],
    ["https://user:pass@github.com/o/r", "credentials"],
    ["https://github.com/o/r..t", "not-start-dot ok"], // 带点段合法，占位防误拒
  ];
  it("合法带点段不被误拒（r..t 过白名单，等价合法目录名）", () => {
    expect(normalizeGithubCloneUrl("https://github.com/o/r..t").repoName).toBe("r..t");
  });
  for (const [input, hint] of invalid) {
    if (input.includes("r..t")) continue;
    it(`拒绝：${input || "(空)"}（${hint}）`, () => {
      expect(() => normalizeGithubCloneUrl(input)).toThrow(ProjectCloneError);
      try {
        normalizeGithubCloneUrl(input);
      } catch (error) {
        expect(error).toBeInstanceOf(ProjectCloneError);
        if (error instanceof ProjectCloneError) {
          expect(error.code).toBe("PROJECT_CLONE_URL_INVALID");
        }
      }
    });
  }
});

// ── resolveCloneTargetName ───────────────────────────────────────────

describe("resolveCloneTargetName", () => {
  it("缺省取 repoName", () => {
    expect(resolveCloneTargetName(undefined, "hello-world")).toBe("hello-world");
    expect(resolveCloneTargetName("   ", "hello-world")).toBe("hello-world");
  });
  it("显式名生效", () => {
    expect(resolveCloneTargetName(" my-lib ", "hello-world")).toBe("my-lib");
  });
  it("显式名非法拒（斜杠）", () => {
    expect(() => resolveCloneTargetName("a/b", "repo")).toThrow(ProjectCloneError);
  });
  it("显式名点开头拒", () => {
    expect(() => resolveCloneTargetName(".store", "repo")).toThrow(ProjectCloneError);
  });
});

// ── CloneTaskRegistry ────────────────────────────────────────────────

describe("CloneTaskRegistry", () => {
  it("startOrJoin 新建：joined=false、urlMatches=true", () => {
    const registry = new CloneTaskRegistry();
    const first = registry.startOrJoin("https://github.com/a/b.git", "b");
    expect(first.joined).toBe(false);
    expect(first.urlMatches).toBe(true);
    expect(first.status).toBe("running");
    registry.clear();
  });

  it("同名同 URL running 中 → join 复用 taskId（防双击）", () => {
    const registry = new CloneTaskRegistry();
    const first = registry.startOrJoin("https://github.com/a/b.git", "b");
    const second = registry.startOrJoin("https://github.com/a/b.git", "b");
    expect(second.joined).toBe(true);
    expect(second.urlMatches).toBe(true);
    expect(second.taskId).toBe(first.taskId);
    registry.clear();
  });

  it("同名异 URL → joined=true + urlMatches=false（路由层 409 信号）", () => {
    const registry = new CloneTaskRegistry();
    registry.startOrJoin("https://github.com/a/b.git", "b");
    const second = registry.startOrJoin("https://github.com/a/c.git", "b");
    expect(second.joined).toBe(true);
    expect(second.urlMatches).toBe(false);
    registry.clear();
  });

  it("终态后新请求起新 task（runningByTarget 摘除）", () => {
    const registry = new CloneTaskRegistry();
    const first = registry.startOrJoin("https://github.com/a/b.git", "b");
    registry.finish(first.taskId, { status: "failed", code: "X", message: "m" });
    const second = registry.startOrJoin("https://github.com/a/b.git", "b");
    expect(second.joined).toBe(false);
    expect(second.taskId).not.toBe(first.taskId);
    registry.clear();
  });

  it("update 广播 stage 帧；finish 幂等", () => {
    const registry = new CloneTaskRegistry();
    const created = registry.startOrJoin("https://github.com/a/b.git", "b");
    const frames: string[] = [];
    registry.subscribe(created.taskId, (frame) =>
      frames.push(`${frame.status}:${frame.stage ?? "-"}`),
    );
    registry.update(created.taskId, { stage: "cloning" });
    expect(frames.at(-1)).toBe("running:cloning");
    registry.finish(created.taskId, {
      status: "done",
      project: { name: "b", path: "/tmp/b", agentSessionCount: 0, terminalSessionCount: 0 },
    });
    // stage 持久保留最后一次 update 的值（done 帧仍带 cloning）
    expect(frames.at(-1)).toBe("done:cloning");
    registry.finish(created.taskId, { status: "failed", code: "X", message: "m" }); // 幂等：无效
    expect(frames.at(-1)).toBe("done:cloning");
    registry.clear();
  });

  it("subscribe 立即回当前帧；终态后 subscribe 只回调一次", () => {
    const registry = new CloneTaskRegistry();
    const created = registry.startOrJoin("https://github.com/a/b.git", "b");
    const frames: string[] = [];
    registry.finish(created.taskId, {
      status: "done",
      project: { name: "b", path: "/tmp/b", agentSessionCount: 0, terminalSessionCount: 0 },
    });
    registry.subscribe(created.taskId, (frame) => frames.push(frame.status));
    expect(frames).toEqual(["done"]);
    registry.clear();
  });
});

// ── ProjectCloneService（fake-exec 服务级） ──────────────────────────

describe("ProjectCloneService — fake-exec", () => {
  let root: string;
  let service: ProjectCloneService;

  beforeEach(async () => {
    clearRegistry();
    root = await mkdtemp(join(tmpdir(), "ar-clone-svc-"));
    service = new ProjectCloneService({
      projectsRoot: root,
      projectService: new ProjectService(root),
      exec: async ({ name, root: r }) => {
        // fake：在目标目录造半成品（模拟 git 中途产物），行为按 name 分派——
        // 入口层 URL 白名单只放行真实 github.com 形态，fake scheme 进不了 startClone。
        if (name === "alpha") {
          await mkdir(join(r, name), { recursive: true });
          return { exitCode: 0, stderr: "" };
        }
        if (name === "bravo") {
          const dir = join(r, name);
          await mkdir(dir, { recursive: true });
          await mkdir(join(dir, "objects"));
          return { exitCode: 128, stderr: "fatal: network error" };
        }
        if (name === "charlie") {
          // 目录已被并发他者创建 → git 报 already exists → 服务层绝不删
          const dir = join(r, name);
          await mkdir(join(dir, "precious"), { recursive: true });
          return {
            exitCode: 128,
            stderr: `fatal: destination path '${name}' already exists and is not an empty directory.`,
          };
        }
        return { exitCode: 1, stderr: "fatal: unexpected" };
      },
    });
  });

  afterEach(async () => {
    clearRegistry();
    await rm(root, { recursive: true, force: true });
  });

  it("成功路径：202 → 目录落盘 → done 帧 project.name 正确", async () => {
    const res = await service.startClone({ url: "https://github.com/acme/alpha", name: "alpha" });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { taskId: string; status: string };
    expect(body.status).toBe("running");
    await waitForTaskTerminal(body.taskId);
    const task = projectCloneTaskRegistry.get(body.taskId);
    expect(task?.status).toBe("done");
    expect(task?.result?.project?.name).toBe("alpha");
    const st = await stat(join(root, "alpha"));
    expect(st.isDirectory()).toBe(true);
    expect((await service.deps.projectService.listProjects()).map((p) => p.name)).toContain(
      "alpha",
    );
  });

  it("exec 失败 → 清理半成品目录 + failed 帧 PROJECT_CLONE_FAILED", async () => {
    const res = await service.startClone({ url: "https://github.com/acme/bravo", name: "bravo" });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { taskId: string };
    await waitForTaskTerminal(body.taskId);
    const task = projectCloneTaskRegistry.get(body.taskId);
    expect(task?.status).toBe("failed");
    expect(task?.error?.code).toBe("PROJECT_CLONE_FAILED");
    await new Promise((r) => setTimeout(r, 0));
    await expect(stat(join(root, "bravo"))).rejects.toThrow();
  });
  it("already-exists 分类：保留既有目录 + failed 帧 PROJECT_CONFLICT", async () => {
    const res = await service.startClone({
      url: "https://github.com/acme/charlie",
      name: "charlie",
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { taskId: string };
    await waitForTaskTerminal(body.taskId);
    const task = projectCloneTaskRegistry.get(body.taskId);
    expect(task?.status).toBe("failed");
    expect(task?.error?.code).toBe("PROJECT_CONFLICT");
    // 既有目录（precious 标记）绝不删除
    const st = await stat(join(root, "charlie", "precious"));
    expect(st.isDirectory()).toBe(true);
  });

  it("join 去重：同 URL 双 POST 复用 taskId（防双击）", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    // 覆盖 exec：拦住 alpha 直到放行，制造「running 中」窗口
    service = new ProjectCloneService({
      projectsRoot: root,
      projectService: new ProjectService(root),
      exec: async ({ name, root: r }) => {
        if (name === "alpha") await gate;
        await mkdir(join(r, name), { recursive: true });
        return { exitCode: 0, stderr: "" };
      },
    });
    const first = await service.startClone({ url: "https://github.com/acme/alpha", name: "alpha" });
    const firstBody = (await first.json()) as { taskId: string };
    // 第二发同 URL 同名：join 复用 taskId，不起新 exec
    const second = await service.startClone({
      url: "https://github.com/acme/alpha",
      name: "alpha",
    });
    expect(second.status).toBe(202);
    const secondBody = (await second.json()) as { taskId: string };
    expect(secondBody.taskId).toBe(firstBody.taskId);
    release!();
    await waitForTaskTerminal(firstBody.taskId);
    expect(projectCloneTaskRegistry.get(firstBody.taskId)?.status).toBe("done");
  });

  it("异 URL 同名 running 中 → 409 冲突", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    service = new ProjectCloneService({
      projectsRoot: root,
      projectService: new ProjectService(root),
      exec: async ({ name, root: r }) => {
        if (name === "alpha") await gate;
        await mkdir(join(r, name), { recursive: true });
        return { exitCode: 0, stderr: "" };
      },
    });
    const first = await service.startClone({ url: "https://github.com/acme/alpha", name: "alpha" });
    expect(first.status).toBe(202);
    const second = await service.startClone({ url: "https://github.com/other/zzz", name: "alpha" });
    expect(second.status).toBe(409);
    const firstBody = (await first.json()) as { taskId: string };
    release!();
    await waitForTaskTerminal(firstBody.taskId);
    expect(projectCloneTaskRegistry.get(firstBody.taskId)?.status).toBe("done");
  });

  it("非法 URL 同步 400（不进后台）", async () => {
    const res = await service.startClone({ url: "git@github.com:o/r.git", name: "x" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_CLONE_URL_INVALID");
  });

  it("非法 name 同步 400（不进后台）", async () => {
    const res = await service.startClone({ url: "https://github.com/acme/alpha", name: "a/b" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_NAME_INVALID");
  });

  it("全局并发上限：2 个 running 中新任务 → 429；join 不受限；终态后额度释放", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    service = new ProjectCloneService({
      projectsRoot: root,
      projectService: new ProjectService(root),
      exec: async ({ name, root: r }) => {
        if (name !== "charlie") await gate; // alpha/bravo 卡 gate 占满额度；charlie 放行造 join 靶
        await mkdir(join(r, name), { recursive: true });
        return { exitCode: 0, stderr: "" };
      },
    });
    const first = await service.startClone({ url: "https://github.com/acme/alpha", name: "alpha" });
    const second = await service.startClone({
      url: "https://github.com/acme/bravo",
      name: "bravo",
    });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    // 第 3 个新任务 → 429 BUSY
    const third = await service.startClone({ url: "https://github.com/acme/delta", name: "delta" });
    expect(third.status).toBe(429);
    const thirdBody = (await third.json()) as { error: { code: string } };
    expect(thirdBody.error.code).toBe("PROJECT_CLONE_BUSY");
    // join 既有任务不受上限约束
    const joinRes = await service.startClone({
      url: "https://github.com/acme/alpha",
      name: "alpha",
    });
    expect(joinRes.status).toBe(202);
    // 放行 → 终态 → 额度释放 → delta 重试成功
    release!();
    const firstBody = (await first.json()) as { taskId: string };
    await waitForTaskTerminal(firstBody.taskId);
    const retry = await service.startClone({ url: "https://github.com/acme/delta", name: "delta" });
    expect(retry.status).toBe(202);
    const retryBody = (await retry.json()) as { taskId: string };
    await waitForTaskTerminal(retryBody.taskId);
  });

  it("清理守卫：失败清理绝不删用户自建 symlink（lstat 拒）", async () => {
    // 悬空 symlink：预检 stat ENOENT → git 失败（非 already-exists 文案）→ 落清理分支
    await symlink(join(root, "nonexistent"), join(root, "gamma"));
    service = new ProjectCloneService({
      projectsRoot: root,
      projectService: new ProjectService(root),
      exec: async () => ({ exitCode: 1, stderr: "fatal: boom" }),
    });
    const res = await service.startClone({ url: "https://github.com/acme/gamma", name: "gamma" });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { taskId: string };
    await waitForTaskTerminal(body.taskId);
    const task = projectCloneTaskRegistry.get(body.taskId);
    expect(task?.status).toBe("failed");
    expect(task?.error?.code).toBe("PROJECT_CLONE_FAILED");
    // symlink 本身未被 rm 删除
    const st = await lstat(join(root, "gamma"));
    expect(st.isSymbolicLink()).toBe(true);
  });
});

// ── 真 git 轨道（file:// 远端，本地毫秒级，无网络） ────────────────────

describe("ProjectCloneService — 真 git cloneInto", () => {
  it("file:// 远端 clone 成功：目录/历史/origin/纳管四要素齐", async () => {
    const root = await mkdtemp(join(tmpdir(), "ar-clone-real-"));
    const remote = join(root, "remote.git");
    const bare = Bun.spawnSync(["git", "init", "-q", "--bare", remote]);
    if (bare.exitCode !== 0) throw new Error("git init --bare failed");
    const seed = join(root, "seed");
    Bun.spawnSync(["git", "init", "-q", seed]);
    Bun.spawnSync(["git", "-C", seed, "config", "user.email", "t@t.t"]);
    Bun.spawnSync(["git", "-C", seed, "config", "user.name", "t"]);
    Bun.spawnSync(["git", "-C", seed, "commit", "--allow-empty", "-m", "init"]);
    Bun.spawnSync(["git", "-C", seed, "push", "-q", remote, "HEAD"]);
    const service = new ProjectCloneService({
      projectsRoot: root,
      projectService: new ProjectService(root),
      // 真 git 但走 spawnSync：bun #46142（1.3.14 负载下 async spawn 假成功）在全量套件
      // 并发下干扰默认 executor（async runCliTool）——测试意图是验证 cloneInto 的真实
      // git 编排，executor 的 spawn 面另由 fake-exec 服务级 + cli-process 单测覆盖。
      exec: async ({ url, name, root: r }) => {
        const probe = Bun.spawnSync(["git", "clone", "--", url, name], {
          cwd: r,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
        return { exitCode: probe.exitCode, stderr: probe.stderr.toString() };
      },
    });
    await service.cloneInto("work", `file://${remote}`);
    const st = await stat(join(root, "work", ".git"));
    expect(st.isDirectory()).toBe(true);
    const log = Bun.spawnSync(["git", "-C", join(root, "work"), "log", "--oneline"]);
    expect(log.exitCode).toBe(0);
    expect(log.stdout.toString()).toContain("init");
    const origin = Bun.spawnSync(["git", "-C", join(root, "work"), "remote", "get-url", "origin"]);
    expect(origin.stdout.toString().trim()).toBe(`file://${remote}`);
    const list = await service.deps.projectService.listProjects();
    expect(list.map((p) => p.name)).toContain("work");
    await rm(root, { recursive: true, force: true });
  });
});

// ── handleProjectCloneTaskEvents（SSE handler，镜像 skill-tasks 先例） ──

function makeServerSpy() {
  const timeouts: number[] = [];
  const server = {
    timeout: (_req: Request, seconds: number) => {
      timeouts.push(seconds);
    },
  };
  return { server, timeouts };
}

async function readStream(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const dec = new TextDecoder();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
}

function parseFrames(text: string): ProjectCloneTaskFrame[] {
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as ProjectCloneTaskFrame);
}

function cloneTaskUrl(taskId: string): URL {
  return new URL(`http://x/api/projects/clone/${taskId}/events`);
}

describe("handleProjectCloneTaskEvents", () => {
  it("非匹配路径 → undefined", async () => {
    const { server } = makeServerSpy();
    const url = new URL("http://x/api/projects/clone");
    const res = await handleProjectCloneTaskEvents(new Request(url), url, server);
    expect(res).toBeUndefined();
  });

  it("server.timeout(req, 0) 禁 idle 超时", async () => {
    const { server, timeouts } = makeServerSpy();
    const url = cloneTaskUrl("nonexistent");
    const res = await handleProjectCloneTaskEvents(new Request(url), url, server);
    expect(res).toBeDefined();
    expect(timeouts).toEqual([0]);
  });

  it("未知 taskId → PROJECT_CLONE_TASK_NOT_FOUND failed 帧后关闭（不发 404）", async () => {
    const { server } = makeServerSpy();
    const url = cloneTaskUrl("nope");
    const res = await handleProjectCloneTaskEvents(new Request(url), url, server);
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toBe("text/event-stream");
    const frames = parseFrames(await readStream(res!));
    expect(frames).toHaveLength(1);
    expect(frames[0].status).toBe("failed");
    expect(frames[0].error?.code).toBe("PROJECT_CLONE_TASK_NOT_FOUND");
  });

  it("终态任务 → 晚订阅者拿终态帧后关闭", async () => {
    const created = projectCloneTaskRegistry.startOrJoin("https://github.com/a/b.git", "b");
    projectCloneTaskRegistry.finish(created.taskId, {
      status: "done",
      project: { name: "b", path: "/tmp/b", agentSessionCount: 0, terminalSessionCount: 0 },
    });
    const { server } = makeServerSpy();
    const url = cloneTaskUrl(created.taskId);
    const res = await handleProjectCloneTaskEvents(new Request(url), url, server);
    const frames = parseFrames(await readStream(res!));
    expect(frames).toHaveLength(1);
    expect(frames[0].status).toBe("done");
    expect(frames[0].project?.name).toBe("b");
    projectCloneTaskRegistry.clear();
  });

  it("running 任务 → 首帧 running；finish 推 done 后关闭", async () => {
    const created = projectCloneTaskRegistry.startOrJoin("https://github.com/a/b.git", "b");
    const { server } = makeServerSpy();
    const url = cloneTaskUrl(created.taskId);
    const res = await handleProjectCloneTaskEvents(new Request(url), url, server);
    const reader = res!.body!.getReader();
    const dec = new TextDecoder();

    // 首帧：running（subscribe 立即同步推）
    const first = await reader.read();
    const f1 = JSON.parse(
      dec
        .decode(first.value)
        .replace(/^data: /, "")
        .trim(),
    ) as ProjectCloneTaskFrame;
    expect(f1.status).toBe("running");

    // 触发终态 → subscriber 回调推 done + close
    projectCloneTaskRegistry.finish(created.taskId, {
      status: "done",
      project: { name: "b", path: "/tmp/b", agentSessionCount: 0, terminalSessionCount: 0 },
    });
    const second = await reader.read();
    const f2 = JSON.parse(
      dec
        .decode(second.value)
        .replace(/^data: /, "")
        .trim(),
    ) as ProjectCloneTaskFrame;
    expect(f2.status).toBe("done");
    expect(f2.project?.name).toBe("b");
    projectCloneTaskRegistry.clear();
  });
});

// ── cloneResultWithArtifactCheck（bun #46142 假成功防护） ─────────────

describe("cloneResultWithArtifactCheck", () => {
  it("exit 0 + .git 存在 → 原样透传", async () => {
    const root = await mkdtemp(join(tmpdir(), "ar-clone-art-"));
    await mkdir(join(root, "repo", ".git"), { recursive: true });
    const result = { exitCode: 0, stderr: "Cloning into 'repo'..." };
    expect(await cloneResultWithArtifactCheck(result, join(root, "repo", ".git"))).toBe(result);
    await rm(root, { recursive: true, force: true });
  });

  it("exit 0 但 .git 缺失 → 转失败（spawn 假成功）", async () => {
    const root = await mkdtemp(join(tmpdir(), "ar-clone-art2-"));
    const converted = await cloneResultWithArtifactCheck(
      { exitCode: 0, stderr: "" },
      join(root, "ghost", ".git"),
    );
    expect(converted.exitCode).not.toBe(0);
    expect(converted.stderr).toContain("spawn race");
    await rm(root, { recursive: true, force: true });
  });

  it("exit 非 0 → 原样透传（不查产物）", async () => {
    const result = { exitCode: 128, stderr: "fatal: network error" };
    expect(await cloneResultWithArtifactCheck(result, "/nonexistent/.git")).toBe(result);
  });
});
