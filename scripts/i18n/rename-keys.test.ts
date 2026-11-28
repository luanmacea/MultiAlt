import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  deHash,
  deleteFromCatalog,
  renameInCatalog,
  replaceRustLiterals,
  replaceTsLiterals,
  riskReport,
  runDelete,
  runRenames,
  validateRenames,
} from "./rename-keys";

/**
 * Codemod do B18 (docs/gpl-rewrite/specs/B18-translations.md §3): troca a chave
 * de tradução (que é a frase inglesa) no código e nos quatro catálogos.
 * Só literal inteiro igual à chave velha muda; pedaço de frase vai para o
 * relatório de risco.
 */

const pair = (a: string, b: string) => new Map([[a, b]]);

describe("validateRenames", () => {
  const en = { "Close Roblox": "Close Roblox", "Saved {{n}}": "Saved {{n}}", queued: "Queued", Taken: "Taken" };

  it("aceita um par válido", () => {
    const r = validateRenames({ "Close Roblox": "Close the Roblox client" }, en);
    expect(r.errors).toEqual([]);
    expect([...r.pending]).toEqual([["Close Roblox", "Close the Roblox client"]]);
  });

  it("recusa chave velha ausente, chave nova já existente e alvo repetido", () => {
    expect(validateRenames({ Nope: "Other thing" }, en).errors).toHaveLength(1);
    expect(validateRenames({ "Close Roblox": "Taken" }, en).errors).toHaveLength(1);
    expect(validateRenames({ "Close Roblox": "Same", Taken: "Same" }, en).errors).toHaveLength(1);
  });

  it("recusa placeholder diferente, tom de toast diferente e chave que é id", () => {
    expect(validateRenames({ "Saved {{n}}": "Saved {{count}}" }, en).errors).toHaveLength(1);
    expect(validateRenames({ "Saved {{n}}": "Kept {{n}}" }, en).errors).toHaveLength(1);
    expect(validateRenames({ queued: "waiting" }, en).errors).toHaveLength(1);
  });

  it("par já aplicado (velha fora, nova dentro) é pulado sem erro", () => {
    const r = validateRenames({ Gone: "Close Roblox" }, en);
    expect(r.errors).toEqual([]);
    expect(r.pending.size).toBe(0);
  });
});

describe("catálogos", () => {
  it("renomeia na mesma posição; no inglês o valor vira a chave nova, nos outros fica", () => {
    const en = { A: "A", B: "B", C: "C" };
    const pt = { A: "a", B: "b", C: "c" };
    expect(Object.entries(renameInCatalog(en, pair("B", "Bee"), true))).toEqual([["A", "A"], ["Bee", "Bee"], ["C", "C"]]);
    expect(Object.entries(renameInCatalog(pt, pair("B", "Bee"), false))).toEqual([["A", "a"], ["Bee", "b"], ["C", "c"]]);
  });

  it("apaga chaves", () => {
    expect(deleteFromCatalog({ A: "A", B: "B" }, new Set(["A"]))).toEqual({ B: "B" });
  });
});

describe("replaceTsLiterals", () => {
  const p = pair("Close Roblox", "Close the client");

  it("troca string com aspas duplas, simples, template sem ${} e atributo/texto JSX", () => {
    const src = [
      `t("Close Roblox");`,
      `const a = 'Close Roblox';`,
      "const b = `Close Roblox`;",
      `<Button label="Close Roblox" />`,
      `<SectionLabel>Close Roblox</SectionLabel>`,
      `<span>\n  Close Roblox\n</span>`,
    ].join("\n");
    const out = replaceTsLiterals(src, p);
    expect(out.count).toBe(6);
    expect(out.text).not.toContain("Close Roblox");
    expect(out.text).toContain(`<span>\n  Close the client\n</span>`);
  });

  it("não troca pedaço de frase, template com ${} nem comentário", () => {
    const src = [
      `t("Close Roblox now");`,
      "const b = `Close Roblox ${x}`;",
      `// "Close Roblox"`,
      `/* 'Close Roblox' */`,
      `x.includes("Close Roblox") ? 1 : 2;`,
    ].join("\n");
    const out = replaceTsLiterals(src, p);
    // O .includes é literal inteiro: é trocado (e entra no relatório de risco
    // pela regra de casamento por texto). Só ele.
    expect(out.count).toBe(1);
    expect(out.text).toContain(`t("Close Roblox now")`);
    expect(out.text).toContain(`// "Close Roblox"`);
  });

  it("troca o literal de dentro das expressões de um template", () => {
    const out = replaceTsLiterals('const s = `${t("Close Roblox")}: ${detail}`;', p);
    expect(out.count).toBe(1);
    expect(out.text).toBe('const s = `${t("Close the client")}: ${detail}`;');
  });

  it("decodifica e recodifica escapes na string, mas não em atributo JSX", () => {
    const q = pair('Say "hi"\nnow', "Greet\nthem");
    expect(replaceTsLiterals(`t("Say \\"hi\\"\\nnow")`, q).text).toBe(`t("Greet\\nthem")`);
    const r = pair("C:\\path\\x.json", "D:\\other\\y.json");
    expect(replaceTsLiterals(`<Input placeholder="C:\\path\\x.json" />`, r).text).toBe(`<Input placeholder="D:\\other\\y.json" />`);
    expect(replaceTsLiterals(`const s = "C:\\\\path\\\\x.json";`, r).text).toBe(`const s = "D:\\\\other\\\\y.json";`);
  });

  it("aspas simples com apóstrofo na frase nova continuam válidas", () => {
    const q = pair("Do not", "Don't");
    expect(replaceTsLiterals(`t('Do not')`, q).text).toBe(`t('Don\\'t')`);
  });
});

describe("replaceRustLiterals", () => {
  it("troca \"…\" e r\"…\", não pedaço nem format! com mais texto", () => {
    const p = pair("Launch failed", "Could not launch");
    const src = [
      `log_msg!("Launch failed");`,
      `let a = r"Launch failed";`,
      `let b = r#"Launch failed"#;`,
      `let c = format!("Launch failed: {e}");`,
      `let d = '"'; let e = "Launch failed";`,
      `// "Launch failed" em comentário`,
    ].join("\n");
    const out = replaceRustLiterals(src, p);
    expect(out.count).toBe(4);
    expect(out.text).toContain(`format!("Launch failed: {e}")`);
    expect(out.text).toContain(`// "Launch failed" em comentário`);
    expect(out.text).toContain(`r#"Could not launch"#`);
  });
});

describe("riskReport", () => {
  it("aponta a frase velha que sobrou dentro de texto maior", () => {
    const hits = riskReport({ "a.ts": `t("Close Roblox now")` }, ["Close Roblox"]);
    expect(hits).toEqual([{ key: "Close Roblox", file: "a.ts", line: 1, text: `t("Close Roblox now")` }]);
  });
});

describe("runRenames / runDelete (árvore de mentira)", () => {
  function tree() {
    const root = mkdtempSync(path.join(tmpdir(), "rename-keys-"));
    const w = (rel: string, text: string) => {
      const full = path.join(root, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, text);
    };
    const cat = (o: Record<string, string>) => `${JSON.stringify(o, null, 2)}\n`;
    w("src/locales/en/common.json", cat({ Hello: "Hello", "Old phrase here": "Old phrase here", Unused: "Unused" }));
    w("src/locales/pt/common.json", cat({ Hello: "Olá", "Old phrase here": "Frase velha", Unused: "Sem uso" }));
    w("src/locales/es/common.json", cat({ Hello: "Hola", "Old phrase here": "Frase vieja", Unused: "Sin uso" }));
    w("src/locales/de/common.json", cat({ Hello: "Hallo", "Old phrase here": "Alt" }));
    w("src/App.tsx", `export const A = () => <p>{t("Hello")} {t("Old phrase here")}</p>;\n`);
    w("src-tauri/src/lib.rs", `fn f() { log_msg!("Old phrase here"); }\n`);
    w("scripts/i18n/b18/renames.json", `{\n  "Old phrase here": "New wording for it"\n}\n`);
    w("scripts/i18n/b18/inherited-en.json", `{\n  "X": ["Old phrase here", "Unused"]\n}\n`);
    w("scripts/i18n/b18/inherited-de.json", `${JSON.stringify([deHash("Old phrase here", "Alt")])}\n`);
    w(
      "scripts/i18n/b18/gaps.json",
      `${JSON.stringify({ missingInEn: [], unusedInEn: ["Unused", "Old phrase here"] }, null, 1)}\n`,
    );
    w("src/locales/fr/common.json", cat({ Hello: "Bonjour", Unused: "Inutilisé" }));
    w(
      "scripts/i18n/partial-catalogs.json",
      `${JSON.stringify(
        {
          de: { allowedMissing: ["Unused"], identicalToEnglish: [] },
          fr: { allowedMissing: ["Old phrase here"], identicalToEnglish: ["Old phrase here"] },
        },
        null,
        1,
      )}\n`,
    );
    return root;
  }
  const read = (root: string, rel: string) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));

  it("renomeia nos catálogos, no código e nas listas fixas", () => {
    const root = tree();
    try {
      const r = runRenames(root, { write: true, log: () => {} });
      expect(r.errors).toEqual([]);
      expect(read(root, "src/locales/en/common.json")).toEqual({ Hello: "Hello", "New wording for it": "New wording for it", Unused: "Unused" });
      expect(Object.keys(read(root, "src/locales/pt/common.json"))).toEqual(["Hello", "New wording for it", "Unused"]);
      expect(read(root, "src/locales/de/common.json")["New wording for it"]).toBe("Alt");
      expect(readFileSync(path.join(root, "src/App.tsx"), "utf8")).toContain(`t("New wording for it")`);
      expect(readFileSync(path.join(root, "src-tauri/src/lib.rs"), "utf8")).toContain(`"New wording for it"`);
      expect(read(root, "scripts/i18n/b18/inherited-en.json")).toEqual({ X: ["Unused"] });
      expect(read(root, "scripts/i18n/b18/inherited-de.json")).toEqual([deHash("New wording for it", "Alt")]);
      expect(read(root, "scripts/i18n/b18/gaps.json").unusedInEn).toEqual(["Unused", "New wording for it"]);
      // As listas dos idiomas parciais acompanham a renomeação.
      expect(read(root, "scripts/i18n/partial-catalogs.json").fr).toEqual({
        allowedMissing: ["New wording for it"],
        identicalToEnglish: ["New wording for it"],
      });
      expect(Object.keys(read(root, "src/locales/fr/common.json"))).toEqual(["Hello", "Unused"]);
      // Segunda execução: tudo aplicado, nada muda.
      expect(runRenames(root, { write: true, log: () => {} }).applied).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("apaga chave sem uso dos quatro catálogos e das listas; recusa chave ainda usada", () => {
    const root = tree();
    try {
      expect(runDelete(root, ["Hello"], { write: true, log: () => {} }).errors).toHaveLength(1);
      const r = runDelete(root, ["Unused"], { write: true, log: () => {} });
      expect(r.errors).toEqual([]);
      expect(read(root, "src/locales/es/common.json")).not.toHaveProperty("Unused");
      expect(read(root, "scripts/i18n/b18/inherited-en.json")).toEqual({ X: ["Old phrase here"] });
      expect(read(root, "scripts/i18n/b18/gaps.json")).toEqual({ missingInEn: [], unusedInEn: ["Old phrase here"] });
      expect(read(root, "scripts/i18n/partial-catalogs.json").de.allowedMissing).toEqual([]);
      expect(read(root, "src/locales/fr/common.json")).not.toHaveProperty("Unused");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
