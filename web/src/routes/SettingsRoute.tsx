import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useT } from "../i18n";
import { shellSurfaceClasses } from "../components/shell/shell-primitives";
import { MobileNavBar, MobileNavScrollArea } from "../components/shell/mobile-nav-bar";
import { useSwipeBack } from "../hooks/use-swipe-back";
import { SettingsContent } from "../components/shell/settings-dialog";
import { useSettingsNav, useSettingsScrollOnDepth } from "../components/shell/settings-nav";
import { useWorkbenchBack } from "./workbench-model";

/**
 * 设置页（移动端全屏 push 页，决策 44 + 48；v2 M7 对标 07-settings.html）。入口 = 项目页 ⚙
 *（`mobile-projects-home` 按钮式导航，history push）；深链 `/settings` 保留。三层结构（Apple
 * 设置范式）：root = 分区入口，detail = 该项具体配置，再深 = 推入页栈（预设编辑器 / 取值选择 /
 * 模型列表）。`section` 组件内 state（不进 URL），header 据同一 `nav` 渲染。
 *
 * 2026-12-04 真机反馈「设置通过设置按钮进入，应走 push 且不显示底部一级导航」：
 * - 头部统一 = 玻璃返回胶囊 + 居中标题（root 标题 = 「设置」，与原型 `.nav` 同形；大标题收缩
 *   形态退役——设置不再是 tab 根页）；
 * - 返回：栈内 pop；root 退出设置——推入来路（`__TSR_index > 0`）走 `history.back()` 回原页
 *   （项目/文件/插件），深链直达 fallback 回 `/projects`（`useWorkbenchBack` 既有原语）；
 * - 底部一级导航移除（设置是 push 层，不是 Tab 目的地）；滚动区不再消费
 *   `--shell-mobile-bottom-nav-space`；
 * - 左缘右滑 root 也启用（与头部返回同一 handler）。
 *
 * 桌面端不走此路由——`Sidebar` footnav 设置按钮开 mainPage 整页（`SettingsMainPage`），
 * 左栏导航常在，无需返回钮。
 */
export function SettingsRoute() {
  const { t } = useT();
  const nav = useSettingsNav();
  const navigate = useNavigate();
  const workbenchBack = useWorkbenchBack();
  const scrollRef = useRef<HTMLDivElement>(null);
  // 推入/返回的滚动语义（push → 顶、pop → 原位、切分区 → 顶）。
  useSettingsScrollOnDepth(scrollRef, nav.depth, nav.section);
  // DOM 就绪信号用 state ref callback（frontend-notes §14）。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLElement | null>(null);
  // 返回单一入口：栈内先 pop；root 退出设置（pop-first，深链兜底项目页）。
  const handleBack = () => {
    if (nav.canBack) {
      nav.back();
      return;
    }
    workbenchBack(() => void navigate({ to: "/projects" }));
  };
  useSwipeBack(swipeBackNode, handleBack, true);
  return (
    <main
      className={`relative flex h-[var(--app-viewport-height)] flex-col overflow-hidden pt-[var(--shell-safe-area-top)] text-on-surface ${shellSurfaceClasses.shell}`}
      ref={setSwipeBackNode}
    >
      <MobileNavBar
        back={{
          ariaLabel: t("settings.back"),
          onClick: handleBack,
        }}
        title={nav.title}
      />
      {/* 内容区底 = `--bg-base`（07 原型舞台底：深 #000 / 浅 #F2F2F7），让 `.sgroup`
          卡片(`--bg-elevated`)浮在其上——底若同用 elevated 档，组块会与底同色「隐形」只剩描边
          （design review P1-1 硬数据：两者同色）。内容在导航行之下滚动（underNav=false，与
          detail 同形，无 nav 材质）。 */}
      <MobileNavScrollArea ref={scrollRef} underNav={false}>
        <div className="min-h-full bg-surface-base">
          {/* 内容自带 16px 边距（.sect/.sgroup margin，对齐 07 原型）；root/detail 同节奏
              pt-3（大标题退役后不再有 root 态 -mt 补偿）。 */}
          <div className="mx-auto w-full max-w-2xl pt-3 pb-4">
            <SettingsContent nav={nav} />
          </div>
        </div>
      </MobileNavScrollArea>
    </main>
  );
}
