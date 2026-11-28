import { invoke } from "@tauri-apps/api/core";
import { useEffect, useCallback, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { GameSessionsPage } from "../types";

/**
 * O histórico de sessões de jogo da página Session (`get_game_sessions`). Lê ao
 * montar e a cada `session-history-changed` (entrada, saída, queda, X, Clear
 * all) — sem polling. `null` enquanto a primeira leitura não volta.
 */
export function useGameSessions(enabled: boolean): { page: GameSessionsPage | null; reload: () => void } {
  const [page, setPage] = useState<GameSessionsPage | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => {
      invoke<GameSessionsPage>("get_game_sessions")
        .then((next) => {
          if (!alive) return;
          setPage(
            next && Array.isArray(next.sessions)
              ? next
              : { sessions: [], total: 0, full: false, asOf: Date.now() }
          );
        })
        .catch(() => {
          if (alive) setPage({ sessions: [], total: 0, full: false, asOf: Date.now() });
        });
    };
    load();
    const unlisten = listen("session-history-changed", load);
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, [enabled, tick]);

  return { page: enabled ? page : null, reload };
}
