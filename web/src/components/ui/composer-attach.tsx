import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { useT } from "../../i18n";
import type { TranslateFn } from "../../i18n/types";
import {
  ApiClientError,
  UPLOAD_NETWORK_ERROR_CODE,
  UPLOAD_RESPONSE_TIMEOUT_CODE,
  isApiErrorCode,
  uploadFileWithProgress,
} from "@/api/client";
import { useHScroll } from "@/hooks/use-h-scroll";
import { PhosphorIcon } from "@/components/shell/phosphor-icon";
import { ImageLightbox } from "./image-lightbox";

/**
 * 单条消息附件上限（超出部分忽略）。8 = 用户拍板（2026-10-25）；最坏体量 8 × 单图 5MB
 * ≈ 40MB base64：CF tunnel 代理层对 WS 帧无大小硬限（Workers 运行时的 1→32MiB 上限
 * 不适用于 tunnel），真正受闸的是 api 侧 Bun WS `maxPayloadLength`（api/index.ts 显式
 * 48MB，须与本值联动——调这里先看那边）。典型真机照片归一化后 400KB–2MB/张，远低于最坏值。
 */
export const COMPOSER_MAX_ATTACHMENTS = 8;
/** vision 最优长边（Anthropic 推荐内）；超过即 canvas 重编码。 */
export const IMAGE_MAX_EDGE_PX = 1568;
/**
 * 单图字节上限（裸 base64 换算回字节），与 Anthropic API 单图 5MB 上限对齐。达标透传分支
 * 也要过闸——尺寸达标 ≠ 体积达标（大 tEXt 块/噪声 PNG），放行会撑爆 WS 帧 → stdin →
 * JSONL 永久落盘 + relay 常驻重放（security review 68b030c）。
 */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 重编码 JPEG 质量。 */
export const IMAGE_JPEG_QUALITY = 0.8;
/** 任意文件的上传目录（项目内相对路径；CLI cwd 可见可 Read）。 */
export const COMPOSER_UPLOAD_DIR = "uploads";

/**
 * 小文本内联白名单扩展名（v1.5 批 8 附件双路径，spec §4.1）：命中且 ≤1MB → 不上传、
 * 读全文内联为消息级上下文（「附件 = 消息级上下文不落库」）；其余（含超限文本、PDF/
 * 二进制）维持 uploads/ 落库路径（用户拍板：超限自动落 uploads/ + 提及行，不再引导）。
 */
export const TEXT_INLINE_EXTENSIONS = new Set(["txt", "md", "csv", "json", "log"]);
/** 小文本内联单文件字节上限。 */
export const TEXT_INLINE_MAX_BYTES = 1024 * 1024;

/** 纯判定：文件是否走内联路径（白名单扩展名 + ≤1MB）。 */
export function isInlineTextFile(file: { name: string; size: number }): boolean {
  const dot = file.name.lastIndexOf(".");
  const ext = dot === -1 ? "" : file.name.slice(dot + 1).toLowerCase();
  return TEXT_INLINE_EXTENSIONS.has(ext) && file.size <= TEXT_INLINE_MAX_BYTES;
}

/**
 * 附件三路分流单源（批 8）：image 直传 / 白名单小文本内联 / 其余 uploads。pick 占位与
 * addFiles 分流共用同一判定——两处独立判定会漂移（占位 kind 与分流结果不一致时，
 * takeSnapshot 按 kind 过滤就收不进快照，内联文本静默丢失）。
 */
export function classifyAttachment(file: {
  type: string;
  name: string;
  size: number;
}): "image" | "text" | "file" {
  if (file.type.startsWith("image/")) return "image";
  if (isInlineTextFile(file)) return "text";
  return "file";
}

/** 可原样直传（Claude API 支持且体积/尺寸达标时免重编码）的图片类型。 */
const PASSTHROUGH_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export type ComposerAttachment = {
  kind: "image" | "file" | "text";
  id: string;
  name: string;
  status: "uploading" | "ready" | "error";
  /** image 占位期即有（原图 objectURL）：chip 选完立即显示真实内容，不等归一化；
   *  同时是 lightbox「查看原图」的源（比归一化 dataUrl 更原真）。remove/clear 时 revoke。 */
  previewUrl?: string;
  /** image 就绪后填：直传 CLI 的媒体类型（重编码后恒 image/jpeg）。 */
  mediaType?: string;
  /** image 就绪后填：裸 base64（无 data: 前缀）——stream-json source.data 直接消费。 */
  data?: string;
  /** image 就绪后填：chip 缩略图兜底 dataUrl（previewUrl 的后备显示源）。 */
  dataUrl?: string;
  /** image 占位即持有原始 File（失败重试的输入）；不参与发送快照（takeSnapshot 只取 data）。 */
  file?: File;
  /** file uploading 期：XHR 真实字节进度 0–100（onprogress 事件驱动）。 */
  progress?: number;
  /** file 上传期：字节已发完（xhr.upload.onload），等待服务端处理+响应——文案切「处理中」、进度条定格满宽。 */
  awaitingResponse?: boolean;
  /** file error 态的细分失败文案（describeUploadError 产出；image 归一化失败不走此）。 */
  errorMessage?: string;
  /** file 就绪后填：上传后的项目内相对路径（uploads/…），发送时拼提及行。 */
  path?: string;
  /** text 就绪后填：文件全文（消息级上下文，随消息发送、不落项目目录）。 */
  text?: string;
};

/**
 * 发送瞬间的附件快照：图片块直上 stream-json；uploads 文件提及行与内联文本块（前导行
 * + fence 包裹，调用方用 t 组好文案）并入文本。
 */
export type PendingAttachments = {
  images: Array<{ mediaType: string; data: string }>;
  mentionLines: string[];
  inlineTexts: string[];
};

/** 纯判定：是否需要 canvas 重编码（类型不可直传或超最优长边）。GIF/HEIC 等恒 true。 */
export function needsImageReEncode(input: {
  mediaType: string;
  width: number;
  height: number;
}): boolean {
  if (!PASSTHROUGH_IMAGE_TYPES.has(input.mediaType)) return true;
  return Math.max(input.width, input.height) > IMAGE_MAX_EDGE_PX;
}

/** 裸 base64 串换算回原始字节数（4 字符 = 3 字节；尾 padding 误差可忽略）。 */
export function base64Bytes(data: string): number {
  return Math.floor((data.length * 3) / 4);
}

/**
 * 文件上传失败的细分文案（纯函数，单测锁分支）：超限 → tooLarge（与服务端
 * PROJECT_FILE_UPLOAD_TOO_LARGE 同码透传）；网络中断 / 响应超时 → 各自哨兵码文案；
 * 其余（含服务端业务码、响应格式异常）统一 failed 兜底。
 */
export function describeUploadError(error: unknown, t: TranslateFn): string {
  if (isApiErrorCode(error, "PROJECT_FILE_UPLOAD_TOO_LARGE")) return t("claude.attach.tooLarge");
  if (error instanceof ApiClientError) {
    if (error.code === UPLOAD_NETWORK_ERROR_CODE) return t("claude.attach.networkError");
    if (error.code === UPLOAD_RESPONSE_TIMEOUT_CODE) return t("claude.attach.timeout");
  }
  return t("claude.attach.failed");
}

/**
 * chip 状态行文案（纯函数，单测锁三态）：本地处理（image/text）语义「处理中」；文件网络
 * 上传语义「上传中」（+真实字节百分比）→ 字节发完切「处理中…」（等响应窗口）；error 态
 * file 显示细分文案（describeUploadError 产出），image 维持归一化专属文案。ready 返回
 * null（调用方渲染 path 等就绪信息）。
 */
export function attachmentStatusLine(a: ComposerAttachment, t: TranslateFn): string | null {
  if (a.status === "uploading") {
    if (a.kind === "file") {
      if (a.awaitingResponse) return t("claude.attach.processing");
      return a.progress != null
        ? t("claude.attach.uploadingPercent", { percent: Math.round(a.progress) })
        : t("claude.attach.uploading");
    }
    return t("claude.attach.processing");
  }
  if (a.status === "error") {
    if (a.kind === "file") return a.errorMessage ?? t("claude.attach.failed");
    return t("claude.attach.processFailed");
  }
  return null;
}

/** Blob → 裸 base64（无 data: 前缀）。分块 fromCharCode 防 arg 上限。 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/**
 * File → 可直传图片（媒体类型 + 裸 base64 + 预览 dataUrl）。达标 jpeg/png/webp 原样透传
 *（保 PNG 截图锐度）；超尺寸/其余类型 canvas 重编码 JPEG（GIF 取首帧——vision 静态）。
 * 解码失败（极少数非浏览器可解码类型漏入）且类型可直传 → 交 CLI 下采样；否则抛错（chip 报失败）。
 * iOS 相册 HEIC 经 `<input accept="image/*">` 已被系统转成 JPEG，正常不落此分支。
 */
/**
 * 单张图片归一化超时（真机取证 2026-10-24：iPhone 上 4 张 12MP 并发 createImageBitmap +
 * canvas 重编码，数分钟仍停留「处理中」——WebKit 大图并发解码/编码压力下 promise 极慢
 * 甚至永挂，而整条链无超时兜底 = 用户无限等）。超时判失败（chip 显「处理失败」终态），
 * 不取消底层任务、仅放弃等待。
 */
export const IMAGE_NORMALIZE_TIMEOUT_MS = 20_000;

/** Promise 超时包装：超时 reject 带 label 的 Error,底层任务继续跑(无法取消)。 */
function withTimeout<T>(p: Promise<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timeout after ${IMAGE_NORMALIZE_TIMEOUT_MS}ms: ${label}`)),
      IMAGE_NORMALIZE_TIMEOUT_MS,
    );
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export async function normalizeImageFile(file: File): Promise<{
  mediaType: string;
  data: string;
  dataUrl: string;
}> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    bitmap = null;
  }
  if (!bitmap) {
    if (PASSTHROUGH_IMAGE_TYPES.has(file.type)) {
      const data = await blobToBase64(file);
      // 无法重编码的兜底直传同样过字节闸，超限 chip 报失败（security review 68b030c）。
      if (base64Bytes(data) > IMAGE_MAX_BYTES) {
        throw new Error(`image exceeds ${IMAGE_MAX_BYTES} bytes: ${file.name}`);
      }
      return { mediaType: file.type, data, dataUrl: `data:${file.type};base64,${data}` };
    }
    throw new Error(`unsupported image type: ${file.type || "unknown"}`);
  }
  try {
    if (!needsImageReEncode({ mediaType: file.type, width: bitmap.width, height: bitmap.height })) {
      const data = await blobToBase64(file);
      // 尺寸达标 ≠ 体积达标（tEXt 块/噪声 PNG）：超限不透传，落重编码（可解码必有 bitmap）。
      if (base64Bytes(data) <= IMAGE_MAX_BYTES) {
        return { mediaType: file.type, data, dataUrl: `data:${file.type};base64,${data}` };
      }
    }
    const scale = IMAGE_MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", IMAGE_JPEG_QUALITY);
    const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
    // 重编码产物兜底闸（1568px q0.8 常规远小于上限；此处防极端构造）。
    if (base64Bytes(data) > IMAGE_MAX_BYTES) {
      throw new Error(`image exceeds ${IMAGE_MAX_BYTES} bytes after re-encode: ${file.name}`);
    }
    return { mediaType: "image/jpeg", data, dataUrl };
  } finally {
    bitmap.close();
  }
}

/**
 * composer 附件草稿状态（发图批）：图片 → 客户端归一化内存直传；文件 → 立即上传到项目内
 * uploads/（与文件面板 upload-queue 同模式，keepBoth 防覆盖）。已上传文件不删（不动项目内
 * 已落盘数据）。takeSnapshot/clear 由适配器在发送瞬间取走（claude-adapter onNew）。
 */
export function useComposerAttachments({ projectName }: { projectName: string }) {
  const { t } = useT();
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  // 超出上限被忽略的张数（pick 时累计）：chip 行尾「+N」提示的数据源；任何 remove/clear
  // 清零（提示是一次性的，用户再操作后旧数字失效）。
  const [overflowCount, setOverflowCount] = useState(0);
  // ref 镜像：异步上传/归一化回写时读最新值（cap 判定、按 id 替换），避免闭包旧态。
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const idRef = useRef(0);
  // 在传 XHR 的 abort 句柄（id → controller）：chip × 移除 / clear / 卸载时中断上传，
  // 不再白烧流量（此前 fetch 版无 signal，取消只停记账、文件仍完整落服务端）。
  const controllersRef = useRef(new Map<string, AbortController>());

  const commit = useCallback((next: ComposerAttachment[]) => {
    attachmentsRef.current = next;
    setAttachments(next);
  }, []);

  const replace = useCallback(
    (id: string, patch: Partial<ComposerAttachment>) => {
      commit(attachmentsRef.current.map((a) => (a.id === id ? { ...a, ...patch } : a)));
    },
    [commit],
  );

  // 归一化/上传失败的统一回写：revoke 占位原图 + error 终态（previewUrl 清空）。
  // errorMessage 仅 file 消费（describeUploadError 细分文案）；image 归一化失败≠网络失败，
  // 维持 processFailed 专属文案，不传 error。
  const failAttachment = useCallback(
    (id: string, error?: unknown) => {
      const stale = attachmentsRef.current.find((a) => a.id === id);
      if (stale?.previewUrl) URL.revokeObjectURL(stale.previewUrl);
      replace(id, {
        status: "error",
        previewUrl: undefined,
        ...(stale?.kind === "file" && error !== undefined
          ? { errorMessage: describeUploadError(error, t) }
          : {}),
      });
    },
    [replace, t],
  );

  // 文件上传单条（addFiles file 分支与 retry 共用）：signal 通道让 remove/clear/卸载能
  // 真中断 XHR（此前 fetch 版取消是假取消——只停记账，文件仍完整落服务端）；服务端
  // formData() 因断连抛错 = 访问日志一行噪音，无害。
  const startFileUpload = useCallback(
    (id: string, file: File) => {
      const controller = new AbortController();
      controllersRef.current.set(id, controller);
      // 进度回写两重收敛：chip 已被 × 移除则停写；整数百分点未变不重渲染
      //（setAttachments 挂在无 memo 边界的顶层，每个 XHR chunk 都触发全树 reconcile）。
      let lastPercent = -1;
      return uploadFileWithProgress(projectName, COMPOSER_UPLOAD_DIR, file, {
        conflict: "keepBoth",
        signal: controller.signal,
        onProgress: (percent) => {
          const pct = Math.round(percent);
          if (pct === lastPercent) return;
          if (!attachmentsRef.current.some((a) => a.id === id)) return;
          lastPercent = pct;
          replace(id, { progress: pct });
        },
        onUploadComplete: () => {
          // 字节已发完（xhr.upload.onload）：切「处理中…」、进度条定格满宽；chip 已移除
          // 时 abort 已触发，此回调不会再被 settle 后闸放行（settle 单闸保证）。
          if (attachmentsRef.current.some((a) => a.id === id)) {
            replace(id, { awaitingResponse: true, progress: 100 });
          }
        },
        onRetryStart: () => {
          // 401 刷新后整传重来：字节从 0 再发一遍，显示回到「上传中 0%」。
          if (attachmentsRef.current.some((a) => a.id === id)) {
            replace(id, { awaitingResponse: false, progress: 0 });
          }
        },
      })
        .then((res) => {
          replace(id, { status: "ready", path: res.entry.path });
        })
        .catch((e: unknown) => {
          // 主动移除/clear 的 abort：chip 已不在场，不写 error 终态。
          if (controller.signal.aborted) return;
          failAttachment(id, e);
        })
        .finally(() => {
          // 按身份删：同 id 已换新 controller（防御性）时不能把新的删掉。
          if (controllersRef.current.get(id) === controller) {
            controllersRef.current.delete(id);
          }
        });
    },
    [failAttachment, projectName, replace],
  );

  // objectURL 生命周期：remove/clear/卸载三个出口全量 revoke（image chip 的 previewUrl）；
  // 在传 XHR 同步 abort（真中断，不白烧流量）。
  const remove = useCallback(
    (id: string) => {
      for (const a of attachmentsRef.current) {
        if (a.id === id && a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      }
      controllersRef.current.get(id)?.abort();
      controllersRef.current.delete(id);
      setOverflowCount(0);
      commit(attachmentsRef.current.filter((a) => a.id !== id));
    },
    [commit],
  );

  const addFiles = useCallback(
    async (entries: Array<{ file: File; id: string }>) => {
      // 本地处理（text）与文件上传互不等待;image 归一化走串行链——iPhone 真机 4 张 12MP
      // 并发 createImageBitmap + canvas 数分钟不完成(WebKit 解码/内存双重压力,见
      // IMAGE_NORMALIZE_TIMEOUT_MS 注释),串行一张张亮起也更符合「逐张就绪」的感知;
      // 文件上传保持串行（服务端 keepBoth 同名派生是 stat→write 窗口，并行同名会相撞）。
      const local: Promise<void>[] = [];
      let imageChain: Promise<void> = Promise.resolve();
      // cap 判定基于「本批入册前」的存量:pick 已把本批 commit 进 ref,循环里直接读
      // length 会把本批算进占用——恰好满额的一批(4 张)第一圈就 break,一张都不处理
      // (2026-10-25 真实链路实锤:4 张永卡 uploading,2/3 张没事)。按入册序号放行本批,
      // 总量上限仍由 pick 的 usable slice 保证;这里只防「处理中途又 pick 了新批」的超总量。
      const baseCount = attachmentsRef.current.length - entries.length;
      for (const [entryIdx, { file, id }] of entries.entries()) {
        if (baseCount + entryIdx >= COMPOSER_MAX_ATTACHMENTS) break;
        const kind = classifyAttachment(file);
        if (kind === "image") {
          imageChain = imageChain.then(async () => {
            try {
              const norm = await withTimeout(normalizeImageFile(file), `normalize ${file.name}`);
              replace(id, {
                status: "ready",
                name: file.name,
                mediaType: norm.mediaType,
                data: norm.data,
                dataUrl: norm.dataUrl,
              });
            } catch (e) {
              // console 留线索(Safari 连 iPhone 的 Web Inspector 可查):超时/解码失败。
              console.error("[composer-attach] image normalize failed:", file.name, e);
              failAttachment(id);
            }
          });
        } else if (kind === "text") {
          // 小文本白名单 ≤1MB（批 8）：不上传，读全文内联为消息级上下文。
          local.push(
            file
              .text()
              .then((text) => replace(id, { status: "ready", name: file.name, text }))
              .catch(() => failAttachment(id)),
          );
        } else {
          // await 保持串行（服务端 keepBoth 同名派生是 stat→write 窗口，并行同名会相撞）。
          await startFileUpload(id, file);
        }
      }
      local.push(imageChain);
      await Promise.all(local);
    },
    [failAttachment, startFileUpload],
  );

  /** 失败重试：image 置回 uploading + 重建原图 objectURL 重跑归一化（带超时）；file 重置
   *  上传态后重走 startFileUpload。retry 时同批后续条目可能并发第二个 XHR（与 image retry
   *  现状一致，串行链只约束同一批 addFiles 的初始处理）。 */
  const retry = useCallback(
    (id: string) => {
      const target = attachmentsRef.current.find((a) => a.id === id);
      if (!target?.file || target.status !== "error") return;
      if (target.kind === "file") {
        replace(id, {
          status: "uploading",
          progress: undefined,
          awaitingResponse: undefined,
          errorMessage: undefined,
        });
        void startFileUpload(id, target.file);
        return;
      }
      replace(id, { status: "uploading", previewUrl: URL.createObjectURL(target.file) });
      void withTimeout(normalizeImageFile(target.file), `retry ${target.file.name}`)
        .then((norm) => {
          replace(id, {
            status: "ready",
            mediaType: norm.mediaType,
            data: norm.data,
            dataUrl: norm.dataUrl,
          });
        })
        .catch((e) => {
          console.error("[composer-attach] image normalize retry failed:", target.file?.name, e);
          failAttachment(id);
        });
    },
    [failAttachment, replace, startFileUpload],
  );

  // 每类先占位（uploading）再异步回写——图片 chip 选完即在场且带 previewUrl 原图缩略图
  // （URL.createObjectURL 同步零成本，不等归一化）。占位 id 在此唯一生成并随 entry 直通
  // addFiles（addFiles 复用 id 做 replace，防错位）。
  const pick = useCallback(
    (files: File[]) => {
      const usable = files.slice(
        0,
        Math.max(0, COMPOSER_MAX_ATTACHMENTS - attachmentsRef.current.length),
      );
      if (usable.length === 0) return;
      // 超出上限的部分不静默丢：计数进「+N」提示 chip（真机反馈 7 张只进 4 张无任何说明）。
      if (files.length > usable.length) {
        setOverflowCount((n) => n + files.length - usable.length);
      }
      const entries = usable.map((file) => ({
        file,
        id: `att-${++idRef.current}`,
      }));
      commit([
        ...attachmentsRef.current,
        ...entries.map(({ file, id }) => {
          const kind = classifyAttachment(file);
          return {
            kind,
            id,
            name: file.name,
            status: "uploading" as const,
            // image 带 file 引用（失败重试的输入）+ objectURL 原图缩略图（同步零成本）；
            // file 同样留引用（上传失败 ↻ 重试的输入）。
            ...(kind === "image"
              ? { file, previewUrl: URL.createObjectURL(file) }
              : kind === "file"
                ? { file }
                : {}),
          };
        }),
      ]);
      void addFiles(entries);
    },
    [addFiles, commit],
  );

  /**
   * 发送瞬间快照：就绪图片块 + 就绪文件提及行 + 就绪内联文本块（批 8，前导行 + fence
   * 包裹——i18n 文案在此组，adapter 侧零 i18n 依赖）。全空返回 null（纯文本发送）。
   */
  const takeSnapshot = useCallback((): PendingAttachments | null => {
    const ready = attachmentsRef.current.filter((a) => a.status === "ready");
    const images = ready
      .filter((a) => a.kind === "image" && a.mediaType && a.data)
      .map((a) => ({ mediaType: a.mediaType as string, data: a.data as string }));
    const mentionLines = ready
      .filter((a) => a.kind === "file" && a.path)
      .map((a) => t("claude.attach.fileMention", { path: a.path as string }));
    const inlineTexts = ready
      .filter((a) => a.kind === "text" && a.text != null)
      .map(
        (a) =>
          `${t("claude.attach.textInline", { name: a.name })}\n\`\`\`\n${a.text as string}\n\`\`\``,
      );
    if (images.length === 0 && mentionLines.length === 0 && inlineTexts.length === 0) return null;
    return { images, mentionLines, inlineTexts };
  }, [t]);

  const clear = useCallback(() => {
    for (const a of attachmentsRef.current) {
      if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    }
    for (const controller of controllersRef.current.values()) controller.abort();
    controllersRef.current.clear();
    setOverflowCount(0);
    commit([]);
  }, [commit]);

  // 卸载兜底（切会话丢草稿时 objectURL 不泄漏 + 在传 XHR 中断）；ref 恒指最新，卸载时即全部在册。
  useEffect(
    () => () => {
      for (const a of attachmentsRef.current) {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      }
      for (const controller of controllersRef.current.values()) controller.abort();
    },
    [],
  );

  return { attachments, overflowCount, pick, remove, retry, takeSnapshot, clear };
}

/**
 * composer 卡片底行最左「＋」附件入口（2026-10-25 一键直达收敛，用户拍板）：点 + 直接
 * 触发系统文件选择面板，不再叠加自有菜单——iOS 对 <input type=file> 本就强制弹系统
 * 分支面板（拍照/照片图库/选取文件），此前自有菜单与它功能重叠（用户真机反馈）。
 * input 不设 accept（面板给全部分支，桌面开文件选择器）；选中文件统一交 onFiles 由
 * 调用方分类（image/* 内联、白名单小文本内联、其余上传）。
 */
export function ComposerAttachMenu({ onFiles }: { onFiles: (files: File[]) => void }) {
  const { t } = useT();
  const inputRef = useRef<HTMLInputElement>(null);

  const pickFrom = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    // 允许重复选同一文件：清 value，否则同路径二次选择不触发 onChange。
    input.value = "";
    if (files.length > 0) onFiles(files);
  };

  return (
    <>
      <button
        type="button"
        aria-label={t("claude.attach.add")}
        title={t("claude.attach.add")}
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-xl text-on-surface-muted transition active:bg-on-surface/5"
        onClick={() => inputRef.current?.click()}
      >
        {/* 尺寸类必须显式给（全仓唯一裸用曾在真机 WebKit 翻车）：svg 无 width/height
            时 Chromium flex 收缩给非零值、WebKit 收缩到 0×0——按钮占位可点但图形隐形。 */}
        <PhosphorIcon className="size-4" name="plus" />
      </button>
      <input
        ref={inputRef}
        className="hidden"
        data-composer-file-input
        multiple
        type="file"
        onChange={(e) => pickFrom(e.currentTarget)}
      />
    </>
  );
}

/**
 * 附件 chip 行（composer 卡片内、输入框上方）：图片缩略图 / 文件名+路径/内联文本名，
 * × 移除。v1.5 批 8：多图横排滚动（原型 workspace-attach-chips——nowrap 单行 + §7.2
 * 滚轮横滚与边缘渐隐）+ 聚焦 chip 按 ⌫/Delete 删除（mac-composer-attach 桌面差异）。
 */
export function AttachmentChipRow({
  attachments,
  onRemove,
  onRetry,
  overflowCount = 0,
}: {
  attachments: ComposerAttachment[];
  onRemove: (id: string) => void;
  /** 失败重试（image 灰底 chip 整块可点；file 右下角 ↻ 按钮）。 */
  onRetry: (id: string) => void;
  /** 超出上限被忽略的张数：>0 时行尾显示「+N」提示 chip（一次性，remove/clear 后消失）。 */
  overflowCount?: number;
}) {
  const { t } = useT();
  // 点击 chip 放大查看原图（复用聊天流 ImageLightbox：Radix 全屏 + ImageViewer 手势）。
  // 记 id 而非 src：chip 在 lightbox 开着时被移除（×/⌫）→ previewUrl 已 revoke，按 id
  // 失配即关闭，防渲染已失效的 blob: URL。
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const lightbox = attachments.find((a) => a.id === lightboxId && (a.previewUrl || a.dataUrl));
  // chips 增删不触发 scroll/resize，内容 effect 里重算渐隐方向。
  const hs = useHScroll();
  useEffect(() => hs.update(), [hs.update, attachments.length]);
  return (
    <div
      className="hfade flex min-w-0 flex-nowrap gap-2 overflow-x-auto px-3 pt-2.5"
      data-composer-attachments
      ref={hs.ref}
      {...hs.fadeProps}
    >
      {attachments.map((a) => {
        // 状态行文案单源 attachmentStatusLine（纯函数，单测锁三态分支）。
        const statusLine = attachmentStatusLine(a, t);
        // ⌫/Delete 删除（spec §4.1 桌面差异：hover × / 选中 chip ⌫）。焦点目标分档：
        // image chip 与 file error chip 的可交互元素是内嵌按钮（⌫ 挂钮上），外层不再
        // 产生额外 tab 停靠；file/text 其它态无内嵌按钮，⌫ 留在外层 div。
        const fileError = a.kind === "file" && a.status === "error";
        const handleDeleteKey = (e: KeyboardEvent) => {
          if (e.key === "Backspace" || e.key === "Delete") {
            e.preventDefault();
            onRemove(a.id);
          }
        };
        return (
          <div
            className="relative shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            data-attachment-chip={a.id}
            key={a.id}
            tabIndex={a.kind === "image" || fileError ? undefined : 0}
            onKeyDown={(e) => {
              // 焦点在内部按钮时由按钮的 handler 处理，这里跳过防冒泡双触发。
              if (e.target !== e.currentTarget) return;
              handleDeleteKey(e);
            }}
          >
            {a.kind === "image" ? (
              a.previewUrl || a.dataUrl ? (
                <button
                  aria-label={a.name}
                  className="relative block size-12 cursor-zoom-in overflow-hidden rounded-input"
                  onClick={() => setLightboxId(a.id)}
                  onKeyDown={handleDeleteKey}
                  type="button"
                >
                  <img
                    alt={a.name}
                    className="size-12 rounded-input object-cover"
                    draggable={false}
                    src={a.previewUrl ?? a.dataUrl}
                  />
                  {a.status === "uploading" ? (
                    <>
                      {/* 处理中 = 变暗遮罩 + 右下角 spinner,完成即消失——布局 do the
                          explaining,不加文字标签(用户准则:避免次要标签和描述)。 */}
                      <span className="absolute inset-0 bg-black/45" />
                      <span className="absolute bottom-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-surface-raised/90 shadow-sm">
                        <span className="size-2.5 animate-spin rounded-full border-2 border-on-surface-muted/30 border-t-on-surface-soft" />
                      </span>
                    </>
                  ) : null}
                </button>
              ) : (
                // 灰底 = error 终态（uploading 期恒有 previewUrl 走不到这）：整块可点重试
                //（命中区 ⊇ 视觉，§31），右下角 ↻ 是 affordance 暗示（用户拍板的右下角交互槽）。
                <button
                  aria-label={`${t("claude.attach.retry")} ${a.name}`}
                  className="relative flex size-12 cursor-pointer items-center justify-center rounded-input bg-surface-inset px-1 text-center text-micro text-on-surface-muted"
                  onClick={() => onRetry(a.id)}
                  type="button"
                >
                  {statusLine ?? t("claude.attach.processing")}
                  <PhosphorIcon
                    className="absolute bottom-0.5 right-0.5 size-3 text-on-surface-soft"
                    name="arrow-clockwise"
                  />
                </button>
              )
            ) : a.status === "error" && a.kind === "file" ? (
              // error 终态整块可点重试（命中区 ⊇ 视觉，§31）：失败文件唯一的重试入口，
              // 右下角小 ↻ 钮（18×18）触屏几乎点不中；与 image error chip 的整块可点同构，
              // ↻ 只作 affordance 暗示。
              <button
                aria-label={`${t("claude.attach.retryUpload")} ${a.name}`}
                className="relative flex w-36 cursor-pointer flex-col gap-0.5 rounded-input bg-surface-inset px-2 py-1.5 text-left transition active:bg-on-surface/5"
                onClick={() => onRetry(a.id)}
                onKeyDown={handleDeleteKey}
                title={t("claude.attach.retryUpload")}
                type="button"
              >
                <span className="truncate text-caption font-medium text-on-surface-soft">
                  {a.name}
                </span>
                <span className="truncate text-micro text-error-text">{statusLine ?? a.path}</span>
                <PhosphorIcon
                  className="pointer-events-none absolute bottom-1 right-1 size-3.5 text-on-surface-muted"
                  name="arrow-clockwise"
                />
              </button>
            ) : (
              <div className="relative flex w-36 flex-col gap-0.5 rounded-input bg-surface-inset px-2 py-1.5">
                <span className="truncate text-caption font-medium text-on-surface-soft">
                  {a.name}
                </span>
                <span className="truncate text-micro text-on-surface-muted">
                  {statusLine ?? a.path}
                </span>
                {/* 进度条绝对定位落在卡片 padding 区内：流内会多占一行（2px+gap），
                    uploading→ready 瞬间 chip 高度塌 4px → composer 卡片跳动。
                    awaitingResponse（字节发完等服务端处理）进度定格满宽。 */}
                {a.status === "uploading" ? (
                  <span
                    aria-label={t("claude.attach.uploading")}
                    aria-valuemax={100}
                    aria-valuemin={0}
                    aria-valuenow={Math.round(a.awaitingResponse ? 100 : (a.progress ?? 0))}
                    className="absolute inset-x-2 bottom-1 h-0.5 overflow-hidden rounded-full bg-on-surface/10"
                    role="progressbar"
                  >
                    <span
                      className="block h-full rounded-full bg-primary transition-[width] duration-[var(--duration-base)] ease-[var(--ease-standard)]"
                      style={{ width: `${a.awaitingResponse ? 100 : (a.progress ?? 0)}%` }}
                    />
                  </span>
                ) : null}
              </div>
            )}
            {/* × 命中区与视觉盘分离：触屏命中 36px（默认方向，§7 无害取向），盘恒 20px、
                中心位置两态重合（-right-3.5+size-9 ↔ -right-1.5+size-5）；本批起缩略图
                本身是 zoom 按钮，点偏即开 lightbox，误触代价高。不朝外伪元素扩——chips 行
                overflow-x-auto 会裁掉（§31）。 */}
            <button
              aria-label={t("claude.attach.remove")}
              className="absolute -right-3.5 -top-3.5 flex size-9 cursor-pointer items-center justify-center rounded-full hover-capable:-right-1.5 hover-capable:-top-1.5 hover-capable:size-5"
              onClick={() => onRemove(a.id)}
              type="button"
            >
              <span className="flex size-5 items-center justify-center rounded-full bg-surface-raised text-on-surface-muted shadow-sm transition active:bg-on-surface/10">
                <PhosphorIcon className="size-4" name="x" />
              </span>
            </button>
          </div>
        );
      })}
      {/* 超出上限提示 chip：只计数不承载文件（被忽略的选入不进草稿），× 任一 chip 后消失。 */}
      {overflowCount > 0 ? (
        <div
          aria-label={t("claude.attach.overflow", {
            count: overflowCount,
            max: COMPOSER_MAX_ATTACHMENTS,
          })}
          className="flex size-12 shrink-0 items-center justify-center rounded-input bg-surface-inset text-sm font-medium text-on-surface-muted"
          title={t("claude.attach.overflow", {
            count: overflowCount,
            max: COMPOSER_MAX_ATTACHMENTS,
          })}
        >
          +{overflowCount}
        </div>
      ) : null}
      {lightbox ? (
        <ImageLightbox
          alt={lightbox.name}
          showDownload={false}
          src={lightbox.previewUrl ?? lightbox.dataUrl ?? ""}
          onOpenChange={(open) => {
            if (!open) setLightboxId(null);
          }}
        />
      ) : null}
    </div>
  );
}
