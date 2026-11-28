import { invoke } from "@tauri-apps/api/core";
import { SessionCache } from "../../utils/sessionCache";
import type { AccountFriends } from "../../types";

/*
 * Os amigos online das contas, compartilhados entre a aba Friends e a página
 * do jogo (servidores dos amigos): o mesmo cache e a mesma rodada no backend.
 * Duas telas perguntando ao mesmo tempo dobrariam as chamadas à API de amigos,
 * cujo rate limit é por IP (todas as contas saem do mesmo).
 */

/** Espaço entre as consultas de cada conta, para não tomar 429 da API. */
export const FRIENDS_REQUEST_DELAY_MS = 1200;

/**
 * Última lista de cada seleção de contas (chave: os ids na ordem da seleção).
 *
 * Sair da aba desmontava tudo, e a volta começava da tela vazia esperando o
 * lote inteiro de novo. Agora a volta mostra esta lista na hora e atualiza por
 * trás — cada conta é trocada quando a resposta dela chega.
 */
export const friendsCache = new SessionCache<AccountFriends[]>();

/** Miniatura de cada amigo já buscada (chave: userId do amigo). */
export const friendAvatarCache = new SessionCache<string>(1000);

/**
 * Uma rodada do lote no backend. Fica registrada enquanto roda para que voltar
 * à aba no meio dela **se junte** à rodada em vez de começar outra — duas
 * rodadas ao mesmo tempo dobrariam as chamadas à API de amigos, cujo rate
 * limit é por IP (todas as contas saem do mesmo).
 */
export interface FriendsRun {
  requestId: number;
  promise: Promise<AccountFriends[]>;
  /** Contas que já voltaram nesta rodada (as outras ainda mostram o cache). */
  arrived: Set<number>;
}

const runningLoads = new SessionCache<FriendsRun>();
let nextRequestId = 1;

export function startOrJoinRun(key: string, ids: number[]): FriendsRun {
  const existing = runningLoads.get(key);
  if (existing) return existing;
  const requestId = nextRequestId++;
  const promise = invoke<AccountFriends[]>("get_online_friends_for_accounts", {
    userIds: ids,
    delayMs: FRIENDS_REQUEST_DELAY_MS,
    requestId,
  }).then((rows) => {
    const list = rows || [];
    friendsCache.set(key, list);
    return list;
  });
  const run: FriendsRun = { requestId, promise, arrived: new Set() };
  runningLoads.set(key, run);
  const settle = () => {
    if (runningLoads.get(key) === run) runningLoads.delete(key);
  };
  promise.then(settle, settle);
  return run;
}
