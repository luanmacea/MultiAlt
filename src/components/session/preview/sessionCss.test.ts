import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/index.css", "utf8");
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
