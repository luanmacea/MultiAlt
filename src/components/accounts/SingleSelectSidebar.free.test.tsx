import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: o relatório "Check account" funciona (grátis desde 03/12/2026)
// e as exceções de launch também (grátis desde 05/12/2026).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { DetailSidebar } from "./DetailSidebar";
import { defaultSettings, makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { SETTINGS_NOTICE_KEYS } from "../../utils/launchSettingsNotice";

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
   * Exceções de launch por conta: grátis desde 05/12/2026 (foram PRO de 13/11 a
   * 05/12). O editor aparece sem selo, com as exceções gravadas na época do PRO.
   */
  it("shows the launch exceptions editor with the saved exceptions, and no PRO badge", async () => {
    const fields = {
      ClientOverridesEnabled: "true",
      ClientOverrideMaxFPS: "240",
      ClientOverrideVolume: "0.200",
      ClientOverrideFullscreen: "true",
    };
    const B = makeAccount({ UserID: 2, Username: "bob", Fields: { ...fields } });
    setStore({ accounts: [B], selectedIds: new Set([2]), selectedAccounts: [B], settings: defaultSettings() });
    render(<DetailSidebar />);

    expect(screen.queryByTestId("pro-locked-row-account_overrides")).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Use exceptions for this account/ })).toBeChecked();
    expect(screen.getByLabelText("FPS")).toHaveValue("240");
    const section = screen.getByText("Launch Exceptions").closest("section") ?? document.body;
    expect(within(section as HTMLElement).queryByTestId("pro-badge")).toBeNull();
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });

  it("keeps the launch exceptions editor at any panel width", async () => {
    window.localStorage.clear();
    setStore({ accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings() });
    render(<DetailSidebar />);
    const handle = screen.getByRole("separator", { name: "Resize the account panel" });
    for (const key of ["Home", "End"]) {
      fireEvent.keyDown(handle, { key });
      expect(screen.queryByTestId("pro-locked-row-account_overrides")).toBeNull();
      expect(screen.getByRole("checkbox", { name: /Use exceptions for this account/ })).toBeInTheDocument();
    }
  });

  /**
   * O launch que não pôde gravar os gráficos (arquivo do Roblox ainda não
   * existe) ou abriu pelo `roblox-player:` avisa a conta no painel, nas duas
   * edições, sem a pessoa precisar abrir o Console.
   */
  it("shows a notice on the account when the last launch could not apply its settings", () => {
    const log = (step: string, level: "info" | "warn", key?: string) => ({
      id: Math.random(), userId: 1, step, level, message: key ?? step, ts: 1, ...(key ? { key, params: {} } : {}),
    });
    setStore({
      accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings(),
      launchLogs: [
        log("start", "info"),
        log("settings", "warn", SETTINGS_NOTICE_KEYS[0]),
        log("settings", "warn", SETTINGS_NOTICE_KEYS[1]),
      ],
    });
    render(<DetailSidebar />);
    const notice = screen.getByTestId("launch-settings-notice");
    expect(notice).toHaveTextContent("GlobalBasicSettings_13.xml not found");
    expect(notice).toHaveTextContent("Roblox opened through its own handler");
  });

  it("shows no settings notice for a clean launch", () => {
    setStore({ accounts: [A], selectedIds: new Set([1]), selectedAccounts: [A], settings: defaultSettings(), launchLogs: [] });
    render(<DetailSidebar />);
    expect(screen.queryByTestId("launch-settings-notice")).toBeNull();
  });
});
