import { describe, expect, it } from "vitest";
import { errorHelp } from "./errorHelp";

/**
 * As linhas de erro mais comuns do backend (log_msg! em commands/launch*.rs,
 * launch_retry.rs, chromium/commands.rs, botting.rs) ganham uma frase simples
 * e o que fazer. Sem jargão: nada de "ticket", "mutex", "HTTP" ou "403".
 */
const COMMON: { name: string; key: string; message: string }[] = [
  {
    name: "auth ticket failed",
    key: "Authentication ticket failed: {{error}}",
    message: "Authentication ticket failed: HTTP 403 Forbidden",
  },
  {
    name: "auth ticket failed, cookie expired",
    key: "Authentication ticket failed: {{error}}",
    message: "Authentication ticket failed: HTTP 401 Unauthorized (cookie invalid)",
  },
  {
    name: "ticket refused after a fresh token",
    key: "Roblox still refuses the ticket (403) after a fresh token. Open the account in the browser to check it, then try again.",
    message: "Roblox still refuses the ticket (403) after a fresh token. Open the account in the browser to check it, then try again.",
  },
  {
    name: "captured session refused (invalid cookie)",
    key: "Roblox did not accept the captured session: {{error}}",
    message: "Roblox did not accept the captured session: HTTP 401",
  },
  {
    name: "client did not open, Roblox missing",
    key: "Could not open the client: {{error}}",
    message: "Could not open the client: RobloxPlayerBeta.exe not found",
  },
  {
    name: "client did not open, build download failed",
    key: "Could not open the client: {{error}}",
    message: "Could not open the client: failed to download the Roblox build (HTTP 503)",
  },
  {
    name: "client did not open, Multi Roblox lock",
    key: "Could not open the client: {{error}}",
    message: "Could not open the client: Failed to enable Multi Roblox. Close all Roblox processes and try again.",
  },
  {
    name: "client did not open, anything else",
    key: "Could not open the client: {{error}}",
    message: "Could not open the client: os error 5",
  },
  {
    name: "configured version is gone",
    key: "{{name}} has no build of the current Roblox version, so this account opens with the regular Roblox build. Open {{name}} once to update it.",
    message: "Old has no build of the current Roblox version, so this account opens with the regular Roblox build. Open Old once to update it.",
  },
  {
    name: "Auto Rejoin cycle failed",
    key: "Cycle failed: {{reason}}",
    message: "Cycle failed: mutex busy",
  },
  {
    name: "Auto Rejoin gave up",
    key: "Stopped trying after {{attempts}} attempts in a row (retry limit {{limit}}). Use Restart loop to try again: {{reason}}",
    message: "Stopped trying after 5 attempts in a row (retry limit 5). Use Restart loop to try again: HTTP 429",
  },
];

describe("errorHelp — plain words for the common errors", () => {
  it.each(COMMON)("$name", ({ key, message }) => {
    const help = errorHelp({ key, message });
    expect(help).not.toBeNull();
    expect(help!.plain).not.toMatch(/ticket|mutex|HTTP|403|401|cookie|token/i);
    expect(help!.plain.length).toBeGreaterThan(10);
    expect(help!.whatToDo.trim()).not.toBe("");
  });

  it("an expired sign-in says to sign in again", () => {
    const help = errorHelp({ key: "Authentication ticket failed: {{error}}", message: "Authentication ticket failed: HTTP 401" });
    expect(help!.whatToDo).toMatch(/sign in/i);
  });

  it("a Multi Roblox problem is told apart from a missing Roblox", () => {
    const lock = errorHelp({
      key: "Could not open the client: {{error}}",
      message: "Could not open the client: Failed to enable Multi Roblox.",
    });
    const missing = errorHelp({ key: "Could not open the client: {{error}}", message: "Could not open the client: not found" });
    expect(lock!.plain).not.toBe(missing!.plain);
  });

  it("unknown keys and lines without a key get nothing", () => {
    expect(errorHelp({ key: "Some brand new error {{x}}", message: "Some brand new error 1" })).toBeNull();
    expect(errorHelp({ key: null, message: "raw text" })).toBeNull();
    expect(errorHelp({ message: "raw text" })).toBeNull();
  });
});
