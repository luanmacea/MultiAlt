import { useEffect, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import {
  afkRunStats,
  applyAfkStatus,
  applyTallyEvent,
  EMPTY_AFK_RUNS,
  newTally,
  tallyEventFromBotting,
  tallyEventFromHealth,
  tallyEventFromLaunchLog,
  tallyEventsFromReconnect,
  type AfkRuns,
  type SessionTally,
  type TallyEvent,
} from "../utils/sessionTally";

/**
 * Os contadores "desde que o app abriu" (linha de visão geral da Session e estatísticas do Modo
 * AFK). O estado mora no módulo, não no componente: a página Session fica montada o app inteiro e
 * quem trocar de página não zera nada. Só escuta eventos que o backend já emite; não faz pedido.
 */
interface TallyState {
  tally: SessionTally;
  afkRuns: AfkRuns;
}

let state: TallyState = { tally: newTally(Date.now()), afkRuns: EMPTY_AFK_RUNS };
let started = false;
let unlisteners: Array<() => void> = [];
const subscribers = new Set<() => void>();

function publish(next: TallyState) {
  state = next;
  subscribers.forEach((fn) => fn());
}

function push(event: TallyEvent | null) {
  if (event) publish({ ...state, tally: applyTallyEvent(state.tally, event) });
}

function startListening() {
  if (started) return;
  started = true;
  const add = <T,>(name: string, handle: (payload: T) => void) => {
    listen<T>(name, (e) => handle(e.payload))
      .then((fn) => {
        // Já parado (reset de teste) antes de o listen resolver: solta na hora.
        if (started) unlisteners.push(fn);
        else fn();
      })
      .catch(() => {});
  };
  add<{ level?: string; step?: string }>("launch-log", (p) => push(tallyEventFromLaunchLog(p)));
  add<{ drop?: unknown }>("roblox-client-health", (p) => push(tallyEventFromHealth(p)));
  add<{ ok?: boolean }>("botting-account-cycle", (p) => push(tallyEventFromBotting(p)));
  add<{ reconnected?: unknown }>("auto-reconnect", (p) => tallyEventsFromReconnect(p).forEach(push));
}

/** Só para teste: volta ao zero e solta os ouvintes. */
export function resetSessionTallyForTests() {
  started = false;
  unlisteners.forEach((fn) => fn());
  unlisteners = [];
  state = { tally: newTally(Date.now()), afkRuns: EMPTY_AFK_RUNS };
  subscribers.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

export interface SessionTallyView {
  tally: SessionTally;
  afk: { totalMs: number; longestMs: number };
}

export function useSessionTally(now: number = Date.now()): SessionTallyView {
  const store = useStore();
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    startListening();
  }, []);
  const afkStatus = store.afkStatus;
  useEffect(() => {
    const next = applyAfkStatus(state.afkRuns, afkStatus, Date.now());
    if (next !== state.afkRuns) publish({ ...state, afkRuns: next });
  }, [afkStatus]);
  return { tally: snapshot.tally, afk: afkRunStats(snapshot.afkRuns, now) };
}
