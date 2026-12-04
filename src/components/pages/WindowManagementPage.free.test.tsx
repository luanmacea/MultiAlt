import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
// Build grátis: a página é grátis, inclusive "Best size for each monitor"
// (grátis desde 03/12/2026).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { WindowManagementPage } from "./WindowManagementPage";
import { clearMonitorsCache } from "../window-management/WindowGridSection";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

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
            { code: "grid_too_small", severity: "warn", windows: [], monitors: [], count: 0, size: null, fixes: [{ kind: "enableBestSize" }] },
          ],
          report: "**MultiAlt window checkup**",
        }
      : null
  );
});
afterEach(cleanup);

describe("Window management in the free build", () => {
  it("is a free page where Best size for each monitor is a working switch without PRO marks", async () => {
    setStore({ settings: { General: { OverrideClientWindowSize: "true", BottingEnabled: "true", BottingUseSharedClientProfile: "false" } } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Window management" })).toBeInTheDocument();
    expect(screen.queryByTestId("pro-locked-setting-best_window_size")).toBeNull();
    const toggle = screen.getByRole("switch", { name: /Best size for each monitor/ });
    expect(toggle).not.toHaveAttribute("aria-disabled", "true");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("button", { name: "Unlock with PRO" })).toBeNull();
    await userEvent.click(toggle);
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridAutoFit", "true");
    expect(openUpgradeDialog).not.toHaveBeenCalled();
    // Perfis separados de main/alt vieram do projeto original: grátis.
    expect(screen.getByRole("radiogroup", { name: "Window size for" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run checkup" })).toBeInTheDocument();
  });

  it("applies a saved Best size: width and height follow it, as in the PRO build", () => {
    setStore({ settings: { General: { OverrideClientWindowSize: "true", GridAutoFit: "true" } } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("switch", { name: /Best size for each monitor/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("Window Width")).toBeDisabled();
    expect(screen.getAllByText("Set automatically by Best size for each monitor").length).toBeGreaterThanOrEqual(2);
  });

  it("runs the checkup, and its Best size fix saves the setting with no PRO badge or upgrade", async () => {
    setStore({ settings: {} });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
    const list = await screen.findByRole("list", { name: "Checkup findings" });
    const fix = within(list).getByRole("button", { name: /Turn on Best size/ });
    expect(fix).not.toHaveTextContent("PRO");
    await userEvent.click(fix);
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridAutoFit", "true");
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });
});
