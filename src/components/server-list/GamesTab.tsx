import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Eye, Search } from "lucide-react";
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
import type { GameEntry } from "./types";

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
}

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
}: GamesTabProps) {
  const t = useTr();
  const store = useStore();
  const remembered = lastShown.get(LAST);
  const [keyword, setKeyword] = useState(remembered?.keyword ?? "");
  const [sections, setSections] = useState<GameSection[]>(remembered?.sections ?? []);
  const [loading, setLoading] = useState(true);
  const [hidden, setHidden] = useState<Set<number>>(() => loadHiddenGames());
  const [menu, setMenu] = useState<{ x: number; y: number; game: GameEntry } | null>(null);

  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  const searchSeq = useRef(0);
  // A busca e os ícones vão em nome da conta escolhida: só o id sai daqui, o
  // cookie dela o backend lê do store.
  const iconUserId = store.selectedAccount?.UserID || null;
  const accountRef = useRef({ iconUserId });
  accountRef.current = { iconUserId };
  const toastRef = useRef(addToast);
  toastRef.current = addToast;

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

  const shown = sections
    .map((section) => ({ ...section, games: section.games.filter((g) => !hidden.has(g.placeId)) }))
    .filter((section) => section.games.length > 0);
  const hiddenHere = new Set<number>();
  for (const section of sections) for (const game of section.games) if (hidden.has(game.placeId)) hiddenHere.add(game.placeId);
  const asShelves = shown.length > 1 || shown.some((section) => section.title !== null);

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

  let body: ReactNode;
  if (shown.length === 0 && loading && hiddenHere.size === 0) {
    body = (
      <div className={GAME_CARD_GRID} aria-busy="true">
        {Array.from({ length: SKELETON_COUNT }, (_, i) => (
          <GameCardSkeleton key={i} />
        ))}
      </div>
    );
  } else if (shown.length === 0) {
    body = loading ? null : <p className="gl-empty-text">{t("No game matches")}</p>;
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
    body = <div className={GAME_CARD_GRID}>{shown[0].games.map((game) => card(game, "grid"))}</div>;
  }

  return (
    <div className="gl-tab">
      <div className="gl-toolbar">
        <label className="gl-search min-w-0">
          <Search size={14} strokeWidth={1.8} aria-hidden="true" className="gl-search-icon" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t("Search games...")}
            aria-label={t("Search games...")}
            className="ui-field gl-search-field"
            spellCheck={false}
          />
        </label>
        {loading && shown.length > 0 && (
          <span data-testid="games-updating" className="gl-updating" role="status">
            {t("Updating...")}
          </span>
        )}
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

      <div className="gl-scroll">
        {renderTop?.(keyword)}
        {body}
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
