// Extrator de chaves de tradução (`bun run i18n:extract`).
//
// Procura em `src/` as chamadas de tradução do projeto — `t(...)` (de `useTr`
// ou do `useTranslation`), `tr(...)` e `i18n.t(...)` — e acrescenta ao
// catálogo inglês (`src/locales/en/common.json`) as chaves que ainda não
// estão lá, com o valor igual à chave. Nada já existente é alterado, e os
// outros idiomas não são tocados: a tradução é feita à parte.
//
// Da chamada só conta o primeiro argumento, e só os literais que podem ser o
// valor dele (`t("A")`, `t(ok ? "A" : "B")`, `t(name || "A")`). Também viram
// chave as props que os componentes traduzem sozinhos (`label=`, `title=`,
// `{ label: ... }`, texto de `<SectionLabel>`...), menos o que nelas não é
// frase: id, unidade, endereço e JSON de exemplo ("log", "px", "roblox.com").
// Contrato em extract-keys.contract.test.ts (suíte `release`).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcDir = path.join(repoRoot, "src");
const catalogPath = path.join(srcDir, "locales", "en", "common.json");

/** Nomes das funções de tradução (chamadas soltas ou como método: `i18n.t`). */
const TRANSLATE_CALLS = new Set(["t", "tr"]);

// ---------------------------------------------------------------------------
// Arquivos

function listSources(dir: string, fromSrc: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = fromSrc ? `${fromSrc}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Catálogos e config do i18next em qualquer nível; o harness do dev:ui.
      const skip = entry.name === "locales" || entry.name === "i18n" || rel === "dev";
      if (!skip) out.push(...listSources(full, rel));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Leitor de tokens (só o necessário para achar as chamadas)

/** `start`/`end`: posição no texto (para saber se dois tokens estão colados). */
type Token = (
  | { kind: "word"; text: string }
  | { kind: "punct"; text: string }
  | { kind: "string"; value: string; interpolated: boolean }
) & { start?: number; end?: number };

const OPERATORS = ["===", "!==", "...", "==", "!=", "||", "??", "&&", "?.", "=>"];
/** Depois destes, uma `/` abre expressão regular (e não é divisão). */
const REGEX_AFTER = new Set(["(", ",", "=", ":", "[", "!", "&&", "||", "??", "?", "{", "}", ";", "=>", "return", "typeof"]);

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\w$]/.test(ch);
}

/**
 * Quebra o código em tokens. O que está dentro de `${...}` de um template é
 * lido pelo mesmo leitor e guardado como sequência própria em `nested` (é
 * onde ficam chamadas como `${t("No drops")}`).
 */
class Lexer {
  readonly nested: Token[][] = [];
  private i = 0;

  constructor(private readonly text: string) {}

  /** Tokens até o fim do texto ou, com `untilBrace`, até o `}` que fecha. */
  run(untilBrace = false): Token[] {
    const { text } = this;
    const tokens: Token[] = [];
    const last = () => tokens[tokens.length - 1];
    let depth = 0;

    while (this.i < text.length) {
      const ch = text[this.i];
      const next = text[this.i + 1];
      const start = this.i;
      const count = tokens.length;

      if (/\s/.test(ch)) {
        this.i += 1;
      } else if (ch === "/" && next === "/") {
        const end = text.indexOf("\n", this.i);
        this.i = end === -1 ? text.length : end;
      } else if (ch === "/" && next === "*") {
        const end = text.indexOf("*/", this.i + 2);
        this.i = end === -1 ? text.length : end + 2;
      } else if (ch === "/" && next !== ">" && (!last() || REGEX_AFTER.has(tokenText(last())))) {
        // `/>` fecha tag JSX; o resto, depois de `(`, `=`, `return`..., é regex.
        this.i = skipRegex(text, this.i);
        tokens.push({ kind: "punct", text: "regex" });
      } else if (ch === '"' || ch === "'") {
        const end = closingQuote(text, this.i);
        if (end === -1) {
          // Aspa sem par na linha (apóstrofo em texto JSX): não é string.
          tokens.push({ kind: "punct", text: ch });
          this.i += 1;
        } else {
          // Atributo JSX entre aspas (`label="..."`, sem espaço no `=`): ali a
          // barra invertida é literal, não escape (`HKLM\SOFTWARE\...`).
          const body = text.slice(this.i + 1, end);
          const jsxAttribute = ch === '"' && /[A-Za-z0-9_-]=$/.test(text.slice(Math.max(0, this.i - 40), this.i));
          tokens.push({ kind: "string", value: jsxAttribute ? body : decodeEscapes(body), interpolated: false });
          this.i = end + 1;
        }
      } else if (ch === "`") {
        tokens.push(this.template());
      } else if (isWordChar(ch)) {
        let j = this.i;
        while (isWordChar(text[j])) j += 1;
        tokens.push({ kind: "word", text: text.slice(this.i, j) });
        this.i = j;
      } else {
        if (untilBrace && ch === "}" && depth === 0) {
          this.i += 1;
          return tokens;
        }
        if (ch === "{") depth += 1;
        if (ch === "}") depth -= 1;
        const op = OPERATORS.find((candidate) => text.startsWith(candidate, this.i)) ?? ch;
        tokens.push({ kind: "punct", text: op });
        this.i += op.length;
      }
      if (tokens.length > count) Object.assign(last(), { start, end: this.i });
    }
    return tokens;
  }

  /** Template literal a partir da crase em `this.i`. */
  private template(): Token {
    const { text } = this;
    let raw = "";
    let interpolated = false;
    this.i += 1;
    while (this.i < text.length) {
      const ch = text[this.i];
      if (ch === "\\") {
        raw += text.slice(this.i, this.i + 2);
        this.i += 2;
      } else if (ch === "`") {
        this.i += 1;
        break;
      } else if (ch === "$" && text[this.i + 1] === "{") {
        interpolated = true;
        this.i += 2;
        this.nested.push(this.run(true));
      } else {
        raw += ch;
        this.i += 1;
      }
    }
    return { kind: "string", value: decodeEscapes(raw), interpolated };
  }
}

function tokenText(token: Token): string {
  return token.kind === "string" ? "" : token.text;
}

/** Posição da aspa que fecha a string em `start`, ou -1 se a linha acabar antes. */
function closingQuote(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === quote) return i;
    else if (ch === "\n") return -1;
  }
  return -1;
}

function skipRegex(text: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === "\n") return i;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      let j = i + 1;
      while (isWordChar(text[j])) j += 1; // flags
      return j;
    }
  }
  return text.length;
}

// ---------------------------------------------------------------------------
// Escapes de JS → o texto que o catálogo guarda

const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0",
};

function decodeEscapes(body: string): string {
  return body.replace(
    /\\(u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r?\n|.)/g,
    (_, whole: string, codePoint?: string, unit?: string, byte?: string) => {
      const hex = codePoint ?? unit ?? byte;
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      if (whole === "\n" || whole === "\r\n") return ""; // continuação de linha
      return SIMPLE_ESCAPES[whole] ?? whole;
    }
  );
}

// ---------------------------------------------------------------------------
// Chamadas de tradução

/** Tokens do primeiro argumento da chamada cujo `(` está em `open`. */
function firstArgument(tokens: Token[], open: number): Token[] {
  const arg: Token[] = [];
  let depth = 0;
  for (let i = open + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    const text = tokenText(token);
    if (token.kind === "punct" && "([{".includes(text)) depth += 1;
    if (token.kind === "punct" && ")]}".includes(text)) {
      if (depth === 0) break;
      depth -= 1;
    }
    if (depth === 0 && text === ",") break;
    arg.push(token);
  }
  return arg;
}

const LEADS_TO_VALUE = new Set(["", "(", "?", ":", "||", "??"]);
const COMPARISON = new Set(["===", "!==", "==", "!="]);

/** Literais que podem ser o valor do argumento (não os comparados). */
function possibleValues(arg: Token[]): string[] {
  const values: string[] = [];
  arg.forEach((token, i) => {
    if (token.kind !== "string" || token.interpolated) return;
    const before = i === 0 ? "" : tokenText(arg[i - 1]);
    // `(` de outra chamada (`format("x")`) não leva ao valor; o de agrupamento leva.
    if (before === "(" && arg[i - 2]?.kind === "word") return;
    const after = i + 1 < arg.length ? tokenText(arg[i + 1]) : "";
    if (LEADS_TO_VALUE.has(before) && !COMPARISON.has(after)) values.push(token.value);
  });
  return values;
}

// ---------------------------------------------------------------------------
// Props que os componentes traduzem sozinhos (`t(label)` dentro deles)

const JSX_TEXT_PROPS = new Set(["label", "description", "placeholder", "suffix", "title", "tooltip", "alt", "aria-label"]);
const OBJECT_TEXT_KEYS = new Set(["label", "description", "placeholder", "suffix", "title", "tooltip", "alt"]);
/** Componentes cujo texto filho é traduzido por eles (`trNode`, `t(children)`). */
const TEXT_CHILD_COMPONENTS = ["SectionLabel", "WarningBadge", "UtilButton"];

const touching = (a: Token, b: Token) => a.end !== undefined && a.end === b.start;

/** Nome do atributo que termina no token `i` (`aria-label` são três tokens). */
function attributeName(tokens: Token[], i: number): string {
  const word = tokens[i];
  if (word.kind !== "word") return "";
  const dash = tokens[i - 1];
  const head = tokens[i - 2];
  if (dash?.kind === "punct" && dash.text === "-" && head?.kind === "word" && touching(head, dash) && touching(dash, word)) {
    return `${head.text}-${word.text}`;
  }
  return word.text;
}

/** Tokens entre o `{` em `open` e o `}` que casa com ele. */
function braceBody(tokens: Token[], open: number): Token[] {
  const body: Token[] = [];
  let depth = 0;
  for (let i = open + 1; i < tokens.length; i += 1) {
    const text = tokenText(tokens[i]);
    if (text === "{") depth += 1;
    if (text === "}" && depth-- === 0) break;
    body.push(tokens[i]);
  }
  return body;
}

/** Texto solto entre tags (`<>Texto<Badge /></>` → "Texto"). */
function textBetweenTags(markup: string): string[] {
  return [...markup.matchAll(/>([^<>{}]+)</g)].map((m) => m[1].trim()).filter(Boolean);
}

/** Fragmento `<>…</>` que começa na posição `at` do código. */
function fragmentText(source: string, at: number): string[] {
  const close = source.indexOf("</>", at);
  return close === -1 ? [] : textBetweenTags(source.slice(at, close + 3));
}

function propValues(tokens: Token[], source: string): string[] {
  const values: string[] = [];
  tokens.forEach((token, i) => {
    const eq = tokens[i + 1];
    const value = tokens[i + 2];
    if (!eq || !value || eq.kind !== "punct") return;

    // Atributo JSX: `label="…"`, `label={…}`, `label=<>…</>`, tudo colado.
    if (eq.text === "=" && JSX_TEXT_PROPS.has(attributeName(tokens, i)) && touching(token, eq) && touching(eq, value)) {
      if (value.kind === "string") {
        if (!value.interpolated) values.push(value.value);
      } else if (value.kind === "punct" && value.text === "<") {
        values.push(...fragmentText(source, value.start!));
      } else if (value.kind === "punct" && value.text === "{") {
        const body = braceBody(tokens, i + 2);
        if (tokenText(body[0] ?? value) === "<") values.push(...fragmentText(source, body[0].start!));
        else values.push(...possibleValues(body));
      }
      return;
    }

    // Propriedade de objeto: `{ label: "…" }` (logo depois de `{` ou `,`).
    const before = tokenText(tokens[i - 1] ?? token);
    if (
      eq.text === ":" &&
      token.kind === "word" &&
      OBJECT_TEXT_KEYS.has(token.text) &&
      (before === "{" || before === ",") &&
      value.kind === "string" &&
      !value.interpolated &&
      !repeatsItemId(tokens, i, value.value)
    ) {
      values.push(value.value);
    }
  });
  return values;
}

/**
 * `{ id: "log", label: "log" }`: o rótulo só repete o id do item, então é
 * identificador mostrado como está, não frase.
 */
function repeatsItemId(tokens: Token[], at: number, value: string): boolean {
  let depth = 0;
  let open = -1;
  for (let i = at - 1; i >= 0; i -= 1) {
    const text = tokenText(tokens[i]);
    if (text === "}") depth += 1;
    else if (text === "{" && depth-- === 0) {
      open = i;
      break;
    }
  }
  if (open === -1) return false;
  const body = braceBody(tokens, open);
  return body.some((token, i) => {
    const colon = body[i + 1];
    const literal = body[i + 2];
    return (
      token.kind === "word" &&
      token.text === "id" &&
      colon?.kind === "punct" &&
      colon.text === ":" &&
      literal?.kind === "string" &&
      literal.value === value
    );
  });
}

const CHILD_TEXT = new RegExp(String.raw`<(?:${TEXT_CHILD_COMPONENTS.join("|")})(?:\s[^<>]*)?>([^<>{}]+)<`, "g");

/** Texto filho de `<SectionLabel>`, `<WarningBadge>`, `<UtilButton>`. */
function componentText(source: string): string[] {
  return [...source.matchAll(CHILD_TEXT)].map((m) => m[1].trim());
}

/** Valor de prop que não é frase, mesmo passando pelo filtro final. */
const PROP_NOISE: RegExp[] = [
  /^(px|em|rem|vh|vw|pt|%)$/, // unidade de CSS
  /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, // domínio solto ("roblox.com")
  /^@\S+$/, // @usuário
  /^[A-Z]{1,4}(-X{2,})+$/, // modelo de código ("MA-XXXX-XXXX-XXXX-XXXX")
];

function isPropNoise(value: string): boolean {
  return PROP_NOISE.some((re) => re.test(value)) || looksLikeJson(value);
}

function looksLikeJson(value: string): boolean {
  const trimmed = value.trim();
  if (!/^[[{]/.test(trimmed) || trimmed.startsWith("{{")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function translationKeys(source: string): string[] {
  const lexer = new Lexer(source);
  const main = lexer.run();
  const sequences = [main, ...lexer.nested];
  const fromCalls = sequences.flatMap(callArguments);
  const fromProps = [...sequences.flatMap((tokens) => propValues(tokens, source)), ...componentText(source)];
  return [...fromCalls, ...fromProps.filter((value) => !isPropNoise(value))];
}

/** Valores possíveis do primeiro argumento de cada chamada de tradução. */
function callArguments(tokens: Token[]): string[] {
  const keys: string[] = [];
  tokens.forEach((token, i) => {
    if (token.kind !== "word" || !TRANSLATE_CALLS.has(token.text)) return;
    const open = tokens[i + 1];
    if (!open || open.kind !== "punct" || open.text !== "(") return;
    const before = tokens[i - 1];
    if (before && before.kind === "word" && before.text === "function") return; // definição
    keys.push(...possibleValues(firstArgument(tokens, i + 1)));
  });
  return keys;
}

// ---------------------------------------------------------------------------
// Filtro final: chave tem cara de texto de tela

const NOT_TEXT = [
  /^[A-Za-z]:\\/, // caminho do Windows
  /^\//, // caminho absoluto ou rota
  /^https?:\/\/\S*$/, // só uma URL (frase que cita URL fica)
  /[0-9a-fA-F]{20,}/, // hash
  /\d{6,}/, // id numérico
  /\$\{/, // pedaço de template
];

function isUiText(value: string): boolean {
  return value.trim().length >= 2 && /[A-Za-zÀ-ſ]/.test(value) && !NOT_TEXT.some((re) => re.test(value));
}

export function extractFromFile(source: string): string[] {
  return translationKeys(source).filter(isUiText);
}

// ---------------------------------------------------------------------------

function main(): void {
  const files = listSources(srcDir, "");
  const keys = new Set<string>();
  for (const file of files) {
    for (const key of extractFromFile(readFileSync(file, "utf8"))) keys.add(key);
  }

  const catalog: Record<string, string> = JSON.parse(readFileSync(catalogPath, "utf8"));
  const fresh = [...keys].filter((key) => !Object.prototype.hasOwnProperty.call(catalog, key));
  for (const key of fresh) catalog[key] = key;
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);

  console.log(`i18n: scanned ${files.length} files, found ${keys.size} keys, added ${fresh.length} new keys to en/common.json`);
}

if (import.meta.main) main();
