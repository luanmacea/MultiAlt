import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { SessionOverviewLine } from "./SessionOverviewLine";
import { renderWithStore } from "../../test-utils/renderWithStore";
import { emitTauriEvent, listenMock, resetTauriMocks } from "../../test-utils/tauriMocks";
import { resetSessionTallyForTests } from "../../hooks/useSessionTally";

describe("SessionOverviewLine", () => {
  beforeEach(() => {
    resetTauriMocks();
    resetSessionTallyForTests();
  });
  afterEach(cleanup);

  it("is one plain line of text, not boxes", () => {
    renderWithStore(<SessionOverviewLine />, {
      launchedByProgram: new Set([1, 2, 3]),
      launchQueue: {
        active: true,
        placeId: 1,
        jobId: "",
        entries: [
          { userId: 4, state: "launching", error: null, updatedAtMs: 1 },
          { userId: 5, state: "queued", error: null, updatedAtMs: 1 },
          { userId: 6, state: "done", error: null, updatedAtMs: 1 },
          { userId: 7, state: "failed", error: "x", updatedAtMs: 1 },
        ],
      },
    });
    const line = screen.getByTestId("session-overview");
    expect(line.tagName).toBe("P");
    expect(line.textContent).toMatch(/^3 in game · 2 opening · since \S+(?: [AP]M)?: nothing yet$/);
  });

  it("follows the launches, drops and rejoins the backend reports", async () => {
    renderWithStore(<SessionOverviewLine />, { launchedByProgram: new Set([1]) });
    await waitFor(() => expect(listenMock.mock.calls.some((c) => c[0] === "launch-log")).toBe(true));
    act(() => {
      emitTauriEvent("launch-log", { userId: 1, level: "success", step: "pid" });
      emitTauriEvent("launch-log", { userId: 2, level: "success", step: "pid" });
      emitTauriEvent("roblox-client-health", { userId: 2, drop: { kind: "kicked" } });
      emitTauriEvent("botting-account-cycle", { userId: 2, ok: true });
    });
    expect(screen.getByTestId("session-overview").textContent).toMatch(
      /^1 in game · since \S+(?: [AP]M)?: 2 launches, 1 drop, 1 rejoin$/
    );
  });
});
