/**
 * B06 contract: Settings › Watcher (`WatcherTab`) and the Auto Rejoin switch
 * in Settings › Keep in game (`KeepInGameTab`). What each field reads and
 * writes in RAMSettings.ini, its default, its range and what it depends on.
 * See docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md, §9. Must keep
 * passing after the rewrite.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());

import { WatcherTab } from "../WatcherTab";
import { KeepInGameTab } from "../KeepInGameTab";
import { useSettings, type UseSettingsReturn } from "../../../hooks/useSettings";
import { setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { PlatformCapabilities } from "../../../types";
import i18n from "../../../i18n";

function Harness({ children }: { children: (s: UseSettingsReturn) => ReactNode }) {
  const s = useSettings();
  useEffect(() => {
    void s.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!s.loaded) return <div>Loading settings...</div>;
  return <>{children(s)}</>;
}

let stored: Record<string, Record<string, string>> = {};

async function expectSaved(section: string, key: string, value: string) {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_setting", { section, key, value }));
}

function renderWatcher(os = "windows", initial: Record<string, Record<string, string>> = {}) {
  stored = initial;
  const store = setStore({ platformCapabilities: { os } as PlatformCapabilities });
  render(<Harness>{(s) => <WatcherTab s={s} />}</Harness>);
  return store;
}

beforeEach(async () => {
  resetTauriMocks();
  await i18n.changeLanguage("en");
  stored = {};
  setInvokeHandler((cmd) => (cmd === "get_all_settings" ? stored : undefined));
});

afterEach(cleanup);

describe("WatcherTab — what it says", () => {
  it("explains that it closes clients, never reopens them, skips outside clients and the window in use", async () => {
    renderWatcher();
    expect(
      await screen.findByText(
        "Every few seconds the watcher checks each Roblox client this app launched and closes the ones that match a rule below."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "It never reopens them, ignores clients you started outside the app, and skips the window you are using right now."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("Memory and window title checks only start 30 seconds after a client opens.")).toBeInTheDocument();
  });

  it("groups the fields in this order", async () => {
    renderWatcher();
    await screen.findByText("Scanner");
    const text = document.body.textContent ?? "";
    const order = [
      "Scanner",
      "Turn on the Watcher",
      "Scan Interval",
      "Connection",
      "Close when the connection drops",
      "Time without connection",
      "Process Behavior",
      "Close on a beta build",
      "Close If Not Responding",
      "Memory and title",
      "Close when memory is low",
      "Memory Threshold",
      "Close when the window title is wrong",
      "Expected Title",
      "Keep window positions",
    ].map((label) => text.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe("WatcherTab — INI keys and defaults", () => {
  it.each([
    ["Turn on the Watcher", "Enabled"],
    ["Close when the connection drops", "ExitIfNoConnection"],
    ["Close on a beta build", "ExitOnBeta"],
    ["Close If Not Responding", "CloseIfNotResponding"],
    ["Close when memory is low", "CloseRbxMemory"],
    ["Close when the window title is wrong", "CloseRbxWindowTitle"],
  ])("the switch %s writes Watcher.%s", async (label, key) => {
    renderWatcher();
    await userEvent.click(await screen.findByText(label));
    await expectSaved("Watcher", key, "true");
  });

  it("shows the defaults when the INI has nothing", async () => {
    renderWatcher();
    expect(await screen.findByLabelText("Scan Interval")).toHaveValue("6");
    expect(screen.getByLabelText("Time without connection")).toHaveValue("60");
    expect(screen.getByLabelText("Memory Threshold")).toHaveValue("200");
    expect(screen.getByLabelText("Expected Title")).toHaveValue("Roblox");
  });

  it.each([
    ["Scan Interval", "ScanInterval", "999", "60", "0", "1"],
    ["Time without connection", "NoConnectionTimeout", "9999", "600", "1", "5"],
    ["Memory Threshold", "MemoryLowValue", "99999", "2048", "1", "50"],
  ])("%s writes Watcher.%s, kept between its limits", async (label, key, high, max, low, min) => {
    renderWatcher("windows", { Watcher: { ExitIfNoConnection: "true", CloseRbxMemory: "true" } });
    const input = await screen.findByLabelText(label);
    fireEvent.change(input, { target: { value: high } });
    await expectSaved("Watcher", key, max);
    fireEvent.change(input, { target: { value: low } });
    await expectSaved("Watcher", key, min);
  });

  it("the expected title writes Watcher.ExpectedWindowTitle", async () => {
    renderWatcher("windows", { Watcher: { CloseRbxWindowTitle: "true" } });
    const input = await screen.findByLabelText("Expected Title");
    fireEvent.change(input, { target: { value: "Roblox Game" } });
    await expectSaved("Watcher", "ExpectedWindowTitle", "Roblox Game");
  });

  it.each([
    ["Time without connection", "ExitIfNoConnection"],
    ["Memory Threshold", "CloseRbxMemory"],
    ["Expected Title", "CloseRbxWindowTitle"],
  ])("%s is disabled until Watcher.%s is on", async (label, key) => {
    renderWatcher();
    expect(await screen.findByLabelText(label)).toBeDisabled();
    cleanup();
    renderWatcher("windows", { Watcher: { [key]: "true" } });
    expect(await screen.findByLabelText(label)).toBeEnabled();
  });

  it("Read Interval only exists off Windows (only the macOS loop reads it), 250 ms, 50 to 5000", async () => {
    renderWatcher("windows");
    await screen.findByText("Scan Interval");
    expect(screen.queryByText("Read Interval")).not.toBeInTheDocument();
    cleanup();
    renderWatcher("macos");
    const input = await screen.findByLabelText("Read Interval");
    expect(input).toHaveValue("250");
    fireEvent.change(input, { target: { value: "99999" } });
    await expectSaved("Watcher", "ReadInterval", "5000");
    fireEvent.change(input, { target: { value: "1" } });
    await expectSaved("Watcher", "ReadInterval", "50");
  });
});

describe("KeepInGameTab — the Auto Rejoin switch", () => {
  it("writes General.BottingEnabled and points to the AFK Mode page for the rest", async () => {
    stored = {};
    const store = setStore({});
    render(<Harness>{(s) => <KeepInGameTab s={s} />}</Harness>);
    await userEvent.click(await screen.findByText("Turns on the tools that keep the chosen alts rejoining by themselves"));
    await expectSaved("General", "BottingEnabled", "true");
    expect(screen.getByText("Auto Rejoin options")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Open AFK Mode"));
    expect(store.setActivePage).toHaveBeenCalledWith("afk");
  });
});
