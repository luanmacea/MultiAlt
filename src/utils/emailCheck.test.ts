import { describe, expect, it } from "vitest";
import { emailCheckRows, emailCheckSummary, type EmailCheckResult } from "./emailCheck";

const t = (text: string, opts?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts?.[k] ?? ""));

const RESULTS: EmailCheckResult[] = [
  { userId: 1, state: "verified", masked: "a***@x.com", error: null },
  { userId: 2, state: "unverified", masked: "b***@y.com", error: null },
  { userId: 3, state: "none", masked: null, error: null },
  { userId: 4, state: "signedOut", masked: null, error: null },
  { userId: 5, state: "unknown", masked: null, error: "Roblox is limiting requests right now. Try again in a minute." },
];

/** "Check emails" em lote (lote RAM+, onda 6): uma linha por conta na janela de resultados. */
describe("email check rows", () => {
  it("turns each state into an outcome with the masked address only", () => {
    const rows = emailCheckRows(RESULTS, "Sign in again", t);
    expect(rows).toEqual([
      { userId: 1, outcome: "ok", detail: "Verified: a***@x.com" },
      { userId: 2, outcome: "skipped", detail: "Not verified: b***@y.com" },
      { userId: 3, outcome: "skipped", detail: "No email on this account" },
      { userId: 4, outcome: "login", detail: "Sign in again" },
      { userId: 5, outcome: "failed", detail: "Couldn't check: Roblox is limiting requests right now. Try again in a minute." },
    ]);
  });

  it("re-masks an address that came unmasked, so the full address never reaches the screen", () => {
    const [row] = emailCheckRows([{ userId: 9, state: "verified", masked: "secretname@mail.com", error: null }], "", t);
    expect(row.detail).toBe("Verified: s***@mail.com");
  });

  it("sums up the batch in one line", () => {
    expect(emailCheckSummary(RESULTS, t)).toBe("Emails: 1 verified, 1 not verified, 1 without email, 2 couldn't be checked");
  });
});
