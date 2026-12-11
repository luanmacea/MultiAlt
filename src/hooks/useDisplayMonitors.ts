import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { DisplayMonitor } from "../utils/windowSizePresets";

/**
 * Os monitores do PC (área de trabalho de cada um), pelo `list_display_monitors`
 * — o mesmo comando da grade de janelas. Lista vazia enquanto a resposta não
 * chega ou quando ela falha (macOS, harness): quem usa cai nos tamanhos fixos.
 */
export function useDisplayMonitors(): DisplayMonitor[] {
  const [monitors, setMonitors] = useState<DisplayMonitor[]>([]);

  useEffect(() => {
    let cancelled = false;
    invoke<DisplayMonitor[]>("list_display_monitors")
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        setMonitors(
          list.map((m) => ({
            index: m.index,
            width: m.width,
            height: m.height,
            primary: !!m.primary,
          }))
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return monitors;
}
