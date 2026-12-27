import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { installPointerKindTracking, POINTER_KIND_ATTR } from "./pointer-kind";

function pointerDown(doc: Document, pointerType: string) {
  const event = new doc.defaultView!.Event("pointerdown", { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  doc.dispatchEvent(event);
}

test("pointer down marks root as touch only for touch pointerType", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const doc = dom.window.document;
  const uninstall = installPointerKindTracking(doc);
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBeNull();

  pointerDown(doc, "touch");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");

  pointerDown(doc, "mouse");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("fine");

  pointerDown(doc, "pen");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("fine");

  pointerDown(doc, "touch");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");

  uninstall();
  pointerDown(doc, "mouse");
  expect(doc.documentElement.getAttribute(POINTER_KIND_ATTR)).toBe("touch");
});
