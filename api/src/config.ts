import { dirname, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { StartupError } from "./startup-error";
import { summarizeYamlError } from "./yaml-error";

export type DeployConfig = {
  appPassword?: string;
  projectsRoot?: string;
  apiPort?: number;
  webPort?: number;
  mcpPort?: number;
  webApiBaseUrl?: string;
  tokenTtlHours?: number;
  /** 公网部署 origin（pages 绝对链接用）；未配置时运行时从 tunnel 请求头学习。 */
  publicOrigin?: string;
};

export type ResolvedConfig = {
  appPassword: string;
  projectsRoot: string;
  apiPort: number;
  webPort: number;
  mcpPort: number;
  webApiBaseUrl: string;
  tokenTtlHours: number;
  /** 已归一化的公网 origin；未配置为 undefined（运行时回落学习值）。 */
  publicOrigin?: string;
  configPath: string;
};

type LoadConfigOptions = {
  configPath?: string;
  env?: Record<string, string | undefined>;
};

const defaultConfigPath = () => join(homedir(), ".agents-remote", "config.yaml");

// MCP hub default port (api=43011/web=43012 family in dev; config/env can override).
// Bound to 127.0.0.1 only — never exposed via the Cloudflare Tunnel.
const DEFAULT_MCP_PORT = 43013;

const template = `# agents-remote personal deployment config
# Fill app_password and projects_root, then restart the api service.

app_password: ""
projects_root: ""
api_port: 3001
web_port: 3000
# MCP hub port (internal, bound to 127.0.0.1). Optional; defaults to 43013.
# mcp_port: 43013
# Public deployment origin (used for absolute pages links). Optional; when absent it
# is learned from the tunnel's Host / X-Forwarded-Proto headers.
# public_origin: https://example.com
web_api_base_url: /api
token_ttl_hours: 720
`;

export const getDefaultConfigPath = defaultConfigPath;

export const loadConfig = async (options: LoadConfigOptions = {}): Promise<ResolvedConfig> => {
  const configPath = options.configPath ?? defaultConfigPath();
  const env = options.env ?? process.env;
  const source = await readConfig(configPath);
  const config = applyEnvOverrides(source, env);

  return validateConfig(config, configPath);
};

const readConfig = async (configPath: string): Promise<DeployConfig> => {
  // config.yaml 优先；缺失时回退读旧 config.toml 并迁移（原子写 yaml + toml 改名 .bak），
  // 老用户升级无感。parseConfigToml 保留作迁移读取器，只读不再新写。
  try {
    const configStat = await stat(configPath);

    if ((configStat.mode & 0o077) !== 0) {
      try {
        await chmod(configPath, 0o600);
      } catch (error) {
        throw new StartupError(
          "CONFIG_PERMISSION_UNSAFE",
          `Config file permissions are unsafe and could not be fixed: ${configPath}. ${errorMessage(error)}`,
        );
      }
    }

    return parseConfigYaml(await readFile(configPath, "utf8"), configPath);
  } catch (error) {
    if (error instanceof StartupError) {
      throw error;
    }

    if (!isNotFoundError(error)) {
      throw new StartupError(
        "CONFIG_INVALID",
        `Failed to read config file ${configPath}. ${errorMessage(error)}`,
      );
    }

    const tomlPath = tomlFallbackPath(configPath);
    try {
      // 与 config.yaml 主路径对称的权限检查：0644 老 toml 含明文密码，迁移末尾
      // rename(toml→.bak) 保留 inode 权限——不先 chmod 0600，.bak 会把明文密码留在
      // 世界可读文件里（权限退化）。rename 前收紧，.bak 继承 0600。
      const tomlStat = await stat(tomlPath);
      if ((tomlStat.mode & 0o077) !== 0) {
        try {
          await chmod(tomlPath, 0o600);
        } catch (error) {
          // ENOENT = 并发进程已 rename 掉 toml（stat→chmod 之间被迁走）——与下方
          // rename ENOENT 同一竞态，rethrow 让外层 catch 走 race 分支（读 yaml），
          // 不要包成 CONFIG_PERMISSION_UNSAFE（那会绕过容错直接崩）。只有真权限失败
          // （EACCES/EROFS 等）才 fail-closed 报 unsafe。
          if (isNotFoundError(error)) throw error;
          throw new StartupError(
            "CONFIG_PERMISSION_UNSAFE",
            `Legacy config file permissions are unsafe and could not be fixed: ${tomlPath}. ${errorMessage(error)}`,
          );
        }
      }
      const legacy = parseConfigToml(await readFile(tomlPath, "utf8"), tomlPath);
      await writeConfigYaml(configPath, stringifyConfigYaml(legacy));
      await rename(tomlPath, `${tomlPath}.bak`);
      return legacy;
    } catch (tomlError) {
      if (tomlError instanceof StartupError) {
        throw tomlError;
      }

      if (!isNotFoundError(tomlError)) {
        throw new StartupError(
          "CONFIG_INVALID",
          `Failed to read legacy config file ${tomlPath}. ${errorMessage(tomlError)}`,
        );
      }

      // 并发迁移竞态：另一 API 进程已完成迁移并 rename 掉 config.toml，本进程的
      // rename(toml → .bak) 因此抛 ENOENT。writeConfigYaml 先于 rename 执行，故此时
      // config.yaml 应已被写入（本进程或并发进程）——直接读它返回，绝不能
      // createTemplate 覆盖成空模板（会销毁迁移后的真实配置）。stat 也失败（真·全新
      // 安装，无 yaml 无 toml）才落回模板路径。
      try {
        await stat(configPath);
      } catch {
        await createTemplate(configPath);
        throw new StartupError(
          "CONFIG_REQUIRED",
          `Created config template at ${configPath}. Fill required values and restart the api service.`,
        );
      }
      return parseConfigYaml(await readFile(configPath, "utf8"), configPath);
    }
  }
};

const tomlFallbackPath = (configPath: string) => configPath.replace(/\.ya?ml$/i, ".toml");

const parseConfigYaml = (content: string, configPath: string): DeployConfig => {
  let data: unknown;
  try {
    data = parseYaml(content);
  } catch (error) {
    throw new StartupError(
      "CONFIG_INVALID",
      // config.yaml 含 app_password（机密）——yaml 错误 message 附带源码 snippet，
      // 用 summarizeYamlError 只留行列位置，不回显含密码的源行。
      `Invalid YAML in ${configPath}: ${summarizeYamlError(error)}`,
    );
  }

  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new StartupError("CONFIG_INVALID", `Invalid config structure in ${configPath}.`);
  }

  const values = data as Record<string, string | number | undefined>;
  return {
    appPassword: optionalString(values.app_password, "app_password", configPath),
    projectsRoot: optionalString(values.projects_root, "projects_root", configPath),
    apiPort: optionalPort(values.api_port, "api_port", configPath),
    webPort: optionalPort(values.web_port, "web_port", configPath),
    mcpPort: optionalPort(values.mcp_port, "mcp_port", configPath),
    webApiBaseUrl: optionalString(values.web_api_base_url, "web_api_base_url", configPath),
    tokenTtlHours: optionalTokenTtlHours(values.token_ttl_hours, configPath),
    publicOrigin: optionalString(values.public_origin, "public_origin", configPath),
  };
};

// 序列化迁移产物：undefined 字段省略（对应模板注释掉的 mcp_port），特殊字符由
// yaml.stringify 自动加引号，保证 config.yaml 值 round-trip 无损。
const stringifyConfigYaml = (config: DeployConfig): string => {
  const entries: Record<string, string | number> = {};
  if (config.appPassword !== undefined) entries.app_password = config.appPassword;
  if (config.projectsRoot !== undefined) entries.projects_root = config.projectsRoot;
  if (config.apiPort !== undefined) entries.api_port = config.apiPort;
  if (config.webPort !== undefined) entries.web_port = config.webPort;
  if (config.mcpPort !== undefined) entries.mcp_port = config.mcpPort;
  if (config.webApiBaseUrl !== undefined) entries.web_api_base_url = config.webApiBaseUrl;
  if (config.tokenTtlHours !== undefined) entries.token_ttl_hours = config.tokenTtlHours;
  if (config.publicOrigin !== undefined) entries.public_origin = config.publicOrigin;
  return stringifyYaml(entries);
};

const writeConfigYaml = async (configPath: string, content: string) => {
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  const tempPath = `${configPath}.${process.pid}.tmp`;
  await writeFile(tempPath, content, { mode: 0o600 });
  await chmod(tempPath, 0o600);
  await rename(tempPath, configPath);
};

const createTemplate = async (configPath: string) => {
  await writeConfigYaml(configPath, template);
};

const applyEnvOverrides = (
  config: DeployConfig,
  env: Record<string, string | undefined>,
): DeployConfig => ({
  appPassword: env.APP_PASSWORD ?? config.appPassword,
  projectsRoot: env.PROJECTS_ROOT ?? config.projectsRoot,
  apiPort: env.API_PORT ? parsePort(env.API_PORT, "API_PORT") : config.apiPort,
  webPort: env.WEB_PORT ? parsePort(env.WEB_PORT, "WEB_PORT") : config.webPort,
  mcpPort: env.MCP_PORT ? parsePort(env.MCP_PORT, "MCP_PORT") : config.mcpPort,
  webApiBaseUrl: env.WEB_API_BASE_URL ?? config.webApiBaseUrl,
  tokenTtlHours: env.TOKEN_TTL_HOURS
    ? parseTokenTtlHours(env.TOKEN_TTL_HOURS)
    : config.tokenTtlHours,
  // 空串 / 纯空白的 env 视为「未设置」——否则会覆盖 yaml 里的合法值并触发启动失败。
  publicOrigin: env.PUBLIC_ORIGIN?.trim() ? env.PUBLIC_ORIGIN : config.publicOrigin,
});

const validateConfig = (config: DeployConfig, configPath: string): ResolvedConfig => {
  const missing: string[] = [];

  if (!config.appPassword) {
    missing.push("app_password");
  }

  if (!config.projectsRoot) {
    missing.push("projects_root");
  }

  if (config.apiPort === undefined) {
    missing.push("api_port");
  }

  if (config.webPort === undefined) {
    missing.push("web_port");
  }

  if (!config.webApiBaseUrl) {
    missing.push("web_api_base_url");
  }

  if (missing.length > 0) {
    throw new StartupError(
      "CONFIG_REQUIRED",
      `Missing required config values in ${configPath}: ${missing.join(", ")}.`,
    );
  }

  const { appPassword, projectsRoot, apiPort, webPort, webApiBaseUrl } = config;

  if (!projectsRoot || !isAbsolute(projectsRoot)) {
    throw new StartupError(
      "CONFIG_INVALID",
      `projects_root must be an absolute path in ${configPath}: ${projectsRoot ?? ""}`,
    );
  }

  if (!appPassword || apiPort === undefined || webPort === undefined || !webApiBaseUrl) {
    throw new StartupError("CONFIG_INVALID", `Resolved config is incomplete in ${configPath}.`);
  }

  return {
    appPassword,
    projectsRoot,
    apiPort,
    webPort,
    mcpPort: config.mcpPort ?? DEFAULT_MCP_PORT,
    webApiBaseUrl,
    tokenTtlHours: config.tokenTtlHours ?? 720,
    // 与 yaml / env 两条来源共用同一归一化（env 覆盖在 parse 之后，必须在这里做）。
    publicOrigin: optionalPublicOrigin(config.publicOrigin, "public_origin", configPath),
    configPath,
  };
};

const parseConfigToml = (content: string, configPath: string): DeployConfig => {
  const values: Record<string, string | number> = {};

  for (const [index, rawLine] of content.split(/\r?\n/).entries()) {
    const line = rawLine.trim();

    if (!line || line.startsWith("#")) {
      continue;
    }

    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);

    if (!match) {
      throw new StartupError("CONFIG_INVALID", `Invalid TOML line ${index + 1} in ${configPath}.`);
    }

    values[match[1]] = parseTomlValue(match[2], configPath, index + 1);
  }

  return {
    appPassword: optionalString(values.app_password, "app_password", configPath),
    projectsRoot: optionalString(values.projects_root, "projects_root", configPath),
    apiPort: optionalPort(values.api_port, "api_port", configPath),
    webPort: optionalPort(values.web_port, "web_port", configPath),
    mcpPort: optionalPort(values.mcp_port, "mcp_port", configPath),
    webApiBaseUrl: optionalString(values.web_api_base_url, "web_api_base_url", configPath),
    tokenTtlHours: optionalTokenTtlHours(values.token_ttl_hours, configPath),
    publicOrigin: optionalString(values.public_origin, "public_origin", configPath),
  };
};

const parseTomlValue = (value: string, configPath: string, lineNumber: number): string | number => {
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n");
  }

  if (/^\d+$/.test(value)) {
    return Number(value);
  }

  throw new StartupError(
    "CONFIG_INVALID",
    `Unsupported TOML value at ${configPath}:${lineNumber}.`,
  );
};

const optionalString = (value: string | number | undefined, field: string, configPath: string) => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new StartupError("CONFIG_INVALID", `${field} must be a string in ${configPath}.`);
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/**
 * public_origin 归一化（yaml 与 env 共用）：只接受裸 origin——绝对 http(s)、无 path
 * （"/" 除外）/ query / hash / 用户名密码；返回 URL.origin（去尾斜杠、小写主机、省略
 * 默认端口）。它是拼页面对外绝对链接的域名来源，路径类写法一律视为配置错误。
 *
 * 错误信息**不回显原值**——用户可能误把 `https://user:secret@host` 写进来，回显会把
 * 凭据带进启动日志。
 */
const optionalPublicOrigin = (
  value: string | undefined,
  field: string,
  configPath: string,
): string | undefined => {
  if (value === undefined) {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new StartupError(
      "CONFIG_INVALID",
      `${field} must be an absolute http(s) URL in ${configPath} (got: ${describeOriginShape(value)})`,
    );
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new StartupError(
      "CONFIG_INVALID",
      `${field} must use http or https in ${configPath} (got scheme: ${url.protocol.replace(/:$/, "")})`,
    );
  }

  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new StartupError(
      "CONFIG_INVALID",
      `${field} must be a bare origin (scheme://host[:port]) in ${configPath} (got: ${describeOriginShape(value)})`,
    );
  }

  return url.origin;
};

/** 只描述形态（有无 path / query / hash / 凭据），不泄露其中的具体内容。 */
const describeOriginShape = (value: string): string => {
  const parts: string[] = [];
  if (/[/?#]/.test(value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ""))) {
    parts.push("has path, query, or fragment");
  }
  if (/:\/\/[^/?#]*@/.test(value)) {
    parts.push("has credentials");
  }
  return parts.length > 0 ? parts.join(", ") : "not an absolute URL";
};

const optionalPort = (value: string | number | undefined, field: string, configPath: string) => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number") {
    throw new StartupError("CONFIG_INVALID", `${field} must be a number in ${configPath}.`);
  }

  return validatePort(value, field);
};

const parsePort = (value: string, field: string) => {
  if (!/^\d+$/.test(value)) {
    throw new StartupError("CONFIG_INVALID", `${field} must be a valid port number.`);
  }

  return validatePort(Number(value), field);
};

const validatePort = (value: number, field: string) => {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new StartupError("CONFIG_INVALID", `${field} must be between 1 and 65535.`);
  }

  return value;
};

const parseTokenTtlHours = (value: string) => {
  const num = Number(value);

  if (!Number.isInteger(num) || num < 1 || num > 87600) {
    throw new StartupError(
      "CONFIG_INVALID",
      "TOKEN_TTL_HOURS must be an integer between 1 and 87600.",
    );
  }

  return num;
};

const optionalTokenTtlHours = (value: string | number | undefined, configPath: string) => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number") {
    throw new StartupError("CONFIG_INVALID", `token_ttl_hours must be a number in ${configPath}.`);
  }

  if (!Number.isInteger(value) || value < 1 || value > 87600) {
    throw new StartupError(
      "CONFIG_INVALID",
      `token_ttl_hours must be between 1 and 87600 in ${configPath}.`,
    );
  }

  return value;
};

const isNotFoundError = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
