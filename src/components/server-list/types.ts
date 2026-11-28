/**
 * Server List data layer: the shapes the dialog and the Choose Game screen pass
 * around, the parsers for what people paste in the Place ID / Job ID fields,
 * and the read-change-write helpers for the three saved lists (favorites with
 * their VIP servers, recent games, recent servers).
 *
 * Where the lists live and how they reach `RAMGameLists.json` is
 * `gameListsSync.ts`. This module only decides *what* gets written:
 * - every screen change starts from the list saved **now** (never from a copy a
 *   screen kept around);
 * - an unreadable list is never overwritten;
 * - a favorite or a VIP only disappears when the user asked for it
 *   (`userDelete`), because a lost private-server link cannot be recovered.
 */
import { invoke } from "@tauri-apps/api/core";
import { readStoredList, writeStoredList, type GameListWriteOptions } from "./gameListsSync";

// ── shapes ───────────────────────────────────────────────────────────────────

/** The four tabs of the Server List dialog. */
export type TabId = "servers" | "games" | "favorites" | "recent";

/** One row of `get_servers`. */
export interface ServerData {
  id: string;
  maxPlayers: number;
  playing: number;
  playerTokens: string[];
  fps: number;
  ping: number | null;
  name: string | null;
  vipServerId: number | null;
  accessCode: string | null;
}

export interface ServersResponse {
  data: ServerData[];
  nextPageCursor: string | null;
}

export interface PlaceDetails {
  placeId: number;
  universeId: number;
  name: string;
  description: string;
  sourceName: string;
  sourceDescription: string;
  url: string;
}

export interface GameEntry {
  placeId: number;
  name: string;
  playerCount: number;
  likeRatio: number | null;
  iconUrl: string | null;
  universeId?: number;
}

/** A private server saved under a favorite; `link` is kept exactly as pasted (trimmed). */
export interface VipServer {
  id: string;
  name: string;
  link: string;
}

export interface FavoriteGame {
  placeId: number;
  name: string;
  iconUrl: string | null;
  addedAt: number;
  /** Old format: a single private server link, before `vipServers` existed. */
  privateServer?: string;
  vipServers?: VipServer[];
}

export interface RecentGame {
  placeId: number;
  name: string;
  iconUrl: string | null;
  lastPlayed: number;
}

/** Region cell state of the dialog's server table (not the root `ServerRegion`). */
export interface ServerRegion {
  region: string;
  loading: boolean;
}

export type RecentJobKind = "vip" | "link" | "job";

export type RecentJobEntry = {
  kind: RecentJobKind;
  /** The target as the launch used it: a public Job ID or `vip:<code>`. */
  raw: string;
  placeId: number | null;
  lastUsed: number;
  /** Accounts that joined through it, sorted, no repeats. */
  userIds: number[];
};

// ── what people paste ────────────────────────────────────────────────────────

function asPlaceId(digits: string): number | null {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * The Place ID inside what was typed or pasted: a bare number, a game link
 * (`/games/<id>/...`) or a `placeId=<id>` parameter. Digits are never glued
 * together from different parts of a link (a private server code is not part
 * of the place), and a link without a place gives `null`.
 */
export function parsePlaceIdInput(text: string): number | null {
  const input = text.trim();
  if (input === "") return null;
  if (/^\d+$/.test(input)) return asPlaceId(input);
  const fromPath = input.match(/\/games\/(\d+)/i);
  if (fromPath) return asPlaceId(fromPath[1]);
  const fromQuery = input.match(/[?&#/]placeid=(\d+)/i);
  if (fromQuery) return asPlaceId(fromQuery[1]);
  return null;
}

/** Whether the text is a link (so the field can point to the Follow tab instead of failing silently). */
export function looksLikeJoinLink(text: string): boolean {
  const input = text.trim();
  if (/^[a-z]+:\/\//i.test(input)) return true;
  const lower = input.toLowerCase();
  return lower.includes("roblox.com") || lower.includes("ro.blox.com") || lower.startsWith("www.");
}

/** A fresh id for a saved VIP server. */
export function makeVipId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** How many entries a list keeps: at least one, whatever the setting says. */
function keepAtMost(limit: number): number {
  return Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── favorites ────────────────────────────────────────────────────────────────

/**
 * Gives every favorite a `vipServers` list. A favorite from the old format
 * (`privateServer` only) shows its link as one VIP whose id depends only on
 * the game, so editing or removing it finds the same entry on the next read.
 */
function withVipList(favorite: FavoriteGame): FavoriteGame {
  if (Array.isArray(favorite.vipServers)) return favorite;
  const legacyLink = typeof favorite.privateServer === "string" ? favorite.privateServer : "";
  return {
    ...favorite,
    vipServers: legacyLink ? [{ id: `legacy-${favorite.placeId}`, name: "VIP", link: legacyLink }] : [],
  };
}

function readFavorites(): FavoriteGame[] | null {
  const read = readStoredList("favorites");
  if (!read.ok) return null;
  return read.list.filter(isRecord).map((item) => withVipList(item as unknown as FavoriteGame));
}

/** The favorites to show. An unreadable list shows as empty and is left alone. */
export function loadFavorites(): FavoriteGame[] {
  return readFavorites() ?? [];
}

/** Writes the whole list without any check (seeding and tests). */
export function saveFavorites(list: FavoriteGame[], opts: GameListWriteOptions = {}): void {
  writeStoredList("favorites", list, opts);
}

/** Every saved VIP as a `placeId + link` key. */
function vipKeys(list: FavoriteGame[]): Set<string> {
  const keys = new Set<string>();
  for (const favorite of list.map(withVipList)) {
    for (const vip of favorite.vipServers ?? []) keys.add(`${favorite.placeId}|${(vip.link ?? "").trim()}`);
  }
  return keys;
}

/** What `next` no longer has from `before`: favorites (by place) and VIPs (by link). */
function dropsSomething(before: FavoriteGame[], next: FavoriteGame[]): boolean {
  const nextPlaces = new Set(next.map((f) => f.placeId));
  if (before.some((f) => !nextPlaces.has(f.placeId))) return true;
  const nextVips = vipKeys(next);
  for (const key of vipKeys(before)) if (!nextVips.has(key)) return true;
  return false;
}

/**
 * The only way screens change favorites: reads the list saved right now,
 * hands `change` a copy and writes the result. Returns `null` without writing
 * when the saved list is unreadable, or when the result would lose a favorite
 * or a VIP and the user did not ask for a delete.
 */
export function updateFavorites(
  change: (current: FavoriteGame[]) => FavoriteGame[],
  opts: GameListWriteOptions = {}
): FavoriteGame[] | null {
  const current = readFavorites();
  if (current === null) {
    console.error("[favorites] the saved list is unreadable; nothing was written");
    return null;
  }
  const draft = current.map((f) => ({ ...f, vipServers: [...(f.vipServers ?? [])] }));
  const next = change(draft);
  if (!opts.userDelete && dropsSomething(current, next)) {
    console.error("[favorites] refused a change that would drop a favorite or a VIP server");
    return null;
  }
  writeStoredList("favorites", next, opts);
  return next;
}

// ── recent games ─────────────────────────────────────────────────────────────

function readRecentGames(): RecentGame[] | null {
  const read = readStoredList("recentGames");
  if (!read.ok) return null;
  return read.list.filter(isRecord) as unknown as RecentGame[];
}

export function loadRecentGames(): RecentGame[] {
  return readRecentGames() ?? [];
}

export function saveRecentGames(list: RecentGame[], opts: GameListWriteOptions = {}): void {
  writeStoredList("recentGames", list, opts);
}

/** Read-change-write on the recent games; `null` (nothing written) when the list is unreadable. */
export function updateRecentGames(
  change: (current: RecentGame[]) => RecentGame[],
  opts: GameListWriteOptions = {}
): RecentGame[] | null {
  const current = readRecentGames();
  if (current === null) {
    console.error("[recent games] the saved list is unreadable; nothing was written");
    return null;
  }
  const next = change([...current]);
  writeStoredList("recentGames", next, opts);
  return next;
}

/** Puts a game on top (stamped now), without repeating its place, cut at `maxCount`. */
export function addRecentGame(game: RecentGame, maxCount: number): void {
  updateRecentGames((list) =>
    [{ ...game, lastPlayed: Date.now() }, ...list.filter((g) => g.placeId !== game.placeId)].slice(
      0,
      keepAtMost(maxCount)
    )
  );
}

interface GameInfoPayload {
  placeId?: number;
  universeId?: number | null;
  name?: string | null;
  iconUrl?: string | null;
}

/** Name and icon of a place in one backend call; a failure means "nothing found". */
async function lookUpGame(placeId: number, userId: number | null): Promise<{ name: string | null; iconUrl: string | null }> {
  let info: GameInfoPayload | null = null;
  try {
    info = await invoke<GameInfoPayload | null>("batched_get_game_info", { placeId, userId });
  } catch {
    info = null;
  }
  const name = typeof info?.name === "string" && info.name.trim() !== "" ? info.name.trim() : null;
  const iconUrl = typeof info?.iconUrl === "string" && info.iconUrl !== "" ? info.iconUrl : null;
  return { name, iconUrl };
}

/**
 * Records a launched place at once (with the place number as a temporary name
 * when nothing better is known) and then fills in what is missing with one
 * `batched_get_game_info` call. The fill only touches that entry, and only if
 * it is still in the list.
 */
export async function recordRecentGame(
  placeId: number,
  userId: number | null,
  maxCount: number,
  opts: { name?: string; iconUrl?: string | null } = {}
): Promise<void> {
  if (!placeId || !(placeId > 0)) return;
  const placeholder = String(placeId);
  const saved = loadRecentGames().find((g) => g.placeId === placeId);
  const given = opts.name?.trim();
  const name = given ? given : saved?.name && saved.name !== placeholder ? saved.name : placeholder;
  const iconUrl = opts.iconUrl ?? saved?.iconUrl ?? null;
  addRecentGame({ placeId, name, iconUrl, lastPlayed: 0 }, maxCount);

  if (name !== placeholder && iconUrl) return;
  const found = await lookUpGame(placeId, userId);
  const nextName = name === placeholder && found.name ? found.name : name;
  const nextIcon = iconUrl ?? found.iconUrl;
  if (nextName === name && nextIcon === iconUrl) return;
  if (!loadRecentGames().some((g) => g.placeId === placeId)) return;
  updateRecentGames((list) =>
    list.map((g) => (g.placeId === placeId ? { ...g, name: nextName, iconUrl: nextIcon } : g))
  );
}

/**
 * The name and icon a recent game is still missing, or `null` when nothing is
 * missing or nothing new was found (then no IPC happens, or nothing changes).
 */
export async function resolveRecentGame(game: RecentGame, userId: number | null): Promise<RecentGame | null> {
  const missingName = !game.name || game.name === String(game.placeId);
  const missingIcon = !game.iconUrl;
  if (!missingName && !missingIcon) return null;
  const found = await lookUpGame(game.placeId, userId);
  const name = missingName && found.name ? found.name : game.name;
  const iconUrl = missingIcon && found.iconUrl ? found.iconUrl : game.iconUrl;
  if (name === game.name && iconUrl === game.iconUrl) return null;
  return { ...game, name, iconUrl };
}

// ── recent servers ───────────────────────────────────────────────────────────

const CODE_PARAM = /(?:^|[?&#/;])(?:privateServerLinkCode|linkCode|code)=[^&#\s]/i;

/**
 * What a Job ID field holds: a `vip:<code>`, a private-server or share link
 * (spotted by its code parameter, also when the link is percent-encoded inside
 * another link, up to three layers), or a public Job ID.
 */
export function classifyJobInput(value: string): RecentJobKind {
  const trimmed = value.trim();
  if (/^vip:\s*\S/i.test(trimmed)) return "vip";
  let text = trimmed;
  for (let layer = 0; layer <= 3; layer++) {
    if (CODE_PARAM.test(text)) return "link";
    if (layer === 3) break;
    let decoded: string;
    try {
      decoded = decodeURIComponent(text);
    } catch {
      break;
    }
    if (decoded === text) break;
    text = decoded;
  }
  return "job";
}

function readRecentJobs(): RecentJobEntry[] | null {
  const read = readStoredList("recentJobs");
  if (!read.ok) return null;
  return read.list.filter(isRecord) as unknown as RecentJobEntry[];
}

export function loadRecentJobs(): Array<RecentJobEntry> {
  return readRecentJobs() ?? [];
}

export function saveRecentJobs(list: RecentJobEntry[], opts: GameListWriteOptions = {}): void {
  writeStoredList("recentJobs", list, opts);
}

/** Read-change-write on the recent servers; `null` (nothing written) when the list is unreadable. */
export function updateRecentJobs(
  change: (current: RecentJobEntry[]) => RecentJobEntry[],
  opts: GameListWriteOptions = {}
): RecentJobEntry[] | null {
  const current = readRecentJobs();
  if (current === null) {
    console.error("[recent servers] the saved list is unreadable; nothing was written");
    return null;
  }
  const next = change([...current]);
  writeStoredList("recentJobs", next, opts);
  return next;
}

/**
 * Remembers a server the launch used: on top, stamped now, with the accounts
 * that used it added to the ones already known. A place already known is kept
 * when the new launch did not say which place it was.
 */
export function addRecentJob(raw: string, placeId: number | null, maxCount: number, userIds: number[]): void {
  const target = raw.trim();
  if (target === "") return;
  updateRecentJobs((list) => {
    const previous = list.find((e) => e.raw === target);
    const accounts = new Set<number>();
    for (const id of previous?.userIds ?? []) if (Number.isFinite(id)) accounts.add(id);
    for (const id of userIds) if (Number.isFinite(id)) accounts.add(id);
    const fresh: RecentJobEntry = {
      kind: classifyJobInput(target),
      raw: target,
      placeId: placeId ?? previous?.placeId ?? null,
      lastUsed: Date.now(),
      userIds: [...accounts].sort((a, b) => a - b),
    };
    return [fresh, ...list.filter((e) => e.raw !== target)].slice(0, keepAtMost(maxCount));
  });
}

/**
 * Public servers are shown to everyone; a private target only to an account
 * that used it — a private code is not something to hand to every account.
 */
export function visibleRecentJobs(entries: RecentJobEntry[], userId: number | null): RecentJobEntry[] {
  return entries.filter((entry) => {
    const kind = entry.kind ?? classifyJobInput(entry.raw ?? "");
    if (kind === "job") return true;
    return userId !== null && (entry.userIds ?? []).includes(userId);
  });
}

/** Deletes one recent server (the user asked for it). */
export function removeRecentJob(raw: string): void {
  updateRecentJobs((list) => list.filter((e) => e.raw !== raw), { userDelete: true });
}
