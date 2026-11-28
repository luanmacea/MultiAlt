import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { FloatingMenu, MenuButton, MenuSeparator } from "../FloatingMenu";
import { useEscapeStack } from "../../../hooks/useEscapeStack";

/**
 * Contract of the floating menu (B14 spec §18): right-click menus of games,
 * servers and favourites. Portal on <body>, fits the window, Escape through the
 * escape stack, click outside, arrow keys over `button.ui-menu-item`, focus
 * handed back on close.
 */

const size = { w: 100, h: 50 };
const restore: Array<() => void> = [];

beforeEach(() => {
  for (const prop of ["offsetWidth", "offsetHeight"] as const) {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains("ui-menu") ? (prop === "offsetWidth" ? size.w : size.h) : 0;
      },
    });
    restore.push(() => {
      if (original) Object.defineProperty(HTMLElement.prototype, prop, original);
    });
  }
});

afterEach(() => {
  cleanup();
  while (restore.length) restore.pop()?.();
});

function Items({ onPick = () => {} }: { onPick?: (what: string) => void }) {
  return (
    <>
      <MenuButton label="Join Game" tone="primary" onSelect={() => onPick("join")} />
      <MenuButton label="Disabled" disabled onSelect={() => onPick("disabled")} />
      <MenuSeparator />
      <MenuButton label="Copy the Place ID" shortcut="Ctrl+C" onSelect={() => onPick("copy")} />
      <MenuButton label="Remove" tone="danger" title="Removes it" onSelect={() => onPick("remove")} />
    </>
  );
}

const menu = () => screen.getByTestId("game-context-menu");

describe("FloatingMenu", () => {
  it("renders in a portal on <body>, with the menu surface classes and testId", () => {
    const { container } = render(
      <FloatingMenu x={20} y={30} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    expect(container).not.toContainElement(menu());
    expect(document.body).toContainElement(menu());
    expect(menu()).toHaveClass("ui-menu", "ui-menu-floating");
    expect(menu()).toHaveAttribute("tabindex", "-1");
  });

  it("opens where the click was when it fits", () => {
    render(
      <FloatingMenu x={20} y={30} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    expect(menu().style.left).toBe("20px");
    expect(menu().style.top).toBe("30px");
  });

  it("is pulled back inside the window, 8 px from the edges", () => {
    render(
      <FloatingMenu x={5000} y={5000} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    expect(menu().style.left).toBe(`${window.innerWidth - size.w - 8}px`);
    expect(menu().style.top).toBe(`${window.innerHeight - size.h - 8}px`);
    cleanup();
    render(
      <FloatingMenu x={-50} y={2} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    expect(menu().style.left).toBe("8px");
    expect(menu().style.top).toBe("8px");
  });

  it("Escape closes only the menu, not the dialog that opened it", () => {
    const onClose = vi.fn();
    const dialog = vi.fn();
    // The dialog is open first; the menu opens later on top of it.
    function Dialog({ menu }: { menu: boolean }) {
      useEscapeStack(true, dialog);
      return menu ? (
        <FloatingMenu x={1} y={1} onClose={onClose} testId="game-context-menu">
          <Items />
        </FloatingMenu>
      ) : null;
    }
    const { rerender } = render(<Dialog menu={false} />);
    rerender(<Dialog menu />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog).not.toHaveBeenCalled();
  });

  it("a press outside closes; a press inside does not", () => {
    const onClose = vi.fn();
    render(
      <>
        <p>outside</p>
        <FloatingMenu x={1} y={1} onClose={onClose} testId="game-context-menu">
          <Items />
        </FloatingMenu>
      </>,
    );
    fireEvent.mouseDown(screen.getByRole("button", { name: "Join Game" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("swallows the browser's own context menu on itself", () => {
    render(
      <FloatingMenu x={1} y={1} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    expect(fireEvent.contextMenu(menu())).toBe(false);
  });

  it("takes focus when it opens and hands it back when it closes", () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            opener
          </button>
          {open ? (
            <FloatingMenu x={1} y={1} onClose={() => setOpen(false)} testId="game-context-menu">
              <MenuButton label="Pick" onSelect={() => setOpen(false)} />
            </FloatingMenu>
          ) : null}
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(menu());
    fireEvent.click(screen.getByRole("button", { name: "Pick" }));
    expect(document.activeElement).toBe(opener);
  });

  it("does not take focus back from something the picked item focused", () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            opener
          </button>
          <input aria-label="prompt field" />
          {open ? (
            <FloatingMenu x={1} y={1} onClose={() => setOpen(false)} testId="game-context-menu">
              <MenuButton
                label="Rename"
                onSelect={() => {
                  (document.querySelector("input") as HTMLInputElement).focus();
                  setOpen(false);
                }}
              />
            </FloatingMenu>
          ) : null}
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "prompt field" }));
  });

  it("ArrowDown/ArrowUp/Home/End walk the enabled items and wrap", () => {
    render(
      <FloatingMenu x={1} y={1} onClose={() => {}} testId="game-context-menu">
        <Items />
        <button type="button" role="menuitemcheckbox" aria-checked="false" className="ui-menu-item">
          Preload
        </button>
        <button type="button">not an item</button>
      </FloatingMenu>,
    );
    const name = () => (document.activeElement as HTMLElement).textContent;
    const key = (k: string) => fireEvent.keyDown(document.activeElement as HTMLElement, { key: k });
    // Focus starts on the menu itself.
    expect(key("ArrowDown")).toBe(false);
    expect(name()).toBe("Join Game");
    key("ArrowDown");
    expect(name()).toBe("Copy the Place IDCtrl+C");
    key("ArrowDown");
    expect(name()).toBe("Remove");
    key("ArrowDown");
    expect(name()).toBe("Preload");
    key("ArrowDown");
    expect(name()).toBe("Join Game");
    key("ArrowUp");
    expect(name()).toBe("Preload");
    key("Home");
    expect(name()).toBe("Join Game");
    key("End");
    expect(name()).toBe("Preload");
  });

  it("ArrowUp from the menu itself goes to the last item", () => {
    render(
      <FloatingMenu x={1} y={1} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    fireEvent.keyDown(menu(), { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove" }));
  });

  it("other keys are left alone", () => {
    render(
      <FloatingMenu x={1} y={1} onClose={() => {}} testId="game-context-menu">
        <Items />
      </FloatingMenu>,
    );
    expect(fireEvent.keyDown(menu(), { key: "a" })).toBe(true);
    expect(document.activeElement).toBe(menu());
  });
});

describe("MenuButton and MenuSeparator", () => {
  it("MenuButton is a button with icon column, label, tone, title and shortcut", () => {
    const onSelect = vi.fn();
    render(<MenuButton icon={<svg data-testid="ico" />} label="Copy the Place ID" tone="primary" title="Copies it" shortcut="Ctrl+C" onSelect={onSelect} />);
    const button = screen.getByRole("button", { name: "Copy the Place ID" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("ui-menu-item");
    expect(button).toHaveAttribute("data-tone", "primary");
    expect(button).toHaveAttribute("title", "Copies it");
    expect(button).toHaveAttribute("aria-keyshortcuts", "Ctrl+C");
    const icon = screen.getByTestId("ico").parentElement as HTMLElement;
    expect(icon).toHaveClass("ui-menu-icon");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(button.querySelector(".ui-menu-label")).toHaveTextContent("Copy the Place ID");
    const kbd = button.querySelector("kbd.ui-menu-kbd") as HTMLElement;
    expect(kbd).toHaveTextContent("Ctrl+C");
    expect(kbd).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("MenuButton without tone/shortcut has neither attribute; disabled does not select", () => {
    const onSelect = vi.fn();
    render(<MenuButton label="Off" disabled onSelect={onSelect} />);
    const button = screen.getByRole("button", { name: "Off" });
    expect(button).not.toHaveAttribute("data-tone");
    expect(button).not.toHaveAttribute("aria-keyshortcuts");
    expect(button.querySelector("kbd")).toBeNull();
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("MenuButton does not close the menu by itself", () => {
    const onClose = vi.fn();
    render(
      <FloatingMenu x={1} y={1} onClose={onClose}>
        <MenuButton label="Stay" onSelect={() => {}} />
      </FloatingMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("MenuSeparator is a separator with the menu separator class", () => {
    render(<MenuSeparator />);
    expect(screen.getByRole("separator")).toHaveClass("ui-menu-sep");
  });
});
