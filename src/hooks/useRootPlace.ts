import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * O place de entrada (raiz) do jogo de um place — `resolve_root_place` no
 * backend (api/roblox/root_place.rs).
 *
 * Existe por causa do Play da lista de contas: o place do histórico pode ser um
 * sub-place para onde o jogo teleporta o jogador (o "Life Sentence (New
 * Player)" do teste de 13/11/2026), e o Roblox não deixa entrar direto nele —
 * o cliente fica parado em "Launching experience". O Play abre o raiz.
 *
 * Só a resposta boa fica guardada; a que falhou é perguntada de novo no
 * próximo clique (o backend tem teto de tempo e cache próprio).
 */

const roots = new Map<number, number>();
const inFlight = new Map<number, Promise<number | null>>();

/** Esquece o que foi descoberto (testes). */
export function clearRootPlaceCache(): void {
  roots.clear();
  inFlight.clear();
}

/** O raiz já descoberto, sem perguntar. */
export function cachedRootPlace(placeId: number | null | undefined): number | null {
  return placeId ? (roots.get(placeId) ?? null) : null;
}

/** O raiz do jogo de `placeId`, ou `null` quando não deu para saber. Nunca rejeita. */
export async function resolveRootPlace(placeId: number): Promise<number | null> {
  if (!Number.isSafeInteger(placeId) || placeId <= 0) return null;
  const hit = roots.get(placeId);
  if (hit) return hit;
  let pending = inFlight.get(placeId);
  if (!pending) {
    pending = invoke<number | null>("resolve_root_place", { placeId })
      .then((root) => {
        const valid = typeof root === "number" && Number.isSafeInteger(root) && root > 0 ? root : null;
        if (valid) {
          roots.set(placeId, valid);
          roots.set(valid, valid);
        }
        return valid;
      })
      .catch(() => null)
      .finally(() => {
        inFlight.delete(placeId);
      });
    inFlight.set(placeId, pending);
  }
  return pending;
}

/**
 * O raiz do place para **mostrar** (o nome do jogo no Play e na coluna Game).
 * `null` enquanto não se sabe ou se não deu: quem mostra fica com o place cru.
 * Perguntar aqui também deixa a resposta pronta para o clique no Play.
 */
export function useRootPlace(placeId: number | null | undefined): number | null {
  // A resposta guarda de que place ela é: trocar de place nunca mostra o raiz do anterior.
  const [found, setFound] = useState<{ placeId: number; root: number | null } | null>(null);
  useEffect(() => {
    if (!placeId || cachedRootPlace(placeId)) return;
    let alive = true;
    void resolveRootPlace(placeId).then((root) => {
      if (alive) setFound({ placeId, root });
    });
    return () => {
      alive = false;
    };
  }, [placeId]);
  if (!placeId) return null;
  return cachedRootPlace(placeId) ?? (found?.placeId === placeId ? found.root : null);
}
