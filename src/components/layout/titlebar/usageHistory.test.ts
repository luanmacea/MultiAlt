import { describe, expect, it } from "vitest";
import {
  barFraction,
  clampPanel,
  formatGb,
  historyMinutes,
  pushSample,
  ramSplit,
  sparkline,
  USAGE_HISTORY_CAPACITY,
  type UsageSample,
} from "./usageHistory";

const s = (at: number, pcCpu: number | null = 10): UsageSample => ({
  at,
  pcCpu,
  pcRamMb: 8000,
  robloxCpu: 2,
  robloxRamMb: 1000,
});

describe("usage history ring buffer", () => {
  it("keeps the newest samples up to the capacity, oldest dropped first", () => {
    let h: UsageSample[] = [];
    for (let i = 0; i < 7; i++) h = pushSample(h, s(i), 5);
    expect(h.map((x) => x.at)).toEqual([2, 3, 4, 5, 6]);
  });

  it("never mutates the array it gets", () => {
    const before = [s(1), s(2)];
    const after = pushSample(before, s(3), 2);
    expect(before.map((x) => x.at)).toEqual([1, 2]);
    expect(after.map((x) => x.at)).toEqual([2, 3]);
  });

  it("holds a few minutes by default (3 s per reading)", () => {
    expect(USAGE_HISTORY_CAPACITY).toBeGreaterThanOrEqual(60);
    expect(USAGE_HISTORY_CAPACITY).toBeLessThanOrEqual(120);
    let h: UsageSample[] = [];
    for (let i = 0; i < 500; i++) h = pushSample(h, s(i * 3000));
    expect(h).toHaveLength(USAGE_HISTORY_CAPACITY);
    expect(historyMinutes(h)).toBe(6);
  });

  it("says at least one minute while it is still filling", () => {
    expect(historyMinutes([])).toBe(1);
    expect(historyMinutes([s(0), s(3000)])).toBe(1);
  });
});

describe("sparkline", () => {
  it("needs two readings and skips the missing ones", () => {
    expect(sparkline([5], 100, 50, 100, 10)).toBeNull();
    expect(sparkline([null, 5, null], 100, 50, 100, 10)).toBeNull();
    expect(sparkline([0, null, 100], 100, 50, 100, 3)?.line).toBe("M0 50 L100 0");
  });

  it("grows from the right while the history fills, and clamps to the chart", () => {
    const p = sparkline([150, -5], 90, 30, 100, 10);
    expect(p?.line).toBe("M80 0 L90 30");
    expect(p?.area).toBe("M80 0 L90 30 L90 30 L80 30 Z");
  });

  it("starts on a one-minute axis, then spreads over the whole width up to the capacity", () => {
    // 2 leituras num eixo de 20: só o fim da direita.
    expect(sparkline([10, 10], 190, 10, 100)?.line).toBe("M180 9 L190 9");
    // 40 leituras: a largura toda.
    const forty = sparkline(Array.from({ length: 40 }, () => 50), 390, 10, 100);
    expect(forty?.line.startsWith("M0 5 ")).toBe(true);
    expect(forty?.line.endsWith("L390 5")).toBe(true);
  });
});

describe("clampPanel", () => {
  it("centres the panel on the summary when there is room", () => {
    expect(clampPanel(600, 200, 1400)).toEqual({ left: 380, width: 640 });
  });

  it("never leaves the window, on either side", () => {
    expect(clampPanel(20, 100, 1400).left).toBe(12);
    const right = clampPanel(1300, 100, 1400);
    expect(right.left + right.width).toBe(1400 - 12);
  });

  it("shrinks to the window in a narrow one", () => {
    expect(clampPanel(300, 120, 500)).toEqual({ left: 12, width: 476 });
    expect(clampPanel(0, 0, 10).width).toBe(0);
  });
});

describe("bars and RAM split", () => {
  it("scales the bars against the heaviest client", () => {
    expect(barFraction(5, 10)).toBe(0.5);
    expect(barFraction(null, 10)).toBe(0);
    expect(barFraction(5, 0)).toBe(0);
    expect(barFraction(20, 10)).toBe(1);
  });

  it("splits the RAM into Roblox, the rest and the free part", () => {
    expect(ramSplit(2000, 8000, 16000)).toEqual({ roblox: 0.125, rest: 0.375, free: 0.5 });
    expect(ramSplit(9000, 8000, 16000)).toEqual({ roblox: 0.5, rest: 0, free: 0.5 });
    expect(ramSplit(1, null, 16000)).toBeNull();
    expect(ramSplit(1, 10, 0)).toBeNull();
  });

  it("writes GB with the app's decimal mark", () => {
    expect(formatGb(8192)).toBe("8.0");
    expect(formatGb(8192, "pt-BR")).toBe("8,0");
    expect(formatGb(16384, "en", 0)).toBe("16");
  });
});
