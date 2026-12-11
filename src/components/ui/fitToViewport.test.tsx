import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { fitToViewport } from "./fitToViewport";
import { Select } from "./Select";

/**
 * A regra única dos menus/popovers que crescem com os dados: cabem na janela
 * (margem de 8 px) e rolam por dentro. jsdom não faz layout, então as medidas
 * são simuladas como nos outros testes de menu.
 */

const saved = { innerHeight: window.innerHeight, innerWidth: window.innerWidth };

function rect(top: number, height: number, left = 100, width = 200): DOMRect {
  return { top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON() {} } as DOMRect;
}

function box(r: DOMRect, content?: number): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  el.getBoundingClientRect = () => r;
  if (content !== undefined) {
    Object.defineProperty(el, "scrollHeight", { value: content, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: r.height, configurable: true });
  }
  return el;
}

function anchor(r: DOMRect): HTMLElement {
  return box(r);
}

beforeEach(() => {
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  Object.defineProperty(window, "innerHeight", { value: saved.innerHeight, configurable: true });
  Object.defineProperty(window, "innerWidth", { value: saved.innerWidth, configurable: true });
});

describe("fitToViewport", () => {
  it("leaves a box that already fits alone", () => {
    const el = box(rect(100, 200), 200);
    fitToViewport(el);
    expect(el.style.translate).toBe("");
    expect(el.style.maxHeight).toBe("");
  });

  it("a box taller than the window gets the window's height, a scroll, and moves inside", () => {
    const el = box(rect(300, 1000), 1000);
    fitToViewport(el);
    expect(el.style.maxHeight).toBe("584px");
    expect(el.style.overflowY).toBe("auto");
    expect(el.style.translate).toBe(`0px ${8 - 300}px`);
  });

  it("past the right edge it moves left", () => {
    const el = box(rect(100, 100, 700, 200), 100);
    fitToViewport(el);
    expect(el.style.translate).toBe(`${800 - 8 - 200 - 700}px 0px`);
  });

  it("below an anchor near the bottom, it opens above when there is more room there", () => {
    const button = anchor(rect(500, 30));
    const el = box(rect(534, 300), 300);
    fitToViewport(el, { anchor: button, placement: "below", offset: 4 });
    // Acima: topo = 500 - 4 - 300 = 196.
    expect(el.style.translate).toBe(`0px ${196 - 534}px`);
    expect(el.style.maxHeight).toBe("");
  });

  it("above an anchor near the top with too little room on both sides, it shrinks to the bigger side", () => {
    const button = anchor(rect(250, 30));
    const el = box(rect(-404, 650), 650);
    fitToViewport(el, { anchor: button, placement: "above", offset: 4 });
    // Abaixo há 600-8-284 = 308 px, acima 250-4-8 = 238: vai para baixo, com teto de 308.
    expect(el.style.maxHeight).toBe("308px");
    expect(el.style.translate).toBe(`0px ${284 + 404}px`);
  });

  it("measuring again does not stack the shift", () => {
    const el = box(rect(300, 1000), 1000);
    fitToViewport(el);
    el.getBoundingClientRect = () => rect(8, 584);
    fitToViewport(el);
    expect(el.style.translate).toBe(`0px ${8 - 300}px`);
  });

  it("caps an inner scroller instead of the box, leaving room for the box's own chrome", () => {
    const el = box(rect(100, 712));
    const list = document.createElement("div");
    el.appendChild(list);
    Object.defineProperty(list, "scrollHeight", { value: 700, configurable: true });
    Object.defineProperty(list, "clientHeight", { value: 700, configurable: true });
    fitToViewport(el, { scroller: list });
    expect(list.style.maxHeight).toBe(`${584 - 12}px`);
    expect(el.style.maxHeight).toBe("");
    expect(el.style.overflowY).toBe("");
  });

  it("a box held by its bottom (bottom-full) is not shifted twice once its cap moves its top", () => {
    // Visto no harness: o menu das ações em lote abre para cima; ao ganhar teto,
    // o topo dele já desce sozinho, e o deslocamento empurrava para fora.
    const button = anchor(rect(400, 30));
    const el = box(rect(0, 0));
    Object.defineProperty(el, "scrollHeight", { value: 600, configurable: true });
    Object.defineProperty(el, "clientHeight", { get: () => (el.style.maxHeight ? parseFloat(el.style.maxHeight) : 600) });
    el.getBoundingClientRect = () => {
      const h = el.style.maxHeight ? parseFloat(el.style.maxHeight) : 600;
      return rect(392 - h, h);
    };
    fitToViewport(el, { anchor: button, placement: "above", offset: 8 });
    expect(el.style.maxHeight).toBe(`${400 - 8 - 8}px`);
    expect(el.style.translate).toBe("");
  });

  it("stays below the title bar, which paints over popovers of the main area", () => {
    const bar = box(rect(0, 36, 0, 800));
    bar.className = "theme-titlebar";
    const el = box(rect(300, 1000), 1000);
    fitToViewport(el);
    expect(el.style.maxHeight).toBe(`${600 - 8 - 40}px`);
    expect(el.style.translate).toBe(`0px ${40 - 300}px`);
    // Quem já fica por cima da barra (o menu da conta) pode usar a janela toda.
    const over = box(rect(300, 1000), 1000);
    fitToViewport(over, { belowTitleBar: false });
    expect(over.style.translate).toBe(`0px ${8 - 300}px`);
  });

  it("a closed box (display: none) is left alone", () => {
    const el = box(rect(0, 0, 0, 0));
    fitToViewport(el);
    expect(el.style.translate).toBe("");
  });
});

describe("Select — long list near the bottom of the window", () => {
  it("opens above its field and keeps its own height cap", () => {
    const options = Array.from({ length: 40 }, (_, i) => ({ value: `v${i}`, label: `Version ${i}` }));
    render(<Select value="v39" options={options} onChange={() => {}} ariaLabel="Version" />);
    const field = screen.getByRole("button", { name: "Version" });
    field.getBoundingClientRect = () => rect(540, 30);
    // A lista vai montar com o rect abaixo do campo (288 px, o max-h-72).
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains("ui-popover") ? rect(576, 288) : originalRect.call(this);
    };
    try {
      fireEvent.click(field);
      const list = screen.getByRole("button", { name: "Version 0" }).parentElement as HTMLElement;
      expect(list.style.translate).toBe(`0px ${540 - 6 - 288 - 576}px`);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect;
    }
  });
});
