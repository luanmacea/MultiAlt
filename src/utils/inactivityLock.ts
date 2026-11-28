/**
 * Trancar o app por inatividade (ideia 27). Desligado por padrão e só com
 * senha do app: sem senha não há o que digitar para destrancar.
 *
 * Trancar é **só a tela**: o app continua montado por baixo (Scripts, AFK,
 * reconexão, Auto Rejoin seguem rodando) e destrancar só confere a senha
 * (`verify_app_password`), sem reler as contas.
 */

export const LOCK_MINUTES_DEFAULT = 10;
export const LOCK_MINUTES_MIN = 1;
export const LOCK_MINUTES_MAX = 240;

/** O valor do INI vira um número de minutos dentro dos limites. */
export function normalizeLockMinutes(raw: string | number | undefined | null): number {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return LOCK_MINUTES_DEFAULT;
  return Math.min(LOCK_MINUTES_MAX, Math.max(LOCK_MINUTES_MIN, Math.round(n)));
}

/** A opção vale agora? Ligada no INI **e** com senha do app. */
export function inactivityLockActive(settingValue: string | undefined, hasAppPassword: boolean | null): boolean {
  return settingValue === "true" && hasAppPassword === true;
}

/** Já passou tempo demais desde a última interação na janela? */
export function idleLongEnough(lastActivityMs: number, nowMs: number, minutes: number): boolean {
  return nowMs - lastActivityMs >= normalizeLockMinutes(minutes) * 60_000;
}

type Translate = (text: string, options?: Record<string, unknown>) => string;

/**
 * Os segundos de espera que o `verify_app_password` mandou ("Wait N seconds"),
 * ou `null` quando o erro é outro. O backend arredonda para baixo e nunca
 * manda menos de 1.
 */
export function lockWaitSeconds(error: string): number | null {
  const wait = /Wait (\d+) seconds?/.exec(error);
  return wait ? Number(wait[1]) : null;
}

/**
 * O aviso de espera na língua da tela. Duas frases em vez de plural do i18next
 * porque o catálogo não usa sufixos `_one`/`_other`; com 1 vai a do singular.
 */
export function lockWaitText(seconds: number, t: Translate): string {
  if (seconds === 1) return t("Too many wrong passwords. Wait 1 second and try again.");
  return t("Too many wrong passwords. Wait {{seconds}} seconds and try again.", { seconds });
}

/** O erro do `verify_app_password` (em inglês, do backend) na língua da tela. */
export function lockErrorText(error: string, t: Translate): string {
  if (error.includes("Wrong password")) return t("Wrong password.");
  const wait = lockWaitSeconds(error);
  if (wait !== null) return lockWaitText(wait, t);
  return error;
}
