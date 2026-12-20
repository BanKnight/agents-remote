// 探针：pi RPC 形态的 ar-hub MCP 注入链路（批次3）。
//
// 单测只能锁 `mcpSpawnConfig` 返回的 argv/env 形状；「pi 真的加载 --extension、
// registerMcpServer 真的连上、direct 工具真的声明与执行」只有真拉 pi 子进程才能验证。
// 本探针自包含（不起 api）：本地起最小 Streamable HTTP MCP server（server 名故意带
// `-`），用 mock OpenAI-compatible provider 强制发起一次工具调用，断言：
//   P1 RPC 形态扩展加载后可连上（无 failed/need-attention 帧）
//   P2 工具以 pi 归一化名 `mcp__ar_hub__ping` 进入模型请求的 tools 声明
//   P3 工具真实执行，结果文本回灌进 agent 循环
//   P4 terminal 同款 argv（显式 `--extension`、无 `--no-approve`、非 rpc）同样声明工具
//   P5 该形态下工具同样真实执行
// pi 把 server 名中非 [A-Za-z0-9_] 字符归一为 `_`（docs/mcp.md），web 侧
// tool-ui-registry 依赖这条归一约定做别名还原——P2 同时锁住该约定。
//
// 用法：bun scripts/probe-pi-mcp-inject.mjs
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

const CLI = new URL(
  "../api/node_modules/@earendil-works/pi-coding-agent/dist/cli.js",
  import.meta.url,
).pathname;
const EXT = new URL("../api/pi-extensions/ar-hub-mcp.mjs", import.meta.url).pathname;

const results = [];
const check = (name, cond, detail = "") => {
  results.push(Boolean(cond));
  console.log(`${cond ? "[PASS]" : "[FAIL]"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// 最小 MCP server（server 名带 `-`，验证 pi 的归一化 + web 别名还原的约定）。
// stateless transport 不能跨请求复用，按 mcp-hub-server.ts 同款每请求新建。
const buildServer = () => {
  const mcp = new McpServer({ name: "diag-srv", version: "1.0.0" });
  mcp.registerTool(
    "ping",
    { description: "Reply pong", inputSchema: { text: z.string().optional() } },
    async ({ text }) => ({ content: [{ type: "text", text: `pong ${text ?? ""}` }] }),
  );
  return mcp;
};
const http = Bun.serve({
  port: 0,
  fetch: async (req) => {
    const mcp = buildServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await mcp.connect(transport);
    return transport.handleRequest(req);
  },
});

const chunk = (delta, finish = null) => ({
  id: "chatcmpl-probe",
  object: "chat.completion.chunk",
  created: Math.floor(Date.now() / 1000),
  model: "mock-model",
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const sse = (chunks) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });

let declaredTools = [];
let toolResultText = "";
const mockServer = Bun.serve({
  port: 0,
  async fetch(req) {
    if (req.method !== "POST" || !req.url.includes("/chat/completions")) {
      return new Response("nf", { status: 404 });
    }
    const body = await req.json();
    declaredTools = (body.tools ?? []).map((t) => t.function?.name).filter(Boolean);
    const last = (body.messages ?? []).at(-1);
    if (last?.role === "tool") {
      toolResultText = JSON.stringify(last.content ?? last);
      return sse([chunk({ role: "assistant", content: "probe done" }), chunk({}, "stop")]);
    }
    return sse([
      chunk({
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_ping",
            type: "function",
            function: { name: "mcp__ar_hub__ping", arguments: JSON.stringify({ text: "probe" }) },
          },
        ],
      }),
      chunk({}, "tool_calls"),
    ]);
  },
});

const dir = await mkdtemp(join(tmpdir(), "pi-mcp-probe-"));
const project = join(dir, "proj");
const agentDir = join(dir, "agent");
await mkdir(project, { recursive: true });
await mkdir(agentDir, { recursive: true });
await writeFile(
  join(agentDir, "models.json"),
  JSON.stringify({
    providers: {
      mock: {
        name: "Mock",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        apiKey: "sk-mock",
        api: "openai-completions",
        models: [
          {
            id: "mock-model",
            name: "Mock",
            reasoning: false,
            input: ["text"],
            contextWindow: 32000,
            maxTokens: 1024,
          },
        ],
      },
    },
  }),
);
await writeFile(
  join(agentDir, "settings.json"),
  JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model" }),
);

const env = {};
for (const k of ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "TMPDIR"]) {
  if (process.env[k]) env[k] = process.env[k];
}
env.PI_CODING_AGENT_DIR = agentDir;
env.AGENTS_REMOTE_MCP_HUB_URL = `http://127.0.0.1:${http.port}/mcp/probe?origin=probe-mcp`;

// 每阶段重置 mock 捕获（declaredTools/toolResultText 是模块级可变状态）。
const resetCapture = () => {
  declaredTools = [];
  toolResultText = "";
};
const mcpTools = () => declaredTools.filter((n) => n.startsWith("mcp__")).join(",") || "none";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await sleep(200);
  }
  return false;
};

const procs = [];
const spawnPi = (args) => {
  const proc = spawn(process.env.AGENTS_REMOTE_PI_NODE ?? "node", [CLI, ...args], {
    cwd: project,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const handle = { proc, frames: [], stderr: "", raw: "" };
  let buf = "";
  proc.stdout.on("data", (c) => {
    handle.raw += c.toString();
    buf += c.toString();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      try {
        handle.frames.push(JSON.parse(line));
      } catch {}
    }
  });
  proc.stderr.on("data", (c) => (handle.stderr += c.toString()));
  procs.push(handle);
  return handle;
};

const cleanup = async () => {
  for (const h of procs) h.proc.kill("SIGTERM");
  mockServer.stop(true);
  http.stop(true);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
};

try {
  // ── Phase 1：RPC（chat 形态）────────────────────────────────────────────
  resetCapture();
  const rpc = spawnPi(["--mode", "rpc", "--no-approve", "--extension", EXT]);
  await sleep(2500); // 扩展装载 + hub 连接（direct 工具在首个 prompt 前等待）
  rpc.proc.stdin.write(`${JSON.stringify({ type: "prompt", id: "p1", message: "call ping" })}\n`);
  await waitFor(() => rpc.frames.some((f) => f.type === "agent_settled"), 30000);
  const failureFrame = rpc.frames.find((f) =>
    /ar-hub: failed|MCP servers need attention/.test(f.message ?? ""),
  );
  check(
    "P1 RPC 形态：扩展加载并连上 MCP server（无 failed 帧）",
    !failureFrame,
    failureFrame?.message ?? "",
  );
  check(
    "P2 RPC 形态：direct 工具以归一化名（ar-hub → ar_hub）进入 tools 声明",
    declaredTools.includes("mcp__ar_hub__ping"),
    `tools=${mcpTools()}`,
  );
  check(
    "P3 RPC 形态：工具真实执行且结果回灌 agent",
    toolResultText.includes("pong probe"),
    toolResultText.slice(0, 160),
  );
  rpc.proc.kill("SIGTERM");

  // ── Phase 2：terminal 同款 argv 语义 ────────────────────────────────────
  // terminal 形态 = 显式 `--extension`、不带 `--mode rpc`、不带 `--no-approve`（信任闸
  // 对显式扩展不生效，见 pi core/extensions/loader 无 trust 分支）。TUI 本身需要 TTY，
  // 探针用 `--print`（同一非 RPC 启动路径）覆盖其 argv/信任语义。
  resetCapture();
  const print = spawnPi(["--extension", EXT, "--no-session", "--print", "call ping"]);
  // prompt 走位置参数；关 stdin 防 print 模式等待输入（TUI 外进程的 stdin 是常开 pipe）。
  print.proc.stdin.end();
  let exited = false;
  print.proc.on("exit", () => (exited = true));
  await waitFor(() => exited, 45000);
  check(
    "P4 terminal 同款 argv（无 --no-approve）：显式扩展加载、工具进入声明",
    declaredTools.includes("mcp__ar_hub__ping"),
    `tools=${mcpTools()}`,
  );
  check(
    "P5 terminal 同款 argv：工具真实执行且结果回灌",
    toolResultText.includes("pong probe"),
    toolResultText.slice(0, 160),
  );
  if (!exited) {
    console.error("print 形态超时未退出，stderr tail:", print.stderr.slice(-1200));
    console.error("print stdout tail:", print.raw.slice(-2000));
  }
} finally {
  await cleanup();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed > 0) {
  console.error(
    "stderr tail:",
    procs
      .map((h) => h.stderr)
      .join("\n")
      .slice(-1200),
  );
  process.exit(1);
}
