import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { presenceTarget } from "../discordPresence";

interface PresenceSettings {
  DiscordPresence?: string;
  DiscordPresenceAppId?: string;
}

/**
 * Manda ao backend o ID e quantos clientes estão abertos, só com a chave ligada
 * e um ID válido; desligou (ou apagou o ID), manda parar. Nunca chama nada
 * enquanto a pessoa não ligou. Falha em silêncio: Rich Presence nunca atrapalha
 * jogar nem aparece como erro.
 */
export function useDiscordPresence(general: PresenceSettings | undefined, running: number): void {
  const appId = presenceTarget(general);
  const active = useRef(false);

  useEffect(() => {
    if (appId) {
      active.current = true;
      void Promise.resolve(invoke("set_discord_presence", { appId, running })).catch(() => {});
    } else if (active.current) {
      active.current = false;
      void Promise.resolve(invoke("stop_discord_presence")).catch(() => {});
    }
  }, [appId, running]);

  useEffect(
    () => () => {
      if (active.current) {
        active.current = false;
        void Promise.resolve(invoke("stop_discord_presence")).catch(() => {});
      }
    },
    []
  );
}
