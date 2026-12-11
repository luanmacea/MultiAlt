import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../store", async () => (await import("../../test-utils/renderWithStore")).storeModuleMock());
vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { GamesTab } from "./GamesTab";
import { genreCache } from "./gameGenres";
import { ChartQueue } from "./discoverCharts";
import { setChartQueueForTests } from "./useDiscoverCharts";
import { makeAccount, setStore } from "../../test-utils/renderWithStore";
import { invokeMock, resetTauriMocks, setInvokeHandler, type InvokeArgs } from "../../test-utils/tauriMocks";

const ACCOUNT = makeAccount({ UserID: 1001, Username: "alpha" });

/** IntersectionObserver de mentira: a linha só "aparece" quando o teste manda. */
class FakeObserver {
  static all: FakeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(readonly callback: IntersectionObserverCallback) {
    FakeObserver.all.push(this);
  }
  observe(el: Element) {
    this.targets.add(el);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
  }
  takeRecords() {
    return [];
  }
}

// Espera o observador estar ligado ao elemento antes de mostrá-lo: sob carga,
// o efeito que liga o `useOnVisible` roda depois do texto aparecer, e mostrar
// antes era um nada silencioso (o teste caía no prazo de 1 s; 08/12/2026).
async function reveal(el: Element) {
  await waitFor(() => expect(FakeObserver.all.some((io) => io.targets.has(el))).toBe(true));
  act(() => {
    for (const io of FakeObserver.all) {
      if (io.targets.has(el)) {
        io.callback(
          [{ isIntersecting: true, target: el } as unknown as IntersectionObserverEntry],
          io as unknown as IntersectionObserver
        );
      }
    }
  });
}

function rawGame(id: number, name = `Game ${id}`, genreL1?: string) {
  return { rootPlaceId: id * 10, universeId: id, name, playerCount: id * 100, totalUpVotes: 9, totalDownVotes: 1, genreL1 };
}

const FIRST_PAGE = {
  sorts: [
    {
      sortId: "filters_v5",
      contentType: "Filters",
      filters: [
        { filterType: "device", filterOptions: [{ optionId: "all" }, { optionId: "computer" }, { optionId: "console" }] },
        {
          filterType: "country",
          filterOptions: [
            { optionId: "all", optionDisplayName: "All Locations" },
            { optionId: "br", optionDisplayName: "Brazil" },
            { optionId: "us", optionDisplayName: "United States" },
          ],
        },
      ],
    },
    {
      sortId: "top-trending",
      sortDisplayName: "Top Trending",
      contentType: "Games",
      topicLayoutData: { infoText: "Largest growth this week" },
      games: Array.from({ length: 30 }, (_, i) => rawGame(i + 1, i === 0 ? "Alpha Quest" : undefined, i === 0 ? "Action" : undefined)),
    },
    { sortId: "fun-with-friends", sortDisplayName: "Fun with Friends", contentType: "Games" },
  ],
  nextSortsPageToken: "page-2",
};

const SECOND_PAGE = {
  sorts: [{ sortId: "top-rated", sortDisplayName: "Top Rated", contentType: "Games", games: [rawGame(500, "Rated Rumble")] }],
};

let handler: (cmd: string, args: InvokeArgs) => unknown;

function calls(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1] as Record<string, unknown>);
}

function renderCharts() {
  setStore({ accounts: [ACCOUNT], selectedIds: new Set([1001]), selectedAccounts: [ACCOUNT] });
  return render(
    <GamesTab charts onSelectGame={vi.fn()} onJoinGame={vi.fn()} addToast={vi.fn()} onAddFavorite={vi.fn()} />
  );
}

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  genreCache.clear();
  FakeObserver.all = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["pt-BR", "en-US"]);
  setChartQueueForTests(new ChartQueue({ concurrency: 2, sleep: async () => {}, delays: [0, 0] }));
  handler = (cmd, args) => {
    if (cmd === "get_discover_sorts") return args?.sortsPageToken === "page-2" ? SECOND_PAGE : FIRST_PAGE;
    if (cmd === "get_discover_sort_content") {
      return { sortId: args?.sortId, sortDisplayName: "Fun with Friends", contentType: "Games", games: [rawGame(900, "Friend Fest")] };
    }
    if (cmd === "batched_get_game_icon") return `icon-${args?.placeId}`;
    return null;
  };
  setInvokeHandler((cmd, args) => handler(cmd, args));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Discover as chart rows", () => {
  it("asks the charts for the computer and the system region, never the home search", async () => {
    renderCharts();
    expect(await screen.findByText("Top Trending")).toBeInTheDocument();
    const [first] = calls("get_discover_sorts");
    expect(first).toMatchObject({ device: "computer", country: "br" });
    expect(String(first.sessionId)).toMatch(/^[A-Za-z0-9-]+$/);
    expect(calls("search_games")).toHaveLength(0);
  });

  it("shows the rows in the API order, each with an arrow to its grid", async () => {
    renderCharts();
    await screen.findByText("Top Trending");
    const titles = screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent);
    expect(titles.indexOf("Top Trending")).toBeLessThan(titles.indexOf("Fun with Friends"));
    expect(screen.getByRole("button", { name: "Open Top Trending" })).toBeInTheDocument();
  });

  it("asks for a row's content only when that row reaches the screen", async () => {
    renderCharts();
    await screen.findByText("Fun with Friends");
    expect(calls("get_discover_sort_content")).toHaveLength(0);
    await reveal(screen.getByTestId("chart-row-fun-with-friends"));
    expect(await screen.findByText("Friend Fest")).toBeInTheDocument();
    const [content] = calls("get_discover_sort_content");
    expect(content).toMatchObject({ sortId: "fun-with-friends", device: "computer", country: "br" });
    expect(content.sessionId).toBe(calls("get_discover_sorts")[0].sessionId);
  });

  it("asks icons only for the rows on screen, a few cards each", async () => {
    renderCharts();
    await screen.findByText("Top Trending");
    expect(calls("batched_get_game_icon")).toHaveLength(0);
    await reveal(screen.getByTestId("chart-row-top-trending"));
    await waitFor(() => expect(calls("batched_get_game_icon").length).toBeGreaterThan(0));
    expect(calls("batched_get_game_icon").length).toBeLessThanOrEqual(12);
  });

  it("loads the next page of rows only when the end of the list is reached", async () => {
    renderCharts();
    await screen.findByText("Top Trending");
    expect(calls("get_discover_sorts")).toHaveLength(1);
    await reveal(screen.getByTestId("charts-more"));
    expect(await screen.findByText("Top Rated")).toBeInTheDocument();
    const next = calls("get_discover_sorts")[1];
    expect(next).toMatchObject({ sortsPageToken: "page-2", sessionId: calls("get_discover_sorts")[0].sessionId });
  });

  it("a game whose icon already came keeps it in rows that arrive later, without asking again", async () => {
    const base = handler;
    handler = (cmd, args) =>
      cmd === "get_discover_sorts" && args?.sortsPageToken === "page-2"
        ? { sorts: [{ sortId: "top-rated", sortDisplayName: "Top Rated", contentType: "Games", games: [rawGame(1, "Alpha Quest")] }] }
        : base(cmd, args);
    renderCharts();
    await screen.findByText("Top Trending");
    await reveal(screen.getByTestId("chart-row-top-trending"));
    await waitFor(() => expect(calls("batched_get_game_icon").some((c) => c.placeId === 10)).toBe(true));
    await waitFor(() => expect(document.querySelector('img[src="icon-10"]')).not.toBeNull());
    const asked = calls("batched_get_game_icon").length;
    await reveal(screen.getByTestId("charts-more"));
    await screen.findByText("Top Rated");
    await reveal(screen.getByTestId("chart-row-top-rated"));
    const row = screen.getByTestId("games-row-top-rated");
    await waitFor(() => expect(row.querySelector('img[src="icon-10"]')).not.toBeNull());
    expect(calls("batched_get_game_icon")).toHaveLength(asked);
  });

  it("a row that fails shows the error inside it, the rest of the page stays", async () => {
    let fail = true;
    const base = handler;
    handler = (cmd, args) => {
      if (cmd === "get_discover_sort_content" && fail) throw "Failed to get the chart (status 500)";
      return base(cmd, args);
    };
    renderCharts();
    await screen.findByText("Fun with Friends");
    await reveal(screen.getByTestId("chart-row-fun-with-friends"));
    const row = within(screen.getByTestId("chart-row-fun-with-friends"));
    expect(await row.findByText(/status 500/)).toBeInTheDocument();
    expect(screen.getAllByText("Alpha Quest").length).toBeGreaterThan(0);
    fail = false;
    await userEvent.click(row.getByRole("button", { name: "Retry" }));
    expect(await row.findByText("Friend Fest")).toBeInTheDocument();
  });

  it("a row that keeps getting 429 waits and then loads", async () => {
    let tries = 0;
    const base = handler;
    handler = (cmd, args) => {
      if (cmd === "get_discover_sort_content" && tries++ < 2) throw "Failed to get the chart (status 429)";
      return base(cmd, args);
    };
    renderCharts();
    await screen.findByText("Fun with Friends");
    await reveal(screen.getByTestId("chart-row-fun-with-friends"));
    expect(await screen.findByText("Friend Fest")).toBeInTheDocument();
    expect(calls("get_discover_sort_content")).toHaveLength(3);
  });

  it("keeps what it loaded per device and country", async () => {
    const view = renderCharts();
    await screen.findByText("Top Trending");
    view.unmount();
    renderCharts();
    await screen.findByText("Top Trending");
    expect(calls("get_discover_sorts")).toHaveLength(1);
  });

  it("the country picker asks again for that country and remembers it", async () => {
    renderCharts();
    await screen.findByText("Top Trending");
    await userEvent.click(screen.getByRole("button", { name: "Country" }));
    await userEvent.click(await screen.findByRole("button", { name: /United States|Estados Unidos/ }));
    await waitFor(() => expect(calls("get_discover_sorts").some((c) => c.country === "us")).toBe(true));
    expect(JSON.parse(localStorage.getItem("ram.games.charts") ?? "{}")).toMatchObject({ device: "computer", country: "us" });
  });

  it("the arrow opens the grid of that row with all its games, and Back returns", async () => {
    renderCharts();
    await screen.findByText("Top Trending");
    const rail = within(screen.getByTestId("games-row-top-trending"));
    expect(rail.queryByText("Game 30")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open Top Trending" }));
    expect(await screen.findByText("Game 30")).toBeInTheDocument();
    expect(screen.queryByText("Fun with Friends")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Back to Discover" }));
    expect(await screen.findByText("Fun with Friends")).toBeInTheDocument();
  });

  it("the genre the charts already sent fills the genre filter without a request", async () => {
    renderCharts();
    await screen.findByText("Top Trending");
    expect(genreCache.get(1)).toBe("Action");
  });

  it("a search leaves the charts, and clearing it shows them again", async () => {
    handler = ((base) => (cmd: string, args: InvokeArgs) =>
      cmd === "search_games" ? { searchResults: [{ contents: [{ contentType: "Game", ...rawGame(77, "Searched Saga") }] }] } : base(cmd, args))(handler);
    renderCharts();
    await screen.findByText("Top Trending");
    const field = screen.getByRole("textbox", { name: "Search games..." });
    await userEvent.type(field, "saga");
    expect(await screen.findByText("Searched Saga")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Country" })).toBeNull();
    await userEvent.clear(field);
    expect(await screen.findByText("Top Trending")).toBeInTheDocument();
  });
});
