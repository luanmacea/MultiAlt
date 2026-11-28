import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GRID_RESERVE,
  PANEL_DEFAULT_WIDTH,
  PANEL_KEY_STEP,
  PANEL_KEY_STEP_LARGE,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  PANEL_WIDTH_KEY,
  clampPanelWidth,
  loadPanelWidth,
  panelMaxWidth,
  panelWidthForKey,
  savePanelWidth,
} from "./accountPanelWidth";

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe("account panel width — limits", () => {
  it("the minimum is the old fixed width and the default is inside the limits", () => {
    expect(PANEL_MIN_WIDTH).toBe(256);
    expect(PANEL_DEFAULT_WIDTH).toBeGreaterThanOrEqual(PANEL_MIN_WIDTH);
    expect(PANEL_DEFAULT_WIDTH).toBeLessThanOrEqual(PANEL_MAX_WIDTH);
  });

  it("clamps to the minimum and the absolute maximum", () => {
    expect(clampPanelWidth(100)).toBe(PANEL_MIN_WIDTH);
    expect(clampPanelWidth(9999)).toBe(PANEL_MAX_WIDTH);
    expect(clampPanelWidth(321.6)).toBe(322);
    expect(clampPanelWidth(Number.NaN)).toBe(PANEL_DEFAULT_WIDTH);
  });

  /**
   * Área de contas = janela menos a barra lateral de páginas (208 px aberta,
   * 64 px recolhida). A grade precisa continuar com duas colunas de cards.
   */
  it("leaves two columns of cards to the grid at the 1100 px window", () => {
    const area = 1100 - 208;
    const max = panelMaxWidth(area);
    expect(max).toBeLessThanOrEqual(PANEL_MAX_WIDTH);
    // Dois cards de 150 px, o vão de 10 px, margens de 24 px.
    expect(area - max).toBeGreaterThanOrEqual(2 * 150 + 10 + 48);
    expect(clampPanelWidth(9999, area)).toBe(max);
  });

  it("at the 750 px minimum window the panel never goes below its minimum, and never above what the grid can spare", () => {
    expect(panelMaxWidth(750 - 208)).toBe(PANEL_MIN_WIDTH);
    expect(clampPanelWidth(400, 750 - 208)).toBe(PANEL_MIN_WIDTH);
    const collapsedNav = 750 - 64;
    expect(panelMaxWidth(collapsedNav)).toBe(collapsedNav - GRID_RESERVE);
    expect(clampPanelWidth(9999, collapsedNav)).toBe(collapsedNav - GRID_RESERVE);
  });

  it("without a measured area (not laid out yet) only the absolute limits apply", () => {
    expect(panelMaxWidth(null)).toBe(PANEL_MAX_WIDTH);
    expect(panelMaxWidth(0)).toBe(PANEL_MAX_WIDTH);
    expect(panelMaxWidth(Number.NaN)).toBe(PANEL_MAX_WIDTH);
  });
});

describe("account panel width — persistence", () => {
  it("starts at the default and remembers the chosen width", () => {
    expect(loadPanelWidth()).toBe(PANEL_DEFAULT_WIDTH);
    savePanelWidth(380);
    expect(window.localStorage.getItem(PANEL_WIDTH_KEY)).toBe("380");
    expect(loadPanelWidth()).toBe(380);
  });

  it("going back to the default removes the saved value", () => {
    savePanelWidth(380);
    savePanelWidth(PANEL_DEFAULT_WIDTH);
    expect(window.localStorage.getItem(PANEL_WIDTH_KEY)).toBeNull();
    expect(loadPanelWidth()).toBe(PANEL_DEFAULT_WIDTH);
  });

  it("ignores garbage and clamps out-of-range saved values", () => {
    window.localStorage.setItem(PANEL_WIDTH_KEY, "wide");
    expect(loadPanelWidth()).toBe(PANEL_DEFAULT_WIDTH);
    window.localStorage.setItem(PANEL_WIDTH_KEY, "");
    expect(loadPanelWidth()).toBe(PANEL_DEFAULT_WIDTH);
    window.localStorage.setItem(PANEL_WIDTH_KEY, "90");
    expect(loadPanelWidth()).toBe(PANEL_MIN_WIDTH);
    window.localStorage.setItem(PANEL_WIDTH_KEY, "5000");
    expect(loadPanelWidth()).toBe(PANEL_MAX_WIDTH);
  });

  it("saves the clamped value, never an impossible width", () => {
    savePanelWidth(5000);
    expect(window.localStorage.getItem(PANEL_WIDTH_KEY)).toBe(String(PANEL_MAX_WIDTH));
  });
});

describe("account panel width — keyboard", () => {
  it("the handle is on the left edge: ArrowLeft widens, ArrowRight narrows, Shift takes bigger steps", () => {
    expect(panelWidthForKey("ArrowLeft", 300, null)).toBe(300 + PANEL_KEY_STEP);
    expect(panelWidthForKey("ArrowRight", 300, null)).toBe(300 - PANEL_KEY_STEP);
    expect(panelWidthForKey("ArrowLeft", 300, null, true)).toBe(300 + PANEL_KEY_STEP_LARGE);
    expect(panelWidthForKey("ArrowRight", 260, null)).toBe(PANEL_MIN_WIDTH);
  });

  it("Home and End jump to the limits of the moment", () => {
    expect(panelWidthForKey("Home", 400, null)).toBe(PANEL_MIN_WIDTH);
    expect(panelWidthForKey("End", 300, null)).toBe(PANEL_MAX_WIDTH);
    expect(panelWidthForKey("End", 300, 750 - 64)).toBe(750 - 64 - GRID_RESERVE);
  });

  it("other keys do not touch the width", () => {
    expect(panelWidthForKey("a", 300, null)).toBeNull();
    expect(panelWidthForKey("ArrowUp", 300, null)).toBeNull();
  });
});
