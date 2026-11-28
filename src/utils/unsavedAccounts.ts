/**
 * Frase do backend quando o criador de contas ou o gerador nem começa porque as
 * contas não podem ser gravadas agora (`NEW_ACCOUNTS_CANNOT_BE_SAVED` em
 * src-tauri/src/data/accounts/rescue.rs — o teste lê a constante do Rust).
 * Vem em inglês; aqui vira a língua da tela, mesmo dentro de um texto maior.
 */
export const NEW_ACCOUNTS_CANNOT_BE_SAVED =
  "Account creation failed to start: new accounts can't be saved right now. Restart the app, then try again.";

export function newAccountsBlockedText(error: unknown, t: (text: string) => string): string {
  const text = String(error ?? "");
  return text.includes(NEW_ACCOUNTS_CANNOT_BE_SAVED)
    ? text.replace(
        NEW_ACCOUNTS_CANNOT_BE_SAVED,
        // Literal (não a constante) para o extrator de chaves achar o uso; o teste confere que são iguais.
        t("Account creation failed to start: new accounts can't be saved right now. Restart the app, then try again."),
      )
    : text;
}
