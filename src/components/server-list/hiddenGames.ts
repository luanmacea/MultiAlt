/**
 * Jogos escondidos da aba Games da Choose Game (o "Hide" do card).
 *
 * Só esconde da vitrine e da busca: não apaga favorito nem recente, e "Show
 * hidden" na própria aba traz todos de volta. Mora no `localStorage` (as
 * listas de jogos da tela já moram lá), por isso é deste computador só.
 */
const STORAGE_KEY = "ram_hidden_games";

export function loadHiddenGames(): Set<number> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return new Set();
    return new Set(list.map(Number).filter((id) => Number.isFinite(id) && id > 0));
  } catch {
    return new Set();
  }
}

function save(ids: Set<number>) {
  try {
    if (ids.size === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Sem storage: o jogo some só até a aba fechar.
  }
}

/** Esconde um jogo e devolve a lista atualizada. */
export function hideGame(placeId: number): Set<number> {
  const ids = loadHiddenGames();
  if (placeId > 0) ids.add(placeId);
  save(ids);
  return ids;
}

/** Traz de volta todos os jogos escondidos. */
export function unhideAllGames(): Set<number> {
  save(new Set());
  return new Set();
}
