// 探针：验证工作台 group tab 栏 = 浮层玻璃（`.tabstrip`，2026-12-10 二轮）——tab 栏不占流、
// 面板从组顶开始，tab 完整可见（浮层 z-20 画在面板 z-0 之上）。
//
// 历史（已退役的「遮挡」问题）：flatten-layout 曾用归一化比例近似 tab 栏高、后改表现层 CSS
// calc 下推 32px，使 panel.top == GroupHeader.bottom。2026-12-10 用户反馈②把 tab 栏改成与
// 移动导航行同一个玻璃组件（浮层、内容可穿到其后），面板不再下推——tab 栏与面板本就重叠
// 32px，正确性改由「面板从组顶开始 + tabstrip absolute + tabstrip 4 层玻璃在上层」保证：
// 任意容器高度都不需要比例/px 计算，也就没有「矮容器算错」这一失效面。
//
// 本探针在真实工作台页面、不同 viewport 高度（900 桌面 / 750 iPad 横屏 / 600 极端矮）下测
// 上述三项。密码由脚本自读（env → config.yaml → api 进程 environ），不进 agent 上下文、不打印值。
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

// 测量：面板是否从组顶开始、tabstrip 是否浮层玻璃且在上层。
async function measureOverlap(page) {
  return await page.evaluate(() => {
    const groupShell = document.querySelector("[data-drop-group]");
    if (!groupShell) {
      return { error: "GroupShell[data-drop-group] 未找到（WorkspaceTree 未渲染 leaf）" };
    }
    const groupHeader = groupShell.querySelector(".tabstrip");
    if (!groupHeader) return { error: "GroupHeader(.tabstrip) 未找到" };
    // panel = 同 relative 根下的直接子 div，声明 --shell-nav-overlay-inset（Tailwind
    // arbitrary class，故查 computed 自定义属性而不是 style 属性串）；2026-12-10 起面板
    // 从组顶开始，rectStyle 输出纯百分比。
    const root = groupShell.parentElement;
    const panels = root
      ? Array.from(root.querySelectorAll(":scope > div")).filter((el) => {
          const st = getComputedStyle(el);
          return (
            st.position === "absolute" &&
            st.getPropertyValue("--shell-nav-overlay-inset").trim() !== ""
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
      // 浮层玻璃契约（2026-12-10 二轮）：
      // ① 面板从组顶开始（panel.top == group.top，±0.5 亚像素容差）——tab 栏不再下推内容；
      // ② tabstrip 是绝对浮层且 4 层渐进模糊玻璃在场；
      // ③ tabstrip z 高于面板 z（tab chips 画在穿过的内容之上，完整可见）。
      const fromGroupTop = Math.abs(r.panelTop - r.groupTop) <= 0.5;
      const floating = r.groupHeaderPosition === "absolute" && r.glassLayers === 4;
      const zAbove = r.groupHeaderZ > r.panelZ;
      const pass = fromGroupTop && floating && zAbove;
      console.log(
        `${pass ? "✓" : "✗"} H=${r.height}: panel.top=${r.panelTop} vs group.top=${r.groupTop}（${fromGroupTop ? "从组顶开始" : "被下推"}）/ tabstrip ${r.groupHeaderPosition}·${r.glassLayers}层 / z ${r.groupHeaderZ}>${r.panelZ}（${zAbove ? "浮层在上" : "层级颠倒"}）`,
      );
      if (!pass) allPass = false;
    }
    console.log(`\n总计: ${allPass ? "ALL PASS（任意容器高度 tab 栏浮层化正确）" : "有 FAIL"}`);
    process.exit(allPass ? 0 : 1);
  } finally {
    await browser.close();
  }
})();
