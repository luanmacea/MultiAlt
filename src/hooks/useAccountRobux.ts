import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Saldo de Robux para a coluna opcional da lista de contas. `get_robux` lê sem
 * renovar a sessão (`read_without_refresh`), uma conta por chamada; por isso:
 *
 * - só pede quando a coluna está ligada (nasce desligada);
 * - no máximo `ROBUX_CONCURRENCY` contas ao mesmo tempo;
 * - o valor fica na memória por `ROBUX_CACHE_MS`: trocar de visão ou rolar a
 *   lista não pede de novo ao Roblox.
 */
export const ROBUX_CONCURRENCY = 3;
export const ROBUX_CACHE_MS = 5 * 60_000;

type Entry = { at: number; value: number | null };
const cache = new Map<number, Entry>();
const inFlight = new Map<number, Promise<number | null>>();
const waiters: Array<() => void> = [];
let active = 0;

export function clearRobuxCache(): void {
  cache.clear();
  inFlight.clear();
}

async function withSlot<T>(run: () => Promise<T>): Promise<T> {
  if (active >= ROBUX_CONCURRENCY) await new Promise<void>((resolve) => waiters.push(resolve));
  active += 1;
  try {
    return await run();
  } finally {
    active -= 1;
    waiters.shift()?.();
  }
}

function fresh(userId: number): Entry | null {
  const hit = cache.get(userId);
  return hit && Date.now() - hit.at < ROBUX_CACHE_MS ? hit : null;
}

export function loadRobux(userId: number): Promise<number | null> {
  const hit = fresh(userId);
  if (hit) return Promise.resolve(hit.value);
  let pending = inFlight.get(userId);
  if (!pending) {
    pending = withSlot(() => invoke<number>("get_robux", { userId }))
      .then((value) => (typeof value === "number" && Number.isFinite(value) ? value : null))
      .catch(() => null)
      .then((value) => {
        cache.set(userId, { at: Date.now(), value });
        inFlight.delete(userId);
        return value;
      });
    inFlight.set(userId, pending);
  }
  return pending;
}

/** `undefined`: ainda lendo (ou desligado); `null`: não deu para ler. */
export function useAccountRobux(userId: number, enabled: boolean): number | null | undefined {
  const [value, setValue] = useState<number | null | undefined>(() => (enabled ? fresh(userId)?.value : undefined));
  useEffect(() => {
    if (!enabled) {
      setValue(undefined);
      return;
    }
    let alive = true;
    const hit = fresh(userId);
    setValue(hit ? hit.value : undefined);
    if (!hit) {
      void loadRobux(userId).then((next) => {
        if (alive) setValue(next);
      });
    }
    return () => {
      alive = false;
    };
  }, [userId, enabled]);
  return value;
}
