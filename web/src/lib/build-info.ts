/**
 * 应用构建标识（`<commit> · MM-DD HH:mm`）读取单源。
 *
 * 构建期由 vite 插件 `appBuildStamp`（web/vite.config.ts）把值注入 index.html 的
 * `<meta name="app-build">`；设置页底部展示「构建 xxx」。用途 = 甄别真机主屏 PWA
 * 实际跑的是哪个构建：旧 SW precache 会继续伺候旧 index.html + 旧 chunk，UI 停在
 * 发版前而 console 无任何报错（frontend-notes §35 家族），肉眼无从判断——看这行即可。
 */
export function readBuildStamp(): string | null {
  if (typeof document === "undefined") return null;
  return document.querySelector('meta[name="app-build"]')?.getAttribute("content") || null;
}
