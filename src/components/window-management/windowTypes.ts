/**
 * O que `plan_window_grid` e `run_window_checkup` devolvem
 * (src-tauri/src/platform/windows/window_checkup.rs). Só leitura.
 */
export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CheckupMonitor {
  /** Posição da esquerda para a direita, a que `General.GridMonitors` guarda. */
  index: number;
  /** O número do Windows (Configurações › Tela). */
  display: number | null;
  primary: boolean;
  bounds: ScreenRect;
  work: ScreenRect;
  /** 0 = não deu para ler. */
  scalePercent: number;
}

export type GridPlanSource = "bestSize" | "windowSize" | "openWindows" | "robloxMinimum";

export interface GridPlan {
  monitors: number[];
  count: number;
  cell: { w: number; h: number };
  source: GridPlanSource;
  slots: { monitor: number; rect: ScreenRect }[];
  shrunk: boolean;
  grownToMinimum: boolean;
  fits: boolean;
}

export interface GridPreviewData {
  monitors: CheckupMonitor[];
  plan: GridPlan;
  openWindows: number;
}

export type CheckupWindowState = "normal" | "minimized" | "maximized" | "fullscreen";

export interface CheckupWindow {
  number: number;
  rect: ScreenRect;
  state: CheckupWindowState;
  ownSize: boolean;
  openedByApp: boolean;
  monitor: number | null;
  /** Nome da conta (ou título da janela): só para esta tela, nunca no relatório. */
  label: string | null;
}

export type CheckupSeverity = "problem" | "warning" | "info" | "ok";

export type CheckupFix =
  | { kind: "arrangeNow" }
  | { kind: "selectMonitors"; monitors: number[] }
  | { kind: "selectAllMonitors" }
  | { kind: "enableSmallCells" }
  | { kind: "enableAutoArrange" }
  | { kind: "enableBestSize" };

export interface CheckupFinding {
  code: string;
  severity: CheckupSeverity;
  windows: number[];
  monitors: number[];
  count: number;
  size: { w: number; h: number } | null;
  fixes: CheckupFix[];
}

export interface WindowCheckupResult {
  monitors: CheckupMonitor[];
  windows: CheckupWindow[];
  plan: GridPlan;
  findings: CheckupFinding[];
  /** Markdown para o ticket do Discord, já sem nome de conta, id nem caminho. */
  report: string;
}

/** O número que a tela mostra: o do Windows, ou a posição se ele não veio. */
export function monitorLabelNumber(m: { index: number; display: number | null | undefined }): number {
  return typeof m.display === "number" && m.display > 0 ? m.display : m.index;
}
