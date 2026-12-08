// @vitest-environment jsdom

// McpAppCard（MCP Apps 宿主卡片）行为单测：
// - 模板回源成功 → iframe srcdoc + load 后 postMessage 喂 structuredContent
// - structuredContent 更新（load 后）→ 重发
// - 回源失败（ui 关 / 网络）→ 不可用提示而非坏卡
// - 反向通道（阶段 4）：ui/initialize / ping / tools/call 白名单代理 / ui/message 确认闸
//
// jsdom 全局安装与 mock 模式同 settings-notifications.test.tsx 头注；RTL cleanup 手动。
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://app.example/",
  // glisse 玻璃布局/按压动效用 rAF 驱动；jsdom 默认不提供 requestAnimationFrame。
  pretendToBeVisual: true,
});
// jsdom 未实现 <dialog> 的 showModal/close；glisse Dialog 用原生 top layer 打开。
// 最小 shim：置 open + 派发 close（关闭路径只关心 onOpenChange，不依赖真 top layer）。
dom.window.HTMLDialogElement.prototype.showModal = function showModal() {
  this.open = true;
};
dom.window.HTMLDialogElement.prototype.close = function close() {
  if (!this.open) return;
  this.open = false;
  this.dispatchEvent(new dom.window.Event("close"));
};
dom.window.matchMedia = (() => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof dom.window.matchMedia;

const DOM_GLOBAL_KEYS = [
  "Event",
  "CustomEvent",
  "FocusEvent",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "Node",
  "NodeFilter",
  "Element",
  "HTMLElement",
  "HTMLIFrameElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "HTMLTextAreaElement",
  "HTMLAnchorElement",
  "HTMLSelectElement",
  "HTMLLabelElement",
  "getComputedStyle",
  "MutationObserver",
] as const;

// glisse 空闲回调的未执行句柄（用例之间统一清理，见 requestIdleCallback shim）。
const idleHandles = new Set<number>();

function installDomGlobals() {
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document as unknown as Document;
  globalThis.navigator = dom.window.navigator as unknown as Navigator;
  globalThis.localStorage = dom.window.localStorage;
  // jsdom 的 matchMedia 只挂在 window 上；glisse 主题监听调裸 `matchMedia(...)`。
  globalThis.matchMedia = dom.window.matchMedia;
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  // glisse 的首次「预演」走 requestIdleCallback；jsdom 没有 → 它会退到 50ms setTimeout，
  // 常在组件 unmount 之后才触发。补一个立即排队的实现，让预演在挂载期内跑完（浏览器里
  // idle 回调同样发生在组件存活时）。回调里再兜一层：glisse 的预演读 dialog ref 时没有
  // null 保护（dist `useAhead → kind` 读 `dialog.current.className`），组件同轮卸载后
  // 回调仍可能被派发 → TypeError 噪音（26 pass 不受影响），仅 jsdom 面存在。
  // 上一个用例残留的预演回调先清掉（installDomGlobals 每个用例都会重装全局）。
  for (const handle of idleHandles) dom.window.clearTimeout(handle);
  idleHandles.clear();
  const requestIdleCallback = (cb: IdleRequestCallback) => {
    const handle = dom.window.setTimeout(() => {
      idleHandles.delete(handle);
      try {
        cb({ didTimeout: false, timeRemaining: () => 0 });
      } catch {
        // 预演回调落到已卸载的组件上：忽略（见上注）。
      }
    }, 0);
    idleHandles.add(handle);
    return handle;
  };
  const cancelIdleCallback = (id: number) => {
    idleHandles.delete(id);
    dom.window.clearTimeout(id);
  };
  dom.window.requestIdleCallback = requestIdleCallback as never;
  dom.window.cancelIdleCallback = cancelIdleCallback as never;
  // glisse 的 `whenIdle` 判 `"requestIdleCallback" in window` 后调裸全局函数。
  globalThis.requestIdleCallback = requestIdleCallback as never;
  globalThis.cancelIdleCallback = cancelIdleCallback as never;
  for (const key of DOM_GLOBAL_KEYS) {
    globalThis[key] = dom.window[key as keyof typeof dom.window] as never;
  }
}

installDomGlobals();

// glisse 组件（ConfirmDialog → glisse Dialog 的玻璃布局）在 layout effect 里 new
// ResizeObserver；jsdom 没有该 API → 挂空实现（本文件不依赖其回调）。
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

const TEMPLATE_HTML =
  '<!doctype html><html><head></head><body><div id="body"></div><script>0</script></body></html>';

const resourceMock = mock(async () => ({
  mimeType: "text/html;profile=mcp-app",
  html: TEMPLATE_HTML,
}));
const toolCallMock = mock(async () => ({
  content: [{ type: "text", text: "page" }],
  structuredContent: { kind: "wiki-page", slug: "arch", title: "Arch refreshed", markdown: "# v2" },
}));
const actualApi = await import("../../api/client");
mock.module("../../api/client", () => ({
  ...actualApi,
  getProjectMcpUiResource: resourceMock,
  callProjectMcpHubTool: toolCallMock,
}));

const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { getDefaultStore } = await import("jotai");
const { createElement } = await import("react");
const { I18nProvider } = await import("../../i18n/context");
const { McpAppCard } = await import("./mcp-app-card");
const canvasCtxModel = await import("../../lib/canvas-context-model");
const { canvasSelectionContextAtom } = canvasCtxModel;
type CanvasSelectionContext = import("../../lib/canvas-context-model").CanvasSelectionContext;

afterEach(() => cleanup());

beforeEach(() => {
  installDomGlobals();
  localStorage.setItem("lang", "zh");
  resourceMock.mockClear();
  resourceMock.mockImplementation(async () => ({
    mimeType: "text/html;profile=mcp-app",
    html: TEMPLATE_HTML,
  }));
  toolCallMock.mockClear();
});

function renderCard(
  structuredContent: unknown,
  options?: {
    onSendPrompt?: (text: string) => void;
    fill?: boolean;
    sessionId?: string;
    supportsModelContext?: boolean;
  },
): {
  rerender: (sc: unknown) => void;
  view: ReturnType<typeof render>;
} {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const el = (sc: unknown) =>
    createElement(
      I18nProvider,
      null,
      createElement(
        QueryClientProvider,
        { client },
        createElement(McpAppCard, {
          projectName: "test",
          uri: "ui://ar-hub/wiki-page",
          structuredContent: sc,
          fillHeight: options?.fill,
          onSendPrompt: options?.onSendPrompt,
          sessionId: options?.sessionId,
          supportsModelContext: options?.supportsModelContext,
        }),
      ),
    );
  const view = render(el(structuredContent));
  const rerender = (sc: unknown) => {
    view.rerender(el(sc));
  };
  return { rerender, view };
}

const SC = { kind: "wiki-page", slug: "arch", title: "Arch", markdown: "# Arch" };

describe("McpAppCard", () => {
  test("fetch 后渲染 iframe（srcdoc = 模板 html）", async () => {
    const { view } = renderCard(SC);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc") ?? frame.srcDoc).toContain("<!doctype html>");
  });

  // NOTE: jsdom auto-fires load on srcdoc iframe mount, consuming the
  // first-feed slot (fedForRef). Subsequent feeds go through the update
  // effect, which posts to the SAME window we fed — spy the native
  // contentWindow to observe them. Each re-send is 2 messages:
  // host-context-changed (theme) + tool-result (data).
  const toolResultCalls = (postSpy: { mock: { calls: unknown[][] } }) =>
    postSpy.mock.calls.filter(
      (c) => (c[0] as { method?: string })?.method === "ui/notifications/tool-result",
    );

  test("structuredContent 更新重发（ui/notifications/tool-result 形状）", async () => {
    const { rerender, view } = renderCard(SC);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
    const nativeWin = frame.contentWindow as Window;
    const postSpy = mock(() => {});
    Object.defineProperty(nativeWin, "postMessage", { configurable: true, value: postSpy });
    rerender({ ...SC, title: "Arch v1.1" });
    await waitFor(() => expect(toolResultCalls(postSpy).length).toBe(1));
    const payload = toolResultCalls(postSpy)[0][0] as {
      jsonrpc: string;
      method: string;
      params: { structuredContent: unknown };
    };
    expect(payload.jsonrpc).toBe("2.0");
    expect(payload.method).toBe("ui/notifications/tool-result");
    expect(payload.params.structuredContent).toEqual({ ...SC, title: "Arch v1.1" });
    // Host context rides along (theme sync).
    const methods = postSpy.mock.calls.map((c) => (c[0] as { method?: string })?.method);
    expect(methods).toContain("ui/notifications/host-context-changed");
  });

  test("multiple structuredContent updates each re-send", async () => {
    const { rerender, view } = renderCard(SC);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
    const nativeWin = frame.contentWindow as Window;
    const postSpy = mock(() => {});
    Object.defineProperty(nativeWin, "postMessage", { configurable: true, value: postSpy });
    rerender({ ...SC, title: "Arch v2" });
    await waitFor(() => expect(toolResultCalls(postSpy).length).toBe(1));
    rerender({ ...SC, title: "Arch v3" });
    await waitFor(() => expect(toolResultCalls(postSpy).length).toBe(2));
    const second = toolResultCalls(postSpy)[1][0] as {
      params: { structuredContent: { title: string } };
    };
    expect(second.params.structuredContent.title).toBe("Arch v3");
  });

  test("same-template reload (in-frame navigation) never receives data", async () => {
    const { rerender, view } = renderCard(SC);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
    // WindowProxy identity is stable across navigations (contentWindow returns
    // the same proxy), so a real in-frame navigation shows up as a second load
    // with the SAME window — not as a new contentWindow object. Spy the native
    // window and refire load to simulate it.
    const nativeWin = frame.contentWindow as Window;
    const postSpy = mock(() => {});
    Object.defineProperty(nativeWin, "postMessage", { configurable: true, value: postSpy });
    fireEvent.load(frame); // same srcDoc refire = in-frame navigation
    rerender({ ...SC, title: "Arch v9" });
    // Let the update effect run before asserting the negative.
    await new Promise((r) => setTimeout(r, 30));
    expect(postSpy).toHaveBeenCalledTimes(0);
    // Reverse channel is revoked too: requests from the navigated document
    // (same WindowProxy) get no reply.
    window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        source: nativeWin,
        data: { jsonrpc: "2.0", id: 99, method: "ping" },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(postSpy).toHaveBeenCalledTimes(0);
  });

  test("回源失败显示不可用提示（非坏卡）", async () => {
    resourceMock.mockImplementation(async () => {
      throw new Error("404");
    });
    const { view } = renderCard(SC);
    await waitFor(() => expect(view.container.textContent).toContain("应用视图不可用"));
    expect(view.container.querySelector("iframe")).toBeNull();
  });

  test("size-changed 消息驱动 iframe 高度（钳高 + source 校验）", async () => {
    const { view } = renderWindowHeightCase();
    const frame = await waitForIframe(view);
    const win = frame.contentWindow as Window;
    const MsgEvent = dom.window.MessageEvent;
    const send = (height: number, withSource = true) =>
      window.dispatchEvent(
        new MsgEvent("message", {
          ...(withSource ? { source: win } : {}),
          data: {
            jsonrpc: "2.0",
            method: "ui/notifications/size-changed",
            params: { height },
          },
        }),
      );
    // 上报超上限 → 钳到 FRAME_MAX_HEIGHT_PX（420），内容超出在 iframe 文档内滚。
    send(640.4);
    await waitFor(() => expect(frame.style.height).toBe("420px"));
    // 未触顶透传。
    send(380);
    await waitFor(() => expect(frame.style.height).toBe("380px"));
    // 无 source（或 source 不匹配）的消息不得驱动高度。
    send(200, false);
    expect(frame.style.height).toBe("380px");
  });

  test("fillHeight（全屏放大态）忽略上报高度 + 去 mt-2", async () => {
    const { view } = renderWindowHeightCase({ fill: true });
    const frame = await waitForIframe(view);
    expect(frame.className).not.toContain("mt-2");
    const win = frame.contentWindow as Window;
    const MsgEvent = dom.window.MessageEvent;
    window.dispatchEvent(
      new MsgEvent("message", {
        source: win,
        data: {
          jsonrpc: "2.0",
          method: "ui/notifications/size-changed",
          params: { height: 640.4 },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(frame.style.height).toBe("");
  });
});

// 阶段 4 反向通道：帧内 JSON-RPC 请求（id+method）由 latest-ref dispatcher 处理，
// 应答走原生 contentWindow.postMessage。spy 原生 postMessage 后从 frame window
// 派发请求消息，断言按 id 回包的 result/error。
describe("McpAppCard reverse channel", () => {
  const postFromFrame = (frame: HTMLIFrameElement, data: unknown) => {
    window.dispatchEvent(
      new dom.window.MessageEvent("message", { source: frame.contentWindow as Window, data }),
    );
  };
  const replyFor = (
    postSpy: { mock: { calls: unknown[][] } },
    id: number,
  ): { result?: unknown; error?: { code: number; message: string } } | undefined => {
    const hits = postSpy.mock.calls
      .filter((c) => (c[0] as { id?: number })?.id === id)
      .map((c) => c[0] as { result?: unknown; error?: { code: number; message: string } });
    return hits[0];
  };

  // 已喂过数据的卡片（jsdom 自动 load 消耗首喂槽）+ 原生 postMessage spy。
  async function fedCard(options?: {
    onSendPrompt?: (text: string) => void;
    sessionId?: string;
    supportsModelContext?: boolean;
  }) {
    const rendered = renderCard(SC, options);
    const frame = await waitForIframe(rendered.view);
    const postSpy = mock(() => {});
    Object.defineProperty(frame.contentWindow, "postMessage", {
      configurable: true,
      value: postSpy,
    });
    return { frame, postSpy, view: rendered.view };
  }

  test("ui/initialize 应答 hostInfo + hostContext（无确认框）", async () => {
    const { frame, postSpy } = await fedCard();
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 1,
      method: "ui/initialize",
      params: { appInfo: { name: "ar-wiki-page" }, protocolVersion: "2026-01-26" },
    });
    await waitFor(() => expect(replyFor(postSpy, 1)).toBeDefined());
    const result = replyFor(postSpy, 1)?.result as {
      protocolVersion: string;
      hostInfo: { name: string };
      hostCapabilities: { message: Record<string, never> };
      hostContext: { theme: string; locale: string };
    };
    expect(result.protocolVersion).toBe("2026-01-26");
    expect(result.hostInfo.name).toBe("agents-remote");
    expect(result.hostCapabilities).toEqual({ message: {} });
    expect(result.hostContext.theme).toBe("dark");
    // App language preference (localStorage lang=zh), not navigator.language.
    expect(result.hostContext.locale).toBe("zh");
    expect(document.body.textContent).not.toContain("发送到会话");
  });

  test("ping 应答空 result；未知方法应答 -32601", async () => {
    const { frame, postSpy } = await fedCard();
    postFromFrame(frame, { jsonrpc: "2.0", id: 2, method: "ping" });
    postFromFrame(frame, { jsonrpc: "2.0", id: 3, method: "resources/read", params: {} });
    await waitFor(() => expect(replyFor(postSpy, 3)).toBeDefined());
    expect(replyFor(postSpy, 2)?.result).toEqual({});
    expect(replyFor(postSpy, 3)?.error?.code).toBe(-32601);
  });

  test("tools/call 白名单内代理 api 并回 CallToolResult", async () => {
    const { frame, postSpy } = await fedCard();
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "wiki_read", arguments: { slug: "arch" } },
    });
    await waitFor(() => expect(replyFor(postSpy, 4)).toBeDefined());
    expect(toolCallMock).toHaveBeenCalledWith("test", "wiki_read", { slug: "arch" });
    expect(replyFor(postSpy, 4)?.result).toEqual(await toolCallMock.mock.results[0]!.value);
  });

  test("tools/call 白名单外应答 -32602 且不触 api", async () => {
    const { frame, postSpy } = await fedCard();
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "fs_read", arguments: {} },
    });
    await waitFor(() => expect(replyFor(postSpy, 5)).toBeDefined());
    expect(replyFor(postSpy, 5)?.error?.code).toBe(-32602);
    expect(toolCallMock).not.toHaveBeenCalled();
  });

  test("ui/message 确认后回调 onSendPrompt 并回 {}", async () => {
    const onSendPrompt = mock(() => {});
    const { frame, postSpy } = await fedCard({ onSendPrompt });
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 6,
      method: "ui/message",
      params: { role: "user", content: { type: "text", text: "解释一下架构" } },
    });
    // 确认框出现（用户同意闸，SEP-1865 host SHOULD gate）。
    await waitFor(() => expect(document.body.textContent).toContain("发送到会话"));
    const sendButton = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "发送",
    );
    expect(sendButton).toBeDefined();
    fireEvent.click(sendButton as HTMLElement);
    await waitFor(() => expect(onSendPrompt).toHaveBeenCalledWith("解释一下架构"));
    await waitFor(() => expect(replyFor(postSpy, 6)?.result).toEqual({}));
  });

  test("ui/message 取消应答 -32600 且不发送", async () => {
    const onSendPrompt = mock(() => {});
    const { frame, postSpy } = await fedCard({ onSendPrompt });
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 7,
      method: "ui/message",
      params: { role: "user", content: { type: "text", text: "取消我" } },
    });
    await waitFor(() => expect(document.body.textContent).toContain("发送到会话"));
    const cancelButton = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "取消",
    );
    fireEvent.click(cancelButton as HTMLElement);
    await waitFor(() => expect(replyFor(postSpy, 7)?.error?.code).toBe(-32600));
    expect(onSendPrompt).not.toHaveBeenCalled();
  });

  test("无 onSendPrompt 时 ui/message 应答 -32600（无确认框）", async () => {
    const { frame, postSpy } = await fedCard();
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 8,
      method: "ui/message",
      params: { role: "user", content: { type: "text", text: "无处可发" } },
    });
    await waitFor(() => expect(replyFor(postSpy, 8)?.error?.code).toBe(-32600));
    expect(document.body.textContent).not.toContain("发送到会话");
  });

  // M3 画布选区引用：能力按卡片收窄 + 形状守卫 + 按会话 key 写入。
  const validSelection = (): CanvasSelectionContext => ({
    kind: "canvas-selection",
    docId: "canvas-1",
    title: "架构图",
    revision: 3,
    elements: [{ id: "el-a", type: "rectangle", x: 0, y: 0, width: 10, height: 10, text: "" }],
  });

  test("update-model-context：能力未开 → -32601 且不写 atom", async () => {
    const store = getDefaultStore();
    const { frame, postSpy } = await fedCard({ sessionId: "s-m3-off" });
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 9,
      method: "ui/update-model-context",
      params: validSelection(),
    });
    await waitFor(() => expect(replyFor(postSpy, 9)?.error?.code).toBe(-32601));
    expect(store.get(canvasSelectionContextAtom)["test/s-m3-off"]).toBeUndefined();
  });

  test("update-model-context：画布卡写入按会话 key 并回 {}", async () => {
    const store = getDefaultStore();
    const { frame, postSpy } = await fedCard({ sessionId: "s-m3", supportsModelContext: true });
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 10,
      method: "ui/update-model-context",
      params: validSelection(),
    });
    await waitFor(() => expect(replyFor(postSpy, 10)?.result).toEqual({}));
    expect(store.get(canvasSelectionContextAtom)["test/s-m3"]?.docId).toBe("canvas-1");
    store.set(canvasSelectionContextAtom, {});
  });

  test("update-model-context：元素超量 → -32602 带可读原因且不写", async () => {
    const store = getDefaultStore();
    const { frame, postSpy } = await fedCard({ sessionId: "s-m3-bad", supportsModelContext: true });
    postFromFrame(frame, {
      jsonrpc: "2.0",
      id: 11,
      method: "ui/update-model-context",
      params: {
        ...validSelection(),
        elements: Array.from({ length: 201 }, (_, i) => ({
          id: `el-${i}`,
          type: "rectangle",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          text: "",
        })),
      },
    });
    await waitFor(() => expect(replyFor(postSpy, 11)?.error?.message).toContain("too many"));
    expect(store.get(canvasSelectionContextAtom)["test/s-m3-bad"]).toBeUndefined();
  });
});

function renderWindowHeightCase(options?: { fill?: boolean }) {
  return renderCard(SC, options);
}

async function waitForIframe(view: ReturnType<typeof render>) {
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  return view.container.querySelector("iframe") as HTMLIFrameElement;
}

// Integration: tool-card metadata.custom -> renderer props -> HubWikiPageToolUI.
// Guards the cross-layer seam where structuredContent was silently dropped
// (2026-10-20 code-review P0: card path was unreachable in production).
const { buildToolCardToolProps, getToolRenderer } = await import("./tool-ui-registry");
const { ClaudeBridgeContext } = await import("../../routes/claude-adapter");

const WIKI_TOOL = "mcp__ar-hub__wiki_read";
// 改名前的历史工具名（旧会话卡片）仍注册同一 renderer，不降级。
const WIKI_TOOL_LEGACY = "mcp__ar-hub__wiki_read_page";
const WIKI_CUSTOM = {
  argsText: JSON.stringify({ slug: "arch" }),
  result: "ok",
  structuredContent: SC,
};

describe("MCP Apps tool-card integration", () => {
  test("buildToolCardToolProps forwards structuredContent into metadata", () => {
    const props = buildToolCardToolProps(WIKI_CUSTOM, WIKI_TOOL);
    const metadata = props.metadata as Record<string, unknown>;
    expect(metadata.structuredContent).toEqual(SC);

    const plain = buildToolCardToolProps({ result: "x" }, "Bash");
    expect((plain.metadata as Record<string, unknown>).structuredContent).toBeUndefined();
  });

  test("legacy wiki tool name resolves to the same renderer (rename compatibility)", () => {
    expect(getToolRenderer(WIKI_TOOL_LEGACY)).toBe(getToolRenderer(WIKI_TOOL));
  });

  test("HubWikiPageToolUI renders sandboxed iframe from built props", async () => {
    const HubRenderer = getToolRenderer(WIKI_TOOL);
    const props = buildToolCardToolProps(WIKI_CUSTOM, WIKI_TOOL);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      createElement(
        I18nProvider,
        null,
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            ClaudeBridgeContext.Provider,
            { value: { projectName: "test" } },
            createElement(HubRenderer as never, props as never),
          ),
        ),
      ),
    );
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc") ?? "").toContain("<!doctype html>");
  });
});

// 轻/重模板分流（2026-10-23）：无 mermaid 内容走 markdown 轻变体（宿主侧降级,
// 工具 _meta 仍声明富 uri）。判定宁宽不窄——误判 lite 的唯一后果是围栏按代码块
// 显示,误判 rich 只是多传 5.4MB。
const { contentNeedsMermaid, MARKDOWN_LITE_APP_URI, WIKI_PAGE_APP_URI } =
  await import("./mcp-app-card");

describe("contentNeedsMermaid", () => {
  const wiki = (markdown: unknown) => ({ kind: "wiki-page", slug: "s", title: "t", markdown });
  const preview = (path: string, content: unknown) => ({
    kind: "file-preview",
    path,
    content,
  });

  test("wiki-page: mermaid 围栏（```/~~~、缩进、大小写、blockquote/list 前缀）→ true", () => {
    expect(contentNeedsMermaid(wiki("# t\n\n```mermaid\ngraph TD\nA-->B\n```\n"))).toBe(true);
    expect(contentNeedsMermaid(wiki("~~~mermaid\ngraph TD\n```\n"))).toBe(true);
    expect(contentNeedsMermaid(wiki("前文\n\n  ```MERMAID\ngraph TD\n  ```\n"))).toBe(true);
    // blockquote/list 前缀形态:marked 15.0.12 实测渲染成 language-mermaid 且富模板
    // 升级出图——漏判会把图静默降级成代码块(code-review P1 修复的回归锁)。
    expect(contentNeedsMermaid(wiki("> ```mermaid\n> graph TD\n> A-->B\n```"))).toBe(true);
    expect(contentNeedsMermaid(wiki("- ```mermaid\n  graph TD\n  A-->B\n  ```"))).toBe(true);
    expect(contentNeedsMermaid(wiki(">> ```mermaid\ngraph TD\n```"))).toBe(true);
  });

  test("wiki-page: 无围栏或仅文字提及 mermaid → false", () => {
    expect(contentNeedsMermaid(wiki("# t\n\n- item\n"))).toBe(false);
    expect(contentNeedsMermaid(wiki("用 mermaid 画图吧（正文提及,无围栏）"))).toBe(false);
    expect(contentNeedsMermaid(wiki("```\ngraph TD\n```\n"))).toBe(false); // info 空 = 普通围栏
    expect(contentNeedsMermaid(wiki(undefined))).toBe(false);
  });

  test("file-preview: 仅 md/markdown 路径且含围栏 → true;非 md 永不升级", () => {
    expect(contentNeedsMermaid(preview("docs/a.md", "```mermaid\ngraph TD\n```\n"))).toBe(true);
    expect(contentNeedsMermaid(preview("a.markdown", "```mermaid\ngraph TD\n```"))).toBe(true);
    expect(contentNeedsMermaid(preview("README.MD", "```mermaid\nx\n```"))).toBe(true);
    expect(contentNeedsMermaid(preview("docs/a.md", "无围栏正文"))).toBe(false);
    // 非 md 文件被模板包进代码 fence,渲染层不会升级 mermaid——围栏存在也判 false。
    expect(contentNeedsMermaid(preview("src/a.ts", "```mermaid\ngraph TD\n```"))).toBe(false);
    expect(contentNeedsMermaid(preview("src/a.ts", "plain"))).toBe(false);
  });

  test("未知 kind / 非对象 → false（走轻）", () => {
    expect(contentNeedsMermaid({ kind: "git-status", branch: "main" })).toBe(false);
    expect(contentNeedsMermaid(null)).toBe(false);
    expect(contentNeedsMermaid("```mermaid\ngraph TD\n```")).toBe(false);
  });
});

describe("registry lite/rich uri selection", () => {
  const renderWikiCard = async (sc: unknown) => {
    const HubRenderer = getToolRenderer(WIKI_TOOL);
    const custom = { ...WIKI_CUSTOM, structuredContent: sc };
    const props = buildToolCardToolProps(custom, WIKI_TOOL);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      createElement(
        I18nProvider,
        null,
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            ClaudeBridgeContext.Provider,
            { value: { projectName: "test" } },
            createElement(HubRenderer as never, props as never),
          ),
        ),
      ),
    );
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    view.unmount();
  };

  test("无 mermaid 的 wiki sc 回源 markdown-lite", async () => {
    await renderWikiCard(SC);
    expect(resourceMock.mock.calls.some((c) => c[1] === MARKDOWN_LITE_APP_URI)).toBe(true);
  });

  test("含 mermaid 围栏的 wiki sc 回源富模板", async () => {
    await renderWikiCard({ ...SC, markdown: "# t\n```mermaid\ngraph TD\nA-->B\n```\n" });
    expect(resourceMock.mock.calls.some((c) => c[1] === WIKI_PAGE_APP_URI)).toBe(true);
  });
});
