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
