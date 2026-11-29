import type { TaskResult, TaskStep } from "../ui/TaskChecklist";
import type { DiagnosticCheck } from "../../utils/diagnostics";

type T = (text: string) => string;

/**
 * As tarefas de cada checagem, na ordem em que o backend as roda
 * (`run_launch_diagnostics` e `run_browser_diagnostics`). O `id` é o da
 * checagem que ele devolve: é por ele que o veredito cai na tarefa certa. Umas
 * poucas só existem em certas máquinas (bandeja, handler do site, janela de
 * login aberta); sem resposta para elas a tarefa fica feita, sem aviso.
 */
export function launchCheckSteps(t: T): TaskStep[] {
  return [
    { id: "robloxInstall", label: t("Looking for Roblox on this PC") },
    { id: "buildSource", label: t("Checking the Roblox build chosen in Settings") },
    { id: "dataFolder", label: t("Testing MultiAlt's data folder") },
    { id: "versionsFolder", label: t("Testing the Roblox builds folder") },
    { id: "internet", label: t("Reaching Roblox over the internet") },
    { id: "stuckProcesses", label: t("Looking for stuck Roblox processes") },
    { id: "robloxTray", label: t("Looking for Roblox waiting in the tray") },
    { id: "robloxInstaller", label: t("Checking whether Roblox's installer is running") },
    { id: "protocolHandler", label: t("Checking how the Roblox site opens games") },
    { id: "robloxCrashes", label: t("Looking for recent Roblox crashes") },
    { id: "multiRoblox", label: t("Checking Multi Roblox") },
    { id: "singletonReservation", label: t("Checking teleport protection") },
  ];
}

export function browserCheckSteps(t: T): TaskStep[] {
  return [
    { id: "browserBinary", label: t("Finding the browser logins use") },
    { id: "browserFolder", label: t("Testing the browser profile folder") },
    { id: "browserLoginOpen", label: t("Looking for an open login window") },
    { id: "browserStart", label: t("Opening a test window") },
    { id: "browserRoblox", label: t("Loading the Roblox login page") },
  ];
}

/** O veredito de cada tarefa: o estado da checagem de mesmo `id`. */
export function withCheckResults(steps: TaskStep[], checks: DiagnosticCheck[] | null): TaskStep[] {
  if (!checks) return steps;
  return steps.map((step) => {
    const check = checks.find((c) => c.id === step.id);
    return check ? { ...step, result: check.status === "ok" ? "ok" : check.status } : step;
  });
}

/** O checkup de janelas: a que tarefa pertence cada achado (`findings[].code`). */
const CHECKUP_STEP_OF: Record<string, string> = {
  no_monitors: "monitors",
  saved_monitor_missing: "monitors",
  on_unselected_monitor: "monitors",
  scale_mismatch: "scaling",
  size_below_roblox_minimum: "scaling",
  no_windows: "windows",
  overlap: "windows",
  outside_work_area: "windows",
  maximized: "windows",
  fullscreen: "windows",
  minimized: "windows",
  larger_than_cell: "windows",
  smaller_than_cell: "windows",
  own_size_windows: "windows",
  auto_arrange_off: "settings",
  best_size_needs_pro: "settings",
  remember_positions_needs_watcher: "settings",
  grid_too_small: "grid",
  cell_shrunk_to_fit: "grid",
};

export function windowCheckupSteps(t: T): TaskStep[] {
  return [
    { id: "monitors", label: t("Reading your monitors") },
    { id: "scaling", label: t("Checking Windows scaling") },
    { id: "windows", label: t("Looking at the open Roblox windows") },
    { id: "settings", label: t("Reading your window settings") },
    { id: "grid", label: t("Planning the grid") },
    { id: "report", label: t("Writing the report") },
  ];
}

export function withCheckupResults(
  steps: TaskStep[],
  findings: { code: string; severity: "problem" | "warning" | "info" | "ok" }[] | null
): TaskStep[] {
  if (!findings) return steps;
  const worst = new Map<string, TaskResult>();
  for (const f of findings) {
    const id = CHECKUP_STEP_OF[f.code];
    const result: TaskResult = f.severity === "problem" ? "problem" : f.severity === "warning" ? "warn" : "ok";
    if (!id || result === "ok") continue;
    if (result === "problem" || !worst.has(id)) worst.set(id, result);
  }
  return steps.map((step) => ({ ...step, result: worst.get(step.id) ?? "ok" }));
}
