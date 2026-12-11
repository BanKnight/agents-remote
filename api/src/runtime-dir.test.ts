import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import {
  defaultStateDir,
  ensureRuntimePaths,
  migrateLegacyState,
  resolveRuntimePaths,
} from "./runtime-dir";
import { StartupError } from "./startup-error";

const tempDirs: string[] = [];

const makeTempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "agents-remote-runtime-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

const quiet = () => {};

test("默认解析：stateDir 持久、runtimeDir 取 XDG", () => {
  const env = { XDG_RUNTIME_DIR: "/run/user/1000" };
  expect(resolveRuntimePaths({ env })).toEqual({
    stateDir: defaultStateDir(homedir()),
    runtimeDir: "/run/user/1000/agents-remote",
  });
});

test("无 XDG 时 runtimeDir 退到系统临时目录", () => {
  const expected = join(tmpdir(), `agents-remote-${process.getuid?.() ?? "user"}`);
  expect(resolveRuntimePaths({ env: {} }).runtimeDir).toBe(expected);
});

test("两个覆盖变量各自生效、互不干扰", () => {
  expect(
    resolveRuntimePaths({
      env: { AGENTS_REMOTE_STATE_DIR: "/tmp/ar-state", AGENTS_REMOTE_RUN_DIR: "/tmp/ar-runtime" },
    }),
  ).toEqual({ stateDir: "/tmp/ar-state", runtimeDir: "/tmp/ar-runtime" });
});

test("防回潮：XDG_RUNTIME_DIR 变化不影响 stateDir", () => {
  const home = "/home/example";
  const a = resolveRuntimePaths({ env: { XDG_RUNTIME_DIR: "/run/user/1" }, homeDir: home });
  const b = resolveRuntimePaths({ env: {}, homeDir: home });
  expect(a.stateDir).toBe(defaultStateDir(home));
  expect(b.stateDir).toBe(defaultStateDir(home));
  expect(a.runtimeDir).not.toBe(b.runtimeDir);
});

test("迁移：legacy 持久项搬进 stateDir，易失物留在原处", async () => {
  const home = await makeTempDir();
  const legacy = join(home, ".local/share/agents-remote/run");
  await mkdir(join(legacy, "sessions"), { recursive: true });
  await mkdir(join(legacy, "queues"), { recursive: true });
  await mkdir(join(legacy, "codex-home"), { recursive: true });
  await mkdir(join(legacy, "claude-stderr"), { recursive: true });
  await mkdir(join(legacy, "agent-status"), { recursive: true });
  await writeFile(join(legacy, "token-secret"), "secret");
  await writeFile(join(legacy, "sessions/s1.json"), "{}");
  await writeFile(join(legacy, "queues/s1.json"), "{}");
  await writeFile(join(legacy, "codex-home/auth.json"), "{}");
  await writeFile(join(legacy, "claude-stderr/s1.log"), "log");
  await writeFile(join(legacy, "agent-status/key"), "working");

  const env = { AGENTS_REMOTE_RUN_DIR: join(home, "runtime") };
  const paths = resolveRuntimePaths({ env, homeDir: home });
  await ensureRuntimePaths(paths, { env, homeDir: home, log: quiet });

  expect(await readFile(join(paths.stateDir, "token-secret"), "utf8")).toBe("secret");
  expect(await exists(join(paths.stateDir, "sessions/s1.json"))).toBe(true);
  expect(await exists(join(paths.stateDir, "queues/s1.json"))).toBe(true);
  expect(await exists(join(paths.stateDir, "codex-home/auth.json"))).toBe(true);
  // 易失物不迁移。
  expect(await exists(join(paths.stateDir, "claude-stderr"))).toBe(false);
  expect(await exists(join(paths.stateDir, "agent-status"))).toBe(false);
  expect(await exists(join(legacy, "claude-stderr/s1.log"))).toBe(true);
  expect(await exists(join(legacy, "agent-status/key"))).toBe(true);
});

test("部分迁移后重启：已迁移项不覆盖，缺失项续迁", async () => {
  const home = await makeTempDir();
  const legacy = join(home, ".local/share/agents-remote/run");
  const state = defaultStateDir(home);
  await mkdir(join(legacy, "sessions"), { recursive: true });
  await writeFile(join(legacy, "token-secret"), "old");
  await writeFile(join(legacy, "sessions/legacy.json"), "{}");
  await mkdir(state, { recursive: true });
  await writeFile(join(state, "token-secret"), "new");

  const env = { AGENTS_REMOTE_RUN_DIR: join(home, "runtime") };
  const paths = resolveRuntimePaths({ env, homeDir: home });
  await ensureRuntimePaths(paths, { env, homeDir: home, log: quiet });

  // 目标已存在 → 不覆盖；目标缺失 → 续迁（不用单项哨兵短路整个迁移）。
  expect(await readFile(join(state, "token-secret"), "utf8")).toBe("new");
  expect(await exists(join(state, "sessions/legacy.json"))).toBe(true);
  expect(await exists(join(legacy, "sessions/legacy.json"))).toBe(false);
  expect(await exists(join(legacy, "token-secret"))).toBe(true);
});

test("显式 STATE_DIR 等于默认值时仍迁移（shipped unit 钉死默认路径的升级路径）", async () => {
  const home = await makeTempDir();
  const legacy = join(home, ".local/share/agents-remote/run");
  const state = defaultStateDir(home);
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "token-secret"), "secret");

  const env = {
    AGENTS_REMOTE_STATE_DIR: state,
    AGENTS_REMOTE_RUN_DIR: join(home, "runtime"),
  };
  const paths = resolveRuntimePaths({ env, homeDir: home });
  await ensureRuntimePaths(paths, { env, homeDir: home, log: quiet });

  expect(await readFile(join(state, "token-secret"), "utf8")).toBe("secret");
  expect(await exists(join(legacy, "token-secret"))).toBe(false);
});

test("显式 AGENTS_REMOTE_STATE_DIR 时不迁移", async () => {
  const home = await makeTempDir();
  const legacy = join(home, ".local/share/agents-remote/run");
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "token-secret"), "old");

  const customState = join(home, "custom-state");
  const env = { AGENTS_REMOTE_STATE_DIR: customState, AGENTS_REMOTE_RUN_DIR: join(home, "rt") };
  const paths = resolveRuntimePaths({ env, homeDir: home });
  await ensureRuntimePaths(paths, { env, homeDir: home, log: quiet });

  expect(paths.stateDir).toBe(customState);
  expect(await exists(join(customState, "token-secret"))).toBe(false);
  expect(await exists(join(legacy, "token-secret"))).toBe(true);
});

test("migrateLegacyState 可单独调用并报告结果", async () => {
  const home = await makeTempDir();
  const legacy = join(home, ".local/share/agents-remote/run");
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "token-secret"), "secret");
  const state = defaultStateDir(home);
  await mkdir(state, { recursive: true });

  const result = await migrateLegacyState(
    { stateDir: state, runtimeDir: join(home, "rt") },
    { homeDir: home, env: {}, log: quiet },
  );
  expect(result).toEqual({ migrated: ["token-secret"], failed: [] });
});

test("ensureRuntimePaths 创建两个目录", async () => {
  const dir = await makeTempDir();
  const paths = {
    stateDir: join(dir, "state"),
    runtimeDir: join(dir, "runtime"),
  };

  await expect(ensureRuntimePaths(paths, { env: {}, homeDir: dir })).resolves.toEqual(paths);
  expect(await exists(paths.stateDir)).toBe(true);
  expect(await exists(paths.runtimeDir)).toBe(true);
});

test("目录不可用时抛 StartupError", async () => {
  const dir = await makeTempDir();
  const blocked = join(dir, "file");
  await writeFile(blocked, "not a directory");

  try {
    await ensureRuntimePaths({ stateDir: blocked, runtimeDir: join(dir, "rt") });
    throw new Error("Expected ensureRuntimePaths to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(StartupError);
    expect((error as StartupError).code).toBe("RUNTIME_DIR_UNAVAILABLE");
    expect((error as Error).message).toContain(blocked);
  }
});
