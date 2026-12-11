import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../../test-utils/tauriMocks")).tauriWindowMock());
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "2.3.0" }));
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { SessionUsageStrip } from "./SessionUsageStrip";
import { TitleBar } from "../layout/TitleBar";
import { recordUsage, resetUsageFeed } from "../layout/titlebar/usageFeed";
import { makeAccount, makePlatformCapabilities, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";

const COUNTS = { playing: 1, reconnecting: 0, notResponding: 0, dropped: 2 };

function systemUsageCalls() {
  return invokeMock.mock.calls.filter(([cmd]) => cmd === "get_system_usage").length;
}

beforeEach(() => {
  resetTauriMocks();
  resetUsageFeed();
  setInvokeMap({ get_system_usage: { cpuPercent: 34, ramUsedMb: 8192, ramTotalMb: 16384 } });
  setStore({
    accounts: [makeAccount({ UserID: 1, Username: "alpha" })],
    launchedByProgram: new Set([1]),
    clientUsage: new Map([[1, { cpuPercent: 4, ramMb: 500, uptimeSecs: 60 }]]),
    platformCapabilities: makePlatformCapabilities(),
  });
});
afterEach(cleanup);

/**
 * Session › Simplificada (06/12/2026): a faixa de cima mostra a CPU/RAM do PC
 * que a barra do topo já lê. Ela não pode abrir um polling próprio: lê o
 * mesmo histórico (usageFeed.ts) e desenha com o mesmo gráfico.
 */
describe("SessionUsageStrip", () => {
  it("never asks the backend for the PC usage itself", async () => {
    render(<SessionUsageStrip counts={COUNTS} attention={2} filter={null} onFilter={vi.fn()} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(systemUsageCalls()).toBe(0);
    expect(screen.getByTestId("session-strip-cpu")).toHaveTextContent("—");
  });

  it("shows the readings and the short history the title bar strip records", () => {
    render(<SessionUsageStrip counts={COUNTS} attention={2} filter={null} onFilter={vi.fn()} />);
    act(() => {
      recordUsage({ cpuPercent: 30, ramUsedMb: 8000, ramTotalMb: 16384 }, new Map(), 1_000);
      recordUsage({ cpuPercent: 34, ramUsedMb: 8192, ramTotalMb: 16384 }, new Map(), 4_000);
    });
    expect(screen.getByTestId("session-strip-cpu")).toHaveTextContent("34.0%");
    expect(screen.getByTestId("session-strip-ram")).toHaveTextContent("8.0 / 16 GB");
    // O mesmo componente de gráfico do relatório da barra (classes `ud-*`).
    const chart = screen.getByTestId("session-strip-chart-cpu");
    expect(chart).toHaveClass("ud-chart");
    expect(chart.querySelector("path.ud-line.ud-pc")).not.toBeNull();
    expect(screen.getByTestId("session-strip-attention")).toHaveTextContent("2");
  });

  it("adds no reading next to the title bar: the strip keeps being the only poller", async () => {
    render(<TitleBar sessionStrip />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const alone = systemUsageCalls();
    expect(alone).toBeGreaterThan(0);
    cleanup();
    resetTauriMocks();
    setInvokeMap({ get_system_usage: { cpuPercent: 34, ramUsedMb: 8192, ramTotalMb: 16384 } });
    render(
      <>
        <TitleBar sessionStrip />
        <SessionUsageStrip counts={COUNTS} attention={2} filter={null} onFilter={vi.fn()} />
      </>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(systemUsageCalls()).toBe(alone);
    expect(await screen.findByText("34.0%", { selector: "[data-testid='session-strip-cpu']" })).toBeInTheDocument();
  });
});
