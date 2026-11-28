/**
 * Arrastar contas na lista (grade e linhas): as regras puras, sem DOM.
 *
 * O desenho veio do modo Avançado do AutoClicker do dono (pedido de
 * 13/11/2026): durante o arraste **o modelo não muda** — a lista é desenhada
 * sem as contas levadas e com um encaixe (o "vão") onde elas cairiam; só o
 * soltar grava, uma vez. E o que o encaixe mostra é exatamente o que o soltar
 * faz: o soltar aplica o destino do ÚLTIMO movimento, sem recalcular com a
 * posição do soltar (a mão mexe ao soltar o botão).
 *
 * A outra lição de lá: a prévia não pode realimentar a decisão. O vão mexe no
 * layout; se o destino fosse lido do layout com o vão sem descontá-lo, o vão
 * pularia de um lado para o outro com o mouse parado. Por isso:
 *  - na grade (células do mesmo tamanho) o destino é a célula sob o cursor,
 *    na ordem de leitura — parado sobre o vão, o destino é o próprio vão;
 *  - nas linhas (alturas podem variar) o y do cursor volta ao espaço sem o
 *    vão (`unGapY`) antes de comparar com o meio de cada linha.
 */

export type DragView = "grid" | "list";

/** Caixa no espaço do conteúdo da lista (já com a rolagem somada). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Uma peça desenhada dentro de um grupo: uma conta ou o vão ("slot"). */
export interface DropGeomItem {
  id: number | "slot";
  box: Box;
}

/** Um grupo como a tela o desenha agora (contas levadas não aparecem). */
export interface DropGeomGroup {
  key: string;
  /** Topo do grupo inteiro (cabeçalho ou, sem cabeçalho, o corpo). */
  top: number;
  header: Box | null;
  collapsed: boolean;
  /** Na ordem desenhada, com o vão se ele estiver neste grupo. */
  items: DropGeomItem[];
}

/**
 * Onde as contas cairiam. Por identidade: `beforeId` é a conta que fica logo
 * depois delas no grupo (null = fim). Índice envelheceria se a lista mudasse
 * no meio do arraste.
 */
export interface DropTarget {
  group: string;
  beforeId: number | null;
}

export function sameTarget(a: DropTarget | null, b: DropTarget | null): boolean {
  if (a === null || b === null) return a === b;
  return a.group === b.group && a.beforeId === b.beforeId;
}

type GroupLike = { key: string; accounts: readonly { UserID: number }[] };

/**
 * O que um arraste leva: se a conta pega é uma das selecionadas (com mais de
 * uma), vão todas as selecionadas, na ordem desenhada — inclusive as de grupos
 * fechados, que a seleção pode ter pego pelo cabeçalho. Senão, só ela.
 */
export function carriedIds(groups: readonly GroupLike[], grabbedId: number, selected: ReadonlySet<number>): number[] {
  if (!(selected.size > 1 && selected.has(grabbedId))) return [grabbedId];
  const out: number[] = [];
  for (const group of groups) {
    for (const account of group.accounts) {
      if (selected.has(account.UserID)) out.push(account.UserID);
    }
  }
  return out.includes(grabbedId) ? out : [grabbedId];
}

/** O destino que deixa tudo como estava: o lugar da conta pega. */
export function originTarget(
  groups: readonly GroupLike[],
  grabbedId: number,
  carried: ReadonlySet<number>
): DropTarget | null {
  for (const group of groups) {
    const at = group.accounts.findIndex((a) => a.UserID === grabbedId);
    if (at < 0) continue;
    const after = group.accounts.slice(at + 1).find((a) => !carried.has(a.UserID));
    return { group: group.key, beforeId: after?.UserID ?? null };
  }
  return null;
}

/**
 * Onde o vão entra entre as contas DESENHADAS do grupo (as levadas continuam
 * montadas, só escondidas): antes de `beforeId`, ou no fim.
 */
export function slotIndexIn(accounts: readonly { UserID: number }[], beforeId: number | null): number {
  if (beforeId === null) return accounts.length;
  const at = accounts.findIndex((a) => a.UserID === beforeId);
  return at < 0 ? accounts.length : at;
}

/** A primeira conta (não o vão) depois da posição `r` na ordem desenhada. */
function nextAccountAfter(items: readonly DropGeomItem[], r: number): number | null {
  for (let i = r + 1; i < items.length; i++) {
    const id = items[i].id;
    if (id !== "slot") return id;
  }
  return null;
}

/**
 * O y do cursor no espaço SEM o vão (a mesma regra do AutoClicker): acima do
 * vão, igual; dentro dele, colapsa na borda de cima (é o que torna o vão um
 * ponto fixo); abaixo, desconta a altura que o vão ocupa.
 */
export function unGapY(y: number, slotTop: number, slotSpan: number): number {
  return y < slotTop ? y : Math.max(slotTop, y - slotSpan);
}

function resolveList(group: DropGeomGroup, p: Point): DropTarget {
  const items = group.items;
  const slotAt = items.findIndex((i) => i.id === "slot");
  const slot = slotAt >= 0 ? items[slotAt] : null;
  // Quanto o vão empurra quem vem depois dele: da borda dele à da próxima linha.
  const span = slot ? (items[slotAt + 1] ? items[slotAt + 1].box.y - slot.box.y : slot.box.h) : 0;
  const y = slot ? unGapY(p.y, slot.box.y, span) : p.y;
  for (let r = 0; r < items.length; r++) {
    const item = items[r];
    if (item.id === "slot") continue;
    const top = slot && r > slotAt ? item.box.y - span : item.box.y;
    if (top + item.box.h / 2 >= y) return { group: group.key, beforeId: item.id };
  }
  return { group: group.key, beforeId: null };
}

/**
 * Grade: o cursor vira uma CÉLULA na ordem de leitura (fileira × colunas +
 * coluna), contando as células vazias do fim — não "a conta mais perto". Como
 * todas as células têm a mesma largura e o vão ocupa uma delas, parado sobre o
 * vão o destino é o próprio vão (ponto fixo); sobre uma conta depois do vão, o
 * vão passa para a célula dela; antes, também. Sobra da última fileira e
 * abaixo dela = fim do grupo.
 */
function resolveGrid(group: DropGeomGroup, p: Point, current: DropTarget | null): DropTarget {
  const items = group.items;
  const end: DropTarget = { group: group.key, beforeId: null };
  const slotAt = items.findIndex((i) => i.id === "slot");

  const bottom = Math.max(...items.map((i) => i.box.y + i.box.h));
  if (p.y >= bottom) return end;

  // Fileiras pelo topo de cada peça; colunas pela primeira fileira.
  const rowTops = [...new Set(items.map((i) => Math.round(i.box.y)))].sort((a, b) => a - b);
  const firstRow = items.filter((i) => Math.round(i.box.y) === rowTops[0]).sort((a, b) => a.box.x - b.box.x);
  const cols = rowTops.length > 1 ? firstRow.length : Number.POSITIVE_INFINITY;
  const cellW = firstRow[0].box.w;
  const pitchX = firstRow.length > 1 ? firstRow[1].box.x - firstRow[0].box.x : cellW;
  const gapX = Math.max(0, pitchX - cellW);
  let col = Math.max(0, Math.floor((p.x - firstRow[0].box.x + gapX / 2) / pitchX));
  if (Number.isFinite(cols)) col = Math.min(col, cols - 1);

  let row = 0;
  if (rowTops.length > 1) {
    const firstBottom = Math.max(...firstRow.map((i) => i.box.y + i.box.h));
    const gapY = Math.max(0, rowTops[1] - firstBottom);
    rowTops.forEach((top, r) => {
      if (p.y >= top - gapY / 2) row = r;
    });
  }
  const cell = Number.isFinite(cols) ? row * cols + col : col;
  if (cell >= items.length) return end;

  const item = items[cell];
  if (item.id === "slot") {
    return current && current.group === group.key ? current : { group: group.key, beforeId: nextAccountAfter(items, slotAt) };
  }
  // A conta da célula estava depois do vão → o vão vai para depois dela (a
  // célula dela); antes dele, ou o vão é de outro grupo → antes dela.
  return slotAt >= 0 && cell > slotAt
    ? { group: group.key, beforeId: nextAccountAfter(items, cell) }
    : { group: group.key, beforeId: item.id };
}

/**
 * Onde as contas cairiam com o cursor em `p` (espaço do conteúdo da lista).
 * Cada y pertence a um grupo (do topo dele ao topo do seguinte; o primeiro
 * pega o que está acima, o último o que está abaixo), então não há faixa morta
 * entre grupos. Grupo fechado aceita em qualquer ponto dele (vai para o fim);
 * o cabeçalho de um grupo aberto põe no começo.
 */
export function resolveDropTarget(
  groups: readonly DropGeomGroup[],
  p: Point,
  view: DragView,
  current: DropTarget | null
): DropTarget | null {
  if (groups.length === 0) return null;
  let group = groups[0];
  for (const g of groups) if (g.top <= p.y) group = g;

  if (group.collapsed) return { group: group.key, beforeId: null };
  const accounts = group.items.filter((i) => i.id !== "slot");
  if (group.header && p.y < group.header.y + group.header.h) {
    return { group: group.key, beforeId: (accounts[0]?.id as number | undefined) ?? null };
  }
  if (group.items.length === 0) return { group: group.key, beforeId: null };
  return view === "grid" ? resolveGrid(group, p, current) : resolveList(group, p);
}
