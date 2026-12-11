import { describe, expect, it } from "vitest";
import {
  lockedGroupIn,
  mainAccountAmong,
  parseLockedGroups,
  parsePinnedAccounts,
  parseStreamerBefore,
  pinnedFirst,
  serializeLockedGroups,
  serializePinnedAccounts,
  streamerModeStep,
} from "./accountListPrefs";

const acc = (UserID: number, Group = "Default", main = false) => ({
  UserID,
  Group,
  Fields: (main ? { MainAccount: "1" } : {}) as Record<string, string>,
});

describe("pinned accounts", () => {
  it("parses only positive ids and survives junk", () => {
    expect([...parsePinnedAccounts("[3, 1, -2, \"x\", 3]")]).toEqual([3, 1]);
    expect(parsePinnedAccounts("not json").size).toBe(0);
    expect(parsePinnedAccounts(undefined).size).toBe(0);
    expect(serializePinnedAccounts([5, 5, 2])).toBe("[5,2]");
  });

  it("puts pinned first and keeps each half in order", () => {
    const list = [acc(1), acc(2), acc(3), acc(4)];
    expect(pinnedFirst(list, new Set([4, 2])).map((a) => a.UserID)).toEqual([2, 4, 1, 3]);
    expect(pinnedFirst(list, new Set())).toBe(list);
  });
});

describe("locked groups", () => {
  const list = [acc(1, "Farm"), acc(2, "Default"), acc(3, "Main")];
  it("parses group names", () => {
    expect([...parseLockedGroups('["Farm","",1,"Farm"]')]).toEqual(["Farm"]);
    expect(serializeLockedGroups(["A", "A", "B"])).toBe('["A","B"]');
  });

  it("names the locked group an action touches, from the accounts or the target", () => {
    const locked = new Set(["Farm"]);
    expect(lockedGroupIn(list, [1], locked)).toBe("Farm");
    expect(lockedGroupIn(list, [2, 3], locked)).toBeNull();
    expect(lockedGroupIn(list, [2], locked, "Farm")).toBe("Farm");
    expect(lockedGroupIn(list, [2], new Set(["Default"]))).toBe("Default");
    expect(lockedGroupIn(list, [2], new Set(["__all__"]), "__all__")).toBeNull();
  });
});

describe("main account", () => {
  it("finds the main account only when it is among the ids", () => {
    const list = [acc(1), acc(2, "Default", true)];
    expect(mainAccountAmong(list, [1])).toBeNull();
    expect(mainAccountAmong(list, [1, 2])?.UserID).toBe(2);
  });
});

describe("streamer mode", () => {
  it("turning on hides both and remembers what was there", () => {
    const step = streamerModeStep(true, { names: false, capture: false }, null, true);
    expect(step).toEqual({ names: true, capture: true, before: { names: false, capture: false } });
  });

  it("turning off gives back exactly what was on before", () => {
    const step = streamerModeStep(false, { names: true, capture: true }, { names: true, capture: false }, true);
    expect(step).toEqual({ names: true, capture: false, before: null });
  });

  it("never touches the recording part where it is locked (free build, no licence)", () => {
    expect(streamerModeStep(true, { names: false, capture: false }, null, false).capture).toBe(false);
    expect(streamerModeStep(false, { names: true, capture: true }, { names: false, capture: false }, false).capture).toBe(true);
  });

  it("reads a damaged saved state as nothing saved", () => {
    expect(parseStreamerBefore("{")).toBeNull();
    expect(parseStreamerBefore('{"names":true}')).toEqual({ names: true, capture: false });
  });
});
