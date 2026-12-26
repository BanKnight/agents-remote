import { describe, expect, test } from "bun:test";

import {
  CONTENT_FIT_MIN_ZOOM,
  CONTENT_ZOOM_MAX,
  CONTENT_ZOOM_MIN,
  CONTENT_ZOOM_STEP,
  DIAGRAM_FIT_MIN_ZOOM,
  clampZoom,
  contentPointAtFocal,
  initialZoomFor,
  normalizeByStageScale,
  parseSvgIntrinsicSize,
  scrollAfterZoomAnchor,
  sizerSize,
  zoomByStep,
} from "./content-zoom-dialog";

describe("content zoom geometry", () => {
  test("clampZoom 钳到 [0.5, 3] 且非法值回落 1", () => {
    expect(clampZoom(0.1)).toBe(CONTENT_ZOOM_MIN);
    expect(clampZoom(9)).toBe(CONTENT_ZOOM_MAX);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1);
  });

  test("zoomByStep 乘/除以步进并钳制", () => {
    expect(zoomByStep(1, 1)).toBeCloseTo(CONTENT_ZOOM_STEP);
    expect(zoomByStep(CONTENT_ZOOM_STEP, -1)).toBeCloseTo(1);
    expect(zoomByStep(CONTENT_ZOOM_MAX, 1)).toBe(CONTENT_ZOOM_MAX);
    expect(zoomByStep(CONTENT_ZOOM_MIN, -1)).toBe(CONTENT_ZOOM_MIN);
  });

  test("initialZoomFor：表格/代码按视口宽 fit，下限 0.8、上限 1", () => {
    expect(
      initialZoomFor("table", { width: 2000, height: 400 }, { width: 1000, height: 800 }),
    ).toBe(CONTENT_FIT_MIN_ZOOM);
    expect(
      initialZoomFor("table", { width: 1250, height: 400 }, { width: 1000, height: 800 }),
    ).toBe(0.8);
    expect(initialZoomFor("code", { width: 800, height: 400 }, { width: 1000, height: 800 })).toBe(
      1,
    );
    expect(initialZoomFor("code", { width: 1000, height: 400 }, { width: 1000, height: 800 })).toBe(
      1,
    );
  });

  test("initialZoomFor：Mermaid 按宽高 contain，下限 0.5、上限 1", () => {
    expect(
      initialZoomFor("diagram", { width: 2000, height: 2000 }, { width: 1000, height: 800 }),
    ).toBe(DIAGRAM_FIT_MIN_ZOOM);
    expect(
      initialZoomFor("diagram", { width: 1000, height: 1600 }, { width: 1000, height: 800 }),
    ).toBe(0.5);
    expect(
      initialZoomFor("diagram", { width: 500, height: 400 }, { width: 1000, height: 800 }),
    ).toBe(1);
    // 宽度 fit 1、高度 fit 0.75 → 取更小 0.75
    expect(
      initialZoomFor("diagram", { width: 1000, height: 1000 }, { width: 1000, height: 750 }),
    ).toBe(0.75);
  });

  test("initialZoomFor：长文本固定 1；零尺寸回落 1", () => {
    expect(initialZoomFor("text", { width: 2000, height: 6000 }, { width: 400, height: 800 })).toBe(
      1,
    );
    expect(initialZoomFor("table", { width: 0, height: 0 }, { width: 1000, height: 800 })).toBe(1);
    expect(initialZoomFor("diagram", { width: 1000, height: 1000 }, { width: 0, height: 0 })).toBe(
      1,
    );
  });

  test("sizerSize = 向上取整的固有尺寸 × 缩放", () => {
    expect(sizerSize({ width: 333, height: 101 }, 1.25)).toEqual({ width: 417, height: 127 });
  });

  test("contentPointAtFocal 与 scrollAfterZoomAnchor 互逆（焦点下内容不动）", () => {
    const scroll = 40;
    const renderedOrigin = 12; // contentRect.left - stageRect.left（含当前滚动）
    const zoom = 1.2;
    const focal = 300;
    const point = contentPointAtFocal(focal, renderedOrigin, zoom);
    for (const zoomAfter of [0.8, 1.5, 2.4]) {
      const nextScroll = scrollAfterZoomAnchor({
        scroll,
        originAfter: renderedOrigin,
        contentPoint: point,
        zoomAfter,
        focal,
      });
      // 新滚动让内容原点相对舞台平移 (scroll - nextScroll)，焦点下仍是同一内容点
      const originAfterScroll = renderedOrigin + (scroll - nextScroll);
      expect(originAfterScroll + point * zoomAfter).toBeCloseTo(focal);
    }
  });

  test("normalizeByStageScale：入场 scale 污染下换算回 layout 坐标；非法尺寸回落 1", () => {
    // 舞台视觉 614.4（入场 0.96 × layout 640）→ 视觉偏移 96 对应 layout 100
    expect(normalizeByStageScale(96, 614.4, 640)).toBeCloseTo(100);
    expect(normalizeByStageScale(96, 0, 640)).toBe(96);
    expect(normalizeByStageScale(96, 614.4, 0)).toBe(96);
  });
});

describe("parseSvgIntrinsicSize", () => {
  test("优先 viewBox", () => {
    expect(
      parseSvgIntrinsicSize('<svg viewBox="0 0 320 180" width="100%" height="100%"></svg>'),
    ).toEqual({ width: 320, height: 180 });
    expect(
      parseSvgIntrinsicSize('<svg viewBox="-4 -8 123.5 45.25" style="max-width: 200px"></svg>'),
    ).toEqual({ width: 123.5, height: 45.25 });
  });

  test("无 viewBox 时退到数值 width/height", () => {
    expect(parseSvgIntrinsicSize('<svg width="240" height="120"></svg>')).toEqual({
      width: 240,
      height: 120,
    });
    expect(parseSvgIntrinsicSize('<svg width="240px" height="120px"></svg>')).toEqual({
      width: 240,
      height: 120,
    });
  });

  test("百分比/缺失/非法 → null", () => {
    expect(parseSvgIntrinsicSize('<svg width="100%" height="100%"></svg>')).toBeNull();
    expect(parseSvgIntrinsicSize('<svg viewBox="0 0 0 0"></svg>')).toBeNull();
    expect(parseSvgIntrinsicSize("<div></div>")).toBeNull();
  });
});
