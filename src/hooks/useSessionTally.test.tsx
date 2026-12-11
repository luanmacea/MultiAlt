import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());

import { renderHook } from "@testing-library/react";
import { setStore } from "../test-utils/renderWithStore";
import { emitTauriEvent, listenMock, resetTauriMocks } from "../test-utils/tauriMocks";
import { resetSessionTallyForTests, useSessionTally } from "./useSessionTally";
import type { ReactNode } from "react";

describe("useSessionTally", () => {
  beforeEach(() => {
    resetTauriMocks();
    resetSessionTallyForTests();
    setStore({ afkStatus: null });
  });
  afterEach(() => {
    cleanup();
    resetSessionTallyForTests();
  });

  const wrapper = ({ children }: { children: ReactNode }) => <>{children}</>;

  it("counts launches, drops and rejoins from the backend events", async () => {
    const { result } = renderHook(() => useSessionTally(), { wrapper });
    await waitFor(() => expect(listenMock.mock.calls.some((c) => c[0] === "launch-log")).toBe(true));
    act(() => {
      emitTauriEvent("launch-log", { userId: 1, level: "success", step: "pid", message: "Client started" });
      emitTauriEvent("launch-log", { userId: 1, level: "success", step: "auth", message: "ticket" });
      emitTauriEvent("roblox-client-health", { userId: 1, drop: { kind: "kicked" } });
      emitTauriEvent("roblox-client-health", { userId: 1, notResponding: true });
      emitTauriEvent("botting-account-cycle", { userId: 1, ok: true });
      emitTauriEvent("auto-reconnect", { entries: [], reconnected: [2] });
    });
    expect(result.current.tally).toMatchObject({ launches: 1, drops: 1, rejoins: 2 });
  });

  it("keeps the counts when the page unmounts and mounts again", async () => {
    const first = renderHook(() => useSessionTally(), { wrapper });
    await waitFor(() => expect(listenMock.mock.calls.some((c) => c[0] === "launch-log")).toBe(true));
    act(() => emitTauriEvent("launch-log", { userId: 1, level: "success", step: "pid" }));
    first.unmount();
    const second = renderHook(() => useSessionTally(), { wrapper });
    expect(second.result.current.tally.launches).toBe(1);
  });

  it("tracks AFK runs from the store status", async () => {
    setStore({ afkStatus: { active: true, startedAtMs: Date.now() - 5_000 } as never });
    const { result } = renderHook(() => useSessionTally(), { wrapper });
    await waitFor(() => expect(result.current.afk.totalMs).toBeGreaterThanOrEqual(5_000));
    expect(result.current.afk.longestMs).toBeGreaterThanOrEqual(5_000);
  });
});
