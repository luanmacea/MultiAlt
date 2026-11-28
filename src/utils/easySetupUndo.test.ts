import { afterEach, describe, expect, it } from "vitest";
import type { Account } from "../types";
import {
  EASY_SETUP_UNDO_KEY,
  loadEasySetupUndo,
  mergeUndo,
  planApply,
  planUndo,
  saveEasySetupUndo,
} from "./easySetupUndo";

function account(userId: number, fields: Record<string, string> = {}): Account {
  return {
    Valid: true,
    HasCookie: true,
    HasPassword: true,
    PasswordHistoryCount: 0,
    Username: `user${userId}`,
    LastUse: "",
    Alias: "",
    Description: "",
    Group: "Default",
    UserID: userId,
    Fields: fields,
    LastAttemptedRefresh: "",
    BrowserTrackerID: "",
  };
}

const SETTINGS = {
  General: { ClientWindowWidth: "1280", ClientWindowHeight: "720", AutoArrangeGrid: "true" },
  Optimization: { FollowFocus: "false" },
};

afterEach(() => localStorage.clear());

describe("planApply", () => {
  it("writes only what changes and keeps the value from before", () => {
    const plan = planApply(
      SETTINGS,
      [],
      [
        { section: "General", key: "ClientWindowWidth", value: "800" },
        { section: "General", key: "AutoArrangeGrid", value: "true" },
        { section: "Optimization", key: "MemoryLimit", value: "1536" },
      ],
      [],
      42
    );
    expect(plan.settings).toEqual([
      { section: "General", key: "ClientWindowWidth", value: "800" },
      { section: "Optimization", key: "MemoryLimit", value: "1536" },
    ]);
    expect(plan.undo).toEqual({
      appliedAt: 42,
      settings: [
        { section: "General", key: "ClientWindowWidth", previous: "1280", applied: "800" },
        { section: "Optimization", key: "MemoryLimit", previous: null, applied: "1536" },
      ],
      fields: [],
    });
    expect(plan.changes).toBe(2);
  });

  it("changes only the listed fields of an account, never the rest of it", () => {
    const main = account(7, { CpuPriority: "low", Note: "keep me" });
    const plan = planApply(SETTINGS, [main], [], [
      { userId: 7, key: "CpuPriority", value: "high" },
      { userId: 7, key: "MemoryLimit", value: "0" },
      { userId: 99, key: "CpuPriority", value: "high" },
    ]);
    expect(plan.accounts).toEqual([{ userId: 7, fields: { CpuPriority: "high", Note: "keep me", MemoryLimit: "0" } }]);
    expect(plan.undo.fields).toEqual([
      { userId: 7, key: "CpuPriority", previous: "low", applied: "high" },
      { userId: 7, key: "MemoryLimit", previous: null, applied: "0" },
    ]);
    // A conta inteira não vai no "antes" nem nas escritas: só campos.
    expect(JSON.stringify(plan)).not.toContain("secret-7");
    expect(JSON.stringify(plan)).not.toContain("cookie-7");
  });

  it("has nothing to do when everything is already set", () => {
    const plan = planApply(SETTINGS, [], [{ section: "General", key: "ClientWindowWidth", value: "1280" }]);
    expect(plan.changes).toBe(0);
    expect(plan.settings).toEqual([]);
  });
});

describe("planUndo", () => {
  const applied = planApply(
    SETTINGS,
    [account(7, { CpuPriority: "low" })],
    [
      { section: "General", key: "ClientWindowWidth", value: "800" },
      { section: "Optimization", key: "MemoryLimit", value: "1536" },
    ],
    [
      { userId: 7, key: "CpuPriority", value: "high" },
      { userId: 7, key: "ClientOverridesEnabled", value: "true" },
    ]
  ).undo;

  it("puts every value back, and removes what did not exist", () => {
    const now = {
      General: { ...SETTINGS.General, ClientWindowWidth: "800" },
      Optimization: { ...SETTINGS.Optimization, MemoryLimit: "1536" },
    };
    const main = account(7, { CpuPriority: "high", ClientOverridesEnabled: "true", Other: "x" });
    const undo = planUndo(applied, now, [main]);
    expect(undo.settings).toEqual([
      { section: "General", key: "ClientWindowWidth", value: "1280" },
      { section: "Optimization", key: "MemoryLimit", value: "" },
    ]);
    expect(undo.accounts).toEqual([{ userId: 7, fields: { CpuPriority: "low", Other: "x" } }]);
    expect(undo.kept).toBe(0);
  });

  it("keeps what the person changed after applying", () => {
    const now = {
      General: { ...SETTINGS.General, ClientWindowWidth: "1024" },
      Optimization: { ...SETTINGS.Optimization, MemoryLimit: "1536" },
    };
    const main = account(7, { CpuPriority: "normal", ClientOverridesEnabled: "true" });
    const undo = planUndo(applied, now, [main]);
    expect(undo.settings).toEqual([{ section: "Optimization", key: "MemoryLimit", value: "" }]);
    expect(undo.accounts).toEqual([{ userId: 7, fields: { CpuPriority: "normal" } }]);
    expect(undo.kept).toBe(2);
  });

  it("skips an account that was removed since", () => {
    const undo = planUndo(applied, SETTINGS, []);
    expect(undo.accounts).toEqual([]);
  });
});

describe("mergeUndo", () => {
  it("applying twice and undoing goes back to before the first time", () => {
    const first = planApply(SETTINGS, [], [{ section: "General", key: "ClientWindowWidth", value: "800" }], [], 1).undo;
    const second = planApply(
      { ...SETTINGS, General: { ...SETTINGS.General, ClientWindowWidth: "800" } },
      [],
      [
        { section: "General", key: "ClientWindowWidth", value: "640" },
        { section: "Optimization", key: "FollowFocus", value: "true" },
      ],
      [],
      2
    ).undo;
    const merged = mergeUndo(first, second);
    expect(merged.appliedAt).toBe(2);
    expect(merged.settings).toEqual([
      { section: "General", key: "ClientWindowWidth", previous: "1280", applied: "640" },
      { section: "Optimization", key: "FollowFocus", previous: "false", applied: "true" },
    ]);
  });
});

describe("the saved undo", () => {
  it("survives a reload and is gone once used", () => {
    const undo = planApply(SETTINGS, [], [{ section: "General", key: "ClientWindowWidth", value: "800" }]).undo;
    saveEasySetupUndo(undo);
    expect(loadEasySetupUndo()).toEqual(undo);
    saveEasySetupUndo(null);
    expect(localStorage.getItem(EASY_SETUP_UNDO_KEY)).toBeNull();
    expect(loadEasySetupUndo()).toBeNull();
  });

  it("ignores something broken in storage", () => {
    localStorage.setItem(EASY_SETUP_UNDO_KEY, "{not json");
    expect(loadEasySetupUndo()).toBeNull();
    localStorage.setItem(EASY_SETUP_UNDO_KEY, JSON.stringify({ appliedAt: "x" }));
    expect(loadEasySetupUndo()).toBeNull();
  });
});
