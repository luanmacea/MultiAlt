import { describe, expect, it } from "vitest";
import { formatCountdown } from "./useCountdown";

describe("formatCountdown", () => {
  it("shows minutes and seconds and never goes negative", () => {
    expect(formatCountdown(125_000)).toBe("2:05");
    expect(formatCountdown(59_001)).toBe("1:00");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5_000)).toBe("0:00");
  });
});
