import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ROOT,
  STYLESHEET,
  appSourceFiles,
  declaredVariables,
  definedClasses,
  definedKeyframes,
  literalTokens,
  referencedVariables,
  stripCssComments,
  variablesReadByScripts,
  variablesSetByScripts,
} from "./cssInventory";
import { expectGolden, readFixture } from "./golden";

/**
 * B13 contract: the design system in src/index.css (docs/gpl-rewrite/specs/
 * B13-settings-theme.md, "Sistema de design"). The rest of the app is not
 * rewritten with it, so every class name, variable and keyframe the app uses
 * from the stylesheet has to keep existing there.
 *
 * `fixtures/css-contract.json` is the inventory taken before the rewrite. An
 * entry only stops counting when no app source references it anymore (a later
 * refactor of a component); while a component still uses it, the stylesheet
 * must provide it.
 */

interface CssContract {
  classes: string[];
  componentVariables: string[];
  themeVariables: string[];
  scriptVariablesReadByStylesheet: string[];
  keyframes: string[];
  rootAttributes: string[];
}

const css = readFileSync(STYLESHEET, "utf8");
const cssText = stripCssComments(css);
const files = appSourceFiles();
const tokens = literalTokens(files);
const sourceText = files.map((f) => readFileSync(f, "utf8")).join("\n");
const classes = definedClasses(css);
const cssVars = declaredVariables(css);
const cssReads = referencedVariables(cssText);
const scriptSets = variablesSetByScripts(files);
const scriptReads = variablesReadByScripts(files);
const keyframes = definedKeyframes(css);
const THEME_TS = readFileSync(path.join(ROOT, "src/theme.ts"), "utf8");
const themeVars = new Set([...THEME_TS.matchAll(/setProperty\(\s*"(--[\w-]+)"/g)].map((m) => m[1]));

/** Attributes the app sets on <html> and the stylesheet styles by. */
const ROOT_ATTRIBUTES = ["data-theme-tone", "data-show-headers", "data-edition"];

function inventory(): CssContract {
  return {
    classes: [...classes].filter((c) => tokens.has(c)).sort(),
    componentVariables: [...scriptReads.keys()]
      .filter((v) => !v.endsWith("-") && (cssVars.has(v) || scriptSets.has(v)))
      .sort(),
    themeVariables: [...themeVars].filter((v) => cssReads.has(v) || scriptReads.has(v)).sort(),
    scriptVariablesReadByStylesheet: [...scriptSets].filter((v) => cssReads.has(v) && !themeVars.has(v)).sort(),
    keyframes: [...keyframes]
      .filter((k) => new RegExp(`(?<![\\w-])${k.replace(/-/g, "\\-")}(?![\\w-])`).test(sourceText))
      .sort(),
    rootAttributes: ROOT_ATTRIBUTES,
  };
}

describe("src/index.css design-system contract", () => {
  const contract = (() => {
    try {
      return readFixture<CssContract>("css-contract.json");
    } catch {
      return null;
    }
  })();

  it("has a frozen inventory", () => {
    // Only when the golden is missing: writes css-contract.actual.json for review.
    // It is NOT compared on every run — the app may grow new classes freely.
    if (!contract) expectGolden("css-contract.json", inventory());
    expect(contract!.classes.length).toBeGreaterThan(1000);
    expect(contract!.themeVariables.length).toBeGreaterThan(25);
  });

  it("defines every class the app still uses", () => {
    const missing = contract!.classes.filter((c) => tokens.has(c) && !classes.has(c));
    expect(missing).toEqual([]);
  });

  it("declares every custom property the app reads", () => {
    const missing = contract!.componentVariables.filter(
      (v) => scriptReads.has(v) && !cssVars.has(v) && !scriptSets.has(v)
    );
    expect(missing).toEqual([]);
  });

  it("consumes every variable the theme engine writes", () => {
    // theme.ts writes these on <html>; the stylesheet (or a component) has to
    // paint with them, otherwise a Theme page control stops doing anything.
    const unused = contract!.themeVariables.filter(
      (v) => themeVars.has(v) && !cssReads.has(v) && !scriptReads.has(v)
    );
    expect(unused).toEqual([]);
  });

  it("keeps reading the variables components pass in their style", () => {
    // e.g. the accent swatches (`--swatch`), the preset miniatures (`--sw-*`),
    // status dots (`--dot`): the component sets the value, the stylesheet paints.
    const unread = contract!.scriptVariablesReadByStylesheet.filter((v) => scriptSets.has(v) && !cssReads.has(v));
    expect(unread).toEqual([]);
  });

  it("defines every keyframe the app animates with by name", () => {
    const missing = contract!.keyframes.filter(
      (k) => new RegExp(`(?<![\\w-])${k.replace(/-/g, "\\-")}(?![\\w-])`).test(sourceText) && !keyframes.has(k)
    );
    expect(missing).toEqual([]);
  });

  it("styles the root attributes the app sets", () => {
    for (const attr of contract!.rootAttributes) {
      expect(cssText.includes(`[${attr}=`), attr).toBe(true);
    }
  });

  it("keeps Tailwind and the theme fonts wired in", () => {
    expect(cssText).toMatch(/@import\s+["']tailwindcss["']/);
    // The @theme font tokens feed Tailwind's font-sans/font-mono utilities.
    expect(cssText).toMatch(/@theme\s*\{[^}]*--font-sans\s*:/);
    expect(cssText).toMatch(/@theme\s*\{[^}]*--font-mono\s*:/);
  });
});

describe("Cabeçalho da Choose Game", () => {
  /**
   * O cabeçalho da Choose Game é uma coluna (título, contas, abas). O editor de
   * degradê da PRO redefinia `.cg-head` (flex em linha) e `.cg-title` sem
   * escopo, e o cabeçalho virava uma linha só: as contas empurravam as abas
   * para fora da tela.
   */
  it("as regras do cabeçalho não são redefinidas por outra tela (classes cg-*)", () => {
    for (const cls of ["cg-head", "cg-title", "cg-sub", "cg-tabs", "cg-tab"]) {
      const unscoped = [...cssText.matchAll(new RegExp(`(^|[},])\\s*\\.${cls}\\s*[{,]`, "g"))];
      expect(unscoped.length, `.${cls} defined unscoped ${unscoped.length} times`).toBeLessThanOrEqual(
        cls === "cg-tabs" ? 2 : 1
      );
    }
  });
});
