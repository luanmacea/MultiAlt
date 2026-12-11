/*
 * Chave de animações, modo leve e borda RGB (onda 8 do lote RAM+; docs/features/ui-layout.md,
 * "Animações e efeitos"). Lógica pura: o hook `useVisualEffects` escreve o
 * resultado em `<html>` e o index.css (bloco `wave8-visual`) faz o resto.
 *
 * Chaves de `General` no RAMSettings.ini. Chave ausente = o comportamento de
 * sempre: animações ligadas, modo leve desligado, sem borda.
 */

/** A partir de quantos clientes abertos o "mais leve com muitas janelas" liga. */
export const MANY_WINDOWS = 4;

export interface VisualInputs {
  /** `General.Animations`: só "false" desliga. */
  animations?: string;
  /** `General.LighterWithManyWindows`: só "true" liga. */
  lighter?: string;
  /** `General.RgbBorder`: só "true" liga. */
  rgbBorder?: string;
  /** Clientes do Roblox abertos agora (`launchedByProgram.size`). */
  running: number;
  prefersReducedMotion: boolean;
}

export interface VisualState {
  motion: "on" | "off";
  lighter: boolean;
  /** `static`: a borda fica, parada (chave desligada ou movimento reduzido). */
  rgbBorder: "off" | "static" | "animated";
}

export function resolveVisualEffects(input: VisualInputs): VisualState {
  const animationsOn = input.animations !== "false";
  const lighter = input.lighter === "true" && input.running >= MANY_WINDOWS;
  const motion = animationsOn && !lighter ? "on" : "off";
  let rgbBorder: VisualState["rgbBorder"] = "off";
  if (input.rgbBorder === "true" && !lighter) {
    rgbBorder = motion === "on" && !input.prefersReducedMotion ? "animated" : "static";
  }
  return { motion, lighter, rgbBorder };
}
