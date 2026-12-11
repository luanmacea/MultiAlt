import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => (await import("../test-utils/tauriMocks")).tauriCoreMock());

import { useDiscordPresence } from "./useDiscordPresence";
import { isValidDiscordAppId, presenceTarget } from "../discordPresence";
import { invokeMock, resetTauriMocks } from "../test-utils/tauriMocks";

const ID = "123456789012345678";

beforeEach(resetTauriMocks);
afterEach(resetTauriMocks);

const calls = (cmd: string) => invokeMock.mock.calls.filter((c) => c[0] === cmd);

describe("presenceTarget", () => {
  it("is off by default and with an empty app ID", () => {
    expect(presenceTarget(undefined)).toBeNull();
    expect(presenceTarget({})).toBeNull();
    expect(presenceTarget({ DiscordPresence: "true" })).toBeNull();
    expect(presenceTarget({ DiscordPresence: "true", DiscordPresenceAppId: "  " })).toBeNull();
  });

  it("needs the switch on and a valid ID", () => {
    expect(presenceTarget({ DiscordPresence: "false", DiscordPresenceAppId: ID })).toBeNull();
    expect(presenceTarget({ DiscordPresence: "true", DiscordPresenceAppId: "12ab" })).toBeNull();
    expect(presenceTarget({ DiscordPresence: "true", DiscordPresenceAppId: ` ${ID} ` })).toBe(ID);
    expect(isValidDiscordAppId("1234")).toBe(false);
  });
});

describe("useDiscordPresence", () => {
  it("never calls the backend until the person turns it on", () => {
    renderHook(() => useDiscordPresence({}, 3));
    renderHook(() => useDiscordPresence({ DiscordPresence: "true" }, 3));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("sends the ID and the client count, and again when the count changes", () => {
    const general = { DiscordPresence: "true", DiscordPresenceAppId: ID };
    const { rerender } = renderHook(({ n }) => useDiscordPresence(general, n), { initialProps: { n: 1 } });
    expect(calls("set_discord_presence")).toEqual([["set_discord_presence", { appId: ID, running: 1 }]]);
    rerender({ n: 4 });
    expect(calls("set_discord_presence")).toHaveLength(2);
    expect(calls("set_discord_presence")[1][1]).toEqual({ appId: ID, running: 4 });
  });

  it("stops when it is turned off, and on unmount", () => {
    const { rerender, unmount } = renderHook(({ on }) => useDiscordPresence({ DiscordPresence: on ? "true" : "false", DiscordPresenceAppId: ID }, 0), {
      initialProps: { on: true },
    });
    rerender({ on: false });
    expect(calls("stop_discord_presence")).toHaveLength(1);
    unmount();
    expect(calls("stop_discord_presence")).toHaveLength(1);
  });

  it("swallows backend errors", async () => {
    invokeMock.mockRejectedValue(new Error("no pipe"));
    const general = { DiscordPresence: "true", DiscordPresenceAppId: ID };
    expect(() => renderHook(() => useDiscordPresence(general, 0))).not.toThrow();
  });
});
