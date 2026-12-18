import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handlePiAgentConfigRoutes } from "./pi-agent-config";
import type {
  CreatePiAgentCredentialRequest,
  GetPiAgentModelsJsonResponse,
  PiAgentStatusResponse,
  PutPiAgentDefaultModelRequest,
  PutPiAgentModelsJsonRequest,
} from "@agents-remote/shared";

let agentDir: string;
const savedAgentDir = process.env.AGENTS_REMOTE_PI_AGENT_DIR;

const VALID_MODELS_JSON = `{
  // 注释与尾逗号都是 JSONC 原文
  "providers": {
    "mock": {
      "name": "Mock",
      "baseUrl": "http://127.0.0.1:9/v1",
      "apiKey": "sk-mock",
      "api": "openai-completions",
      "models": [
        { "id": "mock-model", "name": "Mock Model", "reasoning": false, "input": ["text"], "contextWindow": 32000, "maxTokens": 1024 },
      ],
    },
  },
}
`;

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), "ar-pi-agent-config-"));
  process.env.AGENTS_REMOTE_PI_AGENT_DIR = agentDir;
});

afterEach(async () => {
  if (savedAgentDir === undefined) delete process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  else process.env.AGENTS_REMOTE_PI_AGENT_DIR = savedAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const call = (path: string, init?: RequestInit) => {
  const url = `http://localhost${path}`;
  return handlePiAgentConfigRoutes(new Request(url, init), new URL(url));
};

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("非 /api/pi/config 路由返回 undefined", async () => {
  expect(await call("/api/pi/other")).toBeUndefined();
  expect(await call("/api/pi/configx")).toBeUndefined();
});

test("GET status：空目录返回完整结构（无凭证、models.json 有效）", async () => {
  const response = (await call("/api/pi/config"))!;
  expect(response.status).toBe(200);
  const body = (await response.json()) as PiAgentStatusResponse;
  expect(body.agentDir).toBe(agentDir);
  expect(body.credentials).toEqual([]);
  expect(body.modelsJsonValid).toBe(true);
  expect(body.modelsJsonError).toBeUndefined();
  expect(body.providers.some((p) => p.id === "anthropic")).toBe(true);
  expect(body.providers.find((p) => p.id === "anthropic")?.authType).toBe("both");
  expect(body.models.anthropic?.length ?? 0).toBeGreaterThan(0);
});

test("GET status：预置 auth.json → 登录态列出（不返回任何密钥字段）", async () => {
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({ anthropic: { type: "api_key", key: "sk-ant-existing-secret" } }),
    { mode: 0o600 },
  );
  const response = (await call("/api/pi/config"))!;
  const body = (await response.json()) as PiAgentStatusResponse;
  expect(body.credentials).toEqual([{ providerId: "anthropic", type: "api_key" }]);
  const raw = JSON.stringify(body);
  expect(raw.includes("sk-ant-existing-secret")).toBe(false);
});

test("GET status：坏 models.json → modelsJsonValid=false + 错误文本", async () => {
  await writeFile(join(agentDir, "models.json"), "{ not valid json");
  const response = (await call("/api/pi/config"))!;
  expect(response.status).toBe(200);
  const body = (await response.json()) as PiAgentStatusResponse;
  expect(body.modelsJsonValid).toBe(false);
  expect(typeof body.modelsJsonError).toBe("string");
  expect(body.modelsJsonError!.length).toBeGreaterThan(0);
});

test("POST credentials：anthropic 写入 auth.json（0600）、响应与日志无明文 key", async () => {
  const apiKey = "sk-ant-test-super-secret-123";
  const logged: string[] = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args: unknown[]) => logged.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
  try {
    const response = (await call(
      "/api/pi/config/credentials",
      jsonInit("POST", {
        providerId: "anthropic",
        apiKey,
      } satisfies CreatePiAgentCredentialRequest),
    ))!;
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text.includes(apiKey)).toBe(false);
    const body = JSON.parse(text) as PiAgentStatusResponse;
    expect(body.credentials).toEqual([{ providerId: "anthropic", type: "api_key" }]);
  } finally {
    console.log = origLog;
    console.error = origError;
  }
  expect(logged.join("\n").includes(apiKey)).toBe(false);

  const authPath = join(agentDir, "auth.json");
  const saved = JSON.parse(await readFile(authPath, "utf8")) as {
    anthropic?: { type?: string; key?: string };
  };
  expect(saved.anthropic?.type).toBe("api_key");
  expect(saved.anthropic?.key).toBe(apiKey);
  const mode = (await stat(authPath)).mode & 0o777;
  expect(mode).toBe(0o600);
});

test("POST credentials：未知 provider / oauth-only provider / 空 key 均 400", async () => {
  const cases = [
    { providerId: "no-such-provider", apiKey: "sk-x" },
    { providerId: "openai-codex", apiKey: "sk-x" },
    { providerId: "anthropic", apiKey: "   " },
  ];
  for (const body of cases) {
    const response = (await call(
      "/api/pi/config/credentials",
      jsonInit("POST", body satisfies CreatePiAgentCredentialRequest),
    ))!;
    expect(response.status).toBe(400);
    const parsed = (await response.json()) as { error: { code: string } };
    expect(parsed.error.code).toBe("PI_AGENT_INVALID");
  }
  // 400 路径不得落盘凭证（SDK 可能创建空 auth.json，但不得有 anthropic 条目）。
  let authText: string | null = null;
  try {
    authText = await readFile(join(agentDir, "auth.json"), "utf8");
  } catch {
    authText = null;
  }
  if (authText !== null) {
    const parsed = JSON.parse(authText) as Record<string, unknown>;
    expect(parsed.anthropic).toBeUndefined();
  }
});

test("DELETE credentials：缺参 400 / 无凭证 404 / 登出成功 200 且凭证消失", async () => {
  const missing = (await call("/api/pi/config/credentials", { method: "DELETE" }))!;
  expect(missing.status).toBe(400);

  const notFound = (await call("/api/pi/config/credentials?provider=anthropic", {
    method: "DELETE",
  }))!;
  expect(notFound.status).toBe(404);
  expect(((await notFound.json()) as { error: { code: string } }).error.code).toBe(
    "PI_AGENT_CREDENTIAL_NOT_FOUND",
  );

  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({ anthropic: { type: "api_key", key: "sk-ant-x" } }),
    { mode: 0o600 },
  );
  const ok = (await call("/api/pi/config/credentials?provider=anthropic", {
    method: "DELETE",
  }))!;
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ providerId: "anthropic", loggedOut: true });

  const status = (await (await call("/api/pi/config"))!.json()) as PiAgentStatusResponse;
  expect(status.credentials).toEqual([]);
});

test("PUT default-model：落盘到 settings.json 且保留未知键；非法 provider/model 400", async () => {
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      theme: "dark",
      packages: ["npm:pi-kit"],
      unknownFutureKey: 123,
    }),
  );
  const beforeStatus = (await (await call("/api/pi/config"))!.json()) as PiAgentStatusResponse;
  const modelId = beforeStatus.models.anthropic?.[0]?.id;
  expect(typeof modelId).toBe("string");

  const invalid = (await call(
    "/api/pi/config/default-model",
    jsonInit("PUT", { providerId: "anthropic", modelId: "no-such-model" }),
  ))!;
  expect(invalid.status).toBe(400);
  const invalidProvider = (await call(
    "/api/pi/config/default-model",
    jsonInit("PUT", { providerId: "no-such-provider", modelId: modelId! }),
  ))!;
  expect(invalidProvider.status).toBe(400);

  const ok = (await call(
    "/api/pi/config/default-model",
    jsonInit("PUT", {
      providerId: "anthropic",
      modelId: modelId!,
    } satisfies PutPiAgentDefaultModelRequest),
  ))!;
  expect(ok.status).toBe(200);
  const status = (await ok.json()) as PiAgentStatusResponse;
  expect(status.defaultProvider).toBe("anthropic");
  expect(status.defaultModel).toBe(modelId);

  const saved = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as Record<
    string,
    unknown
  >;
  expect(saved.defaultProvider).toBe("anthropic");
  expect(saved.defaultModel).toBe(modelId);
  expect(saved.theme).toBe("dark");
  expect(saved.packages).toEqual(["npm:pi-kit"]);
  expect(saved.unknownFutureKey).toBe(123);
});

test("GET models-json：文件不存在 → 空串 + valid", async () => {
  const response = (await call("/api/pi/config/models-json"))!;
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ content: "", valid: true });
});

test("PUT models-json：JSONC 注释/尾逗号原文逐字节往返 + 状态反映新 provider", async () => {
  const response = (await call(
    "/api/pi/config/models-json",
    jsonInit("PUT", { content: VALID_MODELS_JSON } satisfies PutPiAgentModelsJsonRequest),
  ))!;
  expect(response.status).toBe(200);
  const status = (await response.json()) as PiAgentStatusResponse;
  expect(status.modelsJsonValid).toBe(true);
  expect(status.providers.some((p) => p.id === "mock")).toBe(true);
  expect(status.models.mock).toEqual([{ id: "mock-model", name: "Mock Model" }]);

  expect(await readFile(join(agentDir, "models.json"), "utf8")).toBe(VALID_MODELS_JSON);
  // 0600：fixture 含明文 apiKey（SDK schema 允许内嵌，校验同口径）→ 落盘须与 auth.json 同级收紧。
  const mode = (await stat(join(agentDir, "models.json"))).mode & 0o777;
  expect(mode).toBe(0o600);
  const fetched = (await (await call(
    "/api/pi/config/models-json",
  ))!.json()) as GetPiAgentModelsJsonResponse;
  expect(fetched).toEqual({ content: VALID_MODELS_JSON, valid: true });
});

test("写路由 content-length 预检：声明超限 → 413（不读 body）", async () => {
  const response = (await call("/api/pi/config/credentials", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(256 * 1024 + 1) },
    body: JSON.stringify({ providerId: "anthropic", apiKey: "k".repeat(64) }),
  }))!;
  expect(response.status).toBe(413);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    "PI_AGENT_MODELS_TOO_LARGE",
  );
});

test("PUT models-json：坏内容 400 且不覆盖既有文件", async () => {
  await writeFile(join(agentDir, "models.json"), VALID_MODELS_JSON);
  const response = (await call(
    "/api/pi/config/models-json",
    jsonInit("PUT", { content: "{ broken json" } satisfies PutPiAgentModelsJsonRequest),
  ))!;
  expect(response.status).toBe(400);
  const body = (await response.json()) as { error: { code: string; message: string } };
  expect(body.error.code).toBe("PI_AGENT_MODELS_INVALID");
  expect(body.error.message.length).toBeGreaterThan(0);
  expect(await readFile(join(agentDir, "models.json"), "utf8")).toBe(VALID_MODELS_JSON);
  // 无残留临时文件。
  const files = await readdir(agentDir);
  expect(files.filter((name) => name.startsWith(".models.json"))).toEqual([]);
});

test("PUT models-json：超过 256KB → 413", async () => {
  const response = (await call(
    "/api/pi/config/models-json",
    jsonInit("PUT", { content: " ".repeat(256 * 1024 + 1) } satisfies PutPiAgentModelsJsonRequest),
  ))!;
  expect(response.status).toBe(413);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    "PI_AGENT_MODELS_TOO_LARGE",
  );
});

test("PUT models-json：校验临时目录被清理（无 pi-agent-config-* 残留）", async () => {
  const before = (await readdir(tmpdir())).filter((name) => name.startsWith("pi-agent-config-"));
  const response = (await call(
    "/api/pi/config/models-json",
    jsonInit("PUT", { content: VALID_MODELS_JSON } satisfies PutPiAgentModelsJsonRequest),
  ))!;
  expect(response.status).toBe(200);
  const after = (await readdir(tmpdir())).filter((name) => name.startsWith("pi-agent-config-"));
  expect(after.filter((name) => !before.includes(name))).toEqual([]);
});

test("PUT models-json：并发写入串行化，落盘内容等于某次提交的完整原文", async () => {
  const contents = [1, 2, 3, 4].map((n) =>
    VALID_MODELS_JSON.replace('"mock"', `"mock${n}"`).replace("Mock Model", `Mock Model ${n}`),
  );
  const responses = await Promise.all(
    contents.map((content) =>
      call(
        "/api/pi/config/models-json",
        jsonInit("PUT", { content } satisfies PutPiAgentModelsJsonRequest),
      ),
    ),
  );
  expect(responses.every((r) => r?.status === 200)).toBe(true);
  const finalContent = await readFile(join(agentDir, "models.json"), "utf8");
  expect(contents).toContain(finalContent);
  const files = await readdir(agentDir);
  expect(files.filter((name) => name.startsWith(".models.json"))).toEqual([]);
});
