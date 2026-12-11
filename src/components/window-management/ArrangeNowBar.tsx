import { useTr } from "../../i18n/text";
import { useCallback, useEffect, useState } from "react";
import { useStore } from "../../store";
import { LayoutGrid, SlidersHorizontal } from "lucide-react";
import { Button } from "../ui/Button";
import { WINDOWS_ARRANGED_EVENT, arrangeWindowsNow, gridSelection, parseGap } from "./arrange";
import { useGridMonitors } from "./WindowGridSection";
import { WindowTools, arrangeUndoAvailable } from "./WindowTools";

/**
 * O "Arrange in grid" em destaque: no topo da página Window management e da
 * página Console (pedido do dono, 14/11/2026 — ele não achava o botão, que
 * ficava no meio das opções da grade). Usa os monitores marcados e o espaço
 * entre janelas salvos (`General.GridMonitors`, `General.GridGap`).
 *
 * `withSettingsLink`: no Console, um segundo botão leva para a página
 * Window management, onde ficam as opções.
 *
 * `withWindowTools` (lote RAM+, onda 2): na página Window management a barra
 * vira a barra de ferramentas das janelas — Arrange in grid (o principal) e,
 * ao lado, Undo arrange, Bring all to front e Minimize all (`WindowTools`).
 */
export function ArrangeNowBar({
  withSettingsLink = false,
  withWindowTools = false,
}: {
  withSettingsLink?: boolean;
  withWindowTools?: boolean;
}) {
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
  const [canUndo, setCanUndo] = useState(false);
  const count = selected.size;

  const refreshUndo = useCallback(() => {
    if (!withWindowTools) return;
    void arrangeUndoAvailable().then(setCanUndo);
  }, [withWindowTools]);

  // O botão Desfazer acompanha a última arrumação: a deste botão, a do fim de
  // um preset e a das correções do checkup (todas avisam com o evento).
  useEffect(() => {
    if (!withWindowTools) return;
    refreshUndo();
    window.addEventListener(WINDOWS_ARRANGED_EVENT, refreshUndo);
    return () => window.removeEventListener(WINDOWS_ARRANGED_EVENT, refreshUndo);
  }, [withWindowTools, refreshUndo]);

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
    <section
      // Com as ferramentas a barra quebra em duas linhas quando falta espaço:
      // o texto nunca é espremido pelos botões.
      className="wm-arrange"
      style={withWindowTools ? { flexWrap: "wrap" } : undefined}
      role={withWindowTools ? "toolbar" : undefined}
      aria-label={withWindowTools ? t("Window tools") : t("Arrange the open windows now")}
      data-testid="arrange-now-bar"
    >
      <span className="wm-arrange-icon" aria-hidden="true">
        <LayoutGrid size={20} strokeWidth={1.8} />
      </span>
      <div className="wm-arrange-text" style={withWindowTools ? { minWidth: "14rem" } : undefined}>
        <p className="wm-arrange-title">{t("Arrange the open windows now")}</p>
        <p className="wm-arrange-hint">
          {count === 0
            ? t("No monitor found yet.")
            : count === 1
              ? t("Puts every open Roblox window side by side on 1 monitor.")
              : t("Puts every open Roblox window side by side on {{count}} monitors.", { count })}
        </p>
      </div>
      <div className="wm-arrange-actions" style={withWindowTools ? { marginInlineStart: "auto" } : undefined}>
        {withSettingsLink ? (
          <Button variant="ghost" onClick={() => store.setActivePage("windows")}>
            <SlidersHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Window settings")}
          </Button>
        ) : null}
        {withWindowTools ? <WindowTools canUndo={canUndo} onUndone={refreshUndo} /> : null}
        <Button variant="brand" size="lg" onClick={() => void arrange()} disabled={busy || count === 0} data-tour="arrange-now">
          <LayoutGrid size={16} strokeWidth={1.9} aria-hidden="true" />
          {busy ? t("Arranging...") : t("Arrange in grid")}
        </Button>
      </div>
    </section>
  );
}
