import { useEffect, useRef, useState } from "react";
import { useConfirm, usePrompt } from "../../hooks/usePrompt"; // rename asks, remove confirms
import { useTr } from "../../i18n/text";
import { loadGameIdentity } from "../../hooks/useGameIdentity";
import { useGameListsChanged } from "./gameListsSync";
import type { FavoriteGame } from "./types";
import { loadFavorites, updateFavorites } from "./types";

/**
 * A lista de favoritos de uma tela: o que está gravado agora, sempre.
 *
 * Usado pela aba Favorites do Server List e pela fileira Favorites da aba
 * Games da Choose Game (a aba Favorites de lá saiu em 13/11/2026). Três coisas
 * que as duas precisam do mesmo jeito:
 * - outra tela mudou a lista (o "favoritar" de um card, o Server List por
 *   cima): a tela relê (`useGameListsChanged`);
 * - toda mudança parte da lista **gravada agora** (`updateFavorites`), nunca da
 *   cópia desta tela — era gravando a cópia que uma tela apagava o VIP salvo
 *   por outra;
 * - o ícone de quem foi salvo sem ele é completado uma vez por montagem e
 *   gravado, para a próxima abertura não custar rede.
 */
export function useFavorites() {
  const [favorites, setFavorites] = useState<FavoriteGame[]>(() => loadFavorites());
  const backfilledRef = useRef(false);

  useGameListsChanged(() => setFavorites(loadFavorites()));

  // Once per mount: favorites saved without an icon get one, looked up in series.
  useEffect(() => {
    if (backfilledRef.current) return;
    backfilledRef.current = true;
    let cancelled = false;
    void (async () => {
      const pendentes = loadFavorites().filter((f) => !f.iconUrl);
      if (pendentes.length === 0) return;

      const achados = new Map<number, string>();
      for (const favorito of pendentes) {
        const { iconUrl } = await loadGameIdentity(favorito.placeId, null);
        if (cancelled) return;
        if (iconUrl) achados.set(favorito.placeId, iconUrl);
      }
      if (achados.size === 0) return;

      // Lê-muda-grava: o usuário pode ter renomeado ou removido favorito
      // enquanto os ícones vinham.
      const atuais = updateFavorites((lista) =>
        lista.map((f) => (!f.iconUrl && achados.has(f.placeId) ? { ...f, iconUrl: achados.get(f.placeId)! } : f))
      );
      if (atuais) setFavorites(atuais);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * `userDelete` só nas exclusões (e trocas de link) que o usuário pediu:
   * sem ele, `updateFavorites` recusa uma mudança que tiraria favorito ou VIP.
   */
  function persist(
    change: (current: FavoriteGame[]) => FavoriteGame[],
    opts: { userDelete?: boolean } = {}
  ): boolean {
    const saved = updateFavorites(change, opts);
    setFavorites(saved ?? loadFavorites());
    return saved !== null;
  }

  return { favorites, persist };
}

export type PersistFavorites = ReturnType<typeof useFavorites>["persist"];

/** Renomear e remover um favorito (o menu de contexto das duas telas). */
export function useFavoriteCommands(persist: PersistFavorites, addToast: (msg: string) => void) {
  const t = useTr();
  const prompt = usePrompt();
  const confirm = useConfirm();

  async function rename(game: FavoriteGame) {
    const newName = await prompt(t("Rename favorite:"), game.name);
    if (!newName || !newName.trim()) return;
    if (!persist((list) => list.map((f) => (f.placeId === game.placeId ? { ...f, name: newName.trim() } : f))))
      return;
    addToast(t("Renamed"));
  }

  /**
   * Favoritos e seus VIPs só existem neste computador (`localStorage` e o
   * espelho `RAMGameLists.json`): a frase diz o que desaparece, incluindo os
   * VIPs que vão junto.
   */
  async function remove(game: FavoriteGame) {
    const vipCount = (game.vipServers ?? []).length;
    const ok = await confirm(
      vipCount === 0
        ? t('Remove "{{name}}" from favorites? It is deleted from this computer and cannot be recovered.', {
            name: game.name,
          })
        : t(
            'Remove "{{name}}" from favorites? The favorite and its saved VIP servers ({{count}}) are deleted from this computer and cannot be recovered.',
            { name: game.name, count: vipCount }
          ),
      true
    );
    if (!ok) return;
    if (!persist((list) => list.filter((f) => f.placeId !== game.placeId), { userDelete: true })) return;
    addToast(t("No longer a favorite"));
  }

  return { rename, remove };
}
