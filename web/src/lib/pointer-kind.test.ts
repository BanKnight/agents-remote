import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { installPointerKindTracking, POINTER_KIND_ATTR } from "./pointer-kind";

function pointerEvent(doc: Document, type: string, pointerType: string) {
  const event = new doc.defaultView!.Event(type, { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  doc.dispatchEvent(event);
}

test("pointer events mark root as touch only for touch pointerType", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const doc = dom.window.document;
  const uninstall = installPointerKindTracking(doc);
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBeNull();

  pointerEvent(doc, "pointerdown", "touch");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");

  pointerEvent(doc, "pointerdown", "mouse");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("fine");

  pointerEvent(doc, "pointerdown", "pen");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("fine");

  pointerEvent(doc, "pointermove", "touch");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");

  // 混合设备（主指针 coarse）划动鼠标：hover move 在按压前就应切到 fine。
  pointerEvent(doc, "pointermove", "mouse");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("fine");

  pointerEvent(doc, "pointerover", "touch");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");

  uninstall();
  pointerEvent(doc, "pointerdown", "mouse");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");
});
