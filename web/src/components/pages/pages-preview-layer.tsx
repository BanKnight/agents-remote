import { useEffect, useRef, useState } from "react";
import { Glass, Menu, type MenuEntry } from "glisse";

import { useCopyFeedback } from "../../hooks/use-copy-feedback";
import { useT } from "../../i18n";
import { ShellIcon } from "../shell/icons";
import { MobileSheet, SHEET_UNMOUNT_DELAY_MS } from "../shell/mobile-sheet";
import { NavActionButton, NavActionGroup } from "../shell/mobile-nav-bar";

type PagesPreviewLayerProps = {
  /** 站点 serve URL（/p/{project}/…），预览层入口地址（iframe 初始加载）。 */
  serveUrl: string;
  onClose: () => void;
};

/** 缩放档位（design_spec §7.12）：捏合落档与按钮步进共用同一张表。 */
const ZOOM_LADDER = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;
const MIN_ZOOM = ZOOM_LADDER[0];
const MAX_ZOOM = ZOOM_LADDER[ZOOM_LADDER.length - 1];

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** 落档 pan 归零的平滑过渡窗（与 `--spring-standard-duration` 同档，留 ~100ms 余量）。 */
const PAN_SETTLE_RELEASE_MS = 220;
/**
 * 刷新后等「新文档到位」的上限；超时才兜底 key remount（丢历史）。要给慢网络留足余量
 * ——旧值 700ms 会把慢加载的原地重载误判为失败、清掉历史（2026-12-17 复审 P1）。
 */
const RELOAD_SETTLE_TIMEOUT_MS = 3000;

/** 手势结束落最近一档（捏合是连续的，档位表是离散的）。 */
const nearestZoom = (zoom: number) =>
  ZOOM_LADDER.reduce(
    (best, value) => (Math.abs(value - zoom) < Math.abs(best - zoom) ? value : best),
    ZOOM_LADDER[0] as number,
  );

/**
 * 缩放视图：zoom + 平移（**舞台视觉坐标**，px）。`transform-origin` 恒为 `0 0`，所以舞台
 * 坐标映射恒为 `视觉点 = zoom × iframe 元素点 + pan`。
 *
 * **落档态 pan 恒 0**（2026-12-16 真机「缩放后内容被裁剪」定案）：布局宽 `100/zoom %`
 * 使 iframe 视觉宽恒等于舞台宽（`舞台/zoom × zoom`），只有 pan = 0 恰好铺满——任何
 * 锚点反解出的 pan 都会把内容推出舞台被 `overflow:hidden` 裁掉。pan 只在**手势期**有意义
 * （锚点跟手 = 直接操纵手感），松手落档即归零。
 *
 * **锚点不回左上角**（2026-12-17 第二轮真机「靠近中心缩放，松手跳回左上角」）：pan 归零
 * 后「保持手指下的内容不动」必须由**子文档滚动**承接——落档时把锚点元素在重排后的文档
 * 坐标减去「锚点此刻应有的 client 坐标（视觉点/zoom）」，`scrollTo` 到该偏移。重排前
 * 冻结「元素 + 点内偏移」，重排后按元素新 rect 反推文档坐标，重新排版换行不影响锚定。
 */
type ZoomView = { zoom: number; panX: number; panY: number };
const IDENTITY_VIEW: ZoomView = { zoom: 1, panX: 0, panY: 0 };
const viewIsIdentity = (view: ZoomView) => view.zoom === 1 && view.panX === 0 && view.panY === 0;

/** 落档锚点：手势起始点下的元素 + 点内偏移 + 该点此刻的舞台视觉坐标。 */
type ZoomAnchor = {
  el: Element | null;
  offX: number;
  offY: number;
  visualX: number;
  visualY: number;
};

/** 同源 iframe 的 Navigation API 句柄（前进/后退态与跳转）；跨源访问抛 SecurityError。 */
type FrameNavigation = EventTarget & {
  canGoBack?: boolean;
  canGoForward?: boolean;
  back?: () => void;
  forward?: () => void;
};

/** 同源 iframe window + 刷新标记（文档被替换后标记随之消失，见 reload）。 */
type ReloadMarkedWindow = Window & { __arReloadMarker?: boolean };

function frameNavigation(win: Window | null | undefined): FrameNavigation | null {
  try {
    if (!win) return null;
    const nav = (win as Window & { navigation?: FrameNavigation }).navigation;
    return nav ?? null;
  } catch {
    return null;
  }
}

/**
 * pages 站点 app 内预览层（应用内浏览器语义，design_spec §7.12）。**只在「触屏设备上的
 * standalone PWA」打开**：行点击的 gate 在 pages-panel（isMobileStandaloneDisplay =
 * standalone + 触屏**能力**判定 `any-pointer: coarse || maxTouchPoints > 0`，与视口宽度
 * 无关——平板宽屏/接键盘仍走预览，2026-12-17 真机反馈⑥）——其他一切平台（无触屏桌面、
 * 移动浏览器里的普通标签页、桌面安装的 Chrome/Edge PWA）点行放行原生 target=_blank
 * 新标签（2026-11-10 用户拍板两段式；iOS/Android WebKit standalone 同源链接开不了新
 * 窗口是平台硬限制，2026-11-09 真机报障三轮定案）。
 *
 * 容器 = glisse Sheet `fullWidth`（贴边近全屏，2026-12-14 用户参考 bestlinks.ai 应用内
 * 浏览器截图拍板；2026-12-16 按 Safari 形态二次校准）：顶部 chrome 行（**流内**，左 ✕
 * 圆钮 / 中地址胶囊 / 右 ⋯ 菜单——不覆在页面上，页面顶部可滚入视野）+ iframe 舞台 +
 * 底部两端浮动工具条（左 后退/前进 随历史出现；右 分享/刷新；缩放进 ⋯ 菜单）。
 *
 * 三个刻意取舍（后续维护易误改，记档）：
 * ① iframe 不加 sandbox——技术前提：allow-scripts+allow-same-origin 等价于无隔离；
 *   opaque origin 丢 cookie（SameSite=Strict 视其为 cross-site）→ token 根 401。信任
 *   边界（诚实模型，security review 2026-11-10）：项目目录内容可能被 Agent 工作流污染
 *   （prompt injection / 拉取的模板 / CDN 脚本），同源 iframe 内 JS 可骑 HttpOnly cookie
 *   调 /api 全量（无需读 token）、可达 parent DOM 与本地存储——该暴露与顶层新开 /p/
 *   相同（既有基线，非本层新增），本层增量仅 parent 可达一层；单用户控制平面下接受。
 * ② ⋯ 菜单用 glisse 内联 `Menu` 而非 Radix——`<dialog>` 在 top layer，任何 body portal
 *   的浮层都会被压在它下面（frontend-notes §53）。sheet 基座同样接管「关闭不回焦」
 *   （WebKit 蓝环，frontend-notes §33）。
 * ③ 模态焦点只管宿主 document：iframe 文档内 Tab 不可达（跨 document），指针/触摸可用
 *   （本层动机场景就是 iOS PWA 触摸）。
 *
 * 地址栏（2026-11-10 用户反馈「非 PWA 下可以自由输入地址」）：点击变输入框可改路径
 * 导航（内置浏览器语义），iframe 内点站内链接时顶栏地址跟随（同源读
 * contentWindow.location）；非 / 开头输入按站点根相对解析。
 *
 * 缩放（2026-12-14 起，2026-12-16 修正落档 pan，2026-12-17 补锚点滚动承接）：
 * standalone PWA 禁原生双指缩放，必须自实现——iframe 布局盒 `100/zoom %` + **独立属性**
 * `translate(pan)` / `scale(zoom)`（origin 0 0，§19）→ 内部 viewport 随宽度真实 reflow
 * （文字清晰），视觉恰好铺满舞台（frontend-notes §53）。**落档态 pan 恒 0**（铺满即唯一
 * 成立值；保留锚点 pan = 内容被裁出舞台，2026-12-16 真机「缩放后内容被裁剪」）。手势期
 * 锚点 = 两指中点（页面随手指平移，直接操纵手感）；松手落最近档时 pan 归零、**锚点内容
 * 由子文档滚动留在手指位置**（不回文档左上角——2026-12-17 第二轮真机）。捏合手势挂在
 * **同源** iframe 文档（pointer events + non-passive touchmove，§14 范式）；跨源降级为
 * 菜单档位（按钮步进的锚点 = 舞台中心）。
 */
export function PagesPreviewLayer({ onClose, serveUrl: entryUrl }: PagesPreviewLayerProps) {
  const { t } = useT();
  const { copied, copy } = useCopyFeedback();
  // 两个导航 state 单向分流（display state 不得回流驱动 state——回流曾致「双导航」：
  // syncFromFrame 把 iframe 自主导航到的新地址写回 src prop，React diff 到 src 变化
  // 再导航一次，页面加载两遍。2026-11-10 探针 2h 实抓）：
  // - frameUrl：驱动 iframe src。**只在用户显式导航**（地址栏提交）时变；iframe 内
  //   自主导航（点站内链接/SPA 路由）是 browsing context 自主行为，不回流写 src。
  // - addressBarUrl：顶栏显示。随 frame 实际位置演进（onLoad/同文档事件同步）。
  // 关闭即弃——下次打开回入口页（对齐浏览器新开标签语义），不污染父级 previewing
  // （存入口串防脏引用的契约保持）。
  const [frameUrl, setFrameUrl] = useState(entryUrl);
  const [addressBarUrl, setAddressBarUrl] = useState(entryUrl);
  // 地址栏编辑态：默认只读展示（点击变输入框，Enter 提交 / Esc·blur 取消）——常驻
  // input 在胶囊里全是输入框形态，视觉噪音大于价值。
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [view, setView] = useState<ZoomView>(IDENTITY_VIEW);
  const [reloadKey, setReloadKey] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameNavRef = useRef<FrameNavigation | null>(null);
  // 手势期当前视图（state 只在落档时更新，避免 60fps 重渲染）。
  const viewRef = useRef<ZoomView>(IDENTITY_VIEW);
  const pinchCleanupRef = useRef<(() => void) | null>(null);
  // 顶栏展示完整地址（含域名，2026-11-10 用户反馈「地址没有域名部分，看起来很奇怪」）；
  // iframe src 用相对 frameUrl（同源语义不变）。
  const displayUrl = window.location.origin + addressBarUrl;

  // 手势直写 DOM 与 React style 写同一组属性——落档时 setState 让两者汇合（同值幂等）。
  // 手势期只写 translate/scale、**不改 width/height**：每帧改宽高 = 页面逐帧重排，响应式
  // 断点来回跳（真机「内容忽大忽小」）且元素坐标系随重排漂移（锚点失准）；松手落档才切回
  // reflow 几何，文字重新排版变清晰（§7.12）。
  //
  // 用**独立 translate/scale 属性**（而非 transform 简写）是为了让落档回正只过渡平移：
  // 松手时 width 按新 zoom 重排、scale 同时换档——两者相乘后视觉宽恒等于舞台宽，瞬时
  // 切换观感不变；唯一需要补平滑的是 pan 归零（否则内容整块瞬移一次，2026-12-17 真机
  // 反馈②）。transition 只列 `translate`，scale/width 的换档保持瞬时（frontend-notes §19：
  // 独立属性要按名字进 transition-property，`transform` 对它们零作用）。
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeFrame = (next: ZoomView, reflow: boolean, animatePan = false) => {
    viewRef.current = next;
    const el = frameRef.current;
    if (!el) return;
    clearTimeout(settleTimerRef.current ?? undefined);
    settleTimerRef.current = null;
    if (animatePan) {
      el.style.transition = `translate var(--spring-standard-duration, 120ms) var(--spring-standard, ease-out)`;
      // 过渡窗过后摘掉：菜单步进/手势必须瞬时（带 transition 的 scale 换档会与 width
      // 重排相乘出中间态，视觉会先缩后胀）。
      settleTimerRef.current = setTimeout(() => {
        el.style.transition = "none";
        settleTimerRef.current = null;
      }, PAN_SETTLE_RELEASE_MS);
    } else {
      el.style.transition = "none";
    }
    if (reflow) {
      el.style.width = `${100 / next.zoom}%`;
      el.style.height = `${100 / next.zoom}%`;
    }
    el.style.translate = `${next.panX}px ${next.panY}px`;
    el.style.scale = String(next.zoom);
  };
  const applyGestureView = (next: ZoomView) => writeFrame(next, false);
  const commitView = (next: ZoomView, animatePan = false) => {
    writeFrame(next, true, animatePan);
    setView(next);
  };

  // 落档 = pan 归零 + **子文档滚动承接锚点**（见 ZoomView 注释）。重排几何先写（瞬时），
  // 再按锚点元素在重排后的 rect 反推文档坐标，scrollTo 把锚点内容留在落档视角下的
  // 同一视觉位置——pan 归零 ≠ 视角回文档左上角。无锚点（跨源 / elementFromPoint 落空）
  // 才退回旧的 translate 过渡兜底。
  const applySettledZoom = (zoom: number, anchor: ZoomAnchor | null) => {
    const next: ZoomView = { zoom, panX: 0, panY: 0 };
    if (!anchor) {
      commitView(next, true);
      return;
    }
    writeFrame(next, true);
    const win = frameRef.current?.contentWindow;
    const el = anchor.el;
    if (win && el && el.isConnected) {
      try {
        // rect 在元素自己的文档里量（child CSS px，与父级 scale 无关）；读 rect 即强制
        // 子文档按新宽度完成重排，随后的 scroll 基于新布局坐标（换行漂移不影响锚定）。
        const rect = el.getBoundingClientRect();
        const docX = win.scrollX + rect.left + anchor.offX;
        const docY = win.scrollY + rect.top + anchor.offY;
        // 落档后映射 = 视觉点 = zoom × client + 0（pan 归零）→ 锚点应落回原视觉位置，
        // 需要的 client 坐标 = 视觉点 / zoom。
        win.scrollTo(docX - anchor.visualX / zoom, docY - anchor.visualY / zoom);
        // WebKit 的 iframe 重排不保证在同一任务内完成（矩形可能仍是旧布局）→ 下一帧按
        // 同一锚点复核一次，残留误差 >2px 才二次 scroll。Chromium 同步收敛，这是 no-op。
        win.requestAnimationFrame(() => {
          if (viewRef.current.zoom !== zoom) return;
          try {
            const late = el.getBoundingClientRect();
            const dx = win.scrollX + late.left + anchor.offX - anchor.visualX / zoom;
            const dy = win.scrollY + late.top + anchor.offY - anchor.visualY / zoom;
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) win.scrollTo(dx, dy);
          } catch {
            // 元素已失效：保持当前落位。
          }
        });
      } catch {
        // 元素随重排失效（跨文档异常）：保持 pan 0 的铺满形态，不强求锚定。
      }
    }
    setView(next);
  };

  // 按钮步进 / 重置的锚点 = 舞台中心处的元素（浏览器缩放围绕视口中心，而不是文档左上角）。
  const anchorAtVisual = (x: number, y: number): ZoomAnchor | null => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return null;
    const cur = viewRef.current;
    const clientX = (x - cur.panX) / cur.zoom;
    const clientY = (y - cur.panY) / cur.zoom;
    const el = doc.elementFromPoint(clientX, clientY);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { el, offX: clientX - rect.left, offY: clientY - rect.top, visualX: x, visualY: y };
  };

  // 地址栏提交：非 / 开头按站点根相对解析（浏览器地址栏根相对直觉；./ ../ 相对解析
  // 不做——magic 步骤多、404 自然呈现已够用）。不 clamp 路径：输什么加载什么，失败态
  // 自然呈现（404 错误页 / app shell 被 frame-ancestors 'none' 拒——语义自洽护栏）。
  const navigate = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const next = value.startsWith("/") ? value : `/${value}`;
    setFrameUrl(next);
    setAddressBarUrl(next);
  };

  const refreshHistoryState = () => {
    const nav = frameNavigation(frameRef.current?.contentWindow);
    frameNavRef.current = nav;
    setCanGoBack(Boolean(nav?.canGoBack));
    setCanGoForward(Boolean(nav?.canGoForward));
  };

  // 捏合缩放：挂在**同源** iframe 文档上（跨源抛 SecurityError → 只留按钮档位）。文档
  // 每次重建（站内整页跳转 / 刷新）都由 onLoad 重挂，旧监听随旧文档销亡。
  // 手势期锚点 = 起始两指中点（iframe **元素坐标**，冻结）；每帧把手指中点换算成舞台
  // 视觉坐标后反解 pan，让锚点内容始终跟着手指（2026-12-14 真机反馈③）。松手落档时
  // **pan 归零**（落档态唯一铺满的取值，保留即裁剪，2026-12-16 定案）。
  const installPinch = (win: Window) => {
    pinchCleanupRef.current?.();
    const doc = win.document;
    const points = new Map<number, { x: number; y: number }>();
    let startVisualDistance = 0;
    let startZoom = 1;
    let anchorX = 0;
    let anchorY = 0;
    // 落档锚点（手势起始点下的元素 + 点内偏移）：松手时交给子文档滚动保持在原位。
    let anchorEl: Element | null = null;
    let anchorOffX = 0;
    let anchorOffY = 0;
    let pending: ZoomView | null = null;
    let pinching = false;
    let raf = 0;
    const distance = () => {
      const [a, b] = [...points.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const midpoint = () => {
      const [a, b] = [...points.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    const flush = () => {
      raf = 0;
      if (pending) applyGestureView(pending);
      pending = null;
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      // 新手势的第一指清掉可能残留的旧点（指针失联时 map 会留 stale 项）。
      if (event.isPrimary) points.clear();
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (points.size === 2) {
        pinching = true;
        startZoom = viewRef.current.zoom;
        // 间距必须在**舞台视觉坐标**里比：子文档 client 坐标随 iframe 缩放/重排变化
        // （同一手指在 z 变大后 client 间距按 1/z 缩小），直接比会把 zoom 拉回起点——
        // 真机「缩放过程中内容忽大忽小」即此（2026-12-14 第二轮）。
        startVisualDistance = distance() * startZoom;
        const mid = midpoint();
        anchorX = mid.x;
        anchorY = mid.y;
        // 冻结手指下的元素与点内偏移（落档时由子文档滚动把这段内容留在手上位置）。
        anchorEl = doc.elementFromPoint(anchorX, anchorY);
        if (anchorEl) {
          const rect = anchorEl.getBoundingClientRect();
          anchorOffX = anchorX - rect.left;
          anchorOffY = anchorY - rect.top;
        } else {
          anchorOffX = 0;
          anchorOffY = 0;
        }
      }
    };
    const onMove = (event: PointerEvent) => {
      if (!points.has(event.pointerId)) return;
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (!pinching || startVisualDistance <= 0) return;
      const current = viewRef.current;
      // 指中点用「已应用」视图换算成舞台视觉坐标（与重排无关：映射恒成立），再反解
      // pan 让冻结锚点跟随手指；zoom 用视觉间距比（见 onDown 注释）。
      const mid = midpoint();
      const midX = current.zoom * mid.x + current.panX;
      const midY = current.zoom * mid.y + current.panY;
      const zoom = clampZoom(startZoom * ((distance() * current.zoom) / startVisualDistance));
      pending = { zoom, panX: midX - zoom * anchorX, panY: midY - zoom * anchorY };
      // rAF 节流直写 DOM；手势期不重排，落档前不碰 React state。
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const onUp = (event: PointerEvent) => {
      if (!points.delete(event.pointerId)) return;
      if (!pinching || points.size >= 2) return;
      pinching = false;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (pending) {
        applyGestureView(pending);
        pending = null;
      }
      // 落最近一档并切回 reflow 几何（页面按新视口宽重排、文字清晰）；pan 归零（铺满
      // 舞台，保留锚点 pan 即裁剪——见 ZoomView 注释），同时把「手指下的内容」经子文档
      // 滚动留在松手位置（不回文档左上角，2026-12-17 第二轮真机反馈）。手势期 pan 的
      // 构造保证锚点元素此刻钉在手指中点：视觉点 = cur.zoom × anchor + cur.pan。
      const cur = viewRef.current;
      const anchor: ZoomAnchor | null = anchorEl
        ? {
            el: anchorEl,
            offX: anchorOffX,
            offY: anchorOffY,
            visualX: cur.zoom * anchorX + cur.panX,
            visualY: cur.zoom * anchorY + cur.panY,
          }
        : null;
      applySettledZoom(nearestZoom(cur.zoom), anchor);
    };
    // 捏合期间必须挡下原生滚动（同一手势的第二指位移会被当成页面滚动）。
    const onTouchMove = (event: TouchEvent) => {
      if (pinching) event.preventDefault();
    };
    doc.addEventListener("pointerdown", onDown, true);
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onUp, true);
    doc.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    pinchCleanupRef.current = () => {
      if (raf) cancelAnimationFrame(raf);
      doc.removeEventListener("pointerdown", onDown, true);
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onUp, true);
      doc.removeEventListener("touchmove", onTouchMove, { capture: true });
      pinchCleanupRef.current = null;
    };
  };

  // 地址跟随（同源红利）：iframe 内导航 → 同步顶栏。两条路径：
  // ① 跨文档导航（点站内链接整页跳转 / 地址栏提交）→ iframe onLoad 触发 syncFromFrame；
  // ② 同文档导航（hash 锚点 / SPA pushState/replaceState，2026-11-10 用户提醒「页面间
  //    跳转地址栏也要更新」）→ **不触发 load**——load 时在 frame 的 window 上挂
  //    currententrychange（Navigation API，覆盖 pushState/replaceState/hash 全部）+
  //    hashchange/popstate 兜底引擎。同文档监听随旧文档销亡，新 load 重挂，无需手动
  //    cleanup（listener 生命周期绑定其 window）。跨源（地址栏输外站）读 location 即抛
  //    SecurityError → 保持当前显示，不炸（跨源 WindowProxy 连 addEventListener 都摸不到，
  //    同落 catch）。
  const syncFromFrame = () => {
    try {
      const win = frameRef.current?.contentWindow;
      const loc = win?.location;
      if (!win || !loc) return;
      const sync = () => {
        try {
          const l = frameRef.current?.contentWindow?.location;
          if (l) setAddressBarUrl(l.pathname + l.search + l.hash);
        } catch {
          // 跨源——顶栏保持原值。
        }
        refreshHistoryState();
      };
      win.addEventListener("hashchange", sync);
      win.addEventListener("popstate", sync);
      // Navigation API（Chromium 102+ / WebKit 18.2+）：currententrychange 是同文档导航
      // 的单一事件源（pushState/replaceState/hash 全覆盖），不再侵入 patch history。
      const nav = (win as Window & { navigation?: EventTarget }).navigation;
      nav?.addEventListener("currententrychange", sync);
      setAddressBarUrl(loc.pathname + loc.search + loc.hash);
      refreshHistoryState();
      installPinch(win);
    } catch {
      // 跨源文档 location/事件面不可触——顶栏保持原值，按钮档位兜底。
    }
  };

  // 受控关闭桥（照抄 PagesRootDialog，**追加** clearTimeout 先行——原版没有，其双触发
  // 只是覆盖 timer 良性顺延；本层双触发同理防御，语义同 mobile-sheet close 桥）：先内部
  // open=false 播完 exit 动画再回调父级——父级立即置 null 会连坐 serveUrl，exit 动画
  // 期间 iframe 白闪。
  const [open, setOpen] = useState(true);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      if (reloadFallbackRef.current) clearTimeout(reloadFallbackRef.current);
      pinchCleanupRef.current?.();
    },
    [],
  );
  const requestClose = () => {
    clearTimeout(closeTimerRef.current ?? undefined);
    setOpen(false);
    closeTimerRef.current = setTimeout(() => onClose(), SHEET_UNMOUNT_DELAY_MS);
  };

  const goBack = () => {
    try {
      frameNavRef.current?.back?.();
    } catch {
      // 跨源 / 引擎无 Navigation API——按钮本应 disabled，兜底静默。
    }
  };
  const goForward = () => {
    try {
      frameNavRef.current?.forward?.();
    } catch {
      // 同上。
    }
  };
  // 刷新 = 原地重载，**保留 iframe 历史栈**（2026-12-17 用户判定：重载后后退钮消失
  // 「显然不合理」）。`location.reload()` 在 WebKit top layer 内无可观测效果
  // （2026-12-16 真机定案），改用 location 级导航驱动：
  // - 同源：`contentWindow.location.replace(loc.href)`——「导航到与当前完全相同的 URL」
  //   按规范即 reload 语义（重建文档、**替换当前 entry**，不新增也不截断历史）。站内
  //   导航过（位置 ≠ src）也照此落当前 entry 重载；src prop 只是入口串，display state
  //   不回写它（防双导航契约不变）。**必须走 location 而非写回 src**：仅 hash 不同时
  //   写回 src 会被引擎判成同文档 fragment 导航、根本不重载（复审 P1）。
  // - 跨源（读 location 抛 SecurityError）：退回 `frame.src` 自赋值重载入口页。
  // 成功判据 = **文档真被替换**：导航前在旧 window 写标记，新文档上没有它；`load` 事件
  // 不可靠（无关刷新/慢加载无法区分，旧实现据此误清定时器）。到点标记仍在 = 引擎没
  // 重载，才兜底 key remount（确定性但清栈，最后手段）。
  const reloadFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reload = () => {
    const frame = frameRef.current;
    if (!frame) return;
    clearTimeout(reloadFallbackRef.current ?? undefined);
    reloadFallbackRef.current = setTimeout(() => {
      reloadFallbackRef.current = null;
      let replaced = false;
      try {
        replaced = (frame.contentWindow as ReloadMarkedWindow | null)?.__arReloadMarker !== true;
      } catch {
        // 新文档换了源（读不了标记）——导航确已发生，视为成功。
        replaced = true;
      }
      if (!replaced) setReloadKey((key) => key + 1);
    }, RELOAD_SETTLE_TIMEOUT_MS);
    let win: ReloadMarkedWindow | null = null;
    let target: string | null = null;
    try {
      win = (frame.contentWindow as ReloadMarkedWindow | null) ?? null;
      target = win?.location.href ?? null;
    } catch {
      // 跨源——只能自赋值重载当前 src。
    }
    if (win && target) {
      win.__arReloadMarker = true;
      if (win.location.hash) {
        // 带 fragment 时「导航到相同 URL」被引擎判成同文档 fragment 导航、**根本不重载**
        // （location.replace 与 iframe src 赋值都实测无效，复审 P1）；`history.go(0)`
        // 是规范定义的 reload 遍历（delta 0），重建当前 entry 而不换历史栈。
        win.history.go(0);
      } else {
        win.location.replace(target);
      }
    } else {
      // 经变量中转（同一赋值直接写 self-assign 会被 lint 判 no-self-assign）。
      const src = frame.src;
      frame.src = src;
      // 跨源拿不到文档标记，只能以 load 为成功信号（同源分支不用它）。
      frame.addEventListener(
        "load",
        () => {
          clearTimeout(reloadFallbackRef.current ?? undefined);
          reloadFallbackRef.current = null;
        },
        { once: true },
      );
    }
  };

  const copyLink = () => copy(displayUrl);
  const share = async () => {
    if (typeof navigator.share !== "function") {
      copyLink();
      return;
    }
    try {
      await navigator.share({ url: displayUrl });
    } catch (error) {
      // 用户取消（AbortError）静默；其他失败降级为复制链接。
      if (!(error instanceof DOMException && error.name === "AbortError")) copyLink();
    }
  };
  // 档位入口在 ⋯ 菜单（2026-12-16：底栏改两端分置，缩放钮移入菜单）；落档 pan 恒 0，
  // 视角围绕舞台中心（浏览器缩放语义），不把页面甩回文档左上角。
  const setZoom = (zoom: number) => {
    const stage = stageRef.current?.getBoundingClientRect();
    applySettledZoom(zoom, stage ? anchorAtVisual(stage.width / 2, stage.height / 2) : null);
  };
  const resetZoom = () => setZoom(IDENTITY_VIEW.zoom);

  const zoomIn = () => {
    const next = ZOOM_LADDER.find((value) => value > viewRef.current.zoom);
    if (next != null) setZoom(next);
  };
  const zoomOut = () => {
    const next = [...ZOOM_LADDER].reverse().find((value) => value < viewRef.current.zoom);
    if (next != null) setZoom(next);
  };

  const menuItems: MenuEntry[] = [
    { label: t("pages.share"), icon: <ShellIcon name="share" />, onSelect: share },
    {
      label: copied === displayUrl ? t("pages.copied") : t("pages.copyLink"),
      icon: <ShellIcon name="doc.on.doc" />,
      onSelect: copyLink,
    },
    {
      label: t("pages.zoomOut"),
      icon: <ShellIcon name="zoom-out" />,
      disabled: view.zoom <= MIN_ZOOM,
      onSelect: zoomOut,
    },
    {
      label: t("pages.zoomIn"),
      icon: <ShellIcon name="zoom-in" />,
      disabled: view.zoom >= MAX_ZOOM,
      onSelect: zoomIn,
    },
    {
      label: t("pages.actualSize"),
      icon: <ShellIcon name="restore" />,
      disabled: viewIsIdentity(view),
      onSelect: resetZoom,
    },
  ];

  return (
    <MobileSheet
      ariaLabel={t("pages.previewTitle")}
      className="pages-preview-sheet"
      fullWidth
      handle={false}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
      open={open}
    >
      {/* data-pages-preview = 探针锚点（作用域内全部断言基于它）。内容区 = **纵向流式**：
          chrome 行（shrink-0）+ 舞台（flex-1）；chrome 不覆在页面上，页面顶部可滚入视野
          （2026-12-16 真机：原 absolute 覆层使页面顶部 54px 永久不可见）。 */}
      <div className="flex h-full min-h-0 flex-col" data-pages-preview="">
        {/* 顶部 chrome：容器 pointer-events-none，只有控件本身接管触摸——空白处的触摸
            落到面板（sheet 拖拽收起从本行起手）。 */}
        <div className="pointer-events-none flex shrink-0 items-center gap-2 px-2.5 pt-2.5 pb-2">
          <button
            aria-label={t("session.close")}
            className="pointer-events-auto inline-flex h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center"
            onClick={requestClose}
            type="button"
          >
            <Glass
              className="flex size-10 shrink-0 items-center justify-center rounded-full"
              variant="regular"
            >
              <ShellIcon className="size-5 shrink-0" name="close" />
            </Glass>
          </button>
          <Glass
            className="pointer-events-auto flex h-10 min-w-0 flex-1 items-center rounded-full px-4"
            variant="regular"
          >
            {editing ? (
              <input
                aria-label={t("pages.addressBar")}
                autoFocus
                className="h-full w-full min-w-0 bg-transparent text-center font-mono text-caption text-on-surface outline-none"
                onBlur={() => setEditing(false)}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    navigate(draft);
                    setEditing(false);
                  } else if (event.key === "Escape") {
                    setEditing(false);
                  }
                }}
                spellCheck={false}
                value={draft}
              />
            ) : (
              // 只读地址（cursor-text 提示可点进编辑）；title = 完整地址（truncate 后
              // 悬停可读全文）。探针按 title^='http' 定位（data-pages-preview 作用域内）。
              <button
                className="h-full w-full min-w-0 cursor-text truncate text-center font-mono text-caption text-on-surface"
                onClick={() => {
                  setDraft(addressBarUrl);
                  setEditing(true);
                }}
                title={displayUrl}
                type="button"
              >
                {displayUrl}
              </button>
            )}
          </Glass>
          {/* glisse 内联 Menu（dialog top layer 内不能用 body portal 的 Radix 浮层）。 */}
          <Menu
            align="end"
            aria-label={t("workbench.moreActions")}
            className="pointer-events-auto shrink-0"
            items={menuItems}
          />
        </div>

        {/* 舞台：iframe 铺满，底部工具条浮于其上。 */}
        <div
          className="relative min-h-0 flex-1 overflow-hidden bg-white"
          data-pages-preview-stage=""
          ref={stageRef}
        >
          {/* 缩放几何：布局盒 100/zoom% + 独立 `translate`/`scale` 属性（origin 0 0）→
              内部 viewport 真实变窄重排，视觉恰好铺满舞台（落档态 pan 恒 0，见 ZoomView
              注释）。独立属性而非 transform 简写：松手时只给 translate 加过渡，scale 与
              宽高同步瞬时换档 → 只平滑「pan 归零」这段位移。手势期由 applyGestureView
              直写 translate/scale 与 transition。 */}
          <iframe
            className="absolute left-0 top-0 border-0 bg-white"
            key={reloadKey}
            onLoad={syncFromFrame}
            ref={frameRef}
            src={frameUrl}
            style={{
              width: `${100 / view.zoom}%`,
              height: `${100 / view.zoom}%`,
              translate: `${view.panX}px ${view.panY}px`,
              scale: String(view.zoom),
              transformOrigin: "0 0",
            }}
            title={displayUrl}
          />

          {/* ⋯ 菜单的「点空白关闭」接管层：iframe 是独立 browsing context，页面内的
              pointerdown 冒泡不到父 document，glisse Menu 注册在父 document 的
              outside 判定永远收不到 → 真机点页面空白关不掉菜单（2026-12-14 第二轮）。
              默认 pointer-events:none 完全透传（页面交互/捏合不受影响）；`.lg-menu-card`
              在场（打开与退场期都在）时由 `:has()` 打开接管，点击落到父文档 → glisse
              正常 dismiss；卡片卸载即恢复透传。 */}
          <div className="pages-preview-dismiss absolute inset-0" />

          {/* 底部工具条：两端分置（2026-12-16 用户拍板，对齐 Safari 形态）——左 = 随历史
              出现的后退/前进（无历史整组不出现），右 = 分享 + 刷新（ml-auto 恒靠右）。
              胶囊浮在页面之上（fixed 21px 底距 token，不叠 env——§36）。 */}
          <div className="pointer-events-none absolute inset-x-0 bottom-[var(--shell-floating-bottom-inset)] flex items-center gap-2 px-3">
            {canGoBack || canGoForward ? (
              <NavActionGroup className="pointer-events-auto">
                {canGoBack ? (
                  <NavActionButton aria-label={t("pages.back")} onClick={goBack}>
                    <ShellIcon className="size-5 shrink-0" name="chevron-left" />
                  </NavActionButton>
                ) : null}
                {canGoForward ? (
                  <NavActionButton aria-label={t("pages.forward")} onClick={goForward}>
                    <ShellIcon className="size-5 shrink-0" name="chevron-right" />
                  </NavActionButton>
                ) : null}
              </NavActionGroup>
            ) : null}
            <NavActionGroup className="pointer-events-auto ml-auto">
              <NavActionButton aria-label={t("pages.share")} onClick={share}>
                <ShellIcon className="size-5 shrink-0" name="share" />
              </NavActionButton>
              <NavActionButton aria-label={t("pages.reload")} onClick={reload}>
                <ShellIcon className="size-5 shrink-0" name="refresh" />
              </NavActionButton>
            </NavActionGroup>
          </div>
        </div>
      </div>
    </MobileSheet>
  );
}
