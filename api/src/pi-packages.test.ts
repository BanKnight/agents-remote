import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handlePiPackageRoutes } from "./pi-packages";

let agentDir: string;
const savedAgentDir = process.env.AGENTS_REMOTE_PI_AGENT_DIR;

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), "ar-pi-packages-"));
  process.env.AGENTS_REMOTE_PI_AGENT_DIR = agentDir;
});

afterEach(async () => {
  if (savedAgentDir === undefined) delete process.env.AGENTS_REMOTE_PI_AGENT_DIR;
  else process.env.AGENTS_REMOTE_PI_AGENT_DIR = savedAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const request = (init?: RequestInit, search = "") =>
  handlePiPackageRoutes(
    new Request(`http://localhost/api/pi/packages${search}`, init),
    new URL(`http://localhost/api/pi/packages${search}`),
  );

test("GET：空配置返回空列表（只暴露 user scope）", async () => {
  const response = (await request())!;
  expect(response.status).toBe(200);
  const body = (await response.json()) as { packages: unknown[] };
  expect(body.packages).toEqual([]);
});

test("GET：user scope 包列出，project scope 条目被过滤", async () => {
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ packages: ["npm:pi-kit", { source: "npm:filtered-pkg", autoload: false }] }),
  );
  const response = (await request())!;
  const body = (await response.json()) as {
    packages: { source: string; scope: string; filtered: boolean }[];
  };
  expect(body.packages.map((p) => p.source)).toEqual(["npm:pi-kit", "npm:filtered-pkg"]);
  expect(body.packages.every((p) => p.scope === "user")).toBe(true);
  expect(body.packages[0]!.filtered).toBe(false);
  expect(body.packages[1]!.filtered).toBe(true);
});

test("POST：非 npm: 来源一律 400（git / 本地路径 / 裸包名 / 注入字符）", async () => {
  for (const source of [
    "git+https://github.com/x/y.git",
    "/tmp/local-pkg",
    "pi-kit",
    "npm:foo;rm -rf /",
    "npm:@scope/pkg/evil",
  ]) {
    const response = (await request({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source }),
    }))!;
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PI_PACKAGE_SOURCE_INVALID");
  }
});

test("DELETE：未配置的包 → 404（不会静默成功）", async () => {
  const response = (await request({ method: "DELETE" }, "?source=npm:not-installed-pkg"))!;
  expect(response.status).toBe(404);
  const body = (await response.json()) as { error: { code: string } };
  expect(body.error.code).toBe("PI_PACKAGE_REMOVE_FAILED");
});

test("DELETE：非法来源同样 400", async () => {
  const response = (await request({ method: "DELETE" }, "?source=git://x/y"))!;
  expect(response.status).toBe(400);
});

test("非本路由路径返回 undefined（不吞后续 handler）", async () => {
  const response = await handlePiPackageRoutes(
    new Request("http://localhost/api/settings"),
    new URL("http://localhost/api/settings"),
  );
  expect(response).toBeUndefined();
});

// ── 资源清单 / 启停（本地 fixture 包：不触网、不 spawn npm）──────────────────────
//
// 用 local 来源（`./fixture-pkg`，相对 agentDir 解析）造一个真包：resolve() 走与 pi
// 实际加载同一条路径（约定目录发现 + settings 过滤器），版本读包自身 package.json。

type PackageBody = {
  packages: {
    source: string;
    installed: boolean;
    version?: string;
    filtered: boolean;
    resources: { type: string; name: string; pattern: string; enabled: boolean }[];
  }[];
};

const readSettings = async () =>
  (await Bun.file(join(agentDir, "settings.json")).json()) as { packages?: unknown[] };

const writeFixturePackage = async () => {
  const root = join(agentDir, "fixture-pkg");
  await mkdir(join(root, "extensions"), { recursive: true });
  await mkdir(join(root, "skills", "greet"), { recursive: true });
  await mkdir(join(root, "prompts"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture-pkg", version: "1.2.3" }),
  );
  await writeFile(join(root, "extensions", "hello.ts"), "export default {};\n");
  await writeFile(join(root, "extensions", "zz.ts"), "export default {};\n");
  await writeFile(join(root, "skills", "greet", "SKILL.md"), "# greet\n");
  await writeFile(join(root, "prompts", "review.md"), "review it\n");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["./fixture-pkg"] }));
};

const toggle = (body: Record<string, unknown>) =>
  request({
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("GET：资源清单按包分组（类型/展示名/相对 pattern/生效态 + 版本）", async () => {
  await writeFixturePackage();
  const response = (await request())!;
  expect(response.status).toBe(200);
  const body = (await response.json()) as PackageBody;
  expect(body.packages).toHaveLength(1);
  const pkg = body.packages[0]!;
  expect(pkg.source).toBe("./fixture-pkg");
  expect(pkg.installed).toBe(true);
  expect(pkg.version).toBe("1.2.3");
  // 类型序 extensions → skills → prompts，各自展示名走 pi config TUI 同规则（同类型内名称序）。
  expect(pkg.resources).toEqual([
    { type: "extensions", name: "hello.ts", pattern: "extensions/hello.ts", enabled: true },
    { type: "extensions", name: "zz.ts", pattern: "extensions/zz.ts", enabled: true },
    { type: "skills", name: "greet", pattern: "skills/greet/SKILL.md", enabled: true },
    { type: "prompts", name: "review.md", pattern: "prompts/review.md", enabled: true },
  ]);
});

test("GET：已配置但未安装的包 → installed:false、无版本、无资源", async () => {
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["./missing-pkg"] }));
  const response = (await request())!;
  expect(response.status).toBe(200);
  const body = (await response.json()) as PackageBody;
  expect(body.packages).toHaveLength(1);
  expect(body.packages[0]).toMatchObject({
    source: "./missing-pkg",
    installed: false,
    resources: [],
  });
  expect(body.packages[0]!.version).toBeUndefined();
});

test("PUT：禁用资源写 `-pattern`（同包其余资源不受影响），再启用写 `+pattern`（条目保持对象形态）", async () => {
  await writeFixturePackage();

  const disabled = (await toggle({
    source: "./fixture-pkg",
    type: "extensions",
    pattern: "extensions/hello.ts",
    enabled: false,
  }))!;
  expect(disabled.status).toBe(200);
  const disabledBody = (await disabled.json()) as PackageBody;
  const disabledResources = disabledBody.packages[0]!.resources;
  expect(disabledResources.find((r) => r.pattern === "extensions/hello.ts")?.enabled).toBe(false);
  // 同包其余资源（同类型 zz.ts 与其类型）不受影响。
  expect(
    disabledResources.filter((r) => r.pattern !== "extensions/hello.ts").every((r) => r.enabled),
  ).toBe(true);
  expect((await readSettings()).packages).toEqual([
    { source: "./fixture-pkg", extensions: ["-extensions/hello.ts"] },
  ]);

  const enabled = (await toggle({
    source: "./fixture-pkg",
    type: "extensions",
    pattern: "extensions/hello.ts",
    enabled: true,
  }))!;
  expect(enabled.status).toBe(200);
  const enabledBody = (await enabled.json()) as PackageBody;
  expect(enabledBody.packages[0]!.resources[0]!.enabled).toBe(true);
  // 启用写成显式 `+pattern`（= 强制包含，其余默认生效）——pi config 的全局包只会
  // 在「关 → 开」之间切换，不留空数组（空数组在 pi 语义里 = 禁用整类）。
  expect((await readSettings()).packages).toEqual([
    { source: "./fixture-pkg", extensions: ["+extensions/hello.ts"] },
  ]);
});

test("PUT：未知资源 pattern → 404，settings 不被写入", async () => {
  await writeFixturePackage();
  const before = await Bun.file(join(agentDir, "settings.json")).text();
  const response = (await toggle({
    source: "./fixture-pkg",
    type: "extensions",
    pattern: "extensions/../evil.ts",
    enabled: false,
  }))!;
  expect(response.status).toBe(404);
  const body = (await response.json()) as { error: { code: string } };
  expect(body.error.code).toBe("PI_PACKAGE_RESOURCE_NOT_FOUND");
  expect(await Bun.file(join(agentDir, "settings.json")).text()).toBe(before);
});

test("PUT：参数缺失 / 未知类型 → 400", async () => {
  await writeFixturePackage();
  for (const body of [
    { source: "./fixture-pkg", type: "extensions", pattern: "extensions/hello.ts" },
    { source: "./fixture-pkg", type: "tools", pattern: "extensions/hello.ts", enabled: false },
    { type: "extensions", pattern: "extensions/hello.ts", enabled: false },
  ]) {
    const response = (await toggle(body))!;
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "PI_PACKAGE_TOGGLE_INVALID",
    );
  }
});

test("PUT：pattern 必须属于请求的 type（跨类型写入 404，settings 不变）", async () => {
  await writeFixturePackage();
  const before = await Bun.file(join(agentDir, "settings.json")).text();
  const response = (await toggle({
    source: "./fixture-pkg",
    type: "skills",
    pattern: "extensions/hello.ts",
    enabled: false,
  }))!;
  expect(response.status).toBe(404);
  const body = (await response.json()) as { error: { code: string } };
  expect(body.error.code).toBe("PI_PACKAGE_RESOURCE_NOT_FOUND");
  expect(await Bun.file(join(agentDir, "settings.json")).text()).toBe(before);
});

test("非对象 JSON body（null）→ 干净 400，不崩路由", async () => {
  for (const method of ["POST", "PUT"]) {
    const response = (await request({
      method,
      headers: { "content-type": "application/json" },
      body: "null",
    }))!;
    expect(response.status).toBe(400);
  }
});
