import { useState, useRef, useLayoutEffect, useEffect } from "react";
import { createPortal } from "react-dom";
import { HOVER_CLOSE_DELAY_MS } from "./hoverClose";

/**
 * Dica do atributo `title`, desenhada pelo app.
 *
 * No WebView2 a dica nativa do `title` aparece como uma barra escura vazia. Este
 * host, montado uma vez por janela, tira o `title` do elemento enquanto o
 * ponteiro está nele (guardando o texto em `data-title`, para a nativa não ter
 * chance de abrir) e mostra a dica do app no lugar. Nenhum dos `title=` do app
 * precisa mudar.
 *
 * O ponteiro saindo não some com a dica na hora (dono, 07/12/2026): ela fica
 * `HOVER_CLOSE_DELAY_MS` e some; o `title` volta ao elemento na hora. Passar
 * para outro elemento com `title` troca a dica na hora. Escape, clique,
 * rolagem e a janela perdendo o foco escondem na hora.
 */
export const TITLE_TOOLTIP_DELAY_MS = 500;

// ---------------------------------------------------------------------------
// Posição (função pura)
// ---------------------------------------------------------------------------

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const EDGE = 8;
const GAP = 8;
const CURSOR_HEIGHT = 20;
const TALL_ANCHOR = 48;
const WIDE_ANCHOR = 160;

function pin(n: number, low: number, high: number): number {
  return Math.min(Math.max(n, low), Math.max(low, high));
}

/**
 * Onde pôr a dica: acima ou abaixo da faixa que ela não pode cobrir (o
 * elemento, ou em volta do cursor quando o elemento é alto), dentro da janela.
 */
export function placeTitleTooltip({
  anchor,
  pointer,
  size,
  viewport,
}: {
  anchor: Box;
  pointer: { x: number; y: number } | null;
  size: { width: number; height: number };
  viewport: { width: number; height: number };
}): { left: number; top: number; side: "top" | "bottom" } {
  let avoidFrom = anchor.top;
  let avoidTo = anchor.bottom;
  let centerX = (anchor.left + anchor.right) / 2;

  if (pointer) {
    if (anchor.bottom - anchor.top > TALL_ANCHOR) {
      avoidFrom = pointer.y - 4;
      avoidTo = pointer.y + CURSOR_HEIGHT;
      centerX = pointer.x;
    } else {
      avoidTo = Math.max(anchor.bottom, pointer.y + CURSOR_HEIGHT);
      if (anchor.right - anchor.left > WIDE_ANCHOR) centerX = pointer.x;
    }
  }

  const roomAbove = avoidFrom - GAP - EDGE;
  const roomBelow = viewport.height - EDGE - (avoidTo + GAP);
  let side: "top" | "bottom";
  if (size.height <= roomAbove) side = "top";
  else if (size.height <= roomBelow) side = "bottom";
  else side = roomAbove >= roomBelow ? "top" : "bottom";

  const rawTop = side === "top" ? avoidFrom - GAP - size.height : avoidTo + GAP;
  return {
    left: pin(centerX - size.width / 2, EDGE, viewport.width - EDGE - size.width),
    top: pin(rawTop, EDGE, viewport.height - EDGE - size.height),
    side,
  };
}

// ---------------------------------------------------------------------------
// O host
// ---------------------------------------------------------------------------

const WARM_MS = 250;
const MOVE_TOLERANCE = 4;
const PRESENCE_CHECK_MS = 200;
/** Marca o atributo ARIA que o host pôs (e só ele tira). */
const ARIA_MARK = "data-title-aria";

type Source = "pointer" | "focus";

interface Hold {
  el: HTMLElement;
  text: string;
  source: Source;
  /** O `title` saiu do elemento (só pelo ponteiro). */
  lifted: boolean;
  /** Dentro de um `<Tooltip>` do app: tira o `title`, mas não desenha. */
  silent: boolean;
  /** Escondida por Escape/clique/rolagem: só volta depois de o ponteiro sair. */
  muted: boolean;
  pointer: { x: number; y: number } | null;
  observer: MutationObserver | null;
}

interface Shown {
  text: string;
  anchor: Box;
  pointer: { x: number; y: number } | null;
}

const isBlank = (text: string | null): boolean => text === null || text.trim() === "";

function isFormField(el: HTMLElement): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
}

function hasLabel(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): boolean {
  if (el.labels && el.labels.length > 0) return true;
  if (el.closest("label")) return true;
  if (!el.id) return false;
  return Array.from(document.querySelectorAll("label")).some((label) => label.htmlFor === el.id);
}

/** O `title` era o nome acessível do elemento? */
function titleIsTheName(el: HTMLElement): boolean {
  if (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")) return false;
  if (isFormField(el)) return !hasLabel(el);
  if (el instanceof HTMLImageElement) return !el.getAttribute("alt");
  return (el.textContent ?? "").trim() === "";
}

function lendAria(el: HTMLElement, text: string) {
  if (titleIsTheName(el)) {
    el.setAttribute("aria-label", text);
    el.setAttribute(ARIA_MARK, "aria-label");
  } else if (!el.hasAttribute("aria-describedby") && !el.hasAttribute("aria-description")) {
    el.setAttribute("aria-description", text);
    el.setAttribute(ARIA_MARK, "aria-description");
  }
}

function retakeAria(el: HTMLElement, text: string) {
  const which = el.getAttribute(ARIA_MARK);
  if (!which) return;
  if (el.getAttribute(which) === text) el.removeAttribute(which);
  el.removeAttribute(ARIA_MARK);
}

function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

export function TitleTooltipHost({ delayMs = TITLE_TOOLTIP_DELAY_MS }: { delayMs?: number }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const delayRef = useRef(delayMs);
  delayRef.current = delayMs;

  useEffect(() => {
    let hold: Hold | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let linger: ReturnType<typeof setTimeout> | null = null;
    let presence: ReturnType<typeof setInterval> | null = null;
    let visible = false;
    let lastHiddenAt = Number.NEGATIVE_INFINITY;
    let keyboardMode = false;

    const stopTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };

    const stopLinger = () => {
      if (linger !== null) clearTimeout(linger);
      linger = null;
    };

    const hideTip = () => {
      stopTimer();
      stopLinger();
      if (visible) lastHiddenAt = Date.now();
      visible = false;
      setShown(null);
    };

    /** O ponteiro saiu: a dica visível fica mais um respiro antes de sumir. */
    const fadeTip = () => {
      stopTimer();
      if (!visible) {
        hideTip();
        return;
      }
      if (linger === null) linger = setTimeout(hideTip, HOVER_CLOSE_DELAY_MS);
    };

    const showTip = () => {
      stopTimer();
      if (!hold || hold.silent || hold.muted) return;
      stopLinger();
      visible = true;
      setShown({ text: hold.text, anchor: boxOf(hold.el), pointer: hold.pointer });
    };

    const scheduleTip = () => {
      stopTimer();
      if (!hold || hold.silent || hold.muted) return;
      // Ainda visível (no respiro de saída) conta como quente: a dica nova
      // entra na hora no lugar da velha.
      const warm = visible || Date.now() - lastHiddenAt <= WARM_MS;
      if (delayRef.current <= 0 || warm) showTip();
      else timer = setTimeout(showTip, delayRef.current);
    };

    const release = (soft = false) => {
      const current = hold;
      hold = null;
      if (soft) fadeTip();
      else hideTip();
      if (presence !== null) clearInterval(presence);
      presence = null;
      if (!current) return;
      current.observer?.disconnect();
      if (!current.lifted) return;
      const el = current.el;
      // Se o React já pôs um `title` novo nesse meio tempo, o dele vale.
      if (!el.hasAttribute("title")) el.setAttribute("title", current.text);
      el.removeAttribute("data-title");
      retakeAria(el, current.text);
    };

    /** O React trocou o `title` com o ponteiro em cima ("Copy" → "Copied"). */
    const onTitleMutation = () => {
      if (!hold || !hold.lifted) return;
      const el = hold.el;
      const next = el.getAttribute("title");
      if (next === null) return;
      if (isBlank(next)) {
        // Título apagado: solta tudo e deixa o valor que o React pôs.
        hold.observer?.disconnect();
        el.removeAttribute("data-title");
        retakeAria(el, hold.text);
        hold = null;
        hideTip();
        return;
      }
      const which = el.getAttribute(ARIA_MARK);
      if (which && el.getAttribute(which) === hold.text) el.setAttribute(which, next);
      hold.text = next;
      el.removeAttribute("title");
      el.setAttribute("data-title", next);
      if (visible) setShown((prev) => (prev ? { ...prev, text: next } : prev));
    };

    const watchPresence = () => {
      if (presence !== null) return;
      presence = setInterval(() => {
        if (hold && !hold.el.isConnected) release();
      }, PRESENCE_CHECK_MS);
    };

    /** O elemento com `title` mais próximo, subindo a partir do alvo. */
    const titledFrom = (start: EventTarget | null): { el: HTMLElement; text: string } | null => {
      let node = start instanceof Element ? start : null;
      while (node) {
        if (node instanceof HTMLElement || node instanceof SVGElement) {
          if (hold && node === hold.el) return { el: hold.el, text: hold.text };
          if (node.hasAttribute("title")) {
            return node instanceof HTMLElement ? { el: node, text: node.getAttribute("title") ?? "" } : null;
          }
        }
        node = node.parentElement;
      }
      return null;
    };

    const takeByPointer = (el: HTMLElement, text: string, at: { x: number; y: number }) => {
      release(true);
      el.removeAttribute("title");
      el.setAttribute("data-title", text);
      lendAria(el, text);
      const observer = typeof MutationObserver === "function" ? new MutationObserver(onTitleMutation) : null;
      observer?.observe(el, { attributes: true, attributeFilter: ["title"] });
      hold = {
        el,
        text,
        source: "pointer",
        lifted: true,
        silent: el.closest("[data-app-tooltip]") !== null,
        muted: false,
        pointer: at,
        observer,
      };
      watchPresence();
      scheduleTip();
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const found = titledFrom(event.target);
      if (!found || isBlank(found.text)) {
        if (hold?.source === "pointer") release(true);
        return;
      }
      if (hold && found.el === hold.el) return;
      takeByPointer(found.el, found.text, { x: event.clientX, y: event.clientY });
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!hold || hold.source !== "pointer" || visible || hold.muted || hold.silent) return;
      const last = hold.pointer;
      const at = { x: event.clientX, y: event.clientY };
      if (last && Math.hypot(at.x - last.x, at.y - last.y) < MOVE_TOLERANCE) return;
      hold.pointer = at;
      if (timer !== null) scheduleTip();
    };

    const onPointerOut = (event: PointerEvent) => {
      if (!hold || hold.source !== "pointer") return;
      if (!(event.target instanceof Node) || !hold.el.contains(event.target)) return;
      const next = event.relatedTarget;
      if (next instanceof Node && hold.el.contains(next)) return;
      release(true);
    };

    const muteTip = () => {
      if (!hold) return;
      hold.muted = true;
      hideTip();
    };

    const onPointerDown = () => {
      keyboardMode = false;
      muteTip();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.altKey && !event.metaKey) keyboardMode = true;
      if (event.key === "Escape") muteTip();
    };

    const onFocus = (event: FocusEvent) => {
      if (!keyboardMode) return;
      const el = event.target;
      if (!(el instanceof HTMLElement)) return;
      const text = el.getAttribute("title");
      if (isBlank(text)) return;
      release();
      hold = { el, text: text as string, source: "focus", lifted: false, silent: false, muted: false, pointer: null, observer: null };
      watchPresence();
      showTip();
    };

    const onBlur = (event: FocusEvent) => {
      if (hold?.source === "focus" && event.target === hold.el) release();
    };

    const onScroll = (event: Event) => {
      if (!hold) return;
      const scrolled = event.target;
      if (scrolled === document || scrolled === window || (scrolled instanceof Node && scrolled.contains(hold.el))) {
        muteTip();
      }
    };

    // Só o blur da própria janela chega aqui: o de um elemento não borbulha.
    const onWindowBlur = () => muteTip();

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focus", onFocus, true);
    document.addEventListener("blur", onBlur, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", muteTip);
    window.addEventListener("blur", onWindowBlur);

    return () => {
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focus", onFocus, true);
      document.removeEventListener("blur", onBlur, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", muteTip);
      window.removeEventListener("blur", onWindowBlur);
      release();
    };
  }, []);

  return shown ? <TitleTip shown={shown} /> : null;
}

function TitleTip({ shown }: { shown: Shown }) {
  const tipRef = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<{ left: number; top: number; side: "top" | "bottom" } | null>(null);

  // Mede já com o texto e posiciona antes de pintar.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip) return;
    const rect = tip.getBoundingClientRect();
    setSpot(
      placeTitleTooltip({
        anchor: shown.anchor,
        pointer: shown.pointer,
        size: { width: rect.width, height: rect.height },
        viewport: { width: window.innerWidth, height: window.innerHeight },
      })
    );
  }, [shown]);

  return createPortal(
    <div
      data-title-tooltip=""
      className="pointer-events-none fixed z-[1100]"
      style={{ left: spot?.left ?? 0, top: spot?.top ?? 0, opacity: spot ? 1 : 0 }}
    >
      <div
        ref={tipRef}
        role="tooltip"
        className="ui-tooltip whitespace-pre-line break-words animate-tooltip-pop"
        style={{ maxWidth: "320px", transformOrigin: spot?.side === "bottom" ? "center top" : "center bottom" }}
      >
        {shown.text}
      </div>
    </div>,
    document.body
  );
}
