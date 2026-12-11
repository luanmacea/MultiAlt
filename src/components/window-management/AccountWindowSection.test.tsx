import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { AccountWindowSection, parseSlotInput, readWindowPlacement } from "./AccountWindowSection";
import { makeAccount, makePlatformCapabilities, setStore, storeRef } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let shrunk = false;

beforeEach(() => {
  resetTauriMocks();
  shrunk = false;
  setStore({ platformCapabilities: makePlatformCapabilities() });
  setInvokeHandler((cmd, args) => {
    const a = (args ?? {}) as { placement?: { slot: number | null; outsideGrid: boolean; fill: boolean }; shrunk?: boolean };
    switch (cmd) {
      case "set_account_window_placement":
        // O backend devolve como ficou gravado.
        return a.placement;
      case "account_window_shrunk":
        return shrunk;
      case "set_account_window_shrunk":
        shrunk = a.shrunk === true;
        return a.shrunk ? "shrunk" : "restored";
      default:
        return null;
    }
  });
});

afterEach(cleanup);

describe("readWindowPlacement / parseSlotInput", () => {
  it("reads the three fields like the backend (bad slot = no slot)", () => {
    expect(readWindowPlacement({ GridSlot: " 3 ", GridOutside: "TRUE", GridFill: "true" })).toEqual({
      slot: 3,
      outsideGrid: true,
      fill: true,
    });
    for (const bad of ["", "0", "-2", "abc", "1.5", "100"]) {
      expect(readWindowPlacement({ GridSlot: bad }).slot).toBeNull();
    }
    expect(readWindowPlacement(undefined)).toEqual({ slot: null, outsideGrid: false, fill: false });
  });

  it("turns the typed cell into a number from 1 to 99", () => {
    expect(parseSlotInput("")).toBeNull();
    expect(parseSlotInput("0")).toBeNull();
    expect(parseSlotInput("7")).toBe(7);
    expect(parseSlotInput("150")).toBe(99);
  });
});

describe("AccountWindowSection (account panel, Window)", () => {
  it("saves a fixed cell only through set_account_window_placement, then reloads the list", async () => {
    const account = makeAccount({ UserID: 42, Fields: {} });
    render(<AccountWindowSection account={account} />);
    const cell = screen.getByRole("textbox", { name: "Grid cell" });
    await userEvent.type(cell, "4{Enter}");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_account_window_placement", {
        userId: 42,
        placement: { slot: 4, outsideGrid: false, fill: false },
      })
    );
    // Os `Fields` mudaram no backend: a lista é relida, e a conta nunca é
    // regravada inteira pela tela.
    await waitFor(() => expect(storeRef.current.loadAccounts).toHaveBeenCalled());
    expect(storeRef.current.updateAccount).not.toHaveBeenCalled();
  });

  it("outside the grid wins: the cell and fill are off while it is on", async () => {
    const account = makeAccount({ UserID: 7, Fields: { GridSlot: "2", GridOutside: "true" } });
    render(<AccountWindowSection account={account} />);
    expect(screen.getByRole("textbox", { name: "Grid cell" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: /Outside the grid/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: /Fill the monitor/ })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByRole("switch", { name: /Outside the grid/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_account_window_placement", {
        userId: 7,
        placement: { slot: 2, outsideGrid: false, fill: false },
      })
    );
  });

  it("fills the monitor", async () => {
    render(<AccountWindowSection account={makeAccount({ UserID: 9, Fields: {} })} />);
    await userEvent.click(screen.getByRole("switch", { name: /Fill the monitor/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_account_window_placement", {
        userId: 9,
        placement: { slot: null, outsideGrid: false, fill: true },
      })
    );
  });

  it("shrinks the open window and gives its size back with the same button", async () => {
    render(<AccountWindowSection account={makeAccount({ UserID: 5 })} />);
    await userEvent.click(screen.getByRole("button", { name: /Shrink this window/ }));
    expect(invokeMock).toHaveBeenCalledWith("set_account_window_shrunk", { userId: 5, shrunk: true });
    expect(storeRef.current.addToast).toHaveBeenCalledWith("Window shrunk");
    await userEvent.click(await screen.findByRole("button", { name: /Restore window size/ }));
    expect(invokeMock).toHaveBeenCalledWith("set_account_window_shrunk", { userId: 5, shrunk: false });
  });

  it("explains when the account has no open window", async () => {
    setInvokeHandler((cmd) => (cmd === "set_account_window_shrunk" ? "noWindow" : false));
    render(<AccountWindowSection account={makeAccount({ UserID: 5 })} />);
    await userEvent.click(screen.getByRole("button", { name: /Shrink this window/ }));
    expect(storeRef.current.addToast).toHaveBeenCalledWith("This account has no open Roblox window.");
    expect(screen.getByRole("button", { name: /Shrink this window/ })).toBeInTheDocument();
  });

  it("is not shown outside Windows", () => {
    setStore({ platformCapabilities: makePlatformCapabilities({ os: "macos" }) });
    const { container } = render(<AccountWindowSection account={makeAccount()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
