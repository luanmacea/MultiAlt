import { useTr } from "../../i18n/text";
import { useState } from "react";
import { useStore } from "../../store";
import { LayoutGrid, SlidersHorizontal } from "lucide-react";
import { Button } from "../ui/Button";
import { arrangeWindowsNow, gridSelection, parseGap } from "./arrange";
import { useGridMonitors } from "./WindowGridSection";

/**
 * O "Arrange in grid" em destaque: no topo da página Window management e da
 * página Console (pedido do dono, 14/11/2026 — ele não achava o botão, que
 * ficava no meio das opções da grade). Usa os monitores marcados e o espaço
 * entre janelas salvos (`General.GridMonitors`, `General.GridGap`).
 *
 * `withSettingsLink`: no Console, um segundo botão leva para a página
 * Window management, onde ficam as opções.
 */
export function ArrangeNowBar({ withSettingsLink = false }: { withSettingsLink?: boolean }) {
  const t = useTr();
  const store = useStore();
  const general = store.settings?.General;
  const monitors = useGridMonitors();
  const selected = gridSelection(
    monitors.map((m) => m.index),
    general?.GridMonitors
  );
  const gap = parseGap(general?.GridGap);
  const [busy, setBusy] = useState(false);
  const count = selected.size;

  async function arrange() {
    if (busy) return;
    setBusy(true);
    try {
      await arrangeWindowsNow(store, [...selected], gap);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="wm-arrange" aria-label={t("Arrange the open windows now")} data-testid="arrange-now-bar">
      <span className="wm-arrange-icon" aria-hidden="true">
        <LayoutGrid size={20} strokeWidth={1.8} />
      </span>
      <div className="wm-arrange-text">
        <p className="wm-arrange-title">{t("Arrange the open windows now")}</p>
        <p className="wm-arrange-hint">
          {count === 0
            ? t("No monitor found yet.")
            : count === 1
              ? t("Puts every open Roblox window side by side on 1 monitor.")
              : t("Puts every open Roblox window side by side on {{count}} monitors.", { count })}
        </p>
      </div>
      <div className="wm-arrange-actions">
        {withSettingsLink ? (
          <Button variant="ghost" onClick={() => store.setActivePage("windows")}>
            <SlidersHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Window settings")}
          </Button>
        ) : null}
        <Button variant="brand" size="lg" onClick={() => void arrange()} disabled={busy || count === 0}>
          <LayoutGrid size={16} strokeWidth={1.9} aria-hidden="true" />
          {busy ? t("Arranging...") : t("Arrange in grid")}
        </Button>
      </div>
    </section>
  );
}
