import type { Account } from "../types";
import type { LaunchLogEntry } from "../store";
import { anonymize, type AnonymizeContext } from "./anonymize";
import { diagnosticsSummaryLines, type DiagnosticCheck } from "./diagnostics";

/** O que o backend diz do app e do PC (`get_report_environment`). */
export interface ReportEnvironment {
  version: string;
  edition: string;
  os: string;
}

/** Quantas linhas do Console vão no resumo, no máximo. */
export const REPORT_LOG_LINES = 40;

/**
 * Nomes e IDs das contas salvas, para a anonimização. Os **segredos** (cookie
 * e senha) não estão aqui: a tela não os tem. Quem os tira do texto, pelo valor
 * exato, é o backend (`redact_saved_secrets`, ver `FeedbackDialog`).
 */
export function anonymizeContextFor(accounts: Account[]): AnonymizeContext {
  const names: string[] = [];
  const userIds: number[] = [];
  for (const account of accounts) {
    if (account.Username) names.push(account.Username);
    if (account.Alias) names.push(account.Alias);
    if (account.UserID) userIds.push(account.UserID);
  }
  return { accountNames: names, userIds };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function formatLogLine(entry: LaunchLogEntry, accountIndex: Map<number, number>): string {
  const d = new Date(entry.ts);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const who =
    entry.userId === null ? "" : ` account ${accountIndex.get(entry.userId) ?? "?"}:`;
  const step = entry.step ? ` [${entry.step}]` : "";
  return `${time} [${entry.level}]${step}${who} ${entry.message}`;
}

export interface ProblemReportInput {
  env: ReportEnvironment | null;
  logs: LaunchLogEntry[];
  diagnostics: DiagnosticCheck[] | null;
  accounts: Account[];
  maxLines?: number;
}

/**
 * Tira de um texto os cookies e as senhas guardados, pelo valor exato. Quem tem
 * os valores é o backend (`redact_saved_secrets`): a tela manda o texto e
 * recebe-o limpo.
 */
export type SecretScrubber = (text: string) => Promise<string>;

/** O que fica no lugar das linhas do Console quando elas não puderam ser conferidas. */
export const LOGS_WITHHELD = "(left out: they could not be checked against the saved credentials)";

/**
 * O resumo que vai no relato. Contas viram "account 1", "account 2"... pela
 * ordem da lista (o número só serve para ligar linhas da mesma conta), e o
 * texto inteiro passa por duas limpezas, nesta ordem:
 *
 * 1. os cookies e as senhas guardados, pelo valor exato (`scrubSecrets`, no
 *    backend: a tela não os tem);
 * 2. o `anonymize` — cookies e tokens pelo formato, nomes, ids, caminhos — que
 *    pega inclusive as mensagens de erro com o que veio do Roblox.
 *
 * Se a primeira falhar, as linhas do Console (o único texto livre) **não vão**:
 * melhor um resumo sem elas que um com uma senha dentro.
 */
export async function buildProblemReport(input: ProblemReportInput, scrubSecrets: SecretScrubber): Promise<string> {
  let scrubbed: string | null = null;
  try {
    const answer: unknown = await scrubSecrets(problemReportDraft(input));
    if (typeof answer === "string") scrubbed = answer;
  } catch {
    scrubbed = null;
  }
  const text = scrubbed ?? problemReportDraft(input, { withholdLogs: true });
  return anonymize(text, anonymizeContextFor(input.accounts));
}

/** O resumo **antes** das limpezas. Não mostrar nem copiar: só `buildProblemReport` o usa. */
export function problemReportDraft(input: ProblemReportInput, options: { withholdLogs?: boolean } = {}): string {
  const { env, logs, diagnostics, accounts } = input;
  const maxLines = input.maxLines ?? REPORT_LOG_LINES;
  const accountIndex = new Map<number, number>();
  accounts.forEach((a, i) => accountIndex.set(a.UserID, i + 1));

  const lines: string[] = ["### Diagnostic summary (anonymised by MultiAlt)", ""];
  if (env) {
    lines.push(`- App: MultiAlt ${env.version} (${env.edition} edition)`);
    lines.push(`- OS: ${env.os}`);
  }
  lines.push(`- Accounts saved: ${accounts.length}`);
  lines.push("");

  lines.push("Launch check:");
  if (diagnostics && diagnostics.length > 0) {
    lines.push(...diagnosticsSummaryLines(diagnostics));
  } else {
    lines.push("- (not run)");
  }
  lines.push("");

  const recent = logs.slice(-maxLines);
  lines.push(`Last ${recent.length} console line(s):`);
  lines.push("```text");
  if (recent.length === 0) {
    lines.push("(empty)");
  } else if (options.withholdLogs) {
    lines.push(LOGS_WITHHELD);
  } else {
    for (const entry of recent) lines.push(formatLogLine(entry, accountIndex));
  }
  lines.push("```");

  return lines.join("\n");
}
