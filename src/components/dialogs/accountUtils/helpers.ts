import { proRequiredFeature } from "../../../pro/catalog";
import { openUpgradeDialog } from "../../../pro/upgradeDialogState";

/**
 * Funções puras e ajudantes do Account Utilities. Nada aqui fala com o
 * backend: o que entra e o que sai é texto, número ou função de tradução.
 */

/** As abas do diálogo, na ordem em que aparecem. */
export type AccountUtilsTab = "profile" | "security" | "social" | "avatar" | "places";

export const ACCOUNT_UTILS_TABS: readonly AccountUtilsTab[] = ["profile", "security", "social", "avatar", "places"];

/** Tradução mínima: serve tanto o `useTr()` quanto um dublê `(s) => s`. */
type Translate = (text: string) => string;

/** Um número inteiro positivo e seguro, ou `null`. */
function positiveSafeInteger(digits: string): number | null {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Tira o Universe ID do que a pessoa colou: o número puro, um link com
 * `universeId=N` (depois de `?`, `&`, `#` ou `/`, sem diferenciar caixa) ou o
 * link do painel de criação (`/experiences/N`). Qualquer outra coisa é `null`.
 */
export function parseUniverseIdInput(text: string): number | null {
  const input = text.trim();
  if (!input) return null;
  if (/^\d+$/.test(input)) return positiveSafeInteger(input);

  const fromQuery = /[?&#/]universeid=(\d+)/i.exec(input);
  if (fromQuery) return positiveSafeInteger(fromQuery[1]);

  const fromPath = /\/experiences\/(\d+)/i.exec(input);
  if (fromPath) return positiveSafeInteger(fromPath[1]);

  return null;
}

/**
 * Confere o JSON de avatar digitado. Devolve a frase do problema, já
 * traduzida, ou `""` quando está tudo certo (texto em branco também está: não
 * há o que corrigir). A mensagem do motor do JavaScript nunca chega à tela.
 */
export function validateAvatarJson(text: string, t: Translate): string {
  if (!text.trim()) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return t("That is not valid JSON — check the commas, braces and quotes.");
  }
  const hasAssets =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Array.isArray((parsed as { assets?: unknown }).assets);
  if (!hasAssets) {
    return t('Expected an object with an "assets" array, like {"assets":[{"id":12345}]}.');
  }
  return "";
}

/** O toast padrão de uma ação que falhou. */
export function errorToastText(error: unknown, t: (text: string, options?: Record<string, unknown>) => string): string {
  return t("Error: {{error}}", { error: String(error) });
}

/**
 * O comando recusou por falta de PRO (build PRO sem key válida)? Abre o diálogo
 * do upgrade e devolve `true`: quem chamou mostra a seção travada, não o erro cru.
 */
export function handleProRefusal(error: unknown): boolean {
  const feature = proRequiredFeature(error);
  if (!feature) return false;
  openUpgradeDialog(feature);
  return true;
}
