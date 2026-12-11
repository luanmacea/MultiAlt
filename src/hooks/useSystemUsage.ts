// CPU e RAM do PC (`get_system_usage`, commands/process_usage.rs; só lê) para a
// faixa do topo (06/12/2026, frente A). Pausa com a janela escondida.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SystemUsage } from "../types";

export function useSystemUsage(enabled: boolean, intervalMs = 3000): SystemUsage | null {
  const [usage, setUsage] = useState<SystemUsage | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      invoke<SystemUsage | null>("get_system_usage")
        .then((u) => {
          if (alive) setUsage(u ?? null);
        })
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, intervalMs);
    const onVisible = () => {
      if (document.visibilityState !== "hidden") read();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, intervalMs]);
  return usage;
}
