import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Contrato B19 do `scripts/i18n/extract-keys.ts` (`bun run i18n:extract`).
 * O script acha a raiz do repositorio pela propria posicao (`../..`), entao o
 * teste copia o arquivo para uma arvore de mentira e o executa la: o
 * `src/locales/en/common.json` de verdade nunca e tocado.
 *
 * Vira chave o texto passado as funcoes de traducao (`t(...)`, `tr(...)`,
 * `i18n.t(...)`) e o das props que os componentes traduzem sozinhos (label,
 * title, placeholder..., `{ label: ... }`, texto de <SectionLabel>...). Das
 * props sai o que nao e frase: ids, unidades, enderecos e JSON de exemplo.
 */
const SCRIPT = path.resolve(__dirname, "extract-keys.ts");

function run(files: Record<string, string>, en: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "extract-keys-"));
  try {
    mkdirSync(path.join(root, "scripts", "i18n"), { recursive: true });
    copyFileSync(SCRIPT, path.join(root, "scripts", "i18n", "extract-keys.ts"));
    mkdirSync(path.join(root, "src", "locales", "en"), { recursive: true });
    writeFileSync(path.join(root, "src", "locales", "en", "common.json"), JSON.stringify(en));
    for (const [rel, text] of Object.entries(files)) {
      const full = path.join(root, "src", rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
    const r = spawnSync("bun", [path.join(root, "scripts", "i18n", "extract-keys.ts")], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    });
    const raw = readFileSync(path.join(root, "src", "locales", "en", "common.json"), "utf8");
    return { status: r.status, stdout: r.stdout, after: JSON.parse(raw) as Record<string, string>, raw };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("extract-keys.ts", () => {
  it("acrescenta ao en/common.json a chave das chamadas de traducao que ainda nao esta la, com o valor igual a chave", () => {
    const r = run(
      { "A.tsx": String.raw`export const A = () => <Button label={t("Save changes")} title={t("Open the folder")} placeholder={tr("Type a name")} />;` },
      { "Already here": "Already here" }
    );
    expect(r.status).toBe(0);
    expect(r.after["Save changes"]).toBe("Save changes");
    expect(r.after["Open the folder"]).toBe("Open the folder");
    expect(r.after["Type a name"]).toBe("Type a name");
    expect(r.after["Already here"]).toBe("Already here");
    expect(r.stdout).toMatch(/^i18n: scanned 1 files, found 3 keys, added 3 new keys to en\/common\.json/);
  });

  it("nunca sobrescreve uma traducao ja existente", () => {
    const r = run({ "A.tsx": String.raw`export const A = () => <Button label={t("Save changes")} />;` }, { "Save changes": "Salvar" });
    expect(r.after["Save changes"]).toBe("Salvar");
    expect(r.stdout).toMatch(/added 0 new keys/);
  });

  it("ignora testes, a pasta dev (harness), locales e i18n", () => {
    const r = run(
      {
        "A.test.tsx": String.raw`const x = t("Fixture only text");`,
        "dev/harness/h.tsx": String.raw`const x = t("Harness only text");`,
        "locales/l.ts": String.raw`const x = t("Locale only text");`,
        "i18n/i.ts": String.raw`const x = tr("Config only text");`,
        "Real.tsx": String.raw`const x = t("Visible text");`,
      },
      {}
    );
    expect(Object.keys(r.after)).toEqual(["Visible text"]);
  });

  it("acha t(), tr(), i18n.t() e os ramos de uma expressao no primeiro argumento", () => {
    const r = run(
      {
        "B.tsx": [
          String.raw`const a = t("From t call"); const b = tr('From tr call');`,
          String.raw`const c = i18n.t("From method call");`,
          String.raw`const q = t(ok ? "Then text" : "Else text");`,
          String.raw`const r = t(name || "Fallback text");`,
          "const s = t(`Backtick text`);",
          String.raw`const u = t("With options {{n}}", { n: 2, defaultValue: "Not a key" });`,
          String.raw`const v = t(id === "browse" ? "Browse games" : "Other games");`,
          'const x = `${name} — ${t("Inside template")} ${s.replace(/"/g, "\'")}`; const y = t("After template");',
          String.raw`const w = t(
            "Spread over lines"
          );`,
        ].join("\n"),
      },
      {}
    );
    for (const k of [
      "From t call", "From tr call", "From method call", "Then text", "Else text", "Fallback text",
      "Backtick text", "With options {{n}}", "Browse games", "Other games", "Spread over lines",
      "Inside template", "After template",
    ]) {
      expect(r.after[k], k).toBe(k);
    }
    expect(r.after["Not a key"]).toBeUndefined();
    expect(r.after["browse"]).toBeUndefined();
  });

  it("acha as props que os componentes traduzem: atributos JSX, objetos { label: ... }, fragmentos e texto de componente", () => {
    const r = run(
      {
        "P.tsx": [
          String.raw`const a = <Row label="Attr label" description="Attr description" placeholder="Attr placeholder" />;`,
          String.raw`const b = <Row suffix="per client" title='Attr title' tooltip="Attr tooltip" alt="Attr alt" aria-label="Attr aria" />;`,
          String.raw`const o = { label: "Object label", description: "Object description", placeholder: "Object placeholder", value: "en" };`,
          String.raw`const p = { suffix: "Object suffix", title: "Object title", tooltip: "Object tooltip", alt: "Object alt" };`,
          String.raw`const j = <SectionLabel>Section text</SectionLabel>;`,
          String.raw`const k = <UtilButton onClick={go}>Button text</UtilButton>;`,
          String.raw`const w = <WarningBadge tone="warn">Badge text</WarningBadge>;`,
          String.raw`const q = <Row description={on ? "Branch one" : undefined} title={id === "browse" ? "Branch two" : "Branch three"} />;`,
          String.raw`const f = <Row label={<>Fragment text<Badge /></>} />;`,
          String.raw`const g = <Row label=<>Bare fragment text</> />;`,
          String.raw`const h = <Row title={t("Translated title")} />;`,
          String.raw`const s = { tone: "error", label: "error" }; const u = <N suffix="times" />; const v = { id: "1", label: "1x" };`,
        ].join("\n"),
      },
      {}
    );
    for (const k of [
      "Attr label", "Attr description", "Attr placeholder", "per client", "Attr title", "Attr tooltip", "Attr alt",
      "Attr aria", "Object label", "Object description", "Object placeholder", "Object suffix", "Object title",
      "Object tooltip", "Object alt", "Section text", "Button text", "Badge text", "Branch one", "Branch two",
      "Branch three", "Fragment text", "Bare fragment text", "Translated title", "error", "times", "1x",
    ]) {
      expect(r.after[k], k).toBe(k);
    }
    expect(r.after["en"]).toBeUndefined();
    expect(r.after["browse"]).toBeUndefined();
    expect(r.after["warn"]).toBeUndefined();
  });

  it("descarta o ruido: ids, unidades e enderecos em props, JSON de exemplo, outras funcoes, chave dinamica e comentario", () => {
    const r = run(
      {
        "N.tsx": [
          String.raw`const levels = [{ id: "log", label: "log" }, { id: "warn", label: "warn" }];`,
          String.raw`const a = <Input suffix="px" placeholder="roblox.com" />;`,
          String.raw`const b = <Area placeholder={'{\n  "FIntDebugForceMSAASamples": "0"\n}'} />;`,
          String.raw`const c = <Who title="@someone" />;`,
          String.raw`let title = "Assigned in code"; const x = cond ? label : "Ternary branch";`,
          String.raw`const d = appendLog(id, "warn", "host", "Cannot start disabled script");`,
          String.raw`const e = format("Formatted text"); const f = set("Set text"); const g = obj.at("At text");`,
          String.raw`const h = t(dynamicKey);`,
          "const i = t(`Hello ${name}`);",
          String.raw`// t("Commented out text")`,
        ].join("\n"),
      },
      {}
    );
    expect(r.after).toEqual({});
  });

  it("decodifica os escapes de JS como o catalogo guarda o texto", () => {
    const r = run(
      {
        "E.tsx": [
          String.raw`const a = t("Use Session › CPU control.");`,
          String.raw`const b = t("Line\nbreak and \"quotes\"");`,
          String.raw`const c = t('It\'s \x41 \u{1F600} ok');`,
        ].join("\n"),
      },
      {}
    );
    expect(Object.keys(r.after).sort()).toEqual([
      "It's A \u{1F600} ok",
      'Line\nbreak and "quotes"',
      "Use Session › CPU control.",
    ]);
    expect(r.raw).toContain("Use Session › CPU control.");
  });

  it("descarta o que nao e texto de tela: url inteira, caminho, uma letra, so simbolos, hash", () => {
    const r = run(
      {
        "C.tsx": [
          String.raw`const a = t("https://example.com/a");`,
          String.raw`const b = t("/api/path");`,
          String.raw`const c = t("x");`,
          String.raw`const d = t("123 --- ///");`,
          String.raw`const e = t("0123456789abcdef0123456789");`,
          String.raw`const g = t("Go to https://roblox.com now");`,
        ].join("\n"),
      },
      {}
    );
    expect(Object.keys(r.after)).toEqual(["Go to https://roblox.com now"]);
  });

  it("em atributo JSX entre aspas a barra invertida e literal (nao ha escape)", () => {
    const r = run(
      {
        "A.tsx": [
          String.raw`export const A = () => <Row description="Writes to HKLM\SOFTWARE\Key" />;`,
          String.raw`const b = t("Line\nbreak");`,
        ].join("\n"),
      },
      {}
    );
    expect(Object.keys(r.after).sort()).toEqual(["Line\nbreak", String.raw`Writes to HKLM\SOFTWARE\Key`].sort());
  });

  it("descarta o modelo da key de licenca (formato, nao frase)", () => {
    const r = run({ "A.tsx": String.raw`export const A = () => <Input placeholder="MA-XXXX-XXXX-XXXX-XXXX" label="License key" />;` }, {});
    expect(Object.keys(r.after)).toEqual(["License key"]);
  });

  it("grava o JSON com 2 espacos e quebra de linha no fim", () => {
    const r = run({ "A.tsx": String.raw`const x = t("Visible text");` }, {});
    expect(r.raw).toBe('{\n  "Visible text": "Visible text"\n}\n');
  });
});
