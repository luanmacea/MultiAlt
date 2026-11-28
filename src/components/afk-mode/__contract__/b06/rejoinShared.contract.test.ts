/**
 * B06 contract: the pure pieces of the Auto Rejoin tab (`rejoinShared.ts`).
 * See docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md, §8. Must keep
 * passing after the rewrite.
 */
import { describe, expect, it } from "vitest";
import * as shared from "../../rejoin/rejoinShared";
import {
  canRunBottingActionOnRow,
  formatCountdown,
  formatDueTime,
  phaseTone,
  type BottingRowAction,
} from "../../rejoin/rejoinShared";

const ACTIONS: BottingRowAction[] = ["disconnect", "close", "closeDisconnect", "restartClient", "restartLoop"];

describe("rejoinShared — exports", () => {
  it("exports exactly these values", () => {
    expect(Object.keys(shared).sort()).toEqual(
      ["canRunBottingActionOnRow", "formatCountdown", "formatDueTime", "phaseTone"].sort()
    );
  });
});

describe("canRunBottingActionOnRow", () => {
  it("no row: nothing runs", () => {
    for (const action of ACTIONS) expect(canRunBottingActionOnRow(null, action)).toBe(false);
  });

  it("an alt in the cycle: everything runs", () => {
    for (const action of ACTIONS) expect(canRunBottingActionOnRow({}, action)).toBe(true);
    for (const action of ACTIONS)
      expect(canRunBottingActionOnRow({ disconnected: false, isPlayer: false }, action)).toBe(true);
  });

  it("a disconnected alt: no disconnect again, no restart client; close and restart loop still run", () => {
    const row = { disconnected: true, isPlayer: false };
    expect(canRunBottingActionOnRow(row, "disconnect")).toBe(false);
    expect(canRunBottingActionOnRow(row, "closeDisconnect")).toBe(false);
    expect(canRunBottingActionOnRow(row, "restartClient")).toBe(false);
    expect(canRunBottingActionOnRow(row, "close")).toBe(true);
    expect(canRunBottingActionOnRow(row, "restartLoop")).toBe(true);
  });

  it("a main account can never be disconnected", () => {
    const row = { disconnected: false, isPlayer: true };
    expect(canRunBottingActionOnRow(row, "disconnect")).toBe(false);
    expect(canRunBottingActionOnRow(row, "closeDisconnect")).toBe(false);
    expect(canRunBottingActionOnRow(row, "close")).toBe(true);
    expect(canRunBottingActionOnRow(row, "restartClient")).toBe(true);
    expect(canRunBottingActionOnRow(row, "restartLoop")).toBe(true);
  });
});

describe("formatCountdown", () => {
  it("nothing scheduled, and already due", () => {
    expect(formatCountdown(null, 1_000)).toBe("--");
    expect(formatCountdown(1_000, 1_000)).toBe("due");
    expect(formatCountdown(500, 1_000)).toBe("due");
  });

  it("m:ss under an hour, rounding the seconds up", () => {
    expect(formatCountdown(1_001, 1_000)).toBe("0:01");
    expect(formatCountdown(60_000, 0)).toBe("1:00");
    expect(formatCountdown(61_500, 0)).toBe("1:02");
    expect(formatCountdown(3_599_000, 0)).toBe("59:59");
  });

  it("h:mm:ss from an hour on", () => {
    expect(formatCountdown(3_600_000, 0)).toBe("1:00:00");
    expect(formatCountdown(3_600_000 + 65_000, 0)).toBe("1:01:05");
    expect(formatCountdown(8 * 3_600_000, 0)).toBe("8:00:00");
  });
});

describe("formatDueTime", () => {
  it("nothing scheduled", () => {
    expect(formatDueTime(null)).toBe("--");
  });

  it("a wall-clock time with seconds, 24 h", () => {
    const at = new Date(2026, 10, 15, 21, 7, 9).getTime();
    expect(formatDueTime(at)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(formatDueTime(at)).toContain("07");
    expect(formatDueTime(at)).toContain("09");
  });
});

describe("phaseTone", () => {
  it.each([
    ["disconnected", "text-zinc-300"],
    ["disconnected-running", "text-zinc-300"],
    ["running-player", "text-sky-300"],
    ["queued-player", "text-sky-300"],
    ["player-grace", "text-sky-300"],
    ["retry-backoff", "text-amber-300"],
    ["error", "text-red-300"],
    ["launching", "text-violet-300"],
    ["restarting", "text-violet-300"],
    ["waiting-rejoin", "text-cyan-300"],
    ["running", "text-emerald-300"],
    ["queued", "text-emerald-300"],
    ["RUNNING", "text-emerald-300"],
    ["", "text-emerald-300"],
  ])("%s → %s", (phase, tone) => {
    expect(phaseTone(phase)).toBe(tone);
  });
});
