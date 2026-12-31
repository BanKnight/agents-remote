// 探针：局部内容放大查看器 + 删除整条气泡放大（2026-12-26 优化批）。
//
// 覆盖面：
//   M1 气泡无整条放大按钮（「展开」已删），双击不出现全屏阅读器。
//   M2 块内显式放大按钮：表格 / 代码块 / Mermaid / 超阈值长段落各一个；短段落无；
//      触屏命中区 ≥44px；段落按钮 absolute 不占流高 + 44px gutter；表格按钮在滚动容器外侧
//      独立 gutter 列（不压可见表头/单元格）且块高 = max(表格, 按钮)；长段落 <p> 恒为首子。
//   M2t 表格列宽与横向滚动（2027-01-01 §6.84）：宽表 scroller.scrollWidth > clientWidth 且可滚到最右；
//      滚动条走自绘分支（scrollbar-color:auto 断全局继承 + ::-webkit-scrollbar 8px/圆角/thumb 色
//      computed + @supports not selector(::-webkit-scrollbar) 落盘 + touch-action pan-x）；
//      单元格受 16rem cap 约束不被压扁；M2t-d 桌面实体滚动条厚度 = 8px（ignoreDefaultArgs
//      hide-scrollbars）。
//   M3 表格查看器：全屏覆盖视口、safe-area 内距、表格初始 80% 缩放、sizer 撑出滚动范围、
//      可滚到横纵两端、按钮放大至 100% / 重置回 80% 且滚动归零 / 缩小至 64%、Esc 关闭；
//      查看器内触屏长按不开气泡菜单。
//   M3b Mermaid 查看器仅一份 SVG（inline 副本卸载，同 id 不重复）；关闭后恢复。
//   M3c 长段落查看器：初始 100%、阅读宽度受限、水平居中。
//   D1 代码查看器（桌面）：全屏、普通滚轮原生滚动不改缩放、Ctrl+滚轮缩放且焦点锚点不跳、
//      查看器内右键不开气泡菜单、内容文字可拖选、复制按钮写入剪贴板、关闭回焦触发钮。
//   D2 桌面长段落查看器阅读列居中。
//   I1 用户气泡图片点击打开 ImageLightbox（全屏），Esc 关闭。
//   F1 Files 预览（无 ContentExpandProvider）：表格/代码正常渲染但零放大按钮。
//   F1t Files 窄表 min-width:100% 铺满容器不溢出（scrollWidth == clientWidth，td max-width 256px）；
//      Files 宽表同样走 .mdtable-scroll 溢出可横滚。
//
// 验证边界：Chromium 无法模拟双指捏合 / iOS 原生选区；真机项见交付清单。
// 用法：bun scripts/probe-content-local-zoom.mjs
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";
import { verifyCssFlushed } from "./ar-verify-css.mjs";

const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://127.0.0.1:43012";
const PROJECT = "proj1";
const SESSION_ID = "agent_local-zoom";
const AGENT = {
  id: SESSION_ID,
  projectName: PROJECT,
  provider: "claude",
  displayName: "Probe Local Zoom",
  status: "running",
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
};

let passCount = 0;
let failCount = 0;
function check(cond, msg, detail) {
  if (cond) {
    passCount++;
    console.log(`  ✓ ${msg}`);
  } else {
    failCount++;
    console.error(`  ✗ ${msg}${detail === undefined ? "" : `（${JSON.stringify(detail)}）`}`);
  }
}

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

// 用仓库真实 192×192 图标做用户图片 fixture（1×1 PNG 点击热区退化成 1px，不代表真实场景）。
const PNG_BASE64 = readFileSync(
  new URL("../web/public/icons/icon-192.png", import.meta.url),
).toString("base64");

async function setupMocks(page) {
  await page.routeWebSocket(/stream/, (ws) => ws.connectToServer());
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [PROJECT], candidates: [{ type: "agent", ...AGENT }] })),
  );
  await page.route(/\/api\/overview\/subtitles$/, (r) => r.fulfill(json({ subtitles: {} })));
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/state\/overview\/pinned-sessions/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-history(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ entries: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [AGENT], total: 1 })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}$`), (r) =>
    r.fulfill(
      json({
        session: AGENT,
        availableModels: ["sonnet"],
        availablePermissionModes: ["default"],
      }),
    ),
  );
  await page.route(
    new RegExp(`/api/projects/${PROJECT}/agent-sessions/${SESSION_ID}/checkpoints`),
    (r) => r.fulfill(json({ repository: true, checkpoints: [] })),
  );
  await page.route(new RegExp(`/api/projects/${PROJECT}/terminal-sessions(?:\\?.*)?$`), (r) =>
    r.fulfill(json({ sessions: [], total: 0 })),
  );
  await page.route(/\/api\/sessions\/stream/, (ws) => {
    ws.send(JSON.stringify({ type: "sessions", sessions: [{ type: "agent", ...AGENT }] }));
  });
}

async function setupFileMocks(page) {
  const wideCols = Array.from({ length: 8 }, (_, i) => `FHEAD-${i + 1}`);
  const wideRow = (r) =>
    `| ${wideCols.map((_, c) => `FCELL_${r}_${c + 1}_${"W".repeat(36)}`).join(" | ")} |`;
  const wideTable = [
    `| ${wideCols.join(" | ")} |`,
    `| ${wideCols.map(() => "---").join(" | ")} |`,
    ...Array.from({ length: 3 }, (_, r) => wideRow(r + 1)),
  ].join("\n");
  const content = [
    "# Local Zoom Docs",
    "",
    "| Head A | Head B | Head C |",
    "| --- | --- | --- |",
    "| CELL-ALPHA | CELL-BETA | CELL-GAMMA |",
    "",
    wideTable,
    "",
    "```ts",
    "const filePreviewCode = 1;",
    "```",
    "",
    "长段落标记用于 Files 预览回归：这段文字足够长但默认不应出现局部放大按钮。".repeat(10),
  ].join("\n");
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(json({ projectNames: [PROJECT], candidates: [] })),
  );
  await page.route(/\/api\/projects\/[^/]+\/agent-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/[^/]+\/terminal-sessions(?:\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/projects\/[^/]+$/, (r) =>
    r.fulfill(
      json({
        project: {
          name: PROJECT,
          path: `/tmp/${PROJECT}`,
          agentSessionCount: 0,
          terminalSessionCount: 0,
          gitBranch: "main",
        },
      }),
    ),
  );
  await page.route(/\/api\/projects\/[^/]+\/files(?:\?.*)?$/, (r) => {
    const path = new URL(r.request().url()).searchParams.get("path") ?? "";
    if (path !== "") return r.fulfill(json({}));
    return r.fulfill(
      json({
        projectName: PROJECT,
        path: "",
        parentPath: null,
        entries: [{ name: "README.md", path: "README.md", type: "file" }],
      }),
    );
  });
  await page.route(/\/api\/projects\/[^/]+\/files\/preview(?:\?.*)?$/, (r) => {
    const path = new URL(r.request().url()).searchParams.get("path") ?? "";
    return r.fulfill(json({ type: "text", projectName: PROJECT, path, name: path, content }));
  });
}

async function login(page) {
  await page.goto(`${WEB_ORIGIN}/`);
  await page
    .getByLabel("密码")
    .or(page.getByLabel("Password"))
    .fill(await readAppPassword());
  await page.getByRole("button", { name: /登录|Sign in/ }).click();
  await page.waitForTimeout(600);
}

async function connectSocket(page) {
  const sockets = [];
  await page.routeWebSocket(/\/claude-stream(\?|$)/, (ws) => sockets.push(ws));
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}/session/${SESSION_ID}`);
  const deadline = Date.now() + 12000;
  while (sockets.length === 0 && Date.now() < deadline) await page.waitForTimeout(100);
  const socket = sockets.at(-1);
  if (!socket) throw new Error("claude-stream WS 未建立");
  socket.send(JSON.stringify({ type: "session_init", resume: false }));
  return socket;
}

function fixtureText() {
  const cols = Array.from({ length: 8 }, (_, i) => `HEAD-${i + 1}`);
  const cell = (r, c) => `CELL_${r}_${c}_${"X".repeat(36)}`;
  const table = [
    `| ${cols.join(" | ")} |`,
    `| ${cols.map(() => "---").join(" | ")} |`,
    ...Array.from(
      { length: 45 },
      (_, r) => `| ${cols.map((_, c) => cell(r + 1, c + 1)).join(" | ")} |`,
    ),
  ].join("\n");
  const code = Array.from(
    { length: 56 },
    (_, i) =>
      `const cacheKeyLine${String(i + 1).padStart(2, "0")} = "CACHE_${i + 1}_${"Z".repeat(60)}";`,
  ).join("\n");
  const mermaid = "flowchart LR\n  A[开始] --> B[加载] --> C[完成]";
  const longParagraph = `${"长段落标记用于验证局部放大按钮的进入阈值和阅读宽度：这段文字会重复很多次来撑出超过十二行的纵向高度，同时在查看器中保持舒适阅读宽度。".repeat(16)} 结束长段落标记。`;
  return [
    "短段落标记：这是一段短说明。",
    "",
    longParagraph,
    "",
    table,
    "",
    "```typescript",
    code,
    "```",
    "",
    "```mermaid",
    mermaid,
    "```",
  ].join("\n");
}

function sendFixture(socket) {
  socket.send(
    JSON.stringify({
      type: "user",
      uuid: "uuid-lz-user",
      message: {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG_BASE64 },
          },
          { type: "text", text: "用户图片说明" },
        ],
      },
    }),
  );
  socket.send(
    JSON.stringify({
      type: "assistant",
      uuid: "uuid-lz-assistant",
      message: {
        id: "msg-lz-assistant",
        role: "assistant",
        content: [{ type: "text", text: fixtureText() }],
      },
    }),
  );
  socket.send(JSON.stringify({ type: "result", uuid: "uuid-lz-result", result: "ok" }));
}

async function waitChatBlocks(page) {
  await page
    .locator('[data-chat-bubble="assistant"]')
    .filter({ hasText: "结束长段落标记。" })
    .first()
    .waitFor({ timeout: 12000 });
  await page.waitForFunction(
    () =>
      !!document.querySelector('[data-content-expand-block="table"] [data-content-expand]') &&
      !!document.querySelector('[data-content-expand-block="code"] [data-content-expand]') &&
      !!document.querySelector('[data-content-expand-block="diagram"] [data-content-expand]'),
    { timeout: 8000 },
  );
  await page.waitForFunction(
    () => {
      const block = [...document.querySelectorAll('[data-content-expand-block="paragraph"]')].find(
        (el) => el.textContent.includes("长段落标记"),
      );
      return !!block?.querySelector("[data-content-expand]");
    },
    { timeout: 8000 },
  );
  await page
    .locator('[data-content-expand-block="diagram"] svg')
    .first()
    .waitFor({ timeout: 12000 });
  await page.waitForTimeout(250);
}

function viewerState(page) {
  return page.evaluate(() => {
    const v = document.querySelector("[data-content-zoom-viewer]");
    if (!v) return null;
    const stage = v.querySelector("[data-content-zoom-stage]");
    const content = v.querySelector("[data-content-zoom-content]");
    const percent = v.querySelector("[data-content-zoom-percent]")?.textContent?.trim() ?? "";
    const rect = v.getBoundingClientRect();
    const cs = getComputedStyle(v);
    const stageRect = stage?.getBoundingClientRect();
    const contentRect = content?.getBoundingClientRect();
    const transform = content ? getComputedStyle(content).transform : "";
    const scale = transform.startsWith("matrix(") ? Number(transform.slice(7).split(",")[0]) : 1;
    return {
      kind: v.getAttribute("data-content-zoom-kind"),
      percent,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      vw: window.innerWidth,
      vh: window.innerHeight,
      padding: {
        top: parseFloat(cs.paddingTop),
        right: parseFloat(cs.paddingRight),
        bottom: parseFloat(cs.paddingBottom),
        left: parseFloat(cs.paddingLeft),
      },
      stage: stage
        ? {
            scrollLeft: stage.scrollLeft,
            scrollTop: stage.scrollTop,
            scrollWidth: stage.scrollWidth,
            scrollHeight: stage.scrollHeight,
            clientWidth: stage.clientWidth,
            clientHeight: stage.clientHeight,
            rect: stageRect
              ? {
                  left: stageRect.left,
                  top: stageRect.top,
                  width: stageRect.width,
                  height: stageRect.height,
                }
              : null,
          }
        : null,
      content: content
        ? {
            scale,
            width: contentRect?.width ?? 0,
            height: contentRect?.height ?? 0,
            userSelect: getComputedStyle(content).userSelect,
            rect: contentRect
              ? {
                  left: contentRect.left,
                  top: contentRect.top,
                  width: contentRect.width,
                  height: contentRect.height,
                }
              : null,
          }
        : null,
      stageUserSelect: stage ? getComputedStyle(stage).userSelect : "",
    };
  });
}

async function waitViewer(page) {
  await page.locator("[data-content-zoom-viewer]").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(250);
}

async function waitPercent(page, expected) {
  try {
    await page.waitForFunction(
      (value) =>
        document.querySelector("[data-content-zoom-percent]")?.textContent?.trim() === value,
      expected,
      { timeout: 3000 },
    );
  } catch (error) {
    const actual = await page.evaluate(
      () => document.querySelector("[data-content-zoom-percent]")?.textContent?.trim() ?? "(none)",
    );
    console.error(`  [probe] waitPercent 期望 ${expected} 实际 ${actual}`);
    throw error;
  }
}

async function closeViewerByEscape(page) {
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("[data-content-zoom-viewer]"), {
    timeout: 4000,
  });
  await page.waitForTimeout(160);
}

function viewerTextRect(page, needle) {
  return page.evaluate((text) => {
    const root = document.querySelector("[data-content-zoom-viewer]");
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes(text)) {
        node = walker.currentNode;
        break;
      }
    }
    if (!node) return null;
    const idx = node.textContent.indexOf(text);
    const range = document.createRange();
    range.setStart(node, idx);
    range.setEnd(node, idx + text.length);
    const rect = range.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
    };
  }, needle);
}

async function chatTextRect(page, needle) {
  return page.evaluate((text) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes(text)) {
        node = walker.currentNode;
        break;
      }
    }
    if (!node) return null;
    const idx = node.textContent.indexOf(text);
    const range = document.createRange();
    range.setStart(node, idx);
    range.setEnd(node, idx + text.length);
    const rect = range.getBoundingClientRect();
    return { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
  }, needle);
}

async function dispatchTouchLongPress(page, x, y, waitMs = 650) {
  await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      el?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "touch",
          isPrimary: true,
          pointerId: 91,
        }),
      );
    },
    { x, y },
  );
  await page.waitForTimeout(waitMs);
  await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y) ?? document.body;
      el.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "touch",
          isPrimary: true,
          pointerId: 91,
        }),
      );
    },
    { x, y },
  );
}

function openBubbleMenuCards(page) {
  return page.evaluate(
    () =>
      [...document.querySelectorAll(".lg-context-menu-card")].filter(
        (card) => card.getAttribute("data-phase") === "open",
      ).length,
  );
}

async function mobileChat(browser) {
  console.log("M: 移动聊天流——整条放大已删 / 局部按钮 / 表格查看器 / 用户图片");
  const ctx = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);
  const socket = await connectSocket(page);
  sendFixture(socket);
  await waitChatBlocks(page);

  // M1 无整条气泡放大入口；双击不出现全屏阅读器。
  const wholeExpand = await page.evaluate(() => {
    const bubble = document.querySelector('[data-chat-bubble="assistant"]');
    if (!bubble) return { buttons: -1, cursor: "" };
    const labels = [...bubble.querySelectorAll("button")].map(
      (b) => b.getAttribute("aria-label") ?? "",
    );
    return {
      buttons: labels.filter((l) => l === "展开" || l === "退出全屏").length,
      cursor: getComputedStyle(bubble).cursor,
    };
  });
  check(wholeExpand.buttons === 0, "M1 助手气泡无整条「展开」按钮", wholeExpand);
  const shortRect = await chatTextRect(page, "短段落标记");
  await page.mouse.dblclick(shortRect.cx, shortRect.cy);
  await page.waitForTimeout(450);
  const dblDialogs = await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length);
  check(dblDialogs === 0, "M1 双击气泡正文不打开全屏阅读器", { dblDialogs });

  // M2 块内显式放大按钮。
  const blockCounts = await page.evaluate(() => {
    const count = (kind) =>
      document.querySelectorAll(`[data-content-expand-block="${kind}"]`).length;
    const btn = (kind) =>
      document.querySelectorAll(`[data-content-expand-block="${kind}"] [data-content-expand]`)
        .length;
    const shortP = [...document.querySelectorAll('[data-chat-bubble="assistant"] p')].find((p) =>
      p.textContent.includes("短段落标记"),
    );
    return {
      tableBlocks: count("table"),
      codeBlocks: count("code"),
      diagramBlocks: count("diagram"),
      paragraphBlocks: count("paragraph"),
      tableButtons: btn("table"),
      codeButtons: btn("code"),
      diagramButtons: btn("diagram"),
      paragraphButtons: btn("paragraph"),
      shortFound: !!shortP,
      shortHasBlock: !!shortP?.closest('[data-content-expand-block="paragraph"]'),
      paragraphTexts: [...document.querySelectorAll('[data-content-expand-block="paragraph"]')].map(
        (el) => el.textContent.slice(0, 12),
      ),
    };
  });
  check(
    blockCounts.tableBlocks === 1 && blockCounts.tableButtons === 1,
    "M2 表格块有 1 个放大按钮",
    blockCounts,
  );
  check(
    blockCounts.codeBlocks === 1 && blockCounts.codeButtons === 1,
    "M2 代码块有 1 个放大按钮",
    blockCounts,
  );
  check(
    blockCounts.diagramBlocks === 1 && blockCounts.diagramButtons === 1,
    "M2 Mermaid 图有 1 个放大按钮",
    blockCounts,
  );
  check(
    blockCounts.paragraphBlocks === 1 && blockCounts.paragraphButtons === 1,
    "M2 仅长段落有放大按钮（1 块 1 按钮）",
    blockCounts,
  );
  check(
    blockCounts.shortFound &&
      !blockCounts.shortHasBlock &&
      blockCounts.paragraphTexts.every((text) => !text.includes("短段落标记")),
    "M2 短段落无放大按钮/无块容器",
    blockCounts,
  );
  const hit = await page.evaluate(() => {
    const b = document.querySelector('[data-content-expand-block="table"] [data-content-expand]');
    const r = b?.getBoundingClientRect();
    return r ? { width: r.width, height: r.height } : null;
  });
  check(hit && hit.width >= 43.5 && hit.height >= 43.5, "M2 触屏放大按钮命中区 ≥44×44", hit);

  // 按钮布局（§6.84 P1-2）：段落按钮 absolute 贴右上 + 段落预留 44px gutter；表格按钮在
  // 滚动容器「外侧」独立 gutter 列（不浮在可见表头/单元格上——宽表滚动到任意位置都不遮挡）。
  const blockLayout = await page.evaluate(() => {
    const pBlock = [...document.querySelectorAll('[data-content-expand-block="paragraph"]')].find(
      (el) => el.textContent.includes("长段落标记"),
    );
    const p = pBlock?.querySelector(":scope > p");
    const pBtn = pBlock?.querySelector("[data-content-expand]");
    const tBlock = document.querySelector('[data-content-expand-block="table"]');
    const table = tBlock?.querySelector("table");
    const tScroll = table?.parentElement;
    const tBtn = tBlock?.querySelector("[data-content-expand]");
    if (!pBlock || !p || !pBtn || !tBlock || !tScroll || !tBtn) return null;
    const pr = p.getBoundingClientRect();
    const br = pBlock.getBoundingClientRect();
    const btnR = pBtn.getBoundingClientRect();
    const tbr = tBlock.getBoundingClientRect();
    const tsr = tScroll.getBoundingClientRect();
    const tBtnR = tBtn.getBoundingClientRect();
    // 表格按钮命中区与「可见」首行单元格/表头格的几何重叠采样：单元格先按滚动容器视口
    // 裁剪（overflow 裁剪掉的部分不可见，其 rect 仍可伸进 gutter 区，不能算重叠）。
    const overlap = [];
    const cells = [...tBlock.querySelectorAll("tr:first-child > *")];
    for (const cell of cells) {
      const r = cell.getBoundingClientRect();
      const vx0 = Math.max(r.left, tsr.left);
      const vx1 = Math.min(r.right, tsr.right);
      const vy0 = Math.max(r.top, tsr.top);
      const vy1 = Math.min(r.bottom, tsr.bottom);
      if (vx1 - vx0 <= 0.5 || vy1 - vy0 <= 0.5) continue;
      const x0 = Math.max(vx0, tBtnR.left);
      const x1 = Math.min(vx1, tBtnR.right);
      const y0 = Math.max(vy0, tBtnR.top);
      const y1 = Math.min(vy1, tBtnR.bottom);
      if (x1 - x0 > 0.5 && y1 - y0 > 0.5) {
        overlap.push({
          text: cell.textContent.slice(0, 10),
          l: Math.round(vx0),
          r: Math.round(vx1),
        });
      }
    }
    return {
      pFirstChild: pBlock.firstElementChild === p,
      pCount: pBlock.querySelectorAll("p").length,
      btnPosition: getComputedStyle(pBtn).position,
      pBlockHeightMinusText: br.height - pr.height,
      tableBlockHeightMinusScroll: tbr.height - Math.max(tsr.height, tBtnR.height),
      btnRightGap: br.right - btnR.right,
      btnTopGap: btnR.top - br.top,
      pPadRight: parseFloat(getComputedStyle(p).paddingRight),
      tableBtnOutsideScroll: tBtnR.left >= tsr.right - 0.5 || tBtnR.right <= tsr.left + 0.5,
      tableBtnRightGap: tbr.right - tBtnR.right,
      tableBtnTopGap: tBtnR.top - tbr.top,
      tableBtnOverlapCells: overlap,
    };
  });
  check(
    blockLayout?.pFirstChild && blockLayout.pCount === 1 && blockLayout.btnPosition === "absolute",
    "M2 长段落 <p> 恒为块首子，放大按钮 absolute（DOM 结构稳定）",
    blockLayout,
  );
  check(
    blockLayout &&
      Math.abs(blockLayout.pBlockHeightMinusText) <= 1.5 &&
      Math.abs(blockLayout.tableBlockHeightMinusScroll) <= 1.5,
    "M2 段落/表格块无额外控制行高度（段落 absolute 不占流高；表格块高 = max(表格, 按钮)）",
    blockLayout,
  );
  check(
    blockLayout &&
      blockLayout.btnRightGap >= 0 &&
      blockLayout.btnTopGap >= 0 &&
      blockLayout.pPadRight >= 43.5,
    "M2 触屏长段落预留 44px gutter，按钮贴右上不压正文",
    blockLayout,
  );
  check(
    blockLayout &&
      blockLayout.tableBtnOutsideScroll &&
      blockLayout.tableBtnRightGap >= 0 &&
      blockLayout.tableBtnRightGap < 1 &&
      blockLayout.tableBtnTopGap >= 0 &&
      blockLayout.tableBtnOverlapCells.length === 0,
    "M2t 宽表放大按钮在滚动容器外右侧 gutter 列，不压任何可见表头/单元格（§6.84 P1-2）",
    blockLayout,
  );

  // M2t 表格列宽与横向滚动（redesign-v2 §6.84）：宽表按内容撑开并经 .mdtable-scroll
  // 横向滚动；滚动条分支（reviewer P1-1）computed 断：基础 scrollbar-color:auto（断全局
  // html scrollbar-color 继承）+ ::-webkit-scrollbar 伪元素 8px 生效（自绘不被标准属性压掉）
  // + 样式表落盘 @supports not selector(::-webkit-scrollbar) 分支（Firefox 标准属性）+ 真厚度
  // （desktop 上下文 ignoreDefaultArgs: ["--hide-scrollbars"] 下量 offsetHeight-clientHeight）。
  const tableScroll = await page.evaluate(() => {
    const tBlock = document.querySelector('[data-content-expand-block="table"]');
    const table = tBlock?.querySelector("table");
    const scroller = table?.parentElement;
    if (!tBlock || !table || !scroller) return null;
    const scs = getComputedStyle(scroller);
    const tcs = getComputedStyle(table);
    const firstRow = [...(table.querySelector("tr")?.children ?? [])];
    const cells = firstRow.map((c) => Math.round(c.getBoundingClientRect().width));
    const tdMax = getComputedStyle(table.querySelector("td")).maxWidth;
    const before = scroller.scrollLeft;
    scroller.scrollLeft = 999999;
    const maxScrollLeft = scroller.scrollLeft;
    scroller.scrollLeft = 0;
    return {
      hasScrollerClass: scroller.classList.contains("mdtable-scroll"),
      overflowX: scs.overflowX,
      touchAction: scs.touchAction,
      scrollbarWidth: scs.scrollbarWidth,
      scrollbarColor: scs.scrollbarColor,
      supportsWebkitSelector: CSS.supports("selector(::-webkit-scrollbar)"),
      pseudoHeight: getComputedStyle(scroller, "::-webkit-scrollbar").height,
      thumbBg: getComputedStyle(scroller, "::-webkit-scrollbar-thumb").backgroundColor,
      thumbRadius: getComputedStyle(scroller, "::-webkit-scrollbar-thumb").borderRadius,
      clientWidth: scroller.clientWidth,
      scrollWidth: scroller.scrollWidth,
      before,
      maxScrollLeft,
      tableWidth: Math.round(table.getBoundingClientRect().width),
      widthCss: tcs.width,
      cellCount: cells.length,
      cellMin: Math.min(...cells),
      cellMax: Math.max(...cells),
      tdMaxWidth: tdMax,
      tdMaxWidthPx: parseFloat(tdMax),
    };
  });
  check(
    tableScroll?.hasScrollerClass &&
      tableScroll.overflowX === "auto" &&
      tableScroll.scrollWidth > tableScroll.clientWidth,
    "M2t 宽表横向溢出（scrollWidth > clientWidth）且经 .mdtable-scroll 横滚",
    tableScroll,
  );
  check(
    tableScroll &&
      tableScroll.maxScrollLeft > 0 &&
      tableScroll.maxScrollLeft + tableScroll.clientWidth >= tableScroll.scrollWidth - 2,
    "M2t 宽表可横向滚到最右端",
    tableScroll,
  );
  // ::-webkit-scrollbar 伪元素规则不暴露在 Chromium CSSOM（cssRules 里读不到），
  // 规则正文改为直接核 stylesheet 文本（静态规则落盘 + computed 伪元素双证）。
  const cssHref = await page.evaluate(
    () =>
      [...document.querySelectorAll('link[rel="stylesheet"]')]
        .map((link) => link.getAttribute("href"))
        .find(Boolean) ?? null,
  );
  const cssText = cssHref ? await (await fetch(new URL(cssHref, WEB_ORIGIN))).text() : "";
  const webkitScrollbarRule = /\.mdtable-scroll::-webkit-scrollbar\s*\{[^}]*height:\s*8px/.test(
    cssText,
  );
  const supportsFirefoxBranch = /@supports\s+not\s+selector\(::-webkit-scrollbar\)/.test(cssText);
  check(
    tableScroll?.scrollbarColor === "auto" &&
      tableScroll.supportsWebkitSelector &&
      tableScroll.pseudoHeight === "8px" &&
      tableScroll.thumbRadius === "999px" &&
      tableScroll.thumbBg !== "rgba(0, 0, 0, 0)" &&
      tableScroll.touchAction.includes("pan-x") &&
      webkitScrollbarRule &&
      supportsFirefoxBranch,
    "M2t 表格滚动条走自绘分支（scrollbar-color:auto 断继承 + 伪元素 8px/圆角/thumb 色 + @supports not selector 落盘 + touch-action pan-x）",
    { ...tableScroll, webkitScrollbarRule, supportsFirefoxBranch },
  );
  check(
    tableScroll &&
      tableScroll.tdMaxWidthPx === 256 &&
      tableScroll.cellCount === 8 &&
      tableScroll.cellMin >= 200 &&
      tableScroll.cellMax <= 258,
    "M2t 宽表单元格不被压扁且受 16rem cap 约束（200 ≤ 列宽 ≤ 258，td max-width 256px）",
    tableScroll,
  );

  // I1 用户气泡图片点击打开全屏 ImageLightbox。
  const imageButton = page.locator('[data-chat-bubble="user"] button.cursor-zoom-in').first();
  check((await imageButton.count()) === 1, "I1 用户气泡图片可点击放大");
  await imageButton.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  await imageButton.click();
  await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: 4000 });
  await page.waitForTimeout(200);
  const lightbox = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    const r = d?.getBoundingClientRect();
    const img = d?.querySelector("img");
    return {
      rect: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
      vw: window.innerWidth,
      vh: window.innerHeight,
      hasImg: !!img,
    };
  });
  check(
    lightbox.rect &&
      Math.abs(lightbox.rect.left) < 1 &&
      Math.abs(lightbox.rect.top) < 1 &&
      Math.abs(lightbox.rect.width - lightbox.vw) < 1 &&
      Math.abs(lightbox.rect.height - lightbox.vh) < 1,
    "I1 用户图片 lightbox 全屏覆盖视口",
    lightbox,
  );
  check(lightbox.hasImg, "I1 lightbox 内图片在场", lightbox);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 4000 });

  // M3 表格查看器。
  await page.locator('[data-content-expand-block="table"] [data-content-expand]').click();
  await waitViewer(page);
  await waitPercent(page, "80%");
  let st = await viewerState(page);
  check(st?.kind === "table", "M3 表格查看器 kind=table", st?.kind);
  check(
    Math.abs(st.rect.left) < 1 &&
      Math.abs(st.rect.top) < 1 &&
      Math.abs(st.rect.width - st.vw) < 1 &&
      Math.abs(st.rect.height - st.vh) < 1,
    "M3 查看器全屏覆盖视口",
    { rect: st.rect, vw: st.vw, vh: st.vh },
  );
  check(
    st.padding.top >= 11 &&
      st.padding.right >= 11 &&
      st.padding.bottom >= 11 &&
      st.padding.left >= 11,
    "M3 查看器四边 safe-area 内距 ≥12px",
    st.padding,
  );
  check(Math.abs(st.content.scale - 0.8) < 0.01, "M3 表格初始缩放 80%（transform scale=0.8）", {
    percent: st.percent,
    scale: st.content.scale,
  });
  check(
    st.stage.scrollWidth > st.stage.clientWidth && st.stage.scrollHeight > st.stage.clientHeight,
    "M3 sizer 撑出横纵滚动范围",
    {
      scrollWidth: st.stage.scrollWidth,
      clientWidth: st.stage.clientWidth,
      scrollHeight: st.stage.scrollHeight,
      clientHeight: st.stage.clientHeight,
    },
  );
  // 查看器内长按不属于气泡（Portal fiber 仍冒泡回气泡）：不得弹出气泡菜单。
  const viewerCell = await viewerTextRect(page, "HEAD-1");
  if (viewerCell) await dispatchTouchLongPress(page, viewerCell.cx, viewerCell.cy);
  const menuInsideViewer = await openBubbleMenuCards(page);
  check(!!viewerCell && menuInsideViewer === 0, "M3 查看器内触屏长按不开气泡菜单", {
    viewerCell,
    menuInsideViewer,
  });
  await page.evaluate(() => {
    const stage = document.querySelector("[data-content-zoom-stage]");
    stage.scrollLeft = 999999;
    stage.scrollTop = 999999;
  });
  await page.waitForTimeout(150);
  st = await viewerState(page);
  check(
    st.stage.scrollLeft > 0 &&
      st.stage.scrollLeft + st.stage.clientWidth >= st.stage.scrollWidth - 2,
    "M3 可横向滚到内容右端",
    { scrollLeft: st.stage.scrollLeft, scrollWidth: st.stage.scrollWidth },
  );
  check(
    st.stage.scrollTop > 0 &&
      st.stage.scrollTop + st.stage.clientHeight >= st.stage.scrollHeight - 2,
    "M3 可纵向滚到内容底端",
    { scrollTop: st.stage.scrollTop, scrollHeight: st.stage.scrollHeight },
  );
  const toolbarHit = await page.evaluate(() => {
    const b = document.querySelector('[data-content-zoom-viewer] button[aria-label="放大"]');
    const r = b?.getBoundingClientRect();
    return r ? { width: r.width, height: r.height } : null;
  });
  check(
    toolbarHit && toolbarHit.width >= 43.5 && toolbarHit.height >= 43.5,
    "M3 触屏工具栏按钮命中区 ≥44×44",
    toolbarHit,
  );
  await page.locator('[data-content-zoom-viewer] button[aria-label="放大"]').click();
  await waitPercent(page, "100%");
  await page.waitForTimeout(100);
  st = await viewerState(page);
  check(
    st.percent === "100%" && Math.abs(st.content.scale - 1) < 0.01,
    "M3 放大按钮 → 100%（transform scale=1）",
    { percent: st.percent, scale: st.content.scale },
  );
  await page.locator('[data-content-zoom-viewer] button[aria-label="重置缩放"]').click();
  await waitPercent(page, "80%");
  await page.waitForTimeout(120);
  st = await viewerState(page);
  check(
    st.stage.scrollLeft === 0 &&
      st.stage.scrollTop === 0 &&
      Math.abs(st.content.scale - 0.8) < 0.01,
    "M3 重置缩放 → 80% 且滚动归零",
    { scrollLeft: st.stage.scrollLeft, scrollTop: st.stage.scrollTop, scale: st.content.scale },
  );
  await page.locator('[data-content-zoom-viewer] button[aria-label="缩小"]').click();
  await waitPercent(page, "64%");
  await page.locator('[data-content-zoom-viewer] button[aria-label="重置缩放"]').click();
  await waitPercent(page, "80%");
  await closeViewerByEscape(page);
  check(true, "M3 Esc 关闭表格查看器");

  // M3b Mermaid 图查看器（消费已渲染 svg，不重新 parse；inline 副本卸载防同 id 冲突）。
  await page.locator('[data-content-expand-block="diagram"] [data-content-expand]').click();
  await waitViewer(page);
  st = await viewerState(page);
  check(st?.kind === "diagram", "M3b Mermaid 查看器 kind=diagram", st?.kind);
  const diagramDom = await page.evaluate(() => ({
    viewerSvg: document.querySelectorAll("[data-content-zoom-viewer] svg").length,
    mermaidSvgIds: [...document.querySelectorAll('svg[id^="mmd-"]')].map((el) => el.id),
    inlineSvg: document.querySelectorAll('[data-content-expand-block="diagram"] svg[id^="mmd-"]')
      .length,
    expandBlock: document.querySelectorAll('[data-content-expand-block="diagram"]').length,
  }));
  check(
    diagramDom.viewerSvg >= 1 &&
      diagramDom.mermaidSvgIds.length === 1 &&
      diagramDom.inlineSvg === 0,
    "M3b Mermaid 查看器打开时仅一份 mmd SVG（inline 副本已卸载）",
    diagramDom,
  );
  await closeViewerByEscape(page);
  const restoredMermaid = await page.evaluate(
    () => document.querySelectorAll('[data-content-expand-block="diagram"] svg[id^="mmd-"]').length,
  );
  check(restoredMermaid === 1, "M3b 关闭查看器后 inline Mermaid 恢复且唯一", { restoredMermaid });

  // M3c 长文本段落查看器（初始 1x，阅读宽度受限，水平居中）。
  await page.locator('[data-content-expand-block="paragraph"] [data-content-expand]').click();
  await waitViewer(page);
  st = await viewerState(page);
  check(st?.kind === "text" && st.percent === "100%", "M3c 长段落查看器 kind=text 初始 100%", {
    kind: st?.kind,
    percent: st?.percent,
  });
  check(
    st.content.width <= 768 + 2 && st.content.width >= 240,
    "M3c 长段落阅读宽度受限（≤768px）",
    { width: st.content.width },
  );
  const textCenterGap = await page.evaluate(() => {
    const stage = document
      .querySelector("[data-content-zoom-viewer]")
      ?.querySelector("[data-content-zoom-stage]")
      ?.getBoundingClientRect();
    const content = document
      .querySelector("[data-content-zoom-viewer]")
      ?.querySelector("[data-content-zoom-content]")
      ?.getBoundingClientRect();
    if (!stage || !content) return null;
    return {
      left: content.left - stage.left,
      right: stage.right - content.right,
      delta: Math.abs(content.left - stage.left - (stage.right - content.right)),
    };
  });
  check(
    textCenterGap && textCenterGap.delta <= 2,
    "M3c 长段落查看器阅读列在舞台水平居中",
    textCenterGap,
  );
  await closeViewerByEscape(page);

  await ctx.close();
}

async function desktopChat(browser) {
  console.log("D: 桌面——代码查看器滚动/Ctrl+滚轮缩放/文字选择/复制/关闭回焦");
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "zh-CN",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await ctx.newPage();
  await setupMocks(page);
  await login(page);
  const socket = await connectSocket(page);
  sendFixture(socket);
  await waitChatBlocks(page);

  // M2t-d 实体滚动条厚度（reviewer P1-1 真厚度断言）：launch 关闭 --hide-scrollbars 后，
  // 宽表 scroller 的 offsetHeight - clientHeight = 上下边框 2 + 横向滚动条 8（自绘 8px）。
  // ::-webkit-scrollbar 被标准属性压掉时会变成原生 thin（10px）或 15px → 断言失败。
  const scrollbarThickness = await page.evaluate(() => {
    const tBlock = document.querySelector('[data-content-expand-block="table"]');
    const scroller = tBlock?.querySelector("table")?.parentElement;
    if (!scroller) return null;
    const cs = getComputedStyle(scroller);
    return {
      offsetHeight: scroller.offsetHeight,
      clientHeight: scroller.clientHeight,
      borderTop: parseFloat(cs.borderTopWidth),
      borderBottom: parseFloat(cs.borderBottomWidth),
      barHeight:
        scroller.offsetHeight -
        scroller.clientHeight -
        parseFloat(cs.borderTopWidth) -
        parseFloat(cs.borderBottomWidth),
    };
  });
  check(
    scrollbarThickness && Math.abs(scrollbarThickness.barHeight - 8) <= 1,
    "M2t-d 宽表横向滚动条实体厚度 = 8px（自绘分支生效，非原生 thin 10px / 默认 15px）",
    scrollbarThickness,
  );

  await page.locator('[data-content-expand-block="code"] [data-content-expand]').click();
  await waitViewer(page);
  await waitPercent(page, "100%");
  let st = await viewerState(page);
  check(st?.kind === "code", "D1 代码查看器 kind=code", st?.kind);
  check(
    Math.abs(st.rect.left) < 1 &&
      Math.abs(st.rect.top) < 1 &&
      Math.abs(st.rect.width - st.vw) < 1 &&
      Math.abs(st.rect.height - st.vh) < 1,
    "D1 代码查看器全屏覆盖视口",
    { rect: st.rect, vw: st.vw, vh: st.vh },
  );

  // 普通滚轮：原生滚动，不改缩放。
  const stageBox = st.stage.rect;
  await page.mouse.move(stageBox.left + stageBox.width / 2, stageBox.top + 350);
  await page.mouse.wheel(0, 420);
  await page.waitForTimeout(350);
  st = await viewerState(page);
  check(st.stage.scrollTop > 0, "D1 普通滚轮原生滚动（scrollTop > 0）", st.stage.scrollTop);
  check(st.percent === "100%", "D1 普通滚轮不改缩放", st.percent);

  // Ctrl+滚轮：缩放；焦点下内容锚点不动。
  const focalX = stageBox.left + stageBox.width / 2 - st.stage.rect.left;
  const focalY = stageBox.top + 350 - st.stage.rect.top;
  const originBefore = {
    x: st.content.rect.left - st.stage.rect.left,
    y: st.content.rect.top - st.stage.rect.top,
  };
  const pointBefore = {
    x: (focalX - originBefore.x) / st.content.scale,
    y: (focalY - originBefore.y) / st.content.scale,
  };
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -260);
  await page.keyboard.up("Control");
  await page.waitForFunction(
    () =>
      parseFloat(document.querySelector("[data-content-zoom-percent]")?.textContent ?? "0") > 100,
    { timeout: 3000 },
  );
  await page.waitForTimeout(150);
  st = await viewerState(page);
  const pct = parseFloat(st.percent);
  check(pct > 100 && pct <= 300, "D1 Ctrl+滚轮放大（百分比 >100%）", st.percent);
  check(Math.abs(st.content.scale - pct / 100) < 0.02, "D1 缩放百分比与 transform scale 一致", {
    percent: st.percent,
    scale: st.content.scale,
  });
  const originAfter = {
    x: st.content.rect.left - st.stage.rect.left,
    y: st.content.rect.top - st.stage.rect.top,
  };
  const anchorDriftPx = {
    x: Math.abs(((focalX - originAfter.x) / st.content.scale - pointBefore.x) * st.content.scale),
    y: Math.abs(((focalY - originAfter.y) / st.content.scale - pointBefore.y) * st.content.scale),
  };
  check(
    anchorDriftPx.x <= 2.5 && anchorDriftPx.y <= 2.5,
    "D1 Ctrl+滚轮缩放焦点锚点不跳（误差 ≤2.5px）",
    { anchorDriftPx, focalX, focalY, scale: st.content.scale },
  );
  await page.locator('[data-content-zoom-viewer] button[aria-label="重置缩放"]').click();
  await waitPercent(page, "100%");
  await page.waitForTimeout(120);
  st = await viewerState(page);
  check(
    st.stage.scrollTop === 0 && st.stage.scrollLeft === 0 && Math.abs(st.content.scale - 1) < 0.01,
    "D1 重置后 100% 且滚动归零",
    { scrollTop: st.stage.scrollTop, scale: st.content.scale },
  );

  // 查看器内文字可原生拖选。
  check(
    st.stageUserSelect !== "none" && st.content.userSelect !== "none",
    "D1 查看器内容 user-select 非 none",
    { stage: st.stageUserSelect, content: st.content.userSelect },
  );
  const codeRect = await viewerTextRect(page, "cacheKeyLine01");
  check(!!codeRect, "D1 查看器中命中代码文本");
  if (codeRect) {
    await page.mouse.move(codeRect.left + 1, codeRect.cy);
    await page.mouse.down();
    await page.mouse.move(codeRect.right - 1, codeRect.cy, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  }
  const selection = await page.evaluate(() => document.getSelection()?.toString() ?? "");
  check(
    selection.includes("cacheKeyLine01"),
    "D1 查看器内鼠标拖选选中代码文本",
    selection.slice(0, 80),
  );

  // 复制按钮写入剪贴板。
  await page.locator('[data-content-zoom-viewer] button[aria-label^="复制"]').click();
  await page.waitForTimeout(300);
  const clipboard = await page.evaluate(async () => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return "";
    }
  });
  check(
    clipboard.includes("cacheKeyLine01"),
    "D1 查看器复制按钮写入代码内容",
    clipboard.slice(0, 60),
  );

  // 查看器内右键不属于气泡（Portal fiber 仍冒泡回气泡）：不弹气泡菜单、不拦截原生右键菜单。
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.evaluate(() => {
    window.__czMenuPrevented = null;
    document.addEventListener(
      "contextmenu",
      (event) => {
        setTimeout(() => {
          window.__czMenuPrevented = event.defaultPrevented;
        }, 0);
      },
      { capture: true, once: true },
    );
  });
  if (codeRect) await page.mouse.click(codeRect.cx, codeRect.cy, { button: "right" });
  await page.waitForTimeout(180);
  const viewerCtx = await page.evaluate(() => ({
    prevented: window.__czMenuPrevented,
    cards: [...document.querySelectorAll(".lg-context-menu-card")].filter(
      (card) => card.getAttribute("data-phase") === "open",
    ).length,
  }));
  check(
    !!codeRect && viewerCtx.cards === 0 && viewerCtx.prevented === false,
    "D1 查看器内桌面右键不开气泡菜单且不拦截原生菜单",
    viewerCtx,
  );

  // 关闭按钮关闭 + 焦点归还放大触发钮。
  await page.locator('[data-content-zoom-viewer] button[aria-label="关闭"]').click();
  await page.waitForFunction(() => !document.querySelector("[data-content-zoom-viewer]"), {
    timeout: 4000,
  });
  await page.waitForTimeout(220);
  const focusBack = await page.evaluate(() => {
    const el = document.activeElement;
    return {
      tag: el?.tagName ?? "",
      isExpand: el?.hasAttribute("data-content-expand") ?? false,
    };
  });
  check(focusBack.isExpand, "D1 关闭按钮关闭并回焦原放大触发钮", focusBack);

  // D2 桌面长段落查看器：阅读列在舞台水平居中。
  await page.locator('[data-content-expand-block="paragraph"] [data-content-expand]').click();
  await waitViewer(page);
  await waitPercent(page, "100%");
  st = await viewerState(page);
  const textGap = {
    left: st.content.rect.left - st.stage.rect.left,
    right:
      st.stage.rect.left + st.stage.rect.width - (st.content.rect.left + st.content.rect.width),
  };
  check(st.kind === "text" && st.percent === "100%", "D2 桌面长段落查看器 kind=text 初始 100%", {
    kind: st.kind,
    percent: st.percent,
  });
  check(
    Math.abs(textGap.left - textGap.right) <= 2 && textGap.left >= 0,
    "D2 桌面长段落查看器阅读列水平居中",
    { textGap, stageWidth: st.stage.rect?.width, contentWidth: st.content.rect?.width },
  );
  await closeViewerByEscape(page);

  await ctx.close();
}

async function filesPreview(browser) {
  console.log("F: Files 预览（MarkdownString 默认关闭局部放大）");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  await setupFileMocks(page);
  await login(page);
  await page.evaluate(() => {
    for (const k of ["workbenchPanelTabs", "workbenchPanelActive"]) {
      localStorage.removeItem(k);
    }
    localStorage.setItem("workbenchRightCollapsed", JSON.stringify(false));
  });
  await page.goto(`${WEB_ORIGIN}/projects/${PROJECT}`);
  await page.waitForSelector("[data-desktop-inspector]", { timeout: 8000 });
  await page.waitForTimeout(500);
  await page.locator("[data-desktop-inspector] .setrow", { hasText: "README.md" }).first().click();
  await page.waitForSelector(".tb", { timeout: 8000 });
  await page.waitForSelector("text=Local Zoom Docs", { timeout: 8000 });
  await page.waitForSelector("text=CELL-ALPHA", { timeout: 8000 });
  await page.waitForSelector("text=FCELL_1_1", { timeout: 8000 });
  await page.waitForTimeout(300);
  const state = await page.evaluate(() => ({
    tables: document.querySelectorAll("table").length,
    pres: document.querySelectorAll("pre").length,
    expandButtons: document.querySelectorAll("[data-content-expand]").length,
    expandBlocks: document.querySelectorAll("[data-content-expand-block]").length,
  }));
  check(state.tables >= 1 && state.pres >= 1, "F1 Files 预览正常渲染表格/代码块", state);
  check(
    state.expandButtons === 0 && state.expandBlocks === 0,
    "F1 Files 预览零局部放大按钮/块容器",
    state,
  );
  // F1t 窄表满宽不溢（expand === null 分支同样走 .mdtable-scroll + .mdtable，§6.84）。
  const filesTables = await page.evaluate(() => {
    const tables = [...document.querySelectorAll("table")];
    return tables.map((table) => {
      const scroller = table.parentElement;
      const firstText = table.querySelector("tr:first-child > *")?.textContent ?? "";
      return {
        kind: firstText.startsWith("FHEAD") ? "wide" : "narrow",
        hasScrollerClass: scroller?.classList.contains("mdtable-scroll"),
        hasTableClass: table.classList.contains("mdtable"),
        clientWidth: scroller?.clientWidth ?? 0,
        scrollWidth: scroller?.scrollWidth ?? 0,
        tableWidth: Math.round(table.getBoundingClientRect().width),
        tdMaxWidth: getComputedStyle(table.querySelector("td")).maxWidth,
        overflowX: scroller ? getComputedStyle(scroller).overflowX : "",
      };
    });
  });
  const narrowTable = filesTables.find((t) => t.kind === "narrow");
  const wideFileTable = filesTables.find((t) => t.kind === "wide");
  check(
    narrowTable?.hasScrollerClass &&
      narrowTable.hasTableClass &&
      narrowTable.overflowX === "auto" &&
      narrowTable.scrollWidth === narrowTable.clientWidth &&
      Math.abs(narrowTable.tableWidth - narrowTable.clientWidth) <= 1 &&
      narrowTable.tdMaxWidth === "256px",
    "F1t 窄表 min-width:100% 铺满容器不溢出（scrollWidth == clientWidth，td max-width 256px）",
    narrowTable,
  );
  check(
    wideFileTable?.hasScrollerClass &&
      wideFileTable.hasTableClass &&
      wideFileTable.overflowX === "auto" &&
      wideFileTable.scrollWidth > wideFileTable.clientWidth + 200 &&
      wideFileTable.tdMaxWidth === "256px",
    "F1t Files 宽表同样走 .mdtable-scroll 溢出可横滚（td max-width 256px，§6.84）",
    wideFileTable,
  );
  await ctx.close();
}

(async () => {
  const css = await verifyCssFlushed({
    origin: WEB_ORIGIN,
    expectClasses: [
      "select-text",
      "cursor-zoom-in",
      "mdtable-scroll",
      "mdtable",
      "max-w-[var(--markdown-table-cell-max)]",
    ],
  });
  if (!css.pass) {
    console.error(css.details.join("\n"));
    process.exit(1);
  }
  // ignoreDefaultArgs 关闭 Playwright 默认注入的 --hide-scrollbars：M2t-d 需要量实体滚动条
  // 厚度（隐藏滚动条时 offsetHeight - clientHeight 恒等于边框、厚度不可测）。
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    await mobileChat(browser);
    await desktopChat(browser);
    await filesPreview(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n=== content-local-zoom: ${passCount} pass / ${failCount} fail ===`);
  if (failCount > 0) process.exitCode = 1;
})();
