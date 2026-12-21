import { randomUUID } from "node:crypto";
import type { PiAgentStreamClientMessage, PiAgentStreamServerMessage } from "@agents-remote/shared";
import type { SessionMetadata, SessionRegistry } from "./session-registry";
import { createBatchEmitter, type BatchEmit } from "./claude-stream";

import { jsonError } from "./http-auth";
import { ProjectPathError, resolveProjectPath } from "./project-paths";
import { getAgentProviderProfile } from "./agent-provider-profiles";
import { PiAgentRuntime, type PiUiResponse } from "./pi-agent-runtime";

type UpgradeServer = {
  upgrade(request: Request, options?: { data?: Record<string, unknown> }): boolean;
};

const projectPathErrorResponse = (error: ProjectPathError) => {
  if (error.code === "PROJECT_NOT_FOUND") {
    return jsonError(error.code, error.message, 404);
  }
  if (error.code === "PROJECT_FS_ERROR") {
    return jsonError(error.code, error.message, 500);
  }
  return jsonError(error.code, error.message, 400);
};

// ── pi-agent-stream WS 控制器 ──────────────────────────────────────────────────
// 镜像 codex-stream：createBatchEmitter 压缩分块 + history/live markers 状态机，路由
// /api/projects/:p/agent-sessions/:id/pi-agent-stream，upgrade 校验 transport==="pi"。
// 与全局 chat 页的 /api/chat-sessions/:chatId/stream（kind "pi-stream"）是两套：那条
// 面向进程内 SDK 的全局聊天，这条面向项目级 RPC 子进程会话。

export type PiAgentWebSocketData = {
  kind: "pi-agent-stream";
  sessionId: string;
  projectName: string;
  runtimeKey: string;
  projectPath: string;
  piSessionId?: string;
  piSessionFile?: string;
  model?: string;
  thinkingLevel?: string;
  /** 增量回放锚（URL ?since=<seq>）：客户端最后持有行的顶层 seq。 */
  sinceId?: string;
  /** 锚所属 runtime 纪元（URL ?epoch=）：进程重启后 seq 重排，不匹配一律全量。 */
  sinceEpoch?: string;
};

type StreamSocket = {
  data?: unknown;
  send(message: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
};

/** 项目信任确认的等待上限：超时按「取消」处理（本次未信任拉起，不写 trust.json）。 */
const PI_TRUST_PROMPT_TIMEOUT_MS = 60_000;

/**
 * 项目信任确认卡的文案（与 pi-code 终端弹窗同标题）。只列真正由信任闸管控的资源：
 * 项目 `CLAUDE.md` 及其 `@import` 由 pi 原生加载、不受信任闸约束（见
 * `docs/research/pi-code-config-migration.md` §3.4），文案不把它算进「确认后才生效」。
 */
const PI_TRUST_PROMPT_MESSAGE = (projectPath: string): string =>
  `${projectPath}\n\nTrusting lets this project's Claude Code configuration run: hooks in .claude/settings*.json, .claude/rules, .claude/skills, .claude/commands, CLAUDE.local.md and .claude/CLAUDE.md. The decision is saved to ~/.pi/agent/trust.json and applies to future sessions and the pi terminal.`;

export class PiAgentStreamController {
  private readonly streams = new WeakMap<StreamSocket, { close(): Promise<void> | void }>();
  /** 多端跟随索引（runtimeKey → sockets）：模式切换后统一关闭。 */
  private readonly socketsByRuntimeKey = new Map<string, Set<StreamSocket>>();
  /** 项目信任确认（spawn 前）：请求 id → 发起 socket + 结算函数（confirm/cancel/超时）。 */
  private readonly trustRequests = new Map<
    string,
    { socket: StreamSocket; finish: (approved: boolean) => void }
  >();
  /** 每 socket 的待结算信任请求（socket 关闭时全部按取消结算）。 */
  private readonly trustBySocket = new WeakMap<StreamSocket, Set<string>>();
  /** open 期间已关闭的 socket：信任确认可能等数十秒，唤醒后不再拉起/挂流。 */
  private readonly closedSockets = new WeakSet<StreamSocket>();

  constructor(
    private readonly piRuntime: PiAgentRuntime,
    /** registry：open 守卫读 metadata.mode（terminal 形态拒绝）。 */
    private readonly registry: SessionRegistry,
    /** 测试注入：覆盖信任确认的等待上限（默认 PI_TRUST_PROMPT_TIMEOUT_MS）。 */
    options: { trustPromptTimeoutMs?: number } = {},
  ) {
    this.trustPromptTimeoutMs = options.trustPromptTimeoutMs ?? PI_TRUST_PROMPT_TIMEOUT_MS;
  }

  private readonly trustPromptTimeoutMs: number;

  async open(socket: StreamSocket): Promise<void> {
    const data = sessionData(socket);
    if (!data) {
      console.log("[pi-agent-stream] open: no session data");
      return;
    }
    console.log(`[pi-agent-stream] open: sessionId=${data.sessionId}`);

    // 双模式守卫：terminal 形态没有 headless 进程（tmux 里跑 pi TUI），拉起会与 pane
    // 同 session 双写。前端 terminal 形态应渲染 AgentTerminalPanel（M4）。
    const metadata = await this.registry
      .getAgentMetadata(data.projectName, data.sessionId)
      .catch(() => undefined);
    if (metadata?.mode === "terminal") {
      send(socket, {
        type: "error",
        code: "SESSION_STATE_CONFLICT",
        message: "Session is in terminal mode",
      });
      return;
    }

    const target = {
      sessionId: data.sessionId,
      projectName: data.projectName,
      runtimeKey: data.runtimeKey,
      projectPath: data.projectPath,
      piSessionId: data.piSessionId,
      piSessionFile: data.piSessionFile,
      model: data.model,
      thinkingLevel: data.thinkingLevel,
    };

    // 项目信任预检必须在 spawn 前：pi-code 的信任 confirm 发生在 session_start，
    // 而 pi rpc 此时尚未 attach stdin 读取器 → 该 confirm 永远收不到应答（必死锁）。
    // 无 trust.json 决定时先经本 socket 弹一次确认（批次 8）。
    try {
      const outcome = await this.piRuntime.ensureProjectTrust(target, () =>
        this.askProjectTrust(socket, data),
      );
      // 用户确认了但没存下来（磁盘/权限）：明确告知「本次仍以未信任形态运行」，
      // 不让确认卡消失被误解为配置已加载。
      if (outcome.asked && outcome.approved && !outcome.persisted) {
        send(socket, {
          type: "error",
          code: "SESSION_TRUST_PERSIST_FAILED",
          message:
            "Project trust could not be saved; this session runs without project configuration",
        });
      }
    } catch (error) {
      console.error(`[pi-agent-stream] ensureProjectTrust error ${data.sessionId}`, error);
    }
    if (this.closedSockets.has(socket)) return;

    // 询问可能等数十秒：期间会话可能已被关闭/删除，不能为它复活进程。
    const stillExists = await this.registry
      .getAgentMetadata(data.projectName, data.sessionId)
      .catch(() => undefined);
    if (!stillExists || this.closedSockets.has(socket)) return;

    try {
      await this.piRuntime.ensureRunning(target);
    } catch (error) {
      console.error(`[pi-agent-stream] ensureRunning error ${data.sessionId}`, error);
      const code =
        (error as { code?: string })?.code === "ENOENT"
          ? "SESSION_PROVIDER_UNAVAILABLE"
          : "SESSION_RUNTIME_ERROR";
      send(socket, {
        type: "error",
        code,
        message:
          code === "SESSION_PROVIDER_UNAVAILABLE"
            ? "pi CLI not found (install @earendil-works/pi-coding-agent)"
            : "Failed to start pi stream",
      });
      return;
    }

    // ensureRunning 期间 socket 可能被关闭（此时它尚未注册进 streams/索引，close()
    // 只能把它记进 closedSockets）——再查一次，避免向已关闭 socket 起订阅。
    if (this.closedSockets.has(socket)) return;

    try {
      this.startStream(socket, data);
    } catch (error) {
      console.error(`[pi-agent-stream] startStream error ${data.sessionId}`, error);
      send(socket, {
        type: "error",
        code: "SESSION_RUNTIME_ERROR",
        message: "Failed to start pi stream",
      });
    }
  }

  /**
   * 向打开该会话的客户端发一次 confirm（复用 `pi_ui_request`/`respond_ui` 通道，
   * 前端零新 UI）。用户确认 → true；取消 / 超时 / socket 关闭 → false（不写 trust.json，
   * 本次以未信任拉起，下次打开再问）。
   */
  private askProjectTrust(socket: StreamSocket, data: PiAgentWebSocketData): Promise<boolean> {
    const id = `pi-trust-${randomUUID()}`;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      /**
       * 结算并（可选）向客户端补发 `pi_ui_resolved`：确认卡只靠该帧移除，超时也要发，
       * 否则卡片会永久留在界面上。socket 已关闭时不发（发送必抛）。
       */
      const finish = (approved: boolean, notifyClient = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.trustRequests.delete(id);
        this.trustBySocket.get(socket)?.delete(id);
        if (notifyClient && !this.closedSockets.has(socket)) {
          try {
            send(socket, { type: "pi_ui_resolved", id });
          } catch {
            /* socket 已断：卡片随页面消失，无需补发 */
          }
        }
        resolve(approved);
      };
      const timer = setTimeout(() => finish(false, true), this.trustPromptTimeoutMs);
      this.trustRequests.set(id, { socket, finish });
      let ids = this.trustBySocket.get(socket);
      if (!ids) {
        ids = new Set();
        this.trustBySocket.set(socket, ids);
      }
      ids.add(id);
      try {
        send(socket, {
          type: "pi_ui_request",
          id,
          method: "confirm",
          title: "Trust this project?",
          message: PI_TRUST_PROMPT_MESSAGE(data.projectPath),
        });
      } catch {
        // 卡片没发出去 = 用户永远不会回答，按取消结算（不写 trust.json）。
        finish(false);
      }
    });
  }

  async message(socket: StreamSocket, raw: string | Buffer): Promise<void> {
    const data = sessionData(socket);
    if (!data) return;

    let parsed: PiAgentStreamClientMessage;
    try {
      parsed = JSON.parse(raw.toString()) as PiAgentStreamClientMessage;
    } catch {
      send(socket, {
        type: "error",
        code: "SESSION_RUNTIME_ERROR",
        message: "Invalid stream message",
      });
      return;
    }

    try {
      if (parsed.type === "ping") {
        send(socket, { type: "pong" });
        return;
      }
      if (parsed.type === "user") {
        // 外部输入形状守卫：text 必须是字符串（非字符串会被 JSON 化进 prompt 帧）。
        if (typeof parsed.text !== "string") {
          send(socket, {
            type: "error",
            code: "SESSION_RUNTIME_ERROR",
            message: "Invalid user message",
          });
          return;
        }
        this.piRuntime.write(
          data.runtimeKey,
          parsed.text,
          parsed.uuid,
          sanitizePiImages(parsed.images),
        );
        return;
      }
      if (parsed.type === "steer" || parsed.type === "follow_up") {
        if (typeof parsed.text !== "string") {
          send(socket, {
            type: "error",
            code: "SESSION_RUNTIME_ERROR",
            message: "Invalid queue message",
          });
          return;
        }
        const images = sanitizePiImages(parsed.images);
        if (parsed.type === "steer") {
          await this.piRuntime.steer(data.runtimeKey, parsed.text, parsed.uuid, images);
        } else {
          await this.piRuntime.followUp(data.runtimeKey, parsed.text, parsed.uuid, images);
        }
        return;
      }
      if (parsed.type === "clear_queue") {
        await this.piRuntime.clearQueue(data.runtimeKey);
        return;
      }
      if (parsed.type === "abort_retry") {
        await this.piRuntime.abortRetry(data.runtimeKey);
        return;
      }
      if (parsed.type === "get_session_stats") {
        await this.piRuntime.getSessionStats(data.runtimeKey);
        return;
      }
      if (parsed.type === "interrupt") {
        await this.piRuntime.interrupt(data.runtimeKey);
        return;
      }
      if (parsed.type === "compact") {
        const ok = await this.piRuntime.compact(data.runtimeKey);
        if (!ok) {
          send(socket, {
            type: "error",
            code: "SESSION_RUNTIME_ERROR",
            message: "Compact rejected: pi session is not running or compaction failed",
          });
        }
        return;
      }
      if (parsed.type === "set_model") {
        if (typeof parsed.provider !== "string" || typeof parsed.modelId !== "string") return;
        await this.piRuntime.setModel(data.runtimeKey, parsed.provider, parsed.modelId);
        return;
      }
      if (parsed.type === "cycle_model") {
        await this.piRuntime.cycleModel(data.runtimeKey);
        return;
      }
      if (parsed.type === "set_thinking") {
        if (typeof parsed.level !== "string") return;
        await this.piRuntime.setThinking(data.runtimeKey, parsed.level);
        return;
      }
      if (parsed.type === "cycle_thinking") {
        await this.piRuntime.cycleThinking(data.runtimeKey);
        return;
      }
      if (parsed.type === "set_session_name") {
        if (typeof parsed.name !== "string" || parsed.name.length === 0) return;
        await this.piRuntime.setSessionName(data.runtimeKey, parsed.name);
        return;
      }
      if (parsed.type === "respond_ui") {
        if (typeof parsed.id !== "string" || parsed.id.length === 0) return;
        // 项目信任确认（open 阶段、spawn 前）先结算——请求 id 不在 runtime 的 pendingUi 里。
        // 只认发起询问的那个 socket 的回答：多端并发时别的 tab 不应能替它作答。
        const pendingTrust = this.trustRequests.get(parsed.id);
        if (pendingTrust) {
          if (pendingTrust.socket !== socket) return;
          pendingTrust.finish(parsed.cancelled !== true && parsed.confirmed === true);
          send(socket, { type: "pi_ui_resolved", id: parsed.id });
          return;
        }
        const response: PiUiResponse = parsed.cancelled
          ? { cancelled: true }
          : parsed.confirmed !== undefined
            ? { confirmed: parsed.confirmed }
            : { value: typeof parsed.value === "string" ? parsed.value : "" };
        this.piRuntime.respondUi(data.runtimeKey, parsed.id, response);
        return;
      }
    } catch (error) {
      console.error(`[pi-agent-stream] message error ${data.sessionId}`, error);
      send(socket, {
        type: "error",
        code: "SESSION_RUNTIME_ERROR",
        message: "Failed to handle pi stream message",
      });
    }
  }

  close(socket: StreamSocket): void {
    this.closedSockets.add(socket);
    // 未结算的信任确认按取消处理（打开的 socket 都关了，没人能回答）。
    for (const id of this.trustBySocket.get(socket) ?? []) {
      this.trustRequests.get(id)?.finish(false);
    }
    // 只断流订阅，不杀 RPC 进程（活会话保留供 reconnect；关闭走 RuntimeResources.close）。
    const stream = this.streams.get(socket);
    if (stream) {
      this.streams.delete(socket);
      void stream.close();
    }
    const data = sessionData(socket);
    if (data) {
      const set = this.socketsByRuntimeKey.get(data.runtimeKey);
      if (set) {
        set.delete(socket);
        if (set.size === 0) this.socketsByRuntimeKey.delete(data.runtimeKey);
      }
    }
  }

  private startStream(socket: StreamSocket, data: PiAgentWebSocketData): void {
    const emit: BatchEmit = (frame) => {
      socket.send(frame);
    };
    const onData = createBatchEmitter({
      emit,
      onRealtimeRow: (line) => {
        emit(line);
      },
    });
    const stream = this.piRuntime.stream(
      data.runtimeKey,
      onData,
      (error: Error) => {
        emit(
          JSON.stringify({
            type: "error",
            code: "SESSION_RUNTIME_ERROR",
            message: error.message,
          }),
        );
      },
      data.sinceId,
      data.sinceEpoch,
    );
    this.streams.set(socket, stream);
    let set = this.socketsByRuntimeKey.get(data.runtimeKey);
    if (!set) {
      set = new Set();
      this.socketsByRuntimeKey.set(data.runtimeKey, set);
    }
    set.add(socket);
  }

  /** agent-tui onModeSwitched：关该会话全部 pi-agent-stream WS（未切换端重连被守卫拒）。 */
  closeSessionSockets(runtimeKey: string): void {
    const sockets = [...(this.socketsByRuntimeKey.get(runtimeKey) ?? [])];
    for (const socket of sockets) socket.close();
  }
}

/** 客户端 images 附件的最小形状守卫（与 codex sanitizeCodexImages 同口径）。 */
const PI_IMAGE_MAX_BASE64_LENGTH = 10 * 1024 * 1024;
/** 单条消息图片张数上限（防单帧海量附件撑爆子进程 stdin / 内存）。 */
const PI_IMAGE_MAX_COUNT = 8;

export function sanitizePiImages(
  images: { data: string; mimeType: string }[] | undefined,
): { data: string; mimeType: string }[] | undefined {
  if (!Array.isArray(images)) return undefined;
  const clean = images.filter(
    (img): img is { data: string; mimeType: string } =>
      typeof img?.data === "string" &&
      img.data.length > 0 &&
      img.data.length <= PI_IMAGE_MAX_BASE64_LENGTH &&
      typeof img?.mimeType === "string" &&
      img.mimeType.length > 0,
  );
  const capped = clean.slice(0, PI_IMAGE_MAX_COUNT);
  return capped.length > 0 ? capped : undefined;
}

/** `/api/projects/:name/agent-sessions/:id/pi-agent-stream` → {projectName, sessionId}。 */
export const matchPiAgentStreamRoute = (
  pathname: string,
): { projectName: string; sessionId: string } | undefined => {
  const segments = pathname.split("/").filter(Boolean);
  if (
    segments.length !== 6 ||
    segments[0] !== "api" ||
    segments[1] !== "projects" ||
    segments[3] !== "agent-sessions" ||
    segments[5] !== "pi-agent-stream"
  ) {
    return undefined;
  }
  const projectName = decodePathSegment(segments[2]);
  const sessionId = decodePathSegment(segments[4]);
  if (!projectName || !sessionId) return undefined;
  return { projectName, sessionId };
};

export const handlePiAgentStreamUpgrade = async (
  request: Request,
  url: URL,
  projectsRoot: string,
  registry: SessionRegistry,
  server: UpgradeServer,
): Promise<{ matched: boolean; response?: Response }> => {
  const match = matchPiAgentStreamRoute(url.pathname);
  if (!match) {
    return { matched: false };
  }

  try {
    const project = await resolveProjectPath(projectsRoot, match.projectName);
    const metadata: SessionMetadata | undefined = await registry.getAgentMetadata(
      project.name,
      match.sessionId,
    );

    if (
      !metadata ||
      !metadata.provider ||
      getAgentProviderProfile(metadata.provider)?.transport !== "pi"
    ) {
      return {
        matched: true,
        response: jsonError("SESSION_STREAM_MISMATCH", "Session is not a pi session", 400),
      };
    }

    const since = url.searchParams.get("since");
    const sinceId = since && since.length <= 128 ? since : undefined;
    const epoch = url.searchParams.get("epoch");
    const sinceEpoch = epoch && epoch.length <= 64 ? epoch : undefined;

    if (
      server.upgrade(request, {
        data: {
          kind: "pi-agent-stream",
          sessionId: metadata.id,
          projectName: metadata.projectName,
          runtimeKey: metadata.runtimeKey,
          projectPath: metadata.projectPath,
          piSessionId: metadata.piSessionId,
          piSessionFile: metadata.piSessionFile,
          model: metadata.model,
          // 不传 thinkingLevel：metadata.effort 是 claude 的 effort 词表，与 pi 的
          // thinking level 不同域（M2 引入独立字段再接线，code review P2）。
          ...(sinceId ? { sinceId } : {}),
          ...(sinceEpoch ? { sinceEpoch } : {}),
        } satisfies PiAgentWebSocketData,
      })
    ) {
      return { matched: true };
    }

    return { matched: true, response: new Response("WebSocket upgrade required", { status: 426 }) };
  } catch (error) {
    if (error instanceof ProjectPathError) {
      return { matched: true, response: projectPathErrorResponse(error) };
    }

    throw error;
  }
};

const send = (socket: StreamSocket, message: PiAgentStreamServerMessage): void => {
  socket.send(JSON.stringify(message));
};

const sessionData = (socket: StreamSocket): PiAgentWebSocketData | undefined => {
  const data = socket.data;
  if (
    typeof data === "object" &&
    data !== null &&
    "kind" in data &&
    data.kind === "pi-agent-stream" &&
    "sessionId" in data
  ) {
    return data as PiAgentWebSocketData;
  }
  return undefined;
};

const decodePathSegment = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};
