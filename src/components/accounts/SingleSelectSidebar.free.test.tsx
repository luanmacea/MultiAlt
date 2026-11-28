import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: "Account status" e as exceções de launch viram linhas travadas.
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
  it("shows the Account status as locked, keeps the ban check, and never asks for the standing", () => {
    setStore({ accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings() });
    render(<DetailSidebar />);
    expect(screen.getByTestId("pro-locked-row-account_status")).toBeInTheDocument();
    expect(screen.queryByTestId("account-standing")).toBeNull();
    expect(screen.getByRole("button", { name: "Check ban status" })).toBeInTheDocument();
    const commands = invokeMock.mock.calls.map((c) => c[0]);
    expect(commands).not.toContain("check_account_standing");
    expect(commands).not.toContain("get_account_report");
    expect(commands).not.toContain("check_account_report");
    expect(screen.queryByTestId("account-report-card")).toBeNull();
    expect(screen.getByRole("button", { name: "Check terms" })).toBeInTheDocument();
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
   * Redesign do painel (13/11/2026): as linhas travadas ficam empilhadas (nome,
   * descrição, botão) em vez do botão espremendo o texto, e continuam travadas
   * em qualquer largura do painel.
   */
  it("keeps both PRO rows locked at any panel width, each opening the upgrade for its own feature", async () => {
    window.localStorage.clear();
    setStore({ accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings() });
    render(<DetailSidebar />);

    const handle = screen.getByRole("separator", { name: "Resize the account panel" });
    for (const key of ["Home", "End"]) {
      fireEvent.keyDown(handle, { key });
      const status = screen.getByTestId("pro-locked-row-account_status");
      const overrides = screen.getByTestId("pro-locked-row-account_overrides");
      expect(status).toHaveClass("pro-locked-stacked");
      expect(overrides).toHaveClass("pro-locked-stacked");
      expect(within(status).getByTestId("pro-badge")).toBeInTheDocument();
      expect(within(overrides).getByTestId("pro-badge")).toBeInTheDocument();
    }
    expect(screen.queryByTestId("account-standing")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Use exceptions for this account/ })).toBeNull();

    await userEvent.click(within(screen.getByTestId("pro-locked-row-account_status")).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("account_status");
    await userEvent.click(within(screen.getByTestId("pro-locked-row-account_overrides")).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("account_overrides");
  });
});
