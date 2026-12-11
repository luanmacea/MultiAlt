import { describe, expect, it, vi } from "vitest";

vi.mock("./themeFonts", () => ({ applyThemeFontLoading: vi.fn(async () => {}) }));

import { THEME_PRESETS } from "./theme";

/*
 * Galeria de temas (onda 8 do lote RAM+, 05/12/2026): 16 looks de fábrica.
 * Os quatro novos entram com texto legível (4,5:1, WCAG AA) nos pares que o
 * app realmente desenha: painel, botões, formulários e caixas de texto.
 * O texto apagado já é coberto por themeContrast.test.ts, que roda em todos.
 */
const NEW_LOOKS = ["forest", "midnight", "ember", "mono"];

function channel(c: number) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function lum(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
function ratio(a: string, b: string) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS = [
  ["accounts_foreground", "accounts_background"],
  ["buttons_foreground", "buttons_background"],
  ["forms_foreground", "forms_background"],
  ["textboxes_foreground", "textboxes_background"],
] as const;

describe("theme gallery", () => {
  it("ships sixteen looks with unique ids and labels", () => {
    expect(THEME_PRESETS).toHaveLength(16);
    expect(new Set(THEME_PRESETS.map((p) => p.id)).size).toBe(16);
    expect(new Set(THEME_PRESETS.map((p) => p.label)).size).toBe(16);
  });

  it("adds the four new looks after the old twelve", () => {
    expect(THEME_PRESETS.slice(12).map((p) => p.id)).toEqual(NEW_LOOKS);
  });

  it.each(NEW_LOOKS)("%s keeps text readable at 4.5:1 on every surface it draws", (id) => {
    const theme = THEME_PRESETS.find((p) => p.id === id)!.theme as unknown as Record<string, string>;
    for (const [fg, bg] of PAIRS) {
      expect(ratio(theme[fg], theme[bg]), `${id}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(NEW_LOOKS)("%s is distinct from the default look", (id) => {
    const a = THEME_PRESETS.find((p) => p.id === id)!.theme;
    expect(a.accounts_background).not.toBe(THEME_PRESETS[0].theme.accounts_background);
  });
});
