import { describe, expect, it } from "vitest";
import {
  AUTO_CLICKER_DEFAULT_INTERVAL_MS,
  AUTO_CLICKER_MIN_INTERVAL_MS,
  intervalMs,
  needsPro,
  splitInterval,
  stopReasonText,
} from "./autoClicker";

describe("auto clicker rules", () => {
  it("adds hours, minutes, seconds and ms, with the 20 ms floor of the backend", () => {
    expect(intervalMs({ hours: 0, minutes: 0, seconds: 0, ms: 100 })).toBe(100);
    expect(intervalMs({ hours: 1, minutes: 2, seconds: 3, ms: 4 })).toBe(3_723_004);
    expect(intervalMs({ hours: 0, minutes: 0, seconds: 0, ms: 5 })).toBe(AUTO_CLICKER_MIN_INTERVAL_MS);
    expect(intervalMs({ hours: Number.NaN, minutes: -3, seconds: 0, ms: 0 })).toBe(AUTO_CLICKER_MIN_INTERVAL_MS);
    expect(intervalMs({ hours: 99, minutes: 0, seconds: 0, ms: 0 })).toBe(24 * 3_600_000);
  });

  it("splits the default back into its parts", () => {
    expect(splitInterval(AUTO_CLICKER_DEFAULT_INTERVAL_MS)).toEqual({ hours: 0, minutes: 0, seconds: 0, ms: 100 });
    expect(splitInterval(3_723_004)).toEqual({ hours: 1, minutes: 2, seconds: 3, ms: 4 });
  });

  it("only several positions or rotating accounts need PRO", () => {
    expect(needsPro(1, false)).toBe(false);
    expect(needsPro(2, false)).toBe(true);
    expect(needsPro(1, true)).toBe(true);
  });

  it("says why it stopped, and nothing for the Stop button", () => {
    expect(stopReasonText("stopped")).toBeNull();
    expect(stopReasonText(null)).toBeNull();
    expect(stopReasonText("mouseMoved")).toBe("Stopped: you moved the mouse.");
    expect(stopReasonText("focusLost")).toMatch(/another window/);
    expect(stopReasonText("whatever")).toBe("Stopped.");
  });
});
