// Histórico curto do uso do PC para o relatório da barra do topo (06/12/2026,
// redesenho em painel). Só memória, só enquanto o app está aberto: cada leitura
// que a faixa já faz (`get_system_usage`, a cada 3 s) vira uma amostra, junto
// com a soma dos clientes que o polling de `get_running_instances` já trouxe.
// Nenhuma leitura nova. Puro: a faixa guarda o array, o painel desenha.

export interface UsageSample {
  /** Hora da amostra (ms). */
  at: number;
  pcCpu: number | null;
  pcRamMb: number | null;
  robloxCpu: number;
  robloxRamMb: number;
}

/** 120 amostras × 3 s = os últimos 6 minutos. */
export const USAGE_HISTORY_CAPACITY = 120;

/** Junta uma amostra no fim e corta as mais velhas (não muda o array recebido). */
export function pushSample(
  history: readonly UsageSample[],
  sample: UsageSample,
  capacity = USAGE_HISTORY_CAPACITY,
): UsageSample[] {
  const cap = Math.max(1, Math.floor(capacity));
  const next = history.length >= cap ? history.slice(history.length - cap + 1) : history.slice();
  next.push(sample);
  return next;
}

/** Minutos cobertos pelo histórico (arredondado para cima, no mínimo 1). */
export function historyMinutes(history: readonly UsageSample[]): number {
  if (history.length < 2) return 1;
  const ms = history[history.length - 1].at - history[0].at;
  return Math.max(1, Math.ceil(ms / 60_000));
}

/** Leituras mínimas na largura do gráfico (1 min a 3 s cada). */
export const MIN_CHART_SLOTS = 20;

/**
 * Pontos de uma linha do gráfico: `values` da mais velha para a mais nova,
 * desenhados da esquerda para a direita em `width` × `height`, com `max` no
 * topo. Leitura que falta (`null`) é pulada; menos de 2 pontos = nada.
 * Devolve a linha e a área fechada até a base (mesmos pontos).
 */
export function sparkline(
  values: readonly (number | null)[],
  width: number,
  height: number,
  max: number,
  capacity = USAGE_HISTORY_CAPACITY,
): { line: string; area: string } | null {
  const top = max > 0 ? max : 1;
  // O eixo cresce com o histórico até `capacity`: no primeiro minuto (20
  // leituras) a linha nasce à direita e anda para a esquerda; depois as
  // leituras ocupam a largura toda, e cheio vira janela deslizante.
  const slots = Math.max(2, Math.min(Math.max(1, capacity), Math.max(MIN_CHART_SLOTS, values.length)));
  const offset = slots - values.length;
  const step = width / (slots - 1);
  const pts: [number, number][] = [];
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) return;
    const clamped = Math.min(top, Math.max(0, v));
    const x = (offset + i) * step;
    const y = height - (clamped / top) * height;
    pts.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
  });
  if (pts.length < 2) return null;
  const line = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  const area = `${line} L${pts[pts.length - 1][0]} ${height} L${pts[0][0]} ${height} Z`;
  return { line, area };
}

/** Margem mínima entre o painel e a borda da janela. */
export const PANEL_MARGIN = 12;
/** Largura máxima do painel (px); numa janela estreita ele encolhe. */
export const PANEL_MAX_WIDTH = 640;

/**
 * Onde o painel abre: centrado no resumo, mas sempre inteiro dentro da janela.
 * Devolve a largura e o `left` (px, coordenadas da janela).
 */
export function clampPanel(
  anchorLeft: number,
  anchorWidth: number,
  viewportWidth: number,
  maxWidth = PANEL_MAX_WIDTH,
  margin = PANEL_MARGIN,
): { left: number; width: number } {
  const width = Math.max(0, Math.min(maxWidth, viewportWidth - margin * 2));
  const centered = anchorLeft + anchorWidth / 2 - width / 2;
  const left = Math.min(Math.max(margin, centered), Math.max(margin, viewportWidth - margin - width));
  return { left: Math.round(left), width: Math.round(width) };
}

/** Fração de uma barra (0–1) contra o maior valor da lista; sem maior, 0. */
export function barFraction(value: number | null, max: number): number {
  if (value === null || !Number.isFinite(value) || max <= 0) return 0;
  return Math.min(1, Math.max(0, value / max));
}

/** As três partes da RAM do PC: Roblox, o resto e o livre, em fração do total. */
export function ramSplit(
  robloxMb: number,
  usedMb: number | null,
  totalMb: number | null,
): { roblox: number; rest: number; free: number } | null {
  if (usedMb === null || totalMb === null || totalMb <= 0) return null;
  const used = Math.min(totalMb, Math.max(0, usedMb));
  const roblox = Math.min(used, Math.max(0, robloxMb));
  return { roblox: roblox / totalMb, rest: (used - roblox) / totalMb, free: (totalMb - used) / totalMb };
}

/** MB em GB com `digits` casas (vírgula em pt/es/de, como o resto do app). */
export function formatGb(mb: number, language?: string, digits = 1): string {
  const text = (Math.max(0, mb) / 1024).toFixed(digits);
  return /^(pt|es|de)(-|_|$)/i.test(language ?? "") ? text.replace(".", ",") : text;
}
