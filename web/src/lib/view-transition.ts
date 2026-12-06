import { flushSync } from "react-dom";

/**
 * 全站 push 页转场（批⑥，Apple 导航栈视觉）：新页从右滑入、旧页视差左移，返回自动反向。
 *
 * 两条入口共用本文件的判定/执行原语：
 * - 路由 push/pop：TanStack Router `defaultViewTransition.types`（含 popstate 返回、手势返回）；
 * - 设置内存栈（`useSettingsNav`，非路由）：显式包装 push/pop/back。
 *
 * 关键约束（2026-12-04 复核实锤）：
 * - 浏览器不支持 `:active-view-transition-type()` 时，TanStack 仍会跑 UA 默认 250ms 无类型
 *   crossfade（router.js:496 分支），types 回调根本不被调用——所以必须用
 *   `supportsTypedViewTransition()` 在配置层整体关掉，不能靠 types 返回 false。
 * - `::view-transition` 根伪元素默认 `pointer-events: auto` 且覆盖全屏，CSS 必须显式 none，
 *   否则转场期间整页不可点（见 index.css）。
 */

export type PageTransitionDirection = "forward" | "back";

/** typed View Transitions 双判：API 存在 + 支持 `:active-view-transition-type()`。 */
export function supportsTypedViewTransition(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof document.startViewTransition === "function" &&
    !!window.CSS?.supports?.("selector(:active-view-transition-type(forward))")
  );
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/** 桌面三栏壳不整窗滑动（转场是移动端页面栈语义）。 */
export function isDesktopViewport(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia?.("(min-width: 1024px)").matches === true
  );
}

/**
 * 导航栈深度档（页面层级，与路由表 routes/router.tsx 对齐）：
 * - 0 = 一级 tab（`/`、`/projects`、`/files`、`/plugins`）；
 * - 1 = 二级页面（`/projects/$key` 项目首页、`/settings`、`/chat/*`、`/files/file/*`、
 *   `/plugins/{market,sources,updates,skill/*,mcp/*}`、`/projects/session/*`）；
 * - 2 = 项目作用域 push 页（`/projects/$key/{session,file,skill,wiki,git}/…`）、
 *       插件详情（`/plugins/{skill,mcp}/…`，从 market/sources 进入）；
 * - 3 = git 的二级详情（`/git/commit/…` 与 diff 预览 `/git/<path>`）——从 history/
 *       文件预览进入同属 push，需要与 2 档拉开深度。
 * 未知路由一律 0（与旧布尔模型「非深度页」等价，保持既有行为）。
 */
export function pageDepth(pathname: string): number {
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (p === "/" || p === "/projects" || p === "/files" || p === "/plugins") return 0;
  if (p === "/settings" || p.startsWith("/settings/")) return 1;
  if (p.startsWith("/chat/")) return 1;
  if (p === "/plugins/market" || p === "/plugins/sources" || p === "/plugins/updates") return 1;
  // 插件详情（market/sources → 详情是 push，返回要播 back）。
  if (p.startsWith("/plugins/skill/") || p.startsWith("/plugins/mcp/")) return 2;
  if (p.startsWith("/projects/session/")) return 1;
  if (p.startsWith("/files/file/")) return 1;
  // 项目首页 /projects/$key（工作台）——二级；进入/返回相对一级 tab 播转场。
  if (/^\/projects\/[^/]+$/.test(p)) return 1;
  // git 二级详情：commit 详情 与 diff 预览（/git/<path>，排除静态 history/branches）。
  // 必须先于通用 2 档判定（history/branches 仍 2）。排除只锚定「整段等于」——同名目录
  // 下的 diff 路径（如 /git/history/x.ts）仍是有效预览，必须落 3 档。
  if (
    /^\/projects\/[^/]+\/git\/(?:commit\/[^/]+(?:\/.*)?|(?!history\/?$|branches\/?$)[^/]+(?:\/.*)?)$/.test(
      p,
    )
  ) {
    return 3;
  }
  // 项目作用域 push 页：/projects/$key/{session|file|skill|wiki|git}/…
  if (/^\/projects\/(?!session\/)[^/]+\/(session|file|skill|wiki|git)(\/|$)/.test(p)) return 2;
  return 0;
}

type TransitionLocation = { pathname: string; state?: unknown };

function readTsrIndex(state: unknown): number {
  if (state && typeof state === "object" && "__TSR_index" in state) {
    const value = (state as { __TSR_index?: unknown }).__TSR_index;
    return typeof value === "number" ? value : 0;
  }
  return 0;
}

/**
 * 路由转场方向判定（纯函数，单测覆盖）。方向 = 栈索引变化；只有「栈方向与页面深度方向
 * 一致」才播动画（前进变深 = forward，后退变浅 = back），其余一律 `false`（直接切换）：
 * - 无来源（冷启动 / reload / 深链）——否则 `__TSR_index > 0` 会误判 forward；
 * - 仅 search/hash 变化；桌面；减少动态效果；replace（栈索引不变）；
 * - 同档横切（会话间 / git 页间 / 一级 tab）与方向冲突（如深链兜底 push）。
 */
export function resolvePageTransitionTypes(input: {
  fromLocation?: TransitionLocation;
  toLocation: TransitionLocation;
  pathChanged: boolean;
  isDesktop: boolean;
  prefersReducedMotion: boolean;
}): PageTransitionDirection[] | false {
  const { fromLocation, toLocation, pathChanged } = input;
  if (!fromLocation) return false;
  if (!pathChanged) return false;
  if (input.isDesktop) return false;
  if (input.prefersReducedMotion) return false;
  const fromIndex = readTsrIndex(fromLocation.state);
  const toIndex = readTsrIndex(toLocation.state);
  if (toIndex === fromIndex) return false;
  const direction: PageTransitionDirection = toIndex > fromIndex ? "forward" : "back";
  const fromDepth = pageDepth(fromLocation.pathname);
  const toDepth = pageDepth(toLocation.pathname);
  if (direction === "forward" && toDepth <= fromDepth) return false;
  if (direction === "back" && toDepth >= fromDepth) return false;
  return [direction];
}

/**
 * 执行一次带类型的 View Transition（设置内存栈等非路由导航）。
 * 不支持 / 减少动态效果 / 桌面 → 直接更新（零动画）。
 */
export function runViewTransition(types: PageTransitionDirection[], update: () => void): void {
  if (!supportsTypedViewTransition() || prefersReducedMotion() || isDesktopViewport()) {
    update();
    return;
  }
  let ran = false;
  const runOnce = () => {
    if (ran) return;
    ran = true;
    // 同步提交，保证快照捕获的是新 DOM 状态（事件处理器内 flushSync 合法）。
    flushSync(update);
  };
  try {
    document.startViewTransition({ update: runOnce, types }).finished.catch(() => {});
  } catch {
    runOnce();
  }
}
