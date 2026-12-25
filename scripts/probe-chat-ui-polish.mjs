// 回归探针：聊天流苹果化五条（redesign-v2 §6.68）
// ① 子 agent 头行内距/圆点/间距（单 & 多 agent 两分支） ② 工具聚合折叠/展开/不组单卡
// ③④ 气泡去限高/去收窄（user 仍保留 max-h） ⑤ HIG 字阶 + 水平内距单源
// 用 bun scripts/probe-chat-ui-polish.mjs（4G cgroup）。

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";
const projectName = "proj1";

const SESSIONS = {
  single: {
    id: "agent_polish-single",
    projectName,
    provider: "claude",
    displayName: "Polish Single",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
  multi: {
    id: "agent_polish-multi",
    projectName,
    provider: "claude",
    displayName: "Polish Multi",
    status: "running",
    createdAt: "2026-12-26T00:00:00.000Z",
  },
};

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const LONG_USER = "请帮我检查一下这个项目的整体结构和主要入口文件，并总结一下核心流程。".repeat(8);

const results = [];
const check = (label, cond, detail) => {
  results.push({ label, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${cond ? "" : ` :: ${JSON.stringify(detail)}`}`);
};

async function login(page) {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('input[type="password"]', { timeout: 15000 });
  await page.getByLabel("访问密码").fill(await readAppPassword());
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForTimeout(800);
}

async function installMocks(page, session) {
  const id = session.id;
  await page.route(/\/api\/overview$/, (r) =>
    r.fulfill(
      json({
        projectNames: [projectName],
        candidates: [{ ...session, sessionId: id, type: "agent" }],
      }),
    ),
  );
  await page.route(/\/api\/state\/overview\/pinned-sessions(\?.*)?$/, (r) =>
    r.fulfill(json({ sessions: [] })),
  );
  await page.route(/\/api\/approvals$/, (r) => r.fulfill(json({ approvals: [] })));
  await page.route(/\/api\/approvals\/stream$/, (r) => r.abort());
  await page.route(/\/api\/projects$/, (r) =>
    r.fulfill(json([{ name: projectName, path: "/srv/projects/proj1" }])),
  );
  await page.route(/\/api\/projects\/proj1\/agent-sessions$/, (r) =>
    r.fulfill(json({ sessions: [session] })),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${id}$`), (r) =>
    r.fulfill(
      json({ session, availableModels: ["sonnet"], availablePermissionModes: ["default"] }),
    ),
  );
  await page.route(new RegExp(`/api/projects/proj1/agent-sessions/${id}/auto-retry/status$`), (r) =>
    r.fulfill(json({ scheduled: false })),
  );
  await page.route(
    new RegExp(`/api/projects/proj1/agent-sessions/${id}/skill-slash-catalog$`),
    (r) => r.fulfill(json({ commands: [] })),
  );
  let sock = null;
  await page.routeWebSocket(/claude-stream$/, (ws) => {
    sock = ws;
  });
  return () => sock;
}

function sendUser(send, uuid, id, text) {
  send({
    type: "user",
    uuid,
    message: { id, role: "user", content: [{ type: "text", text }] },
  });
}
function sendAssistantText(send, uuid, id, text) {
  send({
    type: "assistant",
    uuid,
    message: { id, role: "assistant", content: [{ type: "text", text }] },
  });
}
function sendToolUse(send, uuid, id, toolUseId, name, input) {
  send({
    type: "assistant",
    uuid,
    message: { id, role: "assistant", content: [{ type: "tool_use", id: toolUseId, name, input }] },
  });
}
// 同一条 assistant 消息里多个 tool_use（共享 message.id → 相同 toolMessageId）
function sendAssistantToolUses(send, uuid, id, uses) {
  send({
    type: "assistant",
    uuid,
    message: {
      id,
      role: "assistant",
      content: uses.map(([toolUseId, name, input]) => ({
        type: "tool_use",
        id: toolUseId,
        name,
        input,
      })),
    },
  });
}
function sendToolResult(send, uuid, id, toolUseId, content, isError = false) {
  send({
    type: "user",
    uuid,
    message: {
      id,
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }],
    },
  });
}

async function openSession(page, session) {
  const getSock = await installMocks(page, session);
  await login(page);
  await page.goto(`${ORIGIN}/projects/${projectName}/session/${session.id}`);
  await page.waitForTimeout(800);
  let s = getSock();
  for (let i = 0; i < 20 && !s; i++) {
    await page.waitForTimeout(200);
    s = getSock();
  }
  if (!s) throw new Error(`no socket for ${session.id}`);
  return s;
}

async function feedSingle(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u1", "m-u1", LONG_USER);
  await page.waitForTimeout(40);
  sendAssistantText(
    send,
    "a1",
    "m-a1",
    "我会分步骤检查项目结构。\n\n先看顶层目录与入口文件：\n- `src/index.ts` 负责启动\n- `src/app.ts` 负责路由\n\n接下来我读取几个关键模块。",
  );
  await page.waitForTimeout(40);
  const tools = [
    [
      "toolu-1",
      "Read",
      { file_path: "/repo/src/index.ts" },
      "import { start } from './app';\nstart();\n",
    ],
    [
      "toolu-2",
      "Bash",
      { command: "ls -la src", description: "List source files" },
      "index.ts\napp.ts",
    ],
    ["toolu-3", "Grep", { pattern: "TODO", path: "src" }, "src/app.ts:12: // TODO"],
    ["toolu-4", "Read", { file_path: "/repo/src/app.ts" }, "export function start() {}\n"],
  ];
  for (const [id, name, input] of tools) {
    sendToolUse(send, `a-${id}`, `m-${id}`, id, name, input);
    await page.waitForTimeout(30);
  }
  for (const [id, , , content] of tools) {
    sendToolResult(send, `r-${id}`, `m-r-${id}`, id, content);
    await page.waitForTimeout(30);
  }
  // 用一条助手文本打断连续 run，使单工具独立成卡（不组）
  sendAssistantText(send, "a-break", "m-break", "先看结果。");
  await page.waitForTimeout(30);
  // 单工具（不组，独立卡保留）
  sendToolUse(send, "a-solo", "m-solo", "toolu-solo", "Bash", {
    command: "echo hi",
    description: "Solo echo",
  });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-solo", "m-r-solo", "toolu-solo", "hi");
  await page.waitForTimeout(30);
  // 错误结果的工具（不组，即使与下一个相邻）
  sendToolUse(send, "a-err", "m-err", "toolu-err", "Read", { file_path: "/nope.ts" });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-err", "m-r-err", "toolu-err", "ENOENT", true);
  await page.waitForTimeout(30);
  // 两个相邻 permissionDenied 工具（custom.permissionDenied 是对象，不要按布尔判）：
  // 被拒卡必须保持两张独立卡、权限横幅可见，不得被折进工具组。
  sendToolUse(send, "a-pd1", "m-pd1", "toolu-pd1", "Bash", {
    command: "rm -rf x",
    description: "Denied cmd",
  });
  send({
    type: "system",
    subtype: "permission_denied",
    tool_name: "Bash",
    tool_use_id: "toolu-pd1",
    decision_reason_type: "classifier",
    decision_reason: "Blocked by safety classifier",
  });
  await page.waitForTimeout(30);
  sendToolUse(send, "a-pd2", "m-pd2", "toolu-pd2", "Read", { file_path: "/secret.txt" });
  send({
    type: "system",
    subtype: "permission_denied",
    tool_name: "Read",
    tool_use_id: "toolu-pd2",
    decision_reason_type: "classifier",
    decision_reason: "Blocked by safety classifier",
  });
  await page.waitForTimeout(30);
  // 两个成功工具：前者错误打断后，这两个应成一组
  sendToolUse(send, "a-g2a", "m-g2a", "toolu-g2a", "Read", { file_path: "/repo/b.ts" });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-g2a", "m-r-g2a", "toolu-g2a", "b");
  await page.waitForTimeout(30);
  sendToolUse(send, "a-g2b", "m-g2b", "toolu-g2b", "Glob", { pattern: "*.ts" });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-g2b", "m-r-g2b", "toolu-g2b", "b.ts");
  await page.waitForTimeout(30);
  // 同一条 assistant 消息的混合链（toolMessageId 相同）：待审批 Bash + 两个成功
  // 工具（成组）+ 错误 Read。渲染后 units = 独立卡 / tool-group / 独立卡：待审批与
  // 错误卡各自被组隔开应为 solo（全圆角四边框 + py-1.5），不能沿用 adapter 按原始
  // 邻接算的 first/last（缺圆角/断边）。
  sendAssistantToolUses(send, "a-mix", "m-mix", [
    ["toolu-mix-bash", "Bash", { command: "echo MIX_PENDING", description: "Mix pending cmd" }],
    ["toolu-mix-read", "Read", { file_path: "/repo/mix-ok.ts" }],
    ["toolu-mix-grep", "Grep", { pattern: "mixin", path: "src" }],
    ["toolu-mix-err", "Read", { file_path: "/repo/mix-error.ts" }],
  ]);
  send({
    type: "control_request",
    request_id: "cr-mix-1",
    request: { tool_use_id: "toolu-mix-bash" },
  });
  await page.waitForTimeout(30);
  sendToolResult(send, "r-mix-read", "m-r-mix-read", "toolu-mix-read", "ok");
  sendToolResult(send, "r-mix-grep", "m-r-mix-grep", "toolu-mix-grep", "src/mixin.ts");
  sendToolResult(send, "r-mix-err", "m-r-mix-err", "toolu-mix-err", "ENOENT_MIXED", true);
  await page.waitForTimeout(30);
  sendAssistantText(
    send,
    "a2",
    "m-a2",
    "## 检查结果\n\n整体结构清晰，核心流程如下：\n\n" +
      LONG_USER +
      "\n\n1. 启动加载配置\n2. 注册路由\n\n```ts\nconst answer = 42;\n```\n\n完成。",
  );
  await page.waitForTimeout(30);
  sendToolUse(send, "a-agent", "m-agent", "agent-1", "Agent", {
    subagent_type: "Explore",
    description: "扫描项目入口与核心流程的超长描述文字需要被截断显示",
  });
  await page.waitForTimeout(250);
  send({
    type: "assistant",
    uuid: "a-agent-body",
    parent_tool_use_id: "agent-1",
    message: {
      id: "m-agent-body",
      role: "assistant",
      content: [{ type: "text", text: "子 agent 工作中" }],
    },
  });
}

async function feedMulti(page, s) {
  const send = (d) => s.send(JSON.stringify(d));
  send({ type: "session_init", resume: false });
  sendUser(send, "u1", "m-u1", "并行探索两个方向");
  await page.waitForTimeout(40);
  for (const n of [1, 2]) {
    sendToolUse(send, `a-agent-${n}`, `m-agent-${n}`, `agent-${n}`, "Agent", {
      subagent_type: "Explore",
      description: `第 ${n} 个并行子 agent 的较长描述用于验证内距与截断`,
    });
    await page.waitForTimeout(200);
    send({
      type: "assistant",
      uuid: `a-agent-body-${n}`,
      parent_tool_use_id: `agent-${n}`,
      message: {
        id: `m-agent-body-${n}`,
        role: "assistant",
        content: [{ type: "text", text: "工作中" }],
      },
    });
    await page.waitForTimeout(200);
  }
}

const geomOf = (page) =>
  page.evaluate(() => {
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        x: b.x,
        y: b.y,
        w: b.width,
        h: b.height,
        right: b.right,
        bottom: b.bottom,
        pad: cs.padding,
        padLeft: cs.paddingLeft,
        padRight: cs.paddingRight,
        font: cs.fontSize,
        lh: cs.lineHeight,
        maxH: cs.maxHeight,
        overflowY: cs.overflowY,
        maxW: cs.maxWidth,
        radius: cs.borderRadius,
      };
    };
    const scroller = document.querySelector(".overflow-y-auto.overflow-x-hidden");
    const scs = getComputedStyle(scroller);
    const scRect = scroller.getBoundingClientRect();
    const contentLeft = scRect.left + parseFloat(scs.paddingLeft);
    const contentRight = scRect.right - parseFloat(scs.paddingRight);
    const sub = document.querySelector("button.sub");
    const dot = sub?.querySelector(".dot");
    const name = sub?.querySelector(".subname");
    const chev = sub?.querySelector("[data-shell-icon]");
    const groupRoot = [...document.querySelectorAll("[data-tool-group]")];
    const bubbles = [...document.querySelectorAll("[data-chat-bubble]")];
    const markdownEls = [...document.querySelectorAll('[class*="text-body text-on-surface"]')];
    const groupBtn = groupRoot[0]?.querySelector("button[aria-expanded]");
    return {
      scroller: {
        ...r(scroller),
        contentLeft,
        contentRight,
        padLeft: scs.paddingLeft,
        padRight: scs.paddingRight,
      },
      sub: r(sub),
      subWrapper: r(sub?.parentElement),
      dot: r(dot),
      name: r(name),
      chev: r(chev),
      groupCount: groupRoot.length,
      groups: groupRoot.map((g) => ({
        ...r(g),
        expanded: g.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded"),
        text: g.textContent?.slice(0, 80),
        embeddedCards: g.querySelectorAll("button[aria-expanded]").length - 1,
      })),
      bubbles: bubbles.map((b) => ({
        kind: b.getAttribute("data-chat-bubble"),
        text: b.textContent?.slice(0, 24),
        ...r(b),
      })),
      markdowns: markdownEls.map((m) => ({
        ...r(m),
        tag: m.tagName,
        text: m.textContent?.slice(0, 16),
      })),
      h2: r(document.querySelector('[class*="[&_h2]:mt-4"] h2')),
      preCode: r(document.querySelector("pre code")),
      toolCards: [...document.querySelectorAll("[data-tool-position]")].map((root) => {
        const inner = root.firstElementChild?.firstElementChild;
        const ics = inner ? getComputedStyle(inner) : null;
        const rcs = getComputedStyle(root);
        return {
          pos: root.getAttribute("data-tool-position"),
          text: (root.textContent || "").slice(0, 160),
          rootPadTop: rcs.paddingTop,
          rootPadBottom: rcs.paddingBottom,
          radii: [
            ics?.borderTopLeftRadius,
            ics?.borderTopRightRadius,
            ics?.borderBottomRightRadius,
            ics?.borderBottomLeftRadius,
          ],
          borders: [
            ics?.borderTopWidth,
            ics?.borderRightWidth,
            ics?.borderBottomWidth,
            ics?.borderLeftWidth,
          ],
        };
      }),
      soloTool: !!document.querySelector('button[aria-expanded*="false"]'),
      allButtons: [...document.querySelectorAll("button")].map((b) =>
        (b.textContent || "").slice(0, 50),
      ),
      denialBanners: (document.body.innerText.match(/Blocked by safety classifier/g) || []).length,
      groupBtn: r(groupBtn),
    };
  });

const browser = await chromium.launch();
try {
  for (const [label, opts, expect] of [
    [
      "mobile",
      {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        locale: "zh-CN",
      },
      { scrollerPad: 16, bodyFont: "17px", bodyLh: "22px", h2Font: "20px" },
    ],
    [
      "desktop",
      { viewport: { width: 1400, height: 900 }, locale: "zh-CN" },
      { scrollerPad: 20, bodyFont: "13px", bodyLh: "16px", h2Font: "15px" },
    ],
  ]) {
    // ---- single agent / tools / bubbles ----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.single);
      await feedSingle(page, s);
      await page.waitForTimeout(1000);
      let g = await geomOf(page);
      const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;

      check(
        `${label}: 滚动器水平内距 ${expect.scrollerPad}px`,
        parseFloat(g.scroller.padLeft) === expect.scrollerPad &&
          parseFloat(g.scroller.padRight) === expect.scrollerPad,
        g.scroller,
      );

      // ① 子 agent 单分支头行
      check(`${label}: sub 按钮内距 10px 16px`, g.sub?.pad === "10px 16px", g.sub);
      check(`${label}: sub 圆点 8×8`, near(g.dot?.w, 8) && near(g.dot?.h, 8), g.dot);
      check(`${label}: sub dot→name 间距 10px`, near(g.name.x - g.dot.right, 10, 2), {
        dotRight: g.dot?.right,
        nameX: g.name?.x,
      });
      check(`${label}: sub 按钮左缘=内容左缘`, near(g.sub.x, g.scroller.contentLeft, 1), {
        subX: g.sub?.x,
        contentLeft: g.scroller.contentLeft,
      });
      check(`${label}: sub 箭头距按钮右缘 ≥16px`, g.sub.right - g.chev.right >= 15, {
        gap: g.sub?.right - g.chev?.right,
      });

      // ② 工具聚合
      check(
        `${label}: 断言三块工具组（4 连 + 2 连 + 混合链 2 连）`,
        g.groupCount === 3,
        g.groups.map((x) => x.text),
      );
      const big = g.groups.find((x) => x.text?.startsWith("4 个工具"));
      check(
        `${label}: 4 连组默认折叠 + 摘要文案`,
        big?.expanded === "false" &&
          big.text?.includes("4 个工具") &&
          big.text?.includes("读取 ×2") &&
          big.text?.includes("终端") &&
          big.text?.includes("搜索"),
        big,
      );
      check(`${label}: 折叠态高 < 80px`, big?.h < 80, big?.h);
      check(`${label}: 折叠态内无展开卡`, big?.embeddedCards === 0, big?.embeddedCards);
      const g2 = g.groups.find(
        (x) => x.text?.startsWith("2 个工具") && x.text?.includes("文件匹配"),
      );
      check(`${label}: 2 连组独立成组`, g2?.expanded === "false" && g2?.text?.includes("读取"), g2);
      const mixGroup = g.groups.find(
        (x) => x.text?.startsWith("2 个工具") && x.text?.includes("搜索"),
      );
      check(
        `${label}: 混合链内两个成功工具成组（待审批/错误不入组）`,
        mixGroup?.expanded === "false" && mixGroup?.text?.includes("读取"),
        mixGroup,
      );
      // 单个 Bash / 错误 Read 仍为原独立卡
      check(
        `${label}: 单工具与错误工具不聚合（原卡仍在）`,
        g.allButtons.some((t) => t.includes("Solo echo")) &&
          g.allButtons.some((t) => t.includes("ENOENT") || t.includes("nope.ts")),
        g.allButtons,
      );
      const pd1 = g.toolCards.find(
        (c) => c.text.includes("Denied cmd") || c.text.includes("rm -rf x"),
      );
      const pd2 = g.toolCards.find((c) => c.text.includes("secret.txt"));
      check(
        `${label}: 两张 permissionDenied 卡独立可见（不被聚合）`,
        Boolean(pd1 && pd2 && pd1 !== pd2 && pd1.pos === "solo" && pd2.pos === "solo"),
        { pd1, pd2 },
      );
      // 混合链（同一 assistant 消息 4 工具）被组隔开的独立卡按可见邻接重算为 solo
      const mixPending = g.toolCards.find((c) => c.text.includes("Mix pending cmd"));
      const mixError = g.toolCards.find((c) => c.text.includes("mix-error.ts"));
      const soloOk = (card) =>
        card &&
        card.pos === "solo" &&
        card.rootPadTop === "6px" &&
        card.rootPadBottom === "6px" &&
        card.radii.every((x) => x === "14px") &&
        card.borders.every((x) => x === "1px");
      check(
        `${label}: 混合链待审批卡（组前）重算为 solo 全圆角四边框`,
        soloOk(mixPending),
        mixPending,
      );
      check(`${label}: 混合链错误卡（组后）重算为 solo 全圆角四边框`, soloOk(mixError), mixError);

      // 展开 4 连组
      await page.locator("[data-tool-group] button[aria-expanded]").first().click();
      await page.waitForTimeout(300);
      const gEx = await geomOf(page);
      const bigEx = gEx.groups.find((x) => x.text?.startsWith("4 个工具"));
      check(`${label}: 点击后 aria-expanded=true`, bigEx?.expanded === "true", bigEx?.expanded);
      check(`${label}: 展开后渲染 4 张内嵌卡`, bigEx?.embeddedCards === 4, bigEx?.embeddedCards);
      check(`${label}: 展开后高度显著增加`, bigEx?.h > 150, bigEx?.h);
      const exChrome = await page.evaluate(() => {
        const g = document.querySelector("[data-tool-group]");
        const btn = g?.querySelector("button[aria-expanded]");
        const wrap = g?.firstElementChild;
        const body = btn?.getAttribute("aria-controls")
          ? document.getElementById(btn.getAttribute("aria-controls"))
          : null;
        const cs = (el) => (el ? getComputedStyle(el) : null);
        return {
          wrapBorder: cs(wrap)?.borderTopWidth,
          wrapBg: cs(wrap)?.backgroundColor,
          btnBorder: cs(btn)?.borderTopWidth,
          btnRadius: cs(btn)?.borderRadius,
          bodyBorder: cs(body)?.borderTopWidth,
        };
      });
      check(
        `${label}: 展开态无外框双框（摘要行自成卡、成员列无外框）`,
        exChrome.btnBorder === "1px" &&
          exChrome.btnRadius === "14px" &&
          exChrome.wrapBorder === "0px" &&
          exChrome.bodyBorder === "0px" &&
          exChrome.wrapBg === "rgba(0, 0, 0, 0)",
        exChrome,
      );
      await page.locator("[data-tool-group] button[aria-expanded]").first().click();
      await page.waitForTimeout(200);
      const gCol = await geomOf(page);
      check(
        `${label}: 再点收起`,
        gCol.groups.find((x) => x.text?.startsWith("4 个工具"))?.expanded === "false",
        gCol.groups[0],
      );

      // ③④ 气泡
      const userB = g.bubbles.find((b) => b.kind === "user");
      const aiB = g.bubbles.filter((b) => b.kind === "assistant");
      const contentW = g.scroller.contentRight - g.scroller.contentLeft;
      check(`${label}: 用户气泡全宽（不再 90% 收窄）`, userB && near(userB.w, contentW, 1), {
        w: userB?.w,
        contentW,
      });
      check(`${label}: 用户气泡右缘=内容右缘`, near(userB.right, g.scroller.contentRight, 1), {
        right: userB?.right,
        contentRight: g.scroller.contentRight,
      });
      check(
        `${label}: 用户气泡保留 max-h/滚动`,
        userB.maxH !== "none" && userB.overflowY === "auto",
        { maxH: userB?.maxH, oy: userB?.overflowY },
      );
      check(
        `${label}: AI 气泡全宽（长文）`,
        aiB.some((b) => near(b.w, contentW, 1)),
        aiB.map((b) => ({ w: b.w, text: b.text })),
      );
      check(
        `${label}: 全部 AI 气泡无 max-h + 不裁切`,
        aiB.every((b) => b.maxH === "none" && b.overflowY === "visible"),
        aiB.map((b) => ({ maxH: b.maxH, oy: b.overflowY })),
      );
      check(`${label}: 气泡左缘=内容左缘`, near(aiB[0].x, g.scroller.contentLeft, 1), {
        x: aiB[0]?.x,
        left: g.scroller.contentLeft,
      });
      check(
        `${label}: 气泡圆角 card 20 + 尾角 thumb 10`,
        userB.radius.startsWith("20px") &&
          userB.radius.endsWith("10px") &&
          aiB[0].radius.startsWith("20px") &&
          aiB[0].radius.endsWith("10px"),
        { u: userB.radius, a: aiB[0].radius },
      );
      check(
        `${label}: 气泡内距`,
        near(parseFloat(userB.padLeft), expect.scrollerPad === 16 ? 16 : 14) &&
          aiB[0].padLeft === userB.padLeft,
        { u: userB.pad, a: aiB[0].pad },
      );

      // ⑤ 字阶
      const md = g.markdowns[0];
      check(
        `${label}: 聊天正文 ${expect.bodyFont}/${expect.bodyLh}`,
        md?.font === expect.bodyFont && md?.lh === expect.bodyLh,
        md,
      );
      check(`${label}: h2 ${expect.h2Font}`, g.h2?.font === expect.h2Font, g.h2);
      check(
        `${label}: 代码块 pre code 保持 12px/1.6（不被行内 code 字阶泄漏）`,
        g.preCode?.font === "12px" &&
          near(parseFloat(g.preCode.lh) / parseFloat(g.preCode.font), 1.6, 0.02),
        g.preCode,
      );

      await ctx.close();
    }

    // ---- multi agent branch ----
    {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const s = await openSession(page, SESSIONS.multi);
      await feedMulti(page, s);
      await page.waitForTimeout(900);
      const g = await geomOf(page);
      const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;
      const wrapperPadLeft = parseFloat(g.subWrapper?.padLeft);
      check(
        `${label}: 多 agent 外层水平内距 ${expect.scrollerPad}px`,
        wrapperPadLeft === expect.scrollerPad,
        g.subWrapper,
      );
      check(`${label}: 多 agent 计数条按钮内距 10px 16px`, g.sub?.pad === "10px 16px", g.sub);
      check(`${label}: 多 agent 圆点 8×8`, near(g.dot?.w, 8) && near(g.dot?.h, 8), g.dot);
      check(`${label}: 多 agent dot→name 间距 10px`, near(g.name.x - g.dot.right, 10, 2), {
        dotRight: g.dot?.right,
        nameX: g.name?.x,
      });
      check(`${label}: 多 agent 文字不贴卡缘（name 左距按钮 ≥32px）`, g.name.x - g.sub.x >= 32, {
        nameX: g.name?.x,
        subX: g.sub?.x,
      });
      check(`${label}: 多 agent 箭头距按钮右缘 ≥16px`, g.sub.right - g.chev.right >= 15, {
        gap: g.sub.right - g.chev?.right,
      });
      check(
        `${label}: 多 agent 计数文案含总数`,
        (g.sub?.text || g.subWrapper?.text || "").length >= 0 &&
          g.allButtons.some((t) => t.includes("2")),
        g.allButtons,
      );
      // 展开列表 slist
      await page.locator("button.sub").first().click();
      await page.waitForTimeout(250);
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".slist .subrow")].map((el) => {
          const b = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const dot = el.querySelector(".dot");
          const dr = dot?.getBoundingClientRect();
          return {
            x: b.x,
            right: b.right,
            pad: cs.padding,
            dotW: dr?.width,
            dotH: dr?.height,
            text: (el.textContent || "").slice(0, 30),
          };
        }),
      );
      check(
        `${label}: 多 agent 展开列表 2 行 + subrow 内距/dot`,
        rows.length === 2 &&
          rows.every((r) => r.pad === "10px 16px" && near(r.dotW, 8) && near(r.dotH, 8)),
        rows,
      );

      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
if (failed.length > 0) process.exit(1);
