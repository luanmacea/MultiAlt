import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TRAY_TEXTS_FILE, renderTrayTexts, trayTextKeys, trayTexts } from "./tray-texts";

const ROOT = process.cwd();

describe("frases da bandeja embutidas no exe (tray_texts.json)", () => {
  it("lê as TRAY_TEXT_KEYS do tray.rs", () => {
    expect(trayTextKeys('const TRAY_TEXT_KEYS: [&str; 2] = ["Show", "Quit"];')).toEqual(["Show", "Quit"]);
    expect(() => trayTextKeys("fn main() {}")).toThrow(/TRAY_TEXT_KEYS/);
  });

  it("leva só as frases da bandeja, sem o inglês e sem frase vazia", () => {
    const table = trayTexts(["Show", "Quit"], {
      en: { Show: "Show", Quit: "Quit" },
      pt: { Show: "Mostrar", Quit: "Sair", "Buy PRO": "Comprar PRO" },
      de: { Show: "Anzeigen", Quit: " " },
    });
    expect(table).toEqual({ de: { Show: "Anzeigen" }, pt: { Show: "Mostrar", Quit: "Sair" } });
  });

  // O arquivo é gerado: se a tradução de uma frase da bandeja muda (ou entra idioma novo) e ele não acompanha, o
  // menu da bandeja mostra o texto velho.
  it('o arquivo acompanha os catálogos (desatualizado: rode "bun run i18n:tray")', () => {
    const current = readFileSync(join(ROOT, TRAY_TEXTS_FILE), "utf8").replace(/\r\n/g, "\n");
    expect(current).toBe(renderTrayTexts(ROOT));
  });

  // Catálogo inteiro embutido põe no exe grátis toda frase das funções PRO (o canário acusa) e pesa ~0,4 MB por idioma.
  it("o tray.rs embute só esse arquivo, nunca um catálogo inteiro", () => {
    const source = readFileSync(join(ROOT, "src-tauri", "src", "commands", "tray.rs"), "utf8");
    const code = source.split("mod tray_text_tests")[0];
    expect(code).toContain('include_str!("tray_texts.json")');
    expect(code).not.toMatch(/include_str!\([^)]*locales/);
    expect(readFileSync(join(ROOT, TRAY_TEXTS_FILE)).length).toBeLessThan(16 * 1024);
  });
});
