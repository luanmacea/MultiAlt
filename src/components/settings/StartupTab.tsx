import type { UseSettingsReturn } from "../../hooks/useSettings";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { OnStartRows } from "./AppTab";
import { RestoreRobloxSettingsRow } from "./optimization/OptimizationProfiles";
import { ElsewhereLink } from "./settingsParts";
import { SettingsPane } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";

/**
 * Settings › Startup (item 15 do lote de referência, 06/12/2026):
 * o que acontece quando o app abre, quando um launch falha, quando o app
 * fecha, e o cliente do Roblox. Cada linha foi **movida** de onde estava (o
 * mesmo componente, a mesma chave do INI); onde ela morava ficou um
 * `ElsewhereLink` apontando para cá.
 *
 * PENDENTE da Frente D1 (`wip/front-d1-launch`): "When a launch fails" e
 * "Close the previous client on its own" moram no LaunchTab.tsx, e o cartão
 * do cliente do Roblox no checks/RobloxHealth.tsx — os dois arquivos que a D1
 * está mudando. Até ela entrar na develop, Recovery e Roblox client mostram só
 * o caminho até o lugar de hoje. TODO(D1): mover `RecoveryRows`,
 * `AutoCloseLastProcess` e `RobloxClientCard` para cá e trocar estes links
 * pelos controles (Task 4 do plano da Frente B).
 */
export function StartupTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  // Como a antiga Optimization: a plataforma que o backend informa.
  const isWindows = store.platformCapabilities?.os === "windows";

  return (
    <SettingsPane>
      <SettingsGroup id="startup-on-start" title={t("On start")}>
        <OnStartRows s={s} />
      </SettingsGroup>

      {/* TODO(D1): RecoveryRows do LaunchTab.tsx. */}
      <SettingsGroup id="startup-recovery" title={t("Recovery")}>
        <ElsewhereLink
          title={t("When a launch fails")}
          description={t("How many times the queue and Auto Rejoin retry an account is set in Launch for now.")}
          action={t("Open Launch")}
          onNavigate={() => store.openSettingsSection("launch")}
        />
      </SettingsGroup>

      <SettingsGroup id="startup-shutdown" title={t("Shutdown")}>
        {isWindows ? <RestoreRobloxSettingsRow s={s} /> : null}
        {/* TODO(D1): o interruptor AutoCloseLastProcess do LaunchTab.tsx. */}
        <ElsewhereLink
          title={t("Close the previous client")}
          description={t("Closing the client an account already had open is set in Launch for now.")}
          action={t("Open Launch")}
          onNavigate={() => store.openSettingsSection("launch")}
        />
      </SettingsGroup>

      {/* TODO(D1): RobloxClientCard e as linhas de atualização do checks/RobloxHealth.tsx. */}
      <SettingsGroup id="startup-roblox-client" title={t("Roblox client")}>
        <ElsewhereLink
          title={t("Roblox version and updates")}
          description={t("Reinstalling and updating Roblox are in Checks and cleanup for now.")}
          action={t("Open Checks and cleanup")}
          onNavigate={() => store.openSettingsSection("checks")}
        />
      </SettingsGroup>
    </SettingsPane>
  );
}
