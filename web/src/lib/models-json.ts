/**
 * models.json（pi 自定义 provider/model 目录）结构化编辑的纯函数层。
 *
 * 服务端仍走「全量原文 + ModelConfig 同口径校验」（`/api/pi/config/models-json`），
 * 本模块只负责在前端把 JSONC 文本按路径做小步修改：
 * - 读：`jsonc-parser.parse`（允许注释与尾逗号）→ 派生 Provider/Model 摘要；
 * - 写：`modify` + `applyEdits` —— 只动指定路径，**保留注释、原格式以及表单未覆盖的
 *   未知字段（compat/cost/headers 等）**，这是结构化编辑不破坏手写配置的前提；
 * - patch 值用 `undefined` 表示删键（表单清空字段时用）。
 *
 * 本模块不做任何渲染决策：解析失败只回错误串，UI 决定降级到「编辑 JSON 原文」。
 */

import { applyEdits, modify, parse } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";

/** SDK 已知 api 协议取值（ModelDefinition.api）；不在表内时允许手填补充。 */
export const PROVIDER_API_CHOICES = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
  "google-vertex",
  "mistral",
  "openrouter",
] as const;

export type ModelSummary = {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  /** 仅当原文 `reasoning === true` 为真；表单关闭时删键而非写 false。 */
  reasoning: boolean;
  /** `input` 数组含 `"image"`。 */
  hasImageInput: boolean;
};

export type ProviderSummary = {
  id: string;
  name?: string;
  baseUrl?: string;
  api?: string;
  /** providers[id].apiKey 是否非空（只判存在性，不回显明文）。 */
  hasApiKey: boolean;
  /**
   * 除 baseUrl 外，provider 是否已有 SDK「applyModelsJson」认可的可用字段
   * （headers / compat / modelOverrides / models / apiKey / oauth / authHeader
   * 任一已定义）。baseUrl 本身在表单可清，故排除；UI 组合预检据此判断
   * 既有 provider 是否「靠原文字段存活」，避免对这类条目假拦截（code P1-2）。
   */
  hasOtherViableField: boolean;
  models: ModelSummary[];
};

export type ParseModelsJsonResult =
  | { ok: true; providers: ProviderSummary[] }
  | { ok: false; error: string };

export type NewProviderFields = {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: string;
};

export type NewModelFields = {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: string[];
};

/** patch 值：`undefined` = 删除该键（数组用于 model.input）。 */
export type PatchValue = string | number | boolean | string[] | undefined;

const FORMATTING_OPTIONS = { formattingOptions: { insertSpaces: true, tabSize: 2 } } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asNonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const asPositiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

/** SDK applyModelsJson 认可的「条目可用」字段键，不含 baseUrl（存在性判定，空数组也算在场）。 */
const OTHER_VIABLE_PROVIDER_FIELDS = [
  "headers",
  "compat",
  "modelOverrides",
  "models",
  "apiKey",
  "oauth",
  "authHeader",
] as const;

const hasOtherViableField = (raw: Record<string, unknown>): boolean =>
  OTHER_VIABLE_PROVIDER_FIELDS.some((key) => raw[key] !== undefined);

const parseErrorText = (errors: readonly ParseError[]): string => {
  const first = errors[0];
  if (!first) return "Invalid JSONC";
  return `JSONC parse error at offset ${first.offset} (code ${first.error})`;
};

/**
 * 解析 models.json 为摘要列表（供列表页 / 表单初值）。
 * - 空串 = 无文件 = 空配置（ok，providers []）；
 * - 解析错误 / 根结构不对 → `ok:false`，UI 降级原文编辑；
 * - 单条脏 model（id 非字符串）防御性跳过，存储合法性由服务端校验兜底。
 */
export function parseModelsJson(text: string): ParseModelsJsonResult {
  if (text.trim() === "") return { ok: true, providers: [] };

  const errors: ParseError[] = [];
  const root: unknown = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) return { ok: false, error: parseErrorText(errors) };
  if (!isRecord(root)) return { ok: false, error: "models.json root must be an object" };

  const providersRaw = root.providers;
  if (providersRaw === undefined) return { ok: true, providers: [] };
  if (!isRecord(providersRaw))
    return { ok: false, error: "models.json providers must be an object" };

  const providers: ProviderSummary[] = [];
  for (const [id, raw] of Object.entries(providersRaw)) {
    if (!isRecord(raw)) continue;
    const models: ModelSummary[] = [];
    const modelsRaw = raw.models;
    if (Array.isArray(modelsRaw)) {
      for (const m of modelsRaw) {
        if (!isRecord(m)) continue;
        const modelId = asNonEmptyString(m.id);
        if (!modelId) continue;
        const input = Array.isArray(m.input) ? m.input : [];
        models.push({
          id: modelId,
          name: asNonEmptyString(m.name),
          contextWindow: asPositiveInt(m.contextWindow),
          maxTokens: asPositiveInt(m.maxTokens),
          reasoning: m.reasoning === true,
          hasImageInput: input.includes("image"),
        });
      }
    }
    providers.push({
      id,
      name: asNonEmptyString(raw.name),
      baseUrl: asNonEmptyString(raw.baseUrl),
      api: asNonEmptyString(raw.api),
      hasApiKey: asNonEmptyString(raw.apiKey) !== undefined,
      hasOtherViableField: hasOtherViableField(raw),
      models,
    });
  }
  return { ok: true, providers };
}

/**
 * jsonc-parser modify 删「最后一个成员」时在尾逗号原文上会留下孤儿逗号
 * （如 `"providers": { , }`），产物不可再解析。
 *
 * 修复只删「解析器报错点」的那一个逗号（循环至多 8 次）：解析器不会把
 * 字符串/注释内部的字符报为错误，故不会误伤用户字符串里的同形内容；
 * 最终必须整体可解析才采用，否则原样返回（保存走错误行，不静默写坏）。
 */
const repairOrphanComma = (text: string): string => {
  let current = text;
  for (let attempt = 0; attempt < 8; attempt++) {
    const errs: ParseError[] = [];
    parse(current, errs, { allowTrailingComma: true });
    if (errs.length === 0) return current;
    const first = errs[0]!;
    if (current[first.offset] !== ",") return text;
    current = current.slice(0, first.offset) + current.slice(first.offset + 1);
  }
  return text;
};

/** modify + applyEdits 的单步原语：只改一条路径，其余文本原样。 */
const applyModify = (text: string, path: readonly (string | number)[], value: unknown): string => {
  const edits = modify(text, [...path], value, FORMATTING_OPTIONS);
  return repairOrphanComma(applyEdits(text, edits));
};

/** 空文本（文件不存在）→ 先物化最小根结构，后续 modify 才有宿主。 */
const ensureRoot = (text: string): string =>
  text.trim() === "" ? '{\n  "providers": {}\n}\n' : text;

const requireParsedProviders = (text: string): Record<string, Record<string, unknown>> => {
  const parsed = parseModelsJson(text);
  if (!parsed.ok) throw new Error(`Cannot edit invalid models.json: ${parsed.error}`);

  const root = (parse(ensureRoot(text), [], { allowTrailingComma: true }) ?? {}) as Record<
    string,
    unknown
  >;
  const providers = isRecord(root.providers) ? root.providers : {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [id, raw] of Object.entries(providers)) {
    if (isRecord(raw)) out[id] = raw;
  }
  return out;
};

const requireProviderPath = (
  text: string,
  providerId: string,
): { text: string; basePath: (string | number)[] } => {
  const ensured = ensureRoot(text);
  const providers = requireParsedProviders(ensured);
  if (!providers[providerId]) throw new Error(`Provider not found: ${providerId}`);
  return { text: ensured, basePath: ["providers", providerId] };
};

const applyPatch = (
  text: string,
  basePath: readonly (string | number)[],
  patch: Record<string, PatchValue>,
): string => {
  let next = text;
  for (const [key, value] of Object.entries(patch)) {
    next = applyModify(next, [...basePath, key], value);
  }
  return next;
};

/** 按 id 在 providers[].models 数组中定位下标（外部手改后 index 不可信，故不用 index 定位）。 */
const resolveModelIndex = (text: string, providerId: string, modelId: string): number => {
  const providers = requireParsedProviders(ensureRoot(text));
  const provider = providers[providerId];
  if (!provider) throw new Error(`Provider not found: ${providerId}`);
  const models = Array.isArray(provider.models) ? provider.models : [];
  const index = models.findIndex((m) => isRecord(m) && m.id === modelId);
  if (index < 0) throw new Error(`Model not found: ${modelId}`);
  return index;
};

/** provider id 校验：不能为空、须字母数字开头、只允许字母数字与 . _ -。 */
export function validateProviderId(id: string): "empty" | "invalid" | null {
  const trimmed = id.trim();
  if (trimmed === "") return "empty";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) return "invalid";
  return null;
}

/**
 * 新增 provider：只写入非空字段（+ api 若给）；已存在抛错。
 * `api` 可为空（空白模板）——保存前由 UI 要求选定协议。
 */
export function addProvider(text: string, id: string, fields: NewProviderFields): string {
  const trimmedId = id.trim();
  const ensured = ensureRoot(text);
  const providers = requireParsedProviders(ensured);
  if (providers[trimmedId]) throw new Error(`Provider already exists: ${trimmedId}`);

  const record: Record<string, string> = {};
  const name = fields.name?.trim();
  if (name) record.name = name;
  const baseUrl = fields.baseUrl?.trim();
  if (baseUrl) record.baseUrl = baseUrl;
  const api = fields.api?.trim();
  if (api) record.api = api;
  const apiKey = fields.apiKey?.trim();
  if (apiKey) record.apiKey = apiKey;

  return applyModify(ensured, ["providers", trimmedId], record);
}

/** 局部更新 provider 字段（undefined = 删键）；provider 不存在抛错。 */
export function patchProvider(
  text: string,
  providerId: string,
  patch: Record<string, PatchValue>,
): string {
  const { text: ensured, basePath } = requireProviderPath(text, providerId);
  return applyPatch(ensured, basePath, patch);
}

/** 删除整个 provider（含其 models）；不存在抛错。 */
export function removeProvider(text: string, providerId: string): string {
  const { text: ensured, basePath } = requireProviderPath(text, providerId);
  return applyModify(ensured, basePath, undefined);
}

/** 新增 model：追加到 providers[id].models（无键时自动建数组）；同 id 抛错。 */
export function addModel(text: string, providerId: string, fields: NewModelFields): string {
  const { text: ensured, basePath } = requireProviderPath(text, providerId);
  const providers = requireParsedProviders(ensured);
  const provider = providers[providerId]!;
  const models = Array.isArray(provider.models) ? provider.models : [];
  const modelId = fields.id.trim();
  if (models.some((m) => isRecord(m) && m.id === modelId)) {
    throw new Error(`Model already exists: ${modelId}`);
  }

  const record: Record<string, unknown> = { id: modelId };
  const name = fields.name?.trim();
  if (name) record.name = name;
  if (fields.reasoning === true) record.reasoning = true;
  if (fields.input && fields.input.length > 0) record.input = fields.input;
  if (fields.contextWindow !== undefined) record.contextWindow = fields.contextWindow;
  if (fields.maxTokens !== undefined) record.maxTokens = fields.maxTokens;

  return applyModify(ensured, [...basePath, "models", models.length], record);
}

/** 局部更新 model 字段（按 id 定位；undefined = 删键）；找不到抛错。 */
export function patchModel(
  text: string,
  providerId: string,
  modelId: string,
  patch: Record<string, PatchValue>,
): string {
  const ensured = ensureRoot(text);
  const index = resolveModelIndex(ensured, providerId, modelId);
  return applyPatch(ensured, ["providers", providerId, "models", index], patch);
}

/** 删除 model（按 id 定位，数组内 splice 语义）；找不到抛错。 */
export function removeModel(text: string, providerId: string, modelId: string): string {
  const ensured = ensureRoot(text);
  const index = resolveModelIndex(ensured, providerId, modelId);
  return applyModify(ensured, ["providers", providerId, "models", index], undefined);
}
