import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHART_ROW_ICONS,
  ChartQueue,
  chartsCacheKey,
  chartsCacheIsFresh,
  defaultChartFilters,
  isRateLimited,
  loadChartFilters,
  parseChartPage,
  saveChartFilters,
} from "./discoverCharts";
import type { GameEntry } from "./types";

const convert = (raw: unknown[]): GameEntry[] =>
  (raw as { universeId: number; name: string }[]).map((g) => ({
    placeId: g.universeId * 10,
    universeId: g.universeId,
    name: g.name,
    playerCount: 1,
    likeRatio: null,
    iconUrl: null,
  }));

beforeEach(() => localStorage.clear());

describe("default device and country", () => {
  it("is the computer and the region of the system language", () => {
    expect(defaultChartFilters(["pt-BR", "en-US"])).toEqual({ device: "computer", country: "br" });
    expect(defaultChartFilters(["de-AT"])).toEqual({ device: "computer", country: "at" });
  });

  it("takes the first language that names a region", () => {
    expect(defaultChartFilters(["fr", "fr-CA"])).toEqual({ device: "computer", country: "ca" });
  });

  it("falls back to all locations without a usable region", () => {
    expect(defaultChartFilters([])).toEqual({ device: "computer", country: "all" });
    expect(defaultChartFilters(["es-419"])).toEqual({ device: "computer", country: "all" });
  });

  it("a picked device and country win over the default and are remembered", () => {
    expect(loadChartFilters(["pt-BR"])).toEqual({ device: "computer", country: "br" });
    saveChartFilters({ device: "console", country: "us" });
    expect(loadChartFilters(["pt-BR"])).toEqual({ device: "console", country: "us" });
  });

  it("ignores a stored value that is not a known device or country", () => {
    localStorage.setItem("ram.games.charts", JSON.stringify({ device: "toaster", country: "brazil" }));
    expect(loadChartFilters(["pt-BR"])).toEqual({ device: "computer", country: "br" });
  });
});

describe("cache key", () => {
  it("is one entry per device and country", () => {
    expect(chartsCacheKey({ device: "computer", country: "br" })).toBe("computer|br");
    expect(chartsCacheKey({ device: "computer", country: "us" })).not.toBe(chartsCacheKey({ device: "computer", country: "br" }));
    expect(chartsCacheKey({ device: "console", country: "br" })).not.toBe(chartsCacheKey({ device: "computer", country: "br" }));
  });

  it("is fresh for ten minutes", () => {
    expect(chartsCacheIsFresh({ loadedAt: 1_000 }, 1_000 + 9 * 60_000)).toBe(true);
    expect(chartsCacheIsFresh({ loadedAt: 1_000 }, 1_000 + 11 * 60_000)).toBe(false);
  });
});

describe("chart page", () => {
  const page = {
    sorts: [
      {
        sortId: "filters_v5",
        contentType: "Filters",
        filters: [
          { filterType: "device", selectedOptionId: "computer", filterOptions: [{ optionId: "all" }, { optionId: "computer" }, { optionId: "console" }] },
          {
            filterType: "country",
            selectedOptionId: "br",
            filterOptions: [
              { optionId: "all", optionDisplayName: "All Locations" },
              { optionId: "br", optionDisplayName: "Brazil" },
            ],
          },
        ],
      },
      {
        sortId: "top-trending",
        sortDisplayName: "Top Trending",
        contentType: "Games",
        topicLayoutData: { infoText: "Largest growth" },
        games: [{ universeId: 1, name: "One", genreL1: "Action" }, { universeId: 2, name: "Two", genreL1: "All" }],
      },
      { sortId: "top-playing-now", sortDisplayName: "Top Playing Now", subtitle: "Results for all devices and locations", contentType: "Games", games: [{ universeId: 3, name: "Three" }], nextPageToken: "n1" },
      { sortId: "fun-with-friends", sortDisplayName: "Fun with Friends", contentType: "Games" },
      { sortId: "ad", contentType: "Sponsored" },
    ],
    nextSortsPageToken: "page2",
  };

  it("keeps the rows in the API order, without the filters entry", () => {
    const parsed = parseChartPage(page, convert);
    expect(parsed.rows.map((r) => r.key)).toEqual(["top-trending", "top-playing-now", "fun-with-friends"]);
    expect(parsed.rows[0]).toMatchObject({ title: "Top Trending", info: "Largest growth", needsContent: false });
    expect(parsed.rows[1]).toMatchObject({ subtitle: "Results for all devices and locations", nextPageToken: "n1" });
    expect(parsed.nextSortsPageToken).toBe("page2");
  });

  it("a row that came without games asks for its content later", () => {
    const parsed = parseChartPage(page, convert);
    expect(parsed.rows[2]).toMatchObject({ key: "fun-with-friends", games: [], needsContent: true });
  });

  it("reads the device and country choices from the filters entry", () => {
    const parsed = parseChartPage(page, convert);
    expect(parsed.options?.devices).toEqual(["all", "computer", "console"]);
    expect(parsed.options?.countries).toEqual([
      { id: "all", name: "All Locations" },
      { id: "br", name: "Brazil" },
    ]);
  });

  it("brings the genre of each game along, leaving out the unclassified", () => {
    const parsed = parseChartPage(page, convert);
    expect([...parsed.genres.entries()]).toEqual([[1, "Action"]]);
  });

  it("a sort without a content type counts when it carries games", () => {
    const parsed = parseChartPage({ sorts: [{ sortId: "old", games: [{ universeId: 9, name: "Nine" }] }, { sortId: "x" }] }, convert);
    expect(parsed.rows.map((r) => r.key)).toEqual(["old"]);
  });

  it("an empty or broken page has no rows and no next page", () => {
    expect(parseChartPage(null, convert)).toMatchObject({ rows: [], nextSortsPageToken: null, options: null });
  });

  it("asks icons for only the first cards of a row", () => {
    expect(CHART_ROW_ICONS).toBeLessThanOrEqual(16);
  });
});

describe("request queue", () => {
  afterEach(() => vi.useRealTimers());

  it("runs at most two requests at a time", async () => {
    const queue = new ChartQueue({ concurrency: 2, sleep: () => Promise.resolve() });
    let running = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const task = () =>
      new Promise<void>((resolve) => {
        running += 1;
        peak = Math.max(peak, running);
        releases.push(() => {
          running -= 1;
          resolve();
        });
      });
    const all = Promise.all([queue.run(task), queue.run(task), queue.run(task), queue.run(task)]);
    await Promise.resolve();
    await Promise.resolve();
    expect(running).toBe(2);
    while (releases.length) {
      releases.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    await all;
    expect(peak).toBe(2);
  });

  it("recognizes a rate limit in the backend's error text", () => {
    expect(isRateLimited("Failed to get the charts (status 429)")).toBe(true);
    expect(isRateLimited(new Error("status 429"))).toBe(true);
    expect(isRateLimited("Failed to get the charts (status 500)")).toBe(false);
  });

  it("backs off on a 429, longer each time, then succeeds", async () => {
    const waits: number[] = [];
    const queue = new ChartQueue({ concurrency: 2, sleep: async (ms) => void waits.push(ms), delays: [2000, 4000, 8000] });
    let tries = 0;
    const result = await queue.run(async () => {
      tries += 1;
      if (tries < 3) throw "Failed to get the chart (status 429)";
      return "ok";
    });
    expect(result).toBe("ok");
    expect(waits).toEqual([2000, 4000]);
  });

  it("gives up after the last pause and keeps the error", async () => {
    const queue = new ChartQueue({ concurrency: 1, sleep: async () => {}, delays: [10, 20] });
    await expect(queue.run(async () => Promise.reject("status 429"))).rejects.toBe("status 429");
  });

  it("does not repeat other errors", async () => {
    let tries = 0;
    const queue = new ChartQueue({ concurrency: 1, sleep: async () => {} });
    await expect(
      queue.run(async () => {
        tries += 1;
        throw "status 500";
      })
    ).rejects.toBe("status 500");
    expect(tries).toBe(1);
  });

  it("holds the next requests while it backs off", async () => {
    let wake: () => void = () => {};
    const queue = new ChartQueue({ concurrency: 2, sleep: () => new Promise<void>((r) => (wake = r)), delays: [1000] });
    let first = 0;
    const a = queue.run(async () => {
      first += 1;
      if (first === 1) throw "status 429";
      return "a";
    });
    await new Promise((r) => setTimeout(r, 0));
    const started: string[] = [];
    const b = queue.run(async () => {
      started.push("b");
      return "b";
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual([]);
    wake();
    expect(await a).toBe("a");
    expect(await b).toBe("b");
  });
});
