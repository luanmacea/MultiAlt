import type { Box, DropGeomGroup, DropGeomItem, Point } from "./accountDrag";

/**
 * Lê da tela o que `resolveDropTarget` precisa: grupos, cabeçalhos, contas e o
 * vão, em caixas de LAYOUT (offsetTop/offsetLeft), não as desenhadas. Durante
 * o deslize (FLIP) as peças estão com `transform` no meio do caminho; decidir
 * pelo desenho faria o destino tremer enquanto elas andam. Arquivo próprio
 * para os testes trocarem a geometria sem layout de verdade.
 */

/** Quanto o cursor pode passar da borda de cima/de baixo e ainda contar como "na lista" (rolando). */
export const DROP_OVERSHOOT = 120;

export interface DropGeometry {
  groups: DropGeomGroup[];
  /** O cursor no espaço do conteúdo (com a rolagem), preso à faixa visível. */
  point: Point;
  /** false: fora da lista (ao lado, ou longe demais em cima/embaixo) — soltar desiste. */
  inside: boolean;
}

function layoutBox(el: HTMLElement, root: HTMLElement): Box | null {
  // `offsetParent` null = escondido (display: none), ou fora do documento.
  if (!el.offsetParent) return null;
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== root) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  if (node !== root) {
    const r = el.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    return { x: r.left - base.left + root.scrollLeft, y: r.top - base.top + root.scrollTop, w: r.width, h: r.height };
  }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

export function readDropGeometry(root: HTMLElement, clientX: number, clientY: number): DropGeometry {
  const rect = root.getBoundingClientRect();
  const inside =
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top - DROP_OVERSHOOT &&
    clientY <= rect.bottom + DROP_OVERSHOOT;
  const y = Math.min(Math.max(clientY, rect.top), Math.max(rect.top, rect.bottom - 1));
  const point = {
    x: clientX - rect.left - root.clientLeft + root.scrollLeft,
    y: y - rect.top - root.clientTop + root.scrollTop,
  };

  const groups: DropGeomGroup[] = [];
  for (const g of root.querySelectorAll<HTMLElement>("[data-dnd-group]")) {
    const box = layoutBox(g, root);
    if (!box) continue;
    const children = [...g.children] as HTMLElement[];
    const headerEl = children.find((c) => c.hasAttribute("data-group-header"));
    const body = children.find((c) => c.hasAttribute("data-dnd-body"));
    const collapsed = g.dataset.dndCollapsed === "true";
    const items: DropGeomItem[] = [];
    if (!collapsed && body) {
      for (const el of body.querySelectorAll<HTMLElement>("[data-account-row='true'], [data-drop-slot]")) {
        if (el.hasAttribute("data-drag-hidden")) continue;
        const itemBox = layoutBox(el, root);
        if (!itemBox) continue;
        items.push({ id: el.hasAttribute("data-drop-slot") ? "slot" : Number(el.dataset.userId), box: itemBox });
      }
    }
    groups.push({
      key: g.dataset.dndGroup ?? "",
      top: box.y,
      header: headerEl ? layoutBox(headerEl, root) : null,
      collapsed,
      items,
    });
  }
  return { groups, point, inside };
}
