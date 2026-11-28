import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import ptCommon from "../locales/pt/common.json";
import esCommon from "../locales/es/common.json";
import { NEW_ACCOUNTS_CANNOT_BE_SAVED, newAccountsBlockedText } from "./unsavedAccounts";
import { toneFromMessage } from "./toastTone";

/**
 * F-08 (fiscalização v3): com a gravação das contas recusando, o criador de
 * contas e o gerador nem começam. O backend devolve uma frase fixa em inglês
 * (o teste lê a constante do Rust); aqui ela vira a língua da tela.
 */
describe("newAccountsBlockedText", () => {
  const source = readFileSync(resolve(__dirname, "../../src-tauri/src/data/accounts/rescue.rs"), "utf8");
  const phrase = source.match(/pub const NEW_ACCOUNTS_CANNOT_BE_SAVED: &str =\s*"([^"]+)";/)?.[1] ?? "";
  const pt = ptCommon as Record<string, string>;
  const es = esCommon as Record<string, string>;
  const ptT = (text: string) => pt[text] ?? text;

  it("is the phrase the backend writes", () => {
    expect(phrase).toBe(NEW_ACCOUNTS_CANNOT_BE_SAVED);
  });

  it("translates it in pt and es, alone or with the detail the backend adds", () => {
    expect(pt[phrase]).toBeTruthy();
    expect(es[phrase]).toBeTruthy();
    expect(newAccountsBlockedText(phrase, ptT)).toBe(pt[phrase]);
    expect(newAccountsBlockedText(`${phrase} (the accounts are locked)`, ptT)).toBe(`${pt[phrase]} (the accounts are locked)`);
  });

  it("reads as an error in the toast, in English too", () => {
    expect(toneFromMessage(phrase)).toBe("error");
    expect(toneFromMessage(pt[phrase])).toBe("error");
    expect(toneFromMessage(es[phrase])).toBe("error");
  });

  it("leaves any other error as it came", () => {
    expect(newAccountsBlockedText("Could not attach to the browser", ptT)).toBe("Could not attach to the browser");
  });
});
