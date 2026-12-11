import { useLayoutEffect, useRef, type DependencyList, type RefObject } from "react";

/**
 * Regra única dos menus, submenus e popovers que crescem com os dados da pessoa
 * (grupos, contas, presets, servidores VIP, versões...): **cabem na janela e
 * rolam por dentro**. Relato da v3.1.0: com muitos grupos o submenu "Move to a
 * group" passava da borda de baixo, sem rolagem.
 *
 * `fitToViewport` mede a caixa já aberta e:
 * - escolhe o lado (abaixo/acima do âncora) com mais espaço, quando há âncora;
 * - limita a altura ao espaço da janela (margem de 8 px) e põe a rolagem no
 *   `scroller` — a própria caixa, ou uma lista interna quando a caixa tem algo
 *   que sai dela (submenu, ponte de hover): `overflow-y: auto` também corta na
 *   horizontal;
 * - desloca a caixa para dentro da janela com a propriedade CSS `translate`,
 *   que não briga com o `transform` das animações de entrada.
 *
 * Não zera nada antes de medir (a altura natural sai do `scrollHeight`), então
 * medir de novo não perde a posição da rolagem. Menus `fixed` que já se
 * posicionam sozinhos (ContextMenu, FloatingMenu...) usam só o teto em CSS
 * (`max-height: calc(100vh - 16px)`) mais a lista que rola; o `<select>` nativo
 * é desenhado pelo sistema e não precisa disto.
 */

export const VIEWPORT_EDGE = 8;
/** Abaixo disso, encolher fica apertado demais: a caixa usa a janela inteira e se desloca. */
const MIN_ROOM = 160;

export type FitPlacement = "below" | "above" | "side-top" | "side-bottom";

export interface FitOptions {
  /** Quem rola quando falta altura. Padrão: a própria caixa. */
  scroller?: HTMLElement | null;
  /** O elemento que abriu a caixa (botão, linha do menu). */
  anchor?: HTMLElement | null;
  /**
   * Onde a caixa fica em relação ao âncora: abaixo/acima (vira para o outro
   * lado se lá couber mais) ou ao lado, alinhada pelo topo/base do âncora.
   * Sem âncora a caixa fica onde o CSS a pôs e só é empurrada para dentro.
   */
  placement?: FitPlacement;
  /** Abaixo/acima: o vão até o âncora (padrão 4). Ao lado: quanto o topo/base passa do âncora (padrão 6). */
  offset?: number;
  /**
   * Não sobe por cima da barra de título (padrão: sim). A barra (`z-40`) pinta
   * por cima dos popovers que moram na área principal — visto no harness com o
   * menu das ações em lote. Quem já fica por cima dela (o menu da conta, `z-50`
   * na raiz, e os submenus dele) passa `false`.
   */
  belowTitleBar?: boolean;
}

/** Onde começa a área livre no alto: abaixo da barra de título, se houver. */
function topEdge(belowTitleBar: boolean): number {
  if (!belowTitleBar) return VIEWPORT_EDGE;
  const bar = document.querySelector(".theme-titlebar");
  const bottom = bar ? bar.getBoundingClientRect().bottom : 0;
  return Math.max(VIEWPORT_EDGE, bottom > 0 ? bottom + 4 : 0);
}

const shifts = new WeakMap<HTMLElement, { x: number; y: number }>();

function clamp(value: number, min: number, max: number): number {
  return max < min ? min : Math.min(Math.max(value, min), max);
}

/** Altura natural da caixa, respeitando um `max-height` que o CSS já dê ao scroller. */
function naturalHeight(box: DOMRect, scroller: HTMLElement): number {
  if (!(scroller.scrollHeight > 0)) return box.height;
  const inline = scroller.style.maxHeight;
  scroller.style.maxHeight = "";
  const cssMax = parseFloat(getComputedStyle(scroller).maxHeight);
  scroller.style.maxHeight = inline;
  const border = Math.max(0, scroller.offsetHeight - scroller.clientHeight);
  const content = Number.isFinite(cssMax) ? Math.min(scroller.scrollHeight, cssMax - border) : scroller.scrollHeight;
  return box.height - scroller.clientHeight + content;
}

export function fitToViewport(box: HTMLElement, options: FitOptions = {}): void {
  const edge = VIEWPORT_EDGE;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const scroller = options.scroller ?? box;
  const prev = shifts.get(box) ?? { x: 0, y: 0 };
  const r = box.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return; // fechado (display: none)

  const naturalTop = r.top - prev.y;
  const naturalLeft = r.left - prev.x;
  const chrome = Math.max(0, r.height - scroller.clientHeight);
  const natural = naturalHeight(r, scroller);
  const minTop = topEdge(options.belowTitleBar ?? true);
  let height = Math.min(natural, vh - edge - minTop);
  let top = naturalTop;

  const anchor = options.anchor?.getBoundingClientRect();
  const placement = options.placement;
  if (anchor && (placement === "below" || placement === "above")) {
    const gap = options.offset ?? 4;
    const below = vh - edge - (anchor.bottom + gap);
    const above = anchor.top - gap - minTop;
    let side = placement;
    if (side === "below" && natural > below && above > below) side = "above";
    else if (side === "above" && natural > above && below > above) side = "below";
    const space = side === "below" ? below : above;
    if (space >= Math.min(natural, MIN_ROOM)) height = Math.min(natural, space);
    top = side === "below" ? anchor.bottom + gap : anchor.top - gap - height;
  } else if (anchor && placement === "side-top") {
    top = anchor.top - (options.offset ?? 6);
  } else if (anchor && placement === "side-bottom") {
    top = anchor.bottom + (options.offset ?? 6) - height;
  }

  top = clamp(top, minTop, vh - edge - height);
  const left = clamp(naturalLeft, edge, vw - edge - r.width);
  const dx = Math.round(left - naturalLeft);

  const previousCap = scroller.style.maxHeight;
  if (height < natural) {
    scroller.style.maxHeight = `${Math.max(0, Math.floor(height - chrome))}px`;
    scroller.style.overflowY = "auto";
  } else {
    scroller.style.maxHeight = "";
    scroller.style.overflowY = "";
  }
  // Caixa presa pela base no CSS (`bottom-full`, `bottom-0`): mudar o teto já
  // mudou o topo dela. Mede de novo para não deslocar duas vezes.
  const settledTop =
    scroller.style.maxHeight !== previousCap ? box.getBoundingClientRect().top - prev.y : naturalTop;
  const dy = Math.round(top - settledTop);
  box.style.translate = dx || dy ? `${dx}px ${dy}px` : "";
  shifts.set(box, { x: dx, y: dy });
}

/**
 * Ajusta a caixa de `ref` ao abrir (`open`), quando a janela muda de tamanho e
 * quando `deps` mudam (passe o número de itens). As opções são lidas na hora,
 * então refs de âncora/scroller podem ir direto.
 */
export function useFitToViewport(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  options: () => FitOptions = () => ({}),
  deps: DependencyList = []
): void {
  const read = options;
  useLayoutEffect(() => {
    if (!open) return;
    const run = () => {
      const box = ref.current;
      if (box) fitToViewport(box, read());
    };
    run();
    window.addEventListener("resize", run);
    return () => window.removeEventListener("resize", run);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ...deps]);
}

/** Leva o item com foco para a parte visível da lista que rola (setas do teclado). */
export function revealItem(item: Element | null | undefined): void {
  item?.scrollIntoView?.({ block: "nearest" });
}

/**
 * Popover que abre ao lado de um item de outro popover (o "Move to a group" das
 * ações em lote): alinhado pela base do item, cabe na janela e rola por dentro.
 * O invólucro do item **não** pode ser `relative` — a caixa se posiciona pelo
 * popover de fora, para não ser cortada pela lista que rola dele.
 */
export function useSidePopoverFit<A extends HTMLElement = HTMLButtonElement, B extends HTMLElement = HTMLDivElement>(
  open: boolean,
  deps: DependencyList = []
) {
  const anchorRef = useRef<A>(null);
  const boxRef = useRef<B>(null);
  useFitToViewport(boxRef, open, () => ({ anchor: anchorRef.current, placement: "side-bottom", offset: 0 }), deps);
  return { anchorRef, boxRef };
}
