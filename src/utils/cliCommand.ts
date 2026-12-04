/**
 * Achar a conta e o preset que a linha de comando nomeou
 * (docs/features/command-line.md). A comparação ignora maiúsculas e espaços nas
 * pontas; a conta pode vir pelo apelido, pelo nome de usuário ou pelo user id.
 */

export type CliCommand =
  | { kind: "launch"; account: string; placeId?: number | null }
  | { kind: "preset"; name: string }
  | { kind: "join"; link: string; account?: string | null };

interface NamedAccount {
  UserID: number;
  Username: string;
  Alias?: string;
}

const norm = (value: string | undefined | null) => (value ?? "").trim().toLowerCase();

/**
 * Primeiro o apelido ou o usuário exatos; só então o user id. Dois nomes
 * iguais em contas diferentes não escolhem uma ao acaso: devolve `null` (a
 * tela avisa que nenhuma conta serve) para a linha de comando nunca abrir a
 * conta errada.
 */
export function findAccountForCli<T extends NamedAccount>(accounts: T[], wanted: string): T | null {
  const key = norm(wanted);
  if (!key) return null;
  const byName = accounts.filter((a) => norm(a.Alias) === key || norm(a.Username) === key);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return null;
  if (/^\d+$/.test(key)) {
    const byId = accounts.filter((a) => String(a.UserID) === key);
    if (byId.length === 1) return byId[0];
  }
  return null;
}

/** Preset pelo nome, sem diferença de maiúsculas; nomes repetidos não escolhem um. */
export function findPresetForCli<T extends { name: string }>(presets: T[], wanted: string): T | null {
  const key = norm(wanted);
  if (!key) return null;
  const matches = presets.filter((p) => norm(p.name) === key);
  return matches.length === 1 ? matches[0] : null;
}
