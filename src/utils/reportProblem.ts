/**
 * "Report a problem" (pedido do dono, 15/11/2026): o texto que a pessoa manda
 * ao dono quando uma conta caiu e não voltou. **Um arquivo só** (dono,
 * 02/12/2026: copiar um texto E anexar um arquivo confundia), montado por
 * `reportProblemFileText` a partir de `get_problem_report`
 * (src-tauri/src/commands/problem_report.rs):
 *
 * - em cima, o **resumo** (`reportProblemSummaryText`): uma linha por queda,
 *   curto (até `DISCORD_MESSAGE_BUDGET` caracteres), para quem abre o arquivo;
 * - embaixo, o **completo** (`reportProblemFullText`), com o trecho do log de
 *   cada queda.
 *
 * O diálogo mostra esse mesmo texto como prévia e o grava no `.txt`.
 * O texto é em inglês (quem lê é o dono). Contas são "Account N" — o backend
 * já troca nomes e ids; aqui o texto ainda passa por `anonymize` com as contas
 * salvas, para nada escapar. Ver docs/features/history.md, "Report a problem".
 */
import { anonymize, type AnonymizeContext } from "./anonymize";

export interface ProblemReportDrop {
  at: number;
  account: string;
  placeId: number | null;
  code: number | null;
  message: string | null;
  dropKind: string | null;
  reason: string | null;
  category: string;
  uncertain: boolean;
  detected: string | null;
  inGameMs: number;
  othersNearby: number;
  freeMemoryMb: number | null;
  lowMemory: boolean;
  dialogText: string | null;
  lastLogError: string | null;
  decision: string;
  decisionText: string;
  reconnectSetting: "on" | "off" | "default" | string;
  logExcerpt: string[] | null;
}

export interface ProblemReportSettings {
  autoReconnectDefault: boolean;
  reconnectSameServer: boolean;
  accountsReconnectOn: number;
  accountsReconnectOff: number;
  multiRoblox: boolean;
  autoCloseForMultiRoblox: boolean;
  autoRejoinRunning: boolean;
  autoRejoinAccounts: number;
  autoRejoinIntervalMinutes: number;
  keepPcAwake: boolean;
}

export interface ProblemReportData {
  version: string;
  edition: string;
  proBuild: boolean;
  proActive: boolean;
  os: string;
  settings: ProblemReportSettings;
  accountsSaved: number;
  clientsOpen: number;
  generatedAt: number;
  windowHours: number;
  dropsTotal: number;
  drops: ProblemReportDrop[];
  reconnectingNow: { account: string; text: string }[];
}

export interface ReportProblemOptions {
  /** Nome público do jogo, quando já se sabe. */
  gameName?: (placeId: number) => string | null;
  /** Fuso para as horas (o da pessoa; os testes fixam "UTC"). */
  timeZone?: string;
  /** Contas salvas: o último filtro (`anonymize`). */
  anonymizeContext?: AnonymizeContext;
}

/** O resumo do topo cabe numa mensagem do Discord (2000 caracteres, com folga). */
export const DISCORD_MESSAGE_BUDGET = 1900;

/** Como o monitor leu a queda, em palavras (o `reason` do log ou o tipo). */
const READ_AS: Record<string, string> = {
  connectionLost: "lost connection",
  joinedElsewhere: "same account opened elsewhere",
  idle: "kicked for being idle",
  noAccess: "Roblox does not let the account in",
  other: "disconnected (other reason)",
  disconnected: "disconnected",
  kicked: "kicked by the game",
  serverShutdown: "the server shut down",
  crashed: "the Roblox client crashed or closed by itself",
};

const DETECTED: Record<string, string> = {
  log: "Roblox log line",
  crashDialog: "Roblox crash window",
  errorDialog: "Roblox error window",
  processEnded: "the Roblox process ended",
  closedByApp: "MultiAlt closed a stuck client",
  connectionClosed: "the connection to the server closed and never came back (no reason line in the log)",
  presence: "Roblox presence said the account was not in a game (the log showed no drop)",
};

/** "+HH:MM" do fuso naquele instante. */
function utcOffset(at: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(new Date(at));
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    return name === "GMT" ? "UTC+00:00" : name.replace("GMT", "UTC");
  } catch {
    return "UTC";
  }
}

function dateParts(at: number, timeZone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

/** "2026-11-15 14:02:11". */
export function formatReportTime(at: number, timeZone: string): string {
  const p = dateParts(at, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function shortTime(at: number, timeZone: string): string {
  const p = dateParts(at, timeZone);
  return `${p.hour}:${p.minute}`;
}

function duration(ms: number): string {
  const secs = Math.round(Math.max(0, ms) / 1000);
  if (secs < 60) return `${secs} s`;
  if (secs < 3600) return `${Math.floor(secs / 60)} min`;
  return `${Math.floor(secs / 3600)} h ${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")} min`;
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}

function gameText(drop: ProblemReportDrop, gameName?: (placeId: number) => string | null): string {
  if (drop.placeId === null) return "game unknown";
  const name = gameName?.(drop.placeId);
  return name ? `${oneLine(name)} (place ${drop.placeId})` : `place ${drop.placeId}`;
}

function robloxText(drop: ProblemReportDrop): string {
  const code = drop.code !== null ? `code ${drop.code}` : "no code";
  return drop.message ? `${code} "${oneLine(drop.message)}"` : code;
}

function readAsText(drop: ProblemReportDrop): string {
  const reason = drop.reason ? READ_AS[drop.reason] ?? drop.reason : null;
  const kind = drop.dropKind ? READ_AS[drop.dropKind] ?? drop.dropKind : null;
  const main = reason ?? kind ?? "unknown";
  const group = `${drop.category}${drop.uncertain ? "?" : ""}`;
  const how = drop.detected ? `, noticed by: ${DETECTED[drop.detected] ?? drop.detected}` : "";
  return `${main} [${group}${drop.reason ? `/${drop.reason}` : ""}]${how}`;
}

function edition(data: ProblemReportData): string {
  const build = data.proBuild ? "PRO build" : "free build";
  const license = data.proBuild ? (data.proActive ? "license active" : "license NOT active") : "no PRO";
  return `${build} (${data.edition}), ${license}`;
}

function reconnectSummary(data: ProblemReportData): string {
  const s = data.settings;
  const overrides: string[] = [];
  if (s.accountsReconnectOn > 0) overrides.push(`${s.accountsReconnectOn} account(s) set ON`);
  if (s.accountsReconnectOff > 0) overrides.push(`${s.accountsReconnectOff} account(s) set OFF`);
  const choice = `default ${s.autoReconnectDefault ? "ON" : "OFF"}${overrides.length ? `, ${overrides.join(", ")}` : ""}`;
  if (!data.proBuild) return `not available (PRO feature; saved choice: ${choice})`;
  if (!data.proActive) return `inactive, no PRO license (saved choice: ${choice})`;
  return `${choice}; same server: ${s.reconnectSameServer ? "yes" : "no"}`;
}

function autoRejoinSummary(s: ProblemReportSettings): string {
  return s.autoRejoinRunning
    ? `running for ${s.autoRejoinAccounts} account(s) every ${s.autoRejoinIntervalMinutes} min`
    : "not running";
}

function header(data: ProblemReportData, timeZone: string): string[] {
  return [
    `MultiAlt ${data.version}, ${edition(data)}`,
    `System: ${oneLine(data.os)}`,
    `Report time: ${formatReportTime(data.generatedAt, timeZone)} ${timeZone} (${utcOffset(data.generatedAt, timeZone)})`,
    `Accounts: ${data.accountsSaved} saved, ${data.clientsOpen} Roblox client(s) open now`,
  ];
}

function settingsLines(data: ProblemReportData): string[] {
  const s = data.settings;
  return [
    `- Auto-reconnect: ${reconnectSummary(data)}`,
    `- Auto Rejoin (timed): ${autoRejoinSummary(s)}`,
    `- Multi Roblox: ${s.multiRoblox ? "on" : "off"}; close all Roblox when it cannot start: ${s.autoCloseForMultiRoblox ? "on" : "off"}`,
    `- Keep PC awake: ${s.keepPcAwake ? "on" : "off"}`,
  ];
}

function scrub(text: string, options: ReportProblemOptions): string {
  return options.anonymizeContext ? anonymize(text, options.anonymizeContext) : text;
}

/** O relatório completo (o arquivo): cabeçalho, opções, cada queda com o log. */
export function reportProblemFullText(data: ProblemReportData, options: ReportProblemOptions = {}): string {
  const tz = options.timeZone ?? "UTC";
  const lines: string[] = ["MultiAlt problem report", "=======================", ...header(data, tz), ""];
  lines.push("Settings", ...settingsLines(data), "");
  const shown = data.drops.length;
  lines.push(
    data.dropsTotal === 0
      ? `Drops in the last ${data.windowHours} h: none recorded.`
      : `Drops in the last ${data.windowHours} h: ${data.dropsTotal}${shown < data.dropsTotal ? ` (showing the newest ${shown})` : ""}, newest first.`
  );
  data.drops.forEach((drop, i) => {
    lines.push("");
    lines.push(`#${i + 1}  ${formatReportTime(drop.at, tz)}  ${drop.account}  in ${gameText(drop, options.gameName)}`);
    lines.push(`    Roblox said: ${robloxText(drop)}`);
    lines.push(`    MultiAlt read it as: ${readAsText(drop)}`);
    lines.push(`    Auto-reconnect: ${oneLine(drop.decisionText)}`);
    lines.push(`    This account's auto-reconnect now: ${drop.reconnectSetting}`);
    const facts: string[] = [`in game ${duration(drop.inGameMs)} before dropping`];
    if (drop.othersNearby > 0) facts.push(`${drop.othersNearby} other account(s) dropped within a minute`);
    if (drop.freeMemoryMb !== null) facts.push(`${drop.freeMemoryMb} MB RAM free${drop.lowMemory ? " (low)" : ""}`);
    lines.push(`    Facts: ${facts.join("; ")}`);
    if (drop.dialogText) lines.push(`    Error window: ${oneLine(drop.dialogText)}`);
    if (drop.lastLogError) lines.push(`    Last log error: ${oneLine(drop.lastLogError)}`);
    if (drop.logExcerpt && drop.logExcerpt.length > 0) {
      lines.push("    Roblox log around the drop (redacted):");
      for (const line of drop.logExcerpt) lines.push(`      | ${oneLine(line)}`);
    } else {
      lines.push("    Roblox log around the drop: not recorded");
    }
  });
  if (data.reconnectingNow.length > 0) {
    lines.push("", "Reconnecting now");
    for (const r of data.reconnectingNow) lines.push(`- ${r.account}: ${oneLine(r.text)}`);
  }
  lines.push("", "Accounts are numbered in this report only; account names, user IDs, cookies and passwords are never included.");
  return scrub(lines.join("\n"), options);
}

/** O resumo do topo do arquivo: curto, uma linha por queda; o completo vem abaixo. */
export function reportProblemSummaryText(data: ProblemReportData, options: ReportProblemOptions = {}): string {
  const tz = options.timeZone ?? "UTC";
  const s = data.settings;
  const head = [
    `MultiAlt problem report - ${data.version}, ${edition(data)}, ${oneLine(data.os)}, ${formatReportTime(data.generatedAt, tz)} (${utcOffset(data.generatedAt, tz)})`,
    `Auto-reconnect: ${reconnectSummary(data)} | Auto Rejoin: ${autoRejoinSummary(s)} | Multi Roblox: ${s.multiRoblox ? "on" : "off"}`,
    data.dropsTotal === 0
      ? `No drops recorded in the last ${data.windowHours} h.`
      : `Drops in the last ${data.windowHours} h: ${data.dropsTotal} (newest first)`,
  ];
  const footer = "Full report with the Roblox log lines below.";
  const lines = [...head];
  let used = head.join("\n").length + footer.length + 2;
  let listed = 0;
  for (const drop of data.drops) {
    const line = `${listed + 1}) ${shortTime(drop.at, tz)} ${drop.account}, ${gameText(drop, options.gameName)}, ${robloxText(drop)} -> ${oneLine(drop.decisionText)}`;
    // Sobra lugar para o "(+N more below)" se ainda houver quedas depois desta.
    const reserve = data.dropsTotal - listed - 1 > 0 ? 40 : 0;
    if (used + line.length + 1 + reserve > DISCORD_MESSAGE_BUDGET) break;
    lines.push(line);
    used += line.length + 1;
    listed += 1;
  }
  const hidden = data.dropsTotal - listed;
  if (hidden > 0) {
    const more = `(+${hidden} more below)`;
    lines.push(more);
    used += more.length + 1;
  }
  if (data.reconnectingNow.length > 0) {
    const live = `Reconnecting now: ${data.reconnectingNow.map((r) => `${r.account} ${oneLine(r.text)}`).join("; ")}`;
    if (used + live.length + 1 <= DISCORD_MESSAGE_BUDGET) lines.push(live);
  }
  lines.push(footer);
  return scrub(lines.join("\n"), options);
}

/** Separa o resumo do relatório completo dentro do arquivo. */
const FILE_SEPARATOR = "\n\n" + "-".repeat(60) + "\n\n";

/**
 * O arquivo que a pessoa manda (e a prévia na tela, que é ele mesmo): o resumo
 * em cima e o relatório completo embaixo. Cada parte já passou pela limpeza
 * (`anonymize`); o separador não tem nada a limpar.
 */
export function reportProblemFileText(data: ProblemReportData, options: ReportProblemOptions = {}): string {
  return reportProblemSummaryText(data, options) + FILE_SEPARATOR + reportProblemFullText(data, options);
}
