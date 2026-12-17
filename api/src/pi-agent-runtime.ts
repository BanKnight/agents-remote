import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  PiAgentStreamServerMessage,
  PiAgentUiRequest,
  PiRpcModelInfo,
  PiRpcSlashCommand,
} from "@agents-remote/shared";
import type { RuntimeStream } from "./session-registry";
import { PiSessionRelay } from "./pi-relay";

// ── PiAgentRuntime（项目级 pi provider，RPC 子进程）─────────────────────────────────
//
// 每会话一个 `node <pi-cli> --mode rpc --session-id <id>` 子进程（JSONL over stdio；
// argv 数组直拉，非 tmux）。协议事实（0.84.2 源码 + 冒烟实测，见计划 misty-munching-sun.md）：
// - stdin 命令：`{type:"prompt"|"abort"|"get_state"|... , id?}`；
// - stdout：`{type:"response", command, success, data|error}`（按 id 关联）、agent 事件
//   （`agent_start`/`message_start`/`message_update`/`message_end`/`turn_end`/
//   `tool_execution_*`/`agent_settled`）、`extension_ui_request`（扩展 UI 对话框/
//   通知）、`extension_error`。
// - **`message_update` 不含完整 `message`**（`toJsonEvent` 只留 `{type,usage,
//   assistantMessageEvent}` 且剥掉 `partial`）→ 服务端按 delta 累积重建完整快照再广播，
//   帧形状与 SDK 路径（全局 chat 页 PiRuntime）同形，web 侧 applyPiFrame 直接复用。
// - 历史权威源 = `get_messages`（active branch context，含 compaction 后上下文）——
//   ensureRunning 时合成 message_start/message_end 历史行定格进 relay。
// - 扩展 UI 阻塞方法（select/confirm/input/editor）需回 `{type:"extension_ui_response",
//   id, value|confirmed|cancelled}`；notify/setStatus/setTitle/set_editor_text 为
//   fire-and-forget。pi-kit 的 permissions 审批卡即经此到 Web。
//
// 与全局 chat 页 PiRuntime 的差异：不进程内嵌入 SDK——用 CLI 的 RPC 模式（用户已拍板），
// 共享用户 `~/.pi/agent`（登录/扩展/skills/历史与终端 pi 一致；测试用
// AGENTS_REMOTE_PI_AGENT_DIR 隔离）。

/** pi CLI 的 dist/cli.js 绝对路径（从 api 的依赖解析；测试可用 AGENTS_REMOTE_PI_CLI 覆盖）。 */
let cachedPiCliPath: string | undefined;
export function resolvePiCliPath(): string {
  const override = process.env.AGENTS_REMOTE_PI_CLI;
  if (override) return override;
  if (cachedPiCliPath) return cachedPiCliPath;
  // 包 exports 只声明 `types`/`import` 条件（无 `require`/`default`）——createRequire()
  // .resolve 会抛 ERR_PACKAGE_PATH_NOT_EXPORTED（bun 报 MODULE_NOT_FOUND，实证于
  // 2026-12-17 M1 冒烟：创建 pi 会话 500）。改用 ESM 解析取包入口；CLI 与 dist/index.js
  // 同目录（package.json bin = dist/cli.js）。
  const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
  cachedPiCliPath = join(dirname(fileURLToPath(entry)), "cli.js");
  return cachedPiCliPath;
}

/** pi CLI 的 node 可执行文件（测试 seam；pi 的 bin 是 node shebang）。 */
const resolveNodeBin = (): string => process.env.AGENTS_REMOTE_PI_NODE ?? "node";

/** pi 子进程的最小环境白名单（security review P0，照抄 codexSpawnEnv 先例）：API 进程
 * 的其余 env（APP_PASSWORD / provider API key / tunnel 内部配置）不经环境泄漏给 agent
 * 进程及其工具执行面。HOME 供 `~/.pi/agent` 兜底（登录/扩展/历史）、PATH 供代理二进制、
 * 代理/locale/TMPDIR 是基础运行面、PI_CODING_AGENT_DIR 支持自定义共享目录。 */
const PI_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TZ",
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "PI_CODING_AGENT_DIR",
] as const;

export function piSpawnEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PI_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  const agentDirOverride = process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  if (agentDirOverride) env.PI_CODING_AGENT_DIR = agentDirOverride;
  return env;
}

/**
 * terminal 形态 argv（agent-tui 的 switchPiToTerminal 用）：`node <cli> --session <file>`
 * 或 `--session-id <id>`（creating it if missing）——**不带 `--mode rpc`**，CLI 缺省即交互
 * TUI；模型/thinking/历史由 session 自身恢复（我们不重复持久化进 metadata）。
 * 不带 `--no-approve`：终端是用户亲手操作的 TUI，项目本地 `.pi` 资源的信任交给 CLI 的
 * 交互确认面（与 RPC 形态「不信任项目资源」有意不同，形态不同语义也不同）。
 */
export function buildPiTerminalArgs(
  target: { piSessionId?: string; piSessionFile?: string },
  command: string[] = [resolveNodeBin(), resolvePiCliPath()],
): string[] {
  const args = [...command];
  // `--session` 只认真实存在的文件：pi 的 get_state 在首条消息前就报告 sessionFile
  // （计划路径，磁盘上还没有文件，实测 0.84.2）——拿不存在的路径喂 `--session` 时 pi
  // 会**静默生成一个全新随机 session id**（实测），会话身份漂移。文件不存在 → 回落
  // `--session-id`（id 被尊重，首条消息后才落盘）。
  if (target.piSessionFile && existsSync(target.piSessionFile)) {
    args.push("--session", target.piSessionFile);
  } else if (target.piSessionId) {
    args.push("--session-id", target.piSessionId);
  }
  return args;
}

/**
 * terminal 形态的 tmux -e 覆盖：只放测试隔离 seam 覆盖的 agent 目录；其余基础 env
 * （PATH/HOME/代理）由 tmux server 继承，重放既无意义又会把键值摊进 tmux client argv。
 */
export function piTerminalEnv(): Record<string, string> | undefined {
  const agentDir = piSpawnEnv().PI_CODING_AGENT_DIR;
  return agentDir ? { PI_CODING_AGENT_DIR: agentDir } : undefined;
}

/** RPC 请求超时（prompt 响应在 preflight 成功即回，不等整轮；compact 是完整压缩）。 */
const PI_RPC_TIMEOUT_MS = 60_000;
const PI_COMPACT_TIMEOUT_MS = 10 * 60_000;

/** turn 进行中再来的 user 消息排队上限（与 codex/acp 同值）。 */
const PI_PENDING_QUEUE_CAP = 32;

/** 阻塞型扩展 UI 请求的应答上限。M1 还没有应答面——不兜底会让会话永久停在 blocked
 *  （任何后续消息都排队不执行）；M3 接上审批卡后同样保留（过期卡片点按无效比自动
 *  取消更糟）。超时按「用户取消」应答扩展，并如实发一条 pi_error。 */
const PI_UI_RESPONSE_TIMEOUT_MS = 5 * 60_000;

/** 合成历史时只放行 web 渲染层认识的三种 role（自定义 message 形态跳过，防前端按
 *  toolResult 形状解码时崩）。 */
const PI_RENDERABLE_ROLES = new Set(["user", "assistant", "toolResult"]);

export type PiAgentSpawnTarget = {
  sessionId: string;
  projectName: string;
  /** runtimeKey = Map key（`ar-agent-pi-…`）。 */
  runtimeKey: string;
  /** session cwd（Project-safe resolver 产出的绝对路径）。 */
  projectPath: string;
  /** 创建时钉下的 pi session id（`--session-id` 精确恢复 / 首次创建）。 */
  piSessionId?: string;
  /** 已回读的 session 文件路径（`--session` 优先于 id，精确恢复同一份 JSONL）。 */
  piSessionFile?: string;
  /** 初始模型（provider/modelId；空 = pi 默认）。 */
  model?: string;
  /** 初始 thinking level（空 = pi 默认）。 */
  thinkingLevel?: string;
};

type PiAssistantContentBlock = Record<string, unknown> & { type: string };

/** 累积中的 assistant 消息快照（message_start 建基座，delta 逐块累积）。 */
type PiAssistantSnapshot = Record<string, unknown> & {
  role: "assistant";
  content: PiAssistantContentBlock[];
};

type PiSessionEntry = {
  sessionId: string;
  projectName: string;
  projectPath: string;
  runtimeKey: string;
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  conn: PiRpcConn;
  relay: PiSessionRelay;
  /** 下一条 relay 行的顶层 seq（历史与 live 共用同一单调计数——增量回放锚）。 */
  nextSeq: number;
  status: "working" | "blocked" | "done" | "error" | "closed";
  /** 扩展 UI 阻塞前的状态（resolve 后回落）。 */
  statusBeforeBlocked: "working" | "done";
  /** 正在累积的 assistant 消息（message_end 清空）。 */
  assistant: PiAssistantSnapshot | null;
  /** 等待用户应答的扩展 UI 请求（respond_ui 校验 + 多端补发用）。 */
  pendingUi: Map<string, PiAgentUiRequest>;
  /** 阻塞请求的应答倒计时（超时自动取消，见 PI_UI_RESPONSE_TIMEOUT_MS）。 */
  uiTimers: Map<string, ReturnType<typeof setTimeout>>;
  /** 最近一次 get_state 快照（模型/thinking 选择器与状态帧的数据源）。 */
  state: Record<string, unknown>;
  /** 最近一次推送的目录快照（models/levels/commands）——标量帧不进回放缓冲，订阅
   *  接入时从这里重放（delta 重连不重拉目录）。 */
  catalogs: {
    models?: PiRpcModelInfo[];
    levels?: string[];
    commands?: PiRpcSlashCommand[];
  };
  /** 最近一次的会话标题（pi_title latest-wins，重连补发）。 */
  title?: string;
  /** 排队中的用户消息（turn 进行中入队，agent_settled 后 flush）。 */
  queue: PiPendingMessage[];
};

type PiPendingMessage = {
  text: string;
  uuid?: string;
  images?: { data: string; mimeType: string }[];
};

export type PiUiResponse = { value?: string; confirmed?: boolean; cancelled?: boolean };

/** extension_ui_request 的白名单投影结果（阻塞四方法 → 请求，其余 → 帧/title/忽略）。 */
export type PiExtensionUiRoute =
  | { kind: "frame"; frame: Record<string, unknown> }
  | { kind: "title"; title: string }
  | { kind: "blocking"; request: PiAgentUiRequest }
  | { kind: "ignore" };

/**
 * 扩展 UI 帧的纯映射（数据流规则：可独立测试的转换抽纯函数）。未知 method 与
 * setWidget（RPC 只支持字符串行、组件工厂被忽略）一律忽略——不伪造渲染面。
 */
export function routeExtensionUiFrame(frame: Record<string, unknown>): PiExtensionUiRoute {
  const id = typeof frame.id === "string" ? frame.id : "";
  const method = typeof frame.method === "string" ? frame.method : "";
  if (!id || !method) return { kind: "ignore" };
  const stringField = (key: string) =>
    typeof frame[key] === "string" ? (frame[key] as string) : undefined;
  switch (method) {
    case "notify":
      return {
        kind: "frame",
        frame: {
          type: "pi_notify",
          message: String(frame.message ?? ""),
          ...(stringField("notifyType") ? { notifyType: stringField("notifyType") } : {}),
        },
      };
    case "setStatus":
      return {
        kind: "frame",
        frame: {
          type: "pi_status",
          statusKey: String(frame.statusKey ?? ""),
          ...(stringField("statusText") !== undefined
            ? { statusText: stringField("statusText") }
            : {}),
        },
      };
    case "setTitle": {
      const title = String(frame.title ?? "");
      return title ? { kind: "title", title } : { kind: "ignore" };
    }
    case "set_editor_text":
      return { kind: "frame", frame: { type: "pi_editor_text", text: String(frame.text ?? "") } };
    case "select":
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "select",
          title: String(frame.title ?? ""),
          options: Array.isArray(frame.options) ? frame.options.map(String) : [],
        },
      };
    case "confirm":
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "confirm",
          title: String(frame.title ?? ""),
          ...(stringField("message") !== undefined ? { message: stringField("message") } : {}),
        },
      };
    case "input":
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "input",
          title: String(frame.title ?? ""),
          ...(stringField("placeholder") !== undefined
            ? { placeholder: stringField("placeholder") }
            : {}),
        },
      };
    case "editor":
      return {
        kind: "blocking",
        request: {
          type: "pi_ui_request",
          id,
          method: "editor",
          title: String(frame.title ?? ""),
          ...(stringField("prefill") !== undefined ? { prefill: stringField("prefill") } : {}),
        },
      };
    default:
      return { kind: "ignore" };
  }
}

/** 客户端应答 → extension_ui_response 载荷（cancelled 优先；confirmed 即使 false 也输出）。 */
export function buildUiResponsePayload(
  id: string,
  response: PiUiResponse,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: "extension_ui_response", id };
  if (response.cancelled) {
    payload.cancelled = true;
  } else if (response.confirmed !== undefined) {
    payload.confirmed = response.confirmed;
  } else {
    payload.value = response.value ?? "";
  }
  return payload;
}

/**
 * JSONL over stdio 的连接层：严格行解析（残行回填）、id→Promise 关联、退出时拒绝全部
 * 在飞请求。非 response 行交给 onFrame（agent 事件 / 扩展 UI）。
 */
class PiRpcConn {
  private readonly pending = new Map<
    string,
    {
      resolve: (data: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private nextId = 0;

  constructor(
    private readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    private readonly onFrame: (frame: Record<string, unknown>) => void,
    private readonly onExit: () => void,
  ) {
    void this.readLoop();
  }

  private async readLoop(): Promise<void> {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    // 分片累积（codex CodexConn 同款）：含换行的片段才 join 一次，避免 O(S²) 重拷。
    let parts: string[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        parts.push(text);
        if (!text.includes("\n")) continue;
        const joined = parts.join("");
        parts = [];
        let start = 0;
        let idx: number;
        while ((idx = joined.indexOf("\n", start)) >= 0) {
          const line = joined.slice(start, idx);
          start = idx + 1;
          if (!line.trim()) continue;
          try {
            this.onFrame(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // 非法行丢弃（RPC 模式理论上只产 JSONL）。
          }
        }
        const rest = joined.slice(start);
        if (rest) parts.push(rest);
      }
    } catch {
      // 流中断（进程退出）走 onExit 路径。
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("pi rpc process exited"));
    }
    this.pending.clear();
    this.onExit();
  }

  request(
    type: string,
    payload: Record<string, unknown> = {},
    timeoutMs = PI_RPC_TIMEOUT_MS,
  ): Promise<unknown> {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`pi ${type} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.write({ ...payload, type, id });
    });
  }

  write(frame: Record<string, unknown>): void {
    try {
      this.proc.stdin.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // stdin 已断（进程退出路径上报 error，不在这里抛）。
    }
  }

  private handleResponse(frame: Record<string, unknown>): void {
    const id = typeof frame.id === "string" ? frame.id : undefined;
    if (id === undefined) return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (frame.success === false) {
      pending.reject(
        new Error(
          typeof frame.error === "string" ? frame.error : `pi ${String(frame.command)} failed`,
        ),
      );
      return;
    }
    pending.resolve(frame.data);
  }

  /** 仅 response 关联；其余帧由构造方在 onFrame 里分流。 */
  deliver(frame: Record<string, unknown>): boolean {
    if (frame.type !== "response") return false;
    this.handleResponse(frame);
    return true;
  }
}

export class PiAgentRuntime {
  private readonly sessions = new Map<string, PiSessionEntry>();
  private onPiSessionId?: (sessionId: string, piSessionId: string, piSessionFile?: string) => void;
  private onActivity?: (sessionId: string) => void;
  private onStatusChange?: (
    sessionId: string,
    status: "working" | "blocked" | "done" | "error" | "closed",
  ) => void;
  private onTitle?: (sessionId: string, title: string) => void;
  private onExit?: (runtimeKey: string) => void;
  /** 测试 seam：替换 spawn 命令（fake NDJSON 脚本），缺省 = [node, <pi cli>, ...]。 */
  constructor(private readonly command?: string[]) {}

  setOnPiSessionId(
    callback: (sessionId: string, piSessionId: string, piSessionFile?: string) => void,
  ): void {
    this.onPiSessionId = callback;
  }

  setOnActivity(callback: (sessionId: string) => void): void {
    this.onActivity = callback;
  }

  setOnStatusChange(
    callback: (
      sessionId: string,
      status: "working" | "blocked" | "done" | "error" | "closed",
    ) => void,
  ): void {
    this.onStatusChange = callback;
  }

  /** 扩展 setTitle → 会话 displayName 落盘（index.ts 接 renameAgentSession）。 */
  setOnTitle(callback: (sessionId: string, title: string) => void): void {
    this.onTitle = callback;
  }

  /** 子进程意外退出 → 控制面关闭该会话全部 pi-agent-stream socket（客户端退避重连，
   *  ensureRunning 重新拉起进程恢复会话）。 */
  setOnExit(callback: (runtimeKey: string) => void): void {
    this.onExit = callback;
  }

  exists(runtimeKey: string): boolean {
    return this.sessions.has(runtimeKey);
  }

  listAliveRuntimeKeys(): string[] {
    return [...this.sessions.keys()];
  }

  /** RuntimeResources.startAgent：创建即拉起（spawn + get_state + get_messages 历史定格）。 */
  async startAgent(metadata: {
    id: string;
    projectName: string;
    runtimeKey: string;
    projectPath: string;
    piSessionId?: string;
    piSessionFile?: string;
    model?: string;
    thinkingLevel?: string;
  }): Promise<void> {
    await this.ensureRunning({
      sessionId: metadata.id,
      projectName: metadata.projectName,
      runtimeKey: metadata.runtimeKey,
      projectPath: metadata.projectPath,
      piSessionId: metadata.piSessionId,
      piSessionFile: metadata.piSessionFile,
      model: metadata.model,
      thinkingLevel: metadata.thinkingLevel,
    });
  }

  private readonly ensureInFlight = new Map<string, Promise<void>>();

  /** 懒启动（幂等 + 单飞）：并发 open 共享同一启动 promise，失败后可重试。 */
  async ensureRunning(target: PiAgentSpawnTarget): Promise<void> {
    const inFlight = this.ensureInFlight.get(target.runtimeKey);
    if (inFlight) return inFlight;
    const promise = this.doEnsureRunning(target).finally(() => {
      this.ensureInFlight.delete(target.runtimeKey);
    });
    this.ensureInFlight.set(target.runtimeKey, promise);
    return promise;
  }

  private async doEnsureRunning(target: PiAgentSpawnTarget): Promise<void> {
    if (this.sessions.has(target.runtimeKey)) return;

    const args = [...(this.command ?? [resolveNodeBin(), resolvePiCliPath()]), "--mode", "rpc"];
    // `--session` 只认真实存在的文件（同 buildPiTerminalArgs 注释：不存在的路径会让 pi
    // 静默换新 id）；否则回落 `--session-id` 保住会话身份。
    if (target.piSessionFile && existsSync(target.piSessionFile)) {
      args.push("--session", target.piSessionFile);
    } else if (target.piSessionId) {
      args.push("--session-id", target.piSessionId);
    }
    if (target.model) args.push("--model", target.model);
    if (target.thinkingLevel) args.push("--thinking", target.thinkingLevel);
    // 不信任项目本地 `.pi` 资源（用户级 ~/.pi/agent 的扩展/skills 照常加载）——与计划一致，
    // 项目本地扩展的信任开关留待后续显式确认面。
    args.push("--no-approve");

    const proc = Bun.spawn(args, {
      cwd: target.projectPath,
      env: piSpawnEnv(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const entry: PiSessionEntry = {
      sessionId: target.sessionId,
      projectName: target.projectName,
      projectPath: target.projectPath,
      runtimeKey: target.runtimeKey,
      proc,
      conn: null as unknown as PiRpcConn,
      relay: new PiSessionRelay(),
      nextSeq: 0,
      status: "done",
      statusBeforeBlocked: "done",
      assistant: null,
      pendingUi: new Map(),
      uiTimers: new Map(),
      state: {},
      catalogs: {},
      title: undefined,
      queue: [],
    };
    const conn = new PiRpcConn(
      proc,
      (frame) => {
        if (conn.deliver(frame)) return;
        this.handleFrame(entry, frame);
      },
      () => this.handleExit(target.runtimeKey, entry),
    );
    entry.conn = conn;
    // entry 立即入表（启动窗口内 close/exists 可观测到进程，不产生「close 后复活」孤儿）；
    // 启动失败走 catch 出表 + 杀进程。
    this.sessions.set(target.runtimeKey, entry);
    void this.pumpStderr(target.runtimeKey, proc.stderr);

    try {
      // 历史定格：active branch context（compaction 后的上下文也忠实还原）。
      const history = (await conn.request("get_messages")) as
        | { messages?: Record<string, unknown>[] }
        | undefined;
      const historyLines = this.buildHistoryLines(entry, history?.messages ?? []);
      entry.relay.loadHistory(historyLines);
      entry.relay.setResume(historyLines.length > 0);

      await this.refreshState(entry);
      await this.pushCatalogs(entry);
    } catch (error) {
      this.sessions.delete(target.runtimeKey);
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
      entry.relay.destroy();
      throw error;
    }
  }

  /** get_state → entry.state + piSessionId/sessionFile 回写 + pi_state 帧。 */
  private async refreshState(entry: PiSessionEntry): Promise<void> {
    const state = (await entry.conn.request("get_state").catch((err: unknown) => {
      console.warn(`[pi-agent] get_state failed ${entry.sessionId}`, err);
      return undefined;
    })) as Record<string, unknown> | undefined;
    if (!state) return;
    entry.state = state;
    const piSessionId = typeof state.sessionId === "string" ? state.sessionId : undefined;
    // sessionFile 在首条消息前只是计划路径（磁盘上没有文件）——**只持久化真实存在的文件**，
    // 否则下次启动走 `--session <不存在路径>` 会静默换新 id（会话身份漂移，探针实锤）。
    const piSessionFile =
      typeof state.sessionFile === "string" && existsSync(state.sessionFile)
        ? state.sessionFile
        : undefined;
    if (piSessionId) this.onPiSessionId?.(entry.sessionId, piSessionId, piSessionFile);
    this.appendFrame(entry, { type: "pi_state", state, status: entry.status });
  }

  /** 模型目录 / 斜杠命令 / thinking 档位（空目录也发帧 = 诚实的能力信号）。 */
  private async pushCatalogs(entry: PiSessionEntry): Promise<void> {
    const [models, commands, levels] = await Promise.all([
      entry.conn.request("get_available_models").catch((): undefined => undefined),
      entry.conn.request("get_commands").catch((): undefined => undefined),
      entry.conn.request("get_available_thinking_levels").catch((): undefined => undefined),
    ]);
    const modelList = (models as { models?: PiRpcModelInfo[] } | undefined)?.models ?? [];
    const commandList =
      (commands as { commands?: PiRpcSlashCommand[] } | undefined)?.commands ?? [];
    const levelList = (levels as { levels?: string[] } | undefined)?.levels ?? [];
    entry.catalogs = { models: modelList, levels: levelList, commands: commandList };
    this.appendFrame(entry, { type: "pi_models", models: modelList });
    this.pushThinkingLevels(entry);
    this.appendFrame(entry, { type: "pi_commands", commands: commandList });
  }

  /** pi_thinking_levels 帧（level 列表 + 当前档；current 取 state.thinkingLevel）——
   *  pushCatalogs 与 thinking_level_changed 共用，保证「改档后选择器当前值」不移位。 */
  private pushThinkingLevels(entry: PiSessionEntry): void {
    // 档位目录未拉到时只发 current 会把客户端列表清空（latest-wins）——宁可不发；
    // 客户端 thinkingCurrent 由 pi_state.state.thinkingLevel 兜底（M2 选择器同源消费）。
    const levels = entry.catalogs.levels;
    if (!levels) return;
    const current =
      typeof entry.state.thinkingLevel === "string" ? entry.state.thinkingLevel : undefined;
    this.appendFrame(entry, {
      type: "pi_thinking_levels",
      levels,
      ...(current ? { current } : {}),
    });
  }

  /** get_messages 的 message 列表 → message_start/message_end 历史行（seq 0..n-1）。 */
  private buildHistoryLines(entry: PiSessionEntry, messages: Record<string, unknown>[]): string[] {
    const lines: string[] = [];
    for (const message of messages) {
      if (typeof message.role !== "string" || !PI_RENDERABLE_ROLES.has(message.role)) continue;
      for (const eventType of ["message_start", "message_end"]) {
        lines.push(
          this.serialize(entry, {
            type: "pi_event",
            seq: entry.nextSeq++,
            event: { type: eventType, message },
          }),
        );
      }
    }
    return lines;
  }

  /** 帧序列化 + 顶层 seq 自增（增量回放锚：pi 消息没有 id，seq 是唯一定位符）。 */
  private serialize(entry: PiSessionEntry, frame: Record<string, unknown>): string {
    return JSON.stringify(frame);
  }

  /** 入 live 缓冲 + 广播（重连者回放可见）。 */
  private appendFrame(
    entry: PiSessionEntry,
    frame: PiAgentStreamServerMessage | Record<string, unknown>,
  ): void {
    entry.relay.appendAndBroadcast(JSON.stringify(frame));
  }

  /** 仅广播（不入回放缓冲）：瞬态控制帧（ended/error）用。 */
  private broadcastFrame(entry: PiSessionEntry, frame: Record<string, unknown>): void {
    entry.relay.broadcastOnly(JSON.stringify(frame));
  }

  /** 广播一条 pi 事件行（带 seq，进 live 缓冲）。 */
  private emitEvent(entry: PiSessionEntry, event: Record<string, unknown>): void {
    this.appendFrame(entry, { type: "pi_event", seq: entry.nextSeq++, event });
  }

  private handleFrame(entry: PiSessionEntry, frame: Record<string, unknown>): void {
    const type = frame.type;
    if (type === "extension_ui_request") {
      this.handleUiRequest(entry, frame);
      return;
    }
    if (type === "extension_error") {
      console.warn(`[pi-agent] extension error ${entry.sessionId}`, frame.error);
      this.appendFrame(entry, {
        type: "pi_error",
        message:
          typeof frame.error === "string"
            ? frame.error
            : JSON.stringify(frame.error ?? "extension error"),
      });
      return;
    }
    if (typeof type !== "string") return;
    // 其余即 AgentSessionEvent。
    this.handleAgentEvent(entry, frame);
  }

  private handleAgentEvent(entry: PiSessionEntry, event: Record<string, unknown>): void {
    const type = event.type as string;
    this.onActivity?.(entry.sessionId);

    if (type === "message_start") {
      const message = event.message as Record<string, unknown> | undefined;
      if (message?.role === "assistant") {
        entry.assistant = {
          ...message,
          content: Array.isArray(message.content)
            ? ([...message.content] as PiAssistantContentBlock[])
            : [],
        } as PiAssistantSnapshot;
      }
      this.emitEvent(entry, event);
      this.touchWorking(entry);
      return;
    }

    if (type === "message_update") {
      const delta = event.assistantMessageEvent as Record<string, unknown> | undefined;
      const snapshot = this.accumulate(entry, delta, event.usage);
      this.emitEvent(
        entry,
        snapshot
          ? { type: "message_update", message: snapshot, usage: event.usage }
          : { type: "message_update", usage: event.usage, assistantMessageEvent: delta },
      );
      this.touchWorking(entry);
      return;
    }

    if (type === "message_end") {
      const message = event.message as Record<string, unknown> | undefined;
      if (message?.role === "assistant") entry.assistant = null;
      this.emitEvent(entry, event);
      return;
    }

    if (type === "agent_settled") {
      this.emitEvent(entry, event);
      this.setStatus(entry, "done");
      void this.refreshState(entry);
      this.flushQueue(entry);
      return;
    }

    if (type === "session_info_changed") {
      const name = typeof event.name === "string" ? event.name : undefined;
      if (name) {
        entry.title = name;
        this.appendFrame(entry, { type: "pi_title", title: name });
        this.onTitle?.(entry.sessionId, name);
      }
      this.emitEvent(entry, event);
      return;
    }

    if (type === "thinking_level_changed" && typeof event.level === "string") {
      entry.state = { ...entry.state, thinkingLevel: event.level };
      this.appendFrame(entry, { type: "pi_state", state: entry.state, status: entry.status });
      this.pushThinkingLevels(entry);
    }

    this.emitEvent(entry, event);
    if (type === "agent_start" || type === "turn_start" || type === "tool_execution_start") {
      this.touchWorking(entry);
    }
    if (type === "agent_end" && event.willRetry === true) {
      this.touchWorking(entry);
    }
  }

  /**
   * message_update 的 delta 累积（toJsonEvent 剥掉了 partial，无法回读完整消息）：
   * text/thinking 按 contentIndex 累积，text_end/thinking_end 用权威 content 覆盖，
   * toolcall_end 用完整 toolCall 覆盖（start/delta 阶段无 name/id），done/error 直接返回
   * 事件自带的完整 message。
   */
  private accumulate(
    entry: PiSessionEntry,
    delta: Record<string, unknown> | undefined,
    usage: unknown,
  ): PiAssistantSnapshot | undefined {
    const base = entry.assistant;
    if (!base || !delta || typeof delta.type !== "string") return undefined;
    if (usage !== undefined) base.usage = usage;
    const content = base.content;
    const rawIndex = typeof delta.contentIndex === "number" ? delta.contentIndex : -1;
    // contentIndex 缺失（协议异常）时按「同类型尾块」定位，再不行追加到尾部——不能
    // 用 -1 当索引写 `content[-1]`（数组非索引属性，JSON 化时静默丢失 = 该 delta 白算，
    // code review P2）。
    const resolveIndex = (expected: PiAssistantContentBlock["type"]): number => {
      if (rawIndex >= 0) return rawIndex;
      return content.length > 0 && content[content.length - 1]?.type === expected
        ? content.length - 1
        : content.length;
    };
    const setBlockAt = (at: number, block: PiAssistantContentBlock): PiAssistantContentBlock => {
      while (content.length <= at) content.push({ type: "text", text: "" });
      content[at] = block;
      return block;
    };
    const setBlock = (block: PiAssistantContentBlock): PiAssistantContentBlock =>
      setBlockAt(resolveIndex(block.type), block);

    switch (delta.type) {
      case "start":
        break;
      case "text_start":
        setBlock({ type: "text", text: "" });
        break;
      case "text_delta": {
        const at = resolveIndex("text");
        const block =
          content[at]?.type === "text" ? content[at]! : setBlockAt(at, { type: "text", text: "" });
        block.text = String(block.text ?? "") + String(delta.delta ?? "");
        break;
      }
      case "text_end":
        setBlock({ type: "text", text: String(delta.content ?? "") });
        break;
      case "thinking_start":
        setBlock({ type: "thinking", thinking: "" });
        break;
      case "thinking_delta": {
        const at = resolveIndex("thinking");
        const block =
          content[at]?.type === "thinking"
            ? content[at]!
            : setBlockAt(at, { type: "thinking", thinking: "" });
        block.thinking = String(block.thinking ?? "") + String(delta.delta ?? "");
        break;
      }
      case "thinking_end":
        setBlock({ type: "thinking", thinking: String(delta.content ?? "") });
        break;
      case "toolcall_start":
        setBlock({ type: "toolCall", id: "", name: "", arguments: {} });
        break;
      case "toolcall_delta": {
        // arguments 是 JSON 字符串片段，结束前无法解析成对象——toolcall_end 覆盖完整
        // toolCall（含 id/name/arguments），流式期只保证块位存在。
        const at = resolveIndex("toolCall");
        if (content[at]?.type !== "toolCall") {
          setBlockAt(at, { type: "toolCall", id: "", name: "", arguments: {} });
        }
        break;
      }
      case "toolcall_end": {
        const toolCall = delta.toolCall as Record<string, unknown> | undefined;
        if (toolCall && typeof toolCall === "object") {
          setBlock({ ...toolCall, type: "toolCall" } as PiAssistantContentBlock);
        }
        break;
      }
      case "done":
        return delta.message as PiAssistantSnapshot | undefined;
      case "error":
        return delta.error as PiAssistantSnapshot | undefined;
      default:
        break;
    }
    return base;
  }

  private touchWorking(entry: PiSessionEntry): void {
    if (entry.status === "blocked") return; // 扩展 UI 阻塞期间不改状态
    this.setStatus(entry, "working");
  }

  private setStatus(entry: PiSessionEntry, status: PiSessionEntry["status"]): void {
    if (entry.status === status) return;
    entry.status = status;
    this.onStatusChange?.(entry.sessionId, status);
    this.appendFrame(entry, { type: "pi_state", state: entry.state, status });
  }

  /** 扩展 UI 请求分流：纯映射（routeExtensionUiFrame）+ 阻塞登记/超时/状态迁移。 */
  private handleUiRequest(entry: PiSessionEntry, frame: Record<string, unknown>): void {
    const route = routeExtensionUiFrame(frame);
    if (route.kind === "ignore") return;
    if (route.kind === "frame") {
      this.appendFrame(entry, route.frame);
      return;
    }
    if (route.kind === "title") {
      entry.title = route.title;
      this.appendFrame(entry, { type: "pi_title", title: route.title });
      this.onTitle?.(entry.sessionId, route.title);
      return;
    }

    const request = route.request;
    const id = request.id;
    if (entry.status !== "blocked")
      entry.statusBeforeBlocked = entry.status === "working" ? "working" : "done";
    entry.pendingUi.set(id, request);
    this.appendFrame(entry, request);
    this.setStatus(entry, "blocked");
    const timer = setTimeout(() => {
      if (!entry.pendingUi.has(id)) return;
      console.warn(`[pi-agent] extension ui request timed out ${entry.sessionId} ${id}`);
      this.respondUi(entry.runtimeKey, id, { cancelled: true });
      this.appendFrame(entry, {
        type: "pi_error",
        message: "extension ui request timed out (auto-cancelled)",
      });
    }, PI_UI_RESPONSE_TIMEOUT_MS);
    timer.unref?.();
    entry.uiTimers.set(id, timer);
  }

  /** respond_ui（客户端应答）→ extension_ui_response + pi_ui_resolved + 状态回落。 */
  respondUi(runtimeKey: string, id: string, response: PiUiResponse): void {
    const entry = this.sessions.get(runtimeKey);
    if (!entry || !entry.pendingUi.has(id)) return;
    entry.pendingUi.delete(id);
    clearTimeout(entry.uiTimers.get(id));
    entry.uiTimers.delete(id);
    entry.conn.write(buildUiResponsePayload(id, response));
    this.appendFrame(entry, { type: "pi_ui_resolved", id });
    if (entry.pendingUi.size === 0) {
      this.setStatus(entry, entry.statusBeforeBlocked);
    }
  }

  /** 用户消息：合成 echo（pi 事件流不回显用户输入）+ 入队/立即 prompt。 */
  write(
    runtimeKey: string,
    text: string,
    uuid?: string,
    images?: { data: string; mimeType: string }[],
  ): void {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) throw new Error("pi agent session is not running");
    if (uuid) {
      this.appendFrame(entry, { type: "pi_user_echo", seq: entry.nextSeq++, text, uuid });
    }
    entry.queue.push({ text, uuid, images });
    if (entry.queue.length > PI_PENDING_QUEUE_CAP) {
      // 静默丢弃会让用户以为消息已发送（P2）——丢最早一条并如实通知（toast 语义帧）。
      entry.queue.shift();
      this.appendFrame(entry, {
        type: "pi_notify",
        message: "pi message queue is full: the oldest queued message was dropped",
        notifyType: "error",
      });
    }
    this.flushQueue(entry);
  }

  /** turn 进行中（status=working/blocked）不抢跑；agent_settled 后逐条 prompt。 */
  private flushQueue(entry: PiSessionEntry): void {
    if (entry.status === "working" || entry.status === "blocked") return;
    const next = entry.queue.shift();
    if (!next) return;
    this.setStatus(entry, "working");
    const payload: Record<string, unknown> = { type: "prompt", message: next.text };
    if (next.images?.length) {
      payload.images = next.images.map((i) => ({
        type: "image",
        data: i.data,
        mimeType: i.mimeType,
      }));
    }
    void entry.conn
      .request("prompt", payload)
      .then(() => {
        // prompt 预检成功即回；会话 id/文件在首条消息后才落盘，回读一次。
        void this.refreshState(entry);
      })
      .catch((err: unknown) => {
        this.setStatus(entry, "error");
        this.appendFrame(entry, {
          type: "pi_error",
          message: err instanceof Error ? err.message : String(err),
        });
        this.flushQueue(entry);
      });
  }

  async interrupt(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    entry.queue = [];
    try {
      await entry.conn.request("abort");
    } catch (err) {
      console.warn(`[pi-agent] abort failed ${entry.sessionId}`, err);
    }
  }

  async compact(runtimeKey: string): Promise<boolean> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return false;
    try {
      await entry.conn.request("compact", {}, PI_COMPACT_TIMEOUT_MS);
      await this.refreshState(entry);
      return true;
    } catch (err) {
      this.appendFrame(entry, {
        type: "pi_error",
        message: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async setModel(runtimeKey: string, provider: string, modelId: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("set_model", { provider, modelId });
    await this.refreshState(entry);
  }

  async cycleModel(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("cycle_model");
    await this.refreshState(entry);
  }

  async setThinking(runtimeKey: string, level: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("set_thinking_level", { level });
    await this.refreshState(entry);
  }

  async cycleThinking(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("cycle_thinking_level");
    await this.refreshState(entry);
  }

  async setSessionName(runtimeKey: string, name: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    await entry.conn.request("set_session_name", { name });
  }

  /** 订阅 relay 流（open 先 ensureRunning，entry 必在；兜底出错误流）。 */
  stream(
    runtimeKey: string,
    onData: (line: string) => void,
    onError: (err: Error) => void,
    sinceId?: string,
  ): RuntimeStream {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) {
      queueMicrotask(() => onError(new Error("pi agent session is not running")));
      return { close: () => {} };
    }
    const stream = entry.relay.addSubscriber(onData, onError, { sinceId });
    // 订阅接入补发（code review P1）：标量帧（status/state/catalogs/title）与阻塞中的
    // 扩展 UI 请求是 latest-wins 语义、**不进回放缓冲**——delta 重连/多端接入必须用
    // 当前快照补齐，否则刷新后目录与状态丢失、审批卡消失而 pi 仍停在 blocked 等应答。
    // relay 的 addSubscriber 已同步发完 session_init/history/live 三段，这里追加的帧
    // 落在 live_end 之后，客户端状态机按「无批标记帧」直接应用（同 codex config 帧）。
    this.replaySnapshot(entry, onData);
    return stream;
  }

  /** 新订阅者的非回放态补发（见 stream() 注释；顺序 = pendingUi → state → 目录 → 标题）。 */
  private replaySnapshot(entry: PiSessionEntry, onData: (line: string) => void): void {
    const send = (frame: Record<string, unknown>) => {
      try {
        onData(JSON.stringify(frame));
      } catch {
        /* subscriber error shouldn't block replay */
      }
    };
    for (const request of entry.pendingUi.values()) send(request);
    send({ type: "pi_state", state: entry.state, status: entry.status });
    if (entry.catalogs.models) send({ type: "pi_models", models: entry.catalogs.models });
    if (entry.catalogs.levels) {
      const current =
        typeof entry.state.thinkingLevel === "string" ? entry.state.thinkingLevel : undefined;
      send({
        type: "pi_thinking_levels",
        levels: entry.catalogs.levels,
        ...(current ? { current } : {}),
      });
    }
    if (entry.catalogs.commands) send({ type: "pi_commands", commands: entry.catalogs.commands });
    if (entry.title) send({ type: "pi_title", title: entry.title });
  }

  async close(runtimeKey: string): Promise<void> {
    const entry = this.sessions.get(runtimeKey);
    if (!entry) return;
    this.sessions.delete(runtimeKey);
    for (const timer of entry.uiTimers.values()) clearTimeout(timer);
    entry.uiTimers.clear();
    try {
      entry.proc.kill();
    } catch {
      /* ignore */
    }
    entry.relay.destroy();
  }

  private handleExit(runtimeKey: string, entry: PiSessionEntry): void {
    // 身份守卫（P2）：connection 的 onExit 可能迟到——entry 已被 close() 或新进程替换时
    // 不能把 Map 里的新 entry 删掉（否则重连后的活会话凭空消失）。
    if (this.sessions.get(runtimeKey) !== entry) return;
    this.sessions.delete(runtimeKey);
    entry.status = "error";
    this.onStatusChange?.(entry.sessionId, "error");
    for (const request of entry.pendingUi.values()) {
      this.broadcastFrame(entry, { type: "pi_ui_resolved", id: request.id });
    }
    entry.pendingUi.clear();
    for (const timer of entry.uiTimers.values()) clearTimeout(timer);
    entry.uiTimers.clear();
    // 终态帧先发（ended → 客户端停 running/loading），再报错、销毁 relay；最后通知控制面
    // 关该会话全部 socket——adapter onclose 500ms 退避重连 → ensureRunning 重新拉起子
    // 进程（`--session`/`--session-id` 恢复）。不关 socket 的话客户端停在不可恢复的
    // 错误态（code review P1）。relay.destroy 必须在帧发完之后（清空 subscriber 后
    // broadcast 是空操作）。
    this.broadcastFrame(entry, { type: "ended" });
    entry.relay.reportError(new Error("pi rpc process exited"));
    entry.relay.destroy();
    this.onExit?.(runtimeKey);
  }

  private async pumpStderr(
    runtimeKey: string,
    stderr: Bun.Subprocess<"pipe", "pipe", "pipe">["stderr"],
  ): Promise<void> {
    const reader = (stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    // 跨 chunk 的半行残留（stdout 的 JSONL 读取器同款分段问题，这里只管日志可读性）。
    let carry = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (carry + decoder.decode(value, { stream: true })).split("\n");
        carry = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          console.log(`[pi-agent-stderr] ${runtimeKey.slice(-8)} ${line}`);
        }
      }
    } catch {
      /* ignore */
    }
  }
}
