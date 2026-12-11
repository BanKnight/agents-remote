import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as agentHistory from "./agent-history";
import { SessionRegistry, SessionRegistryError, createRuntimeKey } from "./session-registry";

let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "agents-remote-sessions-"));
});

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

const project = {
  name: "hello world 中文",
  path: "/projects/hello world 中文",
};

const fixedNow = () => new Date("2026-05-25T00:00:00.000Z");

test("SessionRegistry creates Agent and Terminal metadata with separate DTO semantics", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: (type) => (type === "agent" ? "agent_abcdef123456" : "terminal_abcdef123456"),
  });

  const agent = await registry.createAgentSession({ project, provider: "claude" });
  const terminal = await registry.createTerminalSession({ project });
  const agents = await registry.listAgentSessions(project.name);
  const terminals = await registry.listTerminalSessions(project.name);
  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_abcdef123456.json"), "utf8"),
  );

  expect(agent.provider).toBe("claude");
  expect(agent.displayName).toBe("Claude Agent abcdef");
  expect(terminal.displayName).toBe("Terminal abcdef");
  expect(agents).toEqual([agent]);
  expect(terminals).toEqual([terminal]);
  expect(agents[0].updatedAt).toBe(metadata.updatedAt);
  expect(terminals[0]).toHaveProperty("updatedAt");
  expect(metadata.projectName).toBe("hello world 中文");
  expect(metadata.projectPath).toBe("/projects/hello world 中文");
  expect(metadata.type).toBe("agent");
  expect(metadata.runtimeKey).not.toContain(" ");
  expect(metadata.runtimeKey).not.toContain("中文");
});

test("SessionRegistry uses provider profiles for default Agent display names", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_display123456",
  });

  const agent = await registry.createAgentSession({ project, provider: "codex" });

  expect(agent.displayName).toBe("Codex Agent displa");
});

test("createRuntimeKey keeps original project names out of runtime resource names", () => {
  const name = createRuntimeKey("hello world 中文", "agent", "codex", "agent_1234567890abcdef");

  expect(name).toStartWith("ar-agent-codex-");
  expect(name).toContain("hello-world");
  expect(name).toContain("agent_123456");
  expect(name).not.toContain("中文");
  expect(name).not.toContain(" ");
});

test("SessionRegistry removes stale metadata when runtime no longer exists", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_stale123456",
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
    },
  });

  await registry.createTerminalSession({ project });
  const sessions = await registry.listTerminalSessions(project.name);
  const missing = await registry.getTerminalSession(project.name, "terminal_stale123456");

  expect(sessions).toEqual([]);
  expect(missing).toBeUndefined();
  await expect(
    readFile(join(stateDir, "sessions", "terminal_stale123456.json"), "utf8"),
  ).rejects.toThrow();
});

test("SessionRegistry close terminates runtime and removes metadata", async () => {
  const closed: string[] = [];
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_close123456",
    runtime: {
      async exists() {
        return true;
      },
      async close(runtimeKey) {
        closed.push(runtimeKey);
      },
    },
  });

  const created = await registry.createTerminalSession({ project });
  const closedSession = await registry.closeTerminalSession(project.name, created.id);
  const sessions = await registry.listTerminalSessions(project.name);

  expect(closed).toEqual([expect.stringContaining("terminal")]);
  expect(closedSession?.status).toBe("closed");
  expect(sessions).toEqual([]);
});

test("SessionRegistry scopes lookups by project and session type", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: (type) => (type === "agent" ? "agent_scope123456" : "terminal_scope123456"),
  });

  await registry.createAgentSession({ project, provider: "codex" });
  await registry.createTerminalSession({ project });

  expect(await registry.getAgentSession("other", "agent_scope123456")).toBeUndefined();
  expect(await registry.getTerminalSession(project.name, "agent_scope123456")).toBeUndefined();
  expect(await registry.getAgentSession(project.name, "agent_scope123456")).toMatchObject({
    provider: "codex",
    projectName: project.name,
  });
});

test("SessionRegistry starts Agent sessions through provider-aware runtime seam", async () => {
  const started: string[] = [];
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_start123456",
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async startAgent(metadata) {
        started.push(`${metadata.provider}:${metadata.runtimeKey}`);
      },
    },
  });

  const agent = await registry.createAgentSession({ project, provider: "codex" });

  expect(agent.provider).toBe("codex");
  expect(started).toEqual([expect.stringContaining("codex:ar-agent-codex")]);
});

test("SessionRegistry removes Agent metadata when provider runtime is unavailable", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_missing123456",
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async startAgent() {
        throw new SessionRegistryError(
          "SESSION_PROVIDER_UNAVAILABLE",
          "Agent provider is unavailable",
        );
      },
    },
  });

  await expect(registry.createAgentSession({ project, provider: "claude" })).rejects.toMatchObject({
    code: "SESSION_PROVIDER_UNAVAILABLE",
  });
  await expect(
    readFile(join(stateDir, "sessions", "agent_missing123456.json"), "utf8"),
  ).rejects.toThrow();
});

test("SessionRegistry.setModel persists a mid-session model switch to metadata", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_setmodel456",
  });

  const agent = await registry.createAgentSession({
    project,
    provider: "claude",
    model: "claude-sonnet-4-6",
  });

  await registry.setModel(agent.id, "claude-haiku-4-5-20251001");

  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_setmodel456.json"), "utf8"),
  );
  expect(metadata.model).toBe("claude-haiku-4-5-20251001");
  // setModel only updates model; claudeSessionId untouched（双模式后在创建时已钉死，
  // 此处只证「不被 setModel 改写」）。
  expect(metadata.claudeSessionId).toBe(agent.claudeSessionId);
});

test("SessionRegistry.setModel is a no-op when the session metadata file is missing", async () => {
  const registry = new SessionRegistry({ stateDir, now: fixedNow });
  await expect(
    registry.setModel("agent_nonexistent_id", "claude-haiku-4-5-20251001"),
  ).resolves.toBeUndefined();
});

test("SessionRegistry.setAgentSessionStatus persists turn status without bumping updatedAt", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_status78901",
  });

  const agent = await registry.createAgentSession({ project, provider: "claude" });
  // 新会话初始 idle（5 态 turn 状态机，OSC 7501 对齐）。
  expect(agent.status).toBe("idle");

  await registry.setAgentSessionStatus(agent.id, "working");

  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_status78901.json"), "utf8"),
  );
  expect(metadata.status).toBe("working");
  // updatedAt 语义 = 活动时间（归 recordActivity），status 写不 bump。
  expect(metadata.updatedAt).toBe(agent.updatedAt);
});

test("SessionRegistry.setAgentSessionStatus is a no-op when the session metadata file is missing", async () => {
  const registry = new SessionRegistry({ stateDir, now: fixedNow });
  await expect(
    registry.setAgentSessionStatus("agent_nonexistent_id", "working"),
  ).resolves.toBeUndefined();
});

// ── 双模式（2026-10-15）：形态落盘 + runtimeKey 反查（index.ts exists/close 分发用）──

test("SessionRegistry.setAgentSessionMode persists mode without bumping updatedAt", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_mode78901234",
  });

  const agent = await registry.createAgentSession({ project, provider: "claude" });
  // 缺省形态 = chat（headless stream-json）。
  expect(agent.mode).toBeUndefined();

  await registry.setAgentSessionMode(agent.id, "terminal");

  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_mode78901234.json"), "utf8"),
  );
  expect(metadata.mode).toBe("terminal");
  // updatedAt 语义 = 活动时间，形态写不 bump（同 setAgentSessionStatus）。
  expect(metadata.updatedAt).toBe(agent.updatedAt);
  // 详情/列表透出（agentSessionFromMetadata）。
  const listed = await registry.listAgentSessions(project.name);
  expect(listed[0]?.mode).toBe("terminal");
});

test("SessionRegistry.getAgentModeByRuntimeKey maps runtimeKey → mode", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_modemap1234",
  });
  const agent = await registry.createAgentSession({ project, provider: "claude" });
  const runtimeKey = (await registry.getAutoRetryTarget(project.name, agent.id))?.runtimeKey;
  expect(runtimeKey).toBeTruthy();

  // chat 形态：mode 未写 → undefined（index.ts 落 headless 分支）。
  expect(await registry.getAgentModeByRuntimeKey(runtimeKey!)).toBeUndefined();
  await registry.setAgentSessionMode(agent.id, "terminal");
  expect(await registry.getAgentModeByRuntimeKey(runtimeKey!)).toBe("terminal");
  // 未知 runtimeKey → undefined。
  expect(await registry.getAgentModeByRuntimeKey("ar-agent-claude-nope")).toBeUndefined();
});

test("getAutoRetryTarget：claude chat 可、claude/codex terminal 不可、codex 需 threadId、omp 无能力、未知 session → undefined", async () => {
  let seq = 0;
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => `agent_autoretry${seq++}`,
  });
  const claude = await registry.createAgentSession({ project, provider: "claude" });
  expect(await registry.getAutoRetryTarget(project.name, claude.id)).toMatchObject({
    provider: "claude",
  });

  // codex 无 threadId（存量 tmux 形态）→ 无进程内 watch 可查。
  const codex = await registry.createAgentSession({ project, provider: "codex" });
  expect(await registry.getAutoRetryTarget(project.name, codex.id)).toBeUndefined();
  await registry.setCodexThreadId(codex.id, "th-autoretry");
  const target = await registry.getAutoRetryTarget(project.name, codex.id);
  expect(target?.provider).toBe("codex");
  expect(target?.runtimeKey).toBeTruthy();

  // terminal 形态（tmux 里的 codex TUI）没有进程内 watch，自动重试不可用。
  await registry.setAgentSessionMode(codex.id, "terminal");
  expect(await registry.getAutoRetryTarget(project.name, codex.id)).toBeUndefined();

  // claude terminal 形态同理（能力表 mode 门禁，review P1-1：TUI 无 stdin 控制通道）。
  await registry.setAgentSessionMode(claude.id, "terminal");
  expect(await registry.getAutoRetryTarget(project.name, claude.id)).toBeUndefined();

  // 能力表门禁：omp 声明 autoRetry unsupported（无 headless stdin 注入桥）→ 恒无目标。
  const omp = await registry.createAgentSession({ project, provider: "omp" });
  expect(await registry.getAutoRetryTarget(project.name, omp.id)).toBeUndefined();

  expect(await registry.getAutoRetryTarget(project.name, "agent_nope")).toBeUndefined();
});

test("createAgentSession pins a fresh claudeSessionId for claude (双模式可切前提)", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_pin12345678",
  });
  const agent = await registry.createAgentSession({ project, provider: "claude" });
  // 钉死 id：--session-id 全新 id 专用，出生即定 → 此后 TUI 切换随时可 --resume。
  expect(agent.claudeSessionId).toMatch(/^[0-9a-f-]{36}$/);
  // 非 claude provider 不钉（ACP 走 acpSessionId）。
  const omp = await registry.createAgentSession({ project, provider: "omp" });
  expect(omp.claudeSessionId).toBeUndefined();
});

test("createAgentSession 恢复历史（传入已有 session id）初始态 done 而非 idle", async () => {
  // 历史条目来自已落盘 JSONL = 至少完整跑过一轮；展示 idle 会把「重开会话」说成
  // 一轮都没跑过（2026-10-19 真机反馈）。新建会话仍 idle。
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_resume123456",
  });
  const resumed = await registry.createAgentSession({
    project,
    provider: "claude",
    claudeSessionId: "11111111-2222-3333-4444-555555555555",
  });
  expect(resumed.status).toBe("done");
  expect(resumed.claudeSessionId).toBe("11111111-2222-3333-4444-555555555555");
});

test("SessionRegistry.parseMetadata normalizes stale agent statuses to idle on read", async () => {
  // 存量 metadata 恒 "running"（旧版从不翻转）；API 重启已杀 CLI 子进程，
  // working/blocked 的 turn 必死——读取时归一 idle（内存层，不重写磁盘）。
  for (const stale of ["running", "working", "blocked"] as const) {
    const registry = new SessionRegistry({
      stateDir,
      now: fixedNow,
      createId: () => "agent_normstale001",
    });
    await registry.createAgentSession({ project, provider: "claude" });
    const file = join(stateDir, "sessions", "agent_normstale001.json");
    const raw = JSON.parse(await readFile(file, "utf8"));
    raw.status = stale;
    await writeFile(file, JSON.stringify(raw));

    const reread = new SessionRegistry({ stateDir, now: fixedNow });
    const session = await reread.getAgentSession(project.name, "agent_normstale001");
    expect(session?.status).toBe("idle");
  }
});

test("SessionRegistry.setEffort persists a runtime effort level to metadata", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_seteffort789",
  });

  const agent = await registry.createAgentSession({
    project,
    provider: "claude",
    model: "sonnet",
    effort: "high",
  });

  await registry.setEffort(agent.id, "xhigh");

  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_seteffort789.json"), "utf8"),
  );
  expect(metadata.effort).toBe("xhigh");
  // setEffort only updates effort; model is untouched.
  expect(metadata.model).toBe("sonnet");
});

test("SessionRegistry.setEffort is a no-op when the session metadata file is missing", async () => {
  const registry = new SessionRegistry({ stateDir, now: fixedNow });
  await expect(registry.setEffort("agent_nonexistent_id", "xhigh")).resolves.toBeUndefined();
});

test("SessionRegistry.renameAgentSession persists new displayName to metadata", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_rename123456",
  });

  const agent = await registry.createAgentSession({ project, provider: "claude" });
  const renamed = await registry.renameAgentSession(project.name, agent.id, "我的新会话名");

  expect(renamed?.displayName).toBe("我的新会话名");
  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_rename123456.json"), "utf8"),
  );
  expect(metadata.displayName).toBe("我的新会话名");
  expect(metadata.updatedAt).toBe(fixedNow().toISOString());
  // rename 只更新 displayName + updatedAt；其他字段不动。
  expect(metadata.provider).toBe("claude");
  expect(metadata.type).toBe("agent");
});

test("SessionRegistry.setAgentAutoRetryConfig persists and scopes by project", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_autoretry1234",
  });

  const agent = await registry.createAgentSession({ project, provider: "claude" });
  const cfg = {
    enabled: true,
    message: "请继续",
    delayMs: 60_000,
    maxPerWindow: 3,
    windowMs: 1_800_000,
  };
  const updated = await registry.setAgentAutoRetryConfig(project.name, agent.id, cfg);

  expect(updated?.autoRetry).toEqual(cfg);
  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_autoretry1234.json"), "utf8"),
  );
  expect(metadata.autoRetry).toEqual(cfg);
  expect(metadata.updatedAt).toBe(fixedNow().toISOString());

  // enabled:false = 关闭（完整 config 落盘，非删字段）。
  await registry.setAgentAutoRetryConfig(project.name, agent.id, { ...cfg, enabled: false });
  const cleared = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_autoretry1234.json"), "utf8"),
  );
  expect(cleared.autoRetry.enabled).toBe(false);

  // 跨 project / 缺失 session 返回 undefined。
  expect(await registry.setAgentAutoRetryConfig("other", agent.id, cfg)).toBeUndefined();
  expect(await registry.setAgentAutoRetryConfig(project.name, "nonexistent", cfg)).toBeUndefined();
});

test("SessionRegistry.getAgentAutoRetryConfig reads by sessionId without project scope", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_autoretry_read",
  });

  const agent = await registry.createAgentSession({ project, provider: "claude" });
  expect(await registry.getAgentAutoRetryConfig(agent.id)).toBeUndefined();

  const cfg = {
    enabled: true,
    message: "继续任务",
    delayMs: 60_000,
    maxPerWindow: 3,
    windowMs: 1_800_000,
  };
  await registry.setAgentAutoRetryConfig(project.name, agent.id, cfg);
  expect(await registry.getAgentAutoRetryConfig(agent.id)).toEqual(cfg);
  // 缺失 session → undefined（不抛错）。
  expect(await registry.getAgentAutoRetryConfig("nonexistent")).toBeUndefined();
});

test("SessionRegistry.renameTerminalSession persists and scopes by project", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_rename123456",
  });

  const terminal = await registry.createTerminalSession({ project });
  const renamed = await registry.renameTerminalSession(project.name, terminal.id, "新终端名");

  expect(renamed?.displayName).toBe("新终端名");
  // 跨 project 改名失败（getMetadata 校验 projectName + type）。
  const crossProject = await registry.renameTerminalSession("other", terminal.id, "不应改");
  expect(crossProject).toBeUndefined();
  // 缺失 session 返回 undefined。
  const missing = await registry.renameTerminalSession(project.name, "nonexistent", "无");
  expect(missing).toBeUndefined();
});

test("SessionRegistry.countSessions does not spawn capture-pane (only needs counts)", async () => {
  let captureCalls = 0;
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: (type) => (type === "agent" ? "agent_count123456" : "terminal_count123456"),
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async capture() {
        captureCalls++;
        return "";
      },
    },
  });

  await registry.createAgentSession({ project, provider: "claude" });
  await registry.createTerminalSession({ project });

  // count 只需数量，不应走 listTerminalSessions 的 capture-pane 路径。
  const counts = await registry.countSessions(project.name);

  expect(counts).toEqual({ agentSessionCount: 1, terminalSessionCount: 1 });
  expect(captureCalls).toBe(0);
});

test("SessionRegistry reuses listAliveRuntimeKeys result within TTL cache window", async () => {
  let aliveCalls = 0;
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_ttl123456",
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        aliveCalls++;
        return new Set<string>();
      },
    },
  });

  await registry.createTerminalSession({ project });
  // 第一次 list：触发 getAliveKeys（miss → listAliveRuntimeKeys，aliveCalls=1，写 TTL 缓存）。
  // 存活集合空 → keepIfRuntimeExists 走新鲜 exists 二次确认（mock=true）保留 entry（不删）。
  await registry.listTerminalSessions(project.name);
  await registry.createTerminalSession({ project });
  // 第二次 list：getAliveKeys TTL 命中（fixedNow 不推进时间），不调 listAliveRuntimeKeys。
  await registry.listTerminalSessions(project.name);

  expect(aliveCalls).toBe(1);
});

test("SessionRegistry keeps claude metadata with claudeSessionId even when runtime is dead", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_clauderes456",
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  await registry.createAgentSession({
    project,
    provider: "claude",
    claudeSessionId: "claude-session-xyz",
  });
  const sessions = await registry.listAgentSessions(project.name);

  // claude + claudeSessionId → 即使 runtime 已死也保留（API 重启可 --resume）。
  expect(sessions).toHaveLength(1);
  expect(sessions[0].provider).toBe("claude");
  expect(sessions[0].claudeSessionId).toBe("claude-session-xyz");
});

test("SessionRegistry normalizes legacy claude2 provider on metadata load (rename compat)", async () => {
  // 存量 metadata 文件（claude2 → claude 改名前创建）provider 仍是 "claude2"。parseMetadata
  // 归一化为 "claude" 后，keepIfRuntimeExists 的 claude 保留分支才命中——否则 claude 会话
  //（非 tmux，alive/exists 均不命中）会被当死会话误删 metadata 文件（2026-08-18 改名误删事故）。
  const legacy = {
    schemaVersion: 1,
    id: "agent_legacyclaude456",
    projectName: project.name,
    projectPath: project.path,
    type: "agent",
    provider: "claude2",
    displayName: "Claude Agent legacy",
    status: "running",
    runtimeKey: "ar-agent-claude2-hello-world-8f3a2b1c-agent_legacy",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    claudeSessionId: "claude-legacy-session-abc",
  };
  await mkdir(join(stateDir, "sessions"), { recursive: true });
  await writeFile(
    join(stateDir, "sessions", "agent_legacyclaude456.json"),
    JSON.stringify(legacy, null, 2),
  );

  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  const sessions = await registry.listAgentSessions(project.name);

  // 归一化 + claude 保留分支 → 会话不被误删，provider 对外显示为 "claude"。
  expect(sessions).toHaveLength(1);
  expect(sessions[0].provider).toBe("claude");
  expect(sessions[0].claudeSessionId).toBe("claude-legacy-session-abc");
});

test("SessionRegistry normalizes legacy acp provider to omp on metadata load (Phase 1 PoC compat)", async () => {
  // ACP 是协议不是 CLI：Phase 1 PoC 用 provider "acp" 创建的存量 omp 会话 metadata，加载时
  // 内存归一化为 "omp"——不归一则 provider 白名单/omp 保留分支不命中，会被当死会话误删。
  const legacy = {
    schemaVersion: 1,
    id: "agent_legacyacp789",
    projectName: project.name,
    projectPath: project.path,
    type: "agent",
    provider: "acp",
    displayName: "OMP Agent legacyacp",
    status: "running",
    // runtimeKey provider 段 = transport 家族 "acp"（omp 正名前创建的 key 段相同）→ 不需重写。
    runtimeKey: "ar-agent-acp-hello-world-8f3a2b1c-agent_legacyacp789",
    createdAt: "2026-09-15T00:00:00.000Z",
    updatedAt: "2026-09-15T00:00:00.000Z",
    acpSessionId: "omp-legacy-session-abc",
  };
  await mkdir(join(stateDir, "sessions"), { recursive: true });
  await writeFile(
    join(stateDir, "sessions", "agent_legacyacp789.json"),
    JSON.stringify(legacy, null, 2),
  );

  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  const sessions = await registry.listAgentSessions(project.name);

  // 归一化 → omp 保留分支命中，会话不被误删；acpSessionId 原样保留。
  expect(sessions).toHaveLength(1);
  expect(sessions[0].provider).toBe("omp");
  expect(sessions[0].acpSessionId).toBe("omp-legacy-session-abc");
});

test("SessionRegistry sanitizes legacy dirty model values on metadata load (2026-10-01 echo regression)", async () => {
  // 旧版把 CLI「Set model to」显示串（code span 反引号 + (resolved) 注解）整串写进了
  // metadata.modelAlias；model 会被 system.init 覆盖干净，modelAlias 却无人再写——前端
  // 优先读 modelAlias → 显示两侧反引号。parseMetadata 读取即归一：code span 剥离出裸
  // alias；剥不出 token 的（文案尾巴）抹掉字段让前端回落 model。
  const legacy = {
    schemaVersion: 1,
    id: "agent_legacymodelxyz",
    projectName: project.name,
    projectPath: project.path,
    type: "agent",
    provider: "claude",
    displayName: "Claude Agent legacy model",
    status: "running",
    runtimeKey: "ar-agent-claude-hello-world-8f3a2b1c-agent_legacymodel",
    createdAt: "2026-09-20T00:00:00.000Z",
    updatedAt: "2026-09-20T00:00:00.000Z",
    claudeSessionId: "claude-legacy-session-model",
    model: "claude-opus-4-8[1m]",
    modelAlias: "`opus[1m] (claude-opus-4-8[1m])`",
  };
  await mkdir(join(stateDir, "sessions"), { recursive: true });
  await writeFile(
    join(stateDir, "sessions", "agent_legacymodelxyz.json"),
    JSON.stringify(legacy, null, 2),
  );

  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  const sessions = await registry.listAgentSessions(project.name);
  expect(sessions).toHaveLength(1);
  // code span + (resolved) 注解 → 剥出裸 alias；model（干净）保持。
  expect(sessions[0].modelAlias).toBe("opus[1m]");
  expect(sessions[0].model).toBe("claude-opus-4-8[1m]");
});

test("SessionRegistry drops unsanitizable modelAlias on load (falls back to model)", async () => {
  // 剥不出合法 token 的长尾文案（如「saved as your default」尾巴）→ 字段抹掉 undefined，
  // 前端回落 model——宁可弃用也不让显示串进显示层。
  const legacy = {
    schemaVersion: 1,
    id: "agent_legacymodelbad",
    projectName: project.name,
    projectPath: project.path,
    type: "agent",
    provider: "claude",
    displayName: "Claude Agent legacy model bad",
    status: "running",
    runtimeKey: "ar-agent-claude-hello-world-8f3a2b1c-agent_legacymodelbad",
    createdAt: "2026-09-20T00:00:00.000Z",
    updatedAt: "2026-09-20T00:00:00.000Z",
    claudeSessionId: "claude-legacy-session-model-bad",
    model: "claude-opus-4-8[1m]",
    modelAlias: "`Opus 5 (1M context)` and saved as your default for new sessions",
  };
  await mkdir(join(stateDir, "sessions"), { recursive: true });
  await writeFile(
    join(stateDir, "sessions", "agent_legacymodelbad.json"),
    JSON.stringify(legacy, null, 2),
  );

  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  const sessions = await registry.listAgentSessions(project.name);
  expect(sessions).toHaveLength(1);
  expect(sessions[0].modelAlias).toBeUndefined();
  expect(sessions[0].model).toBe("claude-opus-4-8[1m]");
});

test("createRuntimeKey 的 provider 段承载 transport 家族（omp → acp）", () => {
  // omp 会话 key 段 = "acp"（与 Phase 1 存量一致，isAcpSessionName/存量 metadata 零改动）。
  expect(createRuntimeKey("hello world", "agent", "omp", "agent_1234567890abcdef")).toStartWith(
    "ar-agent-acp-",
  );
  // claude/codex transport 与 provider 同名，段不变。
  expect(createRuntimeKey("hello world", "agent", "claude", "agent_1234567890abcdef")).toStartWith(
    "ar-agent-claude-",
  );
});

test("SessionRegistry 透传 acpSessionId 进 metadata 并对外呈现（omp 默认 displayName）", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_acpresume1234",
  });

  const session = await registry.createAgentSession({
    project,
    provider: "omp",
    acpSessionId: "omp-session-uuid-1",
    displayName: "恢复的历史会话",
  });

  expect(session.provider).toBe("omp");
  expect(session.acpSessionId).toBe("omp-session-uuid-1");
  expect(session.displayName).toBe("恢复的历史会话");
  // metadata 落盘含 acpSessionId（持久层，API 重启后 ensureRunning loadSession 依赖它）。
  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_acpresume1234.json"), "utf8"),
  );
  expect(metadata.acpSessionId).toBe("omp-session-uuid-1");
  expect(metadata.runtimeKey).toStartWith("ar-agent-acp-");
});

test("SessionRegistry listAllCandidates aggregates across projects without subtitle", async () => {
  const captureCalls: string[] = [];
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: (type) => (type === "agent" ? "agent_overview456" : "terminal_overview456"),
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async capture(runtimeKey) {
        captureCalls.push(runtimeKey);
        return "user@host:~$ ls -la\r\n";
      },
    },
  });

  const demo = { name: "demo", path: "/projects/demo" };
  const other = { name: "other", path: "/projects/other" };
  await registry.createAgentSession({ project: demo, provider: "claude" });
  await registry.createTerminalSession({ project: other });

  const candidates = await registry.listAllCandidates();

  expect(candidates).toHaveLength(2);
  // 跨 project 聚合：agent 来自 demo、terminal 来自 other。
  const agent = candidates.find((c) => c.type === "agent");
  expect(agent?.projectName).toBe("demo");
  expect(agent?.sessionId).toBe("agent_overview456");
  expect(agent?.provider).toBe("claude");
  expect(agent?.subtitle).toBeUndefined();
  // 核心列表不再带 subtitle（移到 listCandidateSubtitles），terminal 也无第二行、零 capture。
  const terminal = candidates.find((c) => c.type === "terminal");
  expect(terminal?.projectName).toBe("other");
  expect(terminal?.subtitle).toBeUndefined();
  expect(captureCalls).toHaveLength(0);
});

test("SessionRegistry listCandidateSubtitles captures only live terminals", async () => {
  const captureCalls: string[] = [];
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: (type) => (type === "agent" ? "agent_overview456" : "terminal_overview456"),
    runtime: {
      // 无 listAliveRuntimeKeys → getAliveKeys 回退 collectAliveByExists（exists=true → 全存活）。
      async exists() {
        return true;
      },
      async close() {},
      async capture(runtimeKey) {
        captureCalls.push(runtimeKey);
        return "user@host:~$ ls -la\r\n";
      },
    },
  });

  const demo = { name: "demo", path: "/projects/demo" };
  const other = { name: "other", path: "/projects/other" };
  await registry.createAgentSession({ project: demo, provider: "claude" });
  await registry.createTerminalSession({ project: other });

  const subtitles = await registry.listCandidateSubtitles();

  // 只 terminal 有 subtitle，agent 不在 map；恰好 1 次 capture。
  expect(subtitles).toEqual({ terminal_overview456: "user@host:~$ ls -la" });
  expect(subtitles.agent_overview456).toBeUndefined();
  expect(captureCalls).toHaveLength(1);
});

test("SessionRegistry listCandidateSubtitles skips dead terminals (no capture)", async () => {
  const captureCalls: string[] = [];
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_overview456",
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async capture(runtimeKey) {
        captureCalls.push(runtimeKey);
        return "user@host:~$ ls -la\r\n";
      },
      // 空存活快照：terminal 判死 → 存活过滤剔除，不 capture。
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  await registry.createTerminalSession({ project });
  const subtitles = await registry.listCandidateSubtitles();

  expect(subtitles).toEqual({});
  expect(captureCalls).toHaveLength(0);
});

test("SessionRegistry listCandidateSubtitles collects claude agent lastAssistantMessage, skips codex", async () => {
  // 与项目总览 session-routes.ts:90-93 同款机制：仅 claude（有 claudeSessionId）经
  // getLastAssistantMessage 取 JSONL 消息；codex 无 claudeSessionId 不适用，不进 map。
  let agentCounter = 0;
  const captureCalls: string[] = [];
  const spy = spyOn(agentHistory, "getLastAssistantMessage").mockResolvedValue(
    "agent 最后一条回复",
  );
  try {
    const registry = new SessionRegistry({
      stateDir,
      now: fixedNow,
      createId: (type) =>
        type === "agent" ? `agent_subtitle${++agentCounter}` : "terminal_subtitle456",
      runtime: {
        // 无 listAliveRuntimeKeys → getAliveKeys 回退 collectAliveByExists（exists=true → 全存活）。
        async exists() {
          return true;
        },
        async close() {},
        async capture(runtimeKey) {
          captureCalls.push(runtimeKey);
          return "user@host:~$ ls -la\r\n";
        },
      },
    });

    const demo = { name: "demo", path: "/projects/demo" };
    await registry.createAgentSession({ project: demo, provider: "claude" });
    await registry.setClaudeSessionId("agent_subtitle1", "claude-session-xyz");
    await registry.createAgentSession({ project: demo, provider: "codex" });
    await registry.createTerminalSession({ project: demo });

    const subtitles = await registry.listCandidateSubtitles();

    expect(subtitles).toEqual({
      agent_subtitle1: "agent 最后一条回复",
      terminal_subtitle456: "user@host:~$ ls -la",
    });
    // 只对 claude agent 读 JSONL（codex 被 filter 排除）；terminal 走原 capture 路径。
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("/projects/demo", "claude-session-xyz");
    expect(captureCalls).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});

test("SessionRegistry listCandidateSubtitles keeps dead claude agent (JSONL history), drops dead terminal", async () => {
  // keepIfRuntimeExists 对 claude+claudeSessionId 无条件保留展示（有 JSONL 历史可看），与
  // listAllCandidates 展示集合一致——已死 claude agent 仍取 JSONL subtitle；terminal 已死会被
  // keepIfRuntimeExists 清理不展示，故纯存活过滤剔除、不 capture。
  const captureCalls: string[] = [];
  const spy = spyOn(agentHistory, "getLastAssistantMessage").mockResolvedValue(
    "已死 agent 仍有历史",
  );
  try {
    const registry = new SessionRegistry({
      stateDir,
      now: fixedNow,
      createId: (type) => (type === "agent" ? "agent_kept1" : "terminal_kept456"),
      runtime: {
        async exists() {
          return true;
        },
        async close() {},
        async capture(runtimeKey) {
          captureCalls.push(runtimeKey);
          return "user@host:~$ ls -la\r\n";
        },
        // 空存活快照：全部判死。claude+claudeSessionId agent 仍保留 subtitle，terminal 被剔除。
        async listAliveRuntimeKeys() {
          return new Set<string>();
        },
      },
    });

    const demo = { name: "demo", path: "/projects/demo" };
    await registry.createAgentSession({ project: demo, provider: "claude" });
    await registry.setClaudeSessionId("agent_kept1", "claude-session-kept");
    await registry.createTerminalSession({ project: demo });

    const subtitles = await registry.listCandidateSubtitles();

    expect(subtitles).toEqual({ agent_kept1: "已死 agent 仍有历史" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("/projects/demo", "claude-session-kept");
    expect(captureCalls).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test("SessionRegistry keeps live session missing from stale alive snapshot via fresh exists re-check", async () => {
  // #1 回归：aliveCache 快照陈旧（不含刚 spawn 的 session），不得据此 removeMetadata。
  // keepIfRuntimeExists 对快照判死的 entry 做新鲜 exists 二次确认：exists=true → 保留。
  let existsCalls = 0;
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_live123456",
    runtime: {
      async exists() {
        existsCalls++;
        return true;
      },
      async close() {},
      // 陈旧空快照：不含刚创建的 terminal runtimeKey（模拟 TTL 窗口内 list-sessions 尚未收录）。
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  await registry.createTerminalSession({ project });
  const sessions = await registry.listTerminalSessions(project.name);

  // 快照判死，但新鲜 exists=true → 保留，不误删刚创建的 live terminal（旧实现误删回归点）。
  expect(sessions).toHaveLength(1);
  expect(existsCalls).toBeGreaterThanOrEqual(1);
  await expect(
    readFile(join(stateDir, "sessions", "terminal_live123456.json"), "utf8"),
  ).resolves.toBeDefined();
});

test("SessionRegistry preserves sessions when alive probe fails (tmux server unavailable)", async () => {
  // #1 空集变体：listAliveRuntimeKeys throw（tmux server 重启中），不得判死批量删 live session。
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_probe456",
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        throw new Error("tmux: no server");
      },
    },
  });

  await registry.createTerminalSession({ project });
  const sessions = await registry.listTerminalSessions(project.name);

  // 探测不可信 → keepIfRuntimeExists 保守保留（既不 hide 也不删），宁可多显示也不误删。
  expect(sessions).toHaveLength(1);
});

test("recordActivity bumps updatedAt to the minute and short-circuits within the same minute", async () => {
  // 分钟级平滑：updatedAt 截断到整分钟；同分钟截断值不变 → 短路（不写内存、不写盘）；跨分钟才更新。
  let currentTime = new Date("2026-05-25T00:01:30.000Z");
  const registry = new SessionRegistry({
    stateDir,
    now: () => currentTime,
    createId: () => "agent_activity123",
  });

  await registry.createAgentSession({ project, provider: "claude" });
  // create 时 updatedAt = now 完整 ISO（含秒，createMetadata 写 updatedAt: timestamp）。
  expect((await registry.getAgentSession(project.name, "agent_activity123"))?.updatedAt).toBe(
    "2026-05-25T00:01:30.000Z",
  );

  // 首次 recordActivity：截断到整分钟，更新内存 index + 落盘。
  await registry.recordActivity("agent_activity123");
  expect((await registry.getAgentSession(project.name, "agent_activity123"))?.updatedAt).toBe(
    "2026-05-25T00:01:00.000Z",
  );
  const statAfterFirst = await stat(join(stateDir, "sessions", "agent_activity123.json"));

  // 同分钟（00:01:59）再次 recordActivity：截断值仍 00:01:00 → 短路，mtime 不变（未写盘）。
  currentTime = new Date("2026-05-25T00:01:59.000Z");
  await registry.recordActivity("agent_activity123");
  expect((await registry.getAgentSession(project.name, "agent_activity123"))?.updatedAt).toBe(
    "2026-05-25T00:01:00.000Z",
  );
  const statAfterSame = await stat(join(stateDir, "sessions", "agent_activity123.json"));
  expect(statAfterSame.mtimeMs).toBe(statAfterFirst.mtimeMs);

  // 跨分钟（00:02:15）recordActivity：截断到 00:02:00，更新 + 落盘。
  currentTime = new Date("2026-05-25T00:02:15.000Z");
  await registry.recordActivity("agent_activity123");
  expect((await registry.getAgentSession(project.name, "agent_activity123"))?.updatedAt).toBe(
    "2026-05-25T00:02:00.000Z",
  );
});

test("patchMetadata 并发不变量：Promise.all 并发 mutator 后三字段全在（P3-11 丢更新修复）", async () => {
  let currentTime = new Date("2026-05-25T00:00:00.000Z");
  const registry = new SessionRegistry({
    stateDir,
    now: () => currentTime,
    createId: () => "agent_concurren01",
  });
  const agent = await registry.createAgentSession({ project, provider: "claude" });

  // 跨分钟边界：保证 recordActivity 不被同分钟短路、真写盘。
  currentTime = new Date("2026-05-25T00:01:30.000Z");

  await Promise.all([
    registry.setModel(agent.id, "claude-opus-5-5"),
    registry.recordActivity(agent.id),
    registry.setPermissionMode(agent.id, "acceptEdits"),
  ]);

  // 终态不变量：三个 mutator 的字段必须同时落盘（修复前读改写跨 await 互相覆盖必丢其一）。
  // updatedAt 终态合法值有二（合并顺序决定，均非陈旧值）：setModel/setPermissionMode 写
  // 完整 now() ISO，recordActivity 写整分钟截断。
  const raw = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_concurren01.json"), "utf8"),
  );
  expect(raw.model).toBe("claude-opus-5-5");
  expect(raw.permissionMode).toBe("acceptEdits");
  expect(["2026-05-25T00:01:30.000Z", "2026-05-25T00:01:00.000Z"]).toContain(raw.updatedAt);
});

// ── onMetadataChanged（壳/内容分离：sessions-stream 广播触发源，index.ts 接 SessionShellHub）──

test("onMetadataChanged: create/patch/remove 触发；recordActivity 同分钟短路不触发", async () => {
  let currentTime = new Date("2026-05-25T00:00:00.000Z");
  const registry = new SessionRegistry({
    stateDir,
    now: () => currentTime,
    createId: (type) => (type === "agent" ? "agent_evt12345678" : "terminal_evt123456"),
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
    },
  } as never);
  const events: string[] = [];
  registry.onMetadataChanged = () => events.push("changed");

  await registry.createAgentSession({ project, provider: "claude" });
  expect(events).toEqual(["changed"]);

  // patchMetadata（非短路路径）：状态变更触发。
  await registry.setAgentSessionStatus("agent_evt12345678", "working");
  expect(events).toEqual(["changed", "changed"]);

  // recordActivity 同分钟短路（updatedAt 截断值不变 → 不写内存）→ 不触发。
  await registry.recordActivity("agent_evt12345678");
  expect(events).toEqual(["changed", "changed"]);

  // 跨分钟 recordActivity 真写 → 触发（壳可见 updatedAt 之外的排序面也可能变）。
  currentTime = new Date("2026-05-25T00:01:30.000Z");
  await registry.recordActivity("agent_evt12345678");
  expect(events).toEqual(["changed", "changed", "changed"]);

  await registry.closeTerminalSession(project.name, "terminal_missing");
  expect(events).toEqual(["changed", "changed", "changed"]); // 未命中不触发

  await registry.createTerminalSession({ project });
  expect(events.length).toBe(4);

  await registry.closeTerminalSession(project.name, "terminal_evt123456");
  expect(events.length).toBe(5); // removeMetadata → 触发
});

// ── codex 批：keepIfRuntimeExists 的 codex 保留分支 ──

test("SessionRegistry keeps codex app-server session after restart via codexThreadId (resume anchor)", async () => {
  // codex 直连会话同 claude/omp：进程内 runtime，API 重启后 alive/exists 均不命中，但
  // codexThreadId 可 thread/resume 恢复 → 保留。缺 threadId 的存量 tmux codex 不受此分支
  // 影响（走 tmux 存活语义，探活全空 → 删除）。
  const codexWithThread = {
    schemaVersion: 1,
    id: "agent_codexlive001",
    projectName: project.name,
    projectPath: project.path,
    type: "agent",
    provider: "codex",
    displayName: "Codex Agent codexli",
    status: "running",
    runtimeKey: "ar-agent-codex-hello-world-8f3a2b1c-agent_codexlive001",
    createdAt: "2026-10-25T00:00:00.000Z",
    updatedAt: "2026-10-25T00:00:00.000Z",
    codexThreadId: "th-resume-abc",
  };
  const codexTmuxLegacy = {
    ...codexWithThread,
    id: "agent_codextmux001",
    displayName: "Codex Agent codextm",
    runtimeKey: "ar-agent-codex-hello-world-8f3a2b1c-agent_codextmux001",
    codexThreadId: undefined,
  };
  await mkdir(join(stateDir, "sessions"), { recursive: true });
  await writeFile(
    join(stateDir, "sessions", "agent_codexlive001.json"),
    JSON.stringify(codexWithThread, null, 2),
  );
  // 存量 tmux 形态：codexThreadId undefined 的键不应出现在 JSON 里（JSON.stringify 丢 undefined）。
  await writeFile(
    join(stateDir, "sessions", "agent_codextmux001.json"),
    JSON.stringify(codexTmuxLegacy, null, 2),
  );

  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    runtime: {
      async exists() {
        return false;
      },
      async close() {},
      async listAliveRuntimeKeys() {
        return new Set<string>();
      },
    },
  });

  const sessions = await registry.listAgentSessions(project.name);

  // 带 threadId → resume 锚点保留；无 threadId → tmux 判死删除。
  expect(sessions).toHaveLength(1);
  expect(sessions[0].id).toBe("agent_codexlive001");
  expect(sessions[0].codexThreadId).toBe("th-resume-abc");

  // 壳快照（/api/sessions/stream）与列表口径必须一致——两处共用 hasRecoveryHandle，
  // 曾因各写一份遗漏 codex 分支导致 API 重启后 codex 会话从壳流消失。
  const shells = await registry.listAllShells();
  expect(shells.map((shell) => shell.sessionId)).toEqual(["agent_codexlive001"]);
});

// ── settle 注意力生命周期（2026-11-13 T3 学习点②）──────────────────────
test("SessionRegistry.settleAgentSession 落盘 settledAt，unsettle 删字段，幂等短路不写盘", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_settle123456",
  });
  const agent = await registry.createAgentSession({ project, provider: "claude" });
  const metadataPath = join(stateDir, "sessions", "agent_settle123456.json");

  const settled = await registry.settleAgentSession(project.name, agent.id, true);
  expect(settled?.settledAt).toBe(fixedNow().toISOString());
  expect(JSON.parse(await readFile(metadataPath, "utf8")).settledAt).toBe(fixedNow().toISOString());

  // 幂等：已 settled 再 settle 不写盘（mtime 不变），返回投影仍带 settledAt。
  const before = await stat(metadataPath);
  const again = await registry.settleAgentSession(project.name, agent.id, true);
  expect(again?.settledAt).toBe(fixedNow().toISOString());
  expect((await stat(metadataPath)).mtimeMs).toBe(before.mtimeMs);

  const unsettled = await registry.settleAgentSession(project.name, agent.id, false);
  expect(unsettled?.settledAt).toBeUndefined();
  expect(JSON.parse(await readFile(metadataPath, "utf8"))).not.toHaveProperty("settledAt");

  // project 作用域守卫：错项目 → undefined（同 rename 语义）。
  await expect(
    registry.settleAgentSession("another project", agent.id, true),
  ).resolves.toBeUndefined();
});

test("SessionRegistry.settleTerminalSession 与 agent 同语义；投影进 overview/shells", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "terminal_settle1234",
  });
  const terminal = await registry.createTerminalSession({ project });
  const settled = await registry.settleTerminalSession(project.name, terminal.id, true);

  expect(settled?.settledAt).toBe(fixedNow().toISOString());
  const [candidate] = await registry.listAllCandidates();
  expect(candidate.settledAt).toBe(fixedNow().toISOString());
  const [shell] = await registry.listAllShells();
  expect(shell.settledAt).toBe(fixedNow().toISOString());
});

test("recordActivity 清 settledAt（任何活动 = 重新投入注意力）", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: () => new Date("2026-05-25T00:00:30.000Z"),
    createId: () => "agent_settleclear",
  });
  const agent = await registry.createAgentSession({ project, provider: "claude" });
  await registry.settleAgentSession(project.name, agent.id, true);

  await registry.recordActivity(agent.id);

  const [candidate] = await registry.listAllCandidates();
  expect(candidate.settledAt).toBeUndefined();
  const metadata = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_settleclear.json"), "utf8"),
  );
  expect(metadata).not.toHaveProperty("settledAt");
});

// ── M4 血缘（createdBy）：可选字段零迁移，parseMetadata 读侧防御归一 ─────────────

test("createAgentSession 注入 createdBy 并持久化 round-trip（含投影带出）", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_lineage001",
  });

  const agent = await registry.createAgentSession({
    project,
    provider: "claude",
    createdBy: { projectName: "orchestrator", sessionId: "agent_parent42" },
  });

  // 磁盘 metadata 落 createdBy
  const raw = JSON.parse(
    await readFile(join(stateDir, "sessions", "agent_lineage001.json"), "utf8"),
  );
  expect(raw.createdBy).toEqual({ projectName: "orchestrator", sessionId: "agent_parent42" });
  // 投影带出（AgentSession / OverviewCandidate 调试可见）
  expect(agent.createdBy).toEqual({ projectName: "orchestrator", sessionId: "agent_parent42" });
  const [candidate] = await registry.listAllCandidates();
  const lineage = candidate.createdBy;
  expect(lineage).toEqual({ projectName: "orchestrator", sessionId: "agent_parent42" });

  // 新 registry 实例（模拟 API 重启）读回血缘仍在
  const reread = new SessionRegistry({ stateDir, now: fixedNow });
  const session = await reread.getAgentSession(project.name, "agent_lineage001");
  expect(session?.createdBy).toEqual({ projectName: "orchestrator", sessionId: "agent_parent42" });
});

test("parseMetadata 容忍旧 metadata 无 createdBy（undefined 存活）与畸形值（防御抹掉）", async () => {
  // 旧 metadata：无 createdBy 字段 → 读取正常 undefined
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_lineageold",
  });
  await registry.createAgentSession({ project, provider: "claude" });
  const file = join(stateDir, "sessions", "agent_lineageold.json");
  const raw = JSON.parse(await readFile(file, "utf8"));
  expect(raw).not.toHaveProperty("createdBy");
  const reread = new SessionRegistry({ stateDir, now: fixedNow });
  const legacy = await reread.getAgentSession(project.name, "agent_lineageold");
  expect(legacy?.createdBy).toBeUndefined();

  // 畸形 createdBy（形状不符）→ parseMetadata 防御归一化抹掉，不炸读取
  const corrupt = JSON.parse(await readFile(file, "utf8"));
  corrupt.createdBy = "agent_parent42";
  await writeFile(file, JSON.stringify(corrupt));
  const reread2 = new SessionRegistry({ stateDir, now: fixedNow });
  const sanitized = await reread2.getAgentSession(project.name, "agent_lineageold");
  expect(sanitized?.createdBy).toBeUndefined();
});

test("removeMetadata 触发 onMetadataRemoved（#11 队列重物化删除级联）", async () => {
  const removed: string[] = [];
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_removed123456",
    runtime: {
      async exists() {
        return true;
      },
      async close() {},
      async startAgent() {
        throw new Error("boom");
      },
    },
  });
  registry.onMetadataRemoved = (sessionId) => removed.push(sessionId);

  // startAgent 失败 → 回滚 removeMetadata（覆盖 createAgentSession:743 级联路径）
  await expect(registry.createAgentSession({ project, provider: "claude" })).rejects.toMatchObject({
    code: "SESSION_RUNTIME_ERROR",
  });
  expect(removed).toEqual(["agent_removed123456"]);
});

test("损坏 metadata 文件不炸 loadIndex（security review P1 同族）；hasSessionMetadata 复查", async () => {
  const registry = new SessionRegistry({
    stateDir,
    now: fixedNow,
    createId: () => "agent_metaok123456",
  });
  await registry.createAgentSession({ project, provider: "claude" });
  // 混入一个损坏 metadata 文件：loadIndex 跳过该文件（会话暂时不可见），
  // 不得让整体加载失败
  await writeFile(join(stateDir, "sessions", "agent_corrupt123456.json"), "{bad json");
  const reread = new SessionRegistry({ stateDir, now: fixedNow });
  const candidates = await reread.listAllCandidates();
  expect(candidates.map((c) => c.sessionId).sort()).toEqual(["agent_metaok123456"]);
  expect(await reread.hasSessionMetadata("agent_metaok123456")).toBe(true);
  expect(await reread.hasSessionMetadata("agent_missing999999")).toBe(false);
});
