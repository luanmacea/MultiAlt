import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Eye, LayoutGrid, Rows3, Search, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";
import { tr, useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { SessionCache } from "../../utils/sessionCache";
import { compactNumber } from "../../utils/compactNumber";
import { CardRail } from "../ui/CardRail";
import { GAME_CARD_GRID, GameCard, GameCardSkeleton } from "./GameCard";
import {
  browseServersIcon,
  favoriteIcon,
  hideGameIcon,
  joinGameIcon,
  randomServerIcon,
  type GameRowAction,
} from "./GameRowActions";
import { GameContextMenu } from "./GameContextMenu";
import { hideGame, loadHiddenGames, unhideAllGames } from "./hiddenGames";
import { genreCache, genreCounts, loadGenreView, saveGenreView, universesToAsk, type GamesView } from "./gameGenres";
import type { GameEntry } from "./types";
import { Select } from "../ui/Select";
import {
  CHART_DEVICES,
  CHART_ROW_CARDS,
  CHART_ROW_ICONS,
  countryLabel,
  loadChartFilters,
  saveChartFilters,
  type ChartFilters,
} from "./discoverCharts";
import { useDiscoverCharts } from "./useDiscoverCharts";
import { DiscoverChartRow, DiscoverChartsMore } from "./DiscoverChartRow";

/** One shelf of games: a Roblox "sort" on the front page, or the search results. */
export interface GameSection {
  key: string;
  title: string | null;
  games: GameEntry[];
}

export interface GamesTabProps {
  onSelectGame: (placeId: number, name: string, iconUrl: string | null) => void;
  onJoinGame: (placeId: number) => void;
  addToast: (msg: string) => void;
  onAddFavorite: (game: GameEntry) => void;
  onBrowseServers?: (placeId: number, name?: string) => void;
  onBotting?: (placeId: number) => void;
  onScripts?: (placeId: number) => void;
  /** Card action that launches into a random server; without it the action is not offered. */
  onRandomServer?: (placeId: number) => void;
  /** Drawn above the shelves at all times (the Choose Game puts the favorites there). */
  renderTop?: (keyword: string) => ReactNode;
  /**
   * Sem busca, mostra as fileiras da página Charts do Roblox (com aparelho e
   * país) em vez das prateleiras da página inicial. A Choose Game liga; o
   * diálogo Server List segue com as prateleiras de antes.
   */
  charts?: boolean;
}

/** Quantos ícones a grade de uma fileira pede de uma vez. */
const FOCUSED_ICONS = 48;

/** Wait after the last keystroke before searching. */
const SEARCH_DEBOUNCE_MS = 400;
/** How many games at the start of every shelf get their icon first. */
const SHELF_HEAD = 6;
const SKELETON_COUNT = 12;

/**
 * Which places to ask an icon for, in order: the first few games of every
 * shelf (what is on screen), then the rest. Skips invalid places, games that
 * already have an icon and repeats; stops at `budget`.
 */
export function iconRequestOrder(sections: GameSection[], budget = 48): number[] {
  const order: number[] = [];
  const seen = new Set<number>();
  const consider = (game: GameEntry) => {
    if (order.length >= budget) return;
    if (!(game.placeId > 0) || game.iconUrl || seen.has(game.placeId)) return;
    seen.add(game.placeId);
    order.push(game.placeId);
  };
  for (const section of sections) section.games.slice(0, SHELF_HEAD).forEach(consider);
  for (const section of sections) section.games.slice(SHELF_HEAD).forEach(consider);
  return order;
}

/** The last list this session showed and the search that produced it. */
const lastShown = new SessionCache<{ keyword: string; sections: GameSection[] }>(1);
const LAST = "games";

type RawGame = {
  rootPlaceId?: number;
  placeId?: number;
  universeId?: number;
  contentId?: number;
  name?: string;
  playerCount?: number;
  totalUpVotes?: number;
  totalDownVotes?: number;
  contentType?: string;
};

type RawSearch = {
  searchResults?: { contents?: RawGame[] }[];
  sorts?: { sortId?: string; token?: string; sortDisplayName?: string; games?: RawGame[] }[];
};

/** Builds a shelf out of raw API games: valid ones only, no universe twice, known icons kept. */
function toShelf(raw: RawGame[], knownIcons: Map<number, string>): GameEntry[] {
  const shelf: GameEntry[] = [];
  const taken = new Set<string>();
  for (const item of raw) {
    const placeId = item.rootPlaceId || item.placeId || 0;
    const universeId = item.universeId || item.contentId || 0;
    if (!universeId && !placeId) continue;
    const identity = universeId ? `u${universeId}` : `p${placeId}`;
    if (taken.has(identity)) continue;
    taken.add(identity);
    const up = item.totalUpVotes ?? 0;
    const down = item.totalDownVotes ?? 0;
    shelf.push({
      placeId,
      universeId,
      name: item.name || tr("Unknown"),
      playerCount: item.playerCount || 0,
      likeRatio: up > 0 ? Math.round((up / (up + down)) * 100) : null,
      iconUrl: knownIcons.get(placeId) ?? null,
    });
  }
  return shelf;
}

function shelvesFrom(response: RawSearch | null, keyword: string, knownIcons: Map<number, string>): GameSection[] {
  if (keyword) {
    const contents: RawGame[] = [];
    for (const group of response?.searchResults ?? []) {
      for (const item of group.contents ?? []) if (item.contentType === "Game") contents.push(item);
    }
    return [{ key: "search", title: null, games: toShelf(contents, knownIcons) }];
  }
  const shelves: GameSection[] = [];
  (response?.sorts ?? []).forEach((sort, index) => {
    if (!Array.isArray(sort.games)) return;
    const games = toShelf(sort.games, knownIcons);
    if (games.length === 0) return;
    const title = (sort.sortDisplayName ?? "").trim();
    shelves.push({ key: sort.sortId || sort.token || String(index), title: title || null, games });
  });
  return shelves;
}

function iconsOf(sections: GameSection[]): Map<number, string> {
  const icons = new Map<number, string>();
  for (const section of sections) for (const game of section.games) if (game.iconUrl) icons.set(game.placeId, game.iconUrl);
  return icons;
}

/**
 * The game browser of the Server List dialog and of the Choose Game screen:
 * Roblox's front-page shelves, or the results of a search. Coming back to it
 * shows the last list at once and refreshes it in the background.
 */
export function GamesTab({
  onSelectGame,
  onJoinGame,
  addToast,
  onAddFavorite,
  onBrowseServers,
  onBotting,
  onScripts,
  onRandomServer,
  renderTop,
  charts = false,
}: GamesTabProps) {
  const t = useTr();
  const language = useTranslation().i18n.language || "en";
  const store = useStore();
  const remembered = lastShown.get(LAST);
  const [keyword, setKeyword] = useState(remembered?.keyword ?? "");
  const [sections, setSections] = useState<GameSection[]>(remembered?.sections ?? []);
  const [loading, setLoading] = useState(true);
  const [hidden, setHidden] = useState<Set<number>>(() => loadHiddenGames());
  const [menu, setMenu] = useState<{ x: number; y: number; game: GameEntry } | null>(null);
  const [view, setView] = useState<GamesView>(() => loadGenreView());
  // O gênero só é pedido quando a pessoa abre o filtro (no máximo 2 pedidos, um depois do outro).
  const [genres, setGenres] = useState<Map<number, string>>(() => new Map(genreCache));
  const [genreOpen, setGenreOpen] = useState(false);
  const [genreLoading, setGenreLoading] = useState(false);
  const [genreFilter, setGenreFilter] = useState<string | null>(null);

  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  const searchSeq = useRef(0);
  const genreFetching = useRef(false);
  // A busca e os ícones vão em nome da conta escolhida: só o id sai daqui, o
  // cookie dela o backend lê do store.
  const iconUserId = store.selectedAccount?.UserID || null;
  const accountRef = useRef({ iconUserId });
  accountRef.current = { iconUserId };
  const toastRef = useRef(addToast);
  toastRef.current = addToast;

  const chartsMode = charts && keyword.trim() === "";
  const [chartFilters, setChartFilters] = useState<ChartFilters>(() => loadChartFilters());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const chart = useDiscoverCharts({
    enabled: chartsMode,
    filters: chartFilters,
    iconUserId,
    convert: (raw) => toShelf(raw as RawGame[], new Map()),
    onGenres: (found) => {
      if (found.size === 0) return;
      for (const [id, genre] of found) genreCache.set(id, genre);
      setGenres(new Map(genreCache));
    },
  });
  const chartsOptions = chart.options;
  // País que o Roblox não oferece (região do sistema fora da lista): todos os lugares.
  useEffect(() => {
    if (!chartsOptions || chartsOptions.countries.length === 0) return;
    if (!chartsOptions.countries.some((c) => c.id === chartFilters.country)) {
      setChartFilters((prev) => ({ ...prev, country: "all" }));
    }
  }, [chartsOptions, chartFilters.country]);

  function pickChartFilters(next: ChartFilters) {
    setChartFilters(next);
    saveChartFilters(next);
    setFocusKey(null);
    setGenreFilter(null);
  }

  /** Keeps the shown list and the session cache in step. */
  function show(next: GameSection[], forKeyword: string) {
    setSections(next);
    lastShown.set(LAST, { keyword: forKeyword, sections: next });
  }

  async function fetchIcons(seq: number, shelves: GameSection[], forKeyword: string) {
    const wanted = iconRequestOrder(shelves);
    await Promise.all(
      wanted.map(async (placeId) => {
        let url: string | null = null;
        try {
          url = await invoke<string | null>("batched_get_game_icon", {
            placeId,
            userId: accountRef.current.iconUserId,
          });
        } catch {
          url = null;
        }
        if (!url || seq !== searchSeq.current) return;
        const withIcon = sectionsRef.current.map((section) => ({
          ...section,
          games: section.games.map((g) => (g.placeId === placeId && !g.iconUrl ? { ...g, iconUrl: url } : g)),
        }));
        sectionsRef.current = withIcon;
        show(withIcon, forKeyword);
      })
    );
  }

  async function runSearch(text: string) {
    const seq = ++searchSeq.current;
    setLoading(true);
    try {
      const response = await invoke<RawSearch | null>("search_games", {
        userId: accountRef.current.iconUserId,
        keyword: text,
        start: 0,
      });
      if (seq !== searchSeq.current) return;
      const shelves = shelvesFrom(response, text, iconsOf(sectionsRef.current));
      sectionsRef.current = shelves;
      show(shelves, text);
      // Lista nova: o filtro de gênero da lista velha não vale mais.
      setGenreFilter(null);
      setGenreOpen(false);
      setLoading(false);
      void fetchIcons(seq, shelves, text);
    } catch (e) {
      if (seq !== searchSeq.current) return;
      setLoading(false);
      toastRef.current(tr("The search failed: {{error}}", { error: String(e) }));
    }
  }

  // Mount: ask again (in the background when a list is already showing).
  const mounted = useRef(false);
  useEffect(() => {
    if (charts && keyword.trim() === "") {
      // As fileiras da Charts vêm do useDiscoverCharts; a busca velha some.
      mounted.current = true;
      searchSeq.current += 1;
      setLoading(false);
      return;
    }
    if (!mounted.current) {
      mounted.current = true;
      void runSearch(keyword);
      return;
    }
    const timer = setTimeout(() => void runSearch(keyword), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword]);

  // A search that is still in flight is dropped when the tab goes away.
  useEffect(
    () => () => {
      searchSeq.current += 1;
    },
    []
  );

  async function openGenres() {
    if (genreOpen) {
      setGenreOpen(false);
      setGenreFilter(null);
      return;
    }
    setGenreOpen(true);
    const seq = searchSeq.current;
    const universeIds = universesToAsk(genreSourceRef.current, genreCache);
    if (universeIds.length === 0 || genreFetching.current) return;
    genreFetching.current = true;
    setGenreLoading(true);
    try {
      for (const block of universeIds) {
        const found = await invoke<Record<string, string>>("get_game_genres", { universeIds: block });
        if (seq !== searchSeq.current) return;
        for (const [id, genre] of Object.entries(found ?? {})) genreCache.set(Number(id), genre);
        // Quem não veio na resposta não tem gênero: guarda vazio para não pedir de novo.
        for (const id of block) if (!genreCache.has(id)) genreCache.set(id, "");
        setGenres(new Map(genreCache));
      }
    } catch (e) {
      toastRef.current(tr("Could not load the genres: {{error}}", { error: String(e) }));
    } finally {
      genreFetching.current = false;
      setGenreLoading(false);
    }
  }

  const chartRows = chartsMode ? chart.rows : [];
  const focusedRow = chartsMode && focusKey ? chartRows.find((row) => row.key === focusKey) ?? null : null;
  const baseSections: GameSection[] = chartsMode
    ? (focusedRow ? [focusedRow] : chartRows).map((row) => ({ key: row.key, title: row.title, games: row.games }))
    : sections;
  const busy = chartsMode ? chart.loading : loading;
  const genreSourceRef = useRef(baseSections);
  genreSourceRef.current = baseSections;

  const allGames = baseSections.flatMap((section) => section.games.filter((g) => !hidden.has(g.placeId)));
  const genreChips = genreOpen ? genreCounts(allGames, genres) : [];
  const genreMatches = (game: GameEntry) =>
    !genreFilter || genres.get(game.universeId ?? 0) === genreFilter;

  const shown = baseSections
    .map((section) => ({
      ...section,
      games: section.games.filter((g) => !hidden.has(g.placeId) && genreMatches(g)),
    }))
    .filter((section) => section.games.length > 0);
  const hiddenHere = new Set<number>();
  for (const section of baseSections) for (const game of section.games) if (hidden.has(game.placeId)) hiddenHere.add(game.placeId);
  const asShelves = !focusedRow && view !== "grid" && (shown.length > 1 || shown.some((section) => section.title !== null));
  const gridGames: GameEntry[] = [];
  {
    const seenGames = new Set<string>();
    for (const section of shown) {
      for (const game of section.games) {
        const identity = game.universeId ? `u${game.universeId}` : `p${game.placeId}`;
        if (seenGames.has(identity)) continue;
        seenGames.add(identity);
        gridGames.push(game);
      }
    }
  }

  function actionsFor(game: GameEntry): GameRowAction[] {
    const actions: GameRowAction[] = [
      { key: "join", primary: true, label: t("Join Game"), icon: joinGameIcon, onClick: () => onJoinGame(game.placeId) },
      { key: "favorite", label: t("Favorite"), icon: favoriteIcon, onClick: () => onAddFavorite(game) },
      {
        key: "hide",
        label: t("Hide game"),
        icon: hideGameIcon,
        onClick: () => {
          setHidden(hideGame(game.placeId));
          addToast(t("Hidden from Games: {{name}}", { name: game.name }));
        },
      },
    ];
    if (onRandomServer) {
      actions.push({
        key: "random",
        label: t("Random server"),
        icon: randomServerIcon,
        onClick: () => onRandomServer(game.placeId),
      });
    }
    if (onBrowseServers) {
      actions.push({
        key: "servers",
        label: t("Browse servers"),
        icon: browseServersIcon,
        onClick: () => onBrowseServers(game.placeId, game.name),
      });
    }
    return actions;
  }

  function card(game: GameEntry, variant: "rail" | "grid") {
    return (
      <GameCard
        key={`${game.universeId ?? 0}-${game.placeId}`}
        variant={variant}
        placeId={game.placeId}
        name={game.name}
        iconUrl={game.iconUrl}
        subtitle={
          <>
            {game.likeRatio !== null && (
              <span title={t("{{percent}}% rating", { percent: game.likeRatio })}>{game.likeRatio}%</span>
            )}
            <span title={`${game.playerCount.toLocaleString()} ${t("playing")}`}>{compactNumber(game.playerCount)}</span>
            {genreOpen && genres.get(game.universeId ?? 0) && <span>{genres.get(game.universeId ?? 0)}</span>}
          </>
        }
        onOpen={() => onSelectGame(game.placeId, game.name, game.iconUrl)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, game });
        }}
        actions={actionsFor(game)}
      />
    );
  }

  const { ensureIcons, loadRow } = chart;
  // A grade de uma fileira: pede o conteúdo se ela veio vazia e os ícones dos primeiros.
  useEffect(() => {
    if (!focusedRow) return;
    if (focusedRow.needsContent) loadRow(focusedRow.key);
    ensureIcons(focusedRow.games.slice(0, FOCUSED_ICONS));
  }, [focusedRow, ensureIcons, loadRow]);
  // Grade de tudo (botão Grid): os ícones dos primeiros jogos já carregados.
  const gridHead = chartsMode && !focusedRow && view === "grid" ? gridGames.slice(0, FOCUSED_ICONS) : null;
  const gridHeadKey = gridHead ? gridHead.map((g) => g.placeId).join(",") : "";
  const gridHeadRef = useRef(gridHead);
  gridHeadRef.current = gridHead;
  useEffect(() => {
    if (gridHeadRef.current) ensureIcons(gridHeadRef.current);
  }, [gridHeadKey, ensureIcons]);

  let body: ReactNode;
  if (chartsMode && chart.error && chartRows.length === 0) {
    body = (
      <div className="gl-chart-error" role="alert">
        <span className="min-w-0 truncate" title={chart.error}>
          {t("Could not load the charts: {{error}}", { error: chart.error })}
        </span>
        <button type="button" className="gl-text-btn" onClick={chart.reload}>
          {t("Retry")}
        </button>
      </div>
    );
  } else if (chartsMode && !focusedRow && view !== "grid" && chartRows.length > 0) {
    body = (
      <div className="gl-section gl-shelf">
        {chartRows.map((row) => {
          const games = row.games.filter((g) => !hidden.has(g.placeId) && genreMatches(g));
          // Com filtro de gênero, fileira sem nenhum jogo daquele gênero some.
          if (genreFilter && games.length === 0 && !row.needsContent) return null;
          return (
            <DiscoverChartRow
              key={row.key}
              row={row}
              cards={games.slice(0, CHART_ROW_CARDS).map((game) => card(game, "rail"))}
              loading={chart.rowLoading.has(row.key)}
              error={chart.rowErrors.get(row.key) ?? null}
              onVisible={() => {
                if (row.needsContent) chart.loadRow(row.key);
                chart.ensureIcons(row.games.slice(0, CHART_ROW_ICONS));
              }}
              onOpen={() => setFocusKey(row.key)}
              onRetry={() => chart.loadRow(row.key)}
            />
          );
        })}
      </div>
    );
  } else if (shown.length === 0 && busy && hiddenHere.size === 0) {
    body = (
      <div className={GAME_CARD_GRID} aria-busy="true">
        {Array.from({ length: SKELETON_COUNT }, (_, i) => (
          <GameCardSkeleton key={i} />
        ))}
      </div>
    );
  } else if (shown.length === 0) {
    body = busy ? null : <p className="gl-empty-text">{t("No game matches")}</p>;
  } else if (asShelves) {
    body = (
      <div className="gl-section gl-shelf">
        {shown.map((section) => (
          <CardRail key={section.key} testId={`games-row-${section.key}`} title={section.title ?? t("Games")}>
            {section.games.map((game) => card(game, "rail"))}
          </CardRail>
        ))}
      </div>
    );
  } else {
    body = <div className={GAME_CARD_GRID}>{gridGames.map((game) => card(game, "grid"))}</div>;
  }

  return (
    <div className="gl-tab">
      <div className="gl-toolbar">
        <label className="gl-search min-w-0">
          <Search size={14} strokeWidth={1.8} aria-hidden="true" className="gl-search-icon" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setFocusKey(null);
            }}
            placeholder={t("Search games...")}
            aria-label={t("Search games...")}
            className="ui-field gl-search-field"
            spellCheck={false}
          />
        </label>
        {((!chartsMode && loading) || (chartsMode && chart.updating)) && shown.length > 0 && (
          <span data-testid="games-updating" className="gl-updating" role="status">
            {t("Updating...")}
          </span>
        )}
        {chartsMode && (
          <>
            <Select
              className="gl-chart-filter"
              ariaLabel={t("Device")}
              value={chartFilters.device}
              options={(chart.options?.devices.length ? chart.options.devices : [...CHART_DEVICES]).map((id) => ({
                value: id,
                label: deviceLabel(id, t),
              }))}
              onChange={(device) => pickChartFilters({ ...chartFilters, device })}
            />
            <Select
              className="gl-chart-filter"
              ariaLabel={t("Country")}
              value={chartFilters.country}
              options={countryChoices(chart.options?.countries, chartFilters.country)
                .map((c) => ({
                  value: c.id,
                  label: c.id === "all" ? t("All locations") : countryLabel(c.id, c.name, language),
                }))
                // "Todos" primeiro; o resto em ordem alfabética no idioma da tela.
                .sort((a, b) =>
                  a.value === "all" ? -1 : b.value === "all" ? 1 : a.label.localeCompare(b.label, language)
                )}
              onChange={(country) => pickChartFilters({ ...chartFilters, country })}
            />
          </>
        )}
        <button
          type="button"
          className="gl-text-btn"
          aria-pressed={view === "grid"}
          title={view === "grid" ? t("Show as shelves") : t("Show as a grid")}
          onClick={() => {
            const next: GamesView = view === "grid" ? "shelves" : "grid";
            setView(next);
            saveGenreView(next);
          }}
        >
          {view === "grid" ? (
            <Rows3 size={13} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <LayoutGrid size={13} strokeWidth={1.8} aria-hidden="true" />
          )}
          {view === "grid" ? t("Shelves") : t("Grid")}
        </button>
        <button
          type="button"
          className="gl-text-btn"
          aria-pressed={genreOpen}
          title={t("Filter these games by genre")}
          onClick={() => void openGenres()}
        >
          <Tag size={13} strokeWidth={1.8} aria-hidden="true" />
          {t("Genre")}
        </button>
        {hiddenHere.size > 0 && (
          <button
            type="button"
            className="gl-text-btn gl-hidden-btn"
            title={t("Bring back the games you hid")}
            onClick={() => setHidden(unhideAllGames())}
          >
            <Eye size={13} strokeWidth={1.8} aria-hidden="true" />
            {t("Show hidden ({{count}})", { count: hiddenHere.size })}
          </button>
        )}
      </div>

      {genreOpen && (
        <div className="gl-toolbar" role="group" aria-label={t("Genre")}>
          {genreLoading && <span className="gl-updating">{t("Loading genres...")}</span>}
          {!genreLoading && genreChips.length === 0 && (
            <span className="gl-empty-text">{t("No genre information for these games")}</span>
          )}
          {genreChips.map((chip) => (
            <button
              key={chip.genre}
              type="button"
              className="gl-text-btn"
              aria-pressed={genreFilter === chip.genre}
              onClick={() => setGenreFilter(genreFilter === chip.genre ? null : chip.genre)}
            >
              {chip.genre} ({chip.count})
            </button>
          ))}
        </div>
      )}

      <div className="gl-scroll">
        {!focusedRow && renderTop?.(keyword)}
        {focusedRow && (
          <div className="gl-chart-focus">
            <button type="button" className="gl-text-btn" onClick={() => setFocusKey(null)}>
              <ArrowLeft size={13} strokeWidth={1.8} aria-hidden="true" />
              {t("Back to Discover")}
            </button>
            <h3 className="gl-chart-focus-title" title={focusedRow.info ?? undefined}>
              {focusedRow.title}
            </h3>
            {focusedRow.subtitle && <span className="gl-chart-subtitle">{focusedRow.subtitle}</span>}
          </div>
        )}
        {focusedRow && chart.rowErrors.get(focusedRow.key) && (
          <div className="gl-chart-error" role="alert">
            <span className="min-w-0 truncate">
              {t("Could not load this row: {{error}}", { error: chart.rowErrors.get(focusedRow.key) ?? "" })}
            </span>
            <button
              type="button"
              className="gl-text-btn"
              onClick={() => chart.loadRow(focusedRow.key, !focusedRow.needsContent)}
            >
              {t("Retry")}
            </button>
          </div>
        )}
        {body}
        {focusedRow?.nextPageToken && (
          <div className="gl-chart-more">
            <button
              type="button"
              className="gl-text-btn"
              disabled={chart.rowLoading.has(focusedRow.key)}
              onClick={() => chart.loadRow(focusedRow.key, true)}
            >
              {chart.rowLoading.has(focusedRow.key) ? t("Loading...") : t("Load more")}
            </button>
          </div>
        )}
        {chartsMode && !focusedRow && (chart.hasMore || chart.moreLoading || chart.moreError) && (
          <DiscoverChartsMore
            enabled={chart.hasMore}
            loading={chart.moreLoading}
            error={chart.moreError}
            onVisible={chart.loadMore}
            onRetry={chart.loadMore}
          />
        )}
      </div>

      {menu && (
        <GameContextMenu
          x={menu.x}
          y={menu.y}
          game={menu.game}
          onClose={() => setMenu(null)}
          onJoin={() => onJoinGame(menu.game.placeId)}
          onFavorite={() => onAddFavorite(menu.game)}
          onCopyPlaceId={() => {
            void navigator.clipboard?.writeText(String(menu.game.placeId)).catch(() => {});
            addToast(t("Place ID copied"));
          }}
          onBrowseServers={onBrowseServers ? () => onBrowseServers(menu.game.placeId, menu.game.name) : undefined}
          onBotting={onBotting ? () => onBotting(menu.game.placeId) : undefined}
          onScripts={onScripts ? () => onScripts(menu.game.placeId) : undefined}
        />
      )}
    </div>
  );
}

/** Os nomes dos aparelhos do filtro da Charts, na língua da tela. */
function deviceLabel(id: string, t: (text: string) => string): string {
  switch (id) {
    case "all":
      return t("All devices");
    case "computer":
      return t("Computer");
    case "high_end_phone":
      return t("Standard phone");
    case "low_end_phone":
      return t("Entry-level phone");
    case "high_end_tablet":
      return t("Standard tablet");
    case "low_end_tablet":
      return t("Entry-level tablet");
    case "console":
      return t("Console");
    case "vr":
      return "VR";
    default:
      return id;
  }
}

/** Os países que o Roblox ofereceu; antes de a lista chegar, "todos" e o escolhido. */
function countryChoices(fromApi: { id: string; name: string }[] | undefined, current: string): { id: string; name: string }[] {
  if (fromApi && fromApi.length > 0) return fromApi;
  const choices = [{ id: "all", name: "All locations" }];
  if (current !== "all") choices.push({ id: current, name: current.toUpperCase() });
  return choices;
}
