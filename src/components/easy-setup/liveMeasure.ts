/**
 * "Measure live" (lote de referência, item 3; grátis): espelho do que
 * o backend manda (`commands/live_measure.rs`, `LiveMeasureView`) e as
 * sugestões tiradas **dos números medidos** — nunca de um modelo. Puro.
 *
 * Arquivo público: não importa nada privado (usageReport, easySetupMax...).
 * Ver docs/features/performance.md ("Medir ao vivo").
 */

export type LiveMeasurePhase = "idle" | "baseline" | "trying" | "done" | "cancelled";

export interface TrialResult {
  trial: string;
  /** Soma dos clientes testados, em % do PC (antes = a base). */
  cpuBefore: number;
  cpuAfter: number;
  /** Soma dos clientes testados, em MB. */
  ramBefore: number;
  ramAfter: number;
  clients: number;
  /** A maior memória média de um cliente na base, em MB. */
  ramPeakMb: number;
}

export interface ClientMeasure {
  userId: number;
  pid: number;
  cpuPercent: number | null;
  ramMb: number | null;
  adopted: boolean;
}

export type MeasureStepState = "pending" | "running" | "done" | "skipped";

export interface MeasureStep {
  /** `baseline` ou o código do teste. */
  id: string;
  state: MeasureStepState;
}

export interface LiveMeasureView {
  phase: LiveMeasurePhase;
  trial: string | null;
  planned: string[];
  phaseEndsInSecs: number;
  /** Segundos desde o começo (o contador único da tela; a medição cabe em 20 s). */
  elapsedSecs?: number;
  /** A base e cada teste, com o estado de cada um (a lista da tela). */
  steps?: MeasureStep[];
  clients: ClientMeasure[];
  results: TrialResult[];
  needsRelaunch: string[];
}

export type SuggestionId = "priority" | "cpuCap" | "efficiency" | "affinity" | "trim" | "fastFlags" | "fpsCap" | "graphics";

export interface Suggestion {
  id: SuggestionId;
  /** Economia medida por cliente; `null` no que só vale ao reabrir. */
  saves: { cpuPoints: number; ramMb: number } | null;
  needsRelaunch: boolean;
  /** `"Seção.Chave" → valor`, gravado só depois da confirmação. */
  settingsPatch: Record<string, string>;
}

/** Abaixo disso (por cliente) o teste não virou economia de verdade. */
export const MIN_CPU_POINTS_SAVED = 2;
export const MIN_RAM_MB_SAVED = 50;

const LIVE_TRIALS = ["priority", "cpuCap", "efficiency", "affinity", "trim"] as const;
const RELAUNCH = ["fastFlags", "fpsCap", "graphics"] as const;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** O limite sugerido com o corte: logo acima do que o cliente usa (múltiplo de 512). */
function suggestedLimitMb(peakMb: number): number {
  return Math.max(1024, Math.ceil((peakMb + 512) / 512) * 512);
}

function patchFor(id: SuggestionId, result: TrialResult | null): Record<string, string> {
  switch (id) {
    case "priority":
      return { "Optimization.CpuPriority": "low" };
    case "cpuCap":
      return { "Optimization.CpuCapCores": "0.5" };
    case "efficiency":
      return { "Optimization.CpuEcoMode": "on" };
    case "affinity":
      return { "Optimization.CpuCores": "efficiency" };
    case "trim":
      return {
        "Optimization.MemoryLimit": String(suggestedLimitMb(result?.ramPeakMb ?? 0)),
        "Optimization.MemoryTrimEveryMinutes": "30",
      };
    case "fpsCap":
      return { "General.UnlockFPS": "true", "General.MaxFPSValue": "60" };
    default:
      // FastFlags e gráficos têm tela própria (Settings › Optimization).
      return {};
  }
}

export function suggestFromRun(view: LiveMeasureView): Suggestion[] {
  const out: Suggestion[] = [];
  for (const result of view.results) {
    const id = LIVE_TRIALS.find((t) => t === result.trial);
    if (!id || result.clients <= 0) continue;
    const cpuPoints = round1(Math.max(0, (result.cpuBefore - result.cpuAfter) / result.clients));
    const ramMb = Math.round(Math.max(0, (result.ramBefore - result.ramAfter) / result.clients));
    if (cpuPoints < MIN_CPU_POINTS_SAVED && ramMb < MIN_RAM_MB_SAVED) continue;
    out.push({ id, saves: { cpuPoints, ramMb }, needsRelaunch: false, settingsPatch: patchFor(id, result) });
  }
  for (const code of view.needsRelaunch) {
    const id = RELAUNCH.find((r) => r === code);
    if (!id) continue;
    out.push({ id, saves: null, needsRelaunch: true, settingsPatch: patchFor(id, null) });
  }
  return out;
}

/**
 * Os passos para a lista da tela. Backend antigo (sem `steps`) vira a lista
 * montada da fase e do teste de agora.
 */
export function measureSteps(view: LiveMeasureView): MeasureStep[] {
  if (view.steps && view.steps.length > 0) return view.steps;
  const at = view.phase === "trying" && view.trial ? view.planned.indexOf(view.trial) : -1;
  const finished = view.phase === "done";
  return [
    { id: "baseline", state: view.phase === "baseline" ? "running" : view.phase === "idle" ? "pending" : "done" },
    ...view.planned.map((id, i): MeasureStep => ({
      id,
      state: finished ? "done" : i === at ? "running" : at >= 0 && i < at ? "done" : "pending",
    })),
  ];
}
