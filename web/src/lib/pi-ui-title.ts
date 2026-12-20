/**
 * 扩展 UI 请求的标题投影：pi 的 `extension_ui_request.title` 可以多行——pi-keeper 的
 * 权限卡把「Permission required (…)」放第一行，余下是命令/diff 预览与提示行（缩进与
 * 换行有意义）；模式选择器则是「Current mode: …」+ 说明行。HTML 的普通文本节点会把
 * 换行折叠成空格，所以拆成「第一行 = 弹窗标题 / 余下 = 正文原样（pre-wrap）」。
 * 单行标题 detail 为空，与不拆分时的呈现逐字一致。
 */
export type UiRequestTitle = { title: string; detail: string };

export function splitUiRequestTitle(raw: string): UiRequestTitle {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) return { title: "", detail: "" };
  const title = lines[first].trim();
  const detail = lines
    .slice(first + 1)
    .join("\n")
    .replace(/^\s*\n+/, "")
    .replace(/\s+$/, "");
  return { title, detail };
}
