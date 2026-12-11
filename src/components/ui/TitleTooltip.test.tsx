import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { TITLE_TOOLTIP_DELAY_MS, TitleTooltipHost, placeTitleTooltip } from "./TitleTooltip";
import { Tooltip } from "./Tooltip";
import { HOVER_CLOSE_DELAY_MS } from "./hoverClose";

/**
 * Dica do atributo `title` desenhada pelo app.
 *
 * No WebView2 do app a dica nativa do `title` sai como uma barra escura vazia
 * (achado no teste de ponta a ponta de 13/11/2026, na seta "›" do card de
 * conta). O `TitleTooltipHost`, montado uma vez na raiz, tira o `title` do
 * elemento enquanto o ponteiro está nele (a dica nativa não abre) e mostra a
 * dica do app no lugar — sem mexer nos ~250 `title=` espalhados.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tooltip = () => screen.queryByRole("tooltip");

function rest(ms = TITLE_TOOLTIP_DELAY_MS) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function hover(el: Element) {
  act(() => {
    fireEvent.pointerOver(el);
  });
}

function leave(el: Element) {
  act(() => {
    fireEvent.pointerOut(el, { relatedTarget: document.body });
  });
}

describe("TitleTooltipHost", () => {
  it("shows the title text after the pointer rests, not before", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Move to another group">›</button>
      </>,
    );
    hover(screen.getByRole("button"));

    rest(TITLE_TOOLTIP_DELAY_MS - 100);
    expect(tooltip()).toBeNull();

    rest(100);
    expect(tooltip()).toHaveTextContent("Move to another group");
  });

  it("moves the title into data-title while hovered (no native tooltip) and puts it back on leave", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Move to another group">›</button>
      </>,
    );
    const button = screen.getByRole("button");

    hover(button);
    // Já na entrada: a dica nativa (a barra vazia) não pode ter chance de abrir.
    expect(button).not.toHaveAttribute("title");
    expect(button).toHaveAttribute("data-title", "Move to another group");

    rest();
    expect(tooltip()).toHaveTextContent("Move to another group");
    expect(button).not.toHaveAttribute("title");

    leave(button);
    // O `title` volta na hora; a dica some depois do respiro (abaixo).
    expect(button).toHaveAttribute("title", "Move to another group");
    expect(button).not.toHaveAttribute("data-title");
    rest(HOVER_CLOSE_DELAY_MS);
    expect(tooltip()).toBeNull();
  });

  // Dono, 07/12/2026: nenhuma dica some na hora em que o mouse sai.
  it("lingers for the close delay after the pointer leaves, then hides", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Move to another group">›</button>
        <span>blank</span>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    rest();
    leave(button);
    hover(screen.getByText("blank"));
    rest(HOVER_CLOSE_DELAY_MS - 50);
    expect(tooltip()).toHaveTextContent("Move to another group");
    rest(100);
    expect(tooltip()).toBeNull();
  });

  it("moving to another titled element swaps the tip at once", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="First">a</button>
        <button title="Second">b</button>
      </>,
    );
    const [a, b] = screen.getAllByRole("button");
    hover(a);
    rest();
    leave(a);
    hover(b);
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    expect(tooltip()).toHaveTextContent("Second");
  });

  it("Escape still hides at once", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Tip">a</button>
      </>,
    );
    hover(screen.getByRole("button"));
    rest();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(tooltip()).toBeNull();
  });

  it("keeps the accessible name and description while the title is moved", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Delete account">
          <svg aria-hidden="true" />
        </button>
        <button title="Opens this account in the same server">Play</button>
      </>,
    );
    const [iconOnly, withText] = screen.getAllByRole("button");

    hover(iconOnly);
    expect(screen.getByRole("button", { name: "Delete account" })).toBe(iconOnly);
    leave(iconOnly);
    expect(iconOnly).not.toHaveAttribute("aria-label");

    hover(withText);
    expect(screen.getByRole("button", { name: "Play" })).toBe(withText);
    expect(withText).toHaveAttribute("aria-description", "Opens this account in the same server");
    leave(withText);
    expect(withText).not.toHaveAttribute("aria-description");
    expect(withText).not.toHaveAttribute("aria-label");
  });

  it("hides on Escape and stays hidden (title still suppressed) until the pointer leaves", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Remove">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    rest();
    expect(tooltip()).not.toBeNull();

    act(() => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect(tooltip()).toBeNull();
    rest(TITLE_TOOLTIP_DELAY_MS * 2);
    expect(tooltip()).toBeNull();
    // A dica nativa também não pode voltar enquanto o ponteiro continua ali.
    expect(button).not.toHaveAttribute("title");

    leave(button);
    expect(button).toHaveAttribute("title", "Remove");
  });

  it("hides on scroll of the page or of a container holding the element", () => {
    render(
      <>
        <TitleTooltipHost />
        <div data-testid="list">
          <button title="Remove">x</button>
        </div>
        <div data-testid="other" />
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    rest();
    expect(tooltip()).not.toBeNull();

    // Rolagem de outra área (um console rolando sozinho) não derruba a dica.
    act(() => {
      fireEvent.scroll(screen.getByTestId("other"));
    });
    expect(tooltip()).not.toBeNull();

    act(() => {
      fireEvent.scroll(screen.getByTestId("list"));
    });
    expect(tooltip()).toBeNull();
  });

  it("hides on click", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Remove">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    rest();
    expect(tooltip()).not.toBeNull();

    act(() => {
      fireEvent.pointerDown(button);
    });
    expect(tooltip()).toBeNull();
    rest(TITLE_TOOLTIP_DELAY_MS * 2);
    expect(tooltip()).toBeNull();
  });

  it("shows on keyboard focus right away and hides on blur", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Move to another group">›</button>
      </>,
    );
    const button = screen.getByRole("button");

    act(() => {
      fireEvent.keyDown(document.body, { key: "Tab" });
      button.focus();
    });
    expect(tooltip()).toHaveTextContent("Move to another group");

    act(() => {
      button.blur();
    });
    expect(tooltip()).toBeNull();
    expect(button).toHaveAttribute("title", "Move to another group");
  });

  it("does not show on focus that came from a click", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Remove">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    act(() => {
      fireEvent.pointerDown(button);
      button.focus();
    });
    rest();
    expect(tooltip()).toBeNull();
  });

  it("does not add a second tooltip to an element wrapped by the app Tooltip", () => {
    render(
      <>
        <TitleTooltipHost />
        <Tooltip content="Play on this account" delayMs={0}>
          <button title="Play">▶</button>
        </Tooltip>
      </>,
    );
    const button = screen.getByRole("button");
    act(() => {
      fireEvent.pointerOver(button);
      fireEvent.mouseOver(button);
    });
    rest();

    const tips = screen.getAllByRole("tooltip");
    expect(tips).toHaveLength(1);
    expect(tips[0]).toHaveTextContent("Play on this account");
    // Nem a dica nativa (a barra vazia) por baixo da do app.
    expect(button).not.toHaveAttribute("title");

    leave(button);
    expect(button).toHaveAttribute("title", "Play");
  });

  it("ignores empty titles (they hide an ancestor's title, like the native one)", () => {
    render(
      <>
        <TitleTooltipHost />
        <div title="Row hint">
          <button title="">x</button>
          <button title="   ">y</button>
        </div>
      </>,
    );
    const [empty, blank] = screen.getAllByRole("button");

    hover(empty);
    rest();
    expect(tooltip()).toBeNull();
    expect(empty).toHaveAttribute("title", "");

    hover(blank);
    rest();
    expect(tooltip()).toBeNull();
    expect(blank).toHaveAttribute("title", "   ");
    expect(screen.getByTitle("Row hint")).not.toHaveAttribute("data-title");
  });

  it("uses the nearest titled ancestor and stays open while moving between its children", () => {
    render(
      <>
        <TitleTooltipHost />
        <div title="Drag to change the order" data-testid="row">
          <span>Name</span>
          <span>Status</span>
        </div>
      </>,
    );
    hover(screen.getByText("Name"));
    rest();
    expect(tooltip()).toHaveTextContent("Drag to change the order");

    act(() => {
      fireEvent.pointerOut(screen.getByText("Name"), { relatedTarget: screen.getByText("Status") });
      fireEvent.pointerOver(screen.getByText("Status"));
    });
    expect(tooltip()).toHaveTextContent("Drag to change the order");
    expect(screen.getByTestId("row")).not.toHaveAttribute("title");
  });

  it("follows a title that React changes while hovered", async () => {
    const { rerender } = render(
      <>
        <TitleTooltipHost />
        <button title="Copy">c</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    rest();
    expect(tooltip()).toHaveTextContent("Copy");

    rerender(
      <>
        <TitleTooltipHost />
        <button title="Copied">c</button>
      </>,
    );
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(0);
    });
    expect(tooltip()).toHaveTextContent("Copied");
    expect(button).not.toHaveAttribute("title");

    leave(button);
    expect(button).toHaveAttribute("title", "Copied");
  });

  it("hides when the hovered element leaves the page", () => {
    const { rerender } = render(
      <>
        <TitleTooltipHost />
        <button title="Remove">x</button>
      </>,
    );
    hover(screen.getByRole("button"));
    rest();
    expect(tooltip()).not.toBeNull();

    rerender(<TitleTooltipHost />);
    rest(300);
    expect(tooltip()).toBeNull();
  });

  it("puts the title back when the host unmounts mid-hover", () => {
    const { rerender } = render(
      <>
        <TitleTooltipHost />
        <button title="Remove">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    rerender(
      <>
        {null}
        <button title="Remove">x</button>
      </>,
    );
    expect(screen.getByRole("button")).toBe(button);
    expect(button).toHaveAttribute("title", "Remove");
  });
});

describe("placeTitleTooltip", () => {
  const viewport = { width: 1100, height: 700 };
  const size = { width: 120, height: 28 };

  it("goes above a small element, centered on it", () => {
    const p = placeTitleTooltip({ anchor: { left: 500, top: 300, right: 520, bottom: 320 }, pointer: { x: 505, y: 310 }, size, viewport });
    expect(p.side).toBe("top");
    expect(p.top + size.height).toBeLessThanOrEqual(300);
    expect(p.left + size.width / 2).toBe(510);
  });

  it("flips below when there is no room above and stays inside the viewport edges", () => {
    const p = placeTitleTooltip({ anchor: { left: 1080, top: 4, right: 1096, bottom: 20 }, pointer: { x: 1090, y: 12 }, size, viewport });
    expect(p.side).toBe("bottom");
    expect(p.top).toBeGreaterThanOrEqual(20);
    expect(p.left + size.width).toBeLessThanOrEqual(viewport.width);
    expect(p.left).toBeGreaterThanOrEqual(0);
  });

  it("never covers the pointer on a tall element (anchors next to the cursor)", () => {
    const pointer = { x: 300, y: 400 };
    const p = placeTitleTooltip({ anchor: { left: 0, top: 0, right: 900, bottom: 700 }, pointer, size, viewport });
    const coversPointer =
      pointer.x >= p.left && pointer.x <= p.left + size.width && pointer.y >= p.top && pointer.y <= p.top + size.height;
    expect(coversPointer).toBe(false);
    expect(Math.abs(p.top + (p.side === "top" ? size.height : 0) - pointer.y)).toBeLessThan(40);
  });
});
