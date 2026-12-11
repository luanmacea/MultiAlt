import { describe, expect, it } from "vitest";
import { afkFirstPressWaitsForIdle, formatAfkCountdown } from "./useClicksController";

/**
 * Dono, 07/12/2026: com 15 min, o cabeçalho dizia "First press … in 0:30" e os
 * cartões "next 14:59". O backend já entrega o toque inicial como próxima
 * visita de cada conta (`afk_rows_with_initial_press`); aqui, a tela mostra
 * esse horário e, com o toque adiado pelo uso do MultiAlt, "when idle".
 */
describe("AFK first press on the account cards", () => {
  const START = 1_000_000;
  const INTERVAL = 15 * 60 * 1000;

  it("counts down to the first press on the first cycle", () => {
    const status = { active: true, startedAtMs: START, initialPressAt: START + 30_000 };
    expect(afkFirstPressWaitsForIdle(status)).toBe(false);
    expect(formatAfkCountdown(START + 30_000, START + 1_000, INTERVAL)).toBe("0:29");
  });

  it("counts the interval after the first press", () => {
    const status = { active: true, startedAtMs: START, initialPressAt: null };
    expect(afkFirstPressWaitsForIdle(status)).toBe(false);
    const finished = START + 31_000;
    expect(formatAfkCountdown(finished + INTERVAL, finished + 1_000, INTERVAL)).toBe("14:59");
  });

  it("says 'when idle' instead of a number while using MultiAlt pushes the first press back", () => {
    const status = { active: true, startedAtMs: START, initialPressAt: START + 20_000 + 30_000 };
    expect(afkFirstPressWaitsForIdle(status)).toBe(true);
  });

  it("is never 'when idle' with AFK off or without a pending first press", () => {
    expect(afkFirstPressWaitsForIdle(null)).toBe(false);
    expect(afkFirstPressWaitsForIdle({ active: false, startedAtMs: START, initialPressAt: START + 90_000 })).toBe(false);
    expect(afkFirstPressWaitsForIdle({ active: true, startedAtMs: null, initialPressAt: START + 90_000 })).toBe(false);
    expect(afkFirstPressWaitsForIdle({ active: true, startedAtMs: START })).toBe(false);
  });
});
