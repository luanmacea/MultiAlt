// Bootstrap da tradução. O texto em inglês é a própria chave: sem aninhamento e
// sem namespace na chave, então "." e ":" valem como letras comuns. Os catálogos
// vão embutidos no bundle, por isso não há carregamento assíncrono nem Suspense.
import i18next, { type Resource } from "i18next";
import { initReactI18next } from "react-i18next";

import english from "../locales/en/common.json";
import german from "../locales/de/common.json";
import portuguese from "../locales/pt/common.json";
import spanish from "../locales/es/common.json";
import french from "../locales/fr/common.json";
import russian from "../locales/ru/common.json";
import turkish from "../locales/tr/common.json";
import indonesian from "../locales/id/common.json";
import arabic from "../locales/ar/common.json";
import chinese from "../locales/zh/common.json";
import japanese from "../locales/ja/common.json";
import korean from "../locales/ko/common.json";
import italian from "../locales/it/common.json";
import polish from "../locales/pl/common.json";
import ukrainian from "../locales/uk/common.json";
import vietnamese from "../locales/vi/common.json";
import thai from "../locales/th/common.json";
import hindi from "../locales/hi/common.json";
import filipino from "../locales/fil/common.json";
import traditionalChinese from "../locales/zh-TW/common.json";
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES, applyDocumentLanguage, type SupportedLanguage } from "./languages";

export {
  DEFAULT_LANGUAGE,
  LANGUAGE_OPTIONS,
  RTL_LANGUAGES,
  SUPPORTED_LANGUAGES,
  applyDocumentLanguage,
  htmlLangFor,
  isRtlLanguage,
  normalizeLanguage,
  type SupportedLanguage,
} from "./languages";

/**
 * Um catálogo por idioma suportado. Catálogo vazio (`{}`) é idioma ainda sem
 * tradução: tudo cai no inglês pelo `fallbackLng`. O `Record` obriga a ter um
 * arquivo para cada código de `SUPPORTED_LANGUAGES`.
 */
export const CATALOGS: Record<SupportedLanguage, Record<string, string>> = {
  en: english,
  de: german,
  pt: portuguese,
  es: spanish,
  fr: french,
  ru: russian,
  tr: turkish,
  id: indonesian,
  ar: arabic,
  zh: chinese,
  ja: japanese,
  ko: korean,
  it: italian,
  pl: polish,
  uk: ukrainian,
  vi: vietnamese,
  th: thai,
  hi: hindi,
  fil: filipino,
  "zh-TW": traditionalChinese,
};

const resources: Resource = Object.fromEntries(
  SUPPORTED_LANGUAGES.map((lang) => [lang, { translation: CATALOGS[lang] }])
);

// `lang`/`dir` do `<html>` seguem o idioma em toda janela que importa este
// módulo (principal, Live, overlay). Registrado antes do `init` para pegar o
// idioma inicial também.
i18next.on("languageChanged", (lng) => applyDocumentLanguage(lng));

void i18next.use(initReactI18next).init({
  resources,
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: [...SUPPORTED_LANGUAGES],
  defaultNS: "translation",
  ns: ["translation"],
  keySeparator: false,
  nsSeparator: false,
  returnNull: false,
  returnEmptyString: false,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

export default i18next;
