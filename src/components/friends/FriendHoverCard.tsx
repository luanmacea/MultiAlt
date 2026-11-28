import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { Dice5, Gamepad2, Loader2, Play, User } from "lucide-react";
import i18n from "../../i18n";
import { useTr } from "../../i18n/text";
import { SessionCache } from "../../utils/sessionCache";
import { compactNumber } from "../../utils/compactNumber";
import { StatusBadge, type StatusKind } from "../accounts/StatusBadge";
import type { OnlineFriend } from "../../types";

/**
 * O cartão que abre ao passar o mouse (ou focar pelo teclado) num amigo da aba
 * Friends: amigos, seguidores, seguindo, a data de criação da conta e, se ele
 * estiver jogando, o jogo com "Join" e "Random server".
 *
 * As contagens vêm de `get_user_profile_card` (leitura pública, sem cookie,
 * com cache no backend). Aqui há mais um cache por amigo e a promessa em voo
 * é compartilhada: passar o mouse de novo no mesmo amigo não consulta nada, e
 * o cartão só pede quando abre — depois da espera do hover, não a cada
 * passagem do mouse pela fileira.
 */
export interface UserProfileCard {
  userId: number;
  created: string | null;
  friends: number | null;
  followers: number | null;
  following: number | null;
}

const profileCache = new SessionCache<UserProfileCard>(400);
const profileInFlight = new Map<number, Promise<UserProfileCard | null>>();
const gameIconCache = new SessionCache<string>(200);

/** O cartão de um amigo: do cache, da consulta em voo, ou uma consulta nova. */
export function loadProfileCard(userId: number): Promise<UserProfileCard | null> {
  const cached = profileCache.get(String(userId));
  if (cached) return Promise.resolve(cached);
  const running = profileInFlight.get(userId);
  if (running) return running;
  const promise = invoke<UserProfileCard>("get_user_profile_card", { userId })
    .then((card) => {
      if (card) profileCache.set(String(userId), card);
      return card ?? null;
    })
    .catch(() => null)
    .finally(() => profileInFlight.delete(userId));
  profileInFlight.set(userId, promise);
  return promise;
}

export function resetFriendHoverCachesForTests() {
  profileCache.clear();
  profileInFlight.clear();
  gameIconCache.clear();
}

const PRESENCE: Partial<Record<number, StatusKind>> = { 1: "online", 2: "ingame", 3: "studio" };

const CARD_WIDTH = 300;

export interface FriendHoverCardProps {
  friend: OnlineFriend;
  avatarUrl?: string;
  /** O card do amigo na fileira: o cartão abre junto dele. */
  anchor: HTMLElement;
  /** Conta usada para pedir o ícone do jogo (o cache do backend é por place). */
  iconUserId: number | null;
  /** Motivo de não dar para entrar no servidor dele (`null` = dá). */
  joinBlockedReason: string | null;
  busy: boolean;
  disabled: boolean;
  onJoin: () => void;
  /** `null` = não há jogo para sortear servidor. */
  onRandomServer: (() => void) | null;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  /** Escape ou Tab para fora: devolve o foco ao card do amigo. */
  onExit: (direction: "back" | "forward" | "escape") => void;
  /** Para o Tab do card do amigo cair no primeiro botão daqui. */
  containerRef?: (el: HTMLDivElement | null) => void;
  /** Clique na pessoa (foto e nome): abre o perfil dela, como no roblox.com. */
  onOpenProfile?: () => void;
  /** Clique no jogo (ícone e nome): abre a página do jogo. */
  onOpenGame?: (placeId: number) => void;
}

export function FriendHoverCard({
  friend,
  avatarUrl,
  anchor,
  iconUserId,
  joinBlockedReason,
  busy,
  disabled,
  onJoin,
  onRandomServer,
  onPointerEnter,
  onPointerLeave,
  onExit,
  containerRef,
  onOpenProfile,
  onOpenGame,
}: FriendHoverCardProps) {
  const t = useTr();
  const [profile, setProfile] = useState<UserProfileCard | null | undefined>(
    () => profileCache.get(String(friend.userId)) ?? undefined
  );
  const gamePlaceId = friend.presenceType === 2 ? (friend.rootPlaceId ?? friend.placeId) : null;
  const [gameIcon, setGameIcon] = useState<string | null>(() =>
    gamePlaceId ? (gameIconCache.get(String(gamePlaceId)) ?? null) : null
  );
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number }>({ left: -9999, top: 0 });
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    if (profile === undefined) {
      void loadProfileCard(friend.userId).then((card) => {
        if (alive) setProfile(card);
      });
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friend.userId]);

  useEffect(() => {
    if (!gamePlaceId || gameIcon) return;
    let alive = true;
    invoke<string | null>("batched_get_game_icon", { placeId: gamePlaceId, userId: iconUserId })
      .then((url) => {
        if (!url) return;
        gameIconCache.set(String(gamePlaceId), url);
        if (alive) setGameIcon(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [gamePlaceId, gameIcon, iconUserId]);

  // Embaixo do card do amigo; sem espaço embaixo, em cima. Nunca fora da janela.
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect(); // where the card sits now
    const height = ref.current?.offsetHeight ?? 260;
    const { innerWidth: vw, innerHeight: vh } = window;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - CARD_WIDTH / 2, vw - CARD_WIDTH - 8));
    if (r.bottom + 6 + height <= vh - 8) setPos({ left, top: r.bottom + 6 });
    else if (r.top - 6 - height >= 8) setPos({ left, bottom: vh - r.top + 6 });
    else setPos({ left, top: Math.max(8, vh - height - 8) });
  }, [anchor, profile, gameIcon]);

  const label = friend.displayName || friend.name;
  const presence = PRESENCE[friend.presenceType];
  const loading = profile === undefined;
  const count = (value: number | null | undefined) =>
    loading ? null : value == null ? "—" : compactNumber(value);
  const joined = profile?.created ? formatJoinDate(profile.created) : null;

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      onExit("escape");
      return;
    }
    if (e.key !== "Tab") return;
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (buttons.length === 0) return;
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      onExit("back");
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      onExit("forward");
    }
  }

  const stats: { label: string; value: string | null }[] = [
    { label: t("Friends"), value: count(profile?.friends) },
    { label: t("Followers"), value: count(profile?.followers) },
    { label: t("Following"), value: count(profile?.following) },
    { label: t("Join date"), value: loading ? null : (joined ?? "—") },
  ];

  return createPortal(
    <div
      ref={(el) => {
        ref.current = el;
        containerRef?.(el);
      }}
      role="dialog"
      aria-label={t("{{name}}'s profile", { name: label })}
      data-testid={`friend-hover-${friend.userId}`}
      className="fr-hover animate-scale-in"
      style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: CARD_WIDTH }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      onBlur={(e) => {
        // O foco saiu do cartão para fora dele e do card do amigo: fecha.
        const next = e.relatedTarget as Node | null;
        if (next && (e.currentTarget.contains(next) || anchor.contains(next))) return;
        // Com o mouse em cima do cartão, quem fecha é o mouse sair.
        if (e.currentTarget.matches?.(":hover")) return;
        onPointerLeave();
      }}
      onKeyDown={handleKeyDown}
    >
      <header className="fr-hover-head">
        {(() => {
          const person = (
            <>
              <span className="fr-hover-avatar">
                {avatarUrl ? <img src={avatarUrl} alt="" /> : <User size={26} strokeWidth={1.4} aria-hidden="true" />}
                {presence && (
                  <span className="fr-presence">
                    <StatusBadge kind={presence} label="" size={16} decorative />
                  </span>
                )}
              </span>
              <span className="fr-hover-who">
                <span className="fr-hover-name">{label}</span>
                <span className="fr-hover-handle">@{friend.name}</span>
              </span>
            </>
          );
          return onOpenProfile ? (
            <button
              type="button"
              className="fr-hover-person fr-hover-link"
              onClick={onOpenProfile}
              aria-label={t("Open {{name}}'s profile", { name: label })}
              title={t("Open {{name}}'s profile", { name: label })}
            >
              {person}
            </button>
          ) : (
            <div className="fr-hover-person">{person}</div>
          );
        })()}
      </header>

      <dl className="fr-hover-stats" aria-busy={loading || undefined}>
        {stats.map((stat) => (
          <div key={stat.label} className="fr-hover-stat">
            <dt>{stat.label}</dt>
            <dd>{stat.value ?? <span className="fr-hover-shimmer gl-shimmer" aria-hidden="true" />}</dd>
          </div>
        ))}
      </dl>

      {friend.presenceType === 2 ? (
        <section className="fr-hover-game" aria-label={t("In a game")}>
          <h4 className="fr-hover-label">{t("In a game")}</h4>
          <div className="fr-hover-game-row">
            {(() => {
              const gameName = friend.lastLocation || t("In Game");
              const game = (
                <>
                  <span className="fr-hover-game-art">
                    {gameIcon ? (
                      <img src={gameIcon} alt="" />
                    ) : (
                      <Gamepad2 size={20} strokeWidth={1.5} aria-hidden="true" />
                    )}
                  </span>
                  <span className="fr-hover-game-name">{gameName}</span>
                </>
              );
              return onOpenGame && gamePlaceId ? (
                <button
                  type="button"
                  className="fr-hover-game-link fr-hover-link"
                  onClick={() => onOpenGame(gamePlaceId)}
                  aria-label={t("Open {{name}}", { name: gameName })}
                  title={t("See this game's page and servers")}
                >
                  {game}
                </button>
              ) : (
                <div className="fr-hover-game-link">{game}</div>
              );
            })()}
          </div>
          {joinBlockedReason && <div className="fr-hover-note">{joinBlockedReason}</div>}
          <div className="fr-hover-actions">
            <button
              type="button"
              className="ui-btn ui-btn-sm gl-join fr-hover-join"
              onClick={onJoin}
              disabled={disabled || joinBlockedReason !== null}
              title={joinBlockedReason ?? t("Send every selected account into {{name}}'s server", { name: label })}
            >
              {busy ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Play size={12} strokeWidth={2.4} fill="currentColor" aria-hidden="true" />
              )}
              {busy ? t("Joining...") : t("Join")}
            </button>
            {onRandomServer && (
              <button
                type="button"
                className="ui-btn ui-btn-secondary ui-btn-sm"
                onClick={onRandomServer}
                disabled={disabled}
                title={t("Join a random server of this game")}
              >
                <Dice5 size={14} strokeWidth={1.8} aria-hidden="true" />
                {t("Random server")}
              </button>
            )}
          </div>
        </section>
      ) : (
        <p className="fr-hover-where">
          {friend.presenceType === 3 ? t("In Studio") : friend.presenceType === 1 ? t("On the website") : t("Offline")}
        </p>
      )}
    </div>,
    document.body
  );
}

function formatJoinDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleDateString(i18n.language || undefined, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return date.toLocaleDateString();
  }
}
