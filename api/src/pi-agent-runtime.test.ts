import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PI_CODEMODE_TOOL_ARGS,
  buildPiRpcArgs,
  buildPiRpcSpawnArgs,
  PiAgentRuntime,
  type PiApprovalRequestInfo,
  activeEntryChain,
  buildPiTerminalArgs,
  buildUiResponsePayload,
  customMessageFromEntry,
  historyMessagesFromChain,
  isPlanApprovalRequest,
  isKeeperPermissionRequest,
  messageTextOf,
  parseKeeperPermissionSummary,
  parsePlanFilePathFromEntries,
  PI_PLAN_FILE_MAX_BYTES,
  piAgentDir,
  piSpawnEnv,
  piTerminalEnv,
  readPiProjectTrust,
  readPiPlanFile,
  routeExtensionUiFrame,
  writePiProjectTrust,
} from "./pi-agent-runtime";
import { PI_HUB_EXTENSION_PATH } from "./mcp-injector";
import type { TurnCheckpointer } from "./turn-checkpointer";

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

// ── ar-hub MCP 注入（批次3）：命令行扩展 + per-session URL ──

test("mcpSpawnConfig: 未配置 mcpPort → 空注入（会话照常可跑，静默降级）", () => {
  expect(new PiAgentRuntime(undefined).mcpSpawnConfig("proj", "sess-1")).toEqual({ args: [] });
});

test("mcpSpawnConfig: --extension 加载 ar-hub 扩展，env 传带 origin 的 per-session URL", () => {
  const mcp = new PiAgentRuntime(undefined, 43013).mcpSpawnConfig("my proj", "sess-1");
  expect(mcp.args).toEqual(["--extension", PI_HUB_EXTENSION_PATH]);
  expect(mcp.env).toEqual({
    AGENTS_REMOTE_MCP_HUB_URL: "http://127.0.0.1:43013/mcp/my%20proj?origin=sess-1",
  });
});

test("buildPiTerminalArgs: mcp args + codemode 启用参数拼在 command 之后，session 参数仍完整", () => {
  expect(
    buildPiTerminalArgs(
      { piSessionId: "pi-1" },
      ["node", "cli.js"],
      ["--extension", "/x/ar-hub-mcp.mjs"],
    ),
  ).toEqual([
    "node",
    "cli.js",
    "--extension",
    "/x/ar-hub-mcp.mjs",
    "--tools",
    "+codemode",
    "--session-id",
    "pi-1",
  ]);
});

test("PI_CODEMODE_TOOL_ARGS: 只追加 codemode（不替换默认工具选择）", () => {
  expect(PI_CODEMODE_TOOL_ARGS).toEqual(["--tools", "+codemode"]);
});

test("buildPiRpcArgs: mode + mcp args + codemode 启用参数（web 会话实际走的分支）", () => {
  expect(buildPiRpcArgs(["node", "cli.js"], ["--extension", "/x/ar-hub-mcp.mjs"])).toEqual([
    "node",
    "cli.js",
    "--mode",
    "rpc",
    "--extension",
    "/x/ar-hub-mcp.mjs",
    "--tools",
    "+codemode",
  ]);
});

// 批次 8：信任决定已落定时 spawn 不带 `--no-approve`（pi-code 的项目级 hooks/rules/
// skills 才能加载）；无肯定决定时由调用方传 noApprove（强制未信任，避免 pi-code 在
// session_start 发起必然死锁的 confirm）。会话/model/thinking 参数顺序照旧。
test("buildPiRpcSpawnArgs: session/model/thinking 完整且默认不含 --no-approve", () => {
  const args = buildPiRpcSpawnArgs(
    { piSessionId: "pi-1", model: "m", thinkingLevel: "high" },
    ["node", "cli.js"],
    ["--extension", "/x/ar-hub-mcp.mjs"],
  );
  expect(args).toEqual([
    "node",
    "cli.js",
    "--mode",
    "rpc",
    "--extension",
    "/x/ar-hub-mcp.mjs",
    "--tools",
    "+codemode",
    "--session-id",
    "pi-1",
    "--model",
    "m",
    "--thinking",
    "high",
  ]);
  expect(args).not.toContain("--no-approve");
});

test("buildPiRpcSpawnArgs: noApprove → 追加 --no-approve（无信任决定的会话）", () => {
  const args = buildPiRpcSpawnArgs({ piSessionId: "pi-1" }, ["node", "cli.js"], [], {
    noApprove: true,
  });
  expect(args).toContain("--no-approve");
});

// ── 项目信任（批次 8）：trust.json 读写与父目录继承（与 pi ProjectTrustStore 同源）──

test("项目信任：trust.json 读写与父目录继承", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-trust-"));
  try {
    const project = join(dir, "repo", "pkg");
    await mkdir(project, { recursive: true });
    expect(readPiProjectTrust(project, dir)).toBeNull();
    expect(writePiProjectTrust(project, true, dir)).toBe(true);
    expect(readPiProjectTrust(project, dir)).toBe(true);
    // 子目录继承最近祖先决定（pi findNearestTrustEntry 语义）。
    expect(readPiProjectTrust(join(project, "sub"), dir)).toBe(true);
    expect(writePiProjectTrust(project, false, dir)).toBe(true);
    expect(readPiProjectTrust(project, dir)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("piAgentDir: AGENTS_REMOTE_PI_AGENT_DIR 优先于 PI_CODING_AGENT_DIR", () => {
  pin("PI_CODING_AGENT_DIR", "/shared/pi-agent");
  pin("AGENTS_REMOTE_PI_AGENT_DIR", "/tmp/isolated-pi-agent");
  expect(piAgentDir()).toBe("/tmp/isolated-pi-agent");
  setEnv("AGENTS_REMOTE_PI_AGENT_DIR", undefined);
  expect(piAgentDir()).toBe("/shared/pi-agent");
});

test("piTerminalEnv: 合并 mcp env；无 agent 目录且无 extra → undefined（不写空 -e）", () => {
  pin("AGENTS_REMOTE_PI_AGENT_DIR", undefined);
  pin("PI_CODING_AGENT_DIR", undefined);
  expect(piTerminalEnv()).toBeUndefined();
  expect(piTerminalEnv({ AGENTS_REMOTE_MCP_HUB_URL: "http://127.0.0.1:1/mcp/p" })).toEqual({
    AGENTS_REMOTE_MCP_HUB_URL: "http://127.0.0.1:1/mcp/p",
  });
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

test("routeExtensionUiFrame: 展示字段剥离 ANSI 色码，回传值（options）原样保留", () => {
  // pi-keeper 的模式行用 ui.theme.fg() 上色（setStatus），Web 是纯文本渲染面。
  expect(
    routeExtensionUiFrame({
      id: "s1",
      method: "setStatus",
      statusKey: "pi-keeper-mode",
      statusText: "\x1b[32m◆ plan\x1b[0m",
    }),
  ).toEqual({
    kind: "frame",
    frame: { type: "pi_status", statusKey: "pi-keeper-mode", statusText: "◆ plan" },
  });
  expect(
    routeExtensionUiFrame({ id: "s2", method: "notify", message: "\x1b[31mblocked\x1b[0m" }),
  ).toEqual({ kind: "frame", frame: { type: "pi_notify", message: "blocked" } });
  // options 是应答回传值：扩展按字符串原样匹配，不能剥离（否则选中结果对不上）。
  expect(
    routeExtensionUiFrame({
      id: "s3",
      method: "select",
      title: "\x1b[1mAllow?\x1b[0m",
      options: ["\x1b[32mYes\x1b[0m", "No"],
    }),
  ).toEqual({
    kind: "blocking",
    request: {
      type: "pi_ui_request",
      id: "s3",
      method: "select",
      title: "Allow?",
      options: ["\x1b[32mYes\x1b[0m", "No"],
    },
  });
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

// ── 扩展命令无 agent_settled（settleIdlePrompt）：队列不卡死、真 run 不误判 ──

// fake pi RPC 子进程：按 prompt 文本模拟三类命令——
// `/idle-cmd`：扩展命令（无 run，isStreaming 保持 false）；
// `/slow-run`：真实 run（isStreaming=true，300ms 后 agent_settled）；
// 其它：立即完成一轮（20ms 后 agent_settled）。
const FAKE_PI_RPC_SCRIPT = `
import { createInterface } from "node:readline";
let streaming = false;
let statsSeq = 0;
let failClear = false;
const send = (o) => console.log(JSON.stringify(o));
const respond = (msg, data) =>
  send({ type: "response", id: msg.id, command: msg.type, success: true, data });
const finishAfter = (ms) => {
  streaming = true;
  send({ type: "agent_start" });
  setTimeout(() => {
    streaming = false;
    send({ type: "agent_settled" });
  }, ms);
};
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "get_messages") return respond(msg, { messages: [] });
  if (msg.type === "get_state") {
    return respond(msg, { sessionId: "fake-pi-session", isStreaming: streaming });
  }
  if (msg.type === "get_available_models") return respond(msg, { models: [] });
  if (msg.type === "get_commands") return respond(msg, { commands: [] });
  if (msg.type === "get_available_thinking_levels") return respond(msg, { levels: [] });
  // 统计：第 3 次请求故意慢回（乱序守卫测试用），每次 tokens.total = 序号 × 100。
  if (msg.type === "get_session_stats") {
    statsSeq += 1;
    const seq = statsSeq;
    setTimeout(
      () =>
        respond(msg, {
          tokens: { total: seq * 100 },
          contextUsage: { tokens: seq * 100, contextWindow: 200000, percent: 0 },
        }),
      seq === 3 ? 200 : 0,
    );
    return;
  }
  if (msg.type === "clear_queue") {
    if (failClear) {
      send({ type: "response", id: msg.id, command: "clear_queue", success: false, error: "boom" });
      return;
    }
    return respond(msg, { steering: [], followUp: [] });
  }
  if (msg.type === "prompt") {
    if (msg.message === "/ask-permission") {
      // 模拟 keeper 权限弹窗：select 精确 Yes/No + Permission required 标题。
      respond(msg, {});
      send({
        type: "extension_ui_request",
        id: "ui-1",
        method: "select",
        title: "Permission required (default mode)\\n\\n  bash: rm -rf build\\n\\n  outside the project",
        options: ["Yes", "No", "Yes, and allow all edits this session", "More…"],
      });
      return;
    }
    if (msg.message === "/fail-clear") {
      failClear = true;
      return respond(msg, {});
    }
    if (msg.message === "/queue-update") {
      send({ type: "queue_update", steering: ["s1"], followUp: ["f1", "f2"] });
      return respond(msg, {});
    }
    respond(msg, {});
    if (msg.message === "/idle-cmd") {
      streaming = false;
    } else if (msg.message === "/slow-run") {
      finishAfter(300);
    } else {
      finishAfter(20);
    }
    return;
  }
  if (msg.type === "extension_ui_response") {
    // 把应答值作为 notify 帧回传：测试断言 respondUi 送达的精确选项值。
    send({
      type: "extension_ui_request",
      id: "ack-1",
      method: "notify",
      message: String(msg.value ?? msg.confirmed ?? msg.cancelled),
    });
    finishAfter(20);
    return;
  }
  if (msg.id !== undefined) respond(msg, {});
});
`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (predicate: () => boolean, timeoutMs = 1_500) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await sleep(10);
  }
  return false;
};

const startFakePiRuntime = async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-agent-runtime-"));
  const scriptPath = join(dir, "fake-pi.mjs");
  await writeFile(scriptPath, FAKE_PI_RPC_SCRIPT);
  const statuses: string[] = [];
  const runtime = new PiAgentRuntime([process.execPath, scriptPath]);
  runtime.setOnStatusChange((_sessionId, status) => statuses.push(status));
  await runtime.startAgent({
    id: "sess-1",
    projectName: "proj",
    runtimeKey: "rk-1",
    projectPath: dir,
  });
  return { runtime, dir, statuses };
};

test("扩展命令无 agent_settled：isStreaming 复核后落回 done 并 flush 排队消息", async () => {
  const { runtime, dir, statuses } = await startFakePiRuntime();
  try {
    // 第一条是扩展命令（不产生 run），第二条在 working 期间入队
    runtime.write("rk-1", "/idle-cmd");
    runtime.write("rk-1", "queued-msg");
    const settled = await waitFor(
      () => statuses.length >= 4 && statuses[statuses.length - 1] === "done",
    );
    expect(settled).toBe(true);
    expect(statuses).toEqual(["working", "done", "working", "done"]);
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

test("真实 run（isStreaming=true）：复核不提前落回 done，agent_settled 后才 done", async () => {
  const { runtime, dir, statuses } = await startFakePiRuntime();
  try {
    runtime.write("rk-1", "/slow-run");
    await sleep(250); // 越过 120ms 复核窗口
    expect(statuses).toEqual(["working"]);
    const settled = await waitFor(() => statuses.includes("done"));
    expect(settled).toBe(true);
    expect(statuses).toEqual(["working", "done"]);
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

// ── 批次1 标量帧：乱序守卫 / 清队列失败不假成功（code review P1） ──

test("get_session_stats 并发刷新：迟到响应被丢弃（statsReqId 守卫）", async () => {
  const { runtime, dir } = await startFakePiRuntime();
  try {
    const totals: Array<number | undefined> = [];
    const errors: Error[] = [];
    const sub = runtime.stream(
      "rk-1",
      (line) => {
        const frame = JSON.parse(line) as {
          type: string;
          stats?: { tokens?: { total?: number } };
        };
        if (frame.type === "pi_session_stats" && frame.stats)
          totals.push(frame.stats.tokens?.total);
      },
      (err) => errors.push(err),
    );
    await sleep(300); // 订阅触发的刷新（#2）落地
    // #3 = 假脚本里故意慢回 200ms， #4 = 即时返回：并发发出后，慢响应迟到必须被丢弃，
    // 不能把客户端已经收到的 #4 覆盖回旧值。
    await Promise.all([runtime.getSessionStats("rk-1"), runtime.getSessionStats("rk-1")]);
    await sleep(120);
    expect(totals).not.toContain(300);
    expect(totals[totals.length - 1]).toBe(400);
    expect(errors).toEqual([]);
    sub.close();
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

test("clear_queue 失败：pi_error 如实上报，队列快照不被假清空", async () => {
  const { runtime, dir, statuses } = await startFakePiRuntime();
  try {
    runtime.write("rk-1", "/queue-update");
    expect(await waitFor(() => statuses.filter((s) => s === "done").length >= 1)).toBe(true);
    runtime.write("rk-1", "/fail-clear");
    expect(await waitFor(() => statuses.filter((s) => s === "done").length >= 2)).toBe(true);

    const frames: Array<Record<string, unknown>> = [];
    const sub = runtime.stream(
      "rk-1",
      (line) => frames.push(JSON.parse(line) as Record<string, unknown>),
      () => {},
    );
    await sleep(100);
    expect(await runtime.clearQueue("rk-1")).toBeUndefined();
    await sleep(100);
    sub.close();

    const errors = frames.filter((f) => f.type === "pi_error");
    expect(errors).toHaveLength(1);
    expect(String(errors[0]?.message)).toContain("boom");
    // 订阅快照与 clear 失败后的状态都必须保留原队列（广播空队列 = 客户端假成功）。
    const queues = frames.filter((f) => f.type === "pi_queue");
    expect(queues.length).toBeGreaterThan(0);
    for (const queue of queues) {
      const total =
        ((queue.steering as string[]) ?? []).length + ((queue.followUp as string[]) ?? []).length;
      expect(total).toBeGreaterThan(0);
    }
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

// 历史回放源 = get_entries（append-only 全量文件，含 fork/rewind 弃掉的旁支）：
// 只取当前 leaf 沿 parentId 的祖先链；leaf 缺失/不在条目表时全量兜底（宁多放不丢史）。
test("activeEntryChain: 沿 parentId 回溯取祖先链，旁支排除、按文件序", () => {
  const entries = [
    { id: "a", parentId: null, type: "message" },
    { id: "b", parentId: "a", type: "message" },
    { id: "c", parentId: "b", type: "message" },
    // fork 后弃掉的旁支（c 之后又回到 b 分叉出 d）。
    { id: "d", parentId: "b", type: "message" },
    { id: "e", parentId: "d", type: "message" },
  ];
  expect(activeEntryChain(entries, "e").map((entry) => entry.id)).toEqual(["a", "b", "d", "e"]);
  expect(activeEntryChain(entries, "c").map((entry) => entry.id)).toEqual(["a", "b", "c"]);
});

test("activeEntryChain: leaf 缺失 / 不在条目表 → 全量兜底；环安全", () => {
  const entries = [
    { id: "a", parentId: "b", type: "message" },
    { id: "b", parentId: "a", type: "message" },
  ];
  expect(activeEntryChain(entries, undefined)).toBe(entries);
  expect(activeEntryChain(entries, null)).toBe(entries);
  expect(activeEntryChain(entries, "missing")).toBe(entries);
  // 环（双向 parentId）不应死循环——回溯只走一次每个 id。
  expect(activeEntryChain(entries, "a").map((entry) => entry.id)).toEqual(["a", "b"]);
});

test("messageTextOf: 字符串 / text block 数组 / 非数组容错", () => {
  expect(messageTextOf({ role: "user", content: "hi" })).toBe("hi");
  expect(
    messageTextOf({
      role: "user",
      content: [
        { type: "text", text: "line 1" },
        { type: "image", data: "x", mimeType: "image/png" },
        { type: "text", text: "line 2" },
      ],
    }),
  ).toBe("line 1\nline 2");
  expect(messageTextOf({ role: "user", content: 42 })).toBe("");
  expect(messageTextOf(undefined)).toBe("");
});

// custom_message 条目（pi-code 后台命令完成通知等）：回放合成为 role:"custom" 消息帧，
// 与 live sendCustomMessage 帧同形；普通 custom 状态条目（pi-code:todo）不进历史。
test("historyMessagesFromChain: custom_message 合成 custom 消息，custom 状态条目跳过", () => {
  const chain = [
    { id: "a", parentId: null, type: "message", message: { role: "user", content: "hi" } },
    {
      id: "b",
      parentId: "a",
      type: "custom_message",
      customType: "bash-background",
      content: "Background command sh-1 completed (exit code 0)",
      display: true,
      details: { shellId: "sh-1" },
      timestamp: "2026-12-21T01:02:03.000Z",
    },
    {
      id: "c",
      parentId: "b",
      type: "custom",
      customType: "pi-code:todo",
      data: { todos: [], nextId: 1 },
    },
    {
      id: "d",
      parentId: "c",
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
    },
  ];
  const out = historyMessagesFromChain(chain);
  expect(out.map((item) => item.message.role)).toEqual(["user", "custom", "assistant"]);
  expect(out[0]?.entryId).toBe("a");
  expect(out[1]?.message).toEqual({
    role: "custom",
    customType: "bash-background",
    content: "Background command sh-1 completed (exit code 0)",
    display: true,
    details: { shellId: "sh-1" },
    timestamp: Date.parse("2026-12-21T01:02:03.000Z"),
  });
  expect(out[2]?.entryId).toBeUndefined();
});

test("customMessageFromEntry: display 缺省省略、timestamp 非法省略、非 custom_message 返回 undefined", () => {
  expect(
    customMessageFromEntry({
      id: "x",
      type: "custom_message",
      customType: "note",
      content: [{ type: "text", text: "hello" }],
    }),
  ).toEqual({ role: "custom", customType: "note", content: [{ type: "text", text: "hello" }] });
  expect(customMessageFromEntry({ id: "y", type: "message" })).toBeUndefined();
  expect(
    customMessageFromEntry({ id: "z", type: "custom_message", customType: "x", timestamp: "bad" }),
  ).toEqual({ role: "custom", customType: "x", content: [] });
});

// ── checkpoint 锚 / fork 编排（批次4）────────────────────────────────────────
// pi RPC 事件不带 entryId：message_start{user} 到达后 runtime 用 get_entries 回查、
// 按文本挂 entryId → `pi_user_entry` 补充帧 + beginTurn(anchorUuid)；agent_settled →
// endTurn。fork 换新 session 后清 live、按新链重建 history、旧分支不再回放。
const FAKE_PI_CHECKPOINT_SCRIPT = `
import { createInterface } from "node:readline";
let seq = 0;
let sessionId = "fake-session-1";
let entries = [];
const send = (o) => console.log(JSON.stringify(o));
const respond = (msg, data) =>
  send({ type: "response", id: msg.id, command: msg.type, success: true, data });
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "get_entries") {
    return respond(msg, { entries, leafId: entries.at(-1)?.id ?? null });
  }
  if (msg.type === "get_state") return respond(msg, { sessionId, isStreaming: false });
  if (msg.type === "get_available_models") return respond(msg, { models: [] });
  if (msg.type === "get_commands") return respond(msg, { commands: [] });
  if (msg.type === "get_available_thinking_levels") return respond(msg, { levels: [] });
  if (msg.type === "get_session_stats") return respond(msg, { tokens: { total: 0 } });
  if (msg.type === "fork") {
    const at = entries.findIndex((e) => e.id === msg.entryId);
    entries = entries.slice(0, at === -1 ? entries.length : at);
    sessionId = "fake-session-2";
    return respond(msg, {});
  }
  if (msg.type === "prompt") {
    respond(msg, {});
    const id = "u" + ++seq;
    const message = { role: "user", content: msg.message };
    entries.push({ id, parentId: entries.at(-1)?.id ?? null, type: "message", message });
    send({ type: "agent_start" });
    send({ type: "message_start", message });
    // NO_SETTLE 前缀：模拟 abort 后 pi 不派发 agent_settled（interrupt 收口兜底用例）。
    if (String(msg.message).startsWith("NO_SETTLE")) return;
    setTimeout(() => {
      send({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 },
      });
      send({ type: "agent_settled" });
    }, 20);
    return;
  }
  if (msg.id !== undefined) respond(msg, {});
});
`;

const startCheckpointRuntime = async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-fork-"));
  const scriptPath = join(dir, "fake-pi.mjs");
  await writeFile(scriptPath, FAKE_PI_CHECKPOINT_SCRIPT);
  const calls: string[] = [];
  const checkpointer = {
    beginTurn: async (input: { anchorUuid?: string | null }) => {
      calls.push(`begin:${input.anchorUuid ?? "none"}`);
    },
    setAnchor: (_runtimeKey: string, anchorUuid: string) => {
      calls.push(`anchor:${anchorUuid}`);
    },
    endTurn: async (_runtimeKey: string, isError: boolean) => {
      calls.push(`end:${isError ? "error" : "ok"}`);
    },
    resetSession: (runtimeKey: string) => {
      calls.push(`reset:${runtimeKey}`);
    },
  } as unknown as TurnCheckpointer;
  const runtime = new PiAgentRuntime([process.execPath, scriptPath]);
  runtime.setTurnCheckpointer(checkpointer);
  const statuses: string[] = [];
  runtime.setOnStatusChange((_sessionId, status) => statuses.push(status));
  const piSessionIds: string[] = [];
  runtime.setOnPiSessionId((_sessionId, piSessionId) => piSessionIds.push(piSessionId));
  await runtime.startAgent({
    id: "sess-1",
    projectName: "proj",
    runtimeKey: "rk-1",
    projectPath: dir,
  });
  const frames: Array<Record<string, unknown>> = [];
  const sub = runtime.stream(
    "rk-1",
    (line) => frames.push(JSON.parse(line) as Record<string, unknown>),
    () => {},
  );
  return { runtime, dir, calls, statuses, piSessionIds, frames, sub };
};

test("checkpoint：user message_start 回查 entryId → pi_user_entry 帧 + beginTurn(锚)；settled → endTurn", async () => {
  const { runtime, dir, calls, statuses, frames, sub } = await startCheckpointRuntime();
  try {
    runtime.write("rk-1", "hello");
    expect(await waitFor(() => statuses.includes("done"))).toBe(true);
    // 回查与 beginTurn 是异步链（fire-and-forget），等补偿帧落地。
    expect(
      await waitFor(() => frames.some((f) => f.type === "pi_user_entry" && f.entryId === "u1")),
    ).toBe(true);
    const entryFrames = frames.filter((f) => f.type === "pi_user_entry");
    expect(entryFrames.map((f) => f.text)).toEqual(["hello"]);
    // baseline 在 message_start 同步开（无锚），entryId 回查晚到只回填锚；endTurn 在收口后。
    expect(calls).toContain("begin:none");
    expect(calls).toContain("anchor:u1");
    expect(calls).toContain("end:ok");
    expect(calls.indexOf("begin:none")).toBeLessThan(calls.indexOf("end:ok"));
  } finally {
    sub.close();
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

test("fork：换新 session、保留前缀分支、截断后缀不回放、继续 prompt 用新 entry 锚", async () => {
  const { runtime, dir, calls, statuses, piSessionIds, frames, sub } =
    await startCheckpointRuntime();
  try {
    runtime.write("rk-1", "hello");
    expect(await waitFor(() => calls.includes("anchor:u1") && statuses.includes("done"))).toBe(
      true,
    );
    runtime.write("rk-1", "second");
    expect(
      await waitFor(
        () => calls.includes("anchor:u2") && statuses.filter((s) => s === "done").length >= 2,
      ),
    ).toBe(true);

    // fork 到 u2 之前：保留 u1 前缀（非空链才有「保留/截断」鉴别力——fork 到首条
    // 时重放本就为空，历史重建失效也会假绿，code review 测试意见）。
    await runtime.forkConversation("rk-1", "u2");
    expect(piSessionIds).toContain("fake-session-2");
    expect(calls).toContain("reset:rk-1");

    const mark = frames.length;
    const sub2 = runtime.stream(
      "rk-1",
      (line) => frames.push(JSON.parse(line) as Record<string, unknown>),
      () => {},
    );
    await sleep(50);
    const replayEntries = frames
      .slice(mark)
      .filter((f) => f.type === "pi_user_entry")
      .map((f) => f.text);
    expect(replayEntries).toEqual(["hello"]);

    runtime.write("rk-1", "after fork");
    expect(
      await waitFor(() =>
        frames.some((f) => f.type === "pi_user_entry" && f.text === "after fork"),
      ),
    ).toBe(true);
    expect(calls).toContain("anchor:u3");
    sub2.close();
  } finally {
    sub.close();
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

test("interrupt：abort 后兜底 endTurn（无 agent_settled 也不留 in-flight）", async () => {
  const { runtime, dir, calls, sub } = await startCheckpointRuntime();
  try {
    // NO_SETTLE：模拟 abort 后 pi 不派发 agent_settled——只有 interrupt 兜底能收口。
    runtime.write("rk-1", "NO_SETTLE first");
    expect(await waitFor(() => calls.includes("begin:none"))).toBe(true);
    await runtime.interrupt("rk-1");
    expect(await waitFor(() => calls.includes("end:ok"))).toBe(true);
  } finally {
    sub.close();
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

// ── 项目信任预检：确认后重启「已以未信任形态跑着」的进程 ────────────────────────
// 创建入口（REST）会先以 --no-approve 拉起，用户经 WS 确认后才写 trust.json；此时旧进程
// 必须被杀掉重拉，否则项目 .claude 配置不会加载。这里用 fake pi 记录每个进程的 pid 验证。

test("ensureProjectTrust：确认后重启未信任进程，再次 ensureRunning 用新进程", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-agent-"));
  pin("AGENTS_REMOTE_PI_AGENT_DIR", agentDir);
  const dir = await mkdtemp(join(tmpdir(), "pi-agent-trust-"));
  const pidFile = join(dir, "pids.txt");
  const scriptPath = join(dir, "fake-pi.mjs");
  // 每个进程启动时把自己的 pid 追加到文件——重启判定不依赖内部结构。
  await writeFile(
    scriptPath,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\n${FAKE_PI_RPC_SCRIPT}`,
  );
  const runtime = new PiAgentRuntime([process.execPath, scriptPath]);
  const target = {
    id: "sess-1",
    projectName: "proj",
    runtimeKey: "rk-1",
    projectPath: dir,
  };
  const pids = () => readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean);
  try {
    // 无 trust 决定 → 未信任形态拉起（1 个进程）。
    await runtime.startAgent(target);
    expect(pids()).toHaveLength(1);
    expect(readPiProjectTrust(dir, agentDir)).toBeNull();

    const outcome = await runtime.ensureProjectTrust(target, async () => true);
    expect(outcome).toEqual({ asked: true, approved: true, persisted: true, restarted: true });
    expect(readPiProjectTrust(dir, agentDir)).toBe(true);

    // 调用方随后的 ensureRunning 必须拉起新进程（旧 entry 已被清掉）。
    await runtime.ensureRunning(target);
    const after = pids();
    expect(after).toHaveLength(2);
    expect(new Set(after).size).toBe(2);
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test("ensureProjectTrust：外部已有决定 → 不询问，且按决定重启形态不一致的进程", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-trust-agent-"));
  pin("AGENTS_REMOTE_PI_AGENT_DIR", agentDir);
  const dir = await mkdtemp(join(tmpdir(), "pi-agent-trust-"));
  const pidFile = join(dir, "pids.txt");
  const scriptPath = join(dir, "fake-pi.mjs");
  await writeFile(
    scriptPath,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\n${FAKE_PI_RPC_SCRIPT}`,
  );
  const runtime = new PiAgentRuntime([process.execPath, scriptPath]);
  const target = {
    id: "sess-1",
    projectName: "proj",
    runtimeKey: "rk-1",
    projectPath: dir,
  };
  const pids = () => readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean);
  let asked = 0;
  const ask = async () => {
    asked += 1;
    return true;
  };
  try {
    // 未信任形态拉起（1 个进程）。
    await runtime.startAgent(target);
    expect(pids()).toHaveLength(1);

    // 同项目别的会话/终端确认了信任 → 本进程形态落后，重启加载项目配置。
    expect(writePiProjectTrust(dir, true, agentDir)).toBe(true);
    const approved = await runtime.ensureProjectTrust(target, ask);
    expect(approved).toEqual({ asked: false, approved: true, persisted: true, restarted: true });
    await runtime.ensureRunning(target);
    const afterApprove = pids();
    expect(afterApprove).toHaveLength(2);
    expect(new Set(afterApprove).size).toBe(2);

    // 外部撤销信任 → 信任形态的进程同样重启为未信任形态。
    expect(writePiProjectTrust(dir, false, agentDir)).toBe(true);
    const revoked = await runtime.ensureProjectTrust(target, ask);
    expect(revoked).toEqual({ asked: false, approved: false, persisted: true, restarted: true });
    await runtime.ensureRunning(target);
    const afterRevoke = pids();
    expect(afterRevoke).toHaveLength(3);
    expect(new Set(afterRevoke).size).toBe(3);
    expect(asked).toBe(0);
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

// plan 批准正文补挂的门控：只有 select + 标题首行 "Plan ready"（keeper 常量）才补读。
test("isPlanApprovalRequest: 只认 select 且首行 Plan ready（keeper 标题契约）", () => {
  expect(isPlanApprovalRequest({ method: "select", title: "Plan ready\nStart working?" })).toBe(
    true,
  );
  expect(isPlanApprovalRequest({ method: "select", title: "  Plan ready  \nmore" })).toBe(true);
  expect(isPlanApprovalRequest({ method: "select", title: "Permission required" })).toBe(false);
  expect(isPlanApprovalRequest({ method: "confirm", title: "Plan ready" })).toBe(false);
});

// 审批中心 pi 登记判据：select + options 同时含精确 Yes/No + 标题首行 Permission required。
test("isKeeperPermissionRequest: 只认 keeper 权限弹窗（select + 精确 Yes/No + 标题首行）", () => {
  const options = ["Yes", "No", "Yes, and allow all edits this session", "More…"];
  expect(
    isKeeperPermissionRequest({
      method: "select",
      title: "Permission required (default mode)\n\n  bash: ls",
      options,
    }),
  ).toBe(true);
  expect(
    isKeeperPermissionRequest({
      method: "select",
      title: "Permission required (subagent, plan mode)\n\n  write /tmp/a.txt",
      options: ["Yes", "No"],
    }),
  ).toBe(true);
  expect(
    isKeeperPermissionRequest({
      method: "select",
      title: "Background subagent explore-1: Permission required (default mode)\n\n  bash: ls",
      options,
    }),
  ).toBe(true);
  // plan 批准 / More 列表（无精确 Yes/No）/ 其它 select 标题 / confirm 均不命中。
  expect(
    isKeeperPermissionRequest({
      method: "select",
      title: "Plan ready\nStart working?",
      options: ["Yes, in auto mode", "No, keep planning"],
    }),
  ).toBe(false);
  expect(
    isKeeperPermissionRequest({
      method: "select",
      title: "Permission required (default mode)",
      options: ["Yes, and always allow bash in this project", "No, and tell pi what to do instead"],
    }),
  ).toBe(false);
  expect(
    isKeeperPermissionRequest({
      method: "select",
      title: "Which commands should be allowed?",
      options: ["Yes", "No"],
    }),
  ).toBe(false);
  expect(
    isKeeperPermissionRequest({
      method: "confirm",
      title: "Permission required (default mode)",
      options,
    }),
  ).toBe(false);
});

test("parseKeeperPermissionSummary: 首个描述行 → toolName，其余内容完整保留（多行/预览不截断）", () => {
  // 安全边界：首行描述之后的续行 / hints / 预览全部进 inputSummary——危险内容不得被首行摘要吞掉。
  expect(
    parseKeeperPermissionSummary({
      title: "Permission required (default mode)\n\n  bash: rm -rf build\n\n  outside the project",
    }),
  ).toEqual({
    toolName: "bash",
    inputSummary: "bash: rm -rf build\n\n  outside the project",
  });
  expect(
    parseKeeperPermissionSummary({
      title: "Permission required (default mode)\n\n  write /tmp/a.txt",
    }),
  ).toEqual({ toolName: "write", inputSummary: "write: /tmp/a.txt" });
  expect(
    parseKeeperPermissionSummary({
      title:
        "Background subagent explore-1: Permission required (subagent, default mode)\n\n  kid (explore): read files\n",
    }),
  ).toEqual({ toolName: "subagent_launch", inputSummary: "subagent_launch: read files" });
  // 多行 bash：首行无害、续行带 rm -rf — 续行必须保留（hot 判定与审批人阅读都靠它）。
  expect(
    parseKeeperPermissionSummary({
      title:
        "Permission required (default mode)\n\n  bash: echo hello\necho world\nrm -rf build\n\ni  Enter to select",
    }),
  ).toEqual({
    toolName: "bash",
    inputSummary: "bash: echo hello\necho world\nrm -rf build\n\ni  Enter to select",
  });
  // 长命令：首行占位符 + 下方完整命令预览文本（preview.ts kind:"text"）全量保留、不截断。
  const longCommand = "echo " + "a".repeat(400);
  expect(
    parseKeeperPermissionSummary({
      title: `Permission required (default mode)\n\n  bash: (full command shown below)\n\n${longCommand}\n\ni  Enter to select`,
    }),
  ).toEqual({
    toolName: "bash",
    inputSummary: `bash: (full command shown below)\n\n${longCommand}\n\ni  Enter to select`,
  });
  // write/edit：diff 预览（summary + diff 正文）保留。
  const diffPreview = "--- a/foo.ts\n+++ b/foo.ts\n@@ -1 +1 @@\n-old\n+new";
  expect(
    parseKeeperPermissionSummary({
      title: `Permission required (default mode)\n\n  write /tmp/foo.ts\n\nwrite /tmp/foo.ts\n${diffPreview}`,
    }),
  ).toEqual({
    toolName: "write",
    inputSummary: `write: /tmp/foo.ts\n\nwrite /tmp/foo.ts\n${diffPreview}`,
  });
  expect(parseKeeperPermissionSummary({ title: "Permission required (default mode)" })).toEqual({
    toolName: "permission",
    inputSummary: "permission",
  });
});

// keeper 权限请求经 runtime 钩子登记/应答/关闭清理（ApprovalCenter 接线契约）：
// 假脚本 /ask-permission 发 select 权限帧 → onApprovalRequest 登记 → respondUi 应答
// → onApprovalResponded 通知 → close 触达 approvalRuntimeSettled（clearRuntime）。
test("keeper 权限请求：登记 → respondUi 应答 → close 清理钩子全覆盖", async () => {
  const { runtime, dir, statuses } = await startFakePiRuntime();
  const approvals: PiApprovalRequestInfo[] = [];
  const responded: string[] = [];
  const settled: string[] = [];
  runtime.setOnApprovalRequest((info) => approvals.push(info));
  runtime.setOnApprovalResponded((runtimeKey, id) => responded.push(`${runtimeKey}:${id}`));
  runtime.approvalRuntimeSettled = (runtimeKey) => settled.push(runtimeKey);
  try {
    const notices: string[] = [];
    const sub = runtime.stream(
      "rk-1",
      (line) => {
        const frame = JSON.parse(line) as { type: string; message?: string };
        if (frame.type === "pi_notify" && frame.message) notices.push(frame.message);
      },
      () => {},
    );
    runtime.write("rk-1", "/ask-permission");
    expect(await waitFor(() => approvals.length === 1)).toBe(true);
    expect(approvals[0]).toEqual({
      runtimeKey: "rk-1",
      projectName: "proj",
      sessionId: "sess-1",
      requestId: "ui-1",
      toolName: "bash",
      inputSummary: "bash: rm -rf build\n\n  outside the project",
    });
    runtime.respondUi("rk-1", "ui-1", { value: "Yes" });
    expect(responded).toEqual(["rk-1:ui-1"]);
    expect(await waitFor(() => notices.includes("Yes"))).toBe(true);
    expect(await waitFor(() => statuses.at(-1) === "done")).toBe(true);
    await runtime.close("rk-1");
    expect(settled).toEqual(["rk-1"]);
    sub.close();
  } finally {
    await runtime.close("rk-1");
    await rm(dir, { recursive: true, force: true });
  }
});

// plan 批准正文补挂：从会话条目里取 pi-keeper 状态记录的 planFilePath（keeper
// 恢复语义同口径——只认最后一条，没有路径就是「计划已清」）。
test("parsePlanFilePathFromEntries: 取最后一条 pi-keeper entry 的 planFilePath", () => {
  const entries = [
    { id: "a", type: "message" },
    {
      id: "b",
      type: "custom",
      customType: "pi-keeper",
      data: { mode: "plan", planFilePath: "/p/old.md" },
    },
    {
      id: "c",
      type: "custom_message",
      customType: "pi-keeper",
      data: { planFilePath: "/p/ignored.md" },
    },
    {
      id: "d",
      type: "custom",
      customType: "pi-keeper",
      data: { mode: "plan", planFilePath: "/p/new.md" },
    },
  ];
  expect(parsePlanFilePathFromEntries(entries)).toBe("/p/new.md");
});

test("parsePlanFilePathFromEntries: 最后一条无路径 = 计划已清（不回退到旧计划）", () => {
  const entries = [
    {
      id: "a",
      type: "custom",
      customType: "pi-keeper",
      data: { mode: "plan", planFilePath: "/p/old.md" },
    },
    { id: "b", type: "custom", customType: "pi-keeper", data: { mode: "default" } },
  ];
  expect(parsePlanFilePathFromEntries(entries)).toBeUndefined();
});

test("parsePlanFilePathFromEntries: 无 keeper entry / 路径非字符串 → undefined", () => {
  expect(parsePlanFilePathFromEntries([])).toBeUndefined();
  expect(
    parsePlanFilePathFromEntries([
      { id: "a", type: "custom", customType: "other", data: { planFilePath: "/p/x.md" } },
      { id: "b", type: "custom", customType: "pi-keeper", data: { planFilePath: 42 } },
    ]),
  ).toBeUndefined();
});

// 计划正文读取：realpath 必须落在 <agentDir>/plans 内（路径逃逸一律拒绝），超限截断。
test("readPiPlanFile: 读 plans 目录内的计划文件，越界/不存在一律 undefined", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-plan-read-"));
  const agentDir = join(dir, "agent");
  const plansDir = join(agentDir, "plans");
  await mkdir(plansDir, { recursive: true });
  await writeFile(join(plansDir, "demo.md"), "# Plan: demo\n");
  const outside = join(dir, "outside.md");
  await writeFile(outside, "secret\n");
  const saved = process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  process.env.AGENTS_REMOTE_PI_AGENT_DIR = agentDir;
  try {
    expect(await readPiPlanFile(join(plansDir, "demo.md"))).toEqual({
      path: join(plansDir, "demo.md"),
      content: "# Plan: demo\n",
      truncated: false,
    });
    expect(await readPiPlanFile(outside)).toBeUndefined();
    expect(await readPiPlanFile(join(plansDir, "missing.md"))).toBeUndefined();
    // 目录（非普通文件）也拒绝：有界读取只对 isFile 生效。
    expect(await readPiPlanFile(plansDir)).toBeUndefined();
  } finally {
    if (saved === undefined) delete process.env.AGENTS_REMOTE_PI_AGENT_DIR;
    else process.env.AGENTS_REMOTE_PI_AGENT_DIR = saved;
    await rm(dir, { recursive: true, force: true });
  }
});

test("readPiPlanFile: 超过 64 KiB 截断并置 truncated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-plan-big-"));
  const agentDir = join(dir, "agent");
  const plansDir = join(agentDir, "plans");
  await mkdir(plansDir, { recursive: true });
  await writeFile(join(plansDir, "big.md"), "x".repeat(PI_PLAN_FILE_MAX_BYTES + 10));
  const saved = process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  process.env.AGENTS_REMOTE_PI_AGENT_DIR = agentDir;
  try {
    const plan = await readPiPlanFile(join(plansDir, "big.md"));
    expect(plan?.truncated).toBe(true);
    expect(plan?.content.length).toBe(PI_PLAN_FILE_MAX_BYTES);
  } finally {
    if (saved === undefined) delete process.env.AGENTS_REMOTE_PI_AGENT_DIR;
    else process.env.AGENTS_REMOTE_PI_AGENT_DIR = saved;
    await rm(dir, { recursive: true, force: true });
  }
});
