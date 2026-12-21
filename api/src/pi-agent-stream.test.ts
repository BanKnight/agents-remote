import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRegistry } from "./session-registry";
import { PiAgentRuntime, readPiProjectTrust } from "./pi-agent-runtime";
import { PiAgentStreamController } from "./pi-agent-stream";

// 批次 8：项目信任确认（open 阶段、spawn 前）走 pi_ui_request/respond_ui 通道。
// pi rpc 的 session_start 期 confirm 必然死锁（stdin 读取器尚未 attach），所以信任
// 决定必须由 api 在 spawn 前问完并写进 trust.json；这里验「问 → 答 → 落盘/不落盘」。

const TEMP_AGENT_ENV = "AGENTS_REMOTE_PI_AGENT_DIR";
const savedAgentDir = process.env[TEMP_AGENT_ENV];
const setAgentDir = (dir: string | undefined) => {
  if (dir === undefined) delete process.env[TEMP_AGENT_ENV];
  else process.env[TEMP_AGENT_ENV] = dir;
};
afterEach(() => {
  setAgentDir(savedAgentDir);
});

type Frame = Record<string, unknown>;

const makeSocket = (projectPath: string, frames: Frame[]) => {
  const socket = {
    data: {
      kind: "pi-agent-stream" as const,
      sessionId: "sess-1",
      projectName: "proj",
      runtimeKey: "ar-agent-pi-sess-1",
      projectPath,
    },
    send: (message: string | Uint8Array | ArrayBuffer) => {
      if (typeof message === "string") frames.push(JSON.parse(message) as Frame);
    },
    close: () => {},
  };
  return socket;
};

class TestPiRuntime extends PiAgentRuntime {
  spawned: unknown[] = [];
  override async ensureRunning(target: unknown): Promise<void> {
    this.spawned.push(target);
  }
  override stream(): { close(): void } {
    return { close: () => {} };
  }
}

const registry = {
  getAgentMetadata: async () => ({ mode: "chat" }),
} as unknown as SessionRegistry;

const waitForFrame = async (frames: Frame[], pred: (f: Frame) => boolean) => {
  for (let i = 0; i < 200; i += 1) {
    const hit = frames.find(pred);
    if (hit) return hit;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return undefined;
};

test("open：无信任决定 → 弹 confirm；确认后写 trust.json true 且继续拉起", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-stream-"));
  setAgentDir(agentDir);
  try {
    const projectPath = join(agentDir, "proj");
    const frames: Frame[] = [];
    const socket = makeSocket(projectPath, frames);
    const runtime = new TestPiRuntime(undefined);
    const controller = new PiAgentStreamController(runtime, registry);

    const opened = controller.open(socket);
    const request = await waitForFrame(
      frames,
      (f) => f.type === "pi_ui_request" && f.method === "confirm",
    );
    expect(request).toBeDefined();
    expect(request?.title).toBe("Trust this project?");
    expect(runtime.spawned).toHaveLength(0);

    await controller.message(
      socket,
      JSON.stringify({ type: "respond_ui", id: request?.id, confirmed: true }),
    );
    await opened;

    expect(readPiProjectTrust(projectPath, agentDir)).toBe(true);
    expect(runtime.spawned).toHaveLength(1);
    expect(frames.some((f) => f.type === "pi_ui_resolved" && f.id === request?.id)).toBe(true);

    // 决定已落盘：再次 open 不再追问。
    const frames2: Frame[] = [];
    const socket2 = makeSocket(projectPath, frames2);
    await controller.open(socket2);
    expect(frames2.some((f) => f.type === "pi_ui_request")).toBe(false);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test("open：取消 → 不写 trust.json（本次未信任拉起，下次再问）", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-stream-"));
  setAgentDir(agentDir);
  try {
    const projectPath = join(agentDir, "proj");
    const frames: Frame[] = [];
    const socket = makeSocket(projectPath, frames);
    const runtime = new TestPiRuntime(undefined);
    const controller = new PiAgentStreamController(runtime, registry);

    const opened = controller.open(socket);
    const request = await waitForFrame(
      frames,
      (f) => f.type === "pi_ui_request" && f.method === "confirm",
    );
    await controller.message(
      socket,
      JSON.stringify({ type: "respond_ui", id: request?.id, cancelled: true }),
    );
    await opened;

    expect(readPiProjectTrust(projectPath, agentDir)).toBeNull();
    // 取消不阻塞会话：仍以未信任形态拉起。
    expect(runtime.spawned).toHaveLength(1);
  } finally {
    // 清理写过的临时目录（取消分支不写 trust.json，但 agentDir 里可能有 lock 目录）。
    await rm(agentDir, { recursive: true, force: true });
  }
});

test("close：socket 在确认期间关闭 → 按取消结算，不写 trust.json", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-stream-"));
  setAgentDir(agentDir);
  try {
    const projectPath = join(agentDir, "proj");
    const frames: Frame[] = [];
    const socket = makeSocket(projectPath, frames);
    const runtime = new TestPiRuntime(undefined);
    const controller = new PiAgentStreamController(runtime, registry);

    const opened = controller.open(socket);
    await waitForFrame(frames, (f) => f.type === "pi_ui_request");
    controller.close(socket);
    await opened;

    expect(readPiProjectTrust(projectPath, agentDir)).toBeNull();
    // 已关闭的 socket 不再拉起/挂流。
    expect(runtime.spawned).toHaveLength(0);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test("open：确认超时 → 补发 pi_ui_resolved、不写 trust.json、仍以未信任形态拉起", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-stream-"));
  setAgentDir(agentDir);
  try {
    const projectPath = join(agentDir, "proj");
    const frames: Frame[] = [];
    const socket = makeSocket(projectPath, frames);
    const runtime = new TestPiRuntime(undefined);
    const controller = new PiAgentStreamController(runtime, registry, {
      trustPromptTimeoutMs: 10,
    });

    await controller.open(socket);
    const request = frames.find((f) => f.type === "pi_ui_request");
    expect(request).toBeDefined();
    // 超时也要发 resolved，否则确认卡永久留在界面上（code review P1 回归锁）。
    expect(frames.some((f) => f.type === "pi_ui_resolved" && f.id === request?.id)).toBe(true);
    expect(readPiProjectTrust(projectPath, agentDir)).toBeNull();
    expect(runtime.spawned).toHaveLength(1);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

class PersistFailPiRuntime extends TestPiRuntime {
  override async ensureProjectTrust(
    _target: Parameters<PiAgentRuntime["ensureProjectTrust"]>[0],
    ask: Parameters<PiAgentRuntime["ensureProjectTrust"]>[1],
  ) {
    await ask({ projectPath: "", projectName: "" });
    return { asked: true, approved: true, persisted: false, restarted: false };
  }
}

test("open：确认了但写盘失败 → 发 SESSION_TRUST_PERSIST_FAILED，会话仍拉起", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-stream-"));
  setAgentDir(agentDir);
  try {
    const projectPath = join(agentDir, "proj");
    const frames: Frame[] = [];
    const socket = makeSocket(projectPath, frames);
    const runtime = new PersistFailPiRuntime(undefined);
    const controller = new PiAgentStreamController(runtime, registry);

    const opened = controller.open(socket);
    const request = await waitForFrame(
      frames,
      (f) => f.type === "pi_ui_request" && f.method === "confirm",
    );
    await controller.message(
      socket,
      JSON.stringify({ type: "respond_ui", id: request?.id, confirmed: true }),
    );
    await opened;

    expect(
      frames.some((f) => f.type === "error" && f.code === "SESSION_TRUST_PERSIST_FAILED"),
    ).toBe(true);
    expect(runtime.spawned).toHaveLength(1);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
