import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { AGED_COLOR_FROM, AGED_COLOR_TO } from "./types";

/**
 * Uma interface, duas edições (PRODUCT.md, "One design for both builds"): a
 * build grátis usa o mesmo desenho SEM degradê. Isso só se sustenta se todo
 * degradê passar por um token do index.css — aí o bloco
 * `:root[data-edition="free"]` troca todos de uma vez. Este teste segura:
 *  1. todo token de degradê tem o equivalente chapado no bloco grátis;
 *  2. nenhuma regra/tela usa degradê literal fora da seção de tokens;
 *  3. token usado numa camada de cima de um `background` vira `none` (cor ali
 *     invalida a declaração inteira e a peça some na build grátis).
 */
const SRC = __dirname;
const CSS_PATH = path.join(SRC, "index.css");
const css = readFileSync(CSS_PATH, "utf8");
const GRADIENT = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/;
const FREE_SELECTOR = ':root[data-edition="free"]';

/**
 * Exceções documentadas: só o logotipo (AppMark, abaixo). A tela de senha, a última que tinha degradê
 * literal (shader, SVG e as camadas `.restricted-*` herdadas), foi refeita com
 * o fundo por token (`--unlock-*`) e a arte só na build PRO (UnlockBackdrop).
 * Uma exceção nova precisa de motivo escrito aqui.
 */
const CSS_SELECTOR_EXCEPTIONS: RegExp[] = [];
/*
 * components/layout/AppMark.tsx: o logotipo da barra de título é o ícone do app (o app-icon.svg, o mesmo que o
 * Windows mostra na barra de tarefas e no exe das duas edições), com o degradê azul dele. O dono pediu em 20/11/2026
 * que tudo usasse o ícone atual; um logotipo chapado na grátis seria outro ícone. É imagem da marca, não
 * enfeite de tela: o resto da build grátis segue chapado.
 */
const SOURCE_FILE_EXCEPTIONS = new Set<string>(["components/layout/AppMark.tsx"]);

/**
 * Tokens que o bloco grátis pode definir COM degradê. Só este, e com motivo:
 * owner, 12/11/2026: basic gradient on the free unlock screen — um degradê
 * linear simples de dois tons no fundo da tela de senha, bem mais simples que
 * as artes animadas do PRO (sem shader, sem aurora). Todo o resto da build
 * grátis continua chapado.
 */
const FREE_GRADIENT_ALLOWLIST = new Set<string>(["--unlock-free-wash"]);

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function tokenSection(): { start: number; end: number; body: string } {
  const start = css.indexOf("@tokens-start");
  const end = css.indexOf("@tokens-end");
  expect(start, "marcador @tokens-start no index.css").toBeGreaterThan(-1);
  expect(end, "marcador @tokens-end no index.css").toBeGreaterThan(start);
  // Comentários saem antes do corte (o marcador mora dentro de um), sem mudar
  // o comprimento: os índices continuam valendo para o arquivo inteiro.
  return { start, end, body: stripComments(css).slice(start, end) };
}

interface Block {
  selector: string;
  decls: Map<string, string>;
  index: number;
}

function blocks(body: string): Block[] {
  const out: Block[] = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = new Map<string, string>();
    for (const raw of m[2].split(";")) {
      const at = raw.indexOf(":");
      if (at < 0) continue;
      const name = raw.slice(0, at).trim();
      if (name.startsWith("--")) decls.set(name, raw.slice(at + 1).trim().replace(/\s+/g, " "));
    }
    out.push({ selector: m[1].trim(), decls, index: m.index ?? 0 });
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      // O harness de dev (dublês do Tauri) não vai para o app.
      if (full === path.join(SRC, "dev")) continue;
      found.push(...sourceFiles(full));
      continue;
    }
    if (/\.test\.tsx?$/.test(name)) continue;
    if (/\.(tsx?|css)$/.test(name) && full !== CSS_PATH) found.push(full);
  }
  return found;
}

const rel = (file: string) => path.relative(SRC, file).split(path.sep).join("/");

describe("build grátis sem degradê", () => {
  const { body } = tokenSection();
  const all = blocks(body);
  const free = all.find((b) => b.selector === FREE_SELECTOR);
  const gradientTokens = new Map<string, string>();
  for (const b of all) {
    if (b === free) continue;
    for (const [name, value] of b.decls) {
      // `--mask-*` é recorte (máscara), não cor: fica igual nas duas builds.
      if (GRADIENT.test(value) && !name.startsWith("--mask-")) gradientTokens.set(name, value);
    }
  }

  it("a seção de tokens tem o bloco da build grátis, depois do tema claro", () => {
    expect(free, `bloco ${FREE_SELECTOR} na seção de tokens`).toBeDefined();
    const light = all.find((b) => b.selector === ':root[data-theme-tone="light"]');
    expect(light).toBeDefined();
    // Mesma especificidade: o grátis tem que vir depois para vencer o tema claro.
    expect(free!.index).toBeGreaterThan(light!.index);
  });

  it("os tokens da marca e o aurora estão entre os cobertos", () => {
    for (const name of ["--brand-gradient", "--brand-edge", "--brand-sheen", "--brand-wash", "--aurora"]) {
      expect(gradientTokens.has(name), name).toBe(true);
    }
  });

  it("todo token de degradê tem o equivalente chapado no bloco grátis", () => {
    const missing = [...gradientTokens.keys()].filter((name) => !free!.decls.has(name));
    expect(missing).toEqual([]);
    const stillGradient = [...free!.decls]
      .filter(([name, value]) => GRADIENT.test(value) && !FREE_GRADIENT_ALLOWLIST.has(name))
      .map(([n]) => n);
    expect(stillGradient).toEqual([]);
  });

  it("o único degradê da build grátis é o fundo simples da tela de senha", () => {
    const freeGradients = [...free!.decls].filter(([, value]) => GRADIENT.test(value));
    expect(freeGradients.map(([name]) => name)).toEqual([...FREE_GRADIENT_ALLOWLIST]);
    for (const [name, value] of freeGradients) {
      // Simples de verdade: linear, um só, dois tons (ângulo + duas paradas).
      expect(value, name).toMatch(/^linear-gradient\(/);
      expect(value.match(new RegExp(GRADIENT.source, "g")) ?? [], name).toHaveLength(1);
      const stops = value.slice(value.indexOf("(") + 1, value.lastIndexOf(")")).split(/,(?![^(]*\))/);
      expect(stops, name).toHaveLength(3);
      // No PRO o token não pinta nada (a arte animada é que fica no lugar).
      const pro = all.find((b) => b.selector === ":root" && b.decls.has(name));
      expect(pro?.decls.get(name), name).toBe("none");
    }
  });

  it("token usado numa camada de cima do fundo vira none na build grátis", () => {
    const users = [css.slice(css.indexOf("@tokens-end")), ...sourceFiles(SRC).map((f) => readFileSync(f, "utf8"))].join("\n");
    const wrong: string[] = [];
    for (const name of gradientTokens.keys()) {
      const upperLayer = new RegExp(`var\\(${name}\\)[\\s_]*,`);
      if (upperLayer.test(users) && free!.decls.get(name) !== "none") wrong.push(`${name}: ${free!.decls.get(name)}`);
    }
    expect(wrong).toEqual([]);
  });

  it("nenhuma regra do index.css usa degradê literal fora da seção de tokens", () => {
    const { start, end } = tokenSection();
    const outside = stripComments(css);
    const literal: string[] = [];
    for (const m of outside.matchAll(new RegExp(GRADIENT.source, "g"))) {
      const at = m.index ?? 0;
      if (at >= start && at <= end) continue;
      const open = outside.lastIndexOf("{", at);
      const from = Math.max(outside.lastIndexOf("}", open - 1), outside.lastIndexOf("{", open - 1)) + 1;
      const selector = outside.slice(from, open).trim();
      if (CSS_SELECTOR_EXCEPTIONS.some((re) => re.test(selector))) continue;
      const line = outside.slice(0, at).split("\n").length;
      literal.push(`index.css:${line} (${selector})`);
    }
    expect(literal).toEqual([]);
  });

  it("nenhuma tela (.tsx/.ts/.css) usa degradê literal", () => {
    const tailwindGradient = /\b(?:bg-gradient-to-|bg-linear-|bg-radial\b|bg-radial-|bg-conic\b|bg-conic-)/;
    const svgGradient = /<(?:linear|radial)Gradient\b/;
    const literal: string[] = [];
    for (const file of sourceFiles(SRC)) {
      if (SOURCE_FILE_EXCEPTIONS.has(rel(file))) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((text, i) => {
          if (GRADIENT.test(text) || tailwindGradient.test(text) || svgGradient.test(text)) {
            literal.push(`${rel(file)}:${i + 1}`);
          }
        });
    }
    expect(literal).toEqual([]);
  });

  it("a rampa da legenda 'parado 20d+' segue os extremos de src/types.ts", () => {
    const ramp = gradientTokens.get("--aged-ramp") ?? "";
    const norm = (s: string) => s.replace(/\s+/g, "");
    expect(norm(ramp)).toContain(norm(AGED_COLOR_FROM));
    expect(norm(ramp)).toContain(norm(AGED_COLOR_TO));
  });
});
