/**
 * Ajudantes puros das fileiras do Descobrir no formato da página Charts do
 * Roblox (roblox.com/charts): filtros de aparelho e país, a chave do cache, a
 * leitura de uma página de fileiras e a fila de pedidos (no máximo 2 por vez,
 * esperando mais a cada 429). Ver docs/features/server-list.md, "Descobrir".
 */
import type { GameEntry } from "./types";

/** Os aparelhos do filtro da Charts (o backend recusa outro valor). */
export const CHART_DEVICES = [
  "computer",
  "all",
  "high_end_phone",
  "low_end_phone",
  "high_end_tablet",
  "low_end_tablet",
  "console",
  "vr",
] as const;

export interface ChartFilters {
  device: string;
  country: string;
}

export interface ChartRow {
  /** O `sortId` do Roblox (ex.: `top-trending`). */
  key: string;
  title: string;
  subtitle: string | null;
  /** O texto do "ⓘ" da Charts: como a fileira é montada. */
  info: string | null;
  games: GameEntry[];
  /** Mais jogos desta fileira (`get-sort-content` com `pageToken`). */
  nextPageToken: string | null;
  /** A fileira veio sem jogos: o conteúdo é pedido quando ela aparece na tela. */
  needsContent: boolean;
}

export interface ChartFilterOptions {
  devices: string[];
  countries: { id: string; name: string }[];
}

export interface ChartPage {
  rows: ChartRow[];
  options: ChartFilterOptions | null;
  nextSortsPageToken: string | null;
  /** Gênero que já veio em cada jogo (`genreL1`): o filtro de gênero não precisa pedir. */
  genres: Map<number, string>;
}

/** Cartões com ícone pedido quando uma fileira aparece (o resto, só na grade da fileira). */
export const CHART_ROW_ICONS = 12;
/** Cartões numa fileira; a seta "→" abre a grade com todos. */
export const CHART_ROW_CARDS = 24;
/** Quanto tempo o que veio para um aparelho+país vale sem perguntar de novo. */
export const CHARTS_FRESH_MS = 10 * 60_000;

const FILTERS_KEY = "ram.games.charts";

function regionOf(tag: string): string | null {
  try {
    const region = new Intl.Locale(tag).region;
    return region && /^[A-Za-z]{2}$/.test(region) ? region.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Aparelho: computador (é um app de PC). País: a região do idioma do sistema
 * (`pt-BR` → `br`), o primeiro idioma que diga uma; sem nenhuma, todos os
 * lugares. Nada de pedido à rede só para isso.
 */
export function defaultChartFilters(
  languages: readonly string[],
): ChartFilters {
  for (const tag of languages) {
    const region = regionOf(tag);
    if (region) return { device: "computer", country: region };
  }
  return { device: "computer", country: "all" };
}

function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0)
    return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

const isDevice = (value: unknown): value is string =>
  typeof value === "string" &&
  (CHART_DEVICES as readonly string[]).includes(value);
const isCountry = (value: unknown): value is string =>
  typeof value === "string" && (value === "all" || /^[a-z]{2}$/.test(value));

/** O que a pessoa escolheu da última vez; senão, o padrão do aparelho. */
export function loadChartFilters(
  languages: readonly string[] = systemLanguages(),
): ChartFilters {
  const fallback = defaultChartFilters(languages);
  try {
    const raw = JSON.parse(
      localStorage.getItem(FILTERS_KEY) ?? "null",
    ) as Partial<ChartFilters> | null;
    return {
      device: isDevice(raw?.device) ? raw.device : fallback.device,
      country: isCountry(raw?.country) ? raw.country : fallback.country,
    };
  } catch {
    return fallback;
  }
}

export function saveChartFilters(filters: ChartFilters): void {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // Sem armazenamento: a escolha vale até fechar a tela.
  }
}

export function chartsCacheKey(filters: ChartFilters): string {
  return `${filters.device}|${filters.country}`;
}

export function chartsCacheIsFresh(
  entry: { loadedAt: number },
  now: number,
): boolean {
  return now - entry.loadedAt < CHARTS_FRESH_MS;
}

/** Id de sessão dos pedidos da Charts (o mesmo em todas as páginas de um aparelho+país). */
export function newChartSessionId(): string {
  try {
    if (
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
    )
      return crypto.randomUUID();
  } catch {
    // segue para o reserva
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

type RawSort = {
  sortId?: unknown;
  sortDisplayName?: unknown;
  contentType?: unknown;
  subtitle?: unknown;
  topicLayoutData?: { infoText?: unknown } | null;
  games?: unknown;
  nextPageToken?: unknown;
  filters?: unknown;
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

function filterOptions(raw: RawSort): ChartFilterOptions | null {
  if (!Array.isArray(raw.filters)) return null;
  let devices: string[] = [];
  let countries: { id: string; name: string }[] = [];
  for (const filter of raw.filters as {
    filterType?: unknown;
    filterOptions?: unknown;
  }[]) {
    const options = Array.isArray(filter?.filterOptions)
      ? (filter.filterOptions as {
          optionId?: unknown;
          optionDisplayName?: unknown;
        }[])
      : [];
    if (filter?.filterType === "device") {
      devices = options.map((o) => o?.optionId).filter(isDevice);
    } else if (filter?.filterType === "country") {
      countries = options
        .filter((o) => isCountry(o?.optionId))
        .map((o) => ({
          id: o.optionId as string,
          name: text(o.optionDisplayName) ?? (o.optionId as string),
        }));
    }
  }
  return devices.length || countries.length ? { devices, countries } : null;
}

/** O gênero que o próprio jogo trouxe; "All" e vazio não dizem nada ao filtro. */
function genresOf(rawGames: unknown[], into: Map<number, string>) {
  for (const game of rawGames as {
    universeId?: unknown;
    genreL1?: unknown;
  }[]) {
    const id = typeof game?.universeId === "number" ? game.universeId : 0;
    const genre = text(game?.genreL1);
    if (id > 0 && genre && genre.toLowerCase() !== "all")
      into.set(id, genre.slice(0, 40));
  }
}

/**
 * Uma resposta do `get-sorts` (ou do `get-sort-content`, que é uma fileira só)
 * vira fileiras na ordem do Roblox. A entrada `Filters` não é fileira: dela
 * saem as escolhas de aparelho e país. O que não é jogo fica de fora.
 */
export function parseChartPage(
  response: unknown,
  convert: (raw: unknown[]) => GameEntry[],
): ChartPage {
  const body = (response && typeof response === "object" ? response : {}) as {
    sorts?: unknown;
    nextSortsPageToken?: unknown;
  };
  const sorts: RawSort[] = Array.isArray(body.sorts)
    ? (body.sorts as RawSort[])
    : [];
  const rows: ChartRow[] = [];
  const genres = new Map<number, string>();
  let options: ChartFilterOptions | null = null;
  for (const [index, sort] of sorts.entries()) {
    if (!sort || typeof sort !== "object") continue;
    if (sort.contentType === "Filters") {
      options = filterOptions(sort) ?? options;
      continue;
    }
    // Sem contentType, vale se trouxer jogos (formato mais antigo do get-sorts).
    if (
      sort.contentType !== undefined
        ? sort.contentType !== "Games"
        : !Array.isArray(sort.games)
    )
      continue;
    const key = text(sort.sortId) ?? `sort-${index}`;
    const rawGames = Array.isArray(sort.games) ? (sort.games as unknown[]) : [];
    genresOf(rawGames, genres);
    rows.push({
      key,
      title: text(sort.sortDisplayName) ?? key,
      subtitle: text(sort.subtitle),
      info: text(sort.topicLayoutData?.infoText),
      games: convert(rawGames),
      nextPageToken: text(sort.nextPageToken),
      needsContent: !Array.isArray(sort.games) || rawGames.length === 0,
    });
  }
  return {
    rows,
    options,
    nextSortsPageToken: text(body.nextSortsPageToken),
    genres,
  };
}

/** O backend devolve `"... (status 429) ..."` quando o Roblox continua limitando. */
export function isRateLimited(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b429\b/.test(message);
}

interface QueueOptions {
  concurrency?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Pausas depois de cada 429 seguido; acabou a lista, o erro volta para a fileira. */
  delays?: number[];
}

/**
 * Fila dos pedidos da Charts: no máximo `concurrency` por vez. Um 429 pausa a
 * fila inteira (quem estava esperando também espera) por um tempo que cresce a
 * cada 429 seguido; um pedido que dá certo zera a escada.
 */
export class ChartQueue {
  private readonly concurrency: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly delays: number[];
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private pause: Promise<void> | null = null;
  private level = 0;

  constructor({
    concurrency = 2,
    sleep,
    delays = [2_000, 5_000, 10_000],
  }: QueueOptions = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.sleep =
      sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.delays = delays;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.slot();
    try {
      for (let attempt = 0; ; attempt += 1) {
        while (this.pause) await this.pause;
        try {
          const result = await task();
          this.level = 0;
          return result;
        } catch (error) {
          if (!isRateLimited(error) || attempt >= this.delays.length)
            throw error;
          if (!this.pause) {
            const wait =
              this.delays[Math.min(this.level, this.delays.length - 1)];
            this.level += 1;
            this.pause = this.sleep(wait).then(() => {
              this.pause = null;
            });
          }
        }
      }
    } finally {
      this.release();
    }
  }

  private async slot(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active += 1;
      return;
    }
    // A vaga passa direto de quem terminou para quem espera (`release`).
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.active -= 1;
  }
}

/** Nome do país no idioma da tela; sem o Intl, o nome que o Roblox mandou. */
export function countryLabel(
  id: string,
  fallback: string,
  language: string,
): string {
  if (id === "all") return fallback;
  try {
    const names = new Intl.DisplayNames([language], { type: "region" });
    return names.of(id.toUpperCase()) ?? fallback;
  } catch {
    return fallback;
  }
}
