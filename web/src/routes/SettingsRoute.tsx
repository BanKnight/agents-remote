import { useRef, useState, type CSSProperties } from "react";
import { useT } from "../i18n";
import { shellSurfaceClasses } from "../components/shell/shell-primitives";
import {
  LargeTitleHeading,
  MobileNavBar,
  MobileNavScrollArea,
  useHeaderCollapse,
} from "../components/shell/mobile-nav-bar";
import { MobilePrimaryNav } from "../components/shell/mobile-primary-nav";
import { useMeasuredBottomNav } from "../components/shell/shell-layout";
import { useSwipeBack } from "../hooks/use-swipe-back";
import { SettingsContent } from "../components/shell/settings-dialog";
import { useSettingsNav, useSettingsScrollOnDepth } from "../components/shell/settings-nav";

/**
 * 设置页（移动端全屏路由，决策 44 + 48；v2 M7 对标 07-settings.html）。两层结构（Apple
 * 设置范式）：root = 五组分入口，detail = 该项具体配置。`activeSection` 组件内 state
 *（不进 URL），header 据 state 渲染 back。切走 unmount 自然回 root。桌面端不走此路由——
 * `Sidebar` footnav 设置按钮开 `SettingsDialog` 居中弹窗（07m 视觉对齐归 M9）。
 *
 * header 双形态（iOS 26 导航换代 §7.6：MobileNavBar 单源）：root = 大标题收缩形态
 *（LargeTitleHeading 入滚动内容，滚过收缩为 inline 标题 + 玻璃浮现；原「‹ 项目」back
 * 退役——tab 根页跨 tab back 与底部一级 nav 双轨冗余）；detail = 文字返回 + 居中标题
 *（Apple 二级页惯例）。
 *
 * 底部一级胶囊：root 态测量高度注入 `--shell-mobile-bottom-nav-space`，滚动区消费 var 避让
 *（与 MobileWorkbench / ShellLayout 同构）；detail 态无 nav → height=0 → 无额外 pb。
 */
export function SettingsRoute() {
  const { t } = useT();
  const nav = useSettingsNav();
  const isRoot = nav.section === "root" && nav.depth === 0;
  // iOS 26 顶部导航（design_spec §7.6）：root 态大标题入滚动内容，滚过导航行后收缩。
  const scrollRef = useRef<HTMLDivElement>(null);
  // 双阈值（2026-12-02 优化点①）：glass 随内容入行背后浮现，标题越过 44px 才切换。
  const { material: materialVisible, title: titleVisible } = useHeaderCollapse(scrollRef);
  // 推入/返回的滚动语义（push → 顶、pop → 原位、切分区 → 顶）。
  useSettingsScrollOnDepth(scrollRef, nav.depth, nav.section);
  // iOS 边缘手势返回（同 §7.6）：detail 态启用，回 root（state 切换非 push，pop-first 不适用）。
  // DOM 就绪信号用 state ref callback（frontend-notes §14）。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLElement | null>(null);
  // 边缘手势返回：有栈先 pop，否则回 root（与 header 返回钮同一入口）。
  useSwipeBack(swipeBackNode, nav.back, !isRoot);
  // detail 态隐藏一级 nav（Apple 设置沉浸），传 null → height=0 → var=0px。
  const { height: bottomNavHeight, measured: measuredBottomNav } = useMeasuredBottomNav(
    isRoot ? <MobilePrimaryNav /> : null,
  );
  return (
    <main
      className={`relative flex h-[var(--app-viewport-height)] flex-col overflow-hidden pt-[var(--shell-safe-area-top)] text-on-surface ${shellSurfaceClasses.shell}`}
      ref={setSwipeBackNode}
      style={{ "--shell-mobile-bottom-nav-space": `${bottomNavHeight}px` } as CSSProperties}
    >
      {/* root 态 = 大标题收缩形态（MobileNavBar + LargeTitleHeading，与项目/插件/全局文件
          同构；边距统筹 2026-10-11：「‹ 项目」back 退役——root 是 tab 根，tab 间切换走底部
          一级 nav，跨 tab back 与 nav 双轨冗余）；detail 态 = 文字返回 + 居中标题
         （Apple 二级页惯例）。 */}
      {isRoot ? (
        <MobileNavBar
          materialVisible={materialVisible}
          showTitle={titleVisible}
          title={t("settings.title")}
        />
      ) : (
        <MobileNavBar
          back={{
            ariaLabel: t("settings.back"),
            onClick: nav.back,
          }}
          title={nav.title}
        />
      )}
      {/* 内容区底 = `--bg-base`（07 原型舞台底：深 #000 / 浅 #F2F2F7），让 root 态 `.sgroup`
          卡片(`--bg-elevated`)浮在其上——底若同用 elevated 档，组块会与底同色「隐形」只剩描边
          （design review P1-1 硬数据：两者同色）。detail 态 Card 同样落在 base 上。
          root 态滚动区 pb 消费实测胶囊高度；detail 态 var=0 无额外 pb。 */}
      {/* 滚动容器 = glisse ScrollArea（root 态 bar 深度 = 导航行 + safe-area，内容在栏下由
          glisse 软化，同 projects；detail 态无材质/导航行，underNav=false 走普通滚动）。 */}
      <MobileNavScrollArea ref={scrollRef} underNav={isRoot}>
        <div className="min-h-full bg-surface-base max-lg:!pb-[var(--shell-mobile-bottom-nav-space,0px)]">
          {/* root 态大标题入滚动内容（iOS 大标题收缩形态；详情态无大标题）。 */}
          {isRoot ? (
            <LargeTitleHeading className="mx-auto w-full max-w-2xl">
              {t("settings.title")}
            </LargeTitleHeading>
          ) : null}
          {/* root/detail 态内容都自带 16px 边距（.sect/.sgroup margin，对齐 07 原型；
            v2 二级换代：detail 段同用分组语言，不再补 px）。root 态 -mt-1 补偿首组
            .sect margin-top 14px → 内容顶 = 标题底 + 10px，对齐项目/插件页 mt-2.5 节奏
            （边距统筹 2026-10-11）。 */}
          <div className={`mx-auto w-full max-w-2xl pb-4 ${isRoot ? "-mt-1" : "pt-3"}`}>
            <SettingsContent nav={nav} />
          </div>
        </div>
      </MobileNavScrollArea>
      {measuredBottomNav}
    </main>
  );
}
