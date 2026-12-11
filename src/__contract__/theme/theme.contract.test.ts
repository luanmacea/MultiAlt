import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The font loader is covered by its own tests (themeFonts.test.ts); here it only
// has to be called with the resolved specs.
const fontLoader = vi.hoisted(() => ({ applyThemeFontLoading: vi.fn(async () => {}) }));
vi.mock("../../themeFonts", () => fontLoader);

import type { ThemeData, ThemeFontSpec } from "../../types";
import * as theme from "../../theme";
import {
  DEFAULT_FONT_MONO,
  DEFAULT_FONT_SANS,
  DEFAULT_THEME,
  LEGACY_FONT_SANS,
  SYSTEM_FONT_MONO,
  SYSTEM_FONT_SANS,
  THEME_PRESETS,
  applyThemeCssVariables,
  normalizeTheme,
  themeInkTokens,
} from "../../theme";
import * as fontPresets from "../../fontPresets";
import { MONO_GOOGLE_PRESETS, SANS_GOOGLE_PRESETS, buildGoogleFontsHref, googlePresetToSpec } from "../../fontPresets";
import { expectGolden } from "./golden";

/**
 * B13 contract: the theme engine (src/theme.ts) and the font presets
 * (src/fontPresets.ts). Stored themes (RAMTheme.ini, RAMThemePresets.json,
 * exported .ram-theme files) and the built-in gallery are user data: the same
 * input has to paint the same CSS variables after the rewrite.
 */

const RUST_DEFAULT_THEME = path.resolve(
  process.cwd(),
  "src-tauri/src/data/settings/__contract__/fixtures/default_theme.json"
);

/** Every custom property and data attribute `applyThemeCssVariables` leaves on <html>. */
function paint(input: ThemeData) {
  const root = document.documentElement;
  root.removeAttribute("style");
  for (const key of Object.keys(root.dataset)) delete root.dataset[key];
  applyThemeCssVariables(input);
  const vars: Record<string, string> = {};
  for (let i = 0; i < root.style.length; i += 1) {
    const name = root.style.item(i);
    vars[name] = root.style.getPropertyValue(name);
  }
  return { vars, dataset: { ...root.dataset } };
}

/** Edge inputs: what an old or hand-edited RAMTheme.ini / preset can carry. */
const EDGE_THEMES: Record<string, unknown> = {
  "light theme": {
    ...DEFAULT_THEME,
    accounts_background: "#F4F4F5",
    accounts_foreground: "#18181B",
    forms_background: "#FFFFFF",
    forms_foreground: "#09090B",
    label_foreground: "#A1A1AA",
    dark_top_bar: false,
    accent_color: "",
  },
  "greyscale buttons, no accent": { ...DEFAULT_THEME, buttons_foreground: "#A1A1AA", accent_color: "" },
  "saturated buttons, no accent": { ...DEFAULT_THEME, buttons_foreground: "#BAE6FD", accent_color: undefined },
  "rgb and 3-digit colors": {
    ...DEFAULT_THEME,
    accounts_background: "rgb(20, 30, 40)",
    buttons_background: "#123",
    buttons_border: "rgba(300, -5, 10, 0.5)",
  },
  "invalid values": {
    ...DEFAULT_THEME,
    accounts_background: "red",
    accounts_foreground: "  #ABCDEF  ",
    buttons_background: 42,
    textboxes_border: "",
    accent_color: "#12345",
    button_style: "Rounded",
    toggle_on_background: undefined,
    toggle_off_background: undefined,
    toggle_knob_background: undefined,
    label_transparent: 0,
    show_headers: "yes",
  },
  "fonts: local, system, broken": {
    ...DEFAULT_THEME,
    font_sans: { source: "local", family: " My Font ", fallbacks: ["x", "", 3], local: { file: " f.woff2 ", weight: 650.6, style: "oblique" } },
    font_mono: { source: "weird", family: "", fallbacks: [], google: { weights: [500, 400, 400, Number.NaN] } },
  },
  "fonts: local without file, google without weights": {
    ...DEFAULT_THEME,
    font_sans: { source: "local", family: "Gone", fallbacks: [], local: { file: "  ", weight: 400, style: "normal" } },
    font_mono: { source: "google", family: "Fira Code", fallbacks: ["monospace"] },
  },
  "font family with quote and spaces": {
    ...DEFAULT_THEME,
    font_sans: { source: "system", family: "Bob's Font", fallbacks: ["Segoe UI", "sans-serif"] },
  },
  "missing everything": {},
};

beforeEach(() => {
  fontLoader.applyThemeFontLoading.mockClear();
});

describe("theme.ts surface", () => {
  it("exports the documented names", () => {
    expect(Object.keys(theme).sort()).toEqual(
      [
        "DEFAULT_FONT_MONO",
        "DEFAULT_FONT_SANS",
        "DEFAULT_THEME",
        "LEGACY_FONT_SANS",
        "SYSTEM_FONT_MONO",
        "SYSTEM_FONT_SANS",
        "THEME_PRESETS",
        "applyThemeCssVariables",
        "normalizeTheme",
        "phoneThemeColors",
        "themeInkTokens",
      ].sort()
    );
    expect(Object.keys(fontPresets).sort()).toEqual(
      ["MONO_GOOGLE_PRESETS", "SANS_GOOGLE_PRESETS", "buildGoogleFontsHref", "googlePresetToSpec"].sort()
    );
  });

  it("keeps the default theme equal to the backend's ThemeData::default()", () => {
    const rust = JSON.parse(readFileSync(RUST_DEFAULT_THEME, "utf8"));
    expect(DEFAULT_THEME).toEqual(rust);
  });

  it("keeps the font specs", () => {
    expectGolden("theme-font-specs.json", {
      DEFAULT_FONT_SANS,
      DEFAULT_FONT_MONO,
      LEGACY_FONT_SANS,
      SYSTEM_FONT_SANS,
      SYSTEM_FONT_MONO,
    });
  });

  it("keeps the built-in gallery (ids, labels, order and every value)", () => {
    // A saved theme lights its gallery tile by deep equality; a changed value
    // would make the user's saved preset look "custom".
    expectGolden("theme-presets.json", THEME_PRESETS);
  });

  it("ships the old default look as the Legacy v4 preset, equal to the backend's migration table", () => {
    const legacy = THEME_PRESETS.find((p) => p.id === "legacy-v4")!.theme;
    // LEGACY_DEFAULT_COLORS in src-tauri/src/data/settings/theme.rs (key -> value).
    expect({
      AccountsBG: legacy.accounts_background,
      AccountsFG: legacy.accounts_foreground,
      ButtonsBG: legacy.buttons_background,
      ButtonsFG: legacy.buttons_foreground,
      ButtonsBC: legacy.buttons_border,
      ToggleOnBG: legacy.toggle_on_background,
      ToggleOffBG: legacy.toggle_off_background,
      ToggleKnobBG: legacy.toggle_knob_background,
      FormsBG: legacy.forms_background,
      FormsFG: legacy.forms_foreground,
      TextBoxesBG: legacy.textboxes_background,
      TextBoxesFG: legacy.textboxes_foreground,
      TextBoxesBC: legacy.textboxes_border,
      LabelsBC: legacy.label_background,
      LabelsFC: legacy.label_foreground,
    }).toEqual({
      AccountsBG: "#09090B",
      AccountsFG: "#E4E4E7",
      ButtonsBG: "#27272A",
      ButtonsFG: "#A1A1AA",
      ButtonsBC: "#3F3F46",
      ToggleOnBG: "#0EA5E9",
      ToggleOffBG: "#3F3F46",
      ToggleKnobBG: "#FFFFFF",
      FormsBG: "#09090B",
      FormsFG: "#E4E4E7",
      TextBoxesBG: "#18181B",
      TextBoxesFG: "#D4D4D8",
      TextBoxesBC: "#27272A",
      LabelsBC: "#09090B",
      LabelsFC: "#71717A",
    });
    expect(legacy.font_sans).toEqual(LEGACY_FONT_SANS);
    expect(legacy.button_style).toBe("Flat");
  });
});

describe("normalizeTheme", () => {
  it("normalizes every preset to itself plus the derived fields", () => {
    expectGolden(
      "theme-normalized-presets.json",
      Object.fromEntries(THEME_PRESETS.map((p) => [p.id, normalizeTheme(p.theme)]))
    );
  });

  it("repairs edge inputs the documented way", () => {
    expectGolden(
      "theme-normalized-edges.json",
      Object.fromEntries(Object.entries(EDGE_THEMES).map(([name, t]) => [name, normalizeTheme(t as ThemeData)]))
    );
  });

  it("returns the default for null and undefined", () => {
    expect(normalizeTheme(null)).toEqual(normalizeTheme(DEFAULT_THEME));
    expect(normalizeTheme(undefined)).toEqual(normalizeTheme(DEFAULT_THEME));
  });

  it("is idempotent", () => {
    for (const input of [...THEME_PRESETS.map((p) => p.theme), ...(Object.values(EDGE_THEMES) as ThemeData[])]) {
      const once = normalizeTheme(input);
      expect(normalizeTheme(once)).toEqual(once);
    }
  });
});

describe("applyThemeCssVariables", () => {
  it("paints the same variables and data attributes for every preset", () => {
    expectGolden(
      "theme-css-presets.json",
      Object.fromEntries(THEME_PRESETS.map((p) => [p.id, paint(p.theme)]))
    );
  });

  it("paints the same variables and data attributes for edge inputs", () => {
    expectGolden(
      "theme-css-edges.json",
      Object.fromEntries(Object.entries(EDGE_THEMES).map(([name, t]) => [name, paint(t as ThemeData)]))
    );
  });

  it("asks the font loader for the normalized fonts", () => {
    applyThemeCssVariables(EDGE_THEMES["fonts: local, system, broken"] as ThemeData);
    const normalized = normalizeTheme(EDGE_THEMES["fonts: local, system, broken"] as ThemeData);
    expect(fontLoader.applyThemeFontLoading).toHaveBeenCalledWith(normalized.font_sans, normalized.font_mono);
  });
});

describe("themeInkTokens", () => {
  it("resolves the same ink tokens for every preset and edge input", () => {
    const all: Record<string, unknown> = {};
    for (const p of THEME_PRESETS) all[p.id] = themeInkTokens(p.theme);
    for (const [name, t] of Object.entries(EDGE_THEMES)) all[name] = themeInkTokens(t as ThemeData);
    expectGolden("theme-ink-tokens.json", all);
  });

  it("agrees with the painted variables", () => {
    for (const p of THEME_PRESETS) {
      const { vars } = paint(p.theme);
      const ink = themeInkTokens(p.theme);
      expect(ink.muted).toBe(vars["--panel-muted"]);
    }
  });
});

describe("font presets", () => {
  it("keeps the Google font lists (stored specs and the Theme page select refer to them by family)", () => {
    expectGolden("font-presets.json", { SANS_GOOGLE_PRESETS, MONO_GOOGLE_PRESETS });
  });

  it("builds the Google Fonts stylesheet address the documented way", () => {
    const google = (family: string, weights?: number[]): ThemeFontSpec => ({
      source: "google",
      family,
      fallbacks: [],
      ...(weights ? { google: { weights } } : {}),
    });
    expect(buildGoogleFontsHref([DEFAULT_FONT_SANS, SYSTEM_FONT_MONO])).toBeNull();
    expect(buildGoogleFontsHref([google("  ")])).toBeNull();
    expect(buildGoogleFontsHref([DEFAULT_FONT_SANS, DEFAULT_FONT_MONO])).toBe(
      "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&display=swap"
    );
    expect(buildGoogleFontsHref([google("Plus Jakarta Sans", [700, 300]), google("Plus Jakarta Sans", [300, 500]), google("A&B")])).toBe(
      "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;500;700&family=A%26B:wght@400;500&display=swap"
    );
    for (const p of [...SANS_GOOGLE_PRESETS, ...MONO_GOOGLE_PRESETS]) {
      expect(googlePresetToSpec(p)).toEqual({
        source: "google",
        family: p.family,
        fallbacks: p.fallbacks,
        google: { weights: p.weights },
      });
    }
  });
});
