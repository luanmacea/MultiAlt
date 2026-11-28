// Codemod do B18 (docs/gpl-rewrite/specs/B18-translations.md §3).
//
// A chave de tradução é a própria frase inglesa. Reescrever uma frase é,
// portanto, renomear a chave: no código (TS/TSX em `src/`, Rust em
// `src-tauri/src/`), nos quatro catálogos e nas listas fixas do contrato
// (`scripts/i18n/b18/`). Este script faz isso a partir do
// `scripts/i18n/b18/renames.json` (`{ "chave velha": "chave nova" }`, que
// acumula durante o lote: par já aplicado é pulado).
//
//   bun scripts/i18n/rename-keys.ts             aplica os pares pendentes
//   bun scripts/i18n/rename-keys.ts --dry-run   só valida e mostra o relatório
//   bun scripts/i18n/rename-keys.ts --delete a.json   apaga as chaves da lista
//
// Só literal inteiro igual à chave velha é trocado. O que sobra da frase
// velha (pedaço de literal maior, `format!`, casamento por trecho, docs) sai
// no relatório de risco, para decidir um a um. Testes em rename-keys.test.ts
// (suíte `b18`).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { extractFromFile } from "./extract-keys";
import { toneFromMessage } from "../../src/utils/toastTone";

type Catalog = Record<string, string>;
type Pairs = Map<string, string>;

import { SUPPORTED_LANGUAGES } from "../../src/i18n/languages";

// Todo idioma suportado: a renomeação vale para todos os catálogos que existem.
const LANGS = SUPPORTED_LANGUAGES;

export function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]).sort();
}

const has = (c: object, k: string) => Object.prototype.hasOwnProperty.call(c, k);

/** Hash da entrada alemã pinada em `inherited-de.json` (mesmo do contrato). */
export function deHash(key: string, value: string): string {
  return createHash("sha256").update(`${key}\u0000${value}`, "utf8").digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Validação

export function validateRenames(renames: Record<string, string>, en: Catalog): { errors: string[]; pending: Pairs } {
  const errors: string[] = [];
  const pending: Pairs = new Map();
  const targets = new Map<string, string>();
  for (const [oldKey, newKey] of Object.entries(renames)) {
    if (oldKey === newKey) {
      errors.push(`"${oldKey}": chave nova igual à velha`);
      continue;
    }
    const prev = targets.get(newKey);
    if (prev !== undefined) {
      errors.push(`"${oldKey}" e "${prev}" vão para a mesma chave "${newKey}"`);
      continue;
    }
    targets.set(newKey, oldKey);
    if (!has(en, oldKey)) {
      if (has(en, newKey)) continue; // já aplicado
      errors.push(`"${oldKey}": não existe no inglês`);
      continue;
    }
    if (has(en, newKey)) {
      errors.push(`"${oldKey}" → "${newKey}": a chave nova já existe no inglês`);
      continue;
    }
    if (en[oldKey] !== oldKey) {
      errors.push(`"${oldKey}": é um id (chave ≠ valor); mude só o valor`);
      continue;
    }
    if (placeholders(oldKey).join() !== placeholders(newKey).join()) {
      errors.push(`"${oldKey}" → "${newKey}": placeholders diferentes`);
      continue;
    }
    if (toneFromMessage(oldKey) !== toneFromMessage(newKey)) {
      errors.push(`"${oldKey}" → "${newKey}": tom do toast muda (${toneFromMessage(oldKey)} → ${toneFromMessage(newKey)})`);
      continue;
    }
    pending.set(oldKey, newKey);
  }
  return { errors, pending };
}

// ---------------------------------------------------------------------------
// Catálogos

export function renameInCatalog(c: Catalog, pairs: Pairs, valueIsKey: boolean): Catalog {
  const out: Catalog = {};
  for (const [k, v] of Object.entries(c)) {
    const nk = pairs.get(k);
    if (nk === undefined) out[k] = v;
    else out[nk] = valueIsKey ? nk : v;
  }
  return out;
}

export function deleteFromCatalog(c: Catalog, keys: Set<string>): Catalog {
  const out: Catalog = {};
  for (const [k, v] of Object.entries(c)) if (!keys.has(k)) out[k] = v;
  return out;
}

// ---------------------------------------------------------------------------
// Código

const JS_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };

function decodeJs(body: string): string {
  return body.replace(/\\(u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r?\n|.)/g, (_, whole: string, cp?: string, u?: string, x?: string) => {
    const hex = cp ?? u ?? x;
    if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
    if (whole === "\n" || whole === "\r\n") return "";
    return JS_ESCAPES[whole] ?? whole;
  });
}

function encodeJs(text: string, quote: string): string {
  let out = text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  if (quote === "`") out = out.replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
  else out = out.split(quote).join(`\\${quote}`);
  return out;
}

// Comentários vêm primeiro na alternância só para serem pulados; a posição
// mais à esquerda vence, então `"http://x"` é lido como string.
const TS_TOKENS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g;
const JSX_ATTR_BEFORE = /[A-Za-z0-9_-]=$/;
const JSX_TEXT = />([^<>{}]+)</g;

/** Aplica a troca às expressões `${…}` de um template (chaves balanceadas). */
function replaceInsideTemplate(tok: string, pairs: Pairs): { text: string; count: number } {
  let out = "";
  let count = 0;
  let i = 0;
  while (i < tok.length) {
    if (tok[i] === "\\") {
      out += tok.slice(i, i + 2);
      i += 2;
    } else if (tok[i] === "$" && tok[i + 1] === "{") {
      let depth = 1;
      let j = i + 2;
      while (j < tok.length && depth > 0) {
        if (tok[j] === "{") depth++;
        else if (tok[j] === "}") depth--;
        j++;
      }
      const r = replaceTsLiterals(tok.slice(i + 2, j - 1), pairs);
      count += r.count;
      out += "${" + r.text + "}";
      i = j;
    } else {
      out += tok[i++];
    }
  }
  return { text: out, count };
}

export function replaceTsLiterals(source: string, pairs: Pairs): { text: string; count: number } {
  let count = 0;
  let text = source.replace(TS_TOKENS, (tok, offset: number) => {
    const q = tok[0];
    if (q === "/") return tok;
    const body = tok.slice(1, -1);
    if (q === "`" && /(^|[^\\])\$\{/.test(body)) {
      // Template com `${}`: o texto dele não é chave, mas as expressões de
      // dentro podem ter `t("…")`.
      const inner = replaceInsideTemplate(tok, pairs);
      count += inner.count;
      return inner.text;
    }
    // Atributo JSX entre aspas: `\` é literal (não há escape).
    const jsxAttr = q === '"' && JSX_ATTR_BEFORE.test(source.slice(Math.max(0, offset - 40), offset));
    const value = jsxAttr ? body : decodeJs(body);
    const nk = pairs.get(value);
    if (nk === undefined) return tok;
    if (jsxAttr && nk.includes('"')) return tok; // não cabe em atributo; fica no relatório
    count++;
    return q + (jsxAttr ? nk : encodeJs(nk, q)) + q;
  });
  text = text.replace(JSX_TEXT, (whole, inner: string) => {
    const nk = pairs.get(inner.trim());
    if (nk === undefined) return whole;
    count++;
    const lead = inner.match(/^\s*/)![0];
    const trail = inner.match(/\s*$/)![0];
    return `>${lead}${nk}${trail}<`;
  });
  return { text, count };
}

const RS_TOKENS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|r(#*)"([\s\S]*?)"\1|'(?:\\.|[^\\'\n])'|b?"((?:\\[\s\S]|[^"\\])*)"/g;

function decodeRust(body: string): string {
  return body.replace(/\\(u\{([0-9a-fA-F]+)\}|x([0-9a-fA-F]{2})|\r?\n\s*|.)/g, (_, whole: string, u?: string, x?: string) => {
    const hex = u ?? x;
    if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
    if (whole.startsWith("\n") || whole.startsWith("\r\n")) return "";
    return JS_ESCAPES[whole] ?? whole;
  });
}

function encodeRust(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
}

export function replaceRustLiterals(source: string, pairs: Pairs): { text: string; count: number } {
  let count = 0;
  const text = source.replace(RS_TOKENS, (tok, hashes: string | undefined, raw: string | undefined, normal: string | undefined) => {
    if (tok.startsWith("//") || tok.startsWith("/*") || tok.startsWith("'") || tok.startsWith("b")) return tok;
    if (raw !== undefined) {
      const nk = pairs.get(raw);
      if (nk === undefined || nk.includes(`"${hashes ?? ""}`)) return tok;
      count++;
      return `r${hashes}"${nk}"${hashes}`;
    }
    if (normal === undefined) return tok;
    const nk = pairs.get(decodeRust(normal));
    if (nk === undefined) return tok;
    count++;
    return `"${encodeRust(nk)}"`;
  });
  return { text, count };
}

/** Todos os literais inteiros de um arquivo TS/TSX (o que `replaceTsLiterals` enxerga). */
export function tsLiterals(source: string): Set<string> {
  const seen = new Set<string>();
  const spy = { get: (k: string) => (seen.add(k), undefined) } as unknown as Pairs;
  replaceTsLiterals(source, spy);
  return seen;
}

/** Todos os literais inteiros de um arquivo Rust. */
export function rustLiterals(source: string): Set<string> {
  const seen = new Set<string>();
  const spy = { get: (k: string) => (seen.add(k), undefined) } as unknown as Pairs;
  replaceRustLiterals(source, spy);
  return seen;
}

// ---------------------------------------------------------------------------
// Relatório de risco

export interface RiskHit {
  key: string;
  file: string;
  line: number;
  text: string;
}

/** Onde a frase velha ainda aparece (inteira ou como pedaço), depois da troca. */
export function riskReport(files: Record<string, string>, oldKeys: string[]): RiskHit[] {
  const hits: RiskHit[] = [];
  // Frase de uma palavra casa em todo lugar: só ruído.
  const keys = oldKeys.filter((k) => /\s/.test(k.trim()));
  for (const [file, text] of Object.entries(files)) {
    const lines = text.split("\n");
    for (const key of keys) {
      const forms = [...new Set([key, JSON.stringify(key).slice(1, -1)])];
      const code = /\.(tsx?|rs)$/.test(file);
      lines.forEach((line, i) => {
        // Comentário de código cita o nome do botão: não é texto que muda sozinho.
        if (code && /^\s*(\/\/|\/\*|\*|\{\/\*)/.test(line)) return;
        if (forms.some((f) => line.includes(f))) hits.push({ key, file, line: i + 1, text: line.trim() });
      });
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Árvore

function walk(dir: string, accept: (rel: string) => boolean, rel = ""): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "target" || e.name === "locales") continue;
      out.push(...walk(path.join(dir, e.name), accept, r));
    } else if (accept(r)) out.push(r);
  }
  return out;
}

interface Tree {
  root: string;
  catalogs: Record<string, Catalog>;
  ts: Record<string, string>;
  rs: Record<string, string>;
}

function readTree(root: string): Tree {
  const catalogs: Record<string, Catalog> = {};
  for (const l of LANGS) {
    const p = path.join(root, "src", "locales", l, "common.json");
    if (existsSync(p)) catalogs[l] = JSON.parse(readFileSync(p, "utf8"));
  }
  const ts: Record<string, string> = {};
  for (const r of walk(path.join(root, "src"), (f) => /\.tsx?$/.test(f))) ts[`src/${r}`] = readFileSync(path.join(root, "src", r), "utf8");
  const rs: Record<string, string> = {};
  const rsRoot = path.join(root, "src-tauri", "src");
  for (const r of walk(rsRoot, (f) => f.endsWith(".rs"))) rs[`src-tauri/src/${r}`] = readFileSync(path.join(rsRoot, r), "utf8");
  return { root, catalogs, ts, rs };
}

/** Chaves usadas em `src/` (mesma varredura do extrator) que faltam no inglês. */
function missingInEn(ts: Record<string, string>, en: Catalog): Set<string> {
  const missing = new Set<string>();
  for (const [file, text] of Object.entries(ts)) {
    if (/\.test\.tsx?$/.test(file) || file.startsWith("src/dev/") || file.includes("/i18n/")) continue;
    for (const k of extractFromFile(text)) if (!has(en, k)) missing.add(k);
  }
  return missing;
}

const PINNED = ["scripts", "i18n", "b18"];
const pinnedPath = (root: string, name: string) => path.join(root, ...PINNED, name);
const writeJson = (file: string, data: unknown, indent = 2) => writeFileSync(file, `${JSON.stringify(data, null, indent)}\n`);

function readPinned(root: string) {
  const read = <T>(name: string, fallback: T): T => (existsSync(pinnedPath(root, name)) ? JSON.parse(readFileSync(pinnedPath(root, name), "utf8")) : fallback);
  return {
    renames: read<Record<string, string>>("renames.json", {}),
    inheritedEn: read<Record<string, string[]>>("inherited-en.json", {}),
    inheritedDe: read<string[]>("inherited-de.json", []),
    gaps: read<{ missingInEn: string[]; unusedInEn: string[] }>("gaps.json", { missingInEn: [], unusedInEn: [] }),
    partial: existsSync(partialPath(root)) ? (JSON.parse(readFileSync(partialPath(root), "utf8")) as PartialCatalogs) : null,
  };
}

/** Listas dos idiomas parciais (`scripts/i18n/partial-catalogs.json`, 1 espaço). */
type PartialCatalogs = Record<string, { allowedMissing: string[]; identicalToEnglish: string[] }>;
const partialPath = (root: string) => path.join(root, "scripts", "i18n", "partial-catalogs.json");

function mapPartial(partial: PartialCatalogs, f: (keys: string[]) => string[]): PartialCatalogs {
  const out: PartialCatalogs = {};
  for (const [lang, rules] of Object.entries(partial)) {
    out[lang] = { ...rules, allowedMissing: f(rules.allowedMissing), identicalToEnglish: f(rules.identicalToEnglish) };
  }
  return out;
}

/** Indentação de gaps.json (o arquivo nasceu com 1 espaço). */
function gapsIndent(root: string): number {
  const p = pinnedPath(root, "gaps.json");
  if (!existsSync(p)) return 1;
  const m = readFileSync(p, "utf8").match(/\n( +)"/);
  return m ? m[1].length : 1;
}

interface RunOptions {
  write: boolean;
  log?: (msg: string) => void;
}

export function runRenames(root: string, opts: RunOptions): { errors: string[]; applied: number; risk: RiskHit[] } {
  const log = opts.log ?? console.log;
  const tree = readTree(root);
  const pinned = readPinned(root);
  const en = tree.catalogs.en;
  const { errors, pending } = validateRenames(pinned.renames, en);
  if (errors.length) return { errors, applied: 0, risk: [] };
  if (pending.size === 0) return { errors, applied: 0, risk: [] };

  const before = missingInEn(tree.ts, en);
  const newCatalogs: Record<string, Catalog> = {};
  for (const [l, c] of Object.entries(tree.catalogs)) newCatalogs[l] = renameInCatalog(c, pending, l === "en");
  const newTs: Record<string, string> = {};
  let tsCount = 0;
  for (const [f, text] of Object.entries(tree.ts)) {
    const r = replaceTsLiterals(text, pending);
    tsCount += r.count;
    if (r.count) newTs[f] = r.text;
  }
  const newRs: Record<string, string> = {};
  let rsCount = 0;
  for (const [f, text] of Object.entries(tree.rs)) {
    const r = replaceRustLiterals(text, pending);
    rsCount += r.count;
    if (r.count) newRs[f] = r.text;
  }
  const after = missingInEn({ ...tree.ts, ...newTs }, newCatalogs.en);
  const added = [...after].filter((k) => !before.has(k));
  if (added.length) return { errors: added.map((k) => `o extrator acharia chave nova sem catálogo: "${k}"`), applied: 0, risk: [] };

  const extra: Record<string, string> = {};
  for (const dir of ["docs", "site", path.join("src-tauri", "python-sdk")]) {
    for (const r of walk(path.join(root, dir), (f) => /\.(md|html|js|py|txt)$/.test(f))) extra[`${dir.replace(/\\/g, "/")}/${r}`] = readFileSync(path.join(root, dir, r), "utf8");
  }
  const risk = riskReport({ ...tree.ts, ...newTs, ...tree.rs, ...newRs, ...extra }, [...pending.keys()]).filter(
    (h) => !h.file.startsWith("docs/gpl-rewrite/"),
  );

  // Listas fixas do contrato.
  const rename = (k: string) => pending.get(k) ?? k;
  const gaps = {
    missingInEn: pinned.gaps.missingInEn.map(rename),
    unusedInEn: pinned.gaps.unusedInEn.map(rename),
  };
  const partial = pinned.partial ? mapPartial(pinned.partial, (keys) => keys.map(rename)) : null;
  const inheritedEn: Record<string, string[]> = {};
  for (const [g, keys] of Object.entries(pinned.inheritedEn)) inheritedEn[g] = keys.filter((k) => !pending.has(k));
  const deOld = tree.catalogs.de ?? {};
  const hashMap = new Map<string, string>();
  for (const [oldKey, newKey] of pending) if (has(deOld, oldKey)) hashMap.set(deHash(oldKey, deOld[oldKey]), deHash(newKey, deOld[oldKey]));
  const inheritedDe = pinned.inheritedDe.map((h) => hashMap.get(h) ?? h);

  log(`rename-keys: ${pending.size} chave(s); ${tsCount} literal(is) TS, ${rsCount} Rust; ${risk.length} ponto(s) no relatório de risco`);
  for (const h of risk) log(`  risco  ${h.file}:${h.line}  [${h.key}]  ${h.text.slice(0, 160)}`);

  if (opts.write) {
    for (const [l, c] of Object.entries(newCatalogs)) writeJson(path.join(root, "src", "locales", l, "common.json"), c);
    for (const [f, text] of Object.entries({ ...newTs, ...newRs })) writeFileSync(path.join(root, f), text);
    if (existsSync(pinnedPath(root, "gaps.json"))) writeJson(pinnedPath(root, "gaps.json"), gaps, gapsIndent(root));
    if (partial) writeJson(partialPath(root), partial, 1);
    if (existsSync(pinnedPath(root, "inherited-en.json"))) writeJson(pinnedPath(root, "inherited-en.json"), inheritedEn);
    if (existsSync(pinnedPath(root, "inherited-de.json"))) writeFileSync(pinnedPath(root, "inherited-de.json"), `[\n${inheritedDe.map((h) => JSON.stringify(h)).join(",\n")}\n]\n`);
  }
  return { errors: [], applied: pending.size, risk };
}

/** Apaga chaves sem uso (D4). Recusa a que ainda aparece como literal em `src/` ou no Rust. */
export function runDelete(root: string, keys: string[], opts: RunOptions & { ignoreTests?: boolean }): { errors: string[] } {
  const log = opts.log ?? console.log;
  const tree = readTree(root);
  const pinned = readPinned(root);
  const set = new Set(keys);
  const errors: string[] = [];
  for (const k of keys) if (!has(tree.catalogs.en, k)) errors.push(`"${k}": não existe no inglês`);
  // Literal ainda presente (string, atributo/texto JSX, Rust): a chave está em uso.
  for (const [f, text] of [...Object.entries(tree.ts), ...Object.entries(tree.rs)]) {
    // Teste que só confere a ausência do texto não é uso (`--ignore-tests`).
    if (opts.ignoreTests && /\.test\.tsx?$/.test(f)) continue;
    const lits = f.endsWith(".rs") ? rustLiterals(text) : tsLiterals(text);
    for (const k of keys) if (lits.has(k)) errors.push(`"${k}": ainda usada em ${f}`);
  }
  if (errors.length) return { errors };

  const deOld = tree.catalogs.de ?? {};
  const dropHashes = new Set(keys.filter((k) => has(deOld, k)).map((k) => deHash(k, deOld[k])));
  const gaps = {
    missingInEn: pinned.gaps.missingInEn.filter((k) => !set.has(k)),
    unusedInEn: pinned.gaps.unusedInEn.filter((k) => !set.has(k)),
  };
  const partial = pinned.partial ? mapPartial(pinned.partial, (ks) => ks.filter((k) => !set.has(k))) : null;
  const inheritedEn: Record<string, string[]> = {};
  for (const [g, ks] of Object.entries(pinned.inheritedEn)) inheritedEn[g] = ks.filter((k) => !set.has(k));
  log(`rename-keys --delete: ${keys.length} chave(s) apagada(s)`);
  if (opts.write) {
    for (const [l, c] of Object.entries(tree.catalogs)) writeJson(path.join(root, "src", "locales", l, "common.json"), deleteFromCatalog(c, set));
    if (existsSync(pinnedPath(root, "gaps.json"))) writeJson(pinnedPath(root, "gaps.json"), gaps, gapsIndent(root));
    if (partial) writeJson(partialPath(root), partial, 1);
    if (existsSync(pinnedPath(root, "inherited-en.json"))) writeJson(pinnedPath(root, "inherited-en.json"), inheritedEn);
    if (existsSync(pinnedPath(root, "inherited-de.json"))) {
      const kept = pinned.inheritedDe.filter((h) => !dropHashes.has(h));
      writeFileSync(pinnedPath(root, "inherited-de.json"), `[\n${kept.map((h) => JSON.stringify(h)).join(",\n")}\n]\n`);
    }
  }
  return { errors: [] };
}

function main(): void {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const args = process.argv.slice(2);
  const write = !args.includes("--dry-run");
  const del = args.indexOf("--delete");
  const r = del >= 0 ? runDelete(root, JSON.parse(readFileSync(args[del + 1], "utf8")), { write, ignoreTests: args.includes("--ignore-tests") }) : runRenames(root, { write });
  if (r.errors.length) {
    for (const e of r.errors) console.error(`  erro: ${e}`);
    console.error("rename-keys: nada foi gravado.");
    process.exit(1);
  }
}

if (import.meta.main) main();
