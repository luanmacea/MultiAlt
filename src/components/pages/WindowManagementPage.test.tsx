import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: true }));

import { WindowManagementPage } from "./WindowManagementPage";
import { clearMonitorsCache } from "../window-management/WindowGridSection";
import { makePlatformCapabilities, setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { taskPacing } from "../ui/useTaskPacing";
import type { StoreValue } from "../../store";
import type { WindowCheckupResult } from "../window-management/windowTypes";

const getStore = () => storeRef.current;

function liveStore(settings: Record<string, Record<string, string>> = {}): StoreValue {
  const store = setStore({ settings, launchLogs: [] });
  store.updateSetting = vi.fn(async (section: string, key: string, value: string) => {
    const current = getStore();
    setStore({
      ...current,
      settings: { ...(current.settings ?? {}), [section]: { ...(current.settings?.[section] ?? {}), [key]: value } },
    });
    await invokeMock("update_setting", { section, key, value });
  });
  return store;
}

const MONITORS = [
  { index: 1, display: 2, x: -1920, y: 0, width: 1920, height: 1032, primary: false },
  { index: 2, display: 1, x: 0, y: 0, width: 2560, height: 1392, primary: true },
];

const CHECKUP_MONITORS = [
  { index: 1, display: 2, primary: false, bounds: { x: -1920, y: 0, w: 1920, h: 1080 }, work: { x: -1920, y: 0, w: 1920, h: 1032 }, scalePercent: 125 },
  { index: 2, display: 1, primary: true, bounds: { x: 0, y: 0, w: 2560, h: 1440 }, work: { x: 0, y: 0, w: 2560, h: 1392 }, scalePercent: 100 },
];

const PLAN = {
  monitors: [2],
  count: 2,
  cell: { w: 816, h: 638 },
  source: "openWindows",
  slots: [
    { monitor: 2, rect: { x: 34, y: 38, w: 816, h: 638 } },
    { monitor: 2, rect: { x: 870, y: 38, w: 816, h: 638 } },
  ],
  shrunk: false,
  grownToMinimum: false,
  fits: true,
};

const REPORT = "**MultiAlt window checkup**\n- Window 1: 816x638 at 120,90";

const CHECKUP: WindowCheckupResult = {
  monitors: CHECKUP_MONITORS,
  windows: [
    { number: 1, rect: { x: 120, y: 90, w: 816, h: 638 }, state: "normal", ownSize: false, openedByApp: true, monitor: 2, label: "MainFarmer" },
    { number: 2, rect: { x: 400, y: 260, w: 816, h: 638 }, state: "normal", ownSize: false, openedByApp: true, monitor: 2, label: "AltNumberTwo" },
    { number: 3, rect: { x: -1800, y: 40, w: 816, h: 638 }, state: "normal", ownSize: false, openedByApp: true, monitor: 1, label: null },
  ],
  plan: PLAN as WindowCheckupResult["plan"],
  findings: [
    { code: "overlap", severity: "problem", windows: [1, 2], monitors: [], count: 1, size: null, fixes: [{ kind: "arrangeNow" }] },
    {
      code: "on_unselected_monitor",
      severity: "warning",
      windows: [3],
      monitors: [2],
      count: 1,
      size: null,
      fixes: [{ kind: "selectMonitors", monitors: [1, 2] }, { kind: "arrangeNow" }],
    },
    { code: "auto_arrange_off", severity: "info", windows: [], monitors: [], count: 0, size: null, fixes: [{ kind: "enableAutoArrange" }] },
  ],
  report: REPORT,
};

const writeText = vi.fn(async () => {});

beforeEach(() => {
  resetTauriMocks();
  clearMonitorsCache();
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "list_display_monitors":
        return MONITORS;
      case "plan_window_grid":
        return { monitors: CHECKUP_MONITORS, plan: PLAN, openWindows: 2 };
      case "run_window_checkup":
        return CHECKUP;
      case "arrange_windows_grid":
        return { arranged: 3, total: 3 };
      default:
        return null;
    }
  });
});

afterEach(cleanup);

describe("Window management page", () => {
  it("has the checkup first, then size, grid, monitors and remembered positions, in plain words", async () => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Window management" })).toBeInTheDocument();
    const checkup = screen.getByTestId("window-checkup");
    const size = screen.getByTestId("wm-size-section");
    const grid = screen.getByTestId("window-grid-card");
    const monitors = screen.getByTestId("wm-monitors-section");
    expect(checkup.compareDocumentPosition(size) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(size.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(grid.compareDocumentPosition(monitors) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Size of each Roblox window")).toBeInTheDocument();
    expect(screen.getByText("Arrange windows in a grid")).toBeInTheDocument();
    expect(screen.getByText("Which monitors")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Keep window positions/ })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Best size for each monitor/ })).toBeInTheDocument();
    // Nada é pedido ao backend que mexa em janela só por abrir a página.
    await screen.findByTestId("grid-preview");
    expect(invokeMock).not.toHaveBeenCalledWith("arrange_windows_grid", expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith("run_window_checkup", expect.anything());
  });

  it("keeps the same setting keys the old Optimization section wrote", async () => {
    liveStore({ General: { OverrideClientWindowSize: "true", ClientWindowWidth: "1024", ClientWindowHeight: "600" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Window Width" })).toHaveValue("1024");
    await userEvent.click(screen.getByRole("switch", { name: /Choose the window size/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "OverrideClientWindowSize", "false");
    await userEvent.click(screen.getByRole("switch", { name: /Open Roblox minimized/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "StartRobloxMinimized", "true");
    await userEvent.click(screen.getByRole("switch", { name: /Allow smaller windows in the grid/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridAllowSmallWindows", "true");
    await userEvent.click(screen.getByRole("switch", { name: /Remove window borders in the grid/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridBorderless", "true");
    await userEvent.click(screen.getByRole("switch", { name: /Keep window positions/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("Watcher", "SaveWindowPositions", "true");
  });

  it("edits the Auto Rejoin main and alt sizes with their own keys", async () => {
    liveStore({ General: { BottingEnabled: "true", BottingUseSharedClientProfile: "false" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const group = screen.getByRole("radiogroup", { name: "Window size for" });
    await userEvent.click(within(group).getByRole("radio", { name: "Auto Rejoin Alt" }));
    await userEvent.click(screen.getByRole("switch", { name: /Choose the window size/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "BottingBotOverrideClientWindowSize", "true");
  });

  it("starts the grid at the top-left corner by default and can center it", async () => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const group = screen.getByRole("radiogroup", { name: "Where the grid starts" });
    expect(within(group).getByRole("radio", { name: "Top-left corner" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(group).getByRole("radio", { name: "Centered on the monitor" }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridAlign", "center");
    expect(screen.getByText(/Also the margin at the edges of the screen/)).toBeInTheDocument();
  });

  it("shows the saved centered grid as chosen", () => {
    liveStore({ General: { GridAlign: "center" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const group = screen.getByRole("radiogroup", { name: "Where the grid starts" });
    expect(within(group).getByRole("radio", { name: "Centered on the monitor" })).toHaveAttribute("aria-checked", "true");
  });

  it("says when remembering positions needs the Watcher", () => {
    liveStore({ Watcher: { Enabled: "false" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("switch", { name: /Keep window positions/ })).toHaveTextContent(/Needs the Roblox Watcher/);
  });

  it("draws the planned grid, read only, and asks for more windows when stepped", async () => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const preview = await screen.findByTestId("grid-preview");
    expect(within(preview).getByRole("img")).toHaveAccessibleName("2 windows of 816 × 638. Room for 2 in total.");
    await userEvent.click(screen.getByRole("button", { name: "One window more" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("plan_window_grid", { windows: 3 }));
  });

  it("ticks the checkup steps, marks the ones with findings, then shows the results", async () => {
    const original = { ...taskPacing };
    taskPacing.stepMs = 30;
    try {
      liveStore({ General: { GridMonitors: "2" } });
      render(<WindowManagementPage active onLeave={vi.fn()} />);
      await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
      const progress = await screen.findByTestId("window-checkup-progress");
      // Com o PC carregado o 1º passo (30 ms) pode terminar antes desta leitura e
      // ganhar o selo de estado ("Warning") no fim do texto: compara o começo.
      const steps = [
        "Reading your monitors",
        "Checking Windows scaling",
        "Looking at the open Roblox windows",
        "Reading your window settings",
        "Planning the grid",
        "Writing the report",
      ];
      const items = within(progress).getAllByRole("listitem").map((li) => li.textContent ?? "");
      expect(items).toHaveLength(steps.length);
      items.forEach((text, i) => expect(text.startsWith(steps[i])).toBe(true));
      // The findings only show when the list has finished.
      expect(screen.queryByTestId("window-checkup-result")).toBeNull();
      await screen.findByTestId("window-checkup-result");
      expect(screen.queryByTestId("window-checkup-progress")).toBeNull();
    } finally {
      Object.assign(taskPacing, original);
    }
  });

  it("marks the checkup step that has a problem (windows on top of each other)", async () => {
    const original = { ...taskPacing };
    taskPacing.stepMs = 30;
    try {
      liveStore({ General: { GridMonitors: "2" } });
      render(<WindowManagementPage active onLeave={vi.fn()} />);
      await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
      const progress = await screen.findByTestId("window-checkup-progress");
      const item = (name: string) => within(progress).getByText(name).closest("li");
      await waitFor(() => expect(item("Looking at the open Roblox windows")).toHaveAttribute("data-state", "problem"), { timeout: 3000 });
      expect(item("Reading your monitors")).toHaveAttribute("data-state", "warn");
      expect(item("Checking Windows scaling")).toHaveAttribute("data-state", "done");
    } finally {
      Object.assign(taskPacing, original);
    }
  });

  it("runs the checkup and explains each finding with the windows it found", async () => {
    liveStore({ General: { GridMonitors: "2" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
    const list = await screen.findByRole("list", { name: "Checkup findings" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Windows on top of each other");
    expect(items[0]).toHaveTextContent("Windows 1, 2 cover each other.");
    // O nome da conta aparece só aqui, na tela do app.
    expect(items[0]).toHaveTextContent("Window 1: MainFarmer · Window 2: AltNumberTwo");
    expect(items[1]).toHaveTextContent("On monitor 2, which is not ticked for the grid: Window 3.");
    expect(screen.getByText("Checked 2 monitor(s) and 3 Roblox window(s).")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run again" })).toBeInTheDocument();
  });

  it("applies a fix only when clicked: monitors, arrange and arrange on launch", async () => {
    liveStore({ General: { GridMonitors: "2", GridGap: "12" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
    const list = await screen.findByRole("list", { name: "Checkup findings" });
    expect(invokeMock).not.toHaveBeenCalledWith("arrange_windows_grid", expect.anything());

    await userEvent.click(within(list).getByRole("button", { name: "Use monitors 1, 2" }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridMonitors", "1,2");
    expect(within(list).getByRole("button", { name: "Done" })).toBeDisabled();

    await userEvent.click(within(list).getAllByRole("button", { name: "Arrange now" })[0]);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("arrange_windows_grid", { monitorIndices: [1, 2], gap: 12 })
    );

    await userEvent.click(within(list).getByRole("button", { name: "Turn on arrange on launch" }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "AutoArrangeGrid", "true");
  });

  it("copies the report for a Discord ticket", async () => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy report for Discord" }));
    expect(writeText).toHaveBeenCalledWith(REPORT);
    expect(getStore().addToast).toHaveBeenCalledWith(
      "Report copied. Paste it in your ticket on the MultiAlt Discord.",
      "success"
    );
  });

  it("shows why the checkup could not run", async () => {
    liveStore();
    setInvokeHandler((cmd) => {
      if (cmd === "run_window_checkup") throw "Window management is only available on Windows.";
      return null;
    });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Run checkup" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The checkup could not run");
  });
});

/** Vieram de Settings › Optimization com a seção (settingsTabs.test.tsx). */
describe("Window management › size and grid options", () => {
  it("offers the best size for each monitor, off by default, and saves it", async () => {
    liveStore({ General: { OverrideClientWindowSize: "true" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const toggle = screen.getByRole("switch", { name: /Best size for each monitor/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByLabelText("Window Width")).toBeEnabled();
    await userEvent.click(toggle);
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridAutoFit", "true");
  });

  /**
   * Item 7 da referência (dono, 06/12/2026): o melhor tamanho enche a tela inteira
   * por padrão; "manter deitadas" é a opção, e só aparece com ele ligado.
   */
  it("keep_landscape_toggle_shows_only_with_best_size", () => {
    liveStore({ General: { OverrideClientWindowSize: "true" } });
    const { unmount } = render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.queryByRole("switch", { name: /Keep windows landscape/ })).not.toBeInTheDocument();
    unmount();
    liveStore({ General: { GridAutoFit: "true" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    const keep = screen.getByRole("switch", { name: /Keep windows landscape \(may leave margins\)/ });
    // Sem nada gravado: desligada (as janelas enchem a tela).
    expect(keep).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Off: windows fill the whole screen, even if that makes them taller or wider than usual.")).toBeInTheDocument();
  });

  it("keep_landscape_toggle_writes_the_key", async () => {
    liveStore({ General: { GridAutoFit: "true" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    await userEvent.click(screen.getByRole("switch", { name: /Keep windows landscape/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridKeepLandscape", "true");
  });

  /** Ligado, largura, altura e "menor que o mínimo" ficam desabilitados, não escondidos. */
  it("disables, without hiding, the width, height and smaller windows while best size is on", () => {
    liveStore({ General: { OverrideClientWindowSize: "true", GridAutoFit: "true" } });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByLabelText("Window Width")).toBeDisabled();
    expect(screen.getByLabelText("Window Height")).toBeDisabled();
    expect(screen.getByRole("switch", { name: /Allow smaller windows in the grid/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getAllByText("Set automatically by Best size for each monitor").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("switch", { name: /Choose the window size/ })).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("switch", { name: /Remove window borders in the grid/ })).not.toHaveAttribute("aria-disabled", "true");
  });

  it.each([
    ["Window Width", false],
    ["Window Height", false],
  ])("disables %s while Choose the window size is off, and says why", (label) => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByLabelText(label)).toBeDisabled();
    expect(screen.getAllByText("Turn on Choose the window size first").length).toBe(2);
  });

  it("turns arrange on launch on by default, and the grid options say they apply to the button too", async () => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("switch", { name: /Arrange in grid on launch/ })).toHaveAttribute("aria-checked", "true");
    for (const label of [/Allow smaller windows in the grid/, /Remove window borders in the grid/]) {
      const toggle = screen.getByRole("switch", { name: label });
      expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(toggle).toHaveTextContent(/Arrange in grid button/);
    }
  });

  it("outside Windows keeps only the window size", () => {
    liveStore();
    getStore().platformCapabilities = makePlatformCapabilities({ os: "macos" });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.getByRole("switch", { name: /Choose the window size/ })).toBeInTheDocument();
    for (const label of [/Best size for each monitor/, /Arrange in grid on launch/, /Allow smaller windows/, /Keep window positions/]) {
      expect(screen.queryByRole("switch", { name: label })).not.toBeInTheDocument();
    }
    expect(screen.queryByTestId("window-checkup")).not.toBeInTheDocument();
    expect(screen.getByText("Arranging windows in a grid works on Windows only.")).toBeInTheDocument();
  });
});
