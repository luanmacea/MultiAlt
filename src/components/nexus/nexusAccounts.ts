/**
 * Adicionar várias contas à lista do Nexus de uma vez (cliente no Discord, 01/12/2026: com 71 contas, digitar uma
 * por uma não dá). O backend continua recebendo uma por vez (`add_nexus_account`); aqui só se monta a lista e se
 * conta o que entrou.
 */

/** Um username do Roblox: 3 a 20 letras, números ou `_`. */
const ROBLOX_USERNAME = /^[A-Za-z0-9_]{3,20}$/;

export interface ParsedUsernames {
  /** Os nomes válidos, sem repetir (o Roblox não diferencia maiúsculas: "Alpha" e "alpha" são a mesma conta). */
  names: string[];
  /**
   * Quantos pedaços não eram username e ficaram de fora. Só a contagem: quem cola uma lista `usuario:senha` não pode
   * ver a senha gravada como nome nem repetida num aviso (auditoria B2, 01/12/2026).
   */
  rejected: number;
}

/**
 * Os nomes de um texto colado: separados por espaço, vírgula, ponto e vírgula ou linha. `known` são os usernames
 * salvos no app: um nome que bate com um deles (sem olhar a caixa) sai com a grafia salva.
 */
export function parseUsernames(text: string, known: readonly string[] = []): ParsedUsernames {
  const spelling = new Map(known.map((name) => [name.toLowerCase(), name]));
  const seen = new Map<string, string>();
  let rejected = 0;
  for (const part of text.split(/[\s,;]+/)) {
    const name = part.trim();
    if (!name) continue;
    if (!ROBLOX_USERNAME.test(name)) {
      rejected++;
      continue;
    }
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, spelling.get(key) ?? name);
  }
  return { names: [...seen.values()], rejected };
}

export interface AddResult {
  added: number;
  /** Já estavam na lista (ou repetidos no pedido). */
  skipped: number;
  /** O primeiro erro de verdade; quem chama mostra. As contas depois dele não foram tentadas. */
  error: string | null;
}

const ALREADY = /already in the control list/i;

/** `listed`: os nomes que já estão na lista; a comparação não olha a caixa, como o Roblox. */
export async function addNexusAccounts(
  usernames: string[],
  listed: Iterable<string>,
  add: (username: string) => Promise<unknown>,
): Promise<AddResult> {
  const known = new Set([...listed].map((name) => name.toLowerCase()));
  let added = 0;
  let skipped = 0;
  for (const name of usernames) {
    const key = name.toLowerCase();
    if (known.has(key)) {
      skipped++;
      continue;
    }
    try {
      await add(name);
      added++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!ALREADY.test(message)) return { added, skipped, error: message };
      skipped++;
    }
    known.add(key);
  }
  return { added, skipped, error: null };
}
