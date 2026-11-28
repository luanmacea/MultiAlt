/**
 * B15 contract: the i18n bootstrap (`src/i18n/index.ts`) and the translation
 * helpers (`src/i18n/text.ts`) as every screen uses them
 * (docs/gpl-rewrite/specs/B15-app-shell.md §2). The English text is the key;
 * the catalog value wins when it exists, the key itself is the fallback.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Fragment } from "react";

import i18n, { DEFAULT_LANGUAGE, LANGUAGE_OPTIONS, SUPPORTED_LANGUAGES, normalizeLanguage } from "../index";
import { tr, trNode, useTr } from "../text";
import enCommon from "../../locales/en/common.json";
import ptCommon from "../../locales/pt/common.json";

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("i18n bootstrap", () => {
  it("supports en, de, pt, es and the 2026-11 languages, with English as the default", () => {
    const all = ["ar", "de", "en", "es", "fil", "fr", "hi", "id", "it", "ja", "ko", "pl", "pt", "ru", "th", "tr", "uk", "vi", "zh", "zh-TW"];
    expect([...SUPPORTED_LANGUAGES].sort()).toEqual(all);
    expect(DEFAULT_LANGUAGE).toBe("en");
    expect(LANGUAGE_OPTIONS.map((o) => o.value).sort()).toEqual(all);
  });

  it("starts in English and is initialised on import", () => {
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.language).toBe("en");
  });

  it("normalizeLanguage maps free text to a supported code", () => {
    expect(normalizeLanguage(undefined)).toBe("en");
    expect(normalizeLanguage(null)).toBe("en");
    expect(normalizeLanguage("")).toBe("en");
    expect(normalizeLanguage("de")).toBe("de");
    expect(normalizeLanguage("de-AT")).toBe("de");
    expect(normalizeLanguage("  DE ")).toBe("de");
    expect(normalizeLanguage("Deutsch")).toBe("de");
    expect(normalizeLanguage("pt-BR")).toBe("pt");
    expect(normalizeLanguage("Portuguese")).toBe("pt");
    expect(normalizeLanguage("portugues")).toBe("pt");
    expect(normalizeLanguage("es-MX")).toBe("es");
    expect(normalizeLanguage("Spanish")).toBe("es");
    expect(normalizeLanguage("español")).toBe("es");
    expect(normalizeLanguage("fr")).toBe("fr");
    expect(normalizeLanguage("zh-CN")).toBe("zh");
    expect(normalizeLanguage("klingon")).toBe("en");
  });

  it("uses the English catalog value, not the key, when they differ", () => {
    const key = "Walkthrough step {{current}} of {{total}}";
    const expected = (enCommon as Record<string, string>)[key]
      .replace("{{current}}", "2")
      .replace("{{total}}", "5");
    expect(tr(key, { current: 2, total: 5 })).toBe(expected);
  });
});

describe("tr()", () => {
  it("returns the key itself when no catalog has it", () => {
    expect(tr("A sentence no catalog will ever have 7f3a")).toBe("A sentence no catalog will ever have 7f3a");
  });

  it("interpolates into the fallback text", () => {
    expect(tr("Nobody translated {{name}} yet 7f3a", { name: "Ann" })).toBe("Nobody translated Ann yet 7f3a");
  });

  it("does not HTML-escape interpolated values", () => {
    expect(tr("Raw {{value}} 7f3a", { value: "<b>&" })).toBe("Raw <b>& 7f3a");
  });

  it("treats '.' and ':' as plain characters of the key (no nesting, no namespaces)", async () => {
    await i18n.changeLanguage("pt");
    expect(tr("Group ID:")).toBe((ptCommon as Record<string, string>)["Group ID:"]);
    expect(tr("Loading...")).toBe((ptCommon as Record<string, string>)["Loading..."]);
    expect(tr("a.b: c 7f3a")).toBe("a.b: c 7f3a");
  });

  it("follows the active language", async () => {
    await i18n.changeLanguage("pt");
    expect(tr("{{count}} in game", { count: 3 })).toBe(
      (ptCommon as Record<string, string>)["{{count}} in game"].replace("{{count}}", "3")
    );
  });

  it("falls back to English for a key only the English catalog has", async () => {
    const key = "Walkthrough step {{current}} of {{total}}";
    await i18n.changeLanguage("de");
    const de = i18n.getResource("de", "translation", key) as string | undefined;
    const expected = (de ?? (enCommon as Record<string, string>)[key]).replace("{{current}}", "1").replace("{{total}}", "2");
    expect(tr(key, { current: 1, total: 2 })).toBe(expected);
  });
});

describe("useTr()", () => {
  function Probe({ text, count }: { text: string; count?: number }) {
    const t = useTr();
    return <span data-testid="probe">{t(text, count === undefined ? undefined : { count })}</span>;
  }

  it("translates like tr() and re-renders when the language changes", async () => {
    render(<Probe text="Loading..." />);
    expect(screen.getByTestId("probe")).toHaveTextContent((enCommon as Record<string, string>)["Loading..."]);
    await i18n.changeLanguage("pt");
    expect(await screen.findByText((ptCommon as Record<string, string>)["Loading..."])).toBeInTheDocument();
  });

  it("falls back to the key with interpolation", () => {
    render(<Probe text="{{count}} things nobody translated 7f3a" count={4} />);
    expect(screen.getByTestId("probe")).toHaveTextContent("4 things nobody translated 7f3a");
  });
});

describe("trNode()", () => {
  const upper = (text: string) => text.toUpperCase();

  it("translates a bare string", () => {
    expect(trNode("hello", upper)).toBe("HELLO");
  });

  it("passes null, undefined, booleans and numbers through untouched", () => {
    expect(trNode(null, upper)).toBeNull();
    expect(trNode(undefined, upper)).toBeUndefined();
    expect(trNode(true, upper)).toBe(true);
    expect(trNode(false, upper)).toBe(false);
    expect(trNode(42, upper)).toBe(42);
  });

  it("translates the string children of an element and of nested elements", () => {
    const node = trNode(
      <span>
        enable <b>web</b> server
      </span>,
      upper
    );
    render(<div data-testid="host">{node}</div>);
    const host = screen.getByTestId("host");
    expect(host).toHaveTextContent("ENABLE WEB SERVER");
    expect(host.querySelector("b")).toHaveTextContent("WEB");
  });

  it("translates inside a fragment and keeps non-string children", () => {
    const node = trNode(
      <Fragment>
        label <i data-testid="badge">x</i>
      </Fragment>,
      upper
    );
    render(<div data-testid="host">{node}</div>);
    expect(screen.getByTestId("host")).toHaveTextContent("LABEL X");
    expect(screen.getByTestId("badge")).toBeInTheDocument();
  });

  it("translates each item of an array", () => {
    const node = trNode(["one", <em key="e">two</em>, 3], upper);
    render(<div data-testid="host">{node}</div>);
    expect(screen.getByTestId("host")).toHaveTextContent("ONETWO3");
  });

  it("returns an element without children unchanged", () => {
    const element = <hr />;
    expect(trNode(element, upper)).toBe(element);
  });
});
