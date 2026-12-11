import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { Tooltip } from "../Tooltip";
import { HOVER_CLOSE_DELAY_MS } from "../hoverClose";
import { TITLE_TOOLTIP_DELAY_MS, TitleTooltipHost, placeTitleTooltip } from "../TitleTooltip";

/**
 * Contract of the app tooltips (B14 spec §9 and §10): `<Tooltip>` around an
 * element, and the `TitleTooltipHost` that draws every `title=` of the page.
 * `TitleTooltip.test.tsx` (same folder) is black-box too and stays as part of
 * the contract; this file covers what it does not.
 */

// Each test starts a minute after the previous one, so a tooltip closed in one
// test never counts as "just closed" (warm) in the next.
const START = Date.now();
let testIndex = 0;

beforeEach(() => {
  vi.useFakeTimers();
  testIndex += 1;
  vi.setSystemTime(START + testIndex * 60_000);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tip = () => screen.queryByRole("tooltip");
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

describe("Tooltip", () => {
  it("wraps the child in an anchor marked data-app-tooltip (inline-flex by default)", () => {
    render(
      <Tooltip content="Hi">
        <button type="button">anchor</button>
      </Tooltip>,
    );
    const anchor = screen.getByRole("button").parentElement as HTMLElement;
    expect(anchor).toHaveAttribute("data-app-tooltip");
    expect(anchor).toHaveClass("inline-flex");
    expect(tip()).toBeNull();
  });

  it("anchor='contents' makes the wrapper box-less", () => {
    render(
      <Tooltip content="Hi" anchor="contents">
        <button type="button">anchor</button>
      </Tooltip>,
    );
    const anchor = screen.getByRole("button").parentElement as HTMLElement;
    expect(anchor).toHaveClass("contents");
    expect(anchor).toHaveAttribute("data-app-tooltip");
  });

  it("opens after the delay (350 ms by default) on hover, in a portal on <body>", () => {
    const { container } = render(
      <Tooltip content="Invalid session">
        <span>anchor</span>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText("anchor").parentElement as HTMLElement);
    advance(349);
    expect(tip()).toBeNull();
    advance(1);
    const t = tip() as HTMLElement;
    expect(t).toHaveTextContent("Invalid session");
    expect(t).toHaveClass("ui-tooltip");
    expect(container).not.toContainElement(t);
    expect(document.body).toContainElement(t);
  });

  it("leaving before the delay cancels it; leaving after hides it a moment later", () => {
    render(
      <Tooltip content="X" delayMs={200}>
        <span>anchor</span>
      </Tooltip>,
    );
    const anchor = screen.getByText("anchor").parentElement as HTMLElement;
    fireEvent.mouseEnter(anchor);
    advance(100);
    fireEvent.mouseLeave(anchor);
    advance(1000);
    expect(tip()).toBeNull();

    fireEvent.mouseEnter(anchor);
    advance(200);
    expect(tip()).not.toBeNull();
    fireEvent.mouseLeave(anchor);
    advance(HOVER_CLOSE_DELAY_MS - 50);
    expect(tip()).not.toBeNull();
    advance(100);
    expect(tip()).toBeNull();
  });

  // Dono, 07/12/2026: nada fecha na hora em que o mouse sai.
  it("coming back to the anchor within the close delay keeps it open", () => {
    render(
      <Tooltip content="X" delayMs={0}>
        <span>anchor</span>
      </Tooltip>,
    );
    const anchor = screen.getByText("anchor").parentElement as HTMLElement;
    fireEvent.mouseEnter(anchor);
    fireEvent.mouseLeave(anchor);
    advance(100);
    fireEvent.mouseEnter(anchor);
    advance(HOVER_CLOSE_DELAY_MS * 3);
    expect(tip()).not.toBeNull();
  });

  it("interactive: stays open while the pointer is on the tooltip, closes a moment after it leaves", () => {
    render(
      <Tooltip content="Read me" delayMs={0} interactive>
        <span>anchor</span>
      </Tooltip>,
    );
    const anchor = screen.getByText("anchor").parentElement as HTMLElement;
    fireEvent.mouseEnter(anchor);
    const box = tip()!.parentElement as HTMLElement;
    expect(box).not.toHaveClass("pointer-events-none");
    fireEvent.mouseLeave(anchor);
    advance(100);
    fireEvent.mouseEnter(box);
    advance(HOVER_CLOSE_DELAY_MS * 3);
    expect(tip()).not.toBeNull();
    fireEvent.mouseLeave(box);
    advance(HOVER_CLOSE_DELAY_MS + 10);
    expect(tip()).toBeNull();
  });

  it("not interactive: clicks pass through the tooltip", () => {
    render(
      <Tooltip content="Plain" delayMs={0}>
        <span>anchor</span>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText("anchor").parentElement as HTMLElement);
    expect(tip()!.parentElement).toHaveClass("pointer-events-none");
  });

  it("delayMs 0 opens at once", () => {
    render(
      <Tooltip content="Now" delayMs={0}>
        <span>anchor</span>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText("anchor").parentElement as HTMLElement);
    expect(tip()).toHaveTextContent("Now");
  });

  it("keyboard focus inside the anchor opens at once; blur hides", () => {
    render(
      <Tooltip content="Focused">
        <button type="button">anchor</button>
      </Tooltip>,
    );
    const button = screen.getByRole("button");
    fireEvent.focusIn(button);
    expect(tip()).toHaveTextContent("Focused");
    fireEvent.focusOut(button);
    expect(tip()).toBeNull();
  });

  it("moving to a neighbour right after one closed opens without waiting", () => {
    render(
      <>
        <Tooltip content="First" delayMs={400}>
          <span>a</span>
        </Tooltip>
        <Tooltip content="Second" delayMs={400}>
          <span>b</span>
        </Tooltip>
      </>,
    );
    const a = screen.getByText("a").parentElement as HTMLElement;
    const b = screen.getByText("b").parentElement as HTMLElement;
    fireEvent.mouseEnter(a);
    advance(400);
    expect(tip()).toHaveTextContent("First");
    fireEvent.mouseLeave(a);
    advance(100);
    fireEvent.mouseEnter(b);
    // Uma dica por vez: a primeira, ainda no respiro de fechamento, sai na hora.
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    expect(tip()).toHaveTextContent("Second");
  });

  it("after the warm window passes the delay applies again", () => {
    render(
      <>
        <Tooltip content="First" delayMs={400}>
          <span>a</span>
        </Tooltip>
        <Tooltip content="Second" delayMs={400}>
          <span>b</span>
        </Tooltip>
      </>,
    );
    const a = screen.getByText("a").parentElement as HTMLElement;
    const b = screen.getByText("b").parentElement as HTMLElement;
    fireEvent.mouseEnter(a);
    advance(400);
    fireEvent.mouseLeave(a);
    advance(HOVER_CLOSE_DELAY_MS); // fecha aqui
    advance(1000);
    fireEvent.mouseEnter(b);
    expect(tip()).toBeNull();
    advance(400);
    expect(tip()).toHaveTextContent("Second");
  });

  it("caps the width (280 px by default) and accepts rich content", () => {
    const { unmount } = render(
      <Tooltip content={<b>bold</b>} delayMs={0}>
        <span>anchor</span>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText("anchor").parentElement as HTMLElement);
    expect(tip()).toHaveStyle({ maxWidth: "280px" });
    expect(tip()?.querySelector("b")).toHaveTextContent("bold");
    unmount();
    render(
      <Tooltip content="w" delayMs={0} maxWidth={400}>
        <span>anchor</span>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText("anchor").parentElement as HTMLElement);
    expect(tip()).toHaveStyle({ maxWidth: "400px" });
  });

  it("does not stay behind when the anchor unmounts while open", () => {
    const { unmount } = render(
      <Tooltip content="Bye" delayMs={0}>
        <span>anchor</span>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText("anchor").parentElement as HTMLElement);
    expect(tip()).not.toBeNull();
    unmount();
    expect(tip()).toBeNull();
  });
});

describe("TitleTooltipHost — beyond TitleTooltip.test.tsx", () => {
  const hover = (el: Element, init: PointerEventInit = {}) =>
    act(() => {
      fireEvent.pointerOver(el, init);
    });
  const leave = (el: Element) =>
    act(() => {
      fireEvent.pointerOut(el, { relatedTarget: document.body });
    });

  it("waits 500 ms by default", () => {
    expect(TITLE_TOOLTIP_DELAY_MS).toBe(500);
  });

  it("draws the tip in a portal marked data-title-tooltip, keeping line breaks", () => {
    render(
      <>
        <TitleTooltipHost delayMs={0} />
        <button title={"line one\nline two"}>x</button>
      </>,
    );
    hover(screen.getByRole("button"));
    const t = tip() as HTMLElement;
    expect(t).toHaveClass("ui-tooltip");
    expect(t).toHaveClass("whitespace-pre-line");
    expect(t.textContent).toBe("line one\nline two");
    expect(t.closest("[data-title-tooltip]")).not.toBeNull();
  });

  it("ignores touch pointers", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Touchy">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button, { pointerType: "touch" });
    advance(2000);
    expect(tip()).toBeNull();
    expect(button).toHaveAttribute("title", "Touchy");
  });

  it("the pointer moving restarts the wait (it opens when the pointer rests)", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="Rest">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button, { clientX: 10, clientY: 10 });
    advance(400);
    act(() => {
      fireEvent.pointerMove(button, { clientX: 30, clientY: 10 });
    });
    advance(400);
    expect(tip()).toBeNull();
    advance(100);
    expect(tip()).toHaveTextContent("Rest");
  });

  it("a neighbour hovered right after one hid opens without waiting", () => {
    render(
      <>
        <TitleTooltipHost />
        <button title="One">1</button>
        <button title="Two">2</button>
      </>,
    );
    const [one, two] = screen.getAllByRole("button");
    hover(one);
    advance(500);
    expect(tip()).toHaveTextContent("One");
    leave(one);
    hover(two);
    expect(tip()).toHaveTextContent("Two");
  });

  it("delayMs 0 opens at once", () => {
    render(
      <>
        <TitleTooltipHost delayMs={0} />
        <button title="Fast">x</button>
      </>,
    );
    hover(screen.getByRole("button"));
    expect(tip()).toHaveTextContent("Fast");
  });

  it("hides when the window is resized", () => {
    render(
      <>
        <TitleTooltipHost delayMs={0} />
        <button title="Resize">x</button>
      </>,
    );
    hover(screen.getByRole("button"));
    expect(tip()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(tip()).toBeNull();
  });

  it("hides when the window loses focus; the title comes back once the pointer leaves", () => {
    render(
      <>
        <TitleTooltipHost delayMs={0} />
        <button title="Blur">x</button>
      </>,
    );
    const button = screen.getByRole("button");
    hover(button);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(tip()).toBeNull();
    expect(button).not.toHaveAttribute("title");
    leave(button);
    expect(button).toHaveAttribute("title", "Blur");
  });

  it("a labelled input keeps its label as name and gets the title as description", () => {
    render(
      <>
        <TitleTooltipHost delayMs={0} />
        <label>
          Port
          <input title="Between 1 and 65535" />
        </label>
        <input title="Unlabelled field" />
        <img alt="" title="Avatar" />
      </>,
    );
    const [labelled, bare] = screen.getAllByRole("textbox");
    hover(labelled);
    expect(labelled).not.toHaveAttribute("aria-label");
    expect(labelled).toHaveAttribute("aria-description", "Between 1 and 65535");
    leave(labelled);
    hover(bare);
    expect(bare).toHaveAttribute("aria-label", "Unlabelled field");
    leave(bare);
    expect(bare).not.toHaveAttribute("aria-label");
    const img = document.querySelector("img") as HTMLImageElement;
    hover(img);
    expect(img).toHaveAttribute("aria-label", "Avatar");
    leave(img);
  });

  it("never overrides an aria-label or aria-describedby the element already has", () => {
    render(
      <>
        <TitleTooltipHost delayMs={0} />
        <button title="Tip" aria-label="Delete">
          <svg aria-hidden="true" />
        </button>
        <button title="Tip 2" aria-describedby="d">
          Text
        </button>
        <p id="d">desc</p>
      </>,
    );
    const [named, described] = screen.getAllByRole("button");
    hover(named);
    expect(named).toHaveAttribute("aria-label", "Delete");
    expect(named).toHaveAttribute("aria-description", "Tip");
    leave(named);
    expect(named).toHaveAttribute("aria-label", "Delete");
    expect(named).not.toHaveAttribute("aria-description");
    hover(described);
    expect(described).not.toHaveAttribute("aria-description");
    expect(described).not.toHaveAttribute("aria-label");
    leave(described);
  });
});

describe("placeTitleTooltip", () => {
  const viewport = { width: 1000, height: 800 };
  const size = { width: 100, height: 30 };

  it("without a pointer: centred above the element, 8 px gap", () => {
    const p = placeTitleTooltip({ anchor: { left: 400, top: 300, right: 440, bottom: 320 }, pointer: null, size, viewport });
    expect(p).toEqual({ left: 370, top: 262, side: "top" });
  });

  it("goes below when there is no room above", () => {
    const p = placeTitleTooltip({ anchor: { left: 400, top: 20, right: 440, bottom: 40 }, pointer: null, size, viewport });
    expect(p).toEqual({ left: 370, top: 48, side: "bottom" });
  });

  it("stays 8 px inside the viewport edges", () => {
    const left = placeTitleTooltip({ anchor: { left: 0, top: 300, right: 10, bottom: 320 }, pointer: null, size, viewport });
    expect(left.left).toBe(8);
    const right = placeTitleTooltip({ anchor: { left: 990, top: 300, right: 1000, bottom: 320 }, pointer: null, size, viewport });
    expect(right.left).toBe(892);
  });

  it("below a small element, also clears the cursor (20 px under its tip)", () => {
    const p = placeTitleTooltip({
      anchor: { left: 400, top: 20, right: 440, bottom: 40 },
      pointer: { x: 420, y: 35 },
      size,
      viewport,
    });
    expect(p.side).toBe("bottom");
    expect(p.top).toBe(35 + 20 + 8);
  });

  it("on a wide element (> 160 px) centres on the pointer", () => {
    const p = placeTitleTooltip({
      anchor: { left: 100, top: 300, right: 700, bottom: 330 },
      pointer: { x: 600, y: 310 },
      size,
      viewport,
    });
    expect(p.left).toBe(550);
    expect(p.side).toBe("top");
    expect(p.top).toBe(300 - 8 - 30);
  });

  it("on a tall element (> 48 px) goes next to the pointer, not the element's edge", () => {
    const p = placeTitleTooltip({
      anchor: { left: 0, top: 0, right: 900, bottom: 700 },
      pointer: { x: 450, y: 400 },
      size,
      viewport,
    });
    expect(p).toEqual({ left: 400, top: 400 - 4 - 8 - 30, side: "top" });
  });

  it("when it fits on neither side, takes the side with more room", () => {
    const tall = { width: 100, height: 500 };
    const p = placeTitleTooltip({ anchor: { left: 400, top: 500, right: 440, bottom: 520 }, pointer: null, size: tall, viewport });
    expect(p.side).toBe("top");
    expect(p.top).toBe(8);
  });
});
