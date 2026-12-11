import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
vi.mock("@tauri-apps/api/event", async () => (await import("../../test-utils/tauriMocks")).tauriEventMock());

import { GamePage, ratingPercent, type GamePageData } from "./GamePage";
import type { ServerRow } from "./ServersTab";
import type { AccountFriends, OnlineFriend } from "../../types";
import { defaultSettings, makeAccount, renderWithStore } from "../../test-utils/renderWithStore";
import { emitTauriEvent, invokeMock, resetTauriMocks, setInvokeMap } from "../../test-utils/tauriMocks";
import { clearGameIdentityCache } from "../../hooks/useGameIdentity";
import { loadFavorites, saveFavorites } from "../server-list/types";

const ALPHA = makeAccount({ UserID: 1001, Username: "alpha" });

function pageData(overrides: Partial<GamePageData> = {}): GamePageData {
  return {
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
    media: ["https://tr.rbxcdn.com/m1", "https://tr.rbxcdn.com/m2"],
    links: [
      { kind: "Group", title: "Badimo", url: "https://www.roblox.com/communities/42", iconUrl: "https://tr.rbxcdn.com/group" },
      { kind: "Discord", title: "Official Discord", url: "https://discord.gg/x" },
    ],
    passes: [
      { id: 1, name: "Crime Boss", price: 400, iconUrl: null, url: "https://www.roblox.com/game-pass/1" },
      { id: 2, name: "Legacy", price: null, iconUrl: null, url: "https://www.roblox.com/game-pass/2" },
    ],
    url: "https://www.roblox.com/games/606849620",
    missing: [],
    ...overrides,
  };
}

function servers(count: number): ServerRow[] {
  return Array.from({ length: count }, (_, i) => ({ id: `job-${i}`, playing: 5, maxPlayers: 30, ping: 40 }));
}

const launchAll = vi.fn(async () => ({ ok: true }));
const onPlay = vi.fn();
const onRandomServer = vi.fn();
const onAddFavorite = vi.fn();
const onPasteLink = vi.fn();
const onJoinVip = vi.fn();
const validateLink = vi.fn(async (_link: string): Promise<string | null> => null);

/** Os eventos de varredura atrasados; o fim do teste cancela os que não saíram. */
const scanTimers: ReturnType<typeof setTimeout>[] = [];

function renderPage(
  options: {
    placeId?: string;
    page?: GamePageData | (() => unknown);
    rows?: ServerRow[];
    /** Outros comandos (amigos, rostos, privados). */
    more?: Record<string, unknown>;
    joinByFollowing?: boolean;
  } = {}
) {
  const page = options.page ?? pageData();
  setInvokeMap({
    get_game_page: page,
    game_page_open_link: null,
    start_server_scan: 3,
    stop_server_scan: null,
    get_server_regions: [],
    ...options.more,
  });
  const settings = defaultSettings();
  if (options.joinByFollowing === false) settings.General = { ...settings.General, JoinFriendsByFollowing: "false" };
  const result = renderWithStore(
    <GamePage
      userIds={[1001]}
      placeId={options.placeId ?? "606849621"}
      setPlaceId={vi.fn()}
      launchAll={launchAll}
      onPlay={onPlay}
      onRandomServer={onRandomServer}
      onAddFavorite={onAddFavorite}
      onPasteLink={onPasteLink}
      onJoinVip={onJoinVip}
      validateLink={validateLink}
    />,
    { accounts: [ALPHA], selectedIds: new Set([1001]), selectedAccounts: [ALPHA], settings }
  );
  if (options.rows) {
    const rows = options.rows;
    // As linhas chegam depois da tela, como no app (e como com a máquina cheia): quem lê cedo demais falha sempre.
    scanTimers.push(setTimeout(() => emitTauriEvent("server-scan", {
      scanId: 3,
      placeId: 606849621,
      servers: rows,
      scanned: rows.length,
      fitting: rows.length,
      done: true,
      stoppedAtLimit: false,
      error: null,
    }), 150));
  }
  return result;
}

function callsFor(cmd: string) {
  return invokeMock.mock.calls.filter((call) => call[0] === cmd);
}

beforeEach(() => {
  resetTauriMocks();
  clearGameIdentityCache();
  for (const fn of [launchAll, onPlay, onRandomServer, onAddFavorite, onPasteLink, onJoinVip, validateLink]) fn.mockClear();
  localStorage.clear();
});

afterEach(() => {
  for (const timer of scanTimers.splice(0)) clearTimeout(timer);
  cleanup();
});

describe("GamePage — rating", () => {
  it("is the share of up votes, rounded, and nothing without votes", () => {
    expect(ratingPercent(90, 10)).toBe(90);
    expect(ratingPercent(2, 1)).toBe(67);
    expect(ratingPercent(0, 0)).toBeNull();
    expect(ratingPercent(null, null)).toBeNull();
  });
});

describe("GamePage — the game", () => {
  it("shows the game like on roblox.com: name, creator, numbers, description, links and passes", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { name: "Jailbreak" })).toBeInTheDocument();
    expect(callsFor("get_game_page")[0][1]).toMatchObject({ placeId: 606849621, userId: 1001 });
    expect(screen.getByText(/^By/).closest("p")).toHaveTextContent("By Badimo");
    expect(screen.getByText("90%")).toBeInTheDocument();
    expect(screen.getByText("Rob the bank or catch the robbers.")).toBeInTheDocument();
    expect(screen.getAllByTestId("game-page-link")).toHaveLength(2);
    expect(screen.getByText("R$ 400")).toBeInTheDocument();
    expect(screen.getByText("Not on sale")).toBeInTheDocument();
  });

  it("shows the group's own picture on its link and the generic icon when it is missing or broken", async () => {
    const { unmount } = renderPage();
    await screen.findByRole("heading", { name: "Jailbreak" });
    const pictures = screen.getAllByTestId("game-page-link-picture");
    expect(pictures).toHaveLength(1);
    expect(pictures[0]).toHaveAttribute("src", "https://tr.rbxcdn.com/group");
    fireEvent.error(pictures[0]);
    // Sob carga (o check inteiro em paralelo) a tela troca o ícone um instante depois: espera, não confere na hora.
    await waitFor(() => expect(screen.queryByTestId("game-page-link-picture")).toBeNull());
    unmount();
  });

  it("opens a link only through the backend, with the place it belongs to", async () => {
    const user = userEvent.setup();
    renderPage();
    const discord = await screen.findByText("Official Discord");
    await user.click(discord);
    expect(callsFor("game_page_open_link")[0][1]).toEqual({ placeId: 606849621, url: "https://discord.gg/x" });
  });

  it("plays the game's root place, like the Play of the game cards", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("heading", { name: "Jailbreak" });
    await user.click(screen.getByRole("button", { name: "Play" }));
    expect(onPlay).toHaveBeenCalledWith(606849620);
    await user.click(screen.getByRole("button", { name: /Random server/ }));
    expect(onRandomServer).toHaveBeenCalledWith(606849620);
  });

  it("says the game has no passes instead of an empty section", async () => {
    renderPage({ page: pageData({ passes: [] }) });
    expect(await screen.findByText("This game has no game passes.")).toBeInTheDocument();
  });

  /** Os servidores não dependem da página: sem ela, a lista e o Join continuam. */
  it("keeps the servers when the game details fail, with a way to try again", async () => {
    const user = userEvent.setup();
    renderPage({
      page: () => Promise.reject("Failed to read the game of place 606849621: status 500"),
      rows: servers(2),
    });
    expect(await screen.findByText(/Could not load this game's details/)).toBeInTheDocument();
    // As linhas chegam por evento, depois do texto de erro: espera elas, não só a tela.
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Join" })).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(callsFor("get_game_page").length).toBeGreaterThanOrEqual(2));
    const calls = callsFor("get_game_page");
    expect(calls[calls.length - 1][1]).toMatchObject({ refresh: true });
  });
});

describe("GamePage — servers", () => {
  it("lists the servers in the page and joins with every selected account", async () => {
    const user = userEvent.setup();
    renderPage({ rows: servers(3) });
    const section = await screen.findByRole("region", { name: "Servers" });
    // A região "Servers" aparece antes das linhas (elas chegam por evento): espera o Join, não a região.
    const joins = await within(section).findAllByRole("button", { name: "Join" });
    expect(joins).toHaveLength(3);
    await user.click(joins[0]);
    expect(launchAll).toHaveBeenCalledWith([1001], 606849621, "job-0", undefined);
  });

  /** A página rola inteira: 400 servidores de uma vez empurrariam tudo para longe. */
  it("shows the servers 30 at a time", async () => {
    const user = userEvent.setup();
    renderPage({ rows: servers(45) });
    await screen.findByRole("heading", { name: "Jailbreak" });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Join" })).toHaveLength(30));
    await user.click(screen.getByRole("button", { name: "Show more servers (15 left)" }));
    expect(screen.getAllByRole("button", { name: "Join" })).toHaveLength(45);
    expect(screen.queryByRole("button", { name: /Show more servers/ })).toBeNull();
  });
});

describe("GamePage — no place", () => {
  it("asks for a game and does not ask the backend for a page", () => {
    renderPage({ placeId: "" });
    expect(screen.getByText("Open a game")).toBeInTheDocument();
    expect(screen.getByLabelText("Place ID")).toBeInTheDocument();
    expect(callsFor("get_game_page")).toHaveLength(0);
  });

  it("does not look for friends without a game", async () => {
    renderPage({ placeId: "" });
    await new Promise((r) => setTimeout(r, 600));
    expect(callsFor("get_online_friends_for_accounts")).toHaveLength(0);
  });

  it("sends a join link to the Follow tab", async () => {
    const user = userEvent.setup();
    renderPage({ placeId: "" });
    await user.click(screen.getByRole("button", { name: /Paste a join link/ }));
    expect(onPasteLink).toHaveBeenCalled();
  });
});

function onlineFriend(userId: number, extra: Partial<OnlineFriend> = {}): OnlineFriend {
  return {
    userId,
    name: `friend${userId}`,
    displayName: `Friend ${userId}`,
    presenceType: 2,
    lastLocation: "Jailbreak",
    placeId: 606849621,
    rootPlaceId: 606849620,
    gameId: "job-1",
    ...extra,
  };
}

function friendsOf(...friends: OnlineFriend[]): AccountFriends[] {
  return [{ userId: 1001, friends, error: null }];
}

describe("GamePage — server cards", () => {
  it("shows each public server as a card: people, fill, ping, short ID and Join", async () => {
    renderPage({
      rows: [{ id: "b0a84f25-1c2d-4e5f-9a8b-7c6d5e4f3a2b", playing: 15, maxPlayers: 25, ping: 99 }],
    });
    const card = await screen.findByTestId("public-server-card");
    expect(card).toHaveTextContent("15 of 25 people max");
    expect(card).toHaveTextContent("10 free");
    expect(card).toHaveTextContent("99 ms");
    const id = within(card).getByRole("button", { name: "Copy the Job ID" });
    expect(id).toHaveTextContent("ID: b0a8-4f25");
    expect(id).toHaveAttribute("title", expect.stringContaining("b0a84f25-1c2d-4e5f-9a8b-7c6d5e4f3a2b"));
  });

  it("trades the player tokens of the cards on screen for faces, once, with +N for the rest", async () => {
    renderPage({
      rows: [
        { id: "job-a", playing: 9, maxPlayers: 12, playerTokens: ["T1", "T2", "T3", "T4", "T5", "T6"] },
        { id: "job-b", playing: 2, maxPlayers: 12, playerTokens: ["T7", "T1"] },
      ],
      more: {
        get_server_player_faces: [
          { token: "T1", imageUrl: "https://tr.rbxcdn.com/t1" },
          { token: "T7", imageUrl: "https://tr.rbxcdn.com/t7" },
        ],
      },
    });
    await waitFor(() => expect(callsFor("get_server_player_faces")).toHaveLength(1));
    // Cinco por card (o que cabe), sem repetir token.
    expect(callsFor("get_server_player_faces")[0][1]).toEqual({ tokens: ["T1", "T2", "T3", "T4", "T5", "T7"] });
    const [first] = await screen.findAllByTestId("public-server-card");
    await waitFor(() => expect(first.querySelector('img[src="https://tr.rbxcdn.com/t1"]')).not.toBeNull());
    expect(within(first).getByRole("img", { name: "4 more players" })).toHaveTextContent("+4");
  });

  it("shows a neutral people icon when the list sends no tokens, and asks for no faces", async () => {
    renderPage({ rows: servers(1) });
    const card = await screen.findByTestId("public-server-card");
    expect(card.querySelector('.srv-faces[data-empty="true"]')).not.toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    expect(callsFor("get_server_player_faces")).toHaveLength(0);
  });

  it("dims a server the batch does not fit and keeps its Join off", async () => {
    renderPage({ rows: [{ id: "job-full", playing: 30, maxPlayers: 30 }] });
    const card = await screen.findByTestId("public-server-card");
    expect(card).toHaveAttribute("data-dim", "true");
    expect(within(card).getByRole("button", { name: "Join" })).toBeDisabled();
  });

  it("shows the private servers as cards on the game page", async () => {
    const user = userEvent.setup();
    localStorage.setItem("ram_private_servers_open", "1");
    renderPage({
      rows: servers(1),
      more: {
        get_private_servers: {
          data: [
            {
              id: "p1",
              vipServerId: 7,
              accessCode: "code-7",
              name: "Squad farm",
              playing: 3,
              maxPlayers: 12,
              owner: { id: 1001, name: "alpha", displayName: "" },
            },
          ],
          nextPageCursor: null,
        },
      },
    });
    const card = await screen.findByTestId("private-server-card", {}, { timeout: 2000 });
    expect(card).toHaveTextContent("Squad farm");
    expect(card).toHaveTextContent("3 of 12 people max");
    await user.click(within(card).getByRole("button", { name: "Join" }));
    expect(launchAll).toHaveBeenCalledWith([1001], 606849621, "", undefined, { joinVip: true, linkCode: "code-7" });
    localStorage.removeItem("ram_private_servers_open");
  });
});

describe("GamePage — friends' servers", () => {
  it("groups the friends in this game by server, with names, faces and the player count from the list", async () => {
    renderPage({
      rows: [{ id: "job-1", playing: 8, maxPlayers: 30 }],
      more: {
        get_online_friends_for_accounts: friendsOf(
          onlineFriend(501, { displayName: "Ana" }),
          onlineFriend(502, { displayName: "Bob" }),
          onlineFriend(503, { placeId: 920587237, rootPlaceId: 920587237, gameId: "job-adopt" })
        ),
        batched_get_avatar_headshots: [{ targetId: 501, imageUrl: "https://tr.rbxcdn.com/ana", state: "Completed" }],
      },
    });
    const card = await screen.findByTestId("friend-server-card");
    expect(screen.getAllByTestId("friend-server-card")).toHaveLength(1);
    expect(card).toHaveTextContent("Ana, Bob");
    expect(card).toHaveTextContent("8 of 30 people max");
    await waitFor(() => expect(card.querySelector('img[src="https://tr.rbxcdn.com/ana"]')).not.toBeNull());
    expect(callsFor("get_online_friends_for_accounts")[0][1]).toMatchObject({ userIds: [1001] });
    // O card público do mesmo servidor diz que há amigos lá.
    expect(screen.getByTestId("public-server-card")).toHaveTextContent("2 friend(s) here");
  });

  it("joins a friend's server by following the friend, the default way", async () => {
    const user = userEvent.setup();
    renderPage({ rows: servers(1), more: { get_online_friends_for_accounts: friendsOf(onlineFriend(501)) } });
    const card = await screen.findByTestId("friend-server-card");
    await user.click(within(card).getByRole("button", { name: "Join" }));
    expect(launchAll).toHaveBeenCalledWith([1001], 606849621, "", undefined, { followUserId: 501 });
  });

  it("joins the exact server by Job ID when following is off", async () => {
    const user = userEvent.setup();
    renderPage({
      rows: servers(1),
      joinByFollowing: false,
      more: { get_online_friends_for_accounts: friendsOf(onlineFriend(501, { gameId: "job-friend" })) },
    });
    const card = await screen.findByTestId("friend-server-card");
    // Fora da lista varrida: o card não inventa o número de jogadores.
    expect(card).toHaveTextContent("player count unknown");
    await user.click(within(card).getByRole("button", { name: "Join" }));
    expect(launchAll).toHaveBeenCalledWith([1001], 606849621, "job-friend", undefined);
  });

  it("says when a friend's server is hidden and offers a random server instead", async () => {
    const user = userEvent.setup();
    renderPage({
      rows: servers(1),
      more: { get_online_friends_for_accounts: friendsOf(onlineFriend(501, { displayName: "Ana", gameId: null })) },
    });
    await screen.findByRole("heading", { name: "Jailbreak" });
    const card = await screen.findByTestId("friend-hidden-card");
    expect(card).toHaveTextContent("Ana");
    expect(card).toHaveTextContent("Server not visible");
    expect(screen.queryByTestId("friend-server-card")).toBeNull();
    await user.click(within(card).getByRole("button", { name: /Random server/ }));
    expect(onRandomServer).toHaveBeenCalledWith(606849620);
  });

  it("says no friend is in the game instead of an empty grid", async () => {
    renderPage({ rows: servers(1), more: { get_online_friends_for_accounts: friendsOf() } });
    expect(await screen.findByText("None of your accounts' friends are in this game right now.")).toBeInTheDocument();
  });
});

/**
 * Links VIP na página do jogo (dono, 28/11/2026: "não tem como eu cadastrar os links dos vip servers aqui"). A lista é
 * a mesma do favorito do jogo (o balão dos Favoritos), com a conferência de válido/inválido da PRO.
 */
describe("GamePage — saved VIP links", () => {
  it("adds a VIP link to a game that is not a favorite yet, and the game becomes a favorite with it", async () => {
    renderPage();
    const section = await screen.findByRole("region", { name: "Saved VIP links" });
    expect(within(section).getByText("Saving a link here also adds this game to your Favorites.")).toBeInTheDocument();
    await userEvent.click(within(section).getByRole("button", { name: "Add VIP Server" }));
    await userEvent.type(within(section).getByLabelText("Private server link or VIP code"), "https://www.roblox.com/share?code=abc123&type=Server");
    await userEvent.type(within(section).getByLabelText("Name for this server (optional)"), "Main");
    await userEvent.click(within(section).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(loadFavorites()).toHaveLength(1));
    // O nome pode chegar depois do link salvo (lento no CI): o favorito o recebe quando ele chega.
    await waitFor(() => expect(loadFavorites()[0].name).toBe("Jailbreak"));
    const fav = loadFavorites()[0];
    expect(fav.placeId).toBe(606849621);
    expect(fav.vipServers).toEqual([expect.objectContaining({ name: "Main", link: "https://www.roblox.com/share?code=abc123&type=Server" })]);
    expect(validateLink).toHaveBeenCalledWith("https://www.roblox.com/share?code=abc123&type=Server");
    expect(await within(section).findByText("Main")).toBeInTheDocument();
    expect(within(section).queryByText("Saving a link here also adds this game to your Favorites.")).not.toBeInTheDocument();
  });

  // CI do PR da 3.0.1 (29/11/2026): salvar o link antes de o nome do jogo chegar gravava o favorito com o número do
  // jogo no lugar do nome, e ficava assim. Quando o nome chega, o favorito ganha o nome (e o ícone, se faltava).
  it("a link saved before the game's name arrives gets the name when it comes", async () => {
    let release: (v: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => (release = resolve));
    renderPage({ page: () => pending });
    const section = await screen.findByRole("region", { name: "Saved VIP links" });
    await userEvent.click(within(section).getByRole("button", { name: "Add VIP Server" }));
    await userEvent.type(within(section).getByLabelText("Private server link or VIP code"), "vip:ABC");
    await userEvent.click(within(section).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(loadFavorites()).toHaveLength(1));
    expect(loadFavorites()[0].name).toBe("606849621");
    release(pageData());
    await waitFor(() => expect(loadFavorites()[0].name).toBe("Jailbreak"));
    expect(loadFavorites()[0].vipServers).toEqual([expect.objectContaining({ link: "vip:ABC" })]);
  });

  it("a favorite the person named is never renamed by the page", async () => {
    saveFavorites([{ placeId: 606849621, name: "My JB", iconUrl: null, addedAt: 1, vipServers: [] }]);
    renderPage();
    await screen.findByRole("heading", { name: "Jailbreak" });
    await screen.findByRole("region", { name: "Saved VIP links" });
    expect(loadFavorites()[0].name).toBe("My JB");
  });

  it("lists the VIP links saved in the game's favorite and joins one with the game", async () => {
    saveFavorites([
      { placeId: 606849621, name: "Jailbreak", iconUrl: null, addedAt: 1, vipServers: [{ id: "v1", name: "Grind", link: "vip:XYZ" }] },
    ]);
    renderPage();
    const section = await screen.findByRole("region", { name: "Saved VIP links" });
    expect(within(section).getByText("Grind")).toBeInTheDocument();
    // Só os links: o "Join Game" do balão não se repete aqui (a página já tem o Play).
    expect(within(section).queryByRole("button", { name: "Join Game" })).not.toBeInTheDocument();
    await userEvent.click(within(section).getByRole("button", { name: "Join Grind" }));
    expect(onJoinVip).toHaveBeenCalledWith(expect.objectContaining({ placeId: 606849621 }), expect.objectContaining({ id: "v1", link: "vip:XYZ" }));
  });

  it("keeps the links of another game out", async () => {
    saveFavorites([{ placeId: 1, name: "Other", iconUrl: null, addedAt: 1, vipServers: [{ id: "v9", name: "Elsewhere", link: "vip:A" }] }]);
    renderPage();
    const section = await screen.findByRole("region", { name: "Saved VIP links" });
    expect(within(section).queryByText("Elsewhere")).not.toBeInTheDocument();
  });
});
