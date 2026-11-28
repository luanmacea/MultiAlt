import { describe, expect, it } from "vitest";
import {
  carriedIds,
  originTarget,
  resolveDropTarget,
  sameTarget,
  slotIndexIn,
  unGapY,
  type DropGeomGroup,
  type DropGeomItem,
  type DropTarget,
} from "./accountDrag";

const acc = (UserID: number) => ({ UserID });
const GROUPS = [
  { key: "Main", accounts: [acc(1), acc(2), acc(3)] },
  { key: "Alts", accounts: [acc(4), acc(5), acc(6), acc(7)] },
  { key: "Old", accounts: [acc(8), acc(9)] },
];

describe("carriedIds — o que um arraste leva", () => {
  it("leva só a conta pega quando ela não está selecionada", () => {
    expect(carriedIds(GROUPS, 5, new Set([1, 2]))).toEqual([5]);
  });

  it("leva só ela quando é a única selecionada", () => {
    expect(carriedIds(GROUPS, 5, new Set([5]))).toEqual([5]);
  });

  it("leva todas as selecionadas na ordem desenhada, de vários grupos (inclusive fechados)", () => {
    expect(carriedIds(GROUPS, 6, new Set([9, 6, 2]))).toEqual([2, 6, 9]);
  });
});

describe("originTarget e slotIndexIn — o vão começa no lugar da conta pega", () => {
  it("aponta para a próxima conta que fica", () => {
    expect(originTarget(GROUPS, 5, new Set([5]))).toEqual({ group: "Alts", beforeId: 6 });
  });

  it("pula as levadas logo depois dela", () => {
    expect(originTarget(GROUPS, 5, new Set([5, 6]))).toEqual({ group: "Alts", beforeId: 7 });
  });

  it("é o fim do grupo para a última", () => {
    expect(originTarget(GROUPS, 7, new Set([7]))).toEqual({ group: "Alts", beforeId: null });
  });

  it("põe o vão antes da conta de referência entre as desenhadas, ou no fim", () => {
    const accounts = GROUPS[1].accounts;
    expect(slotIndexIn(accounts, 6)).toBe(2);
    expect(slotIndexIn(accounts, null)).toBe(4);
    expect(slotIndexIn(accounts, 999)).toBe(4);
  });

  it("compara destinos por grupo e conta", () => {
    expect(sameTarget({ group: "A", beforeId: 1 }, { group: "A", beforeId: 1 })).toBe(true);
    expect(sameTarget({ group: "A", beforeId: 1 }, { group: "B", beforeId: 1 })).toBe(false);
    expect(sameTarget(null, null)).toBe(true);
    expect(sameTarget(null, { group: "A", beforeId: null })).toBe(false);
  });
});

describe("unGapY", () => {
  it("é identidade acima do vão, colapsa dentro dele e desconta abaixo", () => {
    expect(unGapY(10, 100, 48)).toBe(10);
    expect(unGapY(100, 100, 48)).toBe(100);
    expect(unGapY(130, 100, 48)).toBe(100);
    expect(unGapY(160, 100, 48)).toBe(112);
  });
});

// ---- Layout sintético: o que a tela desenharia para um destino ----

const HEADER_H = 30;
const HEADER_GAP = 8;
const GROUP_GAP = 12;
const CELL_W = 150;
const CELL_H = 140;
const GAP = 10;
const COLS = 4;

interface Fixture {
  key: string;
  ids: number[];
  collapsed?: boolean;
  /** Altura de cada linha (visão em lista); o padrão é 48. */
  heights?: Record<number, number>;
}

/** Desenha os grupos com o vão onde `target` diz, como a lista faria (sem as levadas). */
function layout(fixtures: Fixture[], view: "grid" | "list", target: DropTarget | null, slotH = 48): DropGeomGroup[] {
  let y = 0;
  return fixtures.map((f) => {
    const top = y;
    const header = { x: 0, y, w: COLS * CELL_W, h: HEADER_H };
    y += HEADER_H + HEADER_GAP;
    const items: DropGeomItem[] = [];
    if (!f.collapsed) {
      const seq: (number | "slot")[] = [...f.ids];
      if (target && target.group === f.key) {
        const at = target.beforeId === null ? seq.length : seq.indexOf(target.beforeId);
        seq.splice(at < 0 ? seq.length : at, 0, "slot");
      }
      if (view === "grid") {
        seq.forEach((id, i) => {
          const col = i % COLS;
          const row = Math.floor(i / COLS);
          items.push({ id, box: { x: col * (CELL_W + GAP), y: y + row * (CELL_H + GAP), w: CELL_W, h: CELL_H } });
        });
        const rows = Math.ceil(seq.length / COLS);
        y += rows > 0 ? rows * (CELL_H + GAP) - GAP : 0;
      } else {
        for (const id of seq) {
          const h = id === "slot" ? slotH : (f.heights?.[id] ?? 48);
          items.push({ id, box: { x: 0, y, w: 600, h } });
          y += h;
        }
      }
    }
    y += GROUP_GAP;
    return { key: f.key, top, header, collapsed: !!f.collapsed, items };
  });
}

const FIXTURES: Fixture[] = [
  { key: "Main", ids: [1, 2, 3, 4, 5, 6] },
  { key: "Alts", ids: [7, 8, 9] },
  { key: "Old", ids: [10, 11], collapsed: true },
];

function centerOf(groups: DropGeomGroup[], id: number | "slot") {
  for (const g of groups) {
    const item = g.items.find((i) => i.id === id);
    if (item) return { x: item.box.x + item.box.w / 2, y: item.box.y + item.box.h / 2 };
  }
  throw new Error(`no ${id}`);
}

describe("resolveDropTarget — grade", () => {
  const start: DropTarget = { group: "Main", beforeId: 3 };

  it("parado sobre o vão, o destino não muda", () => {
    const g = layout(FIXTURES, "grid", start);
    expect(resolveDropTarget(g, centerOf(g, "slot"), "grid", start)).toEqual(start);
  });

  it("sobre uma conta depois do vão, o vão passa para depois dela", () => {
    const g = layout(FIXTURES, "grid", start);
    expect(resolveDropTarget(g, centerOf(g, 4), "grid", start)).toEqual({ group: "Main", beforeId: 5 });
  });

  it("sobre uma conta antes do vão, o vão vai para antes dela", () => {
    const g = layout(FIXTURES, "grid", start);
    expect(resolveDropTarget(g, centerOf(g, 1), "grid", start)).toEqual({ group: "Main", beforeId: 1 });
  });

  it("entrando em outro grupo, cai antes da conta sob o cursor", () => {
    const g = layout(FIXTURES, "grid", start);
    expect(resolveDropTarget(g, centerOf(g, 8), "grid", start)).toEqual({ group: "Alts", beforeId: 8 });
  });

  it("na sobra à direita da última fileira, vai para o fim do grupo", () => {
    const g = layout(FIXTURES, "grid", start);
    const last = centerOf(g, 9);
    expect(resolveDropTarget(g, { x: last.x + CELL_W * 1.5, y: last.y }, "grid", start)).toEqual({ group: "Alts", beforeId: null });
  });

  it("no cabeçalho de um grupo aberto, vai para o começo dele", () => {
    const g = layout(FIXTURES, "grid", start);
    const header = g[1].header!;
    expect(resolveDropTarget(g, { x: 40, y: header.y + 5 }, "grid", start)).toEqual({ group: "Alts", beforeId: 7 });
  });

  it("em qualquer ponto de um grupo fechado, vai para o fim dele", () => {
    const g = layout(FIXTURES, "grid", start);
    expect(resolveDropTarget(g, { x: 300, y: g[2].top + 10 }, "grid", start)).toEqual({ group: "Old", beforeId: null });
    expect(resolveDropTarget(g, { x: 300, y: g[2].top + 900 }, "grid", start)).toEqual({ group: "Old", beforeId: null });
  });

  it("acima do primeiro grupo conta como o primeiro (sem faixa morta)", () => {
    const g = layout(FIXTURES, "grid", start);
    expect(resolveDropTarget(g, { x: 10, y: -40 }, "grid", start)?.group).toBe("Main");
  });

  it("grupo vazio (todas levadas) recebe no fim", () => {
    const g = layout([{ key: "Solo", ids: [] }], "grid", null);
    expect(resolveDropTarget(g, { x: 10, y: 50 }, "grid", null)).toEqual({ group: "Solo", beforeId: null });
  });

  it("sem grupos não há destino", () => {
    expect(resolveDropTarget([], { x: 0, y: 0 }, "grid", null)).toBeNull();
  });
});

describe("resolveDropTarget — linhas", () => {
  const start: DropTarget = { group: "Main", beforeId: 3 };

  it("parado sobre o vão, o destino não muda", () => {
    const g = layout(FIXTURES, "list", start);
    expect(resolveDropTarget(g, centerOf(g, "slot"), "list", start)).toEqual(start);
  });

  it("decide pelo meio da linha no espaço sem o vão", () => {
    const g = layout(FIXTURES, "list", start);
    const next = g[0].items.find((i) => i.id === 3)!.box;
    // Metade de cima da linha logo depois do vão: o vão fica.
    expect(resolveDropTarget(g, { x: 10, y: next.y + 10 }, "list", start)).toEqual(start);
    // Metade de baixo: o vão passa para depois dela.
    expect(resolveDropTarget(g, { x: 10, y: next.y + 40 }, "list", start)).toEqual({ group: "Main", beforeId: 4 });
  });

  it("abaixo da última linha de um grupo, vai para o fim dele", () => {
    const g = layout(FIXTURES, "list", start);
    const last = g[1].items[g[1].items.length - 1].box;
    expect(resolveDropTarget(g, { x: 10, y: last.y + last.h + 4 }, "list", start)).toEqual({ group: "Alts", beforeId: null });
  });
});

/**
 * O teste que o AutoClicker chama de estabilidade: com o cursor parado em
 * qualquer pixel, resolver, redesenhar com o vão no destino novo e resolver de
 * novo dá o MESMO destino. Se não desse, o vão pularia de um lado para o
 * outro com o mouse parado (a prévia realimentando a decisão).
 */
describe("resolveDropTarget — ponto fixo (o vão não pisca com o mouse parado)", () => {
  function sweep(fixtures: Fixture[], view: "grid" | "list", slotH: number, startTargets: DropTarget[]) {
    const failures: string[] = [];
    for (const start of startTargets) {
      const first = layout(fixtures, view, start, slotH);
      const bottom = Math.max(...first.map((g) => g.top)) + 400;
      for (let y = -20; y < bottom; y += 3) {
        for (const x of view === "grid" ? [5, 75, 155, 230, 310, 470, 640] : [10]) {
          const t1 = resolveDropTarget(first, { x, y }, view, start);
          const again = layout(fixtures, view, t1, slotH);
          const t2 = resolveDropTarget(again, { x, y }, view, t1);
          if (!sameTarget(t1, t2)) {
            failures.push(`${view} start=${JSON.stringify(start)} at ${x},${y}: ${JSON.stringify(t1)} -> ${JSON.stringify(t2)}`);
          }
        }
      }
    }
    return failures;
  }

  const STARTS: DropTarget[] = [
    { group: "Main", beforeId: 1 },
    { group: "Main", beforeId: 4 },
    { group: "Main", beforeId: null },
    { group: "Alts", beforeId: 8 },
  ];

  it("na grade", () => {
    expect(sweep(FIXTURES, "grid", CELL_H, STARTS)).toEqual([]);
  });

  it("nas linhas de mesma altura", () => {
    expect(sweep(FIXTURES, "list", 48, STARTS)).toEqual([]);
  });

  /**
   * Entre grupos a grade pode precisar de um passo a mais: o vão que sai de um
   * grupo de cima pode levar uma fileira junto, e o grupo de baixo sobe. O
   * controlador repete a resolução até parar (no máximo 3); aqui: converge, e
   * nunca volta para um destino anterior (sem pisca-pisca).
   */
  it("na grade, entre grupos que ganham/perdem fileira, converge em poucos passos", () => {
    const fixtures: Fixture[] = [
      { key: "Main", ids: [1, 2, 3, 4] },
      { key: "Alts", ids: [5, 6, 7, 8, 9, 10] },
    ];
    const starts: DropTarget[] = [
      { group: "Main", beforeId: 1 },
      { group: "Main", beforeId: null },
      { group: "Alts", beforeId: 9 },
    ];
    const problems: string[] = [];
    for (const start of starts) {
      for (let y = -20; y < 900; y += 3) {
        for (const x of [5, 155, 310, 470, 640]) {
          let target: DropTarget | null = start;
          const seen: (DropTarget | null)[] = [];
          let settled = false;
          for (let step = 0; step < 3; step++) {
            const next = resolveDropTarget(layout(fixtures, "grid", target, CELL_H), { x, y }, "grid", target);
            if (sameTarget(next, target)) {
              settled = true;
              break;
            }
            if (seen.some((t) => sameTarget(t, next))) break;
            seen.push(target);
            target = next;
          }
          if (!settled) problems.push(`start=${JSON.stringify(start)} at ${x},${y}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("nas linhas de alturas diferentes (nome quebrado em duas linhas)", () => {
    const tall: Fixture[] = [
      { key: "Main", ids: [1, 2, 3, 4, 5, 6], heights: { 2: 72, 5: 96 } },
      { key: "Alts", ids: [7, 8, 9], heights: { 8: 72 } },
    ];
    expect(sweep(tall, "list", 48, STARTS)).toEqual([]);
    expect(sweep(tall, "list", 96, STARTS)).toEqual([]);
  });
});
