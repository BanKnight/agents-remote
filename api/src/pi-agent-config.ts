import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import type {
  CreatePiAgentCredentialRequest,
  DeletePiAgentCredentialResponse,
  GetPiAgentModelsJsonResponse,
  PiAgentCredentialInfo,
  PiAgentModelInfo,
  PiAgentStatusResponse,
  PiProviderAuthType,
  PiProviderInfo,
  PutPiAgentDefaultModelRequest,
  PutPiAgentModelsJsonRequest,
} from "@agents-remote/shared";
import { jsonError } from "./http-auth";

// ── 项目级 pi 运行时配置（~/.pi/agent）────────────────────────────────────────
//
// 与终端 `pi` 和项目 Pi 会话（RPC 子进程）共享同一 agent 目录：auth.json（凭证）、
// settings.json（默认 provider/model，packages 由 pi-packages 管）、models.json（自定义
// provider/model 目录）。SDK 能力边界：
// - 读登录态：ModelRuntime.listCredentials()（只回 {providerId,type}，不含密钥）。
// - 写 API key：ModelRuntime.login(providerId, "api_key", {prompt,notify,signal})，SDK 负责
//   0600 + proper-lockfile + 合并写 auth.json。OAuth 登录是多步交互回调，web 不做（引导终端
//   `pi` → `/login`）；登出 delete 对 api_key/oauth 一视同仁。
// - 默认 provider/model：SettingsManager.setDefaultModelAndProvider + flush() + drainErrors()。
// - models.json：SDK 只读无写 API；保存前用隔离候选目录跑与 pi 启动同一 load 口径
//   （ModelRuntime.create + getError）校验，通过后 tmp + rename 原子写。
//
// 每请求新建 ModelRuntime/SettingsManager（缓存会钉住旧文件内容）；写路由经模块级单锁
// 串行化（SDK 的 settings 写队列是实例级的，跨实例并发写会竞态）。

/** pi 共享 agent 目录（与 RPC/终端形态同口径；测试隔离 seam 优先）。 */
export const resolvePiAgentDir = (): string =>
  process.env.AGENTS_REMOTE_PI_AGENT_DIR ??
  process.env.PI_CODING_AGENT_DIR ??
  join(homedir(), ".pi", "agent");

/** models.json 上限：防止编辑接口打成内存/磁盘放大（256KB 远超正常配置）。 */
const MAX_MODELS_JSON_BYTES = 256 * 1024;

const createAgentRuntime = (agentDir: string): Promise<ModelRuntime> =>
  ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });

// 纯函数：从 SDK Provider.auth 静态字段推导认证形态（与 pi-providers 旧口径一致）。
function deriveAuthType(p: {
  auth?: { apiKey?: { login?: unknown }; oauth?: unknown };
}): PiProviderAuthType {
  if (p.auth?.oauth) return p.auth?.apiKey?.login ? "both" : "oauth";
  return p.auth?.apiKey?.login ? "api_key" : "unknown";
}

const isEnoent = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";

/** 读 models.json 原文；不存在 = null。其他读错误上抛。 */
const readModelsJsonText = async (modelsPath: string): Promise<string | null> => {
  try {
    return await readFile(modelsPath, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
};

/**
 * 候选内容隔离校验：写临时目录 → 与 pi 启动同一 load 口径（ModelRuntime.create +
 * getError）。真实目录校验会混入 auth/composition 错，信号不干净。
 */
const validateModelsJsonContent = async (
  content: string,
): Promise<{ valid: boolean; error?: string }> => {
  const dir = await mkdtemp(join(tmpdir(), "pi-agent-config-"));
  try {
    const modelsPath = join(dir, "models.json");
    await writeFile(modelsPath, content, "utf8");
    const runtime = await ModelRuntime.create({
      authPath: join(dir, "auth.json"),
      modelsPath,
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    const error = runtime.getError();
    return error ? { valid: false, error } : { valid: true };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** 同目录 tmp + rename，避免读写方看到半截文件。 */
const writeTextAtomic = async (targetPath: string, content: string, mode: number) => {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(targetPath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmpPath, content, { encoding: "utf8", mode });
    await chmod(tmpPath, mode);
    await rename(tmpPath, targetPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
};

const readModelsJsonState = async (
  agentDir: string,
): Promise<{ content: string; valid: boolean; error?: string }> => {
  const content = await readModelsJsonText(join(agentDir, "models.json"));
  if (content === null) return { content: "", valid: true };
  const validity = await validateModelsJsonContent(content);
  return { content, valid: validity.valid, ...(validity.error ? { error: validity.error } : {}) };
};

const buildStatus = async (agentDir: string): Promise<PiAgentStatusResponse> => {
  const runtime = await createAgentRuntime(agentDir);
  const credentials: PiAgentCredentialInfo[] = (await runtime.listCredentials({})).map((c) => ({
    providerId: c.providerId,
    type: c.type,
  }));
  const providers: PiProviderInfo[] = runtime
    .getProviders()
    .map((p) => ({ id: p.id, name: p.name, authType: deriveAuthType(p) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const models: Record<string, PiAgentModelInfo[]> = {};
  for (const provider of providers) {
    models[provider.id] = runtime
      .getModels(provider.id)
      .map((m) => ({ id: m.id, name: m.name || m.id }));
  }
  const settings = SettingsManager.create(agentDir, agentDir);
  const defaultProvider = settings.getDefaultProvider();
  const defaultModel = settings.getDefaultModel();
  const modelsJson = await readModelsJsonState(agentDir);
  return {
    agentDir,
    credentials,
    providers,
    models,
    ...(defaultProvider ? { defaultProvider } : {}),
    ...(defaultModel ? { defaultModel } : {}),
    modelsJsonValid: modelsJson.valid,
    ...(modelsJson.error ? { modelsJsonError: modelsJson.error } : {}),
  };
};

/**
 * content-length 预检（security-reviewer P3）：body 全量进内存前先挡超限 — 超限直接判
 * 413。返回 null = 合法大小可读；返回 Response = 已构成拒绝响应（调用方直接 return）。
 * 无 content-length（chunked）时放行，靠解析后字节数兜底。
 */
const bodyTooLarge = (request: Request, maxBytes: number): Response | null => {
  const len = Number(request.headers.get("content-length"));
  if (Number.isFinite(len) && len > maxBytes) {
    return jsonError("PI_AGENT_MODELS_TOO_LARGE", "Request body too large", 413);
  }
  return null;
};

const readJsonBody = async <T>(request: Request): Promise<T | undefined> => {
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    return parsed as T;
  } catch {
    return undefined;
  }
};

// 写路由串行化：每次请求新建 SDK 实例，实例级写队列不跨实例互斥（pi-packages 同式）。
let operationTail: Promise<unknown> = Promise.resolve();
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = operationTail.then(operation, operation);
  operationTail = run.catch(() => undefined);
  return run;
};

/**
 * `/api/pi/config*`：项目级 pi 运行时配置（读状态 / 写 API key 凭证 / 登出 /
 * 默认模型 / models.json 原文编辑）。返回 undefined = 非本路由。
 */
export const handlePiAgentConfigRoutes = async (
  request: Request,
  url: URL,
): Promise<Response | undefined> => {
  const path = url.pathname;
  if (!path.startsWith("/api/pi/config")) return undefined;

  if (path === "/api/pi/config" && request.method === "GET") {
    try {
      return Response.json(await buildStatus(resolvePiAgentDir()));
    } catch (error) {
      console.error("[pi-agent-config] read status failed", error);
      return jsonError("PI_AGENT_READ_FAILED", "Failed to read pi configuration", 500);
    }
  }

  if (path === "/api/pi/config/credentials" && request.method === "POST") {
    const tooLarge = bodyTooLarge(request, MAX_MODELS_JSON_BYTES);
    if (tooLarge) return tooLarge;
    const body = await readJsonBody<CreatePiAgentCredentialRequest>(request);
    if (!body) return jsonError("PI_AGENT_INVALID", "Invalid JSON body", 400);
    const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!providerId || !apiKey) {
      return jsonError("PI_AGENT_INVALID", "providerId and apiKey are required", 400);
    }
    return serialize(async () => {
      const agentDir = resolvePiAgentDir();
      try {
        const runtime = await createAgentRuntime(agentDir);
        const provider = runtime.getProviders().find((p) => p.id === providerId);
        if (!provider) {
          return jsonError("PI_AGENT_INVALID", "Unknown provider", 400);
        }
        const authType = deriveAuthType(provider);
        if (authType !== "api_key" && authType !== "both") {
          return jsonError("PI_AGENT_INVALID", "Provider does not accept API key login", 400);
        }
        await mkdir(agentDir, { recursive: true });
        await runtime.login(providerId, "api_key", {
          signal: request.signal,
          prompt: async () => apiKey,
          notify: () => {},
        });
        return Response.json(await buildStatus(agentDir), { status: 201 });
      } catch (error) {
        // 原始错误只进服务端日志（先抹 apiKey 防 SDK 回显进 stderr），对外稳定文案。
        const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        console.error(
          `[pi-agent-config] login failed: ${providerId}`,
          raw.replaceAll(apiKey, "***").slice(0, 500),
        );
        return jsonError("PI_AGENT_LOGIN_FAILED", "Login failed", 500);
      }
    });
  }

  if (path === "/api/pi/config/credentials" && request.method === "DELETE") {
    const providerId = url.searchParams.get("provider")?.trim() ?? "";
    if (!providerId) return jsonError("PI_AGENT_INVALID", "provider is required", 400);
    return serialize(async () => {
      const agentDir = resolvePiAgentDir();
      try {
        const runtime = await createAgentRuntime(agentDir);
        const credentials = await runtime.listCredentials({ signal: request.signal });
        if (!credentials.some((c) => c.providerId === providerId)) {
          return jsonError("PI_AGENT_CREDENTIAL_NOT_FOUND", "Credential not found", 404);
        }
        await runtime.logout(providerId, { signal: request.signal });
        const response: DeletePiAgentCredentialResponse = { providerId, loggedOut: true };
        return Response.json(response);
      } catch (error) {
        console.error(`[pi-agent-config] logout failed: ${providerId}`, error);
        return jsonError("PI_AGENT_LOGOUT_FAILED", "Logout failed", 500);
      }
    });
  }

  if (path === "/api/pi/config/default-model" && request.method === "PUT") {
    const tooLarge = bodyTooLarge(request, MAX_MODELS_JSON_BYTES);
    if (tooLarge) return tooLarge;
    const body = await readJsonBody<PutPiAgentDefaultModelRequest>(request);
    if (!body) return jsonError("PI_AGENT_INVALID", "Invalid JSON body", 400);
    const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
    const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
    if (!providerId || !modelId) {
      return jsonError("PI_AGENT_INVALID", "providerId and modelId are required", 400);
    }
    return serialize(async () => {
      const agentDir = resolvePiAgentDir();
      try {
        const runtime = await createAgentRuntime(agentDir);
        const knownProvider = runtime.getProviders().some((p) => p.id === providerId);
        const knownModel = runtime.getModels(providerId).some((m) => m.id === modelId);
        if (!knownProvider || !knownModel) {
          return jsonError("PI_AGENT_INVALID", "Provider/model is not available", 400);
        }
        await mkdir(agentDir, { recursive: true });
        const settings = SettingsManager.create(agentDir, agentDir);
        settings.setDefaultModelAndProvider(providerId, modelId);
        await settings.flush();
        const errors = settings.drainErrors();
        if (errors.length > 0) {
          throw new Error(errors.map((e) => e.error.message).join("; "));
        }
        return Response.json(await buildStatus(agentDir));
      } catch (error) {
        console.error("[pi-agent-config] write default model failed", error);
        return jsonError("PI_AGENT_DEFAULT_MODEL_FAILED", "Failed to save default model", 500);
      }
    });
  }

  if (path === "/api/pi/config/models-json" && request.method === "GET") {
    try {
      const state = await readModelsJsonState(resolvePiAgentDir());
      const response: GetPiAgentModelsJsonResponse = {
        content: state.content,
        valid: state.valid,
        ...(state.error ? { error: state.error } : {}),
      };
      return Response.json(response);
    } catch (error) {
      console.error("[pi-agent-config] read models.json failed", error);
      return jsonError("PI_AGENT_READ_FAILED", "Failed to read models.json", 500);
    }
  }

  if (path === "/api/pi/config/models-json" && request.method === "PUT") {
    const tooLarge = bodyTooLarge(request, MAX_MODELS_JSON_BYTES);
    if (tooLarge) return tooLarge;
    const body = await readJsonBody<PutPiAgentModelsJsonRequest>(request);
    if (!body || typeof body.content !== "string") {
      return jsonError("PI_AGENT_INVALID", "content is required", 400);
    }
    const content = body.content;
    if (Buffer.byteLength(content, "utf8") > MAX_MODELS_JSON_BYTES) {
      return jsonError("PI_AGENT_MODELS_TOO_LARGE", "models.json exceeds 256 KB", 413);
    }
    return serialize(async () => {
      const agentDir = resolvePiAgentDir();
      try {
        const validity = await validateModelsJsonContent(content);
        if (!validity.valid) {
          return jsonError("PI_AGENT_MODELS_INVALID", validity.error ?? "Invalid models.json", 400);
        }
        // 0600：SDK schema 允许 providers[].apiKey 内嵌明文（校验走同一 load 口径），
        // 0644 会让同机其他本地账号读走 key（security-reviewer P1）；与 auth.json 同级收紧。
        await writeTextAtomic(join(agentDir, "models.json"), content, 0o600);
        return Response.json(await buildStatus(agentDir));
      } catch (error) {
        console.error("[pi-agent-config] write models.json failed", error);
        return jsonError("PI_AGENT_WRITE_FAILED", "Failed to write models.json", 500);
      }
    });
  }

  return undefined;
};
