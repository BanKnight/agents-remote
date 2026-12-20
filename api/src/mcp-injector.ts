import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentProviderTransport } from "@agents-remote/shared";
import type { AgentProviderProfile } from "./agent-provider-profiles.js";

/**
 * MCP 注入器 —— per-runtime 适配器,把 hub 连接信息翻译成 agent CLI spawn 的 argv/env。
 *
 * 注入能力是 runtime 级维度(各 runtime 的 spawn 方式 / MCP 配置支持不同),
 * 与能力开关(project 级,per-project mcp.json)是正交两维度。
 *
 * 不加 --strict-mcp-config:避免干扰 agent 已有的 user/project/enterprise MCP 配置
 * (用户可能已有个人 MCP server,strict 会强制忽略;enterprise 场景还会拒跑)。
 * hub 与 agent 现有 MCP 配置并存,工具列表是合集。strict 留待后续按需再开。
 */

/**
 * 注入器构造的 spawn 输入(args 追加进 argv,env 合并进 spawn env)。
 * `env` 在 spawn 时**绕过 `PI_ENV_KEYS` 白名单直接合并**，且 terminal 形态经 tmux `-e`
 * 会短暂出现在 client argv（ps 可见）——只允许放非机密的 per-session 配置
 * （如 loopback hub URL）。任何 token / 密钥都必须走既有进程环境，不得进这里。
 */
export type McpSpawnConfig = {
  args: string[];
  env?: Record<string, string>;
};

/** 注入器构造参数。 */
export type BuildMcpConfigOptions = {
  /** project 名(一级目录名,用于 hub URL 路径段)。 */
  project: string;
  /** hub server 端口(绑 127.0.0.1)。 */
  mcpPort: number;
  /**
   * 发起会话 id（admin 管理面的审批卡身份）。存在时 hub URL 加 `?origin=<sessionId>`；
   * 缺省（兼容面：E2E/测试/旧调用方）URL 与旧版逐字节一致。
   */
  sessionId?: string;
};

/**
 * hub 工具超时（admin 审批挂起窗最长 120s，client 超时必须盖过它——否则 CLI 先掐
 * tools/call 请求，审批卡还在用户面前工具调用已失败）。覆盖 120s 审批窗 + 应答/执行余量。
 */
export const MCP_HUB_TOOL_TIMEOUT_MS = 180_000;
/** codex `-c` 覆盖用秒数（0.163 的 tool_timeout_sec 单位是秒）。 */
const MCP_HUB_TOOL_TIMEOUT_SECONDS = 180;

export interface McpInjector {
  /** 构造 spawn 输入;返回 null 表示不注入(agent 仍能跑,只是连不上 hub)。 */
  buildMcpConfig(options: BuildMcpConfigOptions): McpSpawnConfig | null;
}

/** Claude Code `--mcp-config` 接受的内联 JSON 形状(协议格式要求 mcpServers 复数,我们只填一个 ar-hub)。 */
type ClaudeMcpConfigJson = {
  mcpServers: {
    "ar-hub": {
      type: "http";
      url: string;
      toolTimeoutMs: number;
      headers?: Record<string, string>;
    };
  };
};

/** Claude(Claude Code CLI)注入器:--mcp-config inline JSON,type:"http"。 */
export class ClaudeMcpInjector implements McpInjector {
  buildMcpConfig({ project, mcpPort, sessionId }: BuildMcpConfigOptions): McpSpawnConfig | null {
    // `?origin=` 传发起会话身份（admin 管理面审批卡落发起会话名下）；无 sessionId 时 URL 与旧版一致。
    const url = `http://127.0.0.1:${mcpPort}/mcp/${encodeURIComponent(project)}${
      sessionId ? `?origin=${encodeURIComponent(sessionId)}` : ""
    }`;
    const config: ClaudeMcpConfigJson = {
      mcpServers: {
        "ar-hub": {
          type: "http",
          url,
          toolTimeoutMs: MCP_HUB_TOOL_TIMEOUT_MS,
        },
      },
    };
    return {
      // inline JSON 字符串(Claude Code 接受 --mcp-config '<json>' 或文件路径;inline 免临时文件)。
      args: ["--mcp-config", JSON.stringify(config)],
    };
  }
}

/**
 * Codex(app-server CLI)注入器:`-c` TOML 覆盖(批 E,探针 scripts/probe-codex-batch-e.mjs
 * E1 实证 0.163 收下并真连上)。0.163 不认 mcp_servers.<x>.type 键(unrecognized config
 * key),只给 url;TOML 字符串值必须带引号,否则被当裸标识符解析失败。chat(直拉 spawn)
 * 与 terminal(tmux TUI)两形态共用同一组 args(调用方各自拼接)。
 */
export class CodexMcpInjector implements McpInjector {
  buildMcpConfig({ project, mcpPort, sessionId }: BuildMcpConfigOptions): McpSpawnConfig | null {
    const url = `http://127.0.0.1:${mcpPort}/mcp/${encodeURIComponent(project)}${
      sessionId ? `?origin=${encodeURIComponent(sessionId)}` : ""
    }`;
    return {
      args: [
        "-c",
        `mcp_servers.ar-hub.url="${url}"`,
        "-c",
        `mcp_servers.ar-hub.tool_timeout_sec=${MCP_HUB_TOOL_TIMEOUT_SECONDS}`,
      ],
    };
  }
}

/**
 * 随 api 发布的 ar-hub 注入扩展（`api/pi-extensions/ar-hub-mcp.mjs`）。路径基于本模块
 * 位置：dev/测试 = `api/src` → `api/pi-extensions`；生产 bundle = `api/dist/index.js` →
 * `api/pi-extensions`（Dockerfile 显式 COPY）。
 */
export const PI_HUB_EXTENSION_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "pi-extensions",
  "ar-hub-mcp.mjs",
);

/**
 * pi 注入器：显式 `--extension`（命令行扩展不受 `--no-approve` 项目信任闸影响）+ env 传
 * per-session hub URL，扩展内 `pi.registerMcpServer("ar-hub", …)`。不写全局 mcp.json
 * （并发会话会互相覆盖）也不依赖项目 `.pi/mcp.json`（授信任 = 加载仓库内可执行扩展）。
 * chat（RPC）与 terminal（tmux TUI）两形态共用同一组 args/env。
 */
export class PiMcpInjector implements McpInjector {
  buildMcpConfig({ project, mcpPort, sessionId }: BuildMcpConfigOptions): McpSpawnConfig {
    const url = `http://127.0.0.1:${mcpPort}/mcp/${encodeURIComponent(project)}${
      sessionId ? `?origin=${encodeURIComponent(sessionId)}` : ""
    }`;
    return {
      args: ["--extension", PI_HUB_EXTENSION_PATH],
      env: { AGENTS_REMOTE_MCP_HUB_URL: url },
    };
  }
}

// 注入机制按协议家族（transport）注册：同一 transport 的 provider 共用同一种 spawn 拼法。
// 「有没有注入」不看这里，看 profile.capabilities.mcpInject（声明单源，能力表驱动）。
const injectors: Partial<Record<AgentProviderTransport, McpInjector>> = {
  claude: new ClaudeMcpInjector(),
  codex: new CodexMcpInjector(),
  pi: new PiMcpInjector(),
};

/** 按能力声明取注入器：mcpInject != native 或该 transport 无适配器 → null（不注入）。 */
export const buildMcpInjectorForProvider = (profile: AgentProviderProfile): McpInjector | null => {
  if (profile.capabilities.mcpInject !== "native") return null;
  return injectors[profile.transport] ?? null;
};
