/**
 * Recentes da aba Follow: os últimos links que resolveram e os últimos
 * jogadores procurados, para refazer com um clique.
 *
 * Moram só no `localStorage` (`ram_follow_recents`), como as preferências de
 * tela: é atalho, não dado do usuário. Os favoritos e os servidores recentes
 * têm cópia durável no `RAMGameLists.json`; isto aqui não precisa — perder a
 * lista num reset do WebView custa digitar o nome de novo.
 *
 * Link privado (VIP) só aparece para as contas que já entraram por ele, pelo
 * mesmo motivo de `visibleRecentJobs`: mostrar para outra conta entregaria o
 * servidor privado de uma conta a outra sem o dono pedir.
 */
import type { JoinTargetKind } from "../../types";

export const FOLLOW_RECENTS_KEY = "ram_follow_recents";
export const FOLLOW_RECENT_MAX = 5;

export interface RecentFollowLink {
  /** O texto como foi colado (é o que volta para o campo). */
  raw: string;
  kind: JoinTargetKind;
  placeId: number;
  /** Contas que entraram por este link — o "dono" de um link privado. */
  userIds: number[];
  lastUsed: number;
}

export interface RecentFollowPlayer {
  userId: number;
  username: string;
  displayName: string;
  lastUsed: number;
}

export interface FollowRecents {
  links: RecentFollowLink[];
  players: RecentFollowPlayer[];
}

const KINDS: JoinTargetKind[] = ["invite", "private", "job", "place"];

function isLink(value: unknown): value is RecentFollowLink {
  const v = value as RecentFollowLink;
  return (
    !!v &&
    typeof v.raw === "string" &&
    v.raw.trim() !== "" &&
    KINDS.includes(v.kind) &&
    Number.isSafeInteger(v.placeId) &&
    Array.isArray(v.userIds)
  );
}

function isPlayer(value: unknown): value is RecentFollowPlayer {
  const v = value as RecentFollowPlayer;
  return !!v && typeof v.username === "string" && v.username.trim() !== "" && Number.isSafeInteger(v.userId);
}

/** Lista ilegível (ou storage bloqueado) é lista vazia: só um atalho se perde. */
export function loadFollowRecents(): FollowRecents {
  try {
    const raw = localStorage.getItem(FOLLOW_RECENTS_KEY);
    if (!raw) return { links: [], players: [] };
    const parsed = JSON.parse(raw) as Partial<FollowRecents>;
    return {
      links: Array.isArray(parsed.links) ? parsed.links.filter(isLink).slice(0, FOLLOW_RECENT_MAX) : [],
      players: Array.isArray(parsed.players) ? parsed.players.filter(isPlayer).slice(0, FOLLOW_RECENT_MAX) : [],
    };
  } catch {
    return { links: [], players: [] };
  }
}

function save(next: FollowRecents): FollowRecents {
  try {
    localStorage.setItem(FOLLOW_RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Storage cheio ou bloqueado: a lista fica só nesta sessão da tela.
  }
  return next;
}

/** Guarda o link que acabou de resolver: sem duplicata, o mais novo no topo. */
export function addRecentFollowLink(
  link: { raw: string; kind: JoinTargetKind; placeId: number },
  userIds: number[]
): FollowRecents {
  const raw = link.raw.trim();
  const current = loadFollowRecents();
  if (!raw) return current;
  const existing = current.links.find((l) => l.raw === raw);
  const owners = new Set<number>(existing?.userIds ?? []);
  for (const id of userIds) if (Number.isSafeInteger(id) && id > 0) owners.add(id);
  const entry: RecentFollowLink = {
    raw,
    kind: link.kind,
    placeId: link.placeId,
    userIds: [...owners].sort((a, b) => a - b),
    lastUsed: Date.now(),
  };
  return save({
    ...current,
    links: [entry, ...current.links.filter((l) => l.raw !== raw)].slice(0, FOLLOW_RECENT_MAX),
  });
}

/** Guarda o jogador procurado (o mesmo jogador com outra grafia vira um só). */
export function addRecentFollowPlayer(player: Omit<RecentFollowPlayer, "lastUsed">): FollowRecents {
  const current = loadFollowRecents();
  if (!player.username.trim() || !Number.isSafeInteger(player.userId)) return current;
  const entry: RecentFollowPlayer = { ...player, username: player.username.trim(), lastUsed: Date.now() };
  return save({
    ...current,
    players: [entry, ...current.players.filter((p) => p.userId !== player.userId)].slice(0, FOLLOW_RECENT_MAX),
  });
}

export function clearRecentFollowLinks(): FollowRecents {
  return save({ ...loadFollowRecents(), links: [] });
}

export function clearRecentFollowPlayers(): FollowRecents {
  return save({ ...loadFollowRecents(), players: [] });
}

/**
 * Os links que estas contas podem ver: os públicos sempre; o privado só se
 * alguma das contas selecionadas já entrou por ele.
 */
export function visibleRecentFollowLinks(links: RecentFollowLink[], selectedIds: number[]): RecentFollowLink[] {
  return links.filter((l) => l.kind !== "private" || l.userIds.some((id) => selectedIds.includes(id)));
}
