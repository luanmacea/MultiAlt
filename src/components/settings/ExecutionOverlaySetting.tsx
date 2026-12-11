import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Toggle } from "../ui/Toggle";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { proRequiredFeature } from "../../pro/catalog";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";

const LABEL = "Show run progress on the account window";
const DESCRIPTION = "Off by default. The panel never takes clicks or focus from the game.";

/**
 * Settings › App › Overlay, a última linha: o overlay de execução (PRO) — um
 * painel no canto da janela do Roblox da conta com os passos da gravação ou do
 * script Python rodando. **Desligado por padrão.** Arquivo público: na grátis
 * (e na PRO sem licença) aparece travado com o selo e não chama comando
 * nenhum. Ver docs/features/overlay.md, "Overlay de execução".
 */
export function ExecutionOverlaySetting() {
  // Na grátis o `IS_PRO_BUILD` é falso na compilação: a parte que chama os
  // comandos fica de fora do bundle (canário em scripts/pro-canary.ts).
  return IS_PRO_BUILD ? <ExecutionOverlaySettingPro /> : <ExecutionOverlayLocked />;
}

function ExecutionOverlayLocked() {
  return <ProLockedSetting feature="execution_overlay" label={LABEL} description={DESCRIPTION} />;
}

function ExecutionOverlaySettingPro() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let disposed = false;
    invoke<boolean>("get_execution_overlay_enabled")
      .then((on) => {
        if (!disposed) setEnabled(on === true);
      })
      .catch((e) => {
        if (!disposed && proRequiredFeature(e) !== null) setLocked(true);
      });
    return () => {
      disposed = true;
    };
  }, []);

  if (locked) return <ExecutionOverlayLocked />;

  async function change(next: boolean) {
    const before = enabled;
    setEnabled(next);
    try {
      setEnabled(await invoke<boolean>("set_execution_overlay_enabled", { enabled: next }));
    } catch (e) {
      setEnabled(before);
      const feature = proRequiredFeature(e);
      if (feature) openUpgradeDialog(feature);
    }
  }

  return (
    <div data-testid="execution-overlay-setting">
      <Toggle
        proFeature="execution_overlay"
        checked={enabled === true}
        disabled={enabled === null}
        onChange={(v) => void change(v)}
        label="Show run progress on the account window"
        description="Off by default. The panel never takes clicks or focus from the game."
      />
    </div>
  );
}
