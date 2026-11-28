/**
 * As frases do menu da bandeja em cada idioma, num arquivo pequeno que o Rust
 * embute (`src-tauri/src/commands/tray_texts.json`).
 *
 *   bun run i18n:tray           # regrava o arquivo a partir dos catálogos
 *   bun run i18n:tray --check   # só confere (código 1 se estiver desatualizado)
 *
 * A bandeja mostra cinco frases (`TRAY_TEXT_KEYS` em `tray.rs`) no idioma do
 * INI. Até 19/11/2026 o `tray.rs` embutia cada catálogo inteiro com
 * `include_str!` para lê-las: uns 8 MB de JSON no exe com dezenove idiomas, e
 * toda frase do catálogo, as das funções PRO também, ia parar no exe grátis
 * (o canário do exe acusava). Agora o exe leva só esta tabela.
 *
 * Mudou a tradução de uma frase da bandeja, ou entrou idioma novo? Rode
 * `bun run i18n:tray`: o teste `tray-texts.test.ts` e o `tray_text_tests` do
 * Rust reprovam enquanto o arquivo não acompanhar os catálogos.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** O arquivo gerado, a partir da raiz do repositório. */
export const TRAY_TEXTS_FILE = "src-tauri/src/commands/tray_texts.json";

/** As `TRAY_TEXT_KEYS` do `tray.rs` (a mesma linha que o contrato B18 lê). */
export function trayTextKeys(traySource: string): string[] {
  const list = traySource.match(/const TRAY_TEXT_KEYS: \[&str; \d+\] = \[([^\]]*)\]/)?.[1];
  const keys = [...(list ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (keys.length === 0) throw new Error("tray.rs: TRAY_TEXT_KEYS não encontrado");
  return keys;
}

/**
 * `{ idioma: { frase: tradução } }`, só com as frases da bandeja. O inglês não
 * entra (a chave já é a frase inglesa) e frase sem tradução fica de fora: a
 * bandeja cai no inglês.
 */
export function trayTexts(
  keys: readonly string[],
  catalogs: Record<string, Record<string, unknown>>,
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const lang of Object.keys(catalogs).sort()) {
    if (lang === "en") continue;
    const texts: Record<string, string> = {};
    for (const key of keys) {
      const value = catalogs[lang][key];
      if (typeof value === "string" && value.trim() !== "") texts[key] = value;
    }
    out[lang] = texts;
  }
  return out;
}

/** O conteúdo que o arquivo deve ter, lido dos catálogos e do `tray.rs` em `root`. */
export function renderTrayTexts(root: string): string {
  const keys = trayTextKeys(readFileSync(join(root, "src-tauri", "src", "commands", "tray.rs"), "utf8"));
  const dir = join(root, "src", "locales");
  const catalogs: Record<string, Record<string, unknown>> = {};
  for (const lang of readdirSync(dir)) {
    const file = join(dir, lang, "common.json");
    if (existsSync(file)) catalogs[lang] = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  }
  return `${JSON.stringify(trayTexts(keys, catalogs), null, 2)}\n`;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const file = join(root, TRAY_TEXTS_FILE);
  const wanted = renderTrayTexts(root);
  const current = existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
  if (process.argv.includes("--check")) {
    if (current !== wanted) {
      console.error(`${TRAY_TEXTS_FILE} está desatualizado: rode "bun run i18n:tray"`);
      process.exit(1);
    }
    console.log(`${TRAY_TEXTS_FILE} em dia`);
  } else if (current === wanted) {
    console.log(`${TRAY_TEXTS_FILE} já estava em dia`);
  } else {
    writeFileSync(file, wanted, "utf8");
    console.log(`${TRAY_TEXTS_FILE} regravado (${Object.keys(JSON.parse(wanted)).length} idiomas)`);
  }
}
