import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: o relatório "Check account" funciona (grátis desde 03/12/2026);
// as exceções de launch continuam travadas.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { DetailSidebar } from "./DetailSidebar";
import { defaultSettings, makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

const A = makeAccount({ UserID: 1, Username: "ann" });

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeHandler((cmd) => (cmd === "versions_list_installed" ? [] : undefined));
});
afterEach(cleanup);

describe("Account panel in the free build", () => {
  /**
   * O relatório "Check account" (`account_status`) é grátis desde 03/12/2026
   * (dono: "os checks da conta para ver se tem punição ou não"): a grátis mostra
   * o mesmo cartão da PRO, sem linha travada nem selo PRO, e lê o relatório.
   */
  it("shows the account report card, with no lock and no PRO badge, and reads the report", async () => {
    setInvokeHandler((cmd) => (cmd === "versions_list_installed" ? [] : cmd === "get_account_report" ? null : undefined));
    setStore({ accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings() });
    render(<DetailSidebar />);
    const card = await screen.findByTestId("account-report-card");
    expect(within(card).queryByTestId("pro-badge")).toBeNull();
    expect(screen.queryByTestId("pro-locked-row-account_status")).toBeNull();
    expect(within(card).getByRole("button", { name: "Check account" })).toBeInTheDocument();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_account_report", { userId: 1 }));
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  /**
   * Exceções de launch por conta são PRO (13/11/2026): na grátis valem só as
   * configurações globais. A seção mostra a linha travada, sem o editor, e os
   * campos `ClientOverride*` já gravados na conta nunca são escritos nem apagados.
   */
  it("locks the launch exceptions and never touches the account's saved exceptions", async () => {
    const fields = {
      ClientOverridesEnabled: "true",
      ClientOverrideMaxFPS: "240",
      ClientOverrideVolume: "0.200",
      ClientOverrideFullscreen: "true",
    };
    const B = makeAccount({ UserID: 2, Username: "bob", Fields: { ...fields } });
    const updateAccount = vi.fn(async () => {});
    setStore({
      accounts: [B],
      selectedIds: new Set([2]),
      selectedAccounts: [B],
      settings: defaultSettings(),
      updateAccount,
    });
    render(<DetailSidebar />);

    const row = screen.getByTestId("pro-locked-row-account_overrides");
    expect(row).toHaveTextContent("Per-account settings");
    expect(screen.queryByRole("checkbox", { name: /Use exceptions for this account/ })).toBeNull();
    expect(screen.queryByLabelText("FPS")).toBeNull();
    expect(screen.queryByLabelText("Volume")).toBeNull();

    await userEvent.click(within(row).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenCalledWith("account_overrides");

    expect(updateAccount).not.toHaveBeenCalled();
    expect(B.Fields).toEqual(fields);
  });

  /**
   * Redesign do painel (13/11/2026): a linha travada fica empilhada (nome,
   * descrição, botão) em vez do botão espremendo o texto, e continua travada
   * em qualquer largura do painel. O "Account status" saiu daqui (grátis).
   */
  it("keeps the launch exceptions row locked at any panel width", async () => {
    window.localStorage.clear();
    setStore({ accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings() });
    render(<DetailSidebar />);

    const handle = screen.getByRole("separator", { name: "Resize the account panel" });
    for (const key of ["Home", "End"]) {
      fireEvent.keyDown(handle, { key });
      const overrides = screen.getByTestId("pro-locked-row-account_overrides");
      expect(overrides).toHaveClass("pro-locked-stacked");
      expect(within(overrides).getByTestId("pro-badge")).toBeInTheDocument();
      expect(screen.queryByTestId("pro-locked-row-account_status")).toBeNull();
    }
    expect(screen.queryByRole("checkbox", { name: /Use exceptions for this account/ })).toBeNull();

    await userEvent.click(within(screen.getByTestId("pro-locked-row-account_overrides")).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("account_overrides");
  });
});
