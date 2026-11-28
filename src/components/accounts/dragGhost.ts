import { FLIP_EASING, FLIP_MS, prefersReducedMotion } from "./listFlip";

/**
 * O que segue o cursor: uma cópia desenhada da conta pega, numa camada por
 * cima de tudo (no `body`), para não ser cortada pela borda da lista nem
 * passar por baixo das barras — no AutoClicker ela fica na camada de adornos
 * da janela pelo mesmo motivo. É só desenho: sem papel, sem foco, sem mouse.
 */
export interface DragGhost {
  move(clientX: number, clientY: number): void;
  /** Pousa no retângulo da conta (onde ela ficou) e some. */
  settle(rect: DOMRect, done: () => void): void;
  /** Encolhe e some num ponto (o cabeçalho de um grupo fechado). */
  sink(clientX: number, clientY: number, done: () => void): void;
  remove(): void;
}

/** Atributos que fariam a cópia contar como conta de verdade (seleção por caixa, testes, foco). */
const STRIP = ["id", "tabindex", "title", "data-account-row", "data-user-id", "data-flip-key", "data-drag-source", "data-tour"];

/** Quantas folhas aparecem espiando atrás da pega; as demais entram só no total. */
export const MAX_BEHIND = 3;

/** Largura máxima do que segue o cursor: a linha da lista vai até a borda da janela e o selo ficaria para fora. */
export const GHOST_MAX_WIDTH = 520;

/** Cópia desenhada de uma conta, sem nada que a faça passar por conta de verdade. */
function drawnCopy(source: HTMLElement): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  for (const el of [clone, ...clone.querySelectorAll<HTMLElement>("*")]) {
    for (const attr of STRIP) el.removeAttribute(attr);
  }
  clone.removeAttribute("role");
  clone.removeAttribute("data-drag-hidden");
  clone.style.visibility = "";
  return clone;
}

export function createDragGhost(
  source: HTMLElement,
  grab: { x: number; y: number },
  count: number,
  vars: Record<string, string>,
  /** Texto do selo ("3 accounts"). */
  countLabel: string = String(count)
): DragGhost {
  const full = source.getBoundingClientRect();
  const rect = { left: full.left, top: full.top, width: Math.min(full.width, GHOST_MAX_WIDTH), height: full.height };
  // O ponto pego não pode ficar fora da cópia mais estreita.
  grab = { x: Math.min(grab.x, Math.max(0, rect.width - 24)), y: grab.y };
  const wrap = document.createElement("div");
  wrap.className = "acct-drag-ghost";
  wrap.setAttribute("aria-hidden", "true");
  wrap.style.width = `${rect.width}px`;
  wrap.style.height = `${rect.height}px`;
  for (const [name, value] of Object.entries(vars)) if (value) wrap.style.setProperty(name, value);
  if (count > 1) wrap.dataset.count = String(count);

  const body = document.createElement("div");
  body.className = "acct-drag-ghost-body";
  body.dataset.variant = source.dataset.variant ?? "";
  body.style.transformOrigin = `${grab.x}px ${grab.y}px`;

  // As de trás primeiro: a pega fica por cima (ordem do DOM + z-index). São só
  // folhas lisas: o que as faz contar é o degrau de cada uma e o selo.
  const behindCount = Math.min(MAX_BEHIND, Math.max(0, count - 1));
  for (let i = behindCount; i >= 1; i--) {
    const layer = document.createElement("div");
    layer.className = "acct-drag-behind";
    layer.style.setProperty("--depth", String(i));
    body.appendChild(layer);
  }
  const face = document.createElement("div");
  face.className = "acct-drag-face";
  const copy = drawnCopy(source);
  // Mais larga que o máximo: a linha mantém as proporções da lista e a face corta o excedente.
  if (full.width > rect.width) copy.style.width = `${full.width}px`;
  face.appendChild(copy);
  body.appendChild(face);

  if (count > 1) {
    const badge = document.createElement("span");
    badge.className = "acct-drag-count";
    badge.textContent = countLabel;
    body.appendChild(badge);
  }
  wrap.appendChild(body);
  document.body.appendChild(wrap);

  let x = rect.left;
  let y = rect.top;
  const place = () => {
    wrap.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  };
  place();
  // O "levantar": no quadro seguinte, para a transição de escala e sombra rodar.
  requestAnimationFrame(() => wrap.classList.add("is-lifted"));

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    wrap.remove();
  };

  function animateTo(frames: Keyframe[], done: () => void) {
    if (prefersReducedMotion() || typeof wrap.animate !== "function") {
      remove();
      done();
      return;
    }
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      remove();
      done();
    };
    const animation = wrap.animate(frames, { duration: FLIP_MS, easing: FLIP_EASING, fill: "forwards" });
    animation.onfinish = finish;
    animation.oncancel = finish;
    // Rede de segurança: aba em segundo plano pode segurar o `finish`.
    window.setTimeout(finish, FLIP_MS + 250);
  }

  return {
    move(clientX, clientY) {
      x = clientX - grab.x;
      y = clientY - grab.y;
      place();
    },
    settle(target, done) {
      wrap.classList.remove("is-lifted");
      animateTo(
        [{ transform: wrap.style.transform }, { transform: `translate3d(${target.left}px, ${target.top}px, 0)` }],
        done
      );
    },
    sink(clientX, clientY, done) {
      wrap.classList.remove("is-lifted");
      const tx = clientX - rect.width / 2;
      const ty = clientY - rect.height / 2;
      animateTo(
        [
          { transform: wrap.style.transform, opacity: 1 },
          { transform: `translate3d(${tx}px, ${ty}px, 0) scale(0.3)`, opacity: 0 },
        ],
        done
      );
    },
    remove,
  };
}
