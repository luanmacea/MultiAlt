/**
 * Regras da tela de desinstalação (`?view=uninstall`, uninstall/app.rs no
 * backend; docs/features/uninstall.md), separadas da tela para o teste.
 */

/** O que a pessoa escolhe apagar (o `UninstallChoice` do Rust). */
export type UninstallChoice = "keepData" | "accounts" | "everything";

/** Os itens que o backend lista (o `Item` do Rust). */
export type UninstallItem =
  | "accountFile"
  | "accountBackups"
  | "accountExports"
  | "browserProfiles"
  | "legacyAccountFile"
  | "dataFolder"
  | "dataFile"
  | "machineData"
  | "appCache"
  | "windowState"
  | "emptyFolder"
  | "licenseAnchor"
  | "autostart";

export interface UninstallOverviewItem {
  item: UninstallItem;
  path: string;
  bytes: number;
}

export interface UninstallOverviewChoice {
  choice: UninstallChoice;
  bytes: number;
  items: UninstallOverviewItem[];
}

export interface UninstallOverview {
  language: string | null;
  dataDir: string;
  testMode: boolean;
  otherInstanceRunning: boolean;
  robloxRunning: boolean;
  canRemoveProgram: boolean;
  choices: UninstallOverviewChoice[];
}

export type UninstallOutcome = "deleted" | "missing" | "failed" | "refused" | "kept";

export interface UninstallTargetReport {
  item: UninstallItem;
  path: string;
  outcome: UninstallOutcome;
  reason: string | null;
}

export interface UninstallReport {
  choice: UninstallChoice;
  targets: UninstallTargetReport[];
  deleted: number;
  failed: number;
  refused: number;
  keptSettingsRestore: boolean;
  canRemoveProgram: boolean;
}

/** A escolha que a tela abre marcada: nunca uma que apaga. */
export const DEFAULT_CHOICE: UninstallChoice = "keepData";

/** As escolhas, na ordem da tela. */
export const CHOICES: readonly UninstallChoice[] = ["keepData", "accounts", "everything"];

/** Escolha que apaga pede a segunda confirmação. */
export function needsConfirmation(choice: UninstallChoice): boolean {
  return choice !== "keepData";
}

/**
 * Pode rodar agora? Com outra cópia do MultiAlt aberta, nunca; apagando, só
 * depois de marcar "Entendo" na segunda tela.
 */
export function canRun(choice: UninstallChoice, understood: boolean, otherInstanceRunning: boolean): boolean {
  if (otherInstanceRunning) return false;
  return !needsConfirmation(choice) || understood;
}

/** O que vai junto para o backend (`confirmed` só vale quando apaga). */
export function runArgs(choice: UninstallChoice, understood: boolean): { choice: UninstallChoice; confirmed: boolean } {
  return { choice, confirmed: needsConfirmation(choice) && understood };
}

/** Tamanho legível, em unidades binárias (como o Explorer mostra). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.max(1, Math.round(value))} KB`;
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** Os alvos que não saíram (falha ou recusa), para a tela mostrar. */
export function problems(report: UninstallReport): UninstallTargetReport[] {
  return report.targets.filter((t) => t.outcome === "failed" || t.outcome === "refused");
}
