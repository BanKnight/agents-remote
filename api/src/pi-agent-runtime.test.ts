import { afterEach, expect, test } from "bun:test";
import { buildUiResponsePayload, piSpawnEnv, routeExtensionUiFrame } from "./pi-agent-runtime";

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

// ── 扩展 UI 帧投影（M3）：白名单、未知 method 忽略、应答载荷组装 ──

test("routeExtensionUiFrame: notify → pi_notify 帧（notifyType 可选）", () => {
  expect(routeExtensionUiFrame({ id: "u1", method: "notify", message: "hi" })).toEqual({
    kind: "frame",
    frame: { type: "pi_notify", message: "hi" },
  });
  expect(
    routeExtensionUiFrame({ id: "u1", method: "notify", message: "hi", notifyType: "warning" }),
  ).toEqual({ kind: "frame", frame: { type: "pi_notify", message: "hi", notifyType: "warning" } });
});

test("routeExtensionUiFrame: setStatus 缺 statusText 不输出该字段", () => {
  expect(routeExtensionUiFrame({ id: "u2", method: "setStatus", statusKey: "k" })).toEqual({
    kind: "frame",
    frame: { type: "pi_status", statusKey: "k" },
  });
  expect(
    routeExtensionUiFrame({ id: "u2", method: "setStatus", statusKey: "k", statusText: "运行中" }),
  ).toEqual({ kind: "frame", frame: { type: "pi_status", statusKey: "k", statusText: "运行中" } });
});

test("routeExtensionUiFrame: setTitle 空串忽略、非空走 title 支路", () => {
  expect(routeExtensionUiFrame({ id: "u3", method: "setTitle", title: "" })).toEqual({
    kind: "ignore",
  });
  expect(routeExtensionUiFrame({ id: "u3", method: "setTitle", title: "新标题" })).toEqual({
    kind: "title",
    title: "新标题",
  });
});

test("routeExtensionUiFrame: set_editor_text → pi_editor_text", () => {
  expect(routeExtensionUiFrame({ id: "u4", method: "set_editor_text", text: "prompt" })).toEqual({
    kind: "frame",
    frame: { type: "pi_editor_text", text: "prompt" },
  });
});

test("routeExtensionUiFrame: select 阻塞请求，options 一律转字符串；缺省为空数组", () => {
  expect(
    routeExtensionUiFrame({ id: "u5", method: "select", title: "允许？", options: [1, "deny"] }),
  ).toEqual({
    kind: "blocking",
    request: {
      type: "pi_ui_request",
      id: "u5",
      method: "select",
      title: "允许？",
      options: ["1", "deny"],
    },
  });
  expect(routeExtensionUiFrame({ id: "u5", method: "select", title: "t" })).toEqual({
    kind: "blocking",
    request: { type: "pi_ui_request", id: "u5", method: "select", title: "t", options: [] },
  });
});

test("routeExtensionUiFrame: confirm / input / editor 保留各自可选字段", () => {
  expect(routeExtensionUiFrame({ id: "c", method: "confirm", title: "t", message: "m" })).toEqual({
    kind: "blocking",
    request: { type: "pi_ui_request", id: "c", method: "confirm", title: "t", message: "m" },
  });
  expect(routeExtensionUiFrame({ id: "i", method: "input", title: "t", placeholder: "p" })).toEqual(
    {
      kind: "blocking",
      request: { type: "pi_ui_request", id: "i", method: "input", title: "t", placeholder: "p" },
    },
  );
  expect(routeExtensionUiFrame({ id: "e", method: "editor", title: "t", prefill: "f" })).toEqual({
    kind: "blocking",
    request: { type: "pi_ui_request", id: "e", method: "editor", title: "t", prefill: "f" },
  });
});

test("routeExtensionUiFrame: 未知 method / setWidget / 缺 id 一律忽略", () => {
  expect(routeExtensionUiFrame({ id: "x", method: "setWidget", widget: {} })).toEqual({
    kind: "ignore",
  });
  expect(routeExtensionUiFrame({ id: "x", method: "unknown_thing" })).toEqual({ kind: "ignore" });
  expect(routeExtensionUiFrame({ method: "select", title: "t" })).toEqual({ kind: "ignore" });
});

test("buildUiResponsePayload: cancelled 优先于 confirmed / value", () => {
  expect(buildUiResponsePayload("u1", { cancelled: true, confirmed: true, value: "x" })).toEqual({
    type: "extension_ui_response",
    id: "u1",
    cancelled: true,
  });
});

test("buildUiResponsePayload: confirmed=false 仍输出（与「未提供」区分）", () => {
  expect(buildUiResponsePayload("u2", { confirmed: false })).toEqual({
    type: "extension_ui_response",
    id: "u2",
    confirmed: false,
  });
});

test("buildUiResponsePayload: value 缺省为空串", () => {
  expect(buildUiResponsePayload("u3", { value: "yes" })).toEqual({
    type: "extension_ui_response",
    id: "u3",
    value: "yes",
  });
  expect(buildUiResponsePayload("u4", {})).toEqual({
    type: "extension_ui_response",
    id: "u4",
    value: "",
  });
});
