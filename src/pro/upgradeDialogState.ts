import { useSyncExternalStore } from "react";
import type { ProFeatureCode } from "./catalog";

/**
 * Pedido para abrir a página **Plans** (a comparação Free × PRO). Até
 * 14/11/2026 era uma janela de upgrade (modal com a lista de toda função PRO);
 * o dono pediu uma tela de planos no estilo da do Nitro do Discord, dentro do
 * app. O nome do arquivo e o `openUpgradeDialog(code)` ficaram para os ~30
 * pontos que já o chamam (selo, tela de bloqueio, erro PRO_REQUIRED de um
 * comando) não mudarem.
 *
 * Fora do store principal de propósito: quem chama não tem o store à mão. Cada
 * pedido ganha um número (`seq`); quem navega (App.tsx, `usePlansNavigation`)
 * e a página (rolar até a linha da função, focar o campo da key) consomem cada
 * número uma vez só.
 */
export interface PlansRequest {
  seq: number;
  /** A função que a pessoa tentou: a linha dela é rolada para a vista e acende. */
  feature: ProFeatureCode | null;
  /** "Activate a key" e afins: o cursor já vai para o campo da key. */
  focusKey: boolean;
}

let request: PlansRequest | null = null;
let nextSeq = 1;
let navigatedSeq = 0;
let shownSeq = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function openPlansPage({ feature = null, focusKey = false }: { feature?: ProFeatureCode | null; focusKey?: boolean } = {}) {
  request = { seq: nextSeq++, feature, focusKey };
  emit();
}

/**
 * Abre a página Plans com a linha de `feature` em destaque (o nome é da época
 * do modal). Sem função, quem chama é um "Activate a key" (Settings › Updates,
 * fim da key, checagem de atualização sem key): o cursor vai para o campo da key.
 */
export function openUpgradeDialog(feature: ProFeatureCode | null = null) {
  openPlansPage({ feature, focusKey: feature === null });
}

/** O último pedido (ou `null`). Muda a cada `openPlansPage`. */
export function usePlansRequest(): PlansRequest | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => request,
  );
}

/** Para quem navega: o pedido ainda não levou à página? Marca como levado. */
export function takePlansNavigation(): PlansRequest | null {
  if (!request || request.seq <= navigatedSeq) return null;
  navigatedSeq = request.seq;
  return request;
}

/** Para a página: o pedido ainda não foi mostrado (rolar, acender, focar)? Marca como mostrado. */
export function takePlansFocus(): PlansRequest | null {
  if (!request || request.seq <= shownSeq) return null;
  shownSeq = request.seq;
  return request;
}

/** Só para teste: esquece os pedidos. */
export function resetPlansRequest() {
  request = null;
  navigatedSeq = nextSeq - 1;
  shownSeq = nextSeq - 1;
  emit();
}
