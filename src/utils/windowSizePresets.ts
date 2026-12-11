/**
 * Tamanhos prontos da janela do Roblox nas exceções de uma conta (pedido do
 * dono, 14/11/2026: "só tem W×H, e eu tenho que adivinhar qual número pôr").
 *
 * O que fica gravado continua sendo o par `ClientOverrideWindowWidth` /
 * `ClientOverrideWindowHeight` — o preset é só um jeito de escolher o par. Por
 * isso um par antigo continua valendo do mesmo jeito: se ele bate com um
 * preset, a tela mostra o preset; se não, mostra "Custom" com os números.
 *
 * "Metade" e "um quarto" da tela vêm da **área de trabalho** do monitor
 * principal (`list_display_monitors` devolve o monitor sem a barra de
 * tarefas), descontada a moldura da janela: o `StartScreenSize` pode ser a
 * área do jogo, e a moldura somada por cima faria a janela passar da tela.
 */

/** Um monitor como `list_display_monitors` devolve (área de trabalho). */
export interface DisplayMonitor {
  index: number;
  width: number;
  height: number;
  primary: boolean;
}

export interface Size {
  width: number;
  height: number;
}

/** O piso que o backend aplica ao `StartScreenSize` (`MIN_CLIENT_WINDOW`). */
export const MIN_WINDOW_SIZE: Size = { width: 320, height: 240 };

/** O teto quando os monitores não puderam ser lidos (o mesmo das Settings). */
export const FALLBACK_MAX_WINDOW_SIZE: Size = { width: 7680, height: 4320 };

/**
 * A moldura de uma janela comum do Windows a 100% (bordas + barra de título).
 * Descontada dos tamanhos calculados a partir da tela, para a janela inteira
 * caber nela.
 */
export const WINDOW_FRAME: Size = { width: 16, height: 39 };

export type SizePresetKind = "fixed" | "half" | "quarter";

export interface SizePreset extends Size {
  /** `"1280x720"`, `"half"`, `"quarter"`. É o valor do seletor. */
  id: string;
  kind: SizePresetKind;
}

const FIXED_SIZES: Size[] = [
  { width: 800, height: 600 },
  { width: 1280, height: 720 },
  { width: 1600, height: 900 },
  { width: 1920, height: 1080 },
];

/** O monitor em que o Roblox abre: o principal (ou o primeiro da lista). */
export function mainMonitor(monitors: DisplayMonitor[]): DisplayMonitor | null {
  const valid = monitors.filter((m) => m.width > 0 && m.height > 0);
  return valid.find((m) => m.primary) ?? valid[0] ?? null;
}

function fits(size: Size, work: Size): boolean {
  return size.width + WINDOW_FRAME.width <= work.width && size.height + WINDOW_FRAME.height <= work.height;
}

/**
 * Os presets para a tela de agora. Sem monitor (não deu para ler), só os
 * tamanhos fixos. Com monitor, os fixos que cabem nele, mais "metade" (lado a
 * lado: metade da largura, altura toda) e "um quarto" (metade de cada lado).
 */
export function windowSizePresets(work: Size | null): SizePreset[] {
  const fixed = FIXED_SIZES.filter((s) => !work || fits(s, work)).map((s) => ({
    id: `${s.width}x${s.height}`,
    kind: "fixed" as const,
    ...s,
  }));
  if (!work) return fixed;
  const half: Size = {
    width: Math.floor(work.width / 2) - WINDOW_FRAME.width,
    height: work.height - WINDOW_FRAME.height,
  };
  const quarter: Size = {
    width: Math.floor(work.width / 2) - WINDOW_FRAME.width,
    height: Math.floor(work.height / 2) - WINDOW_FRAME.height,
  };
  const relative: SizePreset[] = [];
  if (half.width >= MIN_WINDOW_SIZE.width && half.height >= MIN_WINDOW_SIZE.height) {
    relative.push({ id: "half", kind: "half", ...half });
  }
  if (quarter.width >= MIN_WINDOW_SIZE.width && quarter.height >= MIN_WINDOW_SIZE.height) {
    relative.push({ id: "quarter", kind: "quarter", ...quarter });
  }
  return [...fixed, ...relative];
}

/**
 * O que o seletor mostra para um par gravado: `""` sem tamanho (o Roblox
 * decide), o id do preset que bate, ou `"custom"`.
 */
export function matchSizePreset(width: string, height: string, presets: SizePreset[]): string {
  const w = parseInt(width, 10);
  const h = parseInt(height, 10);
  if (!(w > 0) || !(h > 0)) return "";
  return presets.find((p) => p.width === w && p.height === h)?.id ?? "custom";
}

/** O maior tamanho aceito: a maior área de trabalho entre os monitores. */
export function maxWindowSize(monitors: DisplayMonitor[]): Size {
  const valid = monitors.filter((m) => m.width > 0 && m.height > 0);
  if (valid.length === 0) return FALLBACK_MAX_WINDOW_SIZE;
  return {
    width: Math.max(...valid.map((m) => m.width)),
    height: Math.max(...valid.map((m) => m.height)),
  };
}

/** Um lado digitado, preso entre o mínimo e o máximo. Vazio continua vazio. */
export function clampSide(raw: string, min: number, max: number): string {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return "";
  return String(Math.min(Math.max(n, min), max));
}

/** O lado está fora da faixa (para avisar antes de gravar). */
export function sideOutOfRange(raw: string, min: number, max: number): boolean {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && (n < min || n > max);
}
