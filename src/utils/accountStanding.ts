import type { AccountStanding } from "../types";

type Translate = (text: string, options?: Record<string, unknown>) => string;

export type StandingLevel = "allGood" | "critical" | "banned" | "unknown";

/** Quantos dos 4 trechos da barra acendem, como na tela do Roblox. */
const FILLED_SEGMENTS: Record<Exclude<StandingLevel, "unknown">, number> = {
  banned: 0,
  critical: 1,
  allGood: 4,
};

/**
 * A resposta do `check_account_standing` (ou do evento `account-standing`) só
 * vale com a forma que o backend manda: um objeto com `status` em texto. Um
 * soluço (`[]`, `null`, objeto sem `status`) vira `null` — guardá-lo no mapa
 * fazia a linha da conta ler `undefined.toLowerCase()` e a janela inteira caía
 * na tela de erro.
 */
export function asAccountStanding(value: unknown): AccountStanding | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { status, description } = value as { status?: unknown; description?: unknown };
  if (typeof status !== "string") return null;
  return { status, description: typeof description === "string" ? description : null };
}

/**
 * `all_good`, `ALL-GOOD`, "All good": o Roblox é quem escreve, a grafia pode
 * variar. Sem texto (resposta estragada) é situação desconhecida, nunca erro.
 */
export function standingLevel(status: string): StandingLevel {
  if (typeof status !== "string") return "unknown";
  switch (status.toLowerCase().replace(/[^a-z]/g, "")) {
    case "allgood":
      return "allGood";
    case "critical":
      return "critical";
    case "banned":
      return "banned";
    default:
      return "unknown";
  }
}

/** A situação para mostrar. A que o app não conhece aparece como o Roblox escreveu. */
export function standingLabel(status: string, t: Translate): string {
  switch (standingLevel(status)) {
    case "allGood":
      return t("All good");
    case "critical":
      return t("Critical");
    case "banned":
      return t("Banned");
    default: {
      const text = typeof status === "string" ? status.replace(/[_-]+/g, " ").trim() : "";
      if (!text) return t("Unknown");
      return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
    }
  }
}

/** Trechos acesos da barra; `null` quando o app não sabe onde a situação fica nela. */
export function standingFilledSegments(status: string): number | null {
  const level = standingLevel(status);
  return level === "unknown" ? null : FILLED_SEGMENTS[level];
}

/** Merece selo na linha da conta. */
export function standingNeedsAttention(status: string): boolean {
  const level = standingLevel(status);
  return level === "critical" || level === "banned";
}
