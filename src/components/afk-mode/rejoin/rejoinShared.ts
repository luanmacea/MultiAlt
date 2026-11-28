import type { BottingAccountStatus } from "../../../store";

/**
 * Peças puras da aba Auto Rejoin, divididas entre a lista ao vivo e o hook:
 * quem pode receber cada ação, os relógios e a cor de cada fase.
 */

/** As ações de uma linha da lista ao vivo, com o nome que o backend recebe. */
export type BottingRowAction = "disconnect" | "close" | "closeDisconnect" | "restartClient" | "restartLoop";

type RowFlags = Pick<BottingAccountStatus, "disconnected" | "isPlayer">;

/**
 * A ação vale para esta linha? Desconectar é só para alt que está no ciclo (a
 * main nunca sai dele); reabrir mantendo o horário precisa da conta no ciclo.
 * Fechar e recomeçar o ciclo valem sempre.
 */
export function canRunBottingActionOnRow(row: Partial<RowFlags> | null, action: BottingRowAction): boolean {
  if (!row) return false;
  const connectedAlt = !row.disconnected && !row.isPlayer;
  switch (action) {
    case "disconnect":
    case "closeDisconnect":
      return connectedAlt;
    case "restartClient":
      return !row.disconnected;
    case "close":
    case "restartLoop":
      return true;
  }
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Quanto falta até `targetMs`: "--" sem horário, "due" vencido, senão m:ss ou h:mm:ss. */
export function formatCountdown(targetMs: number | null, nowMs: number): string {
  if (targetMs === null) return "--";
  const left = targetMs - nowMs;
  if (left <= 0) return "due";
  const total = Math.ceil(left / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(seconds)}` : `${minutes}:${pad2(seconds)}`;
}

/** A hora do relógio em que vence, 24 h com segundos; "--" sem horário. */
export function formatDueTime(targetMs: number | null): string {
  if (targetMs === null) return "--";
  return new Date(targetMs).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/** Cor da fase, pela primeira palavra que bate (a ordem importa). */
const PHASE_TONES: [readonly string[], string][] = [
  [["disconnected"], "text-zinc-300"],
  [["player"], "text-sky-300"],
  [["retry", "backoff"], "text-amber-300"],
  [["error"], "text-red-300"],
  [["launch", "restart"], "text-violet-300"],
  [["wait"], "text-cyan-300"],
];

export function phaseTone(phase: string): string {
  const name = phase.toLowerCase();
  const hit = PHASE_TONES.find(([words]) => words.some((word) => name.includes(word)));
  return hit ? hit[1] : "text-emerald-300";
}
