import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());

import { invokeMock, resetTauriMocks, setInvokeMap } from "../test-utils/tauriMocks";
import { useSystemUsage } from "./useSystemUsage";

const calls = () => invokeMock.mock.calls.filter((c) => c[0] === "get_system_usage").length;

beforeEach(() => {
  resetTauriMocks();
  vi.useFakeTimers();
  setInvokeMap({ get_system_usage: { cpuPercent: 34, ramUsedMb: 8000, ramTotalMb: 16000 } });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useSystemUsage", () => {
  it("reads the PC usage every interval", async () => {
    const { result } = renderHook(() => useSystemUsage(true, 3000));
    await act(async () => {});
    expect(result.current).toEqual({ cpuPercent: 34, ramUsedMb: 8000, ramTotalMb: 16000 });
    expect(calls()).toBe(1);
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(calls()).toBe(2);
  });

  it("stops reading while the window is hidden", async () => {
    renderHook(() => useSystemUsage(true, 3000));
    await act(async () => {});
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      vi.advanceTimersByTime(9000);
    });
    expect(calls()).toBe(1);
  });

  it("does nothing when disabled", async () => {
    renderHook(() => useSystemUsage(false));
    await act(async () => {
      vi.advanceTimersByTime(9000);
    });
    expect(calls()).toBe(0);
  });
});
