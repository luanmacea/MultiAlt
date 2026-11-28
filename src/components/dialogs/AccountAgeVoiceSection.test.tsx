import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { AccountAgeVoiceSection, ageVoiceRows, type AccountAgeVoice } from "./AccountAgeVoiceSection";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

const t = ((s: string) => s) as Parameters<typeof ageVoiceRows>[1];
const ok = <T,>(value: T) => ({ value, error: null });

beforeEach(resetTauriMocks);
afterEach(cleanup);

describe("ageVoiceRows", () => {
  it("shows the group, voice and verification as Roblox answered", () => {
    const data: AccountAgeVoice = {
      ageGroup: ok("from13To15"),
      voice: ok({ enabled: true, banned: false }),
      ageVerified: ok(false),
    };
    const rows = ageVoiceRows(data, t);
    expect(rows.map((r) => [r.key, r.value, r.tone])).toEqual([
      ["age", "13–15", "plain"],
      ["voice", "On", "ok"],
      ["verified", "Not verified", "warn"],
    ]);
  });

  it("a suspended voice reads as suspended, not on", () => {
    const rows = ageVoiceRows(
      { ageGroup: ok("over21"), voice: ok({ enabled: true, banned: true }), ageVerified: ok(true) },
      t
    );
    expect(rows[1]).toMatchObject({ value: "Suspended", tone: "bad" });
    expect(rows[2]).toMatchObject({ value: "Verified", tone: "ok" });
  });

  it("a failed read is a dash with the reason, never a made-up no", () => {
    const rows = ageVoiceRows(
      {
        ageGroup: ok("under9"),
        voice: { value: null, error: "Roblox answered with status 500" },
        ageVerified: { value: null, error: null },
      },
      t
    );
    expect(rows[0].value).toBe("Under 9");
    expect(rows[1]).toMatchObject({ value: "—", error: "Roblox answered with status 500" });
    expect(rows[2]).toMatchObject({ value: "—", error: "Could not check right now." });
  });

  it("is still loading until the answer comes", () => {
    expect(ageVoiceRows(undefined, t).every((r) => r.value === null)).toBe(true);
    expect(ageVoiceRows(null, t).every((r) => r.value === "—")).toBe(true);
  });
});

describe("AccountAgeVoiceSection", () => {
  it("asks the backend for this account and shows the answer", async () => {
    setInvokeHandler((cmd) =>
      cmd === "get_account_age_voice"
        ? { ageGroup: ok("from18To20"), voice: ok({ enabled: false, banned: false }), ageVerified: ok(true) }
        : undefined
    );
    render(<AccountAgeVoiceSection userId={42} />);
    expect(await screen.findByText("18–20")).toBeInTheDocument();
    expect(screen.getByText("Off")).toBeInTheDocument();
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_account_age_voice", { userId: 42 });
  });

  it("a failed command leaves every row as a dash", async () => {
    setInvokeHandler(() => Promise.reject("boom"));
    render(<AccountAgeVoiceSection userId={42} />);
    await waitFor(() => expect(screen.getAllByText("—")).toHaveLength(3));
  });
});
