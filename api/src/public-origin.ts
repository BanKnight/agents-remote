import { isIP } from "node:net";

/**
 * 公网 origin 学习（pages 域名供给批，2026-12-09）。
 *
 * pages 的 MCP 工具需要给出对外绝对链接，但 agent 走的是 loopback MCP hub（Host =
 * 127.0.0.1），拿不到部署域名。域名只出现在经 Cloudflare Tunnel 到达 api 的请求头里：
 * `X-Forwarded-Proto` + `Host`（vite preview proxy 默认不改 Host；api 单端口形态直接由
 * tunnel 打到 api）。因此从这些请求学习、进程内缓存即可。
 *
 * 取舍：
 * - 只有带 `X-Forwarded-Proto`（反代证据）的请求参与学习——本机直连不带该头，不会把
 *   localhost / 127.0.0.1 写成公网 origin。
 * - host 只取 `Host`，**不取 `X-Forwarded-Host`**：Cloudflare 只改写 `X-Forwarded-Proto`
 *   并透传其余请求头，客户端可以自带 `X-Forwarded-Host` 首值；而 `Host` 决定 CF 的路由，
 *   指向别的域名根本到不了本 origin——用它才不可伪造（code review H1）。
 * - 本机 / 私网 / 未指定地址一律不学（学到的值会被当作对外链接域名）。
 * - 不持久化：域名变更自愈；重启后到首个公网请求之间为 null，配置 `public_origin`
 *   可固定（优先级高于学习值）。
 */

let learnedOrigin: string | null = null;

const firstHeaderValue = (value: string | null): string | null => {
  if (!value) {
    return null;
  }
  const first = value.split(",")[0]?.trim();
  return first ? first : null;
};

/**
 * 本机 / 私网 / 未指定地址不算公网 origin。`URL.hostname` 对 IPv6 保留方括号，
 * 尾点（`localhost.`）也先剥掉——两者都是绕过 `localhost` 字面比较的现实形态。
 */
const isNonPublicHostname = (hostname: string): boolean => {
  const raw = hostname.toLowerCase().replace(/\.$/, "");
  const bare = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  if (bare === "localhost" || bare.endsWith(".localhost")) {
    return true;
  }

  const version = isIP(bare);
  if (version === 4) {
    const [a, b] = bare.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) || // link-local
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (version === 6) {
    // ::1 loopback / :: unspecified / ::ffff:* IPv4-mapped / fe80:: link-local。
    return (
      bare === "::1" || bare === "::" || bare.startsWith("::ffff:") || bare.startsWith("fe80:")
    );
  }
  return false;
};

/** 从经反代的公网请求学习对外 origin；无代理证据 / 本机或私网地址 / 非法 host 一律忽略。 */
export const recordPublicOrigin = (request: Request): void => {
  const proto = firstHeaderValue(request.headers.get("x-forwarded-proto"))?.toLowerCase();
  if (proto !== "http" && proto !== "https") {
    return;
  }

  const host = firstHeaderValue(request.headers.get("host"));
  if (!host) {
    return;
  }

  try {
    const url = new URL(`${proto}://${host}`);
    if (isNonPublicHostname(url.hostname)) {
      return;
    }
    if (url.origin !== learnedOrigin) {
      learnedOrigin = url.origin;
      // 只在变化时打一行：域名来源可事后核查（多域名场景由 public_origin 固定）。
      console.log(`[public-origin] learned public origin: ${url.origin}`);
    }
  } catch {
    // 非法 host（URL 解析失败）忽略。
  }
};

export const getLearnedPublicOrigin = (): string | null => learnedOrigin;

/** 测试隔离：模块级状态在用例间复位。 */
export const resetLearnedPublicOriginForTest = (): void => {
  learnedOrigin = null;
};
