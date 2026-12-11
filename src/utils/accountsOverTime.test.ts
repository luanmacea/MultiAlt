import { describe, expect, it } from "vitest";
import { accountsOverTime, chartPath } from "./accountsOverTime";
import type { GameSession, GameSessionAccount } from "../types";

function account(userId: number, joinedAt: number, leftAt: number | null): GameSessionAccount {
  return {
    userId, joinedAt, leftAt, playMs: 0, drops: 0, rejoins: 0, teleports: 0, servers: [], region: null,
    end: leftAt === null ? "ongoing" : "left", dropKind: null, reason: null, code: null, message: null,
  } as GameSessionAccount;
}

function session(accounts: GameSessionAccount[], extra: Partial<GameSession> = {}): GameSession {
  return {
    id: "s", placeId: 1, startedAt: 0, endedAt: null, ongoing: false, accountCount: accounts.length,
    durationMs: 0, playMs: 0, playingAccounts: 0, drops: 0, rejoins: 0, end: "left", accounts, ...extra,
  } as GameSession;
}

describe("accountsOverTime", () => {
  it("steps up when an account joins and down when it leaves", () => {
    const series = accountsOverTime([session([account(1, 100, 400), account(2, 200, 300)])], 1000);
    expect(series.points).toEqual([
      { t: 100, count: 1 },
      { t: 200, count: 2 },
      { t: 300, count: 1 },
      { t: 400, count: 0 },
    ]);
    expect(series.peak).toBe(2);
  });

  it("adds accounts of different sessions together", () => {
    const series = accountsOverTime(
      [session([account(1, 100, 300)]), session([account(2, 150, 250)])],
      1000
    );
    expect(series.points.map((p) => p.count)).toEqual([1, 2, 1, 0]);
  });

  it("runs an account still in game up to the moment the backend counted", () => {
    const series = accountsOverTime([session([account(1, 100, null)], { ongoing: true })], 700);
    expect(series.points).toEqual([
      { t: 100, count: 1 },
      { t: 700, count: 1 },
    ]);
  });

  it("does not stretch an account without an end time of a finished session", () => {
    const series = accountsOverTime([session([account(1, 100, null)], { endedAt: 160 })], 9999);
    expect(series.points).toEqual([
      { t: 100, count: 1 },
      { t: 160, count: 0 },
    ]);
  });

  it("is empty without sessions or without accounts (the free build sends none)", () => {
    expect(accountsOverTime([], 1).points).toEqual([]);
    expect(accountsOverTime([session([])], 1).points).toEqual([]);
  });

  it("builds a stepped path inside the box", () => {
    const series = accountsOverTime([session([account(1, 0, 10)])], 10);
    const d = chartPath(series, 100, 40);
    expect(d.startsWith("M0 40")).toBe(true);
    expect(d).toContain("H100");
  });
});
