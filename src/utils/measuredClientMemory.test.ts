import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ClientMemory } from "../types";
import {
  MEASURED_CLIENT_MEMORY_KEY,
  averageClientMemory,
  readMeasuredClientMb,
  rememberClientMemory,
  resetMeasuredClientMemoryThrottle,
} from "./measuredClientMemory";

function reading(memoryMb: number | null, trimmedAtMs: number | null = null): ClientMemory {
  return { memoryMb, limitMb: null, over: false, trimmedAtMs };
}

beforeEach(() => {
  localStorage.clear();
  resetMeasuredClientMemoryThrottle();
});
afterEach(() => localStorage.clear());

describe("averageClientMemory", () => {
  it("averages the windows, leaving out trimmed, loading and unread ones", () => {
    const memory = new Map([
      [1, reading(1000)],
      [2, reading(1200)],
      [3, reading(400, 123)],
      [4, reading(150)],
      [5, reading(null)],
    ]);
    expect(averageClientMemory(memory)).toEqual({ avgMb: 1100, count: 2 });
    expect(averageClientMemory(new Map())).toBeNull();
  });
});

describe("the measured average", () => {
  it("needs a few readings before it counts", () => {
    rememberClientMemory(new Map([[1, reading(900)]]), 1_000_000);
    expect(readMeasuredClientMb()).toBeNull();
    rememberClientMemory(new Map([[1, reading(900)], [2, reading(900)]]), 1_100_000);
    expect(readMeasuredClientMb()).toBe(900);
  });

  it("writes at most once a minute and moves slowly toward new readings", () => {
    rememberClientMemory(new Map([[1, reading(1000)], [2, reading(1000)], [3, reading(1000)]]), 1_000_000);
    rememberClientMemory(new Map([[1, reading(3000)]]), 1_010_000);
    expect(readMeasuredClientMb()).toBe(1000);
    rememberClientMemory(new Map([[1, reading(2000)]]), 1_070_000);
    expect(readMeasuredClientMb()).toBe(1250);
  });

  it("ignores something broken in storage", () => {
    localStorage.setItem(MEASURED_CLIENT_MEMORY_KEY, "nope");
    expect(readMeasuredClientMb()).toBeNull();
  });
});
