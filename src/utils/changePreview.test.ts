import { describe, expect, it } from "vitest";
import { previewChanges, previewFastFlagJson } from "./changePreview";
import { planApply } from "./easySetupUndo";
import { makeAccount } from "../test-utils/renderWithStore";

// A prévia das mudanças antes de aplicar (dono, 05/12/2026): só o que muda de
// verdade, valor antigo → novo, com a mesma regra do aplicar.
describe("previewChanges", () => {
  const settings = { General: { ClientWindowWidth: "1280", MaxFps: "60" }, Optimization: {} };

  it("lists each setting that changes, old value to new value, and drops the ones already set", () => {
    const rows = previewChanges(settings, [], [
      { section: "General", key: "ClientWindowWidth", value: "800" },
      { section: "General", key: "MaxFps", value: "60" },
      { section: "General", key: "MemoryLimit", value: "900" },
    ]);
    expect(rows).toEqual([
      expect.objectContaining({ scope: "setting", label: "Window width", before: "1280", after: "800" }),
      expect.objectContaining({ scope: "setting", label: "General › MemoryLimit", before: null, after: "900" }),
    ]);
  });

  it("keeps only the first write of a key, like the apply does", () => {
    const rows = previewChanges(settings, [], [
      { section: "General", key: "ClientWindowWidth", value: "800" },
      { section: "General", key: "ClientWindowWidth", value: "640" },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].after).toBe("800");
  });

  it("splits a FastFlags JSON into one row per flag that changes", () => {
    const rows = previewChanges(
      { Optimization: { NormalFastFlagsJson: '{"A":"1","B":"2"}' } },
      [],
      [{ section: "Optimization", key: "NormalFastFlagsJson", value: '{"A":"1","B":"3","C":true}' }]
    );
    expect(rows.map((r) => [r.scope, r.label, r.before, r.after])).toEqual([
      ["fastFlag", "B", "2", "3"],
      ["fastFlag", "C", null, "true"],
    ]);
  });

  it("names the account on account rows and skips accounts that no longer exist", () => {
    const accounts = [makeAccount({ UserID: 1, Username: "alt1", Alias: "Farm", Fields: { CpuCap: "2" } })];
    const rows = previewChanges(null, accounts, [], [
      { userId: 1, key: "CpuCap", value: "1" },
      { userId: 1, key: "Other", value: null },
      { userId: 99, key: "CpuCap", value: "1" },
    ]);
    expect(rows).toEqual([
      expect.objectContaining({ scope: "account", account: "Farm", label: "CpuCap", before: "2", after: "1" }),
    ]);
  });

  it("returns nothing when everything is already set", () => {
    expect(previewChanges(settings, [], [{ section: "General", key: "MaxFps", value: "60" }])).toEqual([]);
  });
});

// Auditoria de 05/12/2026: a prévia e o aplicar tinham regras diferentes para repetidos e
// para vazio × sem valor. A prévia mostra exatamente o que o `planApply` grava.
describe("previewChanges agrees with planApply", () => {
  const accounts = [makeAccount({ UserID: 1, Username: "alt1", Fields: { MemoryLimit: "0" } })];
  const cases: Array<[string, Parameters<typeof previewChanges>[2], Parameters<typeof previewChanges>[3]]> = [
    ["empty string over an unset setting", [{ section: "General", key: "Missing", value: "" }], []],
    ["empty string over an empty setting", [{ section: "General", key: "Empty", value: "" }], []],
    ["repeated setting", [{ section: "General", key: "MaxFps", value: "30" }, { section: "General", key: "MaxFps", value: "60" }], []],
    ["field already at the value, then a different value", [], [{ userId: 1, key: "MemoryLimit", value: "0" }, { userId: 1, key: "MemoryLimit", value: "500" }]],
    ["empty field over an unset field", [], [{ userId: 1, key: "Nope", value: "" }]],
    ["removing an unset field", [], [{ userId: 1, key: "Nope", value: null }]],
  ];
  const settings = { General: { MaxFps: "60", Empty: "" } };
  for (const [name, settingWrites, fieldWrites] of cases) {
    it(name, () => {
      const plan = planApply(settings, accounts, settingWrites, fieldWrites);
      const rows = previewChanges(settings, accounts, settingWrites, fieldWrites);
      expect(rows.length).toBe(plan.changes);
      expect(rows.map((r) => r.after)).toEqual([
        ...plan.undo.settings.map((u) => u.applied),
        ...plan.undo.fields.map((u) => u.applied),
      ]);
      expect(rows.map((r) => r.before)).toEqual([
        ...plan.undo.settings.map((u) => u.previous),
        ...plan.undo.fields.map((u) => u.previous),
      ]);
    });
  }

  it("shows the screen's name for the settings Easy setup writes, not the INI key", () => {
    const rows = previewChanges({ General: {} }, [], [
      { section: "General", key: "OverrideClientWindowSize", value: "true" },
      { section: "Optimization", key: "FollowFocus", value: "true" },
    ]);
    expect(rows.map((r) => r.label)).toEqual(["Choose the window size", "Free memory from the windows you're not using"]);
    expect(rows.map((r) => r.key)).toEqual(["General › OverrideClientWindowSize", "Optimization › FollowFocus"]);
  });
});

describe("previewFastFlagJson", () => {
  it("treats a broken JSON as empty", () => {
    expect(previewFastFlagJson("{not json", '{"A":"1"}').map((r) => [r.label, r.before, r.after])).toEqual([["A", null, "1"]]);
  });

  it("shows a removed flag as becoming empty", () => {
    expect(previewFastFlagJson('{"A":"1"}', "{}").map((r) => [r.label, r.before, r.after])).toEqual([["A", "1", null]]);
  });
});
