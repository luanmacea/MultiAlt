import { useState } from "react";
import { EyeOff, Loader2, MapPin, RefreshCw, Shuffle, Users, Wifi } from "lucide-react";
import { Button } from "../ui/Button";
import { useTr } from "../../i18n/text.ts";
import { useJoinByFollowing } from "../friends/JoinByFollowingToggle";
import { CardJoinButton, FaceStack, ServerCard, ServerCardGrid, ServerIdButton, type Face } from "./ServerCard";
import { hasRoomFor, type LaunchAllFn, type ServerRow, type ServersTabCards } from "./ServersTab";
import { usePlayerFaces } from "./playerFaces";
import type { FriendInGame, FriendServer } from "./friendServers";
import type { FriendServersState } from "./useFriendServers";

/**
 * Os servidores da página do jogo (PRO) em cards: os dos amigos em cima e os
 * públicos numa grade embaixo, no desenho dos "Other Servers" do roblox.com
 * (ver `ServerCard.tsx`). A lógica dos públicos (varredura, ordem, região,
 * quem cabe, Join) continua no `ServersTab`; aqui só se desenha o que ele
 * entrega em `parts.cards`.
 */

/** Os amigos como rostos da fileira (com o anel verde de quem está em jogo). */
function friendFaces(friends: FriendInGame[], face: (userId: number) => string | null | undefined): Face[] {
  return friends.map((friend) => ({
    key: `friend-${friend.userId}`,
    src: face(friend.userId),
    label: friend.displayName || friend.name,
    friend: true,
  }));
}

/** "Ana, Bob, Kai": os nomes que cabem; o `title` leva todos. */
function friendNames(friends: FriendInGame[]): string {
  return friends.map((friend) => friend.displayName || friend.name).join(", ");
}

export interface FriendServersSectionProps {
  state: FriendServersState;
  /** Contas selecionadas — todas entram no servidor do amigo. */
  userIds: number[];
  /** Os servidores públicos da varredura (o número de jogadores, quando o do amigo está lá). */
  servers: ServerRow[];
  launchAll: LaunchAllFn;
  onLaunchStarted?: () => void;
  /** Servidor sorteado do jogo, para quem tem o servidor escondido. */
  onRandomServer: () => void;
}

/**
 * "Friends' servers": os servidores em que estão amigos das contas
 * selecionadas, neste jogo. Join entra naquele servidor pelo caminho de
 * launch de sempre — seguindo o amigo quando "Join by following" está ligado
 * (o padrão, que não esbarra no CAPTCHA), ou pelo Job ID quando não. Amigo com
 * o servidor escondido aparece à parte, com o motivo e o servidor sorteado.
 */
export function FriendServersSection({
  state,
  userIds,
  servers,
  launchAll,
  onLaunchStarted,
  onRandomServer,
}: FriendServersSectionProps) {
  const t = useTr();
  const [byFollowing] = useJoinByFollowing();
  const [joining, setJoining] = useState<string | null>(null);
  const { groups, loading, progress, failed, error, reload, face } = state;
  const batchSize = Math.max(userIds.length, 1);
  const total = groups.servers.length + (groups.hidden.length > 0 ? 1 : 0);

  async function join(server: FriendServer) {
    if (joining !== null || userIds.length === 0) return;
    setJoining(server.jobId);
    try {
      if (byFollowing) {
        await launchAll(userIds, server.placeId, "", onLaunchStarted, { followUserId: server.friends[0].userId });
      } else {
        await launchAll(userIds, server.placeId, server.jobId, onLaunchStarted);
      }
    } finally {
      setJoining(null);
    }
  }

  // Sem conta, sem amigo nenhum no jogo e nada mais a dizer: a seção não ocupa espaço.
  if (userIds.length === 0) return null;
  if (!loading && total === 0 && !error && failed === 0) {
    return (
      <section className="srv-section" data-testid="friend-servers" aria-labelledby="srv-friends-title">
        <div className="srv-section-head">
          <h4 id="srv-friends-title" className="srv-section-title">
            <Users size={13} strokeWidth={1.9} aria-hidden="true" />
            {t("Friends' servers")}
          </h4>
          <span className="srv-section-hint">{t("None of your accounts' friends are in this game right now.")}</span>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={reload}
            aria-label={t("Look for friends again")}
            title={t("Look for friends again")}
            className="ms-auto"
          >
            <RefreshCw size={14} strokeWidth={1.8} />
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="srv-section" data-testid="friend-servers" aria-labelledby="srv-friends-title">
      <div className="srv-section-head">
        <h4 id="srv-friends-title" className="srv-section-title">
          <Users size={13} strokeWidth={1.9} aria-hidden="true" />
          {t("Friends' servers")}
          {groups.servers.length > 0 && <span className="srv-section-count">{groups.servers.length}</span>}
        </h4>
        {loading && (
          <span className="gl-updating" data-testid="friend-servers-loading">
            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            {progress && progress.total > 1
              ? t("Looking for friends ({{done}}/{{total}})", { done: progress.done, total: progress.total })
              : t("Looking for friends...")}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          onClick={reload}
          disabled={loading}
          aria-label={t("Look for friends again")}
          title={t("Look for friends again")}
          className="ms-auto"
        >
          <RefreshCw size={14} strokeWidth={1.8} />
        </Button>
      </div>

      {error && <p className="srv-error">{error}</p>}
      {failed > 0 && (
        <p className="srv-section-hint">
          {t("Could not read the friends of {{count}} account(s).", { count: failed })}
        </p>
      )}

      {total === 0 && loading && (
        <ServerCardGrid>
          {[0, 1].map((i) => (
            <li key={i} className="srv-card srv-card-skeleton" aria-hidden="true">
              <span className="srv-faces">
                <span className="srv-face gl-shimmer" />
                <span className="srv-face gl-shimmer" />
              </span>
              <span className="gl-shimmer gl-bar" />
              <span className="gl-shimmer gl-bar gl-bar-short" />
            </li>
          ))}
        </ServerCardGrid>
      )}

      {total > 0 && (
        <ServerCardGrid label={t("Friends' servers")}>
          {groups.servers.map((server) => {
            const row = servers.find((candidate) => candidate.id === server.jobId);
            const room = row ? hasRoomFor(row, batchSize) : true;
            const names = friendNames(server.friends);
            return (
              <ServerCard
                key={`${server.placeId}|${server.jobId}`}
                kind="friend"
                testId="friend-server-card"
                dim={!room}
                heading={
                  <span className="srv-card-title" title={names}>
                    <span className="truncate">{names}</span>
                  </span>
                }
                faces={<FaceStack faces={friendFaces(server.friends, face)} playing={row?.playing ?? server.friends.length} />}
                occupancy={
                  row
                    ? { playing: row.playing, maxPlayers: row.maxPlayers, incoming: batchSize, fits: room }
                    : null
                }
                meta={
                  row ? null : (
                    <span className="srv-card-chip">{t("Not in the scanned list — player count unknown")}</span>
                  )
                }
                action={
                  <CardJoinButton
                    onClick={() => void join(server)}
                    disabled={!room || joining !== null}
                    busy={joining === server.jobId}
                    title={
                      room
                        ? t("Joins {{name}}'s server", { name: server.friends[0].displayName || server.friends[0].name })
                        : t("Not enough room for {{count}} accounts", { count: batchSize })
                    }
                  />
                }
              />
            );
          })}
          {groups.hidden.length > 0 && (
            <ServerCard
              key="hidden"
              kind="hidden"
              testId="friend-hidden-card"
              heading={
                <span className="srv-card-title" title={friendNames(groups.hidden)}>
                  <span className="truncate">{friendNames(groups.hidden)}</span>
                </span>
              }
              faces={<FaceStack faces={friendFaces(groups.hidden, face)} playing={groups.hidden.length} />}
              meta={
                <span
                  className="srv-card-chip"
                  data-tone="muted"
                  title={t("Their privacy settings hide the server. You can join a random server of this game instead.")}
                >
                  <EyeOff size={12} strokeWidth={1.9} aria-hidden="true" />
                  {t("Server not visible")}
                </span>
              }
              action={
                <Button size="sm" variant="secondary" onClick={onRandomServer} className="srv-card-join">
                  <Shuffle size={13} strokeWidth={1.8} aria-hidden="true" />
                  {t("Random server")}
                </Button>
              }
            />
          )}
        </ServerCardGrid>
      )}
    </section>
  );
}

/** Quantos rostos de cada card público são pedidos (os que cabem no card). */
const TOKENS_PER_CARD = 5;

export interface PublicServerGridProps {
  cards: ServersTabCards;
  /** Os amigos de cada servidor (pelo Job ID), para marcar o card. */
  friends: Map<string, FriendInGame[]>;
  friendFace: (userId: number) => string | null | undefined;
}

/** Os servidores públicos em cards, com o "Show more servers" no fim. */
export function PublicServerGrid({ cards, friends, friendFace }: PublicServerGridProps) {
  const t = useTr();
  const tokens = cards.shown.flatMap((row) => (row.playerTokens ?? []).slice(0, TOKENS_PER_CARD));
  const face = usePlayerFaces(tokens);

  return (
    <div className="srv-public" data-testid="public-servers">
      {cards.status}
      {cards.shown.length > 0 && (
        <ServerCardGrid label={t("Public servers")} testId="public-server-grid">
          {cards.shown.map((row) => {
            const room = hasRoomFor(row, cards.batchSize);
            const region = cards.regions.get(row.id);
            const free = Math.max(row.maxPlayers - row.playing, 0);
            const here = friends.get(row.id) ?? [];
            // Amigos primeiro (como no roblox.com), depois quem a lista mostrou.
            const faces: Face[] = [
              ...friendFaces(here, friendFace),
              ...(row.playerTokens ?? []).slice(0, TOKENS_PER_CARD).map((token, i) => ({
                key: `${token}-${i}`,
                src: face(token),
              })),
            ];
            return (
              <ServerCard
                key={row.id}
                testId="public-server-card"
                dim={!room}
                faces={<FaceStack faces={faces} playing={row.playing} />}
                occupancy={{
                  playing: row.playing,
                  maxPlayers: row.maxPlayers,
                  incoming: cards.batchSize,
                  fits: room,
                  note: (
                    <span className="srv-free" data-tight={!room || undefined}>
                      {room
                        ? t("{{free}} free", { free })
                        : t("{{free}} free · needs {{needed}}", { free, needed: cards.batchSize })}
                    </span>
                  ),
                }}
                meta={
                  <>
                    {here.length > 0 && (
                      <span className="srv-card-chip" data-tone="friend" title={friendNames(here)}>
                        <Users size={12} strokeWidth={1.9} aria-hidden="true" />
                        {t("{{count}} friend(s) here", { count: here.length })}
                      </span>
                    )}
                    {region?.denied ? (
                      <span
                        className="srv-chip"
                        data-tone="danger"
                        title={cards.probeAccount ? `${cards.probeAccount}: ${region.error ?? ""}` : region.error ?? undefined}
                      >
                        {t("No permission")}
                      </span>
                    ) : region?.label ? (
                      <span className="srv-card-chip" title={region.label}>
                        <MapPin size={12} strokeWidth={1.8} aria-hidden="true" />
                        <span className="truncate">{region.label}</span>
                      </span>
                    ) : region?.error ? (
                      <span className="srv-card-chip" data-tone="muted" title={region.error}>
                        <MapPin size={12} strokeWidth={1.8} aria-hidden="true" />
                        {t("Unknown region")}
                      </span>
                    ) : null}
                    {row.ping != null && (
                      <span className="srv-card-chip" data-tone="muted" title={t("Ping")}>
                        <Wifi size={12} strokeWidth={1.8} aria-hidden="true" />
                        {t("{{ping}} ms", { ping: row.ping })}
                      </span>
                    )}
                  </>
                }
                id={<ServerIdButton jobId={row.id} onCopy={cards.copyJobId} />}
                action={
                  <CardJoinButton
                    onClick={() => cards.join(row)}
                    disabled={!room || cards.joining !== null}
                    busy={cards.joining === row.id}
                    title={room ? undefined : t("Not enough room for {{count}} accounts", { count: cards.batchSize })}
                  />
                }
              />
            );
          })}
        </ServerCardGrid>
      )}
      {cards.remaining > 0 && (
        <button type="button" className="srv-more" onClick={cards.showMore}>
          {t("Show more servers ({{count}} left)", { count: cards.remaining })}
        </button>
      )}
    </div>
  );
}
