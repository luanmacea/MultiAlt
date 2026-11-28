import { invoke } from "@tauri-apps/api/core";

/**
 * Cópia de credencial (cookie, senha, user:pass) para a área de transferência.
 *
 * A tela **não tem** o cookie nem a senha das contas (auditoria de 19/11/2026,
 * A-03): só manda os ids. No Windows quem copia é o backend
 * (`copy_account_secret`): o texto sai do store dele, vai marcado para **não**
 * entrar no histórico do Win+V nem na nuvem, e é apagado sozinho depois de
 * {@link SECRET_CLEAR_SECONDS} s — só se a pessoa não tiver copiado outra coisa
 * nesse meio-tempo. A credencial nunca passa pelo WebView.
 *
 * Onde o backend não sabe copiar (macOS) ele responde
 * {@link CLIPBOARD_UNSUPPORTED} e a cópia cai no `navigator.clipboard` de
 * sempre, sem limpeza: aí a tela busca a credencial **de uma conta por vez**
 * (`read_account_secret`, que no Windows recusa sempre), copia e não a guarda.
 * Qualquer **outro** erro do Windows (área de transferência ocupada) não cai no
 * caminho sem proteção: vira erro na tela.
 */
export type SecretKind = "cookie" | "password" | "userpass" | "userpasscookie";

export const SECRET_CLEAR_SECONDS = 30;
export const CLIPBOARD_UNSUPPORTED = "CLIPBOARD_UNSUPPORTED";

export interface SecretCopyResult {
  /** Quantas linhas foram copiadas. */
  count: number;
  /** Em quantos segundos o app apaga a área de transferência; `null` = não apaga. */
  clearsInSecs: number | null;
}

/**
 * As linhas a copiar onde o backend não copia, na ordem dos ids. Conta sem o
 * que copiar (linha vazia) fica de fora, como na cópia protegida. Uma leitura
 * recusada derruba a cópia inteira: copiar só uma parte sem avisar seria pior.
 */
async function readSecretLines(userIds: number[], kind: SecretKind): Promise<string[]> {
  const lines: string[] = [];
  for (const userId of userIds) {
    const line = await invoke<string>("read_account_secret", { userId, kind });
    if (typeof line === "string" && line.trim()) lines.push(line);
  }
  return lines;
}

export async function copyAccountSecret(userIds: number[], kind: SecretKind): Promise<SecretCopyResult> {
  try {
    const result = await invoke<SecretCopyResult>("copy_account_secret", { userIds, kind });
    return {
      count: Number(result?.count ?? 0),
      clearsInSecs: result?.clearsInSecs ?? null,
    };
  } catch (e) {
    if (String(e) !== CLIPBOARD_UNSUPPORTED) throw e;
    const lines = await readSecretLines(userIds, kind);
    // Nada a copiar: a área de transferência fica como estava, como no Windows.
    if (lines.length > 0) await navigator.clipboard.writeText(lines.join("\n"));
    return { count: lines.length, clearsInSecs: null };
  }
}
