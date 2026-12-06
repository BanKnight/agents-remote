import { describe, expect, test } from "bun:test";
import { pageDepth, resolvePageTransitionTypes } from "./view-transition";

const loc = (pathname: string, index: number) => ({ pathname, state: { __TSR_index: index } });

const resolve = (input: {
  fromLocation?: { pathname: string; state?: unknown };
  toLocation: { pathname: string; state?: unknown };
  pathChanged?: boolean;
  isDesktop?: boolean;
  prefersReducedMotion?: boolean;
}) =>
  resolvePageTransitionTypes({
    pathChanged: true,
    isDesktop: false,
    prefersReducedMotion: false,
    ...input,
  });

describe("pageDepth", () => {
  test("一级 tab = 0", () => {
    for (const p of ["/", "/projects", "/files", "/plugins"]) {
      expect(pageDepth(p)).toBe(0);
    }
  });

  test("二级页面（含项目首页 / 工作台）= 1", () => {
    for (const p of [
      "/projects/alpha",
      "/settings",
      "/chat/s1",
      "/projects/session/s1",
      "/files/file/a.ts",
      "/plugins/market",
      "/plugins/sources",
      "/plugins/updates",
    ]) {
      expect(pageDepth(p)).toBe(1);
    }
  });

  test("项目作用域 push 页 = 2", () => {
    for (const p of [
      "/projects/alpha/session/s1",
      "/projects/alpha/file/src/a.ts",
      "/projects/alpha/skill/demo",
      "/projects/alpha/wiki/home",
      "/projects/alpha/git/history",
      "/projects/alpha/git/branches",
      "/plugins/skill/demo",
      "/plugins/mcp/server",
    ]) {
      expect(pageDepth(p)).toBe(2);
    }
  });

  test("git 二级详情（commit / diff 预览）= 3", () => {
    for (const p of [
      "/projects/alpha/git/commit/abc",
      "/projects/alpha/git/src/a.ts",
      // 同名目录下的 diff 路径仍是预览（排除只锚定「整段相等」）。
      "/projects/alpha/git/history/x.ts",
      "/projects/alpha/git/branches/x.ts",
    ]) {
      expect(pageDepth(p)).toBe(3);
    }
    // 静态页仍是 2（不被 diff 通配吞掉）。
    expect(pageDepth("/projects/alpha/git/history")).toBe(2);
    expect(pageDepth("/projects/alpha/git/branches")).toBe(2);
    expect(pageDepth("/projects/alpha/git/history/")).toBe(2);
  });

  test("未知路由按 0（与旧布尔模型「非深度页」等价）", () => {
    expect(pageDepth("/skills")).toBe(0);
    expect(pageDepth("/projects/alpha/unknown/x")).toBe(0);
  });

  test("尾斜杠归一", () => {
    expect(pageDepth("/settings/")).toBe(1);
    expect(pageDepth("/plugins/market/")).toBe(1);
    expect(pageDepth("/projects/alpha/")).toBe(1);
  });
});

describe("resolvePageTransitionTypes", () => {
  test("前进变深 = forward，后退变浅 = back", () => {
    expect(resolve({ fromLocation: loc("/projects", 1), toLocation: loc("/settings", 2) })).toEqual(
      ["forward"],
    );
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/session/s1", 3),
        toLocation: loc("/projects/alpha", 2),
      }),
    ).toEqual(["back"]);
  });

  test("工作台（/projects/$key）进入 = forward，返回 = back（批⑦ 修复返回同向）", () => {
    expect(
      resolve({ fromLocation: loc("/projects", 1), toLocation: loc("/projects/alpha", 2) }),
    ).toEqual(["forward"]);
    expect(
      resolve({ fromLocation: loc("/projects/alpha", 2), toLocation: loc("/projects", 1) }),
    ).toEqual(["back"]);
    // 工作台 → 项目内会话仍 = forward；返回工作台 = back。
    expect(
      resolve({
        fromLocation: loc("/projects/alpha", 2),
        toLocation: loc("/projects/alpha/session/s1", 3),
      }),
    ).toEqual(["forward"]);
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/session/s1", 3),
        toLocation: loc("/projects/alpha", 2),
      }),
    ).toEqual(["back"]);
  });

  test("git 提交详情 / diff 预览 / 插件详情补齐 forward/back", () => {
    // 历史 → 提交详情（2 → 3）
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/git/history", 4),
        toLocation: loc("/projects/alpha/git/commit/abc", 5),
      }),
    ).toEqual(["forward"]);
    // 提交详情 → 历史（3 → 2）
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/git/commit/abc", 5),
        toLocation: loc("/projects/alpha/git/history", 4),
      }),
    ).toEqual(["back"]);
    // 文件预览 → diff（2 → 3）
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/file/src/a.ts", 3),
        toLocation: loc("/projects/alpha/git/src/a.ts", 4),
      }),
    ).toEqual(["forward"]);
    // 插件市场 → 插件详情（1 → 2）
    expect(
      resolve({
        fromLocation: loc("/plugins/market", 2),
        toLocation: loc("/plugins/skill/demo", 3),
      }),
    ).toEqual(["forward"]);
    // 历史 ↔ 分支仍是同档横切：不播。
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/git/history", 3),
        toLocation: loc("/projects/alpha/git/branches", 4),
      }),
    ).toBe(false);
  });

  test("冷启动 / 深链（无 fromLocation）不转场", () => {
    expect(resolve({ toLocation: loc("/settings", 5) })).toBe(false);
  });

  test("replace / 仅 search 变化不转场", () => {
    expect(resolve({ fromLocation: loc("/projects", 2), toLocation: loc("/settings", 2) })).toBe(
      false,
    );
    expect(
      resolve({
        fromLocation: loc("/projects", 1),
        toLocation: loc("/projects", 2),
        pathChanged: false,
      }),
    ).toBe(false);
  });

  test("同档横切不转场（一级 tab / 项目间 / 会话间 / git 静态页间）", () => {
    expect(resolve({ fromLocation: loc("/projects", 1), toLocation: loc("/files", 2) })).toBe(
      false,
    );
    expect(
      resolve({ fromLocation: loc("/projects/alpha", 1), toLocation: loc("/projects/beta", 2) }),
    ).toBe(false);
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/session/s1", 1),
        toLocation: loc("/projects/alpha/session/s2", 2),
      }),
    ).toBe(false);
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/git/history", 1),
        toLocation: loc("/projects/alpha/git/branches", 2),
      }),
    ).toBe(false);
  });

  test("栈方向与深度方向冲突不转场（深链兜底 push）", () => {
    // 深链直达工作台（index=0）→ 返回兜底 push /projects：索引递增但页面变浅。
    expect(
      resolve({ fromLocation: loc("/projects/alpha", 0), toLocation: loc("/projects", 1) }),
    ).toBe(false);
    // 反向同理：索引递减但页面变深（浏览器历史里混入的前进项）。
    expect(
      resolve({ fromLocation: loc("/projects", 5), toLocation: loc("/projects/alpha", 4) }),
    ).toBe(false);
  });

  test("桌面与 reduced-motion 不转场", () => {
    expect(
      resolve({
        fromLocation: loc("/projects", 1),
        toLocation: loc("/settings", 2),
        isDesktop: true,
      }),
    ).toBe(false);
    expect(
      resolve({
        fromLocation: loc("/projects", 1),
        toLocation: loc("/settings", 2),
        prefersReducedMotion: true,
      }),
    ).toBe(false);
  });
});
