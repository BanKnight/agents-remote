/**
 * 公网 origin 学习（pages 域名供给批，2026-12-09）。
 *
 * pages 的 MCP 工具需要给出对外绝对链接，但 agent 走的是 loopback MCP hub（Host =
 * 127.0.0.1），拿不到部署域名。域名只出现在经 Cloudflare Tunnel 到达 api 的请求头里：
 * `X-Forwarded-Proto` + 原始 `Host`（vite preview proxy 默认不改 Host；api 单端口形态
 * 直接由 tunnel 打到 api）。因此从这些请求学习、进程内缓存即可。
 *
 * 取舍：
 * - 只有带 `X-Forwarded-Proto`（反代证据）的请求参与学习——本机直连不带该头，不会把
 *   localhost / 127.0.0.1 写成公网 origin。
 * - 不持久化：域名变更自愈；重启后到首个公网请求之间为 null，配置 `public_origin`
 *   可固定（优先级高于学习值）。
 */

const LOOPBACK_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "::",
  "[::]",
  "0.0.0.0",
]);

let learnedOrigin: string | null = null;

const firstHeaderValue = (value: string | null): string | null => {
  if (!value) {
    return null;
  }
  const first = value.split(",")[0]?.trim();
  return first ? first : null;
};

const isLoopbackHostname = (hostname: string): boolean =>
  LOOPBACK_HOSTNAMES.has(hostname) || hostname.startsWith("127.");

/** 从经反代的公网请求学习对外 origin；无代理证据 / 本机地址 / 非法 host 一律忽略。 */
export const recordPublicOrigin = (request: Request): void => {
  const proto = firstHeaderValue(request.headers.get("x-forwarded-proto"))?.toLowerCase();
  if (proto !== "http" && proto !== "https") {
    return;
  }

  const host =
    firstHeaderValue(request.headers.get("x-forwarded-host")) ??
    firstHeaderValue(request.headers.get("host"));
  if (!host) {
    return;
  }

  try {
    const url = new URL(`${proto}://${host}`);
    if (isLoopbackHostname(url.hostname)) {
      return;
    }
    learnedOrigin = url.origin;
  } catch {
    // 非法 host（URL 解析失败）忽略。
  }
};

export const getLearnedPublicOrigin = (): string | null => learnedOrigin;

/** 测试隔离：模块级状态在用例间复位。 */
export const resetLearnedPublicOriginForTest = (): void => {
  learnedOrigin = null;
};
