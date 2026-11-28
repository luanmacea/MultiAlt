/**
 * FLIP da lista de contas: quem muda de lugar desliza do lugar antigo para o
 * novo em vez de pular. Mede (First) antes da mudança, deixa o React montar a
 * ordem nova (Last), e anima a diferença com `transform` (Invert + Play).
 *
 * Toda peça que anda tem `data-flip-key` (contas, o vão do arraste e os
 * cabeçalhos de grupo). Medidas no espaço do conteúdo da lista, com a rolagem
 * somada: uma rolagem entre medir e montar não vira deslocamento falso.
 */

export const FLIP_MS = 180;
/** O mesmo `--motion-ease` do index.css (saída exponencial). */
export const FLIP_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";

export type FlipSnapshot = Map<string, { x: number; y: number }>;

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const running = new WeakMap<Element, Animation>();

function origin(root: HTMLElement) {
  const r = root.getBoundingClientRect();
  return { left: r.left - root.scrollLeft, top: r.top - root.scrollTop };
}

/** Onde cada peça está desenhada agora (com a animação em curso, se houver). */
export function captureFlip(root: HTMLElement): FlipSnapshot {
  const base = origin(root);
  const out: FlipSnapshot = new Map();
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip-key]")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    out.set(el.dataset.flipKey!, { x: r.left - base.left, y: r.top - base.top });
  }
  return out;
}

/**
 * Anima da foto `first` para onde cada peça está agora. Peça que não estava
 * na foto (estava escondida: as outras contas de um arraste múltiplo) entra
 * com um aparecer curto; `skip` não anima (a conta que o fantasma vai cobrir).
 */
export function playFlip(root: HTMLElement, first: FlipSnapshot, skip?: ReadonlySet<string>): void {
  if (prefersReducedMotion()) return;
  const els = [...root.querySelectorAll<HTMLElement>("[data-flip-key]")];
  // Tira as animações em curso antes de medir: o "Last" é o lugar de layout.
  for (const el of els) {
    running.get(el)?.cancel();
    running.delete(el);
  }
  const base = origin(root);
  for (const el of els) {
    if (typeof el.animate !== "function") continue;
    const key = el.dataset.flipKey!;
    if (skip?.has(key)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const before = first.get(key);
    let animation: Animation;
    if (!before) {
      if (!key.startsWith("a:")) continue;
      animation = el.animate(
        [
          { opacity: 0, transform: "scale(0.94)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: FLIP_MS, easing: FLIP_EASING }
      );
    } else {
      const dx = before.x - (r.left - base.left);
      const dy = before.y - (r.top - base.top);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      animation = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        duration: FLIP_MS,
        easing: FLIP_EASING,
      });
    }
    running.set(el, animation);
    animation.onfinish = () => {
      if (running.get(el) === animation) running.delete(el);
    };
  }
}
