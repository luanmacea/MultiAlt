import { describe, expect, it, vi } from "vitest";
import type { ModerationStatus } from "../types";
import { buildFixPlan, runFixPlan } from "./fixAll";

const NOW = new Date(2026, 11, 4, 12, 0);
const day = (offset: number) => new Date(NOW.getTime() + offset * 86_400_000).toISOString();

function mod(partial: Partial<ModerationStatus>): ModerationStatus {
  return { state: "clean", until: null, note: null, punishment: null, ...partial };
}

/**
 * "Fix all" (lote RAM+, onda 6): um por vez, sempre com a pessoa. Sessão morta
 * → novo login no navegador (o `relogin_account` de sempre, que confere de
 * quem é a sessão e grava a senha só por `replace_password`); trava "confirme
 * que é humano" e ban que acabou → abrir o navegador da conta (a mesma saída do
 * relatório da conta, `accountReport.ts`). Ban ativo e encerrada não têm
 * conserto aqui.
 */
describe("fix all — plan", () => {
  const rows = [
    { userId: 1, outcome: "ok" as const },
    { userId: 2, outcome: "invalid" as const },
    { userId: 3, outcome: "warned" as const },
    { userId: 4, outcome: "banned" as const },
    { userId: 5, outcome: "warned" as const },
    { userId: 6, outcome: "unknown" as const },
    { userId: 7, outcome: "banned" as const },
    { userId: 8, outcome: "invalid" as const },
  ];
  const moderation = new Map<number, ModerationStatus>([
    [3, mod({ state: "locked" })],
    [4, mod({ state: "banned", until: day(2) })],
    [5, mod({ state: "banned", until: day(-1) })],
    [7, mod({ state: "terminated" })],
  ]);

  it("signs in the dead sessions first, then opens the browser for locks and ended bans", () => {
    expect(buildFixPlan(rows, moderation, NOW)).toEqual([
      { userId: 2, action: "signIn" },
      { userId: 8, action: "signIn" },
      { userId: 3, action: "openBrowser" },
      { userId: 5, action: "openBrowser" },
    ]);
  });

  it("has nothing to fix for good, unchecked, actively banned or terminated accounts", () => {
    const plan = buildFixPlan(rows, moderation, NOW).map((s) => s.userId);
    for (const id of [1, 4, 6, 7]) expect(plan).not.toContain(id);
  });
});

describe("fix all — run", () => {
  it("only signs in through relogin and opens browsers one at a time, asking before each", async () => {
    const calls: string[] = [];
    const deps = {
      relogin: vi.fn(async (ids: number[]) => void calls.push(`relogin:${ids.join(",")}`)),
      openBrowser: vi.fn(async (id: number) => void calls.push(`open:${id}`)),
      confirmNext: vi.fn(async (id: number) => {
        calls.push(`ask:${id}`);
        return true;
      }),
    };
    await runFixPlan(
      [
        { userId: 2, action: "signIn" },
        { userId: 8, action: "signIn" },
        { userId: 3, action: "openBrowser" },
        { userId: 5, action: "openBrowser" },
      ],
      deps
    );
    expect(calls).toEqual(["relogin:2,8", "ask:3", "open:3", "ask:5", "open:5"]);
  });

  it("stops when the person says no, and skips the sign-in step when nobody needs it", async () => {
    const deps = {
      relogin: vi.fn(async () => {}),
      openBrowser: vi.fn(async () => {}),
      confirmNext: vi.fn(async () => false),
    };
    await runFixPlan(
      [
        { userId: 3, action: "openBrowser" },
        { userId: 5, action: "openBrowser" },
      ],
      deps
    );
    expect(deps.relogin).not.toHaveBeenCalled();
    expect(deps.confirmNext).toHaveBeenCalledTimes(1);
    expect(deps.openBrowser).not.toHaveBeenCalled();
  });
});
