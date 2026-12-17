import type {
  AgentProvider,
  AgentSession,
  AgentSessionMode,
  AgentSessionStatus,
  ApiErrorCode,
  ClaudeAutoRetryConfig,
  EffortLevel,
  OverviewCandidate,
  SessionCreatedBy,
  SessionShell,
  SessionType,
  TerminalSession,
  TerminalSessionStatus,
} from "@agents-remote/shared";
import { resolveAutoRetryCapability } from "@agents-remote/shared";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { getAgentProviderProfile } from "./agent-provider-profiles";
import type { ResolvedProjectPath } from "./project-paths";
import { extractLastCommand } from "./tmux-runtime";
import { getLastAssistantMessage } from "./agent-history";
import { sanitizePersistedModel, sanitizePiPersistedModel } from "./model-id";

export type SessionMetadata = {
  schemaVersion: 1;
  id: string;
  projectName: string;
  projectPath: string;
  type: SessionType;
  provider?: AgentProvider;
  displayName: string;
  status: AgentSessionStatus | TerminalSessionStatus;
  runtimeKey: string;
  createdAt: string;
  /** 最后活动时间：create/rename/setModel 等元数据操作写入，活动时由 recordActivity 按整分钟截断刷新。 */
  updatedAt: string;
  claudeSessionId?: string;
  /** ACP session id（acp provider）：agent 侧生成，spawn+loadSession 恢复用（setAcpSessionId 回写）。 */
  acpSessionId?: string;
  /** codex thread id（codex provider）：app-server thread UUID，spawn+thread/resume 恢复用。
   *  也是「app-server 直连会话 vs 存量 tmux codex 会话」的判据（有 id = 直连）。 */
  codexThreadId?: string;
  /** pi session id（pi provider）：`--session-id` 精确恢复（不存在则新建）。创建即钉
   *  randomUUID（与 claude 同款），此后 chat/terminal 形态接力共用。 */
  piSessionId?: string;
  /** pi session 文件路径（RPC get_state 回填；`--session <path>` 精确恢复）。 */
  piSessionFile?: string;
  model?: string;
  modelAlias?: string;
  permissionMode?: string;
  effort?: EffortLevel;
  /** 自动重试注入配置（claude）；缺省 = 默认关。 */
  autoRetry?: ClaudeAutoRetryConfig;
  /** 运行形态（双模式）；缺省 chat。仅 claude agent 会话写 terminal（agent-tui 切换时落盘）。 */
  mode?: AgentSessionMode;
  /** 人的「这件事办完了」时刻（settle，2026-11-13）；缺省 = 未了结。正交于 status：不删除、
   *  可继续打开，任何会话活动（recordActivity）自动清除。 */
  settledAt?: string;
  /** 血缘（M4）：admin session_create 创建的 child 会话带发起会话身份；其余入口缺省。 */
  createdBy?: SessionCreatedBy;
};

export type RuntimeStream = {
  close(): Promise<void> | void;
};

// 每个 WebSocket 客户端 attach 一个 tmux attach 子进程（Bun 原生 PTY）的句柄。
// write→PTY stdin（前端 input），resize→TIOCSWINSZ（前端 resize），close→kill+close（WS close），
// onExit→子进程退出回调（tmux session 被 kill / shell exit 时触发，作 ended 信号）。
export type AttachHandle = {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
  onExit(cb: (exitCode: number | null) => void): void;
};

export type AttachOptions = { cols: number; rows: number };

export type RuntimeResources = {
  exists(runtimeKey: string): Promise<boolean>;
  close(runtimeKey: string): Promise<void>;
  startTerminal?(metadata: SessionMetadata): Promise<void>;
  startAgent?(metadata: SessionMetadata): Promise<void>;
  capture?(runtimeKey: string): Promise<string>;
  attach?(
    runtimeKey: string,
    onData: (data: string) => void,
    onError: (error: Error) => void,
    opts: AttachOptions,
  ): Promise<AttachHandle>;
  /**
   * 批量返回当前存活的 runtimeKey 集合（terminal/非claude agent = `tmux list-sessions`；
   * claude = 进程内 exitCode===null）。供 SessionRegistry 做存活探活缓存，替代逐个
   * has-session spawn（1 次 list-sessions 替代 M 次 has-session）。可选，缺失则回退逐个 exists。
   */
  listAliveRuntimeKeys?(): Promise<Set<string>>;
};

/** 历史判活 map：原生会话 id（claudeSessionId/acpSessionId/codexThreadId）→ 活跃实例 ref
 *  （sessionId + 实时活动时间）。agent-history 三路组装消费（活跃条目 lastActivityAt 覆盖）。 */
export type ActiveAgentSessionRefMap = Map<string, { sessionId: string; updatedAt?: string }>;

export class SessionRegistryError extends Error {
  constructor(
    readonly code: Extract<ApiErrorCode, "SESSION_PROVIDER_UNAVAILABLE" | "SESSION_RUNTIME_ERROR">,
    message: string,
  ) {
    super(message);
    this.name = "SessionRegistryError";
  }
}

type SessionRegistryOptions = {
  /** 持久状态目录（sessions/ 唯一来源，跨重启保留）。 */
  stateDir: string;
  now?: () => Date;
  createId?: (type: SessionType) => string;
  runtime?: RuntimeResources;
};

type CreateAgentSessionInput = {
  project: ResolvedProjectPath;
  provider: AgentProvider;
  displayName?: string;
  claudeSessionId?: string;
  /** omp（ACP）历史恢复：agent 侧 session id，spawn 时经 session/load 全量回放。 */
  acpSessionId?: string;
  /** codex 历史恢复：thread id，spawn 时 thread/resume 回放（shared CreateAgentSessionRequest 同款）。 */
  codexThreadId?: string;
  /** pi 历史恢复：`--session-id`（缺文件新建）/ `--session <path>`（shared 同款）。 */
  piSessionId?: string;
  piSessionFile?: string;
  model?: string;
  permissionMode?: string;
  effort?: EffortLevel;
  /** 血缘（M4）：admin session_create 传 origin 身份；REST/其它入口缺省。 */
  createdBy?: SessionCreatedBy;
};

type CreateTerminalSessionInput = {
  project: ResolvedProjectPath;
  displayName?: string;
};

export class SessionRegistry {
  /**
   * 存活探活缓存 TTL：list-sessions 结果短时复用，避免每次 list/count 都 spawn。
   * 4× 前端 staleTime(5s)：降低 revalidate 撞缓存过期的相位耦合概率（降频非根除）。
   */
  private static readonly ALIVE_TTL_MS = 20_000;
  /** capture-pane 输出缓存 TTL：list/overview 短时重复读同一 pane 不重 spawn。 */
  private static readonly CAPTURE_TTL_MS = 5_000;
  /** recordActivity 分钟级平滑粒度：updatedAt 按整分钟截断，同分钟短路不写盘（用户要求不频繁写盘）。 */
  private static readonly ACTIVITY_MINUTE_MS = 60_000;

  private readonly sessionsDir: string;
  private readonly now: () => Date;
  private readonly createId: (type: SessionType) => string;
  private readonly runtime: RuntimeResources;
  /** 内存索引：sessionId → metadata，source of truth。启动 load 一次，写操作事件维护。 */
  private readonly index = new Map<string, SessionMetadata>();
  /** 落盘串行化队列（P3-11）：persistMetadata 经 promise 链排队，磁盘写入顺序 = 排队
   *  顺序，后到者的文件内容必含先到者字段。链上 catch 吞错防单次 IO 失败阻断后续。 */
  private persistQueue: Promise<void> = Promise.resolve();
  private indexLoadPromise: Promise<void> | null = null;
  /** 存活 runtimeKey 集合缓存（list-sessions + claude 进程内），TTL 见 ALIVE_TTL_MS。 */
  private aliveCache: { keys: Set<string>; expiresAt: number } | null = null;
  /** getAliveKeys 在途 promise：冷缓存时并发 caller 共享同一次 spawn（去重）。 */
  private aliveInFlight: Promise<Set<string>> | null = null;
  /** capture-pane 输出缓存（runtimeKey → {content, expiresAt}），TTL 见 CAPTURE_TTL_MS。 */
  private readonly captureCache = new Map<string, { content: string; expiresAt: number }>();

  /** 壳元数据变更回调（装配期注入，index.ts 接 SessionShellHub.scheduleBroadcast）：
   *  patchMetadata（非短路）/ createMetadata / removeMetadata 后触发。无 payload——
   *  消费方全量快照（合并广播语义），任何采集源（chat 状态机/TUI hooks/rename/close）
   *  经 registry 写入自动进同一推送通道，runtime 层零感知广播。 */
  onMetadataChanged: (() => void) | null = null;

  /** metadata 删除级联钩子（队列重物化 #11，index.ts 接 removeSessionQueue）：单点
   *  覆盖全部删除路径——队列盘面与 metadata 同生命周期，会话没了盘面必须清。 */
  onMetadataRemoved: ((sessionId: string) => void) | null = null;

  constructor(options: SessionRegistryOptions) {
    this.sessionsDir = join(options.stateDir, "sessions");
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? defaultCreateId;
    this.runtime = options.runtime ?? assumeRuntimeExists;
    // 启动即异步加载磁盘 metadata 到内存索引（不阻塞构造）；公共方法经 ensureLoaded 等它。
    void this.ensureLoaded();
  }

  /** 等待内存索引加载完成（懒触发，仅一次；失败置空允许下次重试）。 */
  private ensureLoaded(): Promise<void> {
    if (!this.indexLoadPromise) {
      this.indexLoadPromise = this.loadIndex().catch((error) => {
        this.indexLoadPromise = null;
        throw error;
      });
    }
    return this.indexLoadPromise;
  }

  /** 从磁盘一次性加载全部 metadata 到内存索引（复用 readMetadataFile/parseMetadata）。 */
  private async loadIndex() {
    await this.ensureSessionsDir();
    const files = await readdir(this.sessionsDir).catch((error: unknown) => {
      if (isNotFoundError(error)) return [];
      throw error;
    });
    // 并行读盘（旧实现逐个串行 await，冷启动随 session 数线性增长）。
    const metadatas = await Promise.all(
      files
        .filter((fileName) => fileName.endsWith(".json"))
        .map((fileName) => this.readMetadataFile(fileName)),
    );
    for (const metadata of metadatas) {
      if (metadata) this.index.set(metadata.id, metadata);
    }
  }

  /**
   * 存活 runtimeKey 集合（TTL 缓存）。优先用 runtime.listAliveRuntimeKeys（1 次 list-sessions
   * 替代 M 次 has-session）；缺失回退逐个 exists（collectAliveByExists）。结果在 ALIVE_TTL_MS 内复用。
   *
   * throw = 探测不可信（runtime.listAliveRuntimeKeys 失败，如 tmux server 重启中）。keepIfRuntimeExists
   * 见 throw 保守保留（不 hide 不删）——无法靠 exitCode 可靠区分「真的没有 session」与「探测暂时不可达」
   *（no server 也可能只是重启中），统一让读路径拒绝基于不可信结果做删除决策。
   *
   * in-flight 去重：冷缓存时并发 caller（listAllCandidates / listMetadata 对 N 个 entry 各调一次
   * keepIfRuntimeExists → getAliveKeys）共享同一次 spawn，否则 N 个 caller 各 spawn 一次 list-sessions。
   */
  private async getAliveKeys(): Promise<Set<string>> {
    const nowMs = this.now().getTime();
    if (this.aliveCache && this.aliveCache.expiresAt > nowMs) {
      return this.aliveCache.keys;
    }
    if (this.aliveInFlight) {
      return this.aliveInFlight;
    }
    this.aliveInFlight = (async () => {
      try {
        const keys = this.runtime.listAliveRuntimeKeys
          ? await this.runtime.listAliveRuntimeKeys()
          : await this.collectAliveByExists();
        this.aliveCache = { keys, expiresAt: nowMs + SessionRegistry.ALIVE_TTL_MS };
        return keys;
      } finally {
        this.aliveInFlight = null;
      }
    })();
    return this.aliveInFlight;
  }

  /** Fallback：runtime 未提供 listAliveRuntimeKeys 时，对 index 内全部 entry 逐个 exists。 */
  private async collectAliveByExists(): Promise<Set<string>> {
    const alive = new Set<string>();
    await Promise.all(
      Array.from(this.index.values()).map(async (entry) => {
        if (await this.runtime.exists(entry.runtimeKey)) alive.add(entry.runtimeKey);
      }),
    );
    return alive;
  }

  getRuntime() {
    return this.runtime;
  }

  async getTerminalMetadata(projectName: string, sessionId: string) {
    return this.getLiveMetadata(projectName, "terminal", sessionId);
  }

  async getAgentMetadata(projectName: string, sessionId: string) {
    return this.getLiveMetadata(projectName, "agent", sessionId);
  }

  /**
   * 非探活纯读：按 (projectName, sessionId) 取 metadata，agent/terminal 均匹配。
   * admin 工具面（session_read 等）专用——已死可恢复会话的 JSONL/rollout 仍在，
   * 观察不应触发探活清理副作用（getLiveMetadata 的 keepIfRuntimeExists 会清死 terminal）。
   */
  async peekMetadata(projectName: string, sessionId: string): Promise<SessionMetadata | undefined> {
    await this.ensureLoaded();
    const metadata = this.index.get(sessionId);
    if (!metadata || metadata.projectName !== projectName) return undefined;
    return metadata;
  }

  async setClaudeSessionId(
    sessionId: string,
    claudeSessionId: string,
    model?: string,
  ): Promise<void> {
    await this.ensureLoaded();
    // system.init 回传的是 CLI 解析后的具体 ID（干净）；仍过同一道闸，保持「model 入盘
    // 必经 model-id.ts」的单源约束（脏串宁可弃用也不落盘）。
    await this.patchMetadata(sessionId, (metadata) => {
      const updated: SessionMetadata = {
        ...metadata,
        claudeSessionId,
        updatedAt: this.now().toISOString(),
      };
      if (model) {
        const safe = sanitizePersistedModel(model);
        if (safe) updated.model = safe;
      }
      return updated;
    });
  }

  // ACP session id backfill：startAgent 内 session/new 返回后回调写入（镜像
  // setClaudeSessionId；API 重启后 spawn+loadSession 恢复会话靠它）。
  async setAcpSessionId(sessionId: string, acpSessionId: string): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) => ({
      ...metadata,
      acpSessionId,
      updatedAt: this.now().toISOString(),
    }));
  }

  // codex thread id backfill：startAgent 内 thread/start 返回后回调写入（镜像
  // setAcpSessionId；API 重启后 spawn+thread/resume 恢复会话靠它）。
  async setCodexThreadId(sessionId: string, codexThreadId: string): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) => ({
      ...metadata,
      codexThreadId,
      updatedAt: this.now().toISOString(),
    }));
  }

  // pi session id / file backfill：ensureRunning 的 RPC get_state 回填（创建即钉的 id 与
  // CLI 实际落盘文件对齐；`--session <path>` 精确恢复靠 file）。
  async setPiSessionId(
    sessionId: string,
    piSessionId: string,
    piSessionFile?: string,
  ): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) => {
      // get_state 每轮 refresh / 每次配置切换都回写——值未变就短路（返回 undefined 即
      // 不落盘、不刷 updatedAt；否则活动时间被状态回读污染，code review P2）。
      const unchanged =
        metadata.piSessionId === piSessionId &&
        (piSessionFile === undefined || metadata.piSessionFile === piSessionFile);
      if (unchanged) return undefined;
      return {
        ...metadata,
        piSessionId,
        ...(piSessionFile ? { piSessionFile } : {}),
        updatedAt: this.now().toISOString(),
      };
    });
  }

  /** codex 会话分流判据（index.ts exists/close）：按 runtimeKey 反查 codexThreadId——
   *  有 id = app-server 直连（codexRuntime），无 = 存量 tmux 透传（tmuxRuntime）。 */
  async getCodexThreadIdByRuntimeKey(runtimeKey: string): Promise<string | undefined> {
    await this.ensureLoaded();
    for (const metadata of this.index.values()) {
      if (metadata.type === "agent" && metadata.runtimeKey === runtimeKey) {
        return metadata.codexThreadId;
      }
    }
    return undefined;
  }

  // Persist a mid-session model switch to metadata.model, so API restart /
  // session reopen spawns the CLI with the switched model (the --model arg in
  // claude-runtime spawnClaudeDirect). Triggered via ClaudeRuntime onModelChange
  // when a <local-command-stdout>Set model to (id)</local-command-stdout> echo is
  // folded. Only updates model; claudeSessionId is untouched.
  /** turn 状态机唯一落盘点(onSessionStatusChange 回调)。不 bump updatedAt——updatedAt
   *  语义 = 活动时间(归 recordActivity),status 写不污染它。metadata 缺失(已关闭)静默忽略。 */
  async setAgentSessionStatus(sessionId: string, status: AgentSessionStatus): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) =>
      metadata.type !== "agent" ? undefined : { ...metadata, status },
    );
  }

  /** 双模式形态落盘（agent-tui 切换时调）。不 bump updatedAt——同 setAgentSessionStatus，
   *  mode 是运行形态不是活动。metadata 缺失（已关闭）静默忽略。 */
  async setAgentSessionMode(sessionId: string, mode: AgentSessionMode): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) =>
      metadata.type !== "agent" ? undefined : { ...metadata, mode },
    );
  }

  async setModel(sessionId: string, model: string): Promise<void> {
    await this.ensureLoaded();
    // 写边界归一（读边界 parseMetadata 也有同一道闸）：model 经 claude-runtime 已 sanitize，
    // 此处再兜一次防未来新调用点漏过——剥不出合法 token 则整体跳过（保留已存值）。
    await this.patchMetadata(sessionId, (metadata) => {
      const safe = sanitizePersistedModel(model);
      if (!safe) return undefined;
      return {
        ...metadata,
        model: safe,
        modelAlias: safe,
        updatedAt: this.now().toISOString(),
      };
    });
  }

  // Persist a mid-session permission-mode switch to metadata.permissionMode, so
  // an API restart (--resume) spawns the CLI with the switched mode (the
  // --permission-mode arg in claude-runtime spawnClaudeDirect). Triggered via
  // ClaudeRuntime onPermissionModeChange when a system.status{permissionMode}
  // echo is folded. Only updates permissionMode; claudeSessionId is untouched.
  // Symmetric to setModel above.
  async setPermissionMode(sessionId: string, permissionMode: string): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) => ({
      ...metadata,
      permissionMode,
      updatedAt: this.now().toISOString(),
    }));
  }

  // Persist the runtime effort level so an API restart (--resume) re-applies it via
  // CLAUDE_CODE_EFFORT_LEVEL env in spawnClaudeDirect. Symmetric to setModel/setPermissionMode.
  async setEffort(sessionId: string, effort: EffortLevel): Promise<void> {
    await this.ensureLoaded();
    await this.patchMetadata(sessionId, (metadata) => ({
      ...metadata,
      effort,
      updatedAt: this.now().toISOString(),
    }));
  }

  // Persist the claude auto-retry injection config (enabled:false = off).
  // Read fresh at schedule time by ClaudeRuntime's autoRetryConfigProvider.
  // Symmetric to renameAgentSession (project-scoped getMetadata validation).
  async setAgentAutoRetryConfig(
    projectName: string,
    sessionId: string,
    autoRetry: ClaudeAutoRetryConfig,
  ): Promise<AgentSession | undefined> {
    const metadata = await this.getMetadata(projectName, "agent", sessionId);

    if (!metadata) {
      return undefined;
    }

    // project 校验走前置 getMetadata，patch 基于 index 新值合并（校验与写之间并发
    // 关闭会话时 patch 返回 undefined，调用方拿到 undefined 而非投影旧值）。
    const updated = await this.patchMetadata(sessionId, (current) => ({
      ...current,
      autoRetry,
      updatedAt: this.now().toISOString(),
    }));
    return updated ? agentSessionFromMetadata(updated) : undefined;
  }

  // Read the claude auto-retry injection config by sessionId only (no project
  // scope, no runtime probe) — called from ClaudeRuntime's schedule for an
  // already-live process; getAgentMetadata's keepIfRuntimeExists probing and
  // its projectName requirement don't fit that call site.
  async getAgentAutoRetryConfig(sessionId: string): Promise<ClaudeAutoRetryConfig | undefined> {
    await this.ensureLoaded();
    return this.index.get(sessionId)?.autoRetry;
  }

  // Push 通知回填用（PWA 通知批）：仅按 sessionId 读内存索引，无 project 校验、
  // 无 runtime 探活——状态回调只有 id，projectName 在 registry 内部才知道。
  async describeSessionById(
    sessionId: string,
  ): Promise<{ projectName: string; displayName?: string } | undefined> {
    await this.ensureLoaded();
    const metadata = this.index.get(sessionId);
    if (!metadata) return undefined;
    return { projectName: metadata.projectName, displayName: metadata.displayName };
  }

  async countSessions(projectName: string) {
    // 直接用 listMetadata 计数（读内存索引 + 批量探活过滤），不走 listTerminalSessions
    // ——后者会对每个 terminal spawn capture-pane 提 lastCommand，但 count 只需数量，是纯浪费。
    const [agentMetadata, terminalMetadata] = await Promise.all([
      this.listMetadata("agent", projectName),
      this.listMetadata("terminal", projectName),
    ]);
    return {
      agentSessionCount: agentMetadata.length,
      terminalSessionCount: terminalMetadata.length,
    };
  }

  /** 历史判活 map 值：活跃实例 id + 实时活动时间（metadata.updatedAt，recordActivity 维护）。
   *  时间供历史条目覆盖 lastActivityAt——resume fork 语义下原 JSONL mtime 停更（CLI 写新
   *  fork 文件），mtime 不再代表活跃会话的真实活动时间。 */
  async getActiveClaudeSessionMap(projectName: string): Promise<ActiveAgentSessionRefMap> {
    const metadata = await this.listMetadata("agent", projectName);
    const map: ActiveAgentSessionRefMap = new Map();
    for (const m of metadata) {
      if (m.provider === "claude" && m.claudeSessionId) {
        map.set(m.claudeSessionId, { sessionId: m.id, updatedAt: m.updatedAt });
      }
    }
    return map;
  }

  /** omp 历史判活：acpSessionId → 活跃 agent session ref（与 getActiveClaudeSessionMap 同型）。 */
  async getActiveAcpSessionMap(projectName: string): Promise<ActiveAgentSessionRefMap> {
    const metadata = await this.listMetadata("agent", projectName);
    const map: ActiveAgentSessionRefMap = new Map();
    for (const m of metadata) {
      if (m.provider === "omp" && m.acpSessionId) {
        map.set(m.acpSessionId, { sessionId: m.id, updatedAt: m.updatedAt });
      }
    }
    return map;
  }

  /** codex 历史判活：codexThreadId → 活跃 agent session ref（与 getActiveAcpSessionMap 同型）。 */
  async getActiveCodexThreadMap(projectName: string): Promise<ActiveAgentSessionRefMap> {
    const metadata = await this.listMetadata("agent", projectName);
    const map: ActiveAgentSessionRefMap = new Map();
    for (const m of metadata) {
      if (m.provider === "codex" && m.codexThreadId) {
        map.set(m.codexThreadId, { sessionId: m.id, updatedAt: m.updatedAt });
      }
    }
    return map;
  }

  /** pi 历史判活：piSessionId → 活跃 agent session ref（与 getActiveCodexThreadMap 同型）。 */
  async getActivePiSessionMap(projectName: string): Promise<ActiveAgentSessionRefMap> {
    const metadata = await this.listMetadata("agent", projectName);
    const map: ActiveAgentSessionRefMap = new Map();
    for (const m of metadata) {
      if (m.provider === "pi" && m.piSessionId) {
        map.set(m.piSessionId, { sessionId: m.id, updatedAt: m.updatedAt });
      }
    }
    return map;
  }

  async listAgentSessions(projectName: string): Promise<AgentSession[]> {
    const metadata = await this.listMetadata("agent", projectName);
    return metadata.map(agentSessionFromMetadata);
  }

  async listTerminalSessions(projectName: string): Promise<TerminalSession[]> {
    const metadata = await this.listMetadata("terminal", projectName);
    // 并发对每个 terminal capture（TTL 缓存）提 lastCommand；captureSubtitle 内部容错（capture 失败
    // → undefined）。list 是 one-shot query（staleTime 5s 无 refetchInterval），用户进 workbench 才触发。
    return Promise.all(
      metadata.map(async (m) => terminalSessionFromMetadata(m, await this.captureSubtitle(m))),
    );
  }

  /**
   * 全 project 全类型候选聚合（GET /api/overview）：遍历内存索引全部 metadata（不分 project，一次
   * 遍历）→ 批量探活过滤（keepIfRuntimeExists：死 terminal 清理 + claude+claudeSessionId 保留）。
   * 只返回核心元数据，**不填 subtitle**——subtitle（terminal capture-pane）是纯装饰、且是 overview
   * 卡死主因（capture 阻塞拖垮整批），改由独立 listCandidateSubtitles / GET /api/overview/subtitles
   * 异步补全。替代前端 1+2N 瀑布的单后端聚合。
   */
  async listAllCandidates(): Promise<OverviewCandidate[]> {
    await this.ensureLoaded();
    // 排序复刻原 1+2N 前端聚合顺序：listProjects(项目名 localeCompare) → 同项目 agent 在 terminal 前
    // → 同类内 createdAt 升序（与 listMetadata 一致）。保证 grid/table 视图卡片顺序迁移后不变。
    const entries = Array.from(this.index.values()).sort((left, right) => {
      const byProject = left.projectName.localeCompare(right.projectName);
      if (byProject !== 0) return byProject;
      if (left.type !== right.type) return left.type === "agent" ? -1 : 1;
      return left.createdAt.localeCompare(right.createdAt);
    });
    const live = await Promise.all(entries.map((entry) => this.keepIfRuntimeExists(entry)));
    return live
      .filter((metadata): metadata is SessionMetadata => metadata !== null)
      .map((metadata) => metadataToCandidate(metadata));
  }

  /**
   * 会话壳快照（/api/sessions/stream 用）：listAllCandidates 的纯读版——存活口径一致
   * （terminal 需活；claude+claudeSessionId / omp+acpSessionId 有恢复抓手恒保留；TTL 窗口
   * 内刚 spawn 的走新鲜 exists 二次确认），但**不做 removeMetadata 破坏性清理**——广播环
   * 内禁破坏（快照→删→onMetadataChanged→再广播的递归面），registry 清理仍归 overview REST
   * 的 keepIfRuntimeExists。探测失败保守全含（同 listCandidateSubtitles 回退）。
   */
  async listAllShells(): Promise<SessionShell[]> {
    await this.ensureLoaded();
    const entries = Array.from(this.index.values()).sort((left, right) => {
      const byProject = left.projectName.localeCompare(right.projectName);
      if (byProject !== 0) return byProject;
      if (left.type !== right.type) return left.type === "agent" ? -1 : 1;
      return left.createdAt.localeCompare(right.createdAt);
    });
    let alive: Set<string> | null;
    try {
      alive = await this.getAliveKeys();
    } catch {
      alive = null; // 探测不可信：保守全含。
    }
    const shells: SessionShell[] = [];
    for (const metadata of entries) {
      if (
        alive &&
        !alive.has(metadata.runtimeKey) &&
        !SessionRegistry.hasRecoveryHandle(metadata)
      ) {
        try {
          if (this.runtime.exists && !(await this.runtime.exists(metadata.runtimeKey))) {
            continue; // 快照判死 + 新鲜确认：只从快照排除，不删 registry。
          }
        } catch {
          // 探测不可信：保守保留。
        }
      }
      shells.push(metadataToCandidate(metadata));
    }
    return shells;
  }

  /**
   * overview 第二阶段（GET /api/overview/subtitles）：为存活实例批量取卡片第二行，返回
   * `{ sessionId → subtitle }`。与 listAllCandidates 分离，让核心列表毫秒级返回、subtitle 慢填充。
   * - terminal = capture-pane 最后一行非空（captureSubtitle + captureWithCache 5s TTL）；
   *   agent = JSONL 最后一条 assistant 消息（getLastAssistantMessage，与项目总览
   *   session-routes.ts:90-93 同款机制，仅 claude 有 claudeSessionId 适用）。
   * - 用 getAliveKeys() 只读快照过滤（不调 keepIfRuntimeExists——后者有 removeMetadata 破坏性副作用，
   *   此端点必须纯读）；agent 侧 claude+claudeSessionId 即使不在存活集也保留（复刻 keepIfRuntimeExists
   *   特例，对齐 listAllCandidates 展示集合）。探测失败保守回退「全部实例」（capture 超时仍兜底）。
   *   复用 /api/overview 刚填充的同一 aliveCache → 通常 0 额外 list-sessions spawn。
   * - Promise.all + 内层各 Promise.allSettled（captureSubtitle / getLastAssistantMessage 均吞错返
   *   undefined）：单个失败 reject 不拖垮整批，terminal 与 agent 两路并行互不阻塞。只收非空字符串。
   */
  async listCandidateSubtitles(): Promise<Record<string, string>> {
    await this.ensureLoaded();
    const all = Array.from(this.index.values());
    const terminals = all.filter((m) => m.type === "terminal");
    // agent：仅 claude（有 claudeSessionId + projectPath）；codex 无 claudeSessionId 不适用
    //（与项目总览 session-routes.ts:89 的 if(s.claudeSessionId) guard 同源，codex 卡片项目总览也无第二行）。
    const agents = all.filter((m) => m.type === "agent" && m.claudeSessionId && m.projectPath);

    let alive: Set<string> | null;
    try {
      alive = await this.getAliveKeys();
    } catch {
      alive = null; // 探测不可信：保守回退全部实例，capture 超时兜底。
    }
    const liveTerminals = alive ? terminals.filter((m) => alive.has(m.runtimeKey)) : terminals;
    // claude+claudeSessionId 即使不在存活集也保留（与 listAllCandidates 的 keepIfRuntimeExists
    // 特例同源：已死 claude 有 JSONL 历史仍展示卡片，subtitle 同档读 JSONL）；terminal 已死会被
    // keepIfRuntimeExists 清理不展示，故纯 alive 过滤已对齐。
    const liveAgents = alive
      ? agents.filter(
          (m) => alive.has(m.runtimeKey) || (m.provider === "claude" && m.claudeSessionId),
        )
      : agents;

    const [terminalResults, agentResults] = await Promise.all([
      Promise.allSettled(
        liveTerminals.map(async (m) => ({ id: m.id, subtitle: await this.captureSubtitle(m) })),
      ),
      Promise.allSettled(
        liveAgents.map(async (m) => ({
          id: m.id,
          subtitle: (await getLastAssistantMessage(m.projectPath, m.claudeSessionId!)) ?? undefined,
        })),
      ),
    ]);
    const subtitles: Record<string, string> = {};
    for (const result of [...terminalResults, ...agentResults]) {
      if (result.status === "fulfilled" && result.value.subtitle) {
        subtitles[result.value.id] = result.value.subtitle;
      }
    }
    return subtitles;
  }

  async getAgentSession(projectName: string, sessionId: string): Promise<AgentSession | undefined> {
    const metadata = await this.getLiveMetadata(projectName, "agent", sessionId);
    return metadata ? agentSessionFromMetadata(metadata) : undefined;
  }

  /**
   * 自动重试控制端点的目标（status/cancel/fire）：pending 态挂在各 provider runtime 自己
   * 的 AutoRetryWatch 上，按 runtimeKey 索引。返回 provider 供调用方派发到对应 runtime。
   * 不支持自动重试的 provider / session 不存在 → undefined（调用方 404）。
   */
  async getAutoRetryTarget(
    projectName: string,
    sessionId: string,
  ): Promise<{ runtimeKey: string; provider: AgentProvider } | undefined> {
    const metadata = await this.getLiveMetadata(projectName, "agent", sessionId);
    if (!metadata) return undefined;
    // 能力表驱动（能力声明单源）：provider 无自动重试桥 / terminal 形态无 stdin 控制通道
    // → 无目标。判据必须含 mode——terminal 形态同样持有 resume id（`codex resume` 用），
    // 只看 id 会把 tmux 会话也放进来，而 runtime 里没有它的 watch entry（status 恒空、
    // fire 报假 pending）。
    const provider = metadata.provider;
    const profile = provider ? getAgentProviderProfile(provider) : undefined;
    if (
      !provider ||
      !profile ||
      !resolveAutoRetryCapability(profile.capabilities, metadata).supported
    ) {
      return undefined;
    }
    // codex chat 形态（app-server 进程内）必有 threadId：异常态（thread 未建立/丢失）没有
    // watch entry，防御性拦截（属 runtime 事实，非能力语义）。claude terminal 形态在上方
    // resolveAutoRetryCapability 已拒（TUI 无 stdin 控制通道）——控制端点随之 404；chat 期
    // 已调度的 pending 注入计时器随形态切换的清理属 runtime 生命周期（#8 范畴），挂账。
    if (profile.transport === "codex" && !metadata.codexThreadId) return undefined;
    return { runtimeKey: metadata.runtimeKey, provider };
  }

  /** 双模式形态分发（index.ts runtime.exists/close 的 claude 名分支用）：terminal 形态的
   *  claude 会话存活面在 tmux pane（headless 进程已让位），探活/关闭要落 tmuxRuntime。
   *  O(n) 内存索引扫描（exists/close 低频路径）。undefined = 非 agent / chat 形态。 */
  async getAgentModeByRuntimeKey(runtimeKey: string): Promise<AgentSessionMode | undefined> {
    await this.ensureLoaded();
    for (const metadata of this.index.values()) {
      if (metadata.type === "agent" && metadata.runtimeKey === runtimeKey) return metadata.mode;
    }
    return undefined;
  }

  /** 双模式恢复（API 重启）：全部 terminal 形态的 agent 会话（跨 project，纯读，参照
   *  listCandidateSubtitles 的只读范式——绝不调 keepIfRuntimeExists，那有 removeMetadata 副作用）。
   *  编排器启动时用它重挂状态文件 watcher：tmux pane 独立于 API 存活，但内存里的 fs.watch
   *  随进程消失，不重挂则 TUI 状态点停更。 */
  async listTerminalModeSessions(): Promise<
    Array<{ id: string; runtimeKey: string; status: SessionMetadata["status"] }>
  > {
    await this.ensureLoaded();
    return Array.from(this.index.values())
      .filter((metadata) => metadata.type === "agent" && metadata.mode === "terminal")
      .map((metadata) => ({
        id: metadata.id,
        runtimeKey: metadata.runtimeKey,
        status: metadata.status,
      }));
  }

  async getTerminalSession(
    projectName: string,
    sessionId: string,
  ): Promise<TerminalSession | undefined> {
    const metadata = await this.getLiveMetadata(projectName, "terminal", sessionId);
    if (!metadata) return undefined;
    return terminalSessionFromMetadata(metadata, await this.captureSubtitle(metadata));
  }

  async createAgentSession(input: CreateAgentSessionInput): Promise<AgentSession> {
    // claude 新会话创建即钉 claudeSessionId（双模式，2026-10-15）：--session-id 实测全新
    // id 专用（spawn 以 JSONL 存在性判定 resume/session-id），此后 TUI 切换随时可
    // --resume。恢复历史（input.claudeSessionId）沿用传入值。
    const claudeSessionId =
      input.claudeSessionId ?? (input.provider === "claude" ? randomUUID() : undefined);
    // pi 新会话同样创建即钉 session id（`--session-id` 对全新 id 即新建；此后
    // chat/terminal 接力与 API 重启 `--session-id` 恢复都用它）。恢复历史沿用传入值。
    const piSessionId = input.piSessionId ?? (input.provider === "pi" ? randomUUID() : undefined);
    // 恢复历史（传入了已有 session id）：该会话至少完整跑过一轮（历史条目来自已落盘
    // JSONL），初始态展示「最近一轮完成」而非 idle——idle 会让「切形态/重开会话」看起来
    // 像一轮都没跑过（2026-10-19 用户真机反馈）。真实结果由下一次 turn 覆盖。
    const resumed = Boolean(
      input.claudeSessionId || input.acpSessionId || input.codexThreadId || input.piSessionId,
    );
    const metadata = await this.createMetadata({
      project: input.project,
      type: "agent",
      provider: input.provider,
      displayName: input.displayName,
      claudeSessionId,
      acpSessionId: input.acpSessionId,
      codexThreadId: input.codexThreadId,
      piSessionId,
      piSessionFile: input.piSessionFile,
      model: input.model,
      permissionMode: input.permissionMode,
      effort: input.effort,
      createdBy: input.createdBy,
      initialStatus: resumed ? "done" : "idle",
    });

    try {
      await this.runtime.startAgent?.(metadata);
      // startAgent 期间 runtime 可能 backfill 了 thread/session id（codex threadId 回调
      // 是 fire-and-forget 异步写，probe-codex-ws 实锤 create 响应缺 codexThreadId）
      // ——读回权威态投影响应。只读内存索引（patchMetadata 先同步 index.set 再落盘），
      // 不走 getAgentMetadata：后者带 keepIfRuntimeExists 探活，会把「此刻 index 里的条目」
      // 写进存活快照 TTL 缓存，之后创建的会话在该窗口内被 alive 过滤误判为死
      //（listCandidateSubtitles/listAllShells 都读这个快照）。
      await this.ensureLoaded();
      return agentSessionFromMetadata(this.index.get(metadata.id) ?? metadata);
    } catch (error) {
      await this.removeMetadata(metadata.id);

      if (error instanceof SessionRegistryError) {
        throw error;
      }

      throw new SessionRegistryError("SESSION_RUNTIME_ERROR", "Unable to start agent session");
    }
  }

  async createTerminalSession(input: CreateTerminalSessionInput): Promise<TerminalSession> {
    const metadata = await this.createMetadata({
      project: input.project,
      type: "terminal",
      displayName: input.displayName,
    });

    try {
      await this.runtime.startTerminal?.(metadata);
      return terminalSessionFromMetadata(metadata);
    } catch (error) {
      await this.removeMetadata(metadata.id);
      throw error;
    }
  }

  async closeAgentSession(
    projectName: string,
    sessionId: string,
  ): Promise<AgentSession | undefined> {
    const metadata = await this.getMetadata(projectName, "agent", sessionId);

    if (!metadata) {
      return undefined;
    }

    await this.closeMetadata(metadata);
    return agentSessionFromMetadata({ ...metadata, status: "closed" });
  }

  async closeTerminalSession(
    projectName: string,
    sessionId: string,
  ): Promise<TerminalSession | undefined> {
    const metadata = await this.getMetadata(projectName, "terminal", sessionId);

    if (!metadata) {
      return undefined;
    }

    await this.closeMetadata(metadata);
    return terminalSessionFromMetadata({ ...metadata, status: "closed" });
  }

  async renameAgentSession(
    projectName: string,
    sessionId: string,
    displayName: string,
  ): Promise<AgentSession | undefined> {
    const metadata = await this.getMetadata(projectName, "agent", sessionId);

    if (!metadata) {
      return undefined;
    }

    // 同 setAgentAutoRetryConfig：project 校验前置，patch 基于 index 新值合并。
    const renamed = await this.patchMetadata(sessionId, (current) => ({
      ...current,
      displayName,
      updatedAt: this.now().toISOString(),
    }));
    return renamed ? agentSessionFromMetadata(renamed) : undefined;
  }

  async renameTerminalSession(
    projectName: string,
    sessionId: string,
    displayName: string,
  ): Promise<TerminalSession | undefined> {
    const metadata = await this.getMetadata(projectName, "terminal", sessionId);

    if (!metadata) {
      return undefined;
    }

    // 同 renameAgentSession：project 校验前置，patch 基于 index 新值合并。
    const renamed = await this.patchMetadata(sessionId, (current) => ({
      ...current,
      displayName,
      updatedAt: this.now().toISOString(),
    }));
    return renamed ? terminalSessionFromMetadata(renamed) : undefined;
  }

  /**
   * settle（人的「这件事办完了」）／恢复关注（settle=Boolean）——注意力生命周期，正交于
   * status（settle 不改 status、不删会话，可继续打开）。幂等：状态未变短路不写盘不广播。
   * 清除点不在这里：任何会话活动（recordActivity）自动清 settledAt（重新投入注意力）。
   */
  async settleAgentSession(
    projectName: string,
    sessionId: string,
    settled: boolean,
  ): Promise<AgentSession | undefined> {
    const updated = await this.patchSettledAt(projectName, "agent", sessionId, settled);
    return updated ? agentSessionFromMetadata(updated) : undefined;
  }

  async settleTerminalSession(
    projectName: string,
    sessionId: string,
    settled: boolean,
  ): Promise<TerminalSession | undefined> {
    const updated = await this.patchSettledAt(projectName, "terminal", sessionId, settled);
    return updated ? terminalSessionFromMetadata(updated) : undefined;
  }

  private async patchSettledAt(
    projectName: string,
    type: SessionType,
    sessionId: string,
    settled: boolean,
  ): Promise<SessionMetadata | undefined> {
    const metadata = await this.getMetadata(projectName, type, sessionId);

    if (!metadata) {
      return undefined;
    }

    // 幂等：目标态已成立 — 直接返回当前投影（不写盘不广播，也不回 undefined——路由幂等应 200）。
    if (Boolean(metadata.settledAt) === settled) {
      return metadata;
    }

    // 同 setAgentAutoRetryConfig：project 校验前置，patch 基于 index 新值合并（校验与写之间
    // 并发关闭会话时 patch 返回 undefined）。
    const updated = await this.patchMetadata(sessionId, (current) => {
      if (Boolean(current.settledAt) === settled) return undefined;
      const next: SessionMetadata = { ...current };
      if (settled) next.settledAt = this.now().toISOString();
      else delete next.settledAt;
      return next;
    });
    // 并发同向 settle（多设备 / sweeper 恰与点击撞车）：回调命中目标态返回 undefined，但会话
    // 仍在——回读当前投影，幂等请求仍应 200（只有真正被关闭才回 undefined → 404）。
    return updated ?? (await this.getMetadata(projectName, type, sessionId));
  }

  /**
   * 记录 session 真实活动（agent 收发消息 / terminal input-output）。updatedAt 按整分钟截断
   * （分钟级平滑）：同分钟内截断值不变 → 短路，既不写内存也不写盘；跨分钟才更新内存 index +
   * 落盘一次。list/overview 从内存 index 读 → 内存更新即立即反映「刚刚活动」；落盘仅持久化
   * （最多 1 次/分钟）。截断到分钟开始，值最多比实际活动早 59 秒，relativeTime 分钟级显示无感。
   */
  async recordActivity(sessionId: string): Promise<void> {
    await this.ensureLoaded();
    // 分钟截断短路挪进 patch fn（返回 undefined = 同分钟且无 settle 待清，跳过内存回写与落盘）。
    // settle 清除点收敛在此：任何会话活动（用户输入 / turn 活动 / 审批）都意味着重新投入注意力
    //（settle 语义见 docs/design/session-attention.md §4.3）。
    await this.patchMetadata(sessionId, (metadata) => {
      const truncatedMs =
        Math.floor(this.now().getTime() / SessionRegistry.ACTIVITY_MINUTE_MS) *
        SessionRegistry.ACTIVITY_MINUTE_MS;
      const truncatedIso = new Date(truncatedMs).toISOString();
      if (metadata.updatedAt === truncatedIso && !metadata.settledAt) return undefined;
      const next: SessionMetadata = { ...metadata, updatedAt: truncatedIso };
      delete next.settledAt;
      return next;
    });
  }

  /**
   * 全量 metadata 纯读（无 project 过滤、无 runtime 探活）——settle sweeper 用：探活会
   * removeMetadata 死 terminal，而自动 settle 只按业务判据（status/updatedAt）决策。
   */
  async listAllMetadata(): Promise<SessionMetadata[]> {
    await this.ensureLoaded();
    return Array.from(this.index.values());
  }

  private async listMetadata(type: SessionType, projectName: string) {
    await this.ensureLoaded();
    const scoped: SessionMetadata[] = [];
    for (const entry of this.index.values()) {
      if (entry.type === type && entry.projectName === projectName) {
        scoped.push(entry);
      }
    }
    const live = await Promise.all(scoped.map(async (entry) => this.keepIfRuntimeExists(entry)));

    return live
      .filter((entry): entry is SessionMetadata => entry !== undefined)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  private async getLiveMetadata(projectName: string, type: SessionType, sessionId: string) {
    const metadata = await this.getMetadata(projectName, type, sessionId);

    if (!metadata) {
      return undefined;
    }

    return this.keepIfRuntimeExists(metadata);
  }

  private async getMetadata(projectName: string, type: SessionType, sessionId: string) {
    await this.ensureLoaded();
    const metadata = this.index.get(sessionId);

    if (!metadata || metadata.projectName !== projectName || metadata.type !== type) {
      return undefined;
    }

    return metadata;
  }

  private async createMetadata(input: {
    project: ResolvedProjectPath;
    type: SessionType;
    provider?: AgentProvider;
    displayName?: string;
    claudeSessionId?: string;
    acpSessionId?: string;
    codexThreadId?: string;
    piSessionId?: string;
    piSessionFile?: string;
    model?: string;
    permissionMode?: string;
    effort?: EffortLevel;
    /** 血缘（M4）：admin session_create 传 origin 身份；metadata 落盘随持久化。 */
    createdBy?: SessionCreatedBy;
    /** agent 会话初始 turn 状态（createAgentSession 按新建/恢复区分注入）；缺省 idle。 */
    initialStatus?: AgentSessionStatus;
  }) {
    const id = this.createId(input.type);
    const timestamp = this.now().toISOString();
    const metadata: SessionMetadata = {
      schemaVersion: 1,
      id,
      projectName: input.project.name,
      projectPath: input.project.path,
      type: input.type,
      provider: input.provider,
      displayName: input.displayName ?? defaultDisplayName(input.type, input.provider, id),
      // agent = idle(turn 状态机初始态,OSC 7501 对齐——旧值 "running" 是进程存活语义,
      // 从不翻转,绿点永不灭即本批要修的缺陷);terminal = running(tmux 会话起来即存活)。
      // 恢复历史时由调用方注入 done——见 createAgentSession 注释。
      status: input.type === "agent" ? (input.initialStatus ?? "idle") : "running",
      runtimeKey: createRuntimeKey(input.project.name, input.type, input.provider, id),
      createdAt: timestamp,
      updatedAt: timestamp,
      claudeSessionId: input.claudeSessionId,
      acpSessionId: input.acpSessionId,
      codexThreadId: input.codexThreadId,
      piSessionId: input.piSessionId,
      piSessionFile: input.piSessionFile,
      // model 与 modelAlias 同源同归一（model 供 --resume 传给 CLI、modelAlias 供前端显示）。
      // pi 的 model id 是 provider 命名空间（可含 `/` 等），走专属形状闸（code review P2）。
      model:
        input.provider === "pi"
          ? sanitizePiPersistedModel(input.model)
          : sanitizePersistedModel(input.model),
      modelAlias:
        input.provider === "pi"
          ? sanitizePiPersistedModel(input.model)
          : sanitizePersistedModel(input.model),
      permissionMode: input.permissionMode,
      effort: input.effort,
      createdBy: input.createdBy,
    };

    // 纯新建（无读改写）：先落盘成功再进内存 index——写盘失败时 create reject、list 不见
    // 幻影条目（patch 路径的「先内存」是同步段原子所需，新建无此约束，恢复旧序）。
    await this.persistMetadata(metadata);
    this.index.set(metadata.id, metadata);
    this.onMetadataChanged?.();
    return metadata;
  }

  private async closeMetadata(metadata: SessionMetadata) {
    if (await this.runtime.exists(metadata.runtimeKey)) {
      await this.runtime.close(metadata.runtimeKey);
    }

    await this.removeMetadata(metadata.id);
  }

  /**
   * 有恢复抓手 = runtime 判死后仍能凭已落盘的会话 id 重新拉起，故应保留（不 hide 不删）。
   * 各 provider 的 runtime 语义不同，但判定口径必须一致——listAllShells（纯读壳快照）与
   * keepIfRuntimeExists（探活 + 清理）共用这一份，避免两处列举分支漂移。
   * - claude：非 tmux 直连进程，claudeSessionId 可 --resume。
   * - omp（ACP）：进程内对象，acpSessionId 可 loadSession（Phase 1 存量 provider "acp" 已由
   *   parseMetadata 归一化为 "omp"，同一分支接住）。缺 id（spawn 未完成）无恢复抓手 → 不保留。
   * - codex（app-server 直连）：进程内对象，codexThreadId 可 thread/resume。无 threadId 的
   *   存量 tmux codex 会话不走此分支（继续按 tmux 存活语义判）。
   * - pi（RPC 子进程）：piSessionId 可 `--session-id` / `--session <file>` 重新拉起。
   */
  private static hasRecoveryHandle(metadata: SessionMetadata): boolean {
    if (metadata.type !== "agent") return false;
    if (metadata.provider === "claude") return Boolean(metadata.claudeSessionId);
    if (metadata.provider === "omp") return Boolean(metadata.acpSessionId);
    if (metadata.provider === "codex") return Boolean(metadata.codexThreadId);
    if (metadata.provider === "pi") return Boolean(metadata.piSessionId);
    return false;
  }

  private async keepIfRuntimeExists(metadata: SessionMetadata) {
    // 存活集合是 TTL 快照（可能陈旧 / 探测失败），不得直接作破坏性 removeMetadata 的依据。
    let alive: Set<string>;
    try {
      alive = await this.getAliveKeys();
    } catch {
      // 探测不可信（tmux server 重启中等）：无法区分死活，保守保留（既不 hide 也不删）。
      return metadata;
    }
    if (alive.has(metadata.runtimeKey)) {
      return metadata;
    }

    if (SessionRegistry.hasRecoveryHandle(metadata)) {
      return metadata;
    }

    // 快照判死，但快照可能陈旧（TTL 窗口内刚 spawn 的 session 尚未进 list-sessions 结果）。
    // 新鲜 exists 二次确认才删：避免误删刚创建的 live session（旧实现每次 has-session 是新鲜的，
    // 不会误杀；TTL 快照引入了陈旧窗口，此二次确认补回该保证）。绝大多数 entry 走上面快路径
    //（快照判活），仅快照判死的少数才付这一次 exists spawn。
    // exists 现在会超时 reject（runTmux 超时兜底）：探测不可信时保守保留（语义同上面 getAliveKeys
    // 的 catch）——绝不因探测失败而误删 live session。
    try {
      if (this.runtime.exists && (await this.runtime.exists(metadata.runtimeKey))) {
        return metadata;
      }
    } catch {
      return metadata;
    }

    await this.removeMetadata(metadata.id);
    return undefined;
  }

  /**
   * capture-pane 输出（TTL 缓存）。缓存放 SessionRegistry 层（统一 this.now 可注入、可测），
   * TmuxRuntime.capture 回归无状态命令封装。list/overview/getTerminalSession 短时重复读同一 pane
   * 命中缓存不重 spawn。detail 主渲染走 tmux attach 实时流，capture 仅服务 lastCommand，5s TTL 无
   * 可见滞后。失败不缓存——下次重试。
   */
  private async captureWithCache(runtimeKey: string): Promise<string> {
    const nowMs = this.now().getTime();
    const cached = this.captureCache.get(runtimeKey);
    if (cached && cached.expiresAt > nowMs) {
      return cached.content;
    }
    if (!this.runtime.capture) {
      throw new SessionRegistryError("SESSION_RUNTIME_ERROR", "runtime capture unavailable");
    }
    const content = await this.runtime.capture(runtimeKey);
    this.captureCache.set(runtimeKey, {
      content,
      expiresAt: nowMs + SessionRegistry.CAPTURE_TTL_MS,
    });
    return content;
  }

  /**
   * candidate subtitle：terminal = capture-pane 最后一行非空（lastCommand）。agent 的 subtitle
   *（lastAssistantMessage）由 listCandidateSubtitles 直接调 getLastAssistantMessage 覆盖，不经本方法
   *（capture 对 agent 是 no-op，type 守卫拦截）。capture 失败容错返 undefined（卡片退化 2 行）。
   * listTerminalSessions / getTerminalSession 共用，集中 capture + 容错逻辑。
   */
  private async captureSubtitle(metadata: SessionMetadata): Promise<string | undefined> {
    if (metadata.type !== "terminal" || !metadata.runtimeKey || !this.runtime.capture) {
      return undefined;
    }
    try {
      return extractLastCommand(await this.captureWithCache(metadata.runtimeKey));
    } catch {
      return undefined;
    }
  }

  /**
   * 元数据变更单入口（P3-11 并发丢失修复）：读 index → patch 合并 → 回写 index 三步在
   * **同步段**内完成（async 函数首个 await 前同帧原子，并发 mutator 读到的必是前者合并
   * 结果）；落盘经 persistQueue 串行化并 await 本次写盘完成（保持旧 writeMetadata 的
   * await 持久性语义——调用方 await 返回后磁盘必已含本次字段，测试断言紧跟读盘不竞态）。
   * 旧实现 `index.get → 合并 → writeMetadata`（读与写盘跨多个 await）存在静默丢更新：
   * 并发 mutator（如高频 recordActivity vs setModel/setPermissionMode）互相覆盖字段，且
   * 磁盘可能落旧版本。对齐仓库先例 withStashLock / state.yaml writeQueue（单进程控制面
   * 足够）。patch 返回 undefined = 无需变更（recordActivity 同分钟短路）或入参被拒
   *（model sanitize 不通过 / type 守卫不匹配），短路跳过内存回写与落盘。
   * 返回合并后的 metadata（供调用方投影 AgentSession/TerminalSession），会话不存在或
   * 短路时返回 undefined。注意写盘失败时内存已更新而 API 返回错误——list 读内存会立即见
   * 新值，读写视图短暂分叉属预期（磁盘由下一次写补齐）。
   */
  private async patchMetadata(
    sessionId: string,
    patch: (metadata: SessionMetadata) => SessionMetadata | undefined,
  ): Promise<SessionMetadata | undefined> {
    const current = this.index.get(sessionId);
    if (!current) return undefined;
    const updated = patch(current);
    if (!updated) return undefined;
    this.index.set(sessionId, updated);
    await this.persistMetadata(updated);
    this.onMetadataChanged?.();
    return updated;
  }

  /**
   * 落盘（串行化）：排队进 persistQueue，自身含 ensureSessionsDir + writeFile，不回写
   * index（index 所有权归 patchMetadata / createMetadata）。返回值供需要等待本次写盘
   * 的调用方；队列链上 catch 吞错——内存 index 已是最新，单次 IO 失败不阻断后续排队，
   * 磁盘落后由下一次写补齐。
   */
  private persistMetadata(metadata: SessionMetadata): Promise<void> {
    const task = this.persistQueue.then(async () => {
      await this.ensureSessionsDir();
      await writeFile(this.metadataPath(metadata.id), `${JSON.stringify(metadata, null, 2)}\n`, {
        mode: 0o600,
      });
    });
    this.persistQueue = task.catch(() => {});
    return task;
  }

  private async readMetadataFile(fileName: string) {
    try {
      const raw = await readFile(join(this.sessionsDir, fileName), "utf8");
      return parseMetadata(raw);
    } catch (error) {
      if (isNotFoundError(error)) {
        return undefined;
      }

      throw error;
    }
  }

  /** 该 sessionId 是否仍有 metadata（index 复查）。boot 孤儿 GC 删盘面前的二次确认
   *  （security review P2-3）：listAllCandidates 的 live 快照有探活 await 窗口，
   *  期间新建的会话不在内。 */
  async hasSessionMetadata(sessionId: string): Promise<boolean> {
    await this.ensureLoaded();
    return this.index.has(sessionId);
  }

  private async removeMetadata(sessionId: string) {
    // 同步清 capture 缓存 entry，避免死/关闭 session 的 capture 文本残留（captureCache 无主动淘汰）。
    const metadata = this.index.get(sessionId);
    if (metadata) this.captureCache.delete(metadata.runtimeKey);
    await rm(this.metadataPath(sessionId), { force: true });
    this.index.delete(sessionId);
    this.onMetadataChanged?.();
    this.onMetadataRemoved?.(sessionId);
  }

  private async ensureSessionsDir() {
    await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
  }

  private metadataPath(sessionId: string) {
    return join(this.sessionsDir, `${sessionId}.json`);
  }
}

export const createRuntimeKey = (
  projectName: string,
  type: SessionType,
  provider: AgentProvider | undefined,
  sessionId: string,
) => {
  const projectKey = safeProjectKey(projectName);
  // provider 段承载 **transport 家族**（非 CLI 名）：omp → "acp"。这样同一协议的多个 CLI
  // 共享一段（isAcpSessionName / attach / close 按段判定），且 provider 改名（acp→omp）
  // 不影响既有会话的 runtimeKey。见 AgentProviderTransport 注释。
  const providerPart =
    type === "agent" ? (getAgentProviderProfile(provider)?.transport ?? provider) : undefined;
  const prefix = process.env.AGENTS_REMOTE_SESSION_PREFIX ?? "ar";
  return [prefix, type, providerPart, projectKey, sessionId.slice(0, 12)].filter(Boolean).join("-");
};

const defaultCreateId = (type: SessionType) => {
  const prefix = type === "agent" ? "agent" : "terminal";
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
};

const defaultDisplayName = (
  type: SessionType,
  provider: AgentProvider | undefined,
  sessionId: string,
) => {
  const suffix = sessionId.split("_").at(-1)?.slice(0, 6) ?? sessionId.slice(0, 6);

  if (type === "agent") {
    const profile = getAgentProviderProfile(provider);
    return `${profile?.displayNamePrefix ?? "Claude Agent"} ${suffix}`;
  }

  return `Terminal ${suffix}`;
};

const safeProjectKey = (projectName: string) => {
  const slug = projectName
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const hash = createHash("sha256").update(projectName).digest("hex").slice(0, 8);
  return `${slug || "project"}-${hash}`;
};

const parseMetadata = (raw: string): SessionMetadata | undefined => {
  // 损坏 metadata 不炸 loadIndex（security review P1 同族）：单个坏文件 = 该会话
  // 暂时不可见，好过 Promise.all 整体 reject 让控制面起不来。
  let rawParsed: Record<string, unknown>;
  try {
    rawParsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    console.error("[session-registry] corrupt metadata file, skipping");
    return undefined;
  }
  // Backward compat: old metadata files use "tmuxSessionName"
  if (typeof rawParsed.runtimeKey !== "string" && typeof rawParsed.tmuxSessionName === "string") {
    rawParsed.runtimeKey = rawParsed.tmuxSessionName;
  }
  // claude2 → claude 归一化：二代实现已取代一代，存量 metadata 的 provider 仍是旧值 "claude2"。
  // 不归一化则 keepIfRuntimeExists 的 `provider === "claude"` 保留分支失配，claude 会话（非 tmux，
  // alive/exists 均不命中）会被当死会话误删 metadata 文件（2026-08-18 改名误删事故）。
  if (rawParsed.provider === "claude2") {
    rawParsed.provider = "claude";
  }
  // provider 正名：ACP 是协议不是 CLI，存量 metadata 里 provider 值为 "acp"（Phase 1 PoC
  // 只有 omp 一个 ACP CLI 时用协议名当 provider）。改名后归一化为 "omp"——内存层归一，
  // 不重写磁盘（runtimeKey 段本就是 transport "acp"，无需改）。不归一则 provider 白名单/
  // AgentPanelRouter 分流失配、acp 会话被当未知 provider。
  if (rawParsed.provider === "acp") {
    rawParsed.provider = "omp";
  }
  const parsed = rawParsed as Partial<SessionMetadata>;

  if (
    parsed.schemaVersion !== 1 ||
    typeof parsed.id !== "string" ||
    typeof parsed.projectName !== "string" ||
    typeof parsed.projectPath !== "string" ||
    (parsed.type !== "agent" && parsed.type !== "terminal") ||
    typeof parsed.displayName !== "string" ||
    typeof parsed.status !== "string" ||
    typeof parsed.runtimeKey !== "string" ||
    typeof parsed.createdAt !== "string" ||
    typeof parsed.updatedAt !== "string"
  ) {
    return undefined;
  }

  // model 存量脏值归一（2026-10-02，§6.13 第十三批③）：旧版把 CLI「Set model to」显示串
  // （code span 反引号 + (resolved) 注解）整串写进了 metadata.model/modelAlias。model 会被
  // 后续 system.init 覆盖成干净值，modelAlias 却没人再写——而前端优先读 modelAlias
  //（ClaudeSessionDetailRoute），于是显示层一直带反引号。此处读取即归一（内存层，不重写
  // 磁盘，与上面 claude2/acp provider 归一同一手法）：非法/剥不出 token 则抹掉该字段，
  // 前端回落 model / 默认展示。
  parsed.model = sanitizePersistedModel(parsed.model);
  parsed.modelAlias = sanitizePersistedModel(parsed.modelAlias);

  // 血缘字段归一（M4）：可选零迁移——旧 metadata 无此字段（undefined 存活）；畸形值
  //（手改/旧版本写坏）抹掉而非 propagate，消费方拿到的要么是合法形状要么没有。
  if (parsed.createdBy !== undefined) {
    const cb = parsed.createdBy as { projectName?: unknown; sessionId?: unknown } | null;
    if (
      cb === null ||
      typeof cb !== "object" ||
      typeof cb.projectName !== "string" ||
      typeof cb.sessionId !== "string"
    ) {
      delete parsed.createdBy;
    }
  }

  // turn 状态恢复归一(仅 agent;OSC 7501 对齐):①存量 metadata 恒 "running"(旧版从不
  // 更新)= 进程存活语义 → 按 idle 解释;②"working"/"blocked" 意味着 API 上次退出时 turn
  // 在飞——CLI 子进程随之已死、ApprovalRegistry 已清空,turn 不可能恢复,统一降级 idle
  // (恢复后待输入)。done/error/idle 按值存活(survives until replaced)。内存层归一,
  // 不重写磁盘。
  if (parsed.type === "agent") {
    // 存量磁盘值仍是宽 string(旧版写 "running"),归一比较按原值走,不窄化。
    const status = parsed.status as string;
    if (status === "running" || status === "working" || status === "blocked") {
      parsed.status = "idle";
    }
  }

  return parsed as SessionMetadata;
};

const assumeRuntimeExists: RuntimeResources = {
  async exists() {
    return true;
  },
  async close() {},
  async startAgent() {},
  async capture() {
    return "";
  },
  async attach() {
    return {
      write() {},
      resize() {},
      close() {},
      onExit() {},
    };
  },
};

const metadataToCandidate = (metadata: SessionMetadata, subtitle?: string): OverviewCandidate => ({
  type: metadata.type,
  projectName: metadata.projectName,
  sessionId: metadata.id,
  displayName: metadata.displayName,
  status: metadata.status,
  provider: metadata.provider,
  mode: metadata.mode,
  updatedAt: metadata.updatedAt,
  // createdAt 仅 agent 携带（OverviewCandidate 契约「AgentSession 有，terminal 无」）：
  // 消费面 `updatedAt ?? createdAt` 回退链对 terminal 只落 updatedAt，缺失时整槽不渲染，
  // 不回退创建时间（§4.8 时间口径，2026-11-02 统一行形批 review 定案）。
  createdAt: metadata.type === "agent" ? metadata.createdAt : undefined,
  subtitle,
  settledAt: metadata.settledAt,
  createdBy: metadata.createdBy,
});

const agentSessionFromMetadata = (metadata: SessionMetadata): AgentSession => ({
  id: metadata.id,
  projectName: metadata.projectName,
  provider: metadata.provider ?? "claude",
  displayName: metadata.displayName,
  status: metadata.status as AgentSessionStatus,
  createdAt: metadata.createdAt,
  model: metadata.model,
  modelAlias: metadata.modelAlias,
  permissionMode: metadata.permissionMode,
  effort: metadata.effort,
  claudeSessionId: metadata.claudeSessionId,
  acpSessionId: metadata.acpSessionId,
  codexThreadId: metadata.codexThreadId,
  piSessionId: metadata.piSessionId,
  piSessionFile: metadata.piSessionFile,
  autoRetry: metadata.autoRetry,
  mode: metadata.mode,
  updatedAt: metadata.updatedAt,
  settledAt: metadata.settledAt,
  createdBy: metadata.createdBy,
});

const terminalSessionFromMetadata = (
  metadata: SessionMetadata,
  lastCommand?: string,
): TerminalSession => ({
  id: metadata.id,
  projectName: metadata.projectName,
  displayName: metadata.displayName,
  status: metadata.status as TerminalSessionStatus,
  updatedAt: metadata.updatedAt,
  lastCommand,
  settledAt: metadata.settledAt,
});

const isNotFoundError = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
