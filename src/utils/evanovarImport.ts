/**
 * Importar do evanovar (ideia 52): o gerenciador `evanovar/RobloxAccountManager`
 * guarda as contas em `saved_accounts.json`. Sem criptografia, o arquivo é
 *
 *   { "accounts": { "<username>": { "username", "cookie", "user_id", "password",
 *                                   "note", "cookie_valid", ... } },
 *     "secure_settings": { ... } }
 *
 * (arquivos antigos guardam só o mapa de contas, sem o `accounts` em volta).
 * Com a criptografia ligada lá ele vira `{ "encrypted": true, "data": ... }`,
 * que este app não abre: a pessoa desliga a criptografia no evanovar e exporta
 * de novo.
 *
 * Aqui só se **lê** o arquivo. Cada conta segue pelo caminho de import de
 * sempre (`validate_cookie` → `add_account`), que é quem guarda a senha: só em
 * conta nova, e a do campo do próprio registro — nunca por cima de uma senha já
 * guardada (docs/features/accounts.md, "Senhas").
 */

export const EVANOVAR_FILE_NAME = "saved_accounts.json";

export interface EvanovarAccount {
  username: string;
  password: string;
  cookie: string;
}

export type EvanovarParse =
  | { kind: "accounts"; accounts: EvanovarAccount[]; skippedWithoutCookie: number }
  | { kind: "encrypted" }
  | { kind: "invalid" };

/** O nome que o evanovar dá ao arquivo (com o `.bak` que ele deixa ao lado). */
export function isEvanovarFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === EVANOVAR_FILE_NAME || lower === `${EVANOVAR_FILE_NAME}.bak`;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseEvanovarFile(raw: string): EvanovarParse {
  let doc: unknown;
  try {
    doc = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return { kind: "invalid" };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { kind: "invalid" };
  const root = doc as Record<string, unknown>;
  if (root.encrypted === true) return { kind: "encrypted" };

  const map = root.accounts && typeof root.accounts === "object" ? root.accounts : root;
  if (Array.isArray(map)) return { kind: "invalid" };

  const accounts: EvanovarAccount[] = [];
  let skippedWithoutCookie = 0;
  let sawRecord = false;
  for (const [key, record] of Object.entries(map as Record<string, unknown>)) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    sawRecord = true;
    const entry = record as Record<string, unknown>;
    const cookie = text(entry.cookie);
    if (!cookie) {
      skippedWithoutCookie += 1;
      continue;
    }
    accounts.push({ username: text(entry.username) || key.trim(), password: text(entry.password), cookie });
  }
  if (!sawRecord && Object.keys(map as object).length > 0) return { kind: "invalid" };
  return { kind: "accounts", accounts, skippedWithoutCookie };
}
