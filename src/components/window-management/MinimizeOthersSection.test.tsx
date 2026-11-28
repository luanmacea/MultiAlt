import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { MinimizeOthersSection } from "./MinimizeOthersSection";
import { setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

beforeEach(() => {
  resetTauriMocks();
});
afterEach(cleanup);

describe("MinimizeOthersSection", () => {
  it("needs a selected account before it can run", () => {
    setStore({ selectedIds: new Set<number>() });
    render(<MinimizeOthersSection />);
    expect(screen.getByRole("button", { name: "Minimize the others" })).toBeDisabled();
    expect(screen.getByText(/Select your main account in the account list first/)).toBeInTheDocument();
  });

  it("keeps the selected accounts and asks the backend to minimize the rest", async () => {
    setInvokeHandler((cmd) => (cmd === "minimize_all_except" ? { minimized: 3, kept: 1 } : undefined));
    const store = setStore({ selectedIds: new Set<number>([7, 9]) });
    render(<MinimizeOthersSection />);
    await userEvent.click(screen.getByRole("button", { name: "Minimize the others" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("minimize_all_except", { keepUserIds: [7, 9] })
    );
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("3 window(s) minimized"));
  });

  it("says so when there was nothing to minimize", async () => {
    setInvokeHandler((cmd) => (cmd === "minimize_all_except" ? { minimized: 0, kept: 1 } : undefined));
    const store = setStore({ selectedIds: new Set<number>([7]) });
    render(<MinimizeOthersSection />);
    await userEvent.click(screen.getByRole("button", { name: "Minimize the others" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("No other Roblox window to minimize"));
  });

  it("shows the error instead of failing silently", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "minimize_all_except") throw "boom";
      return undefined;
    });
    const store = setStore({ selectedIds: new Set<number>([7]) });
    render(<MinimizeOthersSection />);
    await userEvent.click(screen.getByRole("button", { name: "Minimize the others" }));
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Could not minimize the windows: boom"));
  });
});
