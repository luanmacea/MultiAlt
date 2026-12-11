import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SessionCache } from "../../utils/sessionCache";
import {
  ChartQueue,
  chartsCacheIsFresh,
  chartsCacheKey,
  newChartSessionId,
  parseChartPage,
  type ChartFilterOptions,
  type ChartFilters,
  type ChartRow,
} from "./discoverCharts";
import type { GameEntry } from "./types";

/**
 * Estado das fileiras do Descobrir (formato Charts) de um aparelho+país.
 *
 * - **Cache por aparelho+país** (`chartsCache`, só memória): voltar à aba ou a
 *   um filtro já visto mostra na hora; passados 10 minutos, pergunta de novo
 *   por trás. Guarda o id de sessão junto: o token de página do Roblox o leva
 *   dentro, então todas as páginas e fileiras daquele filtro usam o mesmo.
 * - **Sem rajada:** a primeira página vem na abertura; a próxima, quando o fim
 *   da lista aparece; o conteúdo de uma fileira que veio vazia, quando ela
 *   aparece. Tudo passa pela mesma fila (2 por vez, espera crescente no 429).
 * - **Erro de uma fileira fica nela** (`rowErrors`); o da primeira página vira o
 *   aviso da tela, o da página seguinte, uma linha no fim.
 */
interface ChartsEntry {
  sessionId: string;
  rows: ChartRow[];
  options: ChartFilterOptions | null;
  nextSortsPageToken: string | null;
  loadedAt: number;
}

const chartsCache = new SessionCache<ChartsEntry>(8);
let queue = new ChartQueue({ concurrency: 2 });

/** Os testes trocam a fila (pausas zeradas). */
export function setChartQueueForTests(next: ChartQueue) {
  queue = next;
}

const identity = (game: GameEntry) =>
  game.universeId ? `u${game.universeId}` : `p${game.placeId}`;

function iconsOf(rows: ChartRow[]): Map<number, string> {
  const icons = new Map<number, string>();
  for (const row of rows)
    for (const game of row.games)
      if (game.iconUrl) icons.set(game.placeId, game.iconUrl);
  return icons;
}

function withIcons(rows: ChartRow[], icons: Map<number, string>): ChartRow[] {
  if (icons.size === 0) return rows;
  return rows.map((row) => ({
    ...row,
    games: row.games.map((g) =>
      !g.iconUrl && icons.has(g.placeId)
        ? { ...g, iconUrl: icons.get(g.placeId) ?? null }
        : g,
    ),
  }));
}

export interface DiscoverCharts {
  rows: ChartRow[];
  options: ChartFilterOptions | null;
  /** Primeira página a caminho e nada guardado para mostrar. */
  loading: boolean;
  /** Atualizando por trás do que já está na tela. */
  updating: boolean;
  error: string | null;
  hasMore: boolean;
  moreLoading: boolean;
  moreError: string | null;
  rowLoading: Set<string>;
  rowErrors: Map<string, string>;
  reload: () => void;
  loadMore: () => void;
  loadRow: (key: string, more?: boolean) => void;
  ensureIcons: (games: GameEntry[]) => void;
}

interface Options {
  enabled: boolean;
  filters: ChartFilters;
  iconUserId: number | null;
  convert: (raw: unknown[]) => GameEntry[];
  onGenres: (genres: Map<number, string>) => void;
}

export function useDiscoverCharts({
  enabled,
  filters,
  iconUserId,
  convert,
  onGenres,
}: Options): DiscoverCharts {
  const key = chartsCacheKey(filters);
  const [entry, setEntry] = useState<ChartsEntry | null>(
    () => chartsCache.get(key) ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreLoading, setMoreLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [rowLoading, setRowLoading] = useState<Set<string>>(() => new Set());
  const [rowErrors, setRowErrors] = useState<Map<string, string>>(
    () => new Map(),
  );

  const entryRef = useRef(entry);
  entryRef.current = entry;
  const keyRef = useRef(key);
  keyRef.current = key;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const live = useRef({ convert, onGenres, iconUserId });
  live.current = { convert, onGenres, iconUserId };
  const iconsAsked = useRef(new Set<number>());
  const rowsInFlight = useRef(new Set<string>());
  const moreInFlight = useRef(false);

  /** Grava no estado e no cache do filtro em que o pedido saiu (não no atual). */
  const commit = useCallback(
    (forKey: string, update: (prev: ChartsEntry) => ChartsEntry) => {
      const prev =
        forKey === keyRef.current
          ? entryRef.current
          : (chartsCache.get(forKey) ?? null);
      if (!prev) return;
      const next = update(prev);
      chartsCache.set(forKey, next);
      if (forKey === keyRef.current) {
        entryRef.current = next;
        setEntry(next);
      }
    },
    [],
  );

  const loadFirstPage = useCallback(
    async (forKey: string, forFilters: ChartFilters, background: boolean) => {
      const sessionId =
        chartsCache.get(forKey)?.sessionId ?? newChartSessionId();
      if (background) setUpdating(true);
      else setLoading(true);
      setError(null);
      try {
        const response = await queue.run(() =>
          invoke<unknown>("get_discover_sorts", {
            device: forFilters.device,
            country: forFilters.country,
            sessionId,
            sortsPageToken: null,
          }),
        );
        const page = parseChartPage(response, live.current.convert);
        live.current.onGenres(page.genres);
        const known = iconsOf(chartsCache.get(forKey)?.rows ?? []);
        const next: ChartsEntry = {
          sessionId,
          rows: withIcons(page.rows, known),
          options: page.options ?? chartsCache.get(forKey)?.options ?? null,
          nextSortsPageToken: page.nextSortsPageToken,
          loadedAt: Date.now(),
        };
        chartsCache.set(forKey, next);
        if (forKey === keyRef.current) {
          entryRef.current = next;
          setEntry(next);
          setRowErrors(new Map());
          setMoreError(null);
        }
      } catch (e) {
        if (forKey === keyRef.current) setError(String(e));
      } finally {
        if (forKey === keyRef.current) {
          setLoading(false);
          setUpdating(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!enabled) return;
    const cached = chartsCache.get(key) ?? null;
    entryRef.current = cached;
    setEntry(cached);
    setError(null);
    setMoreError(null);
    setRowErrors(new Map());
    setLoading(false);
    setUpdating(false);
    if (cached && chartsCacheIsFresh(cached, Date.now())) return;
    void loadFirstPage(key, filtersRef.current, cached !== null);
  }, [enabled, key, loadFirstPage]);

  const reload = useCallback(() => {
    void loadFirstPage(
      keyRef.current,
      filtersRef.current,
      entryRef.current !== null,
    );
  }, [loadFirstPage]);

  const loadMore = useCallback(() => {
    const current = entryRef.current;
    const token = current?.nextSortsPageToken;
    if (!current || !token || moreInFlight.current) return;
    const forKey = keyRef.current;
    const forFilters = filtersRef.current;
    moreInFlight.current = true;
    setMoreLoading(true);
    setMoreError(null);
    void queue
      .run(() =>
        invoke<unknown>("get_discover_sorts", {
          device: forFilters.device,
          country: forFilters.country,
          sessionId: current.sessionId,
          sortsPageToken: token,
        }),
      )
      .then((response) => {
        const page = parseChartPage(response, live.current.convert);
        live.current.onGenres(page.genres);
        commit(forKey, (prev) => {
          const have = new Set(prev.rows.map((r) => r.key));
          return {
            ...prev,
            // Ícone já recebido vale para o mesmo jogo nas fileiras novas (não é pedido de novo).
            rows: [
              ...prev.rows,
              ...withIcons(
                page.rows.filter((r) => !have.has(r.key)),
                iconsOf(prev.rows),
              ),
            ],
            nextSortsPageToken: page.nextSortsPageToken,
            options: prev.options ?? page.options,
          };
        });
      })
      .catch((e) => {
        if (forKey === keyRef.current) setMoreError(String(e));
      })
      .finally(() => {
        moreInFlight.current = false;
        if (forKey === keyRef.current) setMoreLoading(false);
      });
  }, [commit]);

  const loadRow = useCallback(
    (rowKey: string, more = false) => {
      const current = entryRef.current;
      const row = current?.rows.find((r) => r.key === rowKey);
      if (!current || !row) return;
      const pageToken = more ? row.nextPageToken : null;
      if (more && !pageToken) return;
      const forKey = keyRef.current;
      const flight = `${forKey}|${rowKey}`;
      if (rowsInFlight.current.has(flight)) return;
      rowsInFlight.current.add(flight);
      const forFilters = filtersRef.current;
      setRowLoading((prev) => new Set(prev).add(rowKey));
      setRowErrors((prev) => {
        if (!prev.has(rowKey)) return prev;
        const next = new Map(prev);
        next.delete(rowKey);
        return next;
      });
      void queue
        .run(() =>
          invoke<unknown>("get_discover_sort_content", {
            sortId: rowKey,
            device: forFilters.device,
            country: forFilters.country,
            sessionId: current.sessionId,
            pageToken,
          }),
        )
        .then((response) => {
          const body = (
            response && typeof response === "object" ? response : {}
          ) as Record<string, unknown>;
          const page = parseChartPage(
            {
              sorts: [
                {
                  ...body,
                  sortId: rowKey,
                  contentType: body.contentType ?? "Games",
                  games: body.games ?? [],
                },
              ],
            },
            live.current.convert,
          );
          live.current.onGenres(page.genres);
          const loaded = page.rows[0];
          commit(forKey, (prev) => {
            const known = iconsOf(prev.rows);
            return {
              ...prev,
              rows: prev.rows.map((r) => {
                if (r.key !== rowKey) return r;
                const seen = new Set(r.games.map(identity));
                const added = withIcons(
                  [
                    {
                      ...r,
                      games: (loaded?.games ?? []).filter(
                        (g) => !seen.has(identity(g)),
                      ),
                    },
                  ],
                  known,
                )[0].games;
                return {
                  ...r,
                  games: more
                    ? [...r.games, ...added]
                    : withIcons(
                        [{ ...r, games: loaded?.games ?? [] }],
                        known,
                      )[0].games,
                  nextPageToken: loaded?.nextPageToken ?? null,
                  needsContent: false,
                  info: r.info ?? loaded?.info ?? null,
                };
              }),
            };
          });
        })
        .catch((e) => {
          if (forKey !== keyRef.current) return;
          setRowErrors((prev) => new Map(prev).set(rowKey, String(e)));
        })
        .finally(() => {
          rowsInFlight.current.delete(flight);
          if (forKey !== keyRef.current) return;
          setRowLoading((prev) => {
            const next = new Set(prev);
            next.delete(rowKey);
            return next;
          });
        });
    },
    [commit],
  );

  /** Ícones de alguns jogos (os da fileira que apareceu); cada lugar uma vez por sessão da tela. */
  const ensureIcons = useCallback(
    (games: GameEntry[]) => {
      const forKey = keyRef.current;
      for (const game of games) {
        if (
          !(game.placeId > 0) ||
          game.iconUrl ||
          iconsAsked.current.has(game.placeId)
        )
          continue;
        iconsAsked.current.add(game.placeId);
        const placeId = game.placeId;
        void invoke<string | null>("batched_get_game_icon", {
          placeId,
          userId: live.current.iconUserId,
        })
          .catch(() => null)
          .then((url) => {
            if (!url) {
              iconsAsked.current.delete(placeId);
              return;
            }
            commit(forKey, (prev) => ({
              ...prev,
              rows: withIcons(prev.rows, new Map([[placeId, url]])),
            }));
          });
      }
    },
    [commit],
  );

  return {
    rows: entry?.rows ?? [],
    options: entry?.options ?? null,
    loading: loading && !entry,
    updating: updating || (loading && !!entry),
    error,
    hasMore: !!entry?.nextSortsPageToken,
    moreLoading,
    moreError,
    rowLoading,
    rowErrors,
    reload,
    loadMore,
    loadRow,
    ensureIcons,
  };
}
