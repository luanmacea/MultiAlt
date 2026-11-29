import { Link2 } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { FavoriteVipPanel } from "../server-list/FavoriteVipPanel";
import type { FavoriteGame, VipServer } from "../server-list/types";
import { useFavorites } from "../server-list/useFavorites";

/**
 * "Saved VIP links" na página do jogo (dono, 28/11/2026: "não tem como eu cadastrar os links dos vip servers aqui,
 * faz eu poder ver/gerenciar eles aqui, mostrando o que está válido e não"). É o mesmo painel do balão dos Favoritos
 * (`FavoriteVipPanel`): adicionar, entrar, editar e remover, e na PRO a conferência de cada link. Os VIPs moram no
 * favorito do jogo; salvar um link num jogo que ainda não é favorito o põe nos Favoritos (a tela avisa).
 */
export function SavedVipLinks({
  placeId,
  name,
  iconUrl,
  onJoinVip,
  validateLink,
}: {
  placeId: number;
  name: string;
  iconUrl: string | null;
  onJoinVip?: (game: FavoriteGame, vip: VipServer) => void;
  validateLink?: (link: string) => Promise<string | null>;
}) {
  const t = useTr();
  const store = useStore();
  const { favorites, persist } = useFavorites();
  const favorite = favorites.find((f) => f.placeId === placeId) ?? null;
  const game: FavoriteGame = favorite ?? { placeId, name: name || String(placeId), iconUrl, addedAt: 0 };
  return (
    <section className="srv-section" aria-labelledby="srv-vip-title">
      <div className="srv-section-head">
        <h4 id="srv-vip-title" className="srv-section-title">
          <Link2 size={13} strokeWidth={1.9} aria-hidden="true" />
          {t("Saved VIP links")}
        </h4>
      </div>
      {!favorite ? <p className="srv-hint">{t("Saving a link here also adds this game to your Favorites.")}</p> : null}
      <div className="gp-vip-links">
        <FavoriteVipPanel
          game={game}
          persist={persist}
          addToast={store.addToast}
          onJoinGame={() => undefined}
          onJoinVip={(vip) => onJoinVip?.(game, vip)}
          validateLink={validateLink}
          showJoinGame={false}
        />
      </div>
    </section>
  );
}
