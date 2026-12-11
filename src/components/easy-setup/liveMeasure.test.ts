import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MIN_CPU_POINTS_SAVED,
  MIN_RAM_MB_SAVED,
  suggestFromRun,
  type LiveMeasureView,
  type TrialResult,
} from "./liveMeasure";

function view(results: TrialResult[], needsRelaunch: string[] = []): LiveMeasureView {
  return { phase: "done", trial: null, planned: [], phaseEndsInSecs: 0, clients: [], results, needsRelaunch };
}

function result(partial: Partial<TrialResult> & { trial: string }): TrialResult {
  return { cpuBefore: 10, cpuAfter: 10, ramBefore: 2000, ramAfter: 2000, clients: 2, ramPeakMb: 1000, ...partial };
}

describe("Measure live — suggestions from the measured numbers", () => {
  it("a trial that saved almost nothing is not suggested", () => {
    const tiny = result({ trial: "priority", cpuBefore: 10, cpuAfter: 7, ramBefore: 2000, ramAfter: 1920 });
    // 1.5 point and 40 MB per client: below both thresholds.
    expect(MIN_CPU_POINTS_SAVED).toBe(2);
    expect(MIN_RAM_MB_SAVED).toBe(50);
    expect(suggestFromRun(view([tiny]))).toEqual([]);
  });

  it("a real saving becomes a suggestion with the measured numbers, per client", () => {
    const cap = result({ trial: "cpuCap", cpuBefore: 16, cpuAfter: 7, clients: 2 });
    const [s] = suggestFromRun(view([cap]));
    expect(s.id).toBe("cpuCap");
    expect(s.saves).toEqual({ cpuPoints: 4.5, ramMb: 0 });
    expect(s.needsRelaunch).toBe(false);
    expect(s.settingsPatch).toEqual({ "Optimization.CpuCapCores": "0.5" });
  });

  it("uses the same keys as the CPU control and the memory limit", () => {
    const all = suggestFromRun(
      view([
        result({ trial: "priority", cpuAfter: 4 }),
        result({ trial: "efficiency", cpuAfter: 4 }),
        result({ trial: "affinity", cpuAfter: 4 }),
        result({ trial: "trim", ramBefore: 1800, ramAfter: 1100, ramPeakMb: 1000 }),
      ])
    );
    expect(Object.fromEntries(all.map((s) => [s.id, s.settingsPatch]))).toEqual({
      priority: { "Optimization.CpuPriority": "low" },
      efficiency: { "Optimization.CpuEcoMode": "on" },
      affinity: { "Optimization.CpuCores": "efficiency" },
      // Limite logo acima do que o cliente usa: quem trabalha é o corte agendado.
      trim: { "Optimization.MemoryLimit": "1536", "Optimization.MemoryTrimEveryMinutes": "30" },
    });
    expect(all.find((s) => s.id === "trim")!.saves).toEqual({ cpuPoints: 0, ramMb: 350 });
  });

  it("what only works after reopening becomes a suggestion without numbers", () => {
    const out = suggestFromRun(view([], ["fastFlags", "fpsCap", "graphics"]));
    expect(out.map((s) => s.id)).toEqual(["fastFlags", "fpsCap", "graphics"]);
    for (const s of out) {
      expect(s.needsRelaunch).toBe(true);
      expect(s.saves).toBeNull();
    }
    expect(out.find((s) => s.id === "fpsCap")!.settingsPatch).toEqual({
      "General.UnlockFPS": "true",
      "General.MaxFPSValue": "60",
    });
    // FastFlags e gráficos têm tela própria: nada para gravar daqui.
    expect(out.find((s) => s.id === "fastFlags")!.settingsPatch).toEqual({});
    expect(out.find((s) => s.id === "graphics")!.settingsPatch).toEqual({});
  });

  it("an unknown trial or relaunch code is ignored", () => {
    expect(suggestFromRun(view([result({ trial: "weird", cpuAfter: 0 })], ["nope"]))).toEqual([]);
  });

  it("never imports the private usage report or the PRO easy setup", () => {
    const source = readFileSync(path.join(__dirname, "liveMeasure.ts"), "utf8");
    const imports = source
      .split("\n")
      .filter((l) => /^\s*import\b/.test(l))
      .join("\n");
    expect(imports).not.toMatch(/usageReport|easySetupMax|EasySetupProApply|UsageReportTab/);
  });
});
