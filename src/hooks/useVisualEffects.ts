import { useEffect, useState } from "react";
import { resolveVisualEffects } from "../visualEffects";

const REDUCED = "(prefers-reduced-motion: reduce)";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => !!window.matchMedia?.(REDUCED).matches);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED);
    if (!query) return;
    const onChange = () => setReduced(query.matches);
    onChange();
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

interface VisualSettings {
  Animations?: string;
  LighterWithManyWindows?: string;
  RgbBorder?: string;
}

/**
 * Escreve em `<html>` o que a chave de animações, o modo leve e a borda RGB
 * pedem (`data-motion`, `data-lighter`, `data-rgb-border`); o CSS lê esses
 * atributos. Sem nenhuma chave gravada não escreve nada.
 */
export function useVisualEffects(general: VisualSettings | undefined, running: number): void {
  const prefersReducedMotion = usePrefersReducedMotion();
  const animations = general?.Animations;
  const lighter = general?.LighterWithManyWindows;
  const rgbBorder = general?.RgbBorder;

  useEffect(() => {
    const state = resolveVisualEffects({ animations, lighter, rgbBorder, running, prefersReducedMotion });
    const root = document.documentElement;
    if (state.motion === "off") root.dataset.motion = "off";
    else delete root.dataset.motion;
    if (state.lighter) root.dataset.lighter = "on";
    else delete root.dataset.lighter;
    if (state.rgbBorder === "off") delete root.dataset.rgbBorder;
    else root.dataset.rgbBorder = state.rgbBorder;
  }, [animations, lighter, rgbBorder, running, prefersReducedMotion]);

  useEffect(
    () => () => {
      const root = document.documentElement;
      delete root.dataset.motion;
      delete root.dataset.lighter;
      delete root.dataset.rgbBorder;
    },
    []
  );
}
