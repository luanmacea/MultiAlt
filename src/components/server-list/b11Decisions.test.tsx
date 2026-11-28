/**
 * The behaviour changes decided for the B11 rewrite
 * (docs/gpl-rewrite/specs/B11-server-list.md, §16): joining from the dialog
 * without exactly one account, the explicit join target, the page limit and
 * Stop of "Find player", the game name of a previous place, and the toast of
 * "Copy the Place ID" in the recent games.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
vi.mock("../../hooks/usePrompt", async () => (await import("../../test-utils/promptMocks")).promptModuleMock());

import { ServerListDialog } from "./ServerListDialog";
import { FIND_PLAYER_MAX_PAGES, ServersTab } from "./ServersTab";
import { RecentTab } from "./RecentTab";
import { saveRecentGames } from "./types";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../test-utils/tauriMocks";
import { resetPromptMocks } from "../../test-utils/promptMocks";
import { clearGameIdentityCache } from "../../hooks/useGameIdentity";

const ALPHA = makeAccount({ UserID: 1001, Username: "alpha" });
const BRAVO = makeAccount({ UserID: 1002, Username: "bravo" });
const PLACE = 606849621;

function calls(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1] as Record<string, unknown>);
}

let handler: (cmd: string, args: InvokeArgs) => unknown = () => null;

beforeEach(() => {
  resetTauriMocks();
  resetPromptMocks();
  clearGameIdentityCache();
  localStorage.clear();
  handler = () => null;
  setInvokeHandler((cmd, args) => handler(cmd, args));
});

afterEach(cleanup);

function typeJobAndJoin() {
  const field = screen.getByPlaceholderText("Job ID or private server link (optional)");
  fireEvent.change(field, { target: { value: "job-typed" } });
  fireEvent.keyDown(field, { key: "Enter" });
}

describe("D1 — joining from the dialog without exactly one account", () => {
  it("says no account is selected when none is", async () => {
    const store = setStore({ accounts: [ALPHA], selectedIds: new Set(), selectedAccounts: [], selectedAccount: null, placeId: String(PLACE) });
    render(<ServerListDialog open onClose={vi.fn()} />);
    typeJobAndJoin();
    await waitFor(() => expect(store.addToast).toHaveBeenCalledWith("Pick an account first"));
    expect(store.joinServer).not.toHaveBeenCalled();
    expect(store.setJobId).toHaveBeenLastCalledWith("job-typed");
  });

  it("fills the fields and explains the next step when several are selected", async () => {
    const store = setStore({
      accounts: [ALPHA, BRAVO],
      selectedIds: new Set([1001, 1002]),
      selectedAccounts: [ALPHA, BRAVO],
      selectedAccount: null,
      placeId: String(PLACE),
    });
    render(<ServerListDialog open onClose={vi.fn()} />);
    typeJobAndJoin();
    await waitFor(() =>
      expect(store.addToast).toHaveBeenCalledWith(expect.stringContaining("Select one account"), "info")
    );
    expect(store.joinServer).not.toHaveBeenCalled();
    expect(store.setJobId).toHaveBeenLastCalledWith("job-typed");
    expect(store.setPlaceId).toHaveBeenLastCalledWith(String(PLACE));
  });
});

describe("D2 — the dialog hands place and Job ID to the join explicitly", () => {
  it("passes the target instead of relying on the store fields just written", async () => {
    const store = setStore({ accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA], selectedAccount: ALPHA, placeId: String(PLACE) });
    render(<ServerListDialog open onClose={vi.fn()} />);
    typeJobAndJoin();
    await waitFor(() => expect(store.joinServer).toHaveBeenCalledTimes(1));
    expect((store.joinServer as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      1001,
      { placeId: String(PLACE), jobId: "job-typed" },
    ]);
  });
});

function renderServersTab(addToast = vi.fn(), placeId = String(PLACE)) {
  const view = render(
    <ServersTab
      placeId={placeId}
      setPlaceId={vi.fn()}
      onJoinServer={vi.fn()}
      addToast={addToast}
      userId={1001}
      refreshOnOpenSignal={0}
    />
  );
  return { addToast, ...view };
}

function findPlayerSetup(serversPage: (args: InvokeArgs) => unknown) {
  handler = (cmd, args) => {
    if (cmd === "lookup_user") return { id: 5, name: "Target" };
    if (cmd === "get_avatar_headshots") return [{ target_id: 5, image_url: "face.png" }];
    if (cmd === "batch_thumbnails") return [{ target_id: 0, image_url: "someone-else.png" }];
    if (cmd === "get_servers") return serversPage(args);
    return null;
  };
}

describe("D3 — Find player has a page limit and a Stop button", () => {
  it(`stops after ${FIND_PLAYER_MAX_PAGES} pages and says so`, async () => {
    findPlayerSetup(() => ({
      data: [{ id: "j", maxPlayers: 10, playing: 1, playerTokens: ["tok"], fps: 60, ping: 1, name: null, vipServerId: null, accessCode: null }],
      nextPageCursor: "more",
    }));
    const { addToast } = renderServersTab();
    fireEvent.change(screen.getByRole("textbox", { name: "Find player..." }), { target: { value: "Target" } });
    await userEvent.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringContaining("first 50 pages")));
    expect(calls("get_servers")).toHaveLength(FIND_PLAYER_MAX_PAGES);
  });

  it("Stop ends the search after the page in flight", async () => {
    let release: ((value: unknown) => void) | null = null;
    findPlayerSetup(() => new Promise((resolve) => (release = resolve)));
    renderServersTab();
    fireEvent.change(screen.getByRole("textbox", { name: "Find player..." }), { target: { value: "Target" } });
    await userEvent.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(release).not.toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    release!({ data: [], nextPageCursor: "more" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Find" })).toBeEnabled());
    expect(calls("get_servers")).toHaveLength(1);
  });
});

describe("D4 — the game name follows the place", () => {
  it("hides the previous place's name as soon as the place changes", async () => {
    handler = (cmd) => {
      if (cmd === "get_place_details") return [{ name: "Jailbreak" }];
      if (cmd === "get_servers") return { data: [], nextPageCursor: null };
      return null;
    };
    const { rerender } = renderServersTab();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Jailbreak")).toBeInTheDocument();
    rerender(
      <ServersTab placeId="123" setPlaceId={vi.fn()} onJoinServer={vi.fn()} addToast={vi.fn()} userId={1001} refreshOnOpenSignal={0} />
    );
    expect(screen.queryByText("Jailbreak")).toBeNull();
  });
});

describe("D6 — Copy the Place ID in the recent games", () => {
  it("confirms the copy with the same toast as the other lists", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    saveRecentGames([{ placeId: PLACE, name: "Jailbreak", iconUrl: "icon.png", lastPlayed: Date.now() }]);
    const addToast = vi.fn();
    render(<RecentTab onSelectGame={vi.fn()} onJoinGame={vi.fn()} maxRecent={8} userId={null} addToast={addToast} />);
    fireEvent.contextMenu(screen.getByText("Jailbreak"), { clientX: 5, clientY: 5 });
    const menu = within(await screen.findByTestId("game-context-menu"));
    await userEvent.click(menu.getByRole("button", { name: "Copy the Place ID" }));
    expect(writeText).toHaveBeenCalledWith(String(PLACE));
    expect(addToast).toHaveBeenCalledWith("Place ID copied");
  });
});
