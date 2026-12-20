// 探针：pi 会话 checkpoint 锚 + fork 回滚链路（批次4）。
//
// 单测用 fake RPC 脚本覆盖了编排顺序（pi_user_entry 绑定 / beginTurn / endTurn / fork
// 后的 relay 重置），但「真实 pi 的 fork 语义（before 截断、原样保留 entry id、换新
// session 文件）与真实 git checkpoint refs 的落盘」只有真拉 pi 子进程才能验证。
// 本探针自包含（不起 api，不碰 ~/.pi）：
//   - 临时 git 项目 + 临时 PI_CODING_AGENT_DIR（mock OpenAI-compatible provider）
//   - 直接驱动 PiAgentRuntime（含真实 TurnCheckpointer + CheckpointService）
// 断言：
//   P1 第一轮 settled 后 pi_user_entry 帧在场（entryId = 本轮 user entry）
//   P2 checkpoint endpoint ordinal 1 的 meta.anchorUuid === 该 entryId（真实 ref）
//   P3 resolveForkAnchor(ordinal 1) 返回该 entryId
//   P4 fork 后换新 piSessionId（回调回读）、旧分支 user 帧不再回放
//   P5 fork 后继续 prompt 可用，新轮锚落 ordinal 2
//
// 用法：bun scripts/probe-pi-checkpoint-fork.mjs
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiAgentRuntime } from "../api/src/pi-agent-runtime.ts";
import { CheckpointService } from "../api/src/checkpoint-service.ts";
import { TurnCheckpointer } from "../api/src/turn-checkpointer.ts";

const CLI = new URL(
  "../api/node_modules/@earendil-works/pi-coding-agent/dist/cli.js",
  import.meta.url,
).pathname;

const results = [];
const check = (name, cond, detail = "") => {
  results.push(Boolean(cond));
  console.log(`${cond ? "[PASS]" : "[FAIL]"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await sleep(200);
  }
  return false;
};

// ── mock OpenAI-compatible provider（同 probe-pi-mcp-inject 形态）─────────────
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
const mockServer = Bun.serve({
  port: 0,
  async fetch(req) {
    if (req.method !== "POST" || !req.url.includes("/chat/completions")) {
      return new Response("nf", { status: 404 });
    }
    await req.json();
    return sse([chunk({ role: "assistant", content: "mock answer" }), chunk({}, "stop")]);
  },
});

// ── 临时项目（git）+ 临时 agent 目录（mock provider）─────────────────────────
const dir = await mkdtemp(join(tmpdir(), "ar-pi-fork-probe-"));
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

const git = (...args) =>
  Bun.spawnSync({
    cmd: [
      "git",
      "-C",
      project,
      "-c",
      "user.name=Probe",
      "-c",
      "user.email=probe@example.com",
      ...args,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
git("init");
await writeFile(join(project, "a.txt"), "one\n");
git("add", ".");
git("commit", "-m", "initial");

process.env.AGENTS_REMOTE_PI_AGENT_DIR = agentDir;

const SERVICE = "probe-sess-1";
const checkpoints = new CheckpointService();
const checkpointer = new TurnCheckpointer({ checkpoints });
const runtime = new PiAgentRuntime([process.env.AGENTS_REMOTE_PI_NODE ?? "node", CLI]);
runtime.setTurnCheckpointer(checkpointer);
const statuses = [];
runtime.setOnStatusChange((_sessionId, status) => statuses.push(status));
const piSessionIds = [];
runtime.setOnPiSessionId((_sessionId, piSessionId) => piSessionIds.push(piSessionId));

const frames = [];
let sub = null;
const collect = (line) => {
  try {
    frames.push(JSON.parse(line));
  } catch {
    /* ignore */
  }
};
const userEntries = () => frames.filter((f) => f.type === "pi_user_entry");

const listAnchor = async (ordinal) => {
  const list = await checkpoints.listCheckpoints(project, SERVICE);
  if (list.repository !== true) return undefined;
  return list.checkpoints.find((c) => c.ordinal === ordinal)?.anchorUuid;
};

try {
  await runtime.startAgent({
    id: SERVICE,
    projectName: "proj",
    runtimeKey: "rk-probe",
    projectPath: project,
  });
  sub = runtime.stream("rk-probe", collect, () => {});

  // ── 第一轮 ────────────────────────────────────────────────────────────
  runtime.write("rk-probe", "第一轮：改一下 a.txt");
  await waitFor(() => statuses.includes("done"), 60_000);
  const firstEntry = await waitFor(() => userEntries().length >= 1);
  const entry1 = userEntries()[0];
  check(
    "P1 第一轮 pi_user_entry 帧在场（entryId 回查成功）",
    firstEntry && typeof entry1?.entryId === "string" && /^[A-Za-z0-9_-]+$/.test(entry1.entryId),
    JSON.stringify(entry1 ?? null),
  );

  // endpoint 捕获是 settled 后的异步链（endTurn → git capture），轮询 refs。
  const anchorAt1 = await waitFor(async () => (await listAnchor(1)) === entry1?.entryId);
  check(
    "P2 checkpoint endpoint#1 的 anchorUuid = 本轮 user entryId",
    anchorAt1,
    `ref=${await listAnchor(1)} entry=${entry1?.entryId}`,
  );
  const resolved = await checkpoints.resolveForkAnchor(project, SERVICE, 1);
  check("P3 resolveForkAnchor(1) = 该 entryId", resolved === entry1?.entryId, String(resolved));

  // ── fork（session-routes 回滚路径同款调用）─────────────────────────────
  await runtime.forkConversation("rk-probe", resolved);
  check(
    "P4a fork 后回读新 piSessionId（≠ 旧）",
    piSessionIds.length >= 2 && piSessionIds.at(-1) !== piSessionIds[0],
    `${piSessionIds[0]} → ${piSessionIds.at(-1)}`,
  );

  // 新订阅者回放 = 新 session 的 history（fork before 首条 → 空链）。
  const afterFork = [];
  const sub2 = runtime.stream(
    "rk-probe",
    (line) => {
      try {
        afterFork.push(JSON.parse(line));
      } catch {
        /* ignore */
      }
    },
    () => {},
  );
  await sleep(300);
  const staleUsers = afterFork.filter(
    (f) => f.type === "pi_user_entry" && f.text === "第一轮：改一下 a.txt",
  );
  check("P4b fork 后旧分支 user 帧不再回放", staleUsers.length === 0, `count=${staleUsers.length}`);

  // ── fork 后继续 prompt ────────────────────────────────────────────────
  sub2.close();
  const mark = frames.length;
  runtime.write("rk-probe", "第二轮：fork 之后");
  await waitFor(() => statuses.filter((s) => s === "done").length >= 2, 60_000);
  const newEntries = frames.slice(mark).filter((f) => f.type === "pi_user_entry");
  const entry2 = newEntries.at(-1);
  check(
    "P5a fork 后继续 prompt 可用，新 entry 锚在场且 ≠ 旧锚",
    Boolean(entry2?.entryId) && entry2.entryId !== entry1?.entryId,
    JSON.stringify(entry2 ?? null),
  );
  const anchorAt2 = await waitFor(async () => (await listAnchor(2)) === entry2?.entryId);
  check(
    "P5b 新轮锚落 ordinal 2（fork 后 checkpoint 续编）",
    anchorAt2,
    `ref=${await listAnchor(2)} entry=${entry2?.entryId}`,
  );
} finally {
  sub?.close();
  await runtime.close("rk-probe").catch(() => {});
  mockServer.stop(true);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed > 0) process.exit(1);
