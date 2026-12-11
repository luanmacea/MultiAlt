import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { GamesTab, type GameSection } from "./GamesTab";
import { genreCache, genreCounts, universesToAsk } from "./gameGenres";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";
import type { GameEntry } from "./types";

const ACCOUNT = makeAccount({ UserID: 1001, Username: "alpha" });

function game(universeId: number, name = `Game ${universeId}`): GameEntry {
  return { placeId: universeId * 10, universeId, name, playerCount: 5, likeRatio: 90, iconUrl: null };
}

const GENRES: Record<string, string> = { "1": "Action", "2": "Action", "3": "Sports" };

function calls(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd);
}

async function renderGames() {
  setStore({ accounts: [ACCOUNT], selectedIds: new Set([1001]), selectedAccounts: [ACCOUNT] });
  render(
    <GamesTab onSelectGame={vi.fn()} onJoinGame={vi.fn()} addToast={vi.fn()} onAddFavorite={vi.fn()} />
  );
  await screen.findAllByText("Alpha Quest");
}

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  genreCache.clear();
  setInvokeHandler((cmd) => {
    if (cmd === "search_games") {
      return {
        sorts: [
          {
            sortId: "a",
            sortDisplayName: "Top",
            games: [
              { rootPlaceId: 10, universeId: 1, name: "Alpha Quest", playerCount: 10, totalUpVotes: 9, totalDownVotes: 1 },
              { rootPlaceId: 20, universeId: 2, name: "Beta Brawl", playerCount: 20 },
            ],
          },
          { sortId: "b", sortDisplayName: "Fun", games: [{ rootPlaceId: 30, universeId: 3, name: "Gamma Goal", playerCount: 30 }] },
        ],
      };
    }
    if (cmd === "get_game_genres") return GENRES;
    return null;
  });
});
afterEach(cleanup);

describe("Discover genre filter", () => {
  it("asks for genres only when the filter is opened, in one request", async () => {
    await renderGames();
    expect(calls("get_game_genres")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: /Genre/ }));
    await waitFor(() => expect(calls("get_game_genres")).toHaveLength(1));
    expect(calls("get_game_genres")[0][1]).toEqual({ universeIds: [1, 2, 3] });
    expect(await screen.findByRole("button", { name: "Action (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sports (1)" })).toBeInTheDocument();
  });

  it("filters the games by the chosen genre and clears it again", async () => {
    await renderGames();
    await userEvent.click(screen.getByRole("button", { name: /Genre/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Sports (1)" }));
    expect(screen.queryByText("Alpha Quest")).toBeNull();
    expect(screen.getAllByText("Gamma Goal").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: "Sports (1)" }));
    expect(screen.getAllByText("Alpha Quest").length).toBeGreaterThan(0);
  });

  it("does not ask again for genres it already knows", async () => {
    await renderGames();
    const toggle = screen.getByRole("button", { name: /Genre/ });
    await userEvent.click(toggle);
    await screen.findByRole("button", { name: "Action (2)" });
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    await screen.findByRole("button", { name: "Action (2)" });
    expect(calls("get_game_genres")).toHaveLength(1);
  });

  it("remembers games without a genre, so reopening does not ask for them again", async () => {
    setInvokeHandler((cmd) => {
      if (cmd === "search_games") {
        return { sorts: [{ sortId: "a", sortDisplayName: "Top", games: [
          { rootPlaceId: 10, universeId: 1, name: "Alpha Quest", playerCount: 10 },
          { rootPlaceId: 20, universeId: 2, name: "Beta Brawl", playerCount: 20 },
        ] }] };
      }
      if (cmd === "get_game_genres") return { "1": "Action" };
      return null;
    });
    await renderGames();
    const toggle = screen.getByRole("button", { name: /Genre/ });
    await userEvent.click(toggle);
    await screen.findByRole("button", { name: "Action (1)" });
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    await screen.findByRole("button", { name: "Action (1)" });
    expect(calls("get_game_genres")).toHaveLength(1);
  });

  it("does not start a second fetch loop when reopened while the first is still running", async () => {
    let release: (value: Record<string, string>) => void = () => {};
    const pending = new Promise<Record<string, string>>((resolve) => { release = resolve; });
    setInvokeHandler((cmd) => {
      if (cmd === "search_games") {
        return { sorts: [{ sortId: "a", sortDisplayName: "Top", games: [{ rootPlaceId: 10, universeId: 1, name: "Alpha Quest", playerCount: 10 }] }] };
      }
      if (cmd === "get_game_genres") return pending;
      return null;
    });
    await renderGames();
    const toggle = screen.getByRole("button", { name: /Genre/ });
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    expect(calls("get_game_genres")).toHaveLength(1);
    release({ "1": "Action" });
    await screen.findByRole("button", { name: "Action (1)" });
    expect(calls("get_game_genres")).toHaveLength(1);
  });
});

describe("Discover grid", () => {
  it("switches from shelves to one grid and remembers the choice", async () => {
    await renderGames();
    expect(screen.getByTestId("games-row-a")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(screen.queryByTestId("games-row-a")).toBeNull();
    expect(screen.getAllByText("Gamma Goal").length).toBeGreaterThan(0);
    expect(localStorage.getItem("ram.games.view")).toBe("grid");
    await userEvent.click(screen.getByRole("button", { name: "Shelves" }));
    expect(screen.getByTestId("games-row-a")).toBeInTheDocument();
  });

  it("shows the like percentage on each card", async () => {
    await renderGames();
    expect(screen.getByTitle("90% rating")).toBeInTheDocument();
  });
});

describe("genre helpers", () => {
  const sections = (ids: number[][]): GameSection[] =>
    ids.map((list, i) => ({ key: String(i), title: null, games: list.map((id) => game(id)) }));

  it("never asks for more than 100 games or 50 per block, and skips known and repeated ones", () => {
    const blocks = universesToAsk(sections([Array.from({ length: 130 }, (_, i) => i + 1), [1, 2]]), new Map([[3, "Action"]]));
    expect(blocks.map((b) => b.length)).toEqual([50, 50]);
    expect(blocks.flat()).not.toContain(3);
    expect(new Set(blocks.flat()).size).toBe(100);
  });

  it("counts genres, most common first, once per game", () => {
    const counts = genreCounts([game(1), game(2), game(3), game(3), game(4)], new Map([[1, "Action"], [2, "Action"], [3, "Sports"]]));
    expect(counts).toEqual([
      { genre: "Action", count: 2 },
      { genre: "Sports", count: 1 },
    ]);
  });
});
