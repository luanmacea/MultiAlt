import { RecentJobsList as RecentServersList } from "./RecentJobsList";
import { RecentGamesList } from "./RecentGamesList";
import { useTr } from "../../i18n/text";
import type { GameEntry } from "./types";

export interface RecentTabProps {
  /** Clicking a recent game: picks it (name and icon go along when known). */
  onSelectGame: (placeId: number, name?: string, iconUrl?: string | null) => void;
  /** "Join Game" da linha: entra no jogo, como na aba Games. */
  onJoinGame: (placeId: number) => void;
  maxRecent: number;
  userId: number | null;
  /** Abre a lista de servidores daquele jogo. */
  onBrowseServers?: (placeId: number) => void;
  /** Salva o jogo nos favoritos (mesma ação da aba Games). */
  onAddFavorite?: (game: GameEntry) => void;
  /** Abre o Auto Rejoin / os Scripts **com este jogo**. */
  onBotting?: (placeId: number) => void;
  onScripts?: (placeId: number) => void;
  /** Lança as contas num servidor sorteado do jogo (ação do card). */
  onRandomServer?: (placeId: number) => void;
  /**
   * Preenche o Job ID do launch com um servidor recente. Sem este callback a
   * coluna de servidores **não aparece**: a tela dona não tem onde pôr o Job ID,
   * e item que não faz nada é pior que item ausente.
   */
  onSelectJob?: (placeId: number | null, raw: string) => void;
  maxRecentJobs?: number;
  /** Ver `RecentGamesList.fill`. */
  fill?: boolean;
  /** Ver `RecentGamesList.layout`. */
  layout?: "list" | "rail";
  /** Toast after "Copy Place ID" in the recent games menu. */
  addToast?: (msg: string) => void;
}

export function RecentTab({
  onSelectGame,
  onJoinGame,
  maxRecent,
  userId,
  onBrowseServers,
  onAddFavorite,
  onBotting,
  onScripts,
  onRandomServer,
  onSelectJob,
  maxRecentJobs = 12,
  fill = true,
  layout = "list",
  addToast,
}: RecentTabProps) {
  const t = useTr();
  const games = (
    <RecentGamesList
      userId={userId}
      maxRecent={maxRecent}
      onSelect={onSelectGame}
      onJoinGame={onJoinGame}
      onBrowseServers={onBrowseServers}
      onAddFavorite={onAddFavorite}
      onBotting={onBotting}
      onScripts={onScripts}
      onRandomServer={onRandomServer}
      fill={fill}
      layout={layout}
      addToast={addToast}
    />
  );

  if (!onSelectJob) return games;

  return (
    <div className="gl-split">
      <section className="gl-split-main" aria-labelledby="recent-games-heading">
        <h3 id="recent-games-heading" className="gl-split-title">
          {t("Games")}
        </h3>
        <div className="gl-split-body">{games}</div>
      </section>
      <section className="gl-split-side" aria-labelledby="recent-servers-heading">
        <h3 id="recent-servers-heading" className="gl-split-title">
          {t("Servers")}
        </h3>
        <div className="gl-split-body">
          <RecentServersList userId={userId} maxRecent={maxRecentJobs} onSelect={onSelectJob} />
        </div>
      </section>
    </div>
  );
}
