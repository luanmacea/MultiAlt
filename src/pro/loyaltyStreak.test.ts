import { describe, expect, it } from "vitest";
import { LOYALTY_GRACE_SECS, loyaltyGrace, loyaltyGraceText } from "./loyaltyStreak";
import { formatLicenseDate, type LicenseStatus } from "./license";

const NOW = 1_800_000_000;
const DAY = 86_400;

function make(overrides: Partial<LicenseStatus> = {}): LicenseStatus {
  return {
    proBuild: false,
    state: "expired",
    reason: null,
    plan: "month",
    licenseExpiresAt: NOW - DAY,
    passExpiresAt: NOW - DAY,
    checkedAt: NOW - 2 * DAY,
    refreshDue: false,
    ...overrides,
  };
}

const t = (text: string, options?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(options?.[k] ?? ""));

describe("loyalty streak grace (3 days after the key ends)", () => {
  it("is the same 3 days the store gives before the streak resets", () => {
    // server/license/src/store/pricing.ts: LOYALTY_GRACE = 3 * DAY.
    expect(LOYALTY_GRACE_SECS).toBe(3 * DAY);
  });

  it("a key that ended 1 day ago: renew by the end date + 3 days", () => {
    const ended = NOW - DAY;
    expect(loyaltyGrace(make({ licenseExpiresAt: ended }), NOW)).toEqual({ endedAt: ended, renewBy: ended + 3 * DAY });
  });

  it("works the same in both builds (the free build keeps the key it activated)", () => {
    expect(loyaltyGrace(make({ proBuild: true }), NOW)).not.toBeNull();
    expect(loyaltyGrace(make({ proBuild: false }), NOW)).not.toBeNull();
  });

  it("still shows on the last second of the grace (the store uses <=)", () => {
    expect(loyaltyGrace(make({ licenseExpiresAt: NOW - 3 * DAY }), NOW)).not.toBeNull();
  });

  it("a key that ended 4 days ago: the streak is gone, no alert", () => {
    expect(loyaltyGrace(make({ licenseExpiresAt: NOW - 4 * DAY }), NOW)).toBeNull();
    expect(loyaltyGrace(make({ licenseExpiresAt: NOW - 3 * DAY - 1 }), NOW)).toBeNull();
  });

  it("a key still valid: no alert", () => {
    expect(loyaltyGrace(make({ state: "active", licenseExpiresAt: NOW + 10 * DAY }), NOW)).toBeNull();
    // Offline with the key still in its term.
    expect(loyaltyGrace(make({ state: "refresh_needed", licenseExpiresAt: NOW + DAY }), NOW)).toBeNull();
  });

  it("no alert without a dated, ended key", () => {
    expect(loyaltyGrace(null, NOW)).toBeNull();
    expect(loyaltyGrace(make({ state: "none", plan: null, licenseExpiresAt: null }), NOW)).toBeNull();
    expect(loyaltyGrace(make({ plan: "lifetime", licenseExpiresAt: null }), NOW)).toBeNull();
    expect(loyaltyGrace(make({ state: "blocked" }), NOW)).toBeNull();
    expect(loyaltyGrace(make({ state: "invalid" }), NOW)).toBeNull();
  });

  it("a key the server ended before its date (no real end date to count from): no alert", () => {
    expect(loyaltyGrace(make({ licenseExpiresAt: NOW + 5 * DAY }), NOW)).toBeNull();
  });

  it("says when it ended and the renew-by date, in the person's language", () => {
    const grace = { endedAt: NOW - DAY, renewBy: NOW + 2 * DAY };
    for (const language of ["en", "pt-BR", "es"]) {
      expect(loyaltyGraceText(grace, language, t)).toBe(
        `Your MultiAlt PRO ended on ${formatLicenseDate(NOW - DAY, language)}. Renew by ${formatLicenseDate(NOW + 2 * DAY, language)} to keep your loyalty discount streak.`,
      );
    }
  });
});
