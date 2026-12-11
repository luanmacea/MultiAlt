import { applyThemeFontLoading } from "./themeFonts";
import type { ThemeData, ThemeFontSpec } from "./types";

/*
 * Theme engine: the built-in looks, the repair of any stored theme
 * (RAMTheme.ini, presets, imported files) and the CSS custom properties the
 * whole stylesheet reads. docs/features/theme.md has the user-facing side.
 */

type Rgb = [number, number, number];
type ColorField =
  | "accounts_background"
  | "accounts_foreground"
  | "buttons_background"
  | "buttons_foreground"
  | "buttons_border"
  | "toggle_on_background"
  | "toggle_off_background"
  | "toggle_knob_background"
  | "forms_background"
  | "forms_foreground"
  | "textboxes_background"
  | "textboxes_foreground"
  | "textboxes_border"
  | "label_background"
  | "label_foreground";

/** The fifteen color slots, in the order a theme lists them. */
const COLOR_FIELDS: readonly ColorField[] = [
  "accounts_background",
  "accounts_foreground",
  "buttons_background",
  "buttons_foreground",
  "buttons_border",
  "toggle_on_background",
  "toggle_off_background",
  "toggle_knob_background",
  "forms_background",
  "forms_foreground",
  "textboxes_background",
  "textboxes_foreground",
  "textboxes_border",
  "label_background",
  "label_foreground",
];

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------

const OS_SANS = ["system-ui", "-apple-system", "Segoe UI", "sans-serif"];
const OS_MONO = ["Cascadia Code", "Consolas", "monospace"];
const WITH_FIGTREE = ["Figtree", ...OS_SANS];

function systemFont(family: string, fallbacks: string[]): ThemeFontSpec {
  return { source: "system", family, fallbacks: [...fallbacks] };
}

function googleFont(family: string, fallbacks: string[], weights: number[]): ThemeFontSpec {
  return { source: "google", family, fallbacks: [...fallbacks], google: { weights: [...weights] } };
}

/** Figtree Variable ships inside the app, so it loads like a system font. */
export const DEFAULT_FONT_SANS: ThemeFontSpec = systemFont("Figtree Variable", WITH_FIGTREE);
export const DEFAULT_FONT_MONO: ThemeFontSpec = googleFont("JetBrains Mono", OS_MONO, [400, 500]);
/** The sans font of the look before the redesign (the Legacy v4 preset). */
export const LEGACY_FONT_SANS: ThemeFontSpec = googleFont("Outfit", OS_SANS, [300, 400, 500, 600, 700]);
export const SYSTEM_FONT_SANS: ThemeFontSpec = systemFont("system-ui", OS_SANS.slice(1));
export const SYSTEM_FONT_MONO: ThemeFontSpec = systemFont("ui-monospace", OS_MONO);

function copyFont(spec: ThemeFontSpec): ThemeFontSpec {
  const out: ThemeFontSpec = { source: spec.source, family: spec.family, fallbacks: [...spec.fallbacks] };
  if (spec.google) out.google = { weights: [...spec.google.weights] };
  if (spec.local) out.local = { ...spec.local };
  return out;
}

// ---------------------------------------------------------------------------
// Built-in looks
// ---------------------------------------------------------------------------

interface PresetRow {
  id: string;
  label: string;
  /** The fifteen colors of COLOR_FIELDS, hex without `#`, space separated. */
  palette: string;
  style?: "Flat" | "Popup" | "Standard";
  accent?: string;
  sans?: ThemeFontSpec;
  mono?: ThemeFontSpec;
}

const sansFromGoogle = (family: string) => googleFont(family, WITH_FIGTREE, [300, 400, 500, 600, 700]);
const monoFromGoogle = (family: string, weights = [400, 500, 600]) => googleFont(family, OS_MONO, weights);

// Toggle trio every pre-redesign look shares: sky blue on, zinc off, white knob.
const OLD_TOGGLES = "0EA5E9 3F3F46 FFFFFF";
// The zinc palette the app had before the redesign; several looks start from it.
const ZINC_HEAD = "09090B E4E4E7 27272A A1A1AA 3F3F46";
const ZINC_TAIL = "09090B E4E4E7 18181B D4D4D8 27272A 09090B 71717A";

const PRESET_ROWS: PresetRow[] = [
  {
    id: "multialt",
    label: "MultiAlt (Default)",
    palette: "16171B F2F3F5 25262C E6E8EC 2E3036 5865F2 3A3C44 FFFFFF 111214 F2F3F5 0E0F11 E6E8EC 2A2C32 111214 9BA0AB",
    accent: "#8F95FF",
  },
  { id: "legacy-v4", label: "Classic v4", palette: `${ZINC_HEAD} ${OLD_TOGGLES} ${ZINC_TAIL}`, sans: LEGACY_FONT_SANS },
  {
    id: "catppuccin",
    label: "Catppuccin",
    palette: `1E1E2E CDD6F4 313244 CDD6F4 45475A ${OLD_TOGGLES} 1E1E2E CDD6F4 313244 CDD6F4 45475A 1E1E2E CDD6F4`,
  },
  { id: "studio", label: "Studio", palette: `${ZINC_HEAD} ${OLD_TOGGLES} ${ZINC_TAIL}`, sans: sansFromGoogle("Space Grotesk") },
  {
    id: "terminal",
    label: "Terminal",
    palette: `${ZINC_HEAD} ${OLD_TOGGLES} ${ZINC_TAIL}`,
    sans: sansFromGoogle("Inter"),
    mono: monoFromGoogle("Fira Code"),
  },
  {
    id: "jakarta",
    label: "Jakarta",
    palette: `09090B E4E4E7 27272A BAE6FD 3F3F46 ${OLD_TOGGLES} ${ZINC_TAIL}`,
    sans: sansFromGoogle("Plus Jakarta Sans"),
  },
  {
    id: "plex",
    label: "Plex",
    palette: `09090B E4E4E7 1F2937 A1A1AA 334155 ${OLD_TOGGLES} ${ZINC_TAIL}`,
    sans: sansFromGoogle("IBM Plex Sans"),
    mono: monoFromGoogle("IBM Plex Mono"),
  },
  {
    id: "soft",
    label: "Soft",
    palette: `0B1220 E4E4E7 27272A A1A1AA 3F3F46 ${OLD_TOGGLES} 070C16 E4E4E7 18181B D4D4D8 27272A 09090B 8B9AB6`,
    sans: sansFromGoogle("Nunito"),
    mono: monoFromGoogle("Source Code Pro"),
  },
  {
    id: "bubble",
    label: "Bubble",
    palette: `1B102A E4E4E7 2A1642 FBCFE8 3E2360 ${OLD_TOGGLES} 120A1E E4E4E7 18181B D4D4D8 27272A 09090B E9A8D1`,
    style: "Popup",
    sans: sansFromGoogle("Rubik"),
    mono: monoFromGoogle("Space Mono", [400, 700]),
  },
  {
    id: "graphite",
    label: "Graphite",
    palette: `16181D E6E8EE 23262E F3F4F8 3B3F4B ${OLD_TOGGLES} 111318 E2E5EC 1F222A E6E8EE 363A46 111318 A5ABB9`,
    style: "Standard",
  },
  {
    id: "ocean",
    label: "Ocean",
    palette: `102334 D9EEFF 17405F E8F5FF 2E6A91 ${OLD_TOGGLES} 0B1A29 D6EBFB 17364D E3F2FF 2B6285 0B1A29 8FB8D8`,
    style: "Popup",
  },
  {
    id: "sunset",
    label: "Sunset",
    palette: `2C1324 FFE8F2 542448 FFEAF4 7A3E68 ${OLD_TOGGLES} 1D0D1A FFE4F0 4A2241 FFEBF5 70355F 1D0D1A DFA4C7`,
    style: "Popup",
  },
  {
    id: "forest",
    label: "Forest",
    palette: "0F1A14 E3F2E8 1F3A2B D7F5E1 2F5A42 22C55E 2F4A3A FFFFFF 0B140F DDEFE3 0A120D DDEFE3 27493A 0B140F 8FB8A0",
    accent: "#4ADE80",
  },
  {
    id: "midnight",
    label: "Midnight",
    palette: "0D1024 E6E8FF 1E2352 E6E8FF 343B87 818CF8 3A3F6B FFFFFF 080A1A E6E8FF 060815 E6E8FF 2A3070 080A1A 9AA3E0",
    accent: "#818CF8",
    style: "Popup",
  },
  {
    id: "ember",
    label: "Ember",
    palette: "1C1210 FFEDE3 3A1F18 FFE8DA 5C3326 FB923C 4A2E24 FFFFFF 140B09 FFEDE3 100807 FFEDE3 4F2B20 140B09 D9A98F",
    accent: "#FB923C",
  },
  {
    id: "mono",
    label: "Mono",
    palette: "000000 F5F5F5 1A1A1A FFFFFF 3A3A3A E5E5E5 3A3A3A 000000 000000 F5F5F5 0A0A0A F5F5F5 333333 000000 A3A3A3",
    accent: "#E5E5E5",
    style: "Standard",
  },
];

function themeFromRow(row: PresetRow): ThemeData {
  const hexes = row.palette.split(/\s+/);
  const colors = {} as Record<ColorField, string>;
  COLOR_FIELDS.forEach((field, i) => {
    colors[field] = `#${hexes[i]}`;
  });
  const theme: ThemeData = {
    ...colors,
    label_transparent: true,
    dark_top_bar: true,
    show_headers: true,
    light_images: false,
    button_style: row.style ?? "Flat",
  };
  if (row.accent) theme.accent_color = row.accent;
  theme.font_sans = copyFont(row.sans ?? DEFAULT_FONT_SANS);
  theme.font_mono = copyFont(row.mono ?? DEFAULT_FONT_MONO);
  return theme;
}

/** The gallery of the Theme page, MultiAlt's own look first. */
export const THEME_PRESETS: Array<{ id: string; label: string; theme: ThemeData }> = PRESET_ROWS.map((row) => ({
  id: row.id,
  label: row.label,
  theme: themeFromRow(row),
}));

/** Same values as `ThemeData::default()` in the backend. */
export const DEFAULT_THEME: ThemeData = themeFromRow(PRESET_ROWS[0]);

// ---------------------------------------------------------------------------
// Color helpers
// ---------------------------------------------------------------------------

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const FUNCTIONAL_COLOR = /^rgba?\(.*\)$/i;
const SKY_ACCENT = "#38bdf8";

function cleanColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return HEX_COLOR.test(v) || FUNCTIONAL_COLOR.test(v) ? v : null;
}

const clampByte = (n: number) => Math.min(255, Math.max(0, Math.round(n)));

/** Channels of a color `cleanColor` accepted; anything unreadable is black. */
function toRgb(color: string): Rgb {
  const v = color.trim();
  if (v.startsWith("#")) {
    let digits = v.slice(1);
    if (digits.length === 3) digits = digits.replace(/./g, (d) => d + d);
    const n = parseInt(digits, 16);
    return Number.isNaN(n) ? [0, 0, 0] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const inner = v.slice(v.indexOf("(") + 1, v.lastIndexOf(")"));
  const parts = inner.split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number);
  return [0, 1, 2].map((i) => (Number.isFinite(parts[i]) ? clampByte(parts[i]) : 0)) as Rgb;
}

function hexOf([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

function alpha([r, g, b]: Rgb, a: number): string {
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** `from` moved `amount` (0..1) of the way to `to`, channel by channel. */
function blend(from: Rgb, to: Rgb, amount: number): Rgb {
  return [0, 1, 2].map((i) => clampByte(from[i] + (to[i] - from[i]) * amount)) as Rgb;
}

function relativeLuminance(rgb: Rgb): number {
  const lin = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrast(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Accent of a theme that never chose one: the button text color, unless it is
 * a grey (then a sky blue, as the app always did).
 */
function derivedAccent(buttonsForeground: string): string {
  const rgb = toRgb(buttonsForeground);
  return Math.max(...rgb) - Math.min(...rgb) < 10 ? SKY_ACCENT : buttonsForeground;
}

// ---------------------------------------------------------------------------
// normalizeTheme
// ---------------------------------------------------------------------------

const FONT_SOURCES = new Set(["google", "local", "system"]);

function readWeights(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const kept = new Set<number>();
  for (const w of raw) if (typeof w === "number" && Number.isFinite(w)) kept.add(Math.round(w));
  return [...kept].sort((a, b) => a - b);
}

function normalizeFontSpec(raw: unknown, reserve: ThemeFontSpec): ThemeFontSpec {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return copyFont(reserve);
  const spec = raw as Record<string, unknown>;
  const source = (FONT_SOURCES.has(spec.source as string) ? spec.source : "google") as ThemeFontSpec["source"];
  const family = (typeof spec.family === "string" && spec.family.trim()) || reserve.family;
  const listed = Array.isArray(spec.fallbacks)
    ? spec.fallbacks.filter((f): f is string => typeof f === "string" && f.trim() !== "")
    : [];
  const fallbacks = listed.length > 0 ? listed : [...reserve.fallbacks];

  if (source === "system") return { source, family, fallbacks };

  if (source === "google") {
    const google = spec.google as { weights?: unknown } | undefined;
    let weights = readWeights(google?.weights);
    if (weights.length === 0) weights = reserve.google ? [...reserve.google.weights] : [400, 500];
    return { source, family, fallbacks, google: { weights } };
  }

  const local = (spec.local ?? {}) as { file?: unknown; weight?: unknown; style?: unknown };
  const file = typeof local.file === "string" ? local.file.trim() : "";
  if (!file) return copyFont(reserve);
  const weight = typeof local.weight === "number" && Number.isFinite(local.weight) ? Math.round(local.weight) : 400;
  return { source, family, fallbacks, local: { file, weight, style: local.style === "italic" ? "italic" : "normal" } };
}

const BUTTON_STYLES = new Set(["Flat", "Popup", "Standard"]);

/** Any stored theme, repaired: every field present and every color usable. */
export function normalizeTheme(theme: ThemeData | null | undefined): ThemeData {
  const src = (theme && typeof theme === "object" ? theme : DEFAULT_THEME) as unknown as Record<string, unknown>;
  const fallbackFor = (field: ColorField, buttonsForeground: string): string => {
    if (field === "toggle_on_background") return derivedAccent(buttonsForeground);
    if (field === "toggle_off_background") return DEFAULT_THEME.buttons_border;
    if (field === "toggle_knob_background") return "#FFFFFF";
    return DEFAULT_THEME[field] as string;
  };

  const buttonsForeground = cleanColor(src.buttons_foreground) ?? DEFAULT_THEME.buttons_foreground;
  const colors = {} as Record<ColorField, string>;
  for (const field of COLOR_FIELDS) {
    colors[field] = cleanColor(src[field]) ?? fallbackFor(field, buttonsForeground);
  }

  return {
    ...colors,
    label_transparent: !!src.label_transparent,
    dark_top_bar: !!src.dark_top_bar,
    show_headers: !!src.show_headers,
    light_images: !!src.light_images,
    button_style: BUTTON_STYLES.has(src.button_style as string) ? (src.button_style as string) : "Flat",
    accent_color: cleanColor(src.accent_color) ?? "",
    font_sans: normalizeFontSpec(src.font_sans, DEFAULT_FONT_SANS),
    font_mono: normalizeFontSpec(src.font_mono, DEFAULT_FONT_MONO),
  };
}

// ---------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------

const READABLE = 4.5;
const MIX_STEPS = 20;

/**
 * Muted text that still reads at 4.5:1 on the panel and on the card: the
 * label color pulled step by step toward the panel text, then (if even the
 * text falls short) toward white or black.
 */
function readableMuted(label: Rgb, ink: Rgb, panel: Rgb, card: Rgb): Rgb {
  const reads = (c: Rgb) => contrast(c, panel) >= READABLE && contrast(c, card) >= READABLE;
  const walk = (from: Rgb, to: Rgb): Rgb | null => {
    for (let step = 0; step <= MIX_STEPS; step += 1) {
      const candidate = blend(from, to, step / MIX_STEPS);
      if (reads(candidate)) return candidate;
    }
    return null;
  };
  const toward = walk(label, ink);
  if (toward) return toward;
  const white: Rgb = [255, 255, 255];
  const black: Rgb = [0, 0, 0];
  const worst = (c: Rgb) => Math.min(contrast(c, panel), contrast(c, card));
  const extreme = worst(white) >= worst(black) ? white : black;
  return walk(ink, extreme) ?? extreme;
}

interface Resolved {
  theme: ThemeData;
  accent: string;
  card: Rgb;
  muted: Rgb;
}

function resolve(input: ThemeData): Resolved {
  const theme = normalizeTheme(input);
  const panel = toRgb(theme.accounts_background);
  const card = blend(panel, toRgb(theme.buttons_background), 0.55);
  const muted = readableMuted(toRgb(theme.label_foreground), toRgb(theme.accounts_foreground), panel, card);
  return { theme, accent: theme.accent_color || derivedAccent(theme.buttons_foreground), card, muted };
}

const GENERIC_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy"]);

/**
 * A pilha de fontes do tema, com `var(--font-script)` (index.css) antes da
 * família genérica: as fontes do sistema para árabe, chinês, japonês e coreano,
 * que as fontes latinas do tema não têm. Fica fora dos `fallbacks` salvos.
 */
function fontStack(spec: ThemeFontSpec): string {
  const names = [spec.family, ...spec.fallbacks].map((name) =>
    /[\s,]/.test(name) ? `'${name.replace(/'/g, "\\'")}'` : name
  );
  const last = names[names.length - 1];
  if (names.length > 1 && GENERIC_FAMILIES.has(last)) {
    return [...names.slice(0, -1), "var(--font-script)", last].join(", ");
  }
  return [...names, "var(--font-script)"].join(", ");
}

const RADIUS_BY_STYLE: Record<string, string> = { Standard: "6px", Popup: "10px", Flat: "8px" };

/** Writes the theme on <html> as CSS custom properties and data attributes. */
export function applyThemeCssVariables(input: ThemeData): void {
  const { theme: t, accent, card, muted } = resolve(input);
  const buttons = toRgb(t.buttons_background);
  const accentRgb = toRgb(accent);
  const style = t.button_style;

  const vars: Array<[string, string]> = [
    ["--accounts-bg", t.accounts_background],
    ["--accounts-fg", t.accounts_foreground],
    ["--buttons-bg", t.buttons_background],
    ["--buttons-fg", t.buttons_foreground],
    ["--buttons-bc", t.buttons_border],
    ["--toggle-on-bg", t.toggle_on_background!],
    ["--toggle-off-bg", t.toggle_off_background!],
    ["--toggle-knob-bg", t.toggle_knob_background!],
    ["--forms-bg", t.forms_background],
    ["--forms-fg", t.forms_foreground],
    ["--textboxes-bg", t.textboxes_background],
    ["--textboxes-fg", t.textboxes_foreground],
    ["--textboxes-bc", t.textboxes_border],
    ["--labels-bg", t.label_transparent ? "transparent" : t.label_background],
    ["--labels-fg", t.label_foreground],
    ["--app-bg", t.forms_background],
    ["--app-fg", t.forms_foreground],
    ["--panel-bg", t.accounts_background],
    ["--panel-fg", t.accounts_foreground],
    ["--panel-muted", hexOf(muted)],
    ["--surface-card", hexOf(card)],
    ["--panel-soft", alpha(buttons, 0.55)],
    ["--border-color", t.buttons_border],
    ["--row-hover", alpha(buttons, 0.32)],
    ["--row-selected", alpha(buttons, 0.62)],
    ["--input-focus", alpha(accentRgb, 0.22)],
    ["--accent-color", accent],
    ["--accent-soft", alpha(accentRgb, 0.2)],
    ["--accent-strong", alpha(accentRgb, 0.38)],
    ["--toggle-on-shadow", alpha(toRgb(t.toggle_on_background!), 0.4)],
    ["--titlebar-bg", t.dark_top_bar ? "#09090b" : t.forms_background],
    ["--titlebar-fg", t.dark_top_bar ? "#a1a1aa" : t.forms_foreground],
    ["--titlebar-ink", t.dark_top_bar ? "#f2f3f5" : t.forms_foreground],
    ["--avatar-filter", t.light_images ? "brightness(1.06) contrast(1.04) saturate(1.08)" : "none"],
    ["--font-sans", fontStack(t.font_sans!)],
    ["--font-mono", fontStack(t.font_mono!)],
    ["--button-radius", RADIUS_BY_STYLE[style] ?? "8px"],
    ["--button-shadow", style === "Popup" ? `0 8px 22px ${alpha(buttons, 0.45)}` : "none"],
    ["--button-inset", style === "Standard" ? `inset 0 1px 0 ${alpha(toRgb(t.buttons_foreground), 0.2)}` : "none"],
  ];

  const root = document.documentElement;
  for (const [name, value] of vars) root.style.setProperty(name, value);
  root.dataset.buttonStyle = style;
  root.dataset.themeTone = relativeLuminance(toRgb(t.accounts_background)) > 0.45 ? "light" : "dark";
  root.dataset.showHeaders = t.show_headers ? "true" : "false";

  try {
    void Promise.resolve(applyThemeFontLoading(t.font_sans!, t.font_mono!)).catch(() => undefined);
  } catch {
    // A font that fails to load keeps the fallback stack; the theme still applies.
  }
}

/** The resolved colors of a theme in hex, for surfaces drawn outside the CSS variables. */
export function themeInkTokens(input: ThemeData): {
  ground: string;
  groundInk: string;
  panel: string;
  panelInk: string;
  muted: string;
  accent: string;
} {
  const { theme: t, accent, muted } = resolve(input);
  const hex = (color: string) => hexOf(toRgb(color));
  return {
    ground: hex(t.forms_background),
    groundInk: hex(t.forms_foreground),
    panel: hex(t.accounts_background),
    panelInk: hex(t.accounts_foreground),
    muted: hexOf(muted),
    accent: hex(accent),
  };
}

/**
 * As cores do tema para a página do celular (acesso remoto, PRO): sempre
 * `#rrggbb` minúsculo, que o PC e o celular conferem de novo. Os nomes casam
 * com `ThemeColors` em src-tauri/src/phone_remote/protocol.rs.
 */
export interface PhoneThemeColors {
  appBg: string;
  card: string;
  raised: string;
  well: string;
  text: string;
  muted: string;
  accent: string;
  brand: string;
  ok: string;
  warn: string;
  bad: string;
}

export function phoneThemeColors(input: ThemeData): PhoneThemeColors {
  const { theme: t, accent, card, muted } = resolve(input);
  const hex = (color: string) => hexOf(toRgb(color));
  return {
    appBg: hex(t.forms_background),
    card: hexOf(card),
    raised: hex(t.buttons_background),
    well: hex(t.accounts_background),
    text: hex(t.forms_foreground),
    muted: hexOf(muted),
    accent: hex(accent),
    brand: hex(accent),
    ok: "#3ecf8e",
    warn: "#f5a524",
    bad: "#f46a6a",
  };
}
