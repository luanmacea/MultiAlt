import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());
// A build grátis: conferir os links VIP é PRO.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { FAVORITE_HOVER_OPEN_MS, FavoritesRail } from "./FavoritesRail";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import { HOVER_CLOSE_DELAY_MS } from "../ui/hoverClose";

const JAILBREAK = 606849621;

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  setInvokeHandler(() => null);
  localStorage.setItem(
    "ram_favorite_games",
    JSON.stringify([
      {
        placeId: JAILBREAK,
        name: "Jailbreak",
        iconUrl: null,
        addedAt: 0,
        vipServers: [{ id: "v1", name: "Squad", link: "https://www.roblox.com/share?code=abc&type=Server" }],
      },
    ])
  );
});

afterEach(cleanup);

describe("Favorites VIP links in the free build", () => {
  it("never checks the links, and the VIP list offers the PRO check instead", async () => {
    render(<FavoritesRail keyword="" addToast={vi.fn()} onJoinGame={vi.fn()} onJoinVip={vi.fn()} checkUserId={1001} />);
    await userEvent.click(await screen.findByRole("button", { name: /Jailbreak/ }));
    const popover = within(await screen.findByTestId(`favorite-popover-${JAILBREAK}`));

    expect(popover.queryByTestId("vip-link-recheck")).toBeNull();
    const locked = popover.getByTestId("vip-check-locked");
    expect(within(locked).getByTestId("pro-badge")).toBeInTheDocument();
    await userEvent.click(locked);
    expect(openUpgradeDialog).toHaveBeenCalledWith("vip_link_check");

    // O VIP continua com Join, editar e remover, como sempre.
    expect(popover.getByRole("button", { name: "Join Squad" })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 700));
    expect(invokeMock.mock.calls.filter((c) => c[0] === "check_vip_links")).toEqual([]);
  });
});

// Dono, 07/12/2026: nada fecha na hora em que o mouse sai; o respiro é o de todo o app.
describe("Favorites VIP balloon on hover", () => {
  it("closes only after the app's close delay, and entering the balloon keeps it open", async () => {
    render(<FavoritesRail keyword="" addToast={vi.fn()} onJoinGame={vi.fn()} onJoinVip={vi.fn()} checkUserId={1001} />);
    const card = await screen.findByRole("button", { name: /Jailbreak/ });
    vi.useFakeTimers();
    try {
      fireEvent.mouseEnter(card);
      act(() => vi.advanceTimersByTime(FAVORITE_HOVER_OPEN_MS + 10));
      const balloon = screen.getByTestId(`favorite-popover-${JAILBREAK}`);
      fireEvent.mouseLeave(card);
      act(() => vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS - 50));
      expect(screen.getByTestId(`favorite-popover-${JAILBREAK}`)).toBeInTheDocument();
      fireEvent.mouseEnter(balloon);
      act(() => vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS * 3));
      expect(screen.getByTestId(`favorite-popover-${JAILBREAK}`)).toBeInTheDocument();
      fireEvent.mouseLeave(balloon);
      act(() => vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS + 10));
      expect(screen.queryByTestId(`favorite-popover-${JAILBREAK}`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
