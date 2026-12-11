import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { MenuItemView, type MenuItem } from "../MenuItemView";

/**
 * Contract of MenuItemView (B14 spec §17): one entry of the account menu
 * (`role="menuitem"`), separators, and submenus that are always in the DOM and
 * open by hover (with a close delay and an intent triangle) or keyboard.
 */

afterEach(cleanup);

function Menu({ items, close = () => {}, onKeyDown }: { items: MenuItem[]; close?: () => void; onKeyDown?: () => void }) {
  return (
    <div role="menu" aria-label="root" onKeyDown={onKeyDown}>
      {items.map((item, i) => (
        <MenuItemView key={i} item={item} close={close} />
      ))}
    </div>
  );
}

const sep: MenuItem = { separator: true, label: "" };

describe("MenuItemView — leaf", () => {
  it("is a focusable menuitem named by its label; icon and shortcut are decorative", () => {
    render(<Menu items={[{ label: "Copy", icon: <svg data-testid="ico" />, shortcut: "Ctrl+C" }]} />);
    const item = screen.getByRole("menuitem", { name: "Copy" });
    expect(item).toHaveAttribute("tabindex", "0");
    expect(item).toHaveClass("ui-menu-item");
    const icon = screen.getByTestId("ico").parentElement as HTMLElement;
    expect(icon).toHaveClass("ui-menu-icon");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    const kbd = item.querySelector("kbd") as HTMLElement;
    expect(kbd).toHaveTextContent("Ctrl+C");
    expect(kbd).toHaveClass("ui-menu-kbd");
    expect(kbd).toHaveAttribute("aria-hidden", "true");
    expect(within(item).getByText("Copy")).toHaveClass("ui-menu-label");
  });

  it("an item without icon still has the (empty) icon column", () => {
    render(<Menu items={[{ label: "Plain" }]} />);
    const item = screen.getByRole("menuitem", { name: "Plain" });
    expect(item.querySelector(".ui-menu-icon")).not.toBeNull();
    expect(item.querySelector("kbd")).toBeNull();
  });

  it.each([
    ["danger", "ui-menu-danger"],
    ["warn", "ui-menu-warn"],
  ] as const)("tone %s adds %s; className is appended", (tone, klass) => {
    render(<Menu items={[{ label: "X", tone, className: "legacy-extra" }]} />);
    expect(screen.getByRole("menuitem", { name: "X" })).toHaveClass("ui-menu-item", klass, "legacy-extra");
  });

  it("click runs the action, then closes", () => {
    const calls: string[] = [];
    render(<Menu items={[{ label: "Go", action: () => calls.push("action") }]} close={() => calls.push("close")} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Go" }));
    expect(calls).toEqual(["action", "close"]);
  });

  it.each(["Enter", " "])("%j runs the action and closes", (key) => {
    const action = vi.fn();
    const close = vi.fn();
    render(<Menu items={[{ label: "Go", action }]} close={close} />);
    expect(fireEvent.keyDown(screen.getByRole("menuitem"), { key })).toBe(false);
    expect(action).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("an item without action still closes", () => {
    const close = vi.fn();
    render(<Menu items={[{ label: "Nothing" }]} close={close} />);
    fireEvent.click(screen.getByRole("menuitem"));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("devOnly is not filtered here (the menu that owns the list filters it)", () => {
    render(<Menu items={[{ label: "Dev thing", devOnly: true }]} />);
    expect(screen.getByRole("menuitem", { name: "Dev thing" })).toBeInTheDocument();
  });
});

describe("MenuItemView — separator", () => {
  it("renders a separator with the menu separator class and no label", () => {
    render(<Menu items={[{ separator: true, label: "ignored" }]} />);
    const s = screen.getByRole("separator");
    expect(s).toHaveClass("ui-menu-sep");
    expect(s).toHaveTextContent("");
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  });
});

describe("MenuItemView — arrows", () => {
  const items: MenuItem[] = [
    { label: "A" },
    sep,
    { label: "B" },
    { label: "Sub", submenu: [{ label: "S1" }] },
    { label: "C" },
  ];

  it("ArrowDown/ArrowUp move between items, skip separators, enter/leave submenu triggers, and stop at the ends", () => {
    render(<Menu items={items} />);
    const top = (name: string) => screen.getByRole("menuitem", { name });
    top("A").focus();
    expect(fireEvent.keyDown(top("A"), { key: "ArrowDown" })).toBe(false);
    expect(document.activeElement).toBe(top("B"));
    fireEvent.keyDown(top("B"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(top("Sub"));
    fireEvent.keyDown(top("Sub"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(top("C"));
    fireEvent.keyDown(top("C"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(top("C"));
    fireEvent.keyDown(top("C"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(top("Sub"));
    fireEvent.keyDown(top("Sub"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(top("B"));
    fireEvent.keyDown(top("B"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(top("A"));
    fireEvent.keyDown(top("A"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(top("A"));
  });
});

describe("MenuItemView — submenu", () => {
  const copy: MenuItem = {
    label: "Copy",
    icon: <svg />,
    submenu: [{ label: "Cookie", action: vi.fn() }, sep, { label: "User ID" }],
  };

  it("the trigger is a menuitem with aria-haspopup=menu and aria-expanded=false; the submenu is always in the DOM", () => {
    render(<Menu items={[copy]} />);
    const trigger = screen.getByRole("menuitem", { name: "Copy" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("tabindex", "0");
    expect(trigger.querySelector(".ui-menu-chevron")).not.toBeNull();
    const menus = screen.getAllByRole("menu");
    const sub = menus.find((m) => m.getAttribute("aria-label") !== "root") as HTMLElement;
    expect(sub).toHaveClass("ui-menu", "ui-menu-sub", "submenu-panel");
    expect(sub).not.toHaveClass("submenu-open");
    expect(sub).toHaveAttribute("data-side", "right");
    expect(within(sub).getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["Cookie", "User ID"]);
    expect(within(sub).getByRole("separator")).toBeInTheDocument();
    // The trigger and its submenu share a wrapper; hovering it opens the submenu.
    expect(trigger.parentElement).toHaveClass("submenu-trigger");
    expect(trigger.parentElement).toContainElement(sub);
  });

  it("a submenu item picked straight away (hover-open) runs and closes the whole menu", () => {
    const action = vi.fn();
    const close = vi.fn();
    render(<Menu items={[{ label: "Copy", submenu: [{ label: "Cookie", action }] }]} close={close} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Cookie" }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(["Enter", " ", "ArrowRight"])("%j opens the submenu and focuses its first item", (key) => {
    render(<Menu items={[copy]} />);
    const trigger = screen.getByRole("menuitem", { name: "Copy" });
    trigger.focus();
    expect(fireEvent.keyDown(trigger, { key })).toBe(false);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const sub = screen.getAllByRole("menu").find((m) => m.getAttribute("aria-label") !== "root") as HTMLElement;
    expect(sub).toHaveClass("submenu-open");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Cookie" }));
  });

  it("ArrowLeft inside the submenu closes it, focuses the trigger, and stops there", () => {
    const outer = vi.fn();
    render(<Menu items={[copy]} onKeyDown={outer} />);
    const trigger = screen.getByRole("menuitem", { name: "Copy" });
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    outer.mockClear();
    const cookie = screen.getByRole("menuitem", { name: "Cookie" });
    fireEvent.keyDown(cookie, { key: "ArrowLeft" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(trigger);
    expect(outer).not.toHaveBeenCalled();
  });

  it("arrows inside the submenu move between its own items", () => {
    render(<Menu items={[copy]} />);
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), { key: "Enter" });
    const cookie = screen.getByRole("menuitem", { name: "Cookie" });
    fireEvent.keyDown(cookie, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "User ID" }));
  });

  it("opens to the left near the right edge of the window", () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
    try {
      render(<Menu items={[copy]} />);
      const trigger = screen.getByRole("menuitem", { name: "Copy" });
      trigger.getBoundingClientRect = () =>
        ({ left: 500, right: 700, top: 0, bottom: 20, width: 200, height: 20, x: 500, y: 0, toJSON() {} }) as DOMRect;
      fireEvent.mouseEnter(trigger.parentElement as HTMLElement);
      const sub = screen.getAllByRole("menu").find((m) => m.getAttribute("aria-label") !== "root") as HTMLElement;
      expect(sub).toHaveAttribute("data-side", "left");

      trigger.getBoundingClientRect = () =>
        ({ left: 100, right: 300, top: 0, bottom: 20, width: 200, height: 20, x: 100, y: 0, toJSON() {} }) as DOMRect;
      fireEvent.keyDown(trigger, { key: "ArrowRight" });
      expect(sub).toHaveAttribute("data-side", "right");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    }
  });

  it("tone applies to the trigger too", () => {
    render(<Menu items={[{ label: "Danger sub", tone: "danger", submenu: [{ label: "x" }] }]} />);
    expect(screen.getByRole("menuitem", { name: "Danger sub" })).toHaveClass("ui-menu-item", "ui-menu-danger");
  });
});
