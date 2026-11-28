/**
 * B15 contract: the account list and what it hosts — `AccountList`, the
 * inherited parts of `GroupSection` and `AccountRow`
 * (docs/gpl-rewrite/specs/B15-app-shell.md §6.1–§6.3; `AccountChip` was removed, decision D2). Driven through roles,
 * the `data-*` hooks other modules depend on, and the store actions it calls.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());

import { AccountList } from "../AccountList";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { resetTauriMocks } from "../../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../../test-utils/promptMocks";
import type { StoreValue } from "../../../store";

const COOKIE =
  "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|";

const ANN = makeAccount({ UserID: 1, Username: "ann", Group: "Alts" });
const BOB = makeAccount({ UserID: 2, Username: "bob", Group: "Alts" });
const CID = makeAccount({ UserID: 3, Username: "cid", Group: "Main" });
const ALL = [ANN, BOB, CID];

function renderList(overrides: Partial<StoreValue> = {}) {
  const store = setStore({ accounts: ALL, ...overrides });
  render(<AccountList />);
  return store;
}

const list = () => document.querySelector("[data-tour='accounts-list']") as HTMLElement;
const row = (name: string) => screen.getByRole("option", { name });
const header = (key: string) => document.querySelector(`[data-group-header='true'][data-group-key='${key}']`) as HTMLElement;

function drop(target: HTMLElement, text: string) {
  fireEvent.drop(target, { dataTransfer: { getData: (type: string) => (type === "text/plain" ? text : "") } });
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AccountList — empty and no-match states", () => {
  it("with no accounts it invites to add one or drop a cookie", async () => {
    renderList({ accounts: [] });
    expect(screen.getByText("The list is empty")).toBeInTheDocument();
    expect(list()).toHaveTextContent(/or drag a cookie in here/);
    const add = screen.getByRole("button", { name: "Add" });
    expect(add).toHaveAttribute("data-tour", "empty-add");
    await userEvent.click(add);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("dropping text with cookies on the empty state adds each cookie", async () => {
    const store = renderList({ accounts: [] });
    drop(list(), `junk ${COOKIE}AAA more ${COOKIE}BBB end`);
    await waitFor(() => expect(store.addAccountByCookie).toHaveBeenCalledTimes(2));
    expect(store.addAccountByCookie).toHaveBeenNthCalledWith(1, `${COOKIE}AAA`);
    expect(store.addAccountByCookie).toHaveBeenNthCalledWith(2, `${COOKIE}BBB`);
  });

  it("dropping text without a cookie does nothing", async () => {
    const store = renderList({ accounts: [] });
    drop(list(), "hello world");
    await new Promise((r) => setTimeout(r, 10));
    expect(store.addAccountByCookie).not.toHaveBeenCalled();
  });

  it("a search with no result says so, quoting the query", () => {
    renderList({ searchQuery: "zzz", groups: [] });
    expect(screen.getByText(/Nothing matches/)).toHaveTextContent("zzz");
  });
});

describe("AccountList — the list", () => {
  it("is a focusable multi-select listbox named Accounts, one option per account", () => {
    renderList();
    const box = screen.getByRole("listbox", { name: "Accounts" });
    expect(box).toHaveAttribute("aria-multiselectable", "true");
    expect(box).toHaveAttribute("tabindex", "0");
    expect(within(box).getAllByRole("option")).toHaveLength(3);
    for (const account of ALL) {
      expect(row(account.Username)).toHaveAttribute("data-account-row", "true");
      expect(row(account.Username)).toHaveAttribute("data-user-id", String(account.UserID));
    }
  });

  it("marks the selected accounts", () => {
    renderList({ selectedIds: new Set([2]) });
    expect(row("bob")).toHaveAttribute("aria-selected", "true");
    expect(row("ann")).toHaveAttribute("aria-selected", "false");
  });

  it("arrow keys move the selection; Shift extends it", () => {
    const store = renderList();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    expect(store.navigateSelection).toHaveBeenLastCalledWith("down", false);
    fireEvent.keyDown(list(), { key: "ArrowUp", shiftKey: true });
    expect(store.navigateSelection).toHaveBeenLastCalledWith("up", true);
  });

  it("Alt+arrows are left to the focused account", () => {
    const store = renderList();
    fireEvent.keyDown(list(), { key: "ArrowDown", altKey: true });
    expect(store.navigateSelection).not.toHaveBeenCalled();
  });

  it("Ctrl+A selects all; Home and End select the first and last in list order", () => {
    const store = renderList({ orderedUserIds: [3, 1, 2] });
    fireEvent.keyDown(list(), { key: "a", ctrlKey: true });
    expect(store.selectAll).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(list(), { key: "Home" });
    expect(store.selectSingle).toHaveBeenLastCalledWith(3);
    fireEvent.keyDown(list(), { key: "End" });
    expect(store.selectSingle).toHaveBeenLastCalledWith(2);
  });

  it("Escape clears the selection", () => {
    const store = renderList({ selectedIds: new Set([1]) });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.deselectAll).toHaveBeenCalled();
  });

  it("a click on the empty background clears the selection", () => {
    const store = renderList({ selectedIds: new Set([1]) });
    fireEvent.click(list());
    expect(store.deselectAll).toHaveBeenCalledTimes(1);
  });

  it("a right click on the empty background clears the selection and opens the menu there", () => {
    const store = renderList({ selectedIds: new Set([1]) });
    fireEvent.contextMenu(list(), { clientX: 40, clientY: 50 });
    expect(store.deselectAll).toHaveBeenCalled();
    expect(store.openContextMenu).toHaveBeenCalledWith(40, 50);
  });

  it("dropping cookie text on the list adds the accounts", async () => {
    const store = renderList();
    drop(list(), `${COOKIE}XYZ`);
    await waitFor(() => expect(store.addAccountByCookie).toHaveBeenCalledWith(`${COOKIE}XYZ`));
  });

  it("dragging a box over the background selects the accounts it touches", () => {
    const store = renderList({ selectedIds: new Set([3]) });
    const box = list();
    const rects = new Map<Element, DOMRect>();
    rects.set(box, new DOMRect(0, 0, 400, 400));
    ["ann", "bob", "cid"].forEach((name, index) => rects.set(row(name), new DOMRect(0, 100 + index * 40, 300, 36)));
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return rects.get(this) ?? new DOMRect(0, 0, 0, 0);
    });

    fireEvent.mouseDown(box, { button: 0, clientX: 350, clientY: 90 });
    fireEvent.mouseMove(document, { buttons: 1, clientX: 10, clientY: 150 });
    const last = (store.setSelectedIds as ReturnType<typeof vi.fn>).mock.lastCall?.[0] as Set<number>;
    expect([...last].sort()).toEqual([1, 2]);
    fireEvent.mouseUp(document);

    // The click that ends the drag must not clear what was just selected.
    fireEvent.click(box);
    expect(store.deselectAll).not.toHaveBeenCalled();
  });

  it("Ctrl+drag adds to the selection instead of replacing it", () => {
    const store = renderList({ selectedIds: new Set([3]) });
    const box = list();
    const rects = new Map<Element, DOMRect>();
    rects.set(box, new DOMRect(0, 0, 400, 400));
    ["ann", "bob", "cid"].forEach((name, index) => rects.set(row(name), new DOMRect(0, 100 + index * 40, 300, 36)));
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return rects.get(this) ?? new DOMRect(0, 0, 0, 0);
    });
    fireEvent.mouseDown(box, { button: 0, ctrlKey: true, clientX: 350, clientY: 90 });
    fireEvent.mouseMove(document, { buttons: 1, clientX: 10, clientY: 110 });
    const last = (store.setSelectedIds as ReturnType<typeof vi.fn>).mock.lastCall?.[0] as Set<number>;
    expect([...last].sort()).toEqual([1, 3]);
    fireEvent.mouseUp(document);
  });

  it("a mouse movement of a few pixels is still a click, not a box", () => {
    const store = renderList();
    fireEvent.mouseDown(list(), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(document, { buttons: 1, clientX: 102, clientY: 103 });
    fireEvent.mouseUp(document);
    expect(store.setSelectedIds).not.toHaveBeenCalled();
  });
});

describe("GroupSection — header", () => {
  it("draws one header per group, a button that reports and toggles the collapsed state", async () => {
    const store = renderList({ collapsedGroups: new Set(["Main"]) });
    expect(header("Alts")).toHaveAttribute("aria-expanded", "true");
    expect(header("Main")).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(header("Alts"));
    expect(store.toggleGroup).toHaveBeenCalledWith("Alts");
    fireEvent.keyDown(header("Main"), { key: "Enter" });
    expect(store.toggleGroup).toHaveBeenCalledWith("Main");
  });

  it("hides the members of a collapsed group and flags the group for the drag code", () => {
    renderList({ collapsedGroups: new Set(["Main"]) });
    const main = screen.getByRole("group", { name: "Main" });
    expect(main).toHaveAttribute("data-dnd-collapsed", "true");
    expect(screen.getByRole("group", { name: "Alts" })).not.toHaveAttribute("data-dnd-collapsed");
    // Hidden: unmounted, or inside an element with the `hidden` attribute/class.
    const cid = screen.queryByRole("option", { name: "cid", hidden: true });
    if (cid) expect(cid.closest("[hidden], .hidden")).not.toBeNull();
    expect(row("ann").closest("[hidden], .hidden")).toBeNull();
  });

  it("draws no header when groups are hidden", () => {
    renderList({ showGroups: false });
    expect(document.querySelector("[data-group-header='true']")).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("each group is a named group region holding its accounts", () => {
    renderList();
    const alts = screen.getByRole("group", { name: "Alts" });
    expect(within(alts).getAllByRole("option").map((o) => o.getAttribute("aria-label"))).toEqual(["ann", "bob"]);
  });

  it("with several accounts selected, the group checkbox selects or clears the whole group", async () => {
    const store = renderList({ selectedIds: new Set([1, 3]) });
    const box = screen.getByRole("checkbox", { name: "Select every account in Alts" });
    expect(box).toHaveAttribute("aria-checked", "mixed");
    await userEvent.click(box);
    const next = (store.setSelectedIds as ReturnType<typeof vi.fn>).mock.lastCall?.[0] as Set<number>;
    expect([...next].sort()).toEqual([1, 2, 3]);
    expect(store.toggleGroup).not.toHaveBeenCalled();
  });

  it("the group checkbox clears a fully selected group", async () => {
    const store = renderList({ selectedIds: new Set([1, 2, 3]) });
    const box = screen.getByRole("checkbox", { name: "Select every account in Alts" });
    expect(box).toHaveAttribute("aria-checked", "true");
    await userEvent.click(box);
    const next = (store.setSelectedIds as ReturnType<typeof vi.fn>).mock.lastCall?.[0] as Set<number>;
    expect([...next]).toEqual([3]);
  });

  it("dragging a group's grip onto another header reorders the groups", async () => {
    const store = renderList();
    const grip = within(header("Main")).getByTitle("Drag to reorder groups");
    const data = new Map<string, string>();
    fireEvent.dragStart(grip, { dataTransfer: { setData: (k: string, v: string) => data.set(k, v), effectAllowed: "" } });
    expect(store.setGroupDragState).toHaveBeenCalledWith({ groupKey: "Main" });
    expect(data.get("text/plain")).toBe("Main");

    cleanup();
    const dragging = renderList({ groupDragState: { groupKey: "Main" } } as Partial<StoreValue>);
    fireEvent.dragOver(header("Alts"));
    fireEvent.drop(header("Alts"), { dataTransfer: { getData: () => "" } });
    expect(dragging.setGroupDragState).toHaveBeenCalledWith(null);
    await waitFor(() => expect(dragging.reorderGroups).toHaveBeenCalledWith("Main", "Alts"));
  });

  it("dropping a group on itself only clears the drag state", async () => {
    const store = renderList({ groupDragState: { groupKey: "Alts" } } as Partial<StoreValue>);
    fireEvent.drop(header("Alts"), { dataTransfer: { getData: () => "" } });
    expect(store.setGroupDragState).toHaveBeenCalledWith(null);
    await new Promise((r) => setTimeout(r, 10));
    expect(store.reorderGroups).not.toHaveBeenCalled();
  });
});

describe("AccountRow — inherited interactions", () => {
  it("a click selects through the store with the mouse event", async () => {
    const store = renderList();
    await userEvent.click(row("bob"));
    expect(store.handleSelect).toHaveBeenCalledWith(2, expect.anything());
  });

  it("right click on an unselected account selects it alone and opens the menu at the pointer", () => {
    const store = renderList({ selectedIds: new Set([1]) });
    fireEvent.contextMenu(row("bob"), { clientX: 70, clientY: 80 });
    expect(store.selectSingle).toHaveBeenCalledWith(2);
    expect(store.openContextMenu).toHaveBeenCalledWith(70, 80);
    expect(store.deselectAll).not.toHaveBeenCalled();
  });

  it("right click on a selected account keeps the selection", () => {
    const store = renderList({ selectedIds: new Set([1, 2]) });
    fireEvent.contextMenu(row("bob"), { clientX: 1, clientY: 2 });
    expect(store.selectSingle).not.toHaveBeenCalled();
    expect(store.openContextMenu).toHaveBeenCalledWith(1, 2);
  });

  it("Enter selects the focused account alone; Ctrl+Enter toggles it", () => {
    const store = renderList();
    fireEvent.keyDown(row("bob"), { key: "Enter" });
    expect(store.selectSingle).toHaveBeenCalledWith(2);
    fireEvent.keyDown(row("ann"), { key: "Enter", ctrlKey: true });
    expect(store.handleSelect).toHaveBeenLastCalledWith(1, expect.objectContaining({ ctrlKey: true }));
  });

  it("Space selects like a click, and toggles while several accounts are selected", () => {
    const single = renderList();
    fireEvent.keyDown(row("bob"), { key: " " });
    expect(single.handleSelect).toHaveBeenLastCalledWith(2, expect.objectContaining({ ctrlKey: false }));
    cleanup();
    const multi = renderList({ selectedIds: new Set([1, 3]) });
    fireEvent.keyDown(row("bob"), { key: " ", shiftKey: true });
    expect(multi.handleSelect).toHaveBeenLastCalledWith(2, expect.objectContaining({ ctrlKey: true, shiftKey: true }));
  });

  it("the context-menu key and Shift+F10 open the menu for the focused account", () => {
    const store = renderList();
    fireEvent.keyDown(row("cid"), { key: "ContextMenu" });
    expect(store.selectSingle).toHaveBeenCalledWith(3);
    expect(store.openContextMenu).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(row("cid"), { key: "F10", shiftKey: true });
    expect(store.openContextMenu).toHaveBeenCalledTimes(2);
  });

  it("a double click selects the account alone and opens the side panel", () => {
    const store = renderList();
    fireEvent.doubleClick(row("ann"));
    expect(store.selectSingle).toHaveBeenCalledWith(1);
    expect(store.setSidebarOpen).toHaveBeenCalledWith(true);
  });

  it("shows the description of an account", () => {
    renderList({ accounts: [makeAccount({ UserID: 9, Username: "dan", Description: "  farm alt  " })] });
    expect(screen.getAllByText("farm alt").length).toBeGreaterThan(0);
  });
});

