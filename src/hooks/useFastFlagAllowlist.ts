import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WINDOWS_FASTFLAG_ALLOWLIST } from "../utils/fastFlagPresets";

/**
 * A lista de FastFlags que o Roblox aceita, a mesma que o launch usa
 * (`get_fastflag_allowlist`: lida do Roblox, do cache ou a fixa — ver
 * `src-tauri/src/api/fastflag_allowlist.rs`). Até a resposta chegar, ou se ela
 * vier estranha, vale a fixa (`WINDOWS_FASTFLAG_ALLOWLIST`). Um pedido por
 * sessão da tela: a lista muda no máximo uma vez por dia.
 */
let cached: readonly string[] | null = null;
let pending: Promise<readonly string[] | null> | null = null;

export function resetFastFlagAllowlistCache(): void {
  cached = null;
  pending = null;
}

/** Só aceita `{ flags: string[] }` não vazio; qualquer outra coisa é `null`. */
export function parseAllowlistSnapshot(raw: unknown): readonly string[] | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const flags = (raw as { flags?: unknown }).flags;
  if (!Array.isArray(flags) || flags.length === 0) return null;
  if (!flags.every((flag) => typeof flag === "string" && flag.length > 0)) return null;
  return flags as string[];
}

function load(): Promise<readonly string[] | null> {
  pending ??= invoke<unknown>("get_fastflag_allowlist")
    .then((raw) => {
      cached = parseAllowlistSnapshot(raw);
      return cached;
    })
    .catch(() => null);
  return pending;
}

export function useFastFlagAllowlist(): readonly string[] {
  const [list, setList] = useState<readonly string[]>(cached ?? WINDOWS_FASTFLAG_ALLOWLIST);
  useEffect(() => {
    let alive = true;
    void load().then((loaded) => {
      if (alive && loaded) setList(loaded);
    });
    return () => {
      alive = false;
    };
  }, []);
  return list;
}
