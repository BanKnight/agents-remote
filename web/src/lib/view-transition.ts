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
 * 深度页（页面级 push 页）判定。以路由表（routes/router.tsx）为准；一级 tab
 * （`/`、`/projects`、`/files`、`/plugins`）与项目作用域首层（`/projects/$key`）不是深度页。
 */
export function isDeepPagePath(pathname: string): boolean {
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (p === "/settings" || p.startsWith("/settings/")) return true;
  if (p.startsWith("/chat/")) return true;
  if (p === "/plugins/market" || p === "/plugins/sources" || p === "/plugins/updates") return true;
  if (p.startsWith("/plugins/skill/") || p.startsWith("/plugins/mcp/")) return true;
  if (p.startsWith("/projects/session/")) return true;
  if (p.startsWith("/files/file/")) return true;
  // 项目作用域深度页：/projects/$key/{session|file|skill|wiki|git}/…
  return /^\/projects\/(?!session\/)[^/]+\/(session|file|skill|wiki|git)(\/|$)/.test(p);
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
 * 路由转场方向判定（纯函数，单测覆盖）。所有 guard 不满足即 `false`（直接切换）：
 * - 无来源（冷启动 / reload / 深链）——否则 `__TSR_index > 0` 会误判 forward；
 * - 仅 search/hash 变化；桌面；减少动态效果；replace（栈索引不变）；
 * - 两侧同为深度页或同为非深度页——横向切换（会话间、git 页间、一级 tab）瞬切。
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
  const fromDeep = isDeepPagePath(fromLocation.pathname);
  const toDeep = isDeepPagePath(toLocation.pathname);
  if (fromDeep === toDeep) return false;
  return [toIndex > fromIndex ? "forward" : "back"];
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
