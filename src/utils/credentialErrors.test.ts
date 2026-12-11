import { describe, expect, it } from "vitest";
import { credentialErrorText, isRetryLater, parseCredentialError } from "./credentialErrors";

/** Tradução de mentira: devolve a chave com as variáveis aplicadas. */
const t = (key: string, options?: Record<string, unknown>) =>
  key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));

describe("credential errors", () => {
  it("reads the kind, the status and the Roblox text", () => {
    expect(parseCredentialError("credential-error:wrong-current-password:403:Incorrect password")).toEqual({
      kind: "wrong-current-password",
      status: 403,
      detail: "Incorrect password",
    });
    expect(parseCredentialError("something else")).toBeNull();
  });

  it("explains each kind in plain words, with the Roblox text when there is one", () => {
    expect(credentialErrorText("credential-error:rate-limited:429:", t)).toMatch(/too many changes in a row/);
    expect(credentialErrorText("credential-error:verification-captcha:403:", t)).toMatch(/CAPTCHA/);
    expect(credentialErrorText("credential-error:wrong-current-password:403:Incorrect password", t)).toBe(
      'Roblox says the current password is wrong. Check the password saved for this account. (Roblox: "Incorrect password")'
    );
    expect(credentialErrorText("credential-error:unknown:500:", t)).toBe("Roblox refused the change (error 500).");
  });

  it("the password changed on Roblox but not saved comes as a code and is translated with the error (B18 D8)", () => {
    expect(credentialErrorText("password-saved-failed:disk full", t)).toBe(
      "The password was changed on Roblox, but MultiAlt could not save the new one (disk full). Keep the new password: it is the one that works now."
    );
    // O detalhe pode ter dois-pontos (caminho do Windows).
    expect(credentialErrorText("password-saved-failed:C:\\x: denied", t)).toContain("(C:\\x: denied)");
  });

  it("a random password that changed on Roblox but did not reach the disk is shown (audit, 05/12/2026)", () => {
    const text = credentialErrorText("random-password-saved-failed:Abc23xyz:Failed to write account file: C:\\x: denied", t);
    expect(text).toContain("Abc23xyz");
    expect(text).toContain("(Failed to write account file: C:\\x: denied)");
    expect(text).toMatch(/Write it down now/);
  });

  it("an error that is not about credentials stays as it came", () => {
    expect(credentialErrorText("Account 9 not found", t)).toBe("Account 9 not found");
  });

  it("only limits and verification checks are worth retrying later", () => {
    expect(isRetryLater("credential-error:rate-limited:429:")).toBe(true);
    expect(isRetryLater("credential-error:verification-2sv:403:")).toBe(true);
    expect(isRetryLater("credential-error:wrong-current-password:403:")).toBe(false);
  });
});
