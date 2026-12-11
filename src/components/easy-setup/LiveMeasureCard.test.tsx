import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const edition = vi.hoisted(() => ({ pro: false }));
vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
vi.mock("../../pro/edition", () => ({
  get IS_PRO_BUILD() {
    return edition.pro;
  },
}));

import { LiveMeasureCard } from "./LiveMeasureCard";
import type { LiveMeasureView } from "./liveMeasure";
import { renderWithStore } from "../../test-utils/renderWithStore";
import { confirmMock, promptAnswers } from "../../test-utils/promptMocks";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";

const IDLE: LiveMeasureView = {
  phase: "idle",
  trial: null,
  planned: ["cpuCap", "trim"],
  phaseEndsInSecs: 0,
  clients: [],
  results: [],
  needsRelaunch: ["fpsCap"],
};

const DONE: LiveMeasureView = {
  ...IDLE,
  phase: "done",
  results: [
    { trial: "cpuCap", cpuBefore: 16, cpuAfter: 7, ramBefore: 2000, ramAfter: 2000, clients: 2, ramPeakMb: 1000 },
    { trial: "trim", cpuBefore: 10, cpuAfter: 10, ramBefore: 2000, ramAfter: 1990, clients: 2, ramPeakMb: 1000 },
  ],
};

function renderIt(running: number[]) {
  const updateSetting = vi.fn(async () => {});
  renderWithStore(<LiveMeasureCard />, { launchedByProgram: new Set(running), updateSetting });
  return { updateSetting };
}

beforeEach(() => {
  resetTauriMocks();
  confirmMock.mockClear();
  promptAnswers.confirm = false;
  setInvokeMap({ live_measure_status: IDLE, live_measure_start: undefined, live_measure_cancel: undefined });
});
afterEach(() => cleanup());

describe.each([false, true])("Measure live (IS_PRO_BUILD=%s): free in both builds", (pro) => {
  beforeEach(() => {
    edition.pro = pro;
  });

  it("with no account running, the button is off and says why", async () => {
    renderIt([]);
    expect(await screen.findByText("Start some accounts first.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start measuring" })).toBeDisabled();
    expect(screen.queryByText("PRO")).not.toBeInTheDocument();
  });

  it("lists what it will test and what only works after reopening, then starts with that list", async () => {
    renderIt([1, 2]);
    expect(await screen.findByText("Limit each window's CPU")).toBeInTheDocument();
    expect(screen.getByText("Trim memory on a schedule")).toBeInTheDocument();
    expect(screen.getByText("Cap the frame rate at 60 FPS")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("live_measure_start", expect.anything());
    await userEvent.click(screen.getByRole("button", { name: "Start measuring" }));
    expect(invokeMock).toHaveBeenCalledWith("live_measure_start", { trials: ["cpuCap", "trim"] });
  });

  it("while measuring it shows a checklist of the steps and one counter since the start, and Stop cancels", async () => {
    renderIt([1]);
    await screen.findByText("Limit each window's CPU");
    act(() =>
      emitTauriEvent("live-measure-changed", {
        ...IDLE,
        planned: ["priority", "cpuCap", "trim"],
        phase: "trying",
        trial: "cpuCap",
        phaseEndsInSecs: 2,
        elapsedSecs: 8,
        steps: [
          { id: "baseline", state: "done" },
          { id: "priority", state: "skipped" },
          { id: "cpuCap", state: "running" },
          { id: "trim", state: "pending" },
        ],
      })
    );
    const list = await screen.findByTestId("live-measure-steps");
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-state"))).toEqual(["done", "warn", "active", "pending"]);
    expect(items[0]).toHaveTextContent("Measure how things are now");
    expect(items[1]).toHaveTextContent(/Lower the priority of each window.*not tried/);
    expect(items[2]).toHaveTextContent("Limit each window's CPU");
    // Um contador só, desde o começo: nada de "s left" por teste.
    expect(screen.getByTestId("live-measure-elapsed")).toHaveTextContent("Measuring: 8 s");
    expect(screen.queryByText(/s left/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(invokeMock.mock.calls.map((c) => c[0])).toContain("live_measure_cancel");
  });

  it("an older backend without steps still gets a checklist from the phase", async () => {
    renderIt([1]);
    await screen.findByText("Limit each window's CPU");
    act(() => emitTauriEvent("live-measure-changed", { ...IDLE, phase: "baseline", phaseEndsInSecs: 3 }));
    const items = within(await screen.findByTestId("live-measure-steps")).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-state"))).toEqual(["active", "pending", "pending"]);
    expect(screen.getByTestId("live-measure-elapsed")).toHaveTextContent("Measuring: 0 s");
  });

  it("shows the measured numbers and saves nothing until Apply is confirmed", async () => {
    const { updateSetting } = renderIt([1, 2]);
    await screen.findByText("Limit each window's CPU");
    act(() => emitTauriEvent("live-measure-changed", DONE));
    expect(await screen.findByText(/4\.5 CPU points less per window/)).toBeInTheDocument();
    // O corte economizou 5 MB por janela: abaixo do mínimo, não vira sugestão.
    expect(screen.queryByRole("button", { name: /Apply.*Trim memory/ })).not.toBeInTheDocument();
    expect(updateSetting).not.toHaveBeenCalled();

    promptAnswers.confirm = false;
    await userEvent.click(screen.getByRole("button", { name: "Apply: Limit each window's CPU" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0][2]?.details).toEqual(["Optimization › CpuCapCores = 0.5"]);
    expect(updateSetting).not.toHaveBeenCalled();

    promptAnswers.confirm = true;
    await userEvent.click(screen.getByRole("button", { name: "Apply: Limit each window's CPU" }));
    await waitFor(() => expect(updateSetting).toHaveBeenCalledWith("Optimization", "CpuCapCores", "0.5"));
  });

  it("a reopen-only suggestion says so and has no reopen button", async () => {
    renderIt([1]);
    await screen.findByText("Limit each window's CPU");
    act(() => emitTauriEvent("live-measure-changed", DONE));
    expect(await screen.findByText("Takes effect when the account is reopened")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reopen|relaunch|restart/i })).not.toBeInTheDocument();
  });
});
