import { afterEach, expect, test } from "bun:test";
import { piSpawnEnv } from "./pi-agent-runtime";

// pi 子进程 env 白名单（security review P0）：API 进程的密钥/内部配置不得经环境
// 泄漏给 agent 执行面（其 shell 工具继承 env，transcript 会回传浏览器）。
// 与 codex-runtime.test.ts 的 codexSpawnEnv 用例同口径。

const setEnv = (key: string, value: string | undefined) => {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
};

const saved: Record<string, string | undefined> = {};
const pin = (key: string, value: string | undefined) => {
  if (!(key in saved)) saved[key] = process.env[key];
  setEnv(key, value);
};

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) setEnv(key, value);
  for (const key of Object.keys(saved)) delete saved[key];
});

test("piSpawnEnv 不透传 API 进程密钥（APP_PASSWORD / provider key）", () => {
  pin("APP_PASSWORD", "super-secret-password");
  pin("ANTHROPIC_API_KEY", "sk-ant-secret");
  pin("OPENAI_API_KEY", "sk-openai-secret");
  const env = piSpawnEnv();
  expect(env.APP_PASSWORD).toBeUndefined();
  expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(env.OPENAI_API_KEY).toBeUndefined();
});

test("piSpawnEnv 保留基础运行面（PATH/HOME/locale）", () => {
  pin("PATH", "/usr/local/bin:/usr/bin");
  pin("HOME", "/home/tester");
  pin("LANG", "zh_CN.UTF-8");
  const env = piSpawnEnv();
  expect(env.PATH).toBe("/usr/local/bin:/usr/bin");
  expect(env.HOME).toBe("/home/tester");
  expect(env.LANG).toBe("zh_CN.UTF-8");
});

test("piSpawnEnv 用 AGENTS_REMOTE_PI_AGENT_DIR 覆盖 PI_CODING_AGENT_DIR（测试隔离 seam）", () => {
  pin("PI_CODING_AGENT_DIR", "/shared/pi-agent");
  pin("AGENTS_REMOTE_PI_AGENT_DIR", "/tmp/isolated-pi-agent");
  expect(piSpawnEnv().PI_CODING_AGENT_DIR).toBe("/tmp/isolated-pi-agent");

  // 未设覆盖时沿用父进程的共享目录。
  setEnv("AGENTS_REMOTE_PI_AGENT_DIR", undefined);
  expect(piSpawnEnv().PI_CODING_AGENT_DIR).toBe("/shared/pi-agent");
});
