import { describe, expect, it } from "vitest";
import { makeAccount } from "../test-utils/renderWithStore";
import type { Account, AccountStanding, ModerationStatus } from "../types";
import { accountStatus } from "./accountStatus";
import { checkedAgo, savedModeration, savedStanding, withSaved } from "./savedCheck";

/**
 * Relato do dono (03/12/2026): "Account locked" e "human check" voltavam como "Offline" depois de fechar e abrir o
 * app; só "Invalid session" ficava (o `Valid` é gravado, a moderação era só memória). O último resultado da
 * conferência vem gravado na conta (`LastCheck`) e a lista o usa enquanto não houver um mais novo desta sessão.
 */
const LOCKED: ModerationStatus = { state: "locked", until: null, note: null, punishment: null };
const BANNED: ModerationStatus = { state: "banned", until: "2027-01-01T00:00:00Z", note: "x", punishment: "Ban 7 Days" };
const CRITICAL: AccountStanding = { status: "critical", description: "Locked" };

function checked(userId: number, at: string, moderation?: ModerationStatus, standing?: AccountStanding): Account {
  return makeAccount({ UserID: userId, Username: `u${userId}`, LastCheck: { At: at, Moderation: moderation ?? null, Standing: standing ?? null } });
}

describe("the saved check result", () => {
  it("after a restart (empty live maps) the saved status is what the list shows", () => {
    const accounts = [checked(1, new Date().toISOString(), LOCKED, CRITICAL), makeAccount({ UserID: 2, Username: "u2" })];
    const moderation = withSaved(accounts, new Map(), savedModeration);
    expect(moderation.get(1)).toEqual(LOCKED);
    expect(moderation.has(2)).toBe(false);
    expect(withSaved(accounts, new Map(), savedStanding).get(1)).toEqual(CRITICAL);
    // Antes: sem moderação na memória a conta travada aparecia "Offline".
    const status = accountStatus(accounts[0], { live: { state: "none", placeId: null, sinceMs: null }, presence: 0, moderation: moderation.get(1) });
    expect(status.kind).toBe("locked");
  });

  it("a result read in this session wins over the saved one", () => {
    const accounts = [checked(1, new Date().toISOString(), LOCKED)];
    const live = new Map<number, ModerationStatus>([[1, BANNED]]);
    expect(withSaved(accounts, live, savedModeration).get(1)).toEqual(BANNED);
  });

  it("keeps the same map when nothing is saved (no re-render churn)", () => {
    const live = new Map<number, ModerationStatus>([[1, BANNED]]);
    expect(withSaved([makeAccount({ UserID: 1, Username: "u1" })], live, savedModeration)).toBe(live);
  });

  it("checkedAgo says how old the saved result is; nothing without one", () => {
    const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
    expect(checkedAgo(checked(1, at, LOCKED))).toBe("3h");
    expect(checkedAgo(makeAccount({ UserID: 2, Username: "u2" }))).toBeNull();
    expect(checkedAgo(checked(3, "", LOCKED))).toBeNull();
  });

  it("a malformed saved entry is ignored instead of breaking the list", () => {
    const broken = makeAccount({ UserID: 1, Username: "u1", LastCheck: { At: "x", Moderation: { nope: 1 } as never, Standing: "?" as never } });
    expect(withSaved([broken], new Map(), savedModeration).has(1)).toBe(false);
    expect(withSaved([broken], new Map(), savedStanding).has(1)).toBe(false);
  });
});
