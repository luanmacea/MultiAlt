import { describe, expect, it } from "vitest";
import type { GameSession, GameSessionAccount } from "../types";
import {
  accountCountLabel,
  accountEndLabel,
  accountIncidentsLabel,
  liveAccountPlayMs,
  liveDurationMs,
  livePlayMs,
  visibleSessions,
} from "./gameSessions";

const t = (text: string, options?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(options?.[key] ?? ""));

function session(overrides: Partial<GameSession> = {}): GameSession {
  return {
    id: "1-0",
    placeId: 1,
    startedAt: 1_000,
    endedAt: 61_000,
    ongoing: false,
    accountCount: 1,
    durationMs: 60_000,
    playMs: 60_000,
    playingAccounts: 0,
    drops: 0,
    rejoins: 0,
    end: "left",
    accounts: [],
    ...overrides,
  };
}

function account(overrides: Partial<GameSessionAccount> = {}): GameSessionAccount {
  return {
    userId: 1,
    joinedAt: 0,
    leftAt: 10,
    playMs: 10,
    drops: 0,
    rejoins: 0,
    teleports: 0,
    servers: [],
    region: null,
    end: "left",
    dropKind: null,
    reason: null,
    code: null,
    message: null,
    ...overrides,
  };
}

describe("game session time", () => {
  it("a finished session keeps its duration; one in game counts until now", () => {
    expect(liveDurationMs(session(), 999_999)).toBe(60_000);
    expect(liveDurationMs(session({ ongoing: true, endedAt: null }), 31_000)).toBe(30_000);
  });

  it("time in game grows only for the accounts still playing", () => {
    const live = session({ ongoing: true, playMs: 100_000, playingAccounts: 2 });
    expect(livePlayMs(live, 50_000, 60_000)).toBe(120_000);
    expect(livePlayMs(session({ playMs: 5 }), 0, 1_000_000)).toBe(5);
    expect(liveAccountPlayMs(account({ end: "ongoing", playMs: 10 }), 100, 160)).toBe(70);
    expect(liveAccountPlayMs(account({ playMs: 10 }), 100, 160)).toBe(10);
  });
});

describe("game session labels", () => {
  it("counts accounts, drops and rejoins in singular and plural", () => {
    expect(accountCountLabel(1, t)).toBe("1 account");
    expect(accountCountLabel(3, t)).toBe("3 accounts");
    expect(accountIncidentsLabel({ drops: 0, rejoins: 0 }, t)).toBe("");
    expect(accountIncidentsLabel({ drops: 1, rejoins: 1 }, t)).toBe("1 drop · 1 rejoin");
    expect(accountIncidentsLabel({ drops: 3, rejoins: 0 }, t)).toBe("3 drops");
  });

  it("says how an account ended in the same words as the account panel", () => {
    expect(accountEndLabel(account({ end: "left" }), t).label).toBe("Left the game");
    expect(accountEndLabel(account({ end: "ongoing" }), t).tone).toBe("playing");
    expect(accountEndLabel(account({ end: "dropped", dropKind: "serverShutdown" }), t).tone).toBe("drop");
  });

  it("hides the sessions the screen already deleted", () => {
    const list = [session({ id: "a" }), session({ id: "b" })];
    expect(visibleSessions(list, new Set(["a"])).map((s) => s.id)).toEqual(["b"]);
    expect(visibleSessions(list, new Set())).toBe(list);
  });
});
