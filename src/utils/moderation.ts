import type { ModerationStatus } from "../types";

type Translate = (text: string, options?: Record<string, unknown>) => string;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** `dd/mm` no horário local (o formato pedido para "Banned until dd/mm"). */
export function formatDayMonth(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

/** Ban que ainda vale (sem data de fim, vale). Encerrada sempre vale. */
export function isActiveBan(status: ModerationStatus, now: Date = new Date()): boolean {
  if (status.state === "terminated") return true;
  if (status.state !== "banned") return false;
  if (!status.until) return true;
  const end = new Date(status.until);
  return Number.isNaN(end.getTime()) || end.getTime() > now.getTime();
}

/** Acima disto a contagem some: a data basta (e "27000d" vindo de uma data absurda não ajuda). */
const COUNTDOWN_MAX_DAYS = 365;

/**
 * Quanto falta para o ban acabar, a partir da data guardada (`until`), sem
 * perguntar ao Roblox de novo: "2d 5h", "3h 10m", "12m", "less than a minute".
 * Vazio quando acabou, não tem data ou a data é longe demais.
 */
export function banTimeLeft(until: string | null | undefined, t: Translate, now: Date = new Date()): string {
  if (!until) return "";
  const end = new Date(until).getTime();
  if (Number.isNaN(end)) return "";
  const minutes = Math.floor((end - now.getTime()) / 60_000);
  if (end <= now.getTime()) return "";
  if (minutes < 1) return t("less than a minute");
  const days = Math.floor(minutes / 1440);
  if (days > COUNTDOWN_MAX_DAYS) return "";
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return t("{{days}}d {{hours}}h", { days, hours });
  if (hours > 0) return t("{{hours}}h {{minutes}}m", { hours, minutes: mins });
  return t("{{minutes}}m", { minutes: mins });
}

/** Uma linha curta para a conta: "Banned until 12/10", "Warned", "Terminated". */
export function moderationLabel(status: ModerationStatus, t: Translate, now: Date = new Date()): string {
  switch (status.state) {
    case "terminated":
      return t("Terminated");
    case "warned":
      return t("Warned");
    case "locked":
      return t("Locked — confirm you're human on roblox.com");
    case "banned": {
      if (!status.until) return t("Banned");
      const day = formatDayMonth(status.until);
      if (!isActiveBan(status, now)) return t("Ban ended {{date}} — reactivate it on roblox.com", { date: day });
      const left = banTimeLeft(status.until, t, now);
      return left
        ? t("Banned until {{date}} · {{left}} left", { date: day, left })
        : t("Banned until {{date}}", { date: day });
    }
    default:
      return t("No moderation");
  }
}

/**
 * Selo da linha: banida/encerrada = `banned`; travada ("confirm you're human")
 * = `locked`; advertida (ou ban vencido) = `warned`.
 */
export function moderationBadge(
  status: ModerationStatus | undefined,
  now: Date = new Date()
): "banned" | "locked" | "warned" | null {
  if (!status || status.state === "clean") return null;
  if (status.state === "locked") return "locked";
  if (isActiveBan(status, now)) return "banned";
  return "warned";
}
