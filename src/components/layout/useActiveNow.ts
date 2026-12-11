// O que está ativo agora, página por página, para o ponto verde da barra lateral
// (a fonte única; ver activeNow.ts). Junta o que a store já sabe, as marcas das
// telas e o que o backend avisa.
import { useMemo } from "react";
import { useStore, type AppPage } from "../../store";
import { selectActiveNow, useActivityFlags, useBackendActivity, type ActivityKey } from "./activeNow";
import { useRemoteAccessOn } from "./useRemoteAccessOn";

export function useActiveNow(proActive: boolean): Map<AppPage, ActivityKey[]> {
  const store = useStore();
  const flags = useActivityFlags();
  const remoteOn = useRemoteAccessOn();
  useBackendActivity(store.activePage);

  const afk = store.afkStatus?.active === true || store.bottingStatus?.active === true;
  const webhook = store.settings?.Webhook;
  const discord = webhook?.Enabled === "true" && (webhook?.Url ?? "").trim() !== "";

  return useMemo(() => {
    const on = new Set<ActivityKey>(flags);
    if (afk) on.add("afk");
    if (remoteOn) on.add("remote");
    if (discord) on.add("discord");
    return selectActiveNow(on, proActive);
  }, [flags, afk, remoteOn, discord, proActive]);
}
