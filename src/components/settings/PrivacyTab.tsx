import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect } from "react";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { useStore } from "../../store";
import { NumberField } from "../ui/NumberField";
import { Select } from "../ui/Select";
import { Toggle } from "../ui/Toggle";
import { normalizeUnlockBackdropStyle } from "../layout/UnlockBackdrop";
type HideFromCaptureSetting = any; const HideFromCaptureSetting: any = undefined;
import { SettingRow, SettingsPane } from "./settingsLayout";
import { ActionCard, isWindowsUserAgent } from "./settingsParts";
import { UsageRecordingSetting } from "./UsageRecordingSetting";
import { type UseSettingsReturn } from "../../hooks/useSettings";
import { SettingsGroup } from "./SettingsGroup";

/** O que `remembered_unlock_state` diz sobre a senha lembrada neste Windows. */
interface RememberedUnlock {
  supported: boolean;
  active: boolean;
}

/** Limites dos dois campos numéricos desta seção. */
const PREVIEW_LETTERS_MAX = 20;
const LOCK_MINUTES_MIN = 1;
const LOCK_MINUTES_MAX = 240;
const LOCK_MINUTES_DEFAULT = 10;

/** Aperta um número digitado ao intervalo inteiro [min, max]. */
function clampWhole(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Settings › Privacy & security: nomes escondidos, gravações e medições, o
 * arquivo de contas (criptografia, aviso ao copiar credencial) e a tela de
 * senha (bloqueio por inatividade, senha lembrada, fundo).
 *
 * Esta tela nunca vê a senha do app: "Change Encryption Method" só entrega o
 * controle à tela própria de criptografia, e "Forget" só pede ao backend que
 * esqueça a senha lembrada. Tudo o mais grava por `s.set*`.
 */
export function PrivacyTab({
  s,
  onRequestEncryptionSetup,
}: {
  s: UseSettingsReturn;
  onRequestEncryptionSetup?: () => void;
}) {
  const t = useTr();
  const store = useStore();
  const [remembered, setRemembered] = useState<RememberedUnlock | null>(null);

  // Só há o que mostrar onde o sistema sabe proteger a senha lembrada.
  useEffect(() => {
    let alive = true;
    invoke<RememberedUnlock | null>("remembered_unlock_state")
      .then((state) => {
        if (alive && state) setRemembered({ supported: !!state.supported, active: !!state.active });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  async function forgetRemembered() {
    try {
      await invoke("forget_remembered_unlock");
    } catch {
      // O erro é engolido: o botão volta a refletir o que o backend disser.
    }
    setRemembered((current) => (current ? { ...current, active: false } : current));
  }

  const openEncryptionSetup = onRequestEncryptionSetup ?? store.openEncryptionSetupFromSettings;

  // O bloqueio por inatividade só vale com senha do app.
  const hasAppPassword = store.accountsEncrypted === true;
  const lockOn = hasAppPassword && s.getBool("General", "LockOnInactivity");

  // O bloqueio (useInactivityLock, no AppShell) lê `store.settings`, que esta
  // página só atualiza ao sair dela. Sem repassar à store, ligar, mudar os
  // minutos ou desligar só valia depois de reiniciar o app (bug de 20/11/2026).
  // Ao chegar à store a contagem recomeça do zero (o efeito do hook roda de novo).
  function setLockSetting(key: "LockOnInactivity" | "LockAfterMinutes", value: string) {
    void s.set("General", key, value);
    store.applyLocalSetting("General", key, value);
  }

  const backdropStyle = normalizeUnlockBackdropStyle(s.get("General", "RestrictedBackgroundStyle"));
  const backdropChoices = [
    { value: "warp", label: "Fluid Warp" },
    { value: "warpLegacy", label: "Fluid warp (classic)" },
    { value: "waves", label: "Waves and lines" },
    { value: "bubbles", label: "Fluid Bubbles" },
  ];

  return (
    <SettingsPane>
      <SettingsGroup id="privacy-hidden-names" title={t("Hidden names")}>
      <NumberField
        label="Preview Letters"
        description="First letters kept visible while names are hidden; the rest turns into asterisks. 0 hides the whole name."
        min={0}
        max={PREVIEW_LETTERS_MAX}
        value={s.getNumber("General", "HiddenNameLetters", 0)}
        onChange={(n) => s.setNumber("General", "HiddenNameLetters", clampWhole(n, 0, PREVIEW_LETTERS_MAX))}
      />
      <Toggle
        label="Keep avatars when names are hidden"
        description="Profile pictures stay visible while names are hidden"
        checked={s.getBool("General", "ShowAvatarsWhenHidden")}
        onChange={(on) => s.setBool("General", "ShowAvatarsWhenHidden", on)}
      />
      {isWindowsUserAgent() ? (
        <Toggle
          label="Show Account Name on Roblox Window"
          description="Titles each Roblox window “account — Roblox”, name first, so you can tell them apart on the taskbar. Hidden names stay hidden."
          checked={s.get("General", "ShowAccountNameOnWindow", "true") !== "false"}
          onChange={(on) => s.setBool("General", "ShowAccountNameOnWindow", on)}
        />
      ) : null}

      </SettingsGroup>
      <SettingsGroup id="privacy-recordings-and-streams" title={t("Recordings and streams")}>
      {IS_PRO_BUILD ? (
        <HideFromCaptureSetting s={s} />
      ) : (
        <ProLockedSetting
          feature="hide_from_capture"
          label="Hide MultiAlt from recordings and streams"
          description="OBS, Discord and screenshots show nothing where MultiAlt and the overlay are; you still see them on your screen. The Live window and Roblox are not affected."
        />
      )}

      </SettingsGroup>
      <SettingsGroup id="privacy-usage-measurements" title={t("Usage measurements")}>
      <UsageRecordingSetting s={s} />

      </SettingsGroup>
      <SettingsGroup id="privacy-account-file" title={t("Account file")}>
      <ActionCard
        title={t("Change account protection")}
        description={t("Encrypts your AccountData.json again with the method you pick.")}
        action={t("Open")}
        onAction={openEncryptionSetup}
      />
      <Toggle
        label="Warn Before Copying Credentials"
        description="Show a confirmation before a cookie or password goes to the clipboard"
        checked={s.get("General", "WarnOnCopyCredential", "true") === "true"}
        onChange={(on) => s.setBool("General", "WarnOnCopyCredential", on)}
      />

      </SettingsGroup>
      <SettingsGroup id="privacy-password-screen" title={t("Password screen")}>
      <Toggle
        label="Lock after inactivity"
        description={
          hasAppPassword
            ? "Shows the password screen after the minutes below without using the MultiAlt window. Launches, AFK Mode and reconnects keep running."
            : "Needs an app password. Set one with Change account protection above."
        }
        checked={lockOn}
        disabled={!hasAppPassword}
        onChange={(on) => setLockSetting("LockOnInactivity", on ? "true" : "false")}
      />
      <NumberField
        label="Lock after"
        description="Minutes without a click or key press in the MultiAlt window."
        suffix="min"
        min={LOCK_MINUTES_MIN}
        max={LOCK_MINUTES_MAX}
        value={s.getNumber("General", "LockAfterMinutes", LOCK_MINUTES_DEFAULT)}
        disabled={!lockOn}
        onChange={(n) => setLockSetting("LockAfterMinutes", String(clampWhole(n, LOCK_MINUTES_MIN, LOCK_MINUTES_MAX)))}
      />
      {remembered?.supported ? (
        <ActionCard
          title={t("Stay signed in on this computer")}
          description={
            remembered.active
              ? t("Your password is stored for this Windows user, protected by the system, and expires on its own.")
              : t("Not stored. Tick the box on the password screen to skip typing it for a while.")
          }
          action={t("Forget")}
          onAction={() => void forgetRemembered()}
          disabled={!remembered.active}
        />
      ) : null}
      <SettingRow
        label={
          <>
            {t("Lock screen look")}
            {IS_PRO_BUILD ? null : (
              <>
                {" "}
                <ProBadge />
              </>
            )}
          </>
        }
        description={t("The moving background behind the password screen")}
        control={
          <Select
            ariaLabel="Lock screen look"
            value={backdropStyle}
            options={backdropChoices}
            disabled={!IS_PRO_BUILD}
            onChange={(value) => s.set("General", "RestrictedBackgroundStyle", normalizeUnlockBackdropStyle(value))}
          />
        }
      />
      </SettingsGroup>
    </SettingsPane>
  );
}
