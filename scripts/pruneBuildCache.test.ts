import { describe, expect, it } from "vitest";
import { INCREMENTAL_KEEP_PER_CRATE, keepForProfile, staleIncrementalSessions } from "./pruneBuildCache";

const day = 86_400_000;
const session = (name: string, ageDays: number) => ({ name, mtimeMs: 100 * day - ageDays * day });

describe("staleIncrementalSessions", () => {
  it("keeps the newest sessions of each crate and drops the older ones", () => {
    const sessions = [
      session("roblox_account_manager_lib-aaa", 0),
      session("roblox_account_manager_lib-bbb", 1),
      session("roblox_account_manager_lib-ccc", 2),
      session("roblox_account_manager_lib-fff", 3),
      session("roblox_account_manager_lib-ddd", 9),
      session("roblox_account_manager_lib-eee", 20),
    ];
    expect(staleIncrementalSessions(sessions)).toEqual([
      "roblox_account_manager_lib-ddd",
      "roblox_account_manager_lib-eee",
    ]);
  });

  it("counts each crate on its own", () => {
    const sessions = [
      session("roblox_account_manager-a", 0),
      session("roblox_account_manager-b", 5),
      session("roblox_account_manager_lib-a", 0),
      session("build_script_build-a", 3),
    ];
    expect(staleIncrementalSessions(sessions)).toEqual([]);
  });

  it("keeps enough sessions for the two editions and the test build", () => {
    expect(INCREMENTAL_KEEP_PER_CRATE).toBeGreaterThanOrEqual(3);
  });

  it("keeps one session per edition in the quick test build and more in debug", () => {
    expect(keepForProfile("test-exe")).toBe(2);
    expect(keepForProfile("debug")).toBe(INCREMENTAL_KEEP_PER_CRATE);
  });

  it("drops every session when asked to keep none (end of a work session)", () => {
    const sessions = [session("roblox_account_manager_lib-a", 0), session("build_script_build-a", 1)];
    expect(staleIncrementalSessions(sessions, 0)).toEqual(["roblox_account_manager_lib-a", "build_script_build-a"]);
  });

  it("ignores entries that are not crate sessions", () => {
    expect(staleIncrementalSessions([session("lockfile", 30), session("", 30)])).toEqual([]);
  });
});
