/**
 * B08 contract: `useNexusAutoRelaunch(enabled, refreshKey)` — the set of
 * lowercase usernames whose Nexus Auto Relaunch is on, read from
 * `get_nexus_accounts` (docs/gpl-rewrite/specs/B08-nexus-webapi.md). Must keep
 * passing after the rewrite.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../../test-utils/tauriMocks")).tauriCoreMock());

import { useNexusAutoRelaunch } from "../useNexusAutoRelaunch";
import { invokeMock, resetTauriMocks, setInvokeHandler } from "../../test-utils/tauriMocks";

let reply: unknown = [];

beforeEach(() => {
  resetTauriMocks();
  reply = [];
  setInvokeHandler((cmd) => {
    if (cmd !== "get_nexus_accounts") return undefined;
    if (reply instanceof Error) throw reply;
    return reply;
  });
});

afterEach(cleanup);

function reads(): number {
  return invokeMock.mock.calls.filter((c) => c[0] === "get_nexus_accounts").length;
}

describe("useNexusAutoRelaunch", () => {
  it("returns the lowercase names of the accounts with Auto Relaunch on", async () => {
    reply = [
      { username: "Alice", auto_relaunch: true },
      { username: "bob", auto_relaunch: false },
      { username: "CAROL", auto_relaunch: true },
      { username: 7, auto_relaunch: true },
      { auto_relaunch: true },
      { username: "dave", auto_relaunch: "true" },
      null,
    ];
    const { result } = renderHook(() => useNexusAutoRelaunch(true));
    await waitFor(() => expect([...result.current].sort()).toEqual(["alice", "carol"]));
  });

  it("asks nothing and returns an empty set while disabled", async () => {
    reply = [{ username: "alice", auto_relaunch: true }];
    const { result } = renderHook(() => useNexusAutoRelaunch(false));
    await new Promise((r) => setTimeout(r, 20));
    expect(reads()).toBe(0);
    expect(result.current.size).toBe(0);
  });

  it("drops back to empty when it gets disabled", async () => {
    reply = [{ username: "alice", auto_relaunch: true }];
    const { result, rerender } = renderHook(({ on }) => useNexusAutoRelaunch(on), { initialProps: { on: true } });
    await waitFor(() => expect(result.current.has("alice")).toBe(true));
    rerender({ on: false });
    expect(result.current.size).toBe(0);
  });

  it("reads once per refresh key, not once per render", async () => {
    reply = [{ username: "alice", auto_relaunch: true }];
    const { result, rerender } = renderHook(({ key }) => useNexusAutoRelaunch(true, key), {
      initialProps: { key: "a" },
    });
    await waitFor(() => expect(result.current.has("alice")).toBe(true));
    rerender({ key: "a" });
    rerender({ key: "a" });
    expect(reads()).toBe(1);

    reply = [{ username: "bob", auto_relaunch: true }];
    rerender({ key: "b" });
    await waitFor(() => expect([...result.current]).toEqual(["bob"]));
    expect(reads()).toBe(2);
  });

  it("is empty when the backend fails or answers something that is not a list", async () => {
    reply = new Error("Nexus is disabled in this build");
    const failed = renderHook(() => useNexusAutoRelaunch(true));
    await waitFor(() => expect(reads()).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(failed.result.current.size).toBe(0);

    reply = { username: "alice", auto_relaunch: true };
    const odd = renderHook(() => useNexusAutoRelaunch(true));
    await waitFor(() => expect(reads()).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(odd.result.current.size).toBe(0);
  });
});
