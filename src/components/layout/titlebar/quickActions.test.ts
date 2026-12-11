import { describe, expect, it, vi } from "vitest";

vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: true }));

import { afkCoverage, arrangeArgs, quickAfkConfig } from "./quickActions";
import { parseGap } from "../../window-management/arrange";

describe("quickAfkConfig", () => {
  it("starts with the saved interval, key and point", () => {
    expect(quickAfkConfig({ IntervalMinutes: "2", IntervalSeconds: "30", Key: "Space", Mode: "key" }, [1, 2], false)).toEqual({
      kind: "start",
      config: { userIds: [1, 2], intervalSeconds: 150, key: "Space", mode: "key", clickX: 50, clickY: 50 },
    });
  });

  it("falls back to ten minutes without a saved interval", () => {
    const r = quickAfkConfig({ Key: "Space", Mode: "key" }, [1], false);
    expect(r.kind === "start" && r.config.intervalSeconds).toBe(600);
  });

  it("says so when no account is open", () => {
    expect(quickAfkConfig({ Key: "Space" }, [], false)).toEqual({ kind: "noAccounts" });
  });

  it("sends a saved recording mode to the AFK page without PRO, and starts it with PRO", () => {
    expect(quickAfkConfig({ Mode: "recording", Key: "Space" }, [1], false)).toEqual({ kind: "openAfkPage" });
    expect(quickAfkConfig({ Mode: "recording", Key: "Space" }, [1], true).kind).toBe("start");
  });

  it("never sends an empty key; the click mode needs none", () => {
    expect(quickAfkConfig({ Mode: "key" }, [1], false)).toEqual({ kind: "openAfkPage" });
    expect(quickAfkConfig({ Mode: "click" }, [1], false).kind).toBe("start");
  });
});

describe("arrangeArgs", () => {
  it("uses the saved monitors and gap", () => {
    expect(arrangeArgs([1, 2, 3], { GridMonitors: "2", GridGap: "6" })).toEqual({ monitorIndices: [2], gap: parseGap("6") });
  });

  it("uses every monitor when none is saved", () => {
    expect(arrangeArgs([1, 2], undefined)).toEqual({ monitorIndices: [1, 2], gap: parseGap(undefined) });
  });
});

describe("afkCoverage", () => {
  const on = (ids: number[]) => ({ active: true, accounts: ids.map((userId) => ({ userId })) });

  it("is partial when Anti-AFK is on but misses an account in game, and names who is missing", () => {
    expect(afkCoverage(on([1]), new Set([1, 2, 3]))).toEqual({
      active: true,
      covered: 1,
      total: 3,
      uncovered: [2, 3],
      partial: true,
    });
  });

  it("is partial at 0 of N too: on, but covering none of the accounts in game", () => {
    const c = afkCoverage(on([9]), [1, 2]);
    expect(c).toMatchObject({ covered: 0, total: 2, uncovered: [1, 2], partial: true });
  });

  it("is not partial when every account in game is covered (extra AFK accounts do not count)", () => {
    expect(afkCoverage(on([1, 2, 3, 4]), [1, 2, 3])).toMatchObject({ covered: 3, total: 3, uncovered: [], partial: false });
  });

  it("is not partial with nobody in game", () => {
    expect(afkCoverage(on([1]), [])).toMatchObject({ covered: 0, total: 0, partial: false });
  });

  it("is never partial while Anti-AFK is off", () => {
    expect(afkCoverage({ active: false, accounts: [] }, [1, 2])).toMatchObject({ active: false, uncovered: [], partial: false });
    expect(afkCoverage(null, [1, 2])).toMatchObject({ active: false, partial: false });
  });

  it("says nothing when the snapshot has no account list", () => {
    expect(afkCoverage({ active: true }, [1, 2])).toMatchObject({ covered: 2, total: 2, uncovered: [], partial: false });
  });
});
