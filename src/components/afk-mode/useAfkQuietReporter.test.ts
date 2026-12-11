import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { AFK_ACTIVITY_THROTTLE_MS, useAfkQuietReporter } from "./useAfkQuietReporter";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));

const invoked = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "afk_note_app_activity").length;

/**
 * Item 16 da referência: o primeiro toque do Modo AFK (intervalo > 10 min) espera
 * 30 s sem uso **da janela do MultiAlt**. O app nunca lê entrada global
 * (`afk_input_safety_tests`); o sinal sai só dos eventos do DOM desta janela.
 */
describe("useAfkQuietReporter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.mocked(invoke).mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("no_listener_without_a_pending_press", () => {
    const add = vi.spyOn(window, "addEventListener");
    renderHook(() => useAfkQuietReporter(null));
    const added = add.mock.calls.map(([type]) => type);
    expect(added).not.toContain("pointerdown");
    expect(added).not.toContain("keydown");
    expect(added).not.toContain("wheel");
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(invoked()).toBe(0);
    add.mockRestore();
  });

  it("activity_is_reported_throttled", () => {
    renderHook(() => useAfkQuietReporter(Date.now() + 30_000));
    window.dispatchEvent(new KeyboardEvent("keydown"));
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("wheel"));
    expect(invoked()).toBe(1);
    vi.advanceTimersByTime(AFK_ACTIVITY_THROTTLE_MS - 1);
    window.dispatchEvent(new Event("pointerdown"));
    expect(invoked()).toBe(1);
    vi.advanceTimersByTime(1);
    window.dispatchEvent(new Event("wheel"));
    expect(invoked()).toBe(2);
  });

  it("listeners_removed_when_press_happens", () => {
    const { rerender } = renderHook(({ at }: { at: number | null }) => useAfkQuietReporter(at), {
      initialProps: { at: Date.now() + 30_000 as number | null },
    });
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(invoked()).toBe(1);
    // O toque inicial saiu: o backend manda `initialPressAt: null`.
    rerender({ at: null });
    vi.advanceTimersByTime(AFK_ACTIVITY_THROTTLE_MS * 2);
    window.dispatchEvent(new KeyboardEvent("keydown"));
    window.dispatchEvent(new Event("pointerdown"));
    expect(invoked()).toBe(1);
  });

  it("the_reporter_never_reads_key_identity", () => {
    const source = readFileSync(resolve(__dirname, "useAfkQuietReporter.ts"), "utf8")
      // Comentários podem citar o que é proibido; o código não.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    for (const forbidden of [".key", ".code", "keyCode", "clientX", "clientY", "screenX", "screenY", ".which", "deltaY"]) {
      expect(source, forbidden).not.toContain(forbidden);
    }
  });
});
