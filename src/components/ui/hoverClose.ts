import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Regra do dono (07/12/2026): nenhum menu, submenu ou dica fecha na hora em que
 * o mouse sai do gatilho. Fecha depois de um respiro, e o respiro é cancelado
 * quando o ponteiro volta ao gatilho ou entra na própria janelinha — é o que
 * deixa atravessar o vão entre os dois sem a janelinha sumir.
 */
export const HOVER_CLOSE_DELAY_MS = 300;

/**
 * Aberto/fechado de uma janelinha de hover: `enter` abre (na hora, ou depois de
 * `openDelayMs`) e cancela o fechamento pendente; `leave` agenda o fechamento.
 * Ponha `enter`/`leave` no gatilho **e** na janelinha (quando ela é um portal).
 * `openNow`/`closeNow` são para teclado, Escape e clique: na hora.
 */
export function useHoverClose({
  closeDelayMs = HOVER_CLOSE_DELAY_MS,
  openDelayMs = 0,
}: { closeDelayMs?: number; openDelayMs?: number } = {}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const openNow = useCallback(() => {
    cancel();
    setOpen(true);
  }, [cancel]);

  const closeNow = useCallback(() => {
    cancel();
    setOpen(false);
  }, [cancel]);

  const enter = useCallback(() => {
    cancel();
    if (openDelayMs <= 0) {
      setOpen(true);
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      setOpen(true);
    }, openDelayMs);
  }, [cancel, openDelayMs]);

  const leave = useCallback(() => {
    cancel();
    timer.current = setTimeout(() => {
      timer.current = null;
      setOpen(false);
    }, closeDelayMs);
  }, [cancel, closeDelayMs]);

  return { open, enter, leave, openNow, closeNow, cancel };
}

// ---------------------------------------------------------------------------
// Triângulo de intenção (submenus)
// ---------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** O ponto está dentro (ou na borda) do triângulo abc? */
export function pointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** Folga do triângulo: a ponta recua um pouco e a base passa das quinas. */
const APEX_BACKOFF = 4;
const BASE_SLACK = 8;

/**
 * O ponteiro, que estava em `from`, vai em direção ao submenu `panel` (aberto
 * do lado `side`)? Verdadeiro quando `to` está no triângulo entre `from` e a
 * borda do painel virada para o menu pai — o caminho diagonal do item até um
 * item lá embaixo no submenu passa por cima de outros itens do menu pai e não
 * pode fechá-lo.
 */
export function isHeadingToward(from: Point, to: Point, panel: Rect, side: "left" | "right"): boolean {
  const edgeX = side === "right" ? panel.left : panel.right;
  const apex = { x: from.x + (side === "right" ? -APEX_BACKOFF : APEX_BACKOFF), y: from.y };
  const top = { x: edgeX, y: panel.top - BASE_SLACK };
  const bottom = { x: edgeX, y: panel.bottom + BASE_SLACK };
  return pointInTriangle(to, apex, top, bottom);
}
