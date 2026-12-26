import type { ThreadMessageLike } from "@assistant-ui/react";
import type { PiAgentStreamServerMessage, PiStreamServerMessage } from "@agents-remote/shared";

// pi 帧管道（项目级 provider 用；原全局聊天 adapter 的纯函数部分抽出）：
// Pass 1 = applyPiFrame 把原始帧进唯一 state 有序日志（rawMessages），Pass 2 =
// piFramesToThreadMessages 纯函数派生渲染列表。字段形状对齐 pi RPC（见 api 端透传注释）。
//
// 本文件只含纯函数 + 局部类型，不含 hook/WS —— 消费者为 pi-agent-adapter（项目级会话）。
// 见 shared/src/index.ts「web 端消费 pi_event 时按需声明局部类型解码」注释。
// 形状与 @earendil-works/pi-ai types.d.ts 的 Message union 对齐（子集解码）。

type PiTextContent = { type: "text"; text: string };
type PiThinkingContent = { type: "thinking"; thinking: string };
type PiImageContent = { type: "image"; data: string; mimeType: string };
type PiToolCall = {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type PiUserMessage = {
  role: "user";
  content: string | (PiTextContent | PiImageContent)[];
  timestamp: number;
};

export type PiAssistantMessage = {
  role: "assistant";
  content: (PiTextContent | PiThinkingContent | PiToolCall)[];
  stopReason?: string;
  errorMessage?: string;
  timestamp: number;
};

export type PiToolResultMessage = {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  // pi 1.10 标准路径是 content block 数组；defensive 兼容字符串（子集解码不设全信）。
  content: string | (PiTextContent | PiImageContent)[];
  // 工具自定义 details（如 codemode 的 { calls, fullOutputPath }）——原样透传到 UI artifact。
  details?: unknown;
  isError: boolean;
  timestamp: number;
};
// pi 上下文里还有 role:"system" 消息（含 pi-keeper 注入的隐藏纠正等）——不进渲染
// 投影（Pass 2 跳过），但会作为 message_start/end 帧到达，必须能安全进 raw 日志。
export type PiSystemMessage = {
  role: "system";
  content: string;
  timestamp?: number;
};

// 扩展注入的自定义消息（`sendCustomMessage`）——pi-code 后台命令完成通知即
// `customType:"bash-background"`、`display:true`。display !== true 不渲染（只留 raw）。
export type PiCustomMessage = {
  role: "custom";
  customType: string;
  content: unknown;
  display?: boolean;
  details?: unknown;
  timestamp?: number;
};

export type PiMessage =
  | PiUserMessage
  | PiAssistantMessage
  | PiToolResultMessage
  | PiSystemMessage
  | PiCustomMessage;

type PiEvent = { type: string } & Record<string, unknown>;

/** RPC assistantMessageEvent 的 delta 形状（pi-ai 子集；服务端透传，见 pi-agent-runtime）。 */
type PiAssistantDelta = {
  type?: string;
  contentIndex?: number;
  delta?: unknown;
  content?: unknown;
  toolCall?: unknown;
  message?: unknown;
  error?: unknown;
};

export type PiUserEchoFrame = { type: "pi_user_echo"; text: string; uuid: string };
export type PiEventFrameMsg = { type: "pi_event"; event: PiEvent };

// ── state 模型（raw 日志 + 派生渲染，State/Render 分离）────────────────
//
// Pass 1（handleFrame）：全部原始帧进唯一 state 有序日志 `rawMessages`（pi_event /
// pi_user_echo 都进，不在此阶段做渲染决策），标量 state（isRunning/connected）就地更新。
// Pass 2（useMemo 纯函数 piFramesToThreadMessages）：从 raw 派生 ThreadMessageLike[]
// 给 assistant-ui。tool_result 按 toolCallId 回填到 assistant 消息的 tool-call part
//（与 claude-adapter applyToolResultsToMessages 同语义，但 pi 的 result 是独立 message
// 而非 content block，天然有序无需倒扫）。

// `entryId` = pi session entry 的 id（`pi_user_entry` 补充帧按文本回挂）——checkpoint 锚，
// Pass 2 投影进 `metadata.custom.sourceUuids`（与 claude 的 uuid 锚同一消费面）。
export type PiRawItem =
  | { kind: "echo"; text: string; uuid: string; confirmed: boolean; entryId?: string }
  | { kind: "message"; message: PiMessage; final: boolean; entryId?: string };

/** checkpoint 元数据投影（user 气泡的 sourceUuids = 其 pi entryId）。 */
const entryMetadata = (entryId: string | undefined): ThreadMessageLike["metadata"] =>
  entryId ? { custom: { sourceUuids: [entryId] } } : undefined;

/**
 * RPC message_update 的 delta 累积（copy-on-write）：项目级 provider 的服务端**透传**
 * pi 原始 assistantMessageEvent（不再每条 delta 广播全量快照——那是 O(T²) 线上字节 +
 * live 缓冲内存平方增长，perf review P0）。以 raw 尾部未完成的 assistant 条目为 base：
 * text/thinking 按 contentIndex 累积、*_end 用权威 content 覆盖、toolcall_end 用完整
 * toolCall 覆盖（start/delta 阶段无 name/id）、done/error 返回事件自带的完整 message。
 * 返回 null = 该 delta 无法应用（由调用方丢弃；message_end 的完整 message 兜底终态）。
 */
export function accumulatePiAssistantDelta(
  base: PiAssistantMessage,
  delta: PiAssistantDelta,
): PiAssistantMessage | null {
  if (!delta || typeof delta.type !== "string") return null;
  if (delta.type === "done") {
    const message = delta.message as PiAssistantMessage | undefined;
    return message && typeof message === "object" ? message : null;
  }
  if (delta.type === "error") {
    const message = delta.error as PiAssistantMessage | undefined;
    return message && typeof message === "object" ? message : null;
  }
  const content = base.content.map((block) => ({ ...block })) as PiAssistantMessage["content"];
  const rawIndex = typeof delta.contentIndex === "number" ? delta.contentIndex : -1;
  // contentIndex 缺失（协议异常）时按「同类型尾块」定位，再不行追加到尾部——不能用
  // -1 写 `content[-1]`（数组非索引属性，JSON 化时静默丢失 = 该 delta 白算）。
  const resolveIndex = (expected: string): number => {
    if (rawIndex >= 0) return rawIndex;
    return content.length > 0 && content[content.length - 1]?.type === expected
      ? content.length - 1
      : content.length;
  };
  const setBlockAt = (
    at: number,
    block: PiAssistantMessage["content"][number],
  ): PiAssistantMessage["content"][number] => {
    while (content.length <= at) content.push({ type: "text", text: "" });
    content[at] = block;
    return block;
  };
  const setBlock = (
    block: PiAssistantMessage["content"][number],
  ): PiAssistantMessage["content"][number] => setBlockAt(resolveIndex(block.type), block);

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
      if (block.type === "text") block.text = String(block.text ?? "") + String(delta.delta ?? "");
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
      if (block.type === "thinking") {
        block.thinking = String(block.thinking ?? "") + String(delta.delta ?? "");
      }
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
        setBlock({ ...toolCall, type: "toolCall" } as PiAssistantMessage["content"][number]);
      }
      break;
    }
    default:
      break;
  }
  return { ...base, content };
}

/** message_start{user} 与 pending echo 的文本对齐：命中则确认（复用条目），否则新建。 */
function reconcileUserStart(raw: PiRawItem[], message: PiUserMessage): PiRawItem[] {
  const text = userMessageText(message);
  for (let i = raw.length - 1; i >= 0; i--) {
    const item = raw[i];
    if (item.kind !== "echo") continue;
    if (item.confirmed) break; // 只对齐最近的 pending echo
    if (item.text === text) {
      const next = [...raw];
      next[i] = { ...item, confirmed: true };
      return next;
    }
    break; // 最近一个 pending echo 文本不匹配 → 不再往前找（顺序发送，只对齐尾部）
  }
  return [...raw, { kind: "message", message, final: true }];
}

export function userMessageText(message: PiUserMessage): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

/** toolResult 的展示文本：兼容 block 数组与裸字符串（子集解码不保证形状）。 */
function toolResultText(message: PiToolResultMessage): string {
  const { content } = message;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

/** custom message 的展示文本（content 可能是 string 或 text block 数组）。 */
export function customMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string"
        ? (c as { text: string }).text
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

/**
 * Pass 2 纯函数：raw 日志 → ThreadMessageLike[]。
 * - echo（未确认）→ user 气泡（isOptimistic 语义：uuid 作 id，确认后由 message 条目接管）。
 * - user/assistant message → 气泡；assistant content 的 TextContent→text part、
 *   ThinkingContent→reasoning part。ToolCall 不内联进 assistant 气泡，而是拆成独立
 *   `role:"system"` tool-card 消息（对齐 Claude/Codex/ACP 投影）：纯思考气泡因此满足
 *   `isReasoningOnlyAssistantMessage` 准入，可与前后 tool-card 一起并入活动组。
 * - toolResult message → 不产气泡，按 toolCallId 回填前文 tool-card 的
 *   metadata.custom（result / artifact / isError）。
 */
export function piFramesToThreadMessages(raw: PiRawItem[]): ThreadMessageLike[] {
  const messages: ThreadMessageLike[] = [];
  for (const item of raw) {
    if (item.kind === "echo") {
      messages.push({
        role: "user",
        content: item.text,
        id: `echo-${item.uuid}`,
        ...(item.entryId ? { metadata: entryMetadata(item.entryId) } : {}),
      });
      continue;
    }
    const m = item.message;
    if (m.role === "user") {
      messages.push({
        role: "user",
        content: userMessageText(m),
        ...(item.entryId ? { metadata: entryMetadata(item.entryId) } : {}),
      });
      continue;
    }
    if (m.role === "assistant") {
      let parts: unknown[] = [];
      const blocks = Array.isArray(m.content) ? m.content : [];
      let emitted = false;
      const flushAssistant = () => {
        if (parts.length === 0) return;
        messages.push({
          role: "assistant",
          content: parts as ThreadMessageLike["content"],
        });
        emitted = true;
        parts = [];
      };
      for (const c of blocks) {
        if (c.type === "text") {
          parts.push({ type: "text", text: c.text });
        } else if (c.type === "thinking") {
          parts.push({ type: "reasoning", text: c.thinking });
        } else {
          // 流式 toolcall_start 占位 / 畸形帧（id 或 name 缺失）不投影——等 toolcall_end
          // 覆盖完整 toolCall 后再产卡：缺 id 的卡无法被 toolResult 回填（严格按 id 匹配），
          // 缺 name 的卡工具名空。
          if (!c.id || !c.name) continue;
          // toolCall 前先发射累积的 reasoning/text 气泡，保持原始块顺序。
          flushAssistant();
          emitted = true;
          messages.push({
            role: "system",
            content: "",
            ...(c.id ? { id: `tool-${c.id}` } : {}),
            metadata: {
              custom: {
                systemMessageType: "tool-card",
                toolName: c.name,
                toolCallId: c.id,
                args: c.arguments ?? {},
                argsText: JSON.stringify(c.arguments ?? {}),
                // 独立 raw 工具卡（无同气泡伴随文本 part）→ 显式关左连接线（Codex/ACP 同约定）。
                toolIndent: false,
                sourceUuids: [],
              },
            },
          });
        }
      }
      flushAssistant();
      // 空 content（协议异常）或仅有流式 toolcall 占位时保持一条空 assistant 消息，
      // 渲染占位不崩、流式期间气泡不凭空消失。
      if (!emitted) {
        messages.push({ role: "assistant", content: [] as ThreadMessageLike["content"] });
      }
      continue;
    }
    // 其余 role（system / custom 等）不进渲染投影（state 仍保留，UI = f(state) 的子集投影）。
    if (m.role === "custom") {
      // 扩展注入的自定义消息（如 pi-code 后台任务完成通知）：仅 display:true 才进渲染，
      // 投影为 system 消息走通知行（MessageRouter 按 systemMessageType 路由）。
      if (typeof m.customType !== "string" || !m.customType) continue;
      if (m.display !== true) continue;
      const text = customMessageText(m.content);
      if (!text) continue;
      messages.push({
        role: "system",
        content: [{ type: "text", text }],
        metadata: {
          custom: {
            systemMessageType: m.customType,
            ...(m.details != null ? { details: m.details } : {}),
          },
        },
      });
      continue;
    }
    if (m.role !== "toolResult") continue;
    // toolResult：回填前文同 toolCallId 的独立 tool-card（metadata.custom）。
    const resultText = toolResultText(m);
    for (let i = messages.length - 1; i >= 0; i--) {
      const bubble = messages[i];
      if (bubble.role !== "system") continue;
      const custom = (bubble.metadata?.custom ?? {}) as Record<string, unknown>;
      if (custom.systemMessageType !== "tool-card" || custom.toolCallId !== m.toolCallId) continue;
      messages[i] = {
        ...bubble,
        metadata: {
          ...bubble.metadata,
          custom: {
            ...custom,
            result: resultText,
            ...(m.details != null ? { artifact: m.details } : {}),
            ...(m.isError ? { isError: true } : {}),
          },
        },
      } as ThreadMessageLike;
      break;
    }
  }
  return messages;
}

// ── Pass 1：帧进 raw 日志（含标量更新）──────────────────────────────────────

/**
 * 导出为纯函数（raw → next raw 供单测）；adapter 内只做 setter 接线。
 */
/**
 * `pi_user_entry` 的 entryId 按文本回挂：从尾部找同文本、尚未绑定 entryId 的 user 条目
 *（live 是待确认 echo，回放是 user message 条目）；找不到 → 原样返回（该气泡只是没有
 * checkpoint 入口，不影响消息本身）。
 */
function bindUserEntry(raw: PiRawItem[], entryId: string, text: string): PiRawItem[] {
  const normalized = text.trim();
  for (let i = raw.length - 1; i >= 0; i--) {
    const item = raw[i];
    const itemText =
      item.kind === "echo"
        ? item.text
        : item.message.role === "user"
          ? userMessageText(item.message)
          : undefined;
    if (itemText === undefined || item.entryId) continue;
    if (itemText.trim() !== normalized) continue;
    const next = [...raw];
    next[i] = { ...item, entryId };
    return next;
  }
  // 未命中是异常（帧序错位/文本被改写）：只影响该气泡的回滚入口，诊断值高、不影响渲染。
  console.warn(`[pi-frames] pi_user_entry ${entryId} has no matching user bubble`);
  return raw;
}

export function applyPiFrame(
  raw: PiRawItem[],
  msg: PiStreamServerMessage | PiAgentStreamServerMessage,
): PiRawItem[] {
  if (msg.type === "pi_user_entry") {
    return bindUserEntry(raw, msg.entryId, msg.text);
  }
  if (msg.type === "pi_user_echo") {
    const echo = msg as unknown as PiUserEchoFrame;
    return [...raw, { kind: "echo", text: echo.text, uuid: echo.uuid, confirmed: false }];
  }
  if (msg.type === "pi_event") {
    const event = (msg as unknown as PiEventFrameMsg).event;
    switch (event.type) {
      case "message_start": {
        const message = event.message as unknown as PiMessage;
        if (message.role === "user") {
          return reconcileUserStart(raw, message);
        }
        return [...raw, { kind: "message", message, final: false }];
      }
      case "message_update":
      case "message_end": {
        const message = event.message as unknown as PiMessage | undefined;
        // 项目级 provider：服务端透传 RPC 原始 delta（无 message）→ 以尾部未完 assistant
        // 为 base 累积。无 base（回放窗口从消息中间开始/缓存缺失）→ 丢弃该 delta，
        // message_end 的完整 message 兜底终态。全局 chat 页（SDK 路径）始终带 message，
        // 走下面原有快照替换分支。
        if ((typeof message !== "object" || message === null) && event.type === "message_update") {
          const delta = event.assistantMessageEvent as PiAssistantDelta | undefined;
          const tail = raw[raw.length - 1];
          if (!delta || !tail || tail.kind !== "message" || tail.message.role !== "assistant") {
            return raw;
          }
          const next = accumulatePiAssistantDelta(tail.message, delta);
          if (!next) return raw;
          return [...raw.slice(0, -1), { kind: "message", message: next, final: false }];
        }
        if (typeof message !== "object" || message === null) return raw;
        // user 消息：start 即终态（echo 文本对齐确认 或 message 条目 final:true）。
        // end 只是流式终态标记——echo + message_start + message_end 三帧都代表同一条
        // user 消息，若已有其表示则幂等保持，否则追加（无 echo 的 server 侧消息）。
        // 之前无条件追加导致 message_end{user} 在已确认的 echo 之后又插一条 → 双气泡。
        // ⚠ 回看要跨过夹在中间的 system 消息（pi-keeper 等扩展会注入），不能只看尾部——
        // 否则尾部是 system 时 end 又追加一条 user 消息 → 双气泡回归。
        if (message.role === "user") {
          const text = userMessageText(message);
          for (let i = raw.length - 1; i >= 0; i--) {
            const item = raw[i];
            if (item.kind === "echo") {
              if (item.text === text) return raw;
              break;
            }
            if (item.message.role === "system" || item.message.role === "custom") continue;
            if (item.message.role === "user" && userMessageText(item.message) === text) return raw;
            break;
          }
        }
        // system：start/end 携带同一条消息——end 替换尾部同内容条目，raw 日志不占两份。
        if (message.role === "system" && raw.length > 0) {
          const tail = raw[raw.length - 1];
          if (tail.kind === "message" && tail.message.role === "system") {
            return [...raw.slice(0, -1), { kind: "message", message, final: true }];
          }
        }
        // custom：start/end 携带同一条消息——end 只替换尾部**未终态**的同 customType 条目，
        // 不占两份；已 final（连续多条同类型通知 / 孤立 end）走下方追加。
        if (message.role === "custom" && raw.length > 0) {
          const tail = raw[raw.length - 1];
          if (
            tail.kind === "message" &&
            tail.final === false &&
            tail.message.role === "custom" &&
            tail.message.customType === message.customType
          ) {
            return [...raw.slice(0, -1), { kind: "message", message, final: true }];
          }
        }
        // toolResult：start/end 两帧携带**同一条**消息（同 toolCallId）——end 时替换尾部
        // 同 id 条目（否则一条工具结果在 raw 日志里占两份，回放/内存双倍，code review P2）。
        // 按 toolCallId 而非「是否 toolResult」判定：连续多条不同工具的结果互不覆盖。
        if (message.role === "toolResult" && raw.length > 0) {
          const tail = raw[raw.length - 1];
          if (
            tail.kind === "message" &&
            tail.message.role === "toolResult" &&
            tail.message.toolCallId === message.toolCallId
          ) {
            return [...raw.slice(0, -1), { kind: "message", message, final: true }];
          }
        }
        // 替换尾部同名消息（streaming 累积 → 终态）。仅 assistant 走累积更新——
        // user/toolResult 不流式（start 即终态），连续多条 toolResult 不能互相覆盖。
        if (message.role === "assistant" && raw.length > 0) {
          const tail = raw[raw.length - 1];
          if (tail.kind === "message" && tail.message.role === "assistant") {
            return [
              ...raw.slice(0, -1),
              { kind: "message", message, final: event.type === "message_end" },
            ];
          }
        }
        return [...raw, { kind: "message", message, final: event.type === "message_end" }];
      }
      default:
        // tool_execution_*/turn_*/agent_*/queue_update 等：Phase 4 不进消息日志
        //（toolCall 状态由 message_end 终态 + toolResult 回填覆盖）。
        return raw;
    }
  }
  return raw;
}
