import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { WALKTHROUGH_STEPS } from "./walkthroughSteps";

/*
 * Cada passo do tour aponta um elemento de verdade (item 22, dono, 06/12/2026):
 * se um alvo some do código, este teste diz qual passo e qual alvo.
 */

const SRC = join(__dirname, "..", "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "locales" || name === "dev" ? [] : sources(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !full.endsWith("walkthroughSteps.ts") ? [full] : [];
  });
}

const ALL_SOURCE = sources(SRC)
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

/** Prefixos montados em tempo de execução (`data-tour={`cg-tab-${id}`}`). */
const TEMPLATE_PREFIXES = ["cg-tab-", "settings-section-", "afk-tab-", "session-tab-"];

function existsInSource(target: string): boolean {
  if (target.startsWith("[")) {
    // `[data-account-row='true']` → o atributo tem que estar escrito no código.
    const m = /^\[([\w-]+)=['"]?([^'"\]]+)['"]?\]$/.exec(target);
    if (!m) return false;
    const [, attr, value] = m;
    return ALL_SOURCE.includes(`"${attr}": "${value}"`) || ALL_SOURCE.includes(`${attr}="${value}"`);
  }
  if (
    ALL_SOURCE.includes(`data-tour="${target}"`) ||
    ALL_SOURCE.includes(`dataTour="${target}"`) ||
    ALL_SOURCE.includes(`tour: "${target}"`)
  ) {
    return true;
  }
  return TEMPLATE_PREFIXES.some((prefix) => target.startsWith(prefix) && ALL_SOURCE.includes(`\`${prefix}\${`));
}

/**
 * Alvos da Frente A (barra do topo, grade do preview e aba "Session settings"):
 * cada um é o primeiro alvo do passo que o explica.
 */
const FRONT_A_FIRST_TARGETS: Record<string, string> = {
  "session-preview": "session-preview-grid",
  "arrange-windows": "titlebar-arrange",
  "anti-afk": "titlebar-afk",
};

describe("walkthrough anchors", () => {
  it("every_walkthrough_target_exists_in_the_source", () => {
    const missing: string[] = [];
    for (const step of WALKTHROUGH_STEPS) {
      for (const target of step.targets) {
        if (!existsInSource(target)) missing.push(`${step.id}: ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every_step_has_at_least_one_target_except_language", () => {
    for (const step of WALKTHROUGH_STEPS) {
      if (step.id === "language") continue;
      expect(step.targets.length, step.id).toBeGreaterThan(0);
      // Sem nenhum alvo na tela, o passo nunca fica no meio sem explicação.
      expect(step.missingTargetHint, step.id).toBeTruthy();
    }
  });

  it("front_a_anchors_are_the_first_targets_of_their_steps", () => {
    for (const [stepId, first] of Object.entries(FRONT_A_FIRST_TARGETS)) {
      const step = WALKTHROUGH_STEPS.find((s) => s.id === stepId);
      expect(step?.targets[0], stepId).toBe(first);
      expect(existsInSource(first), first).toBe(true);
    }
    const session = WALKTHROUGH_STEPS.find((s) => s.id === "session-preview");
    expect(session?.targets).toContain("session-tab-settings");
    expect(existsInSource("session-tab-settings")).toBe(true);
  });
});
