import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HOVER_CLOSE_DELAY_MS } from "./hoverClose";

/**
 * Dica do app em volta de um elemento. Abre quando o ponteiro para em cima (ou
 * na hora, pelo foco do teclado) e é desenhada num portal no `<body>`, para não
 * ser cortada por contêiner com rolagem.
 *
 * O mouse saindo não a fecha na hora (dono, 07/12/2026): fecha
 * `HOVER_CLOSE_DELAY_MS` depois, e voltar ao gatilho cancela. Com `interactive`
 * a dica recebe o ponteiro e fica aberta enquanto ele está em cima dela (para
 * dica que se lê com calma ou tem algo para clicar); sem ele, o clique passa
 * por ela. Uma dica por vez: abrir outra fecha a anterior na hora.
 *
 * O invólucro leva `data-app-tooltip`: o `TitleTooltipHost` vê o marcador e não
 * desenha uma segunda dica para um `title=` lá dentro.
 */
type Side = "top" | "bottom" | "right";

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: Side;
  maxWidth?: number;
  delayMs?: number;
  showArrow?: boolean;
  anchor?: "wrap" | "contents";
  /** A dica recebe o ponteiro e fica aberta enquanto ele está em cima. */
  interactive?: boolean;
}

/** Quantas dicas do app estão abertas e quando a última fechou (entre todas). */
const shared: { openCount: number; lastClosedAt: number; closeCurrent: (() => void) | null } = {
  openCount: 0,
  lastClosedAt: Number.NEGATIVE_INFINITY,
  closeCurrent: null,
};
const WARM_MS = 250;
const EDGE = 12;
const FLIP_ROOM = 56;

interface Placement {
  x: number;
  y: number;
  side: Side;
}

const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), Math.max(low, high));

function placeAround(rect: DOMRect, wanted: Side): Placement {
  const { innerWidth: vw, innerHeight: vh } = window;
  let side = wanted;
  if (side === "top" && rect.top < FLIP_ROOM) side = "bottom";
  let x: number;
  let y: number;
  if (side === "right") {
    x = rect.right + 10;
    y = rect.top + rect.height / 2;
  } else {
    x = rect.left + rect.width / 2;
    y = side === "top" ? rect.top - 8 : rect.bottom + 8;
  }
  return { x: clamp(x, EDGE, vw - EDGE), y: clamp(y, EDGE, vh - EDGE), side };
}

// O ponto de referência é a ponta da dica; a translação a encosta nele.
const SHIFT: Record<Side, string> = {
  top: "translate(-50%, -100%)",
  bottom: "translate(-50%, 0)",
  right: "translate(0, -50%)",
};
const ORIGIN: Record<Side, string> = {
  top: "center bottom",
  bottom: "center top",
  right: "left center",
};
const ARROW_CLASS: Record<Side, string> = {
  top: "left-1/2 top-full -translate-x-1/2 -translate-y-1/2",
  bottom: "left-1/2 bottom-full -translate-x-1/2 translate-y-1/2",
  right: "right-full top-1/2 -translate-y-1/2 translate-x-1/2",
};

export function Tooltip({
  content,
  children,
  side = "top",
  maxWidth = 280,
  delayMs = 350,
  showArrow = false,
  anchor = "wrap",
  interactive = false,
}: TooltipProps) {
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);

  const cancelPending = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  // Conta as abertas e marca a hora do fechamento (inclusive ao desmontar).
  // Uma por vez: a que abre fecha a que ainda estava no respiro de fechamento.
  useEffect(() => {
    if (!open) return;
    shared.openCount += 1;
    const closeMe = () => {
      cancelPending();
      setOpen(false);
    };
    if (shared.closeCurrent) shared.closeCurrent();
    shared.closeCurrent = closeMe;
    return () => {
      shared.openCount -= 1;
      shared.lastClosedAt = Date.now();
      if (shared.closeCurrent === closeMe) shared.closeCurrent = null;
    };
  }, [open]);

  useEffect(() => cancelPending, []);

  const anchorElement = useCallback((): Element | null => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return null;
    return anchor === "contents" ? wrapper.firstElementChild : wrapper;
  }, [anchor]);

  const measure = useCallback(() => {
    const target = anchorElement();
    if (target) setPlacement(placeAround(target.getBoundingClientRect(), side));
  }, [anchorElement, side]);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [open, measure]);

  const show = () => {
    cancelPending();
    setOpen(true);
  };

  const hide = () => {
    cancelPending();
    setOpen(false);
  };

  const hideSoon = () => {
    cancelPending();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const onPointerEnter = () => {
    if (open) {
      cancelPending();
      return;
    }
    const warm = shared.openCount > 0 || Date.now() - shared.lastClosedAt <= WARM_MS;
    if (delayMs <= 0 || warm) {
      show();
      return;
    }
    cancelPending();
    timerRef.current = setTimeout(show, delayMs);
  };

  const onBlur = (event: FocusEvent<HTMLSpanElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && wrapperRef.current?.contains(next)) return;
    hide();
  };

  const tipSide = placement?.side ?? side;

  return (
    <>
      <span
        ref={wrapperRef}
        data-app-tooltip=""
        className={anchor === "contents" ? "contents" : "inline-flex"}
        onMouseEnter={onPointerEnter}
        onMouseLeave={open ? hideSoon : hide}
        onFocus={show}
        onBlur={onBlur}
      >
        {children}
      </span>
      {open &&
        createPortal(
          <div
            className={`${interactive ? "" : "pointer-events-none "}fixed z-[200]`}
            style={{
              left: placement?.x ?? 0,
              top: placement?.y ?? 0,
              transform: SHIFT[tipSide],
              opacity: placement ? 1 : 0,
            }}
            onMouseEnter={interactive ? cancelPending : undefined}
            onMouseLeave={interactive ? hideSoon : undefined}
          >
            <div
              role="tooltip"
              className="ui-tooltip animate-tooltip-pop relative"
              style={{ maxWidth: `${maxWidth}px`, transformOrigin: ORIGIN[tipSide] }}
            >
              {content}
              {showArrow && (
                <span
                  aria-hidden="true"
                  className={`absolute h-2 w-2 rotate-45 bg-inherit ${ARROW_CLASS[tipSide]}`}
                />
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
