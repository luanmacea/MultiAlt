import type { LaunchLogEntry, LaunchLogLevel } from "../../store";

/**
 * Visor do Console (lote RAM+, onda 6): as linhas guardadas no backend
 * (`get_launch_log`, anel de 2000 em memória — a tela guarda só 500), a busca
 * e a cópia anonimizada. Tudo aqui é puro; o componente só desenha.
 * Ver docs/features/console.md.
 */

/** Uma linha como `get_launch_log` devolve (log_msg.rs, `LaunchLogLine`). */
export interface RingLine {
  seq: number;
  tsMs: number;
  userId: number | null;
  level: string;
  step: string;
  key?: string | null;
  params?: Record<string, unknown> | null;
  message: string;
}

/** Linha do visor: a mesma do Console, com o `seq` do backend no `id`. */
export type ViewLine = LaunchLogEntry;

const LEVELS: LaunchLogLevel[] = ["info", "success", "warn", "error", "debug"];

/** Converte a linha do anel no formato que o Console já desenha. */
export function fromRing(line: RingLine): ViewLine {
  const level = (LEVELS as string[]).includes(line.level) ? (line.level as LaunchLogLevel) : "info";
  return {
    id: line.seq,
    userId: line.userId ?? null,
    level,
    step: line.step ?? "",
    message: line.message ?? "",
    ...(line.key ? { key: line.key, params: line.params ?? {} } : {}),
    ts: line.tsMs,
  };
}

/** Junta as linhas novas às que já existem, sem repetir `seq`, em ordem. */
export function mergeRing(current: ViewLine[], incoming: RingLine[], cap: number): ViewLine[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current.map((l) => l.id));
  const next = current.concat(incoming.filter((l) => !seen.has(l.seq)).map(fromRing));
  next.sort((a, b) => a.id - b.id);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** O que a busca olha numa linha: a origem, o nome da conta e a frase na tela. */
export interface LineText {
  step: string;
  name: string;
  text: string;
}

/**
 * Filtra pela busca: todas as palavras precisam aparecer (em qualquer ordem),
 * sem diferenciar maiúscula de minúscula nem acento.
 */
export function filterLines<T>(lines: T[], query: string, textOf: (line: T) => LineText): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return lines;
  return lines.filter((line) => {
    const { step, name, text } = textOf(line);
    const hay = fold(`${step} ${name} ${text}`);
    return words.every((w) => hay.includes(w));
  });
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Uma conta como o anonimizador a conhece. */
export interface KnownAccount {
  userId: number;
  /** Nome de usuário, apelido, nome de exibição: tudo que pode aparecer na frase. */
  names: string[];
}

const COOKIE = /_\|WARNING:-DO-NOT-SHARE-THIS[^\s"']*/g;
// Webhook do Discord (o id e o token vão juntos): a URL inteira some.
const WEBHOOK = /https?:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'<>]+/gi;
// Key de licença no formato do servidor (`MA-XXXX-XXXX-XXXX-XXXX`, license/client.rs).
const LICENSE_KEY = /\bMA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
// Cabeçalho com segredo seguido do valor (CSRF, ticket de autenticação do Roblox).
const SECRET_HEADER = /\b(x-csrf-token|RBX-Authentication-Ticket|authentication-ticket)(\s*[:=]\s*)[^\s"',;]+/gi;
// Blob de token sem rótulo: hex de 32+ ou base64 de 40+. Precisa ter letra E dígito, então
// número comprido (place, user id) e palavra comprida ("MemoryTrimEveryMinutes") ficam.
const BLOB = /(?<![\w+/=-])(?=[A-Za-z0-9+/]*[A-Za-z])(?=[A-Za-z0-9+/]*\d)(?:[0-9a-f]{32,}|[A-Za-z0-9+/]{40,}={0,2})(?![\w+/=-])/gi;
const EMAIL = /[A-Za-z0-9._%+*-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A pasta do usuário pode ter espaço ("John Smith"): vai até a próxima barra, não até o espaço.
const USER_FOLDER = /([A-Za-z]:[\\/]+Users[\\/]+)[^\\/"'\r\n]+/gi;
const GUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
// IPv6: a forma completa (8 grupos) ou a abreviada com "::". Precisa ter dígito, para a hora
// ("19:37:42", sem "::") e caminho de código ("api::secure_dns", sem dígito) não virarem IP.
const IPV6 =
  /(?<![\w:])(?=[0-9a-f:]*\d)(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?)(?![\w:])/gi;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Copia o log sem dado pessoal, para colar no Discord de suporte: cada conta
 * vira "Account 1", "Account 2"... (na ordem em que aparece), o user ID some,
 * e-mail, pasta do usuário do Windows, cookie, webhook do Discord, key de
 * licença, tokens (Bearer, CSRF, ticket, blob hex/base64), ID de servidor (GUID)
 * e IP viram marcadores. O que sobra é o que ajuda a entender o problema: hora, origem e a
 * frase.
 */
export function anonymizeLog(
  lines: { ts: number; step: string; userId: number | null; text: string }[],
  accounts: KnownAccount[],
  formatTime: (ts: number) => string
): string {
  const aliasOf = new Map<number, string>();
  const labelFor = (userId: number): string => {
    let label = aliasOf.get(userId);
    if (!label) {
      label = `Account ${aliasOf.size + 1}`;
      aliasOf.set(userId, label);
    }
    return label;
  };

  // Nomes mais longos primeiro: "alpha2" não pode virar "Account 1" + "2".
  const nameRules = accounts
    .flatMap((a) => a.names.map((n) => ({ userId: a.userId, name: n.trim() })))
    .filter((r) => r.name.length >= 3)
    .sort((a, b) => b.name.length - a.name.length);
  const idRules = accounts.map((a) => a.userId).filter((id) => String(id).length >= 3);

  const scrub = (text: string): string => {
    let out = text.replace(COOKIE, "[hidden]").replace(WEBHOOK, "[webhook]");
    out = out.replace(LICENSE_KEY, "[key]").replace(BEARER, "$1 [token]").replace(SECRET_HEADER, "$1$2[token]");
    out = out.replace(EMAIL, "[email]").replace(USER_FOLDER, "$1[user]");
    out = out.replace(GUID, "[server]").replace(BLOB, "[token]").replace(IPV6, "[ip]").replace(IPV4, "[ip]");
    for (const rule of nameRules) {
      out = out.replace(new RegExp(`(?<![\\w])${escapeRegex(rule.name)}(?![\\w])`, "gi"), () => labelFor(rule.userId));
    }
    for (const id of idRules) {
      out = out.replace(new RegExp(`(?<!\\d)${id}(?!\\d)`, "g"), () => labelFor(id));
    }
    return out;
  };

  return lines
    .map((line) => {
      const who = line.userId === null ? "—" : labelFor(line.userId);
      const step = line.step ? `[${line.step}] ` : "";
      return `${formatTime(line.ts)} ${step}${who}: ${scrub(line.text)}`;
    })
    .join("\n");
}

/**
 * Até onde a pessoa limpou o Console (o `seq` da última linha na hora do
 * Clear). Fica no módulo: a página Console desmonta quando sai, e as linhas
 * limpas não podem voltar ao reabrir.
 */
let clearedThrough = 0;

export function clearedSeq(): number {
  return clearedThrough;
}

export function markCleared(seq: number): void {
  clearedThrough = Math.max(clearedThrough, seq);
}

/** Só para os testes. */
export function resetCleared(): void {
  clearedThrough = 0;
}
