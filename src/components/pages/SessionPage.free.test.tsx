import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis (13/11/2026): o teto de memória — cartão da página Session e
// chip/menu de cada conta na lista "Em jogo" — é PRO.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { SessionPage } from "./SessionPage";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { makeAccount, makePlatformCapabilities, renderWithStore } from "../../test-utils/renderWithStore";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";

// Quem já tinha limites gravados: ficam na conta e no INI, sem efeito na grátis.
const ACCOUNTS = [
  makeAccount({ UserID: 10, Username: "alpha", Fields: { MemoryLimit: "1536", CpuPriority: "low", CpuCapCores: "0.5" } }),
  makeAccount({ UserID: 20, Username: "bravo" }),
];

function renderFree() {
  return renderWithStore(<SessionPage active onLeave={vi.fn()} />, {
    accounts: ACCOUNTS,
    launchQueue: null,
    launchedByProgram: new Set([10, 20]),
    // Mesmo que o binário trouxesse a feature, a tela grátis não mostra o teto.
    platformCapabilities: makePlatformCapabilities({ supportsMemoryTrim: true }),
    settings: { Optimization: { MemoryLimit: "2048", CloseOverMemoryLimit: "true", CpuPriority: "high" } },
    clientMemory: new Map([[10, { memoryMb: 2500, limitMb: 1536, over: true, trimmedAtMs: 1 }]]),
  });
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeMap({ get_nexus_accounts: [] });
});
afterEach(cleanup);

describe("Session page in the free build — memory limit", () => {
  it("shows the locked Memory limit card instead of the real one", async () => {
    const { store } = renderFree();
    const summary = within(screen.getByRole("complementary", { name: "Session settings" }));
    const card = summary.getByTestId("session-memory-limit-locked");
    expect(within(card).getByTestId("pro-locked-row-memory_limit")).toBeInTheDocument();
    expect(summary.queryByRole("combobox", { name: "Memory limit for every client" })).toBeNull();
    expect(summary.queryByRole("switch", { name: "Close a client that stays over its limit" })).toBeNull();

    await userEvent.click(within(card).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("memory_limit");
    expect(store.updateSetting).not.toHaveBeenCalled();
  });

  it("has no memory chip or menu on the In game rows, alone or in the selection bar", async () => {
    const { store } = renderFree();
    for (const userId of [10, 20]) {
      const row = screen.getByTestId(`session-running-${userId}`);
      expect(within(row).queryByTestId("memory-chip")).toBeNull();
      expect(within(row).queryByTestId("memory-reading")).toBeNull();
    }
    await userEvent.click(screen.getByRole("checkbox", { name: "Select alpha" }));
    const bar = await screen.findByTestId("session-bulk-bar");
    expect(within(bar).queryByRole("button", { name: /Memory limit for/ })).toBeNull();
    expect(store.updateAccount).not.toHaveBeenCalled();
  });
});

describe("Session page in the free build — CPU control", () => {
  it("shows the locked CPU control card instead of the real one", async () => {
    const { store } = renderFree();
    const summary = within(screen.getByRole("complementary", { name: "Session settings" }));
    const card = summary.getByTestId("session-cpu-control-locked");
    expect(within(card).getByTestId("pro-locked-row-cpu_control")).toBeInTheDocument();
    expect(summary.queryByTestId("session-cpu-control")).toBeNull();
    expect(summary.queryByRole("combobox", { name: "CPU priority for every client" })).toBeNull();

    await userEvent.click(within(card).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("cpu_control");
    expect(store.updateSetting).not.toHaveBeenCalled();
  });

  it("has no CPU chip on the In game rows nor in the selection bar, and never asks the backend", async () => {
    const { store } = renderFree();
    for (const userId of [10, 20]) {
      expect(within(screen.getByTestId(`session-running-${userId}`)).queryByTestId("cpu-chip")).toBeNull();
    }
    await userEvent.click(screen.getByRole("checkbox", { name: "Select alpha" }));
    const bar = await screen.findByTestId("session-bulk-bar");
    expect(within(bar).queryByRole("button", { name: /CPU for/ })).toBeNull();
    expect(store.updateAccount).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("get_cpu_control_info", expect.anything());
    expect(invokeMock.mock.calls.some((c) => c[0] === "get_cpu_control_info")).toBe(false);
  });
});
