import { describe, expect, it } from "vitest";
import {
  CPU_BACKGROUND_ONLY_FIELD,
  CPU_BACKGROUND_ONLY_SETTING,
  CPU_CORES_FIELD,
  CPU_CORES_SETTING,
  CPU_ECO_FIELD,
  CPU_ECO_SETTING,
  cpuOptionsChoice,
  fieldsWithCpuOption,
  parseCoreChoice,
  parseCpuToggle,
  CPU_CAP_FIELD,
  CPU_CAP_SETTING,
  CPU_PRIORITY_FIELD,
  capShareOfMachine,
  coresOfMachinePercent,
  cpuControlChoice,
  fieldsWithCpuControl,
  formatCores,
  parseCpuCapCores,
  parseCpuPriority,
} from "./cpuControl";

describe("cpu control (mirror of cpu_control.rs)", () => {
  it("uses the same field names as the backend", () => {
    expect(CPU_PRIORITY_FIELD).toBe("CpuPriority");
    expect(CPU_CAP_FIELD).toBe("CpuCapCores");
    expect(CPU_CAP_SETTING).toEqual({ section: "Optimization", key: "CpuCapCores" });
  });

  it("reads the priority like parse_cpu_priority", () => {
    expect(parseCpuPriority("HIGH")).toBe("high");
    expect(parseCpuPriority(" low ")).toBe("low");
    expect(parseCpuPriority("")).toBeNull();
    expect(parseCpuPriority("turbo")).toBeNull();
    expect(parseCpuPriority(undefined)).toBeNull();
  });

  it("reads the cap in cores like parse_cpu_cap_cores", () => {
    expect(parseCpuCapCores("0,5")).toBe(0.5);
    expect(parseCpuCapCores("1")).toBe(1);
    expect(parseCpuCapCores("0.01")).toBe(0.25);
    for (const raw of ["", "0", "off", "-1", "abc", undefined]) expect(parseCpuCapCores(raw)).toBeNull();
  });

  it("the account's priority wins over the default, the cap is kept apart, nothing written is Normal", () => {
    expect(cpuControlChoice(undefined, undefined)).toEqual({
      ownPriority: null,
      defaultPriority: "normal",
      priority: "normal",
      capCores: null,
      defaultCapCores: null,
      effectiveCapCores: null,
    });
    expect(cpuControlChoice({ CpuPriority: "high" }, "low").priority).toBe("high");
    expect(cpuControlChoice({}, "low").priority).toBe("low");
    expect(cpuControlChoice({ CpuCapCores: "0.5", CpuPriority: "low" }, "").capCores).toBe(0.5);
  });

  it("the default cap covers accounts that chose nothing; their own priority or cap wins", () => {
    // Nada escolhido na conta: vale o teto padrão.
    expect(cpuControlChoice({}, "high", "1")).toMatchObject({ capCores: null, defaultCapCores: 1, effectiveCapCores: 1 });
    // Prioridade da conta (até Normal) tira a conta do teto padrão — a principal fica de fora.
    expect(cpuControlChoice({ CpuPriority: "normal" }, "", "1")).toMatchObject({ defaultCapCores: 1, effectiveCapCores: null });
    // Teto da conta vence o padrão.
    expect(cpuControlChoice({ CpuCapCores: "2" }, "", "0.5")).toMatchObject({ capCores: 2, effectiveCapCores: 2 });
    // Padrão ilegível ou desligado = sem teto.
    for (const raw of ["", "0", "off", "x", undefined]) {
      expect(cpuControlChoice({}, "", raw).effectiveCapCores).toBeNull();
    }
  });

  it("picking a priority drops the cap; picking a cap keeps the saved priority; other fields untouched", () => {
    const fields = { CpuPriority: "low", CpuCapCores: "1", MemoryLimit: "2048" };
    expect(fieldsWithCpuControl(fields, { kind: "priority", priority: "high" })).toEqual({
      CpuPriority: "high",
      MemoryLimit: "2048",
    });
    expect(fieldsWithCpuControl(fields, { kind: "default" })).toEqual({ MemoryLimit: "2048" });
    expect(fieldsWithCpuControl({ CpuPriority: "low" }, { kind: "cap", cores: 0.5 })).toEqual({
      CpuPriority: "low",
      CpuCapCores: "0.5",
    });
    expect(fields).toEqual({ CpuPriority: "low", CpuCapCores: "1", MemoryLimit: "2048" });
  });

  it("formats cores as fractions and with the language's decimal comma", () => {
    expect(formatCores(0.25)).toBe("¼");
    expect(formatCores(0.5)).toBe("½");
    expect(formatCores(2)).toBe("2");
    expect(formatCores(1.5, "pt-BR")).toBe("1,5");
    expect(formatCores(1.5, "en")).toBe("1.5");
  });

  it("a percent of the whole PC is a number of cores here", () => {
    expect(coresOfMachinePercent(25, 28)).toBe(7);
    expect(coresOfMachinePercent(100, 8)).toBe(8);
    expect(coresOfMachinePercent(5, 28)).toBeCloseTo(1.4, 5);
    expect(coresOfMachinePercent(25, 0)).toBe(0.25);
  });

  /** O `CpuRate` é fração da máquina inteira: ½ núcleo é ~1,8% de 28 threads e 12,5% de 4. */
  it("a core is a share of every logical thread of the PC", () => {
    expect(capShareOfMachine(0.5, 28)).toBeCloseTo(1.79, 2);
    expect(capShareOfMachine(0.5, 4)).toBe(12.5);
    expect(capShareOfMachine(8, 4)).toBe(100);
    expect(capShareOfMachine(1, 0)).toBe(100);
  });
});

describe("efficiency mode, cores and background only (mirror of cpu_control.rs)", () => {
  it("uses the same field and setting names as the backend", () => {
    expect(CPU_ECO_FIELD).toBe("CpuEcoMode");
    expect(CPU_CORES_FIELD).toBe("CpuCores");
    expect(CPU_BACKGROUND_ONLY_FIELD).toBe("CpuBackgroundOnly");
    expect(CPU_ECO_SETTING).toEqual({ section: "Optimization", key: "CpuEcoMode" });
    expect(CPU_CORES_SETTING).toEqual({ section: "Optimization", key: "CpuCores" });
    expect(CPU_BACKGROUND_ONLY_SETTING).toEqual({ section: "Optimization", key: "CpuBackgroundOnly" });
  });

  it("reads toggles and core choices like parse_cpu_toggle and parse_core_choice", () => {
    for (const raw of ["on", "ON", "true", "1", "yes"]) expect(parseCpuToggle(raw)).toBe(true);
    for (const raw of ["off", "false", "0", "no"]) expect(parseCpuToggle(raw)).toBe(false);
    for (const raw of ["", " ", "maybe", undefined]) expect(parseCpuToggle(raw)).toBeNull();
    expect(parseCoreChoice("Efficiency")).toBe("efficiency");
    expect(parseCoreChoice("performance")).toBe("performance");
    expect(parseCoreChoice("all")).toBe("all");
    expect(parseCoreChoice("p-cores")).toBeNull();
  });

  it("everything is off unless turned on; the account wins over the default; empty inherits", () => {
    expect(cpuOptionsChoice(undefined, undefined)).toMatchObject({ eco: false, cores: "all", backgroundOnly: false });
    const defaults = { CpuEcoMode: "on", CpuCores: "efficiency", CpuBackgroundOnly: "on" };
    expect(cpuOptionsChoice({}, defaults)).toMatchObject({ eco: true, cores: "efficiency", backgroundOnly: true });
    const own = { CpuEcoMode: "off", CpuCores: "all", CpuBackgroundOnly: "" };
    expect(cpuOptionsChoice(own, defaults)).toMatchObject({
      eco: false,
      cores: "all",
      backgroundOnly: true,
      ownEco: false,
      ownCores: "all",
      ownBackgroundOnly: null,
    });
  });

  it("writes one choice and leaves every other field alone; default removes the field", () => {
    const fields = { CpuPriority: "low", Other: "x" };
    expect(fieldsWithCpuOption(fields, CPU_ECO_FIELD, "on")).toEqual({ CpuPriority: "low", Other: "x", CpuEcoMode: "on" });
    expect(fieldsWithCpuOption({ ...fields, CpuCores: "efficiency" }, CPU_CORES_FIELD, null)).toEqual(fields);
    expect(fields).toEqual({ CpuPriority: "low", Other: "x" });
  });
});
