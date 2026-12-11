import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { useTr } from "../../i18n/text.ts";
import { isValidDiscordAppId } from "../../discordPresence";
import { TextField } from "../ui/TextField";
import { Toggle } from "../ui/Toggle";
import { SettingsNote } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";

interface PresenceStatus {
  available: boolean;
  connected: boolean;
}

/**
 * Settings › App › Discord Rich Presence (onda 8 do lote RAM+). Desligado e
 * sem ID por padrão: o app do Discord é criado pelo dono e o ID colado aqui
 * (decisão D5). O que aparece no perfil é genérico — só quantos clientes estão
 * abertos (docs/features/discord-presence.md).
 */
export function DiscordPresenceSettings({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const [status, setStatus] = useState<PresenceStatus | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.resolve(invoke<PresenceStatus>("get_discord_presence_status"))
      .then((value) => alive && setStatus(value))
      .catch(() => alive && setStatus({ available: false, connected: false }));
    return () => {
      alive = false;
    };
  }, []);

  const available = status?.available !== false;
  const appId = s.get("General", "DiscordPresenceAppId", "");
  const on = s.getBool("General", "DiscordPresence");
  const idLooksWrong = appId.trim() !== "" && !isValidDiscordAppId(appId);

  return (
    <SettingsGroup id="app-discord-presence" title={t("Discord Rich Presence")}>
      {available ? null : <SettingsNote>{t("This edition of MultiAlt does not include Rich Presence.")}</SettingsNote>}
      <Toggle
        label="Show MultiAlt on my Discord profile"
        description="Shows that you are managing Roblox accounts and how many clients are open. No account names, games or servers are ever sent. Off by default."
        checked={on}
        disabled={!available}
        onChange={(v) => s.setBool("General", "DiscordPresence", v)}
      />
      <TextField
        label="Discord application ID"
        description="Create an application at discord.com/developers and paste its Application ID here. Without an ID nothing is sent."
        placeholder="123456789012345678"
        value={appId}
        disabled={!available}
        pattern={/[^0-9]/g}
        onChange={(v) => s.set("General", "DiscordPresenceAppId", v)}
      />
      {idLooksWrong ? (
        <SettingsNote>{t("An application ID has 17 to 20 digits.")}</SettingsNote>
      ) : on && appId.trim() !== "" && status?.available ? (
        <SettingsNote>{status.connected ? t("Connected to Discord.") : t("Waiting for the Discord app to be open.")}</SettingsNote>
      ) : null}
    </SettingsGroup>
  );
}
