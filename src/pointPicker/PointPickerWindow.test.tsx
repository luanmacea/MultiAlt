import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());

import { PointPickerWindow } from "./PointPickerWindow";
import { invokeMock, resetTauriMocks } from "../test-utils/tauriMocks";

const POINT_PICKER_HINT = "Click where the click should land · Esc to cancel";

/**
 * O seletor de ponto do Marcar: o próximo clique na própria janela é o ponto
 * (px CSS + escala; o backend soma a origem física), e Esc ou botão direito
 * cancelam sem ponto. Um aviso só.
 */
describe("PointPickerWindow", () => {
  const ratio = window.devicePixelRatio;

  beforeEach(() => {
    resetTauriMocks();
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1.5 });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: ratio });
  });

  function doneCalls() {
    return invokeMock.mock.calls.filter(([cmd]) => cmd === "afk_point_picker_done");
  }

  it("shows the hint and a crosshair over the whole window", () => {
    render(<PointPickerWindow />);
    expect(screen.getByRole("status")).toHaveTextContent(POINT_PICKER_HINT);
    const surface = screen.getByTestId("point-picker");
    expect(surface).toHaveClass("fixed", "inset-0");
    expect(surface.style.cursor).toBe("crosshair");
  });

  it("before the pointer moves, the hint sits where the backend says (the app's monitor), in CSS px", () => {
    window.history.replaceState(null, "", "/index.html?view=point-picker&hx=3840&hy=720");
    render(<PointPickerWindow />);
    const hint = screen.getByRole("status");
    expect(hint.style.left).toBe("2560px");
    expect(hint.style.top).toBe("480px");
    window.history.replaceState(null, "", "/");
  });

  it("without hx/hy the hint stays centred", () => {
    window.history.replaceState(null, "", "/index.html?view=point-picker");
    render(<PointPickerWindow />);
    expect(screen.getByRole("status").style.left).toBe("50%");
    window.history.replaceState(null, "", "/");
  });

  it("a left click sends its position and the scale, once", () => {
    render(<PointPickerWindow />);
    const surface = screen.getByTestId("point-picker");
    fireEvent.pointerDown(surface, { button: 0, clientX: 640, clientY: 360 });
    fireEvent.pointerDown(surface, { button: 0, clientX: 10, clientY: 10 });
    expect(doneCalls()).toEqual([["afk_point_picker_done", { x: 640, y: 360, scale: 1.5 }]]);
  });

  it("Esc cancels without a point", () => {
    render(<PointPickerWindow />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(doneCalls()).toEqual([["afk_point_picker_done", { x: null, y: null, scale: null }]]);
  });

  it("a right click cancels without a point", () => {
    render(<PointPickerWindow />);
    const surface = screen.getByTestId("point-picker");
    fireEvent.pointerDown(surface, { button: 2, clientX: 5, clientY: 5 });
    fireEvent.contextMenu(surface);
    expect(doneCalls()).toEqual([["afk_point_picker_done", { x: null, y: null, scale: null }]]);
  });

  it("other keys do nothing", () => {
    render(<PointPickerWindow />);
    fireEvent.keyDown(document, { key: "a" });
    fireEvent.keyDown(document, { key: "Enter" });
    expect(doneCalls()).toEqual([]);
  });
});
