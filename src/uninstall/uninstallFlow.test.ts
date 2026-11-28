import { describe, expect, it } from "vitest";
import { CHOICES, DEFAULT_CHOICE, canRun, formatBytes, needsConfirmation, problems, runArgs, type UninstallReport } from "./uninstallFlow";

describe("uninstall flow rules", () => {
  it("opens on Keep my data, never on a choice that deletes", () => {
    expect(DEFAULT_CHOICE).toBe("keepData");
    expect(needsConfirmation(DEFAULT_CHOICE)).toBe(false);
    expect(CHOICES).toEqual(["keepData", "accounts", "everything"]);
  });

  it("asks for the second confirmation only when something is deleted", () => {
    expect(needsConfirmation("accounts")).toBe(true);
    expect(needsConfirmation("everything")).toBe(true);
  });

  it("never runs while another MultiAlt is open, and deleting needs the tick", () => {
    expect(canRun("keepData", false, false)).toBe(true);
    expect(canRun("accounts", false, false)).toBe(false);
    expect(canRun("accounts", true, false)).toBe(true);
    for (const choice of CHOICES) expect(canRun(choice, true, true)).toBe(false);
  });

  it("sends confirmed only for a choice that deletes and was ticked", () => {
    expect(runArgs("keepData", true)).toEqual({ choice: "keepData", confirmed: false });
    expect(runArgs("everything", false)).toEqual({ choice: "everything", confirmed: false });
    expect(runArgs("everything", true)).toEqual({ choice: "everything", confirmed: true });
  });

  it("formats sizes like the Explorer", () => {
    expect(formatBytes(0)).toBe("0 KB");
    expect(formatBytes(10)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(300 * 1024 * 1024)).toBe("300 MB");
    expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.5 GB");
  });

  it("lists only what failed or was refused", () => {
    const report: UninstallReport = {
      choice: "everything",
      deleted: 1,
      failed: 1,
      refused: 1,
      keptSettingsRestore: false,
      canRemoveProgram: true,
      targets: [
        { item: "dataFolder", path: "a", outcome: "deleted", reason: null },
        { item: "appCache", path: "b", outcome: "failed", reason: "in use" },
        { item: "dataFile", path: "c", outcome: "refused", reason: "outside" },
        { item: "autostart", path: "d", outcome: "missing", reason: null },
      ],
    };
    expect(problems(report).map((p) => p.path)).toEqual(["b", "c"]);
  });
});
