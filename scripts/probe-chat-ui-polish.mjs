// 回归探针：聊天流苹果化五条（redesign-v2 §6.68）+ 活动组 ad-board（§6.69）
// ① 子 agent 头行内距/圆点/间距（单 & 多 agent 两分支） ② 工具/思考活动聚合折叠/展开/不组单卡
// ③④ 气泡去限高/去收窄（user 仍保留 max-h） ⑤ HIG 字阶 + 水平内距单源
// 用 bun scripts/probe-chat-ui-polish.mjs（4G cgroup）。

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = "proj1";

const SESSIONS = {
  single: {
    id: "agent_polish-single",
    projectName,
    provider: "claude",
    displayName: "Polish Single",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  multi: {
    id: "agent_polish-multi",
    projectName,
    provider: "claude",
    displayName: "Polish Multi",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  activity: {
    id: "agent_polish-activity",
    projectName,
    provider: "claude",
    displayName: "Polish Activity",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  activityMcp: {
    id: "agent_polish-activity-mcp",
    projectName,
    provider: "claude",
    displayName: "Polish Activity MCP",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  entrypad: {
    id: "agent_polish-entrypad",
    projectName,
    provider: "claude",
    displayName: "Polish Entry Padding",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  activityAbsorbed: {
    id: "agent_polish-activity-absorbed",
    projectName,
    provider: "claude",
    displayName: "Polish Activity Absorbed",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
};

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const LONG_USER = "请帮我检查一下这个项目的整体结构和主要入口文件，并总结一下核心流程。".repeat(8);

const results = [];
const check = (label, cond, detail) => {
  results.push({ label, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${cond ? "" : ` :: ${JSON.stringify(detail)}`}`);
};

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(800);
}

async function installMocks(page, session) {
  const id = session.id;
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: [projectName],
        candidates: [{ ...session, sessionId: id, type: "agent" }],
      }),
    ),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(json([{ name: projectName, path: "/srv/projects/proj1" }])),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions$/, (r) =>
    r.fulfill(json({ sessions: [session] })),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${id}$`), (r) =>
    r.fulfill(
      json({ session, availableModels: ["sonnet"], availablePermissionModes: ["default"] }),
    ),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${id}/auto-retry/status$`), (r) =>
    r.fulfill(json({ scheduled: false })),
  );
  await page.route(
    new RegExp(`/api/projects/proj1/agent-sessions/${id}/skill-slash-catalog$`),
    (r) => r.fulfill(json({ commands: [] })),
  );
  // MCP App 模板回源（MCP 入活动组）：展开后 iframe 需要真实 resource 响应。
  await page.route(/\/api\/projects\/proj1\/mcp-ui-resource\?/, (r) =>
    r.fulfill(
      json({
        mimeType: "text/html;profile=mcp-app",
        html: "<!doctype html><html><body><div>probe activity mcp app</div></body></html>",
      }),
    ),
  );
  let sock = null;
  await page.routeWebSocket(/claude-stream$/, (ws) => {
    sock = ws;
  });
  return () => sock;
}

function sendUser(send, uuid, id, text) {
  send({
    type: "user",
    uuid,
    message: { id, role: "user", content: [{ type: "text", text }] },
  });
}
function sendAssistantText(send, uuid, id, text) {
  send({
    type: "assistant",
    uuid,
    message: { id, role: "assistant", content: [{ type: "text", text }] },
  });
}
function sendToolUse(send, uuid, id, toolUseId, name, input) {
  send({
    type: "assistant",
    uuid,
    message: { id, role: "assistant", content: [{ type: "tool_use", id: toolUseId, name, input }] },
  });
}
function sendThinkingTokens(send, estimatedTokens) {
  send({ type: "system", subtype: "thinking_tokens", estimated_tokens: estimatedTokens });
}
function sendResult(send, uuid, { terminalReason = "completed", numTurns = 3 } = {}) {
  send({
    type: "result",
    uuid,
    terminal_reason: terminalReason,
    subtype: terminalReason === "completed" ? "success" : "error_during_execution",
    num_turns: numTurns,
    total_cost_usd: 0.12,
    duration_ms: 42000,
    usage: { input_tokens: 1200, output_tokens: 340 },
  });
}
// 与 CLI 一致：一条 assistant 消息里同时带 thinking + tool_use —— adapter 按块顺序把
// reasoning 落成 reasoning-only 气泡，tool_use 落成独立 tool-card（§6.69 活动准入）。
function sendAssistantThinkingToolUse(send, uuid, id, thinking, toolUseId, name, input) {
  send({
    type: "assistant",
    uuid,
    message: {
      id,
      role: "assistant",
      content: [
        { type: "thinking", thinking },
        { type: "tool_use", id: toolUseId, name, input },
      ],
    },
  });
}
// 同一条 assistant 消息里多个 tool_use（共享 message.id → 相同 toolMessageId）
function sendAssistantToolUses(send, uuid, id, uses) {
  send({
    type: "assistant",
    uuid,
    message: {
      id,
      role: "assistant",
      content: uses.map(([toolUseId, name, input]) => ({
        type: "tool_use",
        id: toolUseId,
        name,
        input,
      })),
    },
  });
}
function sendToolResult(send, uuid, id, toolUseId, content, isError = false) {
  send({
    type: "user",
    uuid,
    message: {
      id,
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }],
    },
  });
}
function sendToolResultWithStructured(send, uuid, id, toolUseId, structuredContent) {
  send({
    type: "user",
    uuid,
    message: {
      id,
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: "ok" }],
    },
    tool_use_result: { type: "tool_result", structuredContent },
  });
}

async function openSession(page, session) {
  const getSock = await installMocks(page, session);
  await login(page);
  await page.goto(`${ORIGIN}/projects/${projectName}/session/${session.id}`);
  await page.waitForTimeout(800);
  let s = getSock();
  for (let i = 0; i < 20 && !s; i++) {
    await page.waitForTimeout(200);
    s = getSock();
  }
  if (!s) throw new Error(`no socket for ${session.id}`);
  return s;
}

async function feedSingle(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u1", "m-u1", LONG_USER);
  await page.waitForTimeout(40);
  sendAssistantText(
    send,
    "a1",
    "m-a1",
    "我会分步骤检查项目结构。\n\n先看顶层目录与入口文件：\n- `src/index.ts` 负责启动\n- `src/app.ts` 负责路由\n\n接下来我读取几个关键模块。",
  );
  await page.waitForTimeout(40);
  const tools = [
    [
      "toolu-1",
      "Read",
      { file_path: "/repo/src/index.ts" },
      "import { start } from './app';\nstart();\n",
    ],
    [
      "toolu-2",
      "Bash",
      { command: "ls -la src", description: "List source files" },
      "index.ts\napp.ts",
    ],
    ["toolu-3", "Grep", { pattern: "TODO", path: "src" }, "src/app.ts:12: // TODO"],
    ["toolu-4", "Read", { file_path: "/repo/src/app.ts" }, "export function start() {}\n"],
  ];
  for (const [id, name, input] of tools) {
    sendToolUse(send, `a-${id}`, `m-${id}`, id, name, input);
    await page.waitForTimeout(30);
  }
  for (const [id, , , content] of tools) {
    sendToolResult(send, `r-${id}`, `m-r-${id}`, id, content);
    await page.waitForTimeout(30);
  }
  // 用一条助手文本打断连续 run，使单工具独立成卡（不组）
  sendAssistantText(send, "a-break", "m-break", "先看结果。");
  await page.waitForTimeout(30);
  // 单工具（不组，独立卡保留）
  sendToolUse(send, "a-solo", "m-solo", "toolu-solo", "Bash", {
    command: "echo hi",
    description: "Solo echo",
  });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-solo", "m-r-solo", "toolu-solo", "hi");
  await page.waitForTimeout(30);
  // 错误结果的工具（不组，即使与下一个相邻）
  sendToolUse(send, "a-err", "m-err", "toolu-err", "Read", { file_path: "/nope.ts" });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-err", "m-r-err", "toolu-err", "ENOENT", true);
  await page.waitForTimeout(30);
  // 两个相邻 permissionDenied 工具（custom.permissionDenied 是对象，不要按布尔判）：
  // 被拒卡必须保持两张独立卡、权限横幅可见，不得被折进工具组。
  sendToolUse(send, "a-pd1", "m-pd1", "toolu-pd1", "Bash", {
    command: "rm -rf x",
    description: "Denied cmd",
  });
  send({
    type: "system",
    subtype: "permission_denied",
    tool_name: "Bash",
    tool_use_id: "toolu-pd1",
    decision_reason_type: "classifier",
    decision_reason: "Blocked by safety classifier",
  });
  await page.waitForTimeout(30);
  sendToolUse(send, "a-pd2", "m-pd2", "toolu-pd2", "Read", { file_path: "/secret.txt" });
  send({
    type: "system",
    subtype: "permission_denied",
    tool_name: "Read",
    tool_use_id: "toolu-pd2",
    decision_reason_type: "classifier",
    decision_reason: "Blocked by safety classifier",
  });
  await page.waitForTimeout(30);
  // 两个成功工具：前者错误打断后，这两个应成一组
  sendToolUse(send, "a-g2a", "m-g2a", "toolu-g2a", "Read", { file_path: "/repo/b.ts" });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-g2a", "m-r-g2a", "toolu-g2a", "b");
  await page.waitForTimeout(30);
  sendToolUse(send, "a-g2b", "m-g2b", "toolu-g2b", "Glob", { pattern: "*.ts" });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-g2b", "m-r-g2b", "toolu-g2b", "b.ts");
  await page.waitForTimeout(30);
  // 同一条 assistant 消息的混合链（toolMessageId 相同）：待审批 Bash + 两个成功
  // 工具（成组）+ 错误 Read。渲染后 units = 独立卡 / tool-group / 独立卡：待审批与
  // 错误卡各自被组隔开应为 solo（全圆角四边框 + py-1.5），不能沿用 adapter 按原始
  // 邻接算的 first/last（缺圆角/断边）。
  sendAssistantToolUses(send, "a-mix", "m-mix", [
    ["toolu-mix-bash", "Bash", { command: "echo MIX_PENDING", description: "Mix pending cmd" }],
    ["toolu-mix-read", "Read", { file_path: "/repo/mix-ok.ts" }],
    ["toolu-mix-grep", "Grep", { pattern: "mixin", path: "src" }],
    ["toolu-mix-err", "Read", { file_path: "/repo/mix-error.ts" }],
  ]);
  send({
    type: "control_request",
    request_id: "cr-mix-1",
    request: { tool_use_id: "toolu-mix-bash" },
  });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-mix-read", "m-r-mix-read", "toolu-mix-read", "ok");
  sendToolResult(send, "r-mix-grep", "m-r-mix-grep", "toolu-mix-grep", "src/mixin.ts");
  sendToolResult(send, "r-mix-err", "m-r-mix-err", "toolu-mix-err", "ENOENT_MIXED", true);
  await page.waitForTimeout(30);
  sendAssistantText(
    send,
    "a2",
    "m-a2",
    "## 检查结果\n\n整体结构清晰，核心流程如下：\n\n" +
      LONG_USER +
      "\n\n1. 启动加载配置\n2. 注册路由\n\n```ts\nconst answer = 42;\n```\n\n完成。",
  );
  await page.waitForTimeout(30);
  sendToolUse(send, "a-agent", "m-agent", "agent-1", "Agent", {
    subagent_type: "Explore",
    description: "扫描项目入口与核心流程的超长描述文字需要被截断显示",
  });
  await page.waitForTimeout(250);
  send({
    type: "assistant",
    uuid: "a-agent-body",
    parent_tool_use_id: "agent-1",
    message: {
      id: "m-agent-body",
      role: "assistant",
      content: [{ type: "text", text: "子 agent 工作中" }],
    },
  });
}

const ACTIVITY_IMPORTANT_TEXT = "短组结束后的重要正文，不能折进活动组。";
const ACTIVITY_SHORT_REASONING = "先看一眼包文件的脚本配置。";
const activityLongReasoning = (k) =>
  `第 ${k + 1} 段思考：需要核对模块 ${k + 1} 的依赖关系与调用链，展开后应能完整阅读而不被截断。`;
const ACTIVITY_LONG_DETAIL_END = "而不被截断。";

// 压缩条目 + file-history-snapshot 系统气泡（内距单源回归夹具）。
async function feedEntryPad(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  send({
    type: "system",
    subtype: "compact_boundary",
    uuid: "cb1",
    compactMetadata: {
      trigger: "auto",
      preTokens: 120000,
      postTokens: 18000,
      durationMs: 8000,
      messagesSummarized: 12,
    },
  });
  send({
    type: "user",
    uuid: "cs1",
    isCompactSummary: true,
    summarizeMetadata: { messagesSummarized: 12 },
    message: { id: "m-cs1", role: "user", content: "这是压缩摘要的正文内容。" },
  });
  await page.waitForTimeout(40);
  send({
    type: "file-history-snapshot",
    uuid: "fh1",
    isSnapshotUpdate: false,
    snapshot: {
      timestamp: "2026-12-26T01:00:00.000Z",
      trackedFileBackups: {
        "/repo/src/index.ts": {
          backupFileName: "a.ts",
          version: 1,
          backupTime: "2026-12-26T01:00:00.000Z",
        },
        "/repo/src/app.ts": {
          backupFileName: "b.ts",
          version: 2,
          backupTime: "2026-12-26T01:00:00.000Z",
        },
      },
    },
  });
  send({
    type: "system",
    subtype: "weird_unknown_subtype",
    uuid: "su1",
    content: "系统原始消息文本",
  });
  send({
    type: "assistant",
    uuid: "rs1",
    message: {
      id: "m-rs1",
      role: "assistant",
      content: [{ type: "thinking", thinking: "先分析一下这个问题的依赖关系。" }],
    },
  });
  await page.waitForTimeout(40);

  // 含思考气泡（padded 单盒）+ 统计条底距夹具。
  // 纯思考 + 消耗总结（completed）—— head padded，footer 补左右/底内距。
  sendUser(send, "u-purestats", "m-u-purestats", "纯思考带消耗总结");
  await page.waitForTimeout(30);
  send({
    type: "assistant",
    uuid: "a-purestats",
    message: {
      id: "m-a-purestats",
      role: "assistant",
      content: [{ type: "thinking", thinking: "纯思考加消耗总结的正文。" }],
    },
  });
  await page.waitForTimeout(30);
  sendResult(send, "r-purestats", { numTurns: 11 });
  await page.waitForTimeout(30);

  // 思考 + 正文 + 消耗总结（completed）：正文与统计条各自补左右/底内距。
  sendUser(send, "u-mixed", "m-u-mixed", "思考加正文带消耗总结");
  await page.waitForTimeout(30);
  send({
    type: "assistant",
    uuid: "a-mixed",
    message: {
      id: "m-a-mixed",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先思考一下再回答。" },
        { type: "text", text: "混合回答正文 MIXED-FOOTER" },
      ],
    },
  });
  await page.waitForTimeout(30);
  sendResult(send, "r-mixed", { numTurns: 12 });
  await page.waitForTimeout(30);

  // 思考 + 正文 + 非 completed 统计（.stat）。
  sendUser(send, "u-mixedstat", "m-u-mixedstat", "思考加正文中断");
  await page.waitForTimeout(30);
  send({
    type: "assistant",
    uuid: "a-mixedstat",
    message: {
      id: "m-a-mixedstat",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先思考一下再回答。" },
        { type: "text", text: "中断回答正文 MIXED-STAT" },
      ],
    },
  });
  await page.waitForTimeout(30);
  sendResult(send, "r-mixedstat", { terminalReason: "aborted_streaming", numTurns: 13 });
  await page.waitForTimeout(30);

  // 思考 + 正文 + 无消耗总结（无统计字段的 result）：正文仅靠自身包装收底
  // （底距 = entryPadY），无 footer、非流式（历史/普通回答的最常见形态）。
  sendUser(send, "u-nofooter", "m-u-nofooter", "思考加正文无消耗总结");
  await page.waitForTimeout(30);
  send({
    type: "assistant",
    uuid: "a-nofooter",
    message: {
      id: "m-a-nofooter",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先思考一下再回答。" },
        { type: "text", text: "无统计回答正文 NOFOOTER-TEXT" },
      ],
    },
  });
  await page.waitForTimeout(30);
  send({ type: "result", uuid: "r-nofooter" });
  await page.waitForTimeout(30);

  // 纯文本 + 消耗总结（普通气泡仍用 entryPad，footer 底距补到 = 左右）。
  sendUser(send, "u-plain", "m-u-plain", "纯文本带消耗总结");
  await page.waitForTimeout(30);
  send({
    type: "assistant",
    uuid: "a-plain",
    message: {
      id: "m-a-plain",
      role: "assistant",
      content: [{ type: "text", text: "纯文本回答正文 PLAIN-FOOTER" }],
    },
  });
  await page.waitForTimeout(30);
  sendResult(send, "r-plain", { numTurns: 14 });
  await page.waitForTimeout(800);
}

async function feedActivityMcp(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u-mcp-act", "m-u-mcp-act", "读取架构 wiki、查看 git 状态，再调用普通 MCP 工具。");
  await page.waitForTimeout(40);

  // 连续 3 个 MCP 工具：2 个 MCP App（structuredContent 结构化卡）+ 1 个通用 MCP 工具。
  sendToolUse(send, "a-mcp-wiki", "m-mcp-wiki", "toolu-mcp-wiki", "mcp__ar-hub__wiki_read", {
    slug: "arch",
  });
  await page.waitForTimeout(20);
  sendToolResultWithStructured(send, "r-mcp-wiki", "m-r-mcp-wiki", "toolu-mcp-wiki", {
    kind: "wiki-page",
    slug: "arch",
    title: "Arch",
    markdown: "# Arch",
  });
  await page.waitForTimeout(20);

  sendToolUse(send, "a-mcp-git", "m-mcp-git", "toolu-mcp-git", "mcp__ar-hub__git_status", {});
  await page.waitForTimeout(20);
  sendToolResultWithStructured(send, "r-mcp-git", "m-r-mcp-git", "toolu-mcp-git", {
    kind: "git-status",
    branch: "main",
    clean: true,
    files: [],
  });
  await page.waitForTimeout(20);

  sendToolUse(send, "a-mcp-other", "m-mcp-other", "toolu-mcp-other", "mcp__other__search", {
    query: "activity",
  });
  await page.waitForTimeout(20);
  sendToolResult(send, "r-mcp-other", "m-r-mcp-other", "toolu-mcp-other", "found");
  await page.waitForTimeout(60);
}

async function feedActivity(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u-act", "m-u-act", "帮我检查一下项目结构。");
  await page.waitForTimeout(40);

  // 短组（2 项：思考 + 工具）——内容短，任何宽度都不应溢出
  sendThinkingTokens(send, 49);
  sendAssistantThinkingToolUse(
    send,
    "a-act-short",
    "m-act-short",
    ACTIVITY_SHORT_REASONING,
    "toolu-act-short",
    "Bash",
    { command: "pwd", description: "PWD" },
  );
  await page.waitForTimeout(30);
  sendToolResult(send, "r-act-short", "m-r-act-short", "toolu-act-short", "/repo\n");
  await page.waitForTimeout(30);

  // 重要正文：必须保持独立气泡并打断分组
  sendAssistantText(send, "a-act-mid", "m-act-mid", ACTIVITY_IMPORTANT_TEXT);
  await page.waitForTimeout(30);

  // 长组（16 项：8 段思考 + 8 个工具）——detail 足够长，桌面/移动都溢出
  for (let k = 0; k < 8; k++) {
    const toolUseId = `toolu-act-long-${k}`;
    let name;
    let input;
    switch (k % 4) {
      case 0:
        name = "Bash";
        input = {
          command: "bun run audit",
          description:
            "Run the comprehensive project audit script covering every nested source directory and printing a detailed dependency graph with cluster labels " +
            k,
        };
        break;
      case 1:
        name = "Read";
        input = {
          file_path:
            "/repo/src/modules/very-long-module-file-name-used-to-force-ticker-overflow-in-collapsed-activity-group-row-with-extra-suffix-for-truncation-check-" +
            k +
            ".ts",
        };
        break;
      case 2:
        name = "Grep";
        input = {
          pattern:
            "veryLongSearchPatternKeywordDesignedToWidenTheTickerSummaryRowWithExtraCharacters" + k,
          path: "src",
        };
        break;
      default:
        name = "Glob";
        input = {
          pattern:
            "packages/very/deeply/nested/workspace/path/**/*.someLongExtensionNameToForceOverflow" +
            k +
            ".{ts,tsx}",
        };
    }
    sendThinkingTokens(send, 120 + k * 13);
    sendAssistantThinkingToolUse(
      send,
      `a-act-long-${k}`,
      `m-act-long-${k}`,
      activityLongReasoning(k),
      toolUseId,
      name,
      input,
    );
    await page.waitForTimeout(30);
    // 最后一个工具不返结果 → 组处于 running（验证运行态 Spinner 分支）
    if (k < 7) {
      sendToolResult(send, `r-act-long-${k}`, `m-r-act-long-${k}`, toolUseId, "ok");
      await page.waitForTimeout(20);
    }
  }

  // 单项活动边界：孤立思考（前后被正文隔开）保持原气泡，不强行成组
  sendAssistantText(send, "a-act-single-break", "m-act-single-break", "单项活动边界：保持原样。");
  await page.waitForTimeout(30);
  sendThinkingTokens(send, 33);
  send({
    type: "assistant",
    uuid: "a-act-single-only",
    message: {
      id: "m-act-single-only",
      role: "assistant",
      content: [{ type: "thinking", thinking: "单独一段思考应保留原气泡。" }],
    },
  });
  await page.waitForTimeout(30);
}

// §6.85 回归夹具：顶层思考+工具活动与子 agent body 子消息（parent_tool_use_id →
// absorbed，留在顶层 thread.messages 但由 AgentContainer 按 bodyIndices 渲染）交错。
// 旧逻辑 absorbed 行会切断 groupable run → 3 个「2 项」碎片组；修复后 hidden 透明 →
// 顶层活动合并为 1 个「6 项」组（短组「2 项」仍独立，Agent 卡本身非活动）。
async function feedActivityAbsorbed(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u-abs", "m-u-abs", "后台起一个子 agent，同时继续主线程检查。");
  await page.waitForTimeout(40);

  // 短组：2 项（思考 + 工具），位于 Agent 之前
  sendThinkingTokens(send, 49);
  sendAssistantThinkingToolUse(
    send,
    "a-abs-short",
    "m-abs-short",
    ACTIVITY_SHORT_REASONING,
    "toolu-abs-short",
    "Bash",
    { command: "pwd", description: "PWD" },
  );
  await page.waitForTimeout(30);
  sendToolResult(send, "r-abs-short", "m-r-abs-short", "toolu-abs-short", "/repo\n");
  await page.waitForTimeout(30);

  // 子 agent 启动（非 groupable，AgentContainer）
  sendToolUse(send, "a-abs-agent", "m-abs-agent", "toolu-abs-agent", "Agent", {
    subagent_type: "Explore",
    description: "后台扫描",
  });
  await page.waitForTimeout(30);
  // 子 agent body 子消息（absorbed）
  send({
    type: "assistant",
    uuid: "a-abs-body-text-1",
    parent_tool_use_id: "toolu-abs-agent",
    message: {
      id: "m-abs-body-text-1",
      role: "assistant",
      content: [{ type: "text", text: "子 agent 工作中" }],
    },
  });
  await page.waitForTimeout(30);

  // 主线程顶层活动 1（思考 + 工具）
  sendThinkingTokens(send, 120);
  sendAssistantThinkingToolUse(
    send,
    "a-abs-top-1",
    "m-abs-top-1",
    "主线程第一段思考。",
    "toolu-abs-top-1",
    "Bash",
    { command: "bun test", description: "Run tests" },
  );
  await page.waitForTimeout(30);
  sendToolResult(send, "r-abs-top-1", "m-r-abs-top-1", "toolu-abs-top-1", "ok");
  await page.waitForTimeout(20);

  // 子 agent body 子消息（absorbed tool-card + result）
  send({
    type: "assistant",
    uuid: "a-abs-body-tool",
    parent_tool_use_id: "toolu-abs-agent",
    message: {
      id: "m-abs-body-tool",
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu-abs-body-1",
          name: "Read",
          input: { file_path: "/repo/body.ts" },
        },
      ],
    },
  });
  send({
    type: "user",
    uuid: "r-abs-body-tool",
    parent_tool_use_id: "toolu-abs-agent",
    message: {
      id: "m-r-abs-body-tool",
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu-abs-body-1", content: "body content" }],
    },
  });
  await page.waitForTimeout(30);

  // 主线程顶层活动 2
  sendThinkingTokens(send, 130);
  sendAssistantThinkingToolUse(
    send,
    "a-abs-top-2",
    "m-abs-top-2",
    "主线程第二段思考。",
    "toolu-abs-top-2",
    "Read",
    { file_path: "/repo/top.ts" },
  );
  await page.waitForTimeout(30);
  sendToolResult(send, "r-abs-top-2", "m-r-abs-top-2", "toolu-abs-top-2", "top");
  await page.waitForTimeout(20);

  // 子 agent body 子消息（absorbed 文本）
  send({
    type: "assistant",
    uuid: "a-abs-body-text-2",
    parent_tool_use_id: "toolu-abs-agent",
    message: {
      id: "m-abs-body-text-2",
      role: "assistant",
      content: [{ type: "text", text: "子 agent 继续" }],
    },
  });
  await page.waitForTimeout(30);

  // 主线程顶层活动 3
  sendThinkingTokens(send, 140);
  sendAssistantThinkingToolUse(
    send,
    "a-abs-top-3",
    "m-abs-top-3",
    "主线程第三段思考。",
    "toolu-abs-top-3",
    "Grep",
    { pattern: "TODO", path: "src" },
  );
  await page.waitForTimeout(30);
  sendToolResult(send, "r-abs-top-3", "m-r-abs-top-3", "toolu-abs-top-3", "src/a.ts:1");
  await page.waitForTimeout(60);
}

async function feedMulti(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u1", "m-u1", "并行探索两个方向");
  await page.waitForTimeout(40);
  for (const n of [1, 2]) {
    sendToolUse(send, `a-agent-${n}`, `m-agent-${n}`, `agent-${n}`, "Agent", {
      subagent_type: "Explore",
      description: `第 ${n} 个并行子 agent 的较长描述用于验证内距与截断`,
    });
    await page.waitForTimeout(200);
    send({
      type: "assistant",
      uuid: `a-agent-body-${n}`,
      parent_tool_use_id: `agent-${n}`,
      message: {
        id: `m-agent-body-${n}`,
        role: "assistant",
        content: [{ type: "text", text: "工作中" }],
      },
    });
    await page.waitForTimeout(200);
  }
}

const geomOf = (page) =>
  page.evaluate(() => {
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        x: b.x,
        y: b.y,
        w: b.width,
        h: b.height,
        right: b.right,
        bottom: b.bottom,
        pad: cs.padding,
        padTop: cs.paddingTop,
        padBottom: cs.paddingBottom,
        padLeft: cs.paddingLeft,
        padRight: cs.paddingRight,
        font: cs.fontSize,
        lh: cs.lineHeight,
        maxH: cs.maxHeight,
        overflowY: cs.overflowY,
        maxW: cs.maxWidth,
        radius: cs.borderRadius,
      };
    };
    const scroller = document.querySelector(".overflow-y-auto.overflow-x-hidden");
    const scs = getComputedStyle(scroller);
    const scRect = scroller.getBoundingClientRect();
    const contentLeft = scRect.left + parseFloat(scs.paddingLeft);
    const contentRight = scRect.right - parseFloat(scs.paddingRight);
    const sub = document.querySelector("button.sub");
    const dot = sub?.querySelector(".dot");
    const name = sub?.querySelector(".subname");
    const chev = sub?.querySelector("[data-shell-icon]");
    const groupRoot = [...document.querySelectorAll("[data-activity-group]")];
    const inkProbe = document.createElement("span");
    inkProbe.style.color = "var(--ink-1)";
    document.body.appendChild(inkProbe);
    const ink1Color = getComputedStyle(inkProbe).color;
    inkProbe.remove();
    const bubbles = [...document.querySelectorAll("[data-chat-bubble]")];
    const markdownEls = [...document.querySelectorAll('[class*="text-body text-on-surface"]')];
    const groupBtn = groupRoot[0]?.querySelector("button[aria-expanded]");
    return {
      scroller: {
        ...r(scroller),
        contentLeft,
        contentRight,
        padLeft: scs.paddingLeft,
        padRight: scs.paddingRight,
      },
      sub: r(sub),
      subWrapper: r(sub?.parentElement),
      dot: r(dot),
      name: r(name),
      chev: r(chev),
      ink1Color,
      groupCount: groupRoot.length,
      legacyToolGroupCount: document.querySelectorAll("[data-tool-group]").length,
      groups: groupRoot.map((g) => {
        const btn = g.querySelector("button[aria-expanded]");
        const controlsId = btn?.getAttribute("aria-controls");
        const controlled = controlsId ? document.getElementById(controlsId) : null;
        const track = g.querySelector("[data-ticker-track]");
        const copies = track ? [...track.children] : [];
        const entries = copies[0] ? [...copies[0].querySelectorAll("[data-ticker-entry]")] : [];
        const trackCs = track ? getComputedStyle(track) : null;
        const badge = btn?.querySelector(":scope > span.rounded-pill");
        const badgeCs = badge ? getComputedStyle(badge) : null;
        return {
          ...r(g),
          expanded: btn?.getAttribute("aria-expanded"),
          ariaLabel: btn?.getAttribute("aria-label"),
          badgeRadius: badgeCs?.borderRadius ?? null,
          text: g.textContent?.slice(0, 120),
          btnText: btn?.textContent?.slice(0, 200),
          embeddedCards: g.querySelectorAll("button[aria-expanded]").length - 1,
          tickerScrolling: track?.getAttribute("data-ticker-scrolling"),
          copies: copies.length,
          secondCopyAriaHidden: copies[1]?.getAttribute("aria-hidden") ?? null,
          entryKinds: entries.map((e) => e.getAttribute("data-ticker-entry")),
          entryTexts: entries.map((e) => (e.textContent || "").trim()),
          entryDetails: entries.map((e) => {
            const spans = [...e.querySelectorAll(":scope > span")];
            return spans[1]?.textContent ?? null;
          }),
          entryColors: entries.map((e) => {
            const spans = [...e.querySelectorAll(":scope > span")];
            return spans.map((s) => getComputedStyle(s).color);
          }),
          animationName: trackCs?.animationName ?? null,
          animationDuration: trackCs?.animationDuration ?? null,
          animationPlayState: trackCs?.animationPlayState ?? null,
          tickerTransform: trackCs?.transform ?? null,
          runningSpinner: Boolean(g.querySelector('[data-tool-status="running"]')),
          controlsId,
          controlledMemberCount: controlled
            ? controlled.querySelectorAll("[data-activity-member]").length
            : 0,
          members: {
            tool: g.querySelectorAll('[data-activity-member="tool"]').length,
            reasoning: g.querySelectorAll('[data-activity-member="reasoning"]').length,
          },
        };
      }),
      bubbles: bubbles.map((b) => ({
        kind: b.getAttribute("data-chat-bubble"),
        text: b.textContent?.slice(0, 24),
        ...r(b),
      })),
      markdowns: markdownEls.map((m) => ({
        ...r(m),
        tag: m.tagName,
        text: m.textContent?.slice(0, 16),
      })),
      h2: r(document.querySelector('[class*="[&_h2]:mt-4"] h2')),
      preCode: r(document.querySelector("pre code")),
      toolCards: [...document.querySelectorAll("[data-tool-position]")].map((root) => {
        const inner = root.firstElementChild?.firstElementChild;
        const ics = inner ? getComputedStyle(inner) : null;
        const headerBtn = root.querySelector("button[aria-expanded]");
        const hcs = headerBtn ? getComputedStyle(headerBtn) : null;
        const hRect = headerBtn?.getBoundingClientRect();
        const rcs = getComputedStyle(root);
        return {
          pos: root.getAttribute("data-tool-position"),
          text: (root.textContent || "").slice(0, 160),
          rootPadTop: rcs.paddingTop,
          rootPadBottom: rcs.paddingBottom,
          cardPadLeft: ics?.paddingLeft ?? null,
          cardPadTop: ics?.paddingTop ?? null,
          headerPadLeft: hcs?.paddingLeft ?? null,
          headerPadRight: hcs?.paddingRight ?? null,
          headerPadTop: hcs?.paddingTop ?? null,
          headerPadBottom: hcs?.paddingBottom ?? null,
          headerH: hRect ? +hRect.height.toFixed(1) : null,
          radii: [
            ics?.borderTopLeftRadius,
            ics?.borderTopRightRadius,
            ics?.borderBottomRightRadius,
            ics?.borderBottomLeftRadius,
          ],
          borders: [
            ics?.borderTopWidth,
            ics?.borderRightWidth,
            ics?.borderBottomWidth,
            ics?.borderLeftWidth,
          ],
        };
      }),
      soloTool: !!document.querySelector('button[aria-expanded*="false"]'),
      allButtons: [...document.querySelectorAll("button")].map((b) =>
        (b.textContent || "").slice(0, 50),
      ),
      denialBanners: (document.body.innerText.match(/Blocked by safety classifier/g) || []).length,
      groupBtn: r(groupBtn),
    };
  });

const browser = await chromium.launch();
try {
  for (const [label, opts, expect] of [
    [
      "mobile",
      {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        locale: "zh-CN",
      },
      {
        scrollerPad: 16,
        entryPadX: 12,
        entryPadY: 8,
        bodyFont: "17px",
        bodyLh: "22px",
        h2Font: "20px",
      },
    ],
    [
      "desktop",
      { viewport: { width: 1400, height: 900 }, locale: "zh-CN" },
      {
        scrollerPad: 20,
        entryPadX: 10,
        entryPadY: 6,
        bodyFont: "13px",
        bodyLh: "16px",
        h2Font: "15px",
      },
    ],
  ]) {
    // ---- single agent / tools / bubbles ----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.single);
      await feedSingle(page, s);
      await page.waitForTimeout(1000);
      let g = await geomOf(page);
      const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;

      check(
        `${label}: 滚动器水平内距 ${expect.scrollerPad}px`,
        parseFloat(g.scroller.padLeft) === expect.scrollerPad &&
          parseFloat(g.scroller.padRight) === expect.scrollerPad,
        g.scroller,
      );

      // ① 子 agent 单分支头行
      check(`${label}: sub 按钮内距 10px 16px`, g.sub?.pad === "10px 16px", g.sub);
      check(`${label}: sub 圆点 8×8`, near(g.dot?.w, 8) && near(g.dot?.h, 8), g.dot);
      check(`${label}: sub dot→name 间距 10px`, near(g.name.x - g.dot.right, 10, 2), {
        dotRight: g.dot?.right,
        nameX: g.name?.x,
      });
      check(`${label}: sub 按钮左缘=内容左缘`, near(g.sub.x, g.scroller.contentLeft, 1), {
        subX: g.sub?.x,
        contentLeft: g.scroller.contentLeft,
      });
      check(`${label}: sub 箭头距按钮右缘 ≥16px`, g.sub.right - g.chev.right >= 15, {
        gap: g.sub?.right - g.chev?.right,
      });

      // ② 工具聚合
      check(
        `${label}: 断言三块工具组（4 连 + 2 连 + 混合链 2 连）`,
        g.groupCount === 3,
        g.groups.map((x) => x.text),
      );
      const big = g.groups.find((x) => x.btnText?.startsWith("4 个工具"));
      check(
        `${label}: 4 连组默认折叠 + 摘要文案`,
        big?.expanded === "false" &&
          big.btnText?.startsWith("4 个工具") &&
          big.entryKinds?.length === 4 &&
          big.entryKinds?.every((k) => k === "tool") &&
          big.entryTexts?.some((t) => t.includes("读取") && t.includes("index.ts")) &&
          big.entryTexts?.some((t) => t.includes("终端") && t.includes("List source files")) &&
          big.entryTexts?.some((t) => t.includes("搜索") && t.includes("TODO")) &&
          big.entryTexts?.some((t) => t.includes("读取") && t.includes("app.ts")),
        big,
      );
      check(`${label}: 折叠态高 < 80px`, big?.h < 80, big?.h);
      check(`${label}: 折叠态内无展开卡`, big?.embeddedCards === 0, big?.embeddedCards);
      const g2 = g.groups.find(
        (x) => x.text?.startsWith("2 个工具") && x.text?.includes("文件匹配"),
      );
      check(`${label}: 2 连组独立成组`, g2?.expanded === "false" && g2?.text?.includes("读取"), g2);
      const mixGroup = g.groups.find(
        (x) => x.text?.startsWith("2 个工具") && x.text?.includes("搜索"),
      );
      check(
        `${label}: 混合链内两个成功工具成组（待审批/错误不入组）`,
        mixGroup?.expanded === "false" && mixGroup?.text?.includes("读取"),
        mixGroup,
      );
      // 单个 Bash / 错误 Read 仍为原独立卡
      check(
        `${label}: 单工具与错误工具不聚合（原卡仍在）`,
        g.allButtons.some((t) => t.includes("Solo echo")) &&
          g.allButtons.some((t) => t.includes("ENOENT") || t.includes("nope.ts")),
        g.allButtons,
      );
      const pd1 = g.toolCards.find(
        (c) => c.text.includes("Denied cmd") || c.text.includes("rm -rf x"),
      );
      const pd2 = g.toolCards.find((c) => c.text.includes("secret.txt"));
      check(
        `${label}: 两张 permissionDenied 卡独立可见（不被聚合）`,
        Boolean(pd1 && pd2 && pd1 !== pd2 && pd1.pos === "solo" && pd2.pos === "solo"),
        { pd1, pd2 },
      );
      // 混合链（同一 assistant 消息 4 工具）被组隔开的独立卡按可见邻接重算为 solo
      const mixPending = g.toolCards.find((c) => c.text.includes("Mix pending cmd"));
      const mixError = g.toolCards.find((c) => c.text.includes("mix-error.ts"));
      const soloOk = (card) =>
        card &&
        card.pos === "solo" &&
        card.rootPadTop === "6px" &&
        card.rootPadBottom === "6px" &&
        card.radii.every((x) => x === "14px") &&
        card.borders.every((x) => x === "1px");
      check(
        `${label}: 混合链待审批卡（组前）重算为 solo 全圆角四边框`,
        soloOk(mixPending),
        mixPending,
      );
      check(`${label}: 混合链错误卡（组后）重算为 solo 全圆角四边框`, soloOk(mixError), mixError);

      // 展开 4 连组
      await page.locator("[data-activity-group] button[aria-expanded]").first().click();
      await page.waitForTimeout(300);
      const gEx = await geomOf(page);
      const bigEx = gEx.groups.find((x) => x.text?.startsWith("4 个工具"));
      check(`${label}: 点击后 aria-expanded=true`, bigEx?.expanded === "true", bigEx?.expanded);
      check(`${label}: 展开后渲染 4 张内嵌卡`, bigEx?.embeddedCards === 4, bigEx?.embeddedCards);
      check(`${label}: 展开后高度显著增加`, bigEx?.h > 150, bigEx?.h);
      const exChrome = await page.evaluate(() => {
        const g = document.querySelector("[data-activity-group]");
        const btn = g?.querySelector("button[aria-expanded]");
        const wrap = g?.firstElementChild;
        const body = btn?.getAttribute("aria-controls")
          ? document.getElementById(btn.getAttribute("aria-controls"))
          : null;
        const cs = (el) => (el ? getComputedStyle(el) : null);
        return {
          wrapBorder: cs(wrap)?.borderTopWidth,
          wrapBg: cs(wrap)?.backgroundColor,
          btnBorder: cs(btn)?.borderTopWidth,
          btnRadius: cs(btn)?.borderRadius,
          bodyBorder: cs(body)?.borderTopWidth,
        };
      });
      check(
        `${label}: 展开态无外框双框（摘要行自成卡、成员列无外框）`,
        exChrome.btnBorder === "1px" &&
          exChrome.btnRadius === "14px" &&
          exChrome.wrapBorder === "0px" &&
          exChrome.bodyBorder === "0px" &&
          exChrome.wrapBg === "rgba(0, 0, 0, 0)",
        exChrome,
      );
      await page.locator("[data-activity-group] button[aria-expanded]").first().click();
      await page.waitForTimeout(200);
      const gCol = await geomOf(page);
      check(
        `${label}: 再点收起`,
        gCol.groups.find((x) => x.text?.startsWith("4 个工具"))?.expanded === "false",
        gCol.groups[0],
      );

      // ③④ 气泡
      const userB = g.bubbles.find((b) => b.kind === "user");
      const aiB = g.bubbles.filter((b) => b.kind === "assistant");
      const contentW = g.scroller.contentRight - g.scroller.contentLeft;
      check(`${label}: 用户气泡全宽（不再 90% 收窄）`, userB && near(userB.w, contentW, 1), {
        w: userB?.w,
        contentW,
      });
      check(`${label}: 用户气泡右缘=内容右缘`, near(userB.right, g.scroller.contentRight, 1), {
        right: userB?.right,
        contentRight: g.scroller.contentRight,
      });
      check(
        `${label}: 用户气泡保留 max-h/滚动`,
        userB.maxH !== "none" && userB.overflowY === "auto",
        { maxH: userB?.maxH, oy: userB?.overflowY },
      );
      check(
        `${label}: AI 气泡全宽（长文）`,
        aiB.some((b) => near(b.w, contentW, 1)),
        aiB.map((b) => ({ w: b.w, text: b.text })),
      );
      check(
        `${label}: 全部 AI 气泡无 max-h + 不裁切`,
        aiB.every((b) => b.maxH === "none" && b.overflowY === "visible"),
        aiB.map((b) => ({ maxH: b.maxH, oy: b.overflowY })),
      );
      check(`${label}: 气泡左缘=内容左缘`, near(aiB[0].x, g.scroller.contentLeft, 1), {
        x: aiB[0]?.x,
        left: g.scroller.contentLeft,
      });
      check(
        `${label}: 气泡圆角 card 20 + 尾角 thumb 10`,
        userB.radius.startsWith("20px") &&
          userB.radius.endsWith("10px") &&
          aiB[0].radius.startsWith("20px") &&
          aiB[0].radius.endsWith("10px"),
        { u: userB.radius, a: aiB[0].radius },
      );
      check(
        `${label}: 气泡内距单源 ${expect.entryPadY}/${expect.entryPadX}（用户与 AI 一致）`,
        near(parseFloat(userB.padLeft), expect.entryPadX) &&
          near(parseFloat(userB.padRight), expect.entryPadX) &&
          near(parseFloat(userB.padTop), expect.entryPadY) &&
          near(parseFloat(userB.padBottom), expect.entryPadY) &&
          aiB[0].pad === userB.pad,
        { u: userB.pad, a: aiB[0].pad, expect },
      );
      // 条目内距单源覆盖其余消费点：独立工具卡折叠头按钮 + 活动组摘要按钮（同 entryPadX/Y）。
      // 工具卡外卡自身不再带内距（padded CollapsibleSection 单盒承担，避免 touch 下
      // 外层 padding + 44px min-h 头部叠加导致上下留白远大于左右）。
      const firstCard = g.toolCards[0];
      check(
        `${label}: 工具卡折叠头按钮内距单源 ${expect.entryPadY}/${expect.entryPadX}（外卡无内距）`,
        near(parseFloat(firstCard?.headerPadLeft), expect.entryPadX) &&
          near(parseFloat(firstCard?.headerPadRight), expect.entryPadX) &&
          near(parseFloat(firstCard?.headerPadTop), expect.entryPadY) &&
          near(parseFloat(firstCard?.headerPadBottom), expect.entryPadY) &&
          near(parseFloat(firstCard?.cardPadLeft), 0) &&
          near(parseFloat(firstCard?.cardPadTop), 0) &&
          (label === "mobile" ? firstCard?.headerH >= 44 : firstCard?.headerH < 44),
        firstCard,
      );
      check(
        `${label}: 活动组摘要按钮内距单源 ${expect.entryPadY}/${expect.entryPadX}`,
        near(parseFloat(g.groupBtn?.padLeft), expect.entryPadX) &&
          near(parseFloat(g.groupBtn?.padRight), expect.entryPadX) &&
          near(parseFloat(g.groupBtn?.padTop), expect.entryPadY) &&
          near(parseFloat(g.groupBtn?.padBottom), expect.entryPadY),
        g.groupBtn,
      );

      // ⑤ 字阶
      const md = g.markdowns[0];
      check(
        `${label}: 聊天正文 ${expect.bodyFont}/${expect.bodyLh}`,
        md?.font === expect.bodyFont && md?.lh === expect.bodyLh,
        md,
      );
      check(`${label}: h2 ${expect.h2Font}`, g.h2?.font === expect.h2Font, g.h2);
      check(
        `${label}: 代码块 pre code 保持 12px/1.6（不被行内 code 字阶泄漏）`,
        g.preCode?.font === "12px" &&
          near(parseFloat(g.preCode.lh) / parseFloat(g.preCode.font), 1.6, 0.02),
        g.preCode,
      );

      await ctx.close();
    }

    // ---- multi agent branch ----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.multi);
      await feedMulti(page, s);
      await page.waitForTimeout(900);
      const g = await geomOf(page);
      const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;
      const wrapperPadLeft = parseFloat(g.subWrapper?.padLeft);
      check(
        `${label}: 多 agent 外层水平内距 ${expect.scrollerPad}px`,
        wrapperPadLeft === expect.scrollerPad,
        g.subWrapper,
      );
      check(`${label}: 多 agent 计数条按钮内距 10px 16px`, g.sub?.pad === "10px 16px", g.sub);
      check(`${label}: 多 agent 圆点 8×8`, near(g.dot?.w, 8) && near(g.dot?.h, 8), g.dot);
      check(`${label}: 多 agent dot→name 间距 10px`, near(g.name.x - g.dot.right, 10, 2), {
        dotRight: g.dot?.right,
        nameX: g.name?.x,
      });
      check(`${label}: 多 agent 文字不贴卡缘（name 左距按钮 ≥32px）`, g.name.x - g.sub.x >= 32, {
        nameX: g.name?.x,
        subX: g.sub?.x,
      });
      check(`${label}: 多 agent 箭头距按钮右缘 ≥16px`, g.sub.right - g.chev.right >= 15, {
        gap: g.sub.right - g.chev?.right,
      });
      check(
        `${label}: 多 agent 计数文案含总数`,
        (g.sub?.text || g.subWrapper?.text || "").length >= 0 &&
          g.allButtons.some((t) => t.includes("2")),
        g.allButtons,
      );
      // 展开列表 slist
      await page.locator("button.sub").first().click();
      await page.waitForTimeout(250);
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".slist .subrow")].map((el) => {
          const b = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const dot = el.querySelector(".dot");
          const dr = dot?.getBoundingClientRect();
          return {
            x: b.x,
            right: b.right,
            pad: cs.padding,
            dotW: dr?.width,
            dotH: dr?.height,
            text: (el.textContent || "").slice(0, 30),
          };
        }),
      );
      check(
        `${label}: 多 agent 展开列表 2 行 + subrow 内距/dot`,
        rows.length === 2 &&
          rows.every((r) => r.pad === "10px 16px" && near(r.dotW, 8) && near(r.dotH, 8)),
        rows,
      );

      await ctx.close();
    }

    // ---- activity group (reasoning + tools) ad-board ----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.activity);
      await feedActivity(page, s);
      await page.waitForTimeout(1000);
      const g = await geomOf(page);
      const shortGroup = g.groups.find((x) => x.btnText?.startsWith("2 项"));
      const longGroup = g.groups.find((x) => x.btnText?.startsWith("16 项"));
      check(
        `${label}: 活动组两个（短组 2 项 + 长组 16 项），重要正文不跨组`,
        g.groupCount === 2 && Boolean(shortGroup) && Boolean(longGroup),
        g.groups.map((x) => x.btnText),
      );
      check(
        `${label}: 活动组无 legacy data-tool-group 根`,
        g.legacyToolGroupCount === 0,
        g.legacyToolGroupCount,
      );
      check(
        `${label}: 摘要按钮 aria-label 含数量+动作，运行组长组含「运行中」`,
        shortGroup?.ariaLabel?.includes("2 项") &&
          shortGroup?.ariaLabel?.includes("展开") &&
          longGroup?.ariaLabel?.includes("16 项") &&
          longGroup?.ariaLabel?.includes("运行中") &&
          longGroup?.ariaLabel?.includes("展开"),
        { short: shortGroup?.ariaLabel, long: longGroup?.ariaLabel },
      );
      check(
        `${label}: 数量 badge rounded-pill`,
        shortGroup?.badgeRadius === "999px" && longGroup?.badgeRadius === "999px",
        { short: shortGroup?.badgeRadius, long: longGroup?.badgeRadius },
      );
      const allTickerColors = [
        ...(shortGroup?.entryColors ?? []),
        ...(longGroup?.entryColors ?? []),
      ].flat();
      check(
        `${label}: ticker label/detail 均为 ink-1（AA 对比度）`,
        allTickerColors.length > 0 && allTickerColors.every((c) => c === g.ink1Color),
        { ink1: g.ink1Color, sample: allTickerColors.slice(0, 4) },
      );
      check(
        `${label}: 短组折叠态无溢出（单份/无动画/顺序 reasoning+tool）`,
        shortGroup?.expanded === "false" &&
          shortGroup?.tickerScrolling === "false" &&
          shortGroup?.copies === 1 &&
          shortGroup?.animationName === "none" &&
          shortGroup?.entryKinds?.join(",") === "reasoning,tool" &&
          shortGroup?.members?.reasoning === 0 &&
          shortGroup?.members?.tool === 0,
        shortGroup,
      );
      check(
        `${label}: 短组摘要含「思考中 N tokens」与工具 detail`,
        shortGroup?.entryTexts?.some((t) => t.includes("思考中") && t.includes("49 tokens")) &&
          shortGroup?.entryTexts?.some((t) => t.includes("终端") && t.includes("PWD")),
        shortGroup?.entryTexts,
      );
      check(
        `${label}: 长组折叠态溢出滚动（双份/第二份 aria-hidden/动画运行）`,
        longGroup?.expanded === "false" &&
          longGroup?.tickerScrolling === "true" &&
          longGroup?.copies === 2 &&
          longGroup?.secondCopyAriaHidden === "true" &&
          longGroup?.animationName === "activity-ticker" &&
          parseFloat(longGroup?.animationDuration) > 0 &&
          longGroup?.animationPlayState === "running" &&
          longGroup?.entryKinds?.filter((k) => k === "reasoning").length === 8 &&
          longGroup?.entryKinds?.filter((k) => k === "tool").length === 8,
        longGroup,
      );
      check(
        `${label}: 长组摘要含思考与截断后的工具 detail（describeToolCall 单源）`,
        longGroup?.entryTexts?.some((t) => t.includes("思考中") && t.includes("120 tokens")) &&
          longGroup?.entryTexts?.some(
            (t) => t.includes("终端") && t.includes("comprehensive project audit"),
          ) &&
          longGroup?.entryTexts?.some((t) => t.includes("…")),
        longGroup?.entryTexts,
      );
      const truncatedDetails = (longGroup?.entryDetails ?? []).filter(
        (d) => typeof d === "string" && d.endsWith("…"),
      );
      check(
        `${label}: 工具 detail 精确 96 字符 + …（97 字符）`,
        truncatedDetails.length > 0 &&
          truncatedDetails.every((d) => d.length === 97 && d.slice(0, -1).length === 96),
        truncatedDetails.map((d) => d.length),
      );
      check(
        `${label}: 折叠态单行高度短/长组一致且 <80px`,
        Math.abs(shortGroup.h - longGroup.h) <= 1 && longGroup.h < 80,
        { shortH: shortGroup?.h, longH: longGroup?.h },
      );
      check(
        `${label}: 运行态 Spinner（长组末工具未返回）+ 短组无 Spinner`,
        longGroup?.runningSpinner === true && shortGroup?.runningSpinner === false,
        { short: shortGroup?.runningSpinner, long: longGroup?.runningSpinner },
      );
      const collapsedBody = await page.evaluate(() => document.body.innerText);
      check(
        `${label}: 折叠态不展开思考正文（正文仅展开可见）`,
        !collapsedBody.includes(ACTIVITY_SHORT_REASONING) && !collapsedBody.includes("第 1 段思考"),
        { hasShort: collapsedBody.includes(ACTIVITY_SHORT_REASONING) },
      );
      const importantVisible = await page.evaluate(
        (text) =>
          [...document.querySelectorAll('[data-chat-bubble="assistant"]')].some((b) =>
            (b.textContent || "").includes(text),
          ),
        ACTIVITY_IMPORTANT_TEXT,
      );
      check(`${label}: 重要正文气泡未被聚合并吞掉`, importantVisible === true);
      const singleReasoningVisible = await page.evaluate(() =>
        [...document.querySelectorAll('[data-chat-bubble="assistant"]')].some((b) => {
          const text = b.textContent || "";
          return text.includes("思考中") && text.includes("33 tokens");
        }),
      );
      check(`${label}: 孤立单条思考保持原气泡（不成组）`, singleReasoningVisible === true);

      const playStateOfLong = () =>
        page.evaluate(() => {
          const btn = [
            ...document.querySelectorAll("[data-activity-group] button[aria-expanded]"),
          ].find((b) => (b.textContent || "").startsWith("16 项"));
          const track = btn?.querySelector("[data-ticker-track]");
          return track ? getComputedStyle(track).animationPlayState : null;
        });
      if (label === "desktop") {
        const longBtnHover = page
          .locator("[data-activity-group] button[aria-expanded]")
          .filter({ hasText: "16 项" })
          .first();
        await longBtnHover.hover();
        await page.waitForTimeout(80);
        check(`${label}: 长组 ticker 桌面悬停暂停`, (await playStateOfLong()) === "paused", {
          state: await playStateOfLong(),
        });
        await page.mouse.move(2, 2);
        await page.waitForTimeout(80);
        check(`${label}: 移开后 ticker 恢复滚动`, (await playStateOfLong()) === "running", {
          state: await playStateOfLong(),
        });
      }

      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(60);
      const gRm = await geomOf(page);
      const longRm = gRm.groups.find((x) => x.btnText?.startsWith("16 项"));
      check(
        `${label}: prefers-reduced-motion 下 ticker 动画关闭且静止`,
        longRm?.tickerScrolling === "true" &&
          longRm?.animationName === "none" &&
          longRm?.tickerTransform === "none",
        { name: longRm?.animationName, transform: longRm?.tickerTransform },
      );
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForTimeout(60);

      const flip = await page.evaluate(async () => {
        const g = [...document.querySelectorAll("[data-activity-group]")].find((el) =>
          (el.textContent || "").startsWith("2 项"),
        );
        const track = g?.querySelector("[data-ticker-track]");
        if (!g || !track) return null;
        const before = track.getAttribute("data-ticker-scrolling");
        g.style.width = "160px";
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
        const narrow = track.getAttribute("data-ticker-scrolling");
        const narrowCopies = track.children.length;
        g.style.width = "";
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
        const restored = track.getAttribute("data-ticker-scrolling");
        return { before, narrow, narrowCopies, restored };
      });
      check(
        `${label}: ResizeObserver 翻转（窄→溢出双份滚动，恢复→单份静止）`,
        flip?.before === "false" &&
          flip?.narrow === "true" &&
          flip?.narrowCopies === 2 &&
          flip?.restored === "false",
        flip,
      );

      await page.evaluate(() => {
        const btn = [
          ...document.querySelectorAll("[data-activity-group] button[aria-expanded]"),
        ].find((b) => (b.getAttribute("aria-label") || "").includes("2 项"));
        btn?.focus();
      });
      await page.keyboard.press("Shift");
      await page.waitForTimeout(30);
      const focusRing = await page.evaluate(() => {
        const btn = document.activeElement;
        if (!btn) return null;
        const cs = getComputedStyle(btn);
        return {
          isGroupButton: btn.matches("[data-activity-group] button[aria-expanded]"),
          focusVisible: btn.matches(":focus-visible"),
          outlineStyle: cs.outlineStyle,
          outlineWidth: cs.outlineWidth,
          outlineOffset: cs.outlineOffset,
        };
      });
      check(
        `${label}: 摘要按钮键盘焦点环 2px / offset -2px`,
        focusRing?.isGroupButton === true &&
          focusRing?.focusVisible === true &&
          focusRing?.outlineStyle === "solid" &&
          focusRing?.outlineWidth === "2px" &&
          focusRing?.outlineOffset === "-2px",
        focusRing,
      );
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });

      // 短组展开 / 收起
      const shortBtn = page
        .locator("[data-activity-group] button[aria-expanded]")
        .filter({ hasText: "2 项" })
        .first();
      await shortBtn.click();
      await page.waitForTimeout(300);
      let shortEx = (await geomOf(page)).groups.find((x) => x.btnText?.startsWith("2 项"));
      check(
        `${label}: 短组展开显示 reasoning + tool 两名成员`,
        shortEx?.expanded === "true" &&
          shortEx?.ariaLabel?.includes("2 项") &&
          shortEx?.ariaLabel?.includes("收起") &&
          shortEx?.members?.reasoning === 1 &&
          shortEx?.members?.tool === 1 &&
          shortEx?.controlledMemberCount === 2 &&
          shortEx?.tickerScrolling === "false" &&
          shortEx?.copies === 1 &&
          shortEx?.animationName === "none",
        shortEx,
      );
      const shortMemberTexts = await page
        .locator("[data-activity-group] [data-activity-member]")
        .allTextContents();
      check(
        `${label}: 短组展开显示完整思考文本与 tokens`,
        shortMemberTexts.length === 2 &&
          shortMemberTexts.some(
            (t) =>
              t.includes("思考中") &&
              t.includes("49 tokens") &&
              t.includes(ACTIVITY_SHORT_REASONING),
          ),
        shortMemberTexts.map((t) => t.slice(0, 100)),
      );
      const shortReasoningCompat = await page.evaluate(() => {
        const member = document.querySelector(
          '[data-activity-group] [data-activity-member="reasoning"]',
        );
        const bubble = member?.querySelector('[data-chat-bubble="assistant"]');
        const labels = [...(member?.querySelectorAll("button") ?? [])].map(
          (b) => b.getAttribute("aria-label") || "",
        );
        return {
          hasBubble: Boolean(bubble),
          longPressBound: bubble?.hasAttribute("data-long-press-row") ?? false,
          copyButton: labels.includes("复制"),
          expandButton: labels.includes("展开"),
        };
      });
      check(
        `${label}: 展开思考成员复用原气泡交互（data-chat-bubble/长按/复制，无整条展开）`,
        shortReasoningCompat.hasBubble &&
          shortReasoningCompat.longPressBound &&
          shortReasoningCompat.copyButton &&
          !shortReasoningCompat.expandButton,
        shortReasoningCompat,
      );
      await shortBtn.click();
      await page.waitForTimeout(250);
      shortEx = (await geomOf(page)).groups.find((x) => x.btnText?.startsWith("2 项"));
      check(
        `${label}: 短组再点收起回折叠无成员`,
        shortEx?.expanded === "false" &&
          shortEx?.members?.reasoning === 0 &&
          shortEx?.members?.tool === 0 &&
          shortEx?.tickerScrolling === "false",
        shortEx,
      );

      // 长组展开 / 收起
      const longBtn = page
        .locator("[data-activity-group] button[aria-expanded]")
        .filter({ hasText: "16 项" })
        .first();
      await longBtn.click();
      await page.waitForTimeout(350);
      let longEx = (await geomOf(page)).groups.find((x) => x.btnText?.startsWith("16 项"));
      check(
        `${label}: 长组展开显示 16 名成员且停止滚动（单份/无动画）`,
        longEx?.expanded === "true" &&
          longEx?.members?.reasoning === 8 &&
          longEx?.members?.tool === 8 &&
          longEx?.controlledMemberCount === 16 &&
          longEx?.tickerScrolling === "false" &&
          longEx?.copies === 1 &&
          longEx?.animationName === "none" &&
          longEx?.h > longGroup.h + 100,
        longEx,
      );
      const longReasoningMembers = await page
        .locator('[data-activity-group] [data-activity-member="reasoning"]')
        .allTextContents();
      check(
        `${label}: 展开的 8 条思考显示完整正文（不被截断）`,
        longReasoningMembers.length === 8 &&
          longReasoningMembers.every((t) => t.includes(ACTIVITY_LONG_DETAIL_END)) &&
          longReasoningMembers[0]?.includes(activityLongReasoning(0)),
        {
          count: longReasoningMembers.length,
          first: longReasoningMembers[0]?.slice(0, 120),
        },
      );
      await longBtn.click();
      await page.waitForTimeout(300);
      longEx = (await geomOf(page)).groups.find((x) => x.btnText?.startsWith("16 项"));
      check(
        `${label}: 长组再点收起恢复滚动（双份/动画/无成员）`,
        longEx?.expanded === "false" &&
          longEx?.tickerScrolling === "true" &&
          longEx?.copies === 2 &&
          longEx?.animationName === "activity-ticker" &&
          longEx?.members?.reasoning === 0 &&
          longEx?.members?.tool === 0,
        longEx,
      );

      await ctx.close();
    }

    // ---- live absorbed 透明（§6.85：absorbed 子 agent body 不切断活动组）----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.activityAbsorbed);
      await feedActivityAbsorbed(page, s);
      // 按结构等组与 Agent body 就绪（不依赖计数文案/固定等待）：
      // 短组 = reasoning+tool 2 项；主组 = 3 思考 + 3 工具（首份 ticker 条目，不数滚动副本）。
      const ready = await page
        .waitForFunction(
          () => {
            const groups = [...document.querySelectorAll("[data-activity-group]")];
            const firstCopyKinds = (g) => {
              const first = g.querySelector("[data-ticker-track]")?.children[0];
              return first
                ? [...first.querySelectorAll("[data-ticker-entry]")].map((e) =>
                    e.getAttribute("data-ticker-entry"),
                  )
                : [];
            };
            const kinds = groups.map(firstCopyKinds);
            const hasAgentBody = Boolean(document.querySelector("[data-agent-body]"));
            return (
              groups.length === 2 &&
              hasAgentBody &&
              kinds.some((k) => k.join(",") === "reasoning,tool") &&
              kinds.some(
                (k) =>
                  k.filter((x) => x === "reasoning").length === 3 &&
                  k.filter((x) => x === "tool").length === 3,
              )
            );
          },
          null,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false);
      const g = await geomOf(page);
      const shortGroup = g.groups.find((x) => x.entryKinds?.join(",") === "reasoning,tool");
      const mainGroup = g.groups.find(
        (x) =>
          x.entryKinds?.filter((k) => k === "reasoning").length === 3 &&
          x.entryKinds?.filter((k) => k === "tool").length === 3,
      );
      check(
        `${label}: absorbed 交错下顶层活动合并为 2 组（1 短组 + 1 个 6 成员大组，非碎片×3）`,
        ready && g.groups.length === 2 && Boolean(shortGroup) && Boolean(mainGroup),
        g.groups.map((x) => x.btnText),
      );
      check(
        `${label}: 大组 = 3 思考 + 3 工具（成员只有顶层活动，不含 absorbed 子消息）`,
        mainGroup?.entryKinds?.filter((k) => k === "reasoning").length === 3 &&
          mainGroup?.entryKinds?.filter((k) => k === "tool").length === 3,
        { kinds: mainGroup?.entryKinds },
      );
      check(
        `${label}: 活动组不含 absorbed 子消息的 Read（top.ts 在组内、body.ts 不在）`,
        (mainGroup?.entryTexts ?? []).some((t) => t.includes("top.ts")) &&
          (mainGroup?.entryTexts ?? []).every((t) => !t.includes("body.ts")),
        mainGroup?.entryTexts,
      );
      const agentBody = await page.evaluate(() => {
        const bodies = [...document.querySelectorAll("[data-agent-body]")];
        const text = bodies.map((b) => b.innerText).join("\n");
        return {
          bodyCount: bodies.length,
          hasBodyText: text.includes("子 agent 工作中") && text.includes("子 agent 继续"),
          // 折叠态 tool card 只显示 detail（ReadToolUI.detail = path basename）。
          hasBodyCard: text.includes("body.ts"),
        };
      });
      check(
        `${label}: absorbed 子消息仍在 AgentContainer body 内渲染（顶层不计入活动组）`,
        agentBody.bodyCount === 1 && agentBody.hasBodyText && agentBody.hasBodyCard,
        agentBody,
      );
      await ctx.close();
    }

    // ---- MCP activity group（§6.74：MCP App + 通用 MCP 入折叠）----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.activityMcp);
      await feedActivityMcp(page, s);
      await page.waitForTimeout(900);
      const g = await geomOf(page);
      const group = g.groups[0];
      check(
        `${label}: MCP 连续工具折叠为一组（MCP App + 通用 MCP 同口径）`,
        g.groupCount === 1 &&
          group?.btnText?.startsWith("3 个工具") &&
          group?.expanded === "false" &&
          group?.entryKinds?.join(",") === "tool,tool,tool" &&
          g.toolCards.length === 0,
        { groups: g.groups.map((x) => x.btnText), group, toolCards: g.toolCards.length },
      );
      check(
        `${label}: MCP ticker detail 与卡片同源（结构化内容 slug/branch + 通用 server/tool）`,
        group?.entryDetails?.join(",") === "arch,main,other/search" &&
          group?.entryTexts?.some((t) => t.includes("Wiki") && t.includes("arch")) &&
          group?.entryTexts?.some((t) => t.includes("Git 变更") && t.includes("main")) &&
          group?.entryTexts?.some((t) => t.includes("MCP") && t.includes("other/search")),
        { details: group?.entryDetails, texts: group?.entryTexts },
      );
      const collapsedIframes = await page.locator("[data-activity-group] iframe").count();
      check(`${label}: MCP 折叠态不挂载卡片 iframe`, collapsedIframes === 0, collapsedIframes);

      await page.locator("[data-activity-group] button[aria-expanded]").first().click();
      await page.waitForFunction(
        () => document.querySelectorAll('[data-activity-member="tool"] iframe').length >= 2,
        null,
        { timeout: 5000 },
      );
      const expanded = await geomOf(page);
      const groupEx = expanded.groups[0];
      check(
        `${label}: MCP 组展开为 3 张成员卡（摘要停止滚动）`,
        groupEx?.expanded === "true" &&
          groupEx?.members?.tool === 3 &&
          groupEx?.controlledMemberCount === 3 &&
          groupEx?.tickerScrolling === "false",
        groupEx,
      );
      const mcpMembers = await page.evaluate(() =>
        [...document.querySelectorAll('[data-activity-member="tool"]')].map((el) => ({
          text: (el.textContent || "").slice(0, 200),
          iframes: el.querySelectorAll("iframe").length,
        })),
      );
      check(
        `${label}: MCP App 成员保留结构化卡 iframe 且普通 MCP 成员回退原卡`,
        mcpMembers.length === 3 &&
          mcpMembers.filter((m) => m.iframes === 1).length === 2 &&
          mcpMembers.some((m) => m.text.includes("other/search")),
        mcpMembers,
      );
      await page.locator("[data-activity-group] button[aria-expanded]").first().click();
      await page.waitForTimeout(300);
      const recollapsed = (await geomOf(page)).groups[0];
      const recollapsedIframes = await page.locator("[data-activity-group] iframe").count();
      check(
        `${label}: MCP 组再点收起回折叠（成员与 iframe 卸载）`,
        recollapsed?.expanded === "false" &&
          recollapsed?.members?.tool === 0 &&
          recollapsedIframes === 0,
        { recollapsed, recollapsedIframes },
      );
      await ctx.close();
    }

    // ---- compact block + file-history system bubble entry padding ----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.entrypad);
      await feedEntryPad(page, s);
      const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;
      const g = await page.evaluate(() => {
        const textRect = (el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            const txt = node.textContent?.trim() ?? "";
            // 跳过折叠箭头字形，量标题行本身（否则测的是 ▸ 的几何）。
            if (!txt || txt === "▸" || txt === "▾") continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const rect = range.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) return rect;
          }
          return null;
        };
        const measure = (card, btn) => {
          if (!card || !btn) return null;
          const cr = card.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          const tr = textRect(btn);
          const cs = getComputedStyle(card);
          const bs = getComputedStyle(btn);
          return {
            cardH: +cr.height.toFixed(1),
            btnH: +br.height.toFixed(1),
            cardPad: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) =>
              parseFloat(v),
            ),
            btnPad: [bs.paddingTop, bs.paddingRight, bs.paddingBottom, bs.paddingLeft].map((v) =>
              parseFloat(v),
            ),
            textTop: tr ? +(tr.y - cr.y).toFixed(1) : null,
            textBottom: tr ? +(cr.bottom - (tr.y + tr.height)).toFixed(1) : null,
            // 折叠头按钮内（行盒）居中对称：assistant 气泡可能还有流式占位等兄弟内容，
            // 用卡片底算 bottom 会把兄弟高度误算成留白。
            textGapTop: tr ? +(tr.y - br.y).toFixed(1) : null,
            textGapBottom: tr ? +(br.bottom - (tr.y + tr.height)).toFixed(1) : null,
            textH: tr ? +tr.height.toFixed(1) : null,
          };
        };
        const allBtns = [...document.querySelectorAll("button[aria-expanded]")];
        const compactBtn = allBtns.find((b) => /压缩|compact/i.test(b.textContent || ""));
        const compactCard = compactBtn?.closest(".rounded-input");
        const historyBtn = allBtns.find((b) =>
          /文件历史快照|File History Snapshot/.test(b.textContent || ""),
        );
        const historyCard = historyBtn?.closest('[data-chat-bubble="system"]');
        const reasoningBtn = document.querySelector(
          '[data-chat-bubble="assistant"] button[aria-expanded]',
        );
        const reasoningCard = reasoningBtn?.closest('[data-chat-bubble="assistant"]');
        const plainBubble = [...document.querySelectorAll('[data-chat-bubble="system"]')].find(
          (el) => !el.querySelector("button[aria-expanded]"),
        );
        const pcs = plainBubble ? getComputedStyle(plainBubble) : null;
        // 正文内容盒（内距容器的直接子块）而非文本字形宽：文字短时 range 宽会假 FAIL，
        // 取 padding 容器本身又含内距（border box 通栏）；取它里面的内容块。
        const markerBoxRect = (root, marker) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (!(node.textContent || "").includes(marker)) continue;
            let box = node.parentElement;
            if (!box) continue;
            while (
              box !== root &&
              box.parentElement &&
              box.parentElement !== root &&
              box.parentElement.parentElement &&
              box.parentElement.parentElement !== root
            ) {
              box = box.parentElement;
            }
            if (!box || box === root) return null;
            const rect = box.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) return rect;
          }
          return null;
        };
        const measureAssistant = (match, marker) => {
          const card = [...document.querySelectorAll('[data-chat-bubble="assistant"]')].find((el) =>
            (el.textContent || "").includes(match),
          );
          if (!card) return null;
          const cr = card.getBoundingClientRect();
          const cs = getComputedStyle(card);
          const btn = card.querySelector("button[aria-expanded]");
          const br = btn?.getBoundingClientRect();
          const bs = btn ? getComputedStyle(btn) : null;
          const tr = btn ? textRect(btn) : null;
          const mr = marker ? markerBoxRect(card, marker) : null;
          const footer = card.querySelector(".turn-complete, .stat");
          const fr = footer?.getBoundingClientRect();
          return {
            cardPad: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) =>
              parseFloat(v),
            ),
            btnH: br ? +br.height.toFixed(1) : null,
            btnPad: bs
              ? [bs.paddingTop, bs.paddingRight, bs.paddingBottom, bs.paddingLeft].map((v) =>
                  parseFloat(v),
                )
              : null,
            btnTextTop: tr ? +(tr.y - cr.y).toFixed(1) : null,
            marker: mr
              ? {
                  top: +(mr.y - cr.y).toFixed(1),
                  bottom: +(cr.bottom - (mr.y + mr.height)).toFixed(1),
                  left: +(mr.x - cr.x).toFixed(1),
                  right: +(cr.right - (mr.x + mr.width)).toFixed(1),
                }
              : null,
            footerClass: footer ? String(footer.className || "") : null,
            footer: fr
              ? {
                  top: +(fr.y - cr.y).toFixed(1),
                  bottom: +(cr.bottom - fr.bottom).toFixed(1),
                  left: +(fr.x - cr.x).toFixed(1),
                  right: +(cr.right - fr.right).toFixed(1),
                }
              : null,
            // 正文盒底到统计条顶的垂直间距（应 = 正文包装的 pb = entryPadY，无多余 mt）
            markerToFooterGap: mr && fr ? +(fr.y - (mr.y + mr.height)).toFixed(1) : null,
            dots: card.querySelectorAll(".animate-bounce").length,
          };
        };
        return {
          compact: measure(compactCard, compactBtn),
          history: measure(historyCard, historyBtn),
          reasoning: measure(reasoningCard, reasoningBtn),
          pureStats: measureAssistant("11 轮", null),
          mixedFooter: measureAssistant("MIXED-FOOTER", "MIXED-FOOTER"),
          mixedStat: measureAssistant("MIXED-STAT", "MIXED-STAT"),
          noFooter: measureAssistant("NOFOOTER-TEXT", "NOFOOTER-TEXT"),
          plainStats: measureAssistant("PLAIN-FOOTER", "PLAIN-FOOTER"),
          plainPad: pcs
            ? {
                top: parseFloat(pcs.paddingTop),
                right: parseFloat(pcs.paddingRight),
                bottom: parseFloat(pcs.paddingBottom),
                left: parseFloat(pcs.paddingLeft),
              }
            : null,
        };
      });
      const TOUCH_MIN_TARGET_PX = 44; // 与 touch:min-h-11 同契约（Apple HIG 44pt）
      // 单层内距时标题行 top ≈ 内距 + (44 − 行高)/2 ≈ 16–20；双层 padding 时约 24–25.5。
      const MAX_COLLAPSED_TEXT_TOP = expect.entryPadY + 12;
      const checkPaddedCard = (name, m, expect, label) => {
        const cardPaddingZero = m && m.cardPad.every((v) => near(v, 0));
        const btnPadOk =
          m &&
          near(m.btnPad[0], expect.entryPadY) &&
          near(m.btnPad[2], expect.entryPadY) &&
          near(m.btnPad[1], expect.entryPadX) &&
          near(m.btnPad[3], expect.entryPadX);
        const touchHeightOk =
          m && (label === "mobile" ? m.btnH >= TOUCH_MIN_TARGET_PX : m.btnH < TOUCH_MIN_TARGET_PX);
        const symmetric = m && near(m.textGapTop, m.textGapBottom);
        const notExcessive = m && m.textTop != null && m.textTop <= MAX_COLLAPSED_TEXT_TOP;
        check(
          `${label}: ${name}外卡无内距 + 折叠头按钮内距单源 ${expect.entryPadY}/${expect.entryPadX}`,
          cardPaddingZero && btnPadOk && touchHeightOk,
          m,
        );
        check(
          `${label}: ${name}折叠态上下留白对称且不过大（非双层 padding 叠加）`,
          symmetric && notExcessive,
          m,
        );
      };
      check(
        `${label}: 压缩条目 / file-history 系统气泡 / 纯思考条目在场`,
        g.compact != null && g.history != null && g.reasoning != null,
        g,
      );
      checkPaddedCard("压缩条目", g.compact, expect, label);
      checkPaddedCard("file-history 系统气泡", g.history, expect, label);
      checkPaddedCard("纯思考条目", g.reasoning, expect, label);

      const btnPadFor = (m) =>
        m?.btnPad != null &&
        near(m.btnPad[0], expect.entryPadY) &&
        near(m.btnPad[2], expect.entryPadY) &&
        near(m.btnPad[1], expect.entryPadX) &&
        near(m.btnPad[3], expect.entryPadX);
      const touchHeightFor = (m, h) =>
        m && (label === "mobile" ? h >= TOUCH_MIN_TARGET_PX : h < TOUCH_MIN_TARGET_PX);
      const checkReasoningHeader = (name, m) =>
        check(
          `${label}: ${name}含思考气泡外卡无内距 + 思考头 padded、首行距顶非双层（≤${MAX_COLLAPSED_TEXT_TOP}）`,
          m != null &&
            m.cardPad.every((v) => near(v, 0)) &&
            btnPadFor(m) &&
            touchHeightFor(m, m.btnH) &&
            m.btnTextTop != null &&
            m.btnTextTop <= MAX_COLLAPSED_TEXT_TOP,
          m,
        );
      const checkReasoningBody = (name, m) =>
        check(
          `${label}: ${name}正文内容盒左右内距同源（${expect.entryPadX}）`,
          m != null &&
            m.marker != null &&
            near(m.marker.left, expect.entryPadX) &&
            near(m.marker.right, expect.entryPadX),
          m,
        );
      const checkReasoningFooter = (name, m, cls, withMarker) =>
        check(
          `${label}: ${name}统计条（${cls}）左右与底内距同源（底距=左右 ${expect.entryPadX}）${
            withMarker ? `、正文→统计条间距=${expect.entryPadY}` : ""
          }`,
          m != null &&
            m.footer != null &&
            (m.footerClass || "").includes(cls) &&
            near(m.footer.left, expect.entryPadX) &&
            near(m.footer.right, expect.entryPadX) &&
            near(m.footer.bottom, expect.entryPadX) &&
            (!withMarker ||
              (m.markerToFooterGap != null && near(m.markerToFooterGap, expect.entryPadY))),
          m,
        );
      check(
        `${label}: 含思考气泡夹具齐备（含无统计条）`,
        g.pureStats != null &&
          g.mixedFooter != null &&
          g.mixedStat != null &&
          g.noFooter != null &&
          g.plainStats != null,
        g,
      );
      checkReasoningHeader("纯思考+消耗总结", g.pureStats);
      checkReasoningFooter("纯思考+消耗总结", g.pureStats, "turn-complete", false);
      checkReasoningHeader("思考+正文+消耗总结", g.mixedFooter);
      checkReasoningBody("思考+正文+消耗总结", g.mixedFooter);
      checkReasoningFooter("思考+正文+消耗总结", g.mixedFooter, "turn-complete", true);
      checkReasoningHeader("思考+正文+非完成统计", g.mixedStat);
      checkReasoningBody("思考+正文+非完成统计", g.mixedStat);
      checkReasoningFooter("思考+正文+非完成统计", g.mixedStat, "stat", true);
      checkReasoningHeader("思考+正文（无统计条）", g.noFooter);
      check(
        `${label}: 无统计条气泡正文左右 ${expect.entryPadX}、底距=${expect.entryPadY}、无统计条且非流式`,
        g.noFooter != null &&
          g.noFooter.marker != null &&
          near(g.noFooter.marker.left, expect.entryPadX) &&
          near(g.noFooter.marker.right, expect.entryPadX) &&
          near(g.noFooter.marker.bottom, expect.entryPadY) &&
          g.noFooter.footer == null &&
          g.noFooter.dots === 0,
        g.noFooter,
      );
      check(
        `${label}: 纯文本+消耗总结气泡内距 ${expect.entryPadY}/${expect.entryPadX} 且统计条底距=左右`,
        g.plainStats != null &&
          near(g.plainStats.cardPad[0], expect.entryPadY) &&
          near(g.plainStats.cardPad[1], expect.entryPadX) &&
          near(g.plainStats.cardPad[2], expect.entryPadY) &&
          near(g.plainStats.cardPad[3], expect.entryPadX) &&
          g.plainStats.footer != null &&
          near(g.plainStats.footer.left, expect.entryPadX) &&
          near(g.plainStats.footer.right, expect.entryPadX) &&
          near(g.plainStats.footer.bottom, expect.entryPadX),
        g.plainStats,
      );

      const compactBtn = page
        .locator("button[aria-expanded]")
        .filter({ hasText: /压缩|compact/i })
        .first();
      await compactBtn.click();
      await page.waitForTimeout(120);
      const expanded = await page.evaluate(() => {
        const btn = [...document.querySelectorAll("button[aria-expanded]")].find((b) =>
          /压缩|compact/i.test(b.textContent || ""),
        );
        const body = btn?.getAttribute("aria-controls")
          ? document.getElementById(btn.getAttribute("aria-controls"))
          : null;
        if (!body) return null;
        const bs = getComputedStyle(body);
        const divider = body.firstElementChild;
        const ds = divider ? getComputedStyle(divider) : null;
        return {
          pad: [bs.paddingTop, bs.paddingRight, bs.paddingBottom, bs.paddingLeft].map((v) =>
            parseFloat(v),
          ),
          dividerBorderTop: ds ? parseFloat(ds.borderTopWidth) : null,
          dividerMarginTop: ds ? parseFloat(ds.marginTop) : null,
        };
      });
      check(
        `${label}: padded 展开体左右/底部内距同源且分隔线无多余外边距`,
        expanded != null &&
          near(expanded.pad[0], 0) &&
          near(expanded.pad[2], expect.entryPadY) &&
          near(expanded.pad[1], expect.entryPadX) &&
          near(expanded.pad[3], expect.entryPadX) &&
          expanded.dividerBorderTop > 0 &&
          near(expanded.dividerMarginTop, 0),
        expanded,
      );
      check(
        `${label}: 普通系统气泡内距仍为 ${expect.entryPadY}/${expect.entryPadX}`,
        g.plainPad != null &&
          near(g.plainPad.top, expect.entryPadY) &&
          near(g.plainPad.bottom, expect.entryPadY) &&
          near(g.plainPad.left, expect.entryPadX) &&
          near(g.plainPad.right, expect.entryPadX),
        g.plainPad,
      );
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
if (failed.length > 0) process.exit(1);
