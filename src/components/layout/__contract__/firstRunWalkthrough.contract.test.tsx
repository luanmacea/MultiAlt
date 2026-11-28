/**
 * B15 contract: the first-run / replay walkthrough (`FirstRunWalkthrough`) —
 * docs/gpl-rewrite/specs/B15-app-shell.md §5.5. Step list and order, the
 * language gate, navigation (buttons and arrow keys), the per-step actions
 * and side effects, and how it ends.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());

import { FirstRunWalkthrough } from "../FirstRunWalkthrough";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import type { StoreValue } from "../../../store";

const ANN = makeAccount({ UserID: 11, Username: "ann" });
const BOB = makeAccount({ UserID: 22, Username: "bob" });

const TITLES_WITH_ACCOUNTS = [
  "Select language",
  "Start with one account",
  "What the account list tells you",
  "Launching from the panel",
  "Watch running clients in the Session panel",
  "Advanced settings, with care",
  "All set",
];

function open(overrides: Partial<StoreValue> = {}) {
  const store = setStore({
    accounts: [ANN, BOB],
    orderedUserIds: [22, 11],
    firstRunWalkthroughOpen: true,
    firstRunWalkthroughMode: "manual",
    ...overrides,
  });
  render(<FirstRunWalkthrough />);
  return store;
}

const title = () => screen.getByRole("heading", { level: 2 });
const next = () => screen.getByRole("button", { name: /^(Next|Finish)/ });

/** The language picker is the shared `Select` (B14): found by its label, options by text. */
async function pickLanguage(option: RegExp) {
  await userEvent.click(screen.getByLabelText("Language"));
  await userEvent.click(await screen.findByText(option));
}

async function goTo(stepTitle: string) {
  for (let i = 0; i < 10 && title().textContent !== stepTitle; i++) {
    fireEvent.keyDown(window, { key: "ArrowRight" });
  }
  expect(title()).toHaveTextContent(stepTitle);
}

beforeEach(() => {
  resetTauriMocks();
});
afterEach(cleanup);

describe("FirstRunWalkthrough — steps", () => {
  it("is a non-modal dialog named for its mode", () => {
    open();
    expect(screen.getByRole("dialog", { name: "Walkthrough Replay" })).toBeInTheDocument();
    cleanup();
    open({ firstRunWalkthroughMode: "firstRun" });
    expect(screen.getByRole("dialog", { name: "First-Time Walkthrough" })).toHaveAttribute("aria-modal", "false");
  });

  it("walks the seven steps in order when there are accounts", async () => {
    open();
    const seen: string[] = [];
    for (let i = 0; i < TITLES_WITH_ACCOUNTS.length; i++) {
      seen.push(title().textContent ?? "");
      if (i < TITLES_WITH_ACCOUNTS.length - 1) await userEvent.click(next());
    }
    expect(seen).toEqual(TITLES_WITH_ACCOUNTS);
    expect(next()).toHaveTextContent("Finish");
  });

  it("skips the launch panel step when there are no accounts", async () => {
    open({ accounts: [], orderedUserIds: [] });
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      seen.push(title().textContent ?? "");
      if (i < 5) await userEvent.click(next());
    }
    expect(seen).toEqual(TITLES_WITH_ACCOUNTS.filter((t) => t !== "Launching from the panel"));
  });

  it("counts the steps in its header", () => {
    open();
    expect(screen.getByRole("dialog")).toHaveTextContent(/1\s*\/\s*7|1 of 7/);
  });

  it("Back is disabled on the first step and goes back elsewhere", async () => {
    open();
    expect(screen.getByRole("button", { name: /Back/ })).toBeDisabled();
    await userEvent.click(next());
    expect(title()).toHaveTextContent("Start with one account");
    await userEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(title()).toHaveTextContent("Select language");
  });

  it("ArrowRight / ArrowLeft move between steps, but not from inside a text field", () => {
    open();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(title()).toHaveTextContent("Start with one account");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(title()).toHaveTextContent("Select language");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(title()).toHaveTextContent("Select language");
    const field = document.createElement("input");
    document.body.appendChild(field);
    fireEvent.keyDown(field, { key: "ArrowRight" });
    expect(title()).toHaveTextContent("Select language");
    field.remove();
  });

  it("ArrowRight stops at the last step", () => {
    open();
    for (let i = 0; i < 12; i++) fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(title()).toHaveTextContent("All set");
  });
});

describe("FirstRunWalkthrough — language gate (first run)", () => {
  it("blocks Next and ArrowRight until a language is chosen", () => {
    open({ firstRunWalkthroughMode: "firstRun" });
    expect(next()).toBeDisabled();
    expect(screen.getByText("Pick a language to go on")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(title()).toHaveTextContent("Select language");
  });

  it("the replay starts with the language already accepted", () => {
    open();
    expect(next()).toBeEnabled();
    expect(screen.queryByText("Pick a language to go on")).not.toBeInTheDocument();
  });

  it("choosing a language saves General.Language, reloads the settings and unlocks Next", async () => {
    const store = open({ firstRunWalkthroughMode: "firstRun" });
    await pickLanguage(/Português/);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_setting", { section: "General", key: "Language", value: "pt" })
    );
    await waitFor(() => expect(store.reloadSettings).toHaveBeenCalled());
    await waitFor(() => expect(next()).toBeEnabled());
  });

  it("a failed save keeps Next locked and says so", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "update_setting") throw new Error("disk full");
      return undefined;
    });
    const store = open({ firstRunWalkthroughMode: "firstRun" });
    await pickLanguage(/Español/);
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Changing the language failed"));
    expect(next()).toBeDisabled();
  });
});

describe("FirstRunWalkthrough — step actions", () => {
  it("Start with one account offers the login browser", async () => {
    const store = open();
    await goTo("Start with one account");
    await userEvent.click(screen.getByRole("button", { name: /Open the sign-in browser/ }));
    expect(store.openLoginBrowser).toHaveBeenCalledTimes(1);
  });

  it("the launch panel step opens the side panel and selects the first account in list order", async () => {
    const store = open();
    await goTo("Launching from the panel");
    await waitFor(() => expect(store.setSidebarOpen).toHaveBeenCalledWith(true));
    expect(store.selectSingle).toHaveBeenCalledWith(22);
    await userEvent.click(screen.getByRole("button", { name: /Show the launch panel/ }));
    expect(store.setSidebarOpen).toHaveBeenLastCalledWith(true);
  });

  it("the launch panel step keeps an existing selection", async () => {
    const store = open({ selectedIds: new Set([11]) });
    await goTo("Launching from the panel");
    expect(store.selectSingle).not.toHaveBeenCalled();
  });

  it("the Session step opens the Session page", async () => {
    const store = open();
    await goTo("Watch running clients in the Session panel");
    await userEvent.click(screen.getByRole("button", { name: /Open Session Panel/ }));
    expect(store.setActivePage).toHaveBeenCalledWith("session");
  });

  it("the settings step opens Settings › Launch", async () => {
    const store = open();
    await goTo("Advanced settings, with care");
    await userEvent.click(screen.getByRole("button", { name: /Open Settings/ }));
    expect(store.openSettingsSection).toHaveBeenCalledWith("launch");
  });

  it("account-list steps bring the user back to the account page", async () => {
    const store = open({ activePage: "settings" });
    await goTo("Start with one account");
    expect(store.setActivePage).toHaveBeenCalledWith("accounts");
  });

  it("the last step closes every dialog that could cover the status bar", async () => {
    const store = open();
    await goTo("All set");
    for (const closer of [
      store.setServerListOpen,
      store.setImportDialogOpen,
      store.setAccountFieldsOpen, store.setAccountUtilsOpen,
      store.setUpdateDialogOpen,
    ]) {
      expect(closer).toHaveBeenCalledWith(false);
    }
    expect(store.setMissingAssets).toHaveBeenCalledWith(null);
    expect(store.closeModal).toHaveBeenCalled();
    expect(store.closeAfkMode).toHaveBeenCalled();
  });

  it("shows the missing-target hint when the step's anchor is not on screen", async () => {
    open();
    await goTo("Launching from the panel");
    expect(screen.getByText("Pick one account to open the launch panel, then go on")).toBeInTheDocument();
  });

  it("hides the hint when the anchor exists", async () => {
    const anchor = document.createElement("div");
    anchor.setAttribute("data-tour", "launch-sidebar");
    document.body.appendChild(anchor);
    try {
      open();
      await goTo("Launching from the panel");
      await waitFor(() =>
        expect(screen.queryByText("Pick one account to open the launch panel, then go on")).not.toBeInTheDocument()
      );
    } finally {
      anchor.remove();
    }
  });
});

describe("FirstRunWalkthrough — ending", () => {
  it("first run: Skip Walkthrough and the close button skip", async () => {
    const store = open({ firstRunWalkthroughMode: "firstRun" });
    await userEvent.click(screen.getByRole("button", { name: "Skip Walkthrough" }));
    expect(store.skipFirstRunWalkthrough).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Close walkthrough" }));
    expect(store.skipFirstRunWalkthrough).toHaveBeenCalledTimes(2);
    expect(store.closeFirstRunWalkthrough).not.toHaveBeenCalled();
  });

  it("replay: Close and the close button just close", async () => {
    const store = open();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Close walkthrough" }));
    expect(store.closeFirstRunWalkthrough).toHaveBeenCalledTimes(2);
    expect(store.skipFirstRunWalkthrough).not.toHaveBeenCalled();
  });

  it("Escape skips the first run and closes the replay", () => {
    const first = open({ firstRunWalkthroughMode: "firstRun" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(first.skipFirstRunWalkthrough).toHaveBeenCalledTimes(1);
    cleanup();
    const replay = open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(replay.closeFirstRunWalkthrough).toHaveBeenCalledTimes(1);
  });

  it("Finish on the last step completes the walkthrough", async () => {
    const store = open();
    await goTo("All set");
    await userEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(store.completeFirstRunWalkthrough).toHaveBeenCalledTimes(1);
  });

  it("tells the user the walkthrough can be replayed from Settings", () => {
    open();
    expect(screen.getByText("Skip it now if you like: Settings can play it again whenever you want.")).toBeInTheDocument();
  });
});
