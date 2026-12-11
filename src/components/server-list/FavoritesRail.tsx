import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, KeyRound, Star } from "lucide-react";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { CardRail } from "../ui/CardRail";
import { HOVER_CLOSE_DELAY_MS } from "../ui/hoverClose";
import { GameCard } from "./GameCard";
import { FavoriteContextMenu } from "./FavoriteContextMenu";
import { FavoriteVipPanel } from "./FavoriteVipPanel";
import { browseServersIcon, joinGameIcon, randomServerIcon, type GameRowAction } from "./GameRowActions";
import { useFavoriteCommands, useFavorites } from "./useFavorites";
import type { FavoriteGame, VipServer } from "./types";
import { brokenVipCount, useVipLinkChecks } from "./vipLinkChecks";

// Conferir os links VIP salvos (PRO): só a build PRO carrega o conferidor.
const VipLinkChecker = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.VipLinkChecker })))
  : null;

/** Espera do mouse parado no favorito antes de o balão abrir (a do cartão de amigo). */
export const FAVORITE_HOVER_OPEN_MS = 380;
/** Folga para o mouse atravessar o vão entre o card e o balão (a de todo o app). */
const FAVORITE_HOVER_CLOSE_MS = HOVER_CLOSE_DELAY_MS;
const POPOVER_WIDTH = 288;

export interface FavoritesRailProps {
  /** O texto da busca da aba Games: filtra os favoritos pelo nome ou Place ID. */
  keyword: string;
  addToast: (msg: string) => void;
  onJoinGame: (placeId: number) => void;
  onJoinVip: (game: FavoriteGame, vip: VipServer) => void;
  onRandomServer?: (placeId: number) => void;
  onBrowseServers?: (placeId: number) => void;
  onBotting?: (placeId: number) => void;
  onScripts?: (placeId: number) => void;
  validateLink?: (link: string) => Promise<string | null>;
  /**
   * PRO: a conta cujo cookie confere os links VIP salvos (a primeira
   * selecionada). `null` = nenhuma selecionada.
   */
  checkUserId?: number | null;
}

/** O favorito combina com a busca? Nome (sem caixa) ou o Place ID. */
export function favoriteMatches(game: FavoriteGame, keyword: string): boolean {
  const query = keyword.trim().toLowerCase();
  if (!query) return true;
  return game.name.toLowerCase().includes(query) || String(game.placeId).includes(query);
}

/**
 * Os favoritos como a primeira fileira da aba Games da Choose Game (pedido do
 * dono, 13/11/2026: a aba Favorites sozinha "meio inútil" saiu).
 *
 * Mesmo card das outras fileiras. O balão do favorito (Join Game, os VIPs
 * salvos com Join, editar e remover, e "Add VIP Server") abre:
 * - ao passar o mouse, se o jogo tem VIP salvo — o atalho que o dono usava
 *   para entrar direto no servidor dele; some quando o mouse sai;
 * - ao clicar no card ou no atalho "VIP servers" — aí fica aberto (dá para
 *   digitar um link) até um clique fora ou Escape.
 *
 * O balão vai num portal, preso ao card: a fileira rola de lado e cortaria
 * qualquer coisa pendurada dentro dela.
 */
export function FavoritesRail({
  keyword,
  addToast,
  onJoinGame,
  onJoinVip,
  onRandomServer,
  onBrowseServers,
  onBotting,
  onScripts,
  validateLink,
  checkUserId = null,
}: FavoritesRailProps) {
  const t = useTr();
  const { favorites, persist } = useFavorites();
  const { results: vipChecks } = useVipLinkChecks();
  const { rename, remove } = useFavoriteCommands(persist, addToast);
  const [open, setOpen] = useState<{ placeId: number; pinned: boolean } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; game: FavoriteGame } | null>(null);
  const cells = useRef(new Map<number, HTMLDivElement>());
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number }>({ left: -9999, top: 0 });

  const clearTimers = useCallback(() => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  }, []);
  useEffect(() => clearTimers, [clearTimers]);

  const close = useCallback(() => {
    clearTimers();
    setOpen(null);
  }, [clearTimers]);

  function hoverEnter(game: FavoriteGame) {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    if (open?.pinned || open?.placeId === game.placeId) return;
    if ((game.vipServers ?? []).length === 0) return;
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => {
      openTimer.current = null;
      setOpen((current) => (current?.pinned ? current : { placeId: game.placeId, pinned: false }));
    }, FAVORITE_HOVER_OPEN_MS);
  }

  function hoverLeave() {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    if (!open || open.pinned) return;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setOpen((current) => (current && !current.pinned ? null : current));
    }, FAVORITE_HOVER_CLOSE_MS);
  }

  function pin(placeId: number) {
    clearTimers();
    setOpen({ placeId, pinned: true });
  }

  function toggle(placeId: number) {
    if (open?.placeId === placeId && open.pinned) close();
    else pin(placeId);
  }

  // Clique fora do balão e do card dele fecha; Escape também (pela pilha, para
  // não fechar a Choose Game junto).
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (open && cells.current.get(open.placeId)?.contains(target)) return;
      close();
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, close]);
  useEscapeStack(open !== null, close, { ignoreFromFields: true });

  // Embaixo do card; sem espaço embaixo, em cima. Nunca fora da janela. Segue
  // o card quando a aba ou a fileira rolam.
  const openId = open?.placeId ?? null;
  const place = useCallback(() => {
    if (openId === null) return;
    const anchor = cells.current.get(openId);
    if (!anchor) return;
    const r = anchor.getBoundingClientRect(); // where the card sits now
    const height = popoverRef.current?.offsetHeight ?? 220;
    const { innerWidth: vw, innerHeight: vh } = window;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - POPOVER_WIDTH / 2, vw - POPOVER_WIDTH - 8));
    if (r.bottom + 6 + height <= vh - 8) setPos({ left, top: r.bottom + 6 });
    else if (r.top - 6 - height >= 8) setPos({ left, bottom: vh - r.top + 6 });
    else setPos({ left, top: Math.max(8, vh - height - 8) });
  }, [openId]);
  useLayoutEffect(() => {
    if (openId === null) return;
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [openId, place, favorites]);

  const visible = favorites.filter((game) => favoriteMatches(game, keyword));
  const openGame = open ? favorites.find((f) => f.placeId === open.placeId) ?? null : null;

  // O favorito aberto saiu da lista (removido, filtrado pela busca): fecha.
  useEffect(() => {
    if (open && !visible.some((f) => f.placeId === open.placeId)) close();
  }, [open, visible, close]);

  // O conferidor dos links VIP (PRO) monta com a fileira — ou seja, quando a
  // aba Games abre —, mesmo que a busca esconda todos os favoritos.
  const checker = VipLinkChecker ? (
    <Suspense fallback={null}>
      <VipLinkChecker favorites={favorites} userId={checkUserId} />
    </Suspense>
  ) : null;

  // Mesmo lugar na árvore com e sem cards: a busca não remonta o conferidor.
  if (visible.length === 0) return <>{checker}</>;

  const actionsOf = (game: FavoriteGame): GameRowAction[] => [
    { key: "join", primary: true, label: t("Play"), icon: joinGameIcon, onClick: () => onJoinGame(game.placeId) },
    {
      key: "vip",
      label: t("VIP servers"),
      icon: <KeyRound size={14} strokeWidth={1.8} />,
      onClick: () => pin(game.placeId),
    },
    ...(onRandomServer
      ? [{ key: "random", label: t("Random server"), icon: randomServerIcon, onClick: () => onRandomServer(game.placeId) }]
      : []),
    ...(onBrowseServers
      ? [{ key: "servers", label: t("Browse servers"), icon: browseServersIcon, onClick: () => onBrowseServers(game.placeId) }]
      : []),
  ];

  return (
    <>
      {checker}
      <CardRail
        testId="games-row-favorites"
        title={t("Favorites")}
        meta={<span className="gl-stat">{visible.length}</span>}
        className="gl-fav-row"
      >
        {visible.map((game) => {
          const vips = game.vipServers ?? [];
          const broken = brokenVipCount(game, vipChecks);
          return (
            <div
              key={game.placeId}
              data-testid={`favorite-cell-${game.placeId}`}
              ref={(el) => {
                if (el) cells.current.set(game.placeId, el);
                else cells.current.delete(game.placeId);
              }}
              className="gl-fav-cell"
              onMouseEnter={() => hoverEnter(game)}
              onMouseLeave={hoverLeave}
            >
              <GameCard
                variant="rail"
                active={open?.placeId === game.placeId}
                placeId={game.placeId}
                name={game.name}
                iconUrl={game.iconUrl}
                fallbackIcon={<Star size={26} strokeWidth={1.5} />}
                subtitle={<span className="gl-mono">{t("ID: {{id}}", { id: game.placeId })}</span>}
                badge={
                  vips.length > 0 ? (
                    broken > 0 ? (
                      <span
                        className="gl-vip-badge gl-vip-badge-broken"
                        data-testid={`favorite-vip-broken-${game.placeId}`}
                        title={t("{{count}} saved VIP link(s) no longer work", { count: broken })}
                      >
                        <AlertTriangle size={11} strokeWidth={2.4} aria-hidden="true" />
                        {vips.length} {t("VIP")}
                      </span>
                    ) : (
                      <span className="gl-vip-badge">
                        {vips.length} {t("VIP")}
                      </span>
                    )
                  ) : undefined
                }
                onOpen={() => toggle(game.placeId)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  close();
                  setContextMenu({ x: e.clientX, y: e.clientY, game });
                }}
                actions={actionsOf(game)}
              />
            </div>
          );
        })}
      </CardRail>

      {open &&
        openGame &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid={`favorite-popover-${openGame.placeId}`}
            role="group"
            aria-label={openGame.name}
            className="gl-pop gl-pop-float animate-scale-in"
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: POPOVER_WIDTH }}
            onMouseEnter={() => {
              if (closeTimer.current) clearTimeout(closeTimer.current);
              closeTimer.current = null;
            }}
            onMouseLeave={hoverLeave}
            // Mexeu no balão (clicou, focou um campo): ele fica aberto.
            onMouseDown={() => {
              if (!open.pinned) pin(openGame.placeId);
            }}
            onFocus={() => {
              if (!open.pinned) pin(openGame.placeId);
            }}
          >
            <div className="gl-pop-head">
              <span className="gl-pop-title">{openGame.name}</span>
            </div>
            <FavoriteVipPanel
              game={openGame}
              persist={persist}
              addToast={addToast}
              validateLink={validateLink}
              onJoinGame={() => {
                close();
                onJoinGame(openGame.placeId);
              }}
              onJoinVip={(vip) => {
                close();
                onJoinVip(openGame, vip);
              }}
            />
          </div>,
          document.body
        )}

      {contextMenu && (
        <FavoriteContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onJoin={() => onJoinGame(contextMenu.game.placeId)}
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
    </>
  );
}
