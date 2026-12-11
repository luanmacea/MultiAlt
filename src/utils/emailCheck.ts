import type { ActionReportRow } from "./actionReport";

/**
 * "Check emails" em lote (lote RAM+, onda 6; backend em
 * `commands/email_check.rs`): de cada conta, se tem e-mail e se está
 * verificado. O endereço chega mascarado (`a***@x.com`) e é mascarado de novo
 * aqui, por garantia. O resultado mora só na janela de resultados das ações:
 * nunca vai para o Console nem para o relatório de problema.
 * Ver docs/features/accounts.md, "Conferir e-mails".
 */
export type EmailCheckState = "verified" | "unverified" | "none" | "signedOut" | "unknown";

export interface EmailCheckResult {
  userId: number;
  state: EmailCheckState;
  masked: string | null;
  error: string | null;
}

type Translate = (text: string, options?: Record<string, unknown>) => string;

/** O mesmo do backend (`mask_email`): só a primeira letra e o domínio. */
export function maskEmail(raw: string): string {
  const text = raw.trim();
  const at = text.indexOf("@");
  if (at < 0 || text.indexOf("@", at + 1) >= 0) return "***";
  const domain = text.slice(at + 1);
  if (!domain.includes(".")) return "***";
  const first = text.slice(0, 1).replace("*", "");
  return `${first}***@${domain}`;
}

/** Uma linha por conta para a janela de resultados (`ActionResultsDialog`). */
export function emailCheckRows(results: EmailCheckResult[], loginDetail: string, t: Translate): ActionReportRow[] {
  return results.map((r) => {
    const email = r.masked ? maskEmail(r.masked) : "";
    switch (r.state) {
      case "verified":
        return { userId: r.userId, outcome: "ok", detail: t("Verified: {{email}}", { email }) };
      case "unverified":
        return { userId: r.userId, outcome: "skipped", detail: t("Not verified: {{email}}", { email }) };
      case "none":
        return { userId: r.userId, outcome: "skipped", detail: t("No email on this account") };
      case "signedOut":
        return { userId: r.userId, outcome: "login", detail: loginDetail };
      default:
        return { userId: r.userId, outcome: "failed", detail: t("Couldn't check: {{error}}", { error: r.error ?? "" }) };
    }
  });
}

/** O resumo do rodapé. */
export function emailCheckSummary(results: EmailCheckResult[], t: Translate): string {
  const count = (states: EmailCheckState[]) => results.filter((r) => states.includes(r.state)).length;
  return t("Emails: {{verified}} verified, {{unverified}} not verified, {{none}} without email, {{failed}} couldn't be checked", {
    verified: count(["verified"]),
    unverified: count(["unverified"]),
    none: count(["none"]),
    failed: count(["signedOut", "unknown"]),
  });
}
