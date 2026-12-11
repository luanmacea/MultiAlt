import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));
const edition = vi.hoisted(() => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/edition", () => edition);

import { AutoClickerTab } from "./AutoClickerTab";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

const ACCOUNTS = [makeAccount({ UserID: 11, Username: "alpha" }), makeAccount({ UserID: 22, Username: "bravo" })];

function renderTab() {
  const store = setStore({ accounts: ACCOUNTS, launchedByProgram: new Set([11, 22]) });
  vi.mocked(store.captureAfkPoint).mockResolvedValue({ userId: 22, xPct: 40, yPct: 60 });
  render(<AutoClickerTab />);
  return store;
}

beforeEach(() => {
  resetTauriMocks();
  vi.mocked(openUpgradeDialog).mockClear();
  edition.IS_PRO_BUILD = false;
  setInvokeHandler((cmd) => {
    if (cmd === "get_auto_clicker_status") return { running: false, userIds: [], currentUserId: null, clicks: 0, startedAtMs: null, stopReason: null };
    if (cmd === "start_auto_clicker") return { running: true, userIds: [22], currentUserId: 22, clicks: 0, startedAtMs: 1, stopReason: null };
    return undefined;
  });
});
afterEach(cleanup);

describe("Auto clicker tab", () => {
  it("cannot start before a spot is marked", () => {
    renderTab();
    expect(screen.getByTestId("auto-clicker-start")).toBeDisabled();
    expect(screen.getByText("Mark where to click first.")).toBeInTheDocument();
  });

  it("Mark picks the account and the spot, and Start sends one point at 100 ms (free)", async () => {
    renderTab();
    fireEvent.click(screen.getByTestId("auto-clicker-mark"));
    await waitFor(() => expect(screen.getByTestId("auto-clicker-account")).toHaveTextContent("bravo"));
    fireEvent.click(screen.getByTestId("auto-clicker-start"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("start_auto_clicker", {
        request: {
          userIds: [22],
          points: [{ xPct: 40, yPct: 60 }],
          rightButton: false,
          doubleClick: false,
          intervalMs: 100,
          rotate: false,
          clicksPerAccount: 10,
        },
      })
    );
  });

  it("in the free build more positions and rotation are locked with the PRO badge", async () => {
    renderTab();
    const add = screen.getByTestId("auto-clicker-add-position");
    expect(add.querySelector("[data-testid='pro-badge']")).not.toBeNull();
    fireEvent.click(screen.getByTestId("auto-clicker-mark"));
    await waitFor(() => expect(add).not.toBeDisabled());
    fireEvent.click(add);
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("auto_clicker_pro");
    fireEvent.click(screen.getByTestId("auto-clicker-rotate-locked"));
    expect(openUpgradeDialog).toHaveBeenLastCalledWith("auto_clicker_pro");
    expect(invokeMock.mock.calls.some((c) => c[0] === "start_auto_clicker")).toBe(false);
  });

  it("warns below 50 ms", () => {
    renderTab();
    const ms = screen.getByRole("textbox", { name: "ms" });
    fireEvent.change(ms, { target: { value: "30" } });
    expect(screen.getByRole("note")).toHaveTextContent("Below about 50 ms");
  });

  it("shows Stop while running and why it stopped after", async () => {
    setInvokeHandler((cmd) =>
      cmd === "get_auto_clicker_status"
        ? { running: true, userIds: [22], currentUserId: 22, clicks: 5, startedAtMs: 1, stopReason: null }
        : undefined
    );
    renderTab();
    expect(await screen.findByTestId("auto-clicker-stop")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("auto-clicker-stop"));
    expect(invokeMock.mock.calls.some((c) => c[0] === "stop_auto_clicker")).toBe(true);
    act(() =>
      emitTauriEvent("auto-clicker-status", { running: false, userIds: [22], currentUserId: 22, clicks: 9, startedAtMs: 1, stopReason: "mouseMoved" })
    );
    expect(await screen.findByText("Stopped: you moved the mouse.")).toBeInTheDocument();
  });
});
