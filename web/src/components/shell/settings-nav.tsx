import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../i18n";
import { runViewTransition } from "../../lib/view-transition";

/**
 * 设置导航栈（决策 49，Apple 设置 push 范式）：root → 分区 → 推入页（编辑器 / 取值选择 /
 * 模型列表）。外壳（桌面 `SettingsMainPage` / 移动 `SettingsRoute`）只消费本 hook 的
 * `title / canBack / back / depth`——推入层级对两端是同一份真相，差异只在容器（桌面整页
 * header / 移动 MobileNavBar）。
 *
 * 为什么不用 sheet / dialog / popover（决策 49）：设置里的深层编辑与多值选择是「同一任务的
 * 下一层」，Apple 原生设置一律 push 到二级页（HIG pickers「Avoid switching views to show a
 * picker」的反向例外边界 = 设置内的多值选择 + 深层编辑）；行内二值开关仍留清单页。
 *
 * 页面自持原则：`SettingsSubPage.node` 是 push 时刻创建的 React element，props 不会随后续
 * 父级渲染更新——推入页只接收「初值 + 回调」，不得在渲染时读父级活值。
 */

/** 设置页两层结构的 section 标识（决策 48，Apple 设置范式）。 */
export type SettingsSection =
  | "root"
  | "claude"
  | "pi"
  | "acp"
  | "codex"
  | "appearance"
  | "language"
  | "diagnostics"
  | "notifications";

/** 各 section 的 header 标题（桌面 header / 移动 MobileNavBar 共用）。 */
export const sectionTitle = (section: SettingsSection, t: ReturnType<typeof useT>["t"]): string => {
  switch (section) {
    case "claude":
      return t("settings.section.claude");
    case "pi":
      return t("settings.section.pi");
    case "acp":
      return t("settings.section.acp");
    case "codex":
      return t("settings.section.codex");
    case "appearance":
      return t("theme.label");
    case "language":
      return t("settings.lang");
    case "diagnostics":
      return t("settings.diag.section");
    case "notifications":
      return t("settings.section.notifications");
    default:
      return t("settings.title");
  }
};

/** 推入页：key = React key + 身份；title = 外壳 header 标题；node = 页体（自持 state）。 */
export type SettingsSubPage = { key: string; title: string; node: ReactNode };

export type SettingsNav = {
  section: SettingsSection;
  /** 推入栈（不含分区本身）；`SettingsContent` 据此渲染挂载栈。 */
  stack: SettingsSubPage[];
  /** 栈深（0 = 分区层）。 */
  depth: number;
  /** 外壳 header 标题：栈顶页标题，否则 section 标题。 */
  title: string;
  /** 是否显示返回钮（root 无返回）。 */
  canBack: boolean;
  /** 切分区 + 清栈（root 入口行 / 一级导航）。 */
  go: (section: SettingsSection) => void;
  push: (page: SettingsSubPage) => void;
  pop: () => void;
  /** 有栈先 pop，否则回 root。 */
  back: () => void;
};

export function useSettingsNav(initialSection: SettingsSection = "root"): SettingsNav {
  const { t } = useT();
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [stack, setStack] = useState<SettingsSubPage[]>([]);

  // 推入/返回 = 页面栈语义（批⑥）：与路由 push 页同一条 Apple 滑入/返回转场。
  // `go` 是 root 入口行 → 分区 detail（前进）；`back` 栈空时回 root（后退）。
  const go = useCallback(
    (next: SettingsSection) => {
      if (next === section && stack.length === 0) return;
      runViewTransition(["forward"], () => {
        setSection(next);
        setStack([]);
      });
    },
    [section, stack.length],
  );
  const push = useCallback((page: SettingsSubPage) => {
    runViewTransition(["forward"], () => {
      setStack((prev) => [...prev, page]);
    });
  }, []);
  const pop = useCallback(() => {
    runViewTransition(["back"], () => {
      setStack((prev) => prev.slice(0, -1));
    });
  }, []);
  const back = useCallback(() => {
    if (stack.length === 0 && section === "root") return;
    runViewTransition(["back"], () => {
      setStack((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
      if (stack.length === 0) setSection("root");
    });
  }, [stack.length, section]);

  const top = stack[stack.length - 1];
  return {
    section,
    stack,
    depth: stack.length,
    title: top ? top.title : sectionTitle(section, t),
    canBack: stack.length > 0 || section !== "root",
    go,
    push,
    pop,
    back,
  };
}

/**
 * 推入/返回的滚动位置语义（Apple 导航栈）：push → 新页从顶部开始；pop → 恢复推入前的位置；
 * 切分区 → 回顶。saved 按栈深记录（栈深 ≤3，无需上限）。
 */
export function useSettingsScrollOnDepth(
  scrollRef: { current: HTMLElement | null },
  depth: number,
  section: SettingsSection,
): void {
  const saved = useRef<number[]>([]);
  const prev = useRef({ depth, section });
  // 推入时旧页已在 layout effect 里 hidden（display:none）→ 此刻读 scrollTop 会被 clamp 到
  // 0。滚动事件持续缓存「隐藏前的位置」，push 时取缓存而不是当场读。
  const lastScroll = useRef(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    lastScroll.current = el.scrollTop;
    const onScroll = () => {
      lastScroll.current = el.scrollTop;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollRef]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = prev.current;
    if (before.section !== section) {
      saved.current = [];
      lastScroll.current = 0;
      if (el) el.scrollTop = 0;
    } else if (depth > before.depth) {
      saved.current[before.depth] = lastScroll.current;
      lastScroll.current = 0;
      if (el) el.scrollTop = 0;
    } else if (depth < before.depth) {
      const restored = saved.current[depth] ?? 0;
      lastScroll.current = restored;
      if (el) el.scrollTop = restored;
    }
    prev.current = { depth, section };
  }, [scrollRef, depth, section]);
}
