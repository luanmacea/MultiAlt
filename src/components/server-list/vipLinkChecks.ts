import { useSyncExternalStore } from "react";
import type { FavoriteGame } from "./types";
import { isPlausibleVipLink } from "./vipLinkFormat";

/**
 * O estado da conferência dos links VIP salvos (PRO, `vip_link_check`;
 * docs/features/server-list.md, "Conferir os links VIP").
 *
 * Fica aqui, fora do código PRO, só o **estado** e as perguntas sobre ele: quem
 * confere de verdade é o `VipLinkChecker` (VipLinkCheckPro.tsx, carregado só na
 * build PRO). Na build grátis este estado nunca recebe resultado nenhum — o
 * selo do card e o aviso do Join simplesmente não aparecem.
 */

/** O que o backend respondeu sobre um link (`api::roblox::VipLinkCheck`). */
export type VipLinkStatus = "valid" | "broken" | "inactive" | "unknown" | "unsupported";

export interface VipLinkCheck {
  link: string;
  status: VipLinkStatus;
  reason: string | null;
  robloxStatus: string | null;
  placeId: number | null;
  privateServerId: number | null;
  /** Unix, ms. */
  checkedAt: number;
}

export interface VipLinkChecksState {
  /** Por link (aparado). */
  results: Record<string, VipLinkCheck>;
  checking: boolean;
  /** "Check now". `null` quando não há quem confira (build grátis, aba fechada). */
  checkNow: (() => void) | null;
  /** Há conta selecionada para conferir? */
  hasAccount: boolean;
}

const EMPTY: VipLinkChecksState = { results: {}, checking: false, checkNow: null, hasAccount: false };

let state: VipLinkChecksState = EMPTY;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function getVipLinkChecks(): VipLinkChecksState {
  return state;
}

export function setVipLinkChecks(patch: Partial<VipLinkChecksState>) {
  state = { ...state, ...patch };
  emit();
}

/** Junta resultados novos aos que já estavam (a chave é o link aparado). */
export function mergeVipLinkResults(checks: VipLinkCheck[]) {
  if (checks.length === 0) return;
  const results = { ...state.results };
  for (const check of checks) results[check.link.trim()] = check;
  setVipLinkChecks({ results });
}

export function resetVipLinkChecks() {
  state = EMPTY;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVipLinkChecks(): VipLinkChecksState {
  return useSyncExternalStore(subscribe, getVipLinkChecks, getVipLinkChecks);
}

export function vipCheckFor(results: Record<string, VipLinkCheck>, link: string): VipLinkCheck | undefined {
  return results[link.trim()];
}

/**
 * O link está quebrado de verdade? Só o que o Roblox **disse** (link trocado,
 * expirado, servidor desativado). "Não deu para conferir" nunca conta.
 */
export function isBrokenVipCheck(check: VipLinkCheck | undefined): boolean {
  return check?.status === "broken" || check?.status === "inactive";
}

/** Quantos VIPs salvos deste favorito estão quebrados. */
export function brokenVipCount(game: FavoriteGame, results: Record<string, VipLinkCheck>): number {
  return (game.vipServers ?? []).filter((vip) => isBrokenVipCheck(vipCheckFor(results, vip.link))).length;
}

/** Todos os links VIP salvos, sem repetir, na ordem dos favoritos. */
export function savedVipLinks(favorites: FavoriteGame[]): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const game of favorites) {
    for (const vip of game.vipServers ?? []) {
      const link = vip.link.trim();
      // Texto que não é link VIP nem vai ao Roblox: a linha dele já mostra o aviso de formato.
      if (link && !seen.has(link) && isPlausibleVipLink(link)) {
        seen.add(link);
        links.push(link);
      }
    }
  }
  return links;
}
