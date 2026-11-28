import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());
// A build grátis: a key ativada aqui acabou e o app segue grátis.
vi.mock("../../pro/edition", () => ({ IS_PRO_BUILD: false }));

import { LOYALTY_NOTICE_DISMISSED_KEY, LoyaltyStreakBanner } from "./LoyaltyStreakBanner";
import { publishLicenseStatus } from "../../pro/licenseWatch";
import { formatLicenseDate, type LicenseStatus } from "../../pro/license";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const DAY = 86_400;
const calls = (cmd: string) => invokeMock.mock.calls.filter((c) => c[0] === cmd);

let now = 0;
let status: LicenseStatus | null = null;

function make(overrides: Partial<LicenseStatus> = {}): LicenseStatus {
  return {
    proBuild: false,
    state: "expired",
    reason: null,
    plan: "month",
    licenseExpiresAt: now - DAY,
    passExpiresAt: now - DAY,
    checkedAt: now - 2 * DAY,
    refreshDue: false,
    appUnlocked: true,
    ...overrides,
  };
}

beforeEach(() => {
  resetTauriMocks();
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 14, 9, 0));
  now = Math.floor(Date.now() / 1000);
  status = null;
  setInvokeHandler((cmd) => (cmd === "license_status" ? status : undefined));
});

afterEach(() => {
  cleanup();
  act(() => publishLicenseStatus(null));
  vi.useRealTimers();
});

describe("LoyaltyStreakBanner in the free build", () => {
  it("a key that ended 1 day ago: says until when to renew and opens the store", async () => {
    const ended = now - DAY;
    status = make({ licenseExpiresAt: ended });
    render(<LoyaltyStreakBanner />);
    const banner = await screen.findByTestId("loyalty-streak-notice");
    expect(banner).toHaveTextContent(
      `Your MultiAlt PRO ended on ${formatLicenseDate(ended, "en")}. Renew by ${formatLicenseDate(ended + 3 * DAY, "en")} to keep your loyalty discount streak.`,
    );
    await userEvent.click(screen.getByRole("button", { name: "Renew" }));
    // A grátis não tem o comando da build PRO: abre a mesma loja pelo dela.
    expect(calls("license_open_store")).toHaveLength(1);
    expect(calls("license_open_renew_page")).toHaveLength(0);
  });

  it("a key that ended 4 days ago: the streak is gone, no banner", async () => {
    status = make({ licenseExpiresAt: now - 4 * DAY });
    render(<LoyaltyStreakBanner />);
    await act(async () => {});
    expect(calls("license_status").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("loyalty-streak-notice")).toBeNull();
  });

  it("a key still valid: no banner", async () => {
    status = make({ state: "active", licenseExpiresAt: now + 10 * DAY, checkedAt: now });
    render(<LoyaltyStreakBanner />);
    await act(async () => {});
    expect(calls("license_status").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("loyalty-streak-notice")).toBeNull();
  });

  it("dismissed, it stays away for the rest of the day and never touches the saved key", async () => {
    status = make();
    render(<LoyaltyStreakBanner />);
    await screen.findByTestId("loyalty-streak-notice");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("loyalty-streak-notice")).toBeNull();
    expect(localStorage.getItem(LOYALTY_NOTICE_DISMISSED_KEY)).toBe("2026-11-14");
    const commands = invokeMock.mock.calls.map((c) => c[0]);
    expect(commands.every((c) => c === "license_status")).toBe(true);
  });
});
