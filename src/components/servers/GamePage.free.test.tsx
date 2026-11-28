import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());
// A build grátis (14/11/2026): a página do jogo é desenho, então grátis, com os
// rostos dos cards e os servidores dos amigos (grátis também desde 14/11/2026).
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));
vi.mock("../../pro/upgradeDialogState", () => ({ openUpgradeDialog: vi.fn() }));

import { GamePage, type GamePageData } from "./GamePage";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { defaultSettings, makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import { clearGameIdentityCache } from "../../hooks/useGameIdentity";

const ALPHA = makeAccount({ UserID: 1001, Username: "alpha" });

const PAGE: GamePageData = {
  placeId: 606849621,
  universeId: 245662005,
  rootPlaceId: 606849620,
  name: "Jailbreak",
  description: "Rob the bank or catch the robbers.",
  creator: { id: 42, name: "Badimo", kind: "Group", verified: true, url: "https://www.roblox.com/communities/42" },
  playing: 5183,
  visits: 8_090_284_028,
  favorites: 18_696_007,
  maxPlayers: 30,
  genre: "Action",
  created: "2017-01-06T16:39:11.173Z",
  updated: "2026-11-05T17:24:50.635Z",
  upVotes: 90,
  downVotes: 10,
  iconUrl: "https://tr.rbxcdn.com/icon",
  media: ["https://tr.rbxcdn.com/m1"],
  links: [{ kind: "Discord", title: "Official Discord", url: "https://discord.gg/x" }],
  passes: [{ id: 1, name: "Crime Boss", price: 400, iconUrl: null, url: "https://www.roblox.com/game-pass/1" }],
  url: "https://www.roblox.com/games/606849620",
  missing: [],
};

function renderFree() {
  setInvokeMap({
    get_game_page: PAGE,
    game_page_open_link: null,
    start_server_scan: 3,
    stop_server_scan: null,
    get_server_regions: [],
    get_server_player_faces: [{ token: "T1", imageUrl: "https://tr.rbxcdn.com/t1" }],
    get_online_friends_for_accounts: [],
  });
  renderWithStore(
    <GamePage
      userIds={[1001]}
      placeId="606849621"
      setPlaceId={vi.fn()}
      launchAll={vi.fn(async () => ({ ok: true }))}
      onPlay={vi.fn()}
      onRandomServer={vi.fn()}
      onAddFavorite={vi.fn()}
      onPasteLink={vi.fn()}
    />,
    { accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA], settings: defaultSettings() }
  );
  emitTauriEvent("server-scan", {
    scanId: 3,
    placeId: 606849621,
    servers: [{ id: "job-a", playing: 9, maxPlayers: 12, playerTokens: ["T1"] }],
    scanned: 1,
    fitting: 1,
    done: true,
    stoppedAtLimit: false,
    error: null,
  });
}

const calls = (cmd: string) => invokeMock.mock.calls.filter((call) => call[0] === cmd);

beforeEach(() => {
  resetTauriMocks();
  clearGameIdentityCache();
  vi.mocked(openUpgradeDialog).mockClear();
});
afterEach(cleanup);

describe("Choose Game › Servers game page in the free build", () => {
  it("shows the game page: name, description, links, passes and server cards with faces", async () => {
    renderFree();
    expect(await screen.findByRole("heading", { name: "Jailbreak" })).toBeInTheDocument();
    expect(screen.getByText("Rob the bank or catch the robbers.")).toBeInTheDocument();
    expect(screen.getAllByTestId("game-page-link")).toHaveLength(1);
    expect(screen.getByText("Crime Boss")).toBeInTheDocument();
    const card = await screen.findByTestId("public-server-card");
    await waitFor(() => expect(card.querySelector('img[src="https://tr.rbxcdn.com/t1"]')).not.toBeNull());
    expect(calls("get_server_player_faces")).toHaveLength(1);
  });

  it("looks for the accounts' friends like the PRO build, with no lock or upgrade", async () => {
    renderFree();
    await screen.findByRole("heading", { name: "Jailbreak" });
    await waitFor(() => expect(calls("get_online_friends_for_accounts")).toHaveLength(1));
    expect(calls("get_online_friends_for_accounts")[0][1]).toMatchObject({ userIds: [1001] });
    expect(screen.queryByTestId("friend-servers-locked")).toBeNull();
    expect(screen.queryByRole("button", { name: "Unlock with PRO" })).toBeNull();
    expect(openUpgradeDialog).not.toHaveBeenCalled();
  });
});
