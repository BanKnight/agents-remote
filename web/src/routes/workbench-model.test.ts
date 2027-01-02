import { expect, test } from "bun:test";
import {
  EMPTY_WORKBENCH_LAYOUT,
  EMPTY_WORKBENCH_LAYOUT_V2,
  EMPTY_WORKBENCH_LAYOUT_V3,
  WORKBENCH_PANEL_DEFAULT_FLEX,
  WORKBENCH_PANEL_MIN_FLEX,
  type LeafNode,
  type SplitDirection,
  type SplitNode,
  type TreeNode,
  type WorkbenchGroup,
  type WorkbenchLayout,
  type WorkbenchLayoutV2,
  type WorkbenchLayoutV3,
  activeTabRefLeaf,
  activateGroup,
  addTabToLeaf,
  BASE_PANEL_TABS,
  createLeaf,
  deriveGroupRows,
  deriveWorkbenchRouteContext,
  deriveZone,
  dropIntoLeaf,
  ensureTabOpenLeaf,
  findLeafBySessionId,
  focusedGroupId,
  findTabRefLeaf,
  inferSessionTypeFromId,
  isFilePushPreview,
  isSessionFocusId,
  mergeProjectsWithCandidates,
  migrateLegacyLayout,
  migrateV2ToV3,
  normalizeRef,
  parseSkillTabId,
  parseWorkbenchScope,
  projectTabStrip,
  rankGlobalInstances,
  removeLeaf,
  removeTabFromLeaf,
  resizeSplitChildren,
  setActiveTabInLeaf,
  splitFilePath,
  splitLeafWithActiveTab,
  stickyWorkbenchSearch,
  tabIdOf,
  tabProjectName,
  validateLayoutV3,
  validateWorkbenchSearch,
  withBasePanelTabs,
  workbenchPath,
} from "./workbench-model";

const ref = (projectName: string, sessionId: string) => ({
  kind: "session" as const,
  projectName,
  sessionId,
});

test("parseWorkbenchScope: global literal vs project key", () => {
  expect(parseWorkbenchScope("global")).toEqual({ kind: "global" });
  expect(parseWorkbenchScope("my-proj")).toEqual({ kind: "project", key: "my-proj" });
});

test("workbenchPath encodes scope + optional focusId", () => {
  // global scope URL = /projects（决策 22 重命名，项目总览语义）；project scope = /projects/$key。
  expect(workbenchPath({ kind: "global" })).toBe("/projects");
  expect(workbenchPath({ kind: "global" }, "agent_1")).toBe("/projects/session/agent_1");
  expect(workbenchPath({ kind: "project", key: "my proj" })).toBe("/projects/my%20proj");
  expect(workbenchPath({ kind: "project", key: "my proj" }, "agent_1")).toBe(
    "/projects/my%20proj/session/agent_1",
  );
});

test("inferSessionTypeFromId reads agent_/terminal_ prefix", () => {
  expect(inferSessionTypeFromId("agent_abc")).toBe("agent");
  expect(inferSessionTypeFromId("terminal_abc")).toBe("terminal");
  expect(inferSessionTypeFromId("unknown_abc")).toBeUndefined();
});

test("tabIdOf: session/file/git/skill 各 kind 编码（skill = skill_${projectName}/${name}）", () => {
  expect(tabIdOf(ref("p", "a"))).toBe("a");
  expect(tabIdOf({ kind: "file", path: "p1/src/index.ts" })).toBe("file_p1/src/index.ts");
  expect(tabIdOf({ kind: "git", projectName: "p1", scope: "worktree", path: "a.ts" })).toBe(
    "git_worktree/a.ts",
  );
  // skill tab：tabId = skill_${projectName}/${name}（项目段进 id——项目/全局可能同名，须自包含 scope）
  expect(tabIdOf({ kind: "skill", projectName: "p1", name: "tdd" })).toBe("skill_p1/tdd");
});

test("parseSkillTabId: skill_${projectName}/${name} → { projectName, name }；非 skill/旧格式 → null", () => {
  expect(parseSkillTabId("skill_p1/tdd")).toEqual({ projectName: "p1", name: "tdd" });
  expect(parseSkillTabId("skill_demo/my-skill")).toEqual({ projectName: "demo", name: "my-skill" });
  // 旧格式（无项目段，2026-10-24 前持久化的 skill tab）→ null
  expect(parseSkillTabId("skill_tdd")).toBeNull();
  // 非 skill tabId（session/file/git）→ null
  expect(parseSkillTabId("agent_abc")).toBeNull();
  expect(parseSkillTabId("file_p1/src/index.ts")).toBeNull();
  expect(parseSkillTabId("git_worktree/a.ts")).toBeNull();
});

test("isSessionFocusId: session focus 正例 + 前缀/字面量排除族（与 focus effect 分流同源）", () => {
  // 正例：session tab 的 tabId === sessionId（无前缀，V3 多态基石）。
  expect(isSessionFocusId("agent_a")).toBe(true);
  expect(isSessionFocusId("uuid-aaaa")).toBe(true);
  // 字面量排除：L3 字面量 focusId（git history/branches）。
  expect(isSessionFocusId("githistory")).toBe(false);
  expect(isSessionFocusId("gitbranches")).toBe(false);
  // 前缀排除：L3 gitcommit_/wiki_ 与 file_/skill_/git_ 前缀族。
  expect(isSessionFocusId("gitcommit_abc123")).toBe(false);
  expect(isSessionFocusId("wiki_home")).toBe(false);
  expect(isSessionFocusId("file_p1/src/index.ts")).toBe(false);
  expect(isSessionFocusId("skill_p1/tdd")).toBe(false);
  expect(isSessionFocusId("git_worktree/a.ts")).toBe(false);
  // gitcmp_ 前缀（compare 模式 git tab）同为排除（与 focus effect 分流判定一致）。
  expect(isSessionFocusId("gitcmp_main~feat/a.ts")).toBe(false);
});

test("validateWorkbenchSearch whitelists rightTab, omits key otherwise", () => {
  expect(validateWorkbenchSearch({ rightTab: "files" })).toEqual({ rightTab: "files" });
  expect(validateWorkbenchSearch({ rightTab: "git" })).toEqual({ rightTab: "git" });
  // pages 平级接入后为合法深链值（2026-11-07；history 保持白名单外）。
  expect(validateWorkbenchSearch({ rightTab: "pages" })).toEqual({ rightTab: "pages" });
  expect(validateWorkbenchSearch({ rightTab: "nope" })).toEqual({});
  expect(validateWorkbenchSearch({})).toEqual({});
});

// mode 维已随全局聊天退役整维拆除：旧 ?mode=chat 深链须被白名单丢弃落默认 agent 态（反向锁）。
test("validateWorkbenchSearch drops retired mode key (?mode=chat falls back to default)", () => {
  expect(validateWorkbenchSearch({ mode: "agent" })).toEqual({});
  expect(validateWorkbenchSearch({ mode: "chat" })).toEqual({});
  expect(validateWorkbenchSearch({ mode: "nope" })).toEqual({});
  expect(validateWorkbenchSearch({ mode: "chat", tab: "overview" })).toEqual({
    tab: "overview",
  });
});

// deriveWorkbenchRouteContext 只读 leaf match 的 fullPath/params/search，故测试用最小化 stub。
const routeLeaf = (
  fullPath: string,
  params: Record<string, string | undefined>,
  search: object = {},
) => ({ fullPath, params, search }) as unknown as Parameters<typeof deriveWorkbenchRouteContext>[0];

test("deriveWorkbenchRouteContext: global 路由（/ 和 /projects）→ scope global 无 focus + leftMode auto（活动栏 [项目] 入口强制）", () => {
  expect(deriveWorkbenchRouteContext(routeLeaf("/", {}))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    leftMode: "auto",
  });
  expect(deriveWorkbenchRouteContext(routeLeaf("/projects", {}))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    leftMode: "auto",
  });
  // 透传 leftMode=files 仍被强制 auto 覆盖（leftMode 放 ...s 后，覆盖 search 残留）
  expect(deriveWorkbenchRouteContext(routeLeaf("/projects", {}, { leftMode: "files" }))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    leftMode: "auto",
  });
});

test("deriveWorkbenchRouteContext: global focus /projects/session/$id → focusId=id", () => {
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/projects/session/$id", { id: "agent_abc" })),
  ).toEqual({
    scope: { kind: "global" },
    focusId: "agent_abc",
  });
});

// 全局聊天退役后：原 chat focus 不再有兜底派生——focusId 原样透传，无 mode 字段产出。
// 注：derive 读的 search 是 validator 白名单产物（mode 维已不在白名单内，见
// validateWorkbenchSearch 反向锁）——stub 直喂 raw search 时 ...s 原样透传是既有契约。
// leftMode 保留不派生层兜底语义（§6.12k review #4）：
// undefined = auto 语义由渲染层解构默认承担，显式化会被 raw search 直传写回 URL；显式透传原样保留。
test("deriveWorkbenchRouteContext: session focus 透传（退役 mode 维，无 chat 兜底）", () => {
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/projects/session/$id", { id: "agent_abc" })),
  ).toEqual({ scope: { kind: "global" }, focusId: "agent_abc" });
  // leftMode 不派生层兜底；显式透传原样保留。
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/projects/session/$id", { id: "agent_abc" }, { leftMode: "files" }),
    ),
  ).toEqual({ scope: { kind: "global" }, focusId: "agent_abc", leftMode: "files" });
});

test("stickyWorkbenchSearch: 全正交维合并 + 默认值省略（URL 即真相约定）", () => {
  // 全维度非默认 → 全写键。
  expect(stickyWorkbenchSearch({ rightTab: "git", tab: "files", leftMode: "files" })).toEqual({
    rightTab: "git",
    tab: "files",
    leftMode: "files",
  });
  // 默认值（leftMode=auto）与 undefined 省略 → 键不写（URL 省略 = 默认/回退记忆）。
  expect(stickyWorkbenchSearch({ rightTab: undefined, tab: undefined, leftMode: "auto" })).toEqual(
    {},
  );
  expect(stickyWorkbenchSearch({})).toEqual({});
  // 部分透传：只带非默认维。
  expect(stickyWorkbenchSearch({ tab: "overview" })).toEqual({ tab: "overview" });
});

test("deriveWorkbenchRouteContext: project scope /projects/$key → scope project", () => {
  expect(deriveWorkbenchRouteContext(routeLeaf("/projects/$key", { key: "myproj" }))).toEqual({
    scope: { kind: "project", key: "myproj" },
    focusId: undefined,
  });
});

test("deriveWorkbenchRouteContext: project focus /projects/$key/session/$id", () => {
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/projects/$key/session/$id", { key: "p1", id: "agent_x" }),
    ),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: "agent_x" });
});

test("deriveWorkbenchRouteContext: project file focus 编码 file_${全路径}（key/splat 拼项目名前缀）", () => {
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/projects/$key/file/$", { key: "p1", _splat: "src/index.ts" }),
    ),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: "file_p1/src/index.ts" });
  // encoded %20 还原为空格
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/projects/$key/file/$", { key: "p1", _splat: "a%20b.ts" }),
    ),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: "file_p1/a b.ts" });
  // 空 splat → 无 focus
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/projects/$key/file/$", { key: "p1", _splat: "" })),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: undefined });
});

test("deriveWorkbenchRouteContext: global file focus /files/file/$ → scope global + leftMode 继承 search（粘性透传）", () => {
  // _splat = 全路径（含项目名前缀），focusId = file_${fullPath}，与 /projects/$key/file/$ 同一文件去重。
  // leftMode 不再强制 files，改继承 search：无 search → 无 leftMode（默认 auto，左栏项目列表）。
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/files/file/$", { _splat: "p1/src/index.ts" })),
  ).toEqual({ scope: { kind: "global" }, focusId: "file_p1/src/index.ts" });
  // 空 splat → 无 focus
  expect(deriveWorkbenchRouteContext(routeLeaf("/files/file/$", { _splat: "" }))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
  });
  // 透传 leftMode=files（从 /files 进来）→ leftMode files（左栏保文件树）
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/files/file/$", { _splat: "p1/src/index.ts" }, { leftMode: "files" }),
    ),
  ).toEqual({ scope: { kind: "global" }, focusId: "file_p1/src/index.ts", leftMode: "files" });
  // 透传 leftMode=auto（从 /projects 进来）→ 显式 auto（左栏保项目列表）
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/files/file/$", { _splat: "p1/src/index.ts" }, { leftMode: "auto" }),
    ),
  ).toEqual({ scope: { kind: "global" }, focusId: "file_p1/src/index.ts", leftMode: "auto" });
});

test("deriveWorkbenchRouteContext: /files 全局文件总览 → scope global + leftMode files + 无 focus（review 收口）", () => {
  // /files（无 focus）= 全局文件树整页（review 收口后进 layout）；scope=global + leftMode="files"
  // 区分于 /projects（项目总览，leftMode 默认 auto）。移动端 MobileWorkbench 据此分流 MobileFilesOverview。
  expect(deriveWorkbenchRouteContext(routeLeaf("/files", {}))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    leftMode: "files",
  });
});

test("deriveWorkbenchRouteContext: 全局 skill 详情 /plugins/skill/$ → pluginView 深度页（无 focusId，不进 tab 体系）", () => {
  // 第八轮迁移（§6.12h）：focusId=skill_ 开 tab 范式退役——splat → pluginName，
  // leftMode 强制 plugins（deep link 无 leftMode 也渲染插件域详情）。
  expect(deriveWorkbenchRouteContext(routeLeaf("/plugins/skill/$", { _splat: "tdd" }))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "skill",
    pluginName: "tdd",
    leftMode: "plugins",
  });
  // 空 splat → 无 pluginName（pluginView 仍 skill，渲染层兜底）
  expect(deriveWorkbenchRouteContext(routeLeaf("/plugins/skill/$", { _splat: "" }))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "skill",
    pluginName: undefined,
    leftMode: "plugins",
  });
  // search 透传值不覆盖强制的 leftMode（derive 层 ...s 后覆盖）
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/plugins/skill/$", { _splat: "tdd" }, { leftMode: "files" }),
    ),
  ).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "skill",
    pluginName: "tdd",
    leftMode: "plugins",
  });
  // ?pluginProject=<项目名>：项目段技能详情（同页，数据走项目 API）；scope 仍 global
  //（详情页非工作台 tab 体系，返回回插件页）。
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/plugins/skill/$", { _splat: "tdd" }, { pluginProject: "p1" }),
    ),
  ).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "skill",
    pluginName: "tdd",
    pluginProject: "p1",
    leftMode: "plugins",
  });
  // 空串不收（白名单只收非空字符串）→ 无 pluginProject 键
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/plugins/skill/$", { _splat: "tdd" }, { pluginProject: "" }),
    ),
  ).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "skill",
    pluginName: "tdd",
    leftMode: "plugins",
  });
});

test("deriveWorkbenchRouteContext: 全局 MCP 详情 /plugins/mcp/$ → pluginView 深度页（无 focusId）", () => {
  expect(deriveWorkbenchRouteContext(routeLeaf("/plugins/mcp/$", { _splat: "sentry" }))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "mcp",
    pluginName: "sentry",
    leftMode: "plugins",
  });
  expect(deriveWorkbenchRouteContext(routeLeaf("/plugins/mcp/$", { _splat: "" }))).toEqual({
    scope: { kind: "global" },
    focusId: undefined,
    pluginView: "mcp",
    pluginName: undefined,
    leftMode: "plugins",
  });
});

test("splitFilePath: 全路径拆 projectName + 项目相对路径", () => {
  expect(splitFilePath("p1/src/index.ts")).toEqual({ projectName: "p1", path: "src/index.ts" });
  expect(splitFilePath("demo/README.md")).toEqual({ projectName: "demo", path: "README.md" });
  // 无 /（异常降级）：projectName=全串，path 空
  expect(splitFilePath("demo")).toEqual({ projectName: "demo", path: "" });
});

test("deriveWorkbenchRouteContext: git focus 编码 git_${scope}/${path}，gitScope 默认 worktree", () => {
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/projects/$key/git/$", { key: "p1", _splat: "a.ts" })),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: "git_worktree/a.ts" });
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/projects/$key/git/$", { key: "p1", _splat: "a.ts" }, { gitScope: "staged" }),
    ),
  ).toEqual({
    scope: { kind: "project", key: "p1" },
    focusId: "git_staged/a.ts",
    gitScope: "staged",
  });
});

test("deriveWorkbenchRouteContext: project skill focus /projects/$key/skill/$ → scope project + focusId=skill_${key}/${name}（移动 tab 带）", () => {
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/projects/$key/skill/$", { key: "p1", _splat: "tdd" })),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: "skill_p1/tdd" });
  // 空 splat → 无 focus（对标 /plugins/skill/$ 边界）
  expect(
    deriveWorkbenchRouteContext(routeLeaf("/projects/$key/skill/$", { key: "p1", _splat: "" })),
  ).toEqual({ scope: { kind: "project", key: "p1" }, focusId: undefined });
});

test("deriveWorkbenchRouteContext: search 透传 rightTab/tab/gitScope", () => {
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf("/projects/$key", { key: "p1" }, { rightTab: "files", tab: "history" }),
    ),
  ).toEqual({
    scope: { kind: "project", key: "p1" },
    focusId: undefined,
    rightTab: "files",
    tab: "history",
  });
});

const candidate = (
  project: string,
  sessionId: string,
  status: string,
  type: "agent" | "terminal",
) => ({ ref: ref(project, sessionId), status, type });

test("rankGlobalInstances: blocked > error > working > idle > terminal", () => {
  const ranked = rankGlobalInstances([
    candidate("p", "term1", "running", "terminal"),
    candidate("p", "agent-working", "working", "agent"),
    candidate("p", "agent-idle", "idle", "agent"),
    candidate("p", "agent-error", "error", "agent"),
    candidate("p", "agent-blocked", "blocked", "agent"),
  ]);
  expect(ranked.map((r) => r.sessionId)).toEqual([
    "agent-blocked",
    "agent-error",
    "agent-working",
    "agent-idle",
    "term1",
  ]);
});

test("rankGlobalInstances: 同 rank 保持聚合原序（稳定）", () => {
  const ranked = rankGlobalInstances([
    candidate("p1", "a1", "working", "agent"),
    candidate("p2", "a2", "working", "agent"),
    candidate("p1", "a3", "working", "agent"),
  ]);
  expect(ranked.map((r) => r.sessionId)).toEqual(["a1", "a2", "a3"]);
});

test("mergeProjectsWithCandidates: 以 projectNames 主序分段，含空项目（融合视图）", () => {
  const groups = mergeProjectsWithCandidates(
    ["p1", "empty", "p2"],
    [candidate("p2", "a1", "running", "agent"), candidate("p1", "a2", "running", "agent")],
  );
  expect(groups.map((g) => g.projectName)).toEqual(["p1", "empty", "p2"]);
  expect(groups[0].candidates.map((c) => c.ref.sessionId)).toEqual(["a2"]);
  expect(groups[1].candidates).toEqual([]);
  expect(groups[2].candidates.map((c) => c.ref.sessionId)).toEqual(["a1"]);
});

// ── deriveZone（§7.2 5 zone：边缘 15% + 中心 70%，上下优先于左右）──────────────

const rect = (width: number, height: number, left = 0, top = 0) => ({ width, height, left, top });

test("deriveZone: 中心 70% → center", () => {
  expect(deriveZone(rect(100, 100), 50, 50)).toBe("center");
  expect(deriveZone(rect(100, 100), 20, 20)).toBe("center"); // 20% > 15%
  expect(deriveZone(rect(100, 100), 80, 80)).toBe("center");
});

test("deriveZone: 上边缘 < 15% → up", () => {
  expect(deriveZone(rect(100, 100), 50, 5)).toBe("up");
  expect(deriveZone(rect(100, 100), 50, 14)).toBe("up");
});

test("deriveZone: 下边缘 > 85% → down", () => {
  expect(deriveZone(rect(100, 100), 50, 95)).toBe("down");
  expect(deriveZone(rect(100, 100), 50, 86)).toBe("down");
});

test("deriveZone: 左边缘 < 15% → left（中段高度）", () => {
  expect(deriveZone(rect(100, 100), 5, 50)).toBe("left");
  expect(deriveZone(rect(100, 100), 14, 50)).toBe("left");
});

test("deriveZone: 右边缘 > 85% → right（中段高度）", () => {
  expect(deriveZone(rect(100, 100), 95, 50)).toBe("right");
  expect(deriveZone(rect(100, 100), 86, 50)).toBe("right");
});

test("deriveZone: 上下优先于左右（角落归上/下）", () => {
  // 左上角（relX<0.15, relY<0.15）→ up（先判 up/down）
  expect(deriveZone(rect(100, 100), 5, 5)).toBe("up");
  // 右下角（relX>0.85, relY>0.85）→ down
  expect(deriveZone(rect(100, 100), 95, 95)).toBe("down");
  // 左下角（relX<0.15, relY>0.85）→ down
  expect(deriveZone(rect(100, 100), 5, 95)).toBe("down");
});

test("deriveZone: 指针在 rect 外 → null", () => {
  expect(deriveZone(rect(100, 100), -1, 50)).toBeNull();
  expect(deriveZone(rect(100, 100), 101, 50)).toBeNull();
  expect(deriveZone(rect(100, 100), 50, -1)).toBeNull();
  expect(deriveZone(rect(100, 100), 50, 101)).toBeNull();
});

test("deriveZone: zero-size rect → null（防御）", () => {
  expect(deriveZone(rect(0, 100), 0, 0)).toBeNull();
  expect(deriveZone(rect(100, 0), 0, 0)).toBeNull();
});

test("deriveZone: 偏移 rect 用绝对坐标算相对位置", () => {
  expect(deriveZone(rect(100, 100, 200, 300), 250, 305)).toBe("up"); // 中心 x，relY=5%
});

// ── group+tab 两级模型（VSCode，设计 §7.5/§7.6/§7.7）──────────────────────────

const v2 = (overrides: Partial<WorkbenchLayoutV2> = {}): WorkbenchLayoutV2 => ({
  ...EMPTY_WORKBENCH_LAYOUT_V2,
  ...overrides,
});

const grp = (id: string, sessionIds: string[], projectName = "p"): WorkbenchGroup => ({
  id,
  tabs: sessionIds.map((sid) => ref(projectName, sid)),
  activeTabId: sessionIds[0],
});

test("deriveGroupRows: flat groups 一行", () => {
  const l = v2({ groups: [grp("g1", ["a"]), grp("g2", ["b"]), grp("g3", ["c"])] });
  expect(deriveGroupRows(l)).toEqual([[grp("g1", ["a"]), grp("g2", ["b"]), grp("g3", ["c"])]]);
});

test("deriveGroupRows: newRowAfter 分行（标记的 group 之后换行）", () => {
  const l = v2({
    groups: [grp("g1", ["a"]), grp("g2", ["b"]), grp("g3", ["c"])],
    newRowAfter: ["g2"],
  });
  expect(deriveGroupRows(l)).toEqual([[grp("g1", ["a"]), grp("g2", ["b"])], [grp("g3", ["c"])]]);
});

test("deriveGroupRows: maximized 收敛到单 group 单行", () => {
  const l = v2({ groups: [grp("g1", ["a"]), grp("g2", ["b"])], maximized: "g2" });
  expect(deriveGroupRows(l)).toEqual([[grp("g2", ["b"])]]);
});

test("deriveGroupRows: maximized 不存在 → []", () => {
  const l = v2({ groups: [grp("g1", ["a"])], maximized: "zzz" });
  expect(deriveGroupRows(l)).toEqual([]);
});

test("migrateLegacyLayout: 每 panel → 1 group 1 tab；sizes 映射", () => {
  const legacy: WorkbenchLayout = {
    ...EMPTY_WORKBENCH_LAYOUT,
    panels: [ref("p", "a"), ref("p", "b")],
    sizes: { a: 2, b: 3 },
  };
  const m = migrateLegacyLayout(legacy);
  expect(m.groups.map((g) => g.id)).toEqual(["a", "b"]);
  expect(m.groups[0].tabs).toEqual([ref("p", "a")]);
  expect(m.activeGroupId).toBe("a");
  expect(m.sizes).toEqual({ a: 2, b: 3 });
  expect(m.newRowAfter).toEqual([]);
});

test("migrateLegacyLayout: newRows（自己起新行）→ newRowAfter（前一个之后换行）", () => {
  const legacy: WorkbenchLayout = {
    ...EMPTY_WORKBENCH_LAYOUT,
    panels: [ref("p", "a"), ref("p", "b"), ref("p", "c")],
    newRows: ["c"],
  };
  const m = migrateLegacyLayout(legacy);
  expect(m.newRowAfter).toEqual(["b"]);
  expect(deriveGroupRows(m).map((row) => row.map((g) => g.id))).toEqual([["a", "b"], ["c"]]);
});

test("migrateLegacyLayout: maximized sessionId → maximized groupId", () => {
  const legacy: WorkbenchLayout = {
    ...EMPTY_WORKBENCH_LAYOUT,
    panels: [ref("p", "a"), ref("p", "b")],
    maximized: "b",
  };
  expect(migrateLegacyLayout(legacy).maximized).toBe("b");
});

// ── V3 n 叉树模型（VSCode 同构，设计 §7.5/§7.6/§7.7）──────────────────────────

const leaf = (id: string, sessionIds: string[], projectName = "p"): LeafNode => ({
  kind: "leaf",
  id,
  tabs: sessionIds.map((sid) => ref(projectName, sid)),
  activeTabId: sessionIds[0],
});

const split = (
  id: string,
  direction: SplitDirection,
  children: TreeNode[],
  sizes?: Record<string, number>,
): SplitNode => ({
  kind: "split",
  id,
  direction,
  children,
  sizes: sizes ?? Object.fromEntries(children.map((c) => [c.id, WORKBENCH_PANEL_DEFAULT_FLEX])),
});

const v3 = (overrides: Partial<WorkbenchLayoutV3> = {}): WorkbenchLayoutV3 => ({
  ...EMPTY_WORKBENCH_LAYOUT_V3,
  ...overrides,
});

/** 结构摘要：leaf=(sid|sid)，split=h[...]或v[...]。newLeaf id 随机，故用 sessionId 摘要断言树形。 */
const shape = (node: TreeNode | null): string => {
  if (!node) return "null";
  if (node.kind === "leaf") return `(${node.tabs.map((t) => tabIdOf(t)).join("|")})`;
  return `${node.direction === "horizontal" ? "h" : "v"}[${node.children.map(shape).join(",")}]`;
};

/** 不变式校验：合法布局应返回 []。 */
const valid = (l: WorkbenchLayoutV3) => expect(validateLayoutV3(l)).toEqual([]);

test("createLeaf: 单 tab + activeTabId + kind=leaf", () => {
  const lf = createLeaf(ref("p", "a"), "L1");
  expect(lf.kind).toBe("leaf");
  expect(lf.id).toBe("L1");
  expect(lf.tabs).toEqual([ref("p", "a")]);
  expect(lf.activeTabId).toBe("a");
});

// ── migrateV2ToV3 ─────────────────────────────────────────────────────────────

test("migrateV2ToV3: 空 V2 → root null", () => {
  const m = migrateV2ToV3(EMPTY_WORKBENCH_LAYOUT_V2);
  expect(m.root).toBeNull();
  expect(m.activeGroupId).toBeNull();
  expect(m.maximized).toBeNull();
});

test("migrateV2ToV3: 单 group → 单 leaf root", () => {
  const m = migrateV2ToV3(v2({ groups: [grp("g1", ["a"])], activeGroupId: "g1" }));
  expect(shape(m.root)).toBe("(a)");
  expect(m.activeGroupId).toBe("g1");
});

test("migrateV2ToV3: 多 group 单行 → horizontal split", () => {
  const m = migrateV2ToV3(v2({ groups: [grp("g1", ["a"]), grp("g2", ["b"])] }));
  expect(shape(m.root)).toBe("h[(a),(b)]");
  valid(m);
});

test("migrateV2ToV3: 多行单 group → vertical split of leaves", () => {
  const m = migrateV2ToV3(
    v2({ groups: [grp("g1", ["a"]), grp("g2", ["b"])], newRowAfter: ["g1"] }),
  );
  expect(shape(m.root)).toBe("v[(a),(b)]");
  valid(m);
});

test("migrateV2ToV3: 多行多 group → vertical(horizontal, horizontal)", () => {
  const m = migrateV2ToV3(
    v2({
      groups: [grp("g1", ["a"]), grp("g2", ["b"]), grp("g3", ["c"]), grp("g4", ["d"])],
      newRowAfter: ["g2"], // [g1,g2],[g3,g4]
    }),
  );
  expect(shape(m.root)).toBe("v[h[(a),(b)],h[(c),(d)]]");
  valid(m);
});

test("migrateV2ToV3: sizes 映射 + active/maximized 直传", () => {
  const m = migrateV2ToV3(
    v2({
      groups: [grp("g1", ["a"]), grp("g2", ["b"])],
      sizes: { g1: 2, g2: 3 },
      activeGroupId: "g2",
      maximized: "g1",
    }),
  );
  expect(m.activeGroupId).toBe("g2");
  expect(m.maximized).toBe("g1");
  const root = m.root as SplitNode;
  expect(root.sizes).toEqual({ g1: 2, g2: 3 });
});

// ── validateLayoutV3 ──────────────────────────────────────────────────────────

test("validateLayoutV3: 合法布局 → []", () => {
  valid(
    v3({
      root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])], { g1: 1, g2: 1 }),
      activeGroupId: "g1",
    }),
  );
});

test("validateLayoutV3: root null + active 设置 → 违规", () => {
  expect(validateLayoutV3(v3({ root: null, activeGroupId: "x" }))).toContain(
    "root null but activeGroupId set",
  );
});

test("validateLayoutV3: split < 2 children → 违规", () => {
  const l = v3({ root: split("s", "horizontal", [leaf("g1", ["a"])]) });
  expect(validateLayoutV3(l)).toContain("split s has 1 children (< 2)");
});

test("validateLayoutV3: 同方向嵌套 → 违规", () => {
  const inner = split("s2", "horizontal", [leaf("g2", ["b"]), leaf("g3", ["c"])]);
  const l = v3({ root: split("s1", "horizontal", [leaf("g1", ["a"]), inner]) });
  expect(validateLayoutV3(l)).toContain("split s1 nests same-direction split s2");
});

test("validateLayoutV3: sizes key 与 children 不匹配 → 违规", () => {
  const l = v3({
    root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])], { g1: 1 }),
  });
  expect(validateLayoutV3(l)).toContain("split s missing size for child g2");
});

// ── addTabToLeaf / setActiveTabInLeaf ─────────────────────────────────────────

test("addTabToLeaf: 加 tab + 设 active", () => {
  const r = addTabToLeaf(v3({ root: leaf("g1", ["a"]) }), "g1", ref("p", "b"));
  const root = r.root as LeafNode;
  expect(root.tabs.map((t) => tabIdOf(t))).toEqual(["a", "b"]);
  expect(root.activeTabId).toBe("b");
  expect(r.activeGroupId).toBe("g1");
});

test("addTabToLeaf: 重复 sessionId 转激活", () => {
  const r = addTabToLeaf(v3({ root: leaf("g1", ["a", "b"]) }), "g1", ref("p", "b"));
  const root = r.root as LeafNode;
  expect(root.tabs).toHaveLength(2);
  expect(root.activeTabId).toBe("b");
});

test("setActiveTabInLeaf: leaf 不存在 → noop", () => {
  const l = v3({ root: leaf("g1", ["a"]) });
  expect(setActiveTabInLeaf(l, "zzz", "a")).toBe(l);
});

// ── removeTabFromLeaf ─────────────────────────────────────────────────────────

test("removeTabFromLeaf: 删非 active tab", () => {
  const r = removeTabFromLeaf(v3({ root: leaf("g1", ["a", "b"]) }), "g1", "b");
  expect((r.root as LeafNode).tabs.map((t) => tabIdOf(t))).toEqual(["a"]);
});

test("removeTabFromLeaf: 删 active → 切 [0]", () => {
  const r = removeTabFromLeaf(v3({ root: leaf("g1", ["a", "b", "c"]) }), "g1", "a");
  const root = r.root as LeafNode;
  expect(root.tabs.map((t) => tabIdOf(t))).toEqual(["b", "c"]);
  expect(root.activeTabId).toBe("b");
});

test("removeTabFromLeaf: leaf 清空 → split 退化子树提升", () => {
  const r = removeTabFromLeaf(
    v3({
      root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])]),
      activeGroupId: "g1",
    }),
    "g1",
    "a",
  );
  expect(shape(r.root)).toBe("(b)");
  expect(r.activeGroupId).toBe("g2");
});

// ── removeLeaf ────────────────────────────────────────────────────────────────

test("removeLeaf: 中间 leaf 删除 → 子树提升 + active/maximized 回退", () => {
  const r = removeLeaf(
    v3({
      root: split("s", "vertical", [leaf("g1", ["a"]), leaf("g2", ["b"]), leaf("g3", ["c"])]),
      activeGroupId: "g2",
      maximized: "g2",
    }),
    "g2",
  );
  expect(shape(r.root)).toBe("v[(a),(c)]");
  expect(r.activeGroupId).toBe("g1");
  expect(r.maximized).toBeNull();
  valid(r);
});

test("removeLeaf: 单 leaf 树 → root null + active/maximized 清", () => {
  const r = removeLeaf(v3({ root: leaf("g1", ["a"]), activeGroupId: "g1" }), "g1");
  expect(r.root).toBeNull();
  expect(r.activeGroupId).toBeNull();
});

test("removeLeaf: 嵌套树删 leaf → 逐级提升不产生同方向嵌套", () => {
  // v[a, h(b,c)] 删 b → h 退化提升 c → v[a, c]（无嵌套）
  const r = removeLeaf(
    v3({
      root: split("s", "vertical", [
        leaf("g1", ["a"]),
        split("s2", "horizontal", [leaf("g2", ["b"]), leaf("g3", ["c"])]),
      ]),
    }),
    "g2",
  );
  expect(shape(r.root)).toBe("v[(a),(c)]");
  valid(r);
});

// ── dropIntoLeaf ──────────────────────────────────────────────────────────────

test("dropIntoLeaf: target=null 空 → 单 leaf root", () => {
  const r = dropIntoLeaf(EMPTY_WORKBENCH_LAYOUT_V3, ref("p", "a"), null, "center");
  expect(shape(r.root)).toBe("(a)");
  expect(r.activeGroupId).not.toBeNull();
  valid(r);
});

test("dropIntoLeaf: target=null ref 已存在 → 激活", () => {
  const l = v3({ root: leaf("g1", ["a", "b"]), activeGroupId: "g1" });
  const r = dropIntoLeaf(l, ref("p", "b"), null, "center");
  expect(shape(r.root)).toBe("(a|b)");
  expect((r.root as LeafNode).activeTabId).toBe("b");
});

test("dropIntoLeaf: center 开新 tab", () => {
  const r = dropIntoLeaf(v3({ root: leaf("g1", ["a"]) }), ref("p", "b"), "g1", "center");
  expect(shape(r.root)).toBe("(a|b)");
});

test("dropIntoLeaf: center ref 已在 target → 仅激活", () => {
  const l = v3({ root: leaf("g1", ["a", "b"]) });
  const r = dropIntoLeaf(l, ref("p", "b"), "g1", "center");
  expect((r.root as LeafNode).activeTabId).toBe("b");
  expect((r.root as LeafNode).tabs).toHaveLength(2);
});

test("dropIntoLeaf: center 跨 leaf 迁移（原 leaf 空则删）", () => {
  const l = v3({ root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])]) });
  const r = dropIntoLeaf(l, ref("p", "b"), "g1", "center");
  expect(shape(r.root)).toBe("(a|b)");
});

test("dropIntoLeaf: down 到左 leaf → 左半上下分屏，右半不变（bug 修复核心）", () => {
  const l = v3({ root: split("s", "horizontal", [leaf("L", ["a"]), leaf("R", ["b"])]) });
  const r = dropIntoLeaf(l, ref("p", "c"), "L", "down");
  expect(shape(r.root)).toBe("h[v[(a),(c)],(b)]");
  expect(r.maximized).toBeNull();
  valid(r);
});

test("dropIntoLeaf: down 到右 leaf → 右半上下分屏，左半不变", () => {
  const l = v3({ root: split("s", "horizontal", [leaf("L", ["a"]), leaf("R", ["b"])]) });
  const r = dropIntoLeaf(l, ref("p", "c"), "R", "down");
  expect(shape(r.root)).toBe("h[(a),v[(b),(c)]]");
});

test("dropIntoLeaf: right 到单 leaf root → horizontal 包裹", () => {
  const r = dropIntoLeaf(v3({ root: leaf("g1", ["a"]) }), ref("p", "b"), "g1", "right");
  expect(shape(r.root)).toBe("h[(a),(b)]");
});

test("dropIntoLeaf: right 同方向追加（root 已 horizontal）→ 不嵌套", () => {
  const l = v3({ root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])]) });
  const r = dropIntoLeaf(l, ref("p", "c"), "g2", "right");
  expect(shape(r.root)).toBe("h[(a),(b),(c)]");
  valid(r);
});

test("dropIntoLeaf: 连续 right 三 leaf 不嵌套（单 split 3 children）", () => {
  let l = dropIntoLeaf(EMPTY_WORKBENCH_LAYOUT_V3, ref("p", "a"), null, "center");
  const aLeaf = findLeafBySessionId(l, "a")!;
  l = dropIntoLeaf(l, ref("p", "b"), aLeaf.leafId, "right");
  const bLeaf = findLeafBySessionId(l, "b")!;
  l = dropIntoLeaf(l, ref("p", "c"), bLeaf.leafId, "right");
  const root = l.root as SplitNode;
  expect(root.kind).toBe("split");
  expect(root.direction).toBe("horizontal");
  expect(root.children).toHaveLength(3);
  valid(l);
});

test("dropIntoLeaf: down 到 vertical 内 leaf → 同方向追加", () => {
  const l = v3({ root: split("s", "vertical", [leaf("g1", ["a"]), leaf("g2", ["b"])]) });
  const r = dropIntoLeaf(l, ref("p", "c"), "g2", "down");
  expect(shape(r.root)).toBe("v[(a),(b),(c)]");
});

test("dropIntoLeaf: left 到 vertical 内 leaf → 不同方向 wrap（horizontal 包裹该 leaf）", () => {
  const l = v3({ root: split("s", "vertical", [leaf("g1", ["a"]), leaf("g2", ["b"])]) });
  const r = dropIntoLeaf(l, ref("p", "c"), "g2", "left");
  expect(shape(r.root)).toBe("v[(a),h[(c),(b)]]");
  valid(r);
});

test("dropIntoLeaf: up → 新 leaf 在上（前）", () => {
  const r = dropIntoLeaf(v3({ root: leaf("g1", ["a"]) }), ref("p", "b"), "g1", "up");
  expect(shape(r.root)).toBe("v[(b),(a)]");
});

test("dropIntoLeaf: drop 后 activeGroupId = 新 leaf", () => {
  const r = dropIntoLeaf(v3({ root: leaf("g1", ["a"]) }), ref("p", "b"), "g1", "right");
  const found = findLeafBySessionId(r, "b");
  expect(r.activeGroupId).toBe(found?.leafId);
});

test("dropIntoLeaf: drop 到 maximized leaf → 清 maximized", () => {
  const l = v3({ root: leaf("g1", ["a"]), maximized: "g1" });
  const r = dropIntoLeaf(l, ref("p", "b"), "g1", "right");
  expect(r.maximized).toBeNull();
});

// 拖 tab 到自身所在 leaf 的边缘：单 tab 单 group = no-op（分屏成 [ref] | 空无意义）。
// 多 tab 单 group 拖其中某个 tab = 拆出分屏（见最末用例）。旧实现是 leaf 级 no-op，连多 tab 也拦掉。
test("dropIntoLeaf: split 单 tab leaf，拖自身 down → 布局不变", () => {
  const l = v3({ root: split("s", "vertical", [leaf("top", ["f"]), leaf("bot", ["a", "b"])]) });
  const r = dropIntoLeaf(l, ref("p", "f"), "top", "down");
  expect(r).toBe(l);
});

test("dropIntoLeaf: split 单 tab leaf，拖自身 right → 布局不变", () => {
  const l = v3({ root: split("s", "horizontal", [leaf("L", ["f"]), leaf("R", ["a", "b"])]) });
  const r = dropIntoLeaf(l, ref("p", "f"), "L", "right");
  expect(r).toBe(l);
});

test("dropIntoLeaf: 单 leaf 单 tab，拖自身 right → 布局不变（单 tab 单 group 才 no-op）", () => {
  const l = v3({ root: leaf("g", ["f"]) });
  const r = dropIntoLeaf(l, ref("p", "f"), "g", "right");
  expect(r).toBe(l);
});

// 单 leaf 多 tab，拖其中 1 tab 到自身 left = 拆出该 tab 分屏（原 group 保留其余 tab）。
// 旧实现（leaf 级 no-op）整体 no-op，用户拖后面的 tab 想形成多 group 毫无反应。
test("dropIntoLeaf: 单 leaf 多 tab，拖其中 1 tab 到自身 left → 拆出分屏", () => {
  const l = v3({ root: leaf("g", ["a", "b", "f"]) });
  const r = dropIntoLeaf(l, ref("p", "f"), "g", "left");
  expect(r).not.toBe(l);
  const root = r.root as SplitNode;
  expect(root.kind).toBe("split");
  expect(root.direction).toBe("horizontal"); // left → 横向分屏
  expect(root.children).toHaveLength(2);
  const [first, second] = root.children as LeafNode[];
  // left → 新 leaf 在前（newLeafFirst=true）
  expect(first.tabs.map(tabIdOf)).toEqual(["f"]); // 新 leaf = 被拖的 f
  expect(second.id).toBe("g"); // 原 group 保留
  expect(second.tabs.map(tabIdOf)).toEqual(["a", "b"]); // f 已移除
  expect(r.activeGroupId).toBe(first.id); // 激活新 leaf
  expect(r.maximized).toBeNull(); // 分屏退出独占
});

// ── splitLeafWithActiveTab（批 13 反馈⑥：分屏 = 复制当前激活 tab，VSCode 复制语义）──

test("splitLeafWithActiveTab: 单 tab leaf → 两 leaf 各含同 ref、源 tabs 不变、activeGroupId=新 leaf", () => {
  const l = v3({ root: leaf("g1", ["a"]), activeGroupId: "g1", maximized: "g1" });
  const r = splitLeafWithActiveTab(l, "g1");
  expect(r).not.toBeNull();
  const root = r!.root as SplitNode;
  expect(shape(root)).toBe("h[(a),(a)]"); // 右侧水平 split，两 leaf 各含同 ref（复制非搬移）
  const [src, copy] = root.children as LeafNode[];
  expect(src.id).toBe("g1"); // 源 leaf 不动
  expect(src.tabs.map(tabIdOf)).toEqual(["a"]);
  expect(src.activeTabId).toBe("a");
  expect(copy.tabs.map(tabIdOf)).toEqual(["a"]);
  expect(copy.activeTabId).toBe("a");
  expect(r!.activeGroupId).toBe(copy.id); // 分屏后焦点随新窗格
  expect(r!.maximized).toBeNull(); // 分屏退出独占（否则新窗格被独占态隐藏）
  valid(r!);
});

test("splitLeafWithActiveTab: 多 tab leaf → 源 tabs 不变，新 leaf 只含激活 tab", () => {
  const l = v3({
    root: {
      kind: "leaf",
      id: "g1",
      activeTabId: "b",
      tabs: [ref("p", "a"), ref("p", "b"), ref("p", "c")],
    },
    activeGroupId: "g1",
  });
  const r = splitLeafWithActiveTab(l, "g1");
  expect(r).not.toBeNull();
  const root = r!.root as SplitNode;
  const [src, copy] = root.children as LeafNode[];
  expect(src.tabs.map(tabIdOf)).toEqual(["a", "b", "c"]); // 源 tabs 原样（不搬走激活 tab）
  expect(src.activeTabId).toBe("b");
  expect(copy.tabs.map(tabIdOf)).toEqual(["b"]); // 只复制激活 tab
  expect(copy.activeTabId).toBe("b");
  valid(r!);
});

test("splitLeafWithActiveTab: leafId 不在树 → null", () => {
  const l = v3({ root: leaf("g1", ["a"]), activeGroupId: "g1" });
  expect(splitLeafWithActiveTab(l, "zzz")).toBeNull();
  // 空树（root null）同样 null
  expect(splitLeafWithActiveTab(EMPTY_WORKBENCH_LAYOUT_V3, "g1")).toBeNull();
});

// ── resizeSplitChildren ───────────────────────────────────────────────────────

test("resizeSplitChildren: 守恒（左增 = 右减）", () => {
  const l = v3({
    root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])], { g1: 1, g2: 1 }),
  });
  const r = resizeSplitChildren(l, "s", "g1", "g2", 0.3);
  const root = r.root as SplitNode;
  expect(root.sizes.g1).toBeCloseTo(1.3);
  expect(root.sizes.g2).toBeCloseTo(0.7);
});

test("resizeSplitChildren: 钳制到 MIN_FLEX", () => {
  const l = v3({
    root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"])], { g1: 1, g2: 1 }),
  });
  const r = resizeSplitChildren(l, "s", "g1", "g2", 5);
  const root = r.root as SplitNode;
  expect(root.sizes.g2).toBeCloseTo(WORKBENCH_PANEL_MIN_FLEX);
});

test("resizeSplitChildren: 非相邻 / 不存在 → noop", () => {
  const l = v3({
    root: split("s", "horizontal", [leaf("g1", ["a"]), leaf("g2", ["b"]), leaf("g3", ["c"])]),
  });
  expect(resizeSplitChildren(l, "s", "g1", "g3", 0.5)).toBe(l);
});

// ── 查询 ──────────────────────────────────────────────────────────────────────

test("findLeafBySessionId / findTabRefLeaf: 找到 / 没找到", () => {
  const l = v3({
    root: split("s", "horizontal", [leaf("g1", ["a", "b"]), leaf("g2", ["c"])]),
  });
  expect(findLeafBySessionId(l, "b")).toEqual({ leafId: "g1", tabIndex: 1 });
  expect(findTabRefLeaf(l, "c")).toEqual(ref("p", "c"));
  expect(findLeafBySessionId(l, "zzz")).toBeNull();
  expect(findTabRefLeaf(l, "zzz")).toBeNull();
});

test("activeTabRefLeaf: 活动 leaf 活动 tab / null", () => {
  const l = v3({ root: leaf("g1", ["a", "b"]), activeGroupId: "g1" });
  expect(activeTabRefLeaf(l)).toEqual(ref("p", "a"));
  const l2 = v3({ root: leaf("g1", ["a"]), activeGroupId: null });
  expect(activeTabRefLeaf(l2)).toBeNull();
});

// ── projectTabStrip（移动端项目 tab 带投影，设计 workbench-views §7.7）──────────

test("projectTabStrip: 跨项目过滤——session/file/git/skill 全按项目归属", () => {
  // 两 leaf 两项目：g1 = p1 会话 + p2 会话 + file(p1) + skill(p1)；g2 = p2 会话 + git(p1)
  const l = v3({
    root: split("s1", "horizontal", [
      {
        kind: "leaf",
        id: "g1",
        activeTabId: "a",
        tabs: [
          ref("p1", "a"),
          ref("p2", "x"),
          { kind: "file", path: "p1/src/index.ts" },
          { kind: "skill", projectName: "p1", name: "tdd" },
        ],
      },
      {
        kind: "leaf",
        id: "g2",
        activeTabId: "b",
        tabs: [
          ref("p2", "b"),
          { kind: "git", projectName: "p1", path: "a.ts", mode: "scope", scope: "worktree" },
        ],
      },
    ]),
    activeGroupId: "g1",
  });
  // p1 strip：g1 的 a + file + skill、g2 的 git；p2 的 x/b 被过滤
  expect(projectTabStrip(l, "p1").map((t) => `${t.leafId}:${t.tabId}`)).toEqual([
    "g1:a",
    "g1:file_p1/src/index.ts",
    "g1:skill_p1/tdd",
    "g2:git_worktree/a.ts",
  ]);
  // p2 strip：x + b；file/git/skill 属 p1 被过滤（skill 不再跨项目泄漏）
  expect(projectTabStrip(l, "p2").map((t) => t.tabId)).toEqual(["x", "b"]);
});

test("projectTabStrip: skill 按 projectName 过滤（不再全局包含）", () => {
  const l = v3({
    root: {
      kind: "leaf",
      id: "g1",
      activeTabId: "skill_p1/tdd",
      tabs: [{ kind: "skill", projectName: "p1", name: "tdd" }],
    },
    activeGroupId: "g1",
  });
  expect(projectTabStrip(l, "p1").map((t) => t.ref.kind)).toEqual(["skill"]);
  expect(projectTabStrip(l, "another").map((t) => t.tabId)).toEqual([]);
});

test("projectTabStrip: file tab 按 splitFilePath 首段（项目名）过滤", () => {
  const l = v3({
    root: {
      kind: "leaf",
      id: "g1",
      activeTabId: "file_demo/README.md",
      tabs: [
        { kind: "file", path: "p1/src/a.ts" },
        { kind: "file", path: "demo/README.md" },
      ],
    },
    activeGroupId: "g1",
  });
  expect(projectTabStrip(l, "demo").map((t) => t.tabId)).toEqual(["file_demo/README.md"]);
  expect(projectTabStrip(l, "p1").map((t) => t.tabId)).toEqual(["file_p1/src/a.ts"]);
});

test("projectTabStrip: 空 layout → 空数组", () => {
  expect(projectTabStrip(EMPTY_WORKBENCH_LAYOUT_V3, "p1")).toEqual([]);
});

test("projectTabStrip: 同 ref 双挂（分屏复制语义）→ pill 去重保首 leaf", () => {
  // 批 13 ⑥ review P1：splitLeafWithActiveTab 源 leaf 不动，移动端读同一 layout 时同 tabId
  // 会出现两份——tab 带无窗格概念，一 tab 一 pill，保首 leaf 位置（渲染 key 唯一）。
  const l = v3({
    root: {
      kind: "split",
      id: "sp1",
      direction: "horizontal",
      children: [leaf("g1", ["a"]), leaf("g2", ["a", "b"])],
      sizes: { g1: 1, g2: 1 },
    },
    activeGroupId: "g2",
  });
  expect(projectTabStrip(l, "p").map((t) => `${t.leafId}:${t.tabId}`)).toEqual(["g1:a", "g2:b"]);
});

test("ensureTabOpenLeaf: ref 已在 → 激活", () => {
  const l = v3({ root: leaf("g1", ["a", "b"]), activeGroupId: "g1" });
  const r = ensureTabOpenLeaf(l, ref("p", "b"));
  expect((r.root as LeafNode).activeTabId).toBe("b");
});

test("ensureTabOpenLeaf: ref 不在 → 加到活动 leaf 开新 tab", () => {
  const l = v3({ root: leaf("g1", ["a"]), activeGroupId: "g1" });
  const r = ensureTabOpenLeaf(l, ref("p", "b"));
  expect((r.root as LeafNode).tabs.map((t) => tabIdOf(t))).toEqual(["a", "b"]);
});

test("ensureTabOpenLeaf: 空树 → 新建首个 leaf", () => {
  const r = ensureTabOpenLeaf(EMPTY_WORKBENCH_LAYOUT_V3, ref("p", "a"));
  expect(shape(r.root)).toBe("(a)");
  expect(r.activeGroupId).not.toBeNull();
});

// ── render tab（瞬态：tabId=id 原样、持久化恢复时被 normalizeRef 剔除）────────

test("tabIdOf + ensureTabOpenLeaf: render tab 用 id 原样编码，可开可激活", () => {
  expect(tabIdOf({ kind: "render", id: "render_x" })).toBe("render_x");
  const l = v3({ root: leaf("g1", ["a"]), activeGroupId: "g1" });
  const r = ensureTabOpenLeaf(l, { kind: "render", id: "render_x" });
  expect((r.root as LeafNode).tabs.map((t) => tabIdOf(t))).toEqual(["a", "render_x"]);
  expect((r.root as LeafNode).activeTabId).toBe("render_x");
  // 已在 → 激活不重复开
  const again = ensureTabOpenLeaf(r, { kind: "render", id: "render_x" });
  expect((again.root as LeafNode).tabs.map((t) => tabIdOf(t))).toEqual(["a", "render_x"]);
});

test("normalizeRef: render ref → null（瞬态内容不落盘，持久化恢复时被 normalizeTree 剔除）", () => {
  // 持久化恢复链：storage.getItem → normalizeLayoutV3 → normalizeTree → normalizeRef。
  // render 的 html 在内存 atom（刷新即失），恢复一个空 render tab 是坏状态 → null 丢弃；
  // 其余 kind 原样保留（session/skill 抽样对照）。
  expect(normalizeRef({ kind: "render", id: "render_x" })).toBeNull();
  expect(normalizeRef(ref("p", "a"))).toEqual(ref("p", "a"));
  expect(normalizeRef({ kind: "skill", projectName: "p1", name: "tdd" })).toEqual({
    kind: "skill",
    projectName: "p1",
    name: "tdd",
  });
  // 旧持久化 skill ref 无 projectName（2026-10-24 前，数据源不明可能读错同名技能）→ null 丢弃。
  expect(
    normalizeRef({ kind: "skill", name: "tdd" } as unknown as Parameters<typeof normalizeRef>[0]),
  ).toBeNull();
});

test("normalizeRef: 已退役 pluginmcp ref / 残缺 session ref → null（存量清洗兜底，§6.12h）", () => {
  // V4 存量 JSON 仍含 pluginmcp kind（union 已删、运行时数据残留）：session 兜底分支若不
  // 防御，会产出 {kind:"session", projectName:undefined, sessionId:undefined} 无效 tab——
  // 凡走兜底分支但缺 projectName/sessionId 一律剔除（与 render 同属「恢复坏状态不如丢弃」）。
  const pluginmcp = {
    kind: "pluginmcp",
    name: "sentry",
  } as unknown as Parameters<typeof normalizeRef>[0];
  expect(normalizeRef(pluginmcp)).toBeNull();
  const broken = { kind: "session" } as unknown as Parameters<typeof normalizeRef>[0];
  expect(normalizeRef(broken)).toBeNull();
});

test("isFilePushPreview: 推入态判据 = leftMode=files + global + file_ focus + view=preview", () => {
  const global = { kind: "global" as const };
  // 推入入口（pushToFilePreview）单点写 view=preview：files mainPage 列表点行 → 主区推入预览。
  expect(
    isFilePushPreview({
      scope: global,
      leftMode: "files",
      focusId: "file_proj1/README.md",
      view: "preview",
    }),
  ).toBe(true);
  // 同形 URL 但无 view 标记 = 中栏 file tab（工作台）——真机 bug 回归守卫：点回 file 标签
  //（onSelectTab/navigateToFile 全局分支）不带 view，不得被推入预览抢占。
  expect(
    isFilePushPreview({ scope: global, leftMode: "files", focusId: "file_proj1/README.md" }),
  ).toBe(false);
  // leftMode=auto（工作台内 file tab）/ 其他 leftMode 整页态 / project scope 一律非推入态
  expect(
    isFilePushPreview({ scope: global, leftMode: undefined, focusId: "file_a/b", view: "preview" }),
  ).toBe(false);
  expect(
    isFilePushPreview({ scope: global, leftMode: "plugins", focusId: "file_a/b", view: "preview" }),
  ).toBe(false);
  expect(
    isFilePushPreview({
      scope: { kind: "project", key: "proj1" },
      leftMode: "files",
      focusId: "file_a/b",
      view: "preview",
    }),
  ).toBe(false);
  // 非 file_ focus（session / 无 focus）非推入态
  expect(
    isFilePushPreview({
      scope: global,
      leftMode: "files",
      focusId: "agent_tab-1",
      view: "preview",
    }),
  ).toBe(false);
  expect(
    isFilePushPreview({ scope: global, leftMode: "files", focusId: undefined, view: "preview" }),
  ).toBe(false);
});

test("validateWorkbenchSearch: view 白名单（preview 透传，其余省略）", () => {
  expect(validateWorkbenchSearch({ view: "preview" })).toEqual({ view: "preview" });
  expect(validateWorkbenchSearch({ view: "nope" })).toEqual({});
  expect(validateWorkbenchSearch({})).toEqual({});
  expect(validateWorkbenchSearch({ leftMode: "files", view: "preview" })).toEqual({
    leftMode: "files",
    view: "preview",
  });
});

test("stickyWorkbenchSearch: view 维度透传（未传即省略——默认工作台语义）", () => {
  expect(stickyWorkbenchSearch({ leftMode: "files", view: "preview" })).toEqual({
    leftMode: "files",
    view: "preview",
  });
  expect(stickyWorkbenchSearch({ leftMode: "files" })).toEqual({ leftMode: "files" });
});

test("deriveWorkbenchRouteContext: /files/file/$ 透传 view（推入态与中栏 tab 同形 URL 消歧）", () => {
  expect(
    deriveWorkbenchRouteContext(
      routeLeaf(
        "/files/file/$",
        { _splat: "proj1/README.md" },
        { leftMode: "files", view: "preview" },
      ),
    ),
  ).toEqual({
    scope: { kind: "global" },
    focusId: "file_proj1/README.md",
    leftMode: "files",
    view: "preview",
  });
  // 同形但无 view = 中栏 file tab（工作台）——ctx 不带 view，isFilePushPreview 判 false。
  const tabCtx = deriveWorkbenchRouteContext(
    routeLeaf("/files/file/$", { _splat: "proj1/README.md" }, { leftMode: "files" }),
  );
  expect(tabCtx).toEqual({
    scope: { kind: "global" },
    focusId: "file_proj1/README.md",
    leftMode: "files",
  });
  expect(isFilePushPreview(tabCtx)).toBe(false);
});

test("withBasePanelTabs: pages 平级接入（2026-11-07）四基础标签", () => {
  // 空存储 → 全量四基础（序随 BASE_PANEL_TABS：files/git/pages/wiki）。
  expect(withBasePanelTabs([]).map((t0) => t0.id)).toEqual(["files", "git", "pages", "wiki"]);
  expect(withBasePanelTabs(BASE_PANEL_TABS)).toBe(BASE_PANEL_TABS);
});

test("withBasePanelTabs: 存量补齐 pages 插 wiki 前（老 localStorage 自动获得）", () => {
  const legacy = [
    { id: "files", kind: "files" },
    { id: "git", kind: "git" },
    { id: "wiki", kind: "wiki" },
  ] as const;
  expect(withBasePanelTabs([...legacy]).map((t0) => t0.id)).toEqual([
    "files",
    "git",
    "pages",
    "wiki",
  ]);
  // 单 files 时代存量 → 全量四基础。
  const single = [{ id: "files", kind: "files" }] as const;
  expect(withBasePanelTabs([...single]).map((t0) => t0.id)).toEqual([
    "files",
    "git",
    "pages",
    "wiki",
  ]);
});

test("withBasePanelTabs: file/wikiread 标签保持相对序后置、幂等引用守卫", () => {
  const tabs = [
    { id: "files", kind: "files" },
    { id: "file:p1/src/a.ts", kind: "file", path: "p1/src/a.ts" },
    { id: "wiki", kind: "wiki" },
    { id: "wikiread:home", kind: "wikiread", slug: "home" },
  ];
  const normalized = withBasePanelTabs(tabs);
  // 基础前置 + 缺失 pages 补齐；file/wikiread 保持相对序后置。
  expect(normalized.map((t0) => t0.id)).toEqual([
    "files",
    "git",
    "pages",
    "wiki",
    "file:p1/src/a.ts",
    "wikiread:home",
  ]);
  // 已齐返回原引用（幂等守卫，无多余 localStorage 同步写）。
  const full = [
    { id: "files", kind: "files" },
    { id: "git", kind: "git" },
    { id: "pages", kind: "pages" },
    { id: "wiki", kind: "wiki" },
    { id: "file:p1/x.ts", kind: "file", path: "p1/x.ts" },
  ];
  expect(withBasePanelTabs(full)).toBe(full);
});

test("tabProjectName: 各 kind 取所属项目名（§6.86 侧栏跟随活动 tab 的项目 scope）", () => {
  // session / git / skill / wikiread 直接取 projectName。
  expect(tabProjectName({ kind: "session", projectName: "proj1", sessionId: "s1" })).toBe("proj1");
  expect(
    tabProjectName({
      kind: "git",
      mode: "scope",
      projectName: "proj2",
      scope: "worktree",
      path: "a.ts",
    }),
  ).toBe("proj2");
  expect(
    tabProjectName({
      kind: "git",
      mode: "compare",
      projectName: "proj2",
      base: "main",
      compare: "feat",
      path: "a.ts",
    }),
  ).toBe("proj2");
  expect(tabProjectName({ kind: "skill", projectName: "proj1", name: "ui" })).toBe("proj1");
  expect(tabProjectName({ kind: "wikiread", projectName: "proj2", slug: "home" })).toBe("proj2");
  // file ref path=全路径 → 首段项目名（含嵌套目录）。
  expect(tabProjectName({ kind: "file", path: "proj1/src/index.ts" })).toBe("proj1");
  expect(tabProjectName({ kind: "file", path: "proj2/README.md" })).toBe("proj2");
  // render 无项目语义 → null（调用方保持当前 scope）。
  expect(tabProjectName({ kind: "render", id: "r1" })).toBeNull();
  // 空 projectName / 空 path / 无 `/` / 前导 `/` / 缺项目内路径的畸形全路径降级 null。
  expect(tabProjectName({ kind: "session", projectName: "", sessionId: "s1" })).toBeNull();
  expect(
    tabProjectName({ kind: "git", mode: "scope", projectName: "", scope: "staged", path: "a.ts" }),
  ).toBeNull();
  expect(tabProjectName({ kind: "skill", projectName: "", name: "ui" })).toBeNull();
  expect(tabProjectName({ kind: "wikiread", projectName: "", slug: "home" })).toBeNull();
  expect(tabProjectName({ kind: "file", path: "" })).toBeNull();
  expect(tabProjectName({ kind: "file", path: "/" })).toBeNull();
  expect(tabProjectName({ kind: "file", path: "/src/a.ts" })).toBeNull();
  expect(tabProjectName({ kind: "file", path: "proj1" })).toBeNull();
  expect(tabProjectName({ kind: "file", path: "proj1/" })).toBeNull();
});

// ── activateGroup / focusedGroupId（§6.87 激活 = 获得焦点 + 渲染层聚焦 fallback）──

test("activateGroup: 已是 active → 原样引用；未知 leaf / 空树 → 原样；切换 → 只改 activeGroupId", () => {
  const l = v3({
    root: split("s0", "h", [leaf("g1", ["a"]), leaf("g2", ["b"])]),
    activeGroupId: "g1",
  });
  expect(activateGroup(l, "g1")).toBe(l);
  expect(activateGroup(l, "nope")).toBe(l);
  const empty = v3();
  expect(activateGroup(empty, "g1")).toBe(empty);
  const next = activateGroup(l, "g2");
  expect(next).not.toBe(l);
  expect(next.activeGroupId).toBe("g2");
  expect(next.root).toBe(l.root); // 树结构不变（不动 focus tab）
  valid(next);
});

test("activateGroup: activeGroupId=null → 设为给定 leaf（单窗格陈旧 null 首次点击修复）", () => {
  const l = v3({ root: leaf("g1", ["a"]), activeGroupId: null });
  const next = activateGroup(l, "g1");
  expect(next.activeGroupId).toBe("g1");
  valid(next);
});

test("focusedGroupId: activeGroupId 有效则用之；陈旧/空 → 回落前序首 leaf；空树 → null", () => {
  const root = split("s0", "h", [leaf("g1", ["a"]), leaf("g2", ["b"])]);
  expect(focusedGroupId(v3({ root, activeGroupId: "g2" }))).toBe("g2");
  expect(focusedGroupId(v3({ root, activeGroupId: null }))).toBe("g1");
  expect(focusedGroupId(v3({ root, activeGroupId: "stale" }))).toBe("g1");
  expect(focusedGroupId(v3({ root: leaf("solo", ["a"]), activeGroupId: null }))).toBe("solo");
  // 存量 maximized 指向现存 leaf（读取侧已 strip，防御性 fallback）：activeGroupId 陈旧时用它。
  expect(focusedGroupId(v3({ root, activeGroupId: "stale", maximized: "g2" }))).toBe("g2");
  // maximized 也陈旧 → 回落前序首 leaf。
  expect(focusedGroupId(v3({ root, activeGroupId: null, maximized: "gone" }))).toBe("g1");
  expect(focusedGroupId(v3({ root: null, activeGroupId: null }))).toBeNull();
  expect(focusedGroupId(v3({ root: null, activeGroupId: "stale" }))).toBeNull();
});
