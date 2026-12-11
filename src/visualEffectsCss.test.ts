import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/index.css", "utf8");
const block = css.slice(css.indexOf("/* wave8-visual:start */"), css.indexOf("/* wave8-visual:end */"));

describe("wave 8 stylesheet", () => {
  it("has its marked block", () => {
    expect(block.length).toBeGreaterThan(100);
  });

  it("neutralises animations with tiny durations (not animation:none), so end events still fire", () => {
    expect(block).toMatch(/:root\[data-motion="off"\][\s\S]*animation-duration: 0\.01ms !important/);
    expect(block).toMatch(/:root\[data-motion="off"\][\s\S]*transition-duration: 0\.01ms !important/);
    expect(block).not.toMatch(/data-motion="off"[^}]*animation: none/);
  });

  it("only animates the RGB border in its animated mode and never under reduced motion", () => {
    expect(block).toMatch(/:root\[data-rgb-border="animated"\]::after\s*\{[^}]*animation: rgb-border-cycle/);
    expect(block).toMatch(/prefers-reduced-motion: reduce[\s\S]*\[data-rgb-border="animated"\]::after[\s\S]*animation: none/);
  });

  it("lighter mode removes the backdrop blur", () => {
    expect(block).toMatch(/:root\[data-lighter="on"\][\s\S]*backdrop-filter: none !important/);
  });

  it("uses no gradient (the free build stays flat; editionGradients.test.ts)", () => {
    expect(block).not.toMatch(/-gradient\(/);
  });

  it("never blocks clicks with the border", () => {
    expect(block).toMatch(/\[data-rgb-border\]::after\s*\{[^}]*pointer-events: none/);
  });
});
