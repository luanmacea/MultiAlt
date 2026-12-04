import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../hooks/usePrompt", async () => (await import("../test-utils/promptMocks")).promptModuleMock());
// A build grátis: a aba Webview é grátis desde 03/12/2026 (dono), sem selo PRO.
vi.mock("../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { ChooseGameScreen, resetLaunchesPreparingForTests } from "./ChooseGameScreen";
import { makeAccount, setStore } from "../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler, setInvokeMap } from "../test-utils/tauriMocks";

const ALPHA = makeAccount({ UserID: 1001, Username: "alpha" });

beforeEach(() => {
  resetTauriMocks();
  resetLaunchesPreparingForTests();
  setStore({ accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA] });
});

afterEach(cleanup);

describe("Choose Game › Webview in the free build", () => {
  it("opens the website in the Webview tab with no PRO badge or lock (free since 03/12/2026)", async () => {
    setInvokeHandler((cmd) => (cmd === "get_presence" ? [] : undefined));
    render(<ChooseGameScreen />);
    const tab = screen.getByRole("button", { name: "Webview" });
    expect(within(tab).queryByTestId("pro-badge")).toBeNull();
    await userEvent.click(tab);
    expect(await screen.findByTestId("roblox-webview-viewport")).toBeInTheDocument();
    expect(screen.queryByTestId("pro-locked-webview")).toBeNull();
    await waitFor(() =>
      expect(invokeMock.mock.calls.filter((c) => c[0] === "roblox_web_open").map((c) => (c[1] as { userId: number }).userId)).toEqual([1001])
    );
  });

  it("lets the selected accounts list pick the website's account", async () => {
    const BRAVO = makeAccount({ UserID: 1002, Username: "bravo" });
    setStore({ accounts: [ALPHA, BRAVO], selectedIds: new Set([1001, 1002]), selectedAccounts: [ALPHA, BRAVO] });
    render(<ChooseGameScreen />);
    await userEvent.hover(screen.getByTestId("cg-accounts-trigger"));
    const list = await screen.findByTestId("cg-accounts-list");
    expect(within(list).getAllByTitle("Use on the website").length).toBeGreaterThan(0);
  });

  it("shows the game page on the Servers tab, like the PRO build (14/11/2026)", async () => {
    setInvokeMap({ get_game_page: null, start_server_scan: 1, stop_server_scan: null, get_server_regions: [] });
    setStore({ accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA], placeId: "606849621" });
    render(<ChooseGameScreen />);
    await userEvent.click(screen.getByRole("button", { name: "Servers" }));
    expect(await screen.findByTestId("game-page")).toBeInTheDocument();
    expect(screen.queryByText(/Public servers of a place/)).toBeNull();
    await waitFor(() =>
      expect(invokeMock.mock.calls.map((c) => String(c[0]))).toContain("get_game_page")
    );
  });

  it("keeps every tab without a PRO badge", () => {
    render(<ChooseGameScreen />);
    for (const name of ["Games", "Recent", "Servers", "Friends", "Follow", "Webview"]) {
      const tab = screen.getByRole("button", { name });
      expect(within(tab).queryByTestId("pro-badge")).toBeNull();
    }
  });
});
