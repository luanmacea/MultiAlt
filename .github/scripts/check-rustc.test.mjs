import { describe, expect, it } from "vitest";
import { channelOf, rustcMatches } from "./check-rustc.mjs";

describe("check-rustc", () => {
  it("reads the pinned channel from rust-toolchain.toml", () => {
    expect(channelOf('[toolchain]\nchannel = "1.100.1"\nprofile = "minimal"\n')).toBe("1.100.1");
    expect(() => channelOf('[toolchain]\nchannel = "stable"\n')).toThrow(/X\.Y\.Z/);
    expect(() => channelOf("[toolchain]\n")).toThrow();
  });

  it("accepts only the exact rustc version", () => {
    expect(rustcMatches("rustc 1.100.1 (20ddd0171 2026-11-25)", "1.100.1")).toBe(true);
    expect(rustcMatches("rustc 1.96.0 (ac68faa20 2026-05-25)", "1.100.1")).toBe(false);
    expect(rustcMatches("rustc 1.100.10 (abc 2026-01-01)", "1.100.1")).toBe(false);
  });
});
