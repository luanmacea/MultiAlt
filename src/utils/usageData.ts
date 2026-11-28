/**
 * A medição de uso das janelas do Roblox (docs/features/usage-report.md): os
 * tipos do que o backend guarda em `RAMUsage.json` (commands/usage_report.rs).
 * Gravar e apagar valem nas duas builds; o relatório e o plano com os números
 * medidos são PRO (o cálculo mora em easy-setup/usageReport.ts, só no pacote
 * PRO).
 */

/** As configurações que valiam para um cliente na leitura. */
export interface UsageConfig {
  /** Teto de FPS aplicado; `null` = o do Roblox. */
  fps: number | null;
  /** Nível de gráficos 1–10; `0` = automático; `null` = o do Roblox. */
  graphics: number | null;
  /** Tamanho da janela pedido; `null` = o do Roblox. */
  window: [number, number] | null;
  /** Impressão das FastFlags aplicadas; `null` = nenhuma. */
  fastFlags: string | null;
  fastFlagCount: number;
  /** Teto de memória (PRO); `null` = sem teto. */
  memoryLimitMb: number | null;
  /** `normal`, `main` ou `alt` (perfis do Auto Rejoin). */
  profile: string;
  /** Prioridade de CPU (PRO): `high`, `normal`, `low`, `cap`; `null` = sem controle. */
  cpu: string | null;
}

/** As leituras de uma hora, de uma configuração, num jogo, somadas. */
export interface UsageBucket {
  /** A hora (segundos Unix ÷ 3600). */
  h: number;
  /** Id da configuração (`UsageStore.configs`). */
  c: string;
  /** placeId; `0` = não se sabe. */
  p: number;
  /** Leituras. */
  n: number;
  /** Somas: memória do Gerenciador e confirmada (MB), CPU (milésimos de thread), vídeo (MB). */
  ram: number;
  commit: number;
  cpu: number;
  vram: number;
  vramN: number;
  pids: number[];
}

export interface UsageStore {
  v: number;
  sampleSecs: number;
  configs: Record<string, UsageConfig>;
  buckets: UsageBucket[];
}

/** Quanto já foi medido (as duas builds, `get_usage_summary`). */
export interface UsageSummary {
  enabled: boolean;
  samples: number;
  /** Horas de janela (leituras × 30 s). */
  windowHours: number;
  /** Horas do relógio com alguma leitura. */
  hours: number;
  configs: number;
  games: number;
  firstAt: number | null;
  lastAt: number | null;
}

export const EMPTY_USAGE_SUMMARY: UsageSummary = {
  enabled: false,
  samples: 0,
  windowHours: 0,
  hours: 0,
  configs: 0,
  games: 0,
  firstAt: null,
  lastAt: null,
};

/** "12 h", "40 min", "1.5 h": as horas de janela medidas, para as frases da tela. */
export function formatWindowHours(hours: number, lang = "en"): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0 h";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  const rounded = hours < 10 ? Math.round(hours * 10) / 10 : Math.round(hours);
  return `${rounded.toLocaleString(lang)} h`;
}
