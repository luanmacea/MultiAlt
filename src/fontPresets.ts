import type { ThemeFontSpec } from "./types";

/** Which slot of the theme a Google font fills: body text or code/numbers. */
export type FontKind = "sans" | "mono";

/** A Google Fonts family the Theme page offers in its font lists. */
export interface GoogleFontPreset {
  /** Slot it belongs to, the id the lists use, and what the list shows. */
  kind: FontKind; id: string; label: string;
  /** Google Fonts family, the weights asked for, and the local stack behind it. */
  family: string; weights: number[]; fallbacks: string[];
}

const SANS_STACK = ["system-ui", "-apple-system", "Segoe UI", "sans-serif"];
const MONO_STACK = ["Cascadia Code", "Consolas", "monospace"];
const LIGHT_TO_BOLD = [300, 400, 500, 600, 700];

/**
 * One row per family: the family name doubles as the label, and the id is the
 * name in kebab case. Only the weights differ from the slot's usual range.
 */
function catalog(kind: FontKind, rows: Array<[family: string, weights: number[]]>): GoogleFontPreset[] {
  const fallbacks = kind === "sans" ? SANS_STACK : MONO_STACK;
  return rows.map(([family, weights]) => ({
    kind,
    id: family.toLowerCase().replace(/\s+/g, "-"),
    label: family,
    family,
    weights: [...weights],
    fallbacks: [...fallbacks],
  }));
}

export const SANS_GOOGLE_PRESETS: GoogleFontPreset[] = catalog("sans", [
  ["Outfit", LIGHT_TO_BOLD],
  ["Inter", LIGHT_TO_BOLD],
  ["Roboto", [300, 400, 500, 700]],
  ["Poppins", LIGHT_TO_BOLD],
  ["Nunito", LIGHT_TO_BOLD],
  ["Space Grotesk", LIGHT_TO_BOLD],
  ["Plus Jakarta Sans", LIGHT_TO_BOLD],
  ["IBM Plex Sans", LIGHT_TO_BOLD],
  ["Noto Sans", LIGHT_TO_BOLD],
  ["Rubik", LIGHT_TO_BOLD],
  ["DM Sans", LIGHT_TO_BOLD],
  ["Manrope", LIGHT_TO_BOLD],
]);

export const MONO_GOOGLE_PRESETS: GoogleFontPreset[] = catalog("mono", [
  ["JetBrains Mono", [400, 500]],
  ["Fira Code", [400, 500, 600]],
  ["IBM Plex Mono", [400, 500, 600]],
  ["Source Code Pro", [400, 500, 600]],
  ["Roboto Mono", [400, 500, 600]],
  ["Space Mono", [400, 700]],
]);

/** The theme font spec that loads `preset` from Google Fonts. */
export function googlePresetToSpec(preset: GoogleFontPreset): ThemeFontSpec {
  const { family, fallbacks, weights } = preset;
  return { source: "google", family, fallbacks, google: { weights } };
}

/** `Plus Jakarta Sans` -> `Plus+Jakarta+Sans`; anything else percent-encoded. */
function familyParam(family: string): string {
  return family
    .split(" ")
    .map((word) => encodeURIComponent(word))
    .join("+");
}

/**
 * The css2 stylesheet address for every Google font among `specs`, or null when
 * none of them comes from Google. A family that appears twice is asked once,
 * with the union of its weights.
 */
export function buildGoogleFontsHref(specs: ThemeFontSpec[]): string | null {
  const weightsByFamily = new Map<string, Set<number>>();
  for (const spec of specs) {
    if (spec.source !== "google") continue;
    const family = spec.family.trim();
    if (!family) continue;
    let bucket = weightsByFamily.get(family);
    if (!bucket) {
      bucket = new Set<number>();
      weightsByFamily.set(family, bucket);
    }
    for (const w of spec.google?.weights ?? []) bucket.add(w);
  }
  if (weightsByFamily.size === 0) return null;

  const params: string[] = [];
  weightsByFamily.forEach((bucket, family) => {
    const list = bucket.size > 0 ? [...bucket].sort((a, b) => a - b) : [400, 500];
    params.push(`family=${familyParam(family)}:wght@${list.join(";")}`);
  });
  return `https://fonts.googleapis.com/css2?${params.join("&")}&display=swap`;
}
