import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("@tauri-apps/api/window", async () => (await import("../../../test-utils/tauriMocks")).tauriWindowMock());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "2.3.0" }));

import { SessionStrip } from "./SessionStrip";
import { TitleBar } from "../TitleBar";
import { makeAccount, makePlatformCapabilities, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../../test-utils/tauriMocks";
import type { StoreValue } from "../../../store";
import { resetUsageFeed } from "./usageFeed";
import { HOVER_CLOSE_DELAY_MS } from "../../ui/hoverClose";

function renderStrip(overrides: Partial<StoreValue> = {}) {
  const store = setStore({
    launchedByProgram: new Set([1, 2, 3]),
    platformCapabilities: makePlatformCapabilities(),
    settings: { Afk: { IntervalMinutes: "2", Key: "Space", Mode: "key" }, General: { GridMonitors: "2", GridGap: "6" } },
    ...overrides,
  });
  render(<SessionStrip />);
  return store;
}

beforeEach(() => {
  resetTauriMocks();
  resetUsageFeed();
  setInvokeMap({
    get_system_usage: { cpuPercent: 34, ramUsedMb: 8192, ramTotalMb: 16384 },
    list_display_monitors: [{ index: 1 }, { index: 2 }],
    arrange_windows_grid: { arranged: 3, total: 3 },
  });
});
afterEach(cleanup);

describe("SessionStrip", () => {
  it("says how many accounts are in game and the PC usage, as text", async () => {
    renderStrip();
    expect(await screen.findByText("3 in game · CPU 34.0% · RAM 8.0/16 GB")).toBeInTheDocument();
  });

  it("opens the Session when the summary is clicked", async () => {
    const store = renderStrip();
    await userEvent.click(screen.getByTestId("titlebar-summary"));
    expect(store.setActivePage).toHaveBeenCalledWith("session");
  });

  it("turns Anti-AFK on with the saved settings and off again", async () => {
    const store = renderStrip();
    const button = screen.getByRole("switch", { name: "Anti-AFK" });
    expect(button).toHaveAttribute("aria-checked", "false");
    await userEvent.click(button);
    expect(store.startAfkMode).toHaveBeenCalledWith({
      userIds: [1, 2, 3],
      intervalSeconds: 120,
      key: "Space",
      mode: "key",
      clickX: 50,
      clickY: 50,
    });
    cleanup();
    const on = renderStrip({ afkStatus: { active: true } as StoreValue["afkStatus"] });
    await userEvent.click(screen.getByRole("switch", { name: "Anti-AFK" }));
    expect(on.stopAfkMode).toHaveBeenCalled();
  });

  it("tells you when no account is open", async () => {
    const store = renderStrip({ launchedByProgram: new Set() });
    await userEvent.click(screen.getByRole("switch", { name: "Anti-AFK" }));
    expect(store.addToast).toHaveBeenCalledWith("No account is open to keep in game.", "info");
    expect(store.startAfkMode).not.toHaveBeenCalled();
  });

  it("opens the AFK page when the saved mode needs it", async () => {
    const store = renderStrip({ settings: { Afk: { Mode: "recording", Key: "Space" } } });
    await userEvent.click(screen.getByRole("switch", { name: "Anti-AFK" }));
    expect(store.setActivePage).toHaveBeenCalledWith("afk");
  });

  it("arranges the windows in the saved grid", async () => {
    renderStrip();
    await userEvent.click(screen.getByRole("button", { name: "Arrange windows" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("arrange_windows_grid", { monitorIndices: [2], gap: 6 }),
    );
  });

  it("has no buttons outside Windows", () => {
    renderStrip({ platformCapabilities: makePlatformCapabilities({ os: "macos" }) });
    expect(screen.queryByRole("switch", { name: "Anti-AFK" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Arrange windows" })).toBeNull();
  });

  it("is never a window drag region and shrinks on narrow windows", () => {
    renderStrip();
    const strip = screen.getByTestId("titlebar-session-strip");
    expect(strip.closest("[data-window-drag]")).toBeNull();
    expect(strip.querySelector("[data-window-drag]")).toBeNull();
    expect(strip.querySelector(".tb-strip-text")).toHaveClass("max-[75rem]:hidden");
    const label = Array.from(screen.getByRole("switch", { name: "Anti-AFK" }).querySelectorAll("span")).find(
      (s) => s.textContent === "Anti-AFK",
    );
    expect(label).toHaveClass("max-[60rem]:hidden");
  });

  it("sits in the title bar outside the drag areas, which keep their room", () => {
    setStore({ launchedByProgram: new Set(), platformCapabilities: makePlatformCapabilities() });
    render(<TitleBar sessionStrip />);
    const strip = screen.getByTestId("titlebar-session-strip");
    expect(strip.closest("[data-window-drag]")).toBeNull();
    const spacer = Array.from(document.querySelectorAll("[data-window-drag]")).find((el) => el.classList.contains("flex-1"));
    expect(spacer).toHaveClass("min-w-[24px]");
  });

  it("is centered: the bar has equal side columns around the strip", () => {
    setStore({ launchedByProgram: new Set(), platformCapabilities: makePlatformCapabilities() });
    render(<TitleBar sessionStrip />);
    // Os dois lados são 1fr (centrado quando cabe); o da marca nunca fica menor que o nome.
    expect(screen.getByRole("banner")).toHaveClass("grid-cols-[minmax(min-content,1fr)_minmax(0,auto)_minmax(min-content,1fr)]");
  });

  it("shows Anti-AFK as a visible switch whose state follows the AFK status", () => {
    renderStrip({ afkStatus: { active: true } as StoreValue["afkStatus"] });
    const sw = screen.getByRole("switch", { name: "Anti-AFK" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(sw.querySelector(".ui-switch")).toHaveAttribute("data-on", "true");
  });

  describe("Anti-AFK coverage", () => {
    const afkOn = (ids: number[]) =>
      ({ active: true, accounts: ids.map((userId) => ({ userId })) }) as unknown as StoreValue["afkStatus"];
    const accounts = [
      makeAccount({ UserID: 1, Username: "alpha" }),
      makeAccount({ UserID: 2, Username: "bravo", Alias: "Bravo Alt" }),
      makeAccount({ UserID: 3, Username: "charlie" }),
    ];

    it("shows 1/3 when on for only one of three accounts in game, and names the other two", async () => {
      renderStrip({ accounts, afkStatus: afkOn([1]) });
      const sw = screen.getByRole("switch", { name: "Anti-AFK" });
      expect(sw).toHaveAttribute("aria-checked", "true");
      expect(sw).toHaveAttribute("data-partial", "true");
      expect(screen.getByTestId("titlebar-anti-afk-label")).toHaveTextContent("Anti-AFK 1/3");
      const description = sw.getAttribute("aria-description") ?? "";
      expect(description).toContain("Not covered by Anti-AFK:");
      expect(description).toContain("Bravo Alt");
      expect(description).toContain("charlie");
      expect(description).not.toContain("alpha");
      await userEvent.hover(sw);
      const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
      const lines = Array.from(tip.querySelectorAll("span.block")).map((el) => el.textContent);
      expect(lines).toEqual(["Not covered by Anti-AFK: Bravo Alt, charlie", "Anti-AFK is on: click to stop"]);
    });

    it("keeps the count when the name shrinks away in a narrow window", () => {
      renderStrip({ accounts, afkStatus: afkOn([1, 2]) });
      const sw = screen.getByRole("switch", { name: "Anti-AFK" });
      expect(screen.getByTestId("titlebar-anti-afk-label")).toHaveClass("max-[60rem]:hidden");
      const count = Array.from(sw.querySelectorAll("span")).find((el) => el.textContent === "2/3");
      expect(count).toBeDefined();
      expect(count).toHaveClass("min-[60.0625rem]:hidden");
    });

    it("is just Anti-AFK when every account in game is covered", () => {
      renderStrip({ accounts, afkStatus: afkOn([1, 2, 3]) });
      const sw = screen.getByRole("switch", { name: "Anti-AFK" });
      expect(screen.getByTestId("titlebar-anti-afk-label")).toHaveTextContent(/^Anti-AFK$/);
      expect(sw).not.toHaveAttribute("data-partial");
      expect(sw).not.toHaveAttribute("aria-description");
    });

    it("is just Anti-AFK with nobody in game", () => {
      renderStrip({ accounts, launchedByProgram: new Set(), afkStatus: afkOn([1]) });
      expect(screen.getByTestId("titlebar-anti-afk-label")).toHaveTextContent(/^Anti-AFK$/);
    });
  });

  it("makes Arrange windows a bordered button", () => {
    renderStrip();
    expect(screen.getByRole("button", { name: "Arrange windows" })).toHaveClass("tb-strip-action");
  });

  it("is not in the title bar unless asked", () => {
    setStore({ launchedByProgram: new Set(), platformCapabilities: makePlatformCapabilities() });
    render(<TitleBar />);
    expect(screen.queryByTestId("titlebar-session-strip")).toBeNull();
  });

  describe("usage report", () => {
    const usageStore = {
      accounts: [{ UserID: 1, Username: "light", Alias: "" }, { UserID: 2, Username: "heavy", Alias: "" }] as never,
      clientUsage: new Map([
        [1, { cpuPercent: 1, ramMb: 800, uptimeSecs: 5 }],
        [2, { cpuPercent: 9, ramMb: 1200, uptimeSecs: 5 }],
      ]),
    };

    it("opens on hover with the heaviest client first, closes a moment after the mouse leaves", async () => {
      renderStrip(usageStore);
      expect(screen.queryByTestId("usage-report")).toBeNull();
      await userEvent.hover(screen.getByTestId("titlebar-summary"));
      const rows = within(await screen.findByTestId("usage-report-accounts")).getAllByRole("listitem");
      expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["usage-report-row-2", "usage-report-row-1"]);
      expect(screen.getByTestId("titlebar-summary")).toHaveAttribute("aria-expanded", "true");
      vi.useFakeTimers();
      try {
        fireEvent.mouseLeave(screen.getByTestId("titlebar-usage-host"));
        act(() => vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS - 50));
        expect(screen.getByTestId("usage-report")).toBeInTheDocument();
        act(() => vi.advanceTimersByTime(100));
        expect(screen.queryByTestId("usage-report")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    // Dono, 07/12/2026: o relatório fechava quando o mouse descia do resumo
    // para ele (o vão de 6 px entre os dois contava como "saiu").
    it("stays open when the mouse crosses the gap from the summary into the report", async () => {
      renderStrip(usageStore);
      await userEvent.hover(screen.getByTestId("titlebar-summary"));
      const report = await screen.findByTestId("usage-report");
      vi.useFakeTimers();
      try {
        fireEvent.mouseLeave(screen.getByTestId("titlebar-usage-host"));
        act(() => vi.advanceTimersByTime(100));
        fireEvent.mouseEnter(report);
        act(() => vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS * 3));
        expect(screen.getByTestId("usage-report")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("opens on keyboard focus and closes on Escape and when focus leaves", async () => {
      renderStrip(usageStore);
      await userEvent.tab();
      expect(screen.getByTestId("titlebar-summary")).toHaveFocus();
      expect(await screen.findByTestId("usage-report")).toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByTestId("usage-report")).toBeNull();
      // Reabre com o foco; o botão do rodapé é o próximo Tab e o painel segue aberto.
      await userEvent.tab({ shift: true });
      await userEvent.tab();
      expect(await screen.findByTestId("usage-report")).toBeInTheDocument();
      await userEvent.tab();
      expect(screen.getByTestId("usage-report-open-session")).toHaveFocus();
      await userEvent.tab();
      expect(screen.queryByTestId("usage-report")).toBeNull();
    });

    it("has no native tooltip on the summary that would cover the report", async () => {
      const store = renderStrip(usageStore);
      const summary = screen.getByTestId("titlebar-summary");
      expect(summary).not.toHaveAttribute("title");
      await userEvent.hover(summary);
      await screen.findByTestId("usage-report");
      expect(summary).not.toHaveAttribute("title");
      // A ação fica no rodapé do painel, sob a lista, e o clique no resumo segue valendo.
      await userEvent.click(screen.getByTestId("usage-report-open-session"));
      expect(store.setActivePage).toHaveBeenCalledWith("session");
    });

    it("keeps a short history from the readings the strip already makes", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let reads = 0;
      setInvokeMap({
        // Como o backend: um objeto novo a cada leitura.
        get_system_usage: () => ({ cpuPercent: 34 + reads++, ramUsedMb: 8192, ramTotalMb: 16384 }),
      });
      try {
        renderStrip(usageStore);
        await screen.findByText(/CPU 34/);
        expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "get_system_usage")).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(3000);
        await userEvent.hover(screen.getByTestId("titlebar-summary"));
        const chart = await screen.findByTestId("usage-chart-cpu");
        await waitFor(() => expect(chart.querySelector("path.ud-line.ud-pc")).not.toBeNull());
        // Só as leituras da faixa (uma a cada 3 s): o painel não lê nada a mais.
        expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "get_system_usage").length).toBeLessThanOrEqual(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows the totals from the data the app already has", async () => {
      renderStrip(usageStore);
      await userEvent.hover(screen.getByTestId("titlebar-summary"));
      const report = await screen.findByTestId("usage-report");
      // Uma vez na legenda da CPU e outra na da RAM.
      expect(within(report).getAllByText("Roblox clients (2)")).toHaveLength(2);
      expect(within(report).getByText("10.0%")).toBeInTheDocument();
      expect(within(report).getByText("2,000 MB")).toBeInTheDocument();
      expect(within(report).getByTestId("usage-report-cpu")).toHaveTextContent("34.0%");
      expect(within(report).getByTestId("usage-report-ram")).toHaveTextContent("8.0 / 16 GB");
    });
  });
});
