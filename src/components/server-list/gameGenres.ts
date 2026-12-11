/**
 * Ajudantes puros da aba Descobrir: a escolha entre prateleiras e grade, e o
 * filtro de gênero (pedido sob demanda, em blocos de 50, no máximo 2 pedidos).
 */
import type { GameSection } from "./GamesTab";
import type { GameEntry } from "./types";

export type GamesView = "shelves" | "grid";

/** Gênero já conhecido por universo, nesta sessão: voltar ao filtro não pede de novo. */
export const genreCache = new Map<number, string>();

const VIEW_KEY = "ram.games.view";

/** Jogos por pedido de gêneros (o mesmo teto do backend). */
export const GENRE_BLOCK = 50;
/** Quantos jogos, no máximo, têm o gênero pedido numa abertura do filtro (2 pedidos). */
export const GENRE_MAX_GAMES = 100;

export function loadGenreView(): GamesView {
  try {
    return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "shelves";
  } catch {
    return "shelves";
  }
}

export function saveGenreView(view: GamesView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Sem armazenamento: a escolha vale só até fechar a tela.
  }
}

/**
 * Os universos que ainda não têm gênero guardado, sem repetir, em blocos de
 * até 50 e no máximo 100 jogos no total, na ordem em que aparecem.
 */
export function universesToAsk(sections: GameSection[], known: Map<number, string>): number[][] {
  const wanted: number[] = [];
  const seen = new Set<number>();
  for (const section of sections) {
    for (const game of section.games) {
      const id = game.universeId ?? 0;
      if (!(id > 0) || seen.has(id) || known.has(id)) continue;
      seen.add(id);
      if (wanted.length < GENRE_MAX_GAMES) wanted.push(id);
    }
  }
  const blocks: number[][] = [];
  for (let i = 0; i < wanted.length; i += GENRE_BLOCK) blocks.push(wanted.slice(i, i + GENRE_BLOCK));
  return blocks;
}

/** Os gêneros presentes entre os jogos, do mais comum ao menos (empate: ordem alfabética). */
export function genreCounts(games: GameEntry[], genres: Map<number, string>): { genre: string; count: number }[] {
  const counts = new Map<string, number>();
  const seen = new Set<number>();
  for (const game of games) {
    const id = game.universeId ?? 0;
    const genre = genres.get(id);
    if (!genre || seen.has(id)) continue;
    seen.add(id);
    counts.set(genre, (counts.get(genre) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([genre, count]) => ({ genre, count }))
    .sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre));
}
