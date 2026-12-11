/**
 * Erros em palavras simples na página Debug (lote de referência,
 * item 11: "só os erros precisam ser especialmente simples de entender").
 *
 * Lê a chave da linha (a frase inglesa do `log_msg!` do backend) e, nas chaves
 * genéricas com `{{error}}`, o texto de fora que veio junto. Devolve uma frase
 * sem jargão e o que fazer — em inglês, como o resto do log, porque vai junto
 * na cópia para o suporte. Chave desconhecida → `null` (a linha fica como veio).
 *
 * As chaves de autenticação são só lidas aqui; se uma frase mudar em
 * `launch_shared.rs`/`launch_retry.rs`, o teste desta tabela continua passando
 * mas a ajuda some: reconferir ao mexer nelas. Ver docs/features/console.md.
 */
export interface ErrorHelp {
  plain: string;
  whatToDo: string;
}

const SUPPORT = "If it keeps happening, copy this log and send it to support.";

const EXPIRED: ErrorHelp = {
  plain: "The saved sign-in for this account has expired.",
  whatToDo: "Sign in to the account again (right-click it › Re-login), then press Play.",
};

function expiredSignIn(message: string): boolean {
  return /\b401\b|unauthori[sz]ed|cookie (?:is )?invalid|invalid cookie|expired/i.test(message);
}

type Rule = (message: string) => ErrorHelp;

const BY_KEY: Record<string, Rule> = {
  "Authentication ticket failed: {{error}}": (message) =>
    expiredSignIn(message)
      ? EXPIRED
      : {
          plain: "Roblox did not let this account into the game.",
          whatToDo: `Open the account in the browser to see if Roblox asks for something, then try again. ${SUPPORT}`,
        },
  "Roblox still refuses the ticket (403) after a fresh token. Open the account in the browser to check it, then try again.":
    () => ({
      plain: "Roblox still won't let this account in, even after a second try.",
      whatToDo: "Open the account in the browser to see what Roblox says (a check, a ban or a locked account), then try again.",
    }),
  "Roblox did not accept the captured session: {{error}}": () => ({
    plain: "The sign-in from the browser did not work.",
    whatToDo: "Sign in to the account again. Nothing was saved, so the account is as it was before.",
  }),
  "Could not open the client: {{error}}": (message) => {
    if (/multi roblox|singleton|mutex/i.test(message)) {
      return {
        plain: "A Roblox window that MultiAlt can't unlock is stopping more accounts from opening.",
        whatToDo: "Close the extra Roblox windows (or the other tool that opened them), then press Play again.",
      };
    }
    if (/not found|download|no such file|cannot find|missing/i.test(message)) {
      return {
        plain: "The Roblox game files are missing or did not finish downloading.",
        whatToDo: "Check your internet connection and press Play again: MultiAlt downloads Roblox by itself.",
      };
    }
    return {
      plain: "The Roblox window could not be opened.",
      whatToDo: `Press Play again. ${SUPPORT}`,
    };
  },
  "{{name}} has no build of the current Roblox version, so this account opens with the regular Roblox build. Open {{name}} once to update it.":
    () => ({
      plain: "The Roblox version picked for this account is out of date, so the regular Roblox opened instead.",
      whatToDo: "Nothing to do to play now. To use that version again, update it in Settings › Versions.",
    }),
  "Cycle failed: {{reason}}": () => ({
    plain: "Auto Rejoin could not get this account back into the game this time.",
    whatToDo: "Nothing to do yet: Auto Rejoin tries again by itself.",
  }),
  "Stopped trying after {{attempts}} attempts in a row (retry limit {{limit}}). Use Restart loop to try again: {{reason}}":
    () => ({
      plain: "Auto Rejoin gave up on this account after several failed tries in a row.",
      whatToDo: `Press Restart loop on the Auto Rejoin screen. ${SUPPORT}`,
    }),
};

export function errorHelp(line: { key?: string | null; message: string }): ErrorHelp | null {
  if (!line.key) return null;
  const rule = BY_KEY[line.key];
  return rule ? rule(line.message ?? "") : null;
}
