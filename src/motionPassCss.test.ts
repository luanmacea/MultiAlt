import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/index.css", "utf8");
const START = "/* front-f-motion:start */";
const END = "/* front-f-motion:end */";
const block = css.includes(START) ? css.slice(css.indexOf(START), css.indexOf(END)) : "";

type Rule = { selector: string; body: string; media: string | null };

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Parser simples de blocos: regras, `@media`/`@layer`/`@container` (recursivo) e `@keyframes` (corpo guardado à parte). */
function parse(source: string, media: string | null, out: { rules: Rule[]; keyframes: Map<string, string> }) {
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf("{", i);
    if (open < 0) break;
    const head = source.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < source.length && depth > 0) {
      if (source[j] === "{") depth++;
      else if (source[j] === "}") depth--;
      j++;
    }
    const body = source.slice(open + 1, j - 1);
    const at = head.lastIndexOf("@");
    const atHead = at >= 0 && !head.slice(at).includes(";") ? head.slice(at) : head;
    if (atHead.startsWith("@keyframes")) {
      out.keyframes.set(atHead.replace(/^@keyframes\s+/, "").trim(), body);
    } else if (atHead.startsWith("@media") || atHead.startsWith("@supports")) {
      parse(body, media ? `${media} and ${atHead}` : atHead, out);
    } else if (/^@(layer|container|scope)/.test(atHead)) {
      parse(body, media, out);
    } else if (!atHead.startsWith("@")) {
      out.rules.push({ selector: head, body, media });
    }
    i = j;
  }
}

function parsed(source: string) {
  const out = { rules: [] as Rule[], keyframes: new Map<string, string>() };
  parse(stripComments(source), null, out);
  return out;
}

const whole = parsed(css);
const mine = parsed(block);

const ALLOWED_PROPS = ["opacity", "transform", "color", "background-color", "border-color", "box-shadow", "outline-color"];
const NO_PREF = /prefers-reduced-motion:\s*no-preference/;
const REDUCE = /prefers-reduced-motion:\s*reduce/;

function declared(body: string, prop: string): string[] {
  return [...body.matchAll(new RegExp(String.raw`(?:^|[;\s])${prop}\s*:\s*([^;]+)`, "g"))].map((m) => m[1].trim());
}

function transitionProps(rule: Rule): string[] {
  const props: string[] = [];
  for (const value of declared(rule.body, "transition")) {
    for (const part of value.split(/,(?![^(]*\))/)) {
      const name = part.trim().split(/\s+/)[0];
      if (name && name !== "none") props.push(name);
    }
  }
  for (const value of declared(rule.body, "transition-property")) props.push(...value.split(",").map((p) => p.trim()));
  return props;
}


/** Keyframes antigos cuja guarda de movimento reduzido não faz sentido (motivo ao lado). */
const DECORATIVE_ALLOWLIST: string[] = [
  // As três luzes da tela de desbloqueio param pela regra `.unlock-orb { animation: none !important }`.
  "unlock-orb-a",
  "unlock-orb-b",
  "unlock-orb-c",
];

describe("front F motion pass stylesheet", () => {
  it("has its marked block", () => {
    expect(block.length).toBeGreaterThan(100);
  });

  it("animates only paint properties", () => {
    const bad: string[] = [];
    for (const rule of mine.rules) {
      for (const prop of transitionProps(rule)) {
        if (!ALLOWED_PROPS.includes(prop)) bad.push(`${rule.selector}: ${prop}`);
      }
    }
    for (const [name, body] of mine.keyframes) {
      for (const m of body.matchAll(/([\w-]+)\s*:/g)) {
        if (!ALLOWED_PROPS.includes(m[1])) bad.push(`@keyframes ${name}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("keeps every new animation behind prefers-reduced-motion: no-preference", () => {
    const bad = mine.rules
      .filter((r) => /(^|[;\s])(animation|transition)[\w-]*\s*:/.test(r.body) && !(r.media && NO_PREF.test(r.media)))
      .map((r) => r.selector);
    expect(bad).toEqual([]);
  });

  it("uses no gradient and no backdrop-filter", () => {
    expect(block).not.toMatch(/-gradient\(/);
    expect(block).not.toMatch(/backdrop-filter/);
  });

  it("never reaches the session preview, Live or overlay", () => {
    const bad = mine.rules.filter((r) => /preview|live|overlay|data-preview-frame|\.sp-/.test(r.selector)).map((r) => r.selector);
    expect(bad).toEqual([]);
  });

  it("never uses animation:none on an element that waits for animationend", () => {
    const bad = whole.rules
      .filter((r) => r.selector.includes('data-motion="off"') && /animation\s*:\s*none/.test(r.body))
      .map((r) => r.selector);
    expect(bad).toEqual([]);
  });

  it("every keyframe in the whole stylesheet has a reduced-motion answer", () => {
    // A guarda é uma regra em `prefers-reduced-motion: reduce` que mexe em `animation*` e cita uma das classes
    // do seletor que usa o keyframe (a regra do hover/estado pode ser mais específica que a guarda).
    const classesOf = (selector: string) => selector.split(",").flatMap((s) => s.match(/\.[\w-]+|\[[\w-]+="[^"]*"\]/g) ?? []);
    const reduceClasses = new Set(
      whole.rules
        .filter((r) => r.media && REDUCE.test(r.media) && /animation/.test(r.body))
        .flatMap((r) => classesOf(r.selector)),
    );
    const missing: string[] = [];
    for (const name of whole.keyframes.keys()) {
      if (DECORATIVE_ALLOWLIST.includes(name)) continue;
      const users = whole.rules.filter((r) => new RegExp(String.raw`animation(-name)?\s*:[^;]*\b${name}\b`).test(r.body));
      const unguarded = users.filter((r) => {
        if (r.media && (NO_PREF.test(r.media) || REDUCE.test(r.media))) return false;
        return !classesOf(r.selector).some((c) => reduceClasses.has(c));
      });
      if (unguarded.length > 0) missing.push(`${name} <- ${unguarded.map((r) => r.selector).join(" | ")}`);
    }
    expect(missing).toEqual([]);
  });

  const inNoPreference = (selector: string) =>
    mine.rules.filter((r) => r.selector.split(",").some((x) => x.trim() === selector) && r.media && NO_PREF.test(r.media));

  it("the sidebar item reacts on hover and mirrors in RTL", () => {
    const ltr = inNoPreference(".nav-item:hover > svg")[0];
    const rtl = inNoPreference('[dir="rtl"] .nav-item:hover > svg')[0];
    expect(ltr?.body).toMatch(/translateX\(2px\)/);
    expect(rtl?.body).toMatch(/translateX\(-2px\)/);
    expect(inNoPreference(".nav-item > svg")[0]?.body).toMatch(/transition:[^;]*transform/);
  });

  it("buttons press in and spring back", () => {
    expect(inNoPreference(".ui-btn:active:not(:disabled)")[0]?.body).toMatch(/scale\(0\.97\)/);
    expect(inNoPreference(".ui-btn")[0]?.body).toMatch(/transition-timing-function:\s*var\(--motion-ease\)/);
  });

  it("toasts slide in from the inline end in both directions", () => {
    expect(mine.keyframes.get("fx-toast-in")).toMatch(/translateX\(12px\)/);
    expect(mine.keyframes.get("fx-toast-in-rtl")).toMatch(/translateX\(-12px\)/);
    expect(inNoPreference(".app-toast")[0]?.body).toMatch(/animation:\s*fx-toast-in\b/);
    expect(inNoPreference('[dir="rtl"] .app-toast')[0]?.body).toMatch(/animation-name:\s*fx-toast-in-rtl/);
  });

  it("entrances keep a finite duration so animationend fires", () => {
    expect(block).not.toMatch(/animation[^;]*\binfinite\b/);
    expect(block).not.toMatch(/animation-iteration-count:\s*infinite/);
  });

  it("settings rows fade their hover wash", () => {
    expect(inNoPreference(".set-row")[0]?.body).toMatch(/transition:\s*background-color/);
    expect(inNoPreference(".set-row:hover")[0]?.body).toMatch(/background-color/);
  });

  it("cards lift exactly 1px and the block never uses an animation-delay", () => {
    const lift = whole.rules.find((r) => r.selector === ".acct-card:hover");
    expect(lift?.body).toMatch(/translate3d\(0, -1px, 0\)/);
    expect(block).not.toMatch(/animation-delay/);
    expect(mine.rules.some((r) => /\.acct-card/.test(r.selector))).toBe(false);
  });
});
