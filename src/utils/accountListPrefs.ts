import { isMainAccount, type Account } from "../types";

/**
 * Preferências só de tela da lista de contas (lote RAM+, onda 1;
 * docs/features/ui-layout.md, "Fixar, trancar e conta principal"):
 *
 * - **Fixar no topo** (`General.PinnedAccounts`, ids em JSON): a conta aparece
 *   primeiro no grupo dela. Só visual — a ordem de launch continua a da lista
 *   (`accounts`/`selectedAccounts`), que nada aqui muda.
 * - **Trancar grupo** (`General.LockedGroups`, nomes em JSON): a lista não deixa
 *   arrastar, renomear nem remover contas do grupo. Nunca impede launch nem a
 *   ida automática para `moderadas` (que é do backend).
 *
 * Puro: quem lê e grava é o store.
 */

function parseJsonList(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function parsePinnedAccounts(raw: string | null | undefined): Set<number> {
  return new Set(
    parseJsonList(raw).filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
  );
}

export function serializePinnedAccounts(ids: Iterable<number>): string {
  return JSON.stringify([...new Set(ids)]);
}

export function parseLockedGroups(raw: string | null | undefined): Set<string> {
  return new Set(parseJsonList(raw).filter((key): key is string => typeof key === "string" && key.length > 0));
}

export function serializeLockedGroups(keys: Iterable<string>): string {
  return JSON.stringify([...new Set(keys)]);
}

/** As fixadas primeiro, cada metade na ordem em que veio (partição estável). */
export function pinnedFirst<T extends Pick<Account, "UserID">>(accounts: T[], pinned: ReadonlySet<number>): T[] {
  if (pinned.size === 0) return accounts;
  const top = accounts.filter((a) => pinned.has(a.UserID));
  if (top.length === 0) return accounts;
  return [...top, ...accounts.filter((a) => !pinned.has(a.UserID))];
}

/**
 * Um grupo trancado que a ação tocaria: o de alguma das contas ou o destino.
 * `null` = pode seguir. O grupo implícito da lista sem cabeçalho (`__all__`)
 * nunca tranca.
 */
export function lockedGroupIn(
  accounts: Pick<Account, "UserID" | "Group">[],
  userIds: Iterable<number>,
  locked: ReadonlySet<string>,
  target?: string | null
): string | null {
  if (locked.size === 0) return null;
  if (target && target !== "__all__" && locked.has(target)) return target;
  const ids = new Set(userIds);
  for (const account of accounts) {
    if (!ids.has(account.UserID)) continue;
    const key = account.Group || "Default";
    if (locked.has(key)) return key;
  }
  return null;
}

/** A conta principal entre `userIds`, se estiver. */
export function mainAccountAmong<T extends Pick<Account, "UserID" | "Fields">>(
  accounts: T[],
  userIds: Iterable<number>
): T | null {
  const ids = new Set(userIds);
  return accounts.find((a) => ids.has(a.UserID) && isMainAccount(a)) ?? null;
}

/**
 * O que estava ligado antes do modo streamer (`General.StreamerModeBefore`),
 * para devolver ao desligar — mesmo se o app fechou no meio.
 */
export interface StreamerBefore {
  names: boolean;
  capture: boolean;
}

export function parseStreamerBefore(raw: string | null | undefined): StreamerBefore | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StreamerBefore> | null;
    if (!parsed || typeof parsed !== "object") return null;
    return { names: parsed.names === true, capture: parsed.capture === true };
  } catch {
    return null;
  }
}

/**
 * O passo de ligar/desligar o modo streamer. Ligar guarda o de agora e liga os
 * dois (a parte de gravação só onde a função vale); desligar devolve o
 * guardado. Sem guardado (arquivo mexido), desligar apaga os dois.
 */
export function streamerModeStep(
  on: boolean,
  now: StreamerBefore,
  saved: StreamerBefore | null,
  captureAllowed: boolean
): { names: boolean; capture: boolean; before: StreamerBefore | null } {
  if (on) {
    return { names: true, capture: captureAllowed ? true : now.capture, before: now };
  }
  const back = saved ?? { names: false, capture: false };
  return { names: back.names, capture: captureAllowed ? back.capture : now.capture, before: null };
}
