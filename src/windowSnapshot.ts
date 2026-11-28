/**
 * A foto da janela de uma conta (`window_snapshot`, commands/window_snapshot.rs)
 * e a conta entre a posição na tela e a porcentagem da janela, que é como os
 * pontos de clique são guardados (`afkClickPoint.ts`, passos de clique das
 * gravações). Ver docs/features/afk-mode.md, "Pré-visualização".
 *
 * Grátis: a pré-visualização do AFK clicks usa; o editor de gravações (PRO)
 * também.
 */
import { invoke } from "@tauri-apps/api/core";
import type { AfkPoint } from "./afkClickPoint";

export interface WindowSnapshot {
  /** Tamanho da imagem (já reduzida). */
  width: number;
  height: number;
  /** Tamanho da área interna da janela, em pixels. */
  sourceWidth: number;
  sourceHeight: number;
  pngBase64: string;
}

/** Os códigos de erro que o backend devolve. */
export type SnapshotErrorCode = "noWindow" | "minimized" | "notResponding" | "blank" | "captureFailed" | "unavailable";

const CODES: readonly SnapshotErrorCode[] = ["noWindow", "minimized", "notResponding", "blank", "captureFailed", "unavailable"];

/** Larguras pedidas: a miniatura do painel é pequena; o editor, grande. */
export const AFK_PREVIEW_WIDTH = 640;
export const EDITOR_PREVIEW_WIDTH = 1280;

export function snapshotErrorCode(raw: unknown): SnapshotErrorCode {
  const text = String(raw ?? "");
  return (CODES as readonly string[]).includes(text) ? (text as SnapshotErrorCode) : "captureFailed";
}

export function takeWindowSnapshot(userId: number, maxWidth: number): Promise<WindowSnapshot> {
  return invoke<WindowSnapshot>("window_snapshot", { userId, maxWidth });
}

/** Porcentagem com uma casa, dentro de 0–100 (o resto do app guarda assim). */
export function roundPct(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

export interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * O ponto (em % da janela) embaixo do ponteiro, sobre a imagem desenhada em
 * `rect`. A imagem é a área interna inteira, então a conta é direta. Fora da
 * imagem, gruda na borda. Imagem sem tamanho (ainda não desenhada): `null`.
 */
export function pointFromClient(clientX: number, clientY: number, rect: StageRect): AfkPoint | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return {
    x: roundPct(((clientX - rect.left) / rect.width) * 100),
    y: roundPct(((clientY - rect.top) / rect.height) * 100),
  };
}

/** O caminho inverso: onde o ponto cai na imagem, em pixels a partir do canto. */
export function clientFromPoint(point: AfkPoint, rect: StageRect): { x: number; y: number } {
  return {
    x: rect.left + (roundPct(point.x) / 100) * rect.width,
    y: rect.top + (roundPct(point.y) / 100) * rect.height,
  };
}

/** Setas do teclado no marcador: 1% por toque, 0.1% com Shift (ajuste fino). */
export function nudgePoint(point: AfkPoint, key: string, fine: boolean): AfkPoint | null {
  const step = fine ? 0.1 : 1;
  switch (key) {
    case "ArrowLeft":
      return { x: roundPct(point.x - step), y: roundPct(point.y) };
    case "ArrowRight":
      return { x: roundPct(point.x + step), y: roundPct(point.y) };
    case "ArrowUp":
      return { x: roundPct(point.x), y: roundPct(point.y - step) };
    case "ArrowDown":
      return { x: roundPct(point.x), y: roundPct(point.y + step) };
    default:
      return null;
  }
}

/** Segundos inteiros desde a foto (nunca negativo). */
export function snapshotAgeSeconds(takenAt: number, now: number): number {
  return Math.max(0, Math.floor((now - takenAt) / 1000));
}
