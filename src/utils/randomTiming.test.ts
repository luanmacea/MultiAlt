import { describe, expect, it } from "vitest";
import { randomMaxFor } from "./randomTiming";

describe("randomMaxFor", () => {
  it("is zero (fixed time) while the switch is off or the value is missing", () => {
    expect(randomMaxFor(false, 30, 10)).toBe(0);
    expect(randomMaxFor(true, 0, 10)).toBe(0);
    expect(randomMaxFor(true, Number.NaN, 10)).toBe(0);
  });

  it("is zero when the top is not above the minimum", () => {
    expect(randomMaxFor(true, 10, 10)).toBe(0);
    expect(randomMaxFor(true, 5, 10)).toBe(0);
  });

  it("is the top of the range when it is above the minimum", () => {
    expect(randomMaxFor(true, 30, 10)).toBe(30);
  });
});
