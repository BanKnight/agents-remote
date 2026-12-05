import { Link, useLocation } from "@tanstack/react-router";
import { TabBar } from "glisse";
import { forwardRef, type ComponentPropsWithoutRef, type CSSProperties, type Ref } from "react";

import { useT } from "../../i18n";
import { ShellIcon } from "./icons";

/** 一级导航三 Tab 对应的路由（TanStack `to` 为字面量联合类型，wrapper 里收窄）。 */
type PrimaryNavPath = "/projects" | "/files" | "/plugins";

/**
 * glisse TabBar 的 link 模式给自定义 link 组件传 `href`（segments.tsx 渲染契约）；TanStack
 * Link 只认 `to`。wrapper 转换后透传其余 anchor props（className / data-selected /
 * aria-current="page" / draggable），保留 `<a>` 语义 + glisse 选中态 + SPA 导航。点击与
 * 拖拽松手的导航都由 glisse 对 tab 的 `click()` 合成承担，无需再接 onValueChange。
 */
const RouterTabLink = forwardRef<HTMLAnchorElement, ComponentPropsWithoutRef<"a">>(
  function RouterTabLink({ href, ...rest }, ref) {
    return <Link ref={ref} to={(href ?? "/projects") as PrimaryNavPath} {...rest} />;
  },
);

/**
 * 移动端一级底部导航（v1.5 三 Tab，spec 铁律 4/§3.3：项目 / 文件 / 插件——「工作台」不再
 * 是导航目的地，它是项目的工作现场，入口 = 项目 Tab；设置 = 项目页 ⚙ push，M7）。
 * 视觉形态（redesign-v2 §6.21）= glisse TabBar 浮动玻璃胶囊（iOS 26 Liquid Glass：frost
 * blur + rim 高光 + 选中 spring 滑动 + 按压 lift lens），取代原 `.tabbar` 通栏；桌面端
 * `lg:hidden` 不可见，无需视口 JS 检测。绝对定位 `bottom-0`，父容器需 `relative`。
 *
 * active 跟随当前 URL pathname：[项目] = `/projects` 系全部（L1 列表页 + project scope 现场
 * + global 会话聚焦——项目 Tab = 会话的家）；[文件] = `/files` 系；[插件] = `/plugins` 系。
 * `/` 为纯跳板（beforeLoad 立即 redirect，瞬态无渲染）。**本组件是否挂载由调用方决定**——
 * project scope 会话现场（spec §3.3「全屏 push 层，无 tab bar」）不渲染，见 MobileWorkbench。
 *
 * `ref` 透传给外层 `<nav>`（测高锚点 = 胶囊 + 上下留白的整壳），供 `ShellLayout`/
 * `MobileWorkbench` 的 `useMeasuredBottomNav` 测量实际高度并注入
 * `--shell-mobile-bottom-nav-space`（移动滚动容器底部避让）。glisse 选中/按压动画均为
 * transform 类，不触发 ResizeObserver，测高不受干扰。壳自身 `pointer-events-none`（胶囊
 * 两侧留白放行点击，不挡底下内容），仅胶囊 `pointer-events-auto`。底部间距 = 固定
 * `--shell-floating-bottom-inset`（21px，对齐 iOS 26 浮动 tab bar：固定底距、不叠加
 * safe-area，home indicator 落在胶囊下方留白内——redesign-v2 §6.21 / frontend-notes §1
 * 单层避让）。
 */
export function MobilePrimaryNav({ ref }: { ref?: Ref<HTMLElement> }) {
  const { t } = useT();
  const { pathname } = useLocation();
  // v1.5 三 Tab（spec 铁律 4：项目/文件/插件）。项目 = `/projects` 系全部（L1 列表页 +
  // project scope 现场 + global 会话聚焦）；文件/插件各自前缀。图标按 tokens.json
  // icon.mapping（folder/doc.text/square.grid.2x2；插件图标 = puzzlepiece，v1.5 批 7 换代）。
  const projectsActive =
    pathname === "/projects" ||
    pathname.startsWith("/projects/session/") ||
    /^\/projects\/[^/]+(\/|$)/.test(pathname);
  const filesActive = pathname.startsWith("/files");
  const pluginsActive = pathname.startsWith("/plugins");
  const value = projectsActive
    ? "projects"
    : filesActive
      ? "files"
      : pluginsActive
        ? "plugins"
        : null;

  return (
    <nav
      ref={ref}
      aria-label={t("nav.primaryMobileAria")}
      // 页面 push/pop 转场期间保持静止（iOS tab bar 惯例）：独立 group 脱离 root 整页快照，
      // 动画在 index.css 里显式 none。见 lib/view-transition.ts。
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center px-4 pb-[var(--shell-floating-bottom-inset)] [view-transition-name:mobile-tab-bar] lg:hidden"
    >
      <TabBar
        // landmark 语义归外层 <nav>（唯一 aria-label）；glisse 默认给内层 div
        // role=navigation——嵌套同名 landmark 会让 role 查询出现双份、屏幕阅读器重复
        // 报读，故覆盖为 none（链接自身语义 + aria-current 不受影响）。
        role="none"
        className="pointer-events-auto"
        // 材质直接用 glisse 的 TabBar 默认实现（fill / saturate / rim 全走它的 --lg-field-*），
        // 唯一偏离默认的是模糊半径：注入 glisse 自己的 `regular` 档同名值 --lg-blur: 16px
        // （= .lg-glass[data-variant=regular]）。TabBar 默认 3px 只够轻微柔化、内容仍可读
        // （2026-12-05 用户反馈「一级导航透明度很高，不像玻璃」）；**不要再自行混色 / 改
        // saturate**——用户同日拍板「材质不要自己发挥，直接用 glisse 的实现」。
        style={{ "--lg-blur": "16px" } as CSSProperties}
        link={RouterTabLink}
        value={value}
        items={[
          {
            value: "projects",
            label: t("nav.projects"),
            // glisse 图标规格 26px（.lg-tab-icon > svg）——ShellIcon 的 span 包装阻断了该
            // 直接子选择器，显式给 span 尺寸（svg class=size-full 跟随），落 glisse 同档。
            icon: <ShellIcon className="size-[26px]" name="project" />,
            href: "/projects",
          },
          {
            value: "files",
            label: t("nav.files"),
            icon: <ShellIcon className="size-[26px]" name="file" />,
            href: "/files",
          },
          {
            value: "plugins",
            label: t("nav.plugins"),
            icon: <ShellIcon className="size-[26px]" name="puzzlepiece" />,
            href: "/plugins",
          },
        ]}
      />
    </nav>
  );
}
