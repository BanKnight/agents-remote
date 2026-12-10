// 探针：验证工作台 group tab 栏在流内、面板从其下缘开始（`.tabstrip`，2026-12-11 轮）。
//
// 契约（2026-12-10 二轮曾改为浮层玻璃、内容可穿到其后；2026-12-11 用户纠正「桌面端中栏的
// tab 不应该可以让内容区滚动到这个位置」——tab 栏是桌面结构条，不是移动端可穿过的导航行）：
// ① panel.top == group.top + 32（WORKBENCH_TAB_BAR_PX），面板顶部由 rectStyle 下推；
// ② tabstrip 留在流内（position: relative，非 absolute），高 32；
// ③ 材质仍是共享 GlassEdgeMaterial（4 层渐进模糊，视觉与移动导航行同族）。
// 任意容器高度（900 桌面 / 750 iPad 横屏 / 600 极端矮）下 ①② 都要成立——固定 px 由 CSS
// calc 表达，不依赖归一化比例，无「矮容器算错」失效面。
//
// 密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
// 用法：node scripts/probe-workbench-tab-overlap.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = process.env.PROBE_PROJECT ?? "test";
const fakeSessionId = "agent_probe-tab-overlap";

async function setupMocks(page) {
  const session = {
    id: fakeSessionId,
    projectName,
    provider: "claude",
    displayName: "Probe Agent",
    status: "idle",
    createdAt: "2026-07-26T00:00:00.000Z",
  };
  const detail = {
    session,
    availableModels: ["sonnet", "opus", "haiku"],
    availablePermissionModes: ["default", "bypassPermissions"],
  };
  await page.route(
    new RegExp(`/api/projects/${projectName}/agent-sessions/${fakeSessionId}$`),
    (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(detail) }),
  );
  await page.route(new RegExp(`/api/projects/${projectName}/agent-sessions$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [session] }),
    }),
  );
  await page.route(new RegExp("/api/overview$"), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ projectNames: [projectName], candidates: [] }),
    }),
  );
  // WS 路由真实 server（fake session 不存在 → error，但 GroupShell/panel 容器仍渲染，几何可测）。
  await page.routeWebSocket(/claude-stream/, (ws) => ws.connectToServer());
}

// 测量：面板顶是否在 tab 栏下缘、tabstrip 是否流内 + 玻璃层在场。
async function measureOverlap(page) {
  return await page.evaluate(() => {
    const groupShell = document.querySelector("[data-drop-group]");
    if (!groupShell) {
      return { error: "GroupShell[data-drop-group] 未找到（WorkspaceTree 未渲染 leaf）" };
    }
    const groupHeader = groupShell.querySelector(".tabstrip");
    if (!groupHeader) return { error: "GroupHeader(.tabstrip) 未找到" };
    // panel = 同 relative 根下的直接子 div（absolute + rectStyle 百分比定位）；桌面不再
    // 声明 --shell-nav-overlay-inset（内容不穿透），改用「与 group 壳同 x/宽、top 高于组顶」
    // 的面板识别。
    const root = groupShell.parentElement;
    const gsRect = groupShell.getBoundingClientRect();
    const panels = root
      ? Array.from(root.querySelectorAll(":scope > div")).filter((el) => {
          const st = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return (
            st.position === "absolute" &&
            !el.hasAttribute("data-drop-group") &&
            Math.abs(r.left - gsRect.left) < 1 &&
            Math.abs(r.width - gsRect.width) < 1
          );
        })
      : [];
    if (panels.length === 0) {
      return { error: "panel(absolute + --shell-nav-overlay-inset) 未找到" };
    }
    // panel 可见的那个（hidden 的 display:none 不参与几何）。
    const panel = panels.find((el) => getComputedStyle(el).display !== "none") ?? panels[0];
    const gh = groupHeader.getBoundingClientRect();
    const gs = groupShell.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const ghStyle = getComputedStyle(groupHeader);
    const pStyle = getComputedStyle(panel);
    const edge = groupHeader.querySelector(".glass-edge");
    const layers = edge ? [...edge.querySelectorAll(":scope > i")] : [];
    const round = (n) => Math.round(n * 10) / 10;
    return {
      groupTop: round(gs.top),
      groupHeaderTop: round(gh.top),
      groupHeaderHeight: round(gh.height),
      groupHeaderPosition: ghStyle.position,
      groupHeaderZ: Number(ghStyle.zIndex) || 0,
      panelTop: round(p.top),
      panelZ: Number(pStyle.zIndex) || 0,
      glassLayers: layers.length,
      rootHeight: round(root?.getBoundingClientRect().height ?? 0),
    };
  });
}

async function probeHeight(browser, height) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height } });
  const page = await ctx.newPage();
  await setupMocks(page);
  await page.goto(`${WEB_ORIGIN}/`);
  await page.getByLabel("Password").fill(await readAppPassword());
  await page.getByRole("button", { name: "Sign in" }).click();
  // 工作台 focus 路由（focus session → layout 建 leaf → WorkspaceTree 渲染 GroupShell + panel）。
  await page.goto(`${WEB_ORIGIN}/projects/${projectName}/session/${fakeSessionId}`);
  await page.waitForSelector("[data-drop-group]", { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  const m = await measureOverlap(page);
  if (m.error) {
    console.log(`[H=${height}] ✗ ${m.error}`);
  } else {
    console.log(
      `[H=${height}] rootH=${m.rootHeight} group.top=${m.groupTop} GH.top=${m.groupHeaderTop} GH.h=${m.groupHeaderHeight}(${m.groupHeaderPosition}/z${m.groupHeaderZ}) panel.top=${m.panelTop}(z${m.panelZ}) glass=${m.glassLayers}层`,
    );
  }
  await ctx.close();
  return { height, ...m };
}

(async () => {
  const browser = await chromium.launch();
  try {
    const heights = [900, 750, 600];
    const results = [];
    for (const h of heights) results.push(await probeHeight(browser, h));

    console.log("\n=== 判定 ===");
    let allPass = true;
    for (const r of results) {
      if (r.error) {
        console.log(`✗ H=${r.height}: ${r.error}`);
        allPass = false;
        continue;
      }
      // 流内结构条契约（2026-12-11 用户纠正）：
      // ① 面板顶 = 组顶 + tab 栏高（内容滚动链在 tab 栏下缘截止，不能滚到 tab 栏背后）；
      // ② tabstrip 留在流内（position: relative），高 32；
      // ③ 材质仍是 4 层渐进模糊玻璃（视觉与移动导航行同族）。
      const pushedDown = Math.abs(r.panelTop - (r.groupTop + r.groupHeaderHeight)) <= 0.5;
      const inFlow = r.groupHeaderPosition !== "absolute" && Math.round(r.groupHeaderHeight) === 32;
      const glassy = r.glassLayers === 4;
      const pass = pushedDown && inFlow && glassy;
      console.log(
        `${pass ? "✓" : "✗"} H=${r.height}: panel.top=${r.panelTop} vs group.top+bar=${r.groupTop + r.groupHeaderHeight}（${pushedDown ? "在 tab 栏下缘" : "错位"}）/ tabstrip ${r.groupHeaderPosition}·h${r.groupHeaderHeight}（${inFlow ? "流内" : "浮层/高度错"}）/ glass ${r.glassLayers}层`,
      );
      if (!pass) allPass = false;
    }
    console.log(
      `\n总计: ${allPass ? "ALL PASS（任意容器高度 tab 栏流内 + 面板下推正确）" : "有 FAIL"}`,
    );
    process.exit(allPass ? 0 : 1);
  } finally {
    await browser.close();
  }
})();
