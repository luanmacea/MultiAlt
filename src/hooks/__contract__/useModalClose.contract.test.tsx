/**
 * B15 contract: `useModalClose(open, onClose, duration?, onEscape?)` — the
 * open/close animation state every dialog uses, and who closes on Escape
 * (docs/gpl-rewrite/specs/B15-app-shell.md §4.2).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";

import { useModalClose } from "../useModalClose";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useModalClose", () => {
  it("is hidden while closed and visible (not closing) as soon as it opens", () => {
    const onClose = vi.fn();
    const { result, rerender } = renderHook(({ open }) => useModalClose(open, onClose), { initialProps: { open: false } });
    expect(result.current.visible).toBe(false);
    expect(result.current.closing).toBe(false);
    rerender({ open: true });
    expect(result.current.visible).toBe(true);
    expect(result.current.closing).toBe(false);
  });

  it("plays the exit for `duration` ms (100 by default) before hiding", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useModalClose(open, vi.fn()), { initialProps: { open: true } });
    rerender({ open: false });
    expect(result.current.visible).toBe(true);
    expect(result.current.closing).toBe(true);
    act(() => vi.advanceTimersByTime(99));
    expect(result.current.visible).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.visible).toBe(false);
    expect(result.current.closing).toBe(false);
  });

  it("honours a custom duration", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useModalClose(open, vi.fn(), 300), { initialProps: { open: true } });
    rerender({ open: false });
    act(() => vi.advanceTimersByTime(299));
    expect(result.current.visible).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.visible).toBe(false);
  });

  it("reopening during the exit cancels it", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useModalClose(open, vi.fn()), { initialProps: { open: true } });
    rerender({ open: false });
    act(() => vi.advanceTimersByTime(50));
    rerender({ open: true });
    expect(result.current.visible).toBe(true);
    expect(result.current.closing).toBe(false);
    act(() => vi.advanceTimersByTime(500));
    expect(result.current.visible).toBe(true);
  });

  it("never shows anything when it was never opened", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useModalClose(open, vi.fn()), { initialProps: { open: false } });
    rerender({ open: false });
    act(() => vi.advanceTimersByTime(500));
    expect(result.current.visible).toBe(false);
    expect(result.current.closing).toBe(false);
  });

  it("handleClose calls the latest onClose, only while open", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ open, onClose }) => useModalClose(open, onClose), {
      initialProps: { open: true, onClose: first },
    });
    rerender({ open: true, onClose: second });
    act(() => result.current.handleClose());
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    rerender({ open: false, onClose: second });
    act(() => result.current.handleClose());
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("Escape closes the open dialog", () => {
    const onClose = vi.fn();
    renderHook(() => useModalClose(true, onClose));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape does nothing while closed", () => {
    const onClose = vi.fn();
    renderHook(() => useModalClose(false, onClose));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("onEscape replaces the close on Escape", () => {
    const onClose = vi.fn();
    const onEscape = vi.fn();
    renderHook(() => useModalClose(true, onClose, 100, onEscape));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("only the top-most open dialog takes the Escape", () => {
    const below = vi.fn();
    const above = vi.fn();
    renderHook(() => useModalClose(true, below));
    renderHook(() => useModalClose(true, above));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(above).toHaveBeenCalledTimes(1);
    expect(below).not.toHaveBeenCalled();
  });
});
