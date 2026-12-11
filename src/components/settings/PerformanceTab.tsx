import { useEffect, useMemo, useState } from "react";
import { useTr } from "../../i18n/text";
import { type UseSettingsReturn } from "../../hooks/useSettings";
import { useStore } from "../../store";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { SettingsChip, SettingsPane } from "./settingsLayout";
import { type OptimizationProfileId, type ProfileOption } from "./optimization/profileKeys";
import { OptimizationProfileSection, OptimizationProfilesControls } from "./optimization/OptimizationProfiles";
type PinnedRobloxSection = any; const PinnedRobloxSection: any = undefined; type WhileYouPlaySection = any; const WhileYouPlaySection: any = undefined;
import { MemoryLimitSettings } from "./optimization/MemoryLimitSettings";
import { CpuControlFields } from "../cpu/CpuControlFields";
import { SettingsGroup } from "./SettingsGroup";

/**
 * Settings › Performance (item 4 do lote de referência, 06/12/2026):
 * era a Optimization, última seção técnica, onde ninguém achava qualidade de
 * textura nem anti-aliasing. Mesmo conteúdo e mesmas chaves `Optimization.*`;
 * a entrada Advanced › Optimization ficou só com o caminho até aqui.
 * Os perfis de launch e, no Windows, "While you play".
 */
export function PerformanceTab({ s }: { s: UseSettingsReturn }) {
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
      {/* Vale na hora: fica acima dos perfis (que valem no próximo launch),
          para não separar o seletor de perfil das opções dele. As janelas
          fora de uso são PRO (na grátis, travadas no lugar); o teto de memória
          é grátis desde 05/12/2026. */}
      {isWindows ? (
        <SettingsGroup
          id="performance-while-you-play"
          title={t("While you play")}
          aside={<SettingsChip tone="ok">{t("Applies right away")}</SettingsChip>}
        >
          {IS_PRO_BUILD ? <WhileYouPlaySection s={s} /> : <WhileYouPlayLocked />}
          <MemoryLimitSettings s={s} />
        </SettingsGroup>
      ) : null}
      {/* Controle de CPU (06/12/2026): o mesmo componente do cartão da Session. Só no Windows, como lá. */}
      {isWindows ? <CpuControlFields layout="settings" /> : null}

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
      <OptimizationProfileSection s={s} profile={activeProfile.id} isWindows={isWindows} />
      {/* Configurações avançadas do Roblox (PRO, onda 5 do lote RAM+): valem
          para todos os perfis e são gravadas antes de cada launch. A grátis
          mostra a opção travada, com o selo. */}
      {isWindows &&
        (IS_PRO_BUILD ? (
          <PinnedRobloxSection s={s} />
        ) : (
          <SettingsGroup id="performance-advanced-client" title={t("Advanced Roblox settings")}>
            <ProLockedSetting
              feature="advanced_client_settings"
              testId="pro-locked-setting-advanced-client-settings"
              label="Advanced Roblox settings"
              description="Pin settings from Roblox's own settings file, like the chat, the camera mode or the mouse sensitivity, and MultiAlt writes them before each launch."
            />
          </SettingsGroup>
        ))}
    </SettingsPane>
  );
}

/**
 * Build grátis: as janelas fora de uso de "While you play" são PRO. Continuam
 * no lugar, visíveis e travadas (regra B do dono, 14/11/2026) — o selo e o
 * upgrade, nada da função. O mudo também: a build grátis não tem `live-audio` (só a PRO), e a linha trava mesmo assim.
 */
function WhileYouPlayLocked() {
  return (
    <>
      <ProLockedSetting
        feature="background_windows"
        testId="pro-locked-setting-free-background-memory"
        label="Free memory from the windows you're not using"
        description="When you leave a Roblox window, it gives back to Windows the memory it isn't using. Every window keeps running normally. Only windows opened by MultiAlt; a new one gets 35 s to load first."
      />
      <ProLockedSetting
        feature="background_windows"
        testId="pro-locked-setting-mute-background"
        label="Mute the Roblox windows you're not using"
        description="Only the window you're playing makes sound. Only windows opened by MultiAlt; turning this off unmutes them."
      />
    </>
  );
}
