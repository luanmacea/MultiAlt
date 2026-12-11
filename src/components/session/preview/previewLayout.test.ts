import { describe, expect, it } from "vitest";
import { PREVIEW_COVER_SELECTOR, previewCellMode, readSessionView, toPhysicalCell } from "./previewLayout";

describe("readSessionView", () => {
  it("opens on the detailed preview on Windows and falls back to it", () => {
    expect(readSessionView(undefined, true)).toBe("detailed");
    expect(readSessionView("compact", true)).toBe("compact");
    expect(readSessionView("simplified", true)).toBe("simplified");
    expect(readSessionView("garbage", true)).toBe("detailed");
  });

  it("is always simplified outside Windows", () => {
    expect(readSessionView("detailed", false)).toBe("simplified");
  });
});

describe("previewCellMode", () => {
  const viewport = { x: 0, y: 0, width: 800, height: 600 };

  it("keeps a fully visible, uncovered cell live", () => {
    expect(previewCellMode({ x: 10, y: 10, width: 200, height: 150 }, viewport, [])).toBe("live");
  });

  it("freezes a cell that leaves the viewport partly", () => {
    expect(previewCellMode({ x: 700, y: 10, width: 200, height: 150 }, viewport, [])).toBe("frozen");
  });

  it("hides a cell fully outside the viewport", () => {
    expect(previewCellMode({ x: 10, y: 700, width: 200, height: 150 }, viewport, [])).toBe("hidden");
  });

  it("freezes a cell crossed by a cover", () => {
    const cell = { x: 10, y: 10, width: 200, height: 150 };
    expect(previewCellMode(cell, viewport, [{ x: 150, y: 100, width: 100, height: 100 }])).toBe("frozen");
  });

  it("ignores a cover that only touches the edge", () => {
    const cell = { x: 10, y: 10, width: 200, height: 150 };
    expect(previewCellMode(cell, viewport, [{ x: 210, y: 10, width: 50, height: 50 }])).toBe("live");
  });
});

describe("toPhysicalCell", () => {
  it("rounds every field scaled by the device pixel ratio", () => {
    expect(toPhysicalCell(3, { x: 10.4, y: 20.6, width: 100.2, height: 50.5 }, 1.5)).toEqual({
      userId: 3,
      x: 16,
      y: 31,
      width: 150,
      height: 76,
    });
  });
});

describe("PREVIEW_COVER_SELECTOR", () => {
  it("covers dialogs, menus, tooltips, listboxes and marked surfaces", () => {
    for (const part of [
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[role="menu"]',
      '[role="tooltip"]',
      '[role="listbox"]',
      "[data-preview-cover]",
    ]) {
      expect(PREVIEW_COVER_SELECTOR).toContain(part);
    }
  });
});
