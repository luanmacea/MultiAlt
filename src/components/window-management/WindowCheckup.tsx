import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, ClipboardCopy, RotateCw, Stethoscope } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";
import { TaskChecklist } from "../ui/TaskChecklist";
import { useTaskPacing } from "../ui/useTaskPacing";
import { windowCheckupSteps, withCheckupResults } from "../dialogs/checkSteps";
import { arrangeWindowsNow, gridSelection, parseGap } from "./arrange";
import { findingCopy, fixLabel } from "./checkupCopy";
import {
  monitorLabelNumber,
  type CheckupFinding,
  type CheckupFix,
  type WindowCheckupResult,
} from "./windowTypes";

const fixKey = (code: string, fix: CheckupFix) => `${code}:${JSON.stringify(fix)}`;

/**
 * "Windows the wrong size or on top of each other?" — o checkup (pedido do
 * dono, 14/11/2026). `run_window_checkup` só lê; a tela mostra os achados com
 * as correções que valem um clique e o texto para o ticket no Discord, que o
 * backend já monta sem nome de conta, id, título de janela nem caminho.
 *
 * Só "Arrange now" move janela, e só quando a pessoa clica. As outras
 * correções gravam uma configuração e pronto.
 */
export function WindowCheckup() {
  const t = useTr();
  const store = useStore();
  const [result, setResult] = useState<WindowCheckupResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<null | string>(null);
  const [applied, setApplied] = useState<Set<string>>(new Set());
  const [busyFix, setBusyFix] = useState<string | null>(null);

  // A lista de tarefas anda no seu passo; o backend devolve tudo de uma vez.
  const baseSteps = useMemo(() => windowCheckupSteps(t), [t]);
  const total = baseSteps.length;
  const pacing = useTaskPacing({ total, active: running || result !== null, resolved: result !== null, halted: error !== null });
  const marking = running || (result !== null && pacing.index < total);
  const steps = useMemo(() => withCheckupResults(baseSteps, result?.findings ?? null), [baseSteps, result]);

  async function run() {
    if (marking) return;
    setRunning(true);
    setError(null);
    setResult(null);
    pacing.reset();
    try {
      const res = await invoke<WindowCheckupResult>("run_window_checkup");
      setResult(res);
      setApplied(new Set());
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  function monitorLabel(index: number): number {
    const m = result?.monitors.find((x) => x.index === index);
    return m ? monitorLabelNumber(m) : index;
  }

  async function apply(finding: CheckupFinding, fix: CheckupFix) {
    const key = fixKey(finding.code, fix);
    setBusyFix(key);
    try {
      let done = true;
      switch (fix.kind) {
        case "arrangeNow": {
          const available = result?.monitors.map((m) => m.index) ?? [];
          const selected = gridSelection(available, store.settings?.General?.GridMonitors);
          done = await arrangeWindowsNow(store, [...selected], parseGap(store.settings?.General?.GridGap));
          break;
        }
        case "selectMonitors":
          await store.updateSetting("General", "GridMonitors", [...fix.monitors].sort((a, b) => a - b).join(","));
          break;
        case "selectAllMonitors":
          await store.updateSetting("General", "GridMonitors", "");
          break;
        case "enableSmallCells":
          await store.updateSetting("General", "GridAllowSmallWindows", "true");
          break;
        case "enableAutoArrange":
          await store.updateSetting("General", "AutoArrangeGrid", "true");
          break;
        case "enableBestSize":
          // PRO: na build grátis a chave nem existe no código (pro-canary).
          if (IS_PRO_BUILD) {
            await store.updateSetting("General", "GridAutoFit", "true");
          } else {
            openUpgradeDialog("best_window_size");
            done = false;
          }
          break;
      }
      if (done) setApplied((prev) => new Set(prev).add(key));
    } finally {
      setBusyFix(null);
    }
  }

  async function copyReport() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.report);
      store.addToast(t("Report copied. Paste it in your ticket on the MultiAlt Discord."), "success");
    } catch {
      store.addToast(t("Could not copy the report."), "error");
    }
  }

  const windowLabel = (n: number) => result?.windows.find((w) => w.number === n)?.label ?? null;

  return (
    <section className="wm-checkup" aria-labelledby="wm-checkup-title" data-tour="windows-checkup" data-testid="window-checkup">
      <div className="wm-checkup-lead">
        <span className="wm-checkup-icon" aria-hidden="true">
          <Stethoscope size={18} strokeWidth={1.8} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="wm-checkup-title" className="wm-checkup-title">
            {t("Windows the wrong size, or on top of each other?")}
          </h2>
          <p className="wm-checkup-text">
            {t("Run a checkup. MultiAlt looks at your monitors, scaling and open Roblox windows, says what is wrong and how to fix it, and writes a report you can paste in a Discord ticket.")}
          </p>
        </div>
        <Button variant="tinted" onClick={() => void run()} disabled={marking} className="shrink-0">
          {result ? <RotateCw size={14} strokeWidth={2} aria-hidden="true" /> : null}
          {marking ? t("Checking...") : result ? t("Run again") : t("Run checkup")}
        </Button>
      </div>

      {marking || error ? (
        <TaskChecklist
          steps={steps}
          current={pacing.index}
          failedAt={error ? Math.min(pacing.index, total - 1) : undefined}
          showProgress
          ariaLabel={t("Checkup progress")}
          testId="window-checkup-progress"
          className="wm-checkup-progress"
        />
      ) : null}

      {error ? (
        <p role="alert" className="wm-checkup-error">
          {t("The checkup could not run: {{error}}", { error })}
        </p>
      ) : null}

      {result && !marking ? (
        <div className="wm-checkup-result" data-testid="window-checkup-result">
          <p className="wm-checkup-seen" aria-live="polite">
            {t("Checked {{monitors}} monitor(s) and {{windows}} Roblox window(s).", {
              monitors: result.monitors.length,
              windows: result.windows.length,
            })}
          </p>
          <ul className="wm-findings" aria-label={t("Checkup findings")}>
            {result.findings.map((f, i) => {
              const copy = findingCopy(t, f);
              const named = f.windows
                .map((n) => ({ n, label: windowLabel(n) }))
                .filter((x): x is { n: number; label: string } => !!x.label);
              return (
                <li key={`${f.code}-${i}`} className="wm-finding" data-severity={f.severity} data-code={f.code}>
                  <span className="wm-finding-dot" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="wm-finding-title">
                      <span className="sr-only">{severityName(t, f.severity)}: </span>
                      {copy.title}
                    </div>
                    {copy.body ? <p className="wm-finding-body">{copy.body}</p> : null}
                    {named.length > 0 ? (
                      <p className="wm-finding-who">
                        {named.map((x) => t("Window {{n}}: {{name}}", { n: x.n, name: x.label })).join(" · ")}
                      </p>
                    ) : null}
                    {f.fixes.length > 0 ? (
                      <div className="wm-finding-fixes">
                        {f.fixes.map((fix) => {
                          const key = fixKey(f.code, fix);
                          const isDone = applied.has(key);
                          // "Best size" é PRO: o selo fica no botão nas duas builds.
                          const isPro = fix.kind === "enableBestSize";
                          return (
                            <Button
                              key={key}
                              size="sm"
                              variant={isDone ? "ghost" : "secondary"}
                              disabled={isDone || busyFix !== null}
                              onClick={() => void apply(f, fix)}
                            >
                              {isDone ? <Check size={13} strokeWidth={2.4} aria-hidden="true" /> : null}
                              {isDone ? t("Done") : fixLabel(t, fix, monitorLabel)}
                              {isPro ? <ProBadge feature="best_window_size" /> : null}
                            </Button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="wm-checkup-foot">
            <p className="wm-checkup-text">
              {t("Still wrong? Copy the report and paste it in a ticket. It has no account names, ids or folders, only sizes and settings.")}
            </p>
            <Button size="sm" onClick={() => void copyReport()}>
              <ClipboardCopy size={14} strokeWidth={1.8} aria-hidden="true" />
              {t("Copy report for Discord")}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function severityName(t: (text: string) => string, severity: CheckupFinding["severity"]): string {
  switch (severity) {
    case "problem":
      return t("Problem");
    case "warning":
      return t("Warning");
    case "info":
      return t("Note");
    case "ok":
      return t("OK");
  }
}
