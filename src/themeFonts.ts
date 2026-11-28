import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { buildGoogleFontsHref } from "./fontPresets";
import type { ThemeFontSpec } from "./types";

/**
 * Loads the theme's fonts into the document: one stylesheet <link> for the
 * Google families and one <style> with an @font-face per local font file
 * (RAMThemeFonts, resolved by the backend; only inside the app window).
 */

const GOOGLE_LINK_ID = "ram-google-fonts";
const LOCAL_FACES_ID = "ram-local-font-faces";

interface LocalFace {
  family: string;
  file: string;
  weight: number;
  style: "normal" | "italic";
}

/** Signature of the local faces already written, so a repaint skips the backend. */
let writtenFacesKey: string | null = null;

function cssString(raw: string): string {
  return `'${raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function faceWeight(weight: number): number {
  if (!Number.isFinite(weight)) return 400;
  return Math.min(1000, Math.max(1, Math.round(weight)));
}

function syncGoogleLink(specs: ThemeFontSpec[]): void {
  const href = buildGoogleFontsHref(specs);
  const current = document.getElementById(GOOGLE_LINK_ID) as HTMLLinkElement | null;
  if (!href) {
    current?.remove();
    return;
  }
  if (current) {
    if (current.getAttribute("href") !== href) current.setAttribute("href", href);
    return;
  }
  const link = document.createElement("link");
  link.id = GOOGLE_LINK_ID;
  link.rel = "stylesheet";
  link.setAttribute("href", href);
  document.head.appendChild(link);
}

function dropLocalFaces(): void {
  document.getElementById(LOCAL_FACES_ID)?.remove();
}

function localFacesOf(specs: ThemeFontSpec[]): LocalFace[] {
  const faces: LocalFace[] = [];
  for (const spec of specs) {
    const file = spec.source === "local" ? spec.local?.file?.trim() : "";
    if (!file || !spec.local) continue;
    faces.push({
      family: spec.family,
      file,
      weight: faceWeight(spec.local.weight),
      style: spec.local.style === "italic" ? "italic" : "normal",
    });
  }
  return faces;
}

function facesKey(faces: LocalFace[]): string {
  return faces
    .map((f) => [f.family, f.file, f.weight, f.style].join("\u0000"))
    .sort()
    .join("\u0001");
}

async function writeLocalFaces(faces: LocalFace[]): Promise<void> {
  const key = facesKey(faces);
  if (key === writtenFacesKey && document.getElementById(LOCAL_FACES_ID)) return;
  writtenFacesKey = key;
  try {
    const rules: string[] = [];
    for (const face of faces) {
      const absolute = await invoke<string>("resolve_theme_font_asset", { file: face.file });
      rules.push(
        [
          "@font-face {",
          `  font-family: ${cssString(face.family)};`,
          `  src: url(${cssString(convertFileSrc(absolute))});`,
          `  font-weight: ${face.weight};`,
          `  font-style: ${face.style};`,
          "  font-display: swap;",
          "}",
        ].join("\n")
      );
    }
    let style = document.getElementById(LOCAL_FACES_ID) as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = LOCAL_FACES_ID;
      document.head.appendChild(style);
    }
    style.textContent = rules.join("\n\n");
  } catch (error) {
    // Forget the combination so the next theme paint tries again.
    writtenFacesKey = null;
    dropLocalFaces();
    throw error;
  }
}

/** Makes `fontSans` and `fontMono` available to the page. */
export async function applyThemeFontLoading(fontSans: ThemeFontSpec, fontMono: ThemeFontSpec): Promise<void> {
  const specs = [fontSans, fontMono];
  syncGoogleLink(specs);

  const faces = isTauri() ? localFacesOf(specs) : [];
  if (faces.length === 0) {
    writtenFacesKey = null;
    dropLocalFaces();
    return;
  }
  await writeLocalFaces(faces).catch(() => undefined);
}
