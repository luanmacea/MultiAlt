/**
 * B11 contract: the saved game lists (favorites with their VIP servers, recent
 * games, recent servers) exactly as users already have them, and the rules
 * that keep them from being lost (docs/gpl-rewrite/specs/B11-server-list.md,
 * §2 and §3). Only the public exports of `types.ts` and `gameListsSync.ts`,
 * `localStorage` and the IPC calls are observed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import {
  STORAGE_KEY_FAVORITES,
  STORAGE_KEY_RECENT,
  STORAGE_KEY_RECENT_JOBS,
  hydrateGameLists,
  mergeFavorites,
  mergeRecentGames,
  mergeRecentJobs,
  pauseGameListsMirror,
  readStoredList,
  resetGameListsSyncForTests,
  startGameListsSync,
  subscribeGameLists,
  whenGameListsSaved,
} from "../gameListsSync";
import {
  addRecentGame,
  addRecentJob,
  classifyJobInput,
  loadFavorites,
  loadRecentGames,
  loadRecentJobs,
  looksLikeJoinLink,
  makeVipId,
  parsePlaceIdInput,
  recordRecentGame,
  removeRecentJob,
  resolveRecentGame,
  updateFavorites,
  updateRecentGames,
  visibleRecentJobs,
  type FavoriteGame,
  type RecentJobEntry,
} from "../types";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../../test-utils/tauriMocks";

const FAV = "ram_favorite_games";
const RECENT = "ram_recent_games";
const JOBS = "ram_recent_jobs";

function put(key: string, value: unknown) {
  localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
}

function stored(key: string): unknown {
  const raw = localStorage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

function saves(): Array<{ lists: Record<string, unknown[]>; allowDestructive: boolean }> {
  return invokeMock.mock.calls
    .filter((call) => call[0] === "save_game_lists")
    .map((call) => call[1] as { lists: Record<string, unknown[]>; allowDestructive: boolean });
}

/** Last item of a list (the app's TS lib has no `Array.prototype.at`). */
function last<T>(list: T[]): T | undefined {
  return list[list.length - 1];
}

let backend: (cmd: string, args: InvokeArgs) => unknown = () => undefined;

beforeEach(() => {
  resetTauriMocks();
  resetGameListsSyncForTests();
  localStorage.clear();
  backend = () => undefined;
  setInvokeHandler((cmd, args) => backend(cmd, args));
  // Refusals are logged; the log text is not part of the contract.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await whenGameListsSaved();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("storage keys and formats", () => {
  it("keeps the three localStorage keys users already have", () => {
    expect(STORAGE_KEY_FAVORITES).toBe(FAV);
    expect(STORAGE_KEY_RECENT).toBe(RECENT);
    expect(STORAGE_KEY_RECENT_JOBS).toBe(JOBS);
  });

  it("reads a missing or empty key as an empty, readable list, and bad JSON or a non-array as unreadable", () => {
    expect(readStoredList("favorites")).toEqual({ ok: true, list: [] });
    put(FAV, "");
    expect(readStoredList("favorites")).toEqual({ ok: true, list: [] });
    put(FAV, "{not json");
    expect(readStoredList("favorites")).toEqual({ ok: false, raw: "{not json" });
    put(RECENT, { placeId: 1 });
    expect(readStoredList("recentGames").ok).toBe(false);
    put(JOBS, [{ raw: "a" }]);
    expect(readStoredList("recentJobs")).toEqual({ ok: true, list: [{ raw: "a" }] });
  });

  it("turns the old single VIP (`privateServer`) into a VIP list with a fixed id", () => {
    put(FAV, [
      { placeId: 10, name: "Old", iconUrl: null, addedAt: 1, privateServer: "https://www.roblox.com/games/10?privateServerLinkCode=abc" },
      { placeId: 20, name: "Plain", iconUrl: "https://i/20", addedAt: 2 },
    ]);
    const first = loadFavorites();
    expect(first[0].vipServers).toEqual([
      { id: "legacy-10", name: "VIP", link: "https://www.roblox.com/games/10?privateServerLinkCode=abc" },
    ]);
    expect(first[1].vipServers).toEqual([]);
    // Same id on every read: editing/removing the old VIP must find it again.
    expect(loadFavorites()[0].vipServers?.[0].id).toBe("legacy-10");
  });

  it("shows an unreadable favorites list as empty without touching it", () => {
    put(FAV, "[broken");
    expect(loadFavorites()).toEqual([]);
    expect(localStorage.getItem(FAV)).toBe("[broken");
  });

  it("creates VIP ids that are unique text", () => {
    const a = makeVipId();
    const b = makeVipId();
    expect(typeof a).toBe("string");
    expect(a.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
  });
});

describe("updateFavorites: never loses a favorite or a VIP by accident", () => {
  const base: FavoriteGame[] = [
    { placeId: 1, name: "One", iconUrl: null, addedAt: 1, vipServers: [{ id: "v1", name: "Squad", link: "vip:AAA" }] },
    { placeId: 2, name: "Two", iconUrl: null, addedAt: 2, vipServers: [] },
  ];

  it("refuses (null, nothing written) a change that drops a favorite or a VIP without userDelete", () => {
    put(FAV, base);
    const before = localStorage.getItem(FAV);
    expect(updateFavorites((list) => list.filter((f) => f.placeId !== 2))).toBeNull();
    expect(updateFavorites((list) => list.map((f) => ({ ...f, vipServers: [] })))).toBeNull();
    expect(localStorage.getItem(FAV)).toBe(before);
  });

  it("accepts the same change when the user asked for the delete", () => {
    put(FAV, base);
    const saved = updateFavorites((list) => list.filter((f) => f.placeId !== 2), { userDelete: true });
    expect(saved?.map((f) => f.placeId)).toEqual([1]);
    expect((stored(FAV) as FavoriteGame[]).map((f) => f.placeId)).toEqual([1]);
  });

  it("accepts renames and additions without userDelete", () => {
    put(FAV, base);
    const saved = updateFavorites((list) => [
      ...list.map((f) => (f.placeId === 1 ? { ...f, name: "Renamed" } : f)),
      { placeId: 3, name: "Three", iconUrl: null, addedAt: 3 },
    ]);
    expect(saved?.map((f) => f.name)).toEqual(["Renamed", "Two", "Three"]);
  });

  it("starts from the list saved right now, not from an older copy", () => {
    put(FAV, base);
    const stale = loadFavorites();
    // Another screen saves a VIP in between.
    updateFavorites((list) =>
      list.map((f) => (f.placeId === 2 ? { ...f, vipServers: [{ id: "v2", name: "New", link: "vip:BBB" }] } : f))
    );
    const saved = updateFavorites((list) => list.map((f) => (f.placeId === 1 ? { ...f, name: stale[0].name + "!" } : f)));
    expect(saved?.find((f) => f.placeId === 2)?.vipServers).toEqual([{ id: "v2", name: "New", link: "vip:BBB" }]);
  });

  it("refuses to write over an unreadable list", () => {
    put(FAV, "nope");
    expect(updateFavorites((list) => [...list, { placeId: 9, name: "x", iconUrl: null, addedAt: 0 }])).toBeNull();
    expect(localStorage.getItem(FAV)).toBe("nope");
  });

  it("refuses to write recent games over an unreadable list", () => {
    put(RECENT, "nope");
    expect(updateRecentGames(() => [])).toBeNull();
    expect(localStorage.getItem(RECENT)).toBe("nope");
  });
});

describe("recent games", () => {
  it("puts the newest first, without repeats, cut at the limit", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    addRecentGame({ placeId: 1, name: "A", iconUrl: null, lastPlayed: 0 }, 2);
    vi.setSystemTime(2_000);
    addRecentGame({ placeId: 2, name: "B", iconUrl: null, lastPlayed: 0 }, 2);
    vi.setSystemTime(3_000);
    addRecentGame({ placeId: 1, name: "A2", iconUrl: null, lastPlayed: 0 }, 2);
    vi.setSystemTime(4_000);
    addRecentGame({ placeId: 3, name: "C", iconUrl: null, lastPlayed: 0 }, 2);
    expect(stored(RECENT)).toEqual([
      { placeId: 3, name: "C", iconUrl: null, lastPlayed: 4_000 },
      { placeId: 1, name: "A2", iconUrl: null, lastPlayed: 3_000 },
    ]);
  });

  it("records a launched place at once and fills name and icon with one batched_get_game_info call", async () => {
    backend = (cmd) =>
      cmd === "batched_get_game_info" ? { placeId: 606, universeId: 1, name: "  Jailbreak ", iconUrl: "https://icon/606" } : undefined;
    const pending = recordRecentGame(606, 77, 8);
    expect(loadRecentGames()[0]).toMatchObject({ placeId: 606, name: "606", iconUrl: null });
    await pending;
    expect(loadRecentGames()[0]).toMatchObject({ placeId: 606, name: "Jailbreak", iconUrl: "https://icon/606" });
    const calls = invokeMock.mock.calls.filter((c) => c[0] === "batched_get_game_info");
    expect(calls).toEqual([["batched_get_game_info", { placeId: 606, userId: 77 }]]);
  });

  it("asks nothing when name and icon are already known, and keeps a saved name", async () => {
    put(RECENT, [{ placeId: 5, name: "Saved name", iconUrl: "https://i/5", lastPlayed: 1 }]);
    await recordRecentGame(5, null, 8);
    expect(loadRecentGames()[0]).toMatchObject({ placeId: 5, name: "Saved name", iconUrl: "https://i/5" });
    await recordRecentGame(6, null, 8, { name: "Given", iconUrl: "https://i/6" });
    expect(loadRecentGames()[0]).toMatchObject({ placeId: 6, name: "Given", iconUrl: "https://i/6" });
    expect(invokeMock.mock.calls.filter((c) => c[0] === "batched_get_game_info")).toEqual([]);
  });

  it("ignores invalid places", async () => {
    await recordRecentGame(0, null, 8);
    await recordRecentGame(-4, null, 8);
    expect(localStorage.getItem(RECENT)).toBeNull();
  });

  it("keeps the fallback when the backend fails and resolves only what is missing", async () => {
    backend = (cmd) => {
      if (cmd === "batched_get_game_info") throw new Error("offline");
      return undefined;
    };
    await expect(resolveRecentGame({ placeId: 9, name: "9", iconUrl: null, lastPlayed: 1 }, null)).resolves.toBeNull();
    await expect(
      resolveRecentGame({ placeId: 9, name: "Known", iconUrl: "https://i/9", lastPlayed: 1 }, null)
    ).resolves.toBeNull();
    backend = () => ({ name: "Nine", iconUrl: "https://i/9" });
    await expect(resolveRecentGame({ placeId: 9, name: "9", iconUrl: null, lastPlayed: 1 }, 3)).resolves.toEqual({
      placeId: 9,
      name: "Nine",
      iconUrl: "https://i/9",
      lastPlayed: 1,
    });
  });
});

describe("recent servers", () => {
  it("classifies what the Job ID field holds", () => {
    expect(classifyJobInput("9b1c0d2e-1111-2222-3333-444455556666")).toBe("job");
    expect(classifyJobInput("vip:ABC123")).toBe("vip");
    expect(classifyJobInput("  VIP: xyz ")).toBe("vip");
    expect(classifyJobInput("vip:")).toBe("job");
    expect(classifyJobInput("https://www.roblox.com/games/1?privateServerLinkCode=987")).toBe("link");
    expect(classifyJobInput("https://www.roblox.com/share?code=abc&type=Server")).toBe("link");
    expect(classifyJobInput("roblox://navigation/share_links?linkCode=zz")).toBe("link");
    // AppsFlyer short link: the real query is encoded inside af_dp (twice here).
    expect(classifyJobInput("https://ro.blox.com/Ebh5?af_dp=roblox%253A%252F%252Fx%253Fcode%253DDEADBEEF")).toBe("link");
    // Broken escapes do not throw.
    expect(classifyJobInput("https://ro.blox.com/x?af_dp=%E0%A4%A")).toBe("job");
  });

  it("adds a server on top, merges the accounts and keeps a known place", () => {
    addRecentJob("  job-1  ", 100, 12, [5]);
    addRecentJob("job-1", null, 12, [3, 5]);
    expect(loadRecentJobs()).toEqual([
      expect.objectContaining({ kind: "job", raw: "job-1", placeId: 100, userIds: [3, 5] }),
    ]);
    addRecentJob("vip:CODE", 200, 12, [7]);
    expect(loadRecentJobs().map((e) => e.raw)).toEqual(["vip:CODE", "job-1"]);
    expect(loadRecentJobs()[0]).toMatchObject({ kind: "vip", placeId: 200, userIds: [7] });
  });

  it("ignores an empty target and never cuts the list to zero", () => {
    addRecentJob("   ", 1, 12, [1]);
    expect(localStorage.getItem(JOBS)).toBeNull();
    addRecentJob("a", 1, 0, [1]);
    addRecentJob("b", 1, Number.NaN, [1]);
    expect(loadRecentJobs().map((e) => e.raw)).toEqual(["b"]);
    addRecentJob("c", 1, 2.9, [1]);
    expect(loadRecentJobs().map((e) => e.raw)).toEqual(["c", "b"]);
  });

  it("shows public servers to everyone and private ones only to the accounts that used them", () => {
    const entries: RecentJobEntry[] = [
      { kind: "job", raw: "pub", placeId: 1, lastUsed: 3, userIds: [1] },
      { kind: "vip", raw: "vip:X", placeId: 1, lastUsed: 2, userIds: [1] },
      { kind: "link", raw: "https://x?code=1", placeId: null, lastUsed: 1, userIds: [2] },
    ];
    expect(visibleRecentJobs(entries, 1).map((e) => e.raw)).toEqual(["pub", "vip:X"]);
    expect(visibleRecentJobs(entries, 2).map((e) => e.raw)).toEqual(["pub", "https://x?code=1"]);
    expect(visibleRecentJobs(entries, null).map((e) => e.raw)).toEqual(["pub"]);
    expect(
      visibleRecentJobs([{ kind: "vip", raw: "vip:Y", placeId: 1, lastUsed: 1 } as unknown as RecentJobEntry], 1)
    ).toEqual([]);
  });
});

describe("place id input", () => {
  it("reads only the forms that carry a place", () => {
    expect(parsePlaceIdInput("606849621")).toBe(606849621);
    expect(parsePlaceIdInput("  606849621 ")).toBe(606849621);
    expect(parsePlaceIdInput("https://www.roblox.com/games/606849621/Jailbreak?privateServerLinkCode=98765")).toBe(606849621);
    expect(parsePlaceIdInput("roblox.com/GAMES/123/x")).toBe(123);
    expect(parsePlaceIdInput("https://www.roblox.com/games/start?placeId=555&launchData=x")).toBe(555);
    expect(parsePlaceIdInput("roblox://placeId=777")).toBe(777);
    expect(parsePlaceIdInput("https://www.roblox.com/share?code=abc&type=ExperienceInvite")).toBeNull();
    expect(parsePlaceIdInput("abc 12 def 34")).toBeNull();
    expect(parsePlaceIdInput("0")).toBeNull();
    expect(parsePlaceIdInput("99999999999999999999")).toBeNull();
    expect(parsePlaceIdInput("")).toBeNull();
  });

  it("tells a Roblox link from random text", () => {
    expect(looksLikeJoinLink("https://anything")).toBe(true);
    expect(looksLikeJoinLink("roblox://x")).toBe(true);
    expect(looksLikeJoinLink("www.roblox.com/share?code=1")).toBe(true);
    expect(looksLikeJoinLink("ro.blox.com/abc")).toBe(true);
    expect(looksLikeJoinLink("hello world")).toBe(false);
  });
});

describe("backend mirror (RAMGameLists.json)", () => {
  it("mirrors nothing before hydration", async () => {
    addRecentJob("job", 1, 12, [1]);
    await whenGameListsSaved();
    expect(saves()).toEqual([]);
  });

  it("migrates the local lists when the backend has no file, then mirrors every write", async () => {
    put(FAV, [{ placeId: 1, name: "One", iconUrl: null, addedAt: 1 }]);
    backend = (cmd) => (cmd === "get_game_lists" ? null : undefined);
    await hydrateGameLists();
    await whenGameListsSaved();
    expect(saves()).toEqual([
      {
        lists: { favorites: [{ placeId: 1, name: "One", iconUrl: null, addedAt: 1 }], recentGames: [], recentJobs: [] },
        allowDestructive: false,
      },
    ]);
    addRecentJob("job-x", 1, 12, [4]);
    await whenGameListsSaved();
    expect(last(saves())?.allowDestructive).toBe(false);
    expect(last(saves())?.lists.recentJobs).toEqual([expect.objectContaining({ raw: "job-x" })]);
    removeRecentJob("job-x");
    await whenGameListsSaved();
    expect(last(saves())).toMatchObject({ allowDestructive: true, lists: { recentJobs: [] } });
  });

  it("merges both sides on hydration: backend order first, VIPs joined by link, newest recents win", async () => {
    put(FAV, [
      { placeId: 1, name: "Local one", iconUrl: null, addedAt: 1, vipServers: [{ id: "l1", name: "L", link: "vip:LOCAL" }] },
      { placeId: 3, name: "Only local", iconUrl: null, addedAt: 3 },
    ]);
    put(RECENT, [{ placeId: 7, name: "Seven", iconUrl: null, lastPlayed: 50 }]);
    put(JOBS, [{ kind: "job", raw: "j", placeId: null, lastUsed: 10, userIds: [2] }]);
    backend = (cmd) =>
      cmd === "get_game_lists"
        ? {
            favorites: [
              { placeId: 2, name: "Only remote", iconUrl: null, addedAt: 2 },
              { placeId: 1, name: "Remote one", iconUrl: null, addedAt: 1, vipServers: [{ id: "r1", name: "R", link: "vip:REMOTE" }] },
            ],
            recentGames: [{ placeId: 7, name: "Seven old", iconUrl: null, lastPlayed: 5 }],
            recentJobs: [{ kind: "job", raw: "j", placeId: 99, lastUsed: 20, userIds: [1] }],
          }
        : undefined;
    const changed = vi.fn();
    const stop = subscribeGameLists(changed);
    await hydrateGameLists();
    stop();
    await whenGameListsSaved();

    const favorites = stored(FAV) as FavoriteGame[];
    expect(favorites.map((f) => f.placeId)).toEqual([2, 1, 3]);
    expect(favorites[1].name).toBe("Remote one");
    expect(favorites[1].vipServers?.map((v) => v.link)).toEqual(["vip:REMOTE", "vip:LOCAL"]);
    expect(stored(RECENT)).toEqual([{ placeId: 7, name: "Seven", iconUrl: null, lastPlayed: 50 }]);
    expect(stored(JOBS)).toEqual([{ kind: "job", raw: "j", placeId: 99, lastUsed: 20, userIds: [1, 2] }]);
    expect(changed).toHaveBeenCalled();
    expect(last(saves())?.lists.favorites).toEqual(favorites);
  });

  it("keeps an unreadable local list aside in `<key>.corrupt` and takes the backend's", async () => {
    put(FAV, "{{oops");
    backend = (cmd) =>
      cmd === "get_game_lists"
        ? { favorites: [{ placeId: 5, name: "Five", iconUrl: null, addedAt: 1 }], recentGames: [], recentJobs: [] }
        : undefined;
    await hydrateGameLists();
    expect(localStorage.getItem(`${FAV}.corrupt`)).toBe("{{oops");
    expect(stored(FAV)).toEqual([{ placeId: 5, name: "Five", iconUrl: null, addedAt: 1 }]);
  });

  it("writes nothing and keeps the mirror off when the backend file cannot be read", async () => {
    put(FAV, [{ placeId: 1, name: "One", iconUrl: null, addedAt: 1 }]);
    backend = (cmd) => {
      if (cmd === "get_game_lists") throw new Error("unreadable RAMGameLists.json");
      return undefined;
    };
    await hydrateGameLists();
    addRecentJob("job", 1, 12, [1]);
    await whenGameListsSaved();
    expect(saves()).toEqual([]);
    expect(stored(FAV)).toEqual([{ placeId: 1, name: "One", iconUrl: null, addedAt: 1 }]);
  });

  it("hydrates again after a backup restore, and pausing stops the mirror until then", async () => {
    let file: unknown = { favorites: [], recentGames: [], recentJobs: [] };
    backend = (cmd) => (cmd === "get_game_lists" ? file : undefined);
    const stop = startGameListsSync();
    await vi.waitFor(() => expect(invokeMock.mock.calls.some((c) => c[0] === "get_game_lists")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));

    await pauseGameListsMirror();
    addRecentJob("paused", 1, 12, [1]);
    await whenGameListsSaved();
    expect(saves()).toEqual([]);

    file = { favorites: [{ placeId: 8, name: "Restored", iconUrl: null, addedAt: 1 }], recentGames: [], recentJobs: [] };
    emitTauriEvent("backup-restored", null);
    await vi.waitFor(() => expect((stored(FAV) as FavoriteGame[]).map((f) => f.placeId)).toEqual([8]));
    stop();
  });

  it("merges lists the documented way", () => {
    expect(
      mergeFavorites(
        [{ placeId: 1, name: "P", privateServer: "vip:OLD" }],
        [{ placeId: 1, name: "S", vipServers: [{ id: "x", name: "N", link: " vip:NEW " }] }, "loose"]
      )
    ).toEqual([
      {
        placeId: 1,
        name: "P",
        privateServer: undefined,
        vipServers: [
          { id: "legacy-vip:OLD", name: "VIP", link: "vip:OLD" },
          { id: "x", name: "N", link: " vip:NEW " },
        ],
      },
      "loose",
    ]);
    expect(
      mergeRecentGames(
        [{ placeId: 1, lastPlayed: 1 }, { placeId: 2, lastPlayed: 9 }],
        [{ placeId: 1, lastPlayed: 5 }, { placeId: 3, lastPlayed: 7 }, { placeId: 4, lastPlayed: 6 }]
      )
    ).toEqual([
      { placeId: 2, lastPlayed: 9 },
      { placeId: 3, lastPlayed: 7 },
      { placeId: 4, lastPlayed: 6 },
    ]);
    expect(
      mergeRecentJobs(
        [{ raw: "a", lastUsed: 1, placeId: 5, userIds: [3] }],
        [{ raw: "a", lastUsed: 2, placeId: null, userIds: [1, 3] }]
      )
    ).toEqual([{ raw: "a", lastUsed: 2, placeId: 5, userIds: [1, 3] }]);
  });
});
