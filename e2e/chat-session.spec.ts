import { expect, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD ?? "secret";
// id 必须带 `chat_` 前缀：桌面中栏打开靠 workbench focus effect 的 `focusId.startsWith("chat_")`
// 判定 chat（无前缀会被当 agent/terminal session 处理、找不到 projectName 而不开 tab）。
const chatId = "chat_e2e-1";
const displayName = "Pi Chat (e2e)";

// Collect browser console errors during the test to catch React runtime errors
// (e.g. "Rendered fewer hooks than expected") that error boundaries swallow.
function collectConsoleErrors(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  return () => {
    const reactErrors = errors.filter(
      (e) =>
        e.includes("Rendered fewer hooks") ||
        e.includes("Rendered more hooks") ||
        e.includes("should have a queue"),
    );
    if (reactErrors.length > 0) {
      throw new Error(`React runtime errors in browser console:\n${reactErrors.join("\n")}`);
    }
  };
}

test("Chat: session list + detail render pi stream frames with firecrawl tool-call", async ({
  page,
}) => {
  const assertNoConsoleErrors = collectConsoleErrors(page);

  // Mock the chat-session list REST (ChatOverview query).
  await page.route(new RegExp("/api/chat-sessions$"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sessions: [
          {
            id: chatId,
            displayName,
            status: "idle",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
    });
  });

  // Mock the chat-session detail REST.
  await page.route(new RegExp(`/api/chat-sessions/${chatId}$`), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session: {
          id: chatId,
          displayName,
          status: "idle",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }),
    });
  });

  // Mock the pi stream WebSocket. The adapter batches frames between
  // history_start/history_end and live_start/live_end, so the mock must send
  // both windows (the live window carries the pi_event sequence). tool-call
  // renders via getToolRenderer("firecrawl_search") → FirecrawlSearchToolUI.
  await page.routeWebSocket(new RegExp(`/api/chat-sessions/${chatId}/stream`), (ws) => {
    ws.onMessage((message) => {
      // Client sends heartbeat pings; the e2e window is well under 25s, ignore.
      void message;
    });
    const frames = [
      { type: "session_init", resume: false },
      { type: "history_start", count: 0 },
      { type: "history_end" },
      { type: "live_start", count: 6 },
      { type: "pi_user_echo", text: "搜一下最新的 AI 资讯", uuid: "e2e-u1" },
      {
        type: "pi_event",
        event: {
          type: "message_start",
          message: { role: "user", content: "搜一下最新的 AI 资讯", timestamp: 1 },
        },
      },
      {
        type: "pi_event",
        event: {
          type: "message_end",
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "t1",
                name: "firecrawl_search",
                arguments: { query: "latest AI news" },
              },
              { type: "text", text: "这是搜索结果摘要。" },
            ],
            stopReason: "stop",
            timestamp: 2,
          },
        },
      },
      {
        type: "pi_event",
        event: {
          type: "message_end",
          message: {
            role: "toolResult",
            toolCallId: "t1",
            toolName: "firecrawl_search",
            content: [{ type: "text", text: "result body" }],
            isError: false,
            timestamp: 3,
          },
        },
      },
      { type: "live_end" },
    ];
    for (const frame of frames) ws.send(JSON.stringify(frame));
  });

  await page.goto("/");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Desktop workbench (Phase 1+) — gate on the workbench being interactive
  // before navigating to the chat list route.
  await expect(page.getByRole("button", { name: "Agent", exact: true })).toBeVisible({
    timeout: 15_000,
  });

  // Chat mode list (/projects?mode=chat): the mocked session row renders.
  await page.goto("/projects?mode=chat");
  const listRow = page.getByText(displayName, { exact: true });
  await expect(listRow).toBeVisible({ timeout: 15_000 });

  // 桌面端点 chat 行 → 中栏打开（workbench focus URL /projects/session/chat_xxx，带
  // ?mode=chat 保持 Chat 模式 tab），非移动端全屏 /chat/$id。
  await listRow.click();
  await expect(page).toHaveURL(new RegExp(`/projects/session/${chatId}(\\?mode=chat)?$`), {
    timeout: 15_000,
  });

  // user echo bubble + assistant text + firecrawl tool badge (FirecrawlSearchToolUI,
  // badge = "Firecrawl Search", not the GenericToolUI "Tool" label).
  await expect(page.getByText("搜一下最新的 AI 资讯")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("这是搜索结果摘要。")).toBeVisible();
  await expect(page.getByText("Firecrawl Search", { exact: true })).toBeVisible();
  await expect(page.getByText("latest AI news")).toBeVisible();

  assertNoConsoleErrors();
});

/**
 * 移动端 /chat/$id 全屏会话（2026-12-10 六轮定案）：聊天型与项目页 L1 同语义——根层从屏顶
 * （y=0）起、导航行浮层、线程滚动器**盒顶 = 0**（让位 padding 属于滚动内容），滚起内容穿到
 * 导航玻璃背后（scroll edge effect）；导航材质在滚过阈值后浮现。
 *
 * 终端会话按用户拍板保持「内容让位」（不穿透），不在本用例范围。
 */
test.describe("mobile chat detail root-bleeds under nav glass", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("scroller box starts at physical top; nav material appears when scrolled", async ({
    page,
  }) => {
    const assertNoConsoleErrors = collectConsoleErrors(page);
    const chatId = "chat_e2e-nav";
    const name = "Pi Chat (mobile nav e2e)";
    const now = new Date().toISOString();

    await page.route(new RegExp(`/api/chat-sessions/${chatId}$`), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          session: {
            id: chatId,
            displayName: name,
            status: "idle",
            createdAt: now,
            updatedAt: now,
          },
        }),
      });
    });
    // 足量消息撑出滚动量（滚动盒顶才可断言；virtualized 列表尾部必须可达）。
    await page.routeWebSocket(new RegExp(`/api/chat-sessions/${chatId}/stream`), (ws) => {
      const frames: unknown[] = [
        { type: "session_init", resume: false },
        { type: "history_start", count: 0 },
        { type: "history_end" },
        { type: "live_start", count: 24 },
        // 用户/助手交替：连续 assistant 帧会按「流式累积」互相替换（pi-adapter
        // applyPiFrame 尾部合并语义），交替才能累积出足量滚动内容。
        ...Array.from({ length: 12 }, (_, i) => [
          { type: "pi_user_echo", text: `question ${i}`, uuid: `e2e-nav-u${i}` },
          {
            type: "pi_event",
            event: {
              type: "message_end",
              message: {
                role: "assistant",
                content: [{ type: "text", text: `answer ${i} ${"内容填充 ".repeat(12)}` }],
                stopReason: "stop",
                timestamp: i,
              },
            },
          },
        ]).flat(),
        { type: "live_end" },
      ];
      for (const frame of frames) ws.send(JSON.stringify(frame));
    });

    await page.goto("/");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.goto(`/chat/${chatId}`);
    await expect(page.locator("[data-nav-title]")).toContainText(name, { timeout: 15_000 });
    await expect(page.getByText("answer 11", { exact: false })).toBeVisible({
      timeout: 15_000,
    });

    // 模拟真机 safe-area（浏览器环境 env()=0）：顶带 = 47，导航行 = 52（token）。
    const geo = () =>
      page.evaluate(() => {
        document.documentElement.style.setProperty("--shell-safe-area-top", "47px");
        const main = document.querySelector("main");
        const nav = document.querySelector("[data-nav-bar]");
        const mat = document.querySelector("[data-nav-material]");
        const scroller = [...document.querySelectorAll<HTMLElement>("*")].find(
          (el) =>
            /(auto|scroll)/.test(getComputedStyle(el).overflowY) &&
            el.scrollHeight > el.clientHeight + 20,
        );
        const rect = (el: Element | null) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { top: Math.round(r.top), height: Math.round(r.height) };
        };
        return {
          mainPadTop: main ? getComputedStyle(main).paddingTop : null,
          navPosition: nav ? getComputedStyle(nav).position : null,
          navRect: rect(nav),
          matRect: rect(mat),
          matOpacity: mat ? getComputedStyle(mat).opacity : null,
          scrollerRect: rect(scroller ?? null),
          scrollerPadTop: scroller ? getComputedStyle(scroller).paddingTop : null,
          scrollerTop: scroller?.scrollTop ?? null,
        };
      });

    const before = await geo();
    // 根层不垫 safe-area；导航行浮层落在安全区下缘；材质层上延铺满 0 → 行底。
    expect(before.mainPadTop).toBe("0px");
    expect(before.navPosition).toBe("absolute");
    expect(before.navRect?.top).toBe(47);
    expect(before.matRect?.top).toBe(0);
    expect(before.matRect?.height).toBe(99);
    // 滚动器盒顶 = 物理屏顶；让位 = 1rem + safe + 导航行（padding 属滚动内容）。
    expect(before.scrollerRect?.top).toBe(0);
    expect(before.scrollerPadTop).toBe("115px");

    // 会话初始贴底（sticky-bottom）→ 材质已浮现是正确语义；先滚回顶部应隐去、再滚下浮现。
    const setScrollTop = (top: number) =>
      page.evaluate((value) => {
        const el = [...document.querySelectorAll<HTMLElement>("*")].find(
          (candidate) =>
            /(auto|scroll)/.test(getComputedStyle(candidate).overflowY) &&
            candidate.scrollHeight > candidate.clientHeight + 20,
        );
        if (el) el.scrollTop = value;
      }, top);
    await setScrollTop(0);
    await expect.poll(async () => (await geo()).matOpacity, { timeout: 5_000 }).toBe("0");
    await setScrollTop(300);
    await expect.poll(async () => (await geo()).matOpacity, { timeout: 5_000 }).toBe("1");

    assertNoConsoleErrors();
  });
});
