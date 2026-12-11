import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUpToLine, Minimize2, Undo2 } from "lucide-react";
import { tr, useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { Button } from "../ui/Button";
import { WINDOWS_ARRANGED_EVENT } from "./arrange";

/**
 * As ações de todas as janelas na barra da página Window management (lote
 * RAM+, onda 2; docs/features/window-management.md, "Barra de ferramentas"):
 *
 * - **Undo arrange**: devolve as janelas da última arrumação ao lugar de antes
 *   (`undo_window_arrange`, um nível só). Desligado sem arrumação guardada.
 * - **Bring all to front**: toda janela do Roblox vai para a frente sem ativar
 *   nenhuma; o jogo em foco continua com o foco (`bring_all_windows_to_front`).
 * - **Minimize all**: toda janela que o MultiAlt abriu vai para a barra de
 *   tarefas (`minimize_all_except` sem nenhuma mantida).
 *
 * Nada aqui fecha cliente. Grátis nas duas builds.
 */

/** Há uma arrumação para desfazer (falha = não). */
export async function arrangeUndoAvailable(): Promise<boolean> {
  try {
    return (await invoke<boolean>("window_arrange_undo_available")) === true;
  } catch {
    return false;
  }
}

type Toaster = { addToast: (message: string) => void };

export async function undoArrange(store: Toaster): Promise<void> {
  try {
    const res = await invoke<{ restored: number; skipped: number }>("undo_window_arrange");
    store.addToast(
      res.skipped > 0
        ? tr("{{restored}} window(s) put back ({{skipped}} closed since)", { restored: res.restored, skipped: res.skipped })
        : tr("{{restored}} window(s) put back", { restored: res.restored })
    );
    if (typeof window !== "undefined") window.dispatchEvent(new Event(WINDOWS_ARRANGED_EVENT));
  } catch (e) {
    store.addToast(tr("Could not undo the arrange: {{error}}", { error: String(e) }));
  }
}

export async function bringAllToFront(store: Toaster): Promise<void> {
  try {
    const res = await invoke<{ raised: number; restored: number }>("bring_all_windows_to_front");
    store.addToast(
      res.raised === 0
        ? tr("No Roblox window is open")
        : tr("{{count}} window(s) brought to front", { count: res.raised })
    );
  } catch (e) {
    store.addToast(tr("Could not bring the windows to front: {{error}}", { error: String(e) }));
  }
}

export async function minimizeAll(store: Toaster): Promise<void> {
  try {
    const res = await invoke<{ minimized: number; kept: number }>("minimize_all_except", { keepUserIds: [] });
    store.addToast(
      res.minimized === 0
        ? tr("No Roblox window to minimize")
        : tr("{{count}} window(s) minimized", { count: res.minimized })
    );
  } catch (e) {
    store.addToast(tr("Could not minimize the windows: {{error}}", { error: String(e) }));
  }
}

export function WindowTools({ canUndo, onUndone }: { canUndo: boolean; onUndone: () => void }) {
  const t = useTr();
  const store = useStore();
  const [busy, setBusy] = useState<null | "undo" | "front" | "minimize">(null);

  async function run(kind: "undo" | "front" | "minimize") {
    if (busy) return;
    setBusy(kind);
    try {
      if (kind === "undo") await undoArrange(store);
      else if (kind === "front") await bringAllToFront(store);
      else await minimizeAll(store);
    } finally {
      setBusy(null);
      if (kind === "undo") onUndone();
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        onClick={() => void run("undo")}
        disabled={!canUndo || busy !== null}
        title={canUndo ? t("Puts the windows back where they were before the last Arrange in grid.") : t("Nothing to undo yet.")}
      >
        <Undo2 size={14} strokeWidth={1.8} aria-hidden="true" />
        {t("Undo arrange")}
      </Button>
      <Button
        onClick={() => void run("front")}
        disabled={busy !== null}
        title={t("Every Roblox window comes in front of other programs. The game you are playing keeps the focus.")}
      >
        <ArrowUpToLine size={14} strokeWidth={1.8} aria-hidden="true" />
        {t("Bring all to front")}
      </Button>
      <Button
        onClick={() => void run("minimize")}
        disabled={busy !== null}
        title={t("Every Roblox window MultiAlt opened goes to the taskbar. Nothing is closed.")}
      >
        <Minimize2 size={14} strokeWidth={1.8} aria-hidden="true" />
        {t("Minimize all")}
      </Button>
    </>
  );
}
