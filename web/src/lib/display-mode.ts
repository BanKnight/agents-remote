// PWA standalone（已安装）检测：`display-mode: standalone`（Chromium/标准）或
// `navigator.standalone`（iOS Safari 专有属性）。06 登录页（PWA 提示仅在非 standalone 显示）
// 与 07 设置「服务器」组 PWA 行共用同一判定——单一实现避免两处漂移（code review P2）。

export function isStandaloneDisplay(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in window.navigator && window.navigator.standalone === true)
  );
}

/**
 * 「移动安装的 PWA」：standalone **且** 触屏**设备**（§7 口径：能力轴与宽度轴正交）。
 * 语义 = 「同源链接开不了新窗口」的安装形态——iOS/Android WebKit standalone 里
 * target=_blank / window.open 都降级当前视图导航（2026-11-09 真机报障三轮定案），
 * app 内预览层是唯一出路。桌面安装的 Chrome/Edge PWA 不在此列：Chromium 的 _blank
 * 正常开浏览器新标签（2026-11-10 用户拍板「桌面跳出浏览器更合适」）。
 *
 * **判定按设备能力，不按 primary pointer / 视口宽**（2026-12-17 用户拍板：平板也是
 * 宽屏，但应走移动端预览效果）：iPad 接键盘/触控板后 primary pointer 变 fine、
 * hover 也不再是 none，`pointer: coarse` 判据会把平板误落桌面侧。`any-pointer:
 * coarse`（存在任一触屏指针）与 `maxTouchPoints > 0` 不随外设变化；无触屏的桌面
 * Mac/PC 两者皆假，仍正确落桌面侧。pages 行点击 gate 专用；「是否已安装」语义仍用
 * isStandaloneDisplay。
 */
export function isMobileStandaloneDisplay(): boolean {
  if (!isStandaloneDisplay()) return false;
  return (
    window.matchMedia("(any-pointer: coarse)").matches || (window.navigator.maxTouchPoints ?? 0) > 0
  );
}
