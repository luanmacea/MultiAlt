import { Link2 } from "lucide-react";
import { lazy, Suspense, useEffect } from "react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { FavoriteVipPanel } from "../server-list/FavoriteVipPanel";
import type { FavoriteGame, VipServer } from "../server-list/types";
import { useFavorites } from "../server-list/useFavorites";
import { IS_PRO_BUILD } from "../../pro/edition";

// Conferir os links VIP (PRO): só a build PRO carrega o conferidor.
const VipLinkChecker = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.VipLinkChecker })))
  : null;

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
  checkUserId = null,
}: {
  placeId: number;
  name: string;
  iconUrl: string | null;
  onJoinVip?: (game: FavoriteGame, vip: VipServer) => void;
  validateLink?: (link: string) => Promise<string | null>;
  /**
   * A conta que confere os links (PRO). Até 03/12/2026 só a fileira Favorites da aba Games montava o conferidor, e
   * nesta página os links apareciam sem dizer se ainda funcionam.
   */
  checkUserId?: number | null;
}) {
  const t = useTr();
  const store = useStore();
  const { favorites, persist } = useFavorites();
  const favorite = favorites.find((f) => f.placeId === placeId) ?? null;
  const game: FavoriteGame = favorite ?? { placeId, name: name || String(placeId), iconUrl, addedAt: 0 };
  // Link salvo antes de o nome do jogo chegar: o favorito nasceu com o número no lugar do nome. Quando o nome chega,
  // ele entra (e o ícone, se faltava). Nome que a pessoa escolheu nunca é trocado (29/11/2026, CI do PR da 3.0.1).
  const placeholderName = favorite !== null && favorite.name === String(placeId);
  useEffect(() => {
    if (!placeholderName || !name) return;
    persist((list) =>
      list.map((f) => (f.placeId === placeId && f.name === String(placeId) ? { ...f, name, iconUrl: f.iconUrl ?? iconUrl } : f)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- persist muda a cada render; o que importa é o nome chegar.
  }, [placeholderName, name, placeId, iconUrl]);
  return (
    <section className="srv-section" aria-labelledby="srv-vip-title">
      <div className="srv-section-head">
        <h4 id="srv-vip-title" className="srv-section-title">
          <Link2 size={13} strokeWidth={1.9} aria-hidden="true" />
          {t("Saved VIP links")}
        </h4>
      </div>
      {!favorite ? <p className="srv-hint">{t("Saving a link here also adds this game to your Favorites.")}</p> : null}
      {VipLinkChecker && favorite ? (
        <Suspense fallback={null}>
          <VipLinkChecker favorites={[favorite]} userId={checkUserId} />
        </Suspense>
      ) : null}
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
