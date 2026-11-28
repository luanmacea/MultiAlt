import { invoke } from "@tauri-apps/api/core";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { isWindowsPlatform } from "../utils/platform";
import { useCurrentSessions } from "./useCurrentSessions";
import {
  accountLiveState,
  activeReconnectIds,
  attentionIds,
  type AccountLiveState,
  type LiveSources,
} from "../utils/accountLiveState";
import type { ClosedClient, CurrentSession, LastPlace } from "../types";

/**
 * Estado ao vivo das contas na lista de contas (ver utils/accountLiveState.ts).
 *
 * A sessão de agora (`get_current_sessions`) é lida UMA vez pela lista
 * (`AccountLiveStateProvider`), não uma vez por linha; o resto já está na
 * store. Sem cliente aberto nada é lido — a lista parada não toca o backend.
 *
 * O último jogo de cada conta (`get_last_places`, o histórico de sessões no
 * disco) também é lido uma vez pela lista: é para onde o Play de uma conta
 * parada a manda, e a coluna "Game" da lista o mostra apagado.
 */

const EMPTY: ReadonlyMap<number, CurrentSession> = new Map();
const NO_CLOSED: ReadonlyMap<number, ClosedClient> = new Map();
const NO_PLACES: ReadonlyMap<number, LastPlace> = new Map();
const SessionsContext = createContext<ReadonlyMap<number, CurrentSession>>(EMPTY);
const LastPlacesContext = createContext<ReadonlyMap<number, LastPlace>>(NO_PLACES);

/** `get_last_places`: ao montar e a cada `session-history-changed` (sem polling). */
function useLastPlaces(): ReadonlyMap<number, LastPlace> {
  const [places, setPlaces] = useState<ReadonlyMap<number, LastPlace>>(NO_PLACES);
  useEffect(() => {
    let alive = true;
    const load = () => {
      invoke<LastPlace[]>("get_last_places")
        .then((list) => {
          if (!alive || !Array.isArray(list)) return;
          setPlaces(new Map(list.filter((p) => p && p.placeId > 0).map((p) => [p.userId, p])));
        })
        // Sem histórico o Play só abre a Choose Game: nada a avisar.
        .catch(() => {});
    };
    load();
    let unlisten: Promise<() => void> | null = null;
    try {
      unlisten = listen("session-history-changed", load);
      // Fora do Tauri (testes sem o dublê de eventos) a escuta falha: lê só uma vez.
      unlisten.catch(() => {});
    } catch {
      unlisten = null;
    }
    return () => {
      alive = false;
      void unlisten?.then((fn) => fn()).catch(() => {});
    };
  }, []);
  return places;
}

export function AccountLiveStateProvider({ children }: { children: ReactNode }) {
  const store = useStore();
  const running = store.launchedByProgram;
  // Só no Windows: é lá que o log do Roblox é lido (mesma regra da Session).
  const enabled = isWindowsPlatform(store.platformCapabilities) && running.size > 0;
  const runningKey = [...running].sort((a, b) => a - b).join(",");
  const sessions = useCurrentSessions(enabled, runningKey);
  const lastPlaces = useLastPlaces();
  return (
    <SessionsContext.Provider value={sessions}>
      <LastPlacesContext.Provider value={lastPlaces}>{children}</LastPlacesContext.Provider>
    </SessionsContext.Provider>
  );
}

function useLiveSources(sessions: ReadonlyMap<number, CurrentSession>): LiveSources {
  const store = useStore();
  return {
    running: store.launchedByProgram,
    joining: store.joiningAccounts,
    launchQueue: store.launchQueue,
    clientHealth: store.clientHealth,
    reconnecting: activeReconnectIds(store.autoReconnect),
    sessions,
    closed: store.closedClients ?? NO_CLOSED,
  };
}

/** O estado de uma conta. Fora do provider, sem sessão (só os estados da store). */
export function useAccountLiveState(userId: number): AccountLiveState {
  const sessions = useContext(SessionsContext);
  return accountLiveState(userId, useLiveSources(sessions));
}

/** As fontes do estado ao vivo da lista (para contar um grupo inteiro de uma vez). */
export function useListLiveSources(): LiveSources {
  return useLiveSources(useContext(SessionsContext));
}

/** O último jogo da conta no histórico, ou `null`. */
export function useLastPlace(userId: number): LastPlace | null {
  return useContext(LastPlacesContext).get(userId) ?? null;
}

/** Quantas contas precisam de atenção (caiu, reconectando, não responde, fechou). */
export function useAttentionCount(): number {
  return attentionIds(useLiveSources(EMPTY)).size;
}
