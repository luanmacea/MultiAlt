import { describe, expect, it } from "vitest";
import {
  afkRunStats,
  applyAfkStatus,
  applyTallyEvent,
  EMPTY_AFK_RUNS,
  newTally,
  overviewText,
  tallyEventFromBotting,
  tallyEventFromHealth,
  tallyEventFromLaunchLog,
  tallyEventsFromReconnect,
} from "./sessionTally";

const tr = (text: string, options?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_m, key) => String(options?.[key] ?? ""));

describe("session tally events", () => {
  it("counts a launch only when the client started (success, step pid)", () => {
    expect(tallyEventFromLaunchLog({ level: "success", step: "pid" })).toEqual({ type: "launch" });
    expect(tallyEventFromLaunchLog({ level: "success", step: "auth" })).toBeNull();
    expect(tallyEventFromLaunchLog({ level: "warn", step: "pid" })).toBeNull();
    expect(tallyEventFromLaunchLog(undefined)).toBeNull();
  });

  it("counts a drop only with a real drop, never not-responding or a challenge", () => {
    expect(tallyEventFromHealth({ userId: 1, drop: { kind: "kicked" } })).toEqual({ type: "drop" });
    expect(tallyEventFromHealth({ userId: 1, drop: null })).toBeNull();
    expect(tallyEventFromHealth({ userId: 1, notResponding: true })).toBeNull();
    expect(tallyEventFromHealth(undefined)).toBeNull();
  });

  it("counts a rejoin for an Auto Rejoin cycle that worked and for each reconnect that stuck", () => {
    expect(tallyEventFromBotting({ userId: 1, ok: true })).toEqual({ type: "rejoin" });
    expect(tallyEventFromBotting({ userId: 1, ok: false })).toBeNull();
    expect(tallyEventsFromReconnect({ reconnected: [1, 2] })).toEqual([{ type: "rejoin" }, { type: "rejoin" }]);
    expect(tallyEventsFromReconnect({ reconnected: undefined })).toEqual([]);
    expect(tallyEventsFromReconnect(null)).toEqual([]);
  });

  it("applies events to a fresh tally without mutating it", () => {
    const start = newTally(1000);
    const next = [{ type: "launch" }, { type: "launch" }, { type: "drop" }, { type: "rejoin" }].reduce(
      (t, e) => applyTallyEvent(t, e as never),
      start
    );
    expect(next).toEqual({ sinceMs: 1000, launches: 2, drops: 1, rejoins: 1 });
    expect(start.launches).toBe(0);
  });
});

describe("overviewText", () => {
  const since = new Date(2026, 11, 4, 14, 2).getTime();
  const tally = { sinceMs: since, launches: 31, drops: 1, rejoins: 4 };

  it("reads as one plain line", () => {
    expect(overviewText({ tally, inGame: 12, opening: 2, tr, formatTime: () => "14:02" })).toBe(
      "12 in game · 2 opening · since 14:02: 31 launches, 1 drop, 4 rejoins"
    );
  });

  it("drops the zero parts and uses singular forms", () => {
    expect(
      overviewText({ tally: { ...tally, launches: 1, drops: 0, rejoins: 1 }, inGame: 1, opening: 0, tr, formatTime: () => "14:02" })
    ).toBe("1 in game · since 14:02: 1 launch, 1 rejoin");
  });

  it("says so when nothing happened yet", () => {
    expect(
      overviewText({ tally: { ...tally, launches: 0, drops: 0, rejoins: 0 }, inGame: 0, opening: 0, tr, formatTime: () => "14:02" })
    ).toBe("Nothing in game · since 14:02: nothing yet");
  });
});

describe("AFK run tracking", () => {
  it("adds up finished runs and keeps the longest", () => {
    let runs = applyAfkStatus(EMPTY_AFK_RUNS, { active: true, startedAtMs: 1_000 }, 1_000);
    runs = applyAfkStatus(runs, { active: false, startedAtMs: null }, 11_000);
    runs = applyAfkStatus(runs, { active: true, startedAtMs: 20_000 }, 20_000);
    runs = applyAfkStatus(runs, { active: false, startedAtMs: null }, 25_000);
    expect(afkRunStats(runs, 99_000)).toEqual({ totalMs: 15_000, longestMs: 10_000 });
  });

  it("counts the run in progress up to now", () => {
    const runs = applyAfkStatus(EMPTY_AFK_RUNS, { active: true, startedAtMs: 5_000 }, 5_000);
    expect(afkRunStats(runs, 8_000)).toEqual({ totalMs: 3_000, longestMs: 3_000 });
  });

  it("ignores repeated snapshots of the same run", () => {
    let runs = applyAfkStatus(EMPTY_AFK_RUNS, { active: true, startedAtMs: 5_000 }, 5_000);
    runs = applyAfkStatus(runs, { active: true, startedAtMs: 5_000 }, 6_000);
    expect(afkRunStats(runs, 9_000).totalMs).toBe(4_000);
  });

  it("does not invent a run for an app that opened with AFK already off", () => {
    const runs = applyAfkStatus(EMPTY_AFK_RUNS, { active: false, startedAtMs: null }, 50_000);
    expect(afkRunStats(runs, 60_000)).toEqual({ totalMs: 0, longestMs: 0 });
  });
});
