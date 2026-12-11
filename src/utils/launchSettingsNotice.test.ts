import { describe, expect, it } from "vitest";
import type { LaunchLogEntry } from "../store";
import { SETTINGS_NOTICE_KEYS, launchSettingsNotices } from "./launchSettingsNotice";

let id = 0;
function line(userId: number | null, step: string, level: LaunchLogEntry["level"], key?: string): LaunchLogEntry {
  return { id: id++, userId, step, level, message: key ?? step, ...(key ? { key, params: {} } : {}), ts: id };
}

describe("launchSettingsNotices", () => {
  it("shows the missing-graphics-file notice of the account's latest launch", () => {
    const logs = [line(7, "start", "info"), line(7, "settings", "warn", SETTINGS_NOTICE_KEYS[0]), line(7, "pid", "success")];
    expect(launchSettingsNotices(logs, 7)).toEqual([SETTINGS_NOTICE_KEYS[0]]);
  });

  it("shows the roblox-player fallback notice", () => {
    const logs = [line(7, "start", "info"), line(7, "settings", "warn", SETTINGS_NOTICE_KEYS[1])];
    expect(launchSettingsNotices(logs, 7)).toEqual([SETTINGS_NOTICE_KEYS[1]]);
  });

  it("ignores other accounts, other warnings and notices of an older launch", () => {
    const logs = [
      line(7, "start", "info"),
      line(7, "settings", "warn", SETTINGS_NOTICE_KEYS[0]),
      line(8, "settings", "warn", SETTINGS_NOTICE_KEYS[1]),
      line(7, "settings", "warn", "Could not write this launch's Roblox settings"),
      line(7, "start", "info"),
    ];
    expect(launchSettingsNotices(logs, 7)).toEqual([]);
    expect(launchSettingsNotices(logs, 8)).toEqual([SETTINGS_NOTICE_KEYS[1]]);
  });
});
