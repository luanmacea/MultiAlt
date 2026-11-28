import { useLayoutEffect, useEffect, useState, useRef } from "react";
import { useTr } from "../../i18n/text";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { FavoriteGame } from "./types";
import { FavoriteContextMenu } from "./FavoriteContextMenu";
import { browseServersIcon, joinGameIcon, randomServerIcon } from "./GameRowActions";
import { GAME_CARD_GRID, GameCard } from "./GameCard";
import { FavoriteVipPanel } from "./FavoriteVipPanel";
import { useFavoriteCommands, useFavorites } from "./useFavorites";
import { Star } from "lucide-react";

export { isPlausibleVipLink } from "./FavoriteVipPanel";

/** Largura mínima do balão do favorito aberto (`.gl-pop`). */
const POPOVER_MIN_WIDTH = 272;

export interface FavoritesTabProps {
  onSelectGame: (placeId: number, privateServer?: string) => void;
  addToast: (msg: string) => void;
  /** Abre a lista de servidores daquele jogo (opcional: sem callback, some). */
  onBrowseServers?: (placeId: number) => void;
  /** Abre o Auto Rejoin / os Scripts **com este jogo**, sem copiar Place ID. */
  onBotting?: (placeId: number) => void;
  onScripts?: (placeId: number) => void;
  /**
   * O Jogar por cima da arte (servidor público, sem abrir o balão). Opcional:
   * no Server List o clique no favorito escolhe o jogo, não lança.
   */
  onJoinGame?: (placeId: number) => void;
  /** Lança as contas num servidor sorteado do jogo (ação do card). */
  onRandomServer?: (placeId: number) => void;
}

/**
 * A aba Favorites do Server List: a grade dos favoritos, e o balão de cada um
 * com "Join Game" e os VIPs salvos (`FavoriteVipPanel`). Na Choose Game os
 * favoritos são a primeira fileira da aba Games (`FavoritesRail`).
 */
export function FavoritesTab({
  onSelectGame,
  addToast,
  onBrowseServers,
  onBotting,
  onScripts,
  onJoinGame,
  onRandomServer,
}: FavoritesTabProps) {
  const t = useTr();
  const { favorites, persist } = useFavorites();
  const { rename, remove } = useFavoriteCommands(persist, addToast);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  // O card aberto e o balão dele: clique fora fecha, Esc também (pela pilha,
  // para não fechar a tela de trás junto).
  const openCellRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (expandedId === null) return;
    function onPointerDown(e: MouseEvent) {
      if (openCellRef.current && !openCellRef.current.contains(e.target as Node)) {
        setExpandedId(null);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [expandedId]);
  useEscapeStack(expandedId !== null, () => setExpandedId(null), { ignoreFromFields: true });
  /**
   * O balão é mais largo que o card (os VIPs precisam de espaço): no card da
   * última coluna ele abre para a esquerda, sem passar da grade.
   */
  const [popoverEnd, setPopoverEnd] = useState(false);
  useLayoutEffect(() => {
    if (expandedId === null) return;
    const cell = openCellRef.current;
    const grid = cell?.parentElement;
    if (!cell || !grid) return;
    setPopoverEnd(cell.getBoundingClientRect().left + POPOVER_MIN_WIDTH > grid.getBoundingClientRect().right);
  }, [expandedId]);
  // Abriu perto do fim da lista: o balão aparece inteiro.
  useEffect(() => {
    if (expandedId === null) return;
    const popover = openCellRef.current?.querySelector('[data-testid^="favorite-popover-"]');
    if (popover && "scrollIntoView" in popover) {
      (popover as HTMLElement).scrollIntoView?.({ block: "nearest" });
    }
  }, [expandedId]);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; game: FavoriteGame } | null>(null);

  if (favorites.length === 0) {
    return (
      <div className="gl-empty gl-empty-fill">
        <Star size={26} strokeWidth={1.5} aria-hidden="true" />
        <p className="gl-empty-title">{t("Nothing in favorites yet")}</p>
        <p className="gl-empty-text">{t("Use the star on a game in the Games or Recent tab to add one")}</p>
      </div>
    );
  }

  return (
    <div className="gl-tab">
      <div className="gl-scroll">
        {/* Grade de cards (pedido do dono, 14/10/2026). O favorito aberto
            mostra um balão logo abaixo do próprio card, na largura dele e por
            cima dos de baixo (pedido de 26/10/2026). */}
        <div className={`${GAME_CARD_GRID} gl-grid-pad`}>
          {favorites.map((game) => {
            const vips = game.vipServers ?? [];
            const expanded = expandedId === game.placeId;
            return (
              <div
                key={game.placeId}
                data-testid={`favorite-cell-${game.placeId}`}
                ref={expanded ? openCellRef : undefined}
                className={`relative ${expanded ? "z-20" : ""}`}
              >
                <GameCard
                  variant="grid"
                  active={expanded}
                  placeId={game.placeId}
                  name={game.name}
                  iconUrl={game.iconUrl}
                  fallbackIcon={<Star size={26} strokeWidth={1.5} />}
                  subtitle={<span className="gl-mono">{t("ID: {{id}}", { id: game.placeId })}</span>}
                  badge={
                    vips.length > 0 ? (
                      <span className="gl-vip-badge">
                        {vips.length} {t("VIP")}
                      </span>
                    ) : undefined
                  }
                  onOpen={() => setExpandedId(expanded ? null : game.placeId)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ x: e.clientX, y: e.clientY, game });
                  }}
                  // Entrar num VIP continua no balão; no card ficam o Jogar
                  // público e o caminho para os servidores.
                  actions={[
                    ...(onJoinGame
                      ? [
                          {
                            key: "join",
                            primary: true,
                            label: t("Play"),
                            icon: joinGameIcon,
                            onClick: () => onJoinGame(game.placeId),
                          },
                        ]
                      : []),
                    ...(onRandomServer
                      ? [
                          {
                            key: "random",
                            label: t("Random server"),
                            icon: randomServerIcon,
                            onClick: () => onRandomServer(game.placeId),
                          },
                        ]
                      : []),
                    ...(onBrowseServers
                      ? [
                          {
                            key: "servers",
                            label: t("Browse servers"),
                            icon: browseServersIcon,
                            onClick: () => onBrowseServers(game.placeId),
                          },
                        ]
                      : []),
                  ]}
                />

                {expanded && (
                  <div
                    data-testid={`favorite-popover-${game.placeId}`}
                    role="group"
                    aria-label={game.name}
                    data-align={popoverEnd ? "end" : undefined}
                    className="gl-pop absolute start-0 end-0 top-full animate-scale-in"
                  >
                    <FavoriteVipPanel
                      game={game}
                      persist={persist}
                      addToast={addToast}
                      onJoinGame={() => onSelectGame(game.placeId)}
                      onJoinVip={(vip) => onSelectGame(game.placeId, vip.link)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {contextMenu && (
        <FavoriteContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onJoin={() => onSelectGame(contextMenu.game.placeId)}
          onRename={() => {
            void rename(contextMenu.game);
          }}
          onRemove={() => {
            void remove(contextMenu.game);
          }}
          onCopyPlaceId={() => {
            void navigator.clipboard.writeText(String(contextMenu.game.placeId));
            addToast(t("Place ID copied"));
          }}
          onBrowseServers={onBrowseServers ? () => onBrowseServers(contextMenu.game.placeId) : undefined}
          onBotting={onBotting ? () => onBotting(contextMenu.game.placeId) : undefined}
          onScripts={onScripts ? () => onScripts(contextMenu.game.placeId) : undefined}
        />
      )}
    </div>
  );
}
