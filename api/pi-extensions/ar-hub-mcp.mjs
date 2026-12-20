/**
 * ar-hub MCP 注入扩展（agents-remote 随 api 发布，spawn 时经 `--extension` 显式加载）。
 *
 * 为什么是命令行扩展，而不是写 mcp.json：
 * - hub URL 是 per-session 的（`/mcp/<project>?origin=<sessionId>`），写共享的
 *   `~/.pi/agent/mcp.json` 会让并发会话互相覆盖；
 * - 项目本地 `.pi/mcp.json` 需要项目信任，而授信任 = 允许仓库内可执行扩展加载
 *   （克隆仓库即可 RCE），不可接受——RPC 形态因此恒 `--no-approve`；
 * - 显式 `--extension` 不受信任闸影响，也不改动用户共享的 agent 目录。
 *
 * URL 由 api spawn 时经 env 传入（AGENTS_REMOTE_MCP_HUB_URL）；未设置 = 不注册（降级，
 * 会话照常可跑，只是连不上 hub）。
 */
const HUB_URL_ENV = "AGENTS_REMOTE_MCP_HUB_URL";

// 已知限制（reviewer F2）：pi 的 mcp.json 里同名 server 会**压过**本扩展的注册
// （pi docs：A server in mcp.json takes precedence over a registered server of the
// same name）。若用户全局 mcp.json 恰好有 `ar-hub` 条目，per-session URL 会被静默
// 顶掉——内部名冲突概率极低，`/mcp` 命令可查看实际来源；不为此改名（ar-hub 与
// claude/codex 注入及 web 工具卡注册表 `mcp__ar-hub__*` 是单一命名）。

export default function arHubMcp(pi) {
  const url = process.env[HUB_URL_ENV];
  if (!url) return;
  pi.registerMcpServer("ar-hub", {
    url,
    // direct：hub 工具像内置工具一样声明给模型——与 Claude/Codex 的 ar-hub 注入对齐，
    // Web transcript 的 tool-call 保真（codemode 只会显示一段脚本）。hub 是 per-project
    // 渐进式披露：默认域外只有 capability_list / capability_set / wiki 四工具。
    exposure: "direct",
    // admin 域的审批卡挂起窗最长 120s（mcp-injector.MCP_HUB_TOOL_TIMEOUT_MS 同源）；
    // 客户端超时必须盖过它，否则审批还没应答工具调用已失败。单位：秒。
    timeout: 180,
    description:
      "agents-remote ar-hub: project wiki / files / git / pages / canvas / admin tools. Use capability_list to inspect or enable more capability domains.",
  });
}
