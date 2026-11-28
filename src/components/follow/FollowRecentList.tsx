/**
 * "Recent" de cada metade da aba Follow: até cinco links ou jogadores usados
 * por último. Clicar só **preenche** o campo e mostra a prévia — quem lança
 * continua sendo o botão Join/Follow, para um clique solto não abrir conta.
 */
import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Gamepad2, User } from "lucide-react";
import { useTr } from "../../i18n/text";
import { loadGameIdentity } from "../../hooks/useGameIdentity";
import { Button } from "../ui/Button";
import { useLinkKindLabel } from "./followPreviews";
import type { RecentFollowLink, RecentFollowPlayer } from "./followRecents";

function RecentHead({ id, onClear }: { id: string; onClear: () => void }) {
  const t = useTr();
  return (
    <div className="fw-recent-head">
      <h4 id={id} className="fw-recent-title">
        {t("Recent")}
      </h4>
      <Button variant="ghost" size="sm" onClick={onClear} className="fw-recent-clear">
        {t("Clear")}
      </Button>
    </div>
  );
}

/** Nome e ícone dos jogos dos links, pelo cache comum (`batched_get_game_info`). */
function useGameNames(placeIds: number[], viewerUserId: number | null) {
  const [games, setGames] = useState<Record<number, { name: string | null; iconUrl: string | null }>>({});
  const key = placeIds.join(",");
  useEffect(() => {
    let alive = true;
    for (const placeId of placeIds) {
      void loadGameIdentity(placeId, viewerUserId).then((g) => {
        if (alive) setGames((prev) => ({ ...prev, [placeId]: { name: g.name, iconUrl: g.iconUrl } }));
      });
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, viewerUserId]);
  return games;
}

export function RecentLinksList({
  id,
  links,
  viewerUserId,
  onPick,
  onClear,
}: {
  id: string;
  links: RecentFollowLink[];
  viewerUserId: number | null;
  onPick: (link: RecentFollowLink) => void;
  onClear: () => void;
}) {
  const t = useTr();
  const kindLabel = useLinkKindLabel();
  const games = useGameNames(
    [...new Set(links.map((l) => l.placeId))],
    viewerUserId
  );
  if (links.length === 0) return null;
  return (
    <section className="fw-recent" aria-labelledby={id} data-testid="follow-recent-links">
      <RecentHead id={id} onClear={onClear} />
      <ul className="fw-recent-list">
        {links.map((link) => {
          const game = games[link.placeId];
          const name = game?.name ?? t("Place {{placeId}}", { placeId: String(link.placeId) });
          return (
            <li key={link.raw}>
              <button type="button" className="fw-recent-item" onClick={() => onPick(link)} title={link.raw}>
                <span className="fw-recent-art" aria-hidden="true">
                  {game?.iconUrl ? <img src={game.iconUrl} alt="" /> : <Gamepad2 size={14} strokeWidth={1.8} />}
                </span>
                <span className="fw-recent-text">
                  <span className="fw-recent-name truncate">{name}</span>
                  <span className="fw-recent-sub truncate">{kindLabel(link.kind)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function RecentPlayersList({
  id,
  players,
  onPick,
  onClear,
}: {
  id: string;
  players: RecentFollowPlayer[];
  onPick: (player: RecentFollowPlayer) => void;
  onClear: () => void;
}) {
  const [avatars, setAvatars] = useState<Record<number, string>>({});
  const key = players.map((p) => p.userId).join(",");
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const ids = key.split(",").map(Number);
    invoke<{ targetId: number; imageUrl?: string | null }[]>("batched_get_avatar_headshots", {
      userIds: ids,
      size: "150x150",
    })
      .then((shots) => {
        if (!alive || !Array.isArray(shots)) return;
        const next: Record<number, string> = {};
        for (const s of shots) if (s?.imageUrl) next[s.targetId] = s.imageUrl;
        setAvatars(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [key]);

  if (players.length === 0) return null;
  return (
    <section className="fw-recent" aria-labelledby={id} data-testid="follow-recent-players">
      <RecentHead id={id} onClear={onClear} />
      <ul className="fw-recent-list">
        {players.map((player) => (
          <li key={player.userId}>
            <button type="button" className="fw-recent-item" onClick={() => onPick(player)}>
              <span className="fw-recent-art fw-recent-art-round" aria-hidden="true">
                {avatars[player.userId] ? <img src={avatars[player.userId]} alt="" /> : <User size={14} strokeWidth={1.8} />}
              </span>
              <span className="fw-recent-text">
                <span className="fw-recent-name truncate">{player.displayName || player.username}</span>
                <span className="fw-recent-sub truncate">@{player.username}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
