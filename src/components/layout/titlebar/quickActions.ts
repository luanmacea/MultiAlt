// Ações rápidas da faixa do topo (06/12/2026, frente A): Anti-AFK com o que
// está salvo na página AFK e Organizar janelas com a grade salva. Puro.
import type { AfkStartConfig } from "../../../store";
import { parseAfkMode, readAfkInterval } from "../../afk-mode/clicks/useClicksController";
import { readAfkSettingsPoint } from "../../../afkClickPoint";
import { gridSelection, parseGap } from "../../window-management/arrange";

export type QuickAfk =
  | { kind: "start"; config: AfkStartConfig }
  | { kind: "noAccounts" }
  /** Modo gravação salvo sem PRO, ou modo tecla sem tecla: a página AFK explica o que falta. */
  | { kind: "openAfkPage" };

export function quickAfkConfig(
  afk: Record<string, string> | undefined,
  openIds: number[],
  recordingsAllowed: boolean,
): QuickAfk {
  if (openIds.length === 0) return { kind: "noAccounts" };
  const saved = afk?.Mode;
  if (saved === "recording" && !recordingsAllowed) return { kind: "openAfkPage" };
  const mode = saved === "recording" ? "recording" : parseAfkMode(saved);
  const key = (afk?.Key ?? "").trim();
  // Nunca manda tecla vazia (o padrão novo da tecla é da frente D).
  if (mode === "key" && key === "") return { kind: "openAfkPage" };
  const { minutes, seconds } = readAfkInterval(afk);
  const point = readAfkSettingsPoint(afk);
  return {
    kind: "start",
    config: {
      userIds: [...openIds],
      intervalSeconds: minutes * 60 + seconds,
      key,
      mode,
      clickX: point.x,
      clickY: point.y,
    },
  };
}

/**
 * Quem o Anti-AFK cobre entre as contas em jogo (06/12/2026: o dono via a chave
 * ligada com só 1 de 3 contas coberta e achava que estavam todas). Lê o
 * retrato do Modo AFK que a store já tem (`afkStatus.accounts`), nada novo.
 * `partial`: ligado, com conta em jogo, mas nem todas cobertas (inclui 0/3).
 * Retrato sem a lista de contas (antigo) não diz nada: nunca é parcial.
 */
export interface AfkCoverage {
  active: boolean;
  covered: number;
  total: number;
  /** Contas em jogo sem o Anti-AFK, na ordem recebida. */
  uncovered: number[];
  partial: boolean;
}

export function afkCoverage(
  afk: { active: boolean; accounts?: readonly { userId: number }[] | null } | null | undefined,
  inGame: Iterable<number>,
): AfkCoverage {
  const ids = [...new Set(inGame)];
  const active = afk?.active === true;
  const list = afk?.accounts;
  if (!active || !Array.isArray(list)) {
    return { active, covered: active ? ids.length : 0, total: ids.length, uncovered: [], partial: false };
  }
  const inAfk = new Set(list.map((a) => a.userId));
  const uncovered = ids.filter((id) => !inAfk.has(id));
  const covered = ids.length - uncovered.length;
  return { active, covered, total: ids.length, uncovered, partial: ids.length > 0 && uncovered.length > 0 };
}

export function arrangeArgs(
  monitorIndices: number[],
  general: Record<string, string> | undefined,
): { monitorIndices: number[]; gap: number } {
  return {
    monitorIndices: [...gridSelection(monitorIndices, general?.GridMonitors)],
    gap: parseGap(general?.GridGap),
  };
}
