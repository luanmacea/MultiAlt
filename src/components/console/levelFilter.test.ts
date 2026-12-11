import { describe, expect, it } from "vitest";
import { DEFAULT_BUCKETS, bucketOf, countByBucket, filterByBucket, type LevelBucket } from "./levelFilter";
import type { LaunchLogLevel } from "../../store";

const lines: { id: number; level: LaunchLogLevel }[] = [
  { id: 1, level: "info" },
  { id: 2, level: "success" },
  { id: 3, level: "warn" },
  { id: 4, level: "error" },
  { id: 5, level: "debug" },
];

describe("Console page — level filter", () => {
  it("success counts as info", () => {
    expect(bucketOf("success")).toBe("info");
    expect(bucketOf("info")).toBe("info");
    expect(bucketOf("debug")).toBe("debug");
  });

  it("only errors when only the error bucket is on", () => {
    expect(filterByBucket(lines, new Set<LevelBucket>(["error"])).map((l) => l.id)).toEqual([4]);
  });

  it("debug is off by default and the rest is on", () => {
    expect(DEFAULT_BUCKETS.has("debug")).toBe(false);
    expect([...DEFAULT_BUCKETS].sort()).toEqual(["error", "info", "warn"]);
    expect(filterByBucket(lines, DEFAULT_BUCKETS).map((l) => l.id)).toEqual([1, 2, 3, 4]);
  });

  it("counts success under info", () => {
    expect(countByBucket(lines)).toEqual({ error: 1, warn: 1, info: 2, debug: 1 });
  });
});
