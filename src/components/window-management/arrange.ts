import { invoke } from "@tauri-apps/api/core";
import type { StoreValue } from "../../store";
import { tr } from "../../i18n/text";

/** Monitores marcados: os salvos (`General.GridMonitors`) que ainda existem, ou todos. */
export function gridSelection(available: number[], saved: string | undefined): Set<number> {
  const savedIdx = (saved || "")
    .split(",")
    .map((s) => parseInt(s.trim()))
    .filter((n) => Number.isFinite(n));
  const kept = savedIdx.filter((i) => available.includes(i));
  return new Set(kept.length > 0 ? kept : available);
}

/** `General.GridGap` entre 0 e 200, 20 se não houver. */
export function parseGap(raw: string | undefined): number {
  const n = parseInt(raw || "20");
  return Number.isFinite(n) ? Math.max(0, Math.min(200, n)) : 20;
}

/** Avisado na janela quando as janelas foram arrumadas (a prévia da grade se atualiza). */
export const WINDOWS_ARRANGED_EVENT = "multialt:windows-arranged";

/**
 * O botão "Arrange in grid": as janelas abertas vão para a grade dos
 * monitores marcados. É a única coisa da página que move janela, e só quando
 * a pessoa clica. Devolve se deu certo.
 */
export async function arrangeWindowsNow(
  store: Pick<StoreValue, "addToast">,
  monitorIndices: number[],
  gap: number
): Promise<boolean> {
  try {
    const res = await invoke<{ arranged: number; total: number }>("arrange_windows_grid", {
      monitorIndices: [...monitorIndices].sort((a, b) => a - b),
      gap,
    });
    const leftover = res.total - res.arranged;
    store.addToast(
      leftover > 0
        ? tr("{{arranged}}/{{total}} windows arranged ({{leftover}} didn't fit)", {
            arranged: res.arranged,
            total: res.total,
            leftover,
          })
        : tr("{{arranged}} window(s) arranged in grid", { arranged: res.arranged })
    );
    if (typeof window !== "undefined") window.dispatchEvent(new Event(WINDOWS_ARRANGED_EVENT));
    return true;
  } catch (e) {
    store.addToast(tr("Grid failed: {{error}}", { error: String(e) }));
    return false;
  }
}
