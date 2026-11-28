import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A geometria vem da tela de verdade (offsetTop...), que o happy-dom não tem:
// o teste diz onde o cursor "está" — a costura que o AutoClicker também usa.
vi.mock("./dropGeometry", () => ({ DROP_OVERSHOOT: 120, readDropGeometry: vi.fn() }));

import { AccountList } from "./AccountList";
import { GHOST_MAX_WIDTH } from "./dragGhost";
import { readDropGeometry, type DropGeometry } from "./dropGeometry";
import { defaultSettings, makeAccount, setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../test-utils/tauriMocks";
import type { StoreValue } from "../../store";

const ACCOUNTS = [
  makeAccount({ UserID: 1, Username: "ann", Group: "Alts" }),
  makeAccount({ UserID: 2, Username: "bob", Group: "Alts" }),
  makeAccount({ UserID: 3, Username: "cid", Group: "Alts" }),
  makeAccount({ UserID: 4, Username: "dee", Group: "Mains" }),
];

/** O cursor sobre o grupo Mains, fechado: soltar põe no fim dele. */
const OVER_CLOSED_MAINS: DropGeometry = {
  inside: true,
  point: { x: 10, y: 150 },
  groups: [
    { key: "Alts", top: 0, header: { x: 0, y: 0, w: 500, h: 30 }, collapsed: false, items: [] },
    { key: "Mains", top: 100, header: { x: 0, y: 100, w: 500, h: 30 }, collapsed: true, items: [] },
  ],
};
const OUTSIDE: DropGeometry = { inside: false, point: { x: 0, y: 0 }, groups: [] };

const geometry = vi.mocked(readDropGeometry);

function renderList(overrides: Partial<StoreValue> = {}) {
  const store = setStore({ accounts: ACCOUNTS, ...overrides });
  render(<AccountList />);
  return store;
}

const card = (id: number) => document.querySelector(`[data-account-row='true'][data-user-id='${id}']`) as HTMLElement;
const listEl = () => document.querySelector("[data-tour='accounts-list']") as HTMLElement;
const ghost = () => document.querySelector(".acct-drag-ghost");

function press(el: Element, x = 50, y = 50, extra: Record<string, unknown> = {}) {
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y, ...extra });
}
function moveTo(x: number, y: number) {
  fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: x, clientY: y });
}
function release(x = 80, y = 60) {
  fireEvent.pointerUp(window, { pointerId: 1, button: 0, buttons: 0, clientX: x, clientY: y });
}

beforeEach(() => {
  resetTauriMocks();
  geometry.mockReset();
  geometry.mockReturnValue(OVER_CLOSED_MAINS);
});

afterEach(() => {
  cleanup();
  for (const el of document.querySelectorAll(".acct-drag-ghost")) el.remove();
  document.documentElement.classList.remove("acct-dragging");
});

describe("Arrastar contas — a pilha mostra a seleção inteira", () => {
  it("3 selecionadas: a pegada em cima e 2 folhas escalonadas atrás, com o total dentro", () => {
    renderList({ selectedIds: new Set([1, 2, 3]) });
    press(card(2));
    moveTo(70, 60);

    const stack = [...(ghost()?.querySelectorAll<HTMLElement>(".acct-drag-behind") ?? [])];
    expect(stack).toHaveLength(2);
    // Cada folha um degrau mais fundo que a anterior: nada empilhado no mesmo ponto.
    expect(stack.map((el) => el.style.getPropertyValue("--depth")).sort()).toEqual(["1", "2"]);
    // Folhas lisas: não repetem o texto das contas (senão o nome vaza por baixo da pega).
    expect(stack.every((el) => el.textContent === "")).toBe(true);
    expect(ghost()?.querySelector(".acct-drag-count")?.textContent).toBe("3 accounts");
    // O selo mora dentro da pega, não pendurado fora do canto (a janela o cortaria).
    expect(ghost()?.querySelector(".acct-drag-ghost-body")?.contains(ghost()?.querySelector(".acct-drag-count") ?? null)).toBe(true);
    expect(ghost()?.querySelector("[data-account-row]")).toBeNull();
  });

  it("a cópia não passa da largura máxima (a linha vai até a borda da janela)", () => {
    renderList({ selectedIds: new Set([1, 2, 3]) });
    vi.spyOn(card(2), "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 1400, bottom: 40, width: 1400, height: 40, x: 0, y: 0, toJSON: () => ({}),
    });
    press(card(2));
    moveTo(70, 60);

    expect((ghost() as HTMLElement).style.width).toBe(`${GHOST_MAX_WIDTH}px`);
  });

  it("mais de 4: só 3 atrás, o número mostra o total", () => {
    const many = [1, 2, 3, 4, 5, 6].map((id) => makeAccount({ UserID: id, Username: `u${id}`, Group: "Alts" }));
    renderList({ accounts: many, selectedIds: new Set([1, 2, 3, 4, 5, 6]) });
    press(card(1));
    moveTo(70, 60);

    expect(ghost()?.querySelectorAll(".acct-drag-behind")).toHaveLength(3);
    expect(ghost()?.querySelector(".acct-drag-count")?.textContent).toBe("6 accounts");
  });

  it("uma conta só: sem pilha e sem número", () => {
    renderList();
    press(card(1));
    moveTo(70, 60);

    expect(ghost()).not.toBeNull();
    expect(ghost()?.querySelectorAll(".acct-drag-behind")).toHaveLength(0);
    expect(ghost()?.querySelector(".acct-drag-count")).toBeNull();
  });

  it("o vão na lista tem uma folha por conta levada e o total; com uma só, continua uma linha", () => {
    renderList({ selectedIds: new Set([1, 2, 3]) });
    press(card(2));
    moveTo(70, 60);

    const slot = document.querySelector<HTMLElement>("[data-drop-slot]");
    expect(slot).not.toBeNull();
    expect(slot?.querySelectorAll(".acct-drop-slot-line")).toHaveLength(3);
    expect(slot?.querySelector(".acct-drop-slot-label")?.textContent).toBe("3 accounts");
  });

  it("o vão nunca passa de 5 folhas, e o selo diz o total", () => {
    const many = [1, 2, 3, 4, 5, 6, 7].map((id) => makeAccount({ UserID: id, Username: `u${id}`, Group: "Alts" }));
    renderList({ accounts: [...many, makeAccount({ UserID: 8, Username: "u8", Group: "Mains" })], selectedIds: new Set([1, 2, 3, 4, 5, 6, 7]) });
    press(card(1));
    moveTo(70, 60);
    geometry.mockReturnValue({ ...OVER_CLOSED_MAINS, groups: [OVER_CLOSED_MAINS.groups[0], { ...OVER_CLOSED_MAINS.groups[1], collapsed: false }] });
    moveTo(72, 62);

    const slot = document.querySelector<HTMLElement>("[data-drop-slot]");
    expect(slot?.querySelectorAll(".acct-drop-slot-line")).toHaveLength(5);
    expect(slot?.querySelector(".acct-drop-slot-label")?.textContent).toBe("7 accounts");
  });

  it("uma conta: o vão é o de sempre, sem folhas nem selo", () => {
    renderList();
    press(card(1));
    moveTo(70, 60);

    const slot = document.querySelector("[data-drop-slot]");
    expect(slot).not.toBeNull();
    expect(slot?.querySelector(".acct-drop-slot-line")).toBeNull();
    expect(slot?.querySelector(".acct-drop-slot-label")).toBeNull();
  });
});

describe("Arrastar contas — limiar: clique continua sendo clique", () => {
  it("andar menos que o limiar não arrasta, e o clique seleciona como sempre", () => {
    const store = renderList();
    press(card(1));
    moveTo(52, 51);
    release(52, 51);
    fireEvent.click(card(1));

    expect(ghost()).toBeNull();
    expect(card(1)).not.toHaveAttribute("data-drag-hidden");
    expect(store.handleSelect).toHaveBeenCalledWith(1, expect.anything());
    expect(store.placeAccounts).not.toHaveBeenCalled();
  });

  it("passado o limiar, a conta sai do lugar, o vão e o fantasma aparecem e ela vira a seleção", () => {
    const store = renderList({ collapsedGroups: new Set(["Mains"]) });
    press(card(2));
    moveTo(60, 50);

    expect(ghost()).not.toBeNull();
    expect(card(2)).toHaveAttribute("data-drag-hidden", "true");
    expect(document.querySelector("[data-drop-slot]")).toBeNull(); // o destino é o grupo fechado: sem vão à vista…
    expect(document.querySelector("[data-group-key='Mains']")).toHaveAttribute("data-drop-hot", "into"); // …o cabeçalho acende
    expect(store.selectSingle).toHaveBeenCalledWith(2);
    expect(document.documentElement).toHaveClass("acct-dragging");
  });

  it("o vão fica no lugar da conta enquanto o cursor não escolheu outro destino", () => {
    geometry.mockReturnValue({
      inside: true,
      point: { x: 0, y: 0 },
      groups: [{ key: "Alts", top: 0, header: null, collapsed: false, items: [] }],
    });
    renderList();
    geometry.mockReturnValue(OUTSIDE);
    press(card(2));
    moveTo(60, 50);

    const slot = document.querySelector("[data-drop-slot]");
    expect(slot).not.toBeNull();
    // Fora da lista: soltar desiste — o vão volta à origem, sem a cor da marca.
    expect(slot).toHaveAttribute("data-cancel", "true");
    expect(slot?.nextElementSibling).toBe(card(3));
  });
});

describe("Arrastar contas — soltar", () => {
  it("aplica o destino do último movimento (grupo fechado → fim dele)", () => {
    const store = renderList();
    press(card(1));
    moveTo(70, 60);
    release();

    expect(store.placeAccounts).toHaveBeenCalledWith([1], "Mains", null);
    expect(card(1)).not.toHaveAttribute("data-drag-hidden");
    expect(document.documentElement).not.toHaveClass("acct-dragging");
  });

  it("não recalcula na hora de soltar: a mão mexe ao soltar o botão", () => {
    const store = renderList();
    press(card(1));
    moveTo(70, 60);
    geometry.mockReturnValue(OUTSIDE);
    release(900, 900);

    expect(store.placeAccounts).toHaveBeenCalledWith([1], "Mains", null);
  });

  it("uma conta selecionada leva a seleção inteira, na ordem da tela, com o número no fantasma", () => {
    const store = renderList({ selectedIds: new Set([3, 1]) });
    press(card(3));
    moveTo(70, 60);

    expect(ghost()).toHaveAttribute("data-count", "2");
    expect(ghost()?.querySelector(".acct-drag-count")?.textContent).toBe("2 accounts");
    expect(card(1)).toHaveAttribute("data-drag-hidden", "true");
    expect(card(3)).toHaveAttribute("data-drag-hidden", "true");
    expect(card(2)).not.toHaveAttribute("data-drag-hidden");

    release();
    expect(store.placeAccounts).toHaveBeenCalledWith([1, 3], "Mains", null);
    // A seleção não muda: a conta pega já era dela.
    expect(store.selectSingle).not.toHaveBeenCalled();
  });

  it("soltar fora da lista desiste sem gravar nada", () => {
    const store = renderList();
    geometry.mockReturnValue(OUTSIDE);
    press(card(1));
    moveTo(70, 60);
    release();

    expect(store.placeAccounts).not.toHaveBeenCalled();
    expect(card(1)).not.toHaveAttribute("data-drag-hidden");
  });

  it("o clique que o navegador manda depois de soltar não limpa a seleção", async () => {
    const store = renderList();
    press(card(1));
    moveTo(70, 60);
    release();
    fireEvent.click(listEl());
    expect(store.deselectAll).not.toHaveBeenCalled();

    // Só aquele clique: o próximo volta a funcionar.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(listEl());
    expect(store.deselectAll).toHaveBeenCalledTimes(1);
  });
});

describe("Arrastar contas — Esc desiste", () => {
  it("nada é gravado, tudo volta ao lugar e a seleção fica", async () => {
    const store = renderList({ selectedIds: new Set([1, 2]) });
    press(card(1));
    moveTo(70, 60);
    expect(card(2)).toHaveAttribute("data-drag-hidden", "true");

    fireEvent.keyDown(card(3), { key: "Escape" });

    expect(store.placeAccounts).not.toHaveBeenCalled();
    // O Esc do arraste não chega na pilha de Escape (que limparia a seleção).
    expect(store.deselectAll).not.toHaveBeenCalled();
    expect(card(1)).not.toHaveAttribute("data-drag-hidden");
    expect(card(2)).not.toHaveAttribute("data-drag-hidden");
    await waitFor(() => expect(ghost()).toBeNull(), { timeout: 1500 });

    // Soltar depois do Esc não faz nada.
    release();
    expect(store.placeAccounts).not.toHaveBeenCalled();
  });
});

describe("Arrastar contas — o que não começa arraste", () => {
  it("com Ctrl o mouse só mexe na seleção, e a caixa de seleção continua começando no card", () => {
    renderList();
    press(card(1), 50, 50, { ctrlKey: true });
    moveTo(90, 90);
    expect(ghost()).toBeNull();

    // A caixa de seleção (mousedown da lista) chama preventDefault só quando começa.
    expect(fireEvent.mouseDown(card(1), { button: 0, ctrlKey: true, clientX: 5, clientY: 5 })).toBe(false);
    expect(fireEvent.mouseDown(card(1), { button: 0, clientX: 5, clientY: 5 })).toBe(true);
  });

  it("o Play e a caixinha da conta nunca arrastam", () => {
    renderList();
    press(within(card(1)).getByRole("checkbox"));
    moveTo(90, 90);
    release(90, 90);
    const play = card(1).querySelector("button");
    expect(play).not.toBeNull();
    press(play!);
    moveTo(90, 90);
    expect(ghost()).toBeNull();
  });

  it("botão direito não arrasta (é o menu de contexto)", () => {
    renderList();
    fireEvent.pointerDown(card(1), { pointerId: 1, button: 2, buttons: 2, clientX: 50, clientY: 50 });
    moveTo(90, 90);
    expect(ghost()).toBeNull();
  });

  it("na lista, a célula do nome arrasta e a do estado começa a caixa de seleção", () => {
    const settings = defaultSettings();
    renderList({ settings: { ...settings, General: { ...settings.General, AccountListView: "list" } } });
    const name = screen.getByText("ann").closest("[data-drag-source='true']") as HTMLElement;
    const otherCell = card(1).querySelector("[data-row-marquee-surface='true']:not([data-drag-source])") as HTMLElement;

    expect(fireEvent.mouseDown(name, { button: 0, clientX: 5, clientY: 5 })).toBe(true);
    expect(fireEvent.mouseDown(otherCell, { button: 0, clientX: 5, clientY: 5 })).toBe(false);
    fireEvent.mouseUp(document);

    press(otherCell);
    moveTo(90, 90);
    release(90, 90);
    expect(ghost()).toBeNull();

    press(name);
    moveTo(90, 90);
    expect(ghost()).not.toBeNull();
    expect(ghost()?.querySelector("[data-account-row]")).toBeNull(); // a cópia não conta como conta
  });
});

