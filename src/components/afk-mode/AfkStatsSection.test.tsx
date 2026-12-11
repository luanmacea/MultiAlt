import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { AfkStatsSection } from "./AfkStatsSection";
import { resetSessionTallyForTests } from "../../hooks/useSessionTally";
import { setStore } from "../../test-utils/renderWithStore";
import { emitTauriEvent, listenMock, resetTauriMocks } from "../../test-utils/tauriMocks";
import { act, waitFor } from "@testing-library/react";
import type { AfkStatus } from "../../store";

const NOW = Date.now();
const MIN = 60_000;

function status(overrides: Partial<AfkStatus> = {}): AfkStatus {
  return {
    active: true,
    startedAtMs: NOW - 12 * MIN,
    intervalSeconds: 600,
    key: "Space",
    mode: "key",
    clickX: 50,
    clickY: 50,
    accounts: [
      { userId: 1, lastSendAtMs: NOW - MIN, nextSendAtMs: NOW + 90_000, sends: 3, lastError: null, lastErrorCode: null },
      { userId: 2, lastSendAtMs: NOW - MIN, nextSendAtMs: NOW + 30_000, sends: 2, lastError: null, lastErrorCode: null },
    ],
    ...overrides,
  } as AfkStatus;
}

function rowValue(label: string): string {
  const row = screen.getByText(label).closest("[data-testid^='afk-stat-']") as HTMLElement;
  return within(row).getByTestId(row.dataset.testid + "-value").textContent ?? "";
}

describe("AfkStatsSection", () => {
  beforeEach(() => {
    resetTauriMocks();
    resetSessionTallyForTests();
    setStore({ afkStatus: status() });
  });
  afterEach(cleanup);

  it("shows total time, longest session, sends, rejoins and the next cycle", () => {
    render(<AfkStatsSection status={status()} nowMs={NOW} />);
    expect(rowValue("Total time")).toBe("12m");
    expect(rowValue("Longest session")).toBe("12m");
    expect(rowValue("Sends")).toBe("5");
    expect(rowValue("Rejoins")).toBe("0");
    // A conta mais próxima manda: 30 s.
    expect(rowValue("Next cycle")).toBe("0:30");
  });

  it("counts the rejoins the backend reported since the app opened", async () => {
    render(<AfkStatsSection status={status()} nowMs={NOW} />);
    await waitFor(() => expect(listenMock.mock.calls.some((c) => c[0] === "botting-account-cycle")).toBe(true));
    act(() => {
      emitTauriEvent("botting-account-cycle", { userId: 1, ok: true });
      emitTauriEvent("auto-reconnect", { entries: [], reconnected: [2] });
    });
    expect(rowValue("Rejoins")).toBe("2");
  });

  it("with AFK off and no run yet, says there is nothing to show instead of zeros", () => {
    setStore({ afkStatus: status({ active: false, startedAtMs: null, accounts: [] }) });
    render(<AfkStatsSection status={status({ active: false, startedAtMs: null, accounts: [] })} nowMs={NOW} />);
    expect(screen.getByTestId("afk-stats-empty")).toHaveTextContent("Stats appear once AFK Mode has run.");
    expect(screen.queryByText("Next cycle")).toBeNull();
  });

  it("shows a dash for the next cycle while AFK is off but has run before", () => {
    const running = status();
    setStore({ afkStatus: running });
    const view = render(<AfkStatsSection status={running} nowMs={NOW} />);
    const stopped = status({ active: false, startedAtMs: null, accounts: [] });
    setStore({ afkStatus: stopped });
    view.rerender(<AfkStatsSection status={stopped} nowMs={NOW} />);
    // A corrida terminada continua somada.
    expect(rowValue("Total time")).toBe("12m");
    expect(rowValue("Next cycle")).toBe("--");
  });
});
