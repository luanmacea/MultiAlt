import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

import { ContextMenu } from "../ContextMenu";
import { makeAccount, makeBottingStatus, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../../../test-utils/tauriMocks";
import { confirmMock, promptAnswers, promptMock, resetPromptMocks } from "../../../test-utils/promptMocks";
import { useEscapeStack } from "../../../hooks/useEscapeStack";
import type { StoreValue } from "../../../store";
import type { Account } from "../../../types";

/**
 * Contract of the account context menu (B14 spec §19). `ContextMenu.test.tsx`
 * (same folder, black-box) stays part of the contract; this file pins the
 * shape of the menu (order, separators, conditional entries), the frame
 * (role, name, position, closing) and the actions it does not cover.
 */

const A = makeAccount({ UserID: 1, Username: "ann", Group: "Alts", BrowserTrackerID: "777" });
const B = makeAccount({ UserID: 2, Username: "bob", Group: "Farm" });
const C = makeAccount({ UserID: 3, Username: "cy", Group: "" });

const writeText = vi.fn(async (_text: string) => {});
const readText = vi.fn(async () => "");

function open(overrides: Partial<StoreValue> = {}, selected: Account[] = [A]) {
  const store = setStore({
    accounts: [A, B, C],
    selectedIds: new Set(selected.map((a) => a.UserID)),
    selectedAccounts: selected,
    contextMenu: { x: 20, y: 30 },
    ...overrides,
  });
  render(<ContextMenu />);
  return store;
}

const root = () => screen.getByRole("menu", { name: /./ });

/** Top-level entries: menuitems and separators whose nearest menu is the root. "—" = separator. */
function shape(menuEl: HTMLElement = root()): string[] {
  return Array.from(menuEl.querySelectorAll('[role="menuitem"], [role="separator"]'))
    .filter((el) => el.parentElement?.closest('[role="menu"]') === menuEl)
    .map((el) => (el.getAttribute("role") === "separator" ? "—" : (el.querySelector(".ui-menu-label")?.textContent ?? el.textContent ?? "").trim()));
}

function submenuOf(label: string): HTMLElement {
  const trigger = within(root()).getByRole("menuitem", { name: label });
  expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  const subs = within(root()).getAllByRole("menu");
  const sub = subs.find((m) => m.parentElement?.contains(trigger) && m !== root());
  expect(sub, `submenu of ${label}`).toBeDefined();
  return sub as HTMLElement;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("menuitem", { name }));

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  writeText.mockClear();
  readText.mockReset();
  readText.mockResolvedValue("");
  Object.defineProperty(navigator, "clipboard", { value: { writeText, readText }, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ContextMenu — frame", () => {
  it("renders nothing while closed", () => {
    setStore({ accounts: [A], contextMenu: null });
    const { container } = render(<ContextMenu />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is a menu named after the single account, or the count", () => {
    open();
    expect(screen.getByRole("menu", { name: "ann" })).toHaveClass("ui-menu", "ui-menu-floating");
    cleanup();
    open({}, [A, B]);
    expect(screen.getByRole("menu", { name: "2 accounts" })).toBeInTheDocument();
  });

  it("uses the alias as the name, masked when names are hidden", () => {
    const aliased = makeAccount({ UserID: 9, Username: "real", Alias: "Main" });
    open({ accounts: [aliased] }, [aliased]);
    expect(screen.getByRole("menu", { name: "Main" })).toBeInTheDocument();
    cleanup();
    open({ accounts: [aliased], hideUsernames: true, hiddenNameLetters: 0 }, [aliased]);
    expect(screen.getByRole("menu", { name: "************" })).toBeInTheDocument();
  });

  it("opens at the stored point and stays 8 px inside the window", () => {
    open({ contextMenu: { x: 20, y: 30 } });
    expect(root().style.left).toBe("20px");
    expect(root().style.top).toBe("30px");
    cleanup();
    open({ contextMenu: { x: 99999, y: 99999 } });
    const left = parseFloat(root().style.left);
    const top = parseFloat(root().style.top);
    expect(left).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(top).toBeLessThanOrEqual(window.innerHeight - 8);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(top).toBeGreaterThanOrEqual(8);
  });

  it("swallows the browser's own context menu on itself", () => {
    open();
    expect(fireEvent.contextMenu(root())).toBe(false);
  });

  it("Escape closes it, and only it, while open", () => {
    const below = vi.fn();
    function Below() {
      useEscapeStack(true, below);
      return null;
    }
    const store = setStore({ accounts: [A], selectedAccounts: [A], contextMenu: null });
    const { rerender } = render(
      <>
        <Below />
        <ContextMenu />
      </>,
    );
    // Closed: the Escape goes to whoever is below.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.closeContextMenu).not.toHaveBeenCalled();
    expect(below).toHaveBeenCalledTimes(1);

    const opened = setStore({ accounts: [A], selectedAccounts: [A], contextMenu: { x: 1, y: 1 } });
    rerender(
      <>
        <Below />
        <ContextMenu />
      </>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(opened.closeContextMenu).toHaveBeenCalledTimes(1);
    expect(below).toHaveBeenCalledTimes(1);
  });

  it("a press outside closes; a press inside does not", () => {
    const store = open();
    fireEvent.mouseDown(within(root()).getByRole("menuitem", { name: "Set Alias" }));
    expect(store.closeContextMenu).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(store.closeContextMenu).toHaveBeenCalledTimes(1);
  });

  it("items carry the menu item classes and remove is the danger tone", () => {
    open();
    expect(screen.getByRole("menuitem", { name: "Set Alias" })).toHaveClass("ui-menu-item");
    expect(screen.getByRole("menuitem", { name: "Remove Account" })).toHaveClass("ui-menu-item", "ui-menu-danger");
  });
});

describe("ContextMenu — shape", () => {
  const BASE_HEAD = ["Set Alias", "Set Description", "—", "Copy", "Sign in again", "—"];
  /** Uma conta só ganha conta principal e fixar no topo (lote RAM+, onda 1). */
  const SINGLE_HEAD = ["Set Alias", "Set Description", "—", "Set as main account", "Pin to top", "—", "Copy", "Sign in again", "—"];
  const BASE_TAIL = [
    "Remove Account",
    "—",
    "Move to a group",
    "Copy Group",
    "Sort Alphabetically",
    "Rename Group...",
    "Show or hide the group",
    "—",
    "Show Details",
    "Quick Login",
  ];

  it("single account, nothing running, dev mode off", () => {
    open();
    expect(shape()).toEqual([...SINGLE_HEAD, ...BASE_TAIL]);
  });

  it("the main account and pinned entries flip for an account that already has them", () => {
    const main = makeAccount({ UserID: 1, Username: "al", Group: "Alts", Fields: { MainAccount: "1" } });
    open({ accounts: [main, B, C], pinnedAccounts: new Set([1]) }, [main]);
    expect(shape()).toContain("Unset main account");
    expect(shape()).toContain("Unpin from top");
  });

  it("a locked group hides Rename Group", () => {
    open({ lockedGroups: new Set(["Alts"]) });
    expect(shape()).not.toContain("Rename Group...");
  });

  it("no Rename Group for the Default group", () => {
    open({}, [C]);
    expect(shape()).not.toContain("Rename Group...");
  });

  it("no Rename Group with several accounts selected", () => {
    open({}, [A, B]);
    expect(shape()).not.toContain("Rename Group...");
    expect(shape()).toContain("Show Details");
  });

  it("Auto Rejoin entry and its separator while Auto Rejoin runs", () => {
    open({ bottingStatus: makeBottingStatus({ active: true, userIds: [] }) }, [A, B]);
    expect(shape()).toEqual([...BASE_HEAD, "Put 2 accounts in Auto Rejoin", "—", ...BASE_TAIL.filter((x) => x !== "Rename Group...")]);
  });

  it("Focus and Restart for a launched single account", () => {
    open({ launchedByProgram: new Set([1]) });
    expect(shape()).toEqual([...SINGLE_HEAD, "Focus client", "Restart client", "—", ...BASE_TAIL]);
  });

  it("only Restart (with the count) for several launched accounts", () => {
    open({ launchedByProgram: new Set([1, 2]) }, [A, B]);
    expect(shape().slice(BASE_HEAD.length, BASE_HEAD.length + 2)).toEqual(["Reopen clients (2)", "—"]);
    expect(shape()).not.toContain("Focus client");
  });

  it("a multi-selection with one launched account offers Restart client, never Focus", () => {
    open({ launchedByProgram: new Set([2]) }, [A, B]);
    expect(shape()).toContain("Restart client");
    expect(shape()).not.toContain("Focus client");
  });

  it("dev mode adds Get Auth Ticket and View/Edit Fields before Remove", () => {
    open({ devMode: true });
    expect(shape()).toEqual([...SINGLE_HEAD, "Get an auth ticket", "View/Edit Fields", "—", ...BASE_TAIL]);
  });

  it("all optional groups together keep their order", () => {
    open({ devMode: true, launchedByProgram: new Set([1]), bottingStatus: makeBottingStatus({ active: true, userIds: [1] }) });
    expect(shape()).toEqual([
      ...SINGLE_HEAD,
      "Auto Rejoin already has this account",
      "—",
      "Focus client",
      "Restart client",
      "—",
      "Get an auth ticket",
      "View/Edit Fields",
      "—",
      ...BASE_TAIL,
    ]);
  });

  it("Copy submenu, with the dev links at the end in dev mode", () => {
    open();
    const base = ["Cookie", "Username", "Password", "User:Pass", "User:Pass:Cookie", "—", "User ID", "Profile Link"];
    expect(shape(submenuOf("Copy"))).toEqual(base);
    cleanup();
    open({ devMode: true });
    expect(shape(submenuOf("Copy"))).toEqual([...base, "—", "rbx-player Link", "App Link"]);
  });

  it("Move to a group submenu lists every group once, in account order, then New Group...", () => {
    const D = makeAccount({ UserID: 4, Username: "di", Group: "Alts" });
    open({ accounts: [A, B, C, D] });
    expect(shape(submenuOf("Move to a group"))).toEqual(["Alts", "Farm", "Default", "—", "New Group..."]);
  });
});

describe("ContextMenu — actions", () => {
  it("picking an item closes the menu", () => {
    const store = open();
    click("Show or hide the group");
    expect(store.closeContextMenu).toHaveBeenCalledTimes(1);
  });

  it("Toggle Group Visibility flips showGroups", () => {
    const store = open({ showGroups: false });
    click("Show or hide the group");
    expect(store.setShowGroups).toHaveBeenCalledWith(true);
  });

  it("Copy Group copies the group (Default when empty) and says so", async () => {
    const store = open();
    click("Copy Group");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Alts"));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Copied group"));
    cleanup();
    open({}, [C]);
    click("Copy Group");
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("Default"));
  });

  it("a failing clipboard says Failed to copy", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    const store = open();
    click("Copy Group");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Copying failed"));
  });

  it("Sort Alphabetically sorts the account's group", () => {
    const store = open({}, [C]);
    click("Sort Alphabetically");
    expect(store.sortGroupAlphabetically).toHaveBeenCalledWith("Default");
  });

  it("single-account entries do nothing with several accounts selected", async () => {
    const store = open({}, [A, B]);
    click("Copy Group");
    click("Sort Alphabetically");
    click("Show Details");
    click("Quick Login");
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
    expect(store.sortGroupAlphabetically).not.toHaveBeenCalled();
    expect(store.showModal).not.toHaveBeenCalled();
    expect(promptMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("Show Details opens a modal with the account's non-secret fields as JSON", () => {
    const acc = makeAccount({
      UserID: 5,
      Username: "eve",
      Alias: "",
      Description: "notes",
      Group: "G",
      // A-03 (19/11/2026): a tela so recebe os indicadores, nunca os valores.
      HasPassword: true,
      HasCookie: true,
      Fields: { k: "v" },
      BrowserTrackerID: "bt",
      LastUse: "2026-01-01",
      LastAttemptedRefresh: "2026-01-02",
    });
    const store = open({ accounts: [acc] }, [acc]);
    click("Show Details");
    const [title, body] = vi.mocked(store.showModal).mock.calls[0];
    expect(title).toBe("eve");
    const parsed = JSON.parse(String(body));
    expect(Object.keys(parsed)).toEqual([
      "Username",
      "UserID",
      "Alias",
      "Description",
      "Group",
      "Valid",
      "LastUse",
      "LastAttemptedRefresh",
      "Fields",
      "BrowserTrackerID",
      "HasPassword",
      "HasCookie",
    ]);
    expect(parsed).toMatchObject({ Username: "eve", UserID: 5, HasPassword: true, HasCookie: true, Fields: { k: "v" } });
    expect(String(body)).not.toContain("pw");
    expect(String(body)).not.toContain("tok");
    expect(String(body)).toBe(JSON.stringify(parsed, null, 2));
  });

  it("View/Edit Fields (dev) opens the fields dialog", () => {
    const store = open({ devMode: true });
    click("View/Edit Fields");
    expect(store.setAccountFieldsOpen).toHaveBeenCalledWith(true);
  });

  it("Set Description writes the prompt answer to every selected account; cancel writes nothing", async () => {
    promptAnswers.prompt = "farm";
    const store = open({}, [A, B]);
    click("Set Description");
    await waitFor(() => expect(store.updateAccount).toHaveBeenCalledTimes(2));
    expect(store.updateAccount).toHaveBeenCalledWith(expect.objectContaining({ UserID: 2, Description: "farm" }));
    expect(promptMock.mock.calls[0][0]).toBe("Description:");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Description updated"));
    cleanup();
    resetPromptMocks();
    const store2 = open();
    click("Set Description");
    await waitFor(() => expect(promptMock).toHaveBeenCalled());
    expect(store2.updateAccount).not.toHaveBeenCalled();
  });

  it("Set Alias asks with the current alias as default", async () => {
    const aliased = makeAccount({ UserID: 8, Username: "x", Alias: "Old" });
    open({ accounts: [aliased] }, [aliased]);
    click("Set Alias");
    await waitFor(() => expect(promptMock).toHaveBeenCalled());
    expect(promptMock.mock.calls[0][0]).toBe("Alias:");
    expect(promptMock.mock.calls[0][1]).toBe("Old");
  });

  it("Remove asks (destructive) and removes; several accounts are reported", async () => {
    promptAnswers.confirm = true;
    const store = open({}, [A, B]);
    click("Remove Account");
    await waitFor(() => expect(store.removeAccounts).toHaveBeenCalledWith([1, 2], { report: true }));
    expect(confirmMock.mock.calls[0]).toEqual(["Delete these 2 accounts?", true]);
  });

  it("Move to a group reports when several accounts move", () => {
    const store = open({}, [A, B]);
    fireEvent.click(within(submenuOf("Move to a group")).getByRole("menuitem", { name: "Farm" }));
    expect(store.moveToGroup).toHaveBeenCalledWith([1, 2], "Farm", { report: true });
  });

  it("New Group... with a blank answer moves nothing", async () => {
    promptAnswers.prompt = "   ";
    const store = open();
    click("New Group...");
    await waitFor(() => expect(promptMock).toHaveBeenCalledWith("Group name:"));
    expect(store.moveToGroup).not.toHaveBeenCalled();
  });

  it("Restart client for one launched account is not reported", async () => {
    const store = open({ launchedByProgram: new Set([1]) });
    click("Restart client");
    await waitFor(() => expect(store.restartRobloxClients).toHaveBeenCalledWith([1], { report: false }));
  });

  it("Focus client failure is shown", async () => {
    const store = open({ launchedByProgram: new Set([1]) });
    vi.mocked(store.focusRobloxClient).mockRejectedValueOnce("boom");
    click("Focus client");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Bringing the client to the front failed: boom"));
  });

  it("Auto Rejoin: plural label, and a failure is shown", async () => {
    const store = open({ bottingStatus: makeBottingStatus({ active: true, userIds: [] }) }, [A, B]);
    vi.mocked(store.addBottingAccounts).mockRejectedValueOnce("nope");
    click("Put 2 accounts in Auto Rejoin");
    await waitFor(() => expect(store.addBottingAccounts).toHaveBeenCalledWith([1, 2], { report: true }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("The Auto Rejoin action on this account failed: nope"));
  });

  it("Quick Login rejects a code that is not 6 digits", async () => {
    promptAnswers.prompt = "12-34";
    const store = open();
    click("Quick Login");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("The code needs exactly 6 digits"));
    expect(invokeMock).not.toHaveBeenCalledWith("quick_login_enter_code", expect.anything());
  });

  it("Quick Login with a cancelled prompt does nothing", async () => {
    promptAnswers.prompt = null;
    const store = open();
    click("Quick Login");
    await waitFor(() => expect(promptMock).toHaveBeenCalled());
    expect(store.addToast).not.toHaveBeenCalled();
  });

  it("Quick Login failure is shown", async () => {
    promptAnswers.prompt = "654321";
    setInvokeMap({
      quick_login_enter_code: () => {
        throw "expired";
      },
    });
    const store = open();
    click("Quick Login");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("The quick login attempt failed: expired"));
  });

  it("rbx-player Link builds a play link for the current place after confirming", async () => {
    promptAnswers.confirm = true;
    setInvokeMap({ get_auth_ticket: "TICKET" });
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    const store = open({ devMode: true, placeId: "606849621" });
    fireEvent.click(within(submenuOf("Copy")).getByRole("menuitem", { name: "rbx-player Link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(invokeMock).toHaveBeenCalledWith("get_auth_ticket", { userId: 1 });
    expect(writeText).toHaveBeenCalledWith(
      "roblox-player://1/1+launchmode:play+gameinfo:TICKET+launchtime:1700000000000+placelauncherurl:https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestGame%26placeId=606849621+placeId:606849621",
    );
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Copied rbx-player link"));
  });

  it("App Link builds an app link with the browser tracker id", async () => {
    promptAnswers.confirm = true;
    setInvokeMap({ get_auth_ticket: "TICKET" });
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    open({ devMode: true });
    fireEvent.click(within(submenuOf("Copy")).getByRole("menuitem", { name: "App Link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "roblox-player://1/1+launchmode:app+gameinfo:TICKET+launchtime:1700000000000+browsertrackerid:777",
      ),
    );
  });

  it("the dev links ask first and stop when declined", async () => {
    promptAnswers.confirm = false;
    open({ devMode: true });
    fireEvent.click(within(submenuOf("Copy")).getByRole("menuitem", { name: "App Link" }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(invokeMock).not.toHaveBeenCalledWith("get_auth_ticket", expect.anything());
  });

  it("a ticket error is shown as Error: …", async () => {
    promptAnswers.confirm = true;
    setInvokeMap({
      get_auth_ticket: () => {
        throw "401";
      },
    });
    const store = open({ devMode: true });
    click("Get an auth ticket");
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Error: 401"));
  });
});
