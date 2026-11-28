import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../store", async () => (await import("../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../hooks/usePrompt", async () => (await import("../test-utils/promptMocks")).promptModuleMock());
// A build grátis: a aba Webview fica travada com o selo PRO.
vi.mock("../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { ChooseGameScreen, resetLaunchesPreparingForTests } from "./ChooseGameScreen";
import { makeAccount, setStore } from "../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeMap } from "../test-utils/tauriMocks";

const ALPHA = makeAccount({ UserID: 1001, Username: "alpha" });

beforeEach(() => {
  resetTauriMocks();
  resetLaunchesPreparingForTests();
  setStore({ accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA] });
});

afterEach(cleanup);

describe("Choose Game › Webview in the free build", () => {
  it("shows the tab with the PRO badge and a locked panel, never opening a webview", async () => {
    render(<ChooseGameScreen />);
    const tab = screen.getByRole("button", { name: /Webview/ });
    expect(within(tab).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(tab);
    expect(screen.getByTestId("pro-locked-webview")).toBeInTheDocument();
    expect(screen.queryByTestId("roblox-webview-viewport")).toBeNull();
    const asked = invokeMock.mock.calls.map((c) => String(c[0]));
    expect(asked.filter((cmd) => cmd.startsWith("roblox_web"))).toEqual([]);
  });

  it("keeps the selected accounts list as it was: no website picker or marker", async () => {
    const BRAVO = makeAccount({ UserID: 1002, Username: "bravo" });
    setStore({ accounts: [ALPHA, BRAVO], selectedIds: new Set([1001, 1002]), selectedAccounts: [ALPHA, BRAVO] });
    render(<ChooseGameScreen />);
    await userEvent.hover(screen.getByTestId("cg-accounts-trigger"));
    const list = await screen.findByTestId("cg-accounts-list");
    expect(within(list).queryByTitle("Use on the website")).toBeNull();
    expect(within(list).queryByRole("img", { name: "Signed in on the website" })).toBeNull();
    expect(within(list).getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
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

  it("keeps the free tabs without a PRO badge", () => {
    render(<ChooseGameScreen />);
    for (const name of ["Games", "Recent", "Servers", "Friends", "Follow"]) {
      const tab = screen.getByRole("button", { name });
      expect(within(tab).queryByTestId("pro-badge")).toBeNull();
    }
  });
});
