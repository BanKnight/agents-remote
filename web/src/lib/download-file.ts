/**
 * 文件下载单源（2026-12-09 文件功能批）。
 *
 * 背景：此前的「另存为」= `<a download href={dataUrl}>`——WebKit 不视 data: URL 为同源，
 * download 属性对它不生效（standalone PWA 连「新开」的去处都没有）= 用户真机报
 * 「图片另存为总是不行」的根因。项目内文件改走同源 raw 端点（fetch 带 HttpOnly cookie）。
 *
 * 双路径（2026-12-09 用户裁决）：
 * - 触屏（pointer: coarse）且支持 share-with-files：fetch → File → navigator.share
 *   —— iOS 系统分享面板「存储图像 / 存储到文件」是原生「下载」形态，PWA standalone 下可靠；
 * - 其余（桌面）：fetch → blob → objectURL + a[download] 直接落盘。
 *
 * `url` 也可以是 data: URL（聊天流图片 lightbox 无项目上下文，fetch(dataUrl) 同样成立）。
 * fetch 失败兜底 a[download] 直指 URL（raw 同源带 cookie；dataUrl 兜底即旧行为）。
 */

/** 项目内文件的同源 raw 下载地址。服务端 matchProjectFilesRawPath 对路径整段
 *  decodeURIComponent 一次——这里逐段编码、`/` 保持字面量。 */
export function rawProjectFileUrl(projectName: string, path: string): string {
  return `/api/projects/${encodeURIComponent(projectName)}/files/raw/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

export async function downloadFile(name: string, url: string): Promise<void> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`download failed: ${response.status}`);
    const blob = await response.blob();
    const file = new File([blob], name, { type: blob.type });
    // 触屏 + 支持带文件分享 → 系统分享面板（用户取消 = AbortError，静默返回）。
    if (
      window.matchMedia("(pointer: coarse)").matches &&
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [file] })
    ) {
      await navigator.share({ files: [file] });
      return;
    }
    saveBlob(file, name);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    triggerAnchorDownload(name, url);
  }
}

function saveBlob(blob: Blob, name: string): void {
  const href = URL.createObjectURL(blob);
  triggerAnchorDownload(name, href);
  // click 同步派发下载，但 WebKit 对立即 revoke 有竞态历史——延迟回收。
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

function triggerAnchorDownload(name: string, href: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.rel = "noopener";
  a.click();
}
