import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  deletePiHistoryEntry,
  deletePiHistoryProject,
  listPiHistory,
  migratePiHistoryProject,
  piSessionsDir,
} from "./pi-agent-history";

// 隔离面：agentDir 走 AGENTS_REMOTE_PI_AGENT_DIR seam（不碰真实 ~/.pi/agent），
// 项目 cwd 用 temp 子目录。session 文件由 SDK SessionManager 真实写入（非手造 JSONL），
// 以锁住「SDK 存储布局 ↔ 本模块自算路径」的一致性。

const OTHER_ID = "99999999-8888-4777-8666-555555555555";

let testRoot = "";
let agentDir = "";
let projectPath = "";

beforeEach(async () => {
  testRoot = await mkdtemp(join(tmpdir(), "pi-agent-history-"));
  agentDir = join(testRoot, "agent");
  projectPath = join(testRoot, "workspace", "demo project");
  await mkdir(projectPath, { recursive: true });
  process.env.AGENTS_REMOTE_PI_AGENT_DIR = agentDir;
});

afterEach(async () => {
  delete process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  await rm(testRoot, { recursive: true, force: true });
});

type AppendableMessage = Parameters<SessionManager["appendMessage"]>[0];

const userMessage = (text: string) =>
  ({ role: "user", content: text, timestamp: Date.now() }) as unknown as AppendableMessage;

const assistantMessage = () =>
  ({
    role: "assistant",
    content: [{ type: "text", text: "reply" }],
    api: "test",
    provider: "anthropic",
    model: "test-model",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
    stopReason: "stop",
    timestamp: Date.now(),
  }) as unknown as AppendableMessage;

/** 用 SDK 真实写一个 session（首条 assistant 触发落盘）；返回 session id。 */
const createSession = async (text = "hello pi", name?: string): Promise<string> => {
  const dir = piSessionsDir(projectPath);
  await mkdir(dir, { recursive: true });
  const manager = SessionManager.create(projectPath, dir);
  manager.appendMessage(userMessage(text));
  if (name !== undefined) manager.appendSessionInfo(name);
  manager.appendMessage(assistantMessage());
  return manager.getSessionId();
};

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("piSessionsDir", () => {
  test("cwd 编码与 SDK 布局一致（去首 /、[/\\:] → -）", () => {
    const dir = piSessionsDir(projectPath);
    expect(dir.startsWith(join(agentDir, "sessions"))).toBe(true);
    const leaf = dir.slice(join(agentDir, "sessions").length + 1);
    expect(leaf.startsWith("--")).toBe(true);
    expect(leaf.endsWith("--")).toBe(true);
    // 绝对路径开头的 / 被去掉，分隔符换成 -，空格原样保留。
    expect(leaf).toBe(`--${projectPath.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
  });
});

describe("listPiHistory", () => {
  test("列出 SDK 写入的 session（名称/firstMessage/时间/fileSize）", async () => {
    const id = await createSession("first user text", "Named session");
    const entries = await listPiHistory(projectPath, new Map());
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.provider).toBe("pi");
    expect(entry.piSessionId).toBe(id);
    expect(entry.title).toBe("Named session");
    expect(entry.firstMessage).toBe("first user text");
    expect(entry.startedAt).not.toBeNull();
    expect(entry.lastActivityAt).not.toBeNull();
    expect(entry.fileSize).toBeGreaterThan(0);
    expect(entry.hasActiveSession).toBe(false);
    expect(entry.activeSessionId).toBeUndefined();
  });

  test("无名称时 title 为 null；按 lastActivityAt 降序", async () => {
    await createSession("older");
    await new Promise((r) => setTimeout(r, 10));
    await createSession("newer");
    const entries = await listPiHistory(projectPath, new Map());
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.title)).toEqual([null, null]);
    expect(entries[0]!.firstMessage).toBe("newer");
    expect(entries[1]!.firstMessage).toBe("older");
  });

  test("活跃 ref 覆盖 lastActivityAt 并标记 hasActiveSession", async () => {
    const id = await createSession("active one");
    const activeAt = "2030-01-01T00:00:00.000Z";
    const entries = await listPiHistory(
      projectPath,
      new Map([[id, { sessionId: "ar-agent-pi-abc", updatedAt: activeAt }]]),
    );
    expect(entries[0]!.hasActiveSession).toBe(true);
    expect(entries[0]!.activeSessionId).toBe("ar-agent-pi-abc");
    expect(entries[0]!.lastActivityAt).toBe(activeAt);
  });

  test("无历史目录时返回空数组", async () => {
    expect(await listPiHistory(projectPath, new Map())).toEqual([]);
  });
});

describe("deletePiHistoryEntry", () => {
  test("UUID 白名单外直接 throw（路径注入面）", async () => {
    await expect(deletePiHistoryEntry("../../etc/passwd", projectPath)).rejects.toThrow();
    await expect(deletePiHistoryEntry("not-a-uuid", projectPath)).rejects.toThrow();
  });

  test("删除合法 session 文件；重复删除幂等返回 false", async () => {
    const id = await createSession("to delete");
    expect(await deletePiHistoryEntry(id, projectPath)).toBe(true);
    expect(await listPiHistory(projectPath, new Map())).toEqual([]);
    expect(await deletePiHistoryEntry(id, projectPath)).toBe(false);
  });

  test("目录不存在时幂等返回 false", async () => {
    expect(await deletePiHistoryEntry(OTHER_ID, projectPath)).toBe(false);
  });
});

describe("deletePiHistoryProject / migratePiHistoryProject", () => {
  test("项目删除清空 session 目录", async () => {
    await createSession("one");
    expect(await exists(piSessionsDir(projectPath))).toBe(true);
    await deletePiHistoryProject(projectPath);
    expect(await exists(piSessionsDir(projectPath))).toBe(false);
    // 幂等
    await deletePiHistoryProject(projectPath);
  });

  test("项目重命名跟随迁移到新 cwd 目录", async () => {
    const id = await createSession("migrate me");
    const newPath = join(testRoot, "workspace", "renamed project");
    await mkdir(newPath, { recursive: true });
    await migratePiHistoryProject(projectPath, newPath);
    expect(await exists(piSessionsDir(projectPath))).toBe(false);
    const files = await readdir(piSessionsDir(newPath));
    expect(files.some((f) => f.endsWith(`_${id}.jsonl`))).toBe(true);
  });

  test("源目录不存在时迁移幂等（ENOENT 吞掉）", async () => {
    const newPath = join(testRoot, "workspace", "no-history");
    await expect(migratePiHistoryProject(projectPath, newPath)).resolves.toBeUndefined();
  });

  test("目标目录非空时抛错且源保留（不冒险合并）", async () => {
    await createSession("source");
    const newPath = join(testRoot, "workspace", "occupied");
    const target = piSessionsDir(newPath);
    await mkdir(target, { recursive: true });
    // rename 对「已存在但空」的目录是合法的（ENOTEMPTY 才拦）——非空才触发保护分支。
    await writeFile(join(target, "occupant.jsonl"), "{}\n");
    await expect(migratePiHistoryProject(projectPath, newPath)).rejects.toThrow();
    expect(await exists(piSessionsDir(projectPath))).toBe(true);
  });
});

describe("cwd 编码碰撞（多对一：`:` 与 `-` 同编码）", () => {
  // `a:b` 与 `a-b` 是两个合法一级目录，但 pi 的 `--<cwd>--` 编码把 `:` 也换成 `-`，
  // 两者共用同一 session 目录；SDK list 对「默认目录」不按 header cwd 过滤 →
  // 列表/项目删除必须按 header.cwd 复核（security review P1）。
  const colonPath = () => join(testRoot, "workspace", "a:b");
  const dashPath = () => join(testRoot, "workspace", "a-b");

  const createFor = async (path: string, text: string): Promise<string> => {
    await mkdir(path, { recursive: true });
    const dir = piSessionsDir(path);
    expect(dir).toBe(piSessionsDir(colonPath())); // 前置：确实碰撞
    await mkdir(dir, { recursive: true });
    const manager = SessionManager.create(path, dir);
    manager.appendMessage(userMessage(text));
    manager.appendMessage(assistantMessage());
    return manager.getSessionId();
  };

  test("列表只返回 header.cwd 属于本项目的会话", async () => {
    const colonId = await createFor(colonPath(), "colon session");
    const dashId = await createFor(dashPath(), "dash session");

    const colonEntries = await listPiHistory(colonPath(), new Map());
    expect(colonEntries.map((e) => e.piSessionId)).toEqual([colonId]);
    expect(colonEntries[0]!.firstMessage).toBe("colon session");

    const dashEntries = await listPiHistory(dashPath(), new Map());
    expect(dashEntries.map((e) => e.piSessionId)).toEqual([dashId]);
  });

  test("项目删除只删本项目的会话文件，碰撞项目文件保留", async () => {
    const colonId = await createFor(colonPath(), "colon session");
    const dashId = await createFor(dashPath(), "dash session");
    const dir = piSessionsDir(colonPath());

    await deletePiHistoryProject(colonPath());

    expect(await listPiHistory(colonPath(), new Map())).toEqual([]);
    const remaining = await readdir(dir);
    expect(remaining.some((f) => f.endsWith(`_${dashId}.jsonl`))).toBe(true);
    expect(remaining.some((f) => f.endsWith(`_${colonId}.jsonl`))).toBe(false);
  });

  test("碰撞项目改名：只迁/改本项目的文件，他项目文件原地保留、header 不变", async () => {
    const colonId = await createFor(colonPath(), "colon session");
    const dashId = await createFor(dashPath(), "dash session");
    const newPath = join(testRoot, "workspace", "renamed plain");
    await mkdir(newPath, { recursive: true });

    await migratePiHistoryProject(colonPath(), newPath);

    // 本项目历史随改名迁到新编码目录、header 已改；旧碰撞目录仍保留（他项目文件在）。
    expect(
      await listPiHistory(newPath, new Map()).then((e) => e.map((x) => x.piSessionId)),
    ).toEqual([colonId]);
    expect(
      await listPiHistory(dashPath(), new Map()).then((e) => e.map((x) => x.piSessionId)),
    ).toEqual([dashId]);
    expect(await listPiHistory(colonPath(), new Map())).toEqual([]);

    const dashFile = (await readdir(piSessionsDir(dashPath()))).find((f) =>
      f.endsWith(`_${dashId}.jsonl`),
    )!;
    const dashHeader = JSON.parse(
      (await readFile(join(piSessionsDir(dashPath()), dashFile), "utf8")).split("\n")[0]!,
    ) as { cwd?: string };
    expect(dashHeader.cwd).toBe(dashPath());

    const movedFile = (await readdir(piSessionsDir(newPath))).find((f) =>
      f.endsWith(`_${colonId}.jsonl`),
    )!;
    const movedHeader = JSON.parse(
      (await readFile(join(piSessionsDir(newPath), movedFile), "utf8")).split("\n")[0]!,
    ) as { cwd?: string };
    expect(movedHeader.cwd).toBe(newPath);
  });

  test("项目重命名改写 header.cwd，迁移后列表仍可见、删除仍命中", async () => {
    const id = await createSession("migrate me", "Named");
    const newPath = join(testRoot, "workspace", "renamed project");
    await mkdir(newPath, { recursive: true });
    await migratePiHistoryProject(projectPath, newPath);

    // 改名后：新路径列表可见（header 已改写）；旧路径列表为空。
    const renamed = await listPiHistory(newPath, new Map());
    expect(renamed.map((e) => e.piSessionId)).toEqual([id]);
    expect(await listPiHistory(projectPath, new Map())).toEqual([]);

    // 新路径项目删除能命中（header.cwd 已随改名更新）→ 目录清空并被移除。
    await deletePiHistoryProject(newPath);
    expect(await exists(piSessionsDir(newPath))).toBe(false);
    expect(await listPiHistory(newPath, new Map())).toEqual([]);
  });
});

describe("header 复核", () => {
  test("文件名匹配但 header id 不符的文件不被删除", async () => {
    const dir = piSessionsDir(projectPath);
    await mkdir(dir, { recursive: true });
    const foreign = join(dir, `2026-01-01T00-00-00_${OTHER_ID}.jsonl`);
    await writeFile(
      foreign,
      `${JSON.stringify({ type: "session", id: "different-id", timestamp: "2026-01-01T00:00:00Z", cwd: projectPath })}\n`,
    );
    await deletePiHistoryEntry(OTHER_ID, projectPath);
    expect(await exists(foreign)).toBe(true);
  });
});
