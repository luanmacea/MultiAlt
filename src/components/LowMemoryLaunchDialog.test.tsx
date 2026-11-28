import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());

import { LowMemoryLaunchDialog, LowMemoryWaitBanner } from "./LowMemoryLaunchDialog";
import { emitTauriEvent, invokeMock, listenMock, resetTauriMocks } from "../test-utils/tauriMocks";
import { renderWithStore } from "../test-utils/renderWithStore";

const ASKING = { userId: 1001, phase: "asking", freeMb: 900, totalMb: 16384, sinceMs: 0, attended: true };
const WAITING = { ...ASKING, phase: "waiting" };

/**
 * Ideia 34: com o Windows sem memória, o launch não espera sozinho — pergunta.
 * A resposta vale para o lote inteiro (backend, commands/launch_memory.rs).
 */
describe("LowMemoryLaunchDialog", () => {
  beforeEach(() => resetTauriMocks());
  afterEach(cleanup);

  async function mount() {
    const result = renderWithStore(<LowMemoryLaunchDialog />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith("launch-low-memory", expect.any(Function)));
    return result;
  }

  it("shows nothing while memory is fine", async () => {
    await mount();
    expect(screen.queryByText("Windows is low on memory")).toBeNull();
  });

  it("asks and sends Wait back", async () => {
    await mount();
    await act(async () => emitTauriEvent("launch-low-memory", ASKING));
    expect(screen.getByText("Windows is low on memory")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Wait for free memory" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_launch_low_memory", { choice: "wait" }));
  });

  it("sends Open anyway back", async () => {
    await mount();
    await act(async () => emitTauriEvent("launch-low-memory", ASKING));
    fireEvent.click(screen.getByRole("button", { name: "Open anyway" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_launch_low_memory", { choice: "openAnyway" })
    );
  });

  it("points to the memory limit and to Easy setup", async () => {
    const { store } = await mount();
    await act(async () => emitTauriEvent("launch-low-memory", ASKING));
    fireEvent.click(screen.getByRole("button", { name: "Memory limit per client" }));
    expect(store.openSettingsSection).toHaveBeenCalledWith("optimization");
    // Foi arrumar espaço: a fila espera enquanto isso.
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("answer_launch_low_memory", { choice: "wait" }));
    await act(async () => emitTauriEvent("launch-low-memory", { ...ASKING, sinceMs: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Easy setup" }));
    expect(store.setActivePage).toHaveBeenCalledWith("easySetup");
  });

  it("closes when the backend says memory freed up", async () => {
    await mount();
    await act(async () => emitTauriEvent("launch-low-memory", ASKING));
    await act(async () => emitTauriEvent("launch-low-memory", null));
    expect(screen.queryByText("Windows is low on memory")).toBeNull();
  });

  it("does not open a question while the queue is only waiting", async () => {
    await mount();
    await act(async () => emitTauriEvent("launch-low-memory", WAITING));
    expect(screen.queryByText("Windows is low on memory")).toBeNull();
  });
});

describe("LowMemoryWaitBanner", () => {
  beforeEach(() => resetTauriMocks());
  afterEach(cleanup);

  it("shows the wait with Open anyway and Cancel", async () => {
    const { store } = renderWithStore(<LowMemoryWaitBanner />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith("launch-low-memory", expect.any(Function)));
    await act(async () => emitTauriEvent("launch-low-memory", WAITING));
    expect(screen.getByTestId("launch-low-memory-wait")).toHaveTextContent("Waiting for free memory");
    fireEvent.click(screen.getByRole("button", { name: "Open anyway" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("answer_launch_low_memory", { choice: "openAnyway" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(store.stopLaunchQueue).toHaveBeenCalled();
  });

  it("Auto Rejoin waits without buttons", async () => {
    renderWithStore(<LowMemoryWaitBanner />);
    await waitFor(() => expect(listenMock).toHaveBeenCalled());
    await act(async () => emitTauriEvent("launch-low-memory", { ...WAITING, attended: false }));
    expect(screen.getByTestId("launch-low-memory-wait")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});
