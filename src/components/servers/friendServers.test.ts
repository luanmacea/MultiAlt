import { describe, expect, it } from "vitest";
import { friendsByJob, groupFriendServers, shortJobId } from "./friendServers";
import type { AccountFriends, OnlineFriend } from "../../types";

function friend(userId: number, extra: Partial<OnlineFriend> = {}): OnlineFriend {
  return {
    userId,
    name: `user${userId}`,
    displayName: `User ${userId}`,
    presenceType: 2,
    lastLocation: "Jailbreak",
    placeId: 606849621,
    rootPlaceId: 606849621,
    gameId: `job-${userId}`,
    ...extra,
  };
}

function account(userId: number, friends: OnlineFriend[], error: string | null = null): AccountFriends {
  return { userId, friends, error };
}

const GAME = { placeId: 606849621, rootPlaceId: 606849621 };

describe("groupFriendServers", () => {
  it("groups the friends in this game by server, the server with more friends first", () => {
    const rows = [
      account(1, [friend(10, { gameId: "job-a" }), friend(11, { gameId: "job-b" })]),
      account(2, [friend(12, { gameId: "job-b" })]),
    ];
    const { servers, hidden } = groupFriendServers(rows, GAME, [1, 2]);
    expect(servers.map((s) => s.jobId)).toEqual(["job-b", "job-a"]);
    expect(servers[0].friends.map((f) => f.userId)).toEqual([11, 12]);
    expect(servers[0].placeId).toBe(606849621);
    expect(hidden).toEqual([]);
  });

  it("keeps only friends in this game: other games, the website and Studio are left out", () => {
    const rows = [
      account(1, [
        friend(10),
        friend(11, { placeId: 920587237, rootPlaceId: 920587237, gameId: "job-adopt" }),
        friend(12, { presenceType: 1, placeId: null, rootPlaceId: null, gameId: null }),
        friend(13, { presenceType: 3, gameId: null }),
      ]),
    ];
    const { servers, hidden } = groupFriendServers(rows, GAME, [1]);
    expect(servers.map((s) => s.jobId)).toEqual(["job-10"]);
    expect(hidden).toEqual([]);
  });

  it("matches a friend in a sub-place of the same experience and joins that sub-place", () => {
    const rows = [account(1, [friend(10, { placeId: 4_000_000_001, rootPlaceId: 606849621, gameId: "job-sub" })])];
    const { servers } = groupFriendServers(rows, GAME, [1]);
    expect(servers).toHaveLength(1);
    // O Job ID é do sub-place: entrar pelo raiz abriria "experience has ended".
    expect(servers[0].placeId).toBe(4_000_000_001);
  });

  it("matches when the page is a sub-place and the friend reports only the root", () => {
    const rows = [account(1, [friend(10, { placeId: null, rootPlaceId: 606849621, gameId: "job-root" })])];
    const { servers } = groupFriendServers(rows, { placeId: 4_000_000_001, rootPlaceId: 606849621 }, [1]);
    expect(servers.map((s) => s.jobId)).toEqual(["job-root"]);
    expect(servers[0].placeId).toBe(606849621);
  });

  it("puts a friend whose privacy hides the server in the hidden list, not in a server", () => {
    const rows = [account(1, [friend(10, { gameId: null }), friend(11)])];
    const { servers, hidden } = groupFriendServers(rows, GAME, [1]);
    expect(servers.map((s) => s.jobId)).toEqual(["job-11"]);
    expect(hidden.map((f) => f.userId)).toEqual([10]);
  });

  it("shows a friend of several selected accounts once, remembering who sees them", () => {
    const rows = [account(1, [friend(10)]), account(2, [friend(10)])];
    const { servers } = groupFriendServers(rows, GAME, [1, 2]);
    expect(servers).toHaveLength(1);
    expect(servers[0].friends).toHaveLength(1);
    expect(servers[0].friends[0].seenBy).toEqual([1, 2]);
  });

  it("leaves out the selected accounts themselves (alts that are friends of each other)", () => {
    const rows = [account(1, [friend(2, { gameId: "job-alt" }), friend(10)]), account(2, [friend(1, { gameId: "job-main" })])];
    const { servers } = groupFriendServers(rows, GAME, [1, 2]);
    expect(servers.map((s) => s.jobId)).toEqual(["job-10"]);
  });

  it("ignores an account that failed and an invalid place", () => {
    const rows = [account(1, [], "429"), account(2, [friend(10)])];
    expect(groupFriendServers(rows, GAME, [1, 2]).servers).toHaveLength(1);
    expect(groupFriendServers(rows, { placeId: 0, rootPlaceId: 0 }, [1, 2]).servers).toEqual([]);
  });
});

describe("friendsByJob", () => {
  it("indexes the friends of each server by Job ID", () => {
    const rows = [account(1, [friend(10, { gameId: "job-a" }), friend(11, { gameId: "job-a" })])];
    const map = friendsByJob(groupFriendServers(rows, GAME, [1]).servers);
    expect(map.get("job-a")?.map((f) => f.userId)).toEqual([10, 11]);
    expect(map.has("job-b")).toBe(false);
  });
});

describe("shortJobId", () => {
  it("shows the first eight characters as two groups, like roblox.com", () => {
    expect(shortJobId("b0a84f25-1c2d-4e5f-9a8b-7c6d5e4f3a2b")).toBe("b0a8-4f25");
  });

  it("keeps a short or odd id as it is", () => {
    expect(shortJobId("job-1")).toBe("job-1");
    expect(shortJobId("")).toBe("");
  });
});
