import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Static inventory of the design system (src/index.css) and of what the rest
 * of the frontend uses from it. Shared by the B13 CSS contract test; reads the
 * files as text, nothing is rendered.
 */
export const ROOT = process.cwd();
export const STYLESHEET = path.join(ROOT, "src/index.css");

export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/** Class names that appear in a selector (any rule, at any nesting depth). */
export function definedClasses(css: string): Set<string> {
  const text = stripCssComments(css);
  const out = new Set<string>();
  for (const m of text.matchAll(/([^{};]*)\{/g)) {
    const prelude = m[1].trim();
    if (!prelude || prelude.startsWith("@")) continue;
    const cleaned = prelude.replace(/url\([^)]*\)/g, "").replace(/"[^"]*"|'[^']*'/g, "");
    for (const c of cleaned.matchAll(/\.((?:[A-Za-z_]|\\.)(?:[\w-]|\\.)*)/g)) out.add(c[1].replace(/\\(.)/g, "$1"));
  }
  return out;
}

/** Custom properties declared (`--name:`) anywhere in the stylesheet, `@theme` included. */
export function declaredVariables(css: string): Set<string> {
  return new Set([...stripCssComments(css).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
}

/** Custom properties read with `var(--name)`. */
export function referencedVariables(text: string): Set<string> {
  return new Set([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]));
}

export function definedKeyframes(css: string): Set<string> {
  return new Set([...stripCssComments(css).matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.tsx?$/.test(name)) acc.push(full);
  }
  return acc;
}

/** Source files of the app (no tests, contracts, test utilities or the UI harness). */
export function appSourceFiles(): string[] {
  return walk(path.join(ROOT, "src")).filter(
    (f) => !/\.test\.tsx?$|[\\/]__contract__[\\/]|[\\/]test-utils[\\/]|[\\/]dev[\\/]harness[\\/]/.test(f)
  );
}

/** Every whitespace-separated token inside a string or template literal of the app sources. */
export function literalTokens(files: string[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const lit of src.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
      const s = lit[1] ?? lit[2] ?? lit[3] ?? "";
      for (const tok of s.split(/[\s${}]+/)) if (tok) out.add(tok);
    }
  }
  return out;
}

/** CSS variables the app sources set from script (`style.setProperty("--x")` or `{"--x": ...}` styles). */
export function variablesSetByScripts(files: string[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)) out.add(m[1]);
    for (const m of src.matchAll(/\[?["'`](--[\w-]+)["'`]\s*(?:as string\])?\s*\]?\s*:/g)) out.add(m[1]);
  }
  return out;
}

export function variablesReadByScripts(files: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    for (const v of referencedVariables(readFileSync(f, "utf8"))) out.set(v, [...(out.get(v) ?? []), rel]);
  }
  return out;
}
