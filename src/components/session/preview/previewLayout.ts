// Regras puras do preview ao vivo da Sessão (06/12/2026, frente A). Ver
// docs/features/session-preview.md.
//
// A miniatura do DWM é desenhada pelo Windows **por cima** do WebView inteiro:
// ela não sabe de rolagem, de cabeçalho fixo nem de menu aberto. Por isso cada
// célula só fica ao vivo quando está inteira na área visível e nada da página a
// cobre; senão congela (a foto por baixo aparece) ou some.

export type SessionView = "simplified" | "detailed" | "compact";

export const SESSION_VIEW_SETTING = { section: "Session", key: "View" } as const;
/** Só "true" liga (dono, 06/12: desligado por padrão). */
export const LIVE_MINIMIZED_SETTING = { section: "Session", key: "LiveMinimized" } as const;

const VIEWS: readonly SessionView[] = ["simplified", "detailed", "compact"];

/** O modo salvo; fora do Windows não há preview (sempre simplificada). */
export function readSessionView(raw: string | undefined, isWindows: boolean): SessionView {
  if (!isWindows) return "simplified";
  const v = (raw ?? "").trim().toLowerCase();
  return (VIEWS as readonly string[]).includes(v) ? (v as SessionView) : "detailed";
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CellMode = "live" | "frozen" | "hidden";

/** Área da interseção; encostar na borda (área 0) não conta. */
function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function inside(cell: Rect, box: Rect): boolean {
  return (
    cell.x >= box.x &&
    cell.y >= box.y &&
    cell.x + cell.width <= box.x + box.width &&
    cell.y + cell.height <= box.y + box.height
  );
}

/**
 * Ao vivo só inteira na área visível e sem nada por cima; parte para fora ou
 * coberta congela (a miniatura vazaria por cima da barra ou do menu); inteira
 * fora some.
 */
export function previewCellMode(cell: Rect, viewport: Rect, covers: readonly Rect[]): CellMode {
  if (cell.width <= 0 || cell.height <= 0 || overlapArea(cell, viewport) === 0) return "hidden";
  if (!inside(cell, viewport)) return "frozen";
  return covers.some((c) => overlapArea(cell, c) > 0) ? "frozen" : "live";
}

/** Retângulo CSS -> pixels físicos da janela (o DWM trabalha em pixels). */
export function toPhysicalCell(
  userId: number,
  r: Rect,
  scale: number,
): { userId: number; x: number; y: number; width: number; height: number } {
  return {
    userId,
    x: Math.round(r.x * scale),
    y: Math.round(r.y * scale),
    width: Math.round(r.width * scale),
    height: Math.round(r.height * scale),
  };
}

/** O que, aberto por cima, congela a célula que cobre. */
export const PREVIEW_COVER_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="tooltip"]',
  '[role="listbox"]',
  "[data-preview-cover]",
].join(", ");

/**
 * Um modal com fundo escurecido está aberto: o fundo (`.modal-layer`) cobre a
 * tela toda, mas a miniatura do DWM é nativa e desenha por cima dele. Com isto
 * presente, toda célula congela, não só a que fica sob a caixa do diálogo.
 */
export const PREVIEW_MODAL_SELECTOR = '.modal-layer, [aria-modal="true"]';
