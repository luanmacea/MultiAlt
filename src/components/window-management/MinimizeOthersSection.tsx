import { useState } from "react";
import { useStore } from "../../store";
import { invoke } from "@tauri-apps/api/core";
import { Minimize2 } from "lucide-react";
import { tr, useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { SectionLabel } from "../ui/SectionLabel";
import { SettingRow } from "../settings/settingsLayout";

/**
 * "Minimize all but the main account" (ideia 66, docs/features/window-management.md):
 * a conta (ou contas) escolhida na lista fica de pé, e o resto das janelas do
 * Roblox que o app acompanha vai para a barra de tarefas. Só minimiza: nenhum
 * cliente é fechado.
 */
export async function minimizeAllExcept(
  store: { addToast: (message: string) => void },
  keepUserIds: number[]
): Promise<boolean> {
  try {
    const res = await invoke<{ minimized: number; kept: number }>("minimize_all_except", {
      keepUserIds,
    });
    store.addToast(
      res.minimized === 0
        ? tr("No other Roblox window to minimize")
        : tr("{{count}} window(s) minimized", { count: res.minimized })
    );
    return true;
  } catch (e) {
    store.addToast(tr("Could not minimize the windows: {{error}}", { error: String(e) }));
    return false;
  }
}

export function MinimizeOthersSection() {
  const t = useTr();
  const store = useStore();
  const [busy, setBusy] = useState(false);
  const keep = [...store.selectedIds];

  async function run() {
    if (busy || keep.length === 0) return;
    setBusy(true);
    try {
      await minimizeAllExcept(store, keep);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t("Minimize the other windows")} data-testid="minimize-others-card">
      <SectionLabel>{t("Minimize the other windows")}</SectionLabel>
      <SettingRow
        label={t("Minimize all but the main account")}
        description={
          keep.length === 0
            ? t("Select your main account in the account list first. Its window stays; every other Roblox window MultiAlt opened goes to the taskbar. Nothing is closed.")
            : t("The window of the selected account stays; every other Roblox window MultiAlt opened goes to the taskbar. Nothing is closed.")
        }
        control={
          <Button size="sm" onClick={() => void run()} disabled={busy || keep.length === 0}>
            <Minimize2 size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Minimize the others")}
          </Button>
        }
      />
    </section>
  );
}
