import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../i18n/text", () => ({ useTr: () => (s: string) => s }));

import { MenuItemView, type MenuItem } from "./MenuItemView";
import { HOVER_CLOSE_DELAY_MS } from "../ui/hoverClose";

/**
 * Dono, 07/12/2026: o submenu "Copy" fechava se o mouse saísse dele por 1 ms, e
 * ir na diagonal até "User ID" passava por cima de outros itens e o fechava.
 */
const items: MenuItem[] = [
  { label: "Copy", submenu: [{ label: "Cookie" }, { label: "User ID" }] },
  { label: "Sign in again" },
  { label: "Move to a group", submenu: [{ label: "Group A" }] },
];

function renderMenu() {
  render(
    <div role="menu">
      {items.map((item) => (
        <MenuItemView key={item.label} item={item} close={vi.fn()} />
      ))}
    </div>
  );
  const copy = screen.getByRole("menuitem", { name: "Copy" });
  const move = screen.getByRole("menuitem", { name: "Move to a group" });
  const copyPanel = copy.parentElement!.querySelector<HTMLElement>(".submenu-panel")!;
  const movePanel = move.parentElement!.querySelector<HTMLElement>(".submenu-panel")!;
  // O submenu do Copy à direita do menu: x 300–500, y 0–300.
  copyPanel.getBoundingClientRect = () =>
    ({ left: 300, top: 0, right: 500, bottom: 300, width: 200, height: 300, x: 300, y: 0 }) as DOMRect;
  return { copy, move, copyPanel, movePanel, leaf: screen.getByRole("menuitem", { name: "Sign in again" }) };
}

const isOpen = (panel: HTMLElement) => panel.classList.contains("submenu-open");
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("submenu hover", () => {
  it("stays open for a moment after the pointer leaves, then closes", () => {
    const { copy, copyPanel } = renderMenu();
    fireEvent.mouseEnter(copy.parentElement!, { clientX: 100, clientY: 15 });
    expect(isOpen(copyPanel)).toBe(true);

    fireEvent.mouseLeave(copy.parentElement!, { clientX: 100, clientY: -5 });
    wait(HOVER_CLOSE_DELAY_MS - 50);
    expect(isOpen(copyPanel)).toBe(true);
    wait(100);
    expect(isOpen(copyPanel)).toBe(false);
  });

  it("entering the submenu within the delay keeps it open", () => {
    const { copy, copyPanel } = renderMenu();
    fireEvent.mouseEnter(copy.parentElement!, { clientX: 100, clientY: 15 });
    fireEvent.mouseLeave(copy.parentElement!, { clientX: 290, clientY: 15 });
    wait(100);
    fireEvent.mouseEnter(copyPanel, { clientX: 310, clientY: 40 });
    wait(HOVER_CLOSE_DELAY_MS * 3);
    expect(isOpen(copyPanel)).toBe(true);
  });

  it("moving diagonally toward the submenu over other items does not close it", () => {
    const { copy, copyPanel, leaf, move, movePanel } = renderMenu();
    fireEvent.mouseEnter(copy.parentElement!, { clientX: 100, clientY: 15 });
    fireEvent.mouseLeave(copy.parentElement!, { clientX: 270, clientY: 15 });
    fireEvent.mouseEnter(leaf, { clientX: 280, clientY: 40 });
    fireEvent.mouseMove(leaf, { clientX: 285, clientY: 50 });
    expect(isOpen(copyPanel)).toBe(true);
    // Passa também pelo "Move to a group": ele não abre o dele por cima.
    fireEvent.mouseEnter(move.parentElement!, { clientX: 290, clientY: 75 });
    expect(isOpen(copyPanel)).toBe(true);
    expect(isOpen(movePanel)).toBe(false);
    fireEvent.mouseLeave(move.parentElement!, { clientX: 300, clientY: 80 });
    fireEvent.mouseEnter(copyPanel, { clientX: 305, clientY: 80 });
    wait(HOVER_CLOSE_DELAY_MS * 3);
    expect(isOpen(copyPanel)).toBe(true);
    expect(isOpen(movePanel)).toBe(false);
  });

  it("going down the menu instead switches to the other item right away", () => {
    const { copy, copyPanel, leaf, move, movePanel } = renderMenu();
    fireEvent.mouseEnter(copy.parentElement!, { clientX: 100, clientY: 15 });
    fireEvent.mouseLeave(copy.parentElement!, { clientX: 100, clientY: 30 });
    fireEvent.mouseEnter(leaf, { clientX: 100, clientY: 45 });
    expect(isOpen(copyPanel)).toBe(false);
    fireEvent.mouseEnter(move.parentElement!, { clientX: 100, clientY: 75 });
    expect(isOpen(movePanel)).toBe(true);
  });

  it("a sibling submenu that waited its turn opens once the first one closes", () => {
    const { copy, copyPanel, move, movePanel } = renderMenu();
    fireEvent.mouseEnter(copy.parentElement!, { clientX: 100, clientY: 15 });
    fireEvent.mouseLeave(copy.parentElement!, { clientX: 270, clientY: 15 });
    fireEvent.mouseEnter(move.parentElement!, { clientX: 285, clientY: 60 });
    expect(isOpen(movePanel)).toBe(false);
    wait(HOVER_CLOSE_DELAY_MS + 10);
    expect(isOpen(copyPanel)).toBe(false);
    expect(isOpen(movePanel)).toBe(true);
  });

  it("the trigger reports aria-expanded while its submenu is open by the mouse", () => {
    const { copy } = renderMenu();
    fireEvent.mouseEnter(copy.parentElement!, { clientX: 100, clientY: 15 });
    expect(copy).toHaveAttribute("aria-expanded", "true");
  });
});
