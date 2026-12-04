import { describe, expect, it, vi } from "vitest";
import { addNexusAccounts, parseUsernames } from "./nexusAccounts";

/**
 * Adicionar várias contas ao Nexus de uma vez (cliente no Discord, 01/12/2026: com 71 contas, uma por uma não dá).
 */
describe("parseUsernames", () => {
  it("splits on spaces, commas, semicolons and new lines, and drops repeats and blanks", () => {
    expect(parseUsernames("alpha, beta\ngamma;delta  beta\r\n\n  ")).toEqual({
      names: ["alpha", "beta", "gamma", "delta"],
      rejected: 0,
    });
  });

  it("returns nothing for an empty text", () => {
    expect(parseUsernames("   \n ,, ")).toEqual({ names: [], rejected: 0 });
  });

  /** Auditoria B2 (01/12/2026): quem cola `usuario:senha` gravava a senha como nome. */
  it("accepts only Roblox usernames and only counts what it refused, never keeping it", () => {
    const parsed = parseUsernames("good_one\nbob:hunter2\nab\nwaytoolongusername_123456\nmaria-1\nok_name");
    expect(parsed).toEqual({ names: ["good_one", "ok_name"], rejected: 4 });
    expect(JSON.stringify(parsed)).not.toContain("hunter2");
  });

  /** Auditoria B3: o Roblox não diferencia maiúsculas, e o Nexus compara a grafia que o Nexus.lua manda. */
  it("drops repeats that differ only in case and uses the saved account's spelling", () => {
    expect(parseUsernames("Alpha alpha ALPHA", ["alPha"])).toEqual({ names: ["alPha"], rejected: 0 });
    expect(parseUsernames("Beta beta")).toEqual({ names: ["Beta"], rejected: 0 });
  });
});

describe("addNexusAccounts", () => {
  it("treats a name already listed with other capitals as listed", async () => {
    const add = vi.fn(async (_name: string) => undefined);
    expect(await addNexusAccounts(["alice", "Bob"], new Set(["Alice"]), add)).toEqual({ added: 1, skipped: 1, error: null });
    expect(add.mock.calls.map((c) => c[0])).toEqual(["Bob"]);
  });

  it("adds each new name once, skips the ones already listed and counts both", async () => {
    const add = vi.fn(async (_name: string) => undefined);
    const result = await addNexusAccounts(["a", "b", "c", "b"], new Set(["b"]), add);
    expect(add.mock.calls.map((c) => c[0])).toEqual(["a", "c"]);
    expect(result).toEqual({ added: 2, skipped: 2, error: null });
  });

  it("treats 'already in the control list' as skipped, not as a failure", async () => {
    const add = vi.fn(async (name: string) => {
      if (name === "x") throw new Error("x is already in the control list");
    });
    expect(await addNexusAccounts(["x", "y"], new Set(), add)).toEqual({ added: 1, skipped: 1, error: null });
  });

  it("stops at the first real error and says what it was (the list file may be unreadable)", async () => {
    const add = vi.fn(async (name: string) => {
      if (name === "b") throw new Error("AccountControlData.json could not be read");
    });
    const result = await addNexusAccounts(["a", "b", "c"], new Set(), add);
    expect(add).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ added: 1, skipped: 0, error: "AccountControlData.json could not be read" });
  });
});
