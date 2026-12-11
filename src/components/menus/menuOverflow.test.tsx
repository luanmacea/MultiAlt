import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import userEvent from "@testing-library/user-event";
import { ContextMenu } from "./ContextMenu";
import { BottomActionBar } from "../layout/BottomActionBar";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../test-utils/promptMocks";

/**
 * Relato de usuário (v3.1.0, Discord): com muitos grupos, o submenu "Move to a
 * group" passava da borda de baixo da janela, sem rolagem — os grupos de baixo
 * não davam para escolher. O submenu agora cabe na janela (sobe e tem teto de
 * altura) e rola numa lista interna; o painel em si não rola, para a ponte de
 * hover (`::before`) continuar fora dele.
 */

const GROUPS = 30;
const ITEM = 32;
const CHROME = 12; // padding 5 + borda 1, em cima e embaixo
const accounts = Array.from({ length: GROUPS }, (_, i) =>
  makeAccount({ UserID: i + 1, Username: `user${i + 1}`, Group: `Group ${String(i + 1).padStart(2, "0")}` })
);

const saved = { innerHeight: window.innerHeight, innerWidth: window.innerWidth };
const scrollIntoView = vi.fn();

function rect(top: number, height: number, left = 300, width = 220): DOMRect {
  return { top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON() {} } as DOMRect;
}

function size(el: Element, props: { scrollHeight?: number; clientHeight?: number }) {
  for (const [key, value] of Object.entries(props)) Object.defineProperty(el, key, { value, configurable: true });
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  Object.defineProperty(window, "innerHeight", { value: 450, configurable: true });
  Object.defineProperty(window, "innerWidth", { value: 1100, configurable: true });
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerHeight", { value: saved.innerHeight, configurable: true });
  Object.defineProperty(window, "innerWidth", { value: saved.innerWidth, configurable: true });
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

function openMenu() {
  setStore({
    accounts,
    selectedIds: new Set([1]),
    selectedAccounts: [accounts[0]],
    contextMenu: { x: 20, y: 30 },
  });
  render(<ContextMenu />);
  const trigger = screen.getByRole("menuitem", { name: "Move to a group" });
  const panel = trigger.parentElement!.querySelector<HTMLElement>(".ui-menu-sub")!;
  const list = panel.querySelector<HTMLElement>(".ui-menu-scroll")!;
  // Altura natural: 30 grupos + separador + "New Group...", bem mais que a janela.
  const natural = (GROUPS + 1) * ITEM + 9;
  trigger.getBoundingClientRect = () => rect(400, ITEM, 80, 220);
  panel.getBoundingClientRect = () => rect(394, natural + CHROME);
  size(list, { scrollHeight: natural, clientHeight: natural });
  return { trigger, panel, list, natural };
}

describe("account menu — Move to a group with many groups", () => {
  it("the root menu has a height cap and its items live in an inner scroll area", () => {
    openMenu();
    const root = screen.getAllByRole("menu")[0];
    expect(root.style.maxHeight).toBe("calc(100vh - 16px)");
    expect(root.querySelector(":scope > .ui-menu-scroll")).not.toBeNull();
  });

  it("hover: the submenu moves up to fit the window and its inner list is capped", () => {
    const { trigger, panel, list } = openMenu();
    fireEvent.mouseEnter(trigger.parentElement!);

    const room = 450 - 16;
    // Topo 8, altura = a janela menos as margens: nada passa da borda de baixo.
    expect(panel.style.translate).toBe(`0px ${8 - 394}px`);
    expect(list.style.maxHeight).toBe(`${room - CHROME}px`);
    expect(list.style.overflowY).toBe("auto");
    // O painel não rola nem tem teto: a ponte de hover (::before) fica fora dele.
    expect(panel.style.overflowY).toBe("");
    expect(panel.style.maxHeight).toBe("");
    // Os grupos lá de baixo continuam no DOM, dentro da lista que rola.
    expect(list).toHaveTextContent("Group 30");
  });

  it("a short list that fits keeps its place next to the row", () => {
    const { trigger, panel, list } = openMenu();
    trigger.getBoundingClientRect = () => rect(100, ITEM, 80, 220);
    panel.getBoundingClientRect = () => rect(94, 5 * ITEM + CHROME);
    size(list, { scrollHeight: 5 * ITEM, clientHeight: 5 * ITEM });
    fireEvent.mouseEnter(trigger.parentElement!);
    expect(panel.style.translate).toBe("");
    expect(list.style.maxHeight).toBe("");
  });

  it("keyboard: the arrows reach the hidden groups and scroll each one into view", () => {
    const { trigger, list } = openMenu();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    expect(list.style.maxHeight).not.toBe("");

    let active = document.activeElement as HTMLElement;
    expect(active).toHaveTextContent("Group 01");
    for (let i = 1; i < GROUPS; i += 1) {
      fireEvent.keyDown(active, { key: "ArrowDown" });
      active = document.activeElement as HTMLElement;
    }
    expect(active).toHaveTextContent("Group 30");
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    fireEvent.keyDown(active, { key: "ArrowDown" });
    expect(document.activeElement).toHaveTextContent("New Group...");
  });
});

describe("Batch Actions — Move to a group with many groups", () => {
  it("the group popover lines up with its row, moves inside the window and scrolls", async () => {
    setStore({
      accounts,
      selectedIds: new Set([1, 2]),
      selectedAccounts: [accounts[0], accounts[1]],
    });
    render(<BottomActionBar />);
    await userEvent.click(screen.getByRole("button", { name: /^Actions/ }));

    const natural = (GROUPS + 1) * ITEM + 9;
    const isGroupPop = (el: Element) => el.classList.contains("ui-popover") && el.classList.contains("w-52");
    const proto = HTMLElement.prototype;
    const originalRect = proto.getBoundingClientRect;
    const restore: Array<() => void> = [() => (proto.getBoundingClientRect = originalRect)];
    proto.getBoundingClientRect = function (this: HTMLElement) {
      if (isGroupPop(this)) return rect(-600, natural + CHROME, 600, 208);
      if (this.textContent === "Move to a group") return rect(380, ITEM, 820, 240);
      return originalRect.call(this);
    };
    for (const key of ["scrollHeight", "clientHeight"] as const) {
      const original = Object.getOwnPropertyDescriptor(Element.prototype, key)!;
      Object.defineProperty(proto, key, {
        configurable: true,
        get(this: HTMLElement) {
          return isGroupPop(this) ? natural : original.get!.call(this);
        },
      });
      restore.push(() => delete (proto as unknown as Record<string, unknown>)[key]);
    }
    try {
      await userEvent.click(screen.getByRole("button", { name: /Move to a group/ }));
      const pop = screen.getByRole("button", { name: "Group 30" }).parentElement as HTMLElement;
      // Base alinhada à linha (412) não cabe: topo vai para 8, altura = janela - margens.
      expect(pop.style.translate).toBe(`0px ${8 + 600}px`);
      expect(pop.style.maxHeight).toBe(`${450 - 16 - CHROME}px`);
      expect(pop.style.overflowY).toBe("auto");
      // O invólucro da linha não é `relative`: o popover não é cortado pela lista que rola.
      expect(pop.parentElement).not.toHaveClass("relative");
    } finally {
      restore.forEach((undo) => undo());
    }
  });
});
