import { useEffect } from "react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  useRouter,
  useNavigate,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useT } from "../i18n";
import {
  isDesktopViewport,
  prefersReducedMotion,
  resolvePageTransitionTypes,
  supportsTypedViewTransition,
} from "../lib/view-transition";
import { AuthGate } from "./AuthGate";
import {
  parseWorkbenchScope,
  validateWorkbenchSearch,
  WORKBENCH_LAST_PROJECT_KEY,
  WORKBENCH_LAST_SESSION_KEY,
} from "./workbench-model";

// 无效 URL（无任何路由匹配）→ 静默重定向到 `/`（工作台 Tab 落点，D4：直达上次项目）。
// 旧方案是 TanStack 默认裸「Not Found」页：整页 0 个可点元素、无 shell，登录后被锁死；
// 移动 PWA（standalone 无地址栏）重开还会恢复坏 URL 反复回到该死页。自动重定向让坏 URL
// 自愈——落到 `/` 即经其 beforeLoad 去上次项目（或项目列表），即「直达上次位置」。
// body 自带 v2 纯色背景（见 index.html），`return null` 不闪白。未登录时 AuthGate 先显示
// 登录表单，本组件在 children 内、登录后才挂载触发。`/` 恒命中 indexRoute，NotFound
// 卸载，无环路。
const NotFoundRedirect = () => {
  const navigate = useNavigate();
  useEffect(() => {
    void navigate({ to: "/" });
  }, [navigate]);
  return null;
};

// 路由级错误兜底（批 4）：TanStack 库默认错误页 = 英文裸页（0 v2 语汇、无重试出口、PWA 里
// 用户被锁死）。v2 收编 = token 类居中卡 + 本地化文案 + message 第一手信息 + 重试钮
//（router.invalidate() 重放当前匹配；懒 chunk 加载失败同路径自愈）。零业务组件依赖——
// 错误边界语境下业务组件可能正是错误源，且不让 router.tsx 把组件链拉进 entry chunk。
const RouteErrorFallback = ({ error }: ErrorComponentProps) => {
  const { t } = useT();
  const router = useRouter();
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 p-6">
      <div className="w-full max-w-sm rounded-2xl border border-sep bg-elevated p-5">
        <p className="text-subhead font-semibold text-error">{t("error.routeTitle")}</p>
        <p className="mt-2 break-words text-footnote leading-6 text-on-surface-muted">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <button
          className="mt-4 w-full cursor-pointer rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary transition-[scale,background-color,box-shadow] max-sm:min-h-11 active:scale-[0.97]"
          onClick={() => void router.invalidate()}
          type="button"
        >
          {t("error.routeRetry")}
        </button>
      </div>
    </div>
  );
};

const rootRoute = createRootRoute({
  component: () => (
    <AuthGate>
      <Outlet />
    </AuthGate>
  ),
  notFoundComponent: NotFoundRedirect,
});

// ── workbench 共享 pathless layout（设计 workbench-stable-refactor.md Phase 1）──────────────
// 7 个 workbench 路由（global/project × scope/focus/file/git）塌缩为本 pathless layout 的子路由。
// layout 组件 `WorkbenchLayoutShell` 常驻不卸载——进出项目只 swap 子路由匹配，layout 不 unmount
// → InstanceArea/WorkspaceTree/PanelRouter 实例保活 → WebSocket/relay/xterm 长连不重连。
// layout 从 `useWorkbenchRouteContext()`（useMatches 末位 leaf 派生）读 scope/focusId，单一数据管道、
// source of truth = URL（不引入持久化 atom，无子 render 写/父读时序问题）。
//
// pathless layout route 用 `id`（非 `path`）：自身无 URL 段，子路由被 flatten 进其父做匹配，
// 匹配规则与现状 7 兄弟叶子完全一致（TanStack 字面量段 `session` 优先于 `$key`，已验证）。
// 子路由**不设 component**——layout 已渲染全部中栏内容，子路由只负责 URL 匹配 + validateSearch
//（params 解析 + search 白名单校验在 match 阶段完成，不依赖 component 渲染）。
const workbenchLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "workbench",
  component: lazyRouteComponent(() => import("./WorkbenchRoute"), "WorkbenchLayoutShell"),
});

// `/` 入口路由（v1.5 批 2 恢复现场，spec §3.3）：登录/启动直达**上次会话**（全屏会话现场 =
// 上次项目 + 上次实例）；无会话记忆回退上次项目现场（D4 遗产）；再无（首次使用）→
// `/projects`（项目列表，冷启动从项目开始）。beforeLoad 读 localStorage 原值（不经过 atom
// 实例，router 层可直接读）。replace 跳转仍在本 workbench pathless layout 内，
// WorkbenchLayoutShell 不卸载、session/WS 保活。`/` 自身不渲染内容——纯跳板，故无
// validateSearch（sticky search 由各入口自带，跳板不承载视图状态）。
const indexRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/",
  beforeLoad: () => {
    let last: { k?: unknown; id?: unknown } | null = null;
    try {
      last = JSON.parse(localStorage.getItem(WORKBENCH_LAST_SESSION_KEY) ?? "null") as {
        k?: unknown;
        id?: unknown;
      } | null;
    } catch {
      /* 旧值非合法 JSON（atomWithLocalOnlyStorage 写入格式），按无记忆处理 */
    }
    if (
      last &&
      typeof last.k === "string" &&
      last.k.length > 0 &&
      typeof last.id === "string" &&
      last.id.length > 0
    ) {
      throw redirect({
        to: "/projects/$key/session/$id",
        params: { key: last.k, id: last.id },
        replace: true,
      });
    }
    let lastKey = "";
    try {
      lastKey = JSON.parse(localStorage.getItem(WORKBENCH_LAST_PROJECT_KEY) ?? '""');
    } catch {
      /* 旧值非合法 JSON（atomWithLocalOnlyStorage 写入格式），按无记忆处理 */
    }
    if (typeof lastKey === "string" && lastKey.length > 0) {
      throw redirect({ to: "/projects/$key", params: { key: lastKey }, replace: true });
    }
    throw redirect({ to: "/projects", replace: true });
  },
});

// ── workbench 子路由（中栏语义命名，去 /workbench 前缀，设计文档 §7）──────────────
// 同一 URL 桌面三栏 / 移动线性退化响应式渲染（WorkbenchLayoutShell.useIsDesktopViewport），
// 无跨端 redirect。?rightTab=files|git search param 两端共用（桌面读作右栏
// tab、移动读作 header tab）。旧 /projects/$name（ProjectConsole）已与此 project scope
// 路由合并 —— /projects/$key 即 workbench project 作用域，不再单独 redirect。
const projectScopeRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key",
  validateSearch: validateWorkbenchSearch,
});

const projectFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/session/$id",
  validateSearch: validateWorkbenchSearch,
});

// file tab focus（设计 §6 决策 2 / workbench-stable-refactor Phase 3）：/projects/$key/file/$
// splat 捕获项目相对路径（如 src/index.ts → _splat="src/index.ts"），layout 解析 _splat 拼项目名
// 前缀成全路径 focusId=`file_${key}/${_splat}`（与 tabIdOf 全路径一致）。project scope 文件 deep-link。
const projectFileFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/file/$",
  validateSearch: validateWorkbenchSearch,
});

// 全局文件 tab focus（设计 workbench-stable-refactor Phase 3，leftMode 粘性化修订）：/files/file/$
// splat 捕获全路径（含项目名前缀如 "demo/src/index.ts"）。layout 解析 _splat 为 focusId=`file_${fullPath}`，
// scope=global；leftMode 不再强制 "files"，改为继承 ?leftMode search 透传值——中栏点 file tab 不改左栏
// 模式（VSCode 式：从 /files 进来保文件树，从 /projects 进来保项目列表）。全局/项目点同一文件 → 同一 tabId 去重。
// 进 workbench layout（非 /files 整页）——文件 tab 跨 scope 共享同一布局，session tab 保活。
const globalFileFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/files/file/$",
  validateSearch: validateWorkbenchSearch,
});

// git diff tab focus（设计 workbench-layout-fix 阶段 3）：/projects/$key/git/$ splat 捕获多段文件相对
// 路径；scope（staged/worktree）走 search param ?gitScope（splat 不便编码 scope）。layout 解析
// _splat + gitScope 为 focusId=`git_${scope}/${path}`（useWorkbenchRouteContext，与 tabIdOf 一致）。
const projectGitFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/git/$",
  validateSearch: validateWorkbenchSearch,
});

// 项目内 skill 详情 tab focus（2026-08-16 移动工作台重设计，对标 /projects/$key/file/$）：_splat 捕获
// skill name，scope=project（skill 停在项目内，与 file/git 同语义）。layout 解析为
// focusId=`skill_${projectName}/${name}`（useWorkbenchRouteContext，与 tabIdOf 一致——项目/全局
// 可能同名技能，tab 自包含 scope；focus effect 据此带 projectName 开 tab）。
const projectSkillFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/skill/$",
  validateSearch: validateWorkbenchSearch,
});

// ── M4 移动 L3 详情页（redesign-v2 §6 M4；对标 03t/03v/03u/03s）──────────────────
// 四个显式子路由，**不写 layout tab**（focus effect 对这四种 focusId 提前 return——L3 是内容区
// 替换的独立页面，不进保活层；移动端由 MobileWorkbench 按 focusId 直渲 L3 组件）。字面量段
// history/branches/commit 优先于 projectGitFocusRoute 的 splat `/projects/$key/git/$` 匹配，
// 深链/刷新直入。deriveWorkbenchRouteContext 各 case 派生 focusId（githistory/gitbranches 字面量、
// gitcommit_<hash>/wiki_<slug> 由 _splat 拼前缀）。
const projectGitHistoryRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/git/history",
  validateSearch: validateWorkbenchSearch,
});

const projectGitBranchesRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/git/branches",
  validateSearch: validateWorkbenchSearch,
});

const projectGitCommitRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/git/commit/$",
  validateSearch: validateWorkbenchSearch,
});

const projectWikiPageRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/$key/wiki/$",
  validateSearch: validateWorkbenchSearch,
});

// global scope 路由（设计 activity-bar-redesign §6 决策 22）：`/global` 重命名为 `/projects`
//（语义=项目总览，[项目] 导航）。scope kind `global` 类型保留，只改 URL path 段。与
// `/projects/$key`（project scope）不冲突——TanStack Router 字面量段 `session` 优先于参数 `$key`。
const globalScopeRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects",
  validateSearch: validateWorkbenchSearch,
});

const globalFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/projects/session/$id",
  validateSearch: validateWorkbenchSearch,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: lazyRouteComponent(() => import("./SettingsRoute"), "SettingsRoute"),
});

// /chat/$id — chat 会话 detail 独立路由（设计 workbench-views §3.1，Phase 1 占位）。chat 不绑
// 项目，不进 workbench panel focus 体系（非 InstanceArea panel），故挂 rootRoute 平级自带
// component（同 settingsRoute 范式）。Phase 4 复用 ClaudeChat UI 形态 + pi 事件流时在此替换。
const chatSessionDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat/$id",
  component: lazyRouteComponent(() => import("./ChatSessionDetailRoute"), "ChatSessionDetailRoute"),
});

// /plugins — 全局插件（skill + mcp）一级页（对标 cc-switch）。workbench layout 子（同 /files）：
// 桌面左栏渲染 PluginsPanel（leftMode="plugins"），移动渲染 MobilePluginsOverview（无返回 header）。
// 子路由不设 component——layout 已渲染全部内容，与 /files 等其它 layout 子一致（仅 URL 匹配 +
// validateSearch）。skill 装/卸/更新后 server 遍历活跃 session 发 /reload-skills → catalog 自动刷新
//（见 api/src/skill-market.ts reloadAliveSessions）。
const pluginsRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/plugins",
  validateSearch: validateWorkbenchSearch,
});

// 全局 skill 详情深度页（第八轮 pluginView 化，对标 market/sources）：/plugins/skill/$ splat
// 捕获 skill name，deriveWorkbenchRouteContext 派生 pluginView="skill" + pluginName（无 focusId
// ——不进保活 tab 体系，§6.12h）。子路由不设 component——layout 按 pluginView 分流渲染详情。
const pluginsSkillFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/plugins/skill/$",
  validateSearch: validateWorkbenchSearch,
});

// 全局 MCP 详情深度页（v2 M6 13；第八轮 pluginView 化同 /plugins/skill/$）：splat 捕获 server
// name，派生 pluginView="mcp" + pluginName（不进保活 tab 体系）。
const pluginsMcpFocusRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/plugins/mcp/$",
  validateSearch: validateWorkbenchSearch,
});

// M6 插件深度页（redesign-v2 §6.6 / §3.5）：18 技能市场 + 15 市场源管理。workbench layout 子
//（无 component，layout 渲染——同 /plugins/skill/$ 范式）；deriveWorkbenchRouteContext 派生
// pluginView="market"/"sources"（移动 MobileWorkbench 分流；桌面 M9 前忽略）。无 focusId——
// 不进保活 tab 体系。
const pluginsMarketRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/plugins/market",
  validateSearch: validateWorkbenchSearch,
});

const pluginsSourcesRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/plugins/sources",
  validateSearch: validateWorkbenchSearch,
});

// 可用更新清单深度页（2026-11-12）：/plugins/updates 派生 pluginView="updates"（同
// market/sources 无 component 范式，layout 按 pluginView 分流渲染）。
const pluginsUpdatesRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/plugins/updates",
  validateSearch: validateWorkbenchSearch,
});

// 全局文件总览入口（设计 §6 决策 24 / workbench-stable-refactor review 收口）：`/files` 作为
// workbench layout 子路由（非 rootRoute 平级）——桌面渲染 global 工作台 leftMode="files"（左栏
// GlobalFilesOverview），移动经 MobileWorkbench 渲染 MobileFilesOverview（GlobalFilesOverview 主体）。
// 进 layout 让 /files ↔ project scope / /files/file/$ 同父链（WorkbenchLayoutShell），中栏 InstanceArea
// 跨这些路由不卸载、session tab WebSocket 不重连（review 发现 1 收口）。子路由不设 component——
// layout 已渲染全部内容，与其它 layout 子路由一致（只 URL 匹配 + validateSearch）。
const filesRoute = createRoute({
  getParentRoute: () => workbenchLayoutRoute,
  path: "/files",
  validateSearch: validateWorkbenchSearch,
});

// ── 旧 URL 兼容 redirect（退役期，无并行）────────────────────────────────────────
// 旧换页模型 detail routes 与旧 /workbench/$scope(/$focusId) 一并 redirect 到新中栏语义
// 路径。这些 route 无 component（redirect-only，beforeLoad 即 throw，永不渲染）；
// 旧薄壳 route component（AgentSessionDetailRoute / TerminalSessionDetailRoute /
// ClaudeSessionDetailRoute）已删除，SessionDetail / ClaudeChat 作为 workbench 面板宿主
//（embedded）由 instance-panel 直接引用，不再经路由。
const agentSessionDetailRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectName/agent-sessions/$sessionId",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$key/session/$id",
      params: { key: params.projectName, id: params.sessionId },
    });
  },
});

const claudeSessionDetailRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectName/agent-sessions/$sessionId/claude",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$key/session/$id",
      params: { key: params.projectName, id: params.sessionId },
    });
  },
});

const terminalSessionDetailRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectName/terminal-sessions/$sessionId",
  validateSearch: (search: Record<string, unknown>) => ({
    fromAgentSession:
      typeof search.fromAgentSession === "string" && search.fromAgentSession.length > 0
        ? search.fromAgentSession
        : undefined,
  }),
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$key/session/$id",
      params: { key: params.projectName, id: params.sessionId },
    });
  },
});

// /skills → /plugins 旧路由兼容（退役期，无并行）：深链/书签不破。redirect-only，无 component。
// search 迁移：旧 `?leftMode=skills` → `plugins`（新白名单不认 skills，不转则回退 auto 丢左栏意图）；
// 其余 search（tab/rightTab 等）经 redirect 默认合并保留。
const skillsRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skills",
  beforeLoad: ({ search }) => {
    const s = search as { leftMode?: unknown };
    throw redirect({
      to: "/plugins",
      search: s.leftMode === "skills" ? { leftMode: "plugins" } : undefined,
    });
  },
});

const skillsSkillFocusRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skills/skill/$",
  beforeLoad: ({ params, search }) => {
    const s = search as { leftMode?: unknown };
    throw redirect({
      to: "/plugins/skill/$",
      params: { _splat: params._splat },
      search: s.leftMode === "skills" ? { leftMode: "plugins" } : undefined,
    });
  },
});

const workbenchScopeRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workbench/$scope",
  beforeLoad: ({ params }) => {
    const scope = parseWorkbenchScope(params.scope);
    if (scope.kind === "global") {
      throw redirect({ to: "/projects" });
    }
    throw redirect({ to: "/projects/$key", params: { key: scope.key } });
  },
});

const workbenchFocusRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workbench/$scope/$focusId",
  beforeLoad: ({ params }) => {
    const scope = parseWorkbenchScope(params.scope);
    if (scope.kind === "global") {
      throw redirect({ to: "/projects/session/$id", params: { id: params.focusId } });
    }
    throw redirect({
      to: "/projects/$key/session/$id",
      params: { key: scope.key, id: params.focusId },
    });
  },
});

const routeTree = rootRoute.addChildren([
  workbenchLayoutRoute.addChildren([
    indexRoute,
    projectScopeRoute,
    projectFocusRoute,
    projectFileFocusRoute,
    projectGitFocusRoute,
    projectSkillFocusRoute,
    projectGitHistoryRoute,
    projectGitBranchesRoute,
    projectGitCommitRoute,
    projectWikiPageRoute,
    globalScopeRoute,
    globalFocusRoute,
    globalFileFocusRoute,
    filesRoute,
    pluginsRoute,
    pluginsSkillFocusRoute,
    pluginsMcpFocusRoute,
    pluginsMarketRoute,
    pluginsSourcesRoute,
    pluginsUpdatesRoute,
  ]),
  settingsRoute,
  chatSessionDetailRoute,
  agentSessionDetailRedirect,
  claudeSessionDetailRedirect,
  terminalSessionDetailRedirect,
  skillsRedirect,
  skillsSkillFocusRedirect,
  workbenchScopeRedirect,
  workbenchFocusRedirect,
]);

export const router = createRouter({
  routeTree,
  defaultErrorComponent: RouteErrorFallback,
  // No defaultPendingComponent on purpose: a router-level pending spinner
  // stacks on top of each page's own loading state (project skeleton → terminal
  // reconnect) and reads as multiple chained animations. Each page owns its own
  // loading UI; the router just keeps the previous view visible until the next
  // route is ready, then swaps directly. defaultPreload fetches lazy chunks on
  // hover/focus so entry is instant without any pending UI. (加载态审查批 4 补强理由：
  // pendingComponent 无法只限冷启动——移动端 tap 导航无 hover 预取，未预取的懒路由
  // chunk 下载期也算 pending transition，设了就会在站内切换插入全局层，违反
  // 「路由切换保持上一屏」纪律；冷启动空白由各 lazy 页面自管 loading 承接。)
  defaultPreload: "intent",
  // push 页转场（批⑥）：只在支持 typed View Transitions 的浏览器挂配置——不支持时
  // TanStack 仍会跑 UA 默认无类型 crossfade（router.js:496），types 的 false 不被调用。
  // 方向/深度页/桌面/reduced-motion 判定见 lib/view-transition.ts（纯函数，有单测）。
  ...(supportsTypedViewTransition()
    ? {
        defaultViewTransition: {
          types: (info: {
            fromLocation?: { pathname: string; state?: unknown };
            toLocation: { pathname: string; state?: unknown };
            pathChanged: boolean;
          }) =>
            resolvePageTransitionTypes({
              fromLocation: info.fromLocation,
              toLocation: info.toLocation,
              pathChanged: info.pathChanged,
              isDesktop: isDesktopViewport(),
              prefersReducedMotion: prefersReducedMotion(),
            }),
        },
      }
    : {}),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
