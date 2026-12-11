import type { GameSession } from "../types";

/**
 * Contas em jogo ao longo do tempo (gráfico PRO da aba History, `session_history`). Sai só do
 * histórico que o backend já entrega: cada conta de cada sessão é um intervalo [entrou, saiu]; a
 * série soma os intervalos. Conta ainda em jogo vai até `asOf` (o instante em que o backend
 * contou o tempo); conta sem fim numa sessão encerrada vai até o fim da sessão, sem esticar.
 */
export interface AccountsPoint {
  t: number;
  count: number;
}

export interface AccountsSeries {
  points: AccountsPoint[];
  peak: number;
  from: number;
  to: number;
}

export function accountsOverTime(sessions: readonly GameSession[], asOf: number): AccountsSeries {
  const deltas = new Map<number, number>();
  const bump = (t: number, d: number) => deltas.set(t, (deltas.get(t) ?? 0) + d);
  for (const session of sessions) {
    for (const account of session.accounts ?? []) {
      bump(account.joinedAt, 1);
      // Ainda em jogo: não há saída; a linha segue até `asOf` (abaixo).
      if (account.leftAt === null && session.ongoing) continue;
      const end = account.leftAt ?? session.endedAt ?? account.joinedAt;
      bump(Math.max(end, account.joinedAt), -1);
    }
  }
  const times = [...deltas.keys()].sort((a, b) => a - b);
  const points: AccountsPoint[] = [];
  let count = 0;
  let peak = 0;
  for (const t of times) {
    count += deltas.get(t) ?? 0;
    // Entra e sai no mesmo instante (conta ainda em jogo, ou sessão de 0 s): o ponto não muda nada.
    if (points.length > 0 && points[points.length - 1].count === count) continue;
    if (points.length === 0 && count === 0) continue;
    points.push({ t, count });
    peak = Math.max(peak, count);
  }
  // Em jogo agora: a linha termina no instante contado, não no último evento.
  const last = points[points.length - 1];
  if (last && last.count > 0 && last.t < asOf) {
    points.push({ t: asOf, count: last.count });
  }
  return { points, peak, from: points[0]?.t ?? 0, to: points[points.length - 1]?.t ?? 0 };
}

/** O caminho SVG do degrau, dentro de uma caixa `width` x `height` (y cresce para baixo). */
export function chartPath(series: AccountsSeries, width: number, height: number): string {
  const { points, peak, from, to } = series;
  if (points.length === 0 || peak === 0) return "";
  const span = Math.max(1, to - from);
  const x = (t: number) => Math.round(((t - from) / span) * width * 100) / 100;
  const y = (count: number) => Math.round((height - (count / peak) * height) * 100) / 100;
  let d = `M0 ${height}`;
  for (const p of points) d += ` H${x(p.t)} V${y(p.count)}`;
  d += ` H${width}`;
  return d;
}
