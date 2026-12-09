import { useState } from "react";

/** 复制反馈自动清除时长（05e/03w 定值）。 */
const COPY_FEEDBACK_MS = 2000;

/**
 * 复制文本反馈单源（05e Git 变更行 / 03w 文件行 / pages 根行同款：写入剪贴板 + 短暂
 * 显示「已复制」）。返回本次复制的字符串作反馈标识（渲染只判非 null / 与当前目标比对）；
 * 自动清除比对同串即清——旧计时器不取消，重复复制同串会被旧计时提前清掉；跨不同目标
 * 复制互不干扰。
 */
export function useCopyFeedback() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text);
    setCopied(text);
    window.setTimeout(() => setCopied((p) => (p === text ? null : p)), COPY_FEEDBACK_MS);
  };
  return { copied, copy };
}
