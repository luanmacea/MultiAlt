import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { ArrangeNowBar } from "./ArrangeNowBar";
import { clearMonitorsCache } from "./WindowGridSection";
import { setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const MONITORS = [{ index: 1, display: 1, width: 1920, height: 1040, primary: true }];
let undoReady = false;

beforeEach(() => {
  resetTauriMocks();
  clearMonitorsCache();
  undoReady = false;
  setStore({ settings: { General: { GridMonitors: "1", GridGap: "8" } } });
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "list_display_monitors":
        return MONITORS;
      case "arrange_windows_grid":
        undoReady = true;
        return { arranged: 2, total: 2 };
      case "window_arrange_undo_available":
        return undoReady;
      case "undo_window_arrange":
        undoReady = false;
        return { restored: 2, skipped: 1 };
      case "bring_all_windows_to_front":
        return { raised: 3, restored: 1 };
      case "minimize_all_except":
        return { minimized: 3, kept: 0 };
      default:
        return null;
    }
  });
});

afterEach(cleanup);

describe("Window tools toolbar (RAM+ wave 2)", () => {
  it("is one toolbar: Arrange in grid first in weight, then Undo, Bring all to front and Minimize all", async () => {
    render(<ArrangeNowBar withWindowTools />);
    const bar = screen.getByRole("toolbar", { name: "Window tools" });
    expect(bar).toContainElement(screen.getByRole("button", { name: /Arrange in grid$/ }));
    expect(screen.getByRole("button", { name: /Undo arrange/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Bring all to front/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Minimize all/ })).toBeInTheDocument();
    // Nada se mexe só por abrir.
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("window_arrange_undo_available"));
    for (const cmd of ["arrange_windows_grid", "undo_window_arrange", "bring_all_windows_to_front", "minimize_all_except"]) {
      expect(invokeMock).not.toHaveBeenCalledWith(cmd, expect.anything());
    }
  });

  it("enables Undo only after an arrange, and undoing turns it off again", async () => {
    render(<ArrangeNowBar withWindowTools />);
    const undo = screen.getByRole("button", { name: /Undo arrange/ });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("window_arrange_undo_available"));
    expect(undo).toBeDisabled();
    await screen.findByText(/side by side on 1 monitor/);
    await userEvent.click(screen.getByRole("button", { name: /Arrange in grid$/ }));
    await waitFor(() => expect(undo).toBeEnabled());
    await userEvent.click(undo);
    expect(invokeMock).toHaveBeenCalledWith("undo_window_arrange");
    expect(storeRef.current.addToast).toHaveBeenCalledWith("2 window(s) put back (1 closed since)");
    await waitFor(() => expect(undo).toBeDisabled());
  });

  it("brings every window to front and minimizes every window MultiAlt opened, keeping none", async () => {
    render(<ArrangeNowBar withWindowTools />);
    await userEvent.click(screen.getByRole("button", { name: /Bring all to front/ }));
    expect(invokeMock).toHaveBeenCalledWith("bring_all_windows_to_front");
    expect(storeRef.current.addToast).toHaveBeenCalledWith("3 window(s) brought to front");
    await userEvent.click(screen.getByRole("button", { name: /Minimize all/ }));
    expect(invokeMock).toHaveBeenCalledWith("minimize_all_except", { keepUserIds: [] });
    expect(storeRef.current.addToast).toHaveBeenCalledWith("3 window(s) minimized");
  });

  it("says so when there is nothing to bring or minimize", async () => {
    setInvokeHandler((cmd) =>
      cmd === "bring_all_windows_to_front"
        ? { raised: 0, restored: 0 }
        : cmd === "minimize_all_except"
          ? { minimized: 0, kept: 0 }
          : cmd === "list_display_monitors"
            ? MONITORS
            : false
    );
    render(<ArrangeNowBar withWindowTools />);
    await userEvent.click(screen.getByRole("button", { name: /Bring all to front/ }));
    expect(storeRef.current.addToast).toHaveBeenCalledWith("No Roblox window is open");
    await userEvent.click(screen.getByRole("button", { name: /Minimize all/ }));
    expect(storeRef.current.addToast).toHaveBeenCalledWith("No Roblox window to minimize");
  });

  it("the Console keeps the plain bar, without the window tools", () => {
    render(<ArrangeNowBar withSettingsLink />);
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Undo arrange/ })).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("window_arrange_undo_available");
  });
});
