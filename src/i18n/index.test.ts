import { afterEach, describe, expect, it } from "vitest";
import i18n, {
  CATALOGS,
  DEFAULT_LANGUAGE,
  LANGUAGE_OPTIONS,
  SUPPORTED_LANGUAGES,
  applyDocumentLanguage,
  htmlLangFor,
  isRtlLanguage,
  normalizeLanguage,
} from "./index";

afterEach(async () => {
  await i18n.changeLanguage(DEFAULT_LANGUAGE);
});

describe("normalizeLanguage", () => {
  it("defaults to English for empty input", () => {
    expect(normalizeLanguage()).toBe("en");
    expect(normalizeLanguage("")).toBe("en");
    expect(normalizeLanguage(null)).toBe("en");
    expect(normalizeLanguage(undefined)).toBe("en");
  });

  it("maps any de-* tag to German", () => {
    expect(normalizeLanguage("de")).toBe("de");
    expect(normalizeLanguage("DE-AT")).toBe("de");
    expect(normalizeLanguage("  deutsch ")).toBe("de");
  });

  it("maps any pt-* tag to Brazilian Portuguese", () => {
    expect(normalizeLanguage("pt")).toBe("pt");
    expect(normalizeLanguage("PT-BR")).toBe("pt");
    expect(normalizeLanguage("  pt-pt ")).toBe("pt");
    expect(normalizeLanguage("português")).toBe("pt");
  });

  it("maps any es-* tag to Spanish", () => {
    expect(normalizeLanguage("es")).toBe("es");
    expect(normalizeLanguage("ES-MX")).toBe("es");
    expect(normalizeLanguage("  es-419 ")).toBe("es");
    expect(normalizeLanguage("español")).toBe("es");
    expect(normalizeLanguage("Spanish")).toBe("es");
  });

  it.each([
    ["fr", ["fr", "FR-CA", "fr_FR", "French", "français"]],
    ["ru", ["ru", "ru-RU", "Russian", "Русский"]],
    ["tr", ["tr", "tr-TR", "Turkish", "Türkçe"]],
    ["id", ["id", "id-ID", "in", "Indonesian", "Bahasa Indonesia"]],
    ["ar", ["ar", "ar-SA", "Arabic", "العربية"]],
    ["zh", ["zh", "zh-CN", "zh-Hans", "zh-SG", "Chinese", "简体中文"]],
    ["zh-TW", ["zh-TW", "zh-tw", "zh_TW", "zh-Hant", "zh-HK", "Traditional Chinese", "繁體中文"]],
    ["it", ["it", "it-IT", "Italian", "Italiano"]],
    ["pl", ["pl", "pl-PL", "Polish", "Polski"]],
    ["uk", ["uk", "uk-UA", "Ukrainian", "Українська"]],
    ["vi", ["vi", "vi-VN", "Vietnamese", "Tiếng Việt"]],
    ["th", ["th", "th-TH", "Thai", "ไทย"]],
    ["hi", ["hi", "hi-IN", "Hindi", "हिन्दी"]],
    ["fil", ["fil", "fil-PH", "tl", "Filipino", "Tagalog"]],
    ["ja", ["ja", "ja-JP", "Japanese", "日本語"]],
    ["ko", ["ko", "ko-KR", "Korean", "한국어"]],
  ])("maps codes, locales and names to %s", (lang, inputs) => {
    for (const input of inputs) expect(normalizeLanguage(input), input).toBe(lang);
  });

  it("maps everything else to English", () => {
    expect(normalizeLanguage("en-US")).toBe("en");
    expect(normalizeLanguage("klingon")).toBe("en");
  });

  it("exposes the supported set", () => {
    expect([...SUPPORTED_LANGUAGES]).toEqual([
      "en", "de", "pt", "es", "fr", "ru", "tr", "id", "ar", "zh", "ja", "ko",
      "it", "pl", "uk", "vi", "th", "hi", "fil", "zh-TW",
    ]);
    expect(DEFAULT_LANGUAGE).toBe("en");
  });

  it("labels every language with its own name, the same in every UI language", () => {
    expect(Object.fromEntries(LANGUAGE_OPTIONS.map((o) => [o.value, o.label]))).toEqual({
      en: "English",
      de: "Deutsch",
      pt: "Português (Brasil)",
      es: "Español",
      fr: "Français",
      ru: "Русский",
      tr: "Türkçe",
      id: "Bahasa Indonesia",
      ar: "العربية",
      zh: "简体中文",
      "zh-TW": "繁體中文",
      ja: "日本語",
      ko: "한국어",
      it: "Italiano",
      pl: "Polski",
      uk: "Українська",
      vi: "Tiếng Việt",
      th: "ไทย",
      hi: "हिन्दी",
      fil: "Filipino",
    });
    // O nome nativo de um idioma vira o próprio idioma (alguém pode colar no INI).
    for (const o of LANGUAGE_OPTIONS) expect(normalizeLanguage(o.label)).toBe(o.value);
  });
});

describe("i18n instance", () => {
  it("initializes on English with English as fallback", () => {
    expect(i18n.language).toBe("en");
    expect(i18n.options.fallbackLng).toEqual(["en"]);
  });

  it("treats the whole English phrase as the key (no key/ns separators)", () => {
    expect(i18n.options.keySeparator).toBe(false);
    expect(i18n.options.nsSeparator).toBe(false);
    expect(i18n.t("Settings")).toBe("Settings");
    // a phrase with dots and colons is not split into namespaces/sub-keys
    expect(i18n.t("Loading...")).toBe("Loading...");
  });

  it("translates known keys after switching to German and falls back for unknown ones", async () => {
    await i18n.changeLanguage("de");
    expect(i18n.t("Settings")).toBe("Einstellungen");
    expect(i18n.t("Cancel")).toBe("Abbrechen");
    expect(i18n.t("A phrase nobody translated", { defaultValue: "A phrase nobody translated" })).toBe(
      "A phrase nobody translated"
    );
  });

  it("translates known keys after switching to Portuguese", async () => {
    await i18n.changeLanguage("pt");
    expect(i18n.t("Settings")).toBe("Configurações");
    expect(i18n.t("Cancel")).toBe("Cancelar");
  });

  it("translates known keys after switching to Spanish", async () => {
    await i18n.changeLanguage("es");
    expect(i18n.t("Settings")).toBe("Configuración");
    expect(i18n.t("Cancel")).toBe("Cancelar");
  });

  it("loads a catalog for every supported language", () => {
    expect(Object.keys(CATALOGS).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
    for (const lang of SUPPORTED_LANGUAGES) expect(i18n.hasResourceBundle(lang, "translation"), lang).toBe(true);
  });

  it.each(["fr", "ru", "tr", "id", "ar", "zh", "ja", "ko", "it", "pl", "uk", "vi", "th", "hi", "fil", "zh-TW"])(
    "falls back to English for keys the %s catalog does not have yet",
    async (lang) => {
      await i18n.changeLanguage(lang);
      expect(i18n.language).toBe(lang);
      const own = CATALOGS[lang as keyof typeof CATALOGS]["Settings"];
      expect(i18n.t("Settings")).toBe(own ?? "Settings");
      expect(i18n.t("Added {{name}}", { name: "Ann" })).toBe(
        (CATALOGS[lang as keyof typeof CATALOGS]["Added {{name}}"] ?? "Added {{name}}").replace("{{name}}", "Ann")
      );
    }
  );

  it("reports whether a key exists", () => {
    expect(i18n.exists("Settings")).toBe(true);
    expect(i18n.exists("definitely not a translation key")).toBe(false);
  });

  it("interpolates without HTML escaping", () => {
    expect(i18n.t("Added {{name}}", { name: "Tom & Jerry" })).toBe("Added Tom & Jerry");
  });
});

describe("document direction", () => {
  it("marks only Arabic as right-to-left", () => {
    expect(SUPPORTED_LANGUAGES.filter((l) => isRtlLanguage(l))).toEqual(["ar"]);
    expect(isRtlLanguage("ar-EG")).toBe(true);
  });

  it("uses BCP 47 tags for <html lang>", () => {
    expect(htmlLangFor("pt")).toBe("pt-BR");
    expect(htmlLangFor("zh")).toBe("zh-CN");
    expect(htmlLangFor("ar")).toBe("ar");
    expect(htmlLangFor("klingon")).toBe("en");
  });

  it("sets dir and lang on <html> when the language changes, and back", async () => {
    const root = document.documentElement;
    await i18n.changeLanguage("ar");
    expect(root.dir).toBe("rtl");
    expect(root.lang).toBe("ar");
    await i18n.changeLanguage("ja");
    expect(root.dir).toBe("ltr");
    expect(root.lang).toBe("ja");
    await i18n.changeLanguage("ar");
    await i18n.changeLanguage("en");
    expect(root.dir).toBe("ltr");
    expect(root.lang).toBe("en");
  });

  it("applyDocumentLanguage works on any document (Live and overlay windows)", () => {
    const doc = document.implementation.createHTMLDocument("live");
    applyDocumentLanguage("ar", doc);
    expect(doc.documentElement.getAttribute("dir")).toBe("rtl");
    expect(doc.documentElement.getAttribute("lang")).toBe("ar");
    applyDocumentLanguage("de", doc);
    expect(doc.documentElement.getAttribute("dir")).toBe("ltr");
  });
});
