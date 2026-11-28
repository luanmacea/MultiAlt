/**
 * Onde as contas arrastadas caem na lista inteira (`accounts`, a ordem que o
 * `reorder_accounts` grava). Lógica pura: o store chama, os testes também.
 *
 * O destino é por **identidade**, nunca por índice: `beforeId` é a conta que
 * fica logo depois das soltas (null = fim do grupo). Índice capturado durante o
 * arrasto envelhece se a lista mudar no meio (conta adicionada, recarga), e a
 * conta cairia em outro lugar sem ninguém ver.
 */

type Placeable = { UserID: number; Group?: string };

export interface PlacementResult<T> {
  /** A lista inteira na ordem nova (as não movidas na ordem de antes). */
  next: T[];
  /** Contas que trocaram de grupo (precisam do `update_account`). */
  regrouped: number[];
  /** false = nada mudou (ordem e grupos iguais): não há o que gravar. */
  changed: boolean;
}

const groupOf = (a: Placeable) => a.Group || "Default";

/**
 * Tira `userIds` da lista e as põe juntas, na ordem dada, antes de `beforeId`
 * — ou no fim do grupo `group` quando `beforeId` é null (ou não é desse grupo).
 *
 * `group` null mantém o grupo de cada conta (a lista sem cabeçalhos, em que a
 * pessoa só reordena e trocar de grupo escondido seria uma surpresa).
 */
export function placeAccountsOrder<T extends Placeable>(
  accounts: readonly T[],
  userIds: readonly number[],
  group: string | null,
  beforeId: number | null
): PlacementResult<T> {
  const present = new Set(accounts.map((a) => a.UserID));
  const moving: number[] = [];
  const seen = new Set<number>();
  for (const id of userIds) {
    if (!present.has(id) || seen.has(id)) continue;
    seen.add(id);
    moving.push(id);
  }
  if (moving.length === 0) return { next: [...accounts], regrouped: [], changed: false };

  const byId = new Map(accounts.map((a) => [a.UserID, a] as const));
  const rest = accounts.filter((a) => !seen.has(a.UserID));

  const regrouped: number[] = [];
  const moved = moving.map((id) => {
    const account = byId.get(id)!;
    if (group === null || groupOf(account) === group) return account;
    regrouped.push(id);
    return { ...account, Group: group };
  });

  let at = -1;
  const before = beforeId === null ? undefined : rest.findIndex((a) => a.UserID === beforeId);
  if (before !== undefined && before >= 0 && (group === null || groupOf(rest[before]) === group)) {
    at = before;
  } else if (group === null) {
    at = rest.length;
  } else {
    for (let i = rest.length - 1; i >= 0; i--) {
      if (groupOf(rest[i]) === group) {
        at = i + 1;
        break;
      }
    }
    if (at < 0) {
      // O grupo ficou sem ninguém além das que estão indo (todas dele): elas
      // voltam para onde estava a primeira.
      const first = accounts.findIndex((a) => a.UserID === moving[0]);
      at = accounts.slice(0, first).filter((a) => !seen.has(a.UserID)).length;
    }
  }

  const next = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  const reordered = next.some((a, i) => a.UserID !== accounts[i].UserID);
  return { next, regrouped, changed: reordered || regrouped.length > 0 };
}
