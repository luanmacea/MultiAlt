import type { AccountFriends } from "../../types";

/**
 * Servidores dos amigos na página do jogo (PRO): quem, entre os amigos online
 * das contas selecionadas, está **neste jogo**, agrupado por servidor.
 *
 * Só dados (sem tela) para poder ser testado sem montar nada. Regras:
 *
 * - "Neste jogo" é presença em jogo (`presenceType` 2) com o `placeId` ou o
 *   `rootPlaceId` do amigo batendo com o place da página ou com o raiz dela —
 *   um amigo num sub-place da mesma experiência conta.
 * - O servidor é do place **do amigo** (`placeId` antes do raiz, a mesma regra
 *   de `friendTarget` na aba Friends): o Job ID de um sub-place pedido pelo
 *   raiz abre em "This experience has ended".
 * - Amigo sem `gameId` está no jogo com o servidor escondido pela privacidade:
 *   vai para `hidden`, não vira um servidor inventado.
 * - Um amigo de várias contas aparece uma vez só (`seenBy` guarda quem o vê).
 * - As contas selecionadas não contam como amigo de si mesmas: alts amigas
 *   entre si apareceriam como "amigo" no servidor em que já estão.
 */

export interface FriendInGame {
  userId: number;
  name: string;
  displayName: string;
  /** As contas selecionadas que têm este amigo, na ordem da seleção. */
  seenBy: number[];
}

export interface FriendServer {
  jobId: string;
  /** O place em que o servidor existe (o do amigo). */
  placeId: number;
  friends: FriendInGame[];
}

export interface FriendServers {
  servers: FriendServer[];
  /** No jogo, mas com o servidor escondido. */
  hidden: FriendInGame[];
}

export interface GamePlaces {
  placeId: number;
  rootPlaceId: number;
}

export function groupFriendServers(
  rows: AccountFriends[],
  game: GamePlaces,
  selected: number[]
): FriendServers {
  const places = new Set([game.placeId, game.rootPlaceId].filter((id) => id > 0));
  if (places.size === 0) return { servers: [], hidden: [] };
  const own = new Set(selected);
  const servers = new Map<string, FriendServer>();
  const hidden = new Map<number, FriendInGame>();
  // Um amigo só entra uma vez, no primeiro servidor (ou na lista escondida) em
  // que foi visto; as outras contas que o veem só entram no `seenBy`.
  const seen = new Map<number, FriendInGame>();

  for (const row of rows) {
    for (const friend of row.friends) {
      if (friend.presenceType !== 2 || own.has(friend.userId)) continue;
      const inGame =
        (friend.placeId !== null && places.has(friend.placeId)) ||
        (friend.rootPlaceId !== null && places.has(friend.rootPlaceId));
      if (!inGame) continue;

      const known = seen.get(friend.userId);
      if (known) {
        if (!known.seenBy.includes(row.userId)) known.seenBy.push(row.userId);
        continue;
      }
      const entry: FriendInGame = {
        userId: friend.userId,
        name: friend.name,
        displayName: friend.displayName,
        seenBy: [row.userId],
      };
      seen.set(friend.userId, entry);

      const placeId = friend.placeId ?? friend.rootPlaceId ?? 0;
      const jobId = (friend.gameId ?? "").trim();
      if (!jobId || placeId <= 0) {
        hidden.set(friend.userId, entry);
        continue;
      }
      const key = `${placeId}|${jobId}`;
      const server = servers.get(key);
      if (server) server.friends.push(entry);
      else servers.set(key, { jobId, placeId, friends: [entry] });
    }
  }

  // Mais amigos primeiro; empate fica na ordem em que apareceram (a da seleção).
  const list = [...servers.values()];
  const order = new Map(list.map((server, index) => [server, index]));
  list.sort((a, b) => b.friends.length - a.friends.length || (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return { servers: list, hidden: [...hidden.values()] };
}

/** Os amigos de cada servidor, pelo Job ID (para marcar o card público). */
export function friendsByJob(servers: FriendServer[]): Map<string, FriendInGame[]> {
  const map = new Map<string, FriendInGame[]>();
  for (const server of servers) {
    map.set(server.jobId, [...(map.get(server.jobId) ?? []), ...server.friends]);
  }
  return map;
}

/**
 * O Job ID curto do card: os oito primeiros caracteres em dois grupos, como o
 * roblox.com mostra ("b0a8-4f25"). O inteiro fica no `title` e na cópia.
 */
export function shortJobId(jobId: string): string {
  const match = /^([0-9a-f]{4})([0-9a-f]{4})-/i.exec(jobId);
  return match ? `${match[1]}-${match[2]}` : jobId;
}
