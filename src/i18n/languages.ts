// Os idiomas do app numa lista só, sem depender do i18next: a usam o bootstrap
// (`./index.ts`), os testes de cobertura dos catálogos e os scripts de
// `scripts/i18n/`. Idioma novo entra aqui, ganha `src/locales/<código>/common.json`
// (pode começar `{}`: cai no inglês) e o resto do app o enxerga.

export const SUPPORTED_LANGUAGES = [
  "en", "de", "pt", "es", "fr", "ru", "tr", "id", "ar", "zh", "ja", "ko",
  // Leva de 19/11/2026: o que o Roblox tem e o app não tinha (italiano, polonês, vietnamita, tailandês e
  // chinês tradicional) e três públicos grandes do Roblox (ucraniano, hindi e filipino).
  "it", "pl", "uk", "vi", "th", "hi", "fil", "zh-TW",
] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: SupportedLanguage = "en";

/** Idiomas escritos da direita para a esquerda: o `<html dir>` vira `rtl`. */
export const RTL_LANGUAGES: readonly SupportedLanguage[] = ["ar"];

/**
 * Rótulos do seletor de idioma: o nome de cada idioma **na própria língua**,
 * igual em qualquer idioma da tela (quem não lê a tela atual acha o seu). Não
 * são chaves do catálogo — o extrator ignora `src/i18n` e o `t()` do `<Select>`
 * devolve o próprio nome.
 */
export const LANGUAGE_OPTIONS: { value: SupportedLanguage; label: string }[] = [
  { value: "en", label: "English" },
  { value: "de", label: "Deutsch" },
  { value: "pt", label: "Português (Brasil)" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "ru", label: "Русский" },
  { value: "tr", label: "Türkçe" },
  { value: "id", label: "Bahasa Indonesia" },
  { value: "ar", label: "العربية" },
  { value: "zh", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
  { value: "it", label: "Italiano" },
  { value: "pl", label: "Polski" },
  { value: "uk", label: "Українська" },
  { value: "vi", label: "Tiếng Việt" },
  { value: "th", label: "ไทย" },
  { value: "hi", label: "हिन्दी" },
  { value: "fil", label: "Filipino" },
];

/** Etiqueta BCP 47 do `<html lang>` (escolhe a fonte certa para CJK). */
const HTML_LANG: Record<SupportedLanguage, string> = {
  en: "en",
  de: "de",
  pt: "pt-BR",
  es: "es",
  fr: "fr",
  ru: "ru",
  tr: "tr",
  id: "id",
  ar: "ar",
  zh: "zh-CN",
  ja: "ja",
  ko: "ko",
  it: "it",
  pl: "pl",
  uk: "uk",
  vi: "vi",
  th: "th",
  hi: "hi",
  fil: "fil",
  "zh-TW": "zh-TW",
};

/**
 * Prefixos e nomes que levam a cada idioma. Código (`fr`, `zh-CN`, `pt-BR`),
 * nome em inglês e nome nativo. Comparado com `startsWith`, então a ordem
 * importa só se um prefixo for prefixo de outro: o chinês tradicional (`zh-tw`,
 * `zh-hant`, "traditional chinese") vem antes de todos, porque `zh` e `tr` o pegariam.
 */
const ALIASES: [SupportedLanguage, string[]][] = [
  // Primeiro: "traditional chinese" começa com "tr" (turco) e `zh-tw` com "zh".
  ["zh-TW", ["zh-tw", "zh-hant", "zh-hk", "zh-mo", "traditional chinese", "繁體中文", "繁体中文", "正體中文"]],
  ["de", ["de", "german"]],
  ["pt", ["pt", "portug"]],
  ["es", ["es", "spanish"]],
  ["fr", ["fr", "french"]],
  ["ru", ["ru", "russian", "русский"]],
  ["tr", ["tr", "turkish", "türkçe", "turkce"]],
  ["id", ["id", "in-", "indonesia", "bahasa"]],
  ["ar", ["ar", "arabic", "العربية"]],
  ["zh", ["zh", "chinese", "中文", "简体中文"]],
  ["ja", ["ja", "jp", "japanese", "日本語"]],
  ["ko", ["ko", "kr", "korean", "한국어"]],
  ["it", ["it", "italian"]],
  ["pl", ["pl", "polish", "polski"]],
  ["uk", ["uk", "ukrain", "україн"]],
  ["vi", ["vi", "vietnam", "tiếng việt", "tieng viet"]],
  ["th", ["th", "thai", "ไทย", "ภาษาไทย"]],
  ["hi", ["hi", "hindi", "हिन्दी", "हिंदी"]],
  ["fil", ["fil", "tl", "filipino", "tagalog"]],
];

/** Converte o que vier do INI (ou do sistema) num idioma que o app tem. */
export function normalizeLanguage(input?: string | null): SupportedLanguage {
  const value = (input ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (!value) return DEFAULT_LANGUAGE;
  // O próprio código, sem diferenciar maiúsculas (`zh-TW` chega como `zh-tw`).
  const exact = SUPPORTED_LANGUAGES.find((l) => l.toLowerCase() === value);
  if (exact) return exact;
  // Código antigo do indonésio (Java/Windows ainda o usam).
  if (value === "in") return "id";
  for (const [lang, prefixes] of ALIASES) {
    if (prefixes.some((p) => value.startsWith(p))) return lang;
  }
  return DEFAULT_LANGUAGE;
}

export function isRtlLanguage(lang: string): boolean {
  return (RTL_LANGUAGES as readonly string[]).includes(normalizeLanguage(lang));
}

export function htmlLangFor(lang: string): string {
  return HTML_LANG[normalizeLanguage(lang)];
}

/**
 * Põe `lang` e `dir` no `<html>` do documento. Chamado a cada troca de idioma
 * (`languageChanged` no `./index.ts`), em toda janela que importa o i18n: a
 * principal, a Live e o overlay.
 */
export function applyDocumentLanguage(lang: string, doc: Document | undefined = globalThis.document): void {
  if (!doc?.documentElement) return;
  const root = doc.documentElement;
  root.lang = htmlLangFor(lang);
  root.dir = isRtlLanguage(lang) ? "rtl" : "ltr";
}
