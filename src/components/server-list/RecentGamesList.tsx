import { useEffect, useState, type KeyboardEvent } from "react";
import { Clock, Gamepad2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useConfirm } from "../../hooks/usePrompt";
import { CardRail } from "../ui/CardRail";
import { GameCard } from "./GameCard";
import { GameContextMenu } from "./GameContextMenu";
import {
  GameRowActions,
  browseServersIcon,
  favoriteIcon,
  joinGameIcon,
  randomServerIcon,
  type GameRowAction,
} from "./GameRowActions";
import { useGameListsChanged } from "./gameListsSync";
import { loadRecentGames, resolveRecentGame, updateRecentGames, type GameEntry, type RecentGame } from "./types";

export interface RecentGamesListProps {
  userId: number | null;
  maxRecent: number;
  /** Picking a game (row or card click). */
  onSelect: (placeId: number, name?: string, iconUrl?: string | null) => void;
  /** "Join Game" of the row; without it the action falls back to `onSelect`. */
  onJoinGame?: (placeId: number) => void;
  onBrowseServers?: (placeId: number) => void;
  onAddFavorite?: (game: GameEntry) => void;
  onBotting?: (placeId: number) => void;
  onScripts?: (placeId: number) => void;
  onRandomServer?: (placeId: number) => void;
  /** Feedback after "Copy Place ID" in the context menu, like the other game lists. */
  addToast?: (msg: string) => void;
  /** `true`: the empty state fills the tab; `false`: a small note. */
  fill?: boolean;
  /** `list`: rows (dialog); `rail`: one shelf of cards (Choose Game). */
  layout?: "list" | "rail";
}

/**
 * The games MultiAlt opened, newest first. The names and icons that were not
 * known at launch time are completed once per mount, one game at a time, and
 * written back only into the entry they belong to (a launch can add a game in
 * the meantime).
 */
export function RecentGamesList({
  userId,
  maxRecent,
  onSelect,
  onJoinGame,
  onBrowseServers,
  onAddFavorite,
  onBotting,
  onScripts,
  onRandomServer,
  addToast,
  fill = true,
  layout = "list",
}: RecentGamesListProps) {
  const t = useTr();
  const confirm = useConfirm();
  const [games, setGames] = useState<RecentGame[]>(() => loadRecentGames());
  const [menu, setMenu] = useState<{ x: number; y: number; game: RecentGame } | null>(null);

  useGameListsChanged(() => setGames(loadRecentGames()));

  useEffect(() => {
    let stopped = false;
    void (async () => {
      for (const game of loadRecentGames()) {
        const better = await resolveRecentGame(game, userId);
        if (stopped) return;
        if (!better) continue;
        const saved = updateRecentGames((list) =>
          list.map((g) => (g.placeId === better.placeId ? { ...g, name: better.name, iconUrl: better.iconUrl } : g))
        );
        if (saved) setGames(saved);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [userId]);

  function ago(at: number): string {
    const minutes = Math.floor(Math.max(0, Date.now() - at) / 60_000);
    if (minutes >= 24 * 60) return t("{{count}}d ago", { count: Math.floor(minutes / (24 * 60)) });
    if (minutes >= 60) return t("{{count}}h ago", { count: Math.floor(minutes / 60) });
    if (minutes >= 1) return t("{{count}}m ago", { count: minutes });
    return t("just now");
  }

  const join = (game: RecentGame) =>
    onJoinGame ? onJoinGame(game.placeId) : onSelect(game.placeId, game.name, game.iconUrl);

  const asEntry = (game: RecentGame): GameEntry => ({
    placeId: game.placeId,
    name: game.name,
    playerCount: 0,
    likeRatio: null,
    iconUrl: game.iconUrl,
  });

  function actionsFor(game: RecentGame): GameRowAction[] {
    const list: GameRowAction[] = [
      { key: "join", primary: true, label: t("Join Game"), icon: joinGameIcon, onClick: () => join(game) },
    ];
    if (onRandomServer) {
      list.push({ key: "random", label: t("Random server"), icon: randomServerIcon, onClick: () => onRandomServer(game.placeId) });
    }
    if (onBrowseServers) {
      list.push({ key: "servers", label: t("Browse servers"), icon: browseServersIcon, onClick: () => onBrowseServers(game.placeId) });
    }
    if (onAddFavorite) {
      list.push({ key: "favorite", label: t("Favorite"), icon: favoriteIcon, onClick: () => onAddFavorite(asEntry(game)) });
    }
    return list;
  }

  async function clearAll() {
    const ok = await confirm(
      games.length === 1
        ? t("Clear the recent games list? Its 1 game is deleted from this computer and cannot be recovered.")
        : t("Clear the recent games list? Its {{count}} games are deleted from this computer and cannot be recovered.", {
            count: games.length,
          }),
      true
    );
    if (!ok) return;
    const saved = updateRecentGames(() => [], { userDelete: true });
    if (saved) setGames(saved);
  }

  const openMenu = (game: RecentGame) => (e: { preventDefault: () => void; clientX: number; clientY: number }) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, game });
  };

  const clearButton =
    games.length > 0 ? (
      <button type="button" className="gl-text-btn gl-text-btn-danger" onClick={() => void clearAll()}>
        {t("Clear all")}
      </button>
    ) : null;

  const contextMenu = menu && (
    <GameContextMenu
      x={menu.x}
      y={menu.y}
      game={asEntry(menu.game)}
      onClose={() => setMenu(null)}
      onJoin={() => join(menu.game)}
      onFavorite={() => onAddFavorite?.(asEntry(menu.game))}
      onCopyPlaceId={() => {
        void navigator.clipboard?.writeText(String(menu.game.placeId)).catch(() => {});
        addToast?.(t("Place ID copied"));
      }}
      onBrowseServers={onBrowseServers ? () => onBrowseServers(menu.game.placeId) : undefined}
      onBotting={onBotting ? () => onBotting(menu.game.placeId) : undefined}
      onScripts={onScripts ? () => onScripts(menu.game.placeId) : undefined}
    />
  );

  const countLabel = t("{{count}} out of {{max}}", { count: games.length, max: maxRecent });

  if (layout === "rail") {
    return (
      <>
        <CardRail testId="recent-games-rail" title={t("Opened by MultiAlt")} meta={countLabel} actions={clearButton}>
          {games.length === 0 ? (
            <p className="gl-empty-text">{t("No games played yet")}</p>
          ) : (
            games.map((game) => (
              <GameCard
                key={game.placeId}
                testId={`recent-game-${game.placeId}`}
                placeId={game.placeId}
                name={game.name}
                iconUrl={game.iconUrl}
                subtitle={<span>{ago(game.lastPlayed)}</span>}
                onOpen={() => onSelect(game.placeId, game.name, game.iconUrl)}
                onContextMenu={openMenu(game)}
                actions={actionsFor(game)}
              />
            ))
          )}
        </CardRail>
        {contextMenu}
      </>
    );
  }

  if (games.length === 0) {
    return fill ? (
      <div className="gl-empty gl-empty-fill">
        <Clock size={26} strokeWidth={1.5} aria-hidden="true" />
        <p className="gl-empty-title">{t("No games played yet")}</p>
      </div>
    ) : (
      <p className="gl-empty-text">{t("No games played yet")}</p>
    );
  }

  function onRowKey(game: RecentGame) {
    return (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        onSelect(game.placeId, game.name, game.iconUrl);
      }
    };
  }

  return (
    <div className="gl-tab">
      <div className="gl-list-head">
        <span>{countLabel}</span>
        {clearButton}
      </div>
      <div className="gl-scroll">
        <div className="gl-rows">
          {games.map((game) => (
            <div
              key={game.placeId}
              role="button"
              tabIndex={0}
              className="gl-row"
              onClick={() => onSelect(game.placeId, game.name, game.iconUrl)}
              onKeyDown={onRowKey(game)}
              onContextMenu={openMenu(game)}
            >
              <span className="gl-row-thumb">
                {game.iconUrl ? (
                  <img src={game.iconUrl} alt="" loading="lazy" />
                ) : (
                  <Gamepad2 size={18} strokeWidth={1.6} aria-hidden="true" />
                )}
              </span>
              <span className="gl-row-text">
                <span className="gl-row-name">{game.name}</span>
                <span className="gl-row-meta">
                  <span className="gl-mono">{t("ID: {{id}}", { id: game.placeId })}</span>
                  {" · "}
                  <span>{ago(game.lastPlayed)}</span>
                </span>
              </span>
              <GameRowActions placeId={game.placeId} actions={actionsFor(game)} />
            </div>
          ))}
        </div>
      </div>
      {contextMenu}
    </div>
  );
}
