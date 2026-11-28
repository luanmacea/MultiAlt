import { beforeEach, describe, expect, it } from "vitest";
import {
  addRecentFollowLink,
  addRecentFollowPlayer,
  clearRecentFollowLinks,
  FOLLOW_RECENT_MAX,
  FOLLOW_RECENTS_KEY,
  loadFollowRecents,
  visibleRecentFollowLinks,
} from "./followRecents";
import { summarizePresence } from "./followPreviews";

beforeEach(() => localStorage.clear());

describe("followRecents", () => {
  it("keeps the newest first, without duplicates, capped at the limit", () => {
    for (let i = 0; i < FOLLOW_RECENT_MAX + 2; i++) {
      addRecentFollowLink({ raw: `https://www.roblox.com/games/${i}`, kind: "place", placeId: i + 1 }, [1]);
    }
    addRecentFollowLink({ raw: "https://www.roblox.com/games/3", kind: "place", placeId: 4 }, [2]);
    const { links } = loadFollowRecents();
    expect(links).toHaveLength(FOLLOW_RECENT_MAX);
    expect(links[0].raw).toBe("https://www.roblox.com/games/3");
    expect(links[0].userIds).toEqual([1, 2]);
    expect(links.filter((l) => l.raw.endsWith("/3"))).toHaveLength(1);
  });

  it("merges the same player typed with another spelling", () => {
    addRecentFollowPlayer({ userId: 42, username: "builderman", displayName: "Builder" });
    addRecentFollowPlayer({ userId: 42, username: "Builderman", displayName: "Builder" });
    expect(loadFollowRecents().players).toHaveLength(1);
    expect(loadFollowRecents().players[0].username).toBe("Builderman");
  });

  it("treats a broken saved list as empty and drops malformed entries", () => {
    localStorage.setItem(FOLLOW_RECENTS_KEY, "{not json");
    expect(loadFollowRecents()).toEqual({ links: [], players: [] });
    localStorage.setItem(
      FOLLOW_RECENTS_KEY,
      JSON.stringify({ links: [{ raw: "", kind: "place", placeId: 1, userIds: [] }, { raw: "x", kind: "weird", placeId: 1, userIds: [] }], players: [{ userId: "a" }] })
    );
    expect(loadFollowRecents()).toEqual({ links: [], players: [] });
  });

  it("clearing links keeps the players", () => {
    addRecentFollowLink({ raw: "l", kind: "place", placeId: 1 }, [1]);
    addRecentFollowPlayer({ userId: 42, username: "b", displayName: "" });
    clearRecentFollowLinks();
    expect(loadFollowRecents().links).toEqual([]);
    expect(loadFollowRecents().players).toHaveLength(1);
  });

  it("shows a private link only to accounts that already used it", () => {
    const links = [
      { raw: "a", kind: "private" as const, placeId: 1, userIds: [1001], lastUsed: 1 },
      { raw: "b", kind: "invite" as const, placeId: 1, userIds: [1001], lastUsed: 1 },
    ];
    expect(visibleRecentFollowLinks(links, [1002]).map((l) => l.raw)).toEqual(["b"]);
    expect(visibleRecentFollowLinks(links, [1002, 1001]).map((l) => l.raw)).toEqual(["a", "b"]);
  });
});

describe("summarizePresence", () => {
  it("reads every presence the Follow preview can show", () => {
    expect(summarizePresence(undefined).kind).toBe("offline");
    expect(summarizePresence({ userPresenceType: 1 }).kind).toBe("online");
    expect(summarizePresence({ userPresenceType: 3 }).kind).toBe("studio");
    expect(summarizePresence({ userPresenceType: 2 }).kind).toBe("hidden");
    expect(summarizePresence({ userPresenceType: 2, placeId: 111, rootPlaceId: 606849621, lastLocation: " Jailbreak ", gameId: "j" })).toEqual({
      kind: "inGame",
      placeId: 606849621,
      gameName: "Jailbreak",
      serverVisible: true,
    });
    expect(summarizePresence({ userPresenceType: 2, placeId: 5, lastLocation: "", gameId: null })).toEqual({
      kind: "inGame",
      placeId: 5,
      gameName: null,
      serverVisible: false,
    });
  });
});
