import { describe, expect, it } from "vitest";
import {
  FALLBACK_MAX_WINDOW_SIZE,
  clampSide,
  mainMonitor,
  matchSizePreset,
  maxWindowSize,
  sideOutOfRange,
  windowSizePresets,
} from "./windowSizePresets";

const FULL_HD_WORK = { width: 1920, height: 1040 };

describe("windowSizePresets", () => {
  it("turns half and quarter of the screen into a width and height that fit with the frame", () => {
    const presets = windowSizePresets(FULL_HD_WORK);
    const half = presets.find((p) => p.id === "half");
    const quarter = presets.find((p) => p.id === "quarter");
    expect(half).toMatchObject({ width: 944, height: 1001 });
    expect(quarter).toMatchObject({ width: 944, height: 481 });
    // Duas metades com moldura cabem lado a lado na área de trabalho.
    expect((half!.width + 16) * 2).toBeLessThanOrEqual(FULL_HD_WORK.width);
    expect(half!.height + 39).toBeLessThanOrEqual(FULL_HD_WORK.height);
  });

  it("only offers the fixed sizes that fit the screen", () => {
    const ids = windowSizePresets(FULL_HD_WORK).map((p) => p.id);
    expect(ids).toContain("800x600");
    expect(ids).toContain("1600x900");
    // 1920×1080 com moldura não cabe num monitor 1080p: é o caso do "Maximizada".
    expect(ids).not.toContain("1920x1080");
    const big = windowSizePresets({ width: 2560, height: 1392 }).map((p) => p.id);
    expect(big).toContain("1920x1080");
  });

  it("without a monitor offers just the fixed sizes", () => {
    expect(windowSizePresets(null).map((p) => p.id)).toEqual(["800x600", "1280x720", "1600x900", "1920x1080"]);
  });
});

describe("matchSizePreset", () => {
  const presets = windowSizePresets(FULL_HD_WORK);

  it("shows a stored pair that matches a preset as that preset", () => {
    expect(matchSizePreset("1280", "720", presets)).toBe("1280x720");
    expect(matchSizePreset("944", "1001", presets)).toBe("half");
  });

  it("shows any other stored pair as custom, and no pair as Roblox decides", () => {
    // Valores antigos (W×H digitados à mão) continuam valendo como Custom.
    expect(matchSizePreset("1000", "1000", presets)).toBe("custom");
    expect(matchSizePreset("1920", "1080", presets)).toBe("custom");
    expect(matchSizePreset("", "", presets)).toBe("");
    expect(matchSizePreset("1280", "", presets)).toBe("");
  });
});

describe("monitors", () => {
  const monitors = [
    { index: 1, width: 2560, height: 1392, primary: false },
    { index: 2, width: 1920, height: 1040, primary: true },
  ];

  it("uses the main monitor for the presets and the largest for the limit", () => {
    expect(mainMonitor(monitors)?.index).toBe(2);
    expect(maxWindowSize(monitors)).toEqual({ width: 2560, height: 1392 });
  });

  it("falls back when no monitor could be read", () => {
    expect(mainMonitor([])).toBeNull();
    expect(maxWindowSize([])).toEqual(FALLBACK_MAX_WINDOW_SIZE);
  });
});

describe("custom size limits", () => {
  it("clamps a side into the range and leaves an empty one empty", () => {
    expect(clampSide("100", 320, 1920)).toBe("320");
    expect(clampSide("5000", 320, 1920)).toBe("1920");
    expect(clampSide("1000", 320, 1920)).toBe("1000");
    expect(clampSide("", 320, 1920)).toBe("");
  });

  it("flags a side out of range before it is saved", () => {
    expect(sideOutOfRange("100", 320, 1920)).toBe(true);
    expect(sideOutOfRange("1000", 320, 1920)).toBe(false);
    expect(sideOutOfRange("", 320, 1920)).toBe(false);
  });
});
