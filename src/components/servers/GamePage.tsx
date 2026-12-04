import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  BadgeCheck,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Facebook,
  Globe,
  ImageOff,
  Link2,
  MessageCircle,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  Star,
  Ticket,
  Twitch,
  Twitter,
  Users,
  Youtube,
} from "lucide-react";
import { Button } from "../ui/Button";
import { useTr } from "../../i18n/text";
import { useGameIdentity } from "../../hooks/useGameIdentity";
import { SessionCache } from "../../utils/sessionCache";
import { ServersTab, type ServersTabParts, type ServersTabProps } from "./ServersTab";
import { FriendServersSection, PublicServerGrid } from "./GameServerCards";
import { useFriendServers } from "./useFriendServers";
import { SavedVipLinks } from "./SavedVipLinks";
import type { FavoriteGame, VipServer } from "../server-list/types";
import { friendsByJob } from "./friendServers";

/**
 * Aba Servers da PRO: a **página do jogo**, como clicar num jogo no roblox.com
 * (pedido do dono, 13/11/2026). Em cima a arte, o nome, o criador, a nota e os
 * números; à esquerda a descrição, os links e os game passes; à direita os
 * servidores — os mesmos da aba de sempre (`ServersTab`, que segue com toda a
 * lógica: varredura, ordem, região, páginas, privados, Join). Em tela estreita
 * as colunas empilham (container query no index.css, "Página do jogo").
 *
 * Os dados vêm de `get_game_page` (cache de 10 min no backend e aqui por
 * sessão); links só abrem pelo `game_page_open_link`, que confere o endereço.
 * Grátis nas duas builds (é desenho; regra do dono de 14/11/2026), com os
 * rostos dos cards e os servidores dos amigos (grátis desde 14/11/2026: a aba
 * Friends já mostra onde cada amigo está).
 */

export interface GameCreator {
  id: number;
  name: string;
  kind: string;
  verified: boolean;
  url: string;
}

export interface GameLink {
  kind: string;
  title: string;
  url: string;
  /** Figura do link (o ícone do grupo dono do jogo); `null`/ausente usa o ícone genérico. */
  iconUrl?: string | null;
}

export interface GamePass {
  id: number;
  name: string;
  price: number | null;
  iconUrl: string | null;
  url: string;
}

export interface GamePageData {
  placeId: number;
  universeId: number;
  rootPlaceId: number;
  name: string;
  description: string;
  creator: GameCreator;
  playing: number;
  visits: number;
  favorites: number;
  maxPlayers: number;
  genre: string;
  created: string;
  updated: string;
  upVotes: number | null;
  downVotes: number | null;
  iconUrl: string | null;
  media: string[];
  links: GameLink[];
  passes: GamePass[];
  url: string;
  missing: string[];
}

/** A página de cada place já vista nesta sessão: voltar à aba não pisca. */
const pageCache = new SessionCache<GamePageData>(30);

/** Espera antes de pedir a página de um place digitado (cada tecla muda o place). */
const TYPING_DELAY_MS = 450;

/** Quantos servidores aparecem de cada vez (a página rola inteira). */
const SERVERS_PAGE = 30;

/** Quantos passes aparecem antes do "Show all". */
const PASSES_PREVIEW = 8;

/** Nota de 0 a 100 a partir dos votos, ou `null` sem voto nenhum. */
export function ratingPercent(up: number | null, down: number | null): number | null {
  const total = (up ?? 0) + (down ?? 0);
  if (up === null || down === null || total <= 0) return null;
  return Math.round((up / total) * 100);
}

interface GamePageState {
  page: GamePageData | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/** A página do place: cache primeiro, depois o backend (com espera ao digitar). */
export function useGamePage(placeId: number, userId: number | null): GamePageState {
  const [page, setPage] = useState<GamePageData | null>(() => (placeId > 0 ? pageCache.get(String(placeId)) ?? null : null));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<null | string>(null);
  // "Try again" vale só para o place em que foi clicado.
  const [retried, setRetried] = useState({ placeId: 0, count: 0 });
  const attempt = retried.placeId === placeId ? retried.count : 0;

  useEffect(() => {
    if (!(placeId > 0)) {
      setPage(null);
      setError(null);
      setLoading(false);
      return;
    }
    const cached = pageCache.get(String(placeId));
    setPage(cached ?? null);
    setError(null);
    if (cached && attempt === 0) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      invoke<GamePageData>("get_game_page", { placeId, userId, refresh: attempt > 0 })
        .then((result) => {
          if (cancelled) return;
          pageCache.set(String(placeId), result);
          setPage(result);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, cached ? 0 : TYPING_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [placeId, userId, attempt]);

  const retry = useCallback(
    () => setRetried((prev) => ({ placeId, count: prev.placeId === placeId ? prev.count + 1 : 1 })),
    [placeId]
  );
  return { page, loading, error, retry };
}

function openLink(placeId: number, url: string) {
  void invoke("game_page_open_link", { placeId, url }).catch(() => {});
}

function linkIcon(kind: string) {
  const props = { size: 14, strokeWidth: 1.8, "aria-hidden": true } as const;
  switch (kind.toLowerCase()) {
    case "group":
    case "robloxgroup":
      return <Users {...props} />;
    case "discord":
    case "guilded":
      return <MessageCircle {...props} />;
    case "youtube":
      return <Youtube {...props} />;
    case "twitch":
      return <Twitch {...props} />;
    case "twitter":
      return <Twitter {...props} />;
    case "facebook":
      return <Facebook {...props} />;
    default:
      return <Link2 {...props} />;
  }
}

/**
 * A figura do link; se não carregar, volta ao ícone genérico. Guarda qual endereço falhou (não um "falhou" zerado
 * num efeito): o efeito rodava também na montagem e, quando o erro da imagem chegava antes dele, desfazia o "falhou"
 * e a figura quebrada voltava (29/11/2026). Outro endereço tenta de novo sozinho.
 */
function GroupPicture({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) return <>{fallback}</>;
  return <img src={src} alt="" draggable={false} data-testid="game-page-link-picture" onError={() => setFailedSrc(src)} />;
}

/** Arte do jogo: as imagens do roblox.com, uma por vez, com setas e pontos. */
function GameMedia({ media, fallback, name }: { media: string[]; fallback: string | null; name: string }) {
  const t = useTr();
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [media]);
  const images = media.length > 0 ? media : [];
  const current = images[Math.min(index, images.length - 1)];
  const step = (delta: number) => setIndex((i) => (i + delta + images.length) % images.length);

  return (
    <div className="gp-media" data-kind={current ? "media" : fallback ? "icon" : "empty"}>
      {current ? (
        <img src={current} alt={t("{{name}} screenshot", { name })} draggable={false} />
      ) : fallback ? (
        <img src={fallback} alt="" draggable={false} />
      ) : (
        <span className="gp-media-empty">
          <ImageOff size={22} strokeWidth={1.5} aria-hidden="true" />
        </span>
      )}
      {images.length > 1 && (
        <>
          <button
            type="button"
            className="gp-media-nav"
            data-side="prev"
            onClick={() => step(-1)}
            aria-label={t("Previous image")}
          >
            <ChevronLeft size={16} strokeWidth={2.2} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="gp-media-nav"
            data-side="next"
            onClick={() => step(1)}
            aria-label={t("Next image")}
          >
            <ChevronRight size={16} strokeWidth={2.2} aria-hidden="true" />
          </button>
          <span className="gp-media-dots" aria-hidden="true">
            {images.map((url, i) => (
              <span key={url} data-on={i === index || undefined} />
            ))}
          </span>
        </>
      )}
    </div>
  );
}

/** Descrição do criador: corta em algumas linhas, com "Show more" quando passa. */
function Description({ text }: { text: string }) {
  const t = useTr();
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    setOpen(false);
  }, [text]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [text, open]);

  if (!text.trim()) return <p className="gp-muted">{t("The creator did not write a description.")}</p>;
  return (
    <>
      <p ref={ref} className="gp-desc" data-open={open || undefined}>
        {text.trim()}
      </p>
      {(overflows || open) && (
        <button type="button" className="gp-more" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? t("Show less") : t("Show more")}
        </button>
      )}
    </>
  );
}

export interface GamePageProps extends ServersTabProps {
  /** Jogar sem escolher servidor (o mesmo Play dos cards). */
  onPlay: (placeId: number) => void;
  onRandomServer: (placeId: number) => void;
  onAddFavorite: (game: { placeId: number; name: string; iconUrl: string | null }) => void;
  /** Vai para a aba que resolve convite e link de servidor privado. */
  onPasteLink: () => void;
  /** "Join" de um link VIP salvo (o mesmo dos Favoritos). */
  onJoinVip?: (game: FavoriteGame, vip: VipServer) => void;
  /** Conferência do link antes de salvar (o mesmo dos Favoritos). */
  validateLink?: (link: string) => Promise<string | null>;
}

export function GamePage(props: GamePageProps) {
  const { onPlay, onRandomServer, onAddFavorite, onPasteLink, onJoinVip, validateLink, ...serverProps } = props;
  const t = useTr();
  const { i18n } = useTranslation();
  const lang = i18n.language || "en";
  const placeId = parseInt(serverProps.placeId, 10) || 0;
  const userId = serverProps.userIds[0] ?? null;
  const identity = useGameIdentity(serverProps.placeId, userId);
  const { page: loaded, loading, error, retry } = useGamePage(placeId, userId);
  // Página de outro place (a anterior, enquanto a nova chega) não vale.
  const page = loaded && loaded.placeId === placeId ? loaded : null;
  const [allPasses, setAllPasses] = useState(false);
  useEffect(() => setAllPasses(false), [placeId]);

  const compact = new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 });
  const whole = new Intl.NumberFormat(lang);
  const date = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat(lang, { dateStyle: "medium" }).format(d);
  };

  const name = page?.name || identity?.name || "";
  const icon = page?.iconUrl ?? identity?.iconUrl ?? null;
  const playPlace = page?.rootPlaceId || placeId;
  const rating = page ? ratingPercent(page.upVotes, page.downVotes) : null;
  // Os amigos das contas selecionadas que estão neste jogo, por servidor.
  const friends = useFriendServers(serverProps.userIds, {
    placeId,
    rootPlaceId: page?.rootPlaceId || placeId,
  });
  const friendsOnServer = useMemo(() => friendsByJob(friends.groups.servers), [friends.groups]);

  function header() {
    if (!page && loading) {
      return (
        <div className="gp-head" aria-busy="true" data-testid="game-page-loading">
          <div className="gp-media gl-shimmer" />
          <div className="gp-head-info">
            {name ? <h2 className="gp-title">{name}</h2> : <div className="gl-shimmer gl-bar gp-bar-title" />}
            <div className="gl-shimmer gl-bar gp-bar-line" />
            <div className="gl-shimmer gl-bar gp-bar-line gl-bar-short" />
          </div>
        </div>
      );
    }
    return (
      <div className="gp-head" data-testid="game-page-head">
        <GameMedia media={page?.media ?? []} fallback={icon} name={name} />
        <div className="gp-head-info">
          <h2 className="gp-title">{name || t("Place {{placeId}}", { placeId })}</h2>
          {page?.creator.name ? (
            <p className="gp-by">
              {t("By")}{" "}
              <button type="button" className="gp-creator" onClick={() => openLink(placeId, page.creator.url)}>
                {page.creator.name}
                {page.creator.verified && (
                  <BadgeCheck size={14} strokeWidth={2} className="gp-verified" aria-label={t("Verified")} />
                )}
              </button>
            </p>
          ) : null}
          {error && !page && (
            <p className="gp-head-error">
              {t("Could not load this game's details.")}{" "}
              <button type="button" className="srv-link" onClick={retry}>
                {t("Try again")}
              </button>
            </p>
          )}
          {page && (
            <dl className="gp-stats">
              {rating !== null && (
                <div>
                  <dt>{t("Rating")}</dt>
                  <dd>{rating}%</dd>
                </div>
              )}
              <div>
                <dt>{t("Playing")}</dt>
                <dd title={whole.format(page.playing)}>{compact.format(page.playing)}</dd>
              </div>
              <div>
                <dt>{t("Visits")}</dt>
                <dd title={whole.format(page.visits)}>{compact.format(page.visits)}</dd>
              </div>
              <div>
                <dt>{t("Favorites")}</dt>
                <dd title={whole.format(page.favorites)}>{compact.format(page.favorites)}</dd>
              </div>
            </dl>
          )}
          <div className="gp-actions">
            <Button variant="brand" onClick={() => onPlay(playPlace)} className="gp-play">
              <Play size={13} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              {t("Play")}
            </Button>
            <Button variant="secondary" onClick={() => onRandomServer(playPlace)}>
              <Shuffle size={14} strokeWidth={1.8} aria-hidden="true" />
              {t("Random server")}
            </Button>
            <Button
              variant="secondary"
              iconOnly
              onClick={() => onAddFavorite({ placeId: playPlace, name, iconUrl: icon })}
              aria-label={t("Add to favorites")}
              title={t("Add to favorites")}
            >
              <Star size={15} strokeWidth={1.8} aria-hidden="true" />
            </Button>
            {page?.url && (
              <Button
                variant="ghost"
                iconOnly
                onClick={() => openLink(placeId, page.url)}
                aria-label={t("Open on roblox.com")}
                title={t("Open on roblox.com")}
              >
                <ExternalLink size={15} strokeWidth={1.8} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  function about() {
    if (!page) {
      return loading ? (
        <div className="gp-about" aria-hidden="true">
          <div className="gl-shimmer gl-bar gp-bar-line" />
          <div className="gl-shimmer gl-bar gp-bar-line" />
          <div className="gl-shimmer gl-bar gp-bar-line gl-bar-short" />
        </div>
      ) : null;
    }
    const passes = allPasses ? page.passes : page.passes.slice(0, PASSES_PREVIEW);
    const facts: { label: string; value: string }[] = [
      { label: t("Genre"), value: page.genre },
      { label: t("Server size"), value: page.maxPlayers > 0 ? whole.format(page.maxPlayers) : "" },
      { label: t("Created"), value: date(page.created) },
      { label: t("Updated"), value: date(page.updated) },
    ].filter((fact) => fact.value);
    return (
      <div className="gp-about">
        <section aria-labelledby="gp-about-title">
          <h3 id="gp-about-title" className="gp-h">
            {t("About")}
          </h3>
          <Description text={page.description} />
          {facts.length > 0 && (
            <dl className="gp-facts">
              {facts.map((fact) => (
                <div key={fact.label}>
                  <dt>{fact.label}</dt>
                  <dd>{fact.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>

        {page.links.length > 0 && (
          <section aria-labelledby="gp-links-title">
            <h3 id="gp-links-title" className="gp-h">
              {t("Links")}
            </h3>
            <ul className="gp-links">
              {page.links.map((link) => (
                <li key={link.url}>
                  <button
                    type="button"
                    className="gp-link"
                    onClick={() => openLink(placeId, link.url)}
                    title={link.url}
                    data-testid="game-page-link"
                  >
                    <span className="gp-link-icon" data-picture={link.iconUrl ? "true" : undefined}>
                      {link.iconUrl ? <GroupPicture src={link.iconUrl} fallback={linkIcon(link.kind)} /> : linkIcon(link.kind)}
                    </span>
                    <span className="gp-link-text">
                      <span className="gp-link-title">{link.title}</span>
                      <span className="gp-link-kind">{link.kind === "Group" || link.kind === "RobloxGroup" ? t("Group") : link.kind}</span>
                    </span>
                    <ExternalLink size={13} strokeWidth={1.8} aria-hidden="true" className="gp-link-out" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="gp-passes-title">
          <h3 id="gp-passes-title" className="gp-h">
            {t("Game passes")}
            {page.passes.length > 0 && <span className="gp-count">{page.passes.length}</span>}
          </h3>
          {page.passes.length === 0 ? (
            <p className="gp-muted">
              {page.missing.includes("passes")
                ? t("Could not load the game passes.")
                : t("This game has no game passes.")}
            </p>
          ) : (
            <>
              <ul className="gp-passes">
                {passes.map((pass) => (
                  <li key={pass.id}>
                    <button
                      type="button"
                      className="gp-pass"
                      onClick={() => openLink(placeId, pass.url)}
                      title={t("Open {{name}} on roblox.com", { name: pass.name })}
                    >
                      <span className="gp-pass-art">
                        {pass.iconUrl ? (
                          <img src={pass.iconUrl} alt="" draggable={false} />
                        ) : (
                          <Ticket size={22} strokeWidth={1.5} aria-hidden="true" />
                        )}
                      </span>
                      <span className="gp-pass-name">{pass.name}</span>
                      <span className="gp-pass-price" data-off={pass.price === null || undefined}>
                        {pass.price === null ? t("Not on sale") : `R$ ${whole.format(pass.price)}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {page.passes.length > PASSES_PREVIEW && (
                <button type="button" className="gp-more" onClick={() => setAllPasses((v) => !v)} aria-expanded={allPasses}>
                  {allPasses ? t("Show less") : t("Show all {{count}}", { count: page.passes.length })}
                </button>
              )}
            </>
          )}
        </section>
      </div>
    );
  }

  function layout(parts: ServersTabParts) {
    return (
      <div className="gp" data-testid="game-page">
        <div className="gp-top">
          {parts.placeField}
          <Button variant="ghost" size="sm" onClick={onPasteLink}>
            <Link2 size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Paste a join link")}
          </Button>
          {page && loading && (
            <span className="gl-updating gp-top-end">
              <RefreshCw size={13} strokeWidth={1.8} className="animate-spin" aria-hidden="true" />
              {t("Updating...")}
            </span>
          )}
        </div>

        {!parts.hasPlace ? (
          <div className="gl-empty gp-empty">
            <Search size={26} strokeWidth={1.5} aria-hidden="true" />
            <p className="gl-empty-title">{t("Open a game")}</p>
            <p className="gl-empty-text">
              {t("Type a Place ID or paste a game link above, or click a game in the Games tab, to see its page and servers.")}
            </p>
          </div>
        ) : (
          <>
            {header()}
            <div className="gp-body">
              {about()}
              <section className="gp-servers" aria-labelledby="gp-servers-title">
                <div className="gp-servers-head">
                  <h3 id="gp-servers-title" className="gp-h">
                    {t("Servers")}
                  </h3>
                  <div className="gp-servers-actions">{parts.actions}</div>
                </div>
                <div className="srv-controls">{parts.filters}</div>
                {parts.summary}
                {parts.access}
                <FriendServersSection
                  state={friends}
                  userIds={serverProps.userIds}
                  servers={parts.cards.all}
                  launchAll={serverProps.launchAll}
                  onLaunchStarted={serverProps.onLaunchStarted}
                  onRandomServer={() => onRandomServer(playPlace)}
                />
                {parts.privateServers}
                <SavedVipLinks placeId={placeId} name={name} iconUrl={icon} onJoinVip={onJoinVip} validateLink={validateLink} checkUserId={userId} />
                <section className="srv-section" aria-labelledby="srv-public-title">
                  <div className="srv-section-head">
                    <h4 id="srv-public-title" className="srv-section-title">
                      <Globe size={13} strokeWidth={1.9} aria-hidden="true" />
                      {t("Public servers")}
                    </h4>
                  </div>
                  <PublicServerGrid cards={parts.cards} friends={friendsOnServer} friendFace={friends.face} />
                </section>
              </section>
            </div>
          </>
        )}
      </div>
    );
  }

  return <ServersTab {...serverProps} layout={layout} pageSize={SERVERS_PAGE} privateView="cards" />;
}
