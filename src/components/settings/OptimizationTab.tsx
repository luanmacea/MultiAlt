import { useTr } from "../../i18n/text";
import { type UseSettingsReturn } from "../../hooks/useSettings";
import { useStore } from "../../store";
import { MovedToWindowManagement } from "../window-management/MovedToWindowManagement";
import { ElsewhereLink } from "./settingsParts";
import { SettingsPane } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";

// A lista oficial do Roblox e os padrões prontos moram em utils/fastFlagPresets.ts.
export { WINDOWS_FASTFLAG_ALLOWLIST } from "../../utils/fastFlagPresets";

/**
 * Settings › Advanced › Optimization: o conteúdo foi para Settings ›
 * Performance (06/12/2026, item 4 do lote de referência). A entrada
 * fica (id estável: `openSettingsSection("optimization")`, tutoriais) com o
 * caminho até lá, como o tamanho de janela que foi para Window management.
 */
export function OptimizationTab(_props: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  return (
    <SettingsPane>
      <SettingsGroup id="optimization-moved" title={t("Where it moved")}>
        <ElsewhereLink
          title={t("Optimization profiles and FastFlags")}
          description={t("Moved to Performance, near the top of the list.")}
          action={t("Open Performance")}
          onNavigate={() => store.openSettingsSection("performance")}
        />
        {/* Tamanho de janela e grade foram para a página Window management
            (14/11/2026); o aviso fica para quem os procurava aqui. */}
        <MovedToWindowManagement what={t("Window size and grid")} />
      </SettingsGroup>
    </SettingsPane>
  );
}
