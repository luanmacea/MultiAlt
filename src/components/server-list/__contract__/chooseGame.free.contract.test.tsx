/**
 * B11 contract, free build: PRO surfaces of the Choose Game stay visible but
 * locked, and nothing PRO is ever called. The Webview tab is free since
 * 03/12/2026 (docs/gpl-rewrite/specs/B11-server-list.md, §12).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../store", async () => (await import("../../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../../hooks/usePrompt", async () => (await import("../../../test-utils/promptMocks")).promptModuleMock());
vi.mock("../../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { ChooseGameScreen, resetLaunchesPreparingForTests } from "../../ChooseGameScreen";
import { openUpgradeDialog } from "../../../pro/upgradeDialogState";
import { makeAccount, setStore } from "../../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../../test-utils/promptMocks";

const ALPHA = makeAccount({ UserID: 1001, Username: "alpha" });
const PLACE = 606849621;

function commands(): string[] {
  return invokeMock.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  resetLaunchesPreparingForTests();
  localStorage.clear();
  setInvokeHandler(() => null);
  setStore({ accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA] });
});

afterEach(cleanup);

describe("Choose Game in the free build", () => {
  it("opens the Webview tab like any free tab: no PRO badge, no lock, the website opens", async () => {
    setInvokeHandler((cmd) => (cmd === "get_presence" ? [] : null));
    render(<ChooseGameScreen />);
    const tab = screen.getByRole("button", { name: "Webview" });
    expect(within(tab).queryByTestId("pro-badge")).toBeNull();
    await userEvent.click(tab);
    expect(await screen.findByTestId("roblox-webview-viewport")).toBeInTheDocument();
    expect(screen.queryByTestId("pro-locked-webview")).toBeNull();
    await waitFor(() => expect(commands()).toContain("roblox_web_open"));
    await waitFor(() => expect(commands()).toContain("roblox_web_preload"), { timeout: 3000 });
  });

  it("offers the VIP link check locked, opening Plans, and never checks links", async () => {
    localStorage.setItem(
      "ram_favorite_games",
      JSON.stringify([
        { placeId: PLACE, name: "Jailbreak", iconUrl: null, addedAt: 1, vipServers: [{ id: "v1", name: "Squad", link: "vip:ABC" }] },
      ])
    );
    render(<ChooseGameScreen />);
    const row = within(await screen.findByTestId("games-row-favorites"));
    await userEvent.click(row.getByRole("button", { name: "Jailbreak" }));
    const popover = within(await screen.findByTestId(`favorite-popover-${PLACE}`));
    const locked = popover.getByTestId("vip-check-locked");
    expect(locked).toHaveTextContent("Check links");
    expect(within(locked).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(locked);
    expect(openUpgradeDialog).toHaveBeenCalledWith("vip_link_check");
    // The VIP itself keeps working.
    expect(popover.getByRole("button", { name: "Join Squad" })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 700));
    await waitFor(() => expect(commands()).not.toContain("check_vip_links"));
  });
});
