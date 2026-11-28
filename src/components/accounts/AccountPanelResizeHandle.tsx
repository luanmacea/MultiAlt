import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useTr } from "../../i18n/text";
import {
  PANEL_DEFAULT_WIDTH,
  PANEL_MIN_WIDTH,
  clampPanelWidth,
  loadPanelWidth,
  panelMaxWidth,
  panelWidthForKey,
  savePanelWidth,
} from "./accountPanelWidth";

const RESIZING_CLASS = "acct-panel-resizing";

/**
 * A largura do painel da conta: a escolhida (gravada) e a que cabe agora na área
 * de contas, medida no pai do painel (grade + painel). Ver accountPanelWidth.ts.
 */
const MIRRORED_KEY: Record<string, string> = { ArrowLeft: "ArrowRight", ArrowRight: "ArrowLeft" };

/** A tela está espelhada (`<html dir="rtl">`, árabe)? */
function isRtl(el: Element): boolean {
  return getComputedStyle(el).direction === "rtl";
}

export function useAccountPanelWidth(panelRef: RefObject<HTMLElement | null>) {
  const [preferred, setPreferred] = useState(loadPanelWidth);
  const [containerWidth, setContainerWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const parent = panelRef.current?.parentElement;
    if (!parent) return;
    const measure = () => setContainerWidth(parent.clientWidth || null);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [panelRef]);

  const commit = useCallback(
    (width: number) => {
      const next = clampPanelWidth(width, containerWidth);
      setPreferred(next);
      savePanelWidth(next);
    },
    [containerWidth]
  );

  const reset = useCallback(() => {
    setPreferred(PANEL_DEFAULT_WIDTH);
    savePanelWidth(PANEL_DEFAULT_WIDTH);
  }, []);

  return {
    width: clampPanelWidth(preferred, containerWidth),
    max: panelMaxWidth(containerWidth),
    containerWidth,
    commit,
    reset,
  };
}

/**
 * O puxador na borda de dentro (esquerda) do painel: arrastar muda a largura,
 * setas do teclado também (← alarga, → estreita, Shift = passo maior, Home/End =
 * mínimo/máximo), duplo clique volta à largura padrão e Esc no meio do arraste
 * desfaz. Durante o arraste a largura vai direto no estilo do painel (sem
 * re-renderizar o painel inteiro a cada pixel); grava ao soltar.
 */
export function AccountPanelResizeHandle({
  panelRef,
  width,
  max,
  containerWidth,
  onCommit,
  onReset,
}: {
  panelRef: RefObject<HTMLElement | null>;
  width: number;
  max: number;
  containerWidth: number | null;
  onCommit: (width: number) => void;
  onReset: () => void;
}) {
  const t = useTr();
  const drag = useRef<{ startX: number; startWidth: number; current: number; pointerId: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  // Soltou fora da janela ou o painel sumiu no meio: nada de cursor preso.
  useEffect(() => () => document.documentElement.classList.remove(RESIZING_CLASS), []);

  function applyLive(next: number) {
    const panel = panelRef.current;
    if (panel) panel.style.width = `${next}px`;
  }

  function end(commit: boolean) {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    setDragging(false);
    document.documentElement.classList.remove(RESIZING_CLASS);
    if (commit && state.current !== state.startWidth) onCommit(state.current);
    else applyLive(width);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { startX: event.clientX, startWidth: width, current: width, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    setDragging(true);
    document.documentElement.classList.add(RESIZING_CLASS);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state) return;
    // A borda é a de dentro (esquerda; direita no árabe, com a tela espelhada):
    // puxar para fora do painel alarga.
    const pulled = isRtl(event.currentTarget) ? event.clientX - state.startX : state.startX - event.clientX;
    const next = clampPanelWidth(state.startWidth + pulled, containerWidth);
    if (next === state.current) return;
    state.current = next;
    applyLive(next);
    event.currentTarget.setAttribute("aria-valuenow", String(next));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      end(false);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onReset();
      return;
    }
    // Com a tela espelhada (árabe) as setas também se invertem.
    const key = isRtl(event.currentTarget) ? MIRRORED_KEY[event.key] ?? event.key : event.key;
    const next = panelWidthForKey(key, width, containerWidth, event.shiftKey);
    if (next === null) return;
    event.preventDefault();
    if (next !== width) onCommit(next);
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("Resize the account panel")}
      aria-valuemin={PANEL_MIN_WIDTH}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      title={t("Drag to resize. Double-click to reset.")}
      data-dragging={dragging ? "true" : undefined}
      data-testid="account-panel-resize"
      className="acct-panel-resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
      onLostPointerCapture={() => end(true)}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}
