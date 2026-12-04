import { describe, expect, test } from "bun:test";
import { isDeepPagePath, resolvePageTransitionTypes } from "./view-transition";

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

describe("isDeepPagePath", () => {
  test("一级 tab 与项目作用域首层不是深度页", () => {
    for (const p of ["/", "/projects", "/projects/alpha", "/files", "/plugins"]) {
      expect(isDeepPagePath(p)).toBe(false);
    }
  });

  test("页面级 push 页是深度页", () => {
    for (const p of [
      "/settings",
      "/projects/alpha/session/s1",
      "/projects/session/s1",
      "/chat/s1",
      "/projects/alpha/file/src/a.ts",
      "/files/file/a.ts",
      "/projects/alpha/skill/demo",
      "/projects/alpha/wiki/home",
      "/projects/alpha/git/history",
      "/projects/alpha/git/branches",
      "/projects/alpha/git/commit/abc",
      "/projects/alpha/git/src/a.ts",
      "/plugins/skill/demo",
      "/plugins/mcp/server",
      "/plugins/market",
      "/plugins/sources",
      "/plugins/updates",
    ]) {
      expect(isDeepPagePath(p)).toBe(true);
    }
  });

  test("尾斜杠归一", () => {
    expect(isDeepPagePath("/settings/")).toBe(true);
    expect(isDeepPagePath("/plugins/market/")).toBe(true);
  });
});

describe("resolvePageTransitionTypes", () => {
  test("进入深度页 = forward，返回 = back", () => {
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

  test("一级 tab 切换（两侧非深度页）不转场", () => {
    expect(resolve({ fromLocation: loc("/projects", 1), toLocation: loc("/files", 2) })).toBe(
      false,
    );
    expect(
      resolve({ fromLocation: loc("/projects/alpha", 1), toLocation: loc("/projects/beta", 2) }),
    ).toBe(false);
  });

  test("两侧同为深度页（会话间 / git 页间横切）不转场", () => {
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/session/s1", 1),
        toLocation: loc("/projects/alpha/session/s2", 2),
      }),
    ).toBe(false);
    expect(
      resolve({
        fromLocation: loc("/projects/alpha/git/history", 1),
        toLocation: loc("/projects/alpha/git/commit/abc", 2),
      }),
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
