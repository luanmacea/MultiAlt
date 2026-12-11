/**
 * O `.ROBLOSECURITY` e as linhas de import que o carregam.
 *
 * O padrão vivia copiado em cada tela que aceita cookie (arrastar-e-soltar da
 * lista de contas, campo de adicionar conta, import). Três cópias da mesma
 * expressão é três lugares para esquecer quando o Roblox mudar o texto do
 * aviso.
 */
/** O texto fixo de aviso com que todo `.ROBLOSECURITY` começa. */
const COOKIE_WARNING_TEXT = [
  "_|WARNING:-DO-NOT-SHARE-THIS.--",
  "Sharing-this-will-allow-someone-to-log-in-as-you-",
  "and-to-steal-your-ROBUX-and-items.|",
].join("");

/** Escapa o que é especial numa expressão regular. */
function literalPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * O cookie `.ROBLOSECURITY`: o aviso fixo seguido do token (caracteres de
 * palavra). É uma `RegExp` de propósito: a lista de contas usa a `.source`
 * dela para achar cookies num texto arrastado.
 */
export const COOKIE_PATTERN = new RegExp(`${literalPattern(COOKIE_WARNING_TEXT)}\\w+`);

/**
 * Como o cookie começa. Serve de rede de segurança quando o aviso vem torto —
 * e é o que as telas de "colar cookie ou usuário" usam para saber qual dos dois
 * foi colado, em vez de cada uma repetir um pedaço do aviso.
 */
export const COOKIE_MARKER = "_|WARNING";

export type ImportLineKind =
  /** Tem cookie (com ou sem `username:password` na frente). */
  | "cookie"
  /** Só `username:password` — credencial incompleta para o import por cookie. */
  | "userpass"
  /** Nem uma coisa nem outra: token solto, linha pela metade. */
  | "unknown"
  /** Linha vazia. */
  | "empty";

export interface ParsedImportLine {
  kind: ImportLineKind;
  username: string;
  password: string;
  cookie: string;
}

/** Onde o cookie começa na linha, ou `-1` se não houver nenhum. */
function cookieStart(line: string): number {
  const match = COOKIE_PATTERN.exec(line);
  if (match && match.index !== undefined) return match.index;
  // Cookie com o aviso torto (Roblox mudou o texto, paste truncado) ainda é
  // cookie: melhor mandar para o backend validar que tratar como `user:pass`.
  return line.indexOf(COOKIE_MARKER);
}

/**
 * Lê uma linha da caixa de import: `cookie` ou `username:password:cookie`.
 *
 * **O cookie tem `:` dentro dele** (`_|WARNING:-DO-NOT-SHARE...`), então o
 * corte nunca é por `split(":")`: acha-se primeiro onde o cookie começa, o
 * resto é o prefixo, e dele tira-se **só** o delimitador (`\s*:\s*$`) — um
 * `[\s:;,]+$` comeria a pontuação final de uma senha legítima.
 */
export function parseImportLine(raw: string): ParsedImportLine {
  const line = raw.trim();
  if (!line) return { kind: "empty", username: "", password: "", cookie: "" };

  const start = cookieStart(line);
  if (start >= 0) {
    // Aspas e `;` no fim vêm de um cabeçalho ou de um JSON copiado: não são
    // parte do cookie e fariam o Roblox recusá-lo.
    // Cookie quebrado em duas linhas (editor que quebra texto longo, `\r\n`
    // do Windows): o cookie nunca tem quebra de linha, então ela e o recuo
    // em volta saem e os pedaços se juntam. Espaço comum fica como está.
    const cookie = line
      .slice(start)
      .replace(/[^\S\r\n]*[\r\n]+\s*/g, "")
      .trim()
      .replace(/["';]+$/, "");
    const prefix = line.slice(0, start).replace(/\s*:\s*$/, "");
    // O primeiro `:` separa usuário e senha (a senha pode ter `:`). Um prefixo
    // que é cabeçalho de cookie (`Cookie: .ROBLOSECURITY=`, copiado do
    // DevTools) nunca é credencial: viraria a senha guardada da conta.
    const looksLikeHeader = /roblosecurity/i.test(prefix) || prefix.trimEnd().endsWith("=");
    const colon = looksLikeHeader ? -1 : prefix.indexOf(":");
    const username = colon >= 0 ? prefix.slice(0, colon).trim() : "";
    const password = colon >= 0 ? prefix.slice(colon + 1).trim() : "";
    // Sem os dois lados o prefixo não é credencial nenhuma (`user:cookie`):
    // vale o cookie sozinho, e o nome real vem do `validate_cookie`.
    return username && password
      ? { kind: "cookie", username, password, cookie }
      : { kind: "cookie", username: "", password: "", cookie };
  }

  const sep = line.indexOf(":");
  const username = sep >= 0 ? line.slice(0, sep).trim() : "";
  const password = sep >= 0 ? line.slice(sep + 1).trim() : "";
  if (username && password) return { kind: "userpass", username, password, cookie: "" };

  // Nem cookie reconhecível nem `user:pass`. `cookie` continua com a linha
  // inteira: no import por cookie ela vai para o backend validar, como antes
  // de este parser existir.
  return { kind: "unknown", username: "", password: "", cookie: line };
}

/**
 * Linha de comentário: começa com `#`. O import a pula. É o cabeçalho de cada
 * backup no `.txt` das contas dos backups (`export_backup_accounts_txt`) e os
 * avisos dele. Nome de usuário do Roblox nunca começa com `#` (só letras,
 * números e `_`), e o cookie começa com `_|WARNING`: nenhuma credencial cai aqui.
 */
export function isImportCommentLine(line: string): boolean {
  return line.trimStart().startsWith("#");
}

/** As linhas da caixa de import que contam: sem vazias, sem `\r` e espaços nas pontas, sem comentários. */
export function importLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isImportCommentLine(line));
}
