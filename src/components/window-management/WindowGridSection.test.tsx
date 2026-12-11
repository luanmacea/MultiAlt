import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { WindowGridSection, clearMonitorsCache } from "./WindowGridSection";
import { ArrangeNowBar } from "./ArrangeNowBar";
import { monitorLabelNumber } from "./windowTypes";
import { ConsolePage } from "../pages/ConsolePage";
import { WindowManagementPage } from "../pages/WindowManagementPage";
import { makePlatformCapabilities, setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import type { StoreValue } from "../../store";

/** A store que o `useStore()` dublê entrega agora. */
const getStore = () => storeRef.current;

const MONITORS = [
  { index: 0, width: 2560, height: 1440, primary: true },
  { index: 1, width: 1920, height: 1080, primary: false },
];

/**
 * `updateSetting` como o da store de verdade: grava no `settings` da store e
 * manda o `update_setting` ao backend. É o que faz o valor salvo ser o que a
 * tela mostra ao voltar.
 */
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

function monitor(name: RegExp) {
  return screen.getByRole("button", { name });
}

beforeEach(() => {
  resetTauriMocks();
  clearMonitorsCache();
  setInvokeHandler((cmd) => (cmd === "list_display_monitors" ? MONITORS : cmd === "arrange_windows_grid" ? { arranged: 3, total: 3 } : null));
});

afterEach(cleanup);

describe("WindowGridSection", () => {
  // Desde 07/12/2026 (dono) o Console não mostra mais o Arrange in grid: ele fica só na página Windows.
  it("lives on the Window management page; the Console no longer shows Arrange in grid", async () => {
    liveStore();
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(await screen.findByTestId("window-grid-card")).toBeInTheDocument();
    // O "Arrange in grid" em destaque fica no topo da página (14/11/2026).
    expect(screen.getByTestId("arrange-now-bar")).toBeInTheDocument();
    cleanup();
    render(<ConsolePage active onLeave={vi.fn()} />);
    expect(screen.queryByTestId("window-grid-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("arrange-now-bar")).not.toBeInTheDocument();
  });

  it("is not shown outside Windows", () => {
    liveStore();
    getStore().platformCapabilities = makePlatformCapabilities({ os: "macos" });
    render(<WindowManagementPage active onLeave={vi.fn()} />);
    expect(screen.queryByTestId("window-grid-card")).not.toBeInTheDocument();
    cleanup();
    render(<ConsolePage active onLeave={vi.fn()} />);
    expect(screen.queryByTestId("arrange-now-bar")).not.toBeInTheDocument();
  });

  it("ticks every monitor when nothing was saved", async () => {
    liveStore();
    render(<WindowGridSection />);
    expect(await screen.findByRole("button", { name: /Monitor 0/ })).toHaveAttribute("aria-pressed", "true");
    expect(monitor(/Monitor 1/)).toHaveAttribute("aria-pressed", "true");
  });

  /**
   * Bug conhecido: a seleção nascia de `store.settings`, que não era atualizado
   * depois do `update_setting`. Ao voltar à tela, o monitor desmarcado aparecia
   * marcado de novo. O valor salvo tem que ser o que se vê.
   */
  it("shows the saved monitor selection when the card is opened again", async () => {
    liveStore();
    const { rerender } = render(<WindowGridSection />);
    await userEvent.click(await screen.findByRole("button", { name: /Monitor 1/ }));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridMonitors", "0");
    expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "GridMonitors", value: "0" });
    // A store de verdade redesenha quem a lê; o dublê precisa do rerender.
    rerender(<WindowGridSection />);
    expect(monitor(/Monitor 1/)).toHaveAttribute("aria-pressed", "false");

    cleanup();
    render(<WindowGridSection />);
    expect(await screen.findByRole("button", { name: /Monitor 1/ })).toHaveAttribute("aria-pressed", "false");
    expect(monitor(/Monitor 0/)).toHaveAttribute("aria-pressed", "true");
  });

  it("follows a selection saved somewhere else while it is open", async () => {
    liveStore({ General: { GridMonitors: "0,1" } });
    const { rerender } = render(<WindowGridSection />);
    expect(await screen.findByRole("button", { name: /Monitor 1/ })).toHaveAttribute("aria-pressed", "true");
    setStore({ ...getStore(), settings: { General: { GridMonitors: "1" } } });
    rerender(<WindowGridSection />);
    expect(monitor(/Monitor 0/)).toHaveAttribute("aria-pressed", "false");
  });

  it("saves the gap on Enter and keeps it when opened again", async () => {
    liveStore({ General: { GridGap: "20" } });
    render(<WindowGridSection />);
    const gap = screen.getByRole("spinbutton", { name: "Space between windows" });
    await userEvent.clear(gap);
    await userEvent.type(gap, "8{Enter}");
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridGap", "8");
    cleanup();
    render(<WindowGridSection />);
    expect(screen.getByRole("spinbutton", { name: "Space between windows" })).toHaveValue(8);
  });

  it("puts an invalid gap back to the saved one", async () => {
    liveStore({ General: { GridGap: "20" } });
    render(<WindowGridSection />);
    const gap = screen.getByRole("spinbutton", { name: "Space between windows" });
    await userEvent.clear(gap);
    await userEvent.tab();
    expect(gap).toHaveValue(20);
    expect(getStore().updateSetting).not.toHaveBeenCalled();
  });

  it("arranges the open windows on the ticked monitors (the highlighted bar)", async () => {
    liveStore({ General: { GridMonitors: "1", GridGap: "12" } });
    render(<ArrangeNowBar />);
    await screen.findByText(/side by side on 1 monitor/);
    await userEvent.click(screen.getByRole("button", { name: /Arrange in grid$/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("arrange_windows_grid", { monitorIndices: [1], gap: 12 })
    );
    expect(getStore().addToast).toHaveBeenCalledWith("3 window(s) arranged in grid");
  });

  /** Lote RAM+, onda 2: as duas nascem desligadas e gravam no INI. */
  it("covers the taskbar and keeps windows in their cells only when turned on", async () => {
    liveStore();
    render(<WindowGridSection />);
    const cover = screen.getByRole("switch", { name: /Cover the taskbar/ });
    const keep = screen.getByRole("switch", { name: /Keep windows in their cells/ });
    expect(cover).toHaveAttribute("aria-checked", "false");
    expect(keep).toHaveAttribute("aria-checked", "false");
    await userEvent.click(cover);
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridCoverTaskbar", "true");
    await userEvent.click(keep);
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridKeepInSlots", "true");
  });

  /** Vem ligada: quem nunca salvou a opção vê o interruptor ligado. */
  it("turns the grid on launch on by default and off from the card", async () => {
    liveStore();
    const { rerender } = render(<WindowGridSection />);
    const toggle = screen.getByRole("switch", { name: /Arrange in grid on launch/ });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await userEvent.click(toggle);
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "AutoArrangeGrid", "false");
    rerender(<WindowGridSection />);
    expect(screen.getByRole("switch", { name: /Arrange in grid on launch/ })).toHaveAttribute("aria-checked", "false");
  });

  /**
   * PC do dono (13/11/2026): o principal (o "1" do Windows) fica à direita e
   * aparecia como "Monitor 2 (main)". O nome segue o Windows; o que se grava
   * continua sendo a posição (`index`), para a seleção salva não mudar de
   * monitor.
   */
  it("names the monitors with the Windows display number but saves their position", async () => {
    liveStore({ General: { GridMonitors: "2,3" } });
    setInvokeHandler((cmd) =>
      cmd === "list_display_monitors"
        ? [
            { index: 1, display: 2, width: 2560, height: 1392, primary: false },
            { index: 2, display: 1, width: 2560, height: 1392, primary: true },
          ]
        : null
    );
    render(<WindowGridSection />);
    const main = await screen.findByRole("button", { name: /Monitor 1 \(main\)/ });
    // "2,3" com dois monitores: o 2 (o principal) continua marcado, o 3 sumiu.
    expect(main).toHaveAttribute("aria-pressed", "true");
    expect(monitor(/Monitor 2/)).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(monitor(/Monitor 2/));
    expect(getStore().updateSetting).toHaveBeenCalledWith("General", "GridMonitors", "1,2");
  });

  it("falls back to the position when Windows gave no display number", () => {
    expect(monitorLabelNumber({ index: 3, display: null })).toBe(3);
    expect(monitorLabelNumber({ index: 3, display: 0 })).toBe(3);
    expect(monitorLabelNumber({ index: 1, display: 2 })).toBe(2);
  });

  it("comes back with the monitors already there", async () => {
    liveStore();
    render(<WindowGridSection />);
    await screen.findByRole("button", { name: /Monitor 1/ });
    cleanup();
    setInvokeHandler((cmd) => (cmd === "list_display_monitors" ? new Promise(() => {}) : null));
    render(<WindowGridSection />);
    expect(monitor(/Monitor 1/)).toBeInTheDocument();
    expect(screen.queryByText("No monitors detected")).not.toBeInTheDocument();
  });
});
