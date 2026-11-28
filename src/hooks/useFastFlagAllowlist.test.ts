import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { parseAllowlistSnapshot, resetFastFlagAllowlistCache, useFastFlagAllowlist } from "./useFastFlagAllowlist";
import { WINDOWS_FASTFLAG_ALLOWLIST, unlistedFastFlags } from "../utils/fastFlagPresets";

describe("useFastFlagAllowlist", () => {
  beforeEach(() => {
    invoke.mockReset();
    resetFastFlagAllowlistCache();
  });

  it("accepts only a well-formed snapshot from the backend", () => {
    expect(parseAllowlistSnapshot({ flags: ["FFlagA"], source: "roblox", fetchedAt: 1 })).toEqual(["FFlagA"]);
    expect(parseAllowlistSnapshot([])).toBeNull();
    expect(parseAllowlistSnapshot({ flags: [], source: "roblox" })).toBeNull();
    expect(parseAllowlistSnapshot({ flags: ["FFlagA", 3] })).toBeNull();
    expect(parseAllowlistSnapshot(null)).toBeNull();
  });

  it("uses the list Roblox sent, so a flag it dropped is reported as left out", async () => {
    invoke.mockResolvedValue({ flags: ["DFIntBrandNew"], source: "roblox", fetchedAt: 1 });
    const { result } = renderHook(() => useFastFlagAllowlist());
    await waitFor(() => expect(result.current).toEqual(["DFIntBrandNew"]));
    expect(invoke).toHaveBeenCalledWith("get_fastflag_allowlist");
    expect(unlistedFastFlags('{"DFIntBrandNew":"1","FFlagDebugSkyGray":"True"}', result.current)).toEqual([
      "FFlagDebugSkyGray",
    ]);
  });

  it("falls back to the built-in list when the backend has nothing usable", async () => {
    invoke.mockRejectedValue(new Error("no backend"));
    const { result } = renderHook(() => useFastFlagAllowlist());
    expect(result.current).toEqual(WINDOWS_FASTFLAG_ALLOWLIST);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(result.current).toEqual(WINDOWS_FASTFLAG_ALLOWLIST);
  });
});
