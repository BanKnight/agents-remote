import { atom, useAtom, useSetAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { useCallback, useEffect, useState } from "react";
import {
  useMatches,
  useNavigate,
  useRouter,
  useRouterState,
  type AnyRouteMatch,
} from "@tanstack/react-router";
import type {
  AgentProvider,
  AgentSessionMode,
  AgentSessionStatus,
  TerminalSessionStatus,
  GitDiffScope,
  SessionType,
} from "@agents-remote/shared";
import type { CustomQuickKey, QuickCommand } from "./console-model";

/**
 * 工作台作用域 —— URL 的语义核心（见 docs/design-v1/workbench-redesign.md §1/§7）。
 * project 作用域 `/projects/$key`、global 作用域 `/projects`（项目总览语义，决策 22；聚焦实例追加 `/session/$id`）。
 *
 * - `project`：限定单个项目。左栏树聚焦该项目，实例区只承载该项目的实例。
 * - `global`：跨项目混排（Stage 4 全局实例区），实例来源合并所有项目。
 *
 * 这是工作台与旧换页模型（Home → Project → detail）的根本区别：进入工作台后
 * 作用域常驻，切项目/实例是同屏换面板内容，而非换页。
 */
export type WorkbenchScope = { kind: "project"; key: string } | { kind: "global" };

/**
 * 工作台 inspection tab 标识。V1 两个第一方 tab（设计文档 §6）：
 * `files` / `git`；pages 为 per-project 静态托管根配置（与 files/git 同构 inspection）。
 * Stage 3 以 WorkbenchTabPlugin 契约落地注册表。M9 批次 b 起（redesign-v2 §6.10-6）
 * 值域加 `history`；§6.12k 第三批复验收口后右栏 = 结构标签（history 段已删，
 * "history" 值仅存于类型与旧持久化记忆兜底）。history **不进** WORKBENCH_TAB_PLUGINS
 * 注册表——由 RightPanelTabs 局部消费逻辑 gate。pages 2026-11-07 拍板平级接入：进
 * 注册表 + 检视面板第 4 基础标签（桌面右栏与移动检视面板同构可达）。
 */
export type WorkbenchInspectionTab = "files" | "git" | "pages" | "wiki" | "history";

/**
 * 中栏二级导航 tab（设计文档 workbench-views.md）。overview=实例总览（global 按项目分段
 * 单列网格，project 单 grid）；history=历史 session；files/git/pages=复用工作台 inspection tab plugin；
 * plugins=项目级 skill + MCP 管理（仅 project scope，inline 详情，不进右栏 inspection）。
 */
export type WorkbenchMiddleTab =
  | "overview"
  | "history"
  | "files"
  | "git"
  | "pages"
  | "wiki"
  | "plugins";

/**
 * 右栏宽度基线（rem）。M9 批次 a 起（§6.10-2）右栏列 = minmax(atom,1fr)，atom 语义 =
 * inspector 最小宽（gutter 拖拽调下限、实际宽吃视口剩余）。side 固定 250/260px
 *（§6.12k 三列化后无左栏宽度体系），中栏 minmax(0,600px) 不再可调。
 */
export const WORKBENCH_RIGHT_PANEL_DEFAULT_REM = 22;
/**
 * 右栏（Inspector）宽度钳制范围（rem）。M9 批次 a 起（§6.10-2）右栏列 = minmax(atom,1fr)，
 * atom 语义 = inspector 最小宽（gutter 拖拽调下限、实际宽吃视口剩余）；MIN/MAX 继续钳制
 * 该下限（FilesPanel browser 最小宽度 / 防下限拖到吞掉中栏）。
 */
export const WORKBENCH_RIGHT_PANEL_MIN_REM = 16;
export const WORKBENCH_RIGHT_PANEL_MAX_REM = 40;

// ── 持久化的个人布局（localStorage，刷新保持）──────────────────────────────
// 设计文档 §2：栏收起 + 宽度是个人布局（localStorage 编码），不进 URL
// （URL 只编码语义核心：scope / focusId / rightTab）。
//
// 跨窗口同步已禁用：atomWithStorage 默认经 storage.subscribe 监听 window storage 事件，多窗口/tab
// 实时同步。个人布局无需跨窗口一致——多窗口独立布局更符合预期，且避免多窗口测试时互相干扰。
// atomWithLocalOnlyStorage 用无 subscribe 的 storage：仍持久化（刷新保持），但不再跨窗口广播。
// options 透传 jotai（getOnInit: atom 创建时同步读 storage 定初值——否则持久化值要等
// onMount 的 useEffect（post-paint）才落地，首帧按 initialValue 渲染 = 折叠态刷新闪开）。
const atomWithLocalOnlyStorage = <T>(
  key: string,
  initialValue: T,
  options?: { getOnInit?: boolean },
) => {
  // 直接定义 sync storage（无 subscribe）：
  // - 无 subscribe → atomWithStorage 不监听 window storage 事件 → 跨窗口不同步。
  // - 仍读写 localStorage → 刷新保持。
  // - getItem 返 T（缺值回退 initialValue）让 atomWithStorage 选中 sync 重载、类型窄化为 T
  //   （不用 createJSONStorage：其返回 Sync|Async 联合会使 atom 值类型含 Promise）。
  const storage = {
    getItem(k: string, initialValue: T): T {
      if (typeof localStorage === "undefined") return initialValue;
      const stored = localStorage.getItem(k);
      if (stored === null) return initialValue;
      try {
        return JSON.parse(stored) as T;
      } catch {
        return initialValue;
      }
    },
    setItem(k: string, value: T): void {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(k, JSON.stringify(value));
    },
    removeItem(k: string): void {
      if (typeof localStorage === "undefined") return;
      localStorage.removeItem(k);
    },
  };
  return atomWithStorage(key, initialValue, storage, options);
};

/**
 * 桌面右栏折叠记忆（v1.4 批3 起降级为**恢复源**：运行时开合真相 = workbenchPanelOpenAtom，
 * WorkbenchContent mount 时按本记忆投影 panelOpen 初值；此后开合动作只写 panelOpen，本 atom
 * 由 open/close 包装同步镜像。默认折叠（对齐 §3 非聚焦态收起）——默认值下刷新后右栏收起，
 * 与「不恢复 open」的内存级语义一致。
 */
export const workbenchRightCollapsedAtom = atomWithLocalOnlyStorage(
  "workbenchRightCollapsed",
  true,
);

/**
 * [项目] Tab 活动列表（全局活动卡）「查看全部」展开态。localStorage 持久化（用户拍板
 * 2026-11-05：收起要有记忆——刷新后保持，不再回预览 3 行）。
 */
export const projectsHomeActivityExpandedAtom = atomWithLocalOnlyStorage(
  "projectsHome.activityExpanded",
  false,
);

/**
 * [项目] Tab 项目列表「查看全部」展开态（同款 see-all/收起形制 + 记忆；预览行数与
 * 活动列表各自独立常量，语义不同不共用）。
 */
export const projectsHomeProjectsExpandedAtom = atomWithLocalOnlyStorage(
  "projectsHome.projectsExpanded",
  false,
);

/**
 * 终端 composer 快捷键条隐藏集（键位自定义 ⚙，原型 workspace-terminal-input ③ 落地）：
 * 存被隐藏的 quickKey id 列表（sessionQuickKeys 全集子集），localStorage 持久化，
 * 全局作用域（所有 TUI 形态会话共享——终端 + agent TUI 模式，2026-11-03 gate 放开同域）。
 */
export const terminalQuickKeysHiddenAtom = atomWithLocalOnlyStorage<string[]>(
  "workbench.terminalQuickKeysHidden",
  [],
);

/**
 * 终端 composer 快捷键条顺序（键位编辑面板拖拽排序，2026-10-11 真机反馈⑤「内容 + 顺序
 * 编排」）：存 id 全序。未存/新增 id 由消费方归一化（applyQuickKeyOrder：已知键按存储序
 * 排前，缺失键按默认序尾补，稳定排序）——快捷键条渲染与编辑面板共用同一归一化管道。
 * localStorage 持久化，全局作用域（所有 TUI 形态会话共享——终端 + agent TUI 模式，
 * 2026-11-03 gate 放开同域）。与 hidden 集正交：顺序含被隐藏的键。
 */
export const terminalQuickKeysOrderAtom = atomWithLocalOnlyStorage<string[]>(
  "workbench.terminalQuickKeysOrder",
  [],
);

/**
 * 终端 composer 自定义快捷键（仅迁移源——2026-10-11 两域分离 v2 后不再 CRUD：旧版自建
 * 键挂载时一次性迁移进 terminalQuickCommandsAtom 并清空本 atom，平时恒空）。
 */
export const terminalQuickKeysCustomAtom = atomWithLocalOnlyStorage<CustomQuickKey[]>(
  "workbench.terminalQuickKeysCustom",
  [],
);

/**
 * 预置终端键启用集（两域分离 2026-10-11 拍板「预置序列清单」）：勾选启用的
 * presetTerminalKeys id 列表，启用键进快捷键条（排序走 terminalQuickKeysOrderAtom
 * 归一化）。localStorage 持久化，全局作用域（所有 TUI 形态会话共享——终端 + agent
 * TUI 模式，2026-11-03 gate 放开同域）。与 hidden 集正交：hidden 只管内置键显隐，
 * preset 键的「条上与否」由本集管理（开关语义在面板内同构）。
 */
export const terminalPresetKeysEnabledAtom = atomWithLocalOnlyStorage<string[]>(
  "workbench.terminalPresetKeysEnabled",
  [],
);

/**
 * 快捷命令库（两域分离 2026-10-11 拍板，Termius snippets 对标）：命令文本域，与按键域
 * 分离——不占快捷键条，从 ⚙ 面板命令 tab 执行。group = 自由分组标签（空 = 默认组）。
 * localStorage 持久化，全局作用域（所有 TUI 形态会话共享——终端 + agent TUI 模式，
 * 2026-11-03 gate 放开后同域）。存量 terminalQuickKeysCustomAtom
 * 由消费方一次性迁移进本库（migrateCustomKeysToCommands）。
 */
export const terminalQuickCommandsAtom = atomWithLocalOnlyStorage<QuickCommand[]>(
  "workbench.terminalQuickCommands",
  [],
);

/** 右栏宽度（rem），Stage 0② WorkbenchShell 构造 grid template，Stage 4 resize 单点更新。 */
export const workbenchRightWidthAtom = atomWithLocalOnlyStorage(
  "workbenchRightWidth",
  WORKBENCH_RIGHT_PANEL_DEFAULT_REM,
);

/**
 * 桌面左栏开合（2026-10-13 真机反馈：左栏与右栏同款可折叠）。localStorage 持久化、默认展开；
 * 受控消费在 WorkbenchShell（leftOpen/onLeftExpand），收起态 aside 不渲染 + 中栏左缘
 * RailButton 唤出。单 atom 形制（右栏的「运行时 atom + 折叠记忆恢复源」双 atom 是批3 历史演进，
 * 左栏新写不复制）。getOnInit：折叠态刷新时首帧即按 false 渲染（aside 不挂载、query 不跑、
 * 无 280ms 收起动画闪）——缺省时持久化值 post-paint 才落地（code review P1 消化）。
 */
export const workbenchLeftOpenAtom = atomWithLocalOnlyStorage("workbenchLeftOpen", true, {
  getOnInit: true,
});

/**
 * 中栏二级导航 tab（设计文档 workbench-views.md）。URL `?tab` 是唯一真相（省略 = overview）；
 * 「记住上次 tab」atom 已随 §6.12k 批次 1 桌面左栏 middle tab 退役删除（写点 onTabChange
 * 消失后 atom 只剩无意义读者，review #1 清理）。
 */

/**
 * 移动端聚焦态 header tab（设计文档 §7）。窄屏无法像桌面那样「实例常驻中栏 + inspection
 * 并列右栏」，故实例与 inspection 共占同一区域、tab 切换：`output` = 实例 runtime body
 *（PanelRouter），其余值 = inspection（复用 WORKBENCH_TAB_PLUGINS 的 render）。默认 `output`
 *（进入聚焦先看实例本体）。localStorage 记忆，不进 URL —— 移动聚焦态的语义核心已是 URL
 * `focusId`（看哪个实例），header tab 是「在该实例上看输出还是文件」的局部视图偏好。
 */
export type WorkbenchMobileFocusTab = "output" | WorkbenchInspectionTab;

export const workbenchMobileFocusTabAtom = atomWithLocalOnlyStorage<WorkbenchMobileFocusTab>(
  "workbenchMobileFocusTab",
  "output",
);

/**
 * 上次进入的项目 key（redesign-v2.md D4）。v1.5 起作 `/` 跳板的次级兜底（无上次会话记忆时
 * 直达上次项目现场）。写入点在 WorkbenchContent（scope.kind === "project" 的 effect）；
 * `/` 的 beforeLoad 读 localStorage 原值（不经过 atom 实例，router 层可直接读）。
 */
export const workbenchLastProjectAtom = atomWithLocalOnlyStorage<string>(
  "workbench.lastProjectKey",
  "",
);
/** localStorage 原始 key（router beforeLoad / 探针读原始值用，与 atom 同源）。 */
export const WORKBENCH_LAST_PROJECT_KEY = "workbench.lastProjectKey";

/**
 * 上次聚焦的会话（v1.5 批 2 恢复现场，spec §3.3）：`/` 跳板直达上次会话（全屏会话现场 =
 * 上次项目 + 上次实例）。写入点在 WorkbenchContent（project scope 聚焦 session 的 effect，
 * `isSessionFocusId` gate）；`/` 的 beforeLoad 读 localStorage 原值。
 *
 * 已知边界（redesign-v2.md §6.14 批 2）：会话被关闭后记忆不失效（关闭动作分散在
 * useInstanceInfoActions 等多处，无全局失效通知面）——深链落 detail 404 面板、行1 ‹ 项目
 * 可返回；优雅回退随批 5 历史规模化（恢复语义）一并摊牌。
 */
export const workbenchLastSessionAtom = atomWithLocalOnlyStorage<{
  k: string;
  id: string;
} | null>("workbench.lastSession", null);
/** localStorage 原始 key（router beforeLoad / 探针读原始值用，与 atom 同源）。 */
export const WORKBENCH_LAST_SESSION_KEY = "workbench.lastSession";

/**
 * 移动端项目文件树 cwd 记忆（按项目 key 分组）。localStorage 持久化，后台被杀/重开/刷新后
 * 文件树停留在上次打开的目录（用户 2026-08-04 反馈：A→B→C→D 放置后台重开回 A）。桌面端
 * 不走此 atom（ProjectLeftPanel 内存 state 保持现状）。key 按项目隔离，天然避免「项目 A 子目录
 * 泄漏到项目 B」（镜像 ProjectLeftPanel / MobileProjectOverview 的 derived-state 重置语义，
 * 这里用独立 key 实现，无需渲染期同步）。切项目不重置，仅当「当前项目无记忆路径」时回根目录。
 */
export const workbenchMobileProjectFilesPathAtom = atomWithLocalOnlyStorage<Record<string, string>>(
  "workbenchMobileProjectFilesPath",
  {},
);

/**
 * 桌面右栏检视面板 files 工具树 cwd 记忆（按项目 key 分组；批 11 反馈①）。此前右栏语境
 * ctx 只带 projectKey，cwd 由 FilesToolTab 层 useState 自持——AddMenu 上传/新建读
 * ctx.currentPath 恒空串，上传恒落项目根（用户真机反馈）。受控化到本 atom 后 AddMenu/
 * toolChip crumb/FilesToolTab 同一来源。localStorage 持久 + 按项目隔离语义与移动端
 * workbenchMobileProjectFilesPathAtom 完全对称（多端同构：同一行为，各自容器）。
 */
export const workbenchDesktopFilesPathAtom = atomWithLocalOnlyStorage<Record<string, string>>(
  "workbenchDesktopFilesPath",
  {},
);

/**
 * 检视面板标签（v1.4 03ob 检视面板，redesign-v2 §6.13 批2；v1.5 批3 加 wiki 阅读标签）：
 * 多标签类浏览器语义——三基础标签（files/git/wiki）不可关，file 预览标签与 wiki 阅读标签
 *（03s：WikiToolPanel 点页面 → 标签内阅读，面板不退出）可 ✕。
 * `id` 是标签身份：file = `file:<relPath>`，wikiread = `wikiread:<slug>`，基础 = kind 本身
 *（同目标已开 = 激活幂等）。
 */
export type PanelTab =
  | { id: "files"; kind: "files" }
  | { id: "git"; kind: "git" }
  | { id: "pages"; kind: "pages" }
  | { id: "wiki"; kind: "wiki" }
  | { id: string; kind: "file"; path: string }
  | { id: string; kind: "wikiread"; slug: string; title?: string };

/** 构造 file 预览标签（path = `projectName/relPath`，splitFilePath 可逆拆回；id = `file:<path>`
 * 单点派生）。批2 预留（file 标签 ✕/渲染已支持），批3 链接直达（onOpenFile → 面板 open+标签）
 * 开始消费。 */
export function panelFileTab(projectName: string, path: string): PanelTab {
  // path 编码 = 「projectName/relPath」（splitFilePath 可逆拆回，与 file tab id 全路径同语义；
  // 勿用 `:` 等其他分隔——消费端（移动/桌面 file 标签 body）按 splitFilePath 拆）。
  const p = `${projectName}/${path}`;
  return { id: `file:${p}`, kind: "file", path: p };
}

/** 构造 wiki 阅读标签（03s，v1.5 批3：WikiToolPanel 点页面/深链 → 标签内阅读）。id =
 * `wikiread:<slug>` 单点派生（同目标已开 = 激活幂等）；title 可选存打开时页名（面板标签条
 * 显示用；缺省由装配层 wiki-index 反查兜底）。 */
export function panelWikiReadTab(slug: string, title?: string): PanelTab {
  return { id: `wikiread:${slug}`, kind: "wikiread", slug, title };
}
export function ensurePanelTabOpen(tabs: PanelTab[], tab: PanelTab): PanelTab[] {
  return tabs.some((t0) => t0.id === tab.id) ? tabs : [...tabs, tab];
}

/** 四基础标签常驻集（03m/03p 原型 ptabs = 文件树/Git/Wiki 三标签全在；真机反馈 2026-09-29
 * 「检视面板缺 wiki」——旧默认单 files 标签需手动 ＋ 开 Git/Wiki，与原型不符）。pages
 * 2026-11-07 用户拍板平级接入为第 4 基础标签（默认根生效后面板需可达；序随
 * WORKBENCH_TAB_PLUGINS 注册表）。 */
export const BASE_PANEL_TABS: PanelTab[] = [
  { id: "files", kind: "files" },
  { id: "git", kind: "git" },
  { id: "pages", kind: "pages" },
  { id: "wiki", kind: "wiki" },
];

/**
 * 读侧 normalize：三基础标签常驻（原型 03m/03p），存量 localStorage（单 files 时代写入）
 * 补齐缺的基础标签——基础按固定序前置、file 预览标签保持相对序后置。幂等：已齐返回原引用。
 */
export function withBasePanelTabs(tabs: PanelTab[]): PanelTab[] {
  const missing = BASE_PANEL_TABS.filter((b) => !tabs.some((t0) => t0.id === b.id));
  if (missing.length === 0) return tabs;
  return [...BASE_PANEL_TABS, ...tabs.filter((t0) => !BASE_PANEL_TABS.some((b) => b.id === t0.id))];
}

/** 面板标签表（per-projectKey 隔离，localStorage 持久化——跨刷新恢复标签集）。 */
export const workbenchPanelTabsAtom = atomWithLocalOnlyStorage<Record<string, PanelTab[]>>(
  "workbenchPanelTabs",
  {},
);

/** 面板激活标签（per-projectKey；值 = PanelTab.id）。 */
export const workbenchPanelActiveAtom = atomWithLocalOnlyStorage<Record<string, string>>(
  "workbenchPanelActive",
  {},
);

/**
 * 面板开合（内存级，不持久化）：跨刷新恢复「标签集/激活项」但不恢复「面板开着」——
 * 重开工作台先看实例主体（03 原型默认态），开面板是一次显式用户动作。
 */
export const workbenchPanelOpenAtom = atom(false);

/**
 * 中栏 file tab 编辑态（v1.5 批 4，内存级瞬态）：值 = 正在编辑的中栏 file tabId（tabIdOf
 * file ref），null = 无编辑。tab body（FileTabPreview → FilePreviewPane 受控 editing；v1.6
 * 起「编辑」= 点正文进入，pencil 已退役）跨组件共享此状态——提升为 atom 避免 WorkspaceTree →
 * GroupShell/panel 四层 props 穿透；编辑态互斥（同屏单编辑，05h4 原型）：进新编辑自动顶替旧值，
 * 关 tab/切换激活由消费方清理。不持久化：刷新回到预览态（未保存草稿由 useFileEditor 内部
 * query 缓存短时兜底，与移动面板同语义）。
 */
export const workbenchFileTabEditingAtom = atom<string | null>(null);

/**
 * D13 Wiki 注入记忆（M4，03s）：项目 → session → 已注入 wiki 页列表。localStorage 持久化——
 * wiki 阅读页「让 Agent 读这篇」注入成功后写入；session 流顶引用卡（可移除）与 wiki 面板
 * refnote 反查此表呈现「已注入」状态。移除引用 = 删该 slug 条目。key 分层与文件 cwd 记忆
 * 同款（按项目/session 隔离，切项目/会话不串）。
 */
export type WorkbenchWikiRef = { slug: string; title: string };

export const workbenchWikiRefsAtom = atomWithLocalOnlyStorage<
  Record<string, Record<string, WorkbenchWikiRef[]>>
>("workbenchWikiRefs", {});

/**
 * Git 面板「查看的分支」——projectKey → branch；缺失 = 跟随实际检出的 HEAD。
 *
 * 这是**视图上下文**而不是 checkout：选择别的分支只改变历史 / 提交列表的取数 ref，
 * 不写工作区、不调任何 git 写命令。刻意不持久化（刷新回到 HEAD，避免记住已删除分支），
 * 也刻意不进 URL（桌面右栏与移动 L3 共享同一上下文，且桌面栈不写 URL）。
 */
export const workbenchGitViewedBranchAtom = atom<Record<string, string>>({});

/**
 * 移动端 `/files` 全局页（全局根目录浏览文件树）cwd 记忆。路径格式 = `${projectName}/${relative}`
 *（与 resolveRootBrowseTarget 解析格式一致），空串 = 根目录。持久化让后台被杀/重开停留在上次
 * 目录；进入项目子目录后切可写 files，记忆随之更新。
 */
export const workbenchMobileGlobalFilesPathAtom = atomWithLocalOnlyStorage<string>(
  "workbenchMobileGlobalFilesPath",
  "",
);

/**
 * 解析旧 scope 段字符串：`global` → 全局作用域；其余 → project 作用域（key = project name）。
 * 新路由树以中栏语义命名（global 作用域 `/projects` / project 作用域 `/projects/$key`，
 * 见 workbench-redesign §7 + activity-bar-redesign 决策 22），
 * scope 由路由段直接决定，无需解析；此函数仅用于旧 `/workbench/$scope` redirect 兼容。
 */
export function parseWorkbenchScope(scope: string): WorkbenchScope {
  return scope === "global" ? { kind: "global" } : { kind: "project", key: scope };
}

/**
 * 生成 workbench URL（去 `/workbench` 前缀，以中栏语义命名 —— workbench-redesign §7）：
 * project 作用域 `/projects/$key`，global 作用域 `/projects`（项目总览语义，决策 22）；
 * 聚焦实例追加 `/session/$id`。key/id 均 encodeURIComponent。同一 URL 桌面/移动响应式渲染
 *（useIsDesktopViewport）。注意 global scope 的 URL path 段与 project scope 同为 `/projects`，
 * 但 TanStack Router 字面量段 `session` 优先于参数 `$key`，`/projects`（无后续段）与
 * `/projects/$key` 不冲突。
 */
export function workbenchPath(scope: WorkbenchScope, focusId?: string) {
  if (scope.kind === "global") {
    return focusId === undefined ? "/projects" : `/projects/session/${encodeURIComponent(focusId)}`;
  }
  const keySeg = encodeURIComponent(scope.key);
  return focusId === undefined
    ? `/projects/${keySeg}`
    : `/projects/${keySeg}/session/${encodeURIComponent(focusId)}`;
}

/**
 * 工作台导航 hook（scope → 类型化路由的单一入口）。scope 动态（project/global）决定
 * URL 前缀（`/projects/$key` vs `/projects`，决策 22 重命名后两者 path 段相同但结构不同），
 * 故 navigate 的 typed `to` + params 需按 scope 分支；集中于此避免每个调用点重复 4 分支
 *（单一数据管道）。`search` 透传 rightTab（新路由均用 validateWorkbenchSearch，search schema 一致）。
 */
export function useWorkbenchNavigate() {
  const navigate = useNavigate();
  // 会话现场内的导航 = 同一视图换内容，**替换**当前历史条目而不是 push（2026-12-05 用户
  // 反馈：多次切换会话后，左上角返回要逐条回退经过每个切过的会话才回到项目页——每次切换
  // 都 push 让历史栈按切换次数增长）。首入会话（来源不是会话现场，例如项目页 / 全局列表）
  // 仍 push，back 一次回来源页；会话内的工具/模式切换同属同视图，同样不堆栈。
  const onSessionRoute = useRouterState({
    select: (state) => state.location.pathname.includes("/session/"),
  });
  // useCallback：返回值被下游 useCallback/useEffect deps 依赖（followTabRef 等，§6.86），
  // 内联箭头每次 render 换身份会让 effect/快捷键失败重绑。
  return useCallback(
    (
      scope: WorkbenchScope,
      focusId?: string,
      search?: {
        rightTab?: WorkbenchInspectionTab;
        tab?: WorkbenchMiddleTab;
        leftMode?: "auto" | "files" | "plugins" | "settings";
      },
    ) => {
      const replace = onSessionRoute;
      if (scope.kind === "global") {
        return navigate(
          focusId === undefined
            ? { to: "/projects", search, replace }
            : { to: "/projects/session/$id", params: { id: focusId }, search, replace },
        );
      }
      return navigate(
        focusId === undefined
          ? { to: "/projects/$key", params: { key: scope.key }, search, replace }
          : {
              to: "/projects/$key/session/$id",
              params: { key: scope.key, id: focusId },
              search,
              replace,
            },
      );
    },
    [navigate, onSessionRoute],
  );
}

/**
 * 返回类导航原语（第十一轮复验：push 形态页的 back 用 push 实现，栈留死记录——浏览器返回
 * 手势把刚离开的页面又弹回来）。pop 优先：来源是站内 push（history 有来路）时 `history.back()`
 * 栈不留死记录，浏览器返回与 UI back 行为一致；深链直达无来路时调 `fallback` push 兜底
 * （退到 backLabel 声称的层级）。
 *
 * 判定语义（M13d C-P2-8 核实）：`__TSR_index` 是 TanStack Router 写入 history.state 的全局
 * 栈索引，`> 0` 证的是「栈中有本 SPA 会话 push 的前条」——back() 落点 = 真实来源页（pop
 * 优先的设计意图），不保证是 fallback 声称的层级。出站安全性：SPA push 链索引连续，只有
 * index=0（本站首条）才可能穿出站，而它走 fallback；跨文档导航（reload/地址栏/外链）新
 * 文档首条 state=null → 0 走 fallback；reload/会话恢复保留 state，back() 跨文档回 SPA 前条
 * （行为正确、整页重载）；裸 pushState（无 TSR state）缺 index → ?? 0 同样落安全侧。
 */
export function useWorkbenchBack() {
  const router = useRouter();
  return (fallback: () => void) => {
    if ((window.history.state?.__TSR_index ?? 0) > 0) {
      router.history.back();
      return;
    }
    fallback();
  };
}

/**
 * workbench 路由的 search 校验器（白名单 rightTab）。返回类型 `{ rightTab? }`
 * 把 rightTab 声明为**可选** search param —— 值在白名单内才写入 key，否则返回 {}
 *（URL 无 rightTab，回退 workbenchRightTabAtom 记忆）。可选性由返回类型的 `?`
 * 表达（TanStack Router 据 validateSearch 返回类型推断 search schema）。
 */
export function validateWorkbenchSearch(search: Record<string, unknown>): {
  rightTab?: WorkbenchInspectionTab;
  tab?: WorkbenchMiddleTab;
  gitScope?: GitDiffScope;
  gitCompare?: string;
  branch?: string;
  leftMode?: "auto" | "files" | "plugins" | "settings";
  /** M5-b 审批中心：/projects?approvals=1 → 项目 Tab 挂载即开审批 sheet（tray 标题入口②）。 */
  approvals?: boolean;
  /** M6-c 市场页双段（17/18 同页 tabseg）：/plugins/market?marketTab=mcp|skill；缺省 skill。 */
  marketTab?: "mcp" | "skill";
  /**
   * 项目作用域技能详情（/plugins/skill/$?pluginProject=<项目名>）：项目段技能卡点入走插件域
   * 深度页（与 global 同一页），该维度承载「在哪个项目的 scope 下预览」；省略 = 全局技能。
   */
  pluginProject?: string;
  /**
   * 市场未装技能详情（/plugins/skill/$?marketSource=<owner/repo>&marketSkillId=<id>）：市场卡 /
   * 搜索融合行的「未安装」条目点入 = 远端只读预览（GitHub raw）。与已装态互斥——有已装条目时
   * 走已装详情，这两个维度只在市场态消费。
   */
  marketSource?: string;
  marketSkillId?: string;
  /**
   * 市场未装 MCP 详情（/plugins/mcp/$?marketRegistryName=<reverse-domain 全名>）：市场卡 /
   * 搜索结果的「未安装」条目点入 = registry 只读详情；省略 = 已装 MCP 详情。
   */
  marketRegistryName?: string;
  /** 主区视图形态：`view=preview` = 全局文件推入预览（省略 = 工作台，见 isFilePushPreview）。 */
  view?: "preview";
} {
  const result: {
    rightTab?: WorkbenchInspectionTab;
    tab?: WorkbenchMiddleTab;
    gitScope?: GitDiffScope;
    gitCompare?: string;
    branch?: string;
    leftMode?: "auto" | "files" | "plugins" | "settings";
    approvals?: boolean;
    marketTab?: "mcp" | "skill";
    pluginProject?: string;
    marketSource?: string;
    marketSkillId?: string;
    marketRegistryName?: string;
    view?: "preview";
  } = {};
  if (search.approvals === "1" || search.approvals === true) {
    result.approvals = true;
  }
  if (search.marketTab === "mcp" || search.marketTab === "skill") {
    result.marketTab = search.marketTab;
  }
  if (typeof search.pluginProject === "string" && search.pluginProject.length > 0) {
    result.pluginProject = search.pluginProject;
  }
  if (typeof search.marketSource === "string" && search.marketSource.length > 0) {
    result.marketSource = search.marketSource;
  }
  if (typeof search.marketSkillId === "string" && search.marketSkillId.length > 0) {
    result.marketSkillId = search.marketSkillId;
  }
  if (typeof search.marketRegistryName === "string" && search.marketRegistryName.length > 0) {
    result.marketRegistryName = search.marketRegistryName;
  }
  if (
    search.rightTab === "files" ||
    search.rightTab === "git" ||
    search.rightTab === "pages" ||
    search.rightTab === "wiki" ||
    search.rightTab === "history"
  ) {
    result.rightTab = search.rightTab;
  }
  if (
    search.tab === "overview" ||
    search.tab === "history" ||
    search.tab === "files" ||
    search.tab === "git" ||
    search.tab === "pages" ||
    search.tab === "wiki" ||
    search.tab === "plugins"
  ) {
    result.tab = search.tab;
  }
  if (search.gitScope === "staged" || search.gitScope === "worktree") {
    result.gitScope = search.gitScope;
  }
  // R5 compare 模式：gitCompare 编码 `${base}~${compare}`（合法 ref 不含 `~`），与 gitScope 互斥。
  if (typeof search.gitCompare === "string" && search.gitCompare.length > 0) {
    result.gitCompare = search.gitCompare;
  }
  // 03t 提交历史页分支维度（分支页 → 历史页带 branch；省略 = 当前分支）。
  if (typeof search.branch === "string" && search.branch.length > 0) {
    result.branch = search.branch;
  }
  if (
    search.leftMode === "auto" ||
    search.leftMode === "files" ||
    search.leftMode === "plugins" ||
    search.leftMode === "settings"
  ) {
    result.leftMode = search.leftMode;
  }
  // 主区视图形态（10m2 推入态显式标记，见 isFilePushPreview）：省略 = 工作台（默认语义）。
  if (search.view === "preview") {
    result.view = "preview";
  }
  return result;
}

/** workbench 路由 URL search（validateWorkbenchSearch 返回类型，全可选字段）：rightTab/tab/gitScope/gitCompare/leftMode。 */
export type WorkbenchSearch = ReturnType<typeof validateWorkbenchSearch>;

/**
 * 粘性 search 合并（navigate 调用点统一入口）。TanStack navigate **整体替换** search 对象
 *（非 merge），workbench 各正交维度（rightTab/tab/leftMode）必须每次显式带全，漏带即
 * 从 URL 丢状态。历史上各调用点手写 `{ rightTab, tab, ...(leftMode !== "auto" && { leftMode }) }`
 * 展开——新增 search 维度要改 N 个调用点，新 tab 类型的 focus 导航再手抄一遍，
 * 漏抄一处该维度就丢。收敛于此：新增维度或新增 tab 类型的 focus 导航只改/只调这一处。
 *
 * 默认值省略约定与 URL 即真相一致：leftMode=auto 不写键（URL 省略 = 默认）；
 * rightTab/tab 值为 undefined 时不写键（回退各自记忆 atom）。路由特定维度（gitScope/gitCompare）
 * 不在此——由调用点在展开本函数结果后追加。
 */
export function stickyWorkbenchSearch(input: {
  rightTab?: WorkbenchInspectionTab;
  tab?: WorkbenchMiddleTab;
  leftMode?: "auto" | "files" | "plugins" | "settings";
  view?: "preview";
}): WorkbenchSearch {
  return {
    ...(input.rightTab !== undefined ? { rightTab: input.rightTab } : {}),
    ...(input.tab !== undefined ? { tab: input.tab } : {}),
    ...(input.leftMode !== undefined && input.leftMode !== "auto"
      ? { leftMode: input.leftMode }
      : {}),
    ...(input.view !== undefined ? { view: input.view } : {}),
  };
}

/**
 * workbench 路由上下文（Phase 1 路由重构，设计 workbench-stable-refactor.md）。7 个 workbench
 * 路由塌缩为共享 pathless layout route 下的子路由——layout 组件（WorkbenchLayoutShell）常驻
 * 不卸载，进出项目只 swap 子路由匹配；scope/focusId 由 layout **从 URL 派生**（单一数据管道，
 * source of truth = URL），不再经各 *Shell 组件透传 props。本 hook 是该派生管道。
 *
 * 实现用 `useMatches()` 读全量活跃 match 链（router.stores.matches，与渲染无关、随 URL 同步），
 * 取末位（leaf 子路由 match）。leaf 的 `fullPath` 唯一标识哪种路由（global/project × scope/focus/file/git），
 * `params`（key/id/_splat）+ `search`（validateWorkbenchSearch 产物，含 rightTab/view/tab/gitScope）
 * 经纯函数 `deriveWorkbenchRouteContext` 派生 `{ scope, focusId, ... }`。
 *
 * 引用稳定性：`useMatches({ select })` + 默认 structuralSharing（深等重用前一引用）——URL 不变时
 * 返回同一 ctx 对象，避免 InstanceArea 因 ctx 引用变化无谓重渲染（重渲染 ≠ 重建，但稳定引用更省）。
 * URL 变（进出项目）时 ctx 新引用触发 WorkbenchContent 重渲染读新 scope，InstanceArea reconcile
 * 复用实例（同 key 同类型），WebSocket/relay 长连不重连——这是 Phase 1 的核心目标。
 */
/**
 * 插件 Tab 深度页视图（单源导出，reviewer P3：此前 WorkbenchRoute / mobile-workbench 各写一份
 * 联合类型副本，新增深度页要三处同步——漂移温床）。语义见 WorkbenchRouteContext.pluginView。
 */
export type PluginView = "home" | "market" | "sources" | "skill" | "mcp" | "updates";

export type WorkbenchRouteContext = {
  scope: WorkbenchScope;
  focusId: string | undefined;
  /**
   * 左栏模式（设计 workbench-stable-refactor Phase 2，leftMode 粘性化修订）：global scope 下
   * `leftMode="files"` → 左栏 GlobalFilesOverview（全局文件树，Phase 4 抽出），`"auto"` →
   * ProjectLeftPanel(global overview)。project scope 无视 leftMode 恒走 ProjectLeftPanel。
   * leftMode 是 URL search 维度（非路由段派生），由 navigate 粘性透传：活动栏入口 `/files` 强制
   * "files"、`/projects` 强制 "auto"；中栏 tab focus URL 继承透传值——leftMode 仍只由活动栏
   * 控制（§6.86 起 tab 激活/关闭跟随该 tab 项目 scope，改的是 scope 不是 leftMode）。
   */
  leftMode?: "auto" | "files" | "plugins" | "settings";
  /**
   * 插件 Tab 深度页视图（v2 M6，§3.5）：home = 09 插件 Tab 主页；market = 18 技能市场；
   * sources = 15 市场源管理；skill / mcp = 12/13 详情深度页（第八轮迁移：/plugins/skill/$、
   * /plugins/mcp/$ 从 focusId 开 tab 改 pluginView，不进保活 tab 体系）；updates = 可用更新
   * 清单（2026-11-12：组头「n 个更新 ›」从「重检测」改为进清单页逐项/批量更新）。非 home 值由对应
   * URL 派生，MobileWorkbench / 桌面 mainPage 按此分流渲染。深度页配套 `pluginName`。
   */
  pluginView?: PluginView;
  /**
   * 插件深度页条目名（第八轮）：pluginView="skill"/"mcp" 时为 skill/server 名（原 URL _splat），
   * 渲染层据此取详情数据；market/sources/home 为 undefined。
   */
  pluginName?: string;
  /**
   * 项目作用域技能详情（/plugins/skill/$?pluginProject=<项目名>）：非空 = 该项目的技能
   * （preview/停用/卸载均走项目 API），省略 = 全局技能。仅 pluginView="skill" 消费。
   */
  pluginProject?: string;
  /**
   * 市场未装技能详情维度（/plugins/skill/$?marketSource&marketSkillId）：非空 = 市场态只读
   * 预览（远端 SKILL.md），无已装条目可更新/停用/卸载。仅 pluginView="skill" 消费。
   */
  marketSource?: string;
  marketSkillId?: string;
  /**
   * 市场未装 MCP 详情维度（/plugins/mcp/$?marketRegistryName=<全名>）：非空 = registry 市场态，
   * 省略 = 已装 MCP 详情。仅 pluginView="mcp" 消费。
   */
  marketRegistryName?: string;
  rightTab?: WorkbenchInspectionTab;
  tab?: WorkbenchMiddleTab;
  gitScope?: GitDiffScope;
  gitCompare?: string;
  /**
   * 主区视图形态（10m2 推入态显式标记，见 isFilePushPreview）：`"preview"` = 全局文件推入预览
   * （主区整页接管 + mback 返回），省略 = 工作台（默认语义）。该维度存在的唯一理由 = **同形 URL
   * 消歧**：推入态与「中栏 file tab 激活」同为 `/files/file/$?leftMode=files`，URL 层无从区分，
   * 故由推入入口显式声明、其余路径默认工作台（推入入口 = pushToFilePreview 单点写）。
   */
  view?: "preview";
};

/**
 * 从 leaf route match 派生 workbench 路由上下文（纯函数，可独立测试）。leaf 的 fullPath 唯一
 * 标识路由类型，params/search 经 switch 派生 scope + focusId。focusId 编码与 tabIdOf 一致：
 * session=`${id}` / file=`file_${path}`（path=全路径含项目名前缀）/ git=`git_${scope}/${path}`
 *（focus effect 据此开/激活 tab）。
 *
 * 注意：本函数覆盖全部 workbench 路由（含 `/files` 全局文件总览 + `/files/file/$` 全局文件 tab
 * focus，review 收口后 /files 进 layout）。
 */
export function deriveWorkbenchRouteContext(leaf: AnyRouteMatch): WorkbenchRouteContext {
  const p = leaf.params as Record<string, string | undefined>;
  // 与 validateWorkbenchSearch 白名单对齐（review P2：漏项会让透传字段在 TS 层静默丢失，
  // spread 后对象形状与 validator 产物不一致）。
  const s = leaf.search as {
    rightTab?: WorkbenchInspectionTab;
    tab?: WorkbenchMiddleTab;
    gitScope?: GitDiffScope;
    gitCompare?: string;
    branch?: string;
    approvals?: boolean;
    marketTab?: "mcp" | "skill";
    pluginProject?: string;
    marketSource?: string;
    marketSkillId?: string;
    marketRegistryName?: string;
    leftMode?: "auto" | "files" | "plugins" | "settings";
    view?: "preview";
  };
  switch (leaf.fullPath) {
    case "/":
    case "/projects":
      // 活动栏 [项目] 入口：leftMode 强制 "auto"（放 ...s 后覆盖任何透传的 files 残留），
      // 确保点活动栏 [项目] 后左栏恒为项目列表，不被中栏 tab 透传的 leftMode=files 污染。
      // settings 例外（v2 M9 批次 d 07m）：URL 显式 ?leftMode=settings 时保留——footnav 设置
      // 深链 /projects?leftMode=settings 渲染设置 mainPage；[项目] 按钮不带 search 自然 auto。
      return {
        scope: { kind: "global" },
        focusId: undefined,
        ...s,
        leftMode: s.leftMode === "settings" ? "settings" : "auto",
      };
    case "/files":
      // 全局文件总览（review 收口）：scope=global + leftMode 强制 "files"（放 ...s 后，左栏
      // GlobalFilesOverview）。无 focusId（文件树整页，点文件 → /files/file/$ 开 file tab focus）。
      return { scope: { kind: "global" }, focusId: undefined, ...s, leftMode: "files" };
    case "/plugins":
      // 全局插件市场（对标 /files，一级页面）：scope=global + leftMode 强制 "plugins"（左栏
      // PluginsPanel / 移动 MobilePluginsOverview）。无 focusId（插件管理整页，skill 装/卸 + MCP
      // 增删在左栏内完成）。
      return { scope: { kind: "global" }, focusId: undefined, ...s, leftMode: "plugins" };
    case "/plugins/market":
      // 18 技能市场（M6 深度页）：scope=global + leftMode 强制 "plugins" + pluginView="market"
      //（移动渲染市场页；桌面 M9 前忽略 pluginView）。无 focusId——市场页不进保活 tab 体系。
      return {
        scope: { kind: "global" },
        focusId: undefined,
        ...s,
        leftMode: "plugins",
        pluginView: "market",
      };
    case "/plugins/sources":
      // 15 市场源管理（M6 深度页）：同 /plugins/market，pluginView="sources"。
      return {
        scope: { kind: "global" },
        focusId: undefined,
        ...s,
        leftMode: "plugins",
        pluginView: "sources",
      };
    case "/plugins/updates":
      // 可用更新清单（2026-11-12：组头「n 个更新 ›」点击改进清单页，逐项/批量更新——
      // 原点击行为是再检测一遍，不符合提示语义，用户实报）。同 /plugins/market 范式，
      // 无 focusId 不进保活 tab 体系。
      return {
        scope: { kind: "global" },
        focusId: undefined,
        ...s,
        leftMode: "plugins",
        pluginView: "updates",
      };
    case "/plugins/skill/$": {
      // skill 详情深度页（第八轮迁移，对齐 market/sources pluginView 范式）：_splat = skill
      // name → pluginName。**无 focusId**（不进保活 tab 体系——旧版 focusId=skill_ 会往工作台
      // layout 持久化塞 tab，多端都不成立，§6.12h）；leftMode 强制 "plugins"（深度页属插件域，
      // deep link 无 leftMode 也渲染插件详情）。**项目段技能卡也走本页**（?pluginProject=<项目名>，
      // 2026-10-24 修复：此前项目技能分流 /projects/$key/skill/$ 开 tab，tab 无 scope 维度 →
      // preview 查全局 → 项目技能打不开/读错数据，返回也落在项目工作台）。
      const skillName = p._splat ? decodeURIComponent(p._splat) : "";
      return {
        scope: { kind: "global" },
        focusId: undefined,
        ...s,
        pluginView: "skill",
        pluginName: skillName || undefined,
        // 空串归一（validateWorkbenchSearch 已剔空串，此处兜底裸 search 调用）。
        pluginProject: s.pluginProject || undefined,
        leftMode: "plugins",
      };
    }
    case "/plugins/mcp/$": {
      // 全局 MCP 详情深度页（v2 M6 13；第八轮迁移同上）：_splat = server name → pluginName。
      // **无 focusId**（workbench-model 原 focusId=pluginmcp_ 的「不进桌面 tab 体系」意图在 M9
      // 批次 d 被开 tab 落歪，本次纠偏，pluginmcp tab kind 全链退役）。
      const serverName = p._splat ? decodeURIComponent(p._splat) : "";
      return {
        scope: { kind: "global" },
        focusId: undefined,
        pluginView: "mcp",
        pluginName: serverName || undefined,
        ...s,
        leftMode: "plugins",
      };
    }
    case "/projects/session/$id": {
      // leftMode 不在此兜底：undefined = auto 语义由消费方解构默认承担（WorkbenchRoute /
      // WorkbenchSide 均 leftMode = "auto"）——派生层显式化 "auto" 会被 raw search 直传方
      // （AllSessionsGroupedList.focusRow）写回 URL ?leftMode=auto，违背「URL 省略 = 默认」
      //（§6.12k code review #4）。
      return {
        scope: { kind: "global" },
        focusId: p.id,
        ...s,
      };
    }
    case "/projects/$key":
      return { scope: { kind: "project", key: p.key ?? "" }, focusId: undefined, ...s };
    case "/projects/$key/session/$id":
      return { scope: { kind: "project", key: p.key ?? "" }, focusId: p.id, ...s };
    case "/projects/$key/file/$": {
      // 项目文件 focus：_splat = 项目相对路径，拼项目名前缀成全路径 focusId（与 tabIdOf 的
      // `file_${fullPath}` 一致）。全路径 = `${key}/${_splat}`，全局/项目点同一文件 → 同一 tabId 去重。
      const rel = p._splat ? decodeURIComponent(p._splat) : "";
      const fullPath = p.key ? `${p.key}/${rel}` : rel;
      return {
        scope: { kind: "project", key: p.key ?? "" },
        focusId: rel ? `file_${fullPath}` : undefined,
        ...s,
      };
    }
    case "/files/file/$": {
      // 全局文件 focus（Phase 3，leftMode 粘性化修订）：_splat = 全路径（含项目名前缀如
      // "demo/src/index.ts"）。scope=global；leftMode **不强制**，继承 ...s 透传值——/files 进
      // 来=files 保文件树、/projects 进来=auto 保项目列表。本 URL 现在只承载推入预览（view=preview）
      // 与裸深链（§6.86 起 tab 激活/关闭跟随项目 scope，走 /projects/$key/file/$）。
      // 同 URL 承载两态（中栏 file tab / 推入预览），`view=preview` 显式标记后者（见 isFilePushPreview）。
      const fullPath = p._splat ? decodeURIComponent(p._splat) : "";
      return {
        scope: { kind: "global" },
        focusId: fullPath ? `file_${fullPath}` : undefined,
        ...s,
      };
    }
    case "/projects/$key/git/$": {
      const path = p._splat ? decodeURIComponent(p._splat) : "";
      // compare 模式（gitCompare=`${base}~${compare}`）→ `gitcmp_` focusId；否则 scope 模式 `git_`。
      if (s.gitCompare) {
        return {
          scope: { kind: "project", key: p.key ?? "" },
          focusId: path ? `gitcmp_${s.gitCompare}/${path}` : undefined,
          ...s,
        };
      }
      const gitScope = s.gitScope ?? "worktree";
      return {
        scope: { kind: "project", key: p.key ?? "" },
        focusId: path ? `git_${gitScope}/${path}` : undefined,
        ...s,
      };
    }
    case "/projects/$key/skill/$": {
      // 项目内 skill 详情 tab focus（2026-08-16 移动工作台重设计，对标 /projects/$key/file/$）：
      // _splat = skill name，focusId=`skill_${projectName}/${name}`（与 tabIdOf 一致，项目段编码在
      // tabId 内——项目/全局可能同名，tab 必须自包含 scope；focus effect 据此带 projectName 开 tab）。
      const skillName = p._splat ? decodeURIComponent(p._splat) : "";
      const key = p.key ?? "";
      return {
        scope: { kind: "project", key },
        focusId: skillName && key ? `skill_${key}/${skillName}` : undefined,
        ...s,
      };
    }
    case "/projects/$key/git/history":
      // 03t 提交历史页（M4 L3）：不写 layout 的显式子路由。focusId 字面量 `githistory`，
      // branch search 可选（分支页跳转携带）；WorkbenchRoute focus effect 对这些 L3 focusId
      // 提前 return（不开 tab、不写 layout）。
      return { scope: { kind: "project", key: p.key ?? "" }, focusId: "githistory", ...s };
    case "/projects/$key/git/branches":
      // 03v 分支页（M4 L3）：同上，focusId 字面量 `gitbranches`。
      return { scope: { kind: "project", key: p.key ?? "" }, focusId: "gitbranches", ...s };
    case "/projects/$key/git/commit/$": {
      // 03u 提交详情页（M4 L3）：_splat = commit hash，focusId=`gitcommit_${hash}`。
      const hash = p._splat ? decodeURIComponent(p._splat) : "";
      return {
        scope: { kind: "project", key: p.key ?? "" },
        focusId: hash ? `gitcommit_${hash}` : undefined,
        ...s,
      };
    }
    case "/projects/$key/wiki/$": {
      // 03s wiki 阅读页（M4 L3）：_splat = 页面 slug，focusId=`wiki_${slug}`。
      const slug = p._splat ? decodeURIComponent(p._splat) : "";
      return {
        scope: { kind: "project", key: p.key ?? "" },
        focusId: slug ? `wiki_${slug}` : undefined,
        ...s,
      };
    }
    default:
      // 非 workbench 路由（理论上 layout 不应被非 workbench 子路由命中）；回退 global 空态。
      return { scope: { kind: "global" }, focusId: undefined, ...s };
  }
}

/** M4 L3 focusId 反解（03u/03s）：`gitcommit_${hash}` / `wiki_${slug}` 取参数段，非本族前缀返回 undefined。 */
export function parseGitCommitFocusId(focusId: string): string | undefined {
  return focusId.startsWith("gitcommit_") ? focusId.slice("gitcommit_".length) : undefined;
}

export function parseWikiFocusId(focusId: string): string | undefined {
  return focusId.startsWith("wiki_") ? focusId.slice("wiki_".length) : undefined;
}

/**
 * URL focusId 是否为 session 聚焦（v1.5 批 2 恢复现场写入判定）：session 之外的 tab 族
 * 均带前缀互斥（file_/git_/gitcmp_/skill_），M4 L3 为字面量或 gitcommit_/wiki_ 前缀；
 * session tab 的 tabId === sessionId（无前缀，V3 多态基石）。与 WorkbenchRoute focus effect
 * 的分流判定同源——排除法集中一处，新增带前缀 tab 族时同步补这里。
 */
export function isSessionFocusId(focusId: string): boolean {
  // 注意（review P3 记档）：旧格式 skill tabId（`skill_${name}` 无项目段）parseSkillTabId 返 null
  // → 会被归为 session focus；该面当前不可达——focusId 只从 /projects/$key/skill/$ 派生（恒新格式），
  // 布局恢复经 normalizeRef 先丢旧 ref。若未来新增旧格式 focusId 来源，这里需同步。
  return (
    focusId !== "githistory" &&
    focusId !== "gitbranches" &&
    !focusId.startsWith("gitcommit_") &&
    !focusId.startsWith("wiki_") &&
    parseFileTabId(focusId) === null &&
    parseSkillTabId(focusId) === null &&
    parseGitTabId(focusId) === null
  );
}

/**
 * 全局文件**推入态**判定（10m2，v1.5 批 4 mac-files-global-preview）：files mainPage 列表点文件
 * = 主区推入预览（`FilesPushPreview`，不写中栏 layout——「大面积 UI 切换仅在点『在工作台打开』
 * 时发生」，原型②）。判据 = `leftMode=files` + global scope + `file_` focusId + `view=preview`。
 *
 * 末项（`view=preview`）不可省：**推入态与「中栏 file tab 激活」的 URL 完全同形**
 *（`/files/file/$?leftMode=files`）——leftMode 粘性透传是设计使然（leftMode 只由活动栏控制），
 * 纯 URL 形状无从区分。曾按「layout 活动 tab 是否即该文件」当区分信号，实测不成立（文件 tab
 * 恰为活动 tab 时，列表点行也命中该判据 → 推入态被误判掉）；故改为**推入入口显式声明**：
 * `pushToFilePreview` 单点写 `view=preview`，其余一切路径（中栏 tab 激活 / 列表以外的导航）
 * 不带即默认工作台。漏此标记 → 「点走再点回 file 标签」被推入预览抢占（tabstrip 与全部 tab
 * 消失、整页突变；真机反馈）。
 *
 * focus effect gate 与 WorkbenchRoute 的 mainPageActive 共用本判定（两处语义同源，不得单点改）。
 */
export function isFilePushPreview(
  ctx: Pick<WorkbenchRouteContext, "scope" | "leftMode" | "focusId" | "view">,
): boolean {
  return (
    ctx.leftMode === "files" &&
    ctx.scope.kind === "global" &&
    ctx.focusId !== undefined &&
    ctx.focusId.startsWith("file_") &&
    ctx.view === "preview"
  );
}

/**
 * 读当前 workbench 路由上下文（layout 组件用）。取活跃 match 链末位（leaf 子路由）派生。
 * `structuralSharing: true` + `select` → 深等重用前一引用，URL 不变时返回同一 ctx 对象，
 * 避免 layout 重渲染时 InstanceArea 因 ctx 引用变化无谓重渲染。
 */
export function useWorkbenchRouteContext(): WorkbenchRouteContext {
  return useMatches({
    structuralSharing: true,
    select: (matches) => {
      // match 链 = [rootRoute, workbenchLayout, leaf]；末位 = leaf 子路由。
      const leaf = matches[matches.length - 1];
      if (!leaf)
        return { scope: { kind: "global" }, focusId: undefined } satisfies WorkbenchRouteContext;
      return deriveWorkbenchRouteContext(leaf);
    },
  });
}

/**
 * 桌面视口检测（lg = 1024px，与 WorkbenchShell 三栏/单列断点一致）。
 * 移动端（<lg）走 MobileWorkbench 线性退化；桌面走三栏。供 `IndexRoute` 在 `/` 入口
 * 按视口分流（桌面 global 工作台 / 移动项目列表），以及 `WorkbenchContent` 选三栏/线性。
 *
 * 客户端首 render 即真实 viewport（CSR 无 hydrate mismatch，移动端不会先闪工作台再切列表）；
 * `?? true` 仅为 jsdom 等无 matchMedia 环境的 fallback。
 */
export function useIsDesktopViewport() {
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia?.("(min-width: 1024px)").matches ?? true,
  );
  useEffect(() => {
    const media = window.matchMedia?.("(min-width: 1024px)");
    if (!media) return;
    const handler = () => setIsDesktop(media.matches);
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, []);
  return isDesktop;
}

/**
 * 视口 ≥ minPx 检测（useIsDesktopViewport 的参数化泛化，§6.12j 批次 5 侧栏分档消费）。
 * 同款 CSR 无 hydrate mismatch + `?? true` jsdom fallback 口径。
 */
export function useMinViewport(minPx: number) {
  const query = `(min-width: ${minPx}px)`;
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? true);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const handler = () => setMatches(media.matches);
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, [query]);
  return matches;
}

/**
 * 从 sessionId 前缀推断 session 类型。
 *
 * workbench 用统一 focusId（`/projects/$key/session/$id` / `/projects/session/$id`），
 * 不像旧路由用路径段（`/agent-sessions/` vs `/terminal-sessions/`）显式区分 type，
 * 因此需从 id 反推。id 由 api/src/session-registry.ts `defaultCreateId` 生成：
 * `agent_${uuid}` / `terminal_${uuid}` —— 前缀是稳定类型标识，无歧义，比并行查
 * agent/terminal 两个接口（其一必然 404）干净。
 */
export function inferSessionTypeFromId(sessionId: string): SessionType | undefined {
  if (sessionId.startsWith("agent_")) return "agent";
  if (sessionId.startsWith("terminal_")) return "terminal";
  return undefined;
}

// ── 中栏 split 布局（Stage 4，设计文档 §4）───────────────────────────────────
// 实例 = 面板 1:1：活跃实例常驻中栏为一个面板，关闭面板 = 结束实例成历史 session。
// URL 只编码 focusId（聚焦面板，输入作用于它）；面板布局进 localStorage（§2），
// 按作用域隔离（project 按项目名分键，global 单份）。

/** session 面板引用：一个活跃实例（项目 + session id）。V3 多态 tab 的 session 分支。 */
export type SessionPanelRef = {
  kind: "session";
  projectName: string;
  sessionId: string;
};

/**
 * 文件预览面板引用（设计 workbench-stable-refactor Phase 3）。path = **全路径**（含项目名前缀，
 * 如 `"demo/src/index.ts"`）——全局/项目点同一文件复用同一 tab（tabIdOf = `file_${path}` 去重）。
 * 不带 projectName 字段：FileTabPreview 内部用 `resolveRootBrowseTarget(path)` 解析项目名 +
 * 项目相对路径走现有 project preview API（无需新 endpoint）。
 */
export type FilePanelRef = {
  kind: "file";
  path: string;
};

/** git diff 面板引用。scope 模式 = worktree/staged 单文件 diff（变更列表点选）；compare 模式 = `base..compare`
 * 分支间单文件 diff（R5，分支视图双选点选）。两 mode 共享 GitFileDiffPanel 渲染（DiffContent 不变，仅 query
 * 数据源不同）；tabId 前缀互斥（`git_` / `gitcmp_`）。 */
export type GitPanelRef = {
  kind: "git";
  projectName: string;
  path: string;
} & ({ mode: "scope"; scope: GitDiffScope } | { mode: "compare"; base: string; compare: string });

/**
 * skill 详情面板引用（对标 FilePanelRef）。name = skill 名（如 `"tdd"`）——Manage tab 点已装
 * skill 行开/激活中栏 skill tab，只读预览本地 SKILL.md。不带 agent 字段：当前 PluginsPanel 固定
 * 单 agent，渲染层用 `DEFAULT_SKILL_AGENT`（"claude-code"）；未来支持 codex 同名 skill 再扩展（YAGNI）。
 * projectName 必填（2026-10-24 修复）：项目与全局可能有同名技能，preview 数据源也不同
 *（项目目录 vs 全局目录），tab 必须自包含 scope 维度；tabId 编码项目（`skill_${projectName}/${name}`）。
 */
export type SkillPanelRef = {
  kind: "skill";
  projectName: string;
  name: string;
};

/**
 * wiki 阅读面板引用（v1.5 批 4，spec §4.6，对标 SkillPanelRef）。projectName + slug 定位一篇
 * wiki 页——wiki 工具 tab 点页面行开/激活中栏 wikiread tab，渲染 L3WikiReader（同移动面板
 * 标签单源）。tabId = `wikiread_${projectName}/${slug}`（前缀互斥）。内容每次渲染从 wiki API
 * 拉取（无内存瞬态），刷新持久化恢复安全——normalizeRef 识别保留（区别于 render）。
 */
export type WikireadPanelRef = {
  kind: "wikiread";
  projectName: string;
  slug: string;
};

/**
 * HTML 渲染面板引用（聊天流富媒体，2026-09-10）。id = tabId 本身（`render_${uuid}`）。
 * 瞬态内容：html 存内存 atom（workbenchRenderContentAtom），不持久化——normalizeRef 不识别
 * render（刷新丢弃，focus 回原 session 自洽），stale prune 同款跳过。无 URL focus 路由。
 */
export type RenderPanelRef = {
  kind: "render";
  id: string;
};

/**
 * V3 面板引用（判别联合，设计 §6 决策 18）。session/file/git/skill/wikiread tab 同处 group+tab。
 * session tab 的 tabId === sessionId（值不变 → localStorage 零迁移、session 路径零回归）；
 * file tab 的 tabId = `file_${path}`、git scope tab = `git_${scope}/${path}`、git compare tab =
 * `gitcmp_${base}~${compare}/${path}`（R5）、skill tab = `skill_${projectName}/${name}`、wikiread tab =
 * `wikiread_${projectName}/${slug}`（前缀互斥）。
 */
export type WorkbenchPanelRef =
  | SessionPanelRef
  | FilePanelRef
  | GitPanelRef
  | SkillPanelRef
  | WikireadPanelRef
  | RenderPanelRef;

/** V1/V2 历史布局的面板引用（迁移源，无 kind —— 仅 session，= 旧 WorkbenchPanelRef）。 */
export type LegacyPanelRef = {
  projectName: string;
  sessionId: string;
};

/**
 * 派生 tab id（= activeTabId / React key / sizes key 概念）：session tab = sessionId，
 * file tab = `file_${path}`（path=全路径含项目名前缀），git scope tab = `git_${scope}/${path}`，
 * git compare tab = `gitcmp_${base}~${compare}/${path}`（`~` 分隔 base/compare——合法 ref 不含 `~`）。
 * session tab 的 tabId === sessionId（值不变）是 V3 多态零回归的基石；file_/git_/gitcmp_/skill_/
 * wikiread_ 前缀互斥。file 全路径让全局/项目点同一文件复用同一 tab（去重）。
 */
export function tabIdOf(ref: WorkbenchPanelRef): string {
  if (ref.kind === "session") return ref.sessionId;
  if (ref.kind === "render") return ref.id;
  if (ref.kind === "file") return `file_${ref.path}`;
  if (ref.kind === "skill") return `skill_${ref.projectName}/${ref.name}`;
  if (ref.kind === "wikiread") return `wikiread_${ref.projectName}/${ref.slug}`;
  return ref.mode === "compare"
    ? `gitcmp_${ref.base}~${ref.compare}/${ref.path}`
    : `git_${ref.scope}/${ref.path}`;
}

/** 从 file tab id（`file_${path}`）反解全路径（含项目名前缀）；非 file tab id 返 null（路由 file focus 用）。 */
export function parseFileTabId(tabId: string): string | null {
  return tabId.startsWith("file_") ? tabId.slice("file_".length) : null;
}

/**
 * 从 skill tab id（`skill_${projectName}/${name}`）反解 projectName + skill name；非 skill tab id
 * 或旧格式（无项目段的 `skill_${name}`）返 null（路由 skill focus 用）。
 */
export function parseSkillTabId(tabId: string): { projectName: string; name: string } | null {
  if (!tabId.startsWith("skill_")) return null;
  const rest = tabId.slice("skill_".length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return null;
  return { projectName: rest.slice(0, slashIdx), name: rest.slice(slashIdx + 1) };
}

/**
 * 拆分 file 全路径（`"projectName/relativePath"`）为 projectName + 项目相对路径（设计
 * workbench-stable-refactor Phase 3）。file ref 的 path 是全路径（去 projectName 字段后，FileTabPreview
 * 内部用 resolveRootBrowseTarget 解析）；但 navigateToFile / tabProjectName 仍需 projectName +
 * 项目相对路径两段，故从全路径拆回。全路径首段 = projectName（与 resolveRootBrowseTarget 同语义）；
 * 无 `/` 时 relativePath 为空（理论上文件总有项目前缀，空属异常降级）。
 */
export function splitFilePath(fullPath: string): { projectName: string; path: string } {
  const slashIdx = fullPath.indexOf("/");
  if (slashIdx === -1) return { projectName: fullPath, path: "" };
  return { projectName: fullPath.slice(0, slashIdx), path: fullPath.slice(slashIdx + 1) };
}

/**
 * tab 所属项目名（侧栏跟随活动 tab 的项目 scope，redesign-v2 §6.86）。session / git / skill /
 * wikiread 直接取 ref.projectName；file ref 的 path 是全路径（含项目名前缀）→ splitFilePath
 * 首段（空串/无 `/` 降级 → null）；render 无项目语义 → null（调用方保持当前 scope）。
 */
export function tabProjectName(ref: WorkbenchPanelRef): string | null {
  if (
    ref.kind === "session" ||
    ref.kind === "git" ||
    ref.kind === "skill" ||
    ref.kind === "wikiread"
  ) {
    return ref.projectName || null;
  }
  if (ref.kind === "file") {
    const { projectName, path } = splitFilePath(ref.path);
    // 全路径须含 `/`（project 段 + 项目内路径）：无 `/` 的畸形 ref 无法判定项目归属 → null。
    return ref.path.includes("/") && projectName && path ? projectName : null;
  }
  return null;
}

/** 从 git tab id 反解（路由 git focus 用）。scope 模式 id = `git_${scope}/${path}`（scope 段 staged/worktree）；
 * compare 模式 id = `gitcmp_${base}~${compare}/${path}`（`~` 分隔 base/compare，`/` 分隔 head 与 path，按首个切分）。
 * 非 git tab id 或格式非法返 null。 */
export function parseGitTabId(
  tabId: string,
):
  | { mode: "scope"; scope: GitDiffScope; path: string }
  | { mode: "compare"; base: string; compare: string; path: string }
  | null {
  if (tabId.startsWith("gitcmp_")) {
    const rest = tabId.slice("gitcmp_".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) return null;
    const head = rest.slice(0, slashIdx);
    const path = rest.slice(slashIdx + 1);
    const tildeIdx = head.indexOf("~");
    if (tildeIdx <= 0) return null;
    const base = head.slice(0, tildeIdx);
    const compare = head.slice(tildeIdx + 1);
    if (!base || !compare || !path) return null;
    return { mode: "compare", base, compare, path };
  }
  if (!tabId.startsWith("git_")) return null;
  const rest = tabId.slice("git_".length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return null;
  const scope = rest.slice(0, slashIdx);
  if (scope !== "staged" && scope !== "worktree") return null;
  const path = rest.slice(slashIdx + 1);
  if (!path) return null;
  return { mode: "scope", scope, path };
}

/** localStorage 兼容：V3 多态前的持久化 ref 无 kind（运行时 undefined）→ 默认 session 分支补全。
 *  git ref 保留 mode（旧 V3 数据有 scope 无 mode → 视为 scope 模式补全 mode:"scope"）。
 *  render ref **不识别 → null 丢弃**：瞬态内容（html 在内存 atom），刷新后消失，
 *  focus 回原 session 自洽——持久化恢复一个空 render tab 反而是坏状态。
 *  session 兜底分支**防御剔除残缺 ref**：运行时 JSON 可能含已退役 kind（pluginmcp，第八轮
 *  §6.12h 退役，union 已删但存量数据仍在）或残缺 V3 前 session ref——缺 projectName/sessionId
 *  补全只会产出无效 tab（点开空面板），同样 null 丢弃。 */
export function normalizeRef(ref: WorkbenchPanelRef): WorkbenchPanelRef | null {
  if (ref.kind === "file") return { kind: "file", path: ref.path };
  if (ref.kind === "git") {
    return ref.mode === "compare"
      ? {
          kind: "git",
          mode: "compare",
          projectName: ref.projectName,
          path: ref.path,
          base: ref.base,
          compare: ref.compare,
        }
      : {
          kind: "git",
          mode: "scope",
          projectName: ref.projectName,
          path: ref.path,
          scope: ref.scope,
        };
  }
  // 旧持久化 skill ref 无 projectName（tabId 也是无 scope 的 `skill_${name}`）：数据源不明
  //（可能读的是全局同名技能），恢复成空 tab 只会展示错内容 → null 丢弃（用户重新点开即得正确 tab）。
  if (ref.kind === "skill") {
    const projectName = (ref as { projectName?: unknown }).projectName;
    if (typeof projectName !== "string" || !projectName) return null;
    return { kind: "skill", projectName, name: ref.name };
  }
  if (ref.kind === "wikiread") {
    return { kind: "wikiread", projectName: ref.projectName, slug: ref.slug };
  }
  if (ref.kind === "render") return null;
  const legacy = ref as { projectName?: unknown; sessionId?: unknown };
  if (typeof legacy.projectName !== "string" || typeof legacy.sessionId !== "string") return null;
  return { kind: "session", projectName: legacy.projectName, sessionId: legacy.sessionId };
}

/**
 * 中栏 split 布局 state（State/Render 分离：raw 有序结构，渲染由纯函数派生）。
 * - `panels`：有序扁平面板列表（左→右铺开；遇到 `newRows` 标记的 sessionId 起新行）。
 * - `newRows`：标记「此 sessionId 起一个新行」（split-down）；列表首项忽略此标记。
 * - `sizes`：每个面板在行内的 flex 宽度权重（默认 1）；resize gutter 单点更新。
 * - `maximized`：最大化面板的 sessionId（标量，不新增布局树实体）；null = 正常铺开。
 *   Phase B 拖放分屏 + Phase C maximize 持久化复用本结构；Phase A 仅用 panels[0] 作
 *   单 group（三态状态机已废弃，group 只有「存在/不存在」二态，设计 §7.1）。
 */
export type WorkbenchLayout = {
  panels: LegacyPanelRef[];
  newRows: string[];
  sizes: Record<string, number>;
  maximized: string | null;
};

export const EMPTY_WORKBENCH_LAYOUT: WorkbenchLayout = {
  panels: [],
  newRows: [],
  sizes: {},
  maximized: null,
};

/** 默认面板 flex 宽度权重（resize 基线，设计文档 §4）。 */
export const WORKBENCH_PANEL_DEFAULT_FLEX = 1;
/** resize 时面板最小 flex 权重（防压溃到 0）。 */
export const WORKBENCH_PANEL_MIN_FLEX = 0.2;

// ── drop zone 判定（设计 §7.2 5 drop zone，V2 dropIntoGroup 的 building block）────
// deriveZone 把指针位置映射到 5 zone；V2 dropIntoGroup 按返回的 zone 编排 group 增删/换行。

/** drop zone：拖卡片悬停 group 上的 5 个分裂位 + 空白区（targetSessionId=null）。 */
export type DropZone = "up" | "down" | "left" | "right" | "center";

/** 边缘判定阈值（相对 group rect 的宽/高比例）：<15% 进 up/down/left/right，否则 center。 */
export const DROP_ZONE_EDGE_RATIO = 0.15;

/** 拖动 vs 单击区分阈值（px）：pointermove 累计位移 < 4 视为单击激活（Phase A 行为）。 */
export const DRAG_THRESHOLD_PX = 4;

/** 触屏拖起阈值（px）：手指 tap 抖动大（±数 px），4px 阈值误起率高；且触屏拖起另需横向
 * 意图门（|dx| > |dy|）保住纵向滚动——横向（往中栏）才起拖，与长按判定 slop 同量级。 */
export const TOUCH_DRAG_MIN_PX = 10;

/**
 * 从指针位置推导 drop zone（纯函数，设计 §7.2）。上下优先于左右（角落归上/下）。
 * 指针不在 rect 内 → null。`relY` 先判 up/down，再 `relX` 判 left/right，否则 center。
 */
export function deriveZone(
  rect: { width: number; height: number; left: number; top: number },
  pointerX: number,
  pointerY: number,
): DropZone | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const relX = (pointerX - rect.left) / rect.width;
  const relY = (pointerY - rect.top) / rect.height;
  if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return null;
  if (relY < DROP_ZONE_EDGE_RATIO) return "up";
  if (relY > 1 - DROP_ZONE_EDGE_RATIO) return "down";
  if (relX < DROP_ZONE_EDGE_RATIO) return "left";
  if (relX > 1 - DROP_ZONE_EDGE_RATIO) return "right";
  return "center";
}

// ── 中栏 group+tab 布局（VSCode 两级模型，设计文档 §7.5/§7.6）─────────────────
// group = 分屏区域（行×列网格），tab = 实例（每 group 1-N，同 group 只显 active tab）。
// WorkbenchLayout（4 字段 panels/newRows）仅保留作 migrateLegacyLayout 的 legacy 输入类型；
// 渲染/编辑全走 WorkbenchLayoutV2 + deriveGroupRows/dropIntoGroup 等纯函数。
// flex 权重常量 WORKBENCH_PANEL_DEFAULT_FLEX/MIN_FLEX 横向 group 宽度与纵向行高度共用。

/** VSCode 两级模型：group = 分屏区域，含 N 个 tab（实例），同 group 只显 active tab。 */
export type WorkbenchGroup = {
  id: string;
  tabs: WorkbenchPanelRef[];
  activeTabId: string;
};

/**
 * 中栏 group+tab 布局 state（设计 §7.6）。State/Render 分离：raw 有序结构，渲染由纯函数派生。
 * - `groups`：有序扁平 group 列表（左→右铺开；`newRowAfter` 标记的 groupId 之后起新行）。
 * - `newRowAfter`：标记「此 groupId 之后换行」（split-down）；列表首项忽略标记。
 *   语义与旧 `newRows`（标记自己起新行）相反——这里标记的是「行尾 group」，其下一个 group 起新行。
 * - `sizes`：每个 group 在行内的横向 flex 宽度权重（key=groupId，**非 sessionId**——切 tab 不改 group 宽度）。
 * - `rowSizes`：每行的纵向 flex 高度权重（key=**行首 groupId**）。
 * - `activeGroupId`：当前激活 group（点 tab / 点卡片 / maximize 都设它）；maximized 时它 = maximized。
 *   显式存（不能只从 focusId 反查：minimized 时 tab 不在 layout，反查会崩）。
 * - `maximized`：独占 group 的 groupId（group 级，非 tab 级）；独占时该 group tab 栏仍在可切 tab，
 *   其他 group 用 CSS `hidden` 隐藏（不 unmount，保 WebSocket 长连 / claude relay 早消息）。
 */
export type WorkbenchLayoutV2 = {
  groups: WorkbenchGroup[];
  newRowAfter: string[];
  sizes: Record<string, number>;
  rowSizes: Record<string, number>;
  activeGroupId: string | null;
  maximized: string | null;
};

export const EMPTY_WORKBENCH_LAYOUT_V2: WorkbenchLayoutV2 = {
  groups: [],
  newRowAfter: [],
  sizes: {},
  rowSizes: {},
  activeGroupId: null,
  maximized: null,
};

/** 生成 group id（crypto.randomUUID，与 claude-adapter 一致，无新依赖）。 */
function createGroupId(): string {
  return crypto.randomUUID();
}

/**
 * 从 group 布局派生二维行结构（渲染层纯函数，设计 §7.5）。`newRowAfter` 标记的 groupId 之后起新行。
 * maximized 时返回单 group 单行（派生，不改 state；maximized 的 group 不存在则返 []）。
 */
export function deriveGroupRows(layout: WorkbenchLayoutV2): WorkbenchGroup[][] {
  if (layout.maximized !== null) {
    const max = layout.groups.find((g) => g.id === layout.maximized);
    return max ? [[max]] : [];
  }
  const breakAfter = new Set(layout.newRowAfter);
  const rows: WorkbenchGroup[][] = [];
  let current: WorkbenchGroup[] = [];
  for (const group of layout.groups) {
    current.push(group);
    if (breakAfter.has(group.id)) {
      rows.push(current);
      current = [];
    }
  }
  if (current.length > 0) rows.push(current);
  return rows;
}

/**
 * 旧 4 字段布局（panels/newRows，1 group=1 instance）→ 新 7 字段 group+tab 布局（无损迁移）。
 * 每个 panel → 1 group（含 1 tab）。**用 sessionId 作 group id**（确定性，便于 maximized/sizes 映射；
 * 后续新 group 用 crypto.randomUUID，id 空间不冲突）。newRows（自己起新行）→ newRowAfter（前一个之后换行）。
 * maximized/sessionId 直接映射到 group id；rowSizes 每行行首默认权重（旧模型无纵向 resize）。
 */
export function migrateLegacyLayout(legacy: WorkbenchLayout): WorkbenchLayoutV2 {
  const groups: WorkbenchGroup[] = legacy.panels.map((panel) => ({
    id: panel.sessionId,
    // V1 panel（LegacyPanelRef，无 kind）→ 显式构造 session ref（V3 多态 tab）。
    tabs: [{ kind: "session", projectName: panel.projectName, sessionId: panel.sessionId }],
    activeTabId: panel.sessionId,
  }));
  const newRowSet = new Set(legacy.newRows);
  const newRowAfter: string[] = [];
  for (let i = 0; i < legacy.panels.length; i++) {
    const next = legacy.panels[i + 1];
    if (next && newRowSet.has(next.sessionId)) {
      // next 起新行（旧 newRows 语义）= 当前 panel 之后换行（新 newRowAfter 语义）。
      newRowAfter.push(legacy.panels[i].sessionId);
    }
  }
  const sizes: Record<string, number> = {};
  for (const panel of legacy.panels) {
    sizes[panel.sessionId] = legacy.sizes[panel.sessionId] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
  }
  const rowSizes: Record<string, number> = {};
  if (legacy.panels.length > 0) rowSizes[legacy.panels[0].sessionId] = WORKBENCH_PANEL_DEFAULT_FLEX;
  for (const sid of legacy.newRows) rowSizes[sid] = WORKBENCH_PANEL_DEFAULT_FLEX;
  const activeGroupId = groups[0]?.id ?? null;
  return {
    groups,
    newRowAfter,
    sizes,
    rowSizes,
    activeGroupId,
    maximized: legacy.maximized ?? null,
  };
}

// ── 中栏 n 叉树布局（V3，VSCode 同构，设计文档 §7.5/§7.6）─────────────────────
// V2 规则行模型「新起一行 = 占满整行」绑定不可分，无法表达单 group 内部上下分屏；
// V3 改 n 叉树：每次 split 在某 leaf 一侧插兄弟 leaf，同方向追加到现有 split（不嵌套），
// 不同方向用 wrap(target,newLeaf) 替换 target。LeafNode 复用 WorkbenchGroup 结构
//（GroupCell 零改动）；SplitNode 持 sizes（父控子占比，支持嵌套）。
// V2 仅保留迁移 building block（deriveGroupRows/migrateLegacyLayout）；V2→V3 由 migrateV2ToV3 一次性迁移。

/** split 方向：horizontal=flex-row 左右排，vertical=flex-col 上下排。 */
export type SplitDirection = "horizontal" | "vertical";

/** 叶节点 = group（含 N tab，同 group 只显 active tab）。复用 WorkbenchGroup 结构。 */
export type LeafNode = WorkbenchGroup & { kind: "leaf" };

/** split 节点：按 direction 排布 children，sizes 控各 child 占比（key=child.id，默认权重）。 */
export type SplitNode = {
  kind: "split";
  id: string;
  direction: SplitDirection;
  children: TreeNode[];
  sizes: Record<string, number>;
};

export type TreeNode = LeafNode | SplitNode;

/**
 * 中栏 n 叉树布局 state（设计 §7.6）。State/Render 分离：raw 树结构，渲染由 WorkspaceTree 递归。
 * - `root`：树根（null=空工作区）。叶=group，split=按方向排布的子树。
 * - `activeGroupId`：当前激活 leaf（必为树中某 leaf id 或 null）。
 * - `maximized`：独占 leaf 的 id（leaf 级）；独占时该 leaf tab 栏仍可切 tab，其他 leaf hidden 不卸载。
 */
export type WorkbenchLayoutV3 = {
  root: TreeNode | null;
  activeGroupId: string | null;
  maximized: string | null;
};

export const EMPTY_WORKBENCH_LAYOUT_V3: WorkbenchLayoutV3 = {
  root: null,
  activeGroupId: null,
  maximized: null,
};

/** 生成 split id（crypto.randomUUID，稳定：children 重组后 sizes key 不错位）。 */
function createSplitId(): string {
  return crypto.randomUUID();
}

/** 创建含单 tab 的 leaf（dropIntoLeaf 开新 group / 首次进入用）。id 可选（测试断言用）。 */
export function createLeaf(tab: WorkbenchPanelRef, id: string = createGroupId()): LeafNode {
  return { kind: "leaf", id, tabs: [tab], activeTabId: tabIdOf(tab) };
}

// ── 树遍历辅助（私有，纯函数）─────────────────────────────────────────────────

/** 子树是否含某 id。 */
function containsId(node: TreeNode, id: string): boolean {
  if (node.id === id) return true;
  if (node.kind === "leaf") return false;
  return node.children.some((c) => containsId(c, id));
}

/** 前序收集所有叶子（渲染/查找/不变式校验用）。 */
export function collectLeaves(node: TreeNode | null): LeafNode[] {
  if (!node) return [];
  if (node.kind === "leaf") return [node];
  return node.children.flatMap(collectLeaves);
}

/** 前序首个叶子（active/maximized 回退用）。 */
function firstLeaf(node: TreeNode | null): LeafNode | null {
  if (!node) return null;
  if (node.kind === "leaf") return node;
  return firstLeaf(node.children[0]);
}

/** 按 id 查任意节点。 */
function findNode(node: TreeNode | null, id: string): TreeNode | null {
  if (!node) return null;
  if (node.id === id) return node;
  if (node.kind === "leaf") return null;
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

/** 按 id 查叶子（非 leaf 或不存在返 null）。 */
export function findLeafNode(node: TreeNode | null, leafId: string): LeafNode | null {
  const found = findNode(node, leafId);
  return found && found.kind === "leaf" ? found : null;
}

/** 找直接含 leafId 的 split（leafId 是其直接 child）。null = leafId 是 root 自身或不在树。 */
function findParentSplit(
  node: TreeNode,
  leafId: string,
): { parent: SplitNode; index: number } | null {
  if (node.kind === "leaf") return null;
  const directIdx = node.children.findIndex((c) => c.id === leafId);
  if (directIdx !== -1) return { parent: node, index: directIdx };
  for (const child of node.children) {
    if (child.kind === "split" && containsId(child, leafId)) {
      return findParentSplit(child, leafId);
    }
  }
  return null;
}

/** 把树中 oldId 节点替换成 replacement（不可变，返回新树；oldId 不在则原样返回）。 */
function replaceInTree(root: TreeNode, oldId: string, replacement: TreeNode): TreeNode {
  if (root.id === oldId) return replacement;
  if (root.kind === "leaf") return root;
  let changed = false;
  const newChildren = root.children.map((c) => {
    if (containsId(c, oldId)) {
      changed = true;
      return replaceInTree(c, oldId, replacement);
    }
    return c;
  });
  return changed ? { ...root, children: newChildren } : root;
}

// ── 树编辑辅助（私有，递归不可变）─────────────────────────────────────────────

/**
 * 从子树删 leaf 的某 tab（leaf 清空则整 leaf 删，触发子树提升）。
 * 返回新子树（null = 此子树整体被删空）。child 退化提升（剩 1 child）时返回该 sole child，
 * id 变，调用方据 `result.id !== child.id` 迁移 sizes 权重。
 *
 * 正常 layout（不变式：同方向不嵌套）下，removeLeaf/removeTab 不会产生新的同方向嵌套：
 * 退化提升的 sole child 方向必与其新祖父不同（祖父与原父不同方向，原父与 sole 同方向才退化，
 * 故祖父与 sole 不同方向），无需主动合并。
 */
function removeTabFromLeafTree(node: TreeNode, leafId: string, tabId: string): TreeNode | null {
  if (node.kind === "leaf") {
    if (node.id !== leafId) return node;
    const newTabs = node.tabs.filter((t) => tabIdOf(t) !== tabId);
    if (newTabs.length === 0) return null;
    const newActive = node.activeTabId === tabId ? tabIdOf(newTabs[0]) : node.activeTabId;
    return { ...node, tabs: newTabs, activeTabId: newActive };
  }
  if (!containsId(node, leafId)) return node;
  const newSizes: Record<string, number> = {};
  const newChildren: TreeNode[] = [];
  for (const child of node.children) {
    const result = removeTabFromLeafTree(child, leafId, tabId);
    if (result === null) continue; // child 整体被删，sizes key 不迁移
    const key = result.id === child.id ? child.id : result.id; // 退化提升 → 权重迁移给新 id
    newSizes[key] = node.sizes[child.id] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
    newChildren.push(result);
  }
  if (newChildren.length === 0) return null;
  if (newChildren.length === 1) return newChildren[0]; // 退化提升 sole，丢弃本层 sizes
  return { ...node, children: newChildren, sizes: newSizes };
}

/** 删整个 leaf（不管 tab，kill prune / 测试用）。子树提升同 removeTabFromLeafTree。 */
function removeLeafFromTree(node: TreeNode, leafId: string): TreeNode | null {
  if (node.kind === "leaf") return node.id === leafId ? null : node;
  if (!containsId(node, leafId)) return node;
  const newSizes: Record<string, number> = {};
  const newChildren: TreeNode[] = [];
  for (const child of node.children) {
    const result = removeLeafFromTree(child, leafId);
    if (result === null) continue;
    const key = result.id === child.id ? child.id : result.id;
    newSizes[key] = node.sizes[child.id] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
    newChildren.push(result);
  }
  if (newChildren.length === 0) return null;
  if (newChildren.length === 1) return newChildren[0];
  return { ...node, children: newChildren, sizes: newSizes };
}

/** 激活 leaf 的指定 tab（树内替换，不变结构）。leafId/tabId 不匹配则原样。 */
function setActiveTabInLeafTree(node: TreeNode, leafId: string, tabId: string): TreeNode {
  if (node.kind === "leaf") {
    if (node.id !== leafId || !node.tabs.some((t) => tabIdOf(t) === tabId)) return node;
    if (node.activeTabId === tabId) return node;
    return { ...node, activeTabId: tabId };
  }
  if (!containsId(node, leafId)) return node;
  let changed = false;
  const newChildren = node.children.map((c) => {
    if (containsId(c, leafId)) {
      changed = true;
      return setActiveTabInLeafTree(c, leafId, tabId);
    }
    return c;
  });
  return changed ? { ...node, children: newChildren } : node;
}

/** 向 leaf 加 tab（重复 sessionId 转激活）。leafId 不匹配则原样。 */
function addTabToLeafTree(node: TreeNode, leafId: string, tab: WorkbenchPanelRef): TreeNode {
  if (node.kind === "leaf") {
    if (node.id !== leafId) return node;
    if (node.tabs.some((t) => tabIdOf(t) === tabIdOf(tab))) {
      return setActiveTabInLeafTree(node, leafId, tabIdOf(tab));
    }
    return { ...node, tabs: [...node.tabs, tab], activeTabId: tabIdOf(tab) };
  }
  if (!containsId(node, leafId)) return node;
  let changed = false;
  const newChildren = node.children.map((c) => {
    if (containsId(c, leafId)) {
      changed = true;
      return addTabToLeafTree(c, leafId, tab);
    }
    return c;
  });
  return changed ? { ...node, children: newChildren } : node;
}

/** 用新 split（a/b 两 child）替换 a（不同方向分屏）。aFirst=true → [a, b]，否则 [b, a]。 */
function wrapInSplit(
  a: TreeNode,
  b: LeafNode,
  direction: SplitDirection,
  aFirst: boolean,
): SplitNode {
  const children = aFirst ? [a, b] : [b, a];
  return {
    kind: "split",
    id: createSplitId(),
    direction,
    children,
    sizes: {
      [a.id]: WORKBENCH_PANEL_DEFAULT_FLEX,
      [b.id]: WORKBENCH_PANEL_DEFAULT_FLEX,
    },
  };
}

/**
 * 在 targetLeafId 一侧分屏插 newLeaf（drop edge 核心）。
 * - 同方向（父 split.direction === direction）→ 在父 split 的 target 索引前/后插 newLeaf（不嵌套）。
 * - 不同方向 → wrap(target, newLeaf, direction) 替换 target。
 * - targetLeafId 是 root 自身（leaf）→ wrap(root, newLeaf) 作新 root。
 * - targetLeafId 不在树（drop 预处理删空）→ 兜底返回 newLeaf 作新 root。
 */
function splitLeafInTree(
  root: TreeNode,
  targetLeafId: string,
  newLeaf: LeafNode,
  direction: SplitDirection,
  newLeafFirst: boolean,
): TreeNode {
  if (root.kind === "leaf" && root.id === targetLeafId) {
    return wrapInSplit(root, newLeaf, direction, !newLeafFirst);
  }
  const found = findParentSplit(root, targetLeafId);
  if (!found) return newLeaf;
  const { parent, index } = found;
  if (parent.direction === direction) {
    const at = newLeafFirst ? index : index + 1;
    const children = [...parent.children];
    children.splice(at, 0, newLeaf);
    const sizes = { ...parent.sizes, [newLeaf.id]: WORKBENCH_PANEL_DEFAULT_FLEX };
    return replaceInTree(root, parent.id, { ...parent, children, sizes });
  }
  const target = parent.children[index];
  const wrapped = wrapInSplit(target, newLeaf, direction, !newLeafFirst);
  // wrap 替换 target：parent.sizes 须把 target.id 改成 wrapped.id（继承权重），否则 sizes key 错位。
  const targetWeight = parent.sizes[target.id] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
  const newSizes = { ...parent.sizes };
  delete newSizes[target.id];
  newSizes[wrapped.id] = targetWeight;
  const newChildren = [...parent.children];
  newChildren[index] = wrapped;
  return replaceInTree(root, parent.id, { ...parent, children: newChildren, sizes: newSizes });
}

// ── V3 公开编辑 API ───────────────────────────────────────────────────────────

/** 向 leaf 加 tab（设计 §7.3 center）。重复 sessionId 转激活。leaf 不在树 → 原样。 */
export function addTabToLeaf(
  layout: WorkbenchLayoutV3,
  leafId: string,
  tab: WorkbenchPanelRef,
): WorkbenchLayoutV3 {
  if (!layout.root || !findLeafNode(layout.root, leafId)) return layout;
  const newRoot = addTabToLeafTree(layout.root, leafId, tab);
  return { ...layout, root: newRoot, activeGroupId: leafId };
}

/** 激活 leaf 的指定 tab（点 tab 切换，同时设 activeGroupId）。leaf 不在树 → 原样。 */
export function setActiveTabInLeaf(
  layout: WorkbenchLayoutV3,
  leafId: string,
  tabId: string,
): WorkbenchLayoutV3 {
  if (!layout.root || !findLeafNode(layout.root, leafId)) return layout;
  const newRoot = setActiveTabInLeafTree(layout.root, leafId, tabId);
  return { ...layout, root: newRoot, activeGroupId: leafId };
}

/**
 * 设活动 leaf（桌面多窗格：点击/聚焦窗格内容区或 tab 栏的 pointerdown/focusin 委托，
 * redesign-v2 §6.87）。tab chip 点击、⌘1..9 等 tab 激活入口走 setActiveTabInLeaf（同样设
 * activeGroupId）。未知 leaf / 空树 → 原样；已是 activeGroupId → 原样（引用相等，调用方可据此
 * 跳过 update）。不动树结构与焦点 tab。
 */
export function activateGroup(layout: WorkbenchLayoutV3, leafId: string): WorkbenchLayoutV3 {
  if (!layout.root || !findLeafNode(layout.root, leafId)) return layout;
  if (layout.activeGroupId === leafId) return layout;
  return { ...layout, activeGroupId: leafId };
}

/**
 * 渲染/交互层的聚焦 leaf（redesign-v2 §6.87）：activeGroupId 在树中存在则用之；否则若
 * maximized 指向现存 leaf 则用之（防御存量 layout，读取侧已 stripMaximized）；再否则回落前序
 * 首 leaf（normalizeLayoutV3 不 clamp activeGroupId，持久化 layout 可带陈旧/空值 → 单窗格
 * 恒聚焦，tab 视觉表现稳定）。空树 → null。
 */
export function focusedGroupId(layout: WorkbenchLayoutV3): string | null {
  if (layout.activeGroupId !== null && findLeafNode(layout.root, layout.activeGroupId)) {
    return layout.activeGroupId;
  }
  if (layout.maximized !== null && findLeafNode(layout.root, layout.maximized)) {
    return layout.maximized;
  }
  return firstLeaf(layout.root)?.id ?? null;
}

/**
 * 从 leaf 移除 tab（= 最小化，设计 §7.4）。leaf 清空 → 子树提升。
 * active/maximized 指向被删 leaf → 回退前序首 leaf / null。
 */
export function removeTabFromLeaf(
  layout: WorkbenchLayoutV3,
  leafId: string,
  tabId: string,
): WorkbenchLayoutV3 {
  if (!layout.root || !containsId(layout.root, leafId)) return layout;
  const newRoot = removeTabFromLeafTree(layout.root, leafId, tabId);
  const leafGone = !newRoot || !findLeafNode(newRoot, leafId);
  const maximized = leafGone && layout.maximized === leafId ? null : layout.maximized;
  let activeGroupId = layout.activeGroupId;
  if (leafGone && activeGroupId === leafId) {
    const first = firstLeaf(newRoot);
    activeGroupId = first ? first.id : null;
  }
  return { root: newRoot, activeGroupId, maximized };
}

/**
 * 从**所有** leaf 移除同一 tabId（file tab 重命名跟随专用，2026-12-09）：分屏复制
 * （splitLeafWithActiveTab）允许同一 ref 双挂多个 leaf，路径派生 id 在重命名后全量失效——
 * 只关活动 leaf 会留下其它窗格的死 tab（file tab 不参与 stale prune）。其余语义同
 * removeTabFromLeaf（leaf 清空子树提升、active/maximized 回退）。
 */
export function removeTabEverywhere(layout: WorkbenchLayoutV3, tabId: string): WorkbenchLayoutV3 {
  if (!layout.root) return layout;
  const hosts = collectLeaves(layout.root).filter((leaf) =>
    leaf.tabs.some((t) => tabIdOf(t) === tabId),
  );
  let next = layout;
  for (const leaf of hosts) next = removeTabFromLeaf(next, leaf.id, tabId);
  return next;
}

/** 删除整个 leaf（kill prune stale 清理 / 测试用）。子树提升 + active/maximized 回退。 */
export function removeLeaf(layout: WorkbenchLayoutV3, leafId: string): WorkbenchLayoutV3 {
  if (!layout.root || !containsId(layout.root, leafId)) return layout;
  const newRoot = removeLeafFromTree(layout.root, leafId);
  const maximized = layout.maximized === leafId ? null : layout.maximized;
  let activeGroupId = layout.activeGroupId;
  if (activeGroupId === leafId) {
    const first = firstLeaf(newRoot);
    activeGroupId = first ? first.id : null;
  }
  return { root: newRoot, activeGroupId, maximized };
}

/**
 * 按 drop zone 把 ref 放入 V3 布局（设计 §7.3 局部分屏。纯函数）。
 *
 * - `targetLeafId === null`（空白）：ref 已在某 leaf → 激活该 tab；否则 root=createLeaf(ref)。
 * - `center`：addTabToLeaf(target)（ref 已在 target → 激活；在他 leaf → 迁移）。
 * - `left/right/up/down`：单 leaf 局部分屏。同方向追加到现有 split；不同方向 wrap(target, newLeaf)。
 *   drop 后 activeGroupId=newLeaf.id；maximized 清空（分屏退出独占）。
 *   多 tab 单 group 拖其中某 tab 到自身边缘 = 拆出该 tab 分屏（原 group 保留其余 tab）；
 *   单 tab 单 group 拖自身边缘 = no-op（分屏成 [ref] | 空无意义）。
 *
 * 预处理：ref 已在某 leaf 且非「target=center 自身」→ 先 removeTabFromLeaf（重排/迁移）。
 * 边界：预处理后 targetLeafId 不在树（target 与源同 leaf 且删后清空等）→ 兜底 root=createLeaf(ref)。
 */
export function dropIntoLeaf(
  layout: WorkbenchLayoutV3,
  ref: WorkbenchPanelRef,
  targetLeafId: string | null,
  zone: DropZone,
): WorkbenchLayoutV3 {
  let root = layout.root;

  if (targetLeafId === null) {
    if (root) {
      const existing = findLeafBySessionId(
        { root, activeGroupId: null, maximized: null },
        tabIdOf(ref),
      );
      if (existing) {
        return {
          ...layout,
          root: setActiveTabInLeafTree(root, existing.leafId, tabIdOf(ref)),
          activeGroupId: existing.leafId,
        };
      }
    }
    const leaf = createLeaf(ref);
    return { ...layout, root: leaf, activeGroupId: leaf.id };
  }

  if (root && zone === "center") {
    const existing = findLeafBySessionId(
      { root, activeGroupId: null, maximized: null },
      tabIdOf(ref),
    );
    if (existing && existing.leafId === targetLeafId) {
      return setActiveTabInLeaf(layout, targetLeafId, tabIdOf(ref));
    }
    let next = layout;
    if (existing) next = removeTabFromLeaf(layout, existing.leafId, tabIdOf(ref));
    if (!next.root || !findLeafNode(next.root, targetLeafId)) {
      // 迁移连带头删了 target → 加到前序首 leaf（或 target 已不在）
      const first = next.root ? firstLeaf(next.root) : null;
      if (!first) {
        const leaf = createLeaf(ref);
        return { ...next, root: leaf, activeGroupId: leaf.id };
      }
      return addTabToLeaf(next, first.id, ref);
    }
    return addTabToLeaf(next, targetLeafId, ref);
  }

  // edge：先移除 ref（若已在树），再分屏。
  if (root) {
    const existing = findLeafBySessionId(
      { root, activeGroupId: null, maximized: null },
      tabIdOf(ref),
    );
    // 拖 tab 到自身所在 leaf 的边缘：
    // - 单 tab 单 group：分屏成 [ref] | 空无意义 → no-op（设计 §7.2 drop to self）。
    // - 多 tab 单 group：把被拖 tab 拆出来分屏（合法，落进下面 removeTabFromLeaf + split）。
    if (existing && existing.leafId === targetLeafId) {
      const targetLeaf = findLeafNode(root, targetLeafId);
      if (!targetLeaf || targetLeaf.tabs.length <= 1) {
        return layout;
      }
    }
    if (existing) {
      const after = removeTabFromLeaf(layout, existing.leafId, tabIdOf(ref));
      root = after.root;
    }
  }
  if (!root) {
    const leaf = createLeaf(ref);
    return { ...layout, root: leaf, activeGroupId: leaf.id, maximized: null };
  }
  // removeTabFromLeaf 可能让 targetLeafId 不在树——两种情形：
  // ① target 就是源 leaf 且删后清空 → 子树提升，target leaf 消失；
  // ② target 与源 leaf 在同 split，删源后子树提升波及 target。
  // 兜底把 target 收敛到提升后树的首 leaf（保持其余 tab 不丢），再按 zone split。
  let resolvedTargetId = targetLeafId;
  if (!containsId(root, resolvedTargetId)) {
    const first = firstLeaf(root);
    if (!first) {
      const leaf = createLeaf(ref);
      return { ...layout, root: leaf, activeGroupId: leaf.id, maximized: null };
    }
    resolvedTargetId = first.id;
  }
  const direction: SplitDirection = zone === "left" || zone === "right" ? "horizontal" : "vertical";
  const newLeafFirst = zone === "left" || zone === "up";
  const newLeaf = createLeaf(ref);
  const newRoot = splitLeafInTree(root, resolvedTargetId, newLeaf, direction, newLeafFirst);
  return { ...layout, root: newRoot, activeGroupId: newLeaf.id, maximized: null };
}

/**
 * 分屏 = 复制当前激活 tab 到新 leaf（右侧水平 split；批 13 反馈⑥ 用户拍板 VSCode 复制
 * 语义，取代旧「分屏并新建终端」）。源 leaf 不动（同 ref 双窗格视图）；targetLeafId 不在树
 * → 返回 null（调用方保持原 layout）。activeGroupId 设为新 leaf（分屏后焦点随新窗格）；
 * maximized 清空（分屏退出独占，与 dropIntoLeaf edge 同不变式——否则新窗格被独占态隐藏）。
 * 注意不能复用 dropIntoLeaf：其 edge 分支对「ref 已存在于 target leaf」是 no-op（单 tab）
 * 或把 tab 从源 leaf 搬走（多 tab），均非复制语义。
 */
export function splitLeafWithActiveTab(
  layout: WorkbenchLayoutV3,
  leafId: string,
): WorkbenchLayoutV3 | null {
  if (!layout.root) return null;
  const leaf = findLeafNode(layout.root, leafId);
  if (!leaf) return null;
  const active = leaf.tabs.find((t) => tabIdOf(t) === leaf.activeTabId) ?? leaf.tabs[0];
  const newLeaf = createLeaf(active);
  const root = splitLeafInTree(layout.root, leafId, newLeaf, "horizontal", false);
  return { ...layout, root, activeGroupId: newLeaf.id, maximized: null };
}

/**
 * 拖 gutter 调「某 split 内相邻两 children」的 sizes 占比（设计 §7.4，守恒钳制）。
 * splitId/leftChildId/rightChildId 须匹配树结构（相邻），否则原样返回。
 */
export function resizeSplitChildren(
  layout: WorkbenchLayoutV3,
  splitId: string,
  leftChildId: string,
  rightChildId: string,
  deltaFlex: number,
): WorkbenchLayoutV3 {
  if (!layout.root) return layout;
  const split = findNode(layout.root, splitId);
  if (!split || split.kind !== "split") return layout;
  const leftIdx = split.children.findIndex((c) => c.id === leftChildId);
  const rightIdx = split.children.findIndex((c) => c.id === rightChildId);
  if (leftIdx < 0 || rightIdx !== leftIdx + 1) return layout;
  const left = split.sizes[leftChildId] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
  const right = split.sizes[rightChildId] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
  const clamped = Math.min(
    Math.max(deltaFlex, WORKBENCH_PANEL_MIN_FLEX - left),
    right - WORKBENCH_PANEL_MIN_FLEX,
  );
  const newSplit = {
    ...split,
    sizes: { ...split.sizes, [leftChildId]: left + clamped, [rightChildId]: right - clamped },
  };
  return { ...layout, root: replaceInTree(layout.root, splitId, newSplit) };
}

/** 按 tabId 反查 leaf 位置（设计 §7.13 focusId 反查；session tab 的 tabId===sessionId，名字保留兼容调用点）。 */
export function findLeafBySessionId(
  layout: WorkbenchLayoutV3,
  tabId: string,
): { leafId: string; tabIndex: number } | null {
  if (!layout.root) return null;
  for (const leaf of collectLeaves(layout.root)) {
    const tabIndex = leaf.tabs.findIndex((t) => tabIdOf(t) === tabId);
    if (tabIndex >= 0) return { leafId: leaf.id, tabIndex };
  }
  return null;
}

/** 查 tabId 对应完整 tab 引用（含 projectName）。移动端 global scope 查 projectName 用（名字保留兼容调用点）。 */
export function findTabRefLeaf(layout: WorkbenchLayoutV3, tabId: string): WorkbenchPanelRef | null {
  const found = findLeafBySessionId(layout, tabId);
  if (!found || !layout.root) return null;
  return findLeafNode(layout.root, found.leafId)?.tabs[found.tabIndex] ?? null;
}

/** 派生活动 leaf 的活动 tab 引用（渲染层右栏 inspection / 输入作用域用）。 */
export function activeTabRefLeaf(layout: WorkbenchLayoutV3): WorkbenchPanelRef | null {
  if (!layout.root || layout.activeGroupId === null) return null;
  const leaf = findLeafNode(layout.root, layout.activeGroupId);
  if (!leaf) return null;
  return leaf.tabs.find((t) => tabIdOf(t) === leaf.activeTabId) ?? null;
}

/** 移动项目 tab 带单项（2026-08-16 移动工作台重设计）：leaf 位置 + tabId + 完整引用（label 派生用）。 */
export type ProjectTabStripItem = {
  leafId: string;
  tabId: string;
  ref: WorkbenchPanelRef;
};

/**
 * 移动项目 tab 带纯投影：从共享 layout（workbenchLayoutV4）派生「当前项目」的打开 tab 集合（设计
 * workbench-views §7.7）。过滤规则——session/git/skill tab 用 projectName；file tab 从全路径首段取
 * 项目名（splitFilePath，与 resolveRootBrowseTarget 同语义）。skill 自 2026-10-24 起带 projectName
 *（项目段技能进项目目录，跨项目泄漏会让别的项目 tab 带出现打不开的 tab），与其它 tab 同规则过滤。
 * 返回 { leafId, tabId, ref }[]，供移动 tab 带 onSelectTab(leafId, tabId) / onCloseTab(leafId, tabId)
 * 直接消费（session 存活、✕ = 最小化 removeTabFromLeaf）。
 */
export function projectTabStrip(
  layout: WorkbenchLayoutV3,
  projectKey: string,
): ProjectTabStripItem[] {
  if (!layout.root) return [];
  const out: ProjectTabStripItem[] = [];
  for (const leaf of collectLeaves(layout.root)) {
    for (const tab of leaf.tabs) {
      if (tab.kind === "session" || tab.kind === "git" || tab.kind === "skill") {
        if (tab.projectName !== projectKey) continue;
      } else if (tab.kind === "file") {
        if (splitFilePath(tab.path).projectName !== projectKey) continue;
      }
      // 同 tabId 去重（批 13 ⑥ review P1：分屏复制语义下同 ref
      // 可双挂——移动 tab 带无窗格概念，一 tab 一 pill；保首 leaf 位置，桌面窗格视图交桌面投影）。
      const tabId = tabIdOf(tab);
      if (out.some((x) => x.tabId === tabId)) continue;
      out.push({ leafId: leaf.id, tabId, ref: tab });
    }
  }
  return out;
}

/**
 * 确保 ref 在 V3 布局中打开（focus effect / 移动切实例共用，设计 §7.3/§7.13）。
 * ref 已在某 leaf → 激活；不在 → 加到活动 leaf 开新 tab（无活动 → 新建首个 leaf）。
 */
export function ensureTabOpenLeaf(
  layout: WorkbenchLayoutV3,
  ref: WorkbenchPanelRef,
): WorkbenchLayoutV3 {
  if (!layout.root) {
    const leaf = createLeaf(ref);
    return { ...layout, root: leaf, activeGroupId: leaf.id };
  }
  const existing = findLeafBySessionId(layout, tabIdOf(ref));
  if (existing) return setActiveTabInLeaf(layout, existing.leafId, tabIdOf(ref));
  const targetLeafId = layout.activeGroupId ?? firstLeaf(layout.root)?.id;
  if (!targetLeafId) {
    const leaf = createLeaf(ref);
    return { ...layout, root: leaf, activeGroupId: leaf.id };
  }
  return addTabToLeaf(layout, targetLeafId, ref);
}

/** WorkbenchGroup → LeafNode（结构 1:1，加 kind 标记）。迁移专用。 */
function toLeaf(group: WorkbenchGroup): LeafNode {
  return { kind: "leaf", id: group.id, tabs: group.tabs, activeTabId: group.activeTabId };
}

/**
 * V2 规则行布局 → V3 n 叉树（无损迁移，设计 §7.6）。每行单 group → leaf；多 group → horizontal
 * split（sizes=V2 行内 sizes）；多行 → vertical split（sizes=V2 rowSizes[行首]，多 group 行的
 * 新 split id 映射该行行首的 rowSizes 值）。active/maximized 直接映射（V2 group id = V3 leaf id）。
 */
export function migrateV2ToV3(v2: WorkbenchLayoutV2): WorkbenchLayoutV3 {
  const rows = deriveGroupRows({ ...v2, maximized: null });
  if (rows.length === 0) return { root: null, activeGroupId: null, maximized: null };

  const rowNodes: TreeNode[] = rows.map((row) => {
    if (row.length === 1) return toLeaf(row[0]);
    const sizes: Record<string, number> = {};
    for (const g of row) sizes[g.id] = v2.sizes[g.id] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
    return {
      kind: "split" as const,
      id: createSplitId(),
      direction: "horizontal" as const,
      children: row.map(toLeaf),
      sizes,
    };
  });

  let root: TreeNode;
  if (rowNodes.length === 1) {
    root = rowNodes[0];
  } else {
    const sizes: Record<string, number> = {};
    rowNodes.forEach((node, i) => {
      const headId = rows[i][0].id; // rowSizes key = 行首 group id
      sizes[node.id] = v2.rowSizes[headId] ?? WORKBENCH_PANEL_DEFAULT_FLEX;
    });
    root = {
      kind: "split",
      id: createSplitId(),
      direction: "vertical",
      children: rowNodes,
      sizes,
    };
  }
  return { root, activeGroupId: v2.activeGroupId, maximized: v2.maximized };
}

/**
 * 校验 V3 不变式，返回违规描述数组（空=合法）。测试断言 + 运行时自检用。不变式：
 * - SplitNode.children.length >= 2；LeafNode.tabs.length >= 1。
 * - 同方向不嵌套（父 split 不含同方向子 split）。
 * - SplitNode.sizes 的 key 集合 == children id 集合。
 * - activeGroupId/maximized 必为树中某 leaf id 或 null。
 */
export function validateLayoutV3(layout: WorkbenchLayoutV3): string[] {
  const errors: string[] = [];
  if (layout.root === null) {
    if (layout.activeGroupId !== null) errors.push("root null but activeGroupId set");
    if (layout.maximized !== null) errors.push("root null but maximized set");
    return errors;
  }
  const leafIds = new Set(collectLeaves(layout.root).map((l) => l.id));
  if (layout.activeGroupId !== null && !leafIds.has(layout.activeGroupId)) {
    errors.push(`activeGroupId ${layout.activeGroupId} not a leaf`);
  }
  if (layout.maximized !== null && !leafIds.has(layout.maximized)) {
    errors.push(`maximized ${layout.maximized} not a leaf`);
  }
  validateNodeV3(layout.root, errors);
  return errors;
}

function validateNodeV3(node: TreeNode, errors: string[]): void {
  if (node.kind === "leaf") {
    if (node.tabs.length === 0) errors.push(`leaf ${node.id} empty tabs`);
    return;
  }
  if (node.children.length < 2) {
    errors.push(`split ${node.id} has ${node.children.length} children (< 2)`);
  }
  const ids = node.children.map((c) => c.id);
  if (new Set(ids).size !== ids.length) errors.push(`split ${node.id} duplicate child ids`);
  const childIdSet = new Set(ids);
  const sizeKeySet = new Set(Object.keys(node.sizes));
  for (const cid of childIdSet) {
    if (!sizeKeySet.has(cid)) errors.push(`split ${node.id} missing size for child ${cid}`);
  }
  for (const sk of sizeKeySet) {
    if (!childIdSet.has(sk)) errors.push(`split ${node.id} stale size key ${sk}`);
  }
  for (const child of node.children) {
    if (child.kind === "split" && child.direction === node.direction) {
      errors.push(`split ${node.id} nests same-direction split ${child.id}`);
    }
    validateNodeV3(child, errors);
  }
}

// ── 全局实例区（Stage 4 commit ④，跨项目混排）─────────────────────────────────

/** 全局实例区候选：聚合所有项目活跃实例 + 排序/展示所需字段。 */
export type GlobalInstanceCandidate = {
  ref: SessionPanelRef;
  /** agent=5 态 turn 状态（OSC 7501 对齐）；terminal=进程三态（running/closed/error）。
   *  两联合有交集（closed/error），消费方按 type 分流语义。 */
  status: AgentSessionStatus | TerminalSessionStatus;
  type: "agent" | "terminal";
  /** 实例显示名（移动全局列表行 / 全局面板标题）。 */
  displayName: string;
  /** agent provider（terminal 无）。 */
  provider?: AgentProvider;
  /** 运行形态（仅 agent 会话携带；缺省 chat）。terminal 原生会话无此字段。 */
  mode?: AgentSessionMode;
  /** 最后活动时间（卡片 activity meta，ISO；来自 session.updatedAt）。 */
  updatedAt?: string;
  /** 创建时间（卡片 activity meta fallback；AgentSession 有，terminal 无）。 */
  createdAt?: string;
  /** 卡片第二行（agent=lastAssistantMessage / terminal=lastCommand）；缺失则卡片不显第二行。 */
  subtitle?: string;
  /** 人的「这件事办完了」时刻（settle，2026-11-13）；缺省 = 未了结。列表分流谓词见
   *  shell-primitives 的 isSettledView（settledAt && !running 才归「已了结」组）。 */
  settledAt?: string;
};

/**
 * 全局实例区铺开排序（设计文档 §4）：5 态分级 blocked（等审批，最需用户介入）>
 * error > working（进行中）> idle/done（静息/结果）> terminal。最需要关注的实例排最前。
 * 稳定排序（同 rank 保持聚合顺序，即项目次序 → sessions 次序）。纯函数，便于测试。
 */
export function rankGlobalInstances(candidates: GlobalInstanceCandidate[]): SessionPanelRef[] {
  const rank = (candidate: GlobalInstanceCandidate): number => {
    if (candidate.type === "terminal") return 4;
    switch (candidate.status) {
      case "blocked":
        return 0;
      case "error":
        return 1;
      case "working":
        return 2;
      default:
        return 3;
    }
  };
  return [...candidates]
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => rank(a.candidate) - rank(b.candidate) || a.index - b.index)
    .map((entry) => entry.candidate.ref);
}

/**
 * 全局候选 + 项目名分组合并（融合视图分段）：以 projectNames 列表为主序，无实例项目 candidates=[]。
 * 纯函数，AllSessionsGroupedList 用（global 跨项目分组 + 无实例项目空状态）。
 * 组顺序 = projectNames 顺序（listProjects 返回顺序，稳定）。
 */
export type ProjectGroup = {
  projectName: string;
  candidates: GlobalInstanceCandidate[];
};
export function mergeProjectsWithCandidates(
  projectNames: string[],
  candidates: GlobalInstanceCandidate[],
): ProjectGroup[] {
  const byProject = new Map<string, GlobalInstanceCandidate[]>();
  for (const candidate of candidates) {
    const name = candidate.ref.projectName;
    const arr = byProject.get(name);
    if (arr) arr.push(candidate);
    else byProject.set(name, [candidate]);
  }
  return projectNames.map((name) => ({
    candidates: byProject.get(name) ?? [],
    projectName: name,
  }));
}

// ── 布局 atom（V4 单一 layout，VSCode 式跨 scope 稳定；localStorage 持久化 + V1→V2→V3-state→V4 链式迁移）─────────

/** 旧 atom key：V1（panels/newRows）+ V2（group+tab 规则行）+ V3-state（按 scope 分库 {project,global}），
 *  均为迁移源。V4 单一 layout 跨 scope 稳定，迁移时取 V3-state.global 作单一 layout。 */
const LEGACY_WORKBENCH_LAYOUT_KEY = "workbenchLayout";
const LEGACY_WORKBENCH_LAYOUT_V2_KEY = "workbenchLayoutV2";
const LEGACY_WORKBENCH_LAYOUT_V3_KEY = "workbenchLayoutV3";

/**
 * 全部作用域的布局 state（V3-state，迁移源/中间态）。`project` 按项目名分键（切项目恢复各自布局），
 * `global` 单份（跨项目混排）。**V4 单一 layout 后 atom 不再存此结构**——仅作为 V2/V1 迁移中间产物，
 * 取 `global` 作单一 layout（migrateV3StateToSingleLayout）。
 */
export type WorkbenchLayoutState = {
  project: Record<string, WorkbenchLayoutV3>;
  global: WorkbenchLayoutV3;
};

/** V2 state（每作用域 group+tab 规则行）→ V3 state（每作用域 n 叉树），迁移链中间态。 */
function migrateLayoutStateV2ToV3(v2: {
  project: Record<string, WorkbenchLayoutV2>;
  global: WorkbenchLayoutV2;
}): WorkbenchLayoutState {
  const project: Record<string, WorkbenchLayoutV3> = {};
  for (const [k, v] of Object.entries(v2.project)) {
    project[k] = migrateV2ToV3(v);
  }
  return { project, global: migrateV2ToV3(v2.global) };
}

/** V1 state（每作用域旧 4 字段 layout）→ V3 state（migrateLegacyLayout → migrateV2ToV3）。 */
function migrateLayoutState(legacy: {
  project: Record<string, WorkbenchLayout>;
  global: WorkbenchLayout;
}): WorkbenchLayoutState {
  const project: Record<string, WorkbenchLayoutV3> = {};
  for (const [k, v] of Object.entries(legacy.project)) {
    project[k] = migrateV2ToV3(migrateLegacyLayout(v));
  }
  return { project, global: migrateV2ToV3(migrateLegacyLayout(legacy.global)) };
}

/** V3-state（按 scope 分库）→ V4 单一 layout：取 global 作单一 layout（VSCode 式跨 scope 稳定）。 */
function migrateV3StateToSingleLayout(state: WorkbenchLayoutState): WorkbenchLayoutV3 {
  return state.global;
}

/** 规范化单作用域 V3 布局：遍历树给 leaf.tabs 的 ref 补 kind（localStorage 兼容）。 */
function normalizeLayoutV3(layout: WorkbenchLayoutV3): WorkbenchLayoutV3 {
  if (!layout.root) return layout;
  return { ...layout, root: normalizeTree(layout.root) };
}

/**
 * 第八轮一次性迁移标记：V4 存量布局中的 skill tab 来自旧「全局插件详情开 tab」机制（2026-08-16
 * 范式，第八轮已退役为 pluginView 深度页，§6.12h）——旧机制下 /plugins/skill/$ 无差别写 layout
 * 且不参与 stale prune，多端累积成「工作台多了几个 tab」。迁移 = 首次读 V4 布局时剥离全部
 * skill tab 并写回（pluginmcp 已由 normalizeRef 永久剔除兜底），标记 key 防重入；新机制下
 * project scope 的 skill tab 在标记写入后正常持久化，不受影响。
 */
const WORKBENCH_LAYOUT_V4_PLUGIN_TAB_CLEAN_KEY = "workbenchLayoutV4PluginTabCleaned";

function stripLegacyPluginSkillTabs(layout: WorkbenchLayoutV3): WorkbenchLayoutV3 {
  if (!layout.root) return layout;
  const strip = (node: TreeNode): TreeNode =>
    node.kind === "leaf"
      ? { ...node, tabs: node.tabs.filter((t) => t.kind !== "skill") }
      : { ...node, children: node.children.map(strip) };
  return { ...layout, root: strip(layout.root) };
}

/** 递归遍历 TreeNode，规范化所有 leaf 的 tabs（split 节点不含 ref）；normalizeRef 返 null
 *  （瞬态 render tab）→ 从持久化恢复中剔除。 */
function normalizeTree(node: TreeNode): TreeNode {
  if (node.kind === "leaf")
    return {
      ...node,
      tabs: node.tabs.map(normalizeRef).filter((t): t is WorkbenchPanelRef => t !== null),
    };
  return { ...node, children: node.children.map(normalizeTree) };
}

/**
 * 真机复验反馈①（2026-10-06）：中栏分组 [最大化] 退役（GroupHeader UI 链已删）。存量持久化
 * maximized 在读取侧归零（含 V1/V2/V3 迁移路径——迁移分支透传 maximized，只 clamp V4 raw
 * 分支会让迁移用户当次独占无入口退出）——防已独占用户困死。
 */
const stripMaximized = (layout: WorkbenchLayoutV3): WorkbenchLayoutV3 => ({
  ...layout,
  maximized: null,
});

/**
 * 自定义 storage 实现迁移链：读 V4 key（"workbenchLayoutV4"，单一 layout），不存在则按
 * V3-state → V2 → V1 回溯，各取 global 作单一 layout。四分支：① 有 V4 直返；② 有 V3-state 无 V4
 * → migrateV3StateToSingleLayout（取 global）→ 写 V4 删 V3-state；③ 有 V2 无 V3-state/V4
 * → migrateLayoutStateV2ToV3 → 取 global → 写 V4 删 V2；④ 有 V1 无 V2/V3-state/V4
 * → migrateLayoutState（V1→V2→V3-state）→ 取 global → 写 V4 删 V1。结构匹配 jotai 的
 * SyncStorage<Value>（getItem 返 Value、用 initialValue 兜底），让 atomWithStorage 选中 sync 重载
 * → atom 类型窄化为 WritableAtom<WorkbenchLayoutV3>（非 Promise），下游 layout.root 取值不报错；
 * 不用 createJSONStorage（其返回 `Storage<T> | AsyncStorage<T>` 联合，atom 值含 Promise）。SSR（无
 * localStorage）getItem 返 initialValue（atom 用初始值 hydration）。迁移后 V4 存在，后续读取走
 * 首分支不再迁移。layout 持久化跨刷新恢复（设计 §7.6）；V4 单一 layout 跨 scope 稳定（VSCode 式，
 * 见 docs/design-v1/workbench-layout-fix.md）。
 */
const workbenchLayoutStorage = {
  getItem: (key: string, initialValue: WorkbenchLayoutV3): WorkbenchLayoutV3 => {
    if (typeof localStorage === "undefined") return initialValue;
    const raw = localStorage.getItem(key);
    if (raw) {
      try {
        let layout = normalizeLayoutV3(JSON.parse(raw) as WorkbenchLayoutV3);
        if (!localStorage.getItem(WORKBENCH_LAYOUT_V4_PLUGIN_TAB_CLEAN_KEY)) {
          layout = stripLegacyPluginSkillTabs(layout);
          localStorage.setItem(key, JSON.stringify(layout));
          localStorage.setItem(WORKBENCH_LAYOUT_V4_PLUGIN_TAB_CLEAN_KEY, "1");
        }
        // 真机复验反馈①（2026-10-06）：中栏分组 [最大化] 退役（GroupHeader UI 链已删），存量
        // 持久化 maximized 在读取侧归零并写回——否则已独占用户无入口退出（困死）。
        if (layout.maximized !== null) {
          layout = stripMaximized(layout);
          localStorage.setItem(key, JSON.stringify(layout));
        }
        return layout;
      } catch {
        return initialValue;
      }
    }
    const v3StateRaw = localStorage.getItem(LEGACY_WORKBENCH_LAYOUT_V3_KEY);
    if (v3StateRaw) {
      try {
        const single = stripMaximized(
          normalizeLayoutV3(
            migrateV3StateToSingleLayout(JSON.parse(v3StateRaw) as WorkbenchLayoutState),
          ),
        );
        localStorage.setItem(key, JSON.stringify(single));
        localStorage.removeItem(LEGACY_WORKBENCH_LAYOUT_V3_KEY);
        return single;
      } catch {
        return initialValue;
      }
    }
    const v2Raw = localStorage.getItem(LEGACY_WORKBENCH_LAYOUT_V2_KEY);
    if (v2Raw) {
      try {
        const single = stripMaximized(
          normalizeLayoutV3(
            migrateV3StateToSingleLayout(migrateLayoutStateV2ToV3(JSON.parse(v2Raw))),
          ),
        );
        localStorage.setItem(key, JSON.stringify(single));
        localStorage.removeItem(LEGACY_WORKBENCH_LAYOUT_V2_KEY);
        return single;
      } catch {
        return initialValue;
      }
    }
    const v1Raw = localStorage.getItem(LEGACY_WORKBENCH_LAYOUT_KEY);
    if (!v1Raw) return initialValue;
    try {
      const single = stripMaximized(
        normalizeLayoutV3(migrateV3StateToSingleLayout(migrateLayoutState(JSON.parse(v1Raw)))),
      );
      localStorage.setItem(key, JSON.stringify(single));
      localStorage.removeItem(LEGACY_WORKBENCH_LAYOUT_KEY);
      return single;
    } catch {
      return initialValue;
    }
  },
  setItem: (key: string, value: WorkbenchLayoutV3): void => {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  },
  removeItem: (key: string): void => {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(key);
  },
};

export const workbenchLayoutAtom = atomWithStorage<WorkbenchLayoutV3>(
  "workbenchLayoutV4",
  EMPTY_WORKBENCH_LAYOUT_V3,
  workbenchLayoutStorage,
);

/**
 * ⌘N（新建实例）→ side 实例组头 plus 的创建菜单受控开合（§6.12k）。
 * 会话级 atom（不持久化）：快捷键 handler set true，菜单 onOpenChange(false) 归零。
 * CreateSessionBar（EmptyInstanceArea 唯一调用点）不接 atom，保持非受控。
 */
export const workbenchCreateMenuOpenAtom = atom(false);

/**
 * ⌘R（重连，断线时）请求信号：sessionId → 递增计数。快捷键 handler 对当前聚焦 session
 * 递增；SessionDetail effect 监听自己 sessionId 的计数变化，且仅 connectionStatus === "error"
 * 时消费（bump reconnectKey 重连）——未断线按 ⌘R 不打断现有 WS。
 */
export const workbenchReconnectRequestAtom = atom<Record<string, number>>({});
/** ⌘F（spec §10.2）聚焦全局文件页搜索框（10m pin④）：计数器信号，消费方 effect 监听递增
 * 即 focus input。无 per-target 维度（全局文件页单实例），纯计数即可。 */
export const workbenchFilesSearchFocusRequestAtom = atom(0);

/**
 * 读写 workbench 布局（V4 单一 layout，VSCode 式跨 scope 稳定）。中栏 group+tab 跨项目切换稳定不动，
 * 接受「项目 A 的实例 tab 在项目 B 中栏也可见」（VSCode 语义）。写：`update(fn)` 直接改单一 layout。
 */
export function useWorkbenchLayout() {
  const [layout, setState] = useAtom(workbenchLayoutAtom);
  // useCallback：update 被大量 useCallback/effect deps 依赖（§6.86），Jotai setState 引用稳定。
  const update = useCallback(
    (fn: (layout: WorkbenchLayoutV3) => WorkbenchLayoutV3) => setState(fn),
    [setState],
  );
  return [layout, update] as const;
}

// ── 实例名 sidecar 记忆（tab 首帧免闪 id，第三层兜底）─────────────────────────
// 刷新后 layout（workbenchLayoutV4）恢复打开的 tab 但只有 sessionId——detail query 与
// 列表缓存都未热时 tab 只能 fallback id 片段。本 atom 按 sessionId 记一份
// {name, type, mode}（atomWithLocalOnlyStorage，不跨窗口广播）：usePanelMeta /
// AgentPanelRouterInner 拿到权威数据（detail/列表缓存）时写回，全 miss 时读它兜底。
// 改名/关实例后 entry 过期，下次权威数据到达即覆盖或（关闭后 tab 被 prune）不再读取，
// 自愈无需 GC。不存 provider：v1.5 批 7 会话类型图标统一后（spec §6.2），marker 只按
// type 分档。
export type InstanceNameEntry = {
  name: string;
  type: "agent" | "terminal";
  /** 运行形态记忆（双模式）：首载骨架按它分派——terminal 会话冷启动（后台恢复/深链）
   *  直接显终端连接态，不再先闪聊天骨架。缺省 = chat（与 metadata 缺省同口径）。 */
  mode?: AgentSessionMode;
};

export type InstanceNameMemo = Record<string, InstanceNameEntry>;

export const instanceNameMemoAtom = atomWithLocalOnlyStorage<InstanceNameMemo>(
  "instanceNameMemo",
  {},
);

// ── render tab（聊天流 ```html 代码块「渲染」的工作台落点）────────────────────
// 瞬态：内容存内存（刷新即失，normalizeRef 已在持久化恢复时剔除 render tab），无 URL 路由
// ——focusId 停留原 session，刷新后 tab 消失、回原 session 自洽。
export const workbenchRenderContentAtom = atom<Record<string, string>>({});

/** 打开一个 render tab：生成随机 id → 写内容 atom → ensureTabOpenLeaf。桌面/移动共用。 */
export function useOpenRenderTab() {
  const setLayout = useSetAtom(workbenchLayoutAtom);
  const setContents = useSetAtom(workbenchRenderContentAtom);
  return useCallback(
    (html: string) => {
      const id = `render_${crypto.randomUUID()}`;
      setContents((prev) => ({ ...prev, [id]: html }));
      setLayout((prev) => ensureTabOpenLeaf(prev, { kind: "render", id }));
    },
    [setLayout, setContents],
  );
}
