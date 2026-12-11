// Idioma do sistema só na primeira abertura (item 9). O backend marca
// `General.LanguageAutoDetect=pending` numa instalação nova e `done` em quem já
// tinha o arquivo; aqui se grava o idioma detectado uma vez e se marca `done`.
import { DEFAULT_LANGUAGE, normalizeLanguage, type SupportedLanguage } from "./languages";

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * O primeiro item de `navigator.languages` que o app tem. `normalizeLanguage`
 * devolve inglês para o que não conhece, então inglês só conta quando o próprio
 * item é inglês; senão segue para o próximo. Nada casa → inglês.
 */
export function detectSystemLanguage(languages: readonly string[]): SupportedLanguage {
  for (const raw of languages) {
    const tag = (raw ?? "").trim();
    if (!tag) continue;
    const lang = normalizeLanguage(tag);
    if (lang !== DEFAULT_LANGUAGE || tag.toLowerCase().startsWith("en")) return lang;
  }
  return DEFAULT_LANGUAGE;
}

/**
 * Só com `LanguageAutoDetect === "pending"`: grava `General.Language` e depois
 * `LanguageAutoDetect=done`. Falha na gravação não atrapalha nada (devolve
 * `null`, a marca fica pendente e a próxima abertura tenta de novo).
 */
export async function applyFirstOpenLanguage(
  general: Record<string, string> | undefined,
  invokeFn: InvokeFn,
  languages: readonly string[] = typeof navigator !== "undefined" ? navigator.languages ?? [] : []
): Promise<SupportedLanguage | null> {
  if (general?.LanguageAutoDetect !== "pending") return null;
  const language = detectSystemLanguage(languages);
  try {
    await invokeFn("update_setting", { section: "General", key: "Language", value: language });
    await invokeFn("update_setting", { section: "General", key: "LanguageAutoDetect", value: "done" });
  } catch {
    return null;
  }
  return language;
}
