/**
 * Contadores da linha de visão geral da página Session e do painel de estatísticas do Modo AFK
 * (onda 4 do lote RAM+, 04/12/2026). Tudo em memória desde que o app abriu: nada vai para disco e
 * nada é decidido aqui — só se anota o que o backend já avisou por evento.
 *
 * - aberturas: linha `launch-log` de sucesso no passo `pid` ("Client started"), das duas rotas de launch;
 * - quedas: `roblox-client-health` com `drop` (não conta "não responde" nem verificação humana);
 * - rejoins: ciclo do Auto Rejoin que deu certo (`botting-account-cycle`) e cada conta que a
 *   reconexão automática trouxe de volta (`auto-reconnect.reconnected`).
 */

export interface SessionTally {
  sinceMs: number;
  launches: number;
  drops: number;
  rejoins: number;
}

export type TallyEvent = { type: "launch" } | { type: "drop" } | { type: "rejoin" };

export function newTally(sinceMs: number): SessionTally {
  return { sinceMs, launches: 0, drops: 0, rejoins: 0 };
}

export function applyTallyEvent(tally: SessionTally, event: TallyEvent): SessionTally {
  switch (event.type) {
    case "launch":
      return { ...tally, launches: tally.launches + 1 };
    case "drop":
      return { ...tally, drops: tally.drops + 1 };
    case "rejoin":
      return { ...tally, rejoins: tally.rejoins + 1 };
  }
}

export function tallyEventFromLaunchLog(payload: { level?: string; step?: string } | null | undefined): TallyEvent | null {
  return payload?.level === "success" && payload.step === "pid" ? { type: "launch" } : null;
}

export function tallyEventFromHealth(payload: { userId?: number; drop?: unknown; notResponding?: boolean } | null | undefined): TallyEvent | null {
  return payload?.drop ? { type: "drop" } : null;
}

export function tallyEventFromBotting(payload: { userId?: number; ok?: boolean } | null | undefined): TallyEvent | null {
  return payload?.ok === true ? { type: "rejoin" } : null;
}

export function tallyEventsFromReconnect(payload: { reconnected?: unknown } | null | undefined): TallyEvent[] {
  const list = Array.isArray(payload?.reconnected) ? (payload.reconnected as unknown[]) : [];
  return list.map(() => ({ type: "rejoin" }) as const);
}

type Translate = (text: string, options?: Record<string, unknown>) => string;

/** "12 in game · 2 opening · since 14:02: 31 launches, 1 drop, 4 rejoins" — texto simples, sem caixas. */
export function overviewText({
  tally,
  inGame,
  opening,
  tr,
  formatTime,
}: {
  tally: SessionTally;
  inGame: number;
  opening: number;
  tr: Translate;
  formatTime: (ms: number) => string;
}): string {
  const head: string[] = [];
  if (inGame > 0) head.push(tr("{{count}} in game", { count: inGame }));
  if (opening > 0) head.push(tr("{{count}} opening", { count: opening }));
  if (head.length === 0) head.push(tr("Nothing in game"));

  // O catálogo não usa plural do i18next (chave = frase em inglês): singular à parte.
  const counts: string[] = [];
  if (tally.launches > 0) {
    counts.push(tally.launches === 1 ? tr("1 launch") : tr("{{count}} launches", { count: tally.launches }));
  }
  if (tally.drops > 0) counts.push(tally.drops === 1 ? tr("1 drop") : tr("{{count}} drops", { count: tally.drops }));
  if (tally.rejoins > 0) {
    counts.push(tally.rejoins === 1 ? tr("1 rejoin") : tr("{{count}} rejoins", { count: tally.rejoins }));
  }
  const since = formatTime(tally.sinceMs);
  const tail = counts.length > 0 ? tr("since {{time}}: {{what}}", { time: since, what: counts.join(", ") }) : tr("since {{time}}: nothing yet", { time: since });
  return `${head.join(" · ")} · ${tail}`;
}

/** As corridas do Modo AFK desde que o app abriu: as terminadas somam, a atual anda com o relógio. */
export interface AfkRuns {
  finishedMs: number;
  longestFinishedMs: number;
  currentStartMs: number | null;
}

export const EMPTY_AFK_RUNS: AfkRuns = { finishedMs: 0, longestFinishedMs: 0, currentStartMs: null };

export function applyAfkStatus(
  runs: AfkRuns,
  status: { active?: boolean; startedAtMs?: number | null } | null | undefined,
  now: number
): AfkRuns {
  if (status?.active === true) {
    const started = typeof status.startedAtMs === "number" ? status.startedAtMs : now;
    if (runs.currentStartMs === started) return runs;
    if (runs.currentStartMs === null) return { ...runs, currentStartMs: started };
    // Outra corrida sem ter visto o fim da anterior: fecha a velha no começo da nova.
    const closed = closeRun(runs, started);
    return { ...closed, currentStartMs: started };
  }
  if (runs.currentStartMs === null) return runs;
  return closeRun(runs, now);
}

function closeRun(runs: AfkRuns, endMs: number): AfkRuns {
  const length = Math.max(0, endMs - (runs.currentStartMs ?? endMs));
  return {
    finishedMs: runs.finishedMs + length,
    longestFinishedMs: Math.max(runs.longestFinishedMs, length),
    currentStartMs: null,
  };
}

export function afkRunStats(runs: AfkRuns, now: number): { totalMs: number; longestMs: number } {
  const current = runs.currentStartMs === null ? 0 : Math.max(0, now - runs.currentStartMs);
  return { totalMs: runs.finishedMs + current, longestMs: Math.max(runs.longestFinishedMs, current) };
}
