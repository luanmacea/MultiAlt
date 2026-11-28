/**
 * Largura do painel da conta (SingleSelectSidebar), que a pessoa arrasta pela
 * borda de dentro (pedido do dono, 13/11/2026: "tudo apertado").
 *
 * - Mínimo: a largura de antes (256 px). Nunca fica mais estreito que isso.
 * - Máximo: 460 px, e nunca a ponto de a grade de contas ficar sem duas
 *   colunas de cards (`GRID_RESERVE`): na janela de 1100 px a grade continua com
 *   dois cards; na janela mínima (750 px) o painel fica no mínimo.
 * - A escolha fica no `localStorage`, como as outras preferências de layout do
 *   app (barra lateral recolhida, seções recolhidas do painel) — é exceção
 *   listada em docs/architecture.md. A janela estreitar não apaga a escolha: o
 *   painel encolhe até caber e volta ao tamanho escolhido quando a janela cresce.
 */

export const PANEL_WIDTH_KEY = "multialt.accountPanel.width";
export const PANEL_MIN_WIDTH = 256;
export const PANEL_DEFAULT_WIDTH = 296;
export const PANEL_MAX_WIDTH = 460;
/**
 * O que a grade de contas precisa ao lado do painel: dois cards de 150 px, o
 * vão de 10 px, as margens de 24 px e a calha da barra de rolagem.
 */
export const GRID_RESERVE = 372;
/** Passo das setas no teclado; com Shift, `PANEL_KEY_STEP_LARGE`. */
export const PANEL_KEY_STEP = 16;
export const PANEL_KEY_STEP_LARGE = 64;

/** Largura máxima com a área de contas (grade + painel) medindo `containerWidth`. */
export function panelMaxWidth(containerWidth: number | null | undefined): number {
  if (containerWidth == null || !Number.isFinite(containerWidth) || containerWidth <= 0) return PANEL_MAX_WIDTH;
  return Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, Math.floor(containerWidth - GRID_RESERVE)));
}

/** A largura que o painel pode ter de verdade, entre o mínimo e o máximo do momento. */
export function clampPanelWidth(width: number, containerWidth?: number | null): number {
  const max = panelMaxWidth(containerWidth);
  if (!Number.isFinite(width)) return Math.min(PANEL_DEFAULT_WIDTH, max);
  return Math.min(max, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
}

/** A largura escolhida da última vez; sem escolha (ou com lixo gravado), a padrão. */
export function loadPanelWidth(): number {
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_KEY);
    if (raw === null || raw.trim() === "") return PANEL_DEFAULT_WIDTH;
    const value = Number(raw);
    return Number.isFinite(value) ? clampPanelWidth(value) : PANEL_DEFAULT_WIDTH;
  } catch {
    return PANEL_DEFAULT_WIDTH;
  }
}

/** Grava a escolha; voltar à padrão apaga a chave. */
export function savePanelWidth(width: number): void {
  try {
    const value = clampPanelWidth(width);
    if (value === PANEL_DEFAULT_WIDTH) window.localStorage.removeItem(PANEL_WIDTH_KEY);
    else window.localStorage.setItem(PANEL_WIDTH_KEY, String(value));
  } catch {
    // Sem storage (cota, janela privada): a largura vale até fechar o app.
  }
}

/**
 * A largura depois de uma tecla no puxador. O puxador fica na borda esquerda:
 * seta para a esquerda alarga, para a direita estreita. `null` = tecla que não
 * mexe na largura.
 */
export function panelWidthForKey(
  key: string,
  current: number,
  containerWidth: number | null | undefined,
  shift = false
): number | null {
  const step = shift ? PANEL_KEY_STEP_LARGE : PANEL_KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return clampPanelWidth(current + step, containerWidth);
    case "ArrowRight":
      return clampPanelWidth(current - step, containerWidth);
    case "Home":
      return PANEL_MIN_WIDTH;
    case "End":
      return panelMaxWidth(containerWidth);
    default:
      return null;
  }
}
