import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Árabe (2026-11): com `<html dir="rtl">` a tela espelha sozinha — flex, grid e
 * as propriedades lógicas seguem a direção. O que quebra o espelho é a classe
 * ou a regra **física** (`ml-2`, `text-left`, `padding-left`): ela fica do
 * mesmo lado nas duas direções. Esta varredura impede uma nova de entrar.
 * Ver "Idiomas da direita para a esquerda" em docs/development.md.
 */
const SRC = resolve(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "locales" || entry === "dev") continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * Utilitário físico do Tailwind. `left-1/2` (centralizar com `-translate-x-1/2`)
 * fica: centrado é centrado nas duas direções.
 */
const PHYSICAL_UTILITY =
  /(?<=[\s"'`:{(!])-?(?:(?:ml|mr|pl|pr)-(?:[0-9[.]|px\b|auto\b)|text-(?:left|right)(?=[\s"'`}]|$)|border-[lr](?=[\s"'`}-]|$)|(?:left|right)-(?!1\/2)(?:[0-9[]|px\b|full\b|auto\b))/;

/** Arquivos onde o lado físico é o certo. */
const PHYSICAL_ON_PURPOSE = new Set([
  // A dica escolhe o lado ("left"/"right") pelo espaço na tela, em pixels.
  "src/components/ui/Tooltip.tsx",
]);

function physicalUtilities(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const rel = relative(process.cwd(), file).replace(/\\/g, "/");
    if (PHYSICAL_ON_PURPOSE.has(rel)) continue;
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        const m = line.match(PHYSICAL_UTILITY);
        if (m) found.push(`${rel}:${i + 1} ${m[0].trim()}`);
      });
  }
  return found;
}

/** Declaração física de margem, recuo, borda lateral e alinhamento no CSS. */
const PHYSICAL_DECLARATION =
  /(?<![\w-])(?:margin-(?:left|right)|padding-(?:left|right)|border-(?:left|right)(?:-color|-width|-style)?)\s*:|text-align:\s*(?:left|right)\b/;

function physicalCss(): string[] {
  const css = readFileSync(join(SRC, "index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const found: string[] = [];
  css.split("\n").forEach((line, i) => {
    if (PHYSICAL_DECLARATION.test(line)) found.push(`src/index.css:${i + 1} ${line.trim()}`);
  });
  return found;
}

describe("RTL: a tela espelha no árabe", () => {
  it("nenhum utilitário Tailwind físico (ml-/pr-/text-left/border-l/left-…) fora das exceções", () => {
    expect(physicalUtilities()).toEqual([]);
  });

  it("nenhuma margem, recuo, borda lateral ou alinhamento físico no index.css", () => {
    expect(physicalCss()).toEqual([]);
  });

  it("as varreduras enxergam o que procuram (protege contra regex morta)", () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(100);
    for (const bad of [`className="ml-2"`, `"pr-14 x"`, `"text-left"`, `"border-l x"`, `"absolute right-0"`, `"hover:pl-[3px]"`]) {
      expect(PHYSICAL_UTILITY.test(bad), bad).toBe(true);
    }
    for (const ok of [`className="ms-2"`, `"left-1/2 -translate-x-1/2"`, `"html-x"`, `"text-start"`, `"border-s"`, `"end-0"`]) {
      expect(PHYSICAL_UTILITY.test(ok), ok).toBe(false);
    }
    expect(PHYSICAL_DECLARATION.test("  margin-left: 4px;")).toBe(true);
    expect(PHYSICAL_DECLARATION.test("  margin-inline-start: 4px;")).toBe(false);
  });

  it("a barra de título e a pílula de janela ficam na ordem do Windows (dir=ltr)", () => {
    expect(readFileSync(join(SRC, "components/layout/TitleBar.tsx"), "utf8")).toMatch(/<header dir="ltr"/);
    expect(readFileSync(join(SRC, "components/layout/ModalWindowControls.tsx"), "utf8")).toMatch(
      /<div dir="ltr" className="win-pill"/
    );
  });

  it("o CSS espelha os ícones de direção e o botão do interruptor no RTL", () => {
    const css = readFileSync(join(SRC, "index.css"), "utf8");
    expect(css).toMatch(/\[dir="rtl"\]\s*:is\([^)]*\.lucide-chevron-right[^)]*\.lucide-arrow-left[^)]*\)\s*>\s*\*\s*\{\s*transform: scaleX\(-1\)/);
    expect(css).toMatch(/\[dir="rtl"\] \.ui-switch\[data-on="true"\]::after \{\s*transform: translateX\(-14px\)/);
  });
});
