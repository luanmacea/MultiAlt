import { describe, expect, it } from "vitest";
import { activeOptimizations, fpsCapFromFastFlags } from "./activeOptimizations";

const base = { adopted: false, fpsCap: null, fastFlagsOn: false, mutedInBackground: false };

describe("activeOptimizations", () => {
  it("lists nothing for a client opened from the website", () => {
    expect(
      activeOptimizations({ ...base, adopted: true, memory: { memoryMb: 900, limitMb: 1500, over: false, trimmedAtMs: null }, fpsCap: 60, fastFlagsOn: true }),
    ).toEqual([]);
  });

  it("shows the memory limit with its value", () => {
    expect(activeOptimizations({ ...base, memory: { memoryMb: 900, limitMb: 1500, over: false, trimmedAtMs: null } })).toContainEqual({
      id: "memoryLimit",
      value: "1500",
    });
  });

  it("shows CPU control, efficiency mode and cores once applied", () => {
    const tags = activeOptimizations({ ...base, cpu: { applied: true, pending: false, failed: false, eco: true, cores: "efficiency" } });
    expect(tags).toContainEqual({ id: "cpuControl" });
    expect(tags).toContainEqual({ id: "cpuEco" });
    expect(tags).toContainEqual({ id: "cpuCores", value: "efficiency" });
  });

  it("a pending CPU control is only pending", () => {
    const tags = activeOptimizations({ ...base, cpu: { applied: false, pending: true, failed: false } });
    expect(tags).toEqual([{ id: "cpuPending" }]);
  });

  it("a lifted CPU control says it only limits in the background", () => {
    const tags = activeOptimizations({ ...base, cpu: { applied: true, pending: false, failed: false, lifted: true } });
    expect(tags).toContainEqual({ id: "cpuBackgroundOnly" });
  });

  it("shows the FPS cap and the fast flags", () => {
    const tags = activeOptimizations({ ...base, fpsCap: 60, fastFlagsOn: true });
    expect(tags).toContainEqual({ id: "fpsCap", value: "60" });
    expect(tags).toContainEqual({ id: "fastFlags" });
  });

  it("shows muting in the background", () => {
    expect(activeOptimizations({ ...base, mutedInBackground: true })).toEqual([{ id: "muteBackground" }]);
  });
});

describe("fpsCapFromFastFlags", () => {
  it("reads the target FPS only when fast flags are on", () => {
    const json = '{"DFIntTaskSchedulerTargetFps": 30}';
    expect(fpsCapFromFastFlags({ NormalEnableFastFlags: "true", NormalFastFlagsJson: json })).toBe(30);
    expect(fpsCapFromFastFlags({ NormalEnableFastFlags: "false", NormalFastFlagsJson: json })).toBeNull();
    expect(fpsCapFromFastFlags({ NormalEnableFastFlags: "true", NormalFastFlagsJson: "not json" })).toBeNull();
    expect(fpsCapFromFastFlags({ NormalEnableFastFlags: "true", NormalFastFlagsJson: '{"DFIntTaskSchedulerTargetFps":"144"}' })).toBe(144);
    expect(fpsCapFromFastFlags(undefined)).toBeNull();
  });
});
