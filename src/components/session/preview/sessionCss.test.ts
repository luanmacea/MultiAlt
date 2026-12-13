import css from "../../../index.css?raw";
import { describe, expect, it } from "vitest";

const start = css.indexOf("/* front-a-session:start */");
const block = start < 0 ? "" : css.slice(start, css.indexOf("/* front-a-session:end */"));

/** Os trechos `@media (prefers-reduced-motion: no-preference) { ... }` do bloco. */
function motionBlocks(): string[] {
  const out: string[] = [];
  let at = block.indexOf("@media (prefers-reduced-motion: no-preference)");
  while (at >= 0) {
    const open = block.indexOf("{", at);
    let depth = 0;
    for (let i = open; i < block.length; i++) {
      if (block[i] === "{") depth++;
      if (block[i] === "}" && --depth === 0) {
        out.push(block.slice(at, i + 1));
        at = block.indexOf("@media (prefers-reduced-motion: no-preference)", i);
        break;
      }
    }
  }
  return out;
}

/** O bloco sem os trechos com movimento. */
function stillPart(): string {
  let rest = block;
  for (const m of motionBlocks()) rest = rest.replace(m, "");
  return rest;
}

const ALLOWED = ["opacity", "transform", "color", "background-color", "border-color", "box-shadow"];

describe("Session stylesheet (front A)", () => {
  it("has its marked block", () => {
    expect(block.length).toBeGreaterThan(200);
  });

  it("only moves under prefers-reduced-motion: no-preference", () => {
    expect(motionBlocks().length).toBeGreaterThan(0);
    const still = stillPart().replace(/@keyframes[\s\S]*?\{[\s\S]*?\}\s*\}/g, "");
    expect(still).not.toMatch(/\banimation(-name)?\s*:/);
    expect(still).not.toMatch(/\btransition(-property)?\s*:/);
  });

  it("uses no gradient and no backdrop filter", () => {
    expect(block).not.toMatch(/-gradient\(/);
    expect(block).not.toMatch(/backdrop-filter/);
  });

  it("never transforms the window frame the DWM draws on", () => {
    const rules = block.match(/[^{}]+\{[^{}]*\}/g) ?? [];
    for (const rule of rules) {
      const [selector, body] = rule.split("{");
      if (/data-preview-frame|\.sp-frame|\.sp-grid\b|\.sp-cell\b/.test(selector)) {
        expect(body, selector).not.toMatch(/\b(transform|scale|translate|rotate)\s*:/);
      }
    }
  });

  it("animates only cheap properties", () => {
    for (const m of motionBlocks()) {
      for (const [, list] of m.matchAll(/transition\s*:\s*([^;]+);/g)) {
        for (const part of list.split(",")) {
          expect(ALLOWED, part).toContain(part.trim().split(/\s+/)[0]);
        }
      }
    }
    for (const [, body] of block.matchAll(/@keyframes[^{]+\{([\s\S]*?\})\s*\}/g)) {
      for (const [, prop] of body.matchAll(/([a-z-]+)\s*:/g)) expect(ALLOWED, prop).toContain(prop);
    }
  });

  it("uses the motion tokens", () => {
    expect(motionBlocks().join("\n")).toMatch(/var\(--motion-ease\)/);
    expect(motionBlocks().join("\n")).toMatch(/var\(--motion-fast\)/);
  });
});

/** O corpo de uma regra do index.css (`.seletor { ... }`), dentro de um `@container` ou não. */
function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `regra ${selector} no index.css`).not.toBeNull();
  return match![1];
}

describe("Layout da Sessão", () => {
  it("empilha as listas e mede a largura da própria página", () => {
    expect(cssRule(".session-now")).toMatch(/flex-direction:\s*column/);
    expect(cssRule(".session-shell")).toMatch(/container:\s*session\s*\/\s*inline-size/);
  });

  it("preenche a grade de ajustes com cartões de altura independente", () => {
    const grid = cssRule(".session-settings-grid");
    expect(grid).toMatch(/column-count:\s*1/);
    expect(grid).not.toMatch(/stretch/);
    expect(cssRule(".session-settings-stack")).toMatch(/display:\s*contents/);
    expect(cssRule(".session-card")).toMatch(/flex-direction:\s*column/);
  });

  it("alinha as linhas em um gabarito comum", () => {
    const block = css.slice(css.indexOf(".sx-row {"), css.indexOf("}", css.indexOf(".sx-row {")));
    const template = block.match(/grid-template-columns:([^;]+);/)?.[1] ?? "";
    expect(template.trim().split(/\s+(?![^(]*\))/)).toHaveLength(9);
    expect(template).not.toMatch(/\bauto\b/);
    expect(css).toMatch(/@container ingame \(max-width: 72rem\)/);
    expect(css).toMatch(/@container ingame \(max-width: 50rem\)/);
  });

  it("mantém a altura da linha sem uma linha extra", () => {
    expect(css).toMatch(/\.sx-row-line \{\s*height: 40px;/);
    expect(css).not.toMatch(/sx-c-note/);
  });

  it("mantém a barra de CPU ao lado do valor", () => {
    expect(css).toMatch(/\.sx-meter \.ud-bar \{\s*flex: 0 0 3\.25rem;/);
    expect(css).toMatch(/\.sx-meter \.ud-value,[^{]*\{[^}]*text-align: start;/);
  });
});
