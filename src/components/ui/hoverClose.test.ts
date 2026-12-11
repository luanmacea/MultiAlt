import { describe, expect, it } from "vitest";
import { isHeadingToward, pointInTriangle } from "./hoverClose";

describe("pointInTriangle", () => {
  const a = { x: 0, y: 0 };
  const b = { x: 10, y: 0 };
  const c = { x: 0, y: 10 };
  it("inside, on the edge and outside", () => {
    expect(pointInTriangle({ x: 2, y: 2 }, a, b, c)).toBe(true);
    expect(pointInTriangle({ x: 5, y: 0 }, a, b, c)).toBe(true);
    expect(pointInTriangle({ x: 8, y: 8 }, a, b, c)).toBe(false);
  });
});

describe("isHeadingToward", () => {
  // Submenu à direita do menu pai: x 300–500, y 0–300. O ponteiro saiu do item em (270, 15).
  const panel = { left: 300, top: 0, right: 500, bottom: 300 };
  const exit = { x: 270, y: 15 };

  it("a diagonal move down toward the panel counts", () => {
    expect(isHeadingToward(exit, { x: 285, y: 45 }, panel, "right")).toBe(true);
    expect(isHeadingToward(exit, { x: 295, y: 200 }, panel, "right")).toBe(true);
  });

  it("going straight down the parent menu, or away, does not", () => {
    expect(isHeadingToward(exit, { x: 270, y: 60 }, panel, "right")).toBe(false);
    expect(isHeadingToward(exit, { x: 100, y: 45 }, panel, "right")).toBe(false);
  });

  it("works for a submenu that opened on the left", () => {
    const left = { left: 0, top: 0, right: 200, bottom: 300 };
    const from = { x: 230, y: 15 };
    expect(isHeadingToward(from, { x: 215, y: 60 }, left, "left")).toBe(true);
    expect(isHeadingToward(from, { x: 260, y: 60 }, left, "left")).toBe(false);
  });
});
