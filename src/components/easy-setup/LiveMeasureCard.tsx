import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Activity, Square } from "lucide-react";
import { useTr } from "../../i18n/text";

type Translate = ReturnType<typeof useTr>;
import { useStore } from "../../store";
import { useConfirm } from "../../hooks/usePrompt";
import { Button } from "../ui/Button";
import { TaskChecklist, type TaskStep } from "../ui/TaskChecklist";
import { measureSteps, suggestFromRun, type LiveMeasureView, type Suggestion } from "./liveMeasure";

/**
 * "Measure live" (lote de referência, item 3; grátis nas duas builds,
 * sem selo): testa por alguns segundos, nos clientes que já estão abertos, o
 * que ainda não está ligado, mede antes e depois e sugere só o que economizou
 * de verdade. Nada é gravado sem o "Confirm"; o backend devolve cada teste ao
 * fim e nunca fecha nem reabre cliente (`commands/live_measure.rs`).
 * Ver docs/features/performance.md ("Medir ao vivo").
 */

function itemLabel(code: string, t: Translate): string {
  switch (code) {
    case "baseline":
      return t("Measure how things are now");
    case "priority":
      return t("Lower the priority of each window");
    case "cpuCap":
      return t("Limit each window's CPU");
    case "efficiency":
      return t("Efficiency mode");
    case "affinity":
      return t("Only the efficiency cores");
    case "trim":
      return t("Trim memory on a schedule");
    case "fastFlags":
      return t("Lighter graphics settings (FastFlags)");
    case "fpsCap":
      return t("Cap the frame rate at 60 FPS");
    case "graphics":
      return t("Lowest graphics quality");
    default:
      return code;
  }
}

function savesText(s: Suggestion, lang: string, t: Translate): string {
  if (!s.saves) return t("Takes effect when the account is reopened");
  const parts: string[] = [];
  const fmt = (n: number) => n.toLocaleString(lang, { maximumFractionDigits: 1 });
  if (s.saves.cpuPoints > 0) parts.push(t("{{points}} CPU points less per window", { points: fmt(s.saves.cpuPoints) }));
  if (s.saves.ramMb > 0) parts.push(t("{{mb}} MB less memory per window", { mb: fmt(s.saves.ramMb) }));
  return parts.join(" · ");
}

/**
 * A lista de passos enquanto mede (dono, 07/12/2026: antes a tela mostrava só
 * uma frase com a contagem regressiva de cada teste). O que não teve janela
 * para testar fica com o aviso, não com o visto.
 */
function checklistOf(view: LiveMeasureView, t: Translate): { steps: TaskStep[]; current: number } {
  const steps = measureSteps(view);
  const firstOpen = steps.findIndex((s) => s.state === "running" || s.state === "pending");
  return {
    steps: steps.map((s) =>
      s.state === "skipped"
        ? { id: s.id, label: t("{{item}} (not tried: no window to try it on)", { item: itemLabel(s.id, t) }), result: "warn" }
        : { id: s.id, label: itemLabel(s.id, t) }
    ),
    current: firstOpen === -1 ? steps.length : firstOpen,
  };
}

function patchLines(patch: Record<string, string>): string[] {
  return Object.entries(patch).map(([path, value]) => {
    const [section, key] = path.split(".");
    return `${section} › ${key} = ${value}`;
  });
}

export function LiveMeasureCard() {
  const t = useTr();
  const store = useStore();
  const confirm = useConfirm();
  const [view, setView] = useState<LiveMeasureView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<Set<string>>(() => new Set());
  const running = store.launchedByProgram.size;
  const lang = typeof navigator !== "undefined" ? navigator.language : "en";

  useEffect(() => {
    let alive = true;
    invoke<LiveMeasureView>("live_measure_status")
      .then((v) => {
        if (alive && v) setView(v);
      })
      .catch(() => {});
    const off = listen<LiveMeasureView>("live-measure-changed", (e) => {
      if (alive) setView(e.payload);
    });
    return () => {
      alive = false;
      void off.then((stop) => stop());
    };
  }, []);

  const measuring = view?.phase === "baseline" || view?.phase === "trying";
  const finished = view?.phase === "done" || view?.phase === "cancelled";
  const suggestions = finished && view ? suggestFromRun(view) : [];

  const start = async () => {
    if (!view) return;
    setError(null);
    setApplied(new Set());
    try {
      await invoke("live_measure_start", { trials: view.planned });
    } catch (e) {
      const code = String(e);
      setError(
        code === "no_clients"
          ? t("Start some accounts first.")
          : code === "already_running"
            ? t("A measurement is already running.")
            : t("Could not start measuring: {{error}}", { error: code })
      );
    }
  };

  const stop = () => {
    void invoke("live_measure_cancel").catch(() => {});
  };

  const apply = async (s: Suggestion) => {
    const ok = await confirm(t("Apply this change?"), false, {
      confirmLabel: t("Confirm"),
      details: patchLines(s.settingsPatch),
      note: s.needsRelaunch ? t("Takes effect when the account is reopened") : t("Applies to every account."),
    });
    if (!ok) return;
    for (const [path, value] of Object.entries(s.settingsPatch)) {
      const [section, key] = path.split(".");
      await store.updateSetting(section, key, value);
    }
    setApplied((prev) => new Set(prev).add(s.id));
  };

  return (
    <section className="es-card es-live" aria-labelledby="es-live-title" data-testid="easy-setup-live-measure">
      <h2 id="es-live-title" className="es-card-title">
        {t("Measure live")}
      </h2>
      <p className="es-field-hint">
        {t("Tries each setting for a few seconds on the accounts already open and measures before and after. Puts every setting back at the end. Freeing memory can't be undone, but it closes nothing.")}
      </p>

      {!measuring && !finished && view ? (
        <>
          {view.planned.length > 0 ? (
            <div className="es-changes">
              <h3 className="es-changes-heading">{t("What it will try")}</h3>
              <ul className="es-change-list">
                {view.planned.map((code) => (
                  <li key={code} className="es-change">
                    <div className="es-change-text">
                      <div className="es-change-title">{itemLabel(code, t)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="es-field-hint">{t("Everything it can try live is already on.")}</p>
          )}
          {view.needsRelaunch.length > 0 ? (
            <div className="es-changes">
              <h3 className="es-changes-heading">{t("Only works after reopening (not tried)")}</h3>
              <ul className="es-change-list">
                {view.needsRelaunch.map((code) => (
                  <li key={code} className="es-change">
                    <div className="es-change-text">
                      <div className="es-change-title">{itemLabel(code, t)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}

      {measuring && view ? (
        <div className="es-live-run" data-testid="live-measure-progress">
          <p className="es-live-elapsed" role="timer" aria-live="off" data-testid="live-measure-elapsed">
            {t("Measuring: {{secs}} s", { secs: view.elapsedSecs ?? 0 })}
            <span className="es-live-budget">{t("about 20 s at most")}</span>
          </p>
          <TaskChecklist {...checklistOf(view, t)} ariaLabel={t("Measure live steps")} testId="live-measure-steps" />
        </div>
      ) : null}

      {finished && view ? (
        suggestions.length > 0 ? (
          <div className="es-changes">
            <h3 className="es-changes-heading">{view.phase === "cancelled" ? t("Stopped. What it measured so far") : t("What helped on this PC")}</h3>
            <ul className="es-change-list">
              {suggestions.map((s) => (
                <li key={s.id} className="es-change">
                  <div className="es-change-text">
                    <div className="es-change-title">{itemLabel(s.id, t)}</div>
                    <p className="es-change-why es-live-saves">{savesText(s, lang, t)}</p>
                  </div>
                  {Object.keys(s.settingsPatch).length > 0 ? (
                    applied.has(s.id) ? (
                      <div className="es-change-value">{t("Applied")}</div>
                    ) : (
                      <Button size="sm" aria-label={`${t("Apply")}: ${itemLabel(s.id, t)}`} onClick={() => void apply(s)}>
                        {t("Apply")}
                      </Button>
                    )
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="es-field-hint">{t("Nothing it tried made enough difference to be worth changing.")}</p>
        )
      ) : null}

      {error ? (
        <p className="es-field-hint" role="alert">
          {error}
        </p>
      ) : null}
      {running === 0 && !measuring ? <p className="es-field-hint">{t("Start some accounts first.")}</p> : null}

      <div className="es-plan-foot">
        {measuring ? (
          <Button onClick={stop}>
            <Square size={14} strokeWidth={1.9} aria-hidden="true" />
            {t("Stop")}
          </Button>
        ) : (
          <Button onClick={() => void start()} disabled={running === 0 || !view || view.planned.length === 0}>
            <Activity size={16} strokeWidth={1.9} aria-hidden="true" />
            {t("Start measuring")}
          </Button>
        )}
      </div>
    </section>
  );
}
