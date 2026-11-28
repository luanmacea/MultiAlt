import { useEffect, useMemo, useState } from "react";
import { SectionLabel } from "../ui/SectionLabel";
import { useTr } from "../../i18n/text";
import { type UseSettingsReturn } from "../../hooks/useSettings";
import { useStore } from "../../store";
import { Divider } from "../ui/Divider";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { MovedToWindowManagement } from "../window-management/MovedToWindowManagement";
import { SettingsChip, SettingsPane } from "./settingsLayout";
import { type OptimizationProfileId, type ProfileOption } from "./optimization/profileKeys";
import { OptimizationProfileSection, OptimizationProfilesControls } from "./optimization/OptimizationProfiles";
type WhileYouPlaySection = any; const WhileYouPlaySection: any = undefined;

// A lista oficial do Roblox e os padrões prontos moram em utils/fastFlagPresets.ts.
export { WINDOWS_FASTFLAG_ALLOWLIST } from "../../utils/fastFlagPresets";

/** Settings › Optimization: os perfis de launch e, no Windows, "While you play". */
export function OptimizationTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const isWindows = useStore().platformCapabilities?.os === "windows";
  const bottingEnabled = s.getBool("General", "BottingEnabled");
  // Perfil compartilhado é o padrão: só "false" gravado separa main e alts.
  const sharedProfile = s.get("General", "BottingUseSharedClientProfile", "true") !== "false";
  // So existem 2o e 3o perfil quando Auto Rejoin esta ligado com perfis
  // separados; caso contrario so "Normal" existe. Perfis separados vieram do
  // projeto original: gratis nas duas builds (14/11/2026). Antes disso as 3
  // secoes eram montadas de uma vez (67 controles, 6357px de scroll) — agora
  // so a escolhida monta.
  const profiles: ProfileOption[] = useMemo(() => {
    const list: ProfileOption[] = [{ id: "Normal", label: t("Normal") }];
    if (bottingEnabled && !sharedProfile) {
      list.push(
        { id: "BottingPlayer", label: t("Auto Rejoin Main") },
        { id: "BottingBot", label: t("Auto Rejoin Alt") }
      );
    }
    return list;
  }, [bottingEnabled, sharedProfile, t]);

  const [selectedProfile, setSelectedProfile] = useState<OptimizationProfileId>("Normal");

  // Se Auto Rejoin for desligado (ou voltar a perfil compartilhado) enquanto um
  // perfil de bot esta selecionado, essa secao deixa de existir — cai de
  // volta em Normal em vez de nao renderizar nada.
  useEffect(() => {
    if (!profiles.some((p) => p.id === selectedProfile)) {
      setSelectedProfile("Normal");
    }
  }, [profiles, selectedProfile]);

  const activeProfile = profiles.find((p) => p.id === selectedProfile) ?? profiles[0];

  return (
    <SettingsPane>
      {/* Tamanho de janela e grade foram para a página Window management
          (14/11/2026); o aviso fica para quem os procurava aqui. */}
      <MovedToWindowManagement what={t("Window size and grid")} />
      {/* Vale na hora: fica acima dos perfis (que valem no próximo launch),
          para não separar o seletor de perfil das opções dele. PRO
          (13/11/2026): na build grátis, as mesmas opções no lugar, travadas. */}
      {isWindows ? (
        <>
          {IS_PRO_BUILD ? <WhileYouPlaySection s={s} /> : <WhileYouPlayLocked />}
          <Divider />
        </>
      ) : null}

      {/* Perfis de otimização: grátis (vieram do projeto original). */}
      <OptimizationProfilesControls
        s={s}
        isWindows={isWindows}
        bottingEnabled={bottingEnabled}
        sharedProfile={sharedProfile}
        profiles={profiles}
        activeProfileId={activeProfile.id}
        onSelectProfile={setSelectedProfile}
      />
      <Divider />
      <OptimizationProfileSection s={s} profile={activeProfile.id} isWindows={isWindows} />
    </SettingsPane>
  );
}

/**
 * Build grátis: "While you play" é PRO. A seção continua no lugar com cada
 * opção visível e travada (regra B do dono, 14/11/2026) — o selo e o upgrade,
 * nada da função. As opções seguem as mesmas condições da tela PRO (volume ao
 * vivo e teto de memória dependem do binário).
 */
function WhileYouPlayLocked() {
  const t = useTr();
  const capabilities = useStore().platformCapabilities;
  const liveAudio = capabilities?.supportsLiveAudio === true;
  return (
    <>
      <SectionLabel aside={<SettingsChip tone="ok">{t("Applies right away")}</SettingsChip>}>{t("While you play")}</SectionLabel>
      <ProLockedSetting
        feature="background_windows"
        testId="pro-locked-setting-free-background-memory"
        label="Free memory from the windows you're not using"
        description="When you leave a Roblox window, it gives back to Windows the memory it isn't using. Every window keeps running normally. Only windows opened by MultiAlt; a new one gets 35 s to load first."
      />
      {liveAudio ? (
        <ProLockedSetting
          feature="background_windows"
          testId="pro-locked-setting-mute-background"
          label="Mute the Roblox windows you're not using"
          description="Only the window you're playing makes sound. Only windows opened by MultiAlt; turning this off unmutes them."
        />
      ) : null}
      <ProLockedSetting
        feature="memory_limit"
        testId="pro-locked-setting-memory-limit"
        control="field"
        suffix="MB"
        label="Memory limit per client"
        description="Measured like the Memory column in Task Manager. Above it, MultiAlt asks Windows to free the client's memory; after that it stays lower until the game needs it again. It asks again at most every 5 minutes, only if the client climbs back over. 0 = no limit. Each account can have its own on the Session page."
      />
      <ProLockedSetting
        feature="memory_limit"
        testId="pro-locked-setting-close-over-limit"
        label="Close a client that stays over its limit"
        description="If a client is still over its limit a minute after MultiAlt freed its memory, it is closed. Only that client, only windows MultiAlt opened. Off: MultiAlt only frees memory and never closes."
      />
    </>
  );
}
