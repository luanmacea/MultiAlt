import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PRO_FEATURES } from "./catalog";
import {
  PLAN_DISCORD_CALLOUT,
  PLAN_SECTIONS,
  planComparisonStrings,
  planComparisonTexts,
  planRowFor,
  planText,
} from "./planComparison";

const rows = PLAN_SECTIONS.flatMap((s) => s.rows);

describe("Free × PRO comparison data", () => {
  it("lists every PRO catalog code exactly once, and no code outside the catalog", () => {
    const codes = rows.flatMap((r) => (r.code ? [r.code] : []));
    for (const feature of PRO_FEATURES) {
      expect(codes.filter((c) => c === feature.code), `${feature.code} in the Plans table`).toHaveLength(1);
    }
    const catalog = new Set(PRO_FEATURES.map((f) => f.code));
    expect(codes.filter((c) => !catalog.has(c))).toEqual([]);
    for (const feature of PRO_FEATURES) expect(planRowFor(feature.code)?.row.code).toBe(feature.code);
  });

  it("keeps ids unique and every section with rows", () => {
    const ids = [...PLAN_SECTIONS.map((s) => `section:${s.id}`), ...rows.map((r) => r.id)];
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of PLAN_SECTIONS) expect(section.rows.length).toBeGreaterThan(0);
  });

  it("is honest: free features show in both columns, PRO features are never a plain check in Free", () => {
    const free = rows.filter((r) => !r.code);
    // A comparação mostra também o que a grátis já faz.
    expect(free.length).toBeGreaterThanOrEqual(8);
    for (const row of rows) {
      expect(row.pro, row.id).not.toBe(false);
      if (row.code) expect(row.free, row.id).not.toBe(true);
    }
  });

  // Dono, 05/12/2026: sete funções saíram do PRO (a referência as dá de graça) e
  // aparecem com ✓ nas duas colunas, sem código PRO; o "Find my maximum" saiu em 07/12/2026.
  it("shows the seven features made free on 05/12/2026 as free in both plans", () => {
    for (const id of [
      "auto_reconnect",
      "memory_limit",
      "cpu_control",
      "memory_growth_restart",
      "easy_setup",
      "fastflag_presets",
      "account_overrides",
      "easy_setup_diagnosis",
      // 07/12/2026: o "Find my maximum" (com a eficiência extrema) também.
      "easy_setup_max",
    ]) {
      const row = rows.find((r) => r.id === id)!;
      expect(row, id).toBeTruthy();
      expect(row.code, id).toBeUndefined();
      expect(row.free, id).toBe(true);
      expect(row.pro, id).toBe(true);
    }
    expect(rows.find((r) => r.id === "recordings")!.free).toBe(false);
  });

  // Decisão do dono: o desconto do Pix só aparece na loja, para quem é do Brasil.
  it("never mentions Pix (the website imports this file)", () => {
    const all = [...planComparisonTexts(), ...Object.values(planComparisonStrings.pt), ...Object.values(planComparisonStrings.es)];
    expect(all.filter((s) => /pix/i.test(s))).toEqual([]);
  });

  it("keeps the texts short: a name, one sentence, a short cell value", () => {
    for (const row of rows) {
      expect(row.name.length, row.id).toBeLessThanOrEqual(34);
      expect(row.hint.length, row.id).toBeLessThanOrEqual(90);
      expect(row.hint, row.id).not.toMatch(/\n/);
      for (const cell of [row.free, row.pro]) if (typeof cell === "object") expect(cell.value.length).toBeLessThanOrEqual(16);
    }
  });

  it("has a pt and es translation for every text, and none left over", () => {
    const texts = planComparisonTexts();
    expect(texts).toContain(PLAN_DISCORD_CALLOUT.message);
    for (const lang of ["pt", "es"] as const) {
      const dict = planComparisonStrings[lang];
      expect(texts.filter((s) => !dict[s]?.trim()), `missing in ${lang}`).toEqual([]);
      expect(Object.keys(dict).filter((k) => !texts.includes(k)), `left over in ${lang}`).toEqual([]);
    }
    expect(planText("Groups", "pt-BR")).toBe("Grupos");
    expect(planText("Groups", "es")).toBe("Grupos");
    expect(planText("Basic", "pt")).toBe("Básico");
    expect(planText("Basic", "de")).toBe("Basic");
  });

  /** O site (Worker da loja) importa este arquivo na build: nada de React, DOM ou i18n do app. */
  it("stays framework-neutral so the website can import it", () => {
    for (const file of ["src/pro/planComparison.ts", "src/pro/catalog.ts"]) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8");
      const imports = [...source.matchAll(/^import\s.+?from\s+"([^"]+)"/gm)].map((m) => m[1]);
      expect(imports.filter((i) => i !== "./catalog"), file).toEqual([]);
      expect(source, file).not.toMatch(/\b(window|document|localStorage)\./);
    }
  });
});
