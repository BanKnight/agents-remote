import { describe, expect, test } from "bun:test";
import {
  addModel,
  addProvider,
  parseModelsJson,
  patchModel,
  patchProvider,
  removeModel,
  removeProvider,
  validateProviderId,
} from "./models-json";

/** 带注释与尾逗号的 fixture：结构化编辑必须原样保留注释/未知字段。 */
const FIXTURE = `{
  // probe comment
  "providers": {
    "mock": {
      "name": "Mock",
      "baseUrl": "http://127.0.0.1:9/v1",
      "apiKey": "sk-mock",
      "api": "openai-completions",
      "compat": { "streaming": "sse" },
      "models": [
        { "id": "mock-model", "name": "Mock Model", "reasoning": false, "input": ["text"], "contextWindow": 32000, "maxTokens": 1024, "cost": { "input": 1 } },
      ],
    },
  },
  "unknownTopKey": 42,
}
`;

const parsedFixture = () => {
  const result = parseModelsJson(FIXTURE);
  if (!result.ok) throw new Error(`fixture parse failed: ${result.error}`);
  return result;
};

const readBack = (text: string) => {
  const result = parseModelsJson(text);
  if (!result.ok) throw new Error(`read-back parse failed: ${result.error}`);
  return result.providers;
};

describe("parseModelsJson", () => {
  test("注释 + 尾逗号 + 未知顶层键：摘要字段正确", () => {
    const providers = parsedFixture().providers;
    expect(providers).toHaveLength(1);
    expect(providers[0]!.id).toBe("mock");
    expect(providers[0]!.name).toBe("Mock");
    expect(providers[0]!.baseUrl).toBe("http://127.0.0.1:9/v1");
    expect(providers[0]!.api).toBe("openai-completions");
    expect(providers[0]!.hasApiKey).toBe(true);
    // 冷门字段存在性（code P1-2）：compat / models / apiKey 任一在场 → true。
    expect(providers[0]!.hasOtherViableField).toBe(true);
    expect(providers[0]!.models).toEqual([
      {
        id: "mock-model",
        name: "Mock Model",
        contextWindow: 32000,
        maxTokens: 1024,
        reasoning: false,
        hasImageInput: false,
      },
    ]);
  });

  test("空串 = 空配置（文件不存在语义）", () => {
    expect(parseModelsJson("")).toEqual({ ok: true, providers: [] });
    expect(parseModelsJson("  \n ")).toEqual({ ok: true, providers: [] });
  });

  test("hasOtherViableField 排除 baseUrl：仅 baseUrl 在场的条目为 false", () => {
    const baseOnly = parseModelsJson(
      '{ "providers": { "x": { "baseUrl": "https://e.com", "api": "openai-completions" } } }',
    );
    if (!baseOnly.ok) throw new Error(baseOnly.error);
    expect(baseOnly.providers[0]!.hasOtherViableField).toBe(false);

    const withHeaders = parseModelsJson('{ "providers": { "x": { "headers": { "X-K": "v" } } } }');
    if (!withHeaders.ok) throw new Error(withHeaders.error);
    expect(withHeaders.providers[0]!.hasOtherViableField).toBe(true);
  });

  test("坏 JSON → ok:false 带错误串；providers 非对象 → ok:false", () => {
    const bad = parseModelsJson("{ not json");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.length).toBeGreaterThan(0);

    const notObject = parseModelsJson('{ "providers": [1] }');
    expect(notObject.ok).toBe(false);
  });
});

describe("addProvider", () => {
  test("新增 provider：注释与未知顶层键保留，只写非空字段", () => {
    const next = addProvider(FIXTURE, "probe-custom", {
      name: "Probe",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-probe",
      api: "openai-completions",
    });
    expect(next.includes("// probe comment")).toBe(true);
    expect(next.includes('"unknownTopKey": 42')).toBe(true);

    const providers = readBack(next);
    const added = providers.find((p) => p.id === "probe-custom");
    expect(added).toBeDefined();
    expect(added!.name).toBe("Probe");
    expect(added!.api).toBe("openai-completions");
    expect(added!.hasApiKey).toBe(true);
    expect(providers.some((p) => p.id === "mock")).toBe(true);
  });

  test("空白字段不写入；空串文本也能新建（文件不存在场景）", () => {
    const next = addProvider("", "blank", { api: "anthropic-messages" });
    const providers = readBack(next);
    expect(providers).toHaveLength(1);
    expect(providers[0]!.api).toBe("anthropic-messages");
    expect(providers[0]!.name).toBeUndefined();
    expect(providers[0]!.hasApiKey).toBe(false);
    expect(next.includes("apiKey")).toBe(false);
  });

  test("重复 id 抛错", () => {
    expect(() => addProvider(FIXTURE, "mock", { api: "openai-completions" })).toThrow(
      /already exists/,
    );
  });
});

describe("patchProvider", () => {
  test("只改指定键，compat 与注释不动", () => {
    const next = patchProvider(FIXTURE, "mock", { name: "Renamed", baseUrl: undefined });
    expect(next.includes("// probe comment")).toBe(true);
    expect(next.includes('"compat"')).toBe(true);
    expect(next.includes('"streaming": "sse"')).toBe(true);

    const providers = readBack(next);
    expect(providers[0]!.name).toBe("Renamed");
    expect(providers[0]!.baseUrl).toBeUndefined();
    // 未触及字段仍在
    expect(providers[0]!.api).toBe("openai-completions");
    expect(providers[0]!.hasApiKey).toBe(true);
  });

  test("provider 不存在抛错", () => {
    expect(() => patchProvider(FIXTURE, "nope", { name: "x" })).toThrow(/not found/);
  });
});

describe("removeProvider", () => {
  test("删除整块 provider，注释与未知顶层键保留", () => {
    const next = removeProvider(FIXTURE, "mock");
    expect(next.includes("// probe comment")).toBe(true);
    expect(next.includes('"unknownTopKey": 42')).toBe(true);
    expect(readBack(next)).toHaveLength(0);
  });

  test("尾逗号 + 注释：删唯一 provider 仍可解析且注释保留（code P2-9）", () => {
    const text =
      '{\n  // keep me\n  "providers": {\n    "solo": { "api": "openai-completions" },\n  },\n}\n';
    const next = removeProvider(text, "solo");
    expect(next.includes("// keep me")).toBe(true);
    expect(readBack(next)).toHaveLength(0);
  });

  // security P2-1 回归：修复孤儿逗号只能删报错点，别处字符串里同形内容不得被改写。
  test("孤儿逗号修复不误伤其他字符串/注释中的同形内容", () => {
    const text =
      '{\n  "providers": {\n    "solo": { "api": "openai-completions" },\n  },\n  "meta": "a[ , }b",\n  // note: { , ]\n}\n';
    const next = removeProvider(text, "solo");
    expect(next.includes('"meta": "a[ , }b"')).toBe(true);
    expect(next.includes("// note: { , ]")).toBe(true);
    expect(readBack(next)).toHaveLength(0);
  });
});

describe("addModel / patchModel / removeModel", () => {
  test("无 models 键的 provider 自动建数组追加", () => {
    const withBlank = addProvider("", "bare", { api: "openai-completions" });
    const next = addModel(withBlank, "bare", {
      id: "m1",
      name: "M1",
      contextWindow: 128000,
      maxTokens: 4096,
      reasoning: true,
      input: ["text", "image"],
    });
    const providers = readBack(next);
    expect(providers[0]!.models).toEqual([
      {
        id: "m1",
        name: "M1",
        contextWindow: 128000,
        maxTokens: 4096,
        reasoning: true,
        hasImageInput: true,
      },
    ]);
  });

  test("patchModel 按 id 定位（非 index）：改值 + 删键，cost 保留", () => {
    const next = patchModel(FIXTURE, "mock", "mock-model", {
      maxTokens: 2048,
      reasoning: undefined,
      contextWindow: 64000,
    });
    expect(next.includes('"cost"')).toBe(true);
    expect(next.includes('"input": 1')).toBe(true);

    const providers = readBack(next);
    expect(providers[0]!.models[0]).toEqual({
      id: "mock-model",
      name: "Mock Model",
      contextWindow: 64000,
      maxTokens: 2048,
      reasoning: false,
      hasImageInput: false,
    });
  });

  test("patchModel / removeModel 找不到 id 抛错；同 id 新增抛错", () => {
    expect(() => patchModel(FIXTURE, "mock", "nope", { maxTokens: 1 })).toThrow(/not found/);
    expect(() => removeModel(FIXTURE, "mock", "nope")).toThrow(/not found/);
    expect(() => addModel(FIXTURE, "mock", { id: "mock-model" })).toThrow(/already exists/);
  });

  test("removeModel 删除指定模型并保留同 provider 其余内容", () => {
    const withSecond = addModel(FIXTURE, "mock", { id: "second", maxTokens: 512 });
    const next = removeModel(withSecond, "mock", "mock-model");
    expect(next.includes("// probe comment")).toBe(true);

    const providers = readBack(next);
    expect(providers[0]!.models.map((m) => m.id)).toEqual(["second"]);
    expect(providers[0]!.api).toBe("openai-completions");
  });
});

describe("validateProviderId", () => {
  test("合法 id 通过；空 / 非法字符拒绝", () => {
    expect(validateProviderId("openai")).toBeNull();
    expect(validateProviderId("my-provider_1.2")).toBeNull();
    expect(validateProviderId("")).toBe("empty");
    expect(validateProviderId("  ")).toBe("empty");
    expect(validateProviderId("-bad")).toBe("invalid");
    expect(validateProviderId("has space")).toBe("invalid");
    expect(validateProviderId("a/b")).toBe("invalid");
  });
});
