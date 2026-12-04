import type { AccountStanding, ModerationStatus, PendingAgreement, TermsState } from "../types";
import { formatDayMonth, isActiveBan, moderationLabel } from "./moderation";
import { standingLabel, standingLevel } from "./accountStanding";
import { canAcceptByApi, termsLabel, termsStateOf } from "./terms";

type Translate = (text: string, options?: Record<string, unknown>) => string;

/**
 * Relatório "Check account" do painel (PRO, `account_status`): espelho do
 * `AccountReport` de src-tauri/src/commands/account_report.rs. Cada
 * conferência traz o valor ou o erro dela — uma que falha não esconde as outras.
 */
export interface ReportCheck<T> {
  value: T | null;
  error: string | null;
}

export type ReportSession = "valid" | "invalid" | "otherAccount";

export interface ContactStatus {
  present: boolean;
  verified: boolean;
}

export interface TwoStepStatus {
  enabled: boolean;
  methods: string[];
}

export interface AccountReport {
  userId: number;
  checkedAt: string;
  session: ReportCheck<ReportSession>;
  moderation: ReportCheck<ModerationStatus>;
  standing: ReportCheck<AccountStanding>;
  terms: ReportCheck<{ pending: PendingAgreement[] }>;
  humanCheckAt: string | null;
  email: ReportCheck<ContactStatus>;
  phone: ReportCheck<ContactStatus>;
  twoStep: ReportCheck<TwoStepStatus>;
  premium: ReportCheck<boolean>;
  created: ReportCheck<string>;
  /** Pedidos de amizade esperando resposta (ideia 66). Ausente em relatório antigo. */
  friendRequests?: ReportCheck<number>;
  /** Mensagens não lidas. */
  unreadMessages?: ReportCheck<number>;
  robux?: ReportCheck<number>;
  /** Variação do saldo desde o relatório anterior desta conta (nesta sessão do app). */
  robuxChange?: number | null;
}

/**
 * Tom de uma linha. `info` são os detalhes da conta (e-mail, duas etapas…):
 * aparecem, mas nunca mudam o veredito — conta de alt sem e-mail é o normal.
 */
export type ReportTone = "ok" | "attention" | "blocked" | "unknown" | "info";

export type ReportAction = "signIn" | "openBrowser" | "appeals" | "acceptTerms";

export type ReportLineId =
  | "session"
  | "moderation"
  | "standing"
  | "terms"
  | "humanCheck"
  | "email"
  | "phone"
  | "twoStep"
  | "premium"
  | "created"
  | "friendRequests"
  | "unreadMessages"
  | "robux";

export interface ReportLine {
  id: ReportLineId;
  tone: ReportTone;
  label: string;
  value: string;
  note?: string;
  action?: ReportAction;
}

export type ReportVerdict = "ok" | "attention" | "blocked" | "incomplete";

/** As linhas de saúde: sem resposta de uma delas, não dá para dizer "tudo certo". */
const ESSENTIAL: readonly ReportLineId[] = ["session", "moderation"];

/**
 * O veredito no topo do cartão:
 * - **bloqueada**: alguma linha bloqueia (sessão morta ou de outra conta, ban
 *   valendo, encerrada, travada "confirm you're human", Account status Banned);
 * - **atenção**: alguma pede ação (advertência, ban vencido, Critical, termos,
 *   verificação humana pendente);
 * - **incompleto**: nada de errado, mas a sessão ou a moderação não responderam;
 * - **ok**: o resto. Os detalhes (`info`) e as linhas sem resposta que não são
 *   essenciais nunca mudam o veredito.
 */
export function reportVerdict(lines: readonly ReportLine[]): ReportVerdict {
  if (lines.some((l) => l.tone === "blocked")) return "blocked";
  if (lines.some((l) => l.tone === "attention")) return "attention";
  if (lines.some((l) => l.tone === "unknown" && ESSENTIAL.includes(l.id))) return "incomplete";
  return "ok";
}

export function verdictLabel(verdict: ReportVerdict, t: Translate): string {
  switch (verdict) {
    case "blocked":
      return t("Blocked");
    case "attention":
      return t("Needs attention");
    case "incomplete":
      return t("Couldn't check everything");
    default:
      return t("All good");
  }
}

function couldNot(error: string | null, t: Translate): string {
  return error?.trim() ? t("Couldn't check: {{error}}", { error: error.trim() }) : t("Couldn't check");
}

function unknownLine(id: ReportLineId, label: string, error: string | null, t: Translate, info = false): ReportLine {
  return { id, tone: info ? "info" : "unknown", label, value: couldNot(error, t) };
}

function sessionLine(check: ReportCheck<ReportSession>, t: Translate): ReportLine {
  const label = t("Session");
  switch (check.value) {
    case "valid":
      return { id: "session", tone: "ok", label, value: t("Signed in") };
    case "invalid":
      return { id: "session", tone: "blocked", label, value: t("Session expired — sign in again"), action: "signIn" };
    case "otherAccount":
      return {
        id: "session",
        tone: "blocked",
        label,
        value: t("The saved session belongs to another account"),
        action: "signIn",
      };
    default:
      return unknownLine("session", label, check.error, t);
  }
}

function moderationLine(status: ModerationStatus | null, error: string | null, t: Translate, now: Date): ReportLine {
  const label = t("Ban status");
  if (!status) return unknownLine("moderation", label, error, t);
  const value = moderationLabel(status, t, now);
  const note = status.note?.trim() ? t("Moderator note: {{note}}", { note: status.note.trim() }) : undefined;
  switch (status.state) {
    case "clean":
      return { id: "moderation", tone: "ok", label, value };
    case "locked":
      return { id: "moderation", tone: "blocked", label, value, note, action: "openBrowser" };
    case "warned":
      return { id: "moderation", tone: "attention", label, value, note };
    default:
      return isActiveBan(status, now)
        ? { id: "moderation", tone: "blocked", label, value, note, action: "appeals" }
        : { id: "moderation", tone: "attention", label, value, note, action: "openBrowser" };
  }
}

function standingLine(check: ReportCheck<AccountStanding>, t: Translate): ReportLine {
  const label = t("Account status");
  const standing = check.value;
  if (!standing) return unknownLine("standing", label, check.error, t);
  const value = standingLabel(standing.status, t);
  const note = standing.description?.trim() || undefined;
  switch (standingLevel(standing.status)) {
    case "allGood":
      return { id: "standing", tone: "ok", label, value };
    case "critical":
      return { id: "standing", tone: "attention", label, value, note, action: "appeals" };
    case "banned":
      return { id: "standing", tone: "blocked", label, value, note, action: "appeals" };
    default:
      // Nome novo do Roblox: aparece como veio, pede um olhar.
      return { id: "standing", tone: "attention", label, value, note, action: "appeals" };
  }
}

function termsLine(state: TermsState, t: Translate): ReportLine {
  const label = t("Terms");
  if (state.kind === "error") return unknownLine("terms", label, state.message, t);
  if (state.kind === "none") return { id: "terms", tone: "ok", label, value: termsLabel(state, t) };
  return {
    id: "terms",
    tone: "attention",
    label,
    value: termsLabel(state, t),
    action: canAcceptByApi(state) ? "acceptTerms" : "openBrowser",
  };
}

function humanCheckLine(at: string | null, t: Translate): ReportLine {
  const label = t("Human check");
  if (!at) return { id: "humanCheck", tone: "ok", label, value: t("None pending") };
  const day = formatDayMonth(at);
  return {
    id: "humanCheck",
    tone: "attention",
    label,
    value: day ? t("Waiting since {{date}}", { date: day }) : t("Waiting to be solved"),
    action: "openBrowser",
  };
}

function contactLine(id: "email" | "phone", label: string, check: ReportCheck<ContactStatus>, t: Translate): ReportLine {
  const contact = check.value;
  if (!contact) return unknownLine(id, label, check.error, t, true);
  const value = !contact.present ? t("None") : contact.verified ? t("Verified") : t("Not verified");
  return { id, tone: "info", label, value };
}

function twoStepLine(check: ReportCheck<TwoStepStatus>, t: Translate): ReportLine {
  const label = t("2-step verification");
  const status = check.value;
  if (!status) return unknownLine("twoStep", label, check.error, t, true);
  if (!status.enabled) return { id: "twoStep", tone: "info", label, value: t("Off") };
  return {
    id: "twoStep",
    tone: "info",
    label,
    value: status.methods.length > 0 ? t("On ({{methods}})", { methods: status.methods.join(", ") }) : t("On"),
  };
}

function premiumLine(check: ReportCheck<boolean>, t: Translate): ReportLine {
  const label = t("Premium");
  if (check.value === null) return unknownLine("premium", label, check.error, t, true);
  return { id: "premium", tone: "info", label, value: check.value ? t("Yes") : t("No") };
}

/** Idade da conta em dias, a partir do `created` do perfil público. */
export function accountAgeDays(created: string, now: Date): number | null {
  const at = new Date(created);
  if (Number.isNaN(at.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - at.getTime()) / 86_400_000));
}

function createdLine(check: ReportCheck<string>, t: Translate, now: Date): ReportLine {
  const label = t("Account age");
  const days = check.value ? accountAgeDays(check.value, now) : null;
  if (days === null) return unknownLine("created", label, check.error, t, true);
  return { id: "created", tone: "info", label, value: t("{{count}} days", { count: days }) };
}

function countLine(id: "friendRequests" | "unreadMessages", label: string, check: ReportCheck<number>, t: Translate): ReportLine {
  if (check.value === null) return unknownLine(id, label, check.error, t, true);
  return { id, tone: "info", label, value: check.value.toLocaleString("en-US") };
}

/** "1,234" e, com relatório anterior, "(+30 since the last check)". Mascarado com "Names hidden". */
function robuxLine(check: ReportCheck<number>, change: number | null | undefined, t: Translate, hidden: boolean): ReportLine {
  const label = t("Robux");
  if (check.value === null) return unknownLine("robux", label, check.error, t, true);
  if (hidden) return { id: "robux", tone: "info", label, value: "****" };
  const balance = check.value.toLocaleString("en-US");
  if (change == null || change === 0) return { id: "robux", tone: "info", label, value: balance };
  const signed = `${change > 0 ? "+" : "−"}${Math.abs(change).toLocaleString("en-US")}`;
  return { id: "robux", tone: "info", label, value: t("{{balance}} ({{change}} since the last check)", { balance, change: signed }) };
}

/**
 * As linhas do cartão, saúde primeiro e os detalhes depois. `live` traz o que a
 * tela soube **depois** do relatório (a moderação de um "Check ban status", os
 * termos aceitos agora): vale mais que o guardado.
 */
export function reportLines(
  report: AccountReport,
  t: Translate,
  now: Date = new Date(),
  live: { moderation?: ModerationStatus; terms?: TermsState; hideBalance?: boolean } = {}
): ReportLine[] {
  const moderation = live.moderation ?? report.moderation.value;
  const terms = live.terms ?? termsStateOf({ status: report.terms.value, error: report.terms.error });
  return [
    sessionLine(report.session, t),
    moderationLine(moderation, report.moderation.error, t, now),
    standingLine(report.standing, t),
    termsLine(terms, t),
    humanCheckLine(report.humanCheckAt, t),
    contactLine("email", t("Email"), report.email, t),
    contactLine("phone", t("Phone"), report.phone, t),
    twoStepLine(report.twoStep, t),
    premiumLine(report.premium, t),
    createdLine(report.created, t, now),
    ...(report.friendRequests ? [countLine("friendRequests", t("Friend requests"), report.friendRequests, t)] : []),
    ...(report.unreadMessages ? [countLine("unreadMessages", t("Unread messages"), report.unreadMessages, t)] : []),
    ...(report.robux ? [robuxLine(report.robux, report.robuxChange, t, !!live.hideBalance)] : []),
  ];
}

/** "Checked just now", "Checked 3 min ago", "Checked 2 h ago", "Checked on 12/11". */
export function checkedAgo(checkedAt: string, t: Translate, now: Date = new Date()): string {
  const at = new Date(checkedAt);
  if (Number.isNaN(at.getTime())) return "";
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return t("Checked just now");
  if (minutes < 60) return t("Checked {{count}} min ago", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("Checked {{count}} h ago", { count: hours });
  return t("Checked on {{date}}", { date: formatDayMonth(checkedAt) });
}
