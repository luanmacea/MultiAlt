/**
 * Dublê do "Measure live" (`commands/live_measure.rs`) para o harness.
 *
 * Sem ele o harness respondia `[]` ao `live_measure_status` e a página Easy
 * setup quebrava (o backend de verdade sempre devolve uma `LiveMeasureView`).
 * Os dados seguem os tempos do backend (base de 4 s, 3 s por teste, contador
 * de 1 em 1 s); quem monta a lista e o contador na tela é a UI.
 *
 * `?liveMeasure=running` começa uma medição ao abrir, para ver a tela no meio.
 */
import type { LiveMeasureView, MeasureStep } from "../../components/easy-setup/liveMeasure";

const BASELINE_SECS = 4;
const TRIAL_SECS = 3;
const TRIALS = ["priority", "cpuCap", "efficiency", "affinity", "trim"];

type Emit = (event: string, payload: unknown) => void;

let startedAt: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let cancelled = false;

function idleView(): LiveMeasureView {
  return {
    phase: "idle",
    trial: null,
    planned: TRIALS,
    phaseEndsInSecs: 0,
    elapsedSecs: 0,
    steps: [],
    clients: [],
    results: [],
    needsRelaunch: [],
  };
}

function viewAt(elapsed: number): LiveMeasureView {
  const total = BASELINE_SECS + TRIALS.length * TRIAL_SECS;
  const ids = ["baseline", ...TRIALS];
  const ends = ids.map((_, i) => BASELINE_SECS + i * TRIAL_SECS);
  const current = ends.findIndex((end) => elapsed < end);
  const done = cancelled || current === -1;
  const steps: MeasureStep[] = ids.map((id, i) => ({
    id,
    state: done || i < current ? "done" : i === current ? "running" : "pending",
  }));
  return {
    ...idleView(),
    phase: cancelled ? "cancelled" : done ? "done" : current === 0 ? "baseline" : "trying",
    trial: done || current <= 0 ? null : ids[current],
    phaseEndsInSecs: done ? 0 : Math.max(0, ends[current] - elapsed),
    elapsedSecs: Math.min(elapsed, total),
    steps,
  };
}

function elapsedNow(): number {
  return startedAt === null ? 0 : Math.floor((Date.now() - startedAt) / 1000);
}

function start(emit: Emit): void {
  if (timer) clearInterval(timer);
  cancelled = false;
  startedAt = Date.now();
  emit("live-measure-changed", viewAt(0));
  timer = setInterval(() => {
    const view = viewAt(elapsedNow());
    emit("live-measure-changed", view);
    if (view.phase === "done" || view.phase === "cancelled") {
      if (timer) clearInterval(timer);
      timer = null;
    }
  }, 1000);
}

/** `undefined` quando o comando não é do Measure live. */
export function liveMeasureFake(cmd: string, emit: Emit): { value: unknown } | undefined {
  switch (cmd) {
    case "live_measure_status": {
      if (startedAt === null && new URLSearchParams(window.location.search).get("liveMeasure") === "running") {
        start(emit);
      }
      return { value: startedAt === null ? idleView() : viewAt(elapsedNow()) };
    }
    case "live_measure_start":
      start(emit);
      return { value: null };
    case "live_measure_cancel":
      cancelled = true;
      return { value: null };
    default:
      return undefined;
  }
}
