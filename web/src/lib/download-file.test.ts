import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { JSDOM } from "jsdom";

import { downloadFile, rawProjectFileUrl } from "./download-file";

describe("rawProjectFileUrl", () => {
  it("项目名与路径段逐段编码、斜杠保持字面量", () => {
    // 服务端 matchProjectFilesRawPath 对 filePath 整段 decodeURIComponent 一次——
    // 段内保留编码、`/` 不编码才能正确切分。
    expect(rawProjectFileUrl("my proj", "src/a b&c.txt")).toBe(
      "/api/projects/my%20proj/files/raw/src/a%20b%26c.txt",
    );
  });

  it("中文段名编码为 UTF-8 percent-encoding", () => {
    expect(rawProjectFileUrl("demo", "目录/图 片.png")).toBe(
      "/api/projects/demo/files/raw/%E7%9B%AE%E5%BD%95/%E5%9B%BE%20%E7%89%87.png",
    );
  });
});

// downloadFile 的双路径语义：桌面 = fetch→blob→a[download]；触屏+canShare = navigator.share。
// bun:test 无浏览器环境——JSDOM 提供 anchor click 捕获；fetch / navigator / window.matchMedia
// / URL.createObjectURL 手动桩（keyboard-inset.test 的 setGlobal 范式同款）。
let dom: JSDOM;
const originals = new Map<string, PropertyDescriptor | undefined>();

const setGlobal = (name: string, value: unknown) => {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
};

/** 记录 a[download] 落盘路径的替身锚点。 */
let anchorLog: Array<{ download: string; href: string }>;
let objectUrlLog: string[];
let shareLog: Array<{ files: File[] }> | undefined;

beforeEach(() => {
  dom = new JSDOM();
  setGlobal("window", dom.window);
  // JSDOM 默认不实现 matchMedia（Bun JSDOM 实测 undefined）——补默认桩（触屏用例再覆写）。
  const w = dom.window as unknown as { matchMedia?: () => { matches: boolean } };
  w.matchMedia ??= () => ({ matches: false });
  anchorLog = [];
  objectUrlLog = [];
  // document 替身：只捕获 a[download]（downloadFile 唯一消费面）。
  const originalCreate = dom.window.document.createElement.bind(dom.window.document);
  setGlobal("document", {
    createElement: (tag: string) => {
      const el = originalCreate(tag);
      if (tag === "a") {
        let href = "";
        Object.defineProperty(el, "href", {
          get: () => href,
          set: (v: string) => {
            href = v;
          },
        });
        (el as HTMLAnchorElement).click = () => {
          anchorLog.push({ download: el.download, href });
        };
      }
      return el;
    },
  });
  setGlobal("URL", {
    ...globalThis.URL,
    createObjectURL: () => {
      const url = `blob:fake-${objectUrlLog.length}`;
      objectUrlLog.push(url);
      return url;
    },
    revokeObjectURL: () => {},
  });
  setGlobal("setTimeout", (fn: () => void) => {
    fn();
    return 0;
  });
});

afterEach(() => {
  for (const [name, desc] of originals) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
    originals.delete(name);
  }
  dom.window.close();
  mock.restore();
});

describe("downloadFile", () => {
  const blobResponse = (type = "image/png") =>
    new Response(new Blob(["x"], { type }), { status: 200 });

  it("桌面路径：fetch → blob → objectURL + a[download]（文件名透传）", async () => {
    setGlobal(
      "fetch",
      mock(() => Promise.resolve(blobResponse())),
    );
    // JSDOM navigator 无 share → 存在性短路走落盘分支；matchMedia 结果无关紧要。
    await downloadFile("photo.png", "/api/projects/demo/files/raw/photo.png");
    expect(anchorLog).toEqual([{ download: "photo.png", href: "blob:fake-0" }]);
    expect(objectUrlLog).toEqual(["blob:fake-0"]);
  });

  it("触屏 + canShare：navigator.share 携带 File（名字同请求名），不落盘", async () => {
    setGlobal(
      "fetch",
      mock(() => Promise.resolve(blobResponse())),
    );
    setGlobal("navigator", {
      share: (data: { files: File[] }) => {
        shareLog = [data];
        return Promise.resolve();
      },
      canShare: (data: { files: File[] }) => data.files.length === 1,
    });
    (dom.window as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({
      matches: true,
    });
    await downloadFile("shot.png", "/raw");
    expect(shareLog?.length).toBe(1);
    expect(shareLog?.[0].files[0].name).toBe("shot.png");
    expect(anchorLog).toEqual([]);
  });

  it("触屏 + canShare + 用户取消（AbortError）：静默返回，不落盘", async () => {
    setGlobal(
      "fetch",
      mock(() => Promise.resolve(blobResponse())),
    );
    setGlobal("navigator", {
      // 全局 DOMException（与 download-file 的 instanceof 同 realm）——JSDOM 的类跨 realm。
      share: () => Promise.reject(new DOMException("cancelled", "AbortError")),
      canShare: () => true,
    });
    (dom.window as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({
      matches: true,
    });
    await downloadFile("shot.png", "/raw");
    expect(anchorLog).toEqual([]);
  });

  it("fetch 失败兜底：a[download] 直指原 URL", async () => {
    setGlobal(
      "fetch",
      mock(() => Promise.reject(new Error("network"))),
    );
    await downloadFile("doc.txt", "/raw/doc.txt");
    expect(anchorLog).toEqual([{ download: "doc.txt", href: "/raw/doc.txt" }]);
  });

  it("非 2xx 响应同样兜底（不缓存错误体）", async () => {
    setGlobal(
      "fetch",
      mock(() => Promise.resolve(new Response("", { status: 404 }))),
    );
    await downloadFile("doc.txt", "/raw/missing.txt");
    expect(anchorLog).toEqual([{ download: "doc.txt", href: "/raw/missing.txt" }]);
  });
});
