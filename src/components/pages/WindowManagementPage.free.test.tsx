import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
// Build grátis: a página é grátis; "Best size for each monitor" e o tamanho
// por perfil do Auto Rejoin continuam PRO.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { WindowManagementPage } from "./WindowManagementPage";
import { clearMonitorsCache } from "../window-management/WindowGridSection";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const getStore = () => storeRef.current;

beforeEach(() => {
  resetTauriMocks();
  clearMonitorsCache();
  vi.mocked(openUpgradeDialog).mockClear();
  setInvokeHandler((cmd) =>
    cmd === "run_window_checkup"
      ? {
          monitors: [],
          windows: [],
          plan: { monitors: [], count: 0, cell: { w: 0, h: 0 }, source: "robloxMinimum", slots: [], shrunk: false, grownToMinimum: false, fits: true },
          findings: [
            { code: "best_size_needs_pro", severity: "info", windows: [], monitors: [], count: 0, size: null, fixes: [{ kind: "enableBestSize" }] },
          ],
          report: "**MultiAlt window checkup**",
        }
      : null
  );
});
afterEach(cleanup);

describe("Window management in the free build", () => {
  it("is a free page with the PRO-only options locked in place", () => {
    // Quem usava tudo isso no PRO: as escolhas ficam gravadas e não valem aqui.
    setStore({
      settings: {
        General: {
          OverrideClientWindowSize: "true",
          GridAutoFit: "true",
          BottingEnabled: "true",
          BottingUseSharedClientProfile: "false",
        },
      },
    });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Window management" })).toBeInTheDocument();
    // "Best size for each monitor" no lugar, travado (regra B, 14/11/2026).
    const bestSize = screen.getByTestId("pro-locked-setting-best_window_size");
    expect(within(bestSize).getByTestId("pro-badge")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Best size for each monitor/ })).toHaveAttribute("aria-disabled", "true");
    // Perfis separados de main/alt vieram do projeto original: grátis.
    expect(screen.getByRole("radiogroup", { name: "Window size for" })).toBeInTheDocument();
    // Um GridAutoFit=true gravado não desabilita nada na grátis.
    expect(screen.getByLabelText("Window Width")).toBeEnabled();
    expect(screen.queryByText("Set automatically by Best size for each monitor")).toBeNull();
    for (const label of [
      /Choose the window size/,
      /Open Roblox minimized/,
      /Arrange in grid on launch/,
      /Allow smaller windows in the grid/,
      /Remove window borders in the grid/,
      /Keep window positions/,
    ]) {
      expect(screen.getByRole("switch", { name: label })).not.toHaveAttribute("aria-disabled", "true");
    }
    expect(screen.getByRole("button", { name: "Run checkup" })).toBeInTheDocument();
  });

  it("opens the upgrade dialog from the locked row and never saves a PRO setting", async () => {
    setStore({ settings: {} });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const row = screen.getByTestId("pro-locked-setting-best_window_size");
    await userEvent.click(within(row).getByRole("button", { name: "Unlock with PRO" }));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("best_window_size");
    expect(getStore().updateSetting).not.toHaveBeenCalled();
  });

  it("runs the checkup, and its Best size fix leads to the upgrade instead of saving", async () => {
    setStore({ settings: {} });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
    const list = await screen.findByRole("list", { name: "Checkup findings" });
    const fix = within(list).getByRole("button", { name: /Turn on Best size/ });
    expect(fix).toHaveTextContent("PRO");
    await userEvent.click(fix);
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("best_window_size");
    expect(getStore().updateSetting).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("update_setting", expect.anything());
  });
});
