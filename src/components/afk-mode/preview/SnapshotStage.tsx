import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { AppWindow, RefreshCw } from "lucide-react";
import type { AfkPoint } from "../../../afkClickPoint";
import { useTr } from "../../../i18n/text";
import { nudgePoint, pointFromClient, roundPct, snapshotAgeSeconds, type SnapshotErrorCode } from "../../../windowSnapshot";
import type { SnapshotState } from "./useWindowSnapshot";
import { useNow } from "./useWindowSnapshot";

type Translate = ReturnType<typeof useTr>;

/** A frase de uma foto que não deu certo. */
export function snapshotErrorText(t: Translate, code: SnapshotErrorCode): string {
  switch (code) {
    case "noWindow":
      return t("This account has no Roblox client open right now.");
    case "minimized":
      return t("The window is minimized. Restore it, then refresh.");
    case "notResponding":
      return t("The window is not responding. Try again in a moment.");
    case "blank":
      return t("The picture of the window came out blank. Bring the window to the front, then refresh.");
    case "unavailable":
      return t("The preview only works on Windows.");
    default:
      return t("Could not take a picture of the window.");
  }
}

/**
 * A moldura da foto da janela: o título ("Roblox · conta"), há quanto tempo a
 * foto foi tirada e o Refresh; embaixo, a imagem com o que se desenha por cima
 * (`children`, posicionado em % da imagem). Sem foto, a mensagem do estado.
 */
export function SnapshotStage({
  title,
  snapshot,
  onRefresh,
  overlayRef,
  empty,
  children,
  footer,
  testId,
  size = "sm",
}: {
  title: string;
  snapshot: SnapshotState & { refresh?: () => void };
  onRefresh: () => void;
  overlayRef?: RefObject<HTMLDivElement | null>;
  /** O que mostrar sem foto pedida (sem conta, conta sem cliente). */
  empty?: ReactNode;
  children?: ReactNode;
  /** Embaixo da imagem, dentro da moldura (a faixa das teclas no editor). */
  footer?: ReactNode;
  testId?: string;
  size?: "sm" | "lg";
}) {
  const t = useTr();
  const now = useNow(snapshot.status === "ready");
  const shot = snapshot.shot;
  const idle = snapshot.status === "idle";
  const age = snapshot.takenAt !== null ? snapshotAgeSeconds(snapshot.takenAt, now) : null;
  const stamp =
    snapshot.status === "loading"
      ? t("Updating...")
      : age === null
        ? null
        : age < 1
          ? t("Updated just now")
          : t("Updated {{seconds}} s ago", { seconds: age });

  return (
    <div className="snap-frame" data-size={size} data-testid={testId} data-state={snapshot.status}>
      <div className="snap-head">
        <AppWindow size={13} strokeWidth={1.8} aria-hidden className="shrink-0" />
        <span className="min-w-0 truncate">
          Roblox{title ? ` · ${title}` : ""}
        </span>
        <span className="snap-stamp" role="status">
          {idle ? null : stamp}
        </span>
        {!idle ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={snapshot.status === "loading"}
            aria-label={t("Refresh the preview")}
            title={t("Refresh the preview")}
            className="afk-icon-btn"
          >
            <RefreshCw size={13} strokeWidth={1.8} aria-hidden />
          </button>
        ) : null}
      </div>
      {shot ? (
        <div
          className="snap-image"
          style={{
            aspectRatio: `${shot.width} / ${shot.height}`,
            // A grande (editor) nunca passa da altura da janela do app: com o Roblox
            // em 800×600 a foto descia além da borda e cortava os círculos de baixo.
            ...(size === "lg"
              ? { maxWidth: `calc((100vh - 320px) * ${shot.width} / ${shot.height})`, marginInline: "auto" }
              : null),
          }}
        >
          <img
            src={`data:image/png;base64,${shot.pngBase64}`}
            alt={t("Picture of {{name}}'s Roblox window", { name: title })}
            draggable={false}
          />
          <div ref={overlayRef} className="snap-overlay">
            {children}
          </div>
        </div>
      ) : (
        <div className="snap-message">
          {idle
            ? empty
            : snapshot.status === "loading"
              ? t("Taking a picture of the window...")
              : snapshotErrorText(t, snapshot.error ?? "captureFailed")}
        </div>
      )}
      {footer}
    </div>
  );
}

/**
 * Um ponto na foto que se arrasta (ponteiro) ou anda com as setas (1%, 0.1%
 * com Shift). Enquanto arrasta, só a tela muda; `onCommit` recebe o ponto ao
 * soltar — é ali que se grava.
 */
export function DraggableMarker({
  point,
  overlayRef,
  label,
  children,
  disabled = false,
  selected = false,
  dashed = false,
  className = "",
  testId,
  onSelect,
  onCommit,
}: {
  point: AfkPoint;
  overlayRef: RefObject<HTMLDivElement | null>;
  label: string;
  children?: ReactNode;
  disabled?: boolean;
  selected?: boolean;
  dashed?: boolean;
  className?: string;
  testId?: string;
  onSelect?: () => void;
  onCommit?: (point: AfkPoint) => void;
}) {
  const [live, setLive] = useState<AfkPoint | null>(null);
  const dragging = useRef<{ id: number; moved: boolean } | null>(null);
  // Ponto novo de fora (outra conta, desfazer) vale na hora.
  useEffect(() => {
    if (!dragging.current) setLive(null);
  }, [point.x, point.y]);
  const shown = live ?? point;
  const movable = !disabled && !!onCommit;

  function at(e: PointerEvent<HTMLButtonElement>): AfkPoint | null {
    const rect = overlayRef.current?.getBoundingClientRect();
    return rect ? pointFromClient(e.clientX, e.clientY, rect) : null;
  }

  function onPointerDown(e: PointerEvent<HTMLButtonElement>) {
    onSelect?.();
    if (!movable || e.button !== 0) return;
    e.preventDefault();
    // O preventDefault tira o foco que o clique daria; sem ele as setas só
    // funcionavam depois de um Tab (achado no teste real de 21/11/2026).
    e.currentTarget.focus({ preventScroll: true });
    dragging.current = { id: e.pointerId, moved: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom e ponteiros sintéticos: sem captura, o arrasto segue igual.
    }
  }

  function onPointerMove(e: PointerEvent<HTMLButtonElement>) {
    if (!dragging.current || dragging.current.id !== e.pointerId) return;
    const next = at(e);
    if (!next) return;
    dragging.current.moved = true;
    setLive(next);
  }

  function onPointerUp(e: PointerEvent<HTMLButtonElement>) {
    const drag = dragging.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragging.current = null;
    const next = drag.moved ? at(e) ?? live : null;
    if (next && (next.x !== roundPct(point.x) || next.y !== roundPct(point.y))) {
      setLive(next);
      onCommit?.(next);
    } else {
      setLive(null);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (!movable) return;
    const next = nudgePoint(shown, e.key, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    setLive(next);
    onCommit?.(next);
  }

  return (
    <button
      type="button"
      className={`snap-marker ${className}`}
      data-selected={selected ? "true" : undefined}
      data-dashed={dashed ? "true" : undefined}
      data-movable={movable ? "true" : undefined}
      data-testid={testId}
      aria-label={label}
      aria-pressed={onSelect ? selected : undefined}
      title={label}
      style={{ left: `${roundPct(shown.x)}%`, top: `${roundPct(shown.y)}%` }}
      onClick={onSelect}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        dragging.current = null;
        setLive(null);
      }}
      onKeyDown={onKeyDown}
      tabIndex={movable || onSelect ? 0 : -1}
    >
      {children}
    </button>
  );
}
