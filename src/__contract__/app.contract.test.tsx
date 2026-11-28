/**
 * B15 contract: the app shell (`App.tsx`) — which screen shows when, the
 * update check, the error banner, toasts, the generic text modal, dialog
 * routing from store flags and the window controls while a dialog is open
 * (docs/gpl-rewrite/specs/B15-app-shell.md §8).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());
vi.mock("@tauri-apps/api/window", async () => (await import("../test-utils/tauriMocks")).tauriWindowMock());
vi.mock("@tauri-apps/api/webview", async () => (await import("../test-utils/tauriMocks")).tauriWebviewMock());
vi.mock("@tauri-apps/plugin-autostart", () => ({
  enable: vi.fn(async () => {}),
  disable: vi.fn(async () => {}),
}));

import App from "../App";
import { makeAccount, setStore } from "../test-utils/renderWithStore";
import { resetTauriMocks, setInvokeHandler } from "../test-utils/tauriMocks";
import { closeTour } from "../components/tour/tourState";
import type { StoreValue } from "../store";

const A = makeAccount({ UserID: 1, Username: "ann" });
const B = makeAccount({ UserID: 2, Username: "bob" });

function renderApp(overrides: Partial<StoreValue> = {}) {
  const store = setStore({ accounts: [A, B], ...overrides });
  render(<App />);
  return store;
}

function selecting(ids: number[]) {
  return { selectedIds: new Set(ids), selectedAccounts: [A, B].filter((a) => ids.includes(a.UserID)) };
}

const accountList = () => screen.queryByRole("listbox", { name: "Accounts" });

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  setInvokeHandler((cmd) => {
    switch (cmd) {
      case "get_all_settings":
        return {};
      case "get_setting":
        return "";
      case "versions_list_installed":
        return [];
      default:
        return undefined;
    }
  });
});
afterEach(() => {
  cleanup();
  closeTour();
});

describe("App — screen gating", () => {
  it("while the store initialises: only Loading... under a working title bar", () => {
    renderApp({ initialized: false });
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Minimize" })).toBeInTheDocument();
    expect(accountList()).not.toBeInTheDocument();
  });

  it("the password screen comes before the encryption setup and the main layout", () => {
    renderApp({ needsPassword: true, encryptionSetupOpen: true });
    expect(screen.getByText("Restricted Access")).toBeInTheDocument();
    expect(screen.queryByText("Protect your accounts")).not.toBeInTheDocument();
    expect(accountList()).not.toBeInTheDocument();
  });

  it("the encryption setup replaces the main layout once unlocked", () => {
    renderApp({ encryptionSetupOpen: true });
    expect(screen.getByText("Protect your accounts")).toBeInTheDocument();
    expect(accountList()).not.toBeInTheDocument();
  });

  it("the main layout: title bar, accounts toolbar, list and status bar", () => {
    renderApp();
    expect(screen.getByText("MultiAlt")).toBeInTheDocument();
    expect(screen.getByTestId("accounts-toolbar")).toBeInTheDocument();
    expect(accountList()).toBeInTheDocument();
    expect(document.querySelector("[data-tour='status-bar']")).not.toBeNull();
  });
});

describe("App — update check", () => {
  it("runs once when the app becomes usable", () => {
    const store = renderApp();
    expect(store.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("waits behind the password, the loading screen and the walkthrough", () => {
    expect(renderApp({ needsPassword: true }).checkForUpdates).not.toHaveBeenCalled();
    cleanup();
    expect(renderApp({ initialized: false }).checkForUpdates).not.toHaveBeenCalled();
    cleanup();
    expect(renderApp({ firstRunWalkthroughOpen: true }).checkForUpdates).not.toHaveBeenCalled();
  });
});

describe("App — error banner", () => {
  it("shows the whole message and dismisses it", async () => {
    const message = "Launch failed: the build could not be downloaded because the disk is full (needs 300 MB)";
    const store = renderApp({ error: message });
    const text = screen.getByText(message);
    expect(screen.queryByRole("button", { name: "Close Roblox" })).not.toBeInTheDocument();
    const banner = text.parentElement as HTMLElement;
    const buttons = within(banner).getAllByRole("button");
    await userEvent.click(buttons[buttons.length - 1]);
    expect(store.setError).toHaveBeenCalledWith(null);
  });

  it("offers Close Roblox only for a multi Roblox failure", async () => {
    const store = renderApp({ error: "Failed to enable Multi Roblox" });
    await userEvent.click(screen.getByRole("button", { name: "Close Roblox" }));
    expect(store.killAllRobloxProcesses).toHaveBeenCalledTimes(1);
  });
});

describe("App — toasts and the text modal", () => {
  it("stacks the toasts in order", () => {
    renderApp({
      toasts: [
        { id: 1, message: "First toast", tone: "info" },
        { id: 2, message: "Second toast", tone: "success" },
      ],
    });
    const first = screen.getByText("First toast");
    const second = screen.getByText("Second toast");
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a toast action dismisses the toast and runs", async () => {
    const run = vi.fn();
    const store = renderApp({ toasts: [{ id: 9, message: "Removed 2 accounts", tone: "info", action: { label: "Undo", run } }] });
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(store.dismissToast).toHaveBeenCalledWith(9);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("the store's text modal shows title and content and closes through closeModal", async () => {
    const store = renderApp({ modal: { title: "Auth ticket", content: "ticket-body" } });
    const modal = screen.getByRole("dialog", { name: "Auth ticket" });
    expect(modal).toHaveTextContent("ticket-body");
    await userEvent.click(within(modal).getByRole("button", { name: "Close" }));
    expect(store.closeModal).toHaveBeenCalledTimes(1);
  });
});

describe("App — layout rules", () => {
  it("the account panel needs the sidebar open and exactly one selected account", () => {
    renderApp({ sidebarOpen: true, ...selecting([1]) });
    expect(document.querySelector("[data-tour='launch-sidebar']")).not.toBeNull();
    cleanup();
    renderApp({ sidebarOpen: true, ...selecting([1, 2]) });
    expect(document.querySelector("[data-tour='launch-sidebar']")).toBeNull();
    cleanup();
    renderApp({ sidebarOpen: false, ...selecting([1]) });
    expect(document.querySelector("[data-tour='launch-sidebar']")).toBeNull();
  });

  it("the Choose Game screen replaces the list and the accounts toolbar", () => {
    renderApp({ chooseGameOpen: true, ...selecting([1]) });
    expect(screen.queryByTestId("accounts-toolbar")).not.toBeInTheDocument();
    expect(accountList()).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Choose Game" })).toBeInTheDocument();
  });

  it("the accounts toolbar lives on the account page only", () => {
    renderApp({ activePage: "settings" });
    expect(screen.queryByTestId("accounts-toolbar")).not.toBeInTheDocument();
  });

  it("opens the walkthrough from store state", () => {
    renderApp({ firstRunWalkthroughOpen: true, firstRunWalkthroughMode: "manual" });
    expect(screen.getByRole("dialog", { name: "Walkthrough Replay" })).toBeInTheDocument();
  });

  it("opens the versions dialog from store state", async () => {
    renderApp({ versionsDialogOpen: true });
    expect(await screen.findByText("Roblox Versions")).toBeInTheDocument();
  });

  it("with a dialog open, the title bar controls step aside and the floating pill takes over", () => {
    renderApp({ modal: { title: "Info", content: "x" } });
    const band = screen.getByTestId("window-drag-band");
    expect(band).toHaveAttribute("data-visible", "true");
    cleanup();
    renderApp();
    expect(screen.getByTestId("window-drag-band")).toHaveAttribute("data-visible", "false");
  });
});
